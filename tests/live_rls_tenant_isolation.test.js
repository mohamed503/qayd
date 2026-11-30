/**
 * اختبار سلوكي معزول لـ RLS وعزل المستأجرين على بيئة Supabase تجريبية (STEP 60.7.3)
 *
 * تنبيه أمان إلزامي:
 * - لا يُشغَّل هذا الاختبار على قاعدة الإنتاج (Production) إطلاقاً.
 * - يتطلب موافقة صريحة عبر متغيري البيئة:
 *     RUN_LIVE_RLS_ISOLATION_TESTS=1
 *     ALLOW_STAGING_WRITE_TESTS=YES_NON_PRODUCTION
 * - يختبر: Tenant A vs Tenant B عبر SELECT / INSERT / UPDATE / DELETE / RPC ومنع ترقية الصلاحيات.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createAppServer } from '../server/index.js';
import { SupabasePersistenceAdapter } from '../server/storage.js';
import { SupabaseAuthAdapter } from '../src/core/supabase-auth.js';
import { generateUUID } from '../src/core/money.js';

const RUN_RLS = process.env.RUN_LIVE_RLS_ISOLATION_TESTS === '1';
const EXPLICIT_STAGING_ACK = process.env.ALLOW_STAGING_WRITE_TESTS === 'YES_NON_PRODUCTION';
const IS_PROD_ENV = String(process.env.NODE_ENV || '').toLowerCase() === 'production'
  || String(process.env.SUPABASE_ENV || '').toLowerCase() === 'production';

const SUPABASE_URL = String(process.env.SUPABASE_URL || '').trim().replace(/\/$/, '');
const SUPABASE_ANON_KEY = String(process.env.SUPABASE_ANON_KEY || '').trim();
const SUPABASE_SERVICE_ROLE_KEY = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
const HAS_CREDS = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY && SUPABASE_SERVICE_ROLE_KEY);

function reqJson(port, { method = 'GET', urlPath, token = null, body = null } = {}) {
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
        try { json = raw ? JSON.parse(raw) : null; } catch {}
        resolve({ status: res.statusCode, json, text: raw });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function restCall(pathAndQuery, { method = 'GET', token, body = null, prefer = null } = {}) {
  const headers = {
    apikey: SUPABASE_ANON_KEY,
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
  if (prefer) headers.Prefer = prefer;
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${pathAndQuery}`, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined,
  });
  const text = await res.text().catch(() => '');
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch {}
  return { status: res.status, ok: res.ok, json, text };
}

test('STEP 60.7.3 [STAGING LIVE RLS] اختبار عزل المستأجرين السلوكي (Tenant A vs Tenant B: SELECT/INSERT/UPDATE/DELETE/RPC)', async (t) => {
  if (IS_PROD_ENV) {
    assert.fail('BLOCKED: ممنوع تشغيل اختبار الكتابة السلوكي لـ RLS على بيئة production!');
  }
  if (!RUN_RLS || !EXPLICIT_STAGING_ACK) {
    t.skip(
      'NOT TESTED — يتطلب موافقة صريحة وبيئة اختبار مخصصة فقط: '
      + 'RUN_LIVE_RLS_ISOLATION_TESTS=1 ALLOW_STAGING_WRITE_TESTS=YES_NON_PRODUCTION npm run test:rls-live'
    );
    return;
  }
  if (!HAS_CREDS) {
    t.skip(
      'NOT VERIFIABLE — متغيرات SUPABASE_URL وSUPABASE_ANON_KEY وSUPABASE_SERVICE_ROLE_KEY غير مضبوطة في بيئة الاختبار.'
    );
    return;
  }

  const storage = new SupabasePersistenceAdapter({ url: SUPABASE_URL, serviceRoleKey: SUPABASE_SERVICE_ROLE_KEY });
  const auth = new SupabaseAuthAdapter({ url: SUPABASE_URL, anonKey: SUPABASE_ANON_KEY, serviceRoleKey: SUPABASE_SERVICE_ROLE_KEY });
  const app = createAppServer({ storageAdapter: storage, authAdapter: auth });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const { port } = app.server.address();

  const tag = `rls_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  let userA = null;
  let userB = null;

  try {
    // 1. إنشاء مستأجرين مستقلين بالكامل (Tenant A & Tenant B)
    const regA = await reqJson(port, {
      method: 'POST', urlPath: '/api/auth/register',
      body: { name: 'مستأجر A', email: `${tag}_a@example.com`, password: 'RlsPassword123!', projectName: `مشروع A ${tag}` },
    });
    const regB = await reqJson(port, {
      method: 'POST', urlPath: '/api/auth/register',
      body: { name: 'مستأجر B', email: `${tag}_b@example.com`, password: 'RlsPassword123!', projectName: `مشروع B ${tag}` },
    });
    assert.equal(regA.status, 201, `فشل إنشاء Tenant A: ${regA.text}`);
    assert.equal(regB.status, 201, `فشل إنشاء Tenant B: ${regB.text}`);

    userA = regA.json.user;
    userB = regB.json.user;
    const tokA = regA.json.token;
    const tokB = regB.json.token;

    // 2. زرع بيانات حقيقية في Tenant A وTenant B
    const prodA = await reqJson(port, { method: 'POST', urlPath: '/api/products', token: tokA, body: { name: 'منتج سري A', price: 40 } });
    const prodB = await reqJson(port, { method: 'POST', urlPath: '/api/products', token: tokB, body: { name: 'منتج سري B', price: 75 } });
    assert.equal(prodA.status, 201);
    assert.equal(prodB.status, 201);

    const reqPayB = await reqJson(port, {
      method: 'POST', urlPath: '/api/subscription/payment-requests', token: tokB,
      body: { plan: 'basic', days: 30, amountLYD: 45, paymentMethod: 'موبي كاش', referenceNo: `REF-${tag}` },
    });
    assert.equal(reqPayB.status, 201);

    // 3. اختبار SELECT عبر المستأجرين: A لا يرى أي صف لـ B في الجداول المعزولة (والعكس)
    for (const [tbl, col] of [
      ['projects', 'id'],
      ['products', 'project_id'],
      ['subscriptions', 'project_id'],
      ['manual_payment_requests', 'project_id'],
    ]) {
      const aReadsB = await restCall(`${tbl}?${col}=eq.${userB.tenantId}&select=id`, { token: tokA });
      assert.ok(
        aReadsB.status === 401 || aReadsB.status === 403 || (aReadsB.ok && Array.isArray(aReadsB.json) && aReadsB.json.length === 0),
        `خرق RLS (SELECT): مستخدم A قرأ بيانات B في جدول ${tbl}!`
      );
      const bReadsA = await restCall(`${tbl}?${col}=eq.${userA.tenantId}&select=id`, { token: tokB });
      assert.ok(
        bReadsA.status === 401 || bReadsA.status === 403 || (bReadsA.ok && Array.isArray(bReadsA.json) && bReadsA.json.length === 0),
        `خرق RLS (SELECT): مستخدم B قرأ بيانات A في جدول ${tbl}!`
      );
    }

    // 4. اختبار INSERT غير مصرح به: A يحاول إدراج منتج وطلب دفع باسم Tenant B
    const aInsertProdB = await restCall('products', {
      method: 'POST', token: tokA,
      body: { id: generateUUID(), project_id: userB.tenantId, name: 'منتج مخترق', price_lyd: 1 },
    });
    assert.ok(aInsertProdB.status >= 400, `خرق RLS (INSERT): مستخدم A أدرج منتجاً في مشروع B (status=${aInsertProdB.status})`);

    const aInsertPayReqB = await restCall('manual_payment_requests', {
      method: 'POST', token: tokA,
      body: { id: generateUUID(), project_id: userB.tenantId, plan_id: 'full', days: 30, amount_lyd: 1, payment_method: 'موبي كاش', status: 'pending_verification' },
    });
    assert.ok(aInsertPayReqB.status >= 400, `خرق RLS (INSERT): مستخدم A أدرج طلب دفع لمشروع B (status=${aInsertPayReqB.status})`);

    // 5. اختبار UPDATE غير مصرح به: A يحاول تعديل منتج ومشروع B
    const aPatchProdB = await restCall(`products?id=eq.${prodB.json.product.id}`, {
      method: 'PATCH', token: tokA, prefer: 'return=representation',
      body: { name: 'تم التعديل من A' },
    });
    assert.ok(
      aPatchProdB.status >= 400 || (Array.isArray(aPatchProdB.json) && aPatchProdB.json.length === 0),
      `خرق RLS (UPDATE): مستخدم A عدّل منتج B!`
    );

    // 6. اختبار DELETE غير مصرح به: A يحاول حذف منتج B
    const aDelProdB = await restCall(`products?id=eq.${prodB.json.product.id}`, {
      method: 'DELETE', token: tokA, prefer: 'return=representation',
    });
    assert.ok(
      aDelProdB.status >= 400 || (Array.isArray(aDelProdB.json) && aDelProdB.json.length === 0),
      `خرق RLS (DELETE): مستخدم A حذف منتج B!`
    );
    // التحقق بـ service_role أن منتج B ما زال سليماً وباسمه الأصلي
    const verifyB = await storage.loadTenantState(userB.tenantId);
    assert.equal(verifyB.menuItems.length, 1);
    assert.equal(verifyB.menuItems[0].name, 'منتج سري B');

    // 7. اختبار RPC المحمية: رفض استدعاء الدوال الذرية بمفتاح مستخدم عادي
    for (const rpcFn of [
      'save_complete_system_state_atomic',
      'save_tenant_snapshot_atomic',
      'save_saas_system_state_atomic',
      'save_system_state_atomic',
    ]) {
      const rpcTry = await restCall(`rpc/${rpcFn}`, { method: 'POST', token: tokA, body: {} });
      assert.ok(rpcTry.status === 401 || rpcTry.status === 403, `خرق صلاحيات RPC: مستخدم A استدعى ${rpcFn} (status=${rpcTry.status})`);
    }
  } finally {
    app.server.closeAllConnections?.();
    await new Promise((r) => app.server.close(r));
    if (userA) await auth.rollbackUserRegistration(userA.id, userA.tenantId).catch(() => {});
    if (userB) await auth.rollbackUserRegistration(userB.id, userB.tenantId).catch(() => {});
  }
});
