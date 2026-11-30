/**
 * STEP 108: وحدة الاستشارات المحاسبية والمخزنية الموثّقة بالأدلة (Deterministic Advisor Queries)
 * - 6 محللات حتمية مبنية على أرقام الدفتر الفعلي (COA / WAC / Variants / Courier / POS / Aging)
 * - صفر أرقام مخترعة، صفر تسريب للبيانات الشخصية (PII-stripped verifiedFacts)
 * - حماية RBAC صارمة: الأسئلة المالية تتطلب صلاحية reports.finance
 */

import { roundLYD, todayISO } from './money.js';
import { computeFinancialSummary } from './finance.js';
import { buildTrialBalance } from './coa.js';
import { computeBalanceSheetInventoryValuation } from './warehouses.js';
import { computeAccountBalances, computeCourierSettlementSummary } from './treasury.js';
import { computeCustomerAging } from './crm.js';
import { computePayablesAging } from './procurement.js';
import { getStagnantItems } from './inventory.js';

export const ADVISOR_QUESTIONS = Object.freeze([
  {
    key: 'net_profit_summary',
    title: 'ما هو صافي الربح وهامش الربح الحقيقي خلال الفترة؟',
    category: 'finance',
    requiredPermission: 'reports.finance',
    dataSource: ['finance.summary', 'coa.trial_balance', 'invoices', 'expenses'],
  },
  {
    key: 'cash_and_treasury_position',
    title: 'ما هو وضع السيولة النقدية والخزينة والذمم (شاملاً شركات التوصيل)؟',
    category: 'finance',
    requiredPermission: 'reports.finance',
    dataSource: ['treasury.balances', 'courier.settlement', 'invoices', 'purchaseInvoices'],
  },
  {
    key: 'inventory_valuation_and_risk',
    title: 'كم تبلغ قيمة المخزون الحقيقية (خام + متغيرات) وما هي مخاطر النفاد؟',
    category: 'inventory',
    requiredPermission: 'inventory.view',
    dataSource: ['warehouses.valuation', 'inventory', 'menuItems.variants'],
  },
  {
    key: 'stagnant_and_orphan_variants',
    title: 'ما هي الأصناف الراكدة والمتغيرات اليتيمة التي تجمد رأس المال؟',
    category: 'inventory',
    requiredPermission: 'inventory.view',
    dataSource: ['inventory.stagnant', 'menuItems.variants'],
  },
  {
    key: 'receivables_and_payables_aging',
    title: 'ما هي أعمار ذمم العملاء والموردين والفجوة الائتمانية الحالية؟',
    category: 'finance',
    requiredPermission: 'reports.finance',
    dataSource: ['crm.aging', 'procurement.aging'],
  },
  {
    key: 'pos_and_channel_performance',
    title: 'كيف يبدو أداء نقطة البيع (POS) مقارنة بالفواتير والطلبيات وفروقات الورديات؟',
    category: 'finance',
    requiredPermission: 'reports.finance',
    dataSource: ['pos.shifts', 'invoices', 'bookings'],
  },
]);

export const ADVISOR_QUESTION_MAP = new Map(ADVISOR_QUESTIONS.map((q) => [q.key, q]));

const PHONE_RE = /(\+?218|00218|0)?9[1-5]\d{7}\b/g;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

export function stripPIIFromText(value) {
  if (typeof value !== 'string') return value;
  return value.replace(PHONE_RE, '[REDACTED_PHONE]').replace(EMAIL_RE, '[REDACTED_EMAIL]');
}

export function sanitizeVerifiedFactsForAI(obj) {
  if (obj === null || obj === undefined) return obj;
  if (typeof obj === 'string') return stripPIIFromText(obj);
  if (typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map((v) => sanitizeVerifiedFactsForAI(v));
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    const low = k.toLowerCase();
    if (low.includes('phone') || low.includes('email') || low.includes('address') || low.includes('whatsapp') || low.includes('password')) {
      continue;
    }
    out[k] = sanitizeVerifiedFactsForAI(v);
  }
  return out;
}

function createAdvisorError(code, message, statusCode = 400) {
  const err = new Error(message);
  err.code = code;
  err.statusCode = statusCode;
  return err;
}

function inDateRange(dateStr, from, to) {
  const d = String(dateStr || '').slice(0, 10);
  if (!d) return true;
  if (from && d < from) return false;
  if (to && d > to) return false;
  return true;
}

export function listAdvisorQuestions({ permissions = null, role = 'owner' } = {}) {
  const isOwner = String(role || '').toLowerCase() === 'owner' || String(role || '').toLowerCase() === 'admin';
  return ADVISOR_QUESTIONS.map((q) => ({
    ...q,
    allowed: isOwner || Boolean(permissions && permissions[q.requiredPermission]),
  }));
}

export function runAdvisorQuery(state, { questionKey, from = null, to = null, branchId = null } = {}) {
  const key = String(questionKey || '').trim();
  const def = ADVISOR_QUESTION_MAP.get(key);
  if (!def) {
    throw createAdvisorError('UNKNOWN_QUESTION_KEY', `مفتاح السؤال الاستشاري غير معروف: ${key || '(فارغ)'}`, 400);
  }

  const period = { from: from || null, to: to || todayISO() };
  const filters = { branchId: branchId || null };
  const scope = { period, filters, branchId: branchId || 'all' };

  let verifiedFacts = {};
  let metrics = [];
  let sources = [];
  let answer = '';
  let interpretation = '';

  if (key === 'net_profit_summary') {
    const fin = computeFinancialSummary(state, { fromDate: from, toDate: to });
    const tb = buildTrialBalance(state, { fromDate: from, toDate: to });
    const revenueLYD = roundLYD(Number(fin.totalRevenue ?? fin.revenue ?? 0), 3);
    const cogsLYD = roundLYD(Number(fin.totalCogs ?? fin.cogs ?? 0), 3);
    const expensesLYD = roundLYD(Number(fin.totalExpenses ?? fin.expenses ?? 0), 3);
    const grossProfitLYD = roundLYD(revenueLYD - cogsLYD, 3);
    const netProfitLYD = roundLYD(Number(fin.netProfit ?? (grossProfitLYD - expensesLYD)), 3);
    const netMarginPct = revenueLYD > 0 ? roundLYD((netProfitLYD / revenueLYD) * 100, 2) : 0;

    verifiedFacts = {
      revenueLYD,
      cogsLYD,
      grossProfitLYD,
      expensesLYD,
      netProfitLYD,
      netMarginPct,
      trialBalanceBalanced: Boolean(tb.isBalanced),
      trialBalanceDiffLYD: roundLYD(Number(tb.diffLYD || 0), 3),
    };
    metrics = [
      { label: 'إجمالي الإيرادات', value: revenueLYD, unit: 'د.ل' },
      { label: 'تكلفة البضاعة المباعة (COGS)', value: cogsLYD, unit: 'د.ل' },
      { label: 'المصاريف التشغيلية', value: expensesLYD, unit: 'د.ل' },
      { label: 'صافي الربح', value: netProfitLYD, unit: 'د.ل' },
      { label: 'هامش صافي الربح', value: netMarginPct, unit: '%' },
    ];
    sources = [
      { source: 'finance.computeFinancialSummary', records: (state.invoices || []).length + (state.expenses || []).length },
      { source: 'coa.buildTrialBalance', balanced: Boolean(tb.isBalanced) },
    ];
    answer = `بلغت الإيرادات ${revenueLYD.toFixed(3)} د.ل مقابل تكلفة مبيعات ${cogsLYD.toFixed(3)} د.ل ومصاريف تشغيلية ${expensesLYD.toFixed(3)} د.ل، ليصل صافي الربح إلى ${netProfitLYD.toFixed(3)} د.ل (هامش ${netMarginPct}%). ميزان المراجعة ${tb.isBalanced ? 'متوازن (0.000)' : 'غير متوازن'}.`;
    interpretation = netProfitLYD > 0
      ? (netMarginPct >= 15 ? 'الربحية صحية وتغطي التكاليف التشغيلية بهامش مريح.' : 'المشروع رابح لكن الهامش ضيق؛ راجع تسعير الأصناف أو المصاريف الثابتة.')
      : 'صافي الربح غير موجب خلال الفترة المحددة؛ يُنصح بمراجعة المصاريف التشغيلية وهوامش البيع.';
  } else if (key === 'cash_and_treasury_position') {
    const acct = computeAccountBalances(state);
    const courier = computeCourierSettlementSummary(state);
    const cashAndBankLYD = roundLYD(Number(acct.totalLiquidLYD ?? acct.totalCashAndBankLYD ?? Object.values(acct.balances || {}).reduce((s, v) => s + Number(v || 0), 0)), 3);
    const customerReceivablesLYD = roundLYD((state.invoices || []).reduce((s, inv) => {
      if (inv.status === 'void') return s;
      const rem = Number(inv.remaining ?? Math.max(0, Number(inv.total ?? inv.amount ?? 0) - Number(inv.paid ?? 0)));
      return s + Math.max(0, rem);
    }, 0), 3);
    const supplierPayablesLYD = roundLYD((state.purchaseInvoices || []).reduce((s, p) => {
      const rem = Number(p.remainingAmount ?? p.remaining ?? 0);
      return s + Math.max(0, rem);
    }, 0), 3);
    const courierSignedLYD = roundLYD(Number(courier.netDueToMerchantLYD ?? courier.totalSignedBalanceLYD ?? 0), 3);
    const netWorkingLiquidityLYD = roundLYD(cashAndBankLYD + customerReceivablesLYD + courierSignedLYD - supplierPayablesLYD, 3);

    verifiedFacts = {
      cashAndBankLYD,
      customerReceivablesLYD,
      supplierPayablesLYD,
      courierSignedBalanceLYD: courierSignedLYD,
      netWorkingLiquidityLYD,
    };
    metrics = [
      { label: 'السيولة النقدية والمصرفية', value: cashAndBankLYD, unit: 'د.ل' },
      { label: 'ذمم العملاء المستحقة', value: customerReceivablesLYD, unit: 'د.ل' },
      { label: 'ذمم الموردين المستحقة', value: supplierPayablesLYD, unit: 'د.ل' },
      { label: 'صافي رصيد شركات التوصيل (DEC-08)', value: courierSignedLYD, unit: 'د.ل' },
      { label: 'صافي المركز النقدي العامل', value: netWorkingLiquidityLYD, unit: 'د.ل' },
    ];
    sources = [
      { source: 'treasury.computeAccountBalances', accounts: Object.keys(acct.balances || {}).length },
      { source: 'treasury.computeCourierSettlementSummary', partners: (state.logisticsPartners || []).length },
    ];
    answer = `السيولة المتاحة حالياً ${cashAndBankLYD.toFixed(3)} د.ل، وللمشروع ذمم لدى العملاء بقيمة ${customerReceivablesLYD.toFixed(3)} د.ل وصافي رصيد لدى شركات التوصيل ${courierSignedLYD.toFixed(3)} د.ل، مقابل التزامات للموردين ${supplierPayablesLYD.toFixed(3)} د.ل.`;
    interpretation = supplierPayablesLYD > cashAndBankLYD
      ? 'التزامات الموردين تتجاوز النقد الفوري حالياً؛ عجّل بتحصيل ذمم العملاء وتسويات شركات التوصيل.'
      : 'السيولة الفورية تغطي التزامات الموردين القائمة بالكامل.';
  } else if (key === 'inventory_valuation_and_risk') {
    const val = computeBalanceSheetInventoryValuation(state);
    const rawValueLYD = roundLYD(Number(val.rawInventoryValueLYD ?? val.inventoryItemsValueLYD ?? 0), 3);
    const variantsValueLYD = roundLYD(Number(val.variantsAssetValue ?? val.variantsValueLYD ?? 0), 3);
    const totalInventoryAssetLYD = roundLYD(Number(val.totalInventoryAssetLYD ?? (rawValueLYD + variantsValueLYD)), 3);

    const outOfStockItems = (state.inventory || []).filter((i) => Number(i.qty || 0) <= 0).map((i) => i.name);
    const lowStockItems = (state.inventory || []).filter((i) => Number(i.qty || 0) > 0 && Number(i.qty || 0) <= Number(i.minQty ?? 5)).map((i) => i.name);
    const outOfStockVariantsCount = (state.menuItems || []).reduce((acc, p) => acc + (p.variants || []).filter((v) => Number(v.stock || 0) <= 0).length, 0);

    verifiedFacts = {
      rawInventoryValueLYD: rawValueLYD,
      variantsAssetValueLYD: variantsValueLYD,
      totalInventoryAssetLYD,
      outOfStockCount: outOfStockItems.length,
      lowStockCount: lowStockItems.length,
      outOfStockVariantsCount,
      topOutOfStockNames: outOfStockItems.slice(0, 5),
    };
    metrics = [
      { label: 'قيمة أصل المخزون الإجمالية (DEC-09)', value: totalInventoryAssetLYD, unit: 'د.ل' },
      { label: 'قيمة المواد الخام والمخزون العام', value: rawValueLYD, unit: 'د.ل' },
      { label: 'قيمة مخزون المتغيرات (Variants)', value: variantsValueLYD, unit: 'د.ل' },
      { label: 'أصناف نافدة (0)', value: outOfStockItems.length, unit: 'صنف' },
      { label: 'متغيرات نافدة', value: outOfStockVariantsCount, unit: 'متغير' },
    ];
    sources = [
      { source: 'warehouses.computeBalanceSheetInventoryValuation', items: (state.inventory || []).length },
      { source: 'menuItems.variants', products: (state.menuItems || []).length },
    ];
    answer = `تبلغ قيمة أصل المخزون الإجمالية ${totalInventoryAssetLYD.toFixed(3)} د.ل (منها ${rawValueLYD.toFixed(3)} د.ل مخزون عام و${variantsValueLYD.toFixed(3)} د.ل متغيرات وفق DEC-09)، ويوجد ${outOfStockItems.length} صنف نافد و${lowStockItems.length} صنف منخفض و${outOfStockVariantsCount} متغير نافد.`;
    interpretation = outOfStockItems.length > 0 || outOfStockVariantsCount > 0
      ? 'توجد نواقص مخزنية نشطة قد تسبب خسارة مبيعات؛ يُنصح بإصدار فاتورة مشتريات للأصناف النافدة.'
      : 'مستويات المخزون الحالية مستقرة دون نواقص حرجة.';
  } else if (key === 'stagnant_and_orphan_variants') {
    const stag = getStagnantItems(state, { stagnantDays: 45, orphanThresholdQty: 2 });
    const stagnantList = Array.isArray(stag?.stagnantItems) ? stag.stagnantItems : [];
    const orphanList = Array.isArray(stag?.orphanVariantProducts) ? stag.orphanVariantProducts : [];
    const frozenCapitalLYD = roundLYD(stagnantList.reduce((s, x) => s + Number(x.tiedValueLYD || x.stockValueLYD || 0), 0), 3);

    verifiedFacts = {
      stagnantCount: stagnantList.length,
      orphanVariantProductsCount: orphanList.length,
      frozenCapitalLYD,
      topStagnantNames: stagnantList.slice(0, 5).map((x) => x.name),
      topOrphanNames: orphanList.slice(0, 5).map((x) => x.productName || x.name),
    };
    metrics = [
      { label: 'أصناف راكدة (> 45 يوم)', value: stagnantList.length, unit: 'صنف' },
      { label: 'منتجات بها متغيرات يتيمة', value: orphanList.length, unit: 'منتج' },
      { label: 'رأس مال مجمّد في الراكد', value: frozenCapitalLYD, unit: 'د.ل' },
    ];
    sources = [{ source: 'inventory.getStagnantItems', stagnantDays: 45, orphanThresholdQty: 2 }];
    answer = `رصد النظام ${stagnantList.length} صنفاً راكداً (برأس مال مجمّد ${frozenCapitalLYD.toFixed(3)} د.ل) و${orphanList.length} منتجاً يحتوي على متغيرات/مقاسات يتيمة.`;
    interpretation = orphanList.length > 0 || stagnantList.length > 0
      ? 'يُنصح بعمل عروض تصفية مخصّصة للمقاسات اليتيمة والأصناف الراكدة لتحرير السيولة.'
      : 'لا توجد أصناف راكدة أو متغيرات يتيمة مقلقة حالياً.';
  } else if (key === 'receivables_and_payables_aging') {
    const ar = computeCustomerAging(state);
    const ap = computePayablesAging(state);
    const totalArLYD = roundLYD(Number(ar?.totalReceivablesLYD ?? ar?.totalDueLYD ?? 0), 3);
    const totalApLYD = roundLYD(Number(ap?.totalPayablesLYD ?? ap?.totalDueLYD ?? 0), 3);
    const arOverdue60LYD = roundLYD(Number(ar?.buckets?.['61_90'] || 0) + Number(ar?.buckets?.['90_plus'] || 0), 3);
    const apOverdue60LYD = roundLYD(Number(ap?.buckets?.['61_90'] || 0) + Number(ap?.buckets?.['90_plus'] || 0), 3);
    const creditGapLYD = roundLYD(totalArLYD - totalApLYD, 3);

    verifiedFacts = {
      totalReceivablesLYD: totalArLYD,
      totalPayablesLYD: totalApLYD,
      receivablesOver60DaysLYD: arOverdue60LYD,
      payablesOver60DaysLYD: apOverdue60LYD,
      netCreditGapLYD: creditGapLYD,
    };
    metrics = [
      { label: 'إجمالي ذمم العملاء (AR)', value: totalArLYD, unit: 'د.ل' },
      { label: 'ذمم عملاء متأخرة (+60 يوم)', value: arOverdue60LYD, unit: 'د.ل' },
      { label: 'إجمالي ذمم الموردين (AP)', value: totalApLYD, unit: 'د.ل' },
      { label: 'صافي الفجوة الائتمانية (AR - AP)', value: creditGapLYD, unit: 'د.ل' },
    ];
    sources = [
      { source: 'crm.computeCustomerAging', invoices: (state.invoices || []).length },
      { source: 'procurement.computePayablesAging', purchaseInvoices: (state.purchaseInvoices || []).length },
    ];
    answer = `إجمالي ذمم العملاء ${totalArLYD.toFixed(3)} د.ل (منها ${arOverdue60LYD.toFixed(3)} د.ل متأخرة أكثر من 60 يوماً)، مقابل ذمم موردين ${totalApLYD.toFixed(3)} د.ل، بصافي فجوة ائتمانية ${creditGapLYD.toFixed(3)} د.ل.`;
    interpretation = arOverdue60LYD > 0
      ? 'توجد ذمم عملاء متأخرة لأكثر من 60 يوماً؛ الأولوية لمتابعة التحصيل وتقليص البيع الآجل للمتأخرين.'
      : 'أعمار الذمم ضمن الحدود الآمنة دون تركزات متأخرة تتجاوز 60 يوماً.';
  } else if (key === 'pos_and_channel_performance') {
    const invs = (state.invoices || []).filter((i) => i.status !== 'void' && inDateRange(i.date, from, to));
    const posInvs = invs.filter((i) => i.source === 'pos' || i.posShiftId);
    const directInvs = invs.filter((i) => !(i.source === 'pos' || i.posShiftId));
    const posTotalLYD = roundLYD(posInvs.reduce((s, i) => s + Number(i.total ?? i.amount ?? 0), 0), 3);
    const directTotalLYD = roundLYD(directInvs.reduce((s, i) => s + Number(i.total ?? i.amount ?? 0), 0), 3);
    const avgBasketLYD = invs.length ? roundLYD((posTotalLYD + directTotalLYD) / invs.length, 3) : 0;
    const shifts = (state.posShifts || []).filter((sh) => !branchId || sh.branchId === branchId);
    const closedShifts = shifts.filter((sh) => sh.status === 'closed');
    const openShiftsCount = shifts.filter((sh) => sh.status === 'open').length;
    const totalShiftVarianceLYD = roundLYD(closedShifts.reduce((s, sh) => s + Number(sh.varianceLYD ?? sh.cashVarianceLYD ?? 0), 0), 3);
    const returnsCount = (state.posReturns || []).length;

    verifiedFacts = {
      posSalesLYD: posTotalLYD,
      posInvoicesCount: posInvs.length,
      directInvoicesSalesLYD: directTotalLYD,
      directInvoicesCount: directInvs.length,
      averageInvoiceLYD: avgBasketLYD,
      openShiftsCount,
      closedShiftsCount: closedShifts.length,
      totalShiftVarianceLYD,
      posReturnsCount: returnsCount,
    };
    metrics = [
      { label: 'مبيعات نقطة البيع (POS)', value: posTotalLYD, unit: 'د.ل' },
      { label: 'مبيعات الفواتير والطلبيات المباشرة', value: directTotalLYD, unit: 'د.ل' },
      { label: 'متوسط قيمة الفاتورة', value: avgBasketLYD, unit: 'د.ل' },
      { label: 'صافي فروقات إغلاق الورديات (Z-Report)', value: totalShiftVarianceLYD, unit: 'د.ل' },
      { label: 'الورديات المفتوحة حالياً', value: openShiftsCount, unit: 'وردية' },
    ];
    sources = [
      { source: 'invoices', count: invs.length },
      { source: 'posShifts', count: shifts.length },
    ];
    answer = `حققت نقطة البيع ${posTotalLYD.toFixed(3)} د.ل (${posInvs.length} فاتورة) مقابل ${directTotalLYD.toFixed(3)} د.ل للفواتير المباشرة (${directInvs.length} فاتورة) بمتوسط ${avgBasketLYD.toFixed(3)} د.ل للفاتورة، وبصافي فرق جرد ورديات ${totalShiftVarianceLYD.toFixed(3)} د.ل.`;
    interpretation = Math.abs(totalShiftVarianceLYD) > 0.01
      ? 'يوجد فرق جرد نقدي في الورديات المغلقة؛ راجع تقارير Z-Report وحركات الصندوق.'
      : 'أداء القنوات وإغلاقات الورديات متطابقة دون فروقات نقدية.';
  }

  const cleanFacts = sanitizeVerifiedFactsForAI(verifiedFacts);
  return {
    questionKey: key,
    title: def.title,
    category: def.category,
    period,
    filters,
    scope,
    dataSource: def.dataSource,
    verifiedFacts: cleanFacts,
    interpretation,
    answer: stripPIIFromText(answer),
    metrics,
    sources,
    piiStripped: true,
    generatedAt: new Date().toISOString(),
  };
}
