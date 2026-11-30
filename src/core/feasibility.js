/**
 * محرك دراسة الجدوى الاحترافية (STEP 49 — المرحلة 12)
 * يحسب نقطة التعادل (وحدات + د.ل)، فترة الاسترداد (بالأشهر)، العائد على الاستثمار (ROI %)،
 * 3 سيناريوهات تلقائية (متحفظ / واقعي / متفائل)، توقعات التدفق النقدي لـ 6 و12 شهراً،
 * درجة جدوى المشروع (0–100) مع توصية واضحة وأهم تحذيرين عمليين للسوق الليبي.
 * يعتمد بالكامل على حسابات الدرهم الليبي الدقيقة (3 خانات عشرية عبر money.js).
 */

import { roundLYD, addLYD, subLYD, mulLYD, pctLYD, clampNonNegative, todayISO } from './money.js';

export const SCENARIO_PRESETS = [
  { key: 'conservative', label: 'متحفظ', subtitle: '65% من المبيعات المتوقعة', unitsFactor: 0.65 },
  { key: 'realistic', label: 'واقعي', subtitle: '100% من المبيعات المتوقعة', unitsFactor: 1.0 },
  { key: 'optimistic', label: 'متفائل', subtitle: '135% من المبيعات المتوقعة', unitsFactor: 1.35 },
];

export const DEFAULT_FEASIBILITY_INPUT = {
  projectName: 'مشروعي الجديد',
  productName: 'المنتج الرئيسي',
  capex: 3000,
  workingCapitalReserve: 500,
  fixedMonthlyOpex: 600,
  unitCost: 25,
  sellingPrice: 55,
  expectedMonthlyUnits: 60,
  expectedReturnRatePct: 5,
  updatedAt: null,
};

function clampNumber(val, min, max, fallback = 0) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function normalizeFeasibilityInput(raw = {}, fallbackProjectName = '') {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    projectName: String(src.projectName || fallbackProjectName || DEFAULT_FEASIBILITY_INPUT.projectName).trim().slice(0, 120),
    productName: String(src.productName || DEFAULT_FEASIBILITY_INPUT.productName).trim().slice(0, 120),
    capex: clampNonNegative(src.capex ?? DEFAULT_FEASIBILITY_INPUT.capex),
    workingCapitalReserve: clampNonNegative(src.workingCapitalReserve ?? DEFAULT_FEASIBILITY_INPUT.workingCapitalReserve),
    fixedMonthlyOpex: clampNonNegative(src.fixedMonthlyOpex ?? DEFAULT_FEASIBILITY_INPUT.fixedMonthlyOpex),
    unitCost: clampNonNegative(src.unitCost ?? DEFAULT_FEASIBILITY_INPUT.unitCost),
    sellingPrice: clampNonNegative(src.sellingPrice ?? DEFAULT_FEASIBILITY_INPUT.sellingPrice),
    expectedMonthlyUnits: Math.max(1, Math.round(clampNumber(src.expectedMonthlyUnits ?? DEFAULT_FEASIBILITY_INPUT.expectedMonthlyUnits, 1, 1000000, 60))),
    expectedReturnRatePct: roundLYD(clampNumber(src.expectedReturnRatePct ?? DEFAULT_FEASIBILITY_INPUT.expectedReturnRatePct, 0, 50, 5), 1),
    updatedAt: src.updatedAt ? String(src.updatedAt).slice(0, 32) : todayISO(),
  };
}

/**
 * استخراج مدخلات التسعير تلقائياً من حاسبة التسعير (state.calc) أو متوسط منتجات المتجر
 */
export function extractPricingCalculatorDefaults(state) {
  const c = state && state.calc && typeof state.calc === 'object' ? state.calc : null;
  if (c) {
    const yieldQty = Math.max(1, Number(c.yieldQty) || 1);
    const ingCost = (c.ingredients || []).reduce((acc, i) => {
      const pQty = Math.max(0.0001, Number(i.packQty) || 1);
      return addLYD(acc, mulLYD(Number(i.packPrice) || 0, (Number(i.usedQty) || 0) / pQty));
    }, 0);
    const labor = mulLYD(Number(c.hours) || 0, Number(c.hourlyRate) || 0);
    const batchBase = addLYD(addLYD(ingCost, Number(c.batchOver) || 0), labor);
    const wasteFactor = 1 + (clampNumber(c.waste, 0, 50, 5) / 100);
    const unitCost = roundLYD(addLYD(mulLYD(batchBase, wasteFactor / yieldQty), Number(c.packUnit) || 0), 3);
    const margin = clampNumber(c.margin, 5, 85, 35);
    const rawSell = unitCost > 0 ? roundLYD(unitCost / (1 - margin / 100), 3) : 0;
    const sellPrice = c.roundToQuarter && rawSell > 0 ? roundLYD(Math.ceil(rawSell * 4) / 4, 3) : rawSell;

    if (unitCost > 0 && sellPrice > 0) {
      return {
        source: 'pricing_calculator',
        productName: String(c.name || '').trim() || 'منتج حاسبة التسعير',
        unitCost,
        sellingPrice: sellPrice,
        fixedMonthlyOpex: clampNonNegative(c.fixedMonthly || 0),
      };
    }
  }

  // بديل ذكي: استخدام أول منتج له سعر وتكلفة من قائمة المتجر
  const items = Array.isArray(state && state.menuItems) ? state.menuItems : [];
  const priced = items.find((m) => Number(m.price) > 0);
  if (priced) {
    const sellingPrice = roundLYD(Number(priced.price), 3);
    const rawCost = Number(priced.unitCost || priced.cost || 0);
    const unitCost = rawCost > 0 ? roundLYD(rawCost, 3) : roundLYD(sellingPrice * 0.55, 3);
    return {
      source: 'store_product',
      productName: String(priced.name || 'منتج المتجر').trim(),
      unitCost,
      sellingPrice,
      fixedMonthlyOpex: clampNonNegative((c && c.fixedMonthly) || 0),
    };
  }

  return {
    source: 'default',
    productName: DEFAULT_FEASIBILITY_INPUT.productName,
    unitCost: DEFAULT_FEASIBILITY_INPUT.unitCost,
    sellingPrice: DEFAULT_FEASIBILITY_INPUT.sellingPrice,
    fixedMonthlyOpex: DEFAULT_FEASIBILITY_INPUT.fixedMonthlyOpex,
  };
}

function evaluateScenario(input, preset, totalInitialCapital) {
  const monthlyUnits = Math.max(1, Math.round(input.expectedMonthlyUnits * preset.unitsFactor));
  const grossRevenueLYD = mulLYD(input.sellingPrice, monthlyUnits);
  const returnLossLYD = roundLYD(grossRevenueLYD * (input.expectedReturnRatePct / 100), 3);
  const monthlyRevenueLYD = subLYD(grossRevenueLYD, returnLossLYD);
  const monthlyVariableCostLYD = mulLYD(input.unitCost, monthlyUnits);
  const monthlyFixedOpexLYD = input.fixedMonthlyOpex;
  const monthlyGrossProfitLYD = subLYD(monthlyRevenueLYD, monthlyVariableCostLYD);
  const monthlyNetProfitLYD = subLYD(monthlyGrossProfitLYD, monthlyFixedOpexLYD);
  const netMarginPct = monthlyRevenueLYD > 0 ? pctLYD(monthlyNetProfitLYD, monthlyRevenueLYD, 1) : 0;
  const annualRevenueLYD = mulLYD(monthlyRevenueLYD, 12);
  const annualNetProfitLYD = mulLYD(monthlyNetProfitLYD, 12);
  const paybackMonths = monthlyNetProfitLYD > 0
    ? (totalInitialCapital > 0 ? roundLYD(totalInitialCapital / monthlyNetProfitLYD, 1) : 0)
    : null;
  const roi12mPct = totalInitialCapital > 0
    ? pctLYD(annualNetProfitLYD, totalInitialCapital, 1)
    : (annualNetProfitLYD > 0 ? 100 : 0);

  return {
    key: preset.key,
    label: preset.label,
    subtitle: preset.subtitle,
    unitsFactor: preset.unitsFactor,
    monthlyUnits,
    grossRevenueLYD,
    returnLossLYD,
    monthlyRevenueLYD,
    monthlyVariableCostLYD,
    monthlyFixedOpexLYD,
    monthlyGrossProfitLYD,
    monthlyNetProfitLYD,
    netMarginPct,
    annualRevenueLYD,
    annualNetProfitLYD,
    paybackMonths,
    roi12mPct,
    isProfitable: monthlyNetProfitLYD > 0,
  };
}

function buildTopRisks(input, metrics, scenarios) {
  const risks = [];
  const conservative = scenarios.find((s) => s.key === 'conservative');
  const realistic = scenarios.find((s) => s.key === 'realistic');

  if (metrics.contributionMarginPerUnit <= 0) {
    risks.push({
      code: 'NEGATIVE_UNIT_MARGIN',
      severity: 'high',
      title: 'خسارة على كل قطعة مباعة',
      detail: `سعر البيع الفعلي بعد المرتجعات (${metrics.effectiveUnitRevenueLYD} د.ل) لا يغطي تكلفة الوحدة (${input.unitCost} د.ل).`,
      mitigation: 'ارفع سعر البيع أو خفّض تكلفة المواد والتغليف فوراً قبل بدء البيع.',
    });
  } else if (metrics.contributionMarginPct < 25) {
    risks.push({
      code: 'THIN_UNIT_MARGIN',
      severity: 'high',
      title: 'هامش مساهمة ضيّق للوحدة',
      detail: `هامش المساهمة يبلغ ${metrics.contributionMarginPct}% فقط، مما يجعل المشروع هشاً أمام تغير أسعار الصرف أو الإعلانات.`,
      mitigation: 'استهدف هامش مساهمة لا يقل عن 35% عبر الباقات المجمّعة أو تحسين الموردين.',
    });
  }

  if (metrics.breakEvenUnits !== null && input.expectedMonthlyUnits < metrics.breakEvenUnits) {
    risks.push({
      code: 'BELOW_BREAK_EVEN',
      severity: 'high',
      title: 'المبيعات المتوقعة أقل من نقطة التعادل',
      detail: `تحتاج إلى بيع ${metrics.breakEvenUnits} قطعة شهرياً للتعادل بينما توقعك الواقعي ${input.expectedMonthlyUnits} قطعة فقط.`,
      mitigation: 'قلّل المصاريف الثابتة الشهرية أو ضاعف خطة التسويق للوصول إلى حجم التعادل.',
    });
  } else if (conservative && !conservative.isProfitable) {
    risks.push({
      code: 'CONSERVATIVE_LOSS',
      severity: 'medium',
      title: 'حساسية عالية لانخفاض المبيعات',
      detail: `إذا تراجعت المبيعات إلى السيناريو المتحفظ (${conservative.monthlyUnits} قطعة) سيتحول المشروع لخسارة شهرية قدرها ${Math.abs(conservative.monthlyNetProfitLYD)} د.ل.`,
      mitigation: 'احتفظ باحتياطي سيولة يغطي 3 أشهر من المصاريف الثابتة وقلّل الالتزامات الثابتة في البداية.',
    });
  }

  if (realistic && (realistic.paybackMonths === null || realistic.paybackMonths > 12)) {
    risks.push({
      code: 'SLOW_PAYBACK',
      severity: realistic.paybackMonths === null ? 'high' : 'medium',
      title: 'فترة استرداد رأس المال طويلة',
      detail: realistic.paybackMonths === null
        ? 'المشروع لا يحقق فائضاً نقدياً شهرياً لاسترداد رأس المال التأسيسي.'
        : `استرداد رأس المال (${metrics.totalInitialCapitalLYD} د.ل) يستغرق ${realistic.paybackMonths} شهراً (أكثر من سنة).`,
      mitigation: 'ابدأ بنسخة منزلية مصغّرة (MVP) لتقليص رأس المال التأسيسي بنسبة 30%–50%.',
    });
  }

  if (input.expectedReturnRatePct >= 12) {
    risks.push({
      code: 'HIGH_RETURN_EROSION',
      severity: 'medium',
      title: 'استنزاف الأرباح بسبب نسبة الرواجع',
      detail: `نسبة المرتجعات المقدّرة (${input.expectedReturnRatePct}%) تقتطع ${realistic ? realistic.returnLossLYD : 0} د.ل شهرياً من إيراداتك.`,
      mitigation: 'فعّل تأكيد الطلبية عبر واتساب أو عربون رمزي للمدن البعيدة لتقليل الرواجع.',
    });
  }

  if (realistic && realistic.monthlyRevenueLYD > 0 && (input.fixedMonthlyOpex / realistic.monthlyRevenueLYD) > 0.35) {
    risks.push({
      code: 'HEAVY_FIXED_OPEX',
      severity: 'medium',
      title: 'عبء المصاريف الثابتة مرتفع',
      detail: `المصاريف الثابتة تمثل ${pctLYD(input.fixedMonthlyOpex, realistic.monthlyRevenueLYD, 1)}% من إيرادات السيناريو الواقعي.`,
      mitigation: 'حوّل المصاريف الثابتة إلى متغيرة (عمولة لكل طلبية بدلاً من تكاليف شهرية ثابتة).',
    });
  }

  // إذا كان المشروع قوياً جداً ولا توجد مخاطر حرجة، نقدم أهم نقطتي انتباه تشغيليتين
  if (risks.length < 2) {
    const defaults = [
      {
        code: 'FX_SUPPLY_VOLATILITY',
        severity: 'low',
        title: 'تذبذب أسعار المواد الخام وسعر الصرف',
        detail: 'ارتفاع تكلفة المكونات أو الشحن بنسبة 15% قد يقلّص صافي الربح إن لم يُراجع السعر شهرياً.',
        mitigation: 'راجع تكلفة الوحدة في حاسبة التسعير كل شهر واحتفظ بمورّد بديل للمواد الأساسية.',
      },
      {
        code: 'DEMAND_VALIDATION',
        severity: 'low',
        title: 'اختبار الطلب الفعلي قبل التوسّع',
        detail: 'الأرقام تعتمد على بيع ' + input.expectedMonthlyUnits + ' قطعة شهرياً بانتظام طوال السنة.',
        mitigation: 'اختبر السوق بدفعة أولى مصغّرة خلال أول 14 يوماً قبل شراء مخزون كبير.',
      },
    ];
    for (const d of defaults) {
      if (risks.length >= 2) break;
      if (!risks.some((r) => r.code === d.code)) risks.push(d);
    }
  }

  return risks.slice(0, 2);
}

/**
 * الدالة الرئيسية لحساب دراسة الجدوى الاحترافية بالكامل
 */
export function computeFeasibilityStudy(rawInput = {}, fallbackProjectName = '') {
  const input = normalizeFeasibilityInput(rawInput, fallbackProjectName);
  const totalInitialCapitalLYD = addLYD(input.capex, input.workingCapitalReserve);

  // اقتصاديات الوحدة بعد خصم أثر نسبة المرتجع/الهدر المتوقعة
  const effectiveUnitRevenueLYD = roundLYD(input.sellingPrice * (1 - input.expectedReturnRatePct / 100), 3);
  const contributionMarginPerUnit = subLYD(effectiveUnitRevenueLYD, input.unitCost);
  const contributionMarginPct = effectiveUnitRevenueLYD > 0
    ? pctLYD(contributionMarginPerUnit, effectiveUnitRevenueLYD, 1)
    : 0;

  // نقطة التعادل الشهرية واليومية
  let breakEvenUnits = null;
  let breakEvenRevenueLYD = null;
  let dailyBreakEvenUnits = null;
  if (contributionMarginPerUnit > 0) {
    breakEvenUnits = input.fixedMonthlyOpex > 0 ? Math.ceil(input.fixedMonthlyOpex / contributionMarginPerUnit) : 0;
    breakEvenRevenueLYD = mulLYD(input.sellingPrice, breakEvenUnits);
    dailyBreakEvenUnits = roundLYD(breakEvenUnits / 30, 1);
  }

  // السيناريوهات الثلاثة التلقائية
  const scenarios = SCENARIO_PRESETS.map((preset) => evaluateScenario(input, preset, totalInitialCapitalLYD));
  const conservative = scenarios[0];
  const realistic = scenarios[1];
  const optimistic = scenarios[2];

  // توقعات التدفق النقدي الشهرية (1 إلى 12 شهراً للسيناريو الواقعي)
  const monthlyCashFlow = [];
  let cumulativeCashLYD = subLYD(0, totalInitialCapitalLYD);
  let paybackCrossMonth = totalInitialCapitalLYD === 0 ? 0 : null;

  for (let m = 1; m <= 12; m += 1) {
    const prevCum = cumulativeCashLYD;
    cumulativeCashLYD = addLYD(cumulativeCashLYD, realistic.monthlyNetProfitLYD);
    const crossedThisMonth = paybackCrossMonth === null && prevCum < 0 && cumulativeCashLYD >= 0;
    if (crossedThisMonth) paybackCrossMonth = m;

    monthlyCashFlow.push({
      month: m,
      label: `الشهر ${m}`,
      units: realistic.monthlyUnits,
      revenueLYD: realistic.monthlyRevenueLYD,
      variableCostLYD: realistic.monthlyVariableCostLYD,
      fixedOpexLYD: realistic.monthlyFixedOpexLYD,
      netCashFlowLYD: realistic.monthlyNetProfitLYD,
      cumulativeCashLYD,
      isPaybackMonth: crossedThisMonth,
    });
  }

  const sumSlice = (count) => {
    const slice = monthlyCashFlow.slice(0, count);
    const totalRevenueLYD = roundLYD(slice.reduce((a, x) => addLYD(a, x.revenueLYD), 0), 3);
    const totalCostsLYD = roundLYD(slice.reduce((a, x) => addLYD(a, addLYD(x.variableCostLYD, x.fixedOpexLYD)), 0), 3);
    const netProfitLYD = roundLYD(slice.reduce((a, x) => addLYD(a, x.netCashFlowLYD), 0), 3);
    const endingCumulativeCashLYD = slice.length ? slice[slice.length - 1].cumulativeCashLYD : subLYD(0, totalInitialCapitalLYD);
    return { months: count, totalRevenueLYD, totalCostsLYD, netProfitLYD, endingCumulativeCashLYD };
  };

  const forecast6m = sumSlice(6);
  const forecast12m = sumSlice(12);

  // حساب درجة جدوى المشروع (Viability Score 0–100)
  let marginScore = 0;
  if (contributionMarginPerUnit > 0) {
    if (contributionMarginPct >= 45) marginScore = 25;
    else if (contributionMarginPct >= 35) marginScore = 20;
    else if (contributionMarginPct >= 25) marginScore = 14;
    else if (contributionMarginPct >= 15) marginScore = 8;
    else marginScore = 4;
  }

  let breakEvenScore = 0;
  if (breakEvenUnits !== null) {
    if (breakEvenUnits === 0) breakEvenScore = 25;
    else {
      const ratio = input.expectedMonthlyUnits / breakEvenUnits;
      if (ratio >= 2.0) breakEvenScore = 25;
      else if (ratio >= 1.5) breakEvenScore = 20;
      else if (ratio >= 1.2) breakEvenScore = 14;
      else if (ratio >= 1.0) breakEvenScore = 8;
      else breakEvenScore = 2;
    }
  }

  let paybackScore = 0;
  if (realistic.paybackMonths !== null) {
    if (realistic.paybackMonths <= 3) paybackScore = 25;
    else if (realistic.paybackMonths <= 6) paybackScore = 21;
    else if (realistic.paybackMonths <= 9) paybackScore = 16;
    else if (realistic.paybackMonths <= 12) paybackScore = 11;
    else if (realistic.paybackMonths <= 18) paybackScore = 6;
    else paybackScore = 2;
  }

  let resilienceScore = 0;
  if (conservative.isProfitable) resilienceScore += 12;
  if (realistic.roi12mPct >= 150) resilienceScore += 13;
  else if (realistic.roi12mPct >= 80) resilienceScore += 10;
  else if (realistic.roi12mPct >= 40) resilienceScore += 6;
  else if (realistic.roi12mPct > 0) resilienceScore += 3;

  const viabilityScore = Math.max(0, Math.min(100, Math.round(marginScore + breakEvenScore + paybackScore + resilienceScore)));

  let recommendation;
  if (contributionMarginPerUnit <= 0 || !realistic.isProfitable) {
    recommendation = {
      grade: 'not_viable',
      tone: 'err',
      headline: 'غير مجدٍ بالأرقام الحالية — أعد التسعير أو خفّض التكاليف',
      summary: 'المشروع يحقق خسارة شهرية في السيناريو الواقعي؛ لا تبدأ الإنفاق قبل تعديل السعر أو تقليص المصاريف الثابتة.',
    };
  } else if (viabilityScore >= 75) {
    recommendation = {
      grade: 'strong',
      tone: 'ok',
      headline: 'مجدٍ جداً — انطلق بثقة وخطة تشغيل واضحة',
      summary: 'اقتصاديات الوحدة قوية وفترة الاسترداد ممتازة مع صمود جيد حتى عند تراجع المبيعات.',
    };
  } else if (viabilityScore >= 55) {
    recommendation = {
      grade: 'viable_with_adjustments',
      tone: 'warn',
      headline: 'مجدٍ بشروط — حسّن الهامش أو قلّل المصاريف الثابتة',
      summary: 'الفكرة مربحة في السيناريو الواقعي، لكن يُنصح بتقليص المصاريف الثابتة أو رفع متوسط قيمة الطلب لزيادة الأمان.',
    };
  } else {
    recommendation = {
      grade: 'high_risk',
      tone: 'warn',
      headline: 'مخاطرة مرتفعة — اختبر الطلب بميزانية مصغّرة أولاً',
      summary: 'هامش الأمان ضيق وفترة الاسترداد طويلة نسبياً؛ ابدأ بنسخة تجريبية منخفضة التكلفة قبل ضخ كامل رأس المال.',
    };
  }

  const metrics = {
    totalInitialCapitalLYD,
    effectiveUnitRevenueLYD,
    contributionMarginPerUnit,
    contributionMarginPct,
    breakEvenUnits,
    breakEvenRevenueLYD,
    dailyBreakEvenUnits,
    paybackMonths: realistic.paybackMonths,
    paybackCrossMonth,
    roi12mPct: realistic.roi12mPct,
    realisticMonthlyProfitLYD: realistic.monthlyNetProfitLYD,
    realisticNetMarginPct: realistic.netMarginPct,
  };

  const topRisks = buildTopRisks(input, metrics, scenarios);

  return {
    input,
    metrics,
    scenarios,
    cashFlow: {
      monthly: monthlyCashFlow,
      forecast6m,
      forecast12m,
    },
    viabilityScore,
    scoreBreakdown: {
      marginScore,
      breakEvenScore,
      paybackScore,
      resilienceScore,
    },
    recommendation,
    topRisks,
  };
}
