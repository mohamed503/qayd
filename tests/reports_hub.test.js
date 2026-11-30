import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

import {
  buildDecisionReportsBundle,
  exportDecisionReport,
  sanitizeCsvCell,
} from '../src/core/reports.js';
import { issueInvoice, recordPayment } from '../src/core/finance.js';
import { seedDefaultCoa } from '../src/core/coa.js';
import { createAppServer } from '../server/index.js';

function makeBlankState() {
  const s = {
    settings: { projectName: 'اختبار مركز التقارير' },
    menuItems: [],
    products: [],
    bookings: [],
    orders: [],
    invoices: [],
    payments: [],
    returns: [],
    expenses: [],
    ledger: [],
    suppliers: [],
    purchaseInvoices: [],
    stockMovements: [],
    journalEntries: [],
    journalBatches: [],
    transfers: [],
    courierSettlements: [],
    crm: { notes: {}, done: {}, loyaltyPoints: {}, optIn: {}, consentLog: {}, leads: [] },
  };
  seedDefaultCoa(s);
  return s;
}

test('STEP 91A [1/3] — ترقية buildDecisionReportsBundle: توافق عكسي + ميزان المراجعة (0.000) + فلاتر الفترة والمقارنة comparePrev', () => {
  const state = makeBlankState();

  // فترة سابقة: يناير 2026
  const r1 = issueInvoice(state, {
    customerName: 'عميل يناير',
    customerPhone: '0911112222',
    item: 'صنف 1',
    subtotal: 100,
    cogs: 40,
    payMethod: 'cash',
    initialPaid: 100,
    date: '2026-01-15',
  });
  assert.ok(r1);

  // فترة حالية: فبراير 2026
  const r2 = issueInvoice(state, {
    customerName: 'عميل فبراير',
    customerPhone: '0913334444',
    item: 'صنف 2',
    subtotal: 250,
    cogs: 100,
    payMethod: 'cash',
    initialPaid: 200,
    date: '2026-02-15',
  });
  assert.ok(r2);

  // توافق عكسي كامل بدون فلاتر
  const full = buildDecisionReportsBundle(state);
  assert.equal(full.pnl.netRevenueLYD, 350);
  assert.equal(full.trialBalance.isBalanced, true);
  assert.equal(full.trialBalance.differenceLYD, 0);
  assert.equal(full.arAging.totalOutstandingLYD, 50);

  // فلتر فترة فبراير مع مقارنة الفترة السابقة (يناير)
  const feb = buildDecisionReportsBundle(state, {
    fromDate: '2026-02-01',
    toDate: '2026-02-28',
    comparePrev: true,
  });
  assert.equal(feb.pnl.netRevenueLYD, 250);
  assert.equal(feb.trialBalance.isBalanced, true);
  assert.equal(feb.trialBalance.differenceLYD, 0);
  assert.ok(feb.previousPeriod, 'يجب إرجاع مقارنة الفترة السابقة');
  assert.equal(feb.previousPeriod.netRevenueLYD, 100);
  assert.equal(feb.previousPeriod.revenueDeltaLYD, 150);

  // رفض نطاق تاريخ غير صالح بـ 400 INVALID_DATE_RANGE
  assert.throws(
    () => buildDecisionReportsBundle(state, { fromDate: '2026-03-01', toDate: '2026-02-01' }),
    (err) => err && err.statusCode === 400 && err.code === 'INVALID_DATE_RANGE'
  );
});

test('STEP 91A [2/3] — تصدير CSV مع UTF-8 BOM وتعقيم CSV Injection + أخطاء 400 UNSUPPORTED_FORMAT و 413 EXPORT_LIMIT_EXCEEDED', () => {
  // تعقيم حقن الصيغ في CSV
  assert.equal(sanitizeCsvCell('=CMD|\' /C calc\'!A0'), "'=CMD|' /C calc'!A0");
  assert.equal(sanitizeCsvCell('+1+1'), "'+1+1");
  assert.equal(sanitizeCsvCell('-2+3'), "'-2+3");
  assert.equal(sanitizeCsvCell('@SUM(A1:A2)'), "'@SUM(A1:A2)");
  assert.equal(sanitizeCsvCell('عادي,نص'), '"عادي,نص"');

  const state = makeBlankState();
  issueInvoice(state, {
    customerName: '=HYPERLINK("http://evil.example","اضغط")',
    customerPhone: '0919998888',
    item: 'صنف اختبار',
    subtotal: 150,
    payMethod: 'cod',
    initialPaid: 0,
    date: '2026-03-01',
  });

  const csvOut = exportDecisionReport(state, { key: 'ar_aging', format: 'csv' });
  assert.equal(csvOut.format, 'csv');
  assert.ok(csvOut.content.startsWith('\uFEFF'), 'يجب بدء ملف CSV بعلامة UTF-8 BOM');
  assert.ok(csvOut.content.includes("'=HYPERLINK"), 'يجب تعقيم صيغ CSV Injection قبل التصدير');

  // صيغة غير مدعومة -> 400 UNSUPPORTED_FORMAT
  assert.throws(
    () => exportDecisionReport(state, { key: 'pnl', format: 'xlsx' }),
    (err) => err && err.statusCode === 400 && err.code === 'UNSUPPORTED_FORMAT'
  );

  // تجاوز الحد الأقصى للأسطر -> 413 EXPORT_LIMIT_EXCEEDED
  assert.throws(
    () => exportDecisionReport(state, { key: 'pnl', format: 'csv', maxRows: 2 }),
    (err) => err && err.statusCode === 413 && err.code === 'EXPORT_LIMIT_EXCEEDED'
  );
});

test('STEP 91A [3/3] — مسارات HTTP (/api/reports/decision-bundle و /api/reports/export) + 400/413 + حماية 403 ضد staff و admin', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mashroui-s91a-'));
  const app = createAppServer({ dataDir: tmpDir });
  app.auth.bootstrapAdmin({ email: 'adm91a@example.com', password: 'Password123!', name: 'مدير المنصة' });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const reg = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'مالك التقارير', email: 'o91a@example.com', password: 'Password123!', projectName: 'مشروع التقارير' }),
    });
    const u = await reg.json();
    assert.equal(reg.status, 201);
    const hOwner = { 'Content-Type': 'application/json', Authorization: `Bearer ${u.token}` };

    // إصدار فاتورة
    const rInv = await fetch(`${baseUrl}/api/invoices`, {
      method: 'POST',
      headers: hOwner,
      body: JSON.stringify({
        customerName: 'زبون تقارير',
        customerPhone: '0914445555',
        item: 'منتج أ',
        subtotal: 300,
        cogs: 120,
        payMethod: 'cash',
        initialPaid: 300,
        date: '2026-03-10',
      }),
    });
    assert.equal(rInv.status, 201);

    // 1. جلب الحزمة القرارية مع ميزان المراجعة والفلاتر
    const rBundle = await fetch(`${baseUrl}/api/reports/decision-bundle?from=2026-03-01&to=2026-03-31&comparePrev=1`, { headers: hOwner });
    const bundleData = await rBundle.json();
    assert.equal(rBundle.status, 200);
    assert.equal(bundleData.pnl.netRevenueLYD, 300);
    assert.equal(bundleData.trialBalance.isBalanced, true);
    assert.equal(bundleData.trialBalance.differenceLYD, 0);

    // 2. تصدير CSV ناجح مع UTF-8 BOM
    const rCsv = await fetch(`${baseUrl}/api/reports/export?key=pnl&format=csv`, { headers: hOwner });
    const csvBuf = Buffer.from(await rCsv.arrayBuffer());
    assert.equal(rCsv.status, 200);
    assert.equal(csvBuf[0], 0xef);
    assert.equal(csvBuf[1], 0xbb);
    assert.equal(csvBuf[2], 0xbf);
    const csvText = csvBuf.toString('utf8');
    assert.ok(csvText.includes('300'));

    // 3. أخطاء 400 UNSUPPORTED_FORMAT و 413 EXPORT_LIMIT_EXCEEDED
    const rBadFmt = await fetch(`${baseUrl}/api/reports/export?key=pnl&format=docx`, { headers: hOwner });
    assert.equal(rBadFmt.status, 400);
    const rTooBig = await fetch(`${baseUrl}/api/reports/export?key=pnl&format=csv&maxRows=1`, { headers: hOwner });
    assert.equal(rTooBig.status, 413);

    // 4. حماية 403 ضد staff و admin
    const rStaffAdd = await fetch(`${baseUrl}/api/project/members`, {
      method: 'POST',
      headers: hOwner,
      body: JSON.stringify({ name: 'موظف', email: 's91a@example.com', password: 'Password123!', role: 'staff' }),
    });
    assert.equal(rStaffAdd.status, 201);
    const staffTok = (await (await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 's91a@example.com', password: 'Password123!' }),
    })).json()).token;
    const adminTok = (await (await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'adm91a@example.com', password: 'Password123!' }),
    })).json()).token;

    for (const tok of [staffTok, adminTok]) {
      const h = { Authorization: `Bearer ${tok}` };
      assert.equal((await fetch(`${baseUrl}/api/reports/decision-bundle`, { headers: h })).status, 403);
      assert.equal((await fetch(`${baseUrl}/api/reports/export?key=pnl&format=csv`, { headers: h })).status, 403);
    }
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 91B [UI 1/2] — مركز التقارير التفاعلي (#finReportsHub) بفلاتر الفترة/الفرع والمقارنة وميزان المراجعة مع Drill-down وتصدير CSV والطباعة الانتقائية A4 وتطابق dist', () => {
  const frontPath = path.resolve('frontend/index.html');
  const distPath = path.resolve('dist/mashroui-min-beiti-v2.html');
  const frontBuf = fs.readFileSync(frontPath);
  const distBuf = fs.readFileSync(distPath);
  const frontTxt = frontBuf.toString('utf8');

  assert.ok(frontTxt.includes('id="finReportsHub"'), 'يجب وجود مركز التقارير #finReportsHub');
  assert.ok(frontTxt.includes('id="repHubFrom"') && frontTxt.includes('id="repHubTo"') && frontTxt.includes('id="repHubBranch"'), 'يجب وجود فلاتر الفترة والفرع');
  assert.ok(frontTxt.includes('id="repHubExportCsvBtn"') && frontTxt.includes('/api/reports/export?'), 'يجب ربط زر تصدير CSV بمسار /api/reports/export');
  assert.ok(frontTxt.includes('data-rep-drill-acct=') && frontTxt.includes('function renderRepHubDrilldown'), 'يجب وجود Drill-down لحركات الحساب في ميزان المراجعة');
  assert.ok(frontTxt.includes('id="repPrintSelectModal"'), 'يجب وجود نافذة الطباعة الانتقائية A4');
  assert.ok(frontTxt.includes('/api/reports/decision-bundle?'), 'يجب ربط مركز التقارير بمسار /api/reports/decision-bundle');

  const h1 = crypto.createHash('sha256').update(frontBuf).digest('hex');
  const h2 = crypto.createHash('sha256').update(distBuf).digest('hex');
  assert.equal(h1, h2, 'يجب تطابق frontend/index.html و dist/mashroui-min-beiti-v2.html بايت-لبايت');
});

test('STEP 91B [UI 2/2] — ضوابط أمان الواجهة: إخفاء تقارير الربحية والميزانية عن غير حاملي صلاحية reports.finance وتسجيل نافذة الطباعة في MODAL_IDS', () => {
  const frontTxt = fs.readFileSync(path.resolve('frontend/index.html'), 'utf8');
  assert.ok(frontTxt.includes('function canViewFinanceReports()'), 'يجب وجود دالة فحص صلاحية reports.finance');
  assert.ok(frontTxt.includes("permissionsJson['reports.finance'] === true"), 'يجب فحص صلاحية reports.finance صراحة');
  assert.ok(frontTxt.includes('if (!canViewFinanceReports())'), 'يجب إخفاء التقارير المالية عن غير حاملي الصلاحية');
  assert.ok(frontTxt.includes("'repPrintSelectModal'"), 'يجب تسجيل نافذة الطباعة في MODAL_IDS');
});
