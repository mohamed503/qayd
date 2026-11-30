import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createAppServer } from '../server/index.js';
import { SupabasePersistenceAdapter } from '../server/storage.js';
import { AuthService } from '../src/core/auth.js';
import { generateUUID } from '../src/core/money.js';

function httpRequest(port, { method = 'GET', path: urlPath, token = null, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : null;
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (payload) headers['Content-Length'] = Buffer.byteLength(payload);
    const req = http.request({ hostname: '127.0.0.1', port, path: urlPath, method, headers }, (res) => {
      let raw = '';
      res.on('data', (c) => (raw += c));
      res.on('end', () => {
        let json = null;
        try { json = raw ? JSON.parse(raw) : null; } catch { json = null; }
        resolve({ status: res.statusCode, json, text: raw });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/**
 * محاكي معاملاتي حقيقي لـ Supabase/PostgreSQL ينفّذ دلالات BEGIN / COMMIT / ROLLBACK
 * وقفل استشاري معاملاتي (pg_advisory_xact_lock) وفحص صلاحية service_role
 * وعزل المستأجرين ومفاتيح منع التكرار على (project_id, idempotency_key).
 */
async function createTransactionalMockSupabase({ serviceKey = 'srv-atomic-test-key' } = {}) {
  const state = {
    db: {
      saas_plans: [],
      subscriptions: [],
      subscription_payments: [],
      manual_payment_requests: [],
      tenant_usage_metrics: [],
      audit_logs: [],
      activation_vouchers: [],
      platform_announcements: [],
    },
    rpcCalls: [],
    failNextStage: null,
    dropNextConnection: false,
    txDelayMs: 0,
    activeLocks: 0,
    maxConcurrentLocks: 0,
  };

  let txLock = Promise.resolve();
  async function withAdvisoryLock(fn) {
    const prev = txLock;
    let release;
    const gate = new Promise((r) => { release = r; });
    txLock = prev.then(() => gate);
    await prev;
    state.activeLocks += 1;
    state.maxConcurrentLocks = Math.max(state.maxConcurrentLocks, state.activeLocks);
    try {
      return await fn();
    } finally {
      state.activeLocks -= 1;
      release();
    }
  }

  function upsertByIdTenantScoped(arr, row, checkTenant = true) {
    const idx = arr.findIndex((x) => x.id === row.id);
    if (idx >= 0) {
      if (checkTenant && arr[idx].project_id !== row.project_id) {
        return; // WHERE table.project_id = EXCLUDED.project_id
      }
      arr[idx] = { ...arr[idx], ...row };
    } else {
      arr.push({ ...row });
    }
  }

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const authHeader = String(req.headers.authorization || '');
      const isServiceRole = authHeader === `Bearer ${serviceKey}`;
      const raw = Buffer.concat(chunks).toString('utf8');
      const body = raw ? JSON.parse(raw) : {};

      if (req.method === 'POST' && u.pathname.startsWith('/rest/v1/rpc/')) {
        const fn = u.pathname.replace('/rest/v1/rpc/', '');
        state.rpcCalls.push({ fn, body });

        if (!isServiceRole) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ code: '42501', message: `FORBIDDEN: ${fn} may only be called by service_role` }));
        }

        if (state.dropNextConnection) {
          state.dropNextConnection = false;
          req.socket.destroy();
          return;
        }

        if (fn !== 'save_complete_system_state_atomic') {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ code: 'PGRST202', message: `Unexpected RPC ${fn}` }));
        }

        try {
          const result = await withAdvisoryLock(async () => {
            // BEGIN TRANSACTION: لقطة قبلية للرجوع إليها بالكامل عند أي فشل
            const txWorkingDb = JSON.parse(JSON.stringify(state.db));

            if (state.txDelayMs > 0) {
              await new Promise((r) => setTimeout(r, state.txDelayMs));
            }

            const maybeFail = (stage) => {
              if (state.failNextStage === stage) {
                state.failNextStage = null;
                const err = new Error(`Simulated PostgreSQL failure at stage: ${stage}`);
                err.pgCode = '23514';
                throw err;
              }
            };

            // 1. saas_plans
            maybeFail('saas_plans');
            for (const pl of body.p_plans || []) {
              upsertByIdTenantScoped(txWorkingDb.saas_plans, { ...pl, updated_at: new Date().toISOString() }, false);
            }

            // 2. subscriptions (تشمل cancel_at_period_end, auto_renew, cancelled_at)
            maybeFail('subscriptions');
            for (const s of body.p_subscriptions || []) {
              upsertByIdTenantScoped(txWorkingDb.subscriptions, {
                ...s,
                cancel_at_period_end: Boolean(s.cancel_at_period_end),
                auto_renew: Boolean(s.auto_renew),
                cancelled_at: s.cancelled_at || null,
                created_at: s.created_at || new Date().toISOString(),
              }, true);
            }

            // 3. subscription_payments (مع منع التكرار المعزول لكل مشروع)
            maybeFail('subscription_payments');
            const seenPayIdem = new Set();
            for (const p of body.p_payments || []) {
              const idem = p.idempotency_key ? String(p.idempotency_key).trim() : null;
              if (idem) {
                const key = `${p.project_id}:${idem}`;
                if (seenPayIdem.has(key)) continue;
                seenPayIdem.add(key);
                const existsOther = txWorkingDb.subscription_payments.some(
                  (x) => x.project_id === p.project_id && x.idempotency_key === idem && x.id !== p.id
                );
                if (existsOther) continue;
              }
              upsertByIdTenantScoped(txWorkingDb.subscription_payments, { ...p, idempotency_key: idem }, true);
            }

            // 4. manual_payment_requests (مع منع التكرار المعزول لكل مشروع)
            maybeFail('manual_payment_requests');
            const seenReqIdem = new Set();
            for (const r of body.p_manual_payment_requests || []) {
              const idem = r.idempotency_key ? String(r.idempotency_key).trim() : null;
              if (idem) {
                const key = `${r.project_id}:${idem}`;
                if (seenReqIdem.has(key)) continue;
                seenReqIdem.add(key);
                const existsOther = txWorkingDb.manual_payment_requests.some(
                  (x) => x.project_id === r.project_id && x.idempotency_key === idem && x.id !== r.id
                );
                if (existsOther) continue;
              }
              upsertByIdTenantScoped(txWorkingDb.manual_payment_requests, { ...r, idempotency_key: idem }, true);
            }

            // 5. tenant_usage_metrics (ON CONFLICT (project_id, month_key))
            maybeFail('tenant_usage_metrics');
            for (const uRow of body.p_tenant_usage_metrics || []) {
              const idx = txWorkingDb.tenant_usage_metrics.findIndex(
                (x) => x.project_id === uRow.project_id && x.month_key === uRow.month_key
              );
              const rec = { ...uRow, updated_at: new Date().toISOString() };
              if (idx >= 0) txWorkingDb.tenant_usage_metrics[idx] = { ...txWorkingDb.tenant_usage_metrics[idx], ...rec };
              else txWorkingDb.tenant_usage_metrics.push(rec);
            }

            // 6. audit_logs (project_id IS NULL)
            maybeFail('audit_logs');
            for (const a of body.p_admin_audits || []) {
              if (!txWorkingDb.audit_logs.some((x) => x.id === a.id)) {
                txWorkingDb.audit_logs.push({ ...a, project_id: null, created_at: a.created_at || new Date().toISOString() });
              }
            }

            // 7. activation_vouchers
            maybeFail('activation_vouchers');
            for (const v of body.p_vouchers || []) {
              upsertByIdTenantScoped(txWorkingDb.activation_vouchers, v, false);
            }

            // 8. platform_announcements
            maybeFail('platform_announcements');
            for (const ann of body.p_announcements || []) {
              upsertByIdTenantScoped(txWorkingDb.platform_announcements, ann, false);
            }

            // COMMIT: اعتماد ذري لنسخة العمل بالكامل
            state.db = txWorkingDb;
            return { ok: true, rpc: 'save_complete_system_state_atomic', saved_at: new Date().toISOString() };
          });

          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify(result));
        } catch (txErr) {
          // ROLLBACK تلقائي: state.db لم يتغير على الإطلاق
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ code: txErr.pgCode || 'P0001', message: txErr.message }));
        }
      }

      if (req.method === 'GET' && u.pathname.startsWith('/rest/v1/')) {
        const tbl = u.pathname.replace('/rest/v1/', '');
        if (!state.db[tbl]) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ code: 'PGRST205', message: `Table ${tbl} not found` }));
        }
        let rows = state.db[tbl];
        const eqPid = u.searchParams.get('project_id');
        if (eqPid === 'is.null') rows = rows.filter((r) => r.project_id === null);
        else if (eqPid && eqPid.startsWith('eq.')) rows = rows.filter((r) => r.project_id === eqPid.slice(3));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(rows));
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    url: `http://127.0.0.1:${port}`,
    serviceKey,
    state,
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); }),
  };
}

function buildCompleteSampleState({ tenantId = generateUUID(), suffix = 'v1' } = {}) {
  const subId = generateUUID();
  const payId = generateUUID();
  const reqId = generateUUID();
  const usageId = generateUUID();
  const auditId = generateUUID();
  const voucherId = generateUUID();
  const annId = generateUUID();
  return {
    ids: { tenantId, subId, payId, reqId, usageId, auditId, voucherId, annId },
    payload: {
      subscriptions: {
        planCatalog: {
          basic: {
            id: 'basic',
            name: `الأساسية ${suffix}`,
            pricingStatus: 'published',
            configuredPriceLYD: 45,
            defaultDays: 30,
            trialDays: 7,
            limits: { maxProducts: 80, storefront: true },
            active: true,
          },
        },
        subscriptions: [{
          id: subId,
          tenantId,
          plan: 'basic',
          status: 'active',
          code: `LY-ATOM-${suffix.toUpperCase()}`,
          startsAt: '2026-11-01T00:00:00.000Z',
          expiresAt: '2026-12-01T00:00:00.000Z',
          price: 45,
          paymentMethod: 'موبي كاش',
          cancelAtPeriodEnd: suffix === 'v2',
          autoRenew: suffix !== 'v2',
          cancelledAt: suffix === 'v2' ? '2026-11-27T10:00:00.000Z' : null,
        }],
        payments: [{
          id: payId,
          subscriptionId: subId,
          tenantId,
          amount: 45,
          paymentMethod: 'موبي كاش',
          idempotencyKey: `pay-idem-${suffix}`,
          date: '2026-11-01T00:00:00.000Z',
        }],
        manualPaymentRequests: [{
          id: reqId,
          tenantId,
          plan: 'basic',
          days: 30,
          amountLYD: 45,
          paymentMethod: 'موبي كاش',
          referenceNo: `REF-${suffix}`,
          note: `طلب ${suffix}`,
          status: 'verified',
          idempotencyKey: `mpr-idem-${suffix}`,
          adminNote: 'تم التحقق',
          verifiedAt: '2026-11-01T01:00:00.000Z',
          createdAt: '2026-11-01T00:30:00.000Z',
        }],
        tenantUsageMetrics: [{
          id: usageId,
          tenantId,
          monthKey: '2026-11',
          storageBytes: 8192,
          operationsCount: 25,
          aiTokens: 1200,
          aiCostUSD: 0.004,
          supportMinutes: 10,
          estimatedCostLYD: 3.25,
        }],
        adminAudit: [{
          id: auditId,
          actor: 'admin',
          action: `SYNC_${suffix.toUpperCase()}`,
          targetId: tenantId,
          details: `تفاصيل ${suffix}`,
        }],
        vouchers: [{
          id: voucherId,
          code: `LY-VOUCH-${suffix.toUpperCase()}`,
          plan: 'full',
          days: 30,
          price: 60,
          note: `قسيمة ${suffix}`,
          status: 'used',
          usedByTenantId: tenantId,
          usedAt: '2026-11-02T00:00:00.000Z',
        }],
        announcements: [{
          id: annId,
          title: `إعلان ${suffix}`,
          body: `نص إعلان ${suffix}`,
          tone: 'success',
          active: true,
        }],
      },
    },
  };
}

test('STEP 60.7.2 — العقد البنيوي والأمني لـ Migration 015 (معاملة واحدة، service_role فقط، قفل معاملاتي، بدون ابتلاع أخطاء)', () => {
  const mig15Path = path.resolve(process.cwd(), 'supabase/migrations/015_step60_7_atomic_complete_system_state.sql');
  assert.equal(fs.existsSync(mig15Path), true, 'يجب وجود ملف Migration 015');
  const sql = fs.readFileSync(mig15Path, 'utf8');

  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.save_complete_system_state_atomic\(/);
  assert.match(sql, /PERFORM public\.assert_service_role_caller\('save_complete_system_state_atomic'\)/);
  assert.match(sql, /PERFORM pg_advisory_xact_lock\(hashtext\('complete_system_state_atomic'\)\)/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.save_complete_system_state_atomic.*FROM PUBLIC/s);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.save_complete_system_state_atomic.*FROM anon, authenticated/s);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.save_complete_system_state_atomic.*TO service_role/s);
  assert.doesNotMatch(sql, /EXCEPTION\s+WHEN\s+OTHERS/i, 'ممنوع ابتلاع الأخطاء داخل المعاملة الذرية');

  for (const tbl of [
    'public.saas_plans',
    'public.subscriptions',
    'public.subscription_payments',
    'public.manual_payment_requests',
    'public.tenant_usage_metrics',
    'public.audit_logs',
    'public.activation_vouchers',
    'public.platform_announcements',
  ]) {
    assert.ok(sql.includes(tbl), `يجب أن تغطي الدالة الموحدة الجدول ${tbl}`);
  }
  assert.match(sql, /WHERE public\.subscriptions\.project_id = EXCLUDED\.project_id/);
  assert.match(sql, /WHERE public\.subscription_payments\.project_id = EXCLUDED\.project_id/);
  assert.match(sql, /WHERE public\.manual_payment_requests\.project_id = EXCLUDED\.project_id/);
});

test('STEP 60.7.2 [A & E] — نجاح حفظ جميع البيانات في RPC واحد فقط + إعادة التحميل الكاملة وتطابق جميع الحقول', async () => {
  const mock = await createTransactionalMockSupabase();
  try {
    const adapter = new SupabasePersistenceAdapter({ url: mock.url, serviceRoleKey: mock.serviceKey });
    const sample = buildCompleteSampleState({ suffix: 'a1' });

    const res = await adapter.saveSystemState(sample.payload);
    assert.equal(res.ok, true);
    // إثبات صارم: استدعاء RPC واحد فقط (لا save_system_state_atomic ولا save_saas_system_state_atomic)
    assert.equal(mock.state.rpcCalls.length, 1);
    assert.equal(mock.state.rpcCalls[0].fn, 'save_complete_system_state_atomic');

    // إعادة التحميل والتحقق من كل كيان وحقل
    const reloaded = await adapter.loadSystemState();
    assert.equal(reloaded.subscriptions.planCatalog.basic.name, 'الأساسية a1');
    assert.equal(reloaded.subscriptions.subscriptions.length, 1);
    assert.equal(reloaded.subscriptions.subscriptions[0].autoRenew, true);
    assert.equal(reloaded.subscriptions.subscriptions[0].cancelAtPeriodEnd, false);
    assert.equal(reloaded.subscriptions.payments.length, 1);
    assert.equal(reloaded.subscriptions.payments[0].idempotencyKey, 'pay-idem-a1');
    assert.equal(reloaded.subscriptions.manualPaymentRequests.length, 1);
    assert.equal(reloaded.subscriptions.manualPaymentRequests[0].idempotencyKey, 'mpr-idem-a1');
    assert.equal(reloaded.subscriptions.tenantUsageMetrics.length, 1);
    assert.equal(reloaded.subscriptions.tenantUsageMetrics[0].aiTokens, 1200);
    assert.equal(reloaded.subscriptions.adminAudit.length, 1);
    assert.equal(reloaded.subscriptions.vouchers.length, 1);
    assert.equal(reloaded.subscriptions.announcements.length, 1);
  } finally {
    await mock.close();
  }
});

test('STEP 60.7.2 [B] — فشل حفظ بيانات SaaS في منتصف المعاملة يؤدي إلى ROLLBACK كامل وعدم حفظ أي جزء من النظام الأساسي', async () => {
  const mock = await createTransactionalMockSupabase();
  try {
    const adapter = new SupabasePersistenceAdapter({ url: mock.url, serviceRoleKey: mock.serviceKey });
    const sample = buildCompleteSampleState({ suffix: 'fail_saas' });

    // حقن فشل في منتصف المعاملة عند manual_payment_requests (بعد مرور saas_plans وsubscriptions وsubscription_payments)
    mock.state.failNextStage = 'manual_payment_requests';
    await assert.rejects(
      () => adapter.saveSystemState(sample.payload),
      (err) => err.code === 'SUPABASE_SCHEMA_ERROR' || err.httpStatus === 400
    );

    // إثبات عدم حفظ أي صف في أي جدول (ROLLBACK كامل 100%)
    assert.equal(mock.state.db.saas_plans.length, 0);
    assert.equal(mock.state.db.subscriptions.length, 0);
    assert.equal(mock.state.db.subscription_payments.length, 0);
    assert.equal(mock.state.db.manual_payment_requests.length, 0);
    assert.equal(mock.state.db.tenant_usage_metrics.length, 0);
    assert.equal(mock.state.db.audit_logs.length, 0);
    assert.equal(mock.state.db.activation_vouchers.length, 0);
    assert.equal(mock.state.db.platform_announcements.length, 0);
  } finally {
    await mock.close();
  }
});

test('STEP 60.7.2 [C] — فشل حفظ بيانات النظام الأساسية يمنع حفظ أي بيانات SaaS', async () => {
  const mock = await createTransactionalMockSupabase();
  try {
    const adapter = new SupabasePersistenceAdapter({ url: mock.url, serviceRoleKey: mock.serviceKey });
    const sample = buildCompleteSampleState({ suffix: 'fail_core' });

    // حقن فشل عند activation_vouchers (بعد كتابة saas_plans وmanual_payment_requests وtenant_usage_metrics داخل المعاملة)
    mock.state.failNextStage = 'activation_vouchers';
    await assert.rejects(() => adapter.saveSystemState(sample.payload));

    assert.equal(mock.state.db.saas_plans.length, 0);
    assert.equal(mock.state.db.manual_payment_requests.length, 0);
    assert.equal(mock.state.db.tenant_usage_metrics.length, 0);
    assert.equal(mock.state.db.subscriptions.length, 0);
    assert.equal(mock.state.db.activation_vouchers.length, 0);
  } finally {
    await mock.close();
  }
});

test('STEP 60.7.2 [D & G] — انقطاع الاتصال أثناء الحفظ + بقاء النسخة السابقة (V1) سليمة بالكامل بعد فشل (V2)', async () => {
  const mock = await createTransactionalMockSupabase();
  try {
    const adapter = new SupabasePersistenceAdapter({ url: mock.url, serviceRoleKey: mock.serviceKey });
    const tid = generateUUID();
    const v1 = buildCompleteSampleState({ tenantId: tid, suffix: 'v1' });
    await adapter.saveSystemState(v1.payload);

    // 1. محاولة حفظ V2 مع انقطاع اتصال مفاجئ
    const v2 = buildCompleteSampleState({ tenantId: tid, suffix: 'v2' });
    mock.state.dropNextConnection = true;
    await assert.rejects(
      () => adapter.saveSystemState(v2.payload),
      (err) => err.code === 'SUPABASE_CONNECTION_FAILED' && err.statusCode === 503
    );

    // 2. محاولة حفظ V2 مع فشل في tenant_usage_metrics
    mock.state.failNextStage = 'tenant_usage_metrics';
    await assert.rejects(() => adapter.saveSystemState(v2.payload));

    // التحقق من أن النسخة V1 سليمة 100% دون أي أثر لـ V2
    const loaded = await adapter.loadSystemState();
    assert.equal(loaded.subscriptions.planCatalog.basic.name, 'الأساسية v1');
    assert.equal(loaded.subscriptions.subscriptions.length, 1);
    assert.equal(loaded.subscriptions.subscriptions[0].code, 'LY-ATOM-V1');
    assert.equal(loaded.subscriptions.subscriptions[0].cancelAtPeriodEnd, false);
    assert.equal(loaded.subscriptions.payments.length, 1);
    assert.equal(loaded.subscriptions.payments[0].idempotencyKey, 'pay-idem-v1');
    assert.equal(loaded.subscriptions.vouchers.length, 1);
    assert.equal(loaded.subscriptions.vouchers[0].code, 'LY-VOUCH-V1');
  } finally {
    await mock.close();
  }
});

test('STEP 60.7.2 [F & H & I] — إعادة تشغيل الخادم + طلبات حفظ متزامنة + منع تكرار الدفع وطلب الدفع اليدوي + رفض غير service_role', async () => {
  const mock = await createTransactionalMockSupabase();
  const storage = new SupabasePersistenceAdapter({ url: mock.url, serviceRoleKey: mock.serviceKey });
  // محاكاة تحميل وحفظ مشاريع في الذاكرة لعزل اختبار حالة النظام عن جداول المشاريع
  const tenantMem = new Map();
  storage.loadTenantState = async (tid) => tenantMem.get(tid) || null;
  storage.saveTenantState = async (tid, st) => { tenantMem.set(tid, JSON.parse(JSON.stringify(st))); return { ok: true }; };

  const auth = new AuthService();
  let app = createAppServer({
    storageAdapter: storage,
    authAdapter: auth,
    initialAdmin: { email: 'adm-atom@example.com', password: 'AdminPassword123!' },
  });
  await app.ready;
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  let { port } = app.server.address();

  try {
    // التحقق الأمني: رفض استدعاء save_complete_system_state_atomic بدون service_role
    const unauthRes = await fetch(`${mock.url}/rest/v1/rpc/save_complete_system_state_atomic`, {
      method: 'POST',
      headers: { Authorization: 'Bearer fake-user-jwt', 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_plans: [] }),
    });
    assert.equal(unauthRes.status, 403);

    const admLogin = await httpRequest(port, {
      method: 'POST', path: '/api/auth/login',
      body: { email: 'adm-atom@example.com', password: 'AdminPassword123!' },
    });
    const admTok = admLogin.json.token;

    const regA = await httpRequest(port, {
      method: 'POST', path: '/api/auth/register',
      body: { email: 'owner-a@example.com', password: 'Password123!', name: 'تاجرة أ', projectName: 'مشروع أ' },
    });
    const regB = await httpRequest(port, {
      method: 'POST', path: '/api/auth/register',
      body: { email: 'owner-b@example.com', password: 'Password123!', name: 'تاجرة ب', projectName: 'مشروع ب' },
    });
    const tokA = regA.json.token;
    const tidA = regA.json.user.tenantId;
    const tokB = regB.json.token;
    const tidB = regB.json.user.tenantId;

    // H. طلبات حفظ متزامنة (تعديل باقة + إنشاء قسائم + إنشاء إعلان + طلبات دفع يدوي متزامنة)
    mock.state.txDelayMs = 15;
    const concurrentResults = await Promise.all([
      httpRequest(port, { method: 'PUT', path: '/api/admin/plans/basic', token: admTok, body: { name: 'الأساسية المتزامنة', configuredPriceLYD: 55 } }),
      httpRequest(port, { method: 'POST', path: '/api/admin/vouchers', token: admTok, body: { plan: 'full', days: 30, count: 2, price: 60, note: 'متزامن' } }),
      httpRequest(port, { method: 'POST', path: '/api/admin/announcements', token: admTok, body: { title: 'إعلان متزامن', body: 'اختبار التزامن', tone: 'info' } }),
      // I. إرسال نفس طلب الدفع اليدوي مرتين متزامنتين بنفس idempotencyKey للمستأجر A + نفس المفتاح للمستأجر B
      httpRequest(port, { method: 'POST', path: '/api/subscription/payment-requests', token: tokA, body: { plan: 'basic', days: 30, amountLYD: 55, paymentMethod: 'موبي كاش', referenceNo: 'TX-100', idempotencyKey: 'shared-idem-001' } }),
      httpRequest(port, { method: 'POST', path: '/api/subscription/payment-requests', token: tokA, body: { plan: 'basic', days: 30, amountLYD: 55, paymentMethod: 'موبي كاش', referenceNo: 'TX-100', idempotencyKey: 'shared-idem-001' } }),
      httpRequest(port, { method: 'POST', path: '/api/subscription/payment-requests', token: tokB, body: { plan: 'basic', days: 30, amountLYD: 55, paymentMethod: 'موبي كاش', referenceNo: 'TX-200', idempotencyKey: 'shared-idem-001' } }),
    ]);
    mock.state.txDelayMs = 0;

    for (const r of concurrentResults) {
      assert.ok(r.status === 200 || r.status === 201, `فشل طلب متزامن (${r.status}): ${r.text}`);
    }
    assert.equal(mock.state.maxConcurrentLocks, 1, 'يجب أن يضمن القفل المعاملاتي عدم تداخل معاملتين في وقت واحد');

    // I (الجزء الثاني): إعادة إرسال تجديد اشتراك بنفس idempotencyKey مرتين
    const renew1 = await httpRequest(port, {
      method: 'POST', path: '/api/admin/subscriptions/renew', token: admTok,
      body: { tenantId: tidA, days: 30, amount: 55, paymentMethod: 'موبي كاش', idempotencyKey: 'renew-idem-001' },
    });
    const renew2 = await httpRequest(port, {
      method: 'POST', path: '/api/admin/subscriptions/renew', token: admTok,
      body: { tenantId: tidA, days: 30, amount: 55, paymentMethod: 'موبي كاش', idempotencyKey: 'renew-idem-001' },
    });
    assert.equal(renew1.status, 200);
    assert.equal(renew2.status, 200);

    // التحقق من عدد الطلبات والدفعات في القاعدة: 1 للمستأجر A + 1 للمستأجر B (عزل المستأجرين) ودفعة واحدة فقط لتجديد A
    const mprA = mock.state.db.manual_payment_requests.filter((r) => r.project_id === tidA && r.idempotency_key === 'shared-idem-001');
    const mprB = mock.state.db.manual_payment_requests.filter((r) => r.project_id === tidB && r.idempotency_key === 'shared-idem-001');
    assert.equal(mprA.length, 1, 'ممنوع تكرار طلب الدفع اليدوي لنفس المستأجر ونفس idempotencyKey');
    assert.equal(mprB.length, 1, 'يجب السماح بنفس idempotencyKey لمستأجر آخر');

    const paysA = mock.state.db.subscription_payments.filter((p) => p.project_id === tidA && p.idempotency_key === 'renew-idem-001');
    assert.equal(paysA.length, 1, 'ممنوع تكرار دفعة التجديد لنفس idempotencyKey');

    // F. إعادة تشغيل الخادم بالكامل واستعادة الحالة من القاعدة
    app.server.closeAllConnections?.(); await new Promise((r) => app.server.close(r));
    app = createAppServer({ storageAdapter: storage, authAdapter: auth });
    await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
    port = app.server.address().port;

    // طلب HTTP بعد إعادة التشغيل يضمن اكتمال sysReadyPromise وتحميل الحالة من القاعدة
    const plansAfterRestart = await httpRequest(port, { method: 'GET', path: '/api/admin/plans', token: admTok });
    assert.equal(plansAfterRestart.status, 200);
    assert.equal(app.subs.getPlan('basic').name, 'الأساسية المتزامنة');
    assert.equal(app.subs.vouchers.length, 2);
    assert.equal(app.subs.announcements.length, 1);
    assert.equal(app.subs.manualPaymentRequests.filter((r) => r.tenantId === tidA).length, 1);
    assert.equal(app.subs.manualPaymentRequests.filter((r) => r.tenantId === tidB).length, 1);
    assert.equal(app.subs.payments.filter((p) => p.tenantId === tidA && p.idempotencyKey === 'renew-idem-001').length, 1);
  } finally {
    app.server.closeAllConnections?.(); await new Promise((r) => app.server.close(r));
    await mock.close();
  }
});

test('STEP 83A — عقد Migration 020 (COA + Journal Batches + 3-col FK supplier_returns + 16 RLS + REVOKE FROM PUBLIC + توافق النسخ القديمة)', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { EXPECTED_MIGRATIONS } = await import('../scripts/live-diagnostics.js');
  const { importFullBackup, createEmptyProjectState } = await import('../src/core/migration.js');

  assert.ok(EXPECTED_MIGRATIONS.some((m) => m.version === '020' && m.fileName === '020_coa_journal_batches_and_statements.sql'));
  const mig020Path = path.join(process.cwd(), 'supabase', 'migrations', '020_coa_journal_batches_and_statements.sql');
  assert.equal(fs.existsSync(mig020Path), true);
  const sql = fs.readFileSync(mig020Path, 'utf8');

  // 1. الجداول الأربعة + عمود system_role + المفتاح الأجنبي الثلاثي لمرتجع المورد
  for (const tbl of ['chart_of_accounts', 'journal_batches', 'supplier_returns', 'supplier_advances']) {
    assert.ok(sql.includes(`CREATE TABLE IF NOT EXISTS public.${tbl}`), `يجب وجود الجدول ${tbl}`);
    assert.ok(sql.includes(`ALTER TABLE public.${tbl} ENABLE ROW LEVEL SECURITY`), `يجب تفعيل RLS على ${tbl}`);
  }
  assert.ok(sql.includes('fk_sup_ret_invoice_same_supplier FOREIGN KEY (project_id, supplier_id, purchase_invoice_id)'));
  assert.ok(sql.includes('journal_batch_id IS NULL OR'));

  // 2. 16 سياسة RLS تفصيلية وصفر سياسات FOR ALL
  const createPolicies = sql.match(/^CREATE POLICY\s+\w+\s+ON\s+public\.\w+/gm) || [];
  assert.equal(createPolicies.length, 16, 'يجب وجود 16 سياسة RLS تفصيلية في Migration 020');
  assert.equal(/CREATE POLICY[^\n;]+FOR ALL/i.test(sql), false, 'ممنوع إنشاء أي سياسة FOR ALL في Migration 020');

  // 3. REVOKE ALL FROM PUBLIC لجميع دوال 020 وعدم الاعتماد على GUC
  for (const fn of [
    'coa_prevent_cycle_and_corruption()',
    '_seed_default_coa_internal(UUID)',
    'seed_default_coa_for_project(UUID)',
    '_resolve_system_coa_account(UUID, TEXT, TEXT)',
    'guard_journal_batch_header()',
    'guard_posted_journal_immutable()',
    'check_single_journal_batch_balanced(UUID, UUID)',
    'assert_journal_batch_balanced()',
    'post_journal_batch_atomic(UUID, UUID, UUID)',
    'reverse_journal_batch_atomic(UUID, UUID, UUID, TEXT)',
  ]) {
    assert.ok(sql.includes(`REVOKE ALL ON FUNCTION public.${fn} FROM PUBLIC`), `يجب وجود REVOKE ALL FROM PUBLIC للدالة ${fn}`);
  }
  assert.equal(/request\.jwt\.claim\.role/i.test(sql), false);

  // 4. التوافق العكسي مع استيراد نسخة احتياطية قديمة بلا chartOfAccounts أو journalBatches
  const legacy = createEmptyProjectState('11111111-1111-4111-8111-111111111111', 'مشروع قديم');
  delete legacy.chartOfAccounts;
  delete legacy.journalBatches;
  delete legacy.supplierReturns;
  delete legacy.supplierAdvances;
  const restored = importFullBackup(JSON.stringify(legacy), '11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222');
  assert.ok(Array.isArray(restored.chartOfAccounts));
  assert.ok(Array.isArray(restored.journalBatches));
  assert.ok(Array.isArray(restored.supplierReturns));
  assert.ok(Array.isArray(restored.supplierAdvances));
});

test('STEP 84A — عقد Migration 021 (الفروع والمخازن + Exclusive-Arc + stock_revision بدون GUC + 20 سياسة RLS + توافق النسخ القديمة)', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { EXPECTED_MIGRATIONS } = await import('../scripts/live-diagnostics.js');
  const { importFullBackup, createEmptyProjectState } = await import('../src/core/migration.js');

  assert.ok(EXPECTED_MIGRATIONS.some((m) => m.version === '021' && m.fileName === '021_multi_branch_warehouse_and_transfers.sql'));
  const mig021Path = path.join(process.cwd(), 'supabase', 'migrations', '021_multi_branch_warehouse_and_transfers.sql');
  assert.equal(fs.existsSync(mig021Path), true);
  const sql = fs.readFileSync(mig021Path, 'utf8');

  // 1. الجداول الخمسة + تفعيل RLS + Exclusive-Arc
  for (const tbl of ['branches', 'warehouses', 'warehouse_stock_balances', 'stock_transfers', 'stock_transfer_items']) {
    assert.ok(sql.includes(`CREATE TABLE IF NOT EXISTS public.${tbl}`), `يجب وجود الجدول ${tbl}`);
    assert.ok(sql.includes(`ALTER TABLE public.${tbl} ENABLE ROW LEVEL SECURITY`), `يجب تفعيل RLS على ${tbl}`);
  }
  assert.ok(sql.includes('chk_wsb_exclusive_arc') || sql.includes('inventory_item_id IS NOT NULL'));
  assert.ok(sql.includes('STOCK_REVISION_DIRECT_UPDATE_FORBIDDEN'));
  assert.ok(sql.includes('STOCK_REVISION_NON_MONOTONIC'));

  // 2. 20 سياسة RLS تفصيلية وصفر سياسات FOR ALL
  const createPolicies = sql.match(/^CREATE POLICY\s+\w+\s+ON\s+public\.\w+/gm) || [];
  assert.equal(createPolicies.length, 20, 'يجب وجود 20 سياسة RLS تفصيلية في Migration 021');
  assert.equal(/CREATE POLICY[^\n;]+FOR ALL/i.test(sql), false, 'ممنوع إنشاء أي سياسة FOR ALL في Migration 021');

  // 3. REVOKE ALL FROM PUBLIC لجميع دوال المشغلات الـ 6 وصفر اعتماد على GUC
  for (const fn of [
    'guard_warehouse_stock_revision()',
    'guard_wsb_id_immutable()',
    'bump_wh_rev_on_ins()',
    'bump_wh_rev_on_del()',
    'bump_wh_rev_on_upd()',
    'guard_transfer_items_draft_only()',
  ]) {
    assert.ok(sql.includes(`REVOKE ALL ON FUNCTION public.${fn} FROM PUBLIC`), `يجب وجود REVOKE ALL FROM PUBLIC للدالة ${fn}`);
  }
  assert.equal(/request\.jwt\.claim\.role/i.test(sql), false);

  // 4. التوافق العكسي مع استيراد نسخة احتياطية قديمة بلا branches/warehouses
  const legacy = createEmptyProjectState('11111111-1111-4111-8111-111111111111', 'مشروع قديم');
  delete legacy.branches;
  delete legacy.warehouses;
  delete legacy.warehouseStockBalances;
  delete legacy.stockTransfers;
  const restored = importFullBackup(JSON.stringify(legacy), '11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222');
  assert.ok(Array.isArray(restored.branches));
  assert.ok(Array.isArray(restored.warehouses));
  assert.ok(Array.isArray(restored.warehouseStockBalances));
  assert.ok(Array.isArray(restored.stockTransfers));
});

test('STEP 93 — عقد Migration 022 (جلسات وأسطر الجرد + Exclusive-Arc + RPCs انتقال الجلسة واعتماد الكميات فقط + 8 سياسات RLS + REVOKE anon + توافق النسخ القديمة)', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { EXPECTED_MIGRATIONS } = await import('../scripts/live-diagnostics.js');
  const { importFullBackup, createEmptyProjectState } = await import('../src/core/migration.js');

  assert.ok(EXPECTED_MIGRATIONS.some((m) => m.version === '022' && m.fileName === '022_stock_audit_sessions.sql'));
  const mig022Path = path.join(process.cwd(), 'supabase', 'migrations', '022_stock_audit_sessions.sql');
  assert.equal(fs.existsSync(mig022Path), true);
  const sql = fs.readFileSync(mig022Path, 'utf8');

  // 1. الجدولان + تفعيل RLS + Exclusive-Arc
  for (const tbl of ['inventory_audit_sessions', 'inventory_audit_lines']) {
    assert.ok(sql.includes(`CREATE TABLE IF NOT EXISTS public.${tbl}`), `يجب وجود الجدول ${tbl}`);
    assert.ok(sql.includes(`ALTER TABLE public.${tbl} ENABLE ROW LEVEL SECURITY`), `يجب تفعيل RLS على ${tbl}`);
  }
  assert.ok(sql.includes('chk_audit_line_exclusive_arc'));
  assert.ok(sql.includes('REVOKE ALL ON public.inventory_audit_sessions, public.inventory_audit_lines FROM PUBLIC, anon'));

  // 2. 8 سياسات RLS تفصيلية وصفر FOR ALL + منع DELETE
  const createPolicies = sql.match(/^CREATE POLICY\s+\w+\s+ON\s+public\.\w+/gm) || [];
  assert.equal(createPolicies.length, 8, 'يجب وجود 8 سياسات RLS تفصيلية في Migration 022');
  assert.equal(/CREATE POLICY[^\n;]+FOR ALL/i.test(sql), false, 'ممنوع إنشاء أي سياسة FOR ALL في Migration 022');
  assert.ok(sql.includes('aud_sess_delete_deny') && sql.includes('aud_line_delete_deny'));

  // 3. دوال RPC الـ 3 (الكميات فقط دون قيد مالي + دوال انتقال الجلسة وفق DEC-05)
  assert.ok(sql.includes('CREATE OR REPLACE FUNCTION public.approve_stock_audit_quantities_atomic('));
  assert.ok(sql.includes('CREATE OR REPLACE FUNCTION public.start_inventory_audit_counting_atomic('));
  assert.ok(sql.includes('CREATE OR REPLACE FUNCTION public.submit_inventory_audit_review_atomic('));
  assert.equal(sql.includes('total_loss_lyd'), false, 'اعتماد الكميات لا يرجع total_loss_lyd');
  assert.equal(sql.includes('total_gain_lyd'), false, 'اعتماد الكميات لا يرجع total_gain_lyd');

  // 4. أخطاء RPC الإلزامية الـ 9
  for (const code of [
    'FORBIDDEN_AUDIT_APPROVE',
    'AUDIT_NOT_IN_REVIEW',
    'MAKER_CHECKER_VIOLATION',
    'AUDIT_INCOMPLETE_UNCOUNTED_LINES',
    'AUDIT_PENDING_RECOUNT',
    'STALE_AUDIT_SNAPSHOT',
    'NEGATIVE_STOCK_ON_AUDIT',
    'AUDIT_APPROVAL_MUST_USE_RPC',
    'AUDIT_SESSION_KEYS_IMMUTABLE',
  ]) {
    assert.ok(sql.includes(code), `يجب وجود رمز الخطأ ${code} في Migration 022`);
  }

  // 5. التوافق العكسي للنسخ الاحتياطية القديمة
  const empty = createEmptyProjectState('اختبار 022');
  assert.ok(Array.isArray(empty.stockAuditSessions) && Array.isArray(empty.stockAuditLines));
  const imported = importFullBackup(JSON.stringify({ storeName: 'نسخة قديمة', bookings: [] }));
  assert.ok(Array.isArray(imported.stockAuditSessions) && Array.isArray(imported.stockAuditLines));
});

test('STEP 102 — عقد Migration 023 (الورديات وأحداث النقد والسلال المعلّقة + القيود المركّبة + 12 سياسة RLS + REVOKE PUBLIC/anon + توافق النسخ القديمة)', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { EXPECTED_MIGRATIONS } = await import('../scripts/live-diagnostics.js');
  const { importFullBackup, createEmptyProjectState } = await import('../src/core/migration.js');

  assert.ok(EXPECTED_MIGRATIONS.some((m) => m.version === '023' && m.fileName === '023_pos_shifts_and_held_carts.sql'));
  assert.equal(EXPECTED_MIGRATIONS.length, 23, 'يجب أن يغطي EXPECTED_MIGRATIONS السلسلة الكاملة 001–023');
  const mig023Path = path.join(process.cwd(), 'supabase', 'migrations', '023_pos_shifts_and_held_carts.sql');
  assert.equal(fs.existsSync(mig023Path), true);
  const sql = fs.readFileSync(mig023Path, 'utf8');

  // 1. الجداول الثلاثة + تفعيل RLS + REVOKE FROM PUBLIC, anon
  for (const tbl of ['pos_shifts', 'pos_shift_cash_events', 'pos_held_carts']) {
    assert.ok(sql.includes(`CREATE TABLE IF NOT EXISTS public.${tbl}`), `يجب وجود الجدول ${tbl}`);
    assert.ok(sql.includes(`ALTER TABLE public.${tbl} ENABLE ROW LEVEL SECURITY`), `يجب تفعيل RLS على ${tbl}`);
  }
  assert.ok(sql.includes('REVOKE ALL ON public.pos_shifts, public.pos_shift_cash_events, public.pos_held_carts FROM PUBLIC, anon'));

  // 2. القيود المركّبة والفهارس الجزئية الإلزامية
  for (const constraint of [
    'uq_pos_shifts_project_id_id',
    'uq_pos_shifts_proj_branch_id',
    'fk_pos_shifts_branch',
    'fk_pos_shifts_wh_same_branch',
    'uq_pos_shifts_one_open_per_user',
    'fk_shift_cash_events_shift',
    'uq_shift_cash_events_proj_idem',
    'fk_held_carts_branch',
    'fk_held_carts_shift_same_branch',
    'fk_held_carts_customer',
  ]) {
    assert.ok(sql.includes(constraint), `يجب وجود القيد/الفهرس ${constraint} في Migration 023`);
  }

  // 3. 12 سياسة RLS تفصيلية وصفر FOR ALL + منع التعديل والحذف المباشر على الورديات وأحداث النقد
  const createPolicies = sql.match(/^CREATE POLICY\s+\w+\s+ON\s+public\.\w+/gm) || [];
  assert.equal(createPolicies.length, 12, 'يجب وجود 12 سياسة RLS تفصيلية في Migration 023');
  assert.equal(/CREATE POLICY[^\n;]+FOR ALL/i.test(sql), false, 'ممنوع إنشاء أي سياسة FOR ALL في Migration 023');
  for (const pol of [
    'pos_shifts_select', 'pos_shifts_insert', 'pos_shifts_update_deny', 'pos_shifts_delete_deny',
    'pos_cash_ev_select', 'pos_cash_ev_insert_deny', 'pos_cash_ev_update_deny', 'pos_cash_ev_delete_deny',
    'pos_held_select', 'pos_held_insert', 'pos_held_update', 'pos_held_delete',
  ]) {
    assert.ok(sql.includes(`CREATE POLICY ${pol}`), `يجب وجود السياسة ${pol}`);
  }

  // 4. التوافق العكسي للنسخ الاحتياطية القديمة
  const empty = createEmptyProjectState('اختبار 023');
  assert.ok(Array.isArray(empty.posShifts) && Array.isArray(empty.posShiftCashEvents) && Array.isArray(empty.posHeldCarts));
  const imported = importFullBackup(JSON.stringify({ storeName: 'نسخة قديمة', bookings: [] }));
  assert.ok(Array.isArray(imported.posShifts) && Array.isArray(imported.posShiftCashEvents) && Array.isArray(imported.posHeldCarts));
});
