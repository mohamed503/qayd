import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { createAppServer } from '../server/index.js';
import { PAYMENT_ACCOUNTS, normalizePaymentAccount } from '../src/core/treasury.js';
import { resolveAccountForOperation } from '../src/core/coa.js';

function reqJson(port, { method = 'GET', path: urlPath = '/', token = null, body = null, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : null;
    const req = http.request({
      hostname: '127.0.0.1', port, path: urlPath, method,
      headers: {
        ...(payload !== null ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
    }, (res) => {
      let data = ''; res.on('data', (c) => { data += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(data); } catch {} resolve({ status: res.statusCode, json }); });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

test('STEP 85 [1/3] — 7 بنود COD + الرصيد الموقّع السالب (DEC-08: payable بدون Math.max(0)) + التسوية الجزئية + منع التكرار 409', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmb-step85-1-'));
  const app = createAppServer({ dataDir: tmpDir });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  try {
    const reg = await reqJson(port, { method: 'POST', path: '/api/auth/register', body: { name: 'المالك', email: 'own85@example.com', password: 'password123', projectName: 'متجر التوصيل' } });
    const ownerTok = reg.json.token;

    // 1. إضافة شركة توصيل
    const pRes = await reqJson(port, { method: 'POST', path: '/api/logistics/partners', token: ownerTok, body: { name: 'فانكس ليبيا', phone: '0910000001', defaultShipFee: 10, returnFee: 15 } });
    assert.equal(pRes.status, 201);
    const partnerId = pRes.json.id;

    // 2. تسجيل طلبية مسلّمة بقيمة 200 د.ل عبر الشركة
    const ord = await reqJson(port, { method: 'POST', path: '/api/orders', token: ownerTok, body: { customer: 'زبون 1', phone: '0920000001', items: 'حقيبة', total: 200, deliveryFee: 10, courier: 'فانكس ليبيا', status: 'delivered' } });
    assert.equal(ord.status, 201);
    await reqJson(port, { method: 'POST', path: `/api/orders/${ord.json.order.id}/deliver`, token: ownerTok, body: { collectRemaining: false } });

    // 3. الرصيد قبل التسوية: +200 (receivable = لنا عند الشركة)
    const bal1 = await reqJson(port, { method: 'GET', path: `/api/logistics/partners/${partnerId}/balance`, token: ownerTok });
    assert.equal(bal1.status, 200);
    assert.equal(bal1.json.signedBalanceLYD, 200);
    assert.equal(bal1.json.balanceDirection, 'receivable');

    // 4. تسوية جزئية 120 د.ل مع Idempotency-Key -> يبقى +80 (receivable)، وإعادة الإرسال تُرفض بـ 409
    const set1 = await reqJson(port, {
      method: 'POST', path: '/api/logistics/settlements', token: ownerTok,
      body: { partnerId, amountLYD: 120, method: 'cash', idempotencyKey: 'settle-85-1' },
    });
    assert.equal(set1.status, 201);

    const setDup = await reqJson(port, {
      method: 'POST', path: '/api/logistics/settlements', token: ownerTok,
      body: { partnerId, amountLYD: 120, method: 'cash', idempotencyKey: 'settle-85-1' },
    });
    assert.equal(setDup.status, 409);
    assert.equal(setDup.json.code, 'DUPLICATE_IDEMPOTENCY_KEY');

    const bal2 = await reqJson(port, { method: 'GET', path: `/api/logistics/partners/${partnerId}/balance`, token: ownerTok });
    assert.equal(bal2.json.signedBalanceLYD, 80);
    assert.equal(bal2.json.balanceDirection, 'receivable');

    // 5. تسوية إضافية + رسوم مرتجع 45 د.ل تجعل الرصيد سالباً (-45.000 د.ل = علينا للشركة — DEC-08!)
    const set2 = await reqJson(port, {
      method: 'POST', path: '/api/logistics/settlements', token: ownerTok,
      body: { partnerId, amountLYD: 80, returnFees: 45, method: 'bank_lypay', idempotencyKey: 'settle-85-2' },
    });
    assert.equal(set2.status, 201);

    const stmt = await reqJson(port, { method: 'GET', path: `/api/logistics/partners/${partnerId}/statement`, token: ownerTok });
    assert.equal(stmt.status, 200);
    assert.equal(stmt.json.signedBalanceLYD, -45);
    assert.equal(stmt.json.balanceDirection, 'payable');
    assert.equal(Object.keys(stmt.json.items7).length, 7);
    assert.equal(stmt.json.items7.codCollectedLYD, 200);
    assert.equal(stmt.json.items7.settledCashLYD, 200);
    assert.equal(stmt.json.items7.returnFeesLYD, 45);
    assert.equal(stmt.json.items7.signedBalanceLYD, -45);
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 85 [2/3] — مؤشرات أداء التوصيل (GET /api/logistics/performance) ورفض المبلغ غير الصالح بـ 400 INVALID_SETTLEMENT_AMOUNT', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmb-step85-2-'));
  const app = createAppServer({ dataDir: tmpDir });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  try {
    const reg = await reqJson(port, { method: 'POST', path: '/api/auth/register', body: { name: 'المالك', email: 'own85b@example.com', password: 'password123', projectName: 'متجر' } });
    const ownerTok = reg.json.token;
    const pRes = await reqJson(port, { method: 'POST', path: '/api/logistics/partners', token: ownerTok, body: { name: 'درب السبيل' } });
    const partnerId = pRes.json.id;

    const badSettle = await reqJson(port, { method: 'POST', path: '/api/logistics/settlements', token: ownerTok, body: { partnerId, amountLYD: -10, method: 'cash' } });
    assert.equal(badSettle.status, 400);
    assert.equal(badSettle.json.code, 'INVALID_SETTLEMENT_AMOUNT');

    const perf = await reqJson(port, { method: 'GET', path: '/api/logistics/performance', token: ownerTok });
    assert.equal(perf.status, 200);
    assert.ok(Array.isArray(perf.json.couriers));
    assert.equal(perf.json.couriers[0].courierName, 'درب السبيل');
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 85 [3/3] — حماية كشوف وأداء وتسويات التوصيل بـ 403 ضد staff و admin', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmb-step85-3-'));
  const app = createAppServer({ dataDir: tmpDir });
  app.auth.bootstrapAdmin({ email: 'adm85@example.com', password: 'password123', name: 'مدير المنصة' });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  try {
    const reg = await reqJson(port, { method: 'POST', path: '/api/auth/register', body: { name: 'المالك', email: 'o85c@example.com', password: 'password123', projectName: 'مشروع' } });
    const ownerTok = reg.json.token;
    await reqJson(port, { method: 'POST', path: '/api/project/members', token: ownerTok, body: { name: 'موظف', email: 's85@example.com', password: 'password123', role: 'staff' } });
    const staffTok = (await reqJson(port, { method: 'POST', path: '/api/auth/login', body: { email: 's85@example.com', password: 'password123' } })).json.token;
    const adminTok = (await reqJson(port, { method: 'POST', path: '/api/auth/login', body: { email: 'adm85@example.com', password: 'password123' } })).json.token;

    for (const tok of [staffTok, adminTok]) {
      assert.equal((await reqJson(port, { method: 'GET', path: '/api/logistics/performance', token: tok })).status, 403);
      assert.equal((await reqJson(port, { method: 'GET', path: '/api/logistics/statement?courierName=x', token: tok })).status, 403);
      assert.equal((await reqJson(port, { method: 'POST', path: '/api/logistics/settlements', token: tok, body: { courierName: 'x', amountLYD: 10 } })).status, 403);
    }
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 86 [1/2] — واجهة كشف التوصيل ونافذة التسوية الجزئية (DEC-08) وتطابق بايت-لبايت مع dist', () => {
  const srcPath = path.resolve('frontend/index.html');
  const distPath = path.resolve('dist/mashroui-min-beiti-v2.html');
  const srcBuf = fs.readFileSync(srcPath);
  const distBuf = fs.readFileSync(distPath);

  const srcHash = crypto.createHash('sha256').update(srcBuf).digest('hex');
  const distHash = crypto.createHash('sha256').update(distBuf).digest('hex');
  assert.equal(srcHash, distHash, 'frontend/index.html و dist/mashroui-min-beiti-v2.html يجب أن يتطابقا بايت-لبايت');

  const html = srcBuf.toString('utf8');
  assert.ok(!html.includes('تسوية للكاش'), 'يجب إزالة زر التسوية القديم (تسوية للكاش)');
  assert.ok(!html.includes('Math.max(0, roundLYD(c.due - c.settled, 3))'), 'يجب إزالة Math.max(0,...) عن رصيد شركة التوصيل التزاماً بـ DEC-08');
  assert.ok(html.includes('id="courierStatementDrawer"'), 'درج كشف حساب شركة التوصيل مطلوب');
  assert.ok(html.includes('id="courierSettleModal"'), 'نافذة التسوية الجزئية مطلوبة');
  assert.ok(html.includes('id="csItems7Grid"'), 'شبكة بنود COD السبعة مطلوبة');
  assert.ok(html.includes('id="csTransactionsBody"'), 'جدول حركات الكشف مطلوب');
  assert.ok(html.includes('id="csetReceiptBox"'), 'صندوق إيصال التسوية مطلوب');
  assert.ok(html.includes("'courierStatementDrawer'") && html.includes("'courierSettleModal'"), 'يجب تسجيل النوافذ الجديدة في MODAL_IDS');
  assert.ok(html.includes("label: 'لنا'") && html.includes("label: 'علينا'") && html.includes("label: 'مسوّى'"), 'يجب إظهار شارات الاتجاه (لنا/علينا/مسوّى)');
});

test('STEP 86 [2/2] — ضوابط أمان الواجهة: صلاحية logistics.settle وتوليد Idempotency-Key ومعالجة 409', () => {
  const html = fs.readFileSync(path.resolve('frontend/index.html'), 'utf8');
  assert.ok(html.includes('function canLogisticsSettle()'), 'دالة فحص صلاحية logistics.settle مطلوبة');
  assert.ok(html.includes("permissionsJson['logistics.settle'] === true"), 'يجب التحقق الصريح من صلاحية logistics.settle');
  assert.ok(html.includes("if (acc.role === 'admin') return false;"), 'يجب منع admin من التسوية المالية');
  assert.ok(html.includes('function generateCourierSettleIdemKey('), 'توليد Idempotency-Key مطلوب لكل تسوية');
  assert.ok(html.includes("apiCall('/api/logistics/settlements'"), 'يجب ربط التسوية بمسار POST /api/logistics/settlements');
  assert.ok(html.includes('err.status === 409') && html.includes('DUPLICATE_IDEMPOTENCY_KEY'), 'يجب معالجة 409 عند تكرار التسوية');
  assert.ok(html.includes('/api/logistics/partners/${encodeURIComponent(activeCourierStatementCtx.partnerId)}/statement'), 'يجب ربط الكشف بمسار /api/logistics/partners/:id/statement');
});

test('STEP 86+ — قناة الدفع (بطاقة مصرفية bank_card) مرتبطة بحساب 1124 في دليل الحسابات وموجودة في الواجهة وdist', () => {
  assert.ok(PAYMENT_ACCOUNTS.bank_card, 'يجب وجود bank_card في PAYMENT_ACCOUNTS');
  assert.equal(PAYMENT_ACCOUNTS.bank_card.name, 'بطاقة مصرفية');
  assert.equal(normalizePaymentAccount('بطاقة مصرفية'), 'bank_card');
  assert.equal(normalizePaymentAccount('بطاقة تداول'), 'pos_tadawul');
  const st = {};
  assert.equal(resolveAccountForOperation(st, 'bank_card'), '1124');
  assert.equal(resolveAccountForOperation(st, 'bank_lypay'), '1120');
  const html = fs.readFileSync(path.resolve('frontend/index.html'), 'utf8');
  const distHtml = fs.readFileSync(path.resolve('dist/mashroui-min-beiti-v2.html'), 'utf8');
  assert.ok(html.includes('value="bank_card">بطاقة مصرفية</option>'));
  assert.equal(html, distHtml);
});

test('STEP 86+ [Unified Channels 1/2] — الترقيم الموحّد (CH-01..CH-08) + إضافة شيك مصرفي بحساب 1125 + حذف قناة افتراضية بلا عمليات + رفض حذف قناة عليها عمليات (409) + توازن ميزان المراجعة', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmb-pch-1-'));
  const app = createAppServer({ dataDir: tmpDir });
  app.auth.bootstrapAdmin({ email: 'adm-pch@example.com', password: 'password123', name: 'مدير المنصة' });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  try {
    const reg = await reqJson(port, { method: 'POST', path: '/api/auth/register', body: { name: 'المالك', email: 'own-pch@example.com', password: 'password123', projectName: 'متجر القنوات' } });
    const ownerTok = reg.json.token;
    await reqJson(port, { method: 'POST', path: '/api/project/members', token: ownerTok, body: { name: 'موظف', email: 'st-pch@example.com', password: 'password123', role: 'staff' } });
    const staffTok = (await reqJson(port, { method: 'POST', path: '/api/auth/login', body: { email: 'st-pch@example.com', password: 'password123' } })).json.token;
    const adminTok = (await reqJson(port, { method: 'POST', path: '/api/auth/login', body: { email: 'adm-pch@example.com', password: 'password123' } })).json.token;

    // 1. استعراض القائمة الموحّدة CH-01..CH-07
    const list1 = await reqJson(port, { method: 'GET', path: '/api/treasury/channels', token: ownerTok });
    assert.equal(list1.status, 200);
    assert.equal(list1.json.channels.length, 7);
    assert.equal(list1.json.channels[0].code, 'CH-01');
    assert.equal(list1.json.channels[6].code, 'CH-07');
    assert.equal(list1.json.nextCode, 'CH-08');

    // 2. إضافة «شيك مصرفي» بإنشاء حساب فرعي تلقائي 1125 وربطه بالدليل
    const addRes = await reqJson(port, {
      method: 'POST', path: '/api/treasury/channels', token: ownerTok,
      body: { name: 'شيك مصرفي', type: 'liquid', coaMode: 'auto' },
    });
    assert.equal(addRes.status, 201);
    assert.equal(addRes.json.code, 'CH-08');
    assert.equal(addRes.json.coaAccountCode, '1125');
    const chequeId = addRes.json.id;

    // 3. تعديل قناة افتراضية (CH-03 بطاقة مصرفية) وإعادة تسميتها
    const updRes = await reqJson(port, {
      method: 'PATCH', path: '/api/treasury/channels/bank_card', token: ownerTok,
      body: { name: 'بطاقة فيزا / ماستركارد', coaAccountCode: '1124' },
    });
    assert.equal(updRes.status, 200);
    assert.equal(updRes.json.name, 'بطاقة فيزا / ماستركارد');

    // 4. حذف قناة افتراضية لا تندرج تحتها عمليات (wallet_sadad) -> 200 OK
    const delFree = await reqJson(port, { method: 'DELETE', path: '/api/treasury/channels/wallet_sadad', token: ownerTok });
    assert.equal(delFree.status, 200);
    assert.equal(delFree.json.deleted, true);

    // 5. تنفيذ تحويل داخلي إلى «شيك مصرفي» -> يترحّل قيد مزدوج على 1125 ويمنع حذفها بـ 409 CHANNEL_HAS_TRANSACTIONS
    const trf = await reqJson(port, {
      method: 'POST', path: '/api/treasury/transfer', token: ownerTok,
      body: { fromAccount: 'cash', toAccount: chequeId, amount: 150 },
    });
    assert.equal(trf.status, 201);

    const delUsed = await reqJson(port, { method: 'DELETE', path: `/api/treasury/channels/${encodeURIComponent(chequeId)}`, token: ownerTok });
    assert.equal(delUsed.status, 409);
    assert.equal(delUsed.json.code, 'CHANNEL_HAS_TRANSACTIONS');

    // تعطيل القناة ذات العمليات مسموح بدلاً من الحذف
    const disUsed = await reqJson(port, {
      method: 'PATCH', path: `/api/treasury/channels/${encodeURIComponent(chequeId)}`, token: ownerTok,
      body: { isActive: false },
    });
    assert.equal(disUsed.status, 200);
    assert.equal(disUsed.json.isActive, false);

    // 6. توازن ميزان المراجعة بفارق 0.000 د.ل
    const tb = await reqJson(port, { method: 'GET', path: '/api/finance/trial-balance', token: ownerTok });
    assert.equal(tb.status, 200);
    assert.equal(tb.json.differenceLYD, 0);

    // 7. حماية 403 ضد staff و admin
    for (const tok of [staffTok, adminTok]) {
      assert.equal((await reqJson(port, { method: 'POST', path: '/api/treasury/channels', token: tok, body: { name: 'غير مصرح' } })).status, 403);
      assert.equal((await reqJson(port, { method: 'DELETE', path: '/api/treasury/channels/wallet_mobicash', token: tok })).status, 403);
    }
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 86+ [Unified Channels 2/2] — واجهة إدارة القنوات الموحّدة (#paymentChannelsModal) في frontend/index.html وتطابق dist بايت-لبايت', () => {
  const srcBuf = fs.readFileSync(path.resolve('frontend/index.html'));
  const distBuf = fs.readFileSync(path.resolve('dist/mashroui-min-beiti-v2.html'));
  assert.equal(
    crypto.createHash('sha256').update(srcBuf).digest('hex'),
    crypto.createHash('sha256').update(distBuf).digest('hex')
  );
  const html = srcBuf.toString('utf8');
  assert.ok(html.includes('id="paymentChannelsModal"'));
  assert.ok(html.includes("'paymentChannelsModal'"));
  assert.ok(html.includes('id="openPaymentChannelsModalBtn"'));
  assert.ok(html.includes('function syncAllPaymentChannelSelects()'));
  assert.ok(html.includes('data-pch-edit') && html.includes('data-pch-toggle') && html.includes('data-pch-delete'));
});
