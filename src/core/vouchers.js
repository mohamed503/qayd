import { roundLYD, generateUUID, todayISO } from './money.js';
import { ensureDefaultBranchAndWarehouse, getWarehouseBalance, applyWarehouseStockDelta } from './warehouses.js';
import { seedDefaultChartOfAccounts, postBalancedJournalBatch, buildTrialBalance } from './coa.js';
import { nextInvoiceNo } from './finance.js';

function createVoucherError(code, message, statusCode = 400, details = null) {
  const err = new Error(message);
  err.code = code;
  err.statusCode = statusCode;
  if (details) err.details = details;
  return err;
}

export function ensureVoucherPrefs(state) {
  if (!state.invoiceUiPrefs || typeof state.invoiceUiPrefs !== 'object') {
    state.invoiceUiPrefs = {
      defaultPayMode: 'cash',
      autoCashCustomer: true,
      allowZeroQty: false,
      showAllUnitsInCatalog: false,
      showJournalTab: true,
      columnsScreen: ['idx', 'code', 'name', 'variant', 'stock', 'unit', 'qty', 'unitPrice', 'discPct', 'discAmt', 'net'],
      columnsPrint: ['idx', 'code', 'name', 'variant', 'unit', 'qty', 'unitPrice', 'discAmt', 'net'],
      printConfig: {
        paper: 'a4',
        showLogo: true,
        showCompanyMeta: true,
        showPartyInfo: true,
        showBalancesFooter: true,
        showQr: true,
        footerText: 'شكراً لتعاملكم معنا',
      },
    };
  }
  return state.invoiceUiPrefs;
}

export function saveInvoiceUiPrefs(state, payload = {}) {
  const cur = ensureVoucherPrefs(state);
  const next = {
    ...cur,
    ...(payload.defaultPayMode && ['cash', 'credit', 'card'].includes(payload.defaultPayMode) ? { defaultPayMode: payload.defaultPayMode } : {}),
    ...(typeof payload.autoCashCustomer === 'boolean' ? { autoCashCustomer: payload.autoCashCustomer } : {}),
    ...(typeof payload.allowZeroQty === 'boolean' ? { allowZeroQty: payload.allowZeroQty } : {}),
    ...(typeof payload.showAllUnitsInCatalog === 'boolean' ? { showAllUnitsInCatalog: payload.showAllUnitsInCatalog } : {}),
    ...(typeof payload.showJournalTab === 'boolean' ? { showJournalTab: payload.showJournalTab } : {}),
    ...(Array.isArray(payload.columnsScreen) ? { columnsScreen: payload.columnsScreen.map((x) => String(x)).slice(0, 20) } : {}),
    ...(Array.isArray(payload.columnsPrint) ? { columnsPrint: payload.columnsPrint.map((x) => String(x)).slice(0, 20) } : {}),
    ...(payload.printConfig && typeof payload.printConfig === 'object' ? { printConfig: { ...cur.printConfig, ...payload.printConfig } } : {}),
  };
  state.invoiceUiPrefs = next;
  return next;
}

/**
 * تحديث أسعار بيع الصنف أو وحداته أو متغيراته مباشرة من داخل فاتورة الشراء (ميزة سراج)
 * دون تعديل حساب المورد أو إجمالي فاتورة الشراء.
 */
export function updateProductUnitPricing(state, productId, payload = {}) {
  const prod = (state.menuItems || []).find((p) => p.id === productId);
  if (!prod) throw createVoucherError('PRODUCT_NOT_FOUND', 'الصنف غير موجود', 404);

  if (payload.price !== undefined) {
    const pr = roundLYD(Number(payload.price), 3);
    if (!Number.isFinite(pr) || pr < 0) throw createVoucherError('INVALID_PRICE', 'سعر البيع غير صالح', 400);
    prod.price = pr;
  }

  if (Array.isArray(payload.units)) {
    prod.units = payload.units.map((u) => {
      const factor = Math.max(1, Number(u.factor || 1));
      const sellLYD = roundLYD(Math.max(0, Number(u.sellLYD ?? u.price ?? 0)), 3);
      return { name: String(u.name || 'حبة').trim(), factor, sellLYD };
    });
    if (prod.units[0] && payload.price === undefined) {
      prod.price = prod.units[0].sellLYD;
    }
  }

  if (Array.isArray(payload.variants) && Array.isArray(prod.variants)) {
    for (const vp of payload.variants) {
      const target = prod.variants.find((v) => v.id === vp.variantId || v.id === vp.id);
      if (target && vp.price !== undefined) {
        const pr = roundLYD(Number(vp.price), 3);
        if (!Number.isFinite(pr) || pr < 0) throw createVoucherError('INVALID_PRICE', 'سعر بيع المتغير غير صالح', 400);
        target.price = pr;
      }
    }
  }

  return { product: prod };
}

/**
 * إصدار فاتورة مبيعات محاسبية متعددة الأسطر (بالمتغيرات + الوحدات + المخزن الإلزامي + FX + COA + 409 recovery)
 */
export function issueProSalesVoucher(state, payload = {}, actor = null) {
  seedDefaultChartOfAccounts(state);
  const defaults = ensureDefaultBranchAndWarehouse(state);
  const warehouseId = String(payload.warehouseId || defaults.defaultWarehouse.id).trim();
  const warehouse = (state.warehouses || []).find((w) => w.id === warehouseId);
  if (!warehouse) throw createVoucherError('WAREHOUSE_NOT_FOUND', 'المخزن المحدد غير موجود', 404, { warehouseId });

  const idempotencyKey = String(payload.idempotencyKey || '').trim();
  if (idempotencyKey) {
    const existing = (state.invoices || []).find((inv) => inv.voucherIdempotencyKey === idempotencyKey);
    if (existing) {
      throw createVoucherError('DUPLICATE_IDEMPOTENCY_KEY', 'تم إصدار هذه الفاتورة مسبقاً بنفس المفتاح', 409, {
        recoverable: true,
        invoiceId: existing.id,
        invoiceNo: existing.invoiceNo,
        invoice: existing,
      });
    }
  }

  const rawItems = Array.isArray(payload.items) ? payload.items : [];
  if (!rawItems.length) throw createVoucherError('EMPTY_ITEMS', 'يجب إدراج صنف واحد على الأقل في الفاتورة', 400);

  const fxCurrency = String(payload.fxCurrency || 'LYD').toUpperCase();
  const fxRate = fxCurrency === 'LYD' ? 1 : roundLYD(Number(payload.fxRate || 0), 4);
  if (!Number.isFinite(fxRate) || fxRate <= 0) throw createVoucherError('INVALID_FX_RATE', 'سعر الصرف غير صالح', 400);

  const taxRate = Math.max(0, Math.min(0.5, Number(payload.taxRate || 0)));
  const date = String(payload.date || todayISO()).slice(0, 10);

  // التحقق المسبق الذري قبل أي تعديل (All-or-Nothing)
  const resolvedLines = [];
  for (let i = 0; i < rawItems.length; i += 1) {
    const row = rawItems[i];
    const prod = (state.menuItems || []).find((p) => p.id === row.productId);
    if (!prod) throw createVoucherError('PRODUCT_NOT_FOUND', `الصنف غير موجود في السطر ${i + 1}`, 404);

    const qty = roundLYD(Number(row.qty), 4);
    const unitFactor = Math.max(1, Number(row.unitFactor || 1));
    const baseUnitsNeeded = roundLYD(qty * unitFactor, 4);
    if (!Number.isFinite(qty) || qty <= 0) throw createVoucherError('INVALID_QTY', `الكمية غير صالحة في السطر ${i + 1}`, 422);

    let variant = null;
    if (row.variantId) {
      variant = (prod.variants || []).find((v) => v.id === row.variantId);
      if (!variant) throw createVoucherError('VARIANT_NOT_FOUND', `المتغير غير موجود في السطر ${i + 1}`, 404);
      const avail = Number(variant.stock ?? 0);
      if (avail < baseUnitsNeeded) {
        throw createVoucherError('INSUFFICIENT_STOCK', `الرصيد المتاح للمتغير (${avail}) أقل من المطلوب (${baseUnitsNeeded})`, 409, { productId: prod.id, variantId: variant.id });
      }
    } else if (Array.isArray(prod.variants) && prod.variants.length > 0) {
      throw createVoucherError('VARIANT_REQUIRED', `يجب اختيار متغير للصنف "${prod.name}" في السطر ${i + 1}`, 400);
    } else if (prod.stock !== undefined && prod.stock !== null && Number(prod.stock) < baseUnitsNeeded) {
      throw createVoucherError('INSUFFICIENT_STOCK', `الرصيد المتاح للصنف (${prod.stock}) أقل من المطلوب (${baseUnitsNeeded})`, 409, { productId: prod.id });
    }

    const catalogUnitPriceLYD = variant ? Number(variant.price ?? prod.price ?? 0) : Number(prod.price ?? 0);
    const unitPriceFX = row.unitPrice !== undefined && Number(row.unitPrice) >= 0
      ? roundLYD(Number(row.unitPrice), fxCurrency === 'LYD' ? 3 : 2)
      : roundLYD((catalogUnitPriceLYD * unitFactor) / fxRate, fxCurrency === 'LYD' ? 3 : 2);
    const lineGrossFX = roundLYD(qty * unitPriceFX, 3);
    let lineDiscFX = 0;
    if (row.discountType === 'percent') lineDiscFX = roundLYD(lineGrossFX * (Math.min(100, Math.max(0, Number(row.discountValue || 0))) / 100), 3);
    else if (row.discountType === 'fixed') lineDiscFX = roundLYD(Math.min(lineGrossFX, Math.max(0, Number(row.discountValue || 0))), 3);
    else if (row.discountType === 'per_unit') lineDiscFX = roundLYD(Math.min(lineGrossFX, Math.max(0, Number(row.discountValue || 0)) * qty), 3);

    const lineNetFX = roundLYD(Math.max(0, lineGrossFX - lineDiscFX), 3);
    const unitCostLYD = variant ? Number(variant.cost ?? prod.cost ?? 0) : Number(prod.cost ?? 0);
    const lineCogsLYD = roundLYD(baseUnitsNeeded * unitCostLYD, 3);

    resolvedLines.push({
      productId: prod.id,
      variantId: variant ? variant.id : null,
      sku: variant?.sku || prod.sku || '',
      name: variant ? `${prod.name} (${Object.values(variant.attributes || {}).join(' / ') || variant.label || variant.sku})` : prod.name,
      unitName: String(row.unitName || prod.unit || 'حبة'),
      unitFactor,
      qty,
      baseUnitsNeeded,
      unitPrice: unitPriceFX,
      netUnitPrice: qty > 0 ? roundLYD(lineNetFX / qty, 3) : unitPriceFX,
      lineGross: lineGrossFX,
      lineDiscount: lineDiscFX,
      lineNet: lineNetFX,
      cogsLYD: lineCogsLYD,
      returnedQty: 0,
      note: String(row.note || '').trim(),
      _prod: prod,
      _variant: variant,
    });
  }

  const subtotalFX = roundLYD(resolvedLines.reduce((s, l) => s + l.lineGross, 0), 3);
  const lineDiscTotalFX = roundLYD(resolvedLines.reduce((s, l) => s + l.lineDiscount, 0), 3);
  const afterLineFX = roundLYD(Math.max(0, subtotalFX - lineDiscTotalFX), 3);

  let invDiscFX = 0;
  const idObj = payload.invoiceDiscount || payload.discount || null;
  if (idObj && idObj.type === 'percent') invDiscFX = roundLYD(afterLineFX * (Math.min(100, Math.max(0, Number(idObj.value || 0))) / 100), 3);
  else if (idObj && idObj.type === 'fixed') invDiscFX = roundLYD(Math.min(afterLineFX, Math.max(0, Number(idObj.value || 0))), 3);

  const totalDiscFX = roundLYD(lineDiscTotalFX + invDiscFX, 3);
  const taxableFX = roundLYD(Math.max(0, afterLineFX - invDiscFX), 3);
  const taxFX = roundLYD(taxableFX * taxRate, 3);
  const totalFX = roundLYD(taxableFX + taxFX, 3);

  // تحويل الإجماليات للعملة الأساسية (LYD) للترحيل المحاسبي
  const grossLYD = roundLYD(subtotalFX * fxRate, 3);
  const totalDiscLYD = roundLYD(totalDiscFX * fxRate, 3);
  const taxLYD = roundLYD(taxFX * fxRate, 3);
  const totalLYD = roundLYD(Math.max(0, grossLYD - totalDiscLYD + taxLYD), 3);
  const totalCogsLYD = roundLYD(resolvedLines.reduce((s, l) => s + l.cogsLYD, 0), 3);

  // معالجة الدفعات (نقد / بطاقة / مختلط / آجل)
  const rawPayments = Array.isArray(payload.payments) ? payload.payments : [];
  const payments = rawPayments
    .map((p) => ({
      method: String(p.method || 'cash'),
      accountCode: String(p.accountCode || (p.method === 'card' ? '1124' : p.method === 'transfer' ? '1120' : '1110')),
      amount: roundLYD(Math.max(0, Number(p.amount || 0)), 3),
    }))
    .filter((p) => p.amount > 0 && p.method !== 'credit');

  const paidFX = roundLYD(Math.min(totalFX, payments.reduce((s, p) => s + p.amount, 0)), 3);
  const paidLYD = roundLYD(Math.min(totalLYD, paidFX * fxRate), 3);
  const creditLYD = roundLYD(Math.max(0, totalLYD - paidLYD), 3);

  // خصم المخزون من المخزن المحدد فقط (Exclusive-Arc: متغير أو منتج بسيط دون اختلاط)
  if (!Array.isArray(state.inventoryMovements)) state.inventoryMovements = [];
  for (const l of resolvedLines) {
    if (l._variant) {
      const prevOnHand = Number(l._variant.stock || 0);
      const unitCostLYD = Number(l._variant.cost ?? l._prod.cost ?? 0);
      l._variant.stock = roundLYD(Math.max(0, prevOnHand - l.baseUnitsNeeded), 4);
      const curWhQty = Number(getWarehouseBalance(state, { warehouseId, variantId: l._variant.id })?.qty || 0);
      if (curWhQty < l.baseUnitsNeeded && prevOnHand >= l.baseUnitsNeeded) {
        applyWarehouseStockDelta(state, { warehouseId, variantId: l._variant.id, qtyDelta: roundLYD(prevOnHand - curWhQty, 4), unitCostLYD });
      }
      applyWarehouseStockDelta(state, { warehouseId, variantId: l._variant.id, qtyDelta: -l.baseUnitsNeeded, unitCostLYD });
    } else if (l._prod.stock !== undefined && l._prod.stock !== null) {
      l._prod.stock = roundLYD(Math.max(0, Number(l._prod.stock || 0) - l.baseUnitsNeeded), 4);
    }
    state.inventoryMovements.push({
      id: generateUUID(),
      type: 'sale_out',
      warehouseId,
      productId: l.productId,
      variantId: l.variantId,
      qtyDelta: -l.baseUnitsNeeded,
      unitName: l.unitName,
      unitFactor: l.unitFactor,
      createdAt: new Date().toISOString(),
    });
  }

  // قيد محاسبي مزدوج متوازن 0.000
  const journalLines = [];
  if (paidLYD > 0) {
    // توزيع المدفوع الفعلي على حسابات القنوات
    let remPaidLYD = paidLYD;
    payments.forEach((p, idx) => {
      const legLYD = idx === payments.length - 1 ? remPaidLYD : roundLYD(Math.min(remPaidLYD, p.amount * fxRate), 3);
      remPaidLYD = roundLYD(Math.max(0, remPaidLYD - legLYD), 3);
      if (legLYD > 0) journalLines.push({ accountCode: p.accountCode, debitLYD: legLYD, creditLYD: 0, title: 'تحصيل فاتورة مبيعات' });
    });
  }
  if (creditLYD > 0) journalLines.push({ accountCode: '1130', debitLYD: creditLYD, creditLYD: 0, title: 'ذمم عملاء — فاتورة آجلة' });
  if (totalDiscLYD > 0) journalLines.push({ accountCode: '4120', debitLYD: totalDiscLYD, creditLYD: 0, title: 'خصومات مبيعات' });
  if (grossLYD > 0) journalLines.push({ accountCode: '4100', debitLYD: 0, creditLYD: grossLYD, title: 'إيرادات مبيعات' });
  if (taxLYD > 0) journalLines.push({ accountCode: '2130', debitLYD: 0, creditLYD: taxLYD, title: 'ضريبة مبيعات مستحقة' });
  if (totalCogsLYD > 0) {
    journalLines.push({ accountCode: '5110', debitLYD: totalCogsLYD, creditLYD: 0, title: 'تكلفة البضاعة المباعة COGS' });
    journalLines.push({ accountCode: '1200', debitLYD: 0, creditLYD: totalCogsLYD, title: 'خصم المخزون WAC' });
  }

  const invoiceId = generateUUID();
  const invoiceNo = nextInvoiceNo(state);
  let posted = null;
  if (journalLines.length >= 2) {
    posted = postBalancedJournalBatch(state, {
      sourceType: 'sale',
      sourceId: invoiceId,
      entryDate: date,
      description: `فاتورة مبيعات محاسبية ${invoiceNo}`,
      idempotencyKey: idempotencyKey ? `jrn:${idempotencyKey}` : `jrn:${invoiceId}`,
      lines: journalLines,
      createdBy: actor?.userId || actor?.id || null,
    });
  }
  const batch = posted?.batch || null;

  const invoice = {
    id: invoiceId,
    invoiceNo,
    docType: 'sales',
    warehouseId,
    date,
    customerId: payload.customerId || null,
    customerName: String(payload.customerName || 'عميل نقدي مباشر').trim(),
    customerPhone: String(payload.customerPhone || '').trim(),
    item: resolvedLines.map((l) => l.name).join(' + '),
    items: resolvedLines.map(({ _prod, _variant, ...clean }) => clean),
    subtotal: subtotalFX,
    discount: totalDiscFX,
    tax: taxFX,
    total: totalLYD,
    totalLYD,
    paid: paidLYD,
    remaining: creditLYD,
    cogs: totalCogsLYD,
    fxCurrency,
    fxRate,
    fxTotalAmount: totalFX,
    fxPaidAmount: paidFX,
    payments,
    status: creditLYD <= 0.001 ? 'paid' : (paidLYD > 0 ? 'partial' : 'unpaid'),
    voucherIdempotencyKey: idempotencyKey || null,
    journalBatchId: batch?.id || null,
    note: String(payload.note || '').trim(),
    createdAt: new Date().toISOString(),
  };

  if (!Array.isArray(state.invoices)) state.invoices = [];
  state.invoices.push(invoice);

  return { invoice, journalBatch: batch, trialBalanceBalanced: buildTrialBalance(state).isBalanced };
}

/**
 * سياق شاشة الفاتورة الموحّدة: أرصدة الطرف بكل العملات + أحدث الفواتير للتنقل + التفضيلات
 */
export function getVoucherContext(state, query = {}) {
  const customerId = query.customerId || null;
  const supplierId = query.supplierId || null;
  const docType = String(query.docType || 'sales');

  const partyBalances = { LYD: 0, USD: 0, EUR: 0 };
  if (customerId) {
    (state.invoices || []).forEach((inv) => {
      if (inv.customerId !== customerId) return;
      const cur = String(inv.fxCurrency || 'LYD').toUpperCase();
      const rem = cur === 'LYD'
        ? Number(inv.remaining ?? Math.max(0, Number(inv.total || 0) - Number(inv.paid || 0)))
        : Math.max(0, Number(inv.fxTotalAmount || 0) - Number(inv.fxPaidAmount || 0));
      partyBalances[cur] = roundLYD((partyBalances[cur] || 0) + rem, cur === 'LYD' ? 3 : 2);
    });
  } else if (supplierId) {
    (state.purchaseInvoices || []).forEach((p) => {
      if (p.supplierId !== supplierId) return;
      const cur = String(p.fxCurrency || 'LYD').toUpperCase();
      const rem = Math.max(0, Number(p.remaining ?? p.remainingLYD ?? 0));
      partyBalances[cur] = roundLYD((partyBalances[cur] || 0) + rem, cur === 'LYD' ? 3 : 2);
    });
  }

  let recentVouchers = [];
  if (docType === 'sales') recentVouchers = (state.invoices || []).slice(-30).reverse().map((v) => ({ id: v.id, no: v.invoiceNo, date: v.date, party: v.customerName, total: v.total, status: v.status }));
  else if (docType === 'purchase') recentVouchers = (state.purchaseInvoices || []).slice(-30).reverse().map((v) => ({ id: v.id, no: v.invoiceNo || v.id, date: v.date, party: v.supplierName, total: v.totalLYD ?? v.total, status: v.status }));
  else if (docType === 'sales_return') recentVouchers = (state.posReturns || []).slice(-30).reverse().map((v) => ({ id: v.id, no: v.returnNo || v.id, date: v.createdAt?.slice(0, 10), party: v.customerName || 'عميل', total: v.refundTotal, status: 'returned' }));
  else if (docType === 'purchase_return') recentVouchers = (state.supplierReturns || []).slice(-30).reverse().map((v) => ({ id: v.id, no: v.returnNo || v.id, date: v.date, party: v.supplierName || 'مورد', total: v.totalLYD ?? v.amountLYD, status: 'returned' }));

  return {
    partyBalances,
    recentVouchers,
    invoiceUiPrefs: ensureVoucherPrefs(state),
  };
}
