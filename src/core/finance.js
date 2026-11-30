/**
 * النظام المالي والمحاسبي الدقيق (الدينار الليبي — 3 خانات عشرية بالدرهم)
 * يميز بوضوح تام بين:
 * - الإيراد (Revenue)
 * - تكلفة البضاعة المباعة (COGS)
 * - الربح الإجمالي (Gross Profit = Revenue - COGS)
 * - المصاريف التشغيلية (Operating Expenses)
 * - صافي الربح (Net Profit = Gross Profit - Operating Expenses)
 * - النقد المتاح (Cash Flow = Cash In - Cash Out)
 * - المبالغ غير المحصّلة / الذمم (Receivables)
 * - الأصول والالتزامات والديون
 * مع منع تكرار الفواتير (Idempotency) ومعرّفات UUID قياسية متوافقة مع PostgreSQL وسجل تدقيق كامل.
 */

import { roundLYD, addLYD, subLYD, sumLYD, pctLYD, clampNonNegative, generateId, generateUUID, todayISO, roundFX, convertFXToLYD, getBaseCurrency, roundBase, convertFXToBase } from './money.js';
import { postBalancedJournalBatch, resolveAccountForOperation } from './coa.js';
import { computeBalanceSheetInventoryValuation } from './warehouses.js';

export function appendAudit(state, { action, entityType, entityId, details = '', actor = 'owner' }) {
  state.auditLog = state.auditLog || [];
  state.auditLog.unshift({
    id: generateUUID(),
    action,
    entityType,
    entityId: entityId != null ? String(entityId) : '',
    details,
    actor,
    createdAt: new Date().toISOString(),
  });
}

export function nextInvoiceNo(state) {
  const maxNum = (state.invoices || []).reduce((m, inv) => {
    const raw = String(inv.invoiceNo || inv.id || '');
    const match = raw.match(/INV-(\d+)/i);
    const n = match ? parseInt(match[1], 10) : 0;
    return Math.max(m, n);
  }, 1000);
  return `INV-${maxNum + 1}`;
}

/**
 * إضافة قيد إلى السجل المالي (Ledger) مع منع التكرار عبر idempotencyKey
 */
export function addLedgerEntry(state, { entryType, category, title, amount, direction, referenceType = '', referenceId = null, idempotencyKey = '', method = '', accountId = '', date = todayISO() }) {
  state.ledger = state.ledger || [];
  if (idempotencyKey && state.ledger.some((e) => e.idempotencyKey === idempotencyKey)) {
    return { skipped: true };
  }
  const amt = roundLYD(clampNonNegative(amount), 3);
  if (amt <= 0) return { skipped: true };

  const entry = {
    id: generateUUID(),
    entryType, // revenue | cogs | opex | purchase | cash_in | cash_out | refund | debt_in | debt_out | asset | liability
    category: category || 'عام',
    title: String(title || '').trim() || 'قيد مالي',
    amount: amt,
    direction, // credit | debit
    referenceType,
    referenceId: referenceId || null,
    idempotencyKey: idempotencyKey || `lik:${generateUUID()}`,
    ...(method ? { method } : {}),
    ...(accountId ? { accountId } : {}),
    date,
    createdAt: new Date().toISOString(),
  };
  state.ledger.unshift(entry);
  return { skipped: false, entry };
}

/**
 * إصدار فاتورة لطلبية أو بيع مباشر مع ضمان عدم التكرار أبداً لنفس الطلبية (orderId)
 * معرّف الفاتورة (id) هو UUID قياسي متوافق مع PostgreSQL، بينما invoiceNo هو الرقم البشري (INV-1001).
 */
export function issueInvoice(state, { orderId = null, customerName, customerPhone = '', item, subtotal = 0, deliveryFee = 0, cogs = 0, payMethod = 'cod', initialPaid = 0, date = todayISO(), fxCurrency = null, fxTotalAmount = 0, fxRate = 0, fxInitialPaid = 0 }) {
  state.invoices = state.invoices || [];

  // منع تكرار الفاتورة لنفس الطلبية!
  if (orderId) {
    const existing = state.invoices.find((inv) => inv.orderId === orderId && inv.status !== 'void');
    if (existing) {
      return { duplicated: true, invoice: existing };
    }
  }

  const baseCur = getBaseCurrency(state);
  const normFxCur = String(fxCurrency || baseCur).trim().toUpperCase();
  const isFxInv = normFxCur !== baseCur && Number(fxTotalAmount) > 0 && Number(fxRate) > 0;
  const cleanFxRate = isFxInv ? roundLYD(Number(fxRate), 4) : 1;
  const cleanFxTotal = isFxInv ? roundFX(Number(fxTotalAmount), normFxCur, state) : 0;

  const sub = isFxInv ? convertFXToBase(cleanFxTotal, cleanFxRate, state) : roundBase(clampNonNegative(subtotal), state);
  const delFee = roundBase(clampNonNegative(deliveryFee), state);
  const total = roundBase(addLYD(sub, delFee), state);
  const rawPaid = isFxInv && Number(fxInitialPaid) > 0 && !(Number(initialPaid) > 0)
    ? convertFXToBase(roundFX(Number(fxInitialPaid), normFxCur, state), cleanFxRate, state)
    : initialPaid;
  const paid = roundLYD(Math.min(total, clampNonNegative(rawPaid)), 3);
  const itemCogs = roundLYD(clampNonNegative(cogs), 3);

  const cleanFxPaid = isFxInv
    ? (Number(fxInitialPaid) > 0 ? roundFX(Number(fxInitialPaid), normFxCur) : roundFX(paid / cleanFxRate, normFxCur))
    : 0;
  const cleanFxRem = isFxInv ? roundFX(Math.max(0, cleanFxTotal - cleanFxPaid), normFxCur) : 0;

  const status = paid <= 0 ? 'unpaid' : paid >= total ? 'paid' : 'partial';
  const invoiceId = generateUUID();
  const invoiceNo = nextInvoiceNo(state);

  const invoice = {
    id: invoiceId,
    invoiceNo,
    orderId,
    customer: String(customerName || 'زبونة').trim(),
    phone: String(customerPhone || '').trim(),
    item: String(item || '').trim(),
    subtotal: sub,
    deliveryFee: delFee,
    amount: total,
    total,
    paid,
    remaining: subLYD(total, paid),
    cogs: itemCogs,
    payMethod: payMethod || 'cod',
    status,
    date,
    ...(isFxInv ? {
      baseCurrency: baseCur,
      fxCurrency: normFxCur,
      fxRate: cleanFxRate,
      fxTotalAmount: cleanFxTotal,
      fxPaidAmount: cleanFxPaid,
      fxRemainingAmount: cleanFxRem,
      fxVarianceTotalLYD: 0,
    } : {}),
    createdAt: new Date().toISOString(),
  };

  state.invoices.unshift(invoice);

  // تسجيل قيد الإيراد + قيد تكلفة البضاعة المباعة (COGS)
  const revKey = orderId ? `rev:order:${orderId}` : `rev:inv:${invoiceId}`;
  addLedgerEntry(state, {
    entryType: 'revenue',
    category: 'مبيعات',
    title: `فاتورة ${invoiceNo} — ${invoice.customer}`,
    amount: sub,
    direction: 'credit',
    referenceType: 'invoice',
    referenceId: invoiceId,
    idempotencyKey: revKey,
    date,
  });

  if (itemCogs > 0) {
    addLedgerEntry(state, {
      entryType: 'cogs',
      category: 'تكلفة بضاعة مباعة',
      title: `تكلفة مبيعات ${invoiceNo}`,
      amount: itemCogs,
      direction: 'debit',
      referenceType: 'invoice',
      referenceId: invoiceId,
      idempotencyKey: orderId ? `cogs:order:${orderId}` : `cogs:inv:${invoiceId}`,
      date,
    });
  }

  // إذا وُجد مبلغ مدفوع عند الإصدار ولم يُسجّل كدفعة مسبقة على الطلبية
  if (paid > 0 && !orderId) {
    recordPayment(state, {
      invoiceId,
      amount: paid,
      type: paid >= total ? 'final' : 'partial',
      method: payMethod,
      date,
      note: 'تحصيل عند إصدار الفاتورة',
      skipInvoiceUpdate: true,
    });
  }

  appendAudit(state, {
    action: 'INVOICE_ISSUED',
    entityType: 'invoice',
    entityId: invoiceId,
    details: `إصدار فاتورة ${invoiceNo} بقيمة ${total.toFixed(3)} د.ل (مدفوع ${paid.toFixed(3)} د.ل)`,
  });

  if (total > 0) {
    const invLines = [
      { accountCode: '1130', debitLYD: total, title: `فاتورة مبيعات ${invoiceNo}` },
      { accountCode: '4100', creditLYD: total, title: `إيراد فاتورة ${invoiceNo}` },
    ];
    if (itemCogs > 0) {
      invLines.push({ accountCode: '5110', debitLYD: itemCogs, title: `تكلفة مبيعات ${invoiceNo}` });
      invLines.push({ accountCode: '1200', creditLYD: itemCogs, title: `صرف مخزون ${invoiceNo}` });
    }
    postBalancedJournalBatch(state, {
      entryDate: date,
      sourceType: 'sale',
      sourceId: invoiceId,
      description: `فاتورة مبيعات ${invoiceNo}`,
      idempotencyKey: `jb:inv:${invoiceId}`,
      lines: invLines,
    });
  }
  return { duplicated: false, invoice };
}

/**
 * تسجيل دفعة (عربون / دفعة جزئية / تحصيل نهائي / استرجاع مبلغ)
 */
export function recordPayment(state, { orderId = null, invoiceId = null, amount = 0, type = 'partial', method = 'cod', date = todayISO(), note = '', skipInvoiceUpdate = false, fxPayAmount = 0, settlementFxRate = 0 }) {
  if (!orderId && !invoiceId) {
    throw new Error('يجب تحديد الفاتورة أو الطلبية المرتبطة بالدفعة');
  }
  const matchedInv = (state.invoices || []).find(
    (i) => (invoiceId && (i.id === invoiceId || i.invoiceNo === invoiceId)) || (orderId && i.orderId === orderId)
  );
  const baseCur = getBaseCurrency(state);
  const invBaseCur = matchedInv?.baseCurrency || baseCur;
  const isFxCollection = Boolean(
    type !== 'refund' && !skipInvoiceUpdate && matchedInv &&
    matchedInv.fxCurrency && matchedInv.fxCurrency !== invBaseCur &&
    Number(matchedInv.fxRate) > 0 && Number(settlementFxRate) > 0
  );
  let fxCollectMeta = null;
  let amt = roundLYD(clampNonNegative(amount), 3);
  let cashCollectLYD = amt;
  let arFxVarianceLYD = 0;

  if (isFxCollection) {
    const cur = matchedInv.fxCurrency;
    const fxRem = roundFX(Number(matchedInv.fxRemainingAmount || 0), cur);
    const fxPay = Number(fxPayAmount) > 0 ? roundFX(Number(fxPayAmount), cur) : fxRem;
    if (fxPay <= 0) throw new Error('أدخل مبلغ التحصيل بالعملة الأجنبية');
    if (fxPay > roundFX(fxRem + 0.001, cur)) {
      throw new Error(`مبلغ التحصيل (${fxPay} ${cur}) يتجاوز المتبقي على الفاتورة (${fxRem} ${cur})`);
    }
    const cleanSettleRate = roundLYD(Number(settlementFxRate), 3);
    const invNetRem = roundLYD(Math.max(0, subLYD(roundLYD(matchedInv.total ?? matchedInv.amount ?? 0, 3) - roundLYD(matchedInv.returnedAmount ?? 0, 3), roundLYD(matchedInv.paid || 0, 3))), 3);
    const isFullFx = Math.abs(fxPay - fxRem) < 0.001;
    amt = isFullFx ? invNetRem : Math.min(invNetRem, convertFXToBase(fxPay, matchedInv.fxRate, state));
    cashCollectLYD = convertFXToBase(fxPay, cleanSettleRate, state);
    // في ذمم العملاء (1130): تحصيل دنانير أكثر = ربح فرق عملة (موجب -> 4220)، تحصيل دنانير أقل = خسارة فرق عملة (سالب -> 5250)
    arFxVarianceLYD = roundLYD(subLYD(cashCollectLYD, amt), 3);
    fxCollectMeta = {
      fxCurrency: cur,
      fxPayAmount: fxPay,
      bookingFxRate: matchedInv.fxRate,
      settlementFxRate: cleanSettleRate,
      bookLYD: amt,
      actualLYD: cashCollectLYD,
      fxVarianceLYD: arFxVarianceLYD,
    };
  }
  if (amt <= 0) throw new Error('مبلغ الدفعة يجب أن يكون أكبر من صفر');
  if (invoiceId && !matchedInv) {
    throw new Error('الفاتورة غير موجودة');
  }
  const ord = orderId ? (state.bookings || []).find((b) => b.id === orderId) : null;
  if (orderId && !ord) {
    throw new Error('الطلبية غير موجودة');
  }

  // التحقق الصارم من الحالة وسقف المتبقي لمنع التحصيل الزائد (STEP 08 + STEP 12B / MBV5-P1-02)
  if (!skipInvoiceUpdate && matchedInv) {
    const invGrossTotal = roundLYD(matchedInv.total ?? matchedInv.amount ?? 0, 3);
    const invReturned = roundLYD(matchedInv.returnedAmount ?? 0, 3);
    const invTotal = roundLYD(Math.max(0, subLYD(invGrossTotal, invReturned)), 3);
    const invPaid = roundLYD(matchedInv.paid || 0, 3);
    if (type === 'refund') {
      if (amt > invPaid) {
        throw new Error(`مبلغ الاسترداد (${amt.toFixed(3)} د.ل) يتجاوز المدفوع على الفاتورة (${invPaid.toFixed(3)} د.ل)`);
      }
    } else {
      if (['void', 'refunded'].includes(matchedInv.status)) {
        throw new Error('لا يمكن تسجيل دفعة على فاتورة ملغاة أو مسترجعة');
      }
      const invRemaining = roundLYD(Math.max(0, subLYD(invTotal, invPaid)), 3);
      if (invRemaining <= 0 || matchedInv.status === 'paid') {
        throw new Error('الفاتورة مدفوعة بالكامل بالفعل');
      }
      if (amt > invRemaining) {
        throw new Error(`مبلغ التحصيل (${amt.toFixed(3)} د.ل) يتجاوز المتبقي على الفاتورة (${invRemaining.toFixed(3)} د.ل)`);
      }
    }
  }

  if (ord) {
    const ordTotal = addLYD(ord.total || 0, ord.deliveryFee || 0);
    const ordPaid = roundLYD(ord.paid ?? ord.deposit ?? 0, 3);
    if (type === 'refund') {
      if (amt > ordPaid) {
        throw new Error(`مبلغ الاسترداد (${amt.toFixed(3)} د.ل) يتجاوز المدفوع على الطلبية (${ordPaid.toFixed(3)} د.ل)`);
      }
    } else {
      if (['cancelled', 'returned'].includes(ord.status)) {
        throw new Error('لا يمكن تسجيل دفعة على طلبية ملغاة أو مرتجعة');
      }
      const ordRemaining = roundLYD(Math.max(0, subLYD(ordTotal, ordPaid)), 3);
      if (ordRemaining <= 0) {
        throw new Error('الطلبية مدفوعة بالكامل بالفعل');
      }
      if (amt > ordRemaining) {
        throw new Error(`مبلغ التحصيل (${amt.toFixed(3)} د.ل) يتجاوز المتبقي على الطلبية (${ordRemaining.toFixed(3)} د.ل)`);
      }
    }
  }

  const resolvedInvoiceId = matchedInv ? matchedInv.id : invoiceId;

  state.payments = state.payments || [];
  const payment = {
    id: generateUUID(),
    orderId,
    invoiceId: resolvedInvoiceId,
    type, // deposit | partial | final | refund
    method: method || 'cod',
    amount: cashCollectLYD,
    bookAmountLYD: amt,
    fxVarianceLYD: arFxVarianceLYD,
    ...(fxCollectMeta || {}),
    date,
    note,
    createdAt: new Date().toISOString(),
  };
  state.payments.unshift(payment);

  // تحديث الطلبية المرتبطة إن وُجدت
  if (orderId) {
    const ord = (state.bookings || []).find((b) => b.id === orderId);
    if (ord) {
      if (type === 'refund') {
        ord.paid = roundLYD(Math.max(0, subLYD(ord.paid || ord.deposit || 0, amt)), 3);
      } else {
        ord.paid = addLYD(ord.paid || ord.deposit || 0, amt);
        if (type === 'deposit') {
          ord.deposit = addLYD(ord.deposit || 0, amt);
        }
      }
    }
  }

  // تحديث الفاتورة المرتبطة إن وُجدت (مراعاة المرتجعات الجزئية returnedAmount — STEP 12B)
  if (!skipInvoiceUpdate && matchedInv) {
    const invNetTotal = roundLYD(Math.max(0, subLYD(matchedInv.total ?? matchedInv.amount ?? 0, matchedInv.returnedAmount ?? 0)), 3);
    if (type === 'refund') {
      matchedInv.paid = roundLYD(Math.max(0, subLYD(matchedInv.paid || 0, amt)), 3);
      matchedInv.remaining = roundLYD(Math.max(0, subLYD(invNetTotal, matchedInv.paid)), 3);
      matchedInv.status = matchedInv.paid <= 0
        ? (invNetTotal > 0 && (matchedInv.returnedAmount ?? 0) > 0 ? 'unpaid' : 'refunded')
        : 'partial';
    } else {
      matchedInv.paid = roundLYD(Math.min(invNetTotal, addLYD(matchedInv.paid || 0, amt)), 3);
      matchedInv.remaining = roundLYD(Math.max(0, subLYD(invNetTotal, matchedInv.paid)), 3);
      matchedInv.status = invNetTotal <= 0 ? 'refunded' : matchedInv.paid >= invNetTotal ? 'paid' : 'partial';
      if (fxCollectMeta) {
        matchedInv.fxPaidAmount = roundFX((matchedInv.fxPaidAmount || 0) + fxCollectMeta.fxPayAmount, fxCollectMeta.fxCurrency);
        matchedInv.fxRemainingAmount = roundFX(Math.max(0, (matchedInv.fxTotalAmount || 0) - matchedInv.fxPaidAmount), fxCollectMeta.fxCurrency);
        matchedInv.fxVarianceTotalLYD = roundLYD((matchedInv.fxVarianceTotalLYD || 0) + arFxVarianceLYD, 3);
      }
    }
  }

  // قيد التدفق النقدي
  addLedgerEntry(state, {
    entryType: type === 'refund' ? 'refund' : 'cash_in',
    category: type === 'deposit' ? 'عربون' : type === 'refund' ? 'استرجاع نقدي' : 'تحصيل مبيعات',
    title: note || (type === 'deposit' ? 'استلام عربون' : type === 'refund' ? 'رد مبلغ للزبونة' : 'تحصيل دفعة'),
    amount: cashCollectLYD,
    direction: type === 'refund' ? 'debit' : 'credit',
    referenceType: 'payment',
    referenceId: payment.id,
    idempotencyKey: `pay:${payment.id}`,
    method: payment.method,
    date,
  });

  appendAudit(state, {
    action: type === 'refund' ? 'PAYMENT_REFUNDED' : 'PAYMENT_RECORDED',
    entityType: 'payment',
    entityId: payment.id,
    details: `${type} بمبلغ ${amt.toFixed(3)} د.ل (${method})`,
  });

  if (amt > 0) {
    const payAcct = resolveAccountForOperation(state, method || 'cash', '1110');
    const payLines = type === 'refund'
      ? [
        { accountCode: '4120', debitLYD: amt, title: `رد نقدي للعميل (${payment.id})` },
        { accountCode: payAcct, creditLYD: amt, title: `صرف رد نقدي (${method})` },
      ]
      : [
        { accountCode: payAcct, debitLYD: cashCollectLYD, title: `تحصيل دفعة (${method})` },
        { accountCode: '1130', creditLYD: amt, title: `سداد ذمة عميل (${payment.id})` },
        ...(arFxVarianceLYD > 0 ? [{ accountCode: resolveAccountForOperation(state, 'fx_gain', '4220'), creditLYD: arFxVarianceLYD, title: `ربح فروق عملة تحصيل (${fxCollectMeta?.fxCurrency || ''})` }] : []),
        ...(arFxVarianceLYD < 0 ? [{ accountCode: resolveAccountForOperation(state, 'fx_loss', '5250'), debitLYD: roundLYD(Math.abs(arFxVarianceLYD), 3), title: `خسارة فروق عملة تحصيل (${fxCollectMeta?.fxCurrency || ''})` }] : []),
      ];
    postBalancedJournalBatch(state, {
      entryDate: date,
      sourceType: 'payment',
      sourceId: payment.id,
      description: `${type} بمبلغ ${amt.toFixed(3)} د.ل (${method})`,
      idempotencyKey: `jb:pay:${payment.id}`,
      lines: payLines,
    });
  }
  return payment;
}

/**
 * تسجيل مصروف تشغيلي (يميز بين المصاريف التشغيلية OpEx ومشتريات المخزون)
 */
export function recordExpense(state, { title, amount, category = 'أخرى', isInventoryPurchase = false, method = 'cash', date = todayISO() }) {
  const cleanTitle = String(title || '').trim();
  const amt = roundLYD(clampNonNegative(amount), 3);
  if (!cleanTitle || amt <= 0) throw new Error('يرجى إدخال بيان المصروف ومبلغ صحيح أكبر من صفر');

  state.expenses = state.expenses || [];
  const exp = {
    id: generateUUID(),
    title: cleanTitle,
    amount: amt,
    cat: category,
    isInventoryPurchase: Boolean(isInventoryPurchase),
    date,
    createdAt: new Date().toISOString(),
  };
  state.expenses.unshift(exp);

  addLedgerEntry(state, {
    entryType: isInventoryPurchase ? 'purchase' : 'opex',
    category,
    title: cleanTitle,
    amount: amt,
    direction: 'debit',
    referenceType: 'expense',
    referenceId: exp.id,
    idempotencyKey: `exp:${exp.id}`,
    date,
  });

  addLedgerEntry(state, {
    entryType: 'cash_out',
    category,
    title: `صرف نقدي: ${cleanTitle}`,
    amount: amt,
    direction: 'debit',
    referenceType: 'expense',
    referenceId: exp.id,
    idempotencyKey: `cashout:exp:${exp.id}`,
    method: method || 'cash',
    date,
  });

  appendAudit(state, {
    action: 'EXPENSE_RECORDED',
    entityType: 'expense',
    entityId: exp.id,
    details: `${cleanTitle} — ${amt.toFixed(3)} د.ل (${category})`,
  });

  if (!isInventoryPurchase && amt > 0) {
    const cashAcct = resolveAccountForOperation(state, method || 'cash', '1110');
    const expAcct = resolveAccountForOperation(state, 'operating_expense', '5240');
    postBalancedJournalBatch(state, {
      entryDate: date,
      sourceType: 'expense',
      sourceId: exp.id,
      description: `مصروف تشغيلي: ${cleanTitle}`,
      idempotencyKey: `jb:exp:${exp.id}`,
      lines: [
        { accountCode: expAcct, debitLYD: amt, title: cleanTitle },
        { accountCode: cashAcct, creditLYD: amt, title: `صرف: ${cleanTitle}` },
      ],
    });
  }
  return exp;
}

/**
 * تسجيل مرتجع مبيعات (يخصم من الإيراد الصافي ويصدر قيد رد نقدي إن لزم)
 */
export function recordReturn(state, { orderId = null, invoiceId = null, amount, cogsToReverse = 0, refundCash = true, method = 'cod', reason = 'مرتجع عميل', date = todayISO() }) {
  const amt = roundLYD(clampNonNegative(amount), 3);
  if (amt <= 0) throw new Error('مبلغ المرتجع غير صالح');
  if (!orderId && !invoiceId) {
    throw new Error('يجب تحديد الفاتورة أو الطلبية المرتبطة بالمرتجع');
  }

  const inv = (state.invoices || []).find(
    (i) => (invoiceId && (i.id === invoiceId || i.invoiceNo === invoiceId)) || (orderId && i.orderId === orderId)
  );
  if (invoiceId && !inv) {
    throw new Error('الفاتورة غير موجودة');
  }
  const ord = orderId ? (state.bookings || []).find((b) => b.id === orderId) : null;
  if (orderId && !ord) {
    throw new Error('الطلبية غير موجودة');
  }
  if (inv && ['void', 'refunded'].includes(inv.status)) {
    throw new Error('لا يمكن تسجيل مرتجع على فاتورة ملغاة أو مسترجعة بالكامل');
  }
  if (ord && ord.status === 'cancelled') {
    throw new Error('لا يمكن تسجيل مرتجع لطلبية ملغاة');
  }

  state.returns = state.returns || [];
  const priorReturned = sumLYD(
    state.returns
      .filter((r) => (inv && r.invoiceId === inv.id) || (orderId && r.orderId === orderId))
      .map((r) => r.amount || 0)
  );

  const baseTotal = inv
    ? roundLYD(inv.total ?? inv.amount ?? 0, 3)
    : addLYD(ord.total || 0, ord.deliveryFee || 0);
  const returnableCap = roundLYD(Math.max(0, subLYD(baseTotal, priorReturned)), 3);
  if (returnableCap <= 0 || amt > returnableCap) {
    throw new Error(`مبلغ المرتجع (${amt.toFixed(3)} د.ل) يتجاوز المتاح للاسترجاع (${returnableCap.toFixed(3)} د.ل)`);
  }

  const resolvedInvoiceId = inv ? inv.id : invoiceId;
  const newReturnedTotal = addLYD(priorReturned, amt);
  const netBillable = roundLYD(Math.max(0, subLYD(baseTotal, newReturnedTotal)), 3);

  const ret = {
    id: generateUUID(),
    orderId,
    invoiceId: resolvedInvoiceId,
    amount: amt,
    cogsReversed: roundLYD(clampNonNegative(cogsToReverse), 3),
    reason,
    date,
    createdAt: new Date().toISOString(),
  };
  state.returns.unshift(ret);

  let cashToRefund = 0;
  if (inv) {
    const currentPaid = roundLYD(inv.paid || 0, 3);
    cashToRefund = refundCash
      ? roundLYD(Math.min(amt, Math.max(0, subLYD(currentPaid, netBillable))), 3)
      : 0;
    if (cashToRefund > 0) {
      recordPayment(state, {
        orderId,
        invoiceId: inv.id,
        amount: cashToRefund,
        type: 'refund',
        method,
        date,
        note: `مرتجع: ${reason}`,
        skipInvoiceUpdate: true,
      });
    }
    inv.paid = roundLYD(Math.max(0, subLYD(currentPaid, cashToRefund)), 3);
    inv.returnedAmount = newReturnedTotal;
    inv.remaining = roundLYD(Math.max(0, subLYD(netBillable, inv.paid)), 3);
    inv.status = netBillable <= 0
      ? 'refunded'
      : inv.remaining <= 0
        ? 'paid'
        : inv.paid > 0
          ? 'partial'
          : 'unpaid';
  } else if (ord) {
    const ordPaid = roundLYD(ord.paid ?? ord.deposit ?? 0, 3);
    cashToRefund = refundCash
      ? roundLYD(Math.min(amt, Math.max(0, subLYD(ordPaid, netBillable))), 3)
      : 0;
    if (cashToRefund > 0) {
      recordPayment(state, {
        orderId,
        invoiceId: null,
        amount: cashToRefund,
        type: 'refund',
        method,
        date,
        note: `مرتجع: ${reason}`,
        skipInvoiceUpdate: true,
      });
    }
  }

  appendAudit(state, {
    action: 'RETURN_RECORDED',
    entityType: 'return',
    entityId: ret.id,
    details: `مرتجع بقيمة ${amt.toFixed(3)} د.ل (رد نقدي ${cashToRefund.toFixed(3)} د.ل) — ${reason}`,
  });

  return ret;
}

/**
 * تسجيل دين (للمشروع أو على المشروع) أو أصل/التزام
 */
export function recordDebtOrBalanceItem(state, { kind, party, amount, dueDate = '', note = '' }) {
  const amt = roundLYD(clampNonNegative(amount), 3);
  if (!party || amt <= 0) throw new Error('أدخل اسم الطرف والمبلغ');
  state.balanceItems = state.balanceItems || [];
  const rec = {
    id: generateUUID(),
    kind,
    party: String(party).trim(),
    amount: amt,
    paid: 0,
    dueDate,
    note,
    status: 'open',
    createdAt: new Date().toISOString(),
  };
  state.balanceItems.unshift(rec);
  appendAudit(state, {
    action: 'BALANCE_ITEM_ADDED',
    entityType: kind,
    entityId: rec.id,
    details: `${party}: ${amt.toFixed(3)} د.ل`,
  });
  return rec;
}

/**
 * حساب القوائم والتقارير المالية الدقيقة (الأرباح والخسائر + التدفق النقدي + الذمم + الأصول والالتزامات)
 */
export function computeFinancialSummary(state, { fromDate = null, toDate = null } = {}) {
  const inRange = (d) => {
    if (!d) return true;
    const ds = String(d).slice(0, 10);
    if (fromDate && ds < fromDate) return false;
    if (toDate && ds > toDate) return false;
    return true;
  };

  const invoices = (state.invoices || []).filter((i) => i.status !== 'void' && inRange(i.date));
  const returns = (state.returns || []).filter((r) => inRange(r.date));
  const expenses = (state.expenses || []).filter((e) => inRange(e.date));
  const payments = (state.payments || []).filter((p) => inRange(p.date));
  const activeOrders = (state.bookings || []).filter((b) => !['delivered', 'cancelled', 'returned'].includes(b.status));

  const grossRevenue = sumLYD(invoices.map((i) => i.subtotal ?? i.amount ?? 0));
  const returnsTotal = sumLYD(returns.map((r) => r.amount ?? 0));
  const netRevenue = roundLYD(Math.max(0, subLYD(grossRevenue, returnsTotal)), 3);

  const grossCogs = sumLYD(invoices.map((i) => i.cogs ?? 0));
  const reversedCogs = sumLYD(returns.map((r) => r.cogsReversed ?? 0));
  const cogs = roundLYD(Math.max(0, subLYD(grossCogs, reversedCogs)), 3);

  const grossProfit = subLYD(netRevenue, cogs);
  const grossMarginPct = pctLYD(grossProfit, netRevenue, 2);

  const operatingExpenses = sumLYD(expenses.filter((e) => !e.isInventoryPurchase).map((e) => e.amount));
  const inventoryPurchases = sumLYD(expenses.filter((e) => e.isInventoryPurchase).map((e) => e.amount));

  const netProfit = subLYD(grossProfit, operatingExpenses);
  const netMarginPct = pctLYD(netProfit, netRevenue, 2);

  const cashInPayments = sumLYD(payments.filter((p) => p.type !== 'refund').map((p) => p.amount));
  const legacyPaidWithoutPayments = payments.length === 0
    ? sumLYD(invoices.map((i) => i.paid ?? i.amount ?? 0))
    : 0;
  const totalCashIn = addLYD(cashInPayments, legacyPaidWithoutPayments);
  const cashRefunds = sumLYD(payments.filter((p) => p.type === 'refund').map((p) => p.amount));
  const cashExpenses = sumLYD(expenses.map((e) => e.amount));
  const totalCashOut = addLYD(cashRefunds, cashExpenses);
  const availableCash = subLYD(totalCashIn, totalCashOut);

  const unpaidInvoices = sumLYD(
    invoices
      .filter((i) => i.status !== 'paid' && i.status !== 'refunded')
      .map((i) => i.remaining ?? Math.max(0, subLYD(i.total ?? i.amount ?? 0, addLYD(i.paid ?? 0, i.returnedAmount ?? 0))))
  );
  const pendingOrdersReceivable = sumLYD(
    activeOrders.map((b) => {
      const orderTotal = addLYD(b.total || 0, b.deliveryFee || 0);
      const orderPaid = b.paid ?? b.deposit ?? 0;
      return Math.max(0, subLYD(orderTotal, orderPaid));
    })
  );
  const receivables = addLYD(unpaidInvoices, pendingOrdersReceivable);

  const codTotal = sumLYD(invoices.filter((i) => !i.payMethod || i.payMethod === 'cod').map((i) => i.total ?? i.amount ?? 0));
  const transferTotal = sumLYD(invoices.filter((i) => i.payMethod === 'transfer').map((i) => i.total ?? i.amount ?? 0));

  const inventoryAssetValue = sumLYD((state.inventory || []).map((i) => roundLYD((Number(i.qty) || 0) * (Number(i.unitCost) || 0), 3)));
  const balanceItems = state.balanceItems || [];
  const otherAssets = sumLYD(balanceItems.filter((x) => x.kind === 'asset' || x.kind === 'receivable_debt').map((x) => subLYD(x.amount, x.paid || 0)));
  const liabilities = sumLYD(balanceItems.filter((x) => x.kind === 'liability' || x.kind === 'payable_debt').map((x) => subLYD(x.amount, x.paid || 0)));
  const totalAssets = sumLYD([Math.max(0, availableCash), inventoryAssetValue, receivables, otherAssets]);

  const weeklySeries = buildRealWeeklySeries(invoices, expenses);

  const invValuation = computeBalanceSheetInventoryValuation(state);
  return {
    grossRevenue,
    returnsTotal,
    netRevenue,
    cogs,
    grossProfit,
    grossMarginPct,
    operatingExpenses,
    inventoryPurchases,
    netProfit,
    netMarginPct,
    totalCashIn,
    totalCashOut,
    availableCash,
    receivables,
    unpaidInvoices,
    pendingOrdersReceivable,
    codTotal,
    transferTotal,
    inventoryAssetValue,
    inventoryItemsAssetValue: invValuation.inventoryItemsAssetValue,
    variantsAssetValue: invValuation.variantsAssetValue,
    totalInventoryAssetValue: invValuation.totalInventoryAssetValue,
    totalAssets,
    liabilities,
    equity: subLYD(totalAssets, liabilities),
    weeklySeries,
  };
}

function buildRealWeeklySeries(invoices, expenses) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const weeks = [
    { label: 'قبل 3 أسابيع', sales: 0, expenses: 0 },
    { label: 'قبل أسبوعين', sales: 0, expenses: 0 },
    { label: 'الأسبوع الماضي', sales: 0, expenses: 0 },
    { label: 'هذا الأسبوع', sales: 0, expenses: 0 },
  ];

  const bucketOf = (iso) => {
    if (!iso) return -1;
    const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    const diffDays = Math.floor((today - dt) / 86400000);
    if (diffDays < 0 || diffDays >= 28) return -1;
    return 3 - Math.floor(diffDays / 7);
  };

  for (const inv of invoices) {
    const idx = bucketOf(inv.date);
    if (idx >= 0) weeks[idx].sales = addLYD(weeks[idx].sales, inv.subtotal ?? inv.amount ?? 0);
  }
  for (const exp of expenses) {
    const idx = bucketOf(exp.date);
    if (idx >= 0) weeks[idx].expenses = addLYD(weeks[idx].expenses, exp.amount ?? 0);
  }
  return weeks;
}

/**
 * تصدير التقرير المالي بصيغة CSV متوافقة مع Excel بالعربية (UTF-8 BOM)
 */
export function exportFinancialCSV(state) {
  const summary = computeFinancialSummary(state);
  const lines = [
    ['البند', 'المبلغ (د.ل)'].join(','),
    ['إجمالي الإيرادات', summary.grossRevenue.toFixed(3)].join(','),
    ['المرتجعات', summary.returnsTotal.toFixed(3)].join(','),
    ['صافي الإيرادات', summary.netRevenue.toFixed(3)].join(','),
    ['تكلفة البضاعة المباعة (COGS)', summary.cogs.toFixed(3)].join(','),
    ['الربح الإجمالي', summary.grossProfit.toFixed(3)].join(','),
    ['المصاريف التشغيلية', summary.operatingExpenses.toFixed(3)].join(','),
    ['صافي الربح', summary.netProfit.toFixed(3)].join(','),
    ['النقد المتاح (التدفق النقدي)', summary.availableCash.toFixed(3)].join(','),
    ['المبالغ غير المحصّلة (الذمم)', summary.receivables.toFixed(3)].join(','),
    '',
    ['رقم الفاتورة', 'الزبونة', 'البيان', 'الإجمالي (د.ل)', 'المدفوع (د.ل)', 'المتبقي (د.ل)', 'التكلفة (د.ل)', 'الحالة', 'التاريخ'].join(','),
    ...(state.invoices || []).map((i) => {
      const safeCsvCell = (v) => {
        const raw = String(v ?? '');
        const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
        return `"${neutralized.replace(/"/g, '""')}"`;
      };
      return [
        safeCsvCell(i.invoiceNo || i.id),
        safeCsvCell(i.customer || ''),
        safeCsvCell(i.item || ''),
        roundLYD(i.total ?? i.amount, 3).toFixed(3),
        roundLYD(i.paid ?? 0, 3).toFixed(3),
        roundLYD(i.remaining ?? 0, 3).toFixed(3),
        roundLYD(i.cogs ?? 0, 3).toFixed(3),
        safeCsvCell(i.status || 'paid'),
        safeCsvCell(i.date || ''),
      ].join(',');
    }),
  ];
  return '\uFEFF' + lines.join('\n');
}
