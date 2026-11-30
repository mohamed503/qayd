import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';

import {
  getBaseCurrency,
  setBaseCurrency,
  canChangeBaseCurrency,
  listCurrencies,
  upsertCurrency,
  deleteCurrency,
  formatBase,
} from '../src/core/money.js';
import { seedDefaultCoa, buildTrialBalance } from '../src/core/coa.js';
import { recordPurchaseInvoice, paySupplierBalance } from '../src/core/procurement.js';
import { issueInvoice, recordPayment } from '../src/core/finance.js';
import { createAppServer } from '../server/index.js';

function makeBlankState() {
  const s = {
    settings: { projectName: 'اختبار العملات الديناميكية' },
    products: [],
    orders: [],
    invoices: [],
    payments: [],
    expenses: [],
    suppliers: [],
    purchaseInvoices: [],
    stockMovements: [],
    journalEntries: [],
    journalBatches: [],
    transfers: [],
    customers: [],
    employees: [],
    payrollEntries: [],
  };
  seedDefaultCoa(s);
  return s;
}

test('Dynamic Currencies [1/3] — مشروع بعملة أساسية USD (خانتان) + شراء آجل بـ GBP وسداده بفرق صرف (5250) + قفل تغيير العملة الأساسية (409)', () => {
  const state = makeBlankState();
  assert.equal(getBaseCurrency(state), 'LYD');
  assert.equal(canChangeBaseCurrency(state).allowed, true);

  // التحويل إلى الدولار كعملة أساسية قبل أول قيد
  const sw = setBaseCurrency(state, 'USD');
  assert.equal(sw.baseCurrency, 'USD');
  assert.equal(getBaseCurrency(state), 'USD');
  assert.equal(formatBase(125.5, state), '125.50 $');

  // شراء آجل 100 GBP بسعر 1.25 USD => 125.00 USD
  const pur = recordPurchaseInvoice(state, {
    supplierName: 'مورد لندن',
    items: [{ name: 'شحنة بضائع', qty: 10, unitCost: 12.5 }],
    totalAmount: 125,
    paidAmount: 0,
    fxCurrency: 'GBP',
    fxTotalAmount: 100,
    fxRate: 1.25,
  });
  assert.equal(pur.baseCurrency, 'USD');
  assert.equal(pur.fxCurrency, 'GBP');
  assert.equal(pur.totalAmount, 125);
  assert.equal(pur.remainingAmount, 125);

  // سداد 100 GBP عندما ارتفع الباوند إلى 1.30 USD => دفع 130.00 USD (خسارة صرف 5.00 USD في 5250)
  paySupplierBalance(state, {
    purchaseId: pur.id,
    fxPayAmount: 100,
    settlementFxRate: 1.30,
    method: 'cash',
  });

  const tb = buildTrialBalance(state);
  assert.equal(tb.isBalanced, true);
  assert.equal(tb.differenceLYD, 0);

  const fxLossRow = tb.rows.find((r) => r.accountCode === '5250');
  const apRow = tb.rows.find((r) => r.accountCode === '2110');
  assert.ok(fxLossRow, 'يجب وجود حساب خسائر فروق العملة 5250');
  assert.equal(fxLossRow.debitLYD, 5);
  assert.equal(apRow.debitLYD - apRow.creditLYD, 0);

  // القفل المحاسبي الصارم: منع تغيير العملة الأساسية بعد الترحيل
  assert.equal(canChangeBaseCurrency(state).allowed, false);
  assert.throws(
    () => setBaseCurrency(state, 'EUR'),
    (err) => err && err.status === 409 && err.code === 'BASE_CURRENCY_LOCKED'
  );
});

test('Dynamic Currencies [2/3] — مشروع بعملة أساسية EUR + بيع آجل بـ USD وتحصيله بسعر أعلى (ربح صرف في 4220) + توازن 0.000', () => {
  const state = makeBlankState();
  setBaseCurrency(state, 'EUR');
  assert.equal(formatBase(180, state), '180.00 €');

  // بيع آجل 200 USD بسعر 0.90 EUR => 180.00 EUR
  const invRes = issueInvoice(state, {
    customerName: 'عميل أوروبي',
    item: 'خدمة استشارية',
    subtotal: 180,
    payMethod: 'cod',
    initialPaid: 0,
    fxCurrency: 'USD',
    fxTotalAmount: 200,
    fxRate: 0.90,
  });
  const inv = invRes.invoice || invRes;
  assert.equal(inv.baseCurrency, 'EUR');
  assert.equal(inv.fxCurrency, 'USD');
  assert.equal(inv.total, 180);

  // تحصيل 200 USD عندما ارتفع الدولار إلى 0.95 EUR => تحصيل 190.00 EUR (ربح صرف 10.00 EUR في 4220)
  recordPayment(state, {
    invoiceId: inv.id,
    amount: 0,
    method: 'cash',
    fxPayAmount: 200,
    settlementFxRate: 0.95,
  });

  const tb = buildTrialBalance(state);
  assert.equal(tb.isBalanced, true);
  assert.equal(tb.differenceLYD, 0);

  const fxGainRow = tb.rows.find((r) => r.accountCode === '4220');
  const arRow = tb.rows.find((r) => r.accountCode === '1130');
  assert.ok(fxGainRow, 'يجب وجود حساب أرباح فروق العملة 4220');
  assert.equal(fxGainRow.creditLYD, 10);
  assert.equal(arRow.debitLYD - arRow.creditLYD, 0);

  // إدارة العملات المخصصة (إضافة وحذف ومنع حذف العملة الأساسية)
  const chf = upsertCurrency(state, { code: 'CHF', name: 'فرنك سويسري', symbol: 'Fr', decimals: 2, rateToBase: 1.05 });
  assert.equal(chf.code, 'CHF');
  assert.throws(
    () => deleteCurrency(state, 'EUR'),
    (err) => err && err.status === 409 && err.code === 'CANNOT_DELETE_BASE_CURRENCY'
  );
  const del = deleteCurrency(state, 'CHF');
  assert.equal(del.deleted, true);
});

test('Dynamic Currencies [3/3] — مسارات HTTP (/api/settings/currencies و /base-currency) + القفل 409 + واجهة #currenciesModal وتطابق dist بايت-لبايت', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mashroui-cur-'));
  const app = createAppServer({ dataDir: tmpDir });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const reg = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'مالك العملات', email: 'fxowner@example.com', password: 'Password123!', projectName: 'متجر دولي' }),
    });
    const regJson = await reg.json();
    assert.equal(reg.status, 201);
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${regJson.token}` };

    // 1. جلب العملات الافتراضية (تشمل GBP)
    const rList = await fetch(`${baseUrl}/api/settings/currencies`, { headers });
    const listData = await rList.json();
    assert.equal(rList.status, 200);
    assert.equal(listData.baseCurrency, 'LYD');
    assert.equal(listData.locked, false);
    assert.ok(listData.currencies.some((c) => c.code === 'GBP'), 'يجب وجود GBP ضمن العملات المدمجة');

    // 2. إضافة عملة مخصصة CHF
    const rAdd = await fetch(`${baseUrl}/api/settings/currencies`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ code: 'CHF', name: 'فرنك سويسري', symbol: 'Fr', decimals: 2, rateToBase: 5.5 }),
    });
    assert.equal(rAdd.status, 201);

    // 3. تغيير العملة الأساسية إلى GBP قبل أول قيد
    const rBase = await fetch(`${baseUrl}/api/settings/base-currency`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ baseCurrency: 'GBP' }),
    });
    const baseData = await rBase.json();
    assert.equal(rBase.status, 200);
    assert.equal(baseData.baseCurrency, 'GBP');

    // 4. تسجيل فاتورة شراء بالـ USD داخل مشروع الـ GBP
    const rPur = await fetch(`${baseUrl}/api/procurement/invoices`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        supplierName: 'مورد أمريكي',
        items: [{ name: 'خامات', qty: 10, unitCost: 8 }],
        totalAmount: 80,
        paidAmount: 0,
        fxCurrency: 'USD',
        fxTotalAmount: 100,
        fxRate: 0.80,
      }),
    });
    assert.equal(rPur.status, 201);

    // 5. محاولة تغيير العملة الأساسية بعد الترحيل -> 409 BASE_CURRENCY_LOCKED
    const rLock = await fetch(`${baseUrl}/api/settings/base-currency`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ baseCurrency: 'USD' }),
    });
    assert.equal(rLock.status, 409);

    // 6. حذف العملة المخصصة CHF ينجح بينما حذف GBP الأساسية مرفوض بـ 409
    const rDelBase = await fetch(`${baseUrl}/api/settings/currencies/GBP`, { method: 'DELETE', headers });
    assert.equal(rDelBase.status, 409);
    const rDelChf = await fetch(`${baseUrl}/api/settings/currencies/CHF`, { method: 'DELETE', headers });
    assert.equal(rDelChf.status, 200);
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // التحقق من وجود واجهة العملات وتطابق frontend/index.html مع dist/mashroui-min-beiti-v2.html بايت-لبايت
  const frontPath = path.resolve('frontend/index.html');
  const distPath = path.resolve('dist/mashroui-min-beiti-v2.html');
  const frontBuf = fs.readFileSync(frontPath);
  const distBuf = fs.readFileSync(distPath);
  const frontTxt = frontBuf.toString('utf8');

  assert.ok(frontTxt.includes('id="currenciesModal"'), 'يجب وجود نافذة #currenciesModal');
  assert.ok(frontTxt.includes('id="openCurrenciesModalBtn"'), 'يجب وجود زر فتح نافذة العملات');
  assert.ok(frontTxt.includes('id="baseCurrencySelect"'), 'يجب وجود قائمة اختيار العملة الأساسية');
  assert.ok(frontTxt.includes('/api/settings/base-currency'), 'يجب ربط الواجهة بمسار تغيير العملة الأساسية');

  const h1 = crypto.createHash('sha256').update(frontBuf).digest('hex');
  const h2 = crypto.createHash('sha256').update(distBuf).digest('hex');
  assert.equal(h1, h2, 'يجب تطابق frontend/index.html و dist/mashroui-min-beiti-v2.html بايت-لبايت');
});
