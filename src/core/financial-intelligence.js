/**
 * محرك الذكاء المالي المستقل (STEP 54 — PHASE FINANCE: Smart Financial Intelligence)
 * - لا يستبدل src/core/finance.js بل يبني فوقه وفوق money.js وtreasury.js وpayroll.js وprocurement.js
 * - جميع الحسابات عبر money.js بدقة 3 خانات عشرية (0.001 د.ل)
 * - فصل صارم بين الربح المحاسبي والتدفق النقدي، وبين القيم الفعلية والمتوقعة
 * - عدم اعتبار المبيعات الآجلة نقداً محصلاً، وعدم اعتبار شراء المخزون مصروفاً تشغيلياً مزدوجاً
 * - عدم إصدار توقعات عند عدم كفاية البيانات الأساسية
 */

import {
  roundLYD,
  addLYD,
  subLYD,
  sumLYD,
  mulLYD,
  divLYD,
  pctLYD,
  clampNonNegative,
  todayISO,
  addDaysISO,
  daysBetweenISO,
} from './money.js';
import { computeFinancialSummary } from './finance.js';
import { computeAccountBalances, computeCourierSettlementSummary } from './treasury.js';
import { getEmployeeOpenAdvance } from './payroll.js';
import { getSuppliersSummary } from './procurement.js';

const HORIZONS = [7, 30, 60, 90];

function bucketForDays(daysUntilDue) {
  if (daysUntilDue < 0) return 'overdue';
  if (daysUntilDue <= 7) return '7d';
  if (daysUntilDue <= 30) return '30d';
  if (daysUntilDue <= 60) return '60d';
  if (daysUntilDue <= 90) return '90d';
  return 'later';
}

function collectionProbabilityByAging(daysUntilDue, sourceType = 'invoice') {
  if (sourceType === 'courier_cod') return 0.92;
  if (sourceType === 'active_order') return daysUntilDue < 0 ? 0.65 : 0.85;
  if (daysUntilDue >= 0) return 0.90;
  const overdueDays = Math.abs(daysUntilDue);
  if (overdueDays <= 15) return 0.75;
  if (overdueDays <= 30) return 0.55;
  if (overdueDays <= 60) return 0.35;
  return 0.20;
}

/**
 * التحقق من كفاية البيانات الأساسية قبل إصدار توقعات
 */
function assessDataSufficiency(state) {
  const invoicesCount = (state.invoices || []).filter((i) => i.status !== 'void').length;
  const paymentsCount = (state.payments || []).length;
  const expensesCount = (state.expenses || []).length;
  const purchasesCount = (state.purchaseInvoices || []).length;
  const balanceItemsCount = (state.balanceItems || []).length;
  const activeOrdersCount = (state.bookings || []).filter((b) => !['delivered', 'cancelled', 'returned'].includes(b.status)).length;
  const employeesCount = (state.employees || []).filter((e) => e.active !== false && Number(e.baseSalary) > 0).length;
  const ledgerCount = (state.ledger || []).length;

  const totalSignals =
    invoicesCount +
    paymentsCount +
    expensesCount +
    purchasesCount +
    balanceItemsCount +
    activeOrdersCount +
    employeesCount +
    ledgerCount;

  if (totalSignals === 0) {
    return {
      sufficient: false,
      reason: 'البيانات المالية الأساسية غير كافية لإصدار توقعات سيولة موثوقة (لا توجد فواتير أو دفعات أو مصاريف أو التزامات مسجلة بعد).',
      signals: { invoicesCount, paymentsCount, expensesCount, purchasesCount, balanceItemsCount, activeOrdersCount, employeesCount, ledgerCount },
    };
  }

  return {
    sufficient: true,
    reason: null,
    signals: { invoicesCount, paymentsCount, expensesCount, purchasesCount, balanceItemsCount, activeOrdersCount, employeesCount, ledgerCount },
  };
}

/**
 * 2. جدول التحصيلات المتوقعة حسب تاريخ الاستحقاق واحتمالية التحصيل
 */
export function buildReceivablesSchedule(state, refDate = todayISO()) {
  const items = [];
  const seenKeys = new Set();

  // أ) الفواتير الآجلة أو المدفوعة جزئياً (دون عدّها نقداً محصلاً)
  for (const inv of state.invoices || []) {
    if (inv.status === 'void' || inv.status === 'paid' || inv.status === 'refunded') continue;
    const gross = roundLYD(inv.total ?? inv.amount ?? 0, 3);
    const returned = roundLYD(inv.returnedAmount ?? 0, 3);
    const paid = roundLYD(inv.paid ?? 0, 3);
    const remaining = roundLYD(
      inv.remaining != null ? Math.max(0, Number(inv.remaining)) : Math.max(0, subLYD(subLYD(gross, returned), paid)),
      3
    );
    if (remaining <= 0) continue;
    const key = `inv:${inv.id}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    const dueDate = inv.dueDate ? String(inv.dueDate).slice(0, 10) : addDaysISO(inv.date || refDate, 14);
    const daysUntilDue = daysBetweenISO(refDate, dueDate);
    const prob = collectionProbabilityByAging(daysUntilDue, 'invoice');
    items.push({
      id: inv.id,
      sourceType: 'invoice',
      reference: inv.invoiceNo || inv.id,
      party: inv.customer || 'عميل',
      dueDate,
      daysUntilDue,
      bucket: bucketForDays(daysUntilDue),
      actualRemainingLYD: remaining,
      collectionProbability: prob,
      expectedAmountLYD: mulLYD(remaining, prob),
    });
  }

  // ب) الطلبيات النشطة غير المسلّمة بعد (المتبقي بعد العربون)
  for (const b of state.bookings || []) {
    if (['delivered', 'cancelled', 'returned'].includes(b.status)) continue;
    const orderTotal = addLYD(b.total || 0, b.deliveryFee || 0);
    const paid = roundLYD(b.paid ?? b.deposit ?? 0, 3);
    const remaining = roundLYD(Math.max(0, subLYD(orderTotal, paid)), 3);
    if (remaining <= 0) continue;
    const key = `ord:${b.id}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    const dueDate = b.deliveryDate ? String(b.deliveryDate).slice(0, 10) : addDaysISO(b.date || refDate, 7);
    const daysUntilDue = daysBetweenISO(refDate, dueDate);
    const prob = collectionProbabilityByAging(daysUntilDue, 'active_order');
    items.push({
      id: b.id,
      sourceType: 'active_order',
      reference: b.id,
      party: b.customer || 'عميل طلبية',
      dueDate,
      daysUntilDue,
      bucket: bucketForDays(daysUntilDue),
      actualRemainingLYD: remaining,
      collectionProbability: prob,
      expectedAmountLYD: mulLYD(remaining, prob),
    });
  }

  // ج) الديون التي للمشروع (receivable_debt)
  for (const bi of state.balanceItems || []) {
    if (bi.kind !== 'receivable_debt' || bi.status === 'settled') continue;
    const remaining = roundLYD(Math.max(0, subLYD(bi.amount || 0, bi.paid || 0)), 3);
    if (remaining <= 0) continue;
    const key = `bi:${bi.id}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    const dueDate = bi.dueDate ? String(bi.dueDate).slice(0, 10) : addDaysISO(refDate, 14);
    const daysUntilDue = daysBetweenISO(refDate, dueDate);
    const prob = collectionProbabilityByAging(daysUntilDue, 'receivable_debt');
    items.push({
      id: bi.id,
      sourceType: 'receivable_debt',
      reference: bi.id,
      party: bi.party || 'مدين',
      dueDate,
      daysUntilDue,
      bucket: bucketForDays(daysUntilDue),
      actualRemainingLYD: remaining,
      collectionProbability: prob,
      expectedAmountLYD: mulLYD(remaining, prob),
    });
  }

  // د) عهدة شركات التوصيل المعلقة (COD)
  const courierSummary = computeCourierSettlementSummary(state);
  for (const c of courierSummary.couriers || []) {
    const pending = roundLYD(clampNonNegative(c.pendingNetLYD), 3);
    if (pending <= 0) continue;
    const dueDate = addDaysISO(refDate, 7);
    const daysUntilDue = daysBetweenISO(refDate, dueDate);
    const prob = collectionProbabilityByAging(daysUntilDue, 'courier_cod');
    items.push({
      id: `courier:${c.courierName}`,
      sourceType: 'courier_cod',
      reference: c.courierName,
      party: `شركة توصيل: ${c.courierName}`,
      dueDate,
      daysUntilDue,
      bucket: bucketForDays(daysUntilDue),
      actualRemainingLYD: pending,
      collectionProbability: prob,
      expectedAmountLYD: mulLYD(pending, prob),
    });
  }

  items.sort((a, b) => a.daysUntilDue - b.daysUntilDue);

  return {
    items,
    totalActualReceivablesLYD: sumLYD(items.map((x) => x.actualRemainingLYD)),
    totalExpectedReceivablesLYD: sumLYD(items.map((x) => x.expectedAmountLYD)),
  };
}

/**
 * 3. جدول المدفوعات والالتزامات حسب تاريخ الاستحقاق (بما فيها المصاريف المستحقة غير المدفوعة)
 */
export function buildObligationsSchedule(state, refDate = todayISO()) {
  const items = [];
  const seenKeys = new Set();

  // أ) الالتزامات والديون والمصاريف المستحقة غير المدفوعة في balanceItems
  for (const bi of state.balanceItems || []) {
    if (!['liability', 'payable_debt'].includes(bi.kind) || bi.status === 'settled') continue;
    const remaining = roundLYD(Math.max(0, subLYD(bi.amount || 0, bi.paid || 0)), 3);
    if (remaining <= 0) continue;
    const key = `ob:${bi.id}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    const dueDate = bi.dueDate ? String(bi.dueDate).slice(0, 10) : addDaysISO(refDate, 15);
    const daysUntilDue = daysBetweenISO(refDate, dueDate);
    items.push({
      id: bi.id,
      sourceType: bi.kind === 'liability' ? 'accrued_obligation' : 'payable_debt',
      party: bi.party || 'التزام مستحق',
      note: bi.note || '',
      dueDate,
      daysUntilDue,
      bucket: bucketForDays(daysUntilDue),
      amountLYD: remaining,
      priority: daysUntilDue <= 7 ? 'high' : daysUntilDue <= 30 ? 'medium' : 'normal',
    });
  }

  // ب) فواتير الشراء الآجلة / الجزئية للموردين
  for (const pi of state.purchaseInvoices || []) {
    const remaining = roundLYD(clampNonNegative(pi.remainingAmount), 3);
    if (remaining <= 0 || pi.status === 'paid') continue;
    const key = `pur:${pi.id}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    const dueDate = pi.dueDate ? String(pi.dueDate).slice(0, 10) : addDaysISO(pi.date || refDate, 15);
    const daysUntilDue = daysBetweenISO(refDate, dueDate);
    items.push({
      id: pi.id,
      sourceType: 'supplier_payable',
      party: pi.supplierName || 'مورد',
      note: pi.invoiceNo || '',
      dueDate,
      daysUntilDue,
      bucket: bucketForDays(daysUntilDue),
      amountLYD: remaining,
      priority: daysUntilDue <= 7 ? 'high' : daysUntilDue <= 30 ? 'medium' : 'normal',
    });
  }

  // ج) الرواتب الشهرية المستحقة للموظفين النشطين خلال أفق 90 يوماً (بعد خصم السلف المفتوحة)
  const activeEmployees = (state.employees || []).filter((e) => e.active !== false && Number(e.baseSalary) > 0);
  const salaryPayments = state.salaryPayments || [];
  const [refY, refM] = String(refDate).slice(0, 10).split('-').map(Number);

  for (let mOffset = 0; mOffset < 3; mOffset++) {
    const d = new Date(refY, (refM - 1) + mOffset, 28);
    const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const dueDate = `${ym}-28`;
    const daysUntilDue = daysBetweenISO(refDate, dueDate);
    if (daysUntilDue < -5 || daysUntilDue > 90) continue;

    for (const emp of activeEmployees) {
      const alreadyPaid = salaryPayments.some((sp) => sp.employeeId === emp.id && sp.month === ym);
      if (alreadyPaid) continue;
      const openAdv = mOffset === 0 ? getEmployeeOpenAdvance(state, emp.id) : 0;
      const netCashDue = roundLYD(Math.max(0, subLYD(emp.baseSalary, openAdv)), 3);
      if (netCashDue <= 0) continue;

      items.push({
        id: `sal:${emp.id}:${ym}`,
        sourceType: 'payroll_obligation',
        party: `راتب ${emp.name} (${ym})`,
        note: openAdv > 0 ? `بعد خصم سُلفة مفتوحة ${openAdv.toFixed(3)} د.ل` : '',
        dueDate,
        daysUntilDue,
        bucket: bucketForDays(daysUntilDue),
        amountLYD: netCashDue,
        priority: daysUntilDue <= 7 ? 'high' : 'medium',
      });
    }
  }

  items.sort((a, b) => a.daysUntilDue - b.daysUntilDue);

  return {
    items,
    totalObligationsLYD: sumLYD(items.map((x) => x.amountLYD)),
    obligations30dLYD: sumLYD(items.filter((x) => x.daysUntilDue <= 30).map((x) => x.amountLYD)),
    obligations90dLYD: sumLYD(items.filter((x) => x.daysUntilDue <= 90).map((x) => x.amountLYD)),
  };
}

/**
 * 4. تحليل هامش المساهمة لكل منتج
 */
export function buildProductContributionAnalysis(state) {
  const inventoryMap = new Map((state.inventory || []).map((i) => [i.id, i]));
  const invoices = (state.invoices || []).filter((i) => i.status !== 'void' && i.status !== 'refunded');

  const rows = (state.menuItems || []).map((prod) => {
    const sellingPriceLYD = roundLYD(clampNonNegative(prod.price), 3);
    // حساب تكلفة الوحدة من الوصفة إن وجدت، وإلا من cost
    let recipeCost = 0;
    if (Array.isArray(prod.recipe) && prod.recipe.length > 0) {
      recipeCost = sumLYD(
        prod.recipe.map((r) => {
          const mat = inventoryMap.get(r.invId);
          const unitCost = mat ? roundLYD(clampNonNegative(mat.unitCost), 3) : 0;
          return mulLYD(unitCost, Number(r.qty) || 0);
        })
      );
    }
    const unitCostLYD = recipeCost > 0 ? recipeCost : roundLYD(clampNonNegative(prod.cost), 3);
    const unitContributionLYD = subLYD(sellingPriceLYD, unitCostLYD);
    const contributionMarginPct = sellingPriceLYD > 0 ? pctLYD(unitContributionLYD, sellingPriceLYD, 2) : 0;

    // مبيعات المنتج الفعلية من الفواتير
    const matchedInvoices = invoices.filter((inv) => {
      const label = String(inv.item || '').toLowerCase();
      return prod.name && label.includes(String(prod.name).toLowerCase());
    });
    const realizedRevenueLYD = sumLYD(matchedInvoices.map((i) => roundLYD(Math.max(0, subLYD(i.subtotal ?? i.amount ?? 0, i.returnedAmount ?? 0)), 3)));
    const estimatedUnitsSold = sellingPriceLYD > 0 ? roundLYD(realizedRevenueLYD / sellingPriceLYD, 2) : matchedInvoices.length;
    const totalContributionLYD = sellingPriceLYD > 0 && realizedRevenueLYD > 0
      ? roundLYD(mulLYD(realizedRevenueLYD, contributionMarginPct / 100), 3)
      : 0;

    let status = 'healthy';
    if (unitContributionLYD <= 0) status = 'loss_making';
    else if (contributionMarginPct < 25) status = 'low_margin';

    return {
      productId: prod.id,
      name: prod.name,
      sellingPriceLYD,
      unitCostLYD,
      costSource: recipeCost > 0 ? 'recipe' : 'manual_cost',
      unitContributionLYD,
      contributionMarginPct,
      invoicesCount: matchedInvoices.length,
      estimatedUnitsSold,
      realizedRevenueLYD,
      totalContributionLYD,
      status,
    };
  });

  rows.sort((a, b) => b.unitContributionLYD - a.unitContributionLYD);

  return {
    products: rows,
    lossMakingCount: rows.filter((r) => r.status === 'loss_making').length,
    lowMarginCount: rows.filter((r) => r.status === 'low_margin').length,
    topContributor: rows[0] || null,
    lowestContributor: rows.length > 0 ? rows[rows.length - 1] : null,
  };
}

/**
 * 6. اكتشاف المصروفات غير المعتادة مقارنة بفترات سابقة قابلة للمقارنة (30 يوماً حالية مقابل 30 يوماً سابقة)
 */
export function detectUnusualExpenses(state, refDate = todayISO()) {
  const opexExpenses = (state.expenses || []).filter((e) => !e.isInventoryPurchase);
  const currentStart = addDaysISO(refDate, -29);
  const prevStart = addDaysISO(refDate, -59);
  const prevEnd = addDaysISO(refDate, -30);

  const curByCat = new Map();
  const prevByCat = new Map();

  for (const e of opexExpenses) {
    const ds = String(e.date || '').slice(0, 10);
    const cat = String(e.cat || e.category || 'أخرى').trim();
    const amt = roundLYD(clampNonNegative(e.amount), 3);
    if (amt <= 0) continue;

    if (ds >= currentStart && ds <= refDate) {
      curByCat.set(cat, addLYD(curByCat.get(cat) || 0, amt));
    } else if (ds >= prevStart && ds <= prevEnd) {
      prevByCat.set(cat, addLYD(prevByCat.get(cat) || 0, amt));
    }
  }

  const anomalies = [];
  for (const [category, currentLYD] of curByCat.entries()) {
    const previousLYD = prevByCat.get(category) || 0;
    if (previousLYD <= 0) continue; // لا نقارن بدون فترة سابقة قابلة للمقارنة
    const deltaLYD = subLYD(currentLYD, previousLYD);
    const changePct = pctLYD(deltaLYD, previousLYD, 2);
    if (changePct >= 35 && deltaLYD >= 10) {
      anomalies.push({
        category,
        currentPeriodLYD: currentLYD,
        previousPeriodLYD: previousLYD,
        deltaLYD,
        changePct,
        severity: changePct >= 75 ? 'high' : 'medium',
        comparisonWindow: `${currentStart}..${refDate} مقابل ${prevStart}..${prevEnd}`,
      });
    }
  }

  anomalies.sort((a, b) => b.deltaLYD - a.deltaLYD);
  return {
    anomalies,
    hasComparableHistory: prevByCat.size > 0,
    currentWindow: { from: currentStart, to: refDate },
    previousWindow: { from: prevStart, to: prevEnd },
  };
}

/**
 * 7. محاكاة تغير أسعار المواد الخام (عملية قراءة فقط لا تعدل state)
 */
export function simulateRawMaterialPriceChange(state, { changePct = 10, materialId = null } = {}) {
  const pct = Number(changePct);
  if (!Number.isFinite(pct) || pct < -90 || pct > 500) {
    throw new Error('نسبة تغير أسعار المواد الخام يجب أن تكون بين -90% و+500%');
  }
  const factor = 1 + pct / 100;
  const inventoryMap = new Map((state.inventory || []).map((i) => [i.id, i]));
  const affectedProducts = [];

  for (const prod of state.menuItems || []) {
    const price = roundLYD(clampNonNegative(prod.price), 3);
    const recipe = Array.isArray(prod.recipe) ? prod.recipe : [];
    let currentCost = 0;
    let simulatedCost = 0;
    let usesTargetMaterial = false;

    if (recipe.length > 0) {
      for (const r of recipe) {
        const mat = inventoryMap.get(r.invId);
        const baseUnitCost = mat ? roundLYD(clampNonNegative(mat.unitCost), 3) : 0;
        const qty = Number(r.qty) || 0;
        const baseLine = mulLYD(baseUnitCost, qty);
        currentCost = addLYD(currentCost, baseLine);

        const applies = !materialId || r.invId === materialId;
        if (applies) usesTargetMaterial = true;
        const simUnitCost = applies ? roundLYD(baseUnitCost * factor, 3) : baseUnitCost;
        simulatedCost = addLYD(simulatedCost, mulLYD(simUnitCost, qty));
      }
    } else if (!materialId) {
      currentCost = roundLYD(clampNonNegative(prod.cost), 3);
      simulatedCost = roundLYD(currentCost * factor, 3);
      usesTargetMaterial = currentCost > 0;
    }

    if (materialId && !usesTargetMaterial) continue;

    const currentMarginLYD = subLYD(price, currentCost);
    const simulatedMarginLYD = subLYD(price, simulatedCost);
    const costDeltaLYD = subLYD(simulatedCost, currentCost);
    const suggestedNewPriceLYD = addLYD(price, Math.max(0, costDeltaLYD));

    affectedProducts.push({
      productId: prod.id,
      name: prod.name,
      sellingPriceLYD: price,
      currentUnitCostLYD: currentCost,
      simulatedUnitCostLYD: simulatedCost,
      costDeltaLYD,
      currentUnitMarginLYD: currentMarginLYD,
      simulatedUnitMarginLYD: simulatedMarginLYD,
      currentMarginPct: price > 0 ? pctLYD(currentMarginLYD, price, 2) : 0,
      simulatedMarginPct: price > 0 ? pctLYD(simulatedMarginLYD, price, 2) : 0,
      becomesLossMaking: simulatedMarginLYD <= 0,
      suggestedNewPriceToKeepMarginLYD: suggestedNewPriceLYD,
    });
  }

  return {
    changePct: roundLYD(pct, 2),
    materialId: materialId || 'ALL',
    affectedCount: affectedProducts.length,
    becomesLossMakingCount: affectedProducts.filter((p) => p.becomesLossMaking).length,
    products: affectedProducts,
    assumption: materialId
      ? `افتراض تغيّر تكلفة المادة المحددة بنسبة ${pct}% مع ثبات أسعار البيع والكميات.`
      : `افتراض تغيّر تكلفة جميع المواد الخام بنسبة ${pct}% مع ثبات أسعار البيع والكميات.`,
  };
}

/**
 * المحرك الشامل للذكاء المالي (10 وظائف متكاملة بدقة 3 خانات عشرية)
 */
export function buildFinancialIntelligence(state, { refDate = todayISO(), rawMaterialShockPct = 15 } = {}) {
  const tenantId = state.tenantId || null;
  const fin = computeFinancialSummary(state);
  const treasury = computeAccountBalances(state);
  const suppliers = getSuppliersSummary(state);
  const sufficiency = assessDataSufficiency(state);

  // النقد الفعلي الحقيقي (بدون تضمين المبيعات الآجلة أو تكرار الحركات أو تحويلات الخزائن)
  const hasLedger = (state.ledger || []).length > 0;
  const liquidCashLYD = hasLedger ? roundLYD(treasury.totalLiquidLYD, 3) : roundLYD(fin.availableCash, 3);
  const courierCodClearingLYD = hasLedger ? roundLYD(treasury.pendingCourierCodLYD, 3) : 0;
  const totalCashIncludingClearingLYD = addLYD(liquidCashLYD, courierCodClearingLYD);

  // 2 & 3. جداول التحصيلات والالتزامات
  const receivablesSchedule = buildReceivablesSchedule(state, refDate);
  const obligationsSchedule = buildObligationsSchedule(state, refDate);

  // 4. هامش المساهمة لكل منتج
  const productMargins = buildProductContributionAnalysis(state);

  // 5. مقارنة الربح المحاسبي بالنقد المتاح
  const openAdvancesTotal = sumLYD((state.employees || []).map((e) => getEmployeeOpenAdvance(state, e.id)));
  const profitVsCash = {
    profitIsNotCash: true,
    accountingNetProfitLYD: roundLYD(fin.netProfit, 3),
    liquidCashLYD,
    courierCodClearingLYD,
    availableCashLYD: totalCashIncludingClearingLYD,
    gapLYD: subLYD(totalCashIncludingClearingLYD, fin.netProfit),
    reconciliationDrivers: {
      uncollectedReceivablesLYD: roundLYD(fin.receivables, 3),
      inventoryPurchasesCashOutLYD: roundLYD(fin.inventoryPurchases, 3),
      supplierPayablesRemainingLYD: roundLYD(suppliers.totalPayablesLYD, 3),
      openEmployeeAdvancesLYD: openAdvancesTotal,
      courierCodClearingLYD,
    },
    explanation:
      totalCashIncludingClearingLYD < fin.netProfit
        ? 'النقد المتاح أقل من الربح المحاسبي بسبب المبيعات الآجلة غير المحصّلة أو مشتريات المخزون أو السُلف.'
        : 'النقد المتاح يساوي أو يفوق الربح المحاسبي نتيجة التحصيل الفوري أو وجود التزامات مؤجلة السداد.',
  };

  // 6. المصروفات غير المعتادة
  const unusualExpenses = detectUnusualExpenses(state, refDate);

  // 7. محاكاة تغير أسعار المواد الخام
  const rawMaterialSimulation = simulateRawMaterialPriceChange(state, { changePct: rawMaterialShockPct });

  // حساب متوسط المصاريف التشغيلية اليومي الحقيقي لآخر 30 يوماً (لا يشمل شراء المخزون)
  const opex30Start = addDaysISO(refDate, -29);
  const opexLast30LYD = sumLYD(
    (state.expenses || [])
      .filter((e) => !e.isInventoryPurchase && String(e.date || '').slice(0, 10) >= opex30Start && String(e.date || '').slice(0, 10) <= refDate)
      .map((e) => e.amount)
  );
  const avgDailyOpexLYD = divLYD(opexLast30LYD, 30);

  // 1 & 10. توقع السيولة لمدة 7 و30 و60 و90 يوماً + 3 سيناريوهات (متحفظ، واقعي، متفائل)
  let liquidityForecast = {
    available: false,
    reason: sufficiency.reason,
    actualOpeningCashLYD: liquidCashLYD,
    horizons: [],
    scenarios: null,
  };

  if (sufficiency.sufficient) {
    const projectScenario = ({ id, name, collectionFactor, obligationFactor, opexFactor, assumptions }) => {
      const horizons = HORIZONS.map((days) => {
        const expectedInflowsLYD = sumLYD(
          receivablesSchedule.items
            .filter((r) => r.daysUntilDue <= days)
            .map((r) => {
              const adjProb = Math.min(1, Math.max(0, r.collectionProbability * collectionFactor));
              return mulLYD(r.actualRemainingLYD, adjProb);
            })
        );
        const scheduledObligationsLYD = sumLYD(
          obligationsSchedule.items
            .filter((o) => o.daysUntilDue <= days)
            .map((o) => mulLYD(o.amountLYD, obligationFactor))
        );
        const recurringOpexEstimateLYD = mulLYD(mulLYD(avgDailyOpexLYD, days), opexFactor);
        const projectedOutflowsLYD = addLYD(scheduledObligationsLYD, recurringOpexEstimateLYD);
        const projectedNetChangeLYD = subLYD(expectedInflowsLYD, projectedOutflowsLYD);
        const projectedEndingCashLYD = addLYD(liquidCashLYD, projectedNetChangeLYD);

        return {
          days,
          asOfDate: addDaysISO(refDate, days),
          actualOpeningCashLYD: liquidCashLYD,
          expectedInflowsLYD,
          scheduledObligationsLYD,
          recurringOpexEstimateLYD,
          projectedOutflowsLYD,
          projectedNetChangeLYD,
          projectedEndingCashLYD,
          liquidityStatus: projectedEndingCashLYD < 0 ? 'deficit' : projectedEndingCashLYD < mulLYD(avgDailyOpexLYD, 15) ? 'tight' : 'healthy',
        };
      });

      return { id, name, assumptions, horizons };
    };

    const conservative = projectScenario({
      id: 'conservative',
      name: 'متحفظ',
      collectionFactor: 0.75,
      obligationFactor: 1.10,
      opexFactor: 1.10,
      assumptions: [
        'تحصيل 75% فقط من احتمالية التحصيل المتوقعة للذمم والطلبيات.',
        'زيادة احتياطية 10% على الالتزامات والمصاريف التشغيلية المتكررة.',
        'لا يفترض مبيعات جديدة غير مسجلة.',
      ],
    });
    const realistic = projectScenario({
      id: 'realistic',
      name: 'واقعي',
      collectionFactor: 1.0,
      obligationFactor: 1.0,
      opexFactor: 1.0,
      assumptions: [
        'تحصيل الذمم والطلبيات حسب احتمالية التقادم الفعلية وتواريخ الاستحقاق.',
        'سداد الالتزامات والموردين والرواتب المسجلة في مواعيدها.',
        'استمرار المصاريف التشغيلية اليومية بمعدل آخر 30 يوماً (دون عدّ شراء المخزون مصروفاً متكرراً).',
      ],
    });
    const optimistic = projectScenario({
      id: 'optimistic',
      name: 'متفائل',
      collectionFactor: 1.15,
      obligationFactor: 0.95,
      opexFactor: 0.90,
      assumptions: [
        'تحسن التحصيل بنسبة 15% (بسقف 100% لكل فاتورة).',
        'خفض المصاريف التشغيلية المتكررة بنسبة 10% وجدولة 5% من الالتزامات.',
        'القيم المتوقعة تبقى منفصلة عن الرصيد النقدي الفعلي الحالي.',
      ],
    });

    liquidityForecast = {
      available: true,
      reason: null,
      actualOpeningCashLYD: liquidCashLYD,
      courierCodClearingLYD,
      horizons: realistic.horizons,
      scenarios: { conservative, realistic, optimistic },
    };
  }

  // 8. تحليل قدرة المشروع على تحمل المصاريف القادمة (30 يوماً)
  const upcoming30dObligationsLYD = obligationsSchedule.obligations30dLYD;
  const upcoming30dTotalOutflowLYD = addLYD(upcoming30dObligationsLYD, opexLast30LYD);
  const expected30dInflowsLYD = sumLYD(
    receivablesSchedule.items.filter((r) => r.daysUntilDue <= 30).map((r) => r.expectedAmountLYD)
  );
  const availableResources30dLYD = addLYD(liquidCashLYD, expected30dInflowsLYD);
  const coverageRatio30d = upcoming30dTotalOutflowLYD > 0
    ? roundLYD(availableResources30dLYD / upcoming30dTotalOutflowLYD, 2)
    : (liquidCashLYD >= 0 ? 1 : 0);
  const shortfall30dLYD = roundLYD(Math.max(0, subLYD(upcoming30dTotalOutflowLYD, availableResources30dLYD)), 3);
  const runwayDays = avgDailyOpexLYD > 0 ? Math.max(0, Math.floor(liquidCashLYD / avgDailyOpexLYD)) : null;

  const expenseCoverage = {
    actualLiquidCashLYD: liquidCashLYD,
    upcoming30dObligationsLYD,
    estimated30dOpexLYD: opexLast30LYD,
    upcoming30dTotalOutflowLYD,
    expected30dInflowsLYD,
    coverageRatio30d,
    canCoverUpcoming30d: shortfall30dLYD <= 0,
    shortfall30dLYD,
    runwayDays,
  };

  // 9. إظهار مخاطر السحب الشخصي من أموال المشروع
  const safetyReserve15dLYD = mulLYD(avgDailyOpexLYD, 15);
  const reservedForObligationsAndSafetyLYD = addLYD(upcoming30dObligationsLYD, safetyReserve15dLYD);
  const safeOwnerDrawLYD = roundLYD(Math.max(0, subLYD(liquidCashLYD, reservedForObligationsAndSafetyLYD)), 3);
  const personalDrawRisk = {
    actualLiquidCashLYD: liquidCashLYD,
    upcoming30dObligationsLYD,
    safetyReserve15dLYD,
    safeOwnerDrawLYD,
    riskLevel: liquidCashLYD <= 0 || safeOwnerDrawLYD <= 0 ? 'high_risk' : safeOwnerDrawLYD < safetyReserve15dLYD ? 'caution' : 'safe',
    assumptions: [
      'يُحتسب السحب الآمن من النقد السائل الفعلي فقط (لا يشمل الذمم الآجلة ولا عهدة المناديب قبل التسوية).',
      'يُخصم كامل التزامات الـ 30 يوماً القادمة + احتياطي أمان يعادل 15 يوماً من المصاريف التشغيلية.',
    ],
    warning:
      safeOwnerDrawLYD <= 0
        ? 'خطر مرتفع: أي سحب شخصي حالياً قد يعجز المشروع عن سداد التزاماته القادمة أو مصاريفه التشغيلية.'
        : `الحد الأقصى الآمن للسحب الشخصي حالياً هو ${safeOwnerDrawLYD.toFixed(3)} د.ل دون الإضرار بالتزامات الـ 30 يوماً القادمة.`,
  };

  return {
    tenantId,
    asOfDate: refDate,
    currency: 'LYD',
    precisionDecimals: 3,
    dataSufficiency: sufficiency,
    actualSummary: {
      netRevenueLYD: roundLYD(fin.netRevenue, 3),
      cogsLYD: roundLYD(fin.cogs, 3),
      grossProfitLYD: roundLYD(fin.grossProfit, 3),
      operatingExpensesLYD: roundLYD(fin.operatingExpenses, 3),
      inventoryPurchasesLYD: roundLYD(fin.inventoryPurchases, 3),
      netProfitLYD: roundLYD(fin.netProfit, 3),
      liquidCashLYD,
      courierCodClearingLYD,
      availableCashLYD: totalCashIncludingClearingLYD,
      receivablesLYD: roundLYD(fin.receivables, 3),
      liabilitiesLYD: roundLYD(fin.liabilities, 3),
      supplierPayablesLYD: roundLYD(suppliers.totalPayablesLYD, 3),
      accountBalances: treasury.balances,
    },
    liquidityForecast,
    receivablesSchedule,
    obligationsSchedule,
    productMargins,
    profitVsCash,
    unusualExpenses,
    rawMaterialSimulation,
    expenseCoverage,
    personalDrawRisk,
  };
}
