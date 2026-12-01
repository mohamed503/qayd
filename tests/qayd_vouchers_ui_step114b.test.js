// F14: السندات — ما لا يغطيه step112 وr1–r4: حمولة نموذج الواجهة نفسها على خادم حقيقي، وسند الصرف عبر HTTP،
// وتوزيع FIFO لفواتير الموردين مع الملغاة والعملة الأخرى، ورفض لا يترك أثراً.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createAppServer } from '../server/index.js';
import { createEmptyProjectState } from '../src/core/migration.js';
import { createPaymentVoucher, queryJournalBook } from '../src/core/accounting-vouchers.js';

function call(port, method, reqPath, token, body) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const req = http.request({ hostname: '127.0.0.1', port, path: reqPath, method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}) } }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(data); } catch { /* ليس JSON */ } resolve({ status: res.statusCode, json }); });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function withServer(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qayd-114b-'));
  const app = createAppServer({ dataDir: dir });
  await new Promise((r) => { app.server.listen(0, '127.0.0.1', r); });
  const { port } = app.server.address();
  try {
    const reg = await call(port, 'POST', '/api/auth/register', null, { name: 'مالك', email: `o-${crypto.randomUUID().slice(0, 8)}@qayd.ly`, password: 'Password123!', projectName: 'سندات' });
    assert.equal(reg.status, 201);
    await fn(port, reg.json.token);
  } finally {
    app.server.closeAllConnections?.();
    await new Promise((r) => { app.server.close(r); });
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** يقتطع من الواجهة تعبير العنوان والحمولة كما يُرسلان، ويقيّمه بقيم الحقول. */
function formRequest(fields) {
  const html = fs.readFileSync('frontend/index.html', 'utf8');
  const start = html.indexOf("const endpoint = vMode === 'receipt'");
  const end = html.indexOf("if (typeof authToken !== 'undefined'", start);
  assert.ok(start > 0 && end > start, 'نموذج السند موجود في الواجهة');
  const names = Object.keys(fields);
  return new Function(...names, `${html.slice(start, end)}; return { endpoint, payload };`)(...names.map((n) => fields[n]));
}
const FIELDS = { vMode: 'receipt', vPartnerId: '', vPayeeName: 'بقالة النور', vTreasury: '1110', vCounterAcc: '1130', vAmount: '200', vCurrency: 'USD', vRate: '5', vCostCenter: 'CC-MAIN', vNote: 'دفعة' };

test('STEP 114B [1/4]: حمولة نموذج القبض كما ترسلها الواجهة تُرحَّل قيداً متوازناً بالمبلغ والحساب والعملة المختارة', async () => {
  await withServer(async (port, token) => {
    const { endpoint, payload } = formRequest(FIELDS);
    assert.equal(endpoint, '/api/accounting/vouchers/receipt');
    const r = await call(port, 'POST', endpoint, token, payload);
    assert.equal(r.status, 201);
    const { voucher, journal } = r.json;
    assert.deepEqual([voucher.type, voucher.amount, voucher.currency, voucher.exchangeRate, voucher.amountLYD, voucher.customerName, voucher.note], ['receipt', 200, 'USD', 5, 1000, 'بقالة النور', 'دفعة']);
    assert.deepEqual([voucher.treasuryAccountCode, voucher.creditAccountCode, voucher.hasOverpayment], ['1110', '1130', true]);
    assert.deepEqual([journal.totalDebit, journal.totalCredit], [1000, 1000]);
    // الدينار يتجاهل خانة سعر الصرف القديمة في النموذج
    const lyd = formRequest({ ...FIELDS, vCurrency: 'LYD', vRate: '5', vAmount: '30' });
    assert.equal((await call(port, 'POST', lyd.endpoint, token, lyd.payload)).json.voucher.amountLYD, 30);
  });
});

test('STEP 114B [2/4]: حمولة نموذج الصرف تُرحَّل عبر HTTP بالحسابين في مكانهما الصحيح ولا تنقلب', async () => {
  await withServer(async (port, token) => {
    const { endpoint, payload } = formRequest({ ...FIELDS, vMode: 'payment', vPayeeName: 'مورد الأقمشة', vCounterAcc: '2110', vTreasury: '1120', vAmount: '40.5', vCurrency: 'LYD' });
    assert.equal(endpoint, '/api/accounting/vouchers/payment');
    const r = await call(port, 'POST', endpoint, token, payload);
    assert.equal(r.status, 201);
    assert.deepEqual([r.json.voucher.type, r.json.voucher.payeeName, r.json.voucher.debitAccountCode, r.json.voucher.treasuryAccountCode, r.json.voucher.amountLYD], ['payment', 'مورد الأقمشة', '2110', '1120', 40.5]);
    const book = (await call(port, 'GET', '/api/accounting/journal', token)).json;
    const lines = (book.entries ?? book.batches ?? book.rows)[0].lines;
    const side = (code) => { const l = lines.find((x) => x.accountCode === code); return [Number(l.debitLYD), Number(l.creditLYD)]; };
    assert.deepEqual([side('2110'), side('1120')], [[40.5, 0], [0, 40.5]]);
    assert.equal(book.hashChain.valid, true);
  });
});

test('STEP 114B [3/4]: سند الصرف يوزَّع الأقدم أولاً على فواتير المورد نفسه وعملته، ولا يمس الملغاة ولا غيره', () => {
  const state = createEmptyProjectState({ name: 'موردون' });
  state.suppliers = [{ id: 's1', name: 'مورد 1' }];
  state.purchases = [
    { id: 'new', supplierId: 's1', currency: 'USD', total: 100, paidAmount: 0, date: '2026-11-20' },
    { id: 'old', supplierId: 's1', currency: 'USD', total: 60, paidAmount: 10, date: '2026-11-01' },
    { id: 'void', supplierId: 's1', currency: 'USD', total: 500, paidAmount: 0, date: '2026-10-01', status: 'void' },
    { id: 'lyd', supplierId: 's1', currency: 'LYD', total: 500, paidAmount: 0, date: '2026-10-01' },
    { id: 'other', supplierId: 's2', currency: 'USD', total: 500, paidAmount: 0, date: '2026-10-01' },
  ];
  const { voucher, journal } = createPaymentVoucher(state, { supplierId: 's1', amount: 120, currency: 'USD', exchangeRate: 5, entryDate: '2026-11-25' });
  assert.deepEqual(voucher.allocations.map((a) => [a.purchaseId, a.allocatedAmount, a.remainingAfter, a.statusAfter]), [['old', 50, 0, 'paid'], ['new', 70, 30, 'partial']]);
  assert.deepEqual([voucher.payeeName, voucher.unallocatedAmount, voucher.amountLYD, journal.totalDebit], ['مورد 1', 0, 600, 600]);
  assert.deepEqual(state.purchases.map((p) => [p.id, p.paidAmount]), [['new', 70], ['old', 60], ['void', 0], ['lyd', 0], ['other', 0]]);
  // ما زاد عن المستحق يبقى غير موزع ولا يضيع
  const extra = createPaymentVoucher(state, { supplierId: 's1', amount: 50, currency: 'USD', exchangeRate: 5, entryDate: '2026-11-26' }).voucher;
  assert.deepEqual([extra.allocations.length, extra.unallocatedAmount], [1, 20]);
  assert.equal(queryJournalBook(state, {}).summary.count, 2);
});

test('STEP 114B [4/4]: الرفض لا يترك أثراً: بلا دخول، مبلغ أو سعر صرف باطل، حسابان متماثلان، فترة مقفلة', async () => {
  await withServer(async (port, token) => {
    const ok = formRequest({ ...FIELDS, vCurrency: 'LYD' });
    for (const p of ['receipt', 'payment']) assert.equal((await call(port, 'POST', `/api/accounting/vouchers/${p}`, null, ok.payload)).status, 401);
    assert.equal((await call(port, 'PUT', '/api/accounting/settings', token, { lockDate: '2026-09-30' })).status, 200);
    const bad = [['receipt', { ...ok.payload, amount: 0 }], ['receipt', { ...ok.payload, amount: -5 }], ['receipt', { ...ok.payload, amount: 'abc' }], ['receipt', { ...ok.payload, currency: 'USD', exchangeRate: 0 }],
      ['receipt', { ...ok.payload, treasuryAccountCode: '1130' }], ['receipt', { ...ok.payload, entryDate: '2026-09-15' }],
      ['payment', { amount: 0 }], ['payment', { amount: 10, debitAccountCode: '1110', treasuryAccountCode: '1110' }], ['payment', { amount: 10, entryDate: '2026-09-30' }]];
    for (const [p, body] of bad) {
      const r = await call(port, 'POST', `/api/accounting/vouchers/${p}`, token, body);
      assert.ok(r.status >= 400 && r.status < 500, `${p} ${JSON.stringify(body)}: ${r.status}`);
    }
    assert.equal((await call(port, 'GET', '/api/accounting/journal', token)).json.summary.count, 0);
    assert.equal((await call(port, 'POST', ok.endpoint, token, ok.payload)).status, 201); // ضابط
    assert.equal((await call(port, 'GET', '/api/accounting/journal', token)).json.summary.count, 1);
  });
});
