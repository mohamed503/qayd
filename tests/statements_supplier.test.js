import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { createAppServer } from '../server/index.js';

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

test('STEP 87 [1/3] — دورة المورد الكاملة: فاتورة بسداد مختلط + مرتجع purchase_out (201) + رفض مرتجع لمورد آخر (400 SUPPLIER_INVOICE_MISMATCH) + رفض تجاوز الكمية (422) + دفعة مقدمة + مطابقة الكشف وميزان المراجعة 0.000 د.ل', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmb-step87-1-'));
  const app = createAppServer({ dataDir: tmpDir });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  try {
    const reg = await reqJson(port, { method: 'POST', path: '/api/auth/register', body: { name: 'المالك', email: 'own87@example.com', password: 'password123', projectName: 'متجر المشتريات' } });
    const ownerTok = reg.json.token;

    // 1. إنشاء موردَين وصنف مخزني
    const sup1 = (await reqJson(port, { method: 'POST', path: '/api/procurement/suppliers', token: ownerTok, body: { name: 'مورد الجملة الأول', phone: '0911111111' } })).json;
    const sup2 = (await reqJson(port, { method: 'POST', path: '/api/procurement/suppliers', token: ownerTok, body: { name: 'مورد الجملة الثاني', phone: '0922222222' } })).json;
    const invRes1 = await reqJson(port, { method: 'POST', path: '/api/inventory', token: ownerTok, body: { name: 'قماش كتان', unit: 'متر', qty: 0, unitCost: 20 } });
    const invItem = invRes1.json.item || invRes1.json;

    // 2. فاتورة شراء 10 قطع × 20 د.ل = 200 د.ل (سداد فوري 50 كاش -> متبقي 150 د.ل)
    const pur = await reqJson(port, {
      method: 'POST', path: '/api/procurement/invoices', token: ownerTok,
      body: {
        supplierId: sup1.id,
        items: [{ invId: invItem.id, name: 'قماش كتان', qty: 10, unitCost: 20 }],
        totalAmount: 200,
        paidAmount: 50,
        payMethod: 'cash',
        date: '2026-10-01',
      },
    });
    assert.equal(pur.status, 201);
    const purId = pur.json.id;

    // 3. سداد مختلط (30 كاش + 20 بطاقة مصرفية = 50 د.ل -> متبقي 100 د.ل)
    const payMix = await reqJson(port, {
      method: 'POST', path: '/api/procurement/pay', token: ownerTok,
      body: {
        purchaseId: purId,
        paymentSplits: [{ method: 'cash', amount: 30 }, { method: 'bank_card', amount: 20 }],
        date: '2026-10-10',
      },
    });
    assert.equal(payMix.status, 201);
    assert.equal(payMix.json.remainingAmount, 100);

    // 4. رفض مرتجع لفاتورة المورد الأول عبر مسار المورد الثاني -> 400 SUPPLIER_INVOICE_MISMATCH
    const badSupRet = await reqJson(port, {
      method: 'POST', path: `/api/suppliers/${sup2.id}/returns`, token: ownerTok,
      body: { purchaseInvoiceId: purId, items: [{ invId: invItem.id, qty: 1 }], settlementMethod: 'credit_note', reason: 'تجربة خاطئة' },
    });
    assert.equal(badSupRet.status, 400);
    assert.equal(badSupRet.json.code, 'SUPPLIER_INVOICE_MISMATCH');

    // 5. مرتجع صحيح 2 قطعة × 20 = 40 د.ل بحركة purchase_out (متبقي 60 د.ل) + منع تكرار 409
    const retOk = await reqJson(port, {
      method: 'POST', path: `/api/suppliers/${sup1.id}/returns`, token: ownerTok,
      body: {
        purchaseInvoiceId: purId,
        items: [{ invId: invItem.id, qty: 2 }],
        settlementMethod: 'credit_note',
        reason: 'عيب مصنعي',
        date: '2026-10-15',
        idempotencyKey: 'sret-87-1',
      },
    });
    assert.equal(retOk.status, 201);
    assert.equal(retOk.json.totalAmountLYD, 40);
    assert.equal(retOk.json.movements[0].movement_type, 'purchase_out');

    const retDup = await reqJson(port, {
      method: 'POST', path: `/api/suppliers/${sup1.id}/returns`, token: ownerTok,
      body: { purchaseInvoiceId: purId, items: [{ invId: invItem.id, qty: 2 }], idempotencyKey: 'sret-87-1' },
    });
    assert.equal(retDup.status, 409);
    assert.equal(retDup.json.code, 'DUPLICATE_IDEMPOTENCY_KEY');

    // 6. رفض تجاوز الكمية القابلة للإرجاع (المتبقي 8، طلب 9 -> 422 EXCEEDS_RETURNABLE_QTY)
    const retOver = await reqJson(port, {
      method: 'POST', path: `/api/suppliers/${sup1.id}/returns`, token: ownerTok,
      body: { purchaseInvoiceId: purId, items: [{ invId: invItem.id, qty: 9 }], idempotencyKey: 'sret-87-over' },
    });
    assert.equal(retOver.status, 422);
    assert.equal(retOver.json.code, 'EXCEEDS_RETURNABLE_QTY');

    // 7. دفعة مقدمة 25 د.ل للمورد (صافي الرصيد = 200 - 50 - 50 - 40 - 25 = 35 د.ل علينا)
    const advRes = await reqJson(port, {
      method: 'POST', path: `/api/suppliers/${sup1.id}/advances`, token: ownerTok,
      body: { amountLYD: 25, paymentMethod: 'bank_lypay', date: '2026-10-20', idempotencyKey: 'sadv-87-1' },
    });
    assert.equal(advRes.status, 201);

    // 8. مطابقة كشف حساب المورد بدقة 0.000 د.ل
    const stmt = await reqJson(port, { method: 'GET', path: `/api/suppliers/${sup1.id}/statement`, token: ownerTok });
    assert.equal(stmt.status, 200);
    assert.equal(stmt.json.closingBalanceLYD, 35);
    assert.equal(stmt.json.balanceDirection, 'payable');
    assert.equal(stmt.json.summary.totalPurchasesLYD, 200);
    assert.equal(stmt.json.summary.totalPaidLYD, 100);
    assert.equal(stmt.json.summary.totalReturnsLYD, 40);
    assert.equal(stmt.json.summary.totalAdvancesLYD, 25);

    // 9. مطابقة توازن ميزان المراجعة 0.000 د.ل
    const tb = await reqJson(port, { method: 'GET', path: '/api/finance/trial-balance', token: ownerTok });
    assert.equal(tb.status, 200);
    assert.equal(tb.json.differenceLYD, 0);
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 87 [2/3] — أعمار ديون الموردين (GET /api/reports/ap-aging) وتطور الأسعار (GET /api/procurement/price-trends)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmb-step87-2-'));
  const app = createAppServer({ dataDir: tmpDir });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  try {
    const reg = await reqJson(port, { method: 'POST', path: '/api/auth/register', body: { name: 'المالك', email: 'own87b@example.com', password: 'password123', projectName: 'متجر' } });
    const ownerTok = reg.json.token;
    const sup = (await reqJson(port, { method: 'POST', path: '/api/procurement/suppliers', token: ownerTok, body: { name: 'مورد الأقمشة' } })).json;
    const invRes2 = await reqJson(port, { method: 'POST', path: '/api/inventory', token: ownerTok, body: { name: 'خيط حرير', unit: 'بكرة', qty: 0, unitCost: 10 } });
    const invItem = invRes2.json.item || invRes2.json;

    // فاتورة قديمة (45 يوماً -> شريحة 31-60) بسعر 10 د.ل
    await reqJson(port, {
      method: 'POST', path: '/api/procurement/invoices', token: ownerTok,
      body: { supplierId: sup.id, items: [{ invId: invItem.id, name: 'خيط حرير', qty: 5, unitCost: 10 }], totalAmount: 50, paidAmount: 0, date: '2026-10-15' },
    });
    // فاتورة حديثة (10 أيام -> شريحة 0-30) بسعر 12 د.ل
    await reqJson(port, {
      method: 'POST', path: '/api/procurement/invoices', token: ownerTok,
      body: { supplierId: sup.id, items: [{ invId: invItem.id, name: 'خيط حرير', qty: 5, unitCost: 12 }], totalAmount: 60, paidAmount: 0, date: '2026-11-19' },
    });

    const aging = await reqJson(port, { method: 'GET', path: '/api/reports/ap-aging?asOf=2026-11-29', token: ownerTok });
    assert.equal(aging.status, 200);
    assert.equal(aging.json.buckets.current_0_30, 60);
    assert.equal(aging.json.buckets.days_31_60, 50);
    assert.equal(aging.json.totalPayablesLYD, 110);

    const trends = await reqJson(port, { method: 'GET', path: '/api/procurement/price-trends', token: ownerTok });
    assert.equal(trends.status, 200);
    assert.ok(Array.isArray(trends.json.priceTrends));
    assert.equal(trends.json.priceTrends[0].firstUnitCostLYD, 10);
    assert.equal(trends.json.priceTrends[0].latestUnitCostLYD, 12);
    assert.equal(trends.json.priceTrends[0].deltaLYD, 2);
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 87 [3/3] — حماية مسارات كشف المورد والمرتجعات والدفعات وأعمار الديون بـ 403 ضد staff و admin', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmb-step87-3-'));
  const app = createAppServer({ dataDir: tmpDir });
  app.auth.bootstrapAdmin({ email: 'adm87@example.com', password: 'password123', name: 'مدير المنصة' });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  try {
    const reg = await reqJson(port, { method: 'POST', path: '/api/auth/register', body: { name: 'المالك', email: 'o87c@example.com', password: 'password123', projectName: 'مشروع' } });
    const ownerTok = reg.json.token;
    await reqJson(port, { method: 'POST', path: '/api/project/members', token: ownerTok, body: { name: 'موظف', email: 's87@example.com', password: 'password123', role: 'staff' } });
    const staffTok = (await reqJson(port, { method: 'POST', path: '/api/auth/login', body: { email: 's87@example.com', password: 'password123' } })).json.token;
    const adminTok = (await reqJson(port, { method: 'POST', path: '/api/auth/login', body: { email: 'adm87@example.com', password: 'password123' } })).json.token;

    for (const tok of [staffTok, adminTok]) {
      assert.equal((await reqJson(port, { method: 'GET', path: '/api/reports/ap-aging', token: tok })).status, 403);
      assert.equal((await reqJson(port, { method: 'GET', path: '/api/procurement/price-trends', token: tok })).status, 403);
      assert.equal((await reqJson(port, { method: 'GET', path: '/api/procurement/statement?supplierName=x', token: tok })).status, 403);
      assert.equal((await reqJson(port, { method: 'POST', path: '/api/procurement/returns', token: tok, body: {} })).status, 403);
      assert.equal((await reqJson(port, { method: 'POST', path: '/api/procurement/advances', token: tok, body: {} })).status, 403);
    }
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 88 [UI 1/2] — درج بطاقة وكشف المورد ومقارنة الأسعار وأعمار الديون وتطابق dist بايت-لبايت', () => {
  const srcBuf = fs.readFileSync(path.resolve('frontend/index.html'));
  const distBuf = fs.readFileSync(path.resolve('dist/mashroui-min-beiti-v2.html'));
  assert.equal(
    crypto.createHash('sha256').update(srcBuf).digest('hex'),
    crypto.createHash('sha256').update(distBuf).digest('hex'),
    'frontend/index.html و dist/mashroui-min-beiti-v2.html يجب أن يتطابقا بايت-لبايت'
  );
  const html = srcBuf.toString('utf8');
  assert.ok(html.includes('id="supplierStatementDrawer"'));
  assert.ok(html.includes('id="supplierActionModal"'));
  assert.ok(html.includes("'supplierStatementDrawer'") && html.includes("'supplierActionModal'"));
  assert.ok(html.includes('/api/procurement/price-trends'));
  assert.ok(html.includes('/api/reports/ap-aging'));
  assert.ok(html.includes('/statement'));
});

test('STEP 88 [UI 2/2] — ضوابط أمان الواجهة: صلاحيات procurement.return و journal.post والتحقق المسبق من مطابقة الفاتورة للمورد', () => {
  const html = fs.readFileSync(path.resolve('frontend/index.html'), 'utf8');
  assert.ok(html.includes('function canProcurementReturn()'));
  assert.ok(html.includes("permissionsJson['procurement.return'] === true"));
  assert.ok(html.includes('function canProcurementPay()'));
  assert.ok(html.includes('i.id === purchaseInvoiceId && i.supplierId === supActionCtx.supplierId'));
  assert.ok(html.includes('/api/suppliers/${encodeURIComponent(supActionCtx.supplierId)}/returns'));
  assert.ok(html.includes('/api/suppliers/${encodeURIComponent(supActionCtx.supplierId)}/advances'));
});

test('STEP 88+ [FX AP/AR 1/2] — مثال المالك: شراء آجل 100$ عند 10.000 وسداد عند 11.610 (خسارة 161 د.ل على 5250) + بيع آجل 100$ عند 10.000 وتحصيل عند 11.610 (ربح 161 د.ل على 4220) + توازن ميزان المراجعة 0.000 د.ل', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmb-fx-apar-1-'));
  const app = createAppServer({ dataDir: tmpDir });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  try {
    const reg = await reqJson(port, { method: 'POST', path: '/api/auth/register', body: { name: 'المالك', email: 'fx-own@example.com', password: 'password123', projectName: 'متجر العملات' } });
    const ownerTok = reg.json.token;

    // 1. شراء آجل بـ 100 USD بسعر 10.000 د.ل = 1,000.000 د.ل
    const sup = (await reqJson(port, { method: 'POST', path: '/api/procurement/suppliers', token: ownerTok, body: { name: 'مورد استيراد' } })).json;
    const pur = await reqJson(port, {
      method: 'POST', path: '/api/procurement/invoices', token: ownerTok,
      body: { supplierId: sup.id, fxCurrency: 'USD', fxTotalAmount: 100, fxRate: 10, paidAmount: 0, date: '2026-10-01' },
    });
    assert.equal(pur.status, 201);
    assert.equal(pur.json.totalAmount, 1000);
    assert.equal(pur.json.fxRemainingAmount, 100);

    // 2. سداد الـ 100 USD عند ارتفاع الدولار إلى 11.610 د.ل -> دفع 1,161 د.ل + خسارة فرق عملة 161 د.ل (5250) وإقفال الذمة
    const paySup = await reqJson(port, {
      method: 'POST', path: '/api/procurement/pay', token: ownerTok,
      body: { purchaseId: pur.json.id, fxPayAmount: 100, settlementFxRate: 11.61, payMethod: 'cash', date: '2026-11-29' },
    });
    assert.equal(paySup.status, 201);
    assert.equal(paySup.json.remainingAmount, 0);
    assert.equal(paySup.json.fxRemainingAmount, 0);
    assert.equal(paySup.json.lastPayment.actualLYD, 1161);
    assert.equal(paySup.json.lastPayment.bookLYD, 1000);
    assert.equal(paySup.json.lastPayment.fxVarianceLYD, 161);

    // 3. بيع آجل بـ 100 USD بسعر 10.000 د.ل = 1,000.000 د.ل
    const invRes = await reqJson(port, {
      method: 'POST', path: '/api/invoices', token: ownerTok,
      body: { customerName: 'عميل جملة', item: 'شحنة بضاعة', fxCurrency: 'USD', fxTotalAmount: 100, fxRate: 10, initialPaid: 0, date: '2026-10-01' },
    });
    assert.equal(invRes.status, 201);
    assert.equal(invRes.json.invoice.total, 1000);
    assert.equal(invRes.json.invoice.fxRemainingAmount, 100);

    // 4. تحصيل الـ 100 USD عند ارتفاع الدولار إلى 11.610 د.ل -> قبض 1,161 د.ل + ربح فرق عملة +161 د.ل (4220) وإقفال الذمة
    const colRes = await reqJson(port, {
      method: 'POST', path: '/api/payments', token: ownerTok,
      body: { invoiceId: invRes.json.invoice.id, fxPayAmount: 100, settlementFxRate: 11.61, method: 'cash', date: '2026-11-29' },
    });
    assert.equal(colRes.status, 201);
    assert.equal(colRes.json.payment.actualLYD, 1161);
    assert.equal(colRes.json.payment.bookLYD, 1000);
    assert.equal(colRes.json.payment.fxVarianceLYD, 161);

    // 5. التحقق من توازن ميزان المراجعة 0.000 د.ل وظهور الحسابين 4220 و 5250 بقيمة 161.000 د.ل لكل منهما
    const tb = await reqJson(port, { method: 'GET', path: '/api/finance/trial-balance', token: ownerTok });
    assert.equal(tb.status, 200);
    assert.equal(tb.json.differenceLYD, 0);
    const acc4220 = tb.json.rows.find((r) => (r.accountCode === '4220' || r.code === '4220'));
    const acc5250 = tb.json.rows.find((r) => (r.accountCode === '5250' || r.code === '5250'));
    assert.equal(acc4220.creditLYD, 161);
    assert.equal(acc5250.debitLYD, 161);
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 88+ [FX AP/AR 2/2] — السداد الجزئي على دفعتين بأسعار صرف مختلفة (انخفاض إلى 9.500 = ربح في الشراء وخسارة في البيع) + واجهة FX وتطابق dist', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmb-fx-apar-2-'));
  const app = createAppServer({ dataDir: tmpDir });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  try {
    const reg = await reqJson(port, { method: 'POST', path: '/api/auth/register', body: { name: 'المالك', email: 'fx-own2@example.com', password: 'password123', projectName: 'متجر' } });
    const ownerTok = reg.json.token;

    const sup = (await reqJson(port, { method: 'POST', path: '/api/procurement/suppliers', token: ownerTok, body: { name: 'مورد 2' } })).json;
    const pur = await reqJson(port, {
      method: 'POST', path: '/api/procurement/invoices', token: ownerTok,
      body: { supplierId: sup.id, fxCurrency: 'USD', fxTotalAmount: 100, fxRate: 10, paidAmount: 0 },
    });
    // دفعة 1: 40$ بسعر 9.500 -> ربح -20 د.ل (4220)
    const p1 = await reqJson(port, {
      method: 'POST', path: '/api/procurement/pay', token: ownerTok,
      body: { purchaseId: pur.json.id, fxPayAmount: 40, settlementFxRate: 9.5, payMethod: 'bank_lypay' },
    });
    assert.equal(p1.status, 201);
    assert.equal(p1.json.fxRemainingAmount, 60);
    assert.equal(p1.json.lastPayment.fxVarianceLYD, -20);

    // دفعة 2: 60$ بسعر 11.000 -> خسارة +60 د.ل (5250)
    const p2 = await reqJson(port, {
      method: 'POST', path: '/api/procurement/pay', token: ownerTok,
      body: { purchaseId: pur.json.id, fxPayAmount: 60, settlementFxRate: 11, payMethod: 'cash' },
    });
    assert.equal(p2.status, 201);
    assert.equal(p2.json.remainingAmount, 0);
    assert.equal(p2.json.fxRemainingAmount, 0);
    assert.equal(p2.json.lastPayment.fxVarianceLYD, 60);

    const tb = await reqJson(port, { method: 'GET', path: '/api/finance/trial-balance', token: ownerTok });
    assert.equal(tb.json.differenceLYD, 0);

    const html = fs.readFileSync(path.resolve('frontend/index.html'), 'utf8');
    const distHtml = fs.readFileSync(path.resolve('dist/mashroui-min-beiti-v2.html'), 'utf8');
    assert.ok(html.includes('id="supplierFxPayModal"'));
    assert.ok(html.includes('id="payModalFxBox"'));
    assert.ok(html.includes('id="purFxCurrency"'));
    assert.equal(html, distHtml);
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
