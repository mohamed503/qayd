import test from 'node:test';
import assert from 'node:assert/strict';

import { createEmptyProjectState, exportFullBackup, importFullBackup } from '../src/core/migration.js';
import {
  updateAccountingSettings,
  createReceiptVoucher,
  createPaymentVoucher,
  createStockAdjustmentVoucher,
  upsertExtendedPartner,
  computeRepCommissions,
  verifyJournalHashChain,
} from '../src/core/accounting-vouchers.js';

test('STEP 112-R4 [1/4]: Full Backup Export & Restore preserves accountingSettings, vouchers, adjustments, extendedPartners & SHA-256 chain', () => {
  const state = createEmptyProjectState({ name: 'مشروع النسخ الاحتياطي' });
  state.inventory = [{ id: 'itm-b1', name: 'عطر فاخر', qty: 10, unitCost: 50 }];
  updateAccountingSettings(state, { lockDate: '2026-09-30', addCostCenter: { id: 'CC-ZAW', code: 'CC-05', nameAr: 'فرع الزاوية' } });
  createReceiptVoucher(state, { customerName: 'بقالة الأمل', treasuryAccountCode: '1110', amount: 300, currency: 'LYD', entryDate: '2026-10-10' });
  createStockAdjustmentVoucher(state, { entryDate: '2026-10-12', lines: [{ inventoryItemId: 'itm-b1', actualQty: 12 }] });
  upsertExtendedPartner(state, { partnerKind: 'fulfillment', name: 'شركة تخزين طرابلس 3PL', storageFeeLYD: 180 });

  const backup = exportFullBackup(state);
  const restored = importFullBackup(backup);

  assert.equal(restored.accountingSettings.lockDate, '2026-09-30');
  assert.ok(restored.accountingSettings.costCenters.some((c) => c.id === 'CC-ZAW'));
  assert.equal(restored.accountingVouchers.length, 1);
  assert.equal(restored.stockAdjustments.length, 1);
  assert.equal(restored.extendedPartners.length, 1);
  assert.equal(verifyJournalHashChain(restored).valid, true);
  assert.equal(verifyJournalHashChain(restored).totalSealed, 2);
});

test('STEP 112-R4 [2/4]: Stock Adjustment Atomicity — invalid line 2 NEVER mutates line 1 stock & rejects duplicate items', () => {
  const state = createEmptyProjectState({ name: 'اختبار ذرية الجرد' });
  state.inventory = [{ id: 'itm-1', name: 'قميص قطن', qty: 10, unitCost: 40 }];

  // Line 2 missing item -> line 1 must stay qty=10!
  assert.throws(
    () => createStockAdjustmentVoucher(state, {
      entryDate: '2026-11-15',
      lines: [
        { inventoryItemId: 'itm-1', actualQty: 20 },
        { inventoryItemId: 'non-existent', actualQty: 5 },
      ],
    }),
    (err) => err.code === 'INVENTORY_ITEM_NOT_FOUND' && err.statusCode === 404
  );
  assert.equal(state.inventory[0].qty, 10);

  // Duplicate item in same adjustment -> rejected cleanly
  assert.throws(
    () => createStockAdjustmentVoucher(state, {
      entryDate: '2026-11-15',
      lines: [
        { inventoryItemId: 'itm-1', actualQty: 12 },
        { inventoryItemId: 'itm-1', actualQty: 14 },
      ],
    }),
    (err) => err.code === 'DUPLICATE_ADJUSTMENT_ITEM' && err.statusCode === 400
  );
  assert.equal(state.inventory[0].qty, 10);
});

test('STEP 112-R4 [3/4]: Extended Partner validation rejects out-of-range commissionPct & negative fees', () => {
  const state = createEmptyProjectState({ name: 'اختبار الأطراف الموسعة' });
  assert.throws(
    () => upsertExtendedPartner(state, { partnerKind: 'sales_rep', name: 'مندوب خطأ', commissionPct: 120 }),
    (err) => err.code === 'INVALID_COMMISSION_PCT' && err.statusCode === 400
  );
  assert.throws(
    () => upsertExtendedPartner(state, { partnerKind: 'sales_rep', name: 'مندوب سالب', commissionPct: -2 }),
    (err) => err.code === 'INVALID_COMMISSION_PCT' && err.statusCode === 400
  );
  assert.throws(
    () => upsertExtendedPartner(state, { partnerKind: 'courier', name: 'شحن سالب', deliveryFeeLYD: -10 }),
    (err) => err.code === 'INVALID_FEE' && err.statusCode === 400
  );
});

test('STEP 112-R4 [4/4]: Rep Commission calculation filters BOTH sales invoices AND paid commission vouchers by date window', () => {
  const state = createEmptyProjectState({ name: 'اختبار فترة عمولة المندوب' });
  const rep = upsertExtendedPartner(state, { partnerKind: 'sales_rep', name: 'سالم الفيتوري', commissionPct: 5 });
  state.invoices = [
    { id: 'inv-oct', salesRepId: rep.id, totalLYD: 2000, date: '2026-10-15' },
    { id: 'inv-nov', salesRepId: rep.id, totalLYD: 4000, date: '2026-11-10' },
  ];
  // Pay Oct commission in Oct (100 LYD), Nov partial in Nov (50 LYD)
  createPaymentVoucher(state, { repId: rep.id, payeeName: rep.name, debitAccountCode: '5240', treasuryAccountCode: '1110', amount: 100, entryDate: '2026-10-28' });
  createPaymentVoucher(state, { repId: rep.id, payeeName: rep.name, debitAccountCode: '5240', treasuryAccountCode: '1110', amount: 50, entryDate: '2026-11-20' });

  const novOnly = computeRepCommissions(state, { repId: rep.id, fromDate: '2026-11-01', toDate: '2026-11-30' });
  assert.equal(novOnly[0].totalSalesLYD, 4000);
  assert.equal(novOnly[0].earnedCommissionLYD, 200);
  assert.equal(novOnly[0].paidCommissionLYD, 50); // Must NOT subtract Oct payment!
  assert.equal(novOnly[0].pendingCommissionLYD, 150);
});
