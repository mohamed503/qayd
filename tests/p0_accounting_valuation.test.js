import test from 'node:test';
import assert from 'node:assert/strict';
import { createEmptyProjectState } from '../src/core/migration.js';
import { computeBalanceSheetInventoryValuation, ensureDefaultBranchAndWarehouse, applyWarehouseStockDelta } from '../src/core/warehouses.js';
import { computeFinancialSummary } from '../src/core/finance.js';

test('STEP 84B [Valuation 1/2] — شمول variantsAssetValue (DEC-09) في الميزانية بما يشمل المتغير المعطّل ذي الرصيد > 0 وبلا ازدواج مع المنتج الأب', () => {
  const state = createEmptyProjectState('11111111-1111-4111-8111-111111111111', 'متجر ملابس وأحذية');
  state.inventory = [
    { id: '11111111-1111-4111-8111-111111111111', name: 'أكياس تغليف', unit: 'قطعة', qty: 100, min: 10, unitCost: 5 }, // 500 د.ل
  ];
  state.menuItems = [
    {
      id: '22222222-2222-4222-8222-222222222222',
      name: 'حذاء رياضي',
      price: 150,
      unitCost: 80,
      variants: [
        { id: '33333333-3333-4333-8333-333333333333', sku: 'SH-42', stock: 50, cost: 80, isActive: true },  // 4000 د.ل
        { id: '44444444-4444-4444-8444-444444444444', sku: 'SH-43', stock: 50, cost: 80, isActive: false }, // 4000 د.ل (معطّل برصيد > 0!)
      ],
    },
  ];

  const val = computeBalanceSheetInventoryValuation(state);
  assert.equal(val.inventoryItemsAssetValue, 500);
  assert.equal(val.variantsAssetValue, 8000);
  assert.equal(val.totalInventoryAssetValue, 8500);
  assert.equal(val.valuationMethod, 'WAC');

  // التحقق من ظهوره في computeFinancialSummary
  const summary = computeFinancialSummary(state);
  assert.equal(summary.inventoryItemsAssetValue, 500);
  assert.equal(summary.variantsAssetValue, 8000);
  assert.equal(summary.totalInventoryAssetValue, 8500);
});

test('STEP 84B [Valuation 2/2] — تقييم الأصول من warehouseStockBalances متعددة المخازن بدقة 0.001 د.ل', () => {
  const state = createEmptyProjectState('11111111-1111-4111-8111-111111111111', 'متجر');
  const { defaultWarehouse: wh1 } = ensureDefaultBranchAndWarehouse(state);
  applyWarehouseStockDelta(state, {
    warehouseId: wh1.id,
    inventoryItemId: '11111111-1111-4111-8111-111111111111',
    qtyDelta: 4,
    unitCostLYD: 12.125, // 48.500
  });
  applyWarehouseStockDelta(state, {
    warehouseId: wh1.id,
    variantId: '22222222-2222-4222-8222-222222222222',
    qtyDelta: 3,
    unitCostLYD: 33.5, // 100.500
  });

  const val = computeBalanceSheetInventoryValuation(state);
  assert.equal(val.inventoryItemsAssetValue, 48.5);
  assert.equal(val.variantsAssetValue, 100.5);
  assert.equal(val.totalInventoryAssetValue, 149);
});
