import test from 'node:test';
import assert from 'node:assert/strict';
import { createEmptyProjectState } from '../src/core/migration.js';
import {
  SYSTEM_ROLES,
  seedDefaultChartOfAccounts,
  upsertCoaAccount,
  setAccountMapping,
  resolveAccountForOperation,
  buildBalancedJournalBatch,
  postBalancedJournalBatch,
  reverseJournalBatch,
  buildTrialBalance,
} from '../src/core/coa.js';

test('STEP 83B [1/7] — بذر الدليل الهرمي الكامل للأقسام الخمسة (1000–5000 + 3190 أول المدة + 3900 الإقفال) والحسابات النظامية الـ 10', () => {
  const state = createEmptyProjectState('11111111-1111-4111-8111-111111111111', 'متجر ليبيا');
  const res = seedDefaultChartOfAccounts(state);
  assert.equal(res.ok, true);
  assert.equal(res.verifiedSystemAccounts, 10);

  // تحقق من وجود الأقسام الخمسة كحسابات تجميعية (isPosting=false)
  for (const rootCode of ['1000', '2000', '3000', '4000', '5000']) {
    const acc = state.chartOfAccounts.find((a) => a.code === rootCode);
    assert.ok(acc, `يجب وجود القسم الرئيسي ${rootCode}`);
    assert.equal(acc.isPosting, false, `القسم ${rootCode} يجب أن يكون تجميعياً`);
  }

  // تحقق من الحسابات النظامية الـ 10 + حساب 3190 (أول المدة) + 3900 (الإقفال الختامي)
  for (const role of SYSTEM_ROLES) {
    const acc = state.chartOfAccounts.find((a) => a.systemRole === role);
    assert.ok(acc && acc.isPosting === true && acc.isActive === true, `الحساب النظامي ${role} مفقود أو معطّل`);
  }
  assert.ok(state.chartOfAccounts.find((a) => a.code === '3190' && a.accountType === 'equity' && a.isPosting === true));
  assert.ok(state.chartOfAccounts.find((a) => a.code === '3900' && a.accountType === 'equity' && a.isPosting === true));
});

test('STEP 83B [2/7] — التخصيص الحر للقطاع المخصص (upsertCoaAccount + setAccountMapping) ومنع الدورات الشجرية (ERR_COA_CYCLE)', () => {
  const state = createEmptyProjectState('11111111-1111-4111-8111-111111111111', 'مشروع مخصص');
  seedDefaultChartOfAccounts(state);

  // إضافة خزينة فرعية مخصصة وربطها
  const customCash = upsertCoaAccount(state, {
    code: '1115',
    nameAr: 'خزينة فرع تاجوراء',
    accountType: 'asset',
    parentCode: '1100',
    isPosting: true,
  });
  assert.equal(customCash.code, '1115');
  setAccountMapping(state, 'branch_tajoura_cash', '1115');
  assert.equal(resolveAccountForOperation(state, 'branch_tajoura_cash'), '1115');

  // منع ربط عملية بحساب تجميعي
  assert.throws(
    () => setAccountMapping(state, 'bad_map', '1000'),
    (e) => e.code === 'ERR_NON_POSTING_ACCOUNT' && e.statusCode === 422
  );

  // منع الدورات الشجرية (A -> B -> A) ومنع الأب الذاتي
  upsertCoaAccount(state, { code: '5290', nameAr: 'مجموعة أ', accountType: 'expense', parentCode: '5200', isPosting: false });
  upsertCoaAccount(state, { code: '5291', nameAr: 'مجموعة ب', accountType: 'expense', parentCode: '5290', isPosting: false });
  assert.throws(
    () => upsertCoaAccount(state, { code: '5290', nameAr: 'مجموعة أ', accountType: 'expense', parentCode: '5291', isPosting: false }),
    (e) => e.code === 'ERR_COA_CYCLE' && e.statusCode === 422
  );
  assert.throws(
    () => upsertCoaAccount(state, { code: '5292', nameAr: 'ذاتي', accountType: 'expense', parentCode: '5292', isPosting: true }),
    (e) => e.code === 'ERR_COA_CYCLE' && e.statusCode === 422
  );
});

test('STEP 83B [3/7] — رفض الدفعات غير المتوازنة والترحيل على الحسابات التجميعية بـ ERR_UNBALANCED_JOURNAL و ERR_NON_POSTING_ACCOUNT', () => {
  const state = createEmptyProjectState('11111111-1111-4111-8111-111111111111', 'متجر');
  seedDefaultChartOfAccounts(state);

  assert.throws(
    () => buildBalancedJournalBatch(state, {
      sourceType: 'manual',
      description: 'قيد غير متوازن',
      lines: [
        { accountCode: '1110', debitLYD: 100 },
        { accountCode: '4100', creditLYD: 99.999 },
      ],
    }),
    (e) => e.code === 'ERR_UNBALANCED_JOURNAL' && e.statusCode === 422
  );

  assert.throws(
    () => buildBalancedJournalBatch(state, {
      sourceType: 'manual',
      description: 'قيد على حساب تجميعي',
      lines: [
        { accountCode: '1000', debitLYD: 50 },
        { accountCode: '4100', creditLYD: 50 },
      ],
    }),
    (e) => e.code === 'ERR_NON_POSTING_ACCOUNT' && e.statusCode === 422
  );
});

test('STEP 83B [4/7] — قيد فاتورة/سند أول المدة (opening_inventory) وقيد شراء مع رسملة Landed Cost (10 + 20 + 6 = 36 د.ل)', () => {
  const state = createEmptyProjectState('11111111-1111-4111-8111-111111111111', 'متجر ملابس');
  seedDefaultChartOfAccounts(state);

  // 1. فاتورة أول المدة: مدين 1200 أصل المخزون / دائن 3190 الأرصدة الافتتاحية
  const opening = postBalancedJournalBatch(state, {
    sourceType: 'opening_inventory',
    description: 'سند بضاعة أول المدة',
    idempotencyKey: 'open-inv-1',
    lines: [
      { accountCode: '1200', debitLYD: 1500 },
      { accountCode: '3190', creditLYD: 1500 },
    ],
  });
  assert.equal(opening.isBalanced, true);
  assert.equal(opening.batch.status, 'posted');

  // 2. فاتورة شراء مع رسملة مصاريف النقل والتحميل (Landed Cost): 30 بضاعة + 6 مصاريف = 36 أصل مخزون
  const landedPurchase = postBalancedJournalBatch(state, {
    sourceType: 'purchase',
    sourceId: '22222222-2222-4222-8222-222222222222',
    description: 'شراء مع رسملة مصاريف الشحن والتحميل',
    idempotencyKey: 'pur-landed-1',
    lines: [
      { accountCode: '1200', debitLYD: 36 },
      { accountCode: '2110', creditLYD: 30 },
      { accountCode: '1110', creditLYD: 6 },
    ],
  });
  assert.equal(landedPurchase.totalDebit, 36);
  assert.equal(landedPurchase.totalCredit, 36);
});

test('STEP 83B [5/7] — القيد العكسي الآمن ومنع عكس نفس الدفعة مرتين (JOURNAL_BATCH_ALREADY_REVERSED)', () => {
  const state = createEmptyProjectState('11111111-1111-4111-8111-111111111111', 'متجر');
  seedDefaultChartOfAccounts(state);

  const orig = postBalancedJournalBatch(state, {
    sourceType: 'sale',
    sourceId: '33333333-3333-4333-8333-333333333333',
    description: 'بيع نقدي بالخطأ',
    lines: [
      { accountCode: '1110', debitLYD: 120.5 },
      { accountCode: '4100', creditLYD: 120.5 },
    ],
  });

  const rev = reverseJournalBatch(state, { batchId: orig.batch.id, reason: 'خطأ إدخال مبلغ' });
  assert.equal(rev.ok, true);
  assert.equal(orig.batch.status, 'void');
  assert.equal(orig.batch.reversedByBatchId, rev.reversalBatchId);
  assert.equal(rev.reversalBatch.reversalOfBatchId, orig.batch.id);

  // منع عكس نفس الدفعة مرتين
  assert.throws(
    () => reverseJournalBatch(state, { batchId: orig.batch.id, reason: 'محاولة ثانية' }),
    (e) => e.code === 'JOURNAL_BATCH_ALREADY_REVERSED' && e.statusCode === 409
  );
});

test('STEP 83B [6/7] — ميزان المراجعة متوازن بدقة 0.000 د.ل بعد القيود والقيود العكسية', () => {
  const state = createEmptyProjectState('11111111-1111-4111-8111-111111111111', 'متجر');
  seedDefaultChartOfAccounts(state);

  postBalancedJournalBatch(state, {
    sourceType: 'opening_inventory',
    description: 'رأس مال وبضاعة أول المدة',
    lines: [
      { accountCode: '1110', debitLYD: 500 },
      { accountCode: '1200', debitLYD: 1000 },
      { accountCode: '3100', creditLYD: 500 },
      { accountCode: '3190', creditLYD: 1000 },
    ],
  });
  const sale = postBalancedJournalBatch(state, {
    sourceType: 'sale',
    sourceId: '44444444-4444-4444-8444-444444444444',
    description: 'مبيعة موبي كاش + تكلفة بضاعة مباعة',
    lines: [
      { accountCode: '1121', debitLYD: 250.375 },
      { accountCode: '4100', creditLYD: 250.375 },
      { accountCode: '5110', debitLYD: 140.125 },
      { accountCode: '1200', creditLYD: 140.125 },
    ],
  });
  reverseJournalBatch(state, { batchId: sale.batch.id, reason: 'إلغاء فاتورة' });

  const tb = buildTrialBalance(state);
  assert.equal(tb.isBalanced, true);
  assert.equal(tb.differenceLYD, 0);
  assert.equal(tb.totalDebit, tb.totalCredit);
  // بعد عكس المبيعة، رصيد 4100 و 1121 الصافي = 0
  const revRow = tb.rows.find((r) => r.accountCode === '4100');
  assert.equal(revRow.netDebitLYD, 0);
  assert.equal(revRow.netCreditLYD, 0);
});

test('STEP 83B [7/7] — منع تكرار الدفعة بـ 409 DUPLICATE_IDEMPOTENCY_KEY', () => {
  const state = createEmptyProjectState('11111111-1111-4111-8111-111111111111', 'متجر');
  seedDefaultChartOfAccounts(state);

  postBalancedJournalBatch(state, {
    sourceType: 'manual',
    description: 'قيد وحيد',
    idempotencyKey: 'jb-unique-1',
    lines: [
      { accountCode: '1110', debitLYD: 75 },
      { accountCode: '3100', creditLYD: 75 },
    ],
  });

  assert.throws(
    () => postBalancedJournalBatch(state, {
      sourceType: 'manual',
      description: 'قيد مكرر',
      idempotencyKey: 'jb-unique-1',
      lines: [
        { accountCode: '1110', debitLYD: 75 },
        { accountCode: '3100', creditLYD: 75 },
      ],
    }),
    (e) => e.code === 'DUPLICATE_IDEMPOTENCY_KEY' && e.statusCode === 409
  );
});

test('STEP 83C [8/9] — دورة HTTP كاملة (فاتورة أول المدة + شراء بـ Landed Cost + بيع + تحصيل + تحويل + عكس قيد) تثبت توازن ميزان المراجعة 0.000 د.ل', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const http = await import('node:http');
  const { createAppServer } = await import('../server/index.js');

  const reqJson = (port, { method = 'GET', path: urlPath = '/', token = null, body = null } = {}) => new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : null;
    const req = http.request({
      hostname: '127.0.0.1', port, path: urlPath, method,
      headers: {
        ...(payload !== null ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    }, (res) => {
      let data = ''; res.on('data', (c) => { data += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(data); } catch {} resolve({ status: res.statusCode, json }); });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmb-step83c-'));
  const app = createAppServer({ dataDir: tmpDir });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  try {
    const reg = await reqJson(port, { method: 'POST', path: '/api/auth/register', body: { name: 'المالك', email: 'own83c@example.com', password: 'password123', projectName: 'متجر الميزان' } });
    const ownerTok = reg.json.token;

    // 1. إنشاء صنفين مخزنيين (برصيد 0)
    const i1 = (await reqJson(port, { method: 'POST', path: '/api/inventory', token: ownerTok, body: { name: 'صنف أ', unit: 'قطعة', qty: 0, unitCost: 10 } })).json.item.id;
    const i2 = (await reqJson(port, { method: 'POST', path: '/api/inventory', token: ownerTok, body: { name: 'صنف ب', unit: 'قطعة', qty: 0, unitCost: 20 } })).json.item.id;

    // 2. فاتورة أول المدة (opening-invoice) -> مدين 1200 / دائن 3190
    const openRes = await reqJson(port, {
      method: 'POST', path: '/api/inventory/opening-invoice', token: ownerTok,
      body: { items: [{ inventoryItemId: i1, qty: 5, unitCost: 10 }], note: 'بضاعة أول المدة' },
    });
    assert.equal(openRes.status, 201);
    assert.equal(openRes.json.totalOpeningValue, 50);
    assert.ok(openRes.json.journalBatchId);

    // 3. فاتورة شراء مع رسملة مصاريف شحن وتحميل (10 + 20 + 6 = 36 د.ل)
    const purRes = await reqJson(port, {
      method: 'POST', path: '/api/procurement/invoices', token: ownerTok,
      body: {
        supplierName: 'مورد تاجوراء',
        totalAmount: 30,
        paidAmount: 0,
        extraExpensesLYD: 6,
        extraExpensesPayMethod: 'cash',
        items: [{ invId: i1, qty: 1, unitCost: 10 }, { invId: i2, qty: 1, unitCost: 20 }],
      },
    });
    assert.equal(purRes.status, 201);
    assert.equal(purRes.json.landedAllocation.lines[0].landedUnitCostLYD, 12);
    assert.equal(purRes.json.landedAllocation.lines[1].landedUnitCostLYD, 24);

    // 4. فاتورة بيع + تحصيل + تحويل داخلي
    const invRes = await reqJson(port, { method: 'POST', path: '/api/finance/invoices', token: ownerTok, body: { customerName: 'عميل 1', item: 'صنف أ', subtotal: 100, cogs: 12 } });
    assert.equal(invRes.status, 201);
    const payRes = await reqJson(port, { method: 'POST', path: '/api/finance/payments', token: ownerTok, body: { invoiceId: invRes.json.invoice.id, amount: 100, method: 'cash' } });
    assert.equal(payRes.status, 201);
    const trfRes = await reqJson(port, { method: 'POST', path: '/api/treasury/transfer', token: ownerTok, body: { fromAccount: 'cash', toAccount: 'mobicash', amount: 40 } });
    assert.equal(trfRes.status, 201);

    // 5. عكس قيد فاتورة الشراء + رفض العكس بدون سبب (400) ورفض العكس المكرر (409)
    const badRev = await reqJson(port, { method: 'POST', path: `/api/finance/journals/${purRes.json.journalBatchId}/reverse`, token: ownerTok, body: { reason: '' } });
    assert.equal(badRev.status, 400);
    const rev1 = await reqJson(port, { method: 'POST', path: `/api/finance/journals/${purRes.json.journalBatchId}/reverse`, token: ownerTok, body: { reason: 'خطأ في فاتورة المورد' } });
    assert.equal(rev1.status, 201);
    assert.ok(rev1.json.reversalBatchId);
    const revDup = await reqJson(port, { method: 'POST', path: `/api/finance/journals/${purRes.json.journalBatchId}/reverse`, token: ownerTok, body: { reason: 'تكرار' } });
    assert.equal(revDup.status, 409);

    // 6. ميزان المراجعة ودفتر الأستاذ لحساب 1200
    const tbRes = await reqJson(port, { method: 'GET', path: '/api/finance/trial-balance', token: ownerTok });
    assert.equal(tbRes.status, 200);
    assert.equal(tbRes.json.isBalanced, true);
    assert.equal(tbRes.json.differenceLYD, 0);
    assert.equal(tbRes.json.totalDebit, tbRes.json.totalCredit);
    assert.ok(tbRes.json.totalDebit > 0);

    const gl1200 = await reqJson(port, { method: 'GET', path: '/api/finance/gl/1200', token: ownerTok });
    assert.equal(gl1200.status, 200);
    assert.ok(gl1200.json.entries.length >= 3);
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 83C [9/9] — حماية مسارات ميزان المراجعة ودليل الحسابات والقيد العكسي بـ 403 ضد staff و admin', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const http = await import('node:http');
  const { createAppServer } = await import('../server/index.js');

  const reqJson = (port, { method = 'GET', path: urlPath = '/', token = null, body = null } = {}) => new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : null;
    const req = http.request({
      hostname: '127.0.0.1', port, path: urlPath, method,
      headers: {
        ...(payload !== null ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    }, (res) => {
      let data = ''; res.on('data', (c) => { data += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(data); } catch {} resolve({ status: res.statusCode, json }); });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmb-step83c-rbac-'));
  const app = createAppServer({ dataDir: tmpDir });
  app.auth.bootstrapAdmin({ email: 'adm83c@example.com', password: 'password123', name: 'مدير المنصة' });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  try {
    const reg = await reqJson(port, { method: 'POST', path: '/api/auth/register', body: { name: 'المالك', email: 'o83c2@example.com', password: 'password123', projectName: 'مشروع' } });
    const ownerTok = reg.json.token;
    await reqJson(port, { method: 'POST', path: '/api/project/members', token: ownerTok, body: { name: 'موظف', email: 's83c@example.com', password: 'password123', role: 'staff' } });
    const staffTok = (await reqJson(port, { method: 'POST', path: '/api/auth/login', body: { email: 's83c@example.com', password: 'password123' } })).json.token;
    const adminTok = (await reqJson(port, { method: 'POST', path: '/api/auth/login', body: { email: 'adm83c@example.com', password: 'password123' } })).json.token;

    for (const tok of [staffTok, adminTok]) {
      assert.equal((await reqJson(port, { method: 'GET', path: '/api/finance/trial-balance', token: tok })).status, 403);
      assert.equal((await reqJson(port, { method: 'GET', path: '/api/finance/gl/1200', token: tok })).status, 403);
      assert.equal((await reqJson(port, { method: 'POST', path: '/api/finance/coa', token: tok, body: { code: '5299', nameAr: 'تجربة', accountType: 'expense' } })).status, 403);
      assert.equal((await reqJson(port, { method: 'POST', path: '/api/finance/journals/fake-id/reverse', token: tok, body: { reason: 'تجربة' } })).status, 403);
    }
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
