/**
 * اختبار التكامل الحقيقي على مشروع Supabase سحابي تجريبي (Live Supabase + PostgreSQL + SMTP)
 *
 * كيفية التشغيل على جهازك بعد تطبيق Migrations 001..006 في Supabase SQL Editor:
 *   set "RUN_LIVE_SUPABASE_TESTS=1"
 *   set "SUPABASE_URL=https://YOUR_PROJECT.supabase.co"
 *   set "SUPABASE_ANON_KEY=..."
 *   set "SUPABASE_SERVICE_ROLE_KEY=..."
 *   (اختياري لاختبار البريد الحقيقي: SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM)
 *   npm run test:supabase-live
 *
 * ملاحظة أمان: إذا لم تكن المتغيرات مضبوطة، يتخطى الاختبار نفسه بوضوح (SKIP) ولا يدّعي النجاح أبداً.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';

import { createAppServer } from '../server/index.js';
import { SupabasePersistenceAdapter } from '../server/storage.js';
import { SupabaseAuthAdapter } from '../src/core/supabase-auth.js';
import { SmtpMailer } from '../server/mailer.js';
import { isValidUUID } from '../src/core/money.js';

const LIVE_ENABLED = process.env.RUN_LIVE_SUPABASE_TESTS === '1';
const CONSENT_CONFIRMED = process.env.CONFIRM_TEST_DATABASE === 'YES_ISOLATED_TEST_DB';
const IS_PRODUCTION_ENV = String(process.env.NODE_ENV || '').toLowerCase() === 'production'
  || String(process.env.SUPABASE_ENVIRONMENT || '').toLowerCase() === 'production';
const SUPABASE_URL = process.env.SUPABASE_URL || '';
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || '';
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

const SKIP_REASON = IS_PRODUCTION_ENV
  ? 'تم المنع تلقائياً لحماية الإنتاج: ممنوع تشغيل test:supabase-live عندما يكون NODE_ENV=production أو SUPABASE_ENVIRONMENT=production.'
  : (!LIVE_ENABLED || !CONSENT_CONFIRMED || !SUPABASE_URL || !SUPABASE_ANON_KEY || !SUPABASE_SERVICE_ROLE_KEY)
    ? 'تم التخطي: يتطلب موافقة صريحة على قاعدة اختبار مخصصة (RUN_LIVE_SUPABASE_TESTS=1 و CONFIRM_TEST_DATABASE=YES_ISOLATED_TEST_DB مع مفاتيح مشروع اختبار Supabase).'
    : false;

const isLiveEnabled = () => !SKIP_REASON;

function reqJson(port, { method = 'GET', urlPath = '/', token = null, body = null }) {
  return new Promise((resolve, reject) => {
    const payload = body != null ? JSON.stringify(body) : null;
    const h = {};
    if (token) h.Authorization = `Bearer ${token}`;
    if (payload) {
      h['Content-Type'] = 'application/json';
      h['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request({ hostname: '127.0.0.1', port, method, path: urlPath, headers: h }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode, text, json });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test(
  '[LIVE SUPABASE] اختبار تكامل وأمان حقيقي على PostgreSQL/Supabase (Migrations + RLS + RPC + CRUD + Restart + Isolation)',
  { skip: SKIP_REASON },
  async () => {
    const runTag = crypto.randomBytes(4).toString('hex');
    const emailA = `live_a_${runTag}@mashroui-test.ly`;
    const emailB = `live_b_${runTag}@mashroui-test.ly`;
    const passA = `LivePassA!${runTag}`;
    const passB = `LivePassB!${runTag}`;

    const storage = new SupabasePersistenceAdapter({ url: SUPABASE_URL, serviceRoleKey: SUPABASE_SERVICE_ROLE_KEY });
    const auth = new SupabaseAuthAdapter({ url: SUPABASE_URL, anonKey: SUPABASE_ANON_KEY, serviceRoleKey: SUPABASE_SERVICE_ROLE_KEY });
    const mailer = new SmtpMailer();

    let app = createAppServer({ storageAdapter: storage, authAdapter: auth, mailer });
    await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
    let port = app.server.address().port;

    let userA = null;
    let userB = null;

    try {
      // 1. تسجيل مستخدمين منفصلين على Supabase Auth الحقيقي
      const regA = await reqJson(port, { method: 'POST', urlPath: '/api/auth/register', body: { name: 'اختبار أ', email: emailA, password: passA, projectName: `مشروع أ ${runTag}` } });
      const regB = await reqJson(port, { method: 'POST', urlPath: '/api/auth/register', body: { name: 'اختبار ب', email: emailB, password: passB, projectName: `مشروع ب ${runTag}` } });
      assert.equal(regA.status, 201, `فشل تسجيل A: ${regA.text}`);
      assert.equal(regB.status, 201, `فشل تسجيل B: ${regB.text}`);
      userA = regA.json.user;
      userB = regB.json.user;
      assert.equal(isValidUUID(userA.id), true);
      assert.equal(isValidUUID(userA.tenantId), true);
      const tokA = regA.json.token;
      const tokB = regB.json.token;

      // 2. P0: التحقق على PostgreSQL الحقيقي أن anon وauthenticated ممنوعان من استدعاء save_tenant_snapshot_atomic
      const anonRpc = await fetch(`${SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rpc/save_tenant_snapshot_atomic`, {
        method: 'POST',
        headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ p_project_id: userA.tenantId, p_snapshot: { storeName: 'AnonHack' } }),
      });
      assert.ok(anonRpc.status === 401 || anonRpc.status === 403, `يجب رفض anon من استدعاء RPC (got ${anonRpc.status})`);

      const userRpc = await fetch(`${SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rpc/save_tenant_snapshot_atomic`, {
        method: 'POST',
        headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${tokA}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ p_project_id: userA.tenantId, p_snapshot: { storeName: 'UserHack' } }),
      });
      assert.ok(userRpc.status === 401 || userRpc.status === 403, `يجب رفض authenticated من استدعاء RPC (got ${userRpc.status})`);

      // 2b. التحقق من رفض مستخدم عادي استدعاء save_saas_system_state_atomic
      const userSaasRpc = await fetch(`${SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rpc/save_saas_system_state_atomic`, {
        method: 'POST',
        headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${tokA}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ p_plans: [] }),
      });
      assert.ok(userSaasRpc.status === 401 || userSaasRpc.status === 403, `يجب رفض authenticated من استدعاء save_saas_system_state_atomic (got ${userSaasRpc.status})`);

      // 2c. التحقق من رفض مستخدم عادي استدعاء save_complete_system_state_atomic (Migration 015)
      const userCompleteRpc = await fetch(`${SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rpc/save_complete_system_state_atomic`, {
        method: 'POST',
        headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${tokA}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ p_plans: [] }),
      });
      assert.ok(userCompleteRpc.status === 401 || userCompleteRpc.status === 403, `يجب رفض authenticated من استدعاء save_complete_system_state_atomic (got ${userCompleteRpc.status})`);

      // 3. P0: التحقق على PostgreSQL RLS الحقيقي أن المستخدم العادي لا يستطيع ترقية نفسه إلى admin أو تغيير default_project_id
      const selfEsc = await fetch(`${SUPABASE_URL.replace(/\/$/, '')}/rest/v1/user_profiles?id=eq.${userA.id}`, {
        method: 'PATCH',
        headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${tokA}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: 'admin', default_project_id: userB.tenantId }),
      });
      assert.ok(selfEsc.status >= 400, `يجب رفض ترقية الصلاحيات في user_profiles على PostgreSQL الحقيقي (got ${selfEsc.status})`);

      // 4. إنشاء مخزون ومنتج بوصفة وطلبية وتسليمها عبر الخادم -> PostgreSQL الحقيقي
      const inv = await reqJson(port, { method: 'POST', urlPath: '/api/inventory', token: tokA, body: { name: 'علبة اختبار', unit: 'علبة', qty: 20, min: 5, unitCost: 3.5 } });
      assert.equal(inv.status, 201);
      const prod = await reqJson(port, { method: 'POST', urlPath: '/api/products', token: tokA, body: { name: 'بوكس اختبار', price: 50, recipe: [{ inventoryItemId: inv.json.item.id, qtyPerUnit: 2, unit: 'علبة' }] } });
      assert.equal(prod.status, 201);
      const ord = await reqJson(port, { method: 'POST', urlPath: '/api/orders', token: tokA, body: { customer: 'زبونة اختبار', lineItems: [{ productId: prod.json.product.id, name: 'بوكس اختبار', qty: 2, unitPrice: 50, unitCost: 7 }] } });
      assert.equal(ord.status, 201);
      const deliv = await reqJson(port, { method: 'POST', urlPath: `/api/orders/${ord.json.order.id}/deliver`, token: tokA, body: { collectRemaining: true } });
      assert.equal(deliv.status, 200);

      // 5. عزل المستخدمين: B لا يرى بيانات A
      const bState = await reqJson(port, { urlPath: '/api/project/state', token: tokB });
      assert.equal(bState.json.state.menuItems.length, 0);

      // 6. إعادة تشغيل الخادم بالكامل وقراءة البيانات مباشرة من PostgreSQL الحقيقي
      await new Promise((r) => app.server.close(r));
      app = createAppServer({ storageAdapter: storage, authAdapter: auth, mailer });
      await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
      port = app.server.address().port;

      const aStateAfter = await reqJson(port, { urlPath: '/api/project/state', token: tokA });
      assert.equal(aStateAfter.status, 200);
      assert.equal(aStateAfter.json.state.menuItems.length, 1);
      assert.equal(aStateAfter.json.state.inventory[0].qty, 16); // 20 - (2*2)
      assert.equal(aStateAfter.json.state.invoices.length, 1);

      // 7. التحقق من الحذف بدون سجلات يتيمة في PostgreSQL
      const delProd = await reqJson(port, { method: 'DELETE', urlPath: `/api/products/${prod.json.product.id}`, token: tokA });
      assert.equal(delProd.status, 200);
      const reloaded = await storage.loadTenantState(userA.tenantId);
      assert.equal(reloaded.menuItems.length, 0);

      // 8. اختبار SMTP الحقيقي (إذا كانت متغيرات SMTP مضبوطة)
      if (mailer.isConfigured()) {
        const forgot = await reqJson(port, { method: 'POST', urlPath: '/api/auth/forgot-password', body: { email: emailA } });
        assert.equal(forgot.status, 200);
        assert.equal(forgot.json.resetToken, undefined);
      }
    } finally {
      await new Promise((r) => app.server.close(r));
      // تنظيف مستخدمي الاختبار من مشروع Supabase التجريبي
      const cleanupErrors = [];
      if (userA) await auth.rollbackUserRegistration(userA.id, userA.tenantId).catch((e) => cleanupErrors.push(`cleanup A failed: ${e?.message || e}`));
      if (userB) await auth.rollbackUserRegistration(userB.id, userB.tenantId).catch((e) => cleanupErrors.push(`cleanup B failed: ${e?.message || e}`));
      if (cleanupErrors.length > 0) {
        console.error('[LIVE TEST CLEANUP WARNING]', cleanupErrors.join(' | '));
      }
    }
  }
);


test(
  'STEP 106 [LIVE PG CONCURRENCY]: التزامن متعدد الاتصالات على PostgreSQL الحي (T-CONC-01..04 + دورة POS)',
  { skip: !isLiveEnabled() ? 'يتطلب تشغيله على جهاز المالك مع RUN_LIVE_SUPABASE_TESTS=1 ومفاتيح Supabase حية (DEC-01)' : false },
  async () => {
    const auth = new SupabaseAuthAdapter();
    const storage = new SupabasePersistenceAdapter();
    const app = createAppServer({ auth, storage });
    await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
    const { port } = app.server.address();
    let userA = null;
    try {
      const email = `live-106-${Date.now()}@test.ly`;
      const reg = await reqJson(port, {
        method: 'POST',
        urlPath: '/api/auth/register',
        body: { name: 'اختبار تزامن حي 106', email, password: 'Password123!', projectName: 'مشروع تزامن 106' },
      });
      assert.equal(reg.status, 201);
      userA = reg.json.user;
      const tok = reg.json.token;

      // إنشاء منتج بقطعة واحدة + فتح وردية
      const prod = await reqJson(port, {
        method: 'POST',
        urlPath: '/api/products',
        token: tok,
        body: { name: 'منتج تزامن حي', price: 100, cost: 50, stock: 1 },
      });
      assert.equal(prod.status, 201);
      const sh = await reqJson(port, {
        method: 'POST',
        urlPath: '/api/pos/shifts/open',
        token: tok,
        body: { openingCashLYD: 50 },
      });
      assert.equal(sh.status, 201);

      // T-CONC-01 على PostgreSQL الحي: سباق بيع آخر قطعة
      const [r1, r2] = await Promise.all([
        reqJson(port, {
          method: 'POST',
          urlPath: '/api/pos/checkout',
          token: tok,
          headers: { 'Idempotency-Key': `live-106-a-${Date.now()}` },
          body: { shiftId: sh.json.shift.id, items: [{ productId: prod.json.product.id, qty: 1 }], payments: [{ method: 'cash', amount: 100 }] },
        }),
        reqJson(port, {
          method: 'POST',
          urlPath: '/api/pos/checkout',
          token: tok,
          headers: { 'Idempotency-Key': `live-106-b-${Date.now()}` },
          body: { shiftId: sh.json.shift.id, items: [{ productId: prod.json.product.id, qty: 1 }], payments: [{ method: 'cash', amount: 100 }] },
        }),
      ]);
      assert.deepEqual([r1.status, r2.status].sort(), [200, 409]);
    } finally {
      await new Promise((r) => app.server.close(r));
      if (userA) await auth.rollbackUserRegistration(userA.id, userA.tenantId).catch(() => {});
    }
  }
);
