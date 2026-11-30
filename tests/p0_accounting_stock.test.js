import test from 'node:test';
import assert from 'node:assert/strict';
import { createEmptyProjectState } from '../src/core/migration.js';
import { computeHistoricalReconciliationDelta, recordStockMovement } from '../src/core/inventory.js';
import { recordPurchaseInvoice } from '../src/core/procurement.js';
import { computeFinancialSummary } from '../src/core/finance.js';

test('STEP 81A [1/4] — recordPurchaseInvoice يسجّل حركة purchase_in تلقائياً في inventoryMovements بلا تعديل صامت', () => {
  const state = createEmptyProjectState('11111111-1111-4111-8111-111111111111', 'متجر أحذية');
  const itemId = '22222222-2222-4222-8222-222222222222';
  state.inventory = [{ id: itemId, name: 'جلد طبيعي', unit: 'متر', qty: 10, min: 3, unitCost: 25 }];

  const inv = recordPurchaseInvoice(state, {
    supplierName: 'مورد الجلود',
    totalAmount: 300,
    paidAmount: 150,
    payMethod: 'cash',
    idempotencyKey: 'pur-idem-81a-1',
    items: [{ invId: itemId, qty: 10, unitCost: 30 }],
  });

  assert.equal(state.inventory[0].qty, 20);
  assert.equal(state.inventory[0].unitCost, 30);
  assert.equal(inv.movements.length, 1);
  assert.equal(inv.movements[0].type, 'purchase_in');
  assert.equal(inv.movements[0].movement_type, 'purchase_in');
  assert.equal(inv.movements[0].qtyDelta, 10);
  assert.equal(inv.movements[0].referenceId, inv.id);
  assert.equal(state.inventoryMovements.length, 1);
  assert.equal(state.inventoryMovements[0].type, 'purchase_in');
});

test('STEP 81A [2/4] — المصالحة التاريخية: qty === SUM(movements) + openingReconciliationDelta بفارق 0.000 ودون تعديل الأرصدة القديمة أو netProfit', () => {
  const state = createEmptyProjectState('11111111-1111-4111-8111-111111111111', 'متجر حقائب');
  const itemId = '33333333-3333-4333-8333-333333333333';
  // رصيد تاريخي قديم 12.5 بلا حركات سابقة
  state.inventory = [{ id: itemId, name: 'قماش كانفاس', unit: 'متر', qty: 12.5, min: 2, unitCost: 14 }];
  const profitBefore = computeFinancialSummary(state).netProfit;

  // تسجيل فاتورة شراء + حركة سحب
  recordPurchaseInvoice(state, {
    supplierName: 'مورد القماش',
    totalAmount: 100,
    paidAmount: 0,
    items: [{ invId: itemId, qty: 7.5, unitCost: 13.333 }],
  });
  recordStockMovement(state, {
    inventoryItemId: itemId,
    type: 'order_out',
    qtyDelta: -4,
    unitCost: 13.333,
  });

  const rec = computeHistoricalReconciliationDelta(state);
  assert.equal(rec.balanced, true);
  assert.equal(rec.maxDiscrepancy, 0);
  assert.equal(rec.items.length, 1);
  assert.equal(rec.items[0].currentQty, 16); // 12.5 + 7.5 - 4
  assert.equal(rec.items[0].movementsSum, 3.5); // +7.5 - 4
  assert.equal(rec.items[0].openingReconciliationDelta, 12.5);
  assert.equal(rec.items[0].reconstructedQty, 16);
  assert.equal(rec.items[0].discrepancy, 0);

  // لم يتم المساس بالأرصدة القديمة ولا بصافي الربح
  assert.equal(state.inventory[0].qty, 16);
  assert.equal(computeFinancialSummary(state).netProfit, profitBefore);
});

test('STEP 81A [3/4] — منع التكرار بـ 409 DUPLICATE_IDEMPOTENCY_KEY عند إعادة إرسال فاتورة الشراء', () => {
  const state = createEmptyProjectState('11111111-1111-4111-8111-111111111111', 'متجر ملابس');
  const itemId = '44444444-4444-4444-8444-444444444444';
  state.inventory = [{ id: itemId, name: 'أزرار', unit: 'علبة', qty: 5, min: 1, unitCost: 10 }];

  recordPurchaseInvoice(state, {
    supplierName: 'مورد إكسسوارات',
    totalAmount: 50,
    paidAmount: 50,
    idempotencyKey: 'dup-pur-key',
    items: [{ invId: itemId, qty: 5, unitCost: 10 }],
  });
  assert.equal(state.inventory[0].qty, 10);

  assert.throws(
    () => recordPurchaseInvoice(state, {
      supplierName: 'مورد إكسسوارات',
      totalAmount: 50,
      paidAmount: 50,
      idempotencyKey: 'dup-pur-key',
      items: [{ invId: itemId, qty: 5, unitCost: 10 }],
    }),
    (err) => err.code === 'DUPLICATE_IDEMPOTENCY_KEY' && err.statusCode === 409
  );
  assert.equal(state.inventory[0].qty, 10);
  assert.equal(state.inventoryMovements.length, 1);
});

test('STEP 81A [4/4] — Rollback كامل (All-or-Nothing) بـ 422 INVALID_QTY_OR_COST عند فشل أي سطر في فاتورة الشراء', () => {
  const state = createEmptyProjectState('11111111-1111-4111-8111-111111111111', 'متجر');
  const item1 = '55555555-5555-4555-8555-555555555555';
  const item2 = '66666666-6666-4666-8666-666666666666';
  state.inventory = [
    { id: item1, name: 'صنف 1', unit: 'قطعة', qty: 10, min: 1, unitCost: 5 },
    { id: item2, name: 'صنف 2', unit: 'قطعة', qty: 10, min: 1, unitCost: 5 },
  ];

  assert.throws(
    () => recordPurchaseInvoice(state, {
      supplierName: 'مورد',
      totalAmount: 100,
      paidAmount: 50,
      items: [
        { invId: item1, qty: 5, unitCost: 10 },
        { invId: item2, qty: -3, unitCost: 10 }, // سطر تالف
      ],
    }),
    (err) => err.code === 'INVALID_QTY_OR_COST' && err.statusCode === 422
  );

  // لم يُعدّل أي صنف ولم تُضف أي فاتورة أو حركة أو قيد
  assert.equal(state.inventory[0].qty, 10);
  assert.equal(state.inventory[1].qty, 10);
  assert.equal(state.purchaseInvoices.length, 0);
  assert.equal(state.inventoryMovements.length, 0);
  assert.equal(state.ledger.length, 0);
});
