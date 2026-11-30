/**
 * محرك الموردين وفواتير الشراء (نقدي / آجل / جزئي / دفع مختلط على أكثر من قناة) (STEP 47B)
 */

import { roundLYD, addLYD, subLYD, sumLYD, clampNonNegative, generateUUID, todayISO, roundFX, convertFXToLYD, getBaseCurrency, roundBase, convertFXToBase } from './money.js';
import { addLedgerEntry, appendAudit } from './finance.js';
import { normalizePaymentAccount, PAYMENT_ACCOUNTS, resolveChannelMeta } from './treasury.js';
import { recordStockMovement } from './inventory.js';
import { postBalancedJournalBatch, resolveAccountForOperation } from './coa.js';
import { allocateLandedCostProRata } from './wac.js';
import { ensureDefaultBranchAndWarehouse, applyWarehouseStockDelta, getWarehouseBalance } from './warehouses.js';

function createProcError(code, message, statusCode = 400) {
  const err = new Error(message || code);
  err.code = code;
  err.statusCode = statusCode;
  return err;
}

function normalizeSplits(paymentSplits, paidAmount, payMethod, state = null) {
  if (Array.isArray(paymentSplits) && paymentSplits.length > 0) {
    const clean = paymentSplits
      .map((s) => ({
        accountId: normalizePaymentAccount(s.method || s.accountId || 'cash', state),
        amount: roundLYD(clampNonNegative(s.amount), 3),
      }))
      .filter((s) => s.amount > 0);
    return clean;
  }
  const amt = roundLYD(clampNonNegative(paidAmount), 3);
  if (amt <= 0) return [];
  return [{ accountId: normalizePaymentAccount(payMethod || 'cash', state), amount: amt }];
}

export function upsertSupplier(state, { id = null, name, phone = '', city = '', category = 'عام', notes = '', leadTimeDays = 3 } = {}) {
  const cleanName = String(name || '').trim().slice(0, 120);
  if (!cleanName) throw new Error('اسم المورد مطلوب');
  state.suppliers = state.suppliers || [];
  if (id) {
    const idx = state.suppliers.findIndex((s) => s.id === id);
    if (idx !== -1) {
      state.suppliers[idx] = {
        ...state.suppliers[idx],
        name: cleanName,
        phone: String(phone || '').trim().slice(0, 40),
        city: String(city || '').trim().slice(0, 60),
        category: String(category || 'عام').trim().slice(0, 60),
        notes: String(notes || '').trim().slice(0, 200),
        leadTimeDays: Math.max(0, Math.min(180, Math.round(Number(leadTimeDays ?? state.suppliers[idx].leadTimeDays ?? 3) || 0))),
      };
      return state.suppliers[idx];
    }
  }
  const supplier = {
    id: generateUUID(),
    name: cleanName,
    phone: String(phone || '').trim().slice(0, 40),
    city: String(city || '').trim().slice(0, 60),
    category: String(category || 'عام').trim().slice(0, 60),
    notes: String(notes || '').trim().slice(0, 200),
    leadTimeDays: Math.max(0, Math.min(180, Math.round(Number(leadTimeDays ?? 3) || 0))),
    createdAt: new Date().toISOString(),
  };
  state.suppliers.unshift(supplier);
  appendAudit(state, { action: 'SUPPLIER_ADDED', entityType: 'supplier', entityId: supplier.id, details: cleanName });
  return supplier;
}

export function recordPurchaseInvoice(state, {
  supplierId = null,
  supplierName = '',
  invoiceNo = '',
  items = [],
  totalAmount = 0,
  paidAmount = 0,
  payMethod = 'cash',
  paymentSplits = null,
  date = todayISO(),
  note = '',
  idempotencyKey = null,
  extraExpensesLYD = 0,
  extraExpensesPayMethod = 'cash',
  warehouseId = null,
  fxCurrency = null,
  fxTotalAmount = 0,
  fxRate = 0,
  fxPaidAmount = 0,
} = {}) {
  state.suppliers = state.suppliers || [];
  state.purchaseInvoices = state.purchaseInvoices || [];
  state.inventoryMovements = state.inventoryMovements || [];

  const cleanIdem = idempotencyKey ? String(idempotencyKey).trim() : null;
  if (cleanIdem && state.purchaseInvoices.some((p) => p.idempotencyKey === cleanIdem)) {
    const dupErr = new Error('DUPLICATE_IDEMPOTENCY_KEY: فاتورة الشراء مسجلة مسبقاً بنفس مفتاح منع التكرار');
    dupErr.code = 'DUPLICATE_IDEMPOTENCY_KEY';
    dupErr.statusCode = 409;
    throw dupErr;
  }

  // تحقق استباقي لجميع بنود الفاتورة قبل أي تعديل على الحالة (All-or-Nothing Rollback)
  const rawItems = Array.isArray(items) ? items : [];
  for (let idx = 0; idx < rawItems.length; idx += 1) {
    const it = rawItems[idx];
    if (!it || typeof it !== 'object') continue;
    const targetInvId = it.invId || it.inventoryItemId || null;
    if (targetInvId) {
      const q = Number(it.qty);
      const c = it.unitCost !== undefined && it.unitCost !== null ? Number(it.unitCost) : 0;
      if (!Number.isFinite(q) || q <= 0 || !Number.isFinite(c) || c < 0) {
        const valErr = new Error(`INVALID_QTY_OR_COST: كمية أو تكلفة غير صالحة في السطر ${idx + 1}`);
        valErr.code = 'INVALID_QTY_OR_COST';
        valErr.statusCode = 422;
        throw valErr;
      }
      const lineIdem = it.idempotencyKey || (cleanIdem ? `${cleanIdem}:line:${idx}` : null);
      if (lineIdem && state.inventoryMovements.some((m) => m.idempotencyKey === lineIdem)) {
        const dupErr = new Error('DUPLICATE_IDEMPOTENCY_KEY: حركة شراء مكررة بنفس مفتاح منع التكرار');
        dupErr.code = 'DUPLICATE_IDEMPOTENCY_KEY';
        dupErr.statusCode = 409;
        throw dupErr;
      }
    }
  }

  let resolvedSup = supplierId ? state.suppliers.find((s) => s.id === supplierId) : null;
  const cleanSupName = resolvedSup ? resolvedSup.name : String(supplierName || '').trim().slice(0, 120);
  if (!cleanSupName) throw new Error('يرجى تحديد المورد أو إدخال اسمه');
  if (!resolvedSup) {
    resolvedSup = state.suppliers.find((s) => s.name === cleanSupName) || upsertSupplier(state, { name: cleanSupName });
  }

  const baseCur = getBaseCurrency(state);
  const normFxCurrency = String(fxCurrency || baseCur).trim().toUpperCase();
  const isFxInvoice = normFxCurrency !== baseCur && Number(fxTotalAmount) > 0 && Number(fxRate) > 0;
  const cleanFxRate = isFxInvoice ? roundLYD(Number(fxRate), 4) : 1;
  const cleanFxTotal = isFxInvoice ? roundFX(Number(fxTotalAmount), normFxCurrency, state) : 0;
  const total = isFxInvoice
    ? convertFXToBase(cleanFxTotal, cleanFxRate, state)
    : roundBase(clampNonNegative(totalAmount), state);
  if (total <= 0) throw new Error('إجمالي فاتورة الشراء يجب أن يكون أكبر من صفر');

  const effectivePaidInput = isFxInvoice && Number(fxPaidAmount) > 0 && (!Array.isArray(paymentSplits) || !paymentSplits.length) && !(Number(paidAmount) > 0)
    ? convertFXToBase(roundFX(Number(fxPaidAmount), normFxCurrency, state), cleanFxRate, state)
    : paidAmount;
  const splits = normalizeSplits(paymentSplits, effectivePaidInput, payMethod, state);
  const totalPaid = sumLYD(splits.map((s) => s.amount));
  if (totalPaid > total) {
    throw new Error(`المبلغ المدفوع (${totalPaid.toFixed(3)} د.ل) يتجاوز إجمالي الفاتورة (${total.toFixed(3)} د.ل)`);
  }
  const remaining = roundLYD(Math.max(0, subLYD(total, totalPaid)), 3);
  const status = remaining <= 0 ? 'paid' : totalPaid > 0 ? 'partial' : 'credit';

  const cleanFxPaid = isFxInvoice
    ? (Number(fxPaidAmount) > 0 ? roundFX(Number(fxPaidAmount), normFxCurrency) : roundFX(totalPaid / cleanFxRate, normFxCurrency))
    : 0;
  const cleanFxRemaining = isFxInvoice ? roundFX(Math.max(0, cleanFxTotal - cleanFxPaid), normFxCurrency) : 0;

  const invNo = String(invoiceNo || '').trim() || `PUR-${100 + state.purchaseInvoices.length + 1}`;
  const invoice = {
    id: generateUUID(),
    invoiceNo: invNo,
    supplierId: resolvedSup.id,
    supplierName: resolvedSup.name,
    items: Array.isArray(items) ? items : [],
    totalAmount: total,
    paidAmount: totalPaid,
    remainingAmount: remaining,
    status,
    paymentSplits: splits,
    date,
    idempotencyKey: cleanIdem,
    note: String(note || '').trim().slice(0, 200),
    ...(isFxInvoice ? {
      baseCurrency: baseCur,
      fxCurrency: normFxCurrency,
      fxRate: cleanFxRate,
      fxTotalAmount: cleanFxTotal,
      fxPaidAmount: cleanFxPaid,
      fxRemainingAmount: cleanFxRemaining,
      fxVarianceTotalLYD: 0,
    } : {}),
    createdAt: new Date().toISOString(),
  };
  state.purchaseInvoices.unshift(invoice);

  // زيادة المخزون عبر recordStockMovement(type='purchase_in') فقط (صفر تعديل صامت — STEP 81A)
  const recordedMovements = [];
  for (let idx = 0; idx < invoice.items.length; idx += 1) {
    const it = invoice.items[idx];
    const targetInvId = it?.invId || it?.inventoryItemId || null;
    if (it && targetInvId && Number(it.qty) > 0) {
      const invItem = (state.inventory || []).find((x) => x.id === targetInvId);
      if (invItem) {
        const lineIdem = it.idempotencyKey || (cleanIdem ? `${cleanIdem}:line:${idx}` : `pur:${invoice.id}:${idx}`);
        const movRes = recordStockMovement(state, {
          inventoryItemId: targetInvId,
          type: 'purchase_in',
          qtyDelta: roundLYD(Number(it.qty), 4),
          unitCost: Number(it.unitCost) > 0 ? roundLYD(Number(it.unitCost), 3) : invItem.unitCost,
          referenceType: 'purchase_invoice',
          referenceId: invoice.id,
          idempotencyKey: lineIdem,
          note: `استلام فاتورة شراء ${invNo} — ${resolvedSup.name}`,
          strictStockPolicy: false,
        });
        if (movRes?.movement) {
          recordedMovements.push({ ...movRes.movement, movement_type: 'purchase_in' });
        }
        const whMeta = ensureDefaultBranchAndWarehouse(state);
        const targetWhId = warehouseId || whMeta.defaultWarehouse.id;
        invoice.warehouseId = targetWhId;
        applyWarehouseStockDelta(state, {
          warehouseId: targetWhId,
          inventoryItemId: targetInvId,
          qtyDelta: roundLYD(Number(it.qty), 4),
          unitCostLYD: Number(it.unitCost) > 0 ? roundLYD(Number(it.unitCost), 3) : invItem.unitCost,
        });
      }
    }
  }
  invoice.movements = recordedMovements;

  // قيد الصرف لكل قناة دفع مستخدمة (يدعم الدفع المختلط)
  for (const sp of splits) {
    addLedgerEntry(state, {
      entryType: 'purchase',
      category: 'مشتريات وموردون',
      title: `فاتورة شراء ${invNo} — ${resolvedSup.name} (${PAYMENT_ACCOUNTS[sp.accountId]?.name || sp.accountId})`,
      amount: sp.amount,
      direction: 'out',
      referenceType: 'purchase_invoice',
      referenceId: invoice.id,
      method: sp.accountId,
      accountId: sp.accountId,
      date,
    });
  }

  const extraExp = roundLYD(clampNonNegative(extraExpensesLYD), 3);
  if (extraExp > 0) {
    invoice.extraExpensesLYD = extraExp;
    const stockLines = invoice.items.filter((it) => it && (it.invId || it.inventoryItemId) && Number(it.qty) > 0 && Number(it.unitCost) > 0);
    if (stockLines.length > 0) {
      const landed = allocateLandedCostProRata(
        stockLines.map((it) => ({ invId: it.invId || it.inventoryItemId, qty: Number(it.qty), unitPriceLYD: Number(it.unitCost) })),
        extraExp
      );
      invoice.landedAllocation = landed;
      for (const ll of landed.lines) {
        const invItem = (state.inventory || []).find((x) => x.id === ll.invId);
        if (invItem) invItem.unitCost = roundLYD(ll.landedUnitCostLYD, 3);
      }
    }
  }

  const grandPurchaseDebit = roundLYD(addLYD(total, extraExp), 3);
  if (grandPurchaseDebit > 0) {
    const purLines = [
      { accountCode: '1200', debitLYD: grandPurchaseDebit, title: `مشتريات مخزون ${invNo} — ${resolvedSup.name}` },
    ];
    for (const sp of splits) {
      if (sp.amount > 0) {
        purLines.push({
          accountCode: resolveAccountForOperation(state, sp.accountId, '1110'),
          creditLYD: sp.amount,
          title: `سداد مشتريات ${invNo} (${sp.accountId})`,
        });
      }
    }
    if (remaining > 0) {
      purLines.push({ accountCode: '2110', creditLYD: remaining, title: `ذمة مورد ${resolvedSup.name} (${invNo})` });
    }
    if (extraExp > 0) {
      purLines.push({
        accountCode: resolveAccountForOperation(state, extraExpensesPayMethod || 'cash', '1110'),
        creditLYD: extraExp,
        title: `مصاريف شراء موزّعة (نقل/تحميل/عمولة) ${invNo}`,
      });
    }
    const jb = postBalancedJournalBatch(state, {
      entryDate: date,
      sourceType: 'purchase',
      sourceId: invoice.id,
      description: `فاتورة شراء ${invNo} — ${resolvedSup.name}`,
      idempotencyKey: `jb:pur:${invoice.id}`,
      lines: purLines,
    });
    invoice.journalBatchId = jb.batch.id;
  }

  appendAudit(state, {
    action: 'PURCHASE_INVOICE_RECORDED',
    entityType: 'purchase_invoice',
    entityId: invoice.id,
    details: `${invNo} (${resolvedSup.name}): إجمالي ${total.toFixed(3)} · مدفوع ${totalPaid.toFixed(3)} · متبقي ${remaining.toFixed(3)} د.ل`,
  });
  return invoice;
}

export function paySupplierBalance(state, {
  purchaseId,
  amount = 0,
  payMethod = 'cash',
  paymentSplits = null,
  date = todayISO(),
  note = '',
  fxPayAmount = 0,
  settlementFxRate = 0,
} = {}) {
  const inv = (state.purchaseInvoices || []).find((x) => x.id === purchaseId);
  if (!inv) throw new Error('فاتورة الشراء غير موجودة');
  const rem = roundLYD(Math.max(0, Number(inv.remainingAmount) || 0), 3);
  if (rem <= 0) throw new Error('فاتورة الشراء مسددة بالكامل بالفعل');

  const baseCur = getBaseCurrency(state);
  const invBaseCur = inv.baseCurrency || baseCur;
  const isFxSettlement = Boolean(inv.fxCurrency && inv.fxCurrency !== invBaseCur && Number(inv.fxRate) > 0 && Number(settlementFxRate) > 0);
  const payId = generateUUID();

  let bookLYD = 0;
  let actualLYD = 0;
  let fxVarianceLYD = 0;
  let splits = [];
  let fxMeta = null;

  if (isFxSettlement) {
    const cur = inv.fxCurrency;
    const fxRem = roundFX(Number(inv.fxRemainingAmount || 0), cur);
    const fxPay = Number(fxPayAmount) > 0 ? roundFX(Number(fxPayAmount), cur) : fxRem;
    if (fxPay <= 0) throw new Error('أدخل مبلغ السداد بالعملة الأجنبية');
    if (fxPay > roundFX(fxRem + 0.001, cur)) {
      throw new Error(`مبلغ السداد (${fxPay} ${cur}) يتجاوز المتبقي للمورد (${fxRem} ${cur})`);
    }
    const cleanSettleRate = roundLYD(Number(settlementFxRate), 3);
    const isFullFx = Math.abs(fxPay - fxRem) < 0.001;
    bookLYD = isFullFx ? rem : Math.min(rem, convertFXToBase(fxPay, inv.fxRate, state));
    actualLYD = convertFXToBase(fxPay, cleanSettleRate, state);
    // في ذمم الموردين (2110): دفع دنانير أكثر = خسارة فرق عملة (موجب -> 5250)، دفع دنانير أقل = ربح فرق عملة (سالب -> 4220)
    fxVarianceLYD = roundLYD(subLYD(actualLYD, bookLYD), 3);
    splits = Array.isArray(paymentSplits) && paymentSplits.length > 0
      ? normalizeSplits(paymentSplits, 0, payMethod, state)
      : [{ accountId: normalizePaymentAccount(payMethod || 'cash', state), amount: actualLYD }];
    const splitSum = sumLYD(splits.map((s) => s.amount));
    if (Math.abs(splitSum - actualLYD) > 0.001) {
      splits = [{ accountId: splits[0]?.accountId || normalizePaymentAccount(payMethod || 'cash', state), amount: actualLYD }];
    }
    inv.fxPaidAmount = roundFX((inv.fxPaidAmount || 0) + fxPay, cur);
    inv.fxRemainingAmount = roundFX(Math.max(0, (inv.fxTotalAmount || 0) - inv.fxPaidAmount), cur);
    inv.fxVarianceTotalLYD = roundLYD((inv.fxVarianceTotalLYD || 0) + fxVarianceLYD, 3);
    fxMeta = {
      fxCurrency: cur,
      fxPayAmount: fxPay,
      bookingFxRate: inv.fxRate,
      settlementFxRate: cleanSettleRate,
      bookLYD,
      actualLYD,
      fxVarianceLYD,
    };
  } else {
    splits = normalizeSplits(paymentSplits, amount, payMethod, state);
    const payTotal = sumLYD(splits.map((s) => s.amount));
    if (payTotal <= 0) throw new Error('أدخل مبلغ السداد');
    if (payTotal > rem) throw new Error(`مبلغ السداد (${payTotal.toFixed(3)} د.ل) يتجاوز المتبقي للمورد (${rem.toFixed(3)} د.ل)`);
    bookLYD = payTotal;
    actualLYD = payTotal;
  }

  inv.paidAmount = addLYD(inv.paidAmount || 0, bookLYD);
  const netInvoiceTotal = roundLYD(Math.max(0, subLYD(inv.totalAmount, inv.returnedAmount || 0)), 3);
  inv.remainingAmount = roundLYD(Math.max(0, subLYD(netInvoiceTotal, inv.paidAmount)), 3);
  inv.status = inv.remainingAmount <= 0 ? 'paid' : 'partial';
  inv.paymentSplits = [...(inv.paymentSplits || []), ...splits];
  state.supplierPayments = state.supplierPayments || [];
  state.supplierPayments.unshift({
    id: payId,
    supplierId: inv.supplierId,
    supplierName: inv.supplierName,
    purchaseInvoiceId: inv.id,
    invoiceNo: inv.invoiceNo,
    amountLYD: bookLYD,
    actualPaidLYD: actualLYD,
    fxVarianceLYD,
    ...(fxMeta || {}),
    splits,
    date,
    note: String(note || '').trim().slice(0, 160),
    createdAt: new Date().toISOString(),
  });

  const payJournalLines = [
    { accountCode: '2110', debitLYD: bookLYD, title: `سداد ذمة مورد ${inv.supplierName} (${inv.invoiceNo})` },
  ];
  if (fxVarianceLYD > 0) {
    payJournalLines.push({
      accountCode: resolveAccountForOperation(state, 'fx_loss', '5250'),
      debitLYD: fxVarianceLYD,
      title: `خسارة فروق عملة سداد ${inv.invoiceNo} (${inv.fxCurrency})`,
    });
  } else if (fxVarianceLYD < 0) {
    payJournalLines.push({
      accountCode: resolveAccountForOperation(state, 'fx_gain', '4220'),
      creditLYD: roundLYD(Math.abs(fxVarianceLYD), 3),
      title: `ربح فروق عملة سداد ${inv.invoiceNo} (${inv.fxCurrency})`,
    });
  }
  for (const sp of splits) {
    addLedgerEntry(state, {
      entryType: 'supplier_payment',
      category: 'سداد موردين',
      title: `سداد فاتورة ${inv.invoiceNo} — ${inv.supplierName} (${resolveChannelMeta(state, sp.accountId).name})`,
      amount: sp.amount,
      direction: 'out',
      referenceType: 'purchase_invoice',
      referenceId: inv.id,
      method: sp.accountId,
      accountId: sp.accountId,
      date,
    });
    payJournalLines.push({
      accountCode: resolveAccountForOperation(state, sp.accountId, '1110'),
      creditLYD: sp.amount,
      title: `صرف سداد مورد ${inv.supplierName} (${sp.accountId})`,
    });
  }
  postBalancedJournalBatch(state, {
    entryDate: date,
    sourceType: 'payment',
    sourceId: payId,
    description: `سداد فاتورة شراء ${inv.invoiceNo} — ${inv.supplierName}`,
    idempotencyKey: `jb:spay:${payId}`,
    lines: payJournalLines,
  });

  appendAudit(state, {
    action: 'SUPPLIER_PAID',
    entityType: 'purchase_invoice',
    entityId: inv.id,
    details: `سداد ${actualLYD.toFixed(3)} د.ل للمورد ${inv.supplierName}${fxVarianceLYD !== 0 ? ` (فرق عملة: ${fxVarianceLYD.toFixed(3)} د.ل)` : ''}${note ? ` (${note})` : ''}`,
  });
  return { ...inv, lastPayment: fxMeta || { amountLYD: bookLYD, actualLYD, fxVarianceLYD: 0 } };
}

export function getSuppliersSummary(state) {
  const suppliers = state.suppliers || [];
  const invoices = state.purchaseInvoices || [];
  const rows = suppliers.map((s) => {
    const myInvs = invoices.filter((i) => i.supplierId === s.id);
    const totalPurchasesLYD = sumLYD(myInvs.map((i) => i.totalAmount || 0));
    const totalPaidLYD = sumLYD(myInvs.map((i) => i.paidAmount || 0));
    const totalPayableLYD = sumLYD(myInvs.map((i) => i.remainingAmount || 0));
    return { ...s, invoiceCount: myInvs.length, totalPurchasesLYD, totalPaidLYD, totalPayableLYD };
  });
  return {
    suppliers: rows,
    purchaseInvoices: invoices,
    totalPayablesLYD: sumLYD(rows.map((r) => r.totalPayableLYD)),
    totalPurchasesLYD: sumLYD(rows.map((r) => r.totalPurchasesLYD)),
  };
}

/**
 * تحليل أداء الموردين ومقارنة تكلفة المواد بين فترات الشراء (STEP 55 — PHASE OPERATIONS)
 */
export function analyzeSuppliersAndPriceTrends(state) {
  const suppliers = state.suppliers || [];
  const purchaseInvoices = state.purchaseInvoices || [];
  const legacyPurchases = state.purchases || [];
  const inventoryMap = new Map((state.inventory || []).map((i) => [i.id, i]));

  // تجميع سجل أسعار الشراء لكل مادة حسب التاريخ
  const priceHistoryByItem = new Map();
  const pushRecord = ({ itemId, itemName, unitCost, qty, supplierName, date }) => {
    const cost = roundLYD(clampNonNegative(unitCost), 3);
    if (!itemId || cost <= 0) return;
    if (!priceHistoryByItem.has(itemId)) priceHistoryByItem.set(itemId, []);
    priceHistoryByItem.get(itemId).push({
      itemId,
      itemName: itemName || inventoryMap.get(itemId)?.name || itemId,
      unitCost: cost,
      qty: roundLYD(clampNonNegative(qty), 4),
      supplierName: String(supplierName || 'مورد عام').trim(),
      date: String(date || todayISO()).slice(0, 10),
    });
  };

  for (const pi of purchaseInvoices) {
    for (const it of pi.items || []) {
      const invId = it.invId || it.inventoryItemId;
      pushRecord({
        itemId: invId,
        itemName: it.name || inventoryMap.get(invId)?.name,
        unitCost: it.unitCost,
        qty: it.qty,
        supplierName: pi.supplierName,
        date: pi.date,
      });
    }
  }
  for (const po of legacyPurchases) {
    pushRecord({
      itemId: po.inventoryItemId,
      itemName: po.itemName,
      unitCost: po.unitCost,
      qty: po.qty,
      supplierName: po.supplierName,
      date: po.date,
    });
  }

  const priceTrends = [];
  for (const [itemId, records] of priceHistoryByItem.entries()) {
    records.sort((a, b) => a.date.localeCompare(b.date));
    const first = records[0];
    const latest = records[records.length - 1];
    const deltaLYD = subLYD(latest.unitCost, first.unitCost);
    const changePct = first.unitCost > 0 ? roundLYD((deltaLYD / first.unitCost) * 100, 2) : 0;

    // أرخص مورد للمادة بناءً على آخر سعر لكل مورد
    const bySup = new Map();
    for (const r of records) {
      bySup.set(r.supplierName, r.unitCost);
    }
    const supplierQuotes = [...bySup.entries()]
      .map(([supplierName, latestUnitCostLYD]) => ({ supplierName, latestUnitCostLYD }))
      .sort((a, b) => a.latestUnitCostLYD - b.latestUnitCostLYD);

    priceTrends.push({
      inventoryItemId: itemId,
      itemName: latest.itemName,
      recordsCount: records.length,
      firstDate: first.date,
      firstUnitCostLYD: first.unitCost,
      latestDate: latest.date,
      latestUnitCostLYD: latest.unitCost,
      deltaLYD,
      changePct,
      cheapestSupplier: supplierQuotes[0] || null,
      supplierQuotes,
    });
  }

  const supplierPerformance = suppliers.map((s) => {
    const invs = purchaseInvoices.filter((i) => i.supplierId === s.id || i.supplierName === s.name);
    const totalPurchasedLYD = sumLYD(invs.map((i) => i.totalAmount || 0));
    const totalPayableLYD = sumLYD(invs.map((i) => i.remainingAmount || 0));
    return {
      supplierId: s.id,
      name: s.name,
      category: s.category || 'عام',
      leadTimeDays: Number.isFinite(Number(s.leadTimeDays)) ? Number(s.leadTimeDays) : 3,
      ordersCount: invs.length,
      totalPurchasedLYD,
      totalPayableLYD,
    };
  });

  return {
    supplierPerformance,
    priceTrends,
  };
}


/**
 * تسجيل مرتجع مشتريات لمورد (STEP 87):
 * - تحقق ثلاثي صارم (supplierId === invoice.supplierId) -> 400 SUPPLIER_INVOICE_MISMATCH
 * - منع تجاوز الكمية القابلة للإرجاع -> 422 EXCEEDS_RETURNABLE_QTY
 * - خصم المخزون بحركة purchase_out + تحديث warehouseStockBalances
 * - قيد مزدوج متوازن (sourceType: 'supplier_return') + Idempotency-Key (409)
 */
export function recordSupplierReturn(state, {
  supplierId = null,
  purchaseInvoiceId = null,
  items = [],
  settlementMethod = 'credit_note',
  reason = '',
  warehouseId = null,
  date = todayISO(),
  idempotencyKey = null,
} = {}) {
  state.suppliers = state.suppliers || [];
  state.purchaseInvoices = state.purchaseInvoices || [];
  state.supplierReturns = state.supplierReturns || [];

  const cleanIdem = idempotencyKey ? String(idempotencyKey).trim() : null;
  if (cleanIdem && state.supplierReturns.some((r) => r.idempotencyKey === cleanIdem)) {
    throw createProcError('DUPLICATE_IDEMPOTENCY_KEY', 'مرتجع المورد مسجّل مسبقاً بنفس مفتاح منع التكرار', 409);
  }

  const invoice = state.purchaseInvoices.find((i) => i.id === purchaseInvoiceId);
  if (!invoice) {
    throw createProcError('PURCHASE_INVOICE_NOT_FOUND', 'فاتورة الشراء المرجعية غير موجودة', 404);
  }

  if (supplierId && invoice.supplierId !== supplierId) {
    throw createProcError(
      'SUPPLIER_INVOICE_MISMATCH',
      'فاتورة الشراء لا تنتمي لهذا المورد (فشل التحقق الثلاثي للمورد والفاتورة)',
      400
    );
  }

  const resolvedSupplierId = supplierId || invoice.supplierId;
  const supplier = state.suppliers.find((s) => s.id === resolvedSupplierId);
  if (!supplier) {
    throw createProcError('SUPPLIER_NOT_FOUND', 'المورد غير موجود', 404);
  }

  const reqItems = Array.isArray(items) ? items : [];
  if (reqItems.length === 0) {
    throw createProcError('INVALID_RETURN_ITEMS', 'يجب تحديد صنف واحد على الأقل للمرتجع', 400);
  }

  // حساب الكميات المرجعة سابقاً لكل صنف في هذه الفاتورة
  const prevReturnedByKey = new Map();
  for (const prev of state.supplierReturns) {
    if (prev.purchaseInvoiceId !== invoice.id) continue;
    for (const pi of prev.items || []) {
      const k = pi.inventoryItemId || pi.invId || pi.variantId || pi.name;
      prevReturnedByKey.set(k, roundLYD((prevReturnedByKey.get(k) || 0) + (Number(pi.qty) || 0), 4));
    }
  }

  const validatedLines = [];
  for (let idx = 0; idx < reqItems.length; idx += 1) {
    const line = reqItems[idx] || {};
    const invId = line.invId || line.inventoryItemId || null;
    const variantId = line.variantId || null;
    const qty = roundLYD(Number(line.qty || 0), 4);
    if (!Number.isFinite(qty) || qty <= 0) {
      throw createProcError('INVALID_RETURN_QTY', `كمية المرتجع غير صالحة في السطر ${idx + 1}`, 422);
    }

    const invItems = Array.isArray(invoice.items) ? invoice.items : [];
    const matchedPurLine = invItems.find((pi) =>
      (invId && (pi.invId === invId || pi.inventoryItemId === invId)) ||
      (variantId && pi.variantId === variantId) ||
      (line.name && pi.name === line.name)
    );
    if (!matchedPurLine) {
      throw createProcError('RETURN_ITEM_NOT_IN_INVOICE', `الصنف في السطر ${idx + 1} غير موجود في فاتورة الشراء`, 422);
    }

    const key = invId || variantId || matchedPurLine.name;
    const purchasedQty = roundLYD(Number(matchedPurLine.qty || 0), 4);
    const alreadyReturned = prevReturnedByKey.get(key) || 0;
    const returnableQty = roundLYD(Math.max(0, purchasedQty - alreadyReturned), 4);
    if (qty > returnableQty) {
      throw createProcError(
        'EXCEEDS_RETURNABLE_QTY',
        `الكمية المطلوب إرجاعها (${qty}) تتجاوز الكمية القابلة للإرجاع (${returnableQty})`,
        422
      );
    }
    prevReturnedByKey.set(key, roundLYD(alreadyReturned + qty, 4));

    const unitCost = Number(line.unitCost) > 0
      ? roundLYD(Number(line.unitCost), 3)
      : roundLYD(Number(matchedPurLine.unitCost || 0), 3);
    const lineTotalLYD = roundLYD(qty * unitCost, 3);
    validatedLines.push({
      inventoryItemId: invId,
      variantId,
      name: line.name || matchedPurLine.name || invId || 'صنف',
      qty,
      unitCost,
      lineTotalLYD,
    });
  }

  const totalAmountLYD = sumLYD(validatedLines.map((l) => l.lineTotalLYD));
  if (totalAmountLYD <= 0) {
    throw createProcError('INVALID_RETURN_AMOUNT', 'قيمة المرتجع يجب أن تكون أكبر من صفر', 422);
  }

  const retId = generateUUID();
  const whMeta = ensureDefaultBranchAndWarehouse(state);
  const targetWhId = warehouseId || invoice.warehouseId || whMeta.defaultWarehouse.id;

  // تنفيذ حركات purchase_out وتحديث أرصدة المخزن
  const movements = [];
  for (let idx = 0; idx < validatedLines.length; idx += 1) {
    const vl = validatedLines[idx];
    if (vl.inventoryItemId) {
      const invItem = (state.inventory || []).find((x) => x.id === vl.inventoryItemId);
      if (invItem) {
        const movRes = recordStockMovement(state, {
          inventoryItemId: vl.inventoryItemId,
          type: 'purchase_out',
          qtyDelta: -vl.qty,
          unitCost: vl.unitCost,
          referenceType: 'supplier_return',
          referenceId: retId,
          idempotencyKey: cleanIdem ? `${cleanIdem}:out:${idx}` : `sret:${retId}:${idx}`,
          note: `مرتجع شراء للمورد ${supplier.name} — فاتورة ${invoice.invoiceNo}`,
          strictStockPolicy: true,
        });
        if (movRes?.movement) movements.push({ ...movRes.movement, movement_type: 'purchase_out' });
      }
      const whBal = getWarehouseBalance(state, { warehouseId: targetWhId, inventoryItemId: vl.inventoryItemId });
      if (whBal && whBal.qty >= vl.qty) {
        applyWarehouseStockDelta(state, {
          warehouseId: targetWhId,
          inventoryItemId: vl.inventoryItemId,
          qtyDelta: -vl.qty,
          unitCostLYD: vl.unitCost,
        });
      }
    }
  }

  const cleanSettlement = String(settlementMethod || 'credit_note').trim().toLowerCase();
  const isCreditNote = cleanSettlement === 'credit_note' || cleanSettlement === 'ap_reduction';
  let journalLines = [];
  let resolvedSettlement = 'credit_note';

  if (isCreditNote) {
    invoice.returnedAmount = addLYD(invoice.returnedAmount || 0, totalAmountLYD);
    const netInvoiceTotal = roundLYD(Math.max(0, subLYD(invoice.totalAmount, invoice.returnedAmount)), 3);
    invoice.remainingAmount = roundLYD(Math.max(0, subLYD(netInvoiceTotal, invoice.paidAmount || 0)), 3);
    invoice.status = invoice.remainingAmount <= 0 ? 'paid' : (invoice.paidAmount > 0 ? 'partial' : 'credit');
    journalLines = [
      { accountCode: '2110', debitLYD: totalAmountLYD, title: `تخفيض ذمة المورد ${supplier.name} بمرتجع ${invoice.invoiceNo}` },
      { accountCode: '1200', creditLYD: totalAmountLYD, title: `مرتجع مشتريات مخزون (${invoice.invoiceNo})` },
    ];
  } else {
    const chId = normalizePaymentAccount(cleanSettlement, state);
    resolvedSettlement = chId;
    invoice.returnedAmount = addLYD(invoice.returnedAmount || 0, totalAmountLYD);
    addLedgerEntry(state, {
      entryType: 'supplier_return_refund',
      category: 'مرتجع موردين',
      title: `استرداد نقدي/مصرفي لمرتجع ${invoice.invoiceNo} — ${supplier.name} (${resolveChannelMeta(state, chId).name})`,
      amount: totalAmountLYD,
      direction: 'in',
      referenceType: 'supplier_return',
      referenceId: retId,
      method: chId,
      accountId: chId,
      date,
    });
    journalLines = [
      { accountCode: resolveAccountForOperation(state, chId, '1110'), debitLYD: totalAmountLYD, title: `استرداد مرتجع مورد ${supplier.name}` },
      { accountCode: '1200', creditLYD: totalAmountLYD, title: `مرتجع مشتريات مخزون (${invoice.invoiceNo})` },
    ];
  }

  const jb = postBalancedJournalBatch(state, {
    entryDate: date,
    sourceType: 'supplier_return',
    sourceId: retId,
    description: `مرتجع مشتريات ${invoice.invoiceNo} — ${supplier.name}`,
    idempotencyKey: `jb:sret:${retId}`,
    lines: journalLines,
  });

  const record = {
    id: retId,
    tenantId: state.tenantId || null,
    supplierId: supplier.id,
    supplierName: supplier.name,
    purchaseInvoiceId: invoice.id,
    invoiceNo: invoice.invoiceNo,
    warehouseId: targetWhId,
    items: validatedLines,
    totalAmountLYD,
    settlementMethod: resolvedSettlement,
    reason: String(reason || '').trim().slice(0, 200),
    date,
    idempotencyKey: cleanIdem,
    journalBatchId: jb.batch.id,
    movements,
    createdAt: new Date().toISOString(),
  };
  state.supplierReturns.unshift(record);
  appendAudit(state, {
    action: 'SUPPLIER_RETURN_RECORDED',
    entityType: 'supplier_return',
    entityId: retId,
    details: `${supplier.name} (${invoice.invoiceNo}): ${totalAmountLYD.toFixed(3)} د.ل (${resolvedSettlement})`,
  });
  return record;
}

/**
 * تسجيل دفعة مقدمة لمورد (Supplier Advance) (STEP 87)
 */
export function recordSupplierAdvance(state, {
  supplierId = null,
  amountLYD = 0,
  paymentMethod = 'cash',
  date = todayISO(),
  note = '',
  idempotencyKey = null,
} = {}) {
  state.suppliers = state.suppliers || [];
  state.supplierAdvances = state.supplierAdvances || [];

  const cleanIdem = idempotencyKey ? String(idempotencyKey).trim() : null;
  if (cleanIdem && state.supplierAdvances.some((a) => a.idempotencyKey === cleanIdem)) {
    throw createProcError('DUPLICATE_IDEMPOTENCY_KEY', 'الدفعة المقدمة للمورد مسجّلة مسبقاً بنفس مفتاح منع التكرار', 409);
  }

  const supplier = state.suppliers.find((s) => s.id === supplierId);
  if (!supplier) {
    throw createProcError('SUPPLIER_NOT_FOUND', 'المورد غير موجود', 404);
  }

  const amt = roundLYD(Number(amountLYD || 0), 3);
  if (!Number.isFinite(amt) || amt <= 0) {
    throw createProcError('INVALID_ADVANCE_AMOUNT', 'مبلغ الدفعة المقدمة يجب أن يكون أكبر من صفر', 400);
  }

  const chId = normalizePaymentAccount(paymentMethod || 'cash', state);
  const advId = generateUUID();

  addLedgerEntry(state, {
    entryType: 'supplier_advance',
    category: 'سلف ودفعات موردين',
    title: `دفعة مقدمة للمورد ${supplier.name} (${resolveChannelMeta(state, chId).name})`,
    amount: amt,
    direction: 'out',
    referenceType: 'supplier_advance',
    referenceId: advId,
    method: chId,
    accountId: chId,
    date,
  });

  const jb = postBalancedJournalBatch(state, {
    entryDate: date,
    sourceType: 'supplier_advance',
    sourceId: advId,
    description: `دفعة مقدمة للمورد ${supplier.name}`,
    idempotencyKey: `jb:sadv:${advId}`,
    lines: [
      { accountCode: '1150', debitLYD: amt, title: `دفعة مقدمة للمورد ${supplier.name}` },
      { accountCode: resolveAccountForOperation(state, chId, '1110'), creditLYD: amt, title: `صرف دفعة مقدمة (${chId})` },
    ],
  });

  const adv = {
    id: advId,
    supplierId: supplier.id,
    supplierName: supplier.name,
    amountLYD: amt,
    paymentMethod: chId,
    date,
    note: String(note || '').trim().slice(0, 160),
    idempotencyKey: cleanIdem,
    journalBatchId: jb.batch.id,
    createdAt: new Date().toISOString(),
  };
  state.supplierAdvances.unshift(adv);
  appendAudit(state, {
    action: 'SUPPLIER_ADVANCE_RECORDED',
    entityType: 'supplier_advance',
    entityId: advId,
    details: `${supplier.name}: ${amt.toFixed(3)} د.ل (${chId})`,
  });
  return adv;
}

/**
 * كشف حساب مورد تفصيلي متطابق 0.000 د.ل (STEP 87)
 * الرصيد الموجب = payable (علينا للمورد)، السالب = receivable (لنا عند المورد / دفعة مقدمة زائدة)
 */
export function buildSupplierStatement(state, {
  supplierId = null,
  supplierName = '',
  fromDate = null,
  toDate = null,
} = {}) {
  const suppliers = state.suppliers || [];
  const supplier = supplierId
    ? suppliers.find((s) => s.id === supplierId)
    : suppliers.find((s) => s.name === String(supplierName || '').trim());
  if (!supplier) {
    throw createProcError('SUPPLIER_NOT_FOUND', 'المورد غير موجود', 404);
  }
  if (fromDate && toDate && String(fromDate) > String(toDate)) {
    throw createProcError('INVALID_DATE_RANGE', 'تاريخ البداية يجب أن يسبق تاريخ النهاية', 400);
  }

  const allEvents = [];
  const myInvoices = (state.purchaseInvoices || []).filter((i) => i.supplierId === supplier.id);
  const trackedPayments = (state.supplierPayments || []).filter((p) => p.supplierId === supplier.id);
  const trackedPaySumByInv = new Map();
  for (const tp of trackedPayments) {
    trackedPaySumByInv.set(tp.purchaseInvoiceId, addLYD(trackedPaySumByInv.get(tp.purchaseInvoiceId) || 0, tp.amountLYD || 0));
    allEvents.push({
      date: String(tp.date || tp.createdAt || '').slice(0, 10),
      type: 'supplier_payment',
      ref: tp.invoiceNo || tp.id,
      description: `سداد فاتورة ${tp.invoiceNo}${tp.note ? ` — ${tp.note}` : ''}`,
      debitLYD: roundLYD(tp.amountLYD || 0, 3),
      creditLYD: 0,
      deltaLYD: roundLYD(-(tp.amountLYD || 0), 3),
    });
  }

  for (const inv of myInvoices) {
    const invDate = String(inv.date || inv.createdAt || '').slice(0, 10);
    allEvents.push({
      date: invDate,
      type: 'purchase_invoice',
      ref: inv.invoiceNo || inv.id,
      description: `فاتورة شراء ${inv.invoiceNo}${inv.note ? ` — ${inv.note}` : ''}`,
      debitLYD: 0,
      creditLYD: roundLYD(inv.totalAmount || 0, 3),
      deltaLYD: roundLYD(inv.totalAmount || 0, 3),
    });
    const laterPaid = trackedPaySumByInv.get(inv.id) || 0;
    const initialPaid = roundLYD(Math.max(0, subLYD(inv.paidAmount || 0, laterPaid)), 3);
    if (initialPaid > 0) {
      allEvents.push({
        date: invDate,
        type: 'invoice_initial_payment',
        ref: inv.invoiceNo || inv.id,
        description: `دفعة مقدمة/فورية مع فاتورة ${inv.invoiceNo}`,
        debitLYD: initialPaid,
        creditLYD: 0,
        deltaLYD: roundLYD(-initialPaid, 3),
      });
    }
  }

  for (const ret of (state.supplierReturns || []).filter((r) => r.supplierId === supplier.id)) {
    const isCreditNote = ret.settlementMethod === 'credit_note';
    allEvents.push({
      date: String(ret.date || ret.createdAt || '').slice(0, 10),
      type: 'supplier_return',
      ref: ret.invoiceNo || ret.id,
      description: `مرتجع فاتورة ${ret.invoiceNo}${ret.reason ? ` — ${ret.reason}` : ''}`,
      debitLYD: isCreditNote ? roundLYD(ret.totalAmountLYD || 0, 3) : 0,
      creditLYD: 0,
      deltaLYD: isCreditNote ? roundLYD(-(ret.totalAmountLYD || 0), 3) : 0,
    });
  }

  for (const adv of (state.supplierAdvances || []).filter((a) => a.supplierId === supplier.id)) {
    allEvents.push({
      date: String(adv.date || adv.createdAt || '').slice(0, 10),
      type: 'supplier_advance',
      ref: adv.id,
      description: `دفعة مقدمة (${resolveChannelMeta(state, adv.paymentMethod).name})${adv.note ? ` — ${adv.note}` : ''}`,
      debitLYD: roundLYD(adv.amountLYD || 0, 3),
      creditLYD: 0,
      deltaLYD: roundLYD(-(adv.amountLYD || 0), 3),
    });
  }

  allEvents.sort((a, b) => String(a.date).localeCompare(String(b.date)));

  let openingBalanceLYD = 0;
  let running = 0;
  const rows = [];
  for (const ev of allEvents) {
    if (fromDate && ev.date < fromDate) {
      openingBalanceLYD = roundLYD(openingBalanceLYD + ev.deltaLYD, 3);
      running = openingBalanceLYD;
      continue;
    }
    if (toDate && ev.date > toDate) continue;
    running = roundLYD(running + ev.deltaLYD, 3);
    rows.push({ ...ev, runningBalanceLYD: running });
  }

  const closingBalanceLYD = roundLYD(running, 3);
  const balanceDirection = closingBalanceLYD > 0 ? 'payable' : closingBalanceLYD < 0 ? 'receivable' : 'settled';

  return {
    supplierId: supplier.id,
    supplierName: supplier.name,
    openingBalanceLYD,
    rows,
    closingBalanceLYD,
    signedBalanceLYD: closingBalanceLYD,
    balanceDirection,
    summary: {
      totalPurchasesLYD: sumLYD(myInvoices.map((i) => i.totalAmount || 0)),
      totalPaidLYD: sumLYD(myInvoices.map((i) => i.paidAmount || 0)),
      totalReturnsLYD: sumLYD((state.supplierReturns || []).filter((r) => r.supplierId === supplier.id && r.settlementMethod === 'credit_note').map((r) => r.totalAmountLYD || 0)),
      totalAdvancesLYD: sumLYD((state.supplierAdvances || []).filter((a) => a.supplierId === supplier.id).map((a) => a.amountLYD || 0)),
    },
  };
}

/**
 * تقرير أعمار ديون الموردين (AP Aging) بدقة 0.000 د.ل (STEP 87)
 */
export function computePayablesAging(state, { asOfDate = todayISO() } = {}) {
  const refMs = Date.parse(`${String(asOfDate).slice(0, 10)}T00:00:00Z`) || Date.now();
  const buckets = { current_0_30: 0, days_31_60: 0, days_61_90: 0, over_90: 0 };
  const bySupplier = new Map();

  for (const inv of state.purchaseInvoices || []) {
    const rem = roundLYD(Math.max(0, Number(inv.remainingAmount) || 0), 3);
    if (rem <= 0) continue;
    const invMs = Date.parse(`${String(inv.date || asOfDate).slice(0, 10)}T00:00:00Z`) || refMs;
    const ageDays = Math.max(0, Math.floor((refMs - invMs) / 86400000));
    const bucketKey = ageDays <= 30 ? 'current_0_30' : ageDays <= 60 ? 'days_31_60' : ageDays <= 90 ? 'days_61_90' : 'over_90';
    buckets[bucketKey] = addLYD(buckets[bucketKey], rem);

    if (!bySupplier.has(inv.supplierId)) {
      bySupplier.set(inv.supplierId, {
        supplierId: inv.supplierId,
        supplierName: inv.supplierName,
        current_0_30: 0,
        days_31_60: 0,
        days_61_90: 0,
        over_90: 0,
        totalPayableLYD: 0,
      });
    }
    const row = bySupplier.get(inv.supplierId);
    row[bucketKey] = addLYD(row[bucketKey], rem);
    row.totalPayableLYD = addLYD(row.totalPayableLYD, rem);
  }

  const totalPayablesLYD = sumLYD([buckets.current_0_30, buckets.days_31_60, buckets.days_61_90, buckets.over_90]);
  return {
    asOfDate: String(asOfDate).slice(0, 10),
    buckets,
    suppliers: [...bySupplier.values()],
    totalPayablesLYD,
  };
}
