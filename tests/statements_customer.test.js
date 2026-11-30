import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

import {
  buildCustomerDirectory,
  buildCustomerStatement,
  computeCustomerAging,
  findSimilarCustomers,
} from '../src/core/crm.js';
import { issueInvoice, recordPayment } from '../src/core/finance.js';
import { seedDefaultCoa } from '../src/core/coa.js';
import { createAppServer } from '../server/index.js';

function makeBlankState() {
  const s = {
    settings: { projectName: 'اختبار كشوف العملاء' },
    products: [],
    bookings: [],
    orders: [],
    invoices: [],
    payments: [],
    returns: [],
    expenses: [],
    suppliers: [],
    purchaseInvoices: [],
    stockMovements: [],
    journalEntries: [],
    journalBatches: [],
    transfers: [],
    crm: { notes: {}, done: {}, loyaltyPoints: {}, optIn: {}, consentLog: {}, leads: [] },
  };
  seedDefaultCoa(s);
  return s;
}

test('STEP 89 [1/3] — كشف حساب العميل (opening/rows/closing) + مطابقة 0.000 د.ل مع الفواتير والدفعات والمرتجعات + أعمار الديون (4 شرائح)', () => {
  const state = makeBlankState();

  // فاتورة 1 قبل نطاق الفلتر (عمرها 95 يوماً -> شريحة +90)
  const r1 = issueInvoice(state, {
    customerName: 'سالم المصراتي',
    customerPhone: '0912345678',
    item: 'بضاعة قديمة',
    subtotal: 200,
    payMethod: 'cod',
    initialPaid: 50,
    date: '2026-01-01',
  });
  const inv1 = r1.invoice || r1;

  // فاتورة 2 عمرها 45 يوماً (شريحة 31-60)
  const r2 = issueInvoice(state, {
    customerName: 'سالم المصراتي',
    customerPhone: '0912345678',
    item: 'طلبية ثانية',
    subtotal: 300,
    payMethod: 'cod',
    initialPaid: 0,
    date: '2026-02-20',
  });
  const inv2 = r2.invoice || r2;

  // تحصيل جزئي على فاتورة 2 بقيمة 100 د.ل
  recordPayment(state, {
    invoiceId: inv2.id,
    amount: 100,
    method: 'cash',
    date: '2026-03-01',
  });

  // مرتجع بقيمة 40 د.ل على فاتورة 2
  inv2.returnedAmount = 40;
  state.returns.push({
    id: 'ret-1',
    invoiceId: inv2.id,
    invoiceNo: inv2.invoiceNo,
    amount: 40,
    date: '2026-03-05',
    reason: 'تالف',
  });

  // فاتورة 3 حديثة عمرها 10 أيام (شريحة 0-30)
  issueInvoice(state, {
    customerName: 'سالم المصراتي',
    customerPhone: '0912345678',
    item: 'طلبية ثالثة',
    subtotal: 120,
    payMethod: 'cod',
    initialPaid: 0,
    date: '2026-03-26',
  });

  // كشف شامل بدون فلتر تاريخ:
  // inv1: 200 - 50 = 150 | inv2: 300 - 100 - 40 = 160 | inv3: 120 => المجموع = 430.000 د.ل
  const fullStmt = buildCustomerStatement(state, {
    customerPhone: '0912345678',
    refDate: '2026-04-05',
  });
  assert.equal(fullStmt.openingBalance, 0);
  assert.equal(fullStmt.closingBalance, 430);
  assert.equal(fullStmt.reconciliationDiffLYD, 0);
  assert.equal(fullStmt.agingBuckets.days_90_plus, 150);
  assert.equal(fullStmt.agingBuckets.days_31_60, 160);
  assert.equal(fullStmt.agingBuckets.current_0_30, 120);
  assert.equal(fullStmt.agingBuckets.days_61_90, 0);
  assert.equal(fullStmt.agingBuckets.totalOutstandingLYD, 430);

  // كشف بفترة محددة from=2026-02-01 إلى to=2026-04-05:
  // الرصيد الافتتاحي يجب أن يكون 150 (فاتورة 1 - دفعتها 50) والختامي 430
  const rangedStmt = buildCustomerStatement(state, {
    customerId: fullStmt.customer.key,
    fromDate: '2026-02-01',
    toDate: '2026-04-05',
    refDate: '2026-04-05',
  });
  assert.equal(rangedStmt.openingBalance, 150);
  assert.equal(rangedStmt.closingBalance, 430);
  assert.equal(rangedStmt.reconciliationDiffLYD, 0);

  // أعمار ديون المشروع الكاملة
  const agingAll = computeCustomerAging(state, { refDate: '2026-04-05' });
  assert.equal(agingAll.totalOutstandingLYD, 430);
  assert.equal(agingAll.byCustomer.length, 1);

  // أخطاء التحقق من التاريخ والعميل
  assert.throws(
    () => buildCustomerStatement(state, { customerId: fullStmt.customer.key, fromDate: '2026-05-01', toDate: '2026-04-01' }),
    (err) => err && err.statusCode === 400 && err.code === 'INVALID_DATE_RANGE'
  );
  assert.throws(
    () => buildCustomerStatement(state, { customerId: 'non-existent-customer' }),
    (err) => err && err.statusCode === 404 && err.code === 'CUSTOMER_NOT_FOUND'
  );
});

test('STEP 89 [2/3] — تنبيه تشابه العملاء بالاسم والهاتف مع صفر دمج صامت (silentMerged: false)', () => {
  const state = makeBlankState();

  issueInvoice(state, {
    customerName: 'أحمد الفيتوري',
    customerPhone: '0925551234',
    item: 'صنف أ',
    subtotal: 100,
    date: '2026-03-01',
  });
  issueInvoice(state, {
    customerName: 'احمد الفيتوري',
    customerPhone: '0925551235',
    item: 'صنف ب',
    subtotal: 80,
    date: '2026-03-02',
  });

  const beforeDir = buildCustomerDirectory(state);
  assert.equal(beforeDir.length, 2, 'يجب بقاء العميلين منفصلين تماماً بلا دمج صامت');

  const dup = findSimilarCustomers(state, { name: 'احمد الفيتوري', phone: '0925551234' });
  assert.equal(dup.silentMerged, false);
  assert.equal(dup.possibleDuplicates.length, 2);
  assert.equal(dup.possibleDuplicates[0].score, 100);

  const afterDir = buildCustomerDirectory(state);
  assert.equal(afterDir.length, 2, 'تشغيل findSimilarCustomers لا يغيّر أو يدمج أي سجل');
});

test('STEP 89 [3/3] — مسارات HTTP (/customers/:id/statement, /reports/ar-aging, /customers/duplicates) + عزل المشاريع + 400/404 + 403 ضد admin و staff', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mashroui-s89-'));
  const app = createAppServer({ dataDir: tmpDir });
  app.auth.bootstrapAdmin({ email: 'adm89@example.com', password: 'Password123!', name: 'مدير المنصة' });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // مالك المشروع 1
    const reg1 = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'مالك 1', email: 's89owner1@example.com', password: 'Password123!', projectName: 'مشروع 1' }),
    });
    const u1 = await reg1.json();
    assert.equal(reg1.status, 201);
    const h1 = { 'Content-Type': 'application/json', Authorization: `Bearer ${u1.token}` };

    // مالك المشروع 2 (للتحقق من عزل project_id)
    const reg2 = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'مالك 2', email: 's89owner2@example.com', password: 'Password123!', projectName: 'مشروع 2' }),
    });
    const u2 = await reg2.json();
    assert.equal(reg2.status, 201);
    const h2 = { 'Content-Type': 'application/json', Authorization: `Bearer ${u2.token}` };

    // إصدار فاتورة في المشروع 1
    const rInv = await fetch(`${baseUrl}/api/invoices`, {
      method: 'POST',
      headers: h1,
      body: JSON.stringify({
        customerName: 'منى الزنتاني',
        customerPhone: '0917778899',
        item: 'حقيبة جلدية',
        subtotal: 250,
        payMethod: 'cod',
        initialPaid: 50,
        date: '2026-03-01',
      }),
    });
    assert.equal(rInv.status, 201);

    // 1. جلب كشف العميل عبر /api/customers/:id/statement
    const rStmt = await fetch(`${baseUrl}/api/customers/${encodeURIComponent('218917778899')}/statement?from=2026-01-01&to=2026-12-31`, { headers: h1 });
    const stmtData = await rStmt.json();
    assert.equal(rStmt.status, 200);
    assert.equal(stmtData.closingBalance, 200);
    assert.equal(stmtData.reconciliationDiffLYD, 0);

    // 2. جلب أعمار الديون عبر /api/reports/ar-aging
    const rAging = await fetch(`${baseUrl}/api/reports/ar-aging?refDate=2026-03-20`, { headers: h1 });
    const agingData = await rAging.json();
    assert.equal(rAging.status, 200);
    assert.equal(agingData.totalOutstandingLYD, 200);

    // 3. تنبيه التشابه عبر /api/customers/duplicates
    const rDup = await fetch(`${baseUrl}/api/customers/duplicates?phone=0917778899&name=${encodeURIComponent('مني الزنتاني')}`, { headers: h1 });
    const dupData = await rDup.json();
    assert.equal(rDup.status, 200);
    assert.equal(dupData.silentMerged, false);
    assert.equal(dupData.possibleDuplicates.length, 1);

    // 4. عزل project_id: المشروع 2 لا يرى عميل المشروع 1
    const rIsoStmt = await fetch(`${baseUrl}/api/customers/${encodeURIComponent('218917778899')}/statement`, { headers: h2 });
    assert.equal(rIsoStmt.status, 404);
    const rIsoDup = await fetch(`${baseUrl}/api/customers/duplicates?phone=0917778899`, { headers: h2 });
    const isoDupData = await rIsoDup.json();
    assert.equal(rIsoDup.status, 200);
    assert.equal(isoDupData.possibleDuplicates.length, 0);

    // 5. أخطاء 400 (تاريخ غير صالح) و 404 (عميل غير موجود)
    const rBadDate = await fetch(`${baseUrl}/api/customers/${encodeURIComponent('218917778899')}/statement?from=2026-10-01&to=2026-01-01`, { headers: h1 });
    assert.equal(rBadDate.status, 400);

    // 6. إنشاء موظف staff والتحقق من منعه بـ 403 على /api/reports/ar-aging
    const rStaffAdd = await fetch(`${baseUrl}/api/project/members`, {
      method: 'POST',
      headers: h1,
      body: JSON.stringify({ name: 'موظف مبيعات', email: 's89staff@example.com', password: 'Password123!', role: 'staff' }),
    });
    assert.equal(rStaffAdd.status, 201);
    const rStaffLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 's89staff@example.com', password: 'Password123!' }),
    });
    const staffJson = await rStaffLogin.json();
    const hStaff = { 'Content-Type': 'application/json', Authorization: `Bearer ${staffJson.token}` };
    const rStaffAging = await fetch(`${baseUrl}/api/reports/ar-aging`, { headers: hStaff });
    assert.equal(rStaffAging.status, 403);

    // 7. التحقق من منع admin (platform_admin) بـ 403 على جميع مسارات STEP 89
    const rAdminLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'adm89@example.com', password: 'Password123!' }),
    });
    assert.equal(rAdminLogin.status, 200);
    {
      const adminJson = await rAdminLogin.json();
      const hAdmin = { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJson.token}` };
      const rA1 = await fetch(`${baseUrl}/api/customers/${encodeURIComponent('218917778899')}/statement`, { headers: hAdmin });
      const rA2 = await fetch(`${baseUrl}/api/reports/ar-aging`, { headers: hAdmin });
      const rA3 = await fetch(`${baseUrl}/api/customers/duplicates?phone=0917778899`, { headers: hAdmin });
      assert.equal(rA1.status, 403);
      assert.equal(rA2.status, 403);
      assert.equal(rA3.status, 403);
    }
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 90 [UI 1/2] — درج بطاقة وكشف العميل (#customerStatementDrawer) وتبويبا الكشف وأعمار الديون وتنبيه التشابه وترقيم limit=50 وتطابق dist بايت-لبايت', () => {
  const frontPath = path.resolve('frontend/index.html');
  const distPath = path.resolve('dist/mashroui-min-beiti-v2.html');
  const frontBuf = fs.readFileSync(frontPath);
  const distBuf = fs.readFileSync(distPath);
  const frontTxt = frontBuf.toString('utf8');

  assert.ok(frontTxt.includes('id="customerStatementDrawer"'), 'يجب وجود درج بطاقة العميل #customerStatementDrawer');
  assert.ok(frontTxt.includes('id="custStmtDupBanner"'), 'يجب وجود شريط تنبيه التشابه #custStmtDupBanner');
  assert.ok(frontTxt.includes('id="custTabStmtBtn"') && frontTxt.includes('id="custTabAgingBtn"'), 'يجب وجود تبويبي كشف الحساب وأعمار الديون');
  assert.ok(frontTxt.includes('id="custStmtLoadMoreBtn"'), 'يجب وجود ترقيم العرض التدريجي (limit=50)');
  assert.ok(frontTxt.includes('data-crm-statement='), 'يجب وجود زر فتح بطاقة وكشف العميل على بطاقات CRM');
  assert.ok(frontTxt.includes('function printCustomerStatementClean'), 'يجب وجود طباعة كشف نظيفة للعميل');
  assert.ok(frontTxt.includes('/api/customers/'), 'يجب ربط الواجهة بمسار كشف العميل في الخادم');

  const h1 = crypto.createHash('sha256').update(frontBuf).digest('hex');
  const h2 = crypto.createHash('sha256').update(distBuf).digest('hex');
  assert.equal(h1, h2, 'يجب تطابق frontend/index.html و dist/mashroui-min-beiti-v2.html بايت-لبايت');
});

test('STEP 90 [UI 2/2] — ضوابط أمان الواجهة: إخفاء زر تحصيل الدفعة عن غير حاملي صلاحية payments.collect وتسجيل الدرج في MODAL_IDS', () => {
  const frontTxt = fs.readFileSync(path.resolve('frontend/index.html'), 'utf8');
  assert.ok(frontTxt.includes('function canCollectPayments()'), 'يجب وجود دالة التحقق من صلاحية التحصيل canCollectPayments');
  assert.ok(frontTxt.includes("permissionsJson['payments.collect'] === true"), 'يجب فحص صلاحية payments.collect صراحة');
  assert.ok(frontTxt.includes("custCtxCollectBtn').classList.toggle('hidden', !allowCollect)"), 'يجب إخفاء زر تحصيل الدفعة عن غير حاملي payments.collect');
  assert.ok(frontTxt.includes("'customerStatementDrawer'"), 'يجب تسجيل الدرج في MODAL_IDS لضمان Focus Trap والإغلاق بـ Escape');
});
