/**
 * محرك تقييم المخزون بالمتوسط المرجّح للتكلفة وتوزيع مصاريف الشراء (STEP 81C — DEC-04)
 * - دوال حسابية نقية 100% ومستقلة تماماً عن المخازن (بلا أي اعتماد على warehouse_stock_balances)
 * - القرار المعتمد (DEC-04): WAC + البديل (أ) لتسعير فائض الجرد (current avg_unit_cost_lyd مع fallback لتكلفة مرجعية/آخر شراء)
 * - دقة الدينار الليبي (3 منازل للمبالغ / مليم صحيح، و4 منازل لتكلفة الوحدة عند الحاجة)
 */

import { roundLYD, toMilliemes, fromMilliemes } from './money.js';

export const VALUATION_POLICY = Object.freeze({
  method: 'WAC',
  surplusPricing: 'current_wac_or_fallback', // البديل (أ) المعتمد في DEC-04
});

function createValuationError(code, message) {
  const err = new Error(message || code);
  err.code = code;
  err.statusCode = 422;
  return err;
}

/**
 * حساب المتوسط المرجّح الجديد للتكلفة (WAC) بشكل نقي ومستقل عن المخازن
 */
export function computeNextWacLYD(input = {}) {
  const rawOldQty = input.oldQty ?? input.currentQty ?? 0;
  const rawOldCost = input.oldAvgCost ?? input.currentAvgCostLYD ?? 0;
  const rawInQty = input.inQty ?? input.incomingQty ?? 0;
  const rawInCost = input.inUnitCost ?? input.incomingUnitCostLYD ?? 0;

  const oldQty = Number(rawOldQty);
  const oldAvgCost = Number(rawOldCost);
  const inQty = Number(rawInQty);
  const inUnitCost = Number(rawInCost);

  if (!Number.isFinite(oldQty) || oldQty < 0 || !Number.isFinite(inQty) || inQty < 0) {
    throw createValuationError('ERR_NEGATIVE_QTY', 'الكمية القديمة والواردة يجب أن تكون أرقاماً غير سالبة');
  }
  if (!Number.isFinite(oldAvgCost) || oldAvgCost < 0 || !Number.isFinite(inUnitCost) || inUnitCost < 0) {
    throw createValuationError('ERR_NEGATIVE_COST', 'متوسط التكلفة وتكلفة الشراء الواردة يجب أن تكون أرقاماً غير سالبة');
  }

  const newQty = roundLYD(oldQty + inQty, 4);
  if (newQty === 0) {
    return {
      newQty: 0,
      newAvgCost: 0,
      nextQty: 0,
      nextWacLYD: 0,
      prevValueLYD: 0,
      incomingValueLYD: 0,
      totalValueLYD: 0,
    };
  }

  if (inQty === 0) {
    const keptCost = roundLYD(oldAvgCost, 4);
    const totalValueLYD = roundLYD(oldQty * keptCost, 3);
    return {
      newQty,
      newAvgCost: keptCost,
      nextQty: newQty,
      nextWacLYD: roundLYD(keptCost, 3),
      prevValueLYD: totalValueLYD,
      incomingValueLYD: 0,
      totalValueLYD,
    };
  }

  if (oldQty === 0) {
    const freshCost = roundLYD(inUnitCost, 4);
    const incomingValueLYD = roundLYD(inQty * inUnitCost, 3);
    return {
      newQty,
      newAvgCost: freshCost,
      nextQty: newQty,
      nextWacLYD: roundLYD(freshCost, 3),
      prevValueLYD: 0,
      incomingValueLYD,
      totalValueLYD: incomingValueLYD,
    };
  }

  const prevValueLYD = roundLYD(oldQty * oldAvgCost, 3);
  const incomingValueLYD = roundLYD(inQty * inUnitCost, 3);
  const totalValueLYD = fromMilliemes(toMilliemes(prevValueLYD) + toMilliemes(incomingValueLYD));
  const rawAvg = (oldQty * oldAvgCost + inQty * inUnitCost) / newQty;
  const newAvgCost = roundLYD(rawAvg, 4);

  return {
    newQty,
    newAvgCost,
    nextQty: newQty,
    nextWacLYD: roundLYD(newAvgCost, 3),
    prevValueLYD,
    incomingValueLYD,
    totalValueLYD,
  };
}

export const computeWac = computeNextWacLYD;

/**
 * حساب تكلفة البضاعة المباعة (COGS) لعملية صرف أو مرتجع مبيعات
 */
export function computeCogs({ qty = 0, avgCost = 0 } = {}) {
  const q = Number(qty);
  const c = Number(avgCost);
  if (!Number.isFinite(q) || q < 0) {
    throw createValuationError('ERR_NEGATIVE_QTY', 'كمية الصرف لحساب COGS لا يمكن أن تكون سالبة');
  }
  if (!Number.isFinite(c) || c < 0) {
    throw createValuationError('ERR_NEGATIVE_COST', 'متوسط التكلفة لحساب COGS لا يمكن أن يكون سالباً');
  }
  const cleanQty = roundLYD(q, 4);
  const cleanCost = roundLYD(c, 4);
  const cogsTotal = roundLYD(cleanQty * cleanCost, 3);
  return {
    qty: cleanQty,
    avgCost: cleanCost,
    cogsTotal,
  };
}

/**
 * تحديد تكلفة الوحدة لفائض الجرد (variance > 0) وفق DEC-04 (البديل أ افتراضياً)
 */
export function resolveAuditSurplusUnitCostLYD({
  currentAvgCostLYD = 0,
  lastPurchaseCostLYD = 0,
  overrideUnitCostLYD = null,
  policy = VALUATION_POLICY.surplusPricing,
} = {}) {
  const cur = Number(currentAvgCostLYD);
  const last = Number(lastPurchaseCostLYD);
  const ovr = overrideUnitCostLYD !== null && overrideUnitCostLYD !== undefined ? Number(overrideUnitCostLYD) : null;

  if (!Number.isFinite(cur) || cur < 0 || !Number.isFinite(last) || last < 0 || (ovr !== null && (!Number.isFinite(ovr) || ovr < 0))) {
    throw createValuationError('ERR_INVALID_RETURN_COST', 'تكلفة تسعير الفائض يجب أن تكون رقماً غير سالب');
  }

  if (policy === 'manual_override') {
    if (ovr === null || ovr <= 0) {
      throw createValuationError('ERR_INVALID_RETURN_COST', 'سياسة التكلفة اليدوية تتطلب إدخال تكلفة استبدال موجبة');
    }
    return { unitCostLYD: roundLYD(ovr, 4), source: 'manual_override' };
  }

  if (policy === 'latest_purchase') {
    if (last > 0) return { unitCostLYD: roundLYD(last, 4), source: 'latest_purchase' };
    if (cur > 0) return { unitCostLYD: roundLYD(cur, 4), source: 'current_wac_fallback' };
    if (ovr !== null && ovr > 0) return { unitCostLYD: roundLYD(ovr, 4), source: 'manual_fallback' };
    throw createValuationError('ERR_INVALID_RETURN_COST', 'لا توجد تكلفة مرجعية صالحة لتسعير فائض الجرد');
  }

  // البديل (أ) المعتمد في DEC-04: current avg_unit_cost_lyd ثم fallback لآخر شراء أو تكلفة مرجعية معتمدة
  if (cur > 0) return { unitCostLYD: roundLYD(cur, 4), source: 'current_wac' };
  if (ovr !== null && ovr > 0) return { unitCostLYD: roundLYD(ovr, 4), source: 'reference_override' };
  if (last > 0) return { unitCostLYD: roundLYD(last, 4), source: 'latest_purchase_fallback' };
  throw createValuationError('ERR_INVALID_RETURN_COST', 'متوسط التكلفة الحالي صفر ولا توجد تكلفة مرجعية أو آخر شراء لتسعير فائض الجرد');
}

/**
 * توزيع المصاريف الإضافية لفاتورة الشراء (نقل، تحميل، عمولة، جمارك — Landed Cost)
 * بنسبة وتناسب حسب قيمة كل بند (qty × unitPriceLYD) بدقة مليم واحد (0.001 د.ل)
 * مع جبر أي فرق تقريب (±0.001 د.ل) على أكبر بند قيمةً لضمان تطابق المجموع 100%.
 */
export function allocateLandedCostProRata(lines = [], extraExpensesLYD = 0) {
  if (!Array.isArray(lines) || lines.length === 0) {
    throw createValuationError('ERR_NEGATIVE_QTY', 'يجب تمرير بند واحد على الأقل لتوزيع مصاريف الشراء');
  }
  const extra = Number(extraExpensesLYD);
  if (!Number.isFinite(extra) || extra < 0) {
    throw createValuationError('ERR_NEGATIVE_COST', 'المصاريف الإضافية لفاتورة الشراء لا يمكن أن تكون سالبة');
  }

  const normalized = lines.map((line, index) => {
    const qty = Number(line?.qty ?? 1);
    const unitPriceLYD = Number(line?.unitPriceLYD ?? line?.unitCost ?? line?.price ?? 0);
    if (!Number.isFinite(qty) || qty <= 0) {
      throw createValuationError('ERR_NEGATIVE_QTY', `كمية غير صالحة في البند رقم ${index + 1}`);
    }
    if (!Number.isFinite(unitPriceLYD) || unitPriceLYD < 0) {
      throw createValuationError('ERR_NEGATIVE_COST', `سعر شراء غير صالح في البند رقم ${index + 1}`);
    }
    const baseTotalMilliemes = toMilliemes(roundLYD(qty * unitPriceLYD, 3));
    return {
      ...line,
      qty: roundLYD(qty, 4),
      unitPriceLYD: roundLYD(unitPriceLYD, 4),
      baseTotalMilliemes,
      baseTotalLYD: fromMilliemes(baseTotalMilliemes),
    };
  });

  const subtotalMilliemes = normalized.reduce((acc, l) => acc + l.baseTotalMilliemes, 0);
  if (subtotalMilliemes <= 0) {
    throw createValuationError('ERR_NEGATIVE_COST', 'إجمالي قيمة بنود الفاتورة يجب أن يكون أكبر من صفر للتوزيع النسبي');
  }

  const extraMilliemes = toMilliemes(roundLYD(extra, 3));
  let allocatedSumMilliemes = 0;
  let maxIdx = 0;

  const distributed = normalized.map((l, idx) => {
    if (l.baseTotalMilliemes > normalized[maxIdx].baseTotalMilliemes) {
      maxIdx = idx;
    }
    const weight = l.baseTotalMilliemes / subtotalMilliemes;
    const shareMilliemes = Math.round(extraMilliemes * weight);
    allocatedSumMilliemes += shareMilliemes;
    return {
      ...l,
      weight: roundLYD(weight, 6),
      shareMilliemes,
    };
  });

  // جبر فرق التقريب بالملّيم على أكبر بند قيمةً لضمان تطابق المجموع 100.000%
  const roundingDiffMilliemes = extraMilliemes - allocatedSumMilliemes;
  if (roundingDiffMilliemes !== 0) {
    distributed[maxIdx].shareMilliemes += roundingDiffMilliemes;
  }

  const finalLines = distributed.map((l) => {
    const allocatedExpenseLYD = fromMilliemes(l.shareMilliemes);
    const landedTotalLYD = fromMilliemes(l.baseTotalMilliemes + l.shareMilliemes);
    const landedUnitCostLYD = roundLYD(landedTotalLYD / l.qty, 4);
    const { baseTotalMilliemes, shareMilliemes, ...publicLine } = l;
    return {
      ...publicLine,
      allocatedExpenseLYD,
      landedTotalLYD,
      landedUnitCostLYD,
    };
  });

  const subtotalLYD = fromMilliemes(subtotalMilliemes);
  const cleanExtraLYD = fromMilliemes(extraMilliemes);
  const grandTotalLYD = fromMilliemes(subtotalMilliemes + extraMilliemes);

  return {
    lines: finalLines,
    subtotalLYD,
    extraExpensesLYD: cleanExtraLYD,
    grandTotalLYD,
    roundingAdjustmentLYD: fromMilliemes(roundingDiffMilliemes),
  };
}
