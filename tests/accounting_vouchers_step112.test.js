import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';

import { createAppServer } from '../server/index.js';
import { createEmptyProjectState } from '../src/core/migration.js';
import {
  updateAccountingSettings,
  createReceiptVoucher,
  createPaymentVoucher,
  createOpeningBalancesEntry,
  createManualJournalEntry,
  reverseAccountingJournal,
  queryJournalBook,
  computeMultiCurrencyBalances,
  buildCoaTreeWithBalances,
  verifyJournalHashChain,
  createStockAdjustmentVoucher,
  upsertExtendedPartner,
  listPartnersByKind,
  computeRepCommissions,
} from '../src/core/accounting-vouchers.js';

function reqJson(port, { method = 'GET', path: reqPath = '/', token = null, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(payload !== null ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
        },
      },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(data); } catch {}
          resolve({ status: res.statusCode, json, text: data });
        });
      }
    );
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

async function setupApp(prefix) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const app = createAppServer({ dataDir: tmpDir });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const { port } = app.server.address();
  const email = `owner-${crypto.randomUUID().slice(0, 8)}@qayd.ly`;
  const reg = await reqJson(port, {
    method: 'POST',
    path: '/api/auth/register',
    body: { name: 'مالك قيد', email, password: 'Password123!', projectName: 'مشروع قيد التجريبي' },
  });
  assert.equal(reg.status, 201);
  return { tmpDir, app, port, token: reg.json.token };
}

test('STEP 112 [1/6]: Period Lock Date Guard + SHA-256 Hash Chain & Tamper Detection', () => {
  const state = createEmptyProjectState({ name: 'قيد المحاسبي' });
  updateAccountingSettings(state, {
    lockDate: '2026-10-31',
    addCostCenter: { id: 'CC-BEN', code: 'CC-04', nameAr: 'فرع بنغازي' },
  });

  // Posting on or before lockDate MUST fail with PERIOD_LOCKED (409)
  assert.throws(
    () => createManualJournalEntry(state, {
      entryDate: '2026-10-31',
      description: 'قيد في فترة مقفلة',
      lines: [
        { accountCode: '1110', debitLYD: 100, creditLYD: 0 },
        { accountCode: '3100', debitLYD: 0, creditLYD: 100 },
      ],
    }),
    (err) => err.code === 'PERIOD_LOCKED' && err.statusCode === 409
  );

  // Posting after lockDate succeeds and builds SHA-256 chain
  const e1 = createOpeningBalancesEntry(state, {
    entryDate: '2026-11-01',
    lines: [{ accountCode: '1110', debitLYD: 5000, creditLYD: 0 }],
    autoBalanceTo3190: true,
    costCenterId: 'CC-BEN',
  });
  assert.ok(e1.entryHash && e1.entryHash.length === 64);

  const e2 = createManualJournalEntry(state, {
    entryDate: '2026-11-05',
    description: 'دفع إيجار نوفمبر',
    lines: [
      { accountCode: '5220', debitLYD: 600, creditLYD: 0 },
      { accountCode: '1110', debitLYD: 0, creditLYD: 600 },
    ],
    costCenterId: 'CC-BEN',
  });
  assert.equal(e2.batch.prevHash, e1.entryHash);
  assert.equal(verifyJournalHashChain(state).valid, true);
  assert.equal(verifyJournalHashChain(state).totalSealed, 2);

  // Tamper with a ledger line -> chain MUST detect it immediately
  const tamperedLine = state.ledger.find((l) => l.journalBatchId === e2.batch.id && l.accountCode === '5220');
  tamperedLine.debitLYD = 601;
  const check = verifyJournalHashChain(state);
  assert.equal(check.valid, false);
  assert.equal(check.reason, 'ENTRY_HASH_TAMPERED');
});

test('STEP 112 [2/6]: Multi-Currency Receipt Voucher + FIFO Invoice Allocation + Multi-Currency Balances', () => {
  const state = createEmptyProjectState({ name: 'قيد سندات' });
  const custId = 'cust-tayba';
  state.customers = [{ id: custId, name: 'بقالة الطيبة' }];
  state.invoices.push(
    { id: 'inv-lyd', invoiceNo: 'INV-101', customerId: custId, currency: 'LYD', total: 450, paidAmount: 0, date: '2026-11-01' },
    { id: 'inv-usd-1', invoiceNo: 'INV-104', customerId: custId, currency: 'USD', total: 100, paidAmount: 0, date: '2026-11-02' },
    { id: 'inv-usd-2', invoiceNo: 'INV-119', customerId: custId, currency: 'USD', total: 100, paidAmount: 0, date: '2026-11-10' }
  );

  const { voucher, journal } = createReceiptVoucher(state, {
    customerId: custId,
    customerName: 'بقالة الطيبة',
    treasuryAccountCode: '1120',
    amount: 150,
    currency: 'USD',
    exchangeRate: 5.0,
    entryDate: '2026-11-15',
    note: 'تحويل صرافة طرابلس',
  });

  assert.equal(voucher.amountLYD, 750);
  assert.equal(voucher.beforeBalances.LYD, 450);
  assert.equal(voucher.beforeBalances.USD, 200);
  assert.equal(voucher.afterBalances.LYD, 450);
  assert.equal(voucher.afterBalances.USD, 50);
  assert.equal(voucher.allocations.length, 2);
  assert.equal(voucher.allocations[0].invoiceNo, 'INV-104');
  assert.equal(voucher.allocations[0].allocatedAmount, 100);
  assert.equal(voucher.allocations[0].statusAfter, 'paid');
  assert.equal(voucher.allocations[1].invoiceNo, 'INV-119');
  assert.equal(voucher.allocations[1].allocatedAmount, 50);
  assert.equal(voucher.allocations[1].statusAfter, 'partial');
  assert.equal(journal.totalDebit, 750);
  assert.equal(journal.totalCredit, 750);

  // Split multi-currency balance verification
  const split = computeMultiCurrencyBalances(state, { mode: 'split' });
  const bankRow = split.rows.find((r) => r.code === '1120');
  assert.equal(bankRow.balanceLYD, 750);
  assert.equal(bankRow.byCurrency.USD.debit, 150);
});

test('STEP 112 [3/6]: Bottom-Up DFS COA Tree Rollup + Filtered Journal Book + FSM Reversal', () => {
  const state = createEmptyProjectState({ name: 'قيد شجرة الدليل' });
  createOpeningBalancesEntry(state, {
    entryDate: '2026-11-01',
    lines: [
      { accountCode: '1110', debitLYD: 8400, creditLYD: 0 },
      { accountCode: '1120', debitLYD: 14200, creditLYD: 0 },
      { accountCode: '1200', debitLYD: 11500, creditLYD: 0 },
    ],
    autoBalanceTo3190: true,
  });

  const treeRes = buildCoaTreeWithBalances(state);
  const assets = treeRes.tree.find((n) => n.code === '1000');
  const currentAssets = assets.children.find((n) => n.code === '1100');
  assert.equal(currentAssets.balanceLYD, 22600);
  assert.equal(assets.balanceLYD, 34100);

  const manual = createManualJournalEntry(state, {
    entryDate: '2026-11-12',
    description: 'مصاريف إعلانات فيسبوك',
    lines: [
      { accountCode: '5230', debitLYD: 500, creditLYD: 0 },
      { accountCode: '1110', debitLYD: 0, creditLYD: 500 },
    ],
    costCenterId: 'CC-ONLINE',
  });

  const book = queryJournalBook(state, { costCenterId: 'CC-ONLINE', accountCode: '5230' });
  assert.equal(book.summary.count, 1);
  assert.equal(book.summary.totalDebitLYD, 500);
  assert.equal(book.hashChain.valid, true);

  // Reverse the manual entry and verify cash restored to 8400 & hash chain still valid
  const rev = reverseAccountingJournal(state, {
    batchId: manual.batch.id,
    reason: 'تكرار قيد إعلان',
    reversalDate: '2026-11-13',
  });
  assert.equal(rev.ok, true);
  assert.equal(verifyJournalHashChain(state).valid, true);
  const afterTree = buildCoaTreeWithBalances(state);
  const cashAfter = afterTree.tree.find((n) => n.code === '1000').children.find((n) => n.code === '1100').children.find((n) => n.code === '1110');
  assert.equal(cashAfter.balanceLYD, 8400);
});

test('STEP 112 [4/6]: Stock Adjustment Voucher posts balanced 4210 (Overage) & 5120 (Shrinkage)', () => {
  const state = createEmptyProjectState({ name: 'قيد الجرد' });
  state.inventory = [
    { id: 'itm-1', name: 'قميص قطن', qty: 10, unitCost: 40 },
    { id: 'itm-2', name: 'عطر عود', qty: 10, unitCost: 80 },
  ];

  const { voucher, journal } = createStockAdjustmentVoucher(state, {
    entryDate: '2026-11-20',
    lines: [
      { inventoryItemId: 'itm-1', actualQty: 13, reason: 'زيادة فعلية بالجرد' }, // +3 × 40 = 120 overage -> 4210
      { inventoryItemId: 'itm-2', actualQty: 8, reason: 'تلف عبوتين' },          // -2 × 80 = 160 shrinkage -> 5120
    ],
  });

  assert.equal(voucher.overageLYD, 120);
  assert.equal(voucher.shrinkageLYD, 160);
  assert.equal(state.inventory.find((i) => i.id === 'itm-1').qty, 13);
  assert.equal(state.inventory.find((i) => i.id === 'itm-2').qty, 8);
  assert.equal(journal.isBalanced, true);
  assert.equal(journal.totalDebit, 280);
  assert.ok(journal.lines.some((l) => l.accountCode === '4210' && l.creditLYD === 120));
  assert.ok(journal.lines.some((l) => l.accountCode === '5120' && l.debitLYD === 160));
});

test('STEP 112 [5/6]: Extended Partners (courier / fulfillment / sales_rep) & Rep Commission Settlement', () => {
  const state = createEmptyProjectState({ name: 'قيد المناديب' });
  const rep = upsertExtendedPartner(state, { partnerKind: 'sales_rep', name: 'أحمد الورفلي', city: 'طرابلس', commissionPct: 3 });
  upsertExtendedPartner(state, { partnerKind: 'courier', name: 'شركة السريع', city: 'طرابلس', deliveryFeeLYD: 15 });
  upsertExtendedPartner(state, { partnerKind: 'fulfillment', name: 'مخازن المتوسط 3PL', city: 'مصراتة', storageFeeLYD: 250 });

  assert.equal(listPartnersByKind(state, 'sales_rep').length, 1);
  assert.equal(listPartnersByKind(state, 'courier').length, 1);
  assert.equal(listPartnersByKind(state, 'fulfillment').length, 1);

  state.invoices.push({ id: 'inv-rep-1', salesRepId: rep.id, totalLYD: 10000, date: '2026-11-10' });
  // Pay 120 LYD out of 300 LYD earned commission
  createPaymentVoucher(state, {
    repId: rep.id,
    payeeName: rep.name,
    debitAccountCode: '5240',
    treasuryAccountCode: '1110',
    amount: 120,
    currency: 'LYD',
    entryDate: '2026-11-25',
    note: 'دفعة من عمولة نوفمبر',
  });

  const comms = computeRepCommissions(state, { repId: rep.id });
  assert.equal(comms.length, 1);
  assert.equal(comms[0].totalSalesLYD, 10000);
  assert.equal(comms[0].earnedCommissionLYD, 300);
  assert.equal(comms[0].paidCommissionLYD, 120);
  assert.equal(comms[0].pendingCommissionLYD, 180);
});

test('STEP 112 [6/6]: Live HTTP API + RBAC Enforcement across all new Accounting, Inventory & Partner endpoints', async () => {
  const { tmpDir, app, port, token } = await setupApp('mbv5-112-api-');
  try {
    // 1. Settings (PUT + GET)
    const setRes = await reqJson(port, {
      method: 'PUT',
      path: '/api/accounting/settings',
      token,
      body: { lockDate: '2026-09-30', addCostCenter: { nameAr: 'فرع مصراتة' } },
    });
    assert.equal(setRes.status, 200);
    assert.equal(setRes.json.lockDate, '2026-09-30');
    assert.equal(setRes.json.costCenters.length, 4);

    // 2. Opening Entry (POST)
    const openRes = await reqJson(port, {
      method: 'POST',
      path: '/api/accounting/journal/opening',
      token,
      body: {
        entryDate: '2026-10-01',
        lines: [{ accountCode: '1110', debitLYD: 10000, creditLYD: 0 }],
        autoBalanceTo3190: true,
      },
    });
    assert.equal(openRes.status, 201);
    assert.ok(openRes.json.entryHash);

    // 3. Receipt Voucher (POST)
    const rvRes = await reqJson(port, {
      method: 'POST',
      path: '/api/accounting/vouchers/receipt',
      token,
      body: {
        customerName: 'بقالة النور',
        treasuryAccountCode: '1110',
        amount: 200,
        currency: 'USD',
        exchangeRate: 5,
        entryDate: '2026-10-10',
      },
    });
    assert.equal(rvRes.status, 201);
    assert.equal(rvRes.json.voucher.amountLYD, 1000);

    // 4. COA Tree (GET)
    const treeRes = await reqJson(port, { method: 'GET', path: '/api/accounting/coa-tree', token });
    assert.equal(treeRes.status, 200);
    const assetsNode = treeRes.json.tree.find((n) => n.code === '1000');
    assert.equal(assetsNode.balanceLYD, 10000); // +10000 cash +1000 cash -1000 AR = 10000

    // 5. Journal Book + Hash Chain (GET)
    const jRes = await reqJson(port, { method: 'GET', path: '/api/accounting/journal', token });
    assert.equal(jRes.status, 200);
    assert.equal(jRes.json.hashChain.valid, true);
    assert.equal(jRes.json.summary.count, 2);

    // 6. Extended Partner + Rep Commissions (POST + GET)
    const pRes = await reqJson(port, {
      method: 'POST',
      path: '/api/partners/extended',
      token,
      body: { partnerKind: 'sales_rep', name: 'خالد الطرابلسي', commissionPct: 4 },
    });
    assert.equal(pRes.status, 201);
    const listRes = await reqJson(port, { method: 'GET', path: '/api/partners/by-kind?kind=sales_rep', token });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.json.partners.length, 1);

    const commRes = await reqJson(port, { method: 'GET', path: '/api/reps/commissions', token });
    assert.equal(commRes.status, 200);
    assert.equal(commRes.json.commissions.length, 1);

    // 7. RBAC: staff user without reports.finance / journal.post MUST get 403
    const staffEmail = `staff-${crypto.randomUUID().slice(0, 8)}@qayd.ly`;
    const staffCreate = await reqJson(port, {
      method: 'POST',
      path: '/api/project/members',
      token,
      body: { name: 'موظف كاشير', email: staffEmail, password: 'Password123!', role: 'staff' },
    });
    assert.equal(staffCreate.status, 201);
    const staffLogin = await reqJson(port, {
      method: 'POST',
      path: '/api/auth/login',
      body: { email: staffEmail, password: 'Password123!' },
    });
    assert.equal(staffLogin.status, 200);

    const deniedTree = await reqJson(port, { method: 'GET', path: '/api/accounting/coa-tree', token: staffLogin.json.token });
    assert.equal(deniedTree.status, 403);
    const deniedRv = await reqJson(port, {
      method: 'POST',
      path: '/api/accounting/vouchers/receipt',
      token: staffLogin.json.token,
      body: { amount: 50, currency: 'LYD' },
    });
    assert.equal(deniedRv.status, 403);
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
