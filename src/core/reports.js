/**
 * محرك التقارير الـ 8 القرارية القابلة للطباعة + كوبونات الخصم (STEP 48 — ختام المرحلة 11)
 */

import { roundLYD, addLYD, subLYD, sumLYD, clampNonNegative, generateUUID, todayISO, daysBetweenISO, addDaysISO } from './money.js';
import { computeFinancialSummary, appendAudit } from './finance.js';
import { computeAccountBalances, computeCourierSettlementSummary } from './treasury.js';
import { getSuppliersSummary, computePayablesAging } from './procurement.js';
import { buildCustomerDirectory, normalizeLibyanPhone, computeCustomerAging } from './crm.js';
import { buildTrialBalance } from './coa.js';

function assertValidReportDate(val, label) {
  if (val == null || val === '') return null;
  const s = String(val).trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const err = new Error(`صيغة التاريخ غير صالحة (${label}): ${String(val)}`);
    err.status = 400;
    err.statusCode = 400;
    err.code = 'INVALID_DATE_RANGE';
    throw err;
  }
  return s;
}

function buildFilteredReportState(state, { fromDate = null, toDate = null, branchId = null, warehouseId = null } = {}) {
  if (!fromDate && !toDate && !branchId && !warehouseId) return state;
  const inRange = (rec) => {
    const d = String(rec?.date || rec?.entryDate || rec?.createdAt || '').slice(0, 10);
    if (d && /^\d{4}-\d{2}-\d{2}$/.test(d)) {
      if (fromDate && d < fromDate) return false;
      if (toDate && d > toDate) return false;
    }
    if (branchId && rec?.branchId && String(rec.branchId) !== String(branchId)) return false;
    if (warehouseId && rec?.warehouseId && String(rec.warehouseId) !== String(warehouseId)) return false;
    return true;
  };
  return {
    ...state,
    bookings: (state.bookings || []).filter(inRange),
    invoices: (state.invoices || []).filter(inRange),
    payments: (state.payments || []).filter(inRange),
    expenses: (state.expenses || []).filter(inRange),
    returns: (state.returns || []).filter(inRange),
    purchaseInvoices: (state.purchaseInvoices || []).filter(inRange),
    journalEntries: (state.journalEntries || []).filter(inRange),
    journalBatches: (state.journalBatches || []).filter(inRange),
    ledger: (state.ledger || []).filter(inRange),
    courierSettlements: (state.courierSettlements || []).filter(inRange),
  };
}

/**
 * 1-8. حزمة التقارير القرارية الثمانية:
 * 1. قائمة الدخل (P&L)
 * 2. التدفق النقدي (Cash Flow)
 * 3. ربحية الأصناف (Product Profitability)
 * 4. الرواجع حسب المدينة والمندوب (Returns by City & Courier)
 * 5. ولاء العملاء والراكدون >30 يوم (Customer Loyalty & Inactive)
 * 6. مطابقة قنوات الدفع الليبية (Payment Channel Reconciliation)
 * 7. هدف التعادل اليومي (Daily Break-Even Target)
 * 8. كشف الشركاء والموردين (Partner & Supplier Statement)
 */
export function buildDecisionReportsBundle(
  state,
  {
    referenceDate = todayISO(),
    fromDate = null,
    toDate = null,
    branchId = null,
    warehouseId = null,
    comparePrev = false,
  } = {}
) {
  const cleanFrom = assertValidReportDate(fromDate, 'from');
  const cleanTo = assertValidReportDate(toDate, 'to');
  if (cleanFrom && cleanTo && cleanFrom > cleanTo) {
    const err = new Error('تاريخ البداية (from) لا يمكن أن يكون بعد تاريخ النهاية (to).');
    err.status = 400;
    err.statusCode = 400;
    err.code = 'INVALID_DATE_RANGE';
    throw err;
  }
  const cleanBranch = branchId ? String(branchId).trim() : null;
  const cleanWh = warehouseId ? String(warehouseId).trim() : null;
  const scoped = buildFilteredReportState(state, {
    fromDate: cleanFrom,
    toDate: cleanTo,
    branchId: cleanBranch,
    warehouseId: cleanWh,
  });

  const fin = computeFinancialSummary(scoped);
  const treasury = computeAccountBalances(scoped);
  const logistics = computeCourierSettlementSummary(scoped);
  const procurement = getSuppliersSummary(scoped);
  const trialBalance = buildTrialBalance(scoped);
  const arAging = computeCustomerAging(scoped, { refDate: cleanTo || referenceDate });
  const apAging = computePayablesAging(scoped, { refDate: cleanTo || referenceDate });

  // 1. قائمة الدخل (P&L)
  const pnl = {
    netRevenueLYD: roundLYD(fin.netRevenue ?? fin.netSales ?? fin.netRev ?? 0, 3),
    cogsLYD: roundLYD(fin.cogs ?? 0, 3),
    grossProfitLYD: roundLYD(fin.grossProfit ?? 0, 3),
    operatingExpensesLYD: roundLYD(fin.operatingExpenses ?? fin.opEx ?? 0, 3),
    netProfitLYD: roundLYD(fin.netProfit ?? 0, 3),
    netMarginPct: Number(fin.netMarginPct ?? 0),
  };

  // 2. التدفق النقدي (Cash Flow)
  const cashInVal = fin.totalCashIn ?? fin.cashIn ?? 0;
  const cashOutVal = fin.totalCashOut ?? fin.cashOut ?? 0;
  const cashFlow = {
    cashInLYD: roundLYD(cashInVal, 3),
    cashOutLYD: roundLYD(cashOutVal, 3),
    netCashFlowLYD: roundLYD(subLYD(cashInVal, cashOutVal), 3),
    availableLiquidLYD: treasury.totalLiquidLYD,
    pendingCourierCodLYD: treasury.pendingCourierCodLYD,
  };

  // 3. ربحية الأصناف (Product Profitability)
  const prodMap = new Map();
  for (const m of state.menuItems || []) {
    prodMap.set(m.id, {
      id: m.id,
      name: m.name,
      unitPriceLYD: roundLYD(m.price || 0, 3),
      unitCostLYD: roundLYD(m.unitCost || m.cost || 0, 3),
      unitsSold: 0,
      revenueLYD: 0,
      costLYD: 0,
      profitLYD: 0,
      marginPct: 0,
    });
  }
  for (const b of scoped.bookings || []) {
    if (b.status !== 'delivered') continue;
    for (const li of b.lineItems || []) {
      const qty = Math.max(0, Number(li.qty) || 0);
      if (!qty) continue;
      const key = li.productId || li.name || 'custom';
      if (!prodMap.has(key)) {
        prodMap.set(key, {
          id: key,
          name: li.name || 'منتج',
          unitPriceLYD: roundLYD(li.unitPrice || 0, 3),
          unitCostLYD: roundLYD(li.unitCost || 0, 3),
          unitsSold: 0,
          revenueLYD: 0,
          costLYD: 0,
          profitLYD: 0,
          marginPct: 0,
        });
      }
      const row = prodMap.get(key);
      const rev = roundLYD((Number(li.unitPrice) || row.unitPriceLYD) * qty, 3);
      const cst = roundLYD((Number(li.unitCost) || row.unitCostLYD) * qty, 3);
      row.unitsSold += qty;
      row.revenueLYD = addLYD(row.revenueLYD, rev);
      row.costLYD = addLYD(row.costLYD, cst);
      row.profitLYD = subLYD(row.revenueLYD, row.costLYD);
      row.marginPct = row.revenueLYD > 0 ? Math.round((row.profitLYD / row.revenueLYD) * 1000) / 10 : 0;
    }
  }
  const productProfitability = [...prodMap.values()].sort((a, b) => b.profitLYD - a.profitLYD);

  // 4. تقرير الرواجع حسب المدينة والمندوب
  const byCity = new Map();
  const byCourier = new Map();
  for (const b of scoped.bookings || []) {
    const city = String(b.address || 'غير محدد').split(/[-،,/]/)[0].trim() || 'غير محدد';
    const courier = String(b.courier || 'مباشر').trim() || 'مباشر';
    if (!byCity.has(city)) byCity.set(city, { city, totalOrders: 0, returnedOrders: 0, returnRatePct: 0 });
    if (!byCourier.has(courier)) byCourier.set(courier, { courier, totalOrders: 0, returnedOrders: 0, returnRatePct: 0 });
    const cRow = byCity.get(city);
    const kRow = byCourier.get(courier);
    cRow.totalOrders += 1;
    kRow.totalOrders += 1;
    if (b.status === 'returned') {
      cRow.returnedOrders += 1;
      kRow.returnedOrders += 1;
    }
    cRow.returnRatePct = Math.round((cRow.returnedOrders / cRow.totalOrders) * 1000) / 10;
    kRow.returnRatePct = Math.round((kRow.returnedOrders / kRow.totalOrders) * 1000) / 10;
  }
  const returnsAnalytics = {
    byCity: [...byCity.values()].sort((a, b) => b.returnedOrders - a.returnedOrders),
    byCourier: [...byCourier.values()].sort((a, b) => b.returnedOrders - a.returnedOrders),
  };

  // 5. ولاء العملاء والراكدون (>30 يوماً) — موحّد مع محرك CRM (STEP 51)
  const crmDir = buildCustomerDirectory(scoped, cleanTo || referenceDate);
  const bookingLastDateByKey = new Map();
  for (const b of scoped.bookings || []) {
    if (b.status === 'cancelled' || !b.date) continue;
    const bk = normalizeLibyanPhone(b.phone) || `n:${String(b.customer || '').trim().toLowerCase()}`;
    const prev = bookingLastDateByKey.get(bk);
    if (!prev || String(b.date) > prev) bookingLastDateByKey.set(bk, String(b.date).slice(0, 10));
  }
  const refMs = Date.parse(referenceDate) || Date.now();
  const allCusts = crmDir.map((c) => {
    const bDate = bookingLastDateByKey.get(c.key);
    const effectiveLastDate = bDate && (!c.lastOrderDate || bDate < String(c.lastOrderDate).slice(0, 10))
      ? bDate
      : (c.lastOrderDate || referenceDate);
    const daysSince = Math.max(0, Math.floor((refMs - (Date.parse(effectiveLastDate) || refMs)) / 86400000));
    return {
      key: c.key,
      name: c.name,
      phone: c.phone || '',
      orders: c.ordersCount || 0,
      totalSpentLYD: roundLYD(c.totalSpent || 0, 3),
      lastOrderDate: effectiveLastDate,
      daysSinceLastOrder: daysSince,
      inactive: c.segment === 'inactive' || daysSince >= 30,
      segment: c.segment,
      loyaltyPoints: c.loyaltyPoints || 0,
    };
  });
  const customerLoyalty = {
    vipCustomers: [...allCusts].sort((a, b) => b.totalSpentLYD - a.totalSpentLYD).slice(0, 10),
    inactiveCustomers: allCusts.filter((c) => c.inactive).sort((a, b) => b.daysSinceLastOrder - a.daysSinceLastOrder),
    repeatRatePct: allCusts.length > 0 ? Math.round((allCusts.filter((c) => c.orders >= 2).length / allCusts.length) * 1000) / 10 : 0,
  };

  // 6. مطابقة قنوات الدفع الليبية
  const channelReconciliation = {
    balances: treasury.balances,
    totalLiquidLYD: treasury.totalLiquidLYD,
    pendingCourierCodLYD: treasury.pendingCourierCodLYD,
  };

  // 7. هدف التعادل اليومي (Daily Break-Even Target)
  const fixedMonthly = roundLYD(Math.max(Number(state.calc?.fixedMonthly) || 0, pnl.operatingExpensesLYD), 3);
  const deliveredOrders = (scoped.bookings || []).filter((b) => b.status === 'delivered');
  const avgOrderValue = deliveredOrders.length > 0
    ? roundLYD(sumLYD(deliveredOrders.map((b) => b.total || 0)) / deliveredOrders.length, 3)
    : 50;
  const grossMarginRatio = pnl.netRevenueLYD > 0 && pnl.grossProfitLYD > 0
    ? Math.max(0.1, pnl.grossProfitLYD / pnl.netRevenueLYD)
    : Math.max(0.1, (Number(state.calc?.margin) || 35) / 100);
  const monthlyBreakEvenLYD = fixedMonthly > 0 ? roundLYD(fixedMonthly / grossMarginRatio, 3) : 0;
  const dailyBreakEvenLYD = roundLYD(monthlyBreakEvenLYD / 30, 3);
  const dailyBreakEvenOrders = avgOrderValue > 0 ? Math.ceil(dailyBreakEvenLYD / avgOrderValue) : 0;
  const dailyBreakEven = {
    fixedMonthlyLYD: fixedMonthly,
    grossMarginPct: Math.round(grossMarginRatio * 1000) / 10,
    avgOrderValueLYD: avgOrderValue,
    monthlyBreakEvenLYD,
    dailyBreakEvenLYD,
    dailyBreakEvenOrders,
  };

  // 8. كشف الشركاء والموردين
  const partnerStatement = {
    suppliersPayableLYD: procurement.totalPayablesLYD,
    couriersPendingNetLYD: logistics.totalPendingNetLYD,
    netPartnerPositionLYD: subLYD(logistics.totalPendingNetLYD, procurement.totalPayablesLYD),
    suppliersCount: procurement.suppliers.length,
    couriersCount: logistics.couriers.length,
  };

  let previousPeriod = null;
  if (comparePrev && cleanFrom && cleanTo) {
    const spanDays = Math.max(1, daysBetweenISO(cleanFrom, cleanTo) + 1);
    const prevTo = addDaysISO(cleanFrom, -1);
    const prevFrom = addDaysISO(cleanFrom, -spanDays);
    const prevScoped = buildFilteredReportState(state, {
      fromDate: prevFrom,
      toDate: prevTo,
      branchId: cleanBranch,
      warehouseId: cleanWh,
    });
    const prevFin = computeFinancialSummary(prevScoped);
    const prevRev = roundLYD(prevFin.netRevenue ?? prevFin.netSales ?? prevFin.netRev ?? 0, 3);
    const prevProfit = roundLYD(prevFin.netProfit ?? 0, 3);
    previousPeriod = {
      fromDate: prevFrom,
      toDate: prevTo,
      netRevenueLYD: prevRev,
      netProfitLYD: prevProfit,
      revenueDeltaLYD: roundLYD(subLYD(pnl.netRevenueLYD, prevRev), 3),
      profitDeltaLYD: roundLYD(subLYD(pnl.netProfitLYD, prevProfit), 3),
    };
  }

  return {
    generatedAt: new Date().toISOString(),
    filters: {
      fromDate: cleanFrom,
      toDate: cleanTo,
      branchId: cleanBranch,
      warehouseId: cleanWh,
      comparePrev: Boolean(comparePrev),
    },
    pnl,
    cashFlow,
    trialBalance,
    arAging,
    apAging,
    previousPeriod,
    productProfitability,
    returnsAnalytics,
    customerLoyalty,
    channelReconciliation,
    dailyBreakEven,
    partnerStatement,
  };
}

/**
 * تعقيم خلايا CSV لمنع هجمات CSV Formula Injection (=, +, -, @, TAB, CR).
 */
export function sanitizeCsvCell(value) {
  let s = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/**
 * تصدير التقارير القرارية (CSV مع UTF-8 BOM وتعقيم CSV Injection أو PDF/HTML نظيف).
 */
export function exportDecisionReport(
  state,
  {
    key = 'pnl',
    format = 'csv',
    fromDate = null,
    toDate = null,
    branchId = null,
    warehouseId = null,
    maxRows = 5000,
  } = {}
) {
  const fmt = String(format || 'csv').trim().toLowerCase();
  if (fmt !== 'csv' && fmt !== 'pdf') {
    const err = new Error(`صيغة التصدير غير مدعومة (${fmt}). الصيغ المدعومة: csv, pdf.`);
    err.status = 400;
    err.statusCode = 400;
    err.code = 'UNSUPPORTED_FORMAT';
    throw err;
  }

  const bundle = buildDecisionReportsBundle(state, { fromDate, toDate, branchId, warehouseId });
  const k = String(key || 'pnl').trim().toLowerCase();
  let title = 'قائمة الدخل (P&L)';
  let headers = [];
  let rows = [];

  if (k === 'pnl') {
    title = 'قائمة الدخل (P&L)';
    headers = ['البند', 'القيمة'];
    rows = [
      ['صافي الإيرادات', bundle.pnl.netRevenueLYD],
      ['تكلفة البضاعة المباعة (COGS)', bundle.pnl.cogsLYD],
      ['مجمل الربح', bundle.pnl.grossProfitLYD],
      ['المصاريف التشغيلية', bundle.pnl.operatingExpensesLYD],
      ['صافي الربح', bundle.pnl.netProfitLYD],
      ['هامش الربح %', bundle.pnl.netMarginPct],
    ];
  } else if (k === 'cash_flow') {
    title = 'التدفق النقدي';
    headers = ['البند', 'القيمة'];
    rows = [
      ['التدفقات الداخلة', bundle.cashFlow.cashInLYD],
      ['التدفقات الخارجة', bundle.cashFlow.cashOutLYD],
      ['صافي التدفق النقدي', bundle.cashFlow.netCashFlowLYD],
      ['السيولة المتاحة', bundle.cashFlow.availableLiquidLYD],
      ['معلق لدى التوصيل (COD)', bundle.cashFlow.pendingCourierCodLYD],
    ];
  } else if (k === 'trial_balance') {
    title = 'ميزان المراجعة';
    headers = ['كود الحساب', 'اسم الحساب', 'النوع', 'مدين', 'دائن'];
    rows = (bundle.trialBalance.rows || []).map((r) => [
      r.accountCode,
      r.accountName || r.name || '',
      r.accountType || r.type || '',
      r.debitLYD,
      r.creditLYD,
    ]);
  } else if (k === 'product_profitability') {
    title = 'ربحية الأصناف';
    headers = ['الصنف', 'الكمية المباعة', 'الإيراد', 'التكلفة', 'الربح', 'الهامش %'];
    rows = (bundle.productProfitability || []).map((p) => [
      p.name,
      p.unitsSold,
      p.revenueLYD,
      p.costLYD,
      p.profitLYD,
      p.marginPct,
    ]);
  } else if (k === 'ar_aging') {
    title = 'أعمار ديون العملاء';
    headers = ['العميل', 'الهاتف', '0-30', '31-60', '61-90', '+90', 'الإجمالي'];
    rows = (bundle.arAging.byCustomer || []).map((c) => [
      c.name,
      c.phone,
      c.current_0_30,
      c.days_31_60,
      c.days_61_90,
      c.days_90_plus,
      c.totalOutstandingLYD,
    ]);
  } else if (k === 'ap_aging') {
    title = 'أعمار ديون الموردين';
    headers = ['المورد', '0-30', '31-60', '61-90', '+90', 'الإجمالي'];
    rows = (bundle.apAging.bySupplier || []).map((s) => [
      s.supplierName || s.name || '',
      s.current_0_30 ?? 0,
      s.days_31_60 ?? 0,
      s.days_61_90 ?? 0,
      s.days_90_plus ?? 0,
      s.totalPayableLYD ?? s.totalOutstandingLYD ?? 0,
    ]);
  } else {
    const err = new Error(`مفتاح التقرير غير معروف (${k}).`);
    err.status = 400;
    err.statusCode = 400;
    err.code = 'UNSUPPORTED_REPORT_KEY';
    throw err;
  }

  const limit = Math.max(1, Number(maxRows) || 5000);
  if (rows.length > limit) {
    const err = new Error(`تجاوز التصدير الحد الأقصى المسموح به (${limit} سطر).`);
    err.status = 413;
    err.statusCode = 413;
    err.code = 'EXPORT_LIMIT_EXCEEDED';
    throw err;
  }

  if (fmt === 'csv') {
    const lines = [
      headers.map(sanitizeCsvCell).join(','),
      ...rows.map((r) => r.map(sanitizeCsvCell).join(',')),
    ];
    return {
      format: 'csv',
      contentType: 'text/csv; charset=utf-8',
      filename: `report-${k}.csv`,
      title,
      rowCount: rows.length,
      content: `\uFEFF${lines.join('\r\n')}`,
    };
  }

  return {
    format: 'pdf',
    contentType: 'application/json; charset=utf-8',
    filename: `report-${k}.pdf`,
    title,
    filters: bundle.filters,
    headers,
    rows,
    rowCount: rows.length,
  };
}

/**
 * إدارة كوبونات الخصم (نسبة مئوية أو مبلغ ثابت بالدينار الليبي)
 */
export function upsertCoupon(state, { code, type = 'percent', value = 0, minOrder = 0, maxUses = 100, active = true } = {}) {
  const cleanCode = String(code || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 24);
  if (!cleanCode) throw new Error('كود الكوبون مطلوب (حروف أو أرقام إنجليزية)');
  const cleanType = type === 'fixed' ? 'fixed' : 'percent';
  const cleanVal = roundLYD(clampNonNegative(value), 3);
  if (cleanVal <= 0) throw new Error('قيمة الخصم يجب أن تكون أكبر من صفر');
  if (cleanType === 'percent' && cleanVal > 90) throw new Error('نسبة الخصم لا يمكن أن تتجاوز 90%');

  state.coupons = state.coupons || [];
  const existingIdx = state.coupons.findIndex((c) => c.code === cleanCode);
  const coupon = {
    id: existingIdx !== -1 ? state.coupons[existingIdx].id : generateUUID(),
    code: cleanCode,
    type: cleanType,
    value: cleanVal,
    minOrder: roundLYD(clampNonNegative(minOrder), 3),
    maxUses: Math.max(1, parseInt(maxUses, 10) || 100),
    usedCount: existingIdx !== -1 ? (state.coupons[existingIdx].usedCount || 0) : 0,
    active: Boolean(active),
    createdAt: existingIdx !== -1 ? state.coupons[existingIdx].createdAt : new Date().toISOString(),
  };
  if (existingIdx !== -1) state.coupons[existingIdx] = coupon;
  else state.coupons.unshift(coupon);

  appendAudit(state, { action: 'COUPON_SAVED', entityType: 'coupon', entityId: coupon.id, details: `${cleanCode} (${cleanType === 'percent' ? `${cleanVal}%` : `${cleanVal.toFixed(3)} د.ل`})` });
  return coupon;
}

export function applyCouponCode(state, { code, subtotal = 0, incrementUsage = false } = {}) {
  const cleanCode = String(code || '').trim().toUpperCase();
  const c = (state.coupons || []).find((x) => x.code === cleanCode && x.active);
  if (!c) throw new Error('كود الكوبون غير صالح أو غير مفعّل');
  if ((c.usedCount || 0) >= (c.maxUses || 1)) throw new Error('تم استنفاد الحد الأقصى لاستخدام هذا الكوبون');
  const sub = roundLYD(clampNonNegative(subtotal), 3);
  if (sub < (c.minOrder || 0)) throw new Error(`الحد الأدنى لتفعيل الكوبون هو ${Number(c.minOrder).toFixed(3)} د.ل`);

  const rawDiscount = c.type === 'percent' ? roundLYD(sub * (c.value / 100), 3) : roundLYD(c.value, 3);
  const discountLYD = Math.min(sub, rawDiscount);
  const finalTotalLYD = roundLYD(Math.max(0, subLYD(sub, discountLYD)), 3);
  if (incrementUsage) c.usedCount = (c.usedCount || 0) + 1;

  return {
    code: c.code,
    type: c.type,
    value: c.value,
    subtotalLYD: sub,
    discountLYD,
    finalTotalLYD,
  };
}
