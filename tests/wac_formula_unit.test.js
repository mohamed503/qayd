import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VALUATION_POLICY,
  computeNextWacLYD,
  computeWac,
  computeCogs,
  resolveAuditSurplusUnitCostLYD,
  allocateLandedCostProRata,
} from '../src/core/wac.js';

test('STEP 81C [1/5] — معادلة WAC النقية: 10×20 + 10×30 => 25.000 و 0×0 + 5×18 => 18.000', () => {
  assert.equal(VALUATION_POLICY.method, 'WAC');
  assert.equal(VALUATION_POLICY.surplusPricing, 'current_wac_or_fallback');

  const r1 = computeNextWacLYD({ oldQty: 10, oldAvgCost: 20, inQty: 10, inUnitCost: 30 });
  assert.equal(r1.newQty, 20);
  assert.equal(r1.newAvgCost, 25);
  assert.equal(r1.nextWacLYD, 25);
  assert.equal(r1.totalValueLYD, 500);

  const r2 = computeWac({ oldQty: 0, oldAvgCost: 0, inQty: 5, inUnitCost: 18 });
  assert.equal(r2.newQty, 5);
  assert.equal(r2.newAvgCost, 18);
  assert.equal(r2.nextWacLYD, 18);
  assert.equal(r2.totalValueLYD, 90);

  // عدم ورود كمية جديدة يحافظ على المتوسط القديم
  const r3 = computeNextWacLYD({ oldQty: 7, oldAvgCost: 14.375, inQty: 0, inUnitCost: 99 });
  assert.equal(r3.newQty, 7);
  assert.equal(r3.newAvgCost, 14.375);

  // رصيد صفري كلي
  const r4 = computeNextWacLYD({ oldQty: 0, oldAvgCost: 0, inQty: 0, inUnitCost: 0 });
  assert.equal(r4.newQty, 0);
  assert.equal(r4.newAvgCost, 0);
});

test('STEP 81C [2/5] — رفض القيم السالبة وغير الصالحة بـ ERR_NEGATIVE_QTY و ERR_NEGATIVE_COST + حساب COGS', () => {
  assert.throws(
    () => computeNextWacLYD({ oldQty: -1, oldAvgCost: 10, inQty: 5, inUnitCost: 10 }),
    (e) => e.code === 'ERR_NEGATIVE_QTY' && e.statusCode === 422
  );
  assert.throws(
    () => computeNextWacLYD({ oldQty: 5, oldAvgCost: 10, inQty: -2, inUnitCost: 10 }),
    (e) => e.code === 'ERR_NEGATIVE_QTY' && e.statusCode === 422
  );
  assert.throws(
    () => computeNextWacLYD({ oldQty: 5, oldAvgCost: -1, inQty: 2, inUnitCost: 10 }),
    (e) => e.code === 'ERR_NEGATIVE_COST' && e.statusCode === 422
  );
  assert.throws(
    () => computeNextWacLYD({ oldQty: 5, oldAvgCost: 10, inQty: 2, inUnitCost: -5 }),
    (e) => e.code === 'ERR_NEGATIVE_COST' && e.statusCode === 422
  );

  const cogs = computeCogs({ qty: 3, avgCost: 25.3333 });
  assert.equal(cogs.cogsTotal, 76);
  assert.throws(() => computeCogs({ qty: -1, avgCost: 10 }), (e) => e.code === 'ERR_NEGATIVE_QTY');
  assert.throws(() => computeCogs({ qty: 1, avgCost: -10 }), (e) => e.code === 'ERR_NEGATIVE_COST');
});

test('STEP 81C [3/5] — تسعير فائض الجرد وفق البديل (أ) المعتمد في DEC-04', () => {
  const a1 = resolveAuditSurplusUnitCostLYD({ currentAvgCostLYD: 42.5, lastPurchaseCostLYD: 50 });
  assert.deepEqual(a1, { unitCostLYD: 42.5, source: 'current_wac' });

  // إذا كان المتوسط الحالي 0، يُستخدم آخر سعر شراء أو التكلفة المرجعية
  const a2 = resolveAuditSurplusUnitCostLYD({ currentAvgCostLYD: 0, lastPurchaseCostLYD: 38.25 });
  assert.deepEqual(a2, { unitCostLYD: 38.25, source: 'latest_purchase_fallback' });

  const a3 = resolveAuditSurplusUnitCostLYD({ currentAvgCostLYD: 0, lastPurchaseCostLYD: 0, overrideUnitCostLYD: 40 });
  assert.deepEqual(a3, { unitCostLYD: 40, source: 'reference_override' });

  // إذا كانت جميع التكاليف 0 يُرفض بـ ERR_INVALID_RETURN_COST
  assert.throws(
    () => resolveAuditSurplusUnitCostLYD({ currentAvgCostLYD: 0, lastPurchaseCostLYD: 0 }),
    (e) => e.code === 'ERR_INVALID_RETURN_COST' && e.statusCode === 422
  );
});

test('STEP 81C [4/5] — توزيع مصاريف الشراء الإضافية (Landed Cost) بنسبة وتناسب على مثال المالك (10 + 20 + 6 مصاريف = 36)', () => {
  const res = allocateLandedCostProRata(
    [
      { name: 'صنف 1', qty: 1, unitPriceLYD: 10 },
      { name: 'صنف 2', qty: 1, unitPriceLYD: 20 },
    ],
    6
  );

  assert.equal(res.subtotalLYD, 30);
  assert.equal(res.extraExpensesLYD, 6);
  assert.equal(res.grandTotalLYD, 36);
  assert.equal(res.lines[0].allocatedExpenseLYD, 2);
  assert.equal(res.lines[0].landedUnitCostLYD, 12);
  assert.equal(res.lines[1].allocatedExpenseLYD, 4);
  assert.equal(res.lines[1].landedUnitCostLYD, 24);
});

test('STEP 81C [5/5] — دقة المليم وجبر فروقات التقريب في توزيع Landed Cost على 3 بنود متساوية (10.000 د.ل مصاريف)', () => {
  const res = allocateLandedCostProRata(
    [
      { name: 'بند أ', qty: 2, unitPriceLYD: 50 },
      { name: 'بند ب', qty: 2, unitPriceLYD: 50 },
      { name: 'بند ج', qty: 2, unitPriceLYD: 50 },
    ],
    10
  );

  const totalAllocated = Number(
    res.lines.reduce((s, l) => s + l.allocatedExpenseLYD, 0).toFixed(3)
  );
  assert.equal(totalAllocated, 10, 'مجموع المصاريف الموزعة يجب أن يطابق 10.000 بالملّيم');
  assert.equal(res.grandTotalLYD, 310);
});
