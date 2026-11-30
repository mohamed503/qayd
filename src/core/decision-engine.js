/**
 * محرك القرارات التجارية المستقل (STEP 53 — Business Decision Engine)
 * يكتشف القرارات التجارية العشر المهمة من بيانات المشروع الفعلية فقط (بدون اختراع أرقام).
 *
 * الضوابط الصارمة:
 * 1. لا ينشئ أرقاماً غير موجودة ولا يستبدل محركات الحسابات الحالية.
 * 2. يفصل فصلاً تاماً بين الربح (Accrual P&L) والتدفق النقدي والسيولة (Cash Flow).
 * 3. لا يعتبر الارتباط بين الإعلان والمبيعات دليلاً على السببية.
 * 4. لا يمنح درجة ثقة 95%+ دون نموذج إحصائي معاير؛ يستخدم منهجية قوة الدليل واكتمال البيانات (سقف 90).
 * 5. يمنع تكرار القرار نفسه عبر dedupeKey حتمي ويحفظ قرارات المستخدم (قبول/رفض/تأجيل).
 * 6. لا يعرض أي أثر متوقع (expectedImpact) دون بيان صريح للافتراضات.
 * 7. لا ينفّذ أي إجراء مالي أو مخزني أو تسويقي تلقائياً دون موافقة المستخدم الصريحة.
 */

import {
  roundLYD,
  addLYD,
  subLYD,
  mulLYD,
  sumLYD,
  pctLYD,
  formatLYD,
  generateUUID,
  todayISO,
  addDaysISO,
  daysBetweenISO,
} from './money.js';
import { computeFinancialSummary, appendAudit } from './finance.js';
import { getInventoryAnalytics } from './inventory.js';
import { buildCustomerDirectory } from './crm.js';
import { buildDecisionReportsBundle } from './reports.js';
import { computeAccountBalances, computeCourierSettlementSummary } from './treasury.js';
import { getSuppliersSummary } from './procurement.js';
import { getPayrollSummary } from './payroll.js';
import { analyzeCampaigns, analyzeProductsForMarketing } from './marketing.js';

export const DECISION_TYPES = Object.freeze({
  LIQUIDITY_RISK: 'liquidity_risk',
  LOW_CONTRIBUTION_MARGIN: 'low_contribution_margin',
  LOSS_MAKING_PRODUCT: 'loss_making_product',
  LOW_STOCK: 'low_stock',
  DELAYED_ORDERS: 'delayed_orders',
  DEBT_ACCUMULATION: 'debt_accumulation',
  LOW_REPEAT_RATE: 'low_repeat_rate',
  CAMPAIGN_UNDERPERFORMANCE: 'campaign_underperformance',
  EXPENSE_SPIKE: 'expense_spike',
  GROWTH_OPPORTUNITY: 'growth_opportunity',
});

const SEVERITY_BASE = {
  critical: 70,
  high: 55,
  medium: 38,
  low: 22,
  opportunity: 30,
};

const MAX_STORED_DECISIONS = 50;

function computePriority(severity, materialityScore = 0, urgencyBonus = 0) {
  const base = SEVERITY_BASE[severity] ?? 30;
  const mat = Math.max(0, Math.min(20, Math.round(materialityScore)));
  const urg = Math.max(0, Math.min(10, Math.round(urgencyBonus)));
  return Math.max(0, Math.min(100, base + mat + urg));
}

function materialityFromRatio(amountLYD, baselineLYD) {
  const amt = Math.abs(Number(amountLYD) || 0);
  const base = Math.abs(Number(baselineLYD) || 0);
  if (amt <= 0 || base <= 0) return 0;
  const ratio = amt / base;
  if (ratio >= 0.25) return 20;
  if (ratio >= 0.1) return 12;
  return 5;
}

/**
 * منهجية معايرة الثقة (Evidence-Strength & Data-Completeness Rubric)
 * سقف صارم 90 — لا تمنح 95%+ بدون نموذج إحصائي مُعاير.
 */
function buildCalibratedConfidence({ dataCompleteness = 30, sampleSize = 20, directMeasurement = 15, note = '' }) {
  const dc = Math.max(0, Math.min(40, Math.round(dataCompleteness)));
  const ss = Math.max(0, Math.min(30, Math.round(sampleSize)));
  const dm = Math.max(0, Math.min(20, Math.round(directMeasurement)));
  const score = Math.max(0, Math.min(90, dc + ss + dm));
  const level = score >= 75 ? 'high' : score >= 50 ? 'medium' : 'low';
  return {
    score,
    level,
    methodology: 'evidence_completeness_v1',
    breakdown: {
      dataCompleteness: dc,
      sampleSize: ss,
      directMeasurement: dm,
    },
    note: note || 'درجة قوة الدليل الرقمي واكتمال البيانات (سقف 90 — ليست احتمالاً إحصائياً مُعايراً).',
  };
}

function sampleSizePoints(count) {
  if (count >= 10) return 30;
  if (count >= 3) return 20;
  if (count >= 1) return 10;
  return 0;
}

function makeExpiryISO(refDate, daysValid = 7) {
  const isoDay = addDaysISO(refDate, daysValid);
  return `${isoDay}T23:59:59.000Z`;
}

/**
 * بناء سياق حسابي موحّد بتمريرة واحدة (Single-Pass Context) لمنع تكرار الحسابات
 */
export function buildDecisionContext(state, refDate = todayISO()) {
  const safeState = state && typeof state === 'object' ? state : {};
  const tenantId = safeState.tenantId || null;

  const curFrom = addDaysISO(refDate, -29);
  const prevTo = addDaysISO(refDate, -30);
  const prevFrom = addDaysISO(refDate, -59);

  const finAll = computeFinancialSummary(safeState);
  const fin30 = computeFinancialSummary(safeState, { fromDate: curFrom, toDate: refDate });
  const finPrev30 = computeFinancialSummary(safeState, { fromDate: prevFrom, toDate: prevTo });
  const treasury = computeAccountBalances(safeState);
  const logistics = computeCourierSettlementSummary(safeState);
  const inventory = getInventoryAnalytics(safeState);
  const customers = buildCustomerDirectory(safeState, refDate);
  const reports = buildDecisionReportsBundle(safeState, { referenceDate: refDate });
  const procurement = getSuppliersSummary(safeState);
  const payroll = getPayrollSummary(safeState);
  const campaigns = analyzeCampaigns(safeState);
  const products = analyzeProductsForMarketing(safeState);

  return {
    state: safeState,
    tenantId,
    refDate,
    windows: {
      cur30: { from: curFrom, to: refDate, label: 'آخر 30 يوماً' },
      prev30: { from: prevFrom, to: prevTo, label: 'الـ 30 يوماً السابقة' },
      compare30: { from: prevFrom, to: refDate, label: 'مقارنة آخر 30 يوماً بالـ 30 يوماً السابقة' },
      cumulative: { from: curFrom, to: refDate, label: 'الرصيد التراكمي الحالي' },
    },
    finAll,
    fin30,
    finPrev30,
    treasury,
    logistics,
    inventory,
    customers,
    reports,
    procurement,
    payroll,
    campaigns,
    products,
  };
}

/**
 * تقييم قواعد القرارات العشر (حتمي بالكامل — لا يخترع أي رقم)
 */
function evaluateAllRules(ctx) {
  const decisions = [];
  const {
    state,
    tenantId,
    refDate,
    windows,
    finAll,
    fin30,
    finPrev30,
    treasury,
    logistics,
    inventory,
    customers,
    procurement,
    payroll,
    campaigns,
    products,
  } = ctx;

  const pushDecision = (d) => {
    decisions.push({
      tenantId,
      missingData: [],
      expectedImpact: null,
      ...d,
      recommendedAction: {
        ...d.recommendedAction,
        requiresUserApproval: true,
        executionMode: 'manual_only',
      },
      expiresAt: d.expiresAt || makeExpiryISO(refDate, d.ttlDays || 7),
    });
  };

  // =========================================================================
  // 1. مخاطر السيولة (Liquidity Risk) — تدفق نقدي وسيولة فقط (لا يخلطها بالربح!)
  // =========================================================================
  const urgentObligationsLYD = addLYD(procurement.totalPayablesLYD, payroll.totalMonthlyPayrollLYD);
  const pendingCodLYD = roundLYD(Math.max(treasury.pendingCourierCodLYD, logistics.totalPendingNetLYD), 3);
  const cashNeg = finAll.availableCash < 0;
  const cashBelowObligations = urgentObligationsLYD > 0 && finAll.availableCash < urgentObligationsLYD;
  const codBottleneck = pendingCodLYD > 0 && (finAll.availableCash <= 0 || pendingCodLYD >= mulLYD(Math.max(1, finAll.availableCash), 0.4));

  if (cashNeg || cashBelowObligations || codBottleneck) {
    const severity = cashNeg ? 'critical' : 'high';
    const liquidityGapLYD = cashBelowObligations ? roundLYD(Math.max(0, subLYD(urgentObligationsLYD, finAll.availableCash)), 3) : 0;
    const parts = [];
    if (cashNeg) parts.push(`التدفق النقدي الصافي سالب (${formatLYD(finAll.availableCash, 3, 3)} د.ل)`);
    if (cashBelowObligations) parts.push(`السيولة المتاحة (${formatLYD(finAll.availableCash, 3, 3)} د.ل) أقل من الالتزامات العاجلة للموردين والرواتب (${formatLYD(urgentObligationsLYD, 3, 3)} د.ل)`);
    if (codBottleneck) parts.push(`عهدة التوصيل المعلّقة (${formatLYD(pendingCodLYD, 3, 3)} د.ل) تحجز جزءاً كبيراً من السيولة`);
    if (finAll.netProfit > 0) {
      parts.push(`تنبيه: وجود ربح دفتري (${formatLYD(finAll.netProfit, 3, 3)} د.ل) لا يعني توفر نقد فوري — الربح يختلف عن التدفق النقدي`);
    }

    pushDecision({
      dedupeKey: 'liquidity_risk:cash_position',
      type: DECISION_TYPES.LIQUIDITY_RISK,
      severity,
      priority: computePriority(severity, materialityFromRatio(Math.max(Math.abs(finAll.availableCash), liquidityGapLYD, pendingCodLYD), Math.max(1, finAll.netRevenue, urgentObligationsLYD)), cashNeg ? 10 : 7),
      title: cashNeg ? 'خطر سيولة حرج: النقد المتاح سالب' : 'ضغط سيولة: النقد المتاح لا يغطي الالتزامات أو محجوز لدى التوصيل',
      explanation: parts.join('. ') + '.',
      evidence: [
        { key: 'availableCash', label: 'النقد المتاح (التدفق النقدي)', value: finAll.availableCash, unit: 'د.ل', source: 'finance.availableCash' },
        { key: 'totalLiquidLYD', label: 'سيولة القنوات النقدية/المصرفية', value: treasury.totalLiquidLYD, unit: 'د.ل', source: 'treasury.totalLiquidLYD' },
        { key: 'pendingCourierCodLYD', label: 'عهدة التوصيل المعلّقة (COD)', value: pendingCodLYD, unit: 'د.ل', source: 'treasury.pendingCourierCodLYD' },
        { key: 'urgentObligationsLYD', label: 'التزامات الموردين والرواتب', value: urgentObligationsLYD, unit: 'د.ل', source: 'procurement+payroll' },
      ],
      sourcePeriod: windows.cumulative,
      confidence: buildCalibratedConfidence({
        dataCompleteness: 38,
        sampleSize: 30,
        directMeasurement: 20,
        note: 'مبني مباشرة على قيود التدفق النقدي والالتزامات المسجّلة (سقف 90).',
      }),
      recommendedAction: {
        label: pendingCodLYD > 0 ? 'سَوِّ مستحقات شركات التوصيل المعلّقة وحصّل الذمم المفتوحة فوراً' : 'أجّل المصاريف غير الضرورية وحصّل الفواتير غير المدفوعة لتحسين السيولة',
        route: { tab: 'finance', sub: 'reports' },
      },
      expectedImpact: pendingCodLYD > 0
        ? {
            metric: 'cash_inflow_lyd',
            estimatedValueLYD: pendingCodLYD,
            assumptions: ['تسوية كامل عهدة شركات التوصيل المعلّقة المسجّلة حالياً دون خصومات إضافية غير مسجّلة.'],
            isEstimate: true,
          }
        : null,
      ttlDays: 7,
    });
  }

  // =========================================================================
  // 2. المنتجات الخاسرة (Loss-Making Products)
  // =========================================================================
  for (const lp of products.lossMakingProducts.slice(0, 3)) {
    const unitLossLYD = roundLYD(Math.abs(lp.contributionMarginLYD), 3);
    const hasSales = lp.unitsSold > 0;
    const severity = hasSales ? 'critical' : 'high';
    const estLossAvoided = hasSales ? mulLYD(unitLossLYD, lp.unitsSold) : null;

    pushDecision({
      dedupeKey: `loss_making_product:${lp.id}`,
      type: DECISION_TYPES.LOSS_MAKING_PRODUCT,
      severity,
      priority: computePriority(severity, materialityFromRatio(estLossAvoided || unitLossLYD, Math.max(1, finAll.netRevenue, lp.priceLYD)), hasSales ? 10 : 5),
      title: `منتج خاسر: «${lp.name}» يباع بأقل من أو يساوي تكلفته`,
      explanation: `سعر بيع «${lp.name}» هو ${formatLYD(lp.priceLYD, 3, 3)} د.ل بينما تكلفة الوحدة ${formatLYD(lp.unitCostLYD, 3, 3)} د.ل (هامش مساهمة ${formatLYD(lp.contributionMarginLYD, 3, 3)} د.ل للوحدة). كل عملية بيع إضافية تزيد الخسارة.`,
      evidence: [
        { key: 'priceLYD', label: 'سعر البيع', value: lp.priceLYD, unit: 'د.ل', source: 'menuItems.price' },
        { key: 'unitCostLYD', label: 'تكلفة الوحدة', value: lp.unitCostLYD, unit: 'د.ل', source: 'menuItems.unitCost' },
        { key: 'contributionMarginLYD', label: 'هامش المساهمة للوحدة', value: lp.contributionMarginLYD, unit: 'د.ل', source: 'price - unitCost' },
        { key: 'unitsSold', label: 'الكمية المباعة المسجّلة', value: lp.unitsSold, unit: 'وحدة', source: 'orders/invoices' },
      ],
      sourcePeriod: windows.cumulative,
      confidence: buildCalibratedConfidence({
        dataCompleteness: 40,
        sampleSize: hasSales ? 30 : 20,
        directMeasurement: 20,
      }),
      recommendedAction: {
        label: `ارفع سعر «${lp.name}» فوق ${formatLYD(mulLYD(lp.unitCostLYD, 1.35), 3, 3)} د.ل أو خفّض تكلفة مكوناته قبل أي ترويج`,
        route: { tab: 'store', sub: 'calc' },
      },
      expectedImpact: estLossAvoided !== null && estLossAvoided > 0
        ? {
            metric: 'monthly_loss_avoided_lyd',
            estimatedValueLYD: estLossAvoided,
            assumptions: [`بافتراض تكرار نفس حجم المبيعات المسجّل (${lp.unitsSold} وحدة) دون تغيير التكلفة الحالية.`],
            isEstimate: true,
          }
        : null,
      ttlDays: 7,
    });
  }

  // =========================================================================
  // 3. انخفاض هامش المساهمة (Low Contribution Margin: 0 < margin < 25%)
  // =========================================================================
  const thinMarginProducts = products.products.filter(
    (p) => p.unitCostLYD !== null && p.contributionMarginLYD > 0 && p.contributionMarginPct !== null && p.contributionMarginPct < 25
  );
  if (thinMarginProducts.length > 0) {
    const worst = [...thinMarginProducts].sort((a, b) => a.contributionMarginPct - b.contributionMarginPct)[0];
    pushDecision({
      dedupeKey: `low_contribution_margin:${worst.id}`,
      type: DECISION_TYPES.LOW_CONTRIBUTION_MARGIN,
      severity: 'high',
      priority: computePriority('high', materialityFromRatio(worst.revenueLYD || worst.priceLYD, Math.max(1, finAll.netRevenue, worst.priceLYD)), 5),
      title: `هامش مساهمة منخفض لـ «${worst.name}» (${worst.contributionMarginPct}%)`,
      explanation: `المنتج يحقق هامش مساهمة ${worst.contributionMarginPct}% فقط (${formatLYD(worst.contributionMarginLYD, 3, 3)} د.ل/قطعة)، وهو أقل من الحد الآمن (25%) لتغطية المصاريف الثابتة والتسويق والرواجع. يوجد إجمالاً ${thinMarginProducts.length} منتج(ات) بهامش ضيّق.`,
      evidence: [
        { key: 'contributionMarginPct', label: 'نسبة هامش المساهمة', value: worst.contributionMarginPct, unit: '%', source: 'products' },
        { key: 'contributionMarginLYD', label: 'هامش الوحدة', value: worst.contributionMarginLYD, unit: 'د.ل', source: 'products' },
        { key: 'affectedProductsCount', label: 'عدد المنتجات المتأثرة', value: thinMarginProducts.length, unit: 'منتج', source: 'products' },
      ],
      missingData: products.missingCostProducts.length > 0 ? [`توجد ${products.missingCostProducts.length} منتجات بلا تكلفة مسجّلة لم تُدرج في حساب الهامش`] : [],
      sourcePeriod: windows.cumulative,
      confidence: buildCalibratedConfidence({
        dataCompleteness: products.missingCostProducts.length > 0 ? 30 : 40,
        sampleSize: sampleSizePoints(Math.max(1, worst.ordersCount)),
        directMeasurement: 20,
      }),
      recommendedAction: {
        label: `راجع تسعير «${worst.name}» في حاسبة التسعير أو قدّمه ضمن باقة مجمّعة لرفع هامش المساهمة فوق 30%`,
        route: { tab: 'store', sub: 'calc' },
      },
      expectedImpact: null,
      ttlDays: 14,
    });
  } else if (finAll.netRevenue > 0 && finAll.cogs > 0 && finAll.grossMarginPct < 25) {
    pushDecision({
      dedupeKey: 'low_contribution_margin:store_gross',
      type: DECISION_TYPES.LOW_CONTRIBUTION_MARGIN,
      severity: 'high',
      priority: computePriority('high', 15, 5),
      title: `انخفاض هامش الربح الإجمالي للمشروع (${finAll.grossMarginPct}%)`,
      explanation: `هامش الربح الإجمالي المسجّل (${finAll.grossMarginPct}%) أقل من 25% بناءً على صافي الإيرادات (${formatLYD(finAll.netRevenue, 3, 3)} د.ل) وتكلفة البضاعة (${formatLYD(finAll.cogs, 3, 3)} د.ل).`,
      evidence: [
        { key: 'grossMarginPct', label: 'هامش الربح الإجمالي', value: finAll.grossMarginPct, unit: '%', source: 'finance.grossMarginPct' },
        { key: 'netRevenue', label: 'صافي الإيرادات', value: finAll.netRevenue, unit: 'د.ل', source: 'finance.netRevenue' },
        { key: 'cogs', label: 'تكلفة البضاعة المباعة', value: finAll.cogs, unit: 'د.ل', source: 'finance.cogs' },
      ],
      sourcePeriod: windows.cumulative,
      confidence: buildCalibratedConfidence({
        dataCompleteness: 35,
        sampleSize: sampleSizePoints((state.invoices || []).length),
        directMeasurement: 18,
      }),
      recommendedAction: {
        label: 'راجع تكلفة المكونات والأسعار في حاسبة التسعير لتحديد الأصناف التي تسحب الهامش للأسفل',
        route: { tab: 'store', sub: 'calc' },
      },
      expectedImpact: null,
      ttlDays: 14,
    });
  }

  // =========================================================================
  // 4. نقص المخزون (Low Stock / Imminent Stockout)
  // =========================================================================
  const urgentStockItems = (inventory.forecast || []).filter(
    (f) => f.qty <= f.min || (f.daysRemaining !== null && f.daysRemaining <= 7)
  );
  if (urgentStockItems.length > 0) {
    const topItem = urgentStockItems[0];
    const isDepleted = topItem.qty <= 0;
    const severity = isDepleted ? 'critical' : 'high';

    pushDecision({
      dedupeKey: `low_stock:${topItem.id}`,
      type: DECISION_TYPES.LOW_STOCK,
      severity,
      priority: computePriority(severity, 12, isDepleted ? 10 : 7),
      title: `نقص مخزون: «${topItem.name}» (${urgentStockItems.length} صنف يحتاج إعادة شراء)`,
      explanation: `الرصيد الحالي من «${topItem.name}» هو ${topItem.qty} ${topItem.unit} (حد التنبيه ${topItem.min} ${topItem.unit})${topItem.daysRemaining !== null ? ` ويكفي لنحو ${topItem.daysRemaining} يوم فقط وفق استهلاك آخر 30 يوماً` : ''}.`,
      evidence: [
        { key: 'qty', label: 'الرصيد الحالي', value: topItem.qty, unit: topItem.unit, source: 'inventory.qty' },
        { key: 'min', label: 'حد التنبيه', value: topItem.min, unit: topItem.unit, source: 'inventory.min' },
        { key: 'consumed30d', label: 'الاستهلاك (30 يوماً)', value: topItem.consumed30d, unit: topItem.unit, source: 'inventoryMovements' },
        { key: 'lowStockCount', label: 'إجمالي النواقص', value: urgentStockItems.length, unit: 'صنف', source: 'inventory.lowStockCount' },
      ],
      sourcePeriod: windows.cur30,
      confidence: buildCalibratedConfidence({
        dataCompleteness: 40,
        sampleSize: topItem.consumed30d > 0 ? 30 : 20,
        directMeasurement: 20,
      }),
      recommendedAction: {
        label: topItem.suggestedReorderQty > 0
          ? `أعد شراء نحو ${topItem.suggestedReorderQty} ${topItem.unit} من «${topItem.name}» لتجنب توقف التجهيز`
          : `راجع رصيد «${topItem.name}» وأنشئ فاتورة شراء جديدة`,
        route: { tab: 'ops', sub: 'inventory' },
      },
      expectedImpact: null,
      ttlDays: 7,
    });
  }

  // =========================================================================
  // 5. تأخر الطلبيات (Delayed Orders)
  // =========================================================================
  const delayedOrders = (state.bookings || []).filter(
    (o) => !['delivered', 'cancelled', 'returned'].includes(o.status) && daysBetweenISO(o.date, refDate) > 0
  );
  if (delayedOrders.length > 0) {
    const delayedValueLYD = sumLYD(delayedOrders.map((o) => addLYD(o.total || 0, o.deliveryFee || 0)));
    const maxDelayDays = Math.max(...delayedOrders.map((o) => daysBetweenISO(o.date, refDate)));
    const severity = maxDelayDays >= 3 || delayedOrders.length >= 3 ? 'critical' : 'high';

    pushDecision({
      dedupeKey: 'delayed_orders:active',
      type: DECISION_TYPES.DELAYED_ORDERS,
      severity,
      priority: computePriority(severity, materialityFromRatio(delayedValueLYD, Math.max(1, finAll.netRevenue, delayedValueLYD)), 10),
      title: `تأخر ${delayedOrders.length} طلبية عن موعد التسليم (بقيمة ${formatLYD(delayedValueLYD, 3, 3)} د.ل)`,
      explanation: `توجد ${delayedOrders.length} طلبيات مفتوحة تجاوزت تاريخ التسليم المحدد (أقدمها متأخر منذ ${maxDelayDays} يوم). التأخر يرفع احتمالية الإلغاء أو الراجع عند المندوب.`,
      evidence: [
        { key: 'delayedCount', label: 'عدد الطلبيات المتأخرة', value: delayedOrders.length, unit: 'طلبية', source: 'bookings' },
        { key: 'delayedValueLYD', label: 'القيمة الإجمالية تحت الخطر', value: delayedValueLYD, unit: 'د.ل', source: 'bookings.total+deliveryFee' },
        { key: 'maxDelayDays', label: 'أقصى مدة تأخر', value: maxDelayDays, unit: 'يوم', source: 'bookings.date' },
      ],
      sourcePeriod: windows.cumulative,
      confidence: buildCalibratedConfidence({
        dataCompleteness: 40,
        sampleSize: sampleSizePoints(delayedOrders.length),
        directMeasurement: 20,
      }),
      recommendedAction: {
        label: 'تواصل فوراً مع الزبائن والمندوب لتأكيد موعد التسليم وتحديث حالة الطلبيات المتأخرة',
        route: { tab: 'ops', sub: 'orders' },
      },
      expectedImpact: delayedValueLYD > 0
        ? {
            metric: 'cash_inflow_lyd',
            estimatedValueLYD: delayedValueLYD,
            assumptions: ['يمثل كامل قيمة الطلبيات المتأخرة المعرّضة للإلغاء إذا لم تُسلّم، وليس ربحاً صافياً.'],
            isEstimate: true,
          }
        : null,
      ttlDays: 3,
    });
  }

  // =========================================================================
  // 6. تراكم الديون (Debt Accumulation — فصل الذمم المستحقة لك عن الالتزامات عليك)
  // =========================================================================
  const overdueBalanceItems = (state.balanceItems || []).filter(
    (b) => b.status === 'open' && b.dueDate && daysBetweenISO(b.dueDate, refDate) > 0 && subLYD(b.amount, b.paid || 0) > 0
  );
  const totalPayablesLYD = addLYD(finAll.liabilities, procurement.totalPayablesLYD);
  const receivablesHeavy = finAll.receivables > 0 && (finAll.netRevenue <= 0 || (finAll.receivables / finAll.netRevenue) >= 0.30);
  const payablesHeavy = totalPayablesLYD > 0 && (finAll.availableCash <= 0 || totalPayablesLYD > finAll.availableCash);

  if (receivablesHeavy || payablesHeavy || overdueBalanceItems.length > 0) {
    const severity = overdueBalanceItems.length > 0 || payablesHeavy ? 'high' : 'medium';
    const parts = [];
    if (finAll.receivables > 0) parts.push(`ذمم غير محصّلة لك بقيمة ${formatLYD(finAll.receivables, 3, 3)} د.ل`);
    if (totalPayablesLYD > 0) parts.push(`التزامات ومستحقات موردين عليك بقيمة ${formatLYD(totalPayablesLYD, 3, 3)} د.ل`);
    if (overdueBalanceItems.length > 0) parts.push(`${overdueBalanceItems.length} بند ديون متأخر عن تاريخ الاستحقاق`);

    pushDecision({
      dedupeKey: 'debt_accumulation:balances',
      type: DECISION_TYPES.DEBT_ACCUMULATION,
      severity,
      priority: computePriority(severity, materialityFromRatio(Math.max(finAll.receivables, totalPayablesLYD), Math.max(1, finAll.netRevenue, finAll.totalAssets)), overdueBalanceItems.length > 0 ? 8 : 4),
      title: 'تراكم ذمم وديون يحتاج خطة تحصيل وسداد',
      explanation: parts.join(' · ') + '. يجب متابعة الذمم المستحقة للمشروع والالتزامات التي عليه بشكل منفصل لحماية السيولة.',
      evidence: [
        { key: 'receivables', label: 'ذمم مستحقة لك (Receivables)', value: finAll.receivables, unit: 'د.ل', source: 'finance.receivables' },
        { key: 'totalPayablesLYD', label: 'التزامات وذمم موردين عليك', value: totalPayablesLYD, unit: 'د.ل', source: 'finance.liabilities+procurement' },
        { key: 'overdueCount', label: 'بنود متأخرة الاستحقاق', value: overdueBalanceItems.length, unit: 'بند', source: 'balanceItems' },
      ],
      sourcePeriod: windows.cumulative,
      confidence: buildCalibratedConfidence({
        dataCompleteness: 38,
        sampleSize: 25,
        directMeasurement: 20,
      }),
      recommendedAction: {
        label: finAll.receivables > 0 ? 'ابدأ بتحصيل الفواتير المفتوحة وجدولة سداد ذمم الموردين حسب الأولوية' : 'ضع جدول سداد واضحاً لالتزامات الموردين والديون المفتوحة',
        route: { tab: 'finance', sub: 'invoices' },
      },
      expectedImpact: finAll.receivables > 0
        ? {
            metric: 'cash_inflow_lyd',
            estimatedValueLYD: finAll.receivables,
            assumptions: ['يمثل إجمالي الذمم المفتوحة المسجّلة حالياً بافتراض التحصيل الكامل دون ديون معدومة.'],
            isEstimate: true,
          }
        : null,
      ttlDays: 10,
    });
  }

  // =========================================================================
  // 7. انخفاض معدل تكرار العملاء (Low Customer Repeat Rate — شرط عينة >= 5 عملاء)
  // =========================================================================
  const totalCustomers = customers.length;
  const repeatCustomers = customers.filter((c) => c.segment === 'repeat' || c.segment === 'vip').length;
  const inactiveCustomers = customers.filter((c) => c.segment === 'inactive').length;
  const repeatRatePct = totalCustomers > 0 ? pctLYD(repeatCustomers, totalCustomers, 1) : 0;
  const inactivePct = totalCustomers > 0 ? pctLYD(inactiveCustomers, totalCustomers, 1) : 0;

  if (totalCustomers >= 5 && (repeatRatePct < 20 || inactivePct >= 30)) {
    pushDecision({
      dedupeKey: 'low_repeat_rate:crm',
      type: DECISION_TYPES.LOW_REPEAT_RATE,
      severity: 'medium',
      priority: computePriority('medium', 10, 3),
      title: `انخفاض ولاء وتكرار العملاء (التكرار ${repeatRatePct}% · الراكدون ${inactiveCustomers})`,
      explanation: `من أصل ${totalCustomers} عميل مسجّل، نسبة العملاء المتكررين هي ${repeatRatePct}% فقط، بينما يوجد ${inactiveCustomers} عميلاً (${inactivePct}%) لم يشتروا منذ أكثر من 30 يوماً.`,
      evidence: [
        { key: 'totalCustomers', label: 'إجمالي العملاء', value: totalCustomers, unit: 'عميل', source: 'crm' },
        { key: 'repeatRatePct', label: 'معدل التكرار', value: repeatRatePct, unit: '%', source: 'crm' },
        { key: 'inactiveCustomers', label: 'عملاء راكدون (>30 يوماً)', value: inactiveCustomers, unit: 'عميل', source: 'crm' },
      ],
      sourcePeriod: windows.cumulative,
      confidence: buildCalibratedConfidence({
        dataCompleteness: 35,
        sampleSize: sampleSizePoints(totalCustomers),
        directMeasurement: 15,
      }),
      recommendedAction: {
        label: 'راجع قائمة العملاء الراكدين في CRM وأرسل متابعة ودّية يدوياً بعرض إعادة شراء أو نقاط ولاء',
        route: { tab: 'ops', sub: 'crm' },
      },
      expectedImpact: null,
      ttlDays: 14,
    });
  }

  // =========================================================================
  // 8. تراجع أداء الحملات (Campaign Underperformance — بدون افتراض السببية)
  // =========================================================================
  const underperformingCamps = (campaigns.campaigns || []).filter(
    (c) => c.verdict === 'unprofitable' || c.verdict === 'needs_optimization'
  );
  for (const camp of underperformingCamps.slice(0, 2)) {
    const isUnprofitable = camp.verdict === 'unprofitable';
    const severity = isUnprofitable ? 'high' : 'medium';

    pushDecision({
      dedupeKey: `campaign_underperformance:${camp.id}`,
      type: DECISION_TYPES.CAMPAIGN_UNDERPERFORMANCE,
      severity,
      priority: computePriority(severity, materialityFromRatio(camp.spendLYD, Math.max(1, finAll.operatingExpenses, camp.spendLYD)), isUnprofitable ? 8 : 4),
      title: `تراجع أداء حملة «${camp.name}» (${camp.verdictLabel})`,
      explanation: `الحملة أنفقت ${formatLYD(camp.spendLYD, 3, 3)} د.ل بإيراد منسوب ${formatLYD(camp.revenueLYD, 3, 3)} د.ل${camp.roas !== null ? ` (ROAS ${camp.roas}x)` : ''}${camp.estimatedNetProfitLYD !== null ? ` وصافي تقديري ${formatLYD(camp.estimatedNetProfitLYD, 3, 3)} د.ل` : ''}. ملاحظة: يعتمد التقييم على الطلبات المنسوبة يدوياً فقط، والارتباط بين الإعلان والبيع لا يثبت السببية الكاملة.`,
      evidence: [
        { key: 'spendLYD', label: 'الإنفاق الإعلاني', value: camp.spendLYD, unit: 'د.ل', source: 'campaigns.spend' },
        { key: 'revenueLYD', label: 'الإيراد المنسوب للحملة', value: camp.revenueLYD, unit: 'د.ل', source: 'campaigns.revenue' },
        { key: 'roas', label: 'ROAS', value: camp.roas, unit: 'x', source: 'campaigns' },
        { key: 'estimatedNetProfitLYD', label: 'صافي الربح التقديري بعد الإعلان', value: camp.estimatedNetProfitLYD, unit: 'د.ل', source: 'marketing.analyzeCampaigns' },
      ],
      missingData: camp.missingData || [],
      sourcePeriod: windows.cumulative,
      confidence: buildCalibratedConfidence({
        dataCompleteness: camp.missingData.length === 0 ? 35 : 22,
        sampleSize: sampleSizePoints(Math.max(camp.orders, camp.leads)),
        directMeasurement: 8, // استدلال تسويقي يدوي الإسناد — لا يُمنح ثقة قياس محاسبي مباشر
        note: 'تقييم إسناد تسويقي يدوي (الارتباط لا يثبت السببية — سقف 90).',
      }),
      recommendedAction: {
        label: isUnprofitable ? `أوقف أو عدّل استهداف وتسعير حملة «${camp.name}» قبل ضخ ميزانية إضافية` : `اختبر رسالة إعلانية جديدة أو حسّن سرعة الرد لتحسين عائد حملة «${camp.name}»`,
        route: { tab: 'growth', sub: 'coach' },
      },
      expectedImpact: null,
      ttlDays: 7,
    });
  }

  // =========================================================================
  // 9. ارتفاع المصروفات (Expense Spike — مقارنة فترتين أو نسبة مرتفعة للإيراد)
  // =========================================================================
  const curOpex = fin30.operatingExpenses;
  const prevOpex = finPrev30.operatingExpenses;
  const hasPrevBaseline = prevOpex > 0;
  const opexChangePct = hasPrevBaseline ? pctLYD(subLYD(curOpex, prevOpex), prevOpex, 1) : null;
  const opexToRevPct = fin30.netRevenue > 0 ? pctLYD(curOpex, fin30.netRevenue, 1) : null;
  const isSpike = hasPrevBaseline && opexChangePct >= 25;
  const isHeavyRatio = curOpex > 0 && opexToRevPct !== null && opexToRevPct >= 45;

  if (isSpike || isHeavyRatio) {
    const severity = (isSpike && opexChangePct >= 50) || (opexToRevPct !== null && opexToRevPct >= 60) ? 'high' : 'medium';
    const explanation = isSpike
      ? `ارتفعت المصاريف التشغيلية في آخر 30 يوماً إلى ${formatLYD(curOpex, 3, 3)} د.ل مقارنة بـ ${formatLYD(prevOpex, 3, 3)} د.ل في الفترة السابقة (+${opexChangePct}%).`
      : `تلتهم المصاريف التشغيلية في آخر 30 يوماً (${formatLYD(curOpex, 3, 3)} د.ل) نسبة ${opexToRevPct}% من صافي إيرادات الفترة (${formatLYD(fin30.netRevenue, 3, 3)} د.ل).`;

    pushDecision({
      dedupeKey: 'expense_spike:opex_30d',
      type: DECISION_TYPES.EXPENSE_SPIKE,
      severity,
      priority: computePriority(severity, materialityFromRatio(curOpex, Math.max(1, fin30.netRevenue, curOpex)), 5),
      title: isSpike ? `ارتفاع ملحوظ في المصاريف التشغيلية (+${opexChangePct}%)` : `عبء مصاريف تشغيلية مرتفع (${opexToRevPct}% من الإيرادات)`,
      explanation,
      evidence: [
        { key: 'curOpex', label: 'مصاريف آخر 30 يوماً', value: curOpex, unit: 'د.ل', source: 'finance(30d).operatingExpenses' },
        ...(hasPrevBaseline ? [{ key: 'prevOpex', label: 'مصاريف الـ 30 يوماً السابقة', value: prevOpex, unit: 'د.ل', source: 'finance(prev30d).operatingExpenses' }] : []),
        ...(opexToRevPct !== null ? [{ key: 'opexToRevPct', label: 'نسبة المصروفات للإيراد', value: opexToRevPct, unit: '%', source: 'finance(30d)' }] : []),
      ],
      sourcePeriod: hasPrevBaseline ? windows.compare30 : windows.cur30,
      confidence: buildCalibratedConfidence({
        dataCompleteness: hasPrevBaseline ? 38 : 30,
        sampleSize: sampleSizePoints((state.expenses || []).length),
        directMeasurement: hasPrevBaseline ? 16 : 12,
      }),
      recommendedAction: {
        label: 'راجع بنود المصاريف الأعلى خلال آخر 30 يوماً وافصل مشتريات المخزون عن المصاريف التشغيلية الثابتة',
        route: { tab: 'finance', sub: 'expenses' },
      },
      expectedImpact: null,
      ttlDays: 14,
    });
  }

  // =========================================================================
  // 10. فرص النمو (Growth Opportunities — فقط عند توفر هامش قوي وسيولة غير حرجة)
  // =========================================================================
  const starProduct = (products.recommendedProducts || []).find(
    (p) => p.contributionMarginPct >= 35 && p.ordersCount >= 2
  );
  if (starProduct && !cashNeg) {
    const estTenUnitsGain = mulLYD(starProduct.contributionMarginLYD, 10);
    pushDecision({
      dedupeKey: `growth_opportunity:${starProduct.id}`,
      type: DECISION_TYPES.GROWTH_OPPORTUNITY,
      severity: 'opportunity',
      priority: computePriority('opportunity', materialityFromRatio(estTenUnitsGain, Math.max(1, finAll.netRevenue, estTenUnitsGain)), 3),
      title: `فرصة نمو: التوسع في «${starProduct.name}» (هامش ${starProduct.contributionMarginPct}%)`,
      explanation: `«${starProduct.name}» يحقق هامش مساهمة قوياً (${formatLYD(starProduct.contributionMarginLYD, 3, 3)} د.ل/وحدة بنسبة ${starProduct.contributionMarginPct}%) مع طلب مثبت (${starProduct.ordersCount} طلبيات) وسيولة متاحة غير سالبة.`,
      evidence: [
        { key: 'contributionMarginPct', label: 'هامش المساهمة', value: starProduct.contributionMarginPct, unit: '%', source: 'products' },
        { key: 'contributionMarginLYD', label: 'ربح الوحدة المساهم', value: starProduct.contributionMarginLYD, unit: 'د.ل', source: 'products' },
        { key: 'ordersCount', label: 'عدد الطلبيات المثبتة', value: starProduct.ordersCount, unit: 'طلبية', source: 'orders/invoices' },
      ],
      sourcePeriod: windows.cumulative,
      confidence: buildCalibratedConfidence({
        dataCompleteness: 38,
        sampleSize: sampleSizePoints(starProduct.ordersCount),
        directMeasurement: 14,
      }),
      recommendedAction: {
        label: `جهّز باقة توفير أو عرض عملاء VIP لـ «${starProduct.name}» عبر مدرب التسويق الذكي`,
        route: { tab: 'growth', sub: 'coach' },
      },
      expectedImpact: {
        metric: 'margin_gain_lyd',
        estimatedValueLYD: estTenUnitsGain,
        assumptions: [
          `بافتراض بيع 10 وحدات إضافية من «${starProduct.name}» بنفس هامش المساهمة الحالي (${formatLYD(starProduct.contributionMarginLYD, 3, 3)} د.ل/وحدة).`,
          'لا يشمل تكلفة الإعلانات الممولة المحتملة؛ يُطرح الإنفاق الإعلاني عند قياس صافي الربح.',
        ],
        isEstimate: true,
      },
      ttlDays: 14,
    });
  }

  return decisions;
}

/**
 * تشغيل محرك القرارات مع منع التكرار والمصالحة مع سجل قرارات المستخدم
 */
export function evaluateBusinessDecisions(state, { refDate = todayISO(), syncState = true } = {}) {
  const ctx = buildDecisionContext(state, refDate);
  const freshList = evaluateAllRules(ctx);
  const nowIso = new Date().toISOString();

  const existingList = state?.decisionCenter && Array.isArray(state.decisionCenter.decisions)
    ? state.decisionCenter.decisions
    : [];
  const existingByKey = new Map();
  for (const d of existingList) {
    if (d && d.dedupeKey && !existingByKey.has(d.dedupeKey)) {
      existingByKey.set(d.dedupeKey, d);
    }
  }

  const activeKeys = new Set();
  const merged = [];

  for (const item of freshList) {
    activeKeys.add(item.dedupeKey);
    const prev = existingByKey.get(item.dedupeKey);
    if (prev) {
      let status = prev.status || 'pending';
      let snoozeUntil = prev.snoozeUntil || null;
      // إعادة التفعيل إذا انتهى وقت التأجيل أو عاد الشرط بعد حلّه سابقاً
      if (status === 'snoozed' && snoozeUntil && String(snoozeUntil).slice(0, 10) <= String(refDate).slice(0, 10)) {
        status = 'pending';
        snoozeUntil = null;
      } else if (status === 'resolved') {
        status = 'pending';
      }
      merged.push({
        ...prev,
        ...item,
        id: prev.id || generateUUID(),
        tenantId: ctx.tenantId,
        status,
        snoozeUntil,
        decisionAt: prev.decisionAt || null,
        decisionNote: prev.decisionNote || '',
        createdAt: prev.createdAt || nowIso,
        updatedAt: nowIso,
      });
    } else {
      merged.push({
        id: generateUUID(),
        ...item,
        tenantId: ctx.tenantId,
        status: 'pending',
        snoozeUntil: null,
        decisionAt: null,
        decisionNote: '',
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    }
  }

  // تحويل القرارات السابقة التي زال سببها إلى resolved مع الاحتفاظ بسجلها التاريخي ضمن السقف
  for (const [key, prev] of existingByKey.entries()) {
    if (activeKeys.has(key)) continue;
    merged.push({
      ...prev,
      tenantId: ctx.tenantId,
      status: prev.status === 'rejected' ? 'rejected' : 'resolved',
      updatedAt: nowIso,
    });
  }

  const sorted = merged
    .sort((a, b) => {
      const aActive = a.status === 'pending' || a.status === 'accepted' ? 1 : 0;
      const bActive = b.status === 'pending' || b.status === 'accepted' ? 1 : 0;
      if (aActive !== bActive) return bActive - aActive;
      return (b.priority || 0) - (a.priority || 0);
    })
    .slice(0, MAX_STORED_DECISIONS);

  if (syncState && state && typeof state === 'object') {
    state.decisionCenter = {
      decisions: sorted,
      lastEvaluatedAt: nowIso,
    };
  }

  const activeDecisions = sorted.filter((d) => d.status !== 'resolved');
  const byType = {};
  for (const d of activeDecisions) {
    byType[d.type] = (byType[d.type] || 0) + 1;
  }

  return {
    tenantId: ctx.tenantId,
    evaluatedAt: nowIso,
    summary: {
      total: activeDecisions.length,
      critical: activeDecisions.filter((d) => d.severity === 'critical').length,
      high: activeDecisions.filter((d) => d.severity === 'high').length,
      pending: activeDecisions.filter((d) => d.status === 'pending').length,
      accepted: activeDecisions.filter((d) => d.status === 'accepted').length,
      snoozed: activeDecisions.filter((d) => d.status === 'snoozed').length,
      rejected: activeDecisions.filter((d) => d.status === 'rejected').length,
      resolved: sorted.filter((d) => d.status === 'resolved').length,
      byType,
    },
    decisions: sorted,
  };
}

/**
 * تحديث قرار المستخدم على توصية (قبول / رفض / تأجيل / حل) — لا يعدّل أي بيانات تشغيلية أو مالية
 */
export function updateDecisionStatus(
  state,
  { id = null, dedupeKey = null, status = 'pending', snoozeDays = 7, note = '' } = {}
) {
  const allowed = ['pending', 'accepted', 'rejected', 'snoozed', 'resolved'];
  if (!allowed.includes(status)) {
    throw new Error('حالة القرار غير صالحة (المسموح: accepted, rejected, snoozed, resolved, pending)');
  }
  state.decisionCenter = state.decisionCenter || { decisions: [], lastEvaluatedAt: null };
  if (!Array.isArray(state.decisionCenter.decisions)) state.decisionCenter.decisions = [];

  let target = state.decisionCenter.decisions.find(
    (d) => (id && d.id === id) || (dedupeKey && d.dedupeKey === dedupeKey)
  );
  if (!target) {
    evaluateBusinessDecisions(state, { syncState: true });
    target = state.decisionCenter.decisions.find(
      (d) => (id && d.id === id) || (dedupeKey && d.dedupeKey === dedupeKey)
    );
  }
  if (!target) throw new Error('القرار غير موجود في نطاق هذا المشروع');

  const nowIso = new Date().toISOString();
  target.status = status;
  target.decisionAt = nowIso;
  target.decisionNote = String(note || '').trim().slice(0, 240);
  target.snoozeUntil = status === 'snoozed'
    ? addDaysISO(todayISO(), Math.max(1, Math.min(90, parseInt(snoozeDays, 10) || 7)))
    : null;
  target.updatedAt = nowIso;

  appendAudit(state, {
    action: 'BUSINESS_DECISION_UPDATED',
    entityType: 'decision',
    entityId: target.id,
    details: `${target.dedupeKey} -> ${status}${target.snoozeUntil ? ` حتى ${target.snoozeUntil}` : ''}`,
  });

  return target;
}
