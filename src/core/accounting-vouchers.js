/**
 * STEP 112 — محرك المحاسبة المتكامل لمنظومة «قيد — QAYD»
 * - بوابة الترحيل الموحّدة: تاريخ قفل الفترة (Period Lock Date) + آلة الحالات (FSM: draft/posted/reversed)
 * - سلسلة تجزئة SHA-256 لمنع التلاعب بالقيود (Tamper-Evident Hash Chain)
 * - مراكز التكلفة (Cost Centers)
 * - سندات القبض والصرف متعددة العملات مع توزيع تلقائي على الفواتير بالأقدمية (FIFO)
 * - القيد الافتتاحي والقيد اليومي اليدوي + دفتر اليومية المفلتر
 * - أرصدة الحسابات (موحد بالدينار / مفصل بكل عملة) + شجرة دليل الحسابات بجمع تصاعدي (Bottom-Up DFS)
 * - سند تعديل الجرد المخزني (4210 فائض الجرد / 5120 عجز وتلف الجرد)
 * - تصنيف الأطراف الموسّع (courier / fulfillment / sales_rep) وحساب عمولات المناديب
 */

import crypto from 'node:crypto';
import { roundLYD, toMilliemes, fromMilliemes, generateUUID, todayISO } from './money.js';
import {
  seedDefaultChartOfAccounts,
  postBalancedJournalBatch,
  reverseJournalBatch,
  resolveAccountForOperation,
} from './coa.js';
import { appendAudit } from './finance.js';
import { recordStockMovement } from './inventory.js';

export const VALID_CURRENCIES = Object.freeze(['LYD', 'USD', 'EUR']);
export const VALID_PARTNER_KINDS = Object.freeze(['customer', 'supplier', 'courier', 'fulfillment', 'sales_rep']);

export const DEFAULT_COST_CENTERS = Object.freeze([
  { id: 'CC-MAIN', code: 'CC-01', nameAr: 'الفرع الرئيسي', isActive: true },
  { id: 'CC-ONLINE', code: 'CC-02', nameAr: 'المتجر الإلكتروني والتوصيل', isActive: true },
  { id: 'CC-WHOLESALE', code: 'CC-03', nameAr: 'مبيعات الجملة والمناديب', isActive: true },
]);

function createAccError(code, message, statusCode = 422) {
  const err = new Error(message || code);
  err.code = code;
  err.statusCode = statusCode;
  return err;
}

export function ensureAccountingState(state) {
  if (!state || typeof state !== 'object') {
    throw createAccError('INVALID_STATE', 'حالة المشروع غير صالحة', 400);
  }
  seedDefaultChartOfAccounts(state);
  if (!state.accountingSettings || typeof state.accountingSettings !== 'object') {
    state.accountingSettings = {
      lockDate: null,
      costCenters: DEFAULT_COST_CENTERS.map((c) => ({ ...c })),
    };
  }
  if (!Array.isArray(state.accountingSettings.costCenters) || state.accountingSettings.costCenters.length === 0) {
    state.accountingSettings.costCenters = DEFAULT_COST_CENTERS.map((c) => ({ ...c }));
  }
  if (!Array.isArray(state.journalBatches)) state.journalBatches = [];
  if (!Array.isArray(state.ledger)) state.ledger = [];
  if (!Array.isArray(state.accountingVouchers)) state.accountingVouchers = [];
  if (!Array.isArray(state.stockAdjustments)) state.stockAdjustments = [];
  if (!Array.isArray(state.extendedPartners)) state.extendedPartners = [];
  if (!Array.isArray(state.invoices)) state.invoices = [];
  if (!Array.isArray(state.purchases)) state.purchases = [];
  if (!Array.isArray(state.customers)) state.customers = [];
  if (!Array.isArray(state.suppliers)) state.suppliers = [];
  return state;
}

/**
 * 1) بوابة تاريخ قفل الفترة المحاسبية (Period Lock Date Guard)
 */
export function assertValidISODate(dateStr, code = 'INVALID_ENTRY_DATE') {
  const clean = String(dateStr || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
    throw createAccError(code, `تاريخ غير صالح: ${dateStr} (الصيغة المطلوبة YYYY-MM-DD)`, 400);
  }
  const [y, m, d] = clean.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() + 1 !== m || dt.getUTCDate() !== d) {
    throw createAccError(code, `تاريخ تقويمي غير صحيح: ${clean}`, 400);
  }
  return clean;
}

export function assertPeriodOpen(state, entryDate) {
  ensureAccountingState(state);
  const lockDate = state.accountingSettings?.lockDate ? String(state.accountingSettings.lockDate).slice(0, 10) : null;
  const targetDate = assertValidISODate(entryDate || todayISO(), 'INVALID_ENTRY_DATE');
  if (lockDate && targetDate <= lockDate) {
    throw createAccError(
      'PERIOD_LOCKED',
      `الفترة المحاسبية مقفلة حتى تاريخ ${lockDate} ولا يمكن الترحيل أو العكس بتاريخ ${targetDate}`,
      409
    );
  }
  return true;
}

export function getAccountingSettings(state) {
  ensureAccountingState(state);
  return {
    lockDate: state.accountingSettings.lockDate || null,
    costCenters: state.accountingSettings.costCenters.map((c) => ({ ...c })),
  };
}

export function updateAccountingSettings(state, { lockDate, addCostCenter, costCenters, actorUserId = null } = {}) {
  ensureAccountingState(state);
  if (lockDate !== undefined) {
    if (lockDate === null || lockDate === '') {
      state.accountingSettings.lockDate = null;
    } else {
      const clean = String(lockDate).trim().slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
        throw createAccError('INVALID_LOCK_DATE', 'صيغة تاريخ إقفال الفترة يجب أن تكون YYYY-MM-DD', 400);
      }
      state.accountingSettings.lockDate = clean;
    }
  }
  if (Array.isArray(costCenters) && costCenters.length > 0) {
    state.accountingSettings.costCenters = costCenters.map((c, idx) => ({
      id: String(c.id || `CC-${idx + 1}`).trim(),
      code: String(c.code || `CC-${String(idx + 1).padStart(2, '0')}`).trim(),
      nameAr: String(c.nameAr || c.name || 'مركز تكلفة').trim(),
      isActive: c.isActive !== false,
    }));
  }
  if (addCostCenter && typeof addCostCenter === 'object') {
    const nameAr = String(addCostCenter.nameAr || addCostCenter.name || '').trim();
    if (!nameAr) throw createAccError('INVALID_COST_CENTER', 'اسم مركز التكلفة مطلوب', 400);
    const nextNum = state.accountingSettings.costCenters.length + 1;
    const id = String(addCostCenter.id || `CC-${generateUUID().slice(0, 6).toUpperCase()}`).trim();
    const code = String(addCostCenter.code || `CC-${String(nextNum).padStart(2, '0')}`).trim();
    if (state.accountingSettings.costCenters.some((c) => c.id === id || c.code === code)) {
      throw createAccError('DUPLICATE_COST_CENTER', 'مركز التكلفة موجود مسبقاً', 409);
    }
    state.accountingSettings.costCenters.push({ id, code, nameAr, isActive: true });
  }
  appendAudit(state, {
    action: 'ACCOUNTING_SETTINGS_UPDATED',
    entityType: 'accounting',
    entityId: 'settings',
    actorUserId,
    details: `lockDate=${state.accountingSettings.lockDate || 'none'}, costCenters=${state.accountingSettings.costCenters.length}`,
  });
  return getAccountingSettings(state);
}

/**
 * 2) سلسلة تجزئة SHA-256 للقيود المرحّلة (Tamper-Evident Ledger Hash Chain)
 */
export function computeBatchHash({ prevHash = 'GENESIS', batch, lines }) {
  const canonicalLines = (lines || [])
    .map((l) => `${l.accountCode}:${roundLYD(l.debitLYD || 0, 3).toFixed(3)}:${roundLYD(l.creditLYD || 0, 3).toFixed(3)}`)
    .sort()
    .join('|');
  const payload = [
    String(prevHash || 'GENESIS'),
    String(batch?.id || ''),
    String(batch?.entryNo || ''),
    String(batch?.entryDate || ''),
    String(batch?.sourceType || ''),
    String(batch?.currency || 'LYD'),
    String(roundLYD(batch?.exchangeRate || 1, 4).toFixed(4)),
    String(batch?.costCenterId || 'CC-MAIN'),
    String(batch?.description || ''),
    canonicalLines,
  ].join('::');
  return crypto.createHash('sha256').update(payload).digest('hex');
}

export function sealJournalBatchHash(state, built, { currency = 'LYD', exchangeRate = 1, foreignAmount = null, costCenterId = 'CC-MAIN' } = {}) {
  ensureAccountingState(state);
  const previousSealed = state.journalBatches.find((b) => b.id !== built.batch.id && b.entryHash);
  const prevHash = previousSealed ? previousSealed.entryHash : 'GENESIS';

  built.batch.currency = currency;
  built.batch.exchangeRate = roundLYD(exchangeRate, 4);
  built.batch.foreignAmount = foreignAmount !== null ? roundLYD(foreignAmount, 3) : built.totalDebit;
  built.batch.costCenterId = costCenterId || 'CC-MAIN';
  built.batch.fsmState = 'posted';
  built.batch.prevHash = prevHash;
  const entryHash = computeBatchHash({ prevHash, batch: built.batch, lines: built.lines });
  built.batch.entryHash = entryHash;

  for (const line of built.lines) {
    line.currency = currency;
    line.exchangeRate = roundLYD(exchangeRate, 4);
    line.costCenterId = costCenterId || 'CC-MAIN';
    line.foreignDebit = line.debitLYD > 0 ? roundLYD(line.debitLYD / exchangeRate, 3) : 0;
    line.foreignCredit = line.creditLYD > 0 ? roundLYD(line.creditLYD / exchangeRate, 3) : 0;
  }
  return entryHash;
}

export function verifyJournalHashChain(state) {
  ensureAccountingState(state);
  const linesByBatch = new Map();
  for (const l of state.ledger || []) {
    if (!l || !l.journalBatchId) continue;
    let arr = linesByBatch.get(l.journalBatchId);
    if (!arr) { arr = []; linesByBatch.set(l.journalBatchId, arr); }
    arr.push(l);
  }
  const sealed = [...state.journalBatches].reverse().filter((b) => Boolean(b.entryHash));
  let expectedPrev = 'GENESIS';
  for (const batch of sealed) {
    const lines = linesByBatch.get(batch.id) || [];
    if (batch.prevHash !== expectedPrev) {
      return { valid: false, totalSealed: sealed.length, brokenBatchId: batch.id, reason: 'PREV_HASH_MISMATCH' };
    }
    const recomputed = computeBatchHash({ prevHash: expectedPrev, batch, lines });
    if (recomputed !== batch.entryHash) {
      return { valid: false, totalSealed: sealed.length, brokenBatchId: batch.id, reason: 'ENTRY_HASH_TAMPERED' };
    }
    expectedPrev = batch.entryHash;
  }
  return { valid: true, totalSealed: sealed.length, brokenBatchId: null, headHash: expectedPrev };
}

function normalizeCurrency(currency) {
  const cur = String(currency || 'LYD').trim().toUpperCase();
  if (!VALID_CURRENCIES.includes(cur)) {
    throw createAccError('INVALID_CURRENCY', `العملة غير مدعومة: ${cur}`, 400);
  }
  return cur;
}

function computePartnerCurrencyBalances(state, { partnerId, partnerType = 'customer' }) {
  const byCurrency = { LYD: 0, USD: 0, EUR: 0 };
  if (partnerType === 'customer') {
    for (const inv of state.invoices || []) {
      if (!inv || inv.status === 'void' || inv.status === 'cancelled') continue;
      if (inv.customerId !== partnerId) continue;
      const cur = String(inv.currency || 'LYD').toUpperCase();
      const total = roundLYD(Number(inv.total ?? inv.totalLYD ?? 0), 3);
      const paid = roundLYD(Number(inv.paidAmount ?? 0), 3);
      const rem = roundLYD(Math.max(0, total - paid), 3);
      if (byCurrency[cur] === undefined) byCurrency[cur] = 0;
      byCurrency[cur] = roundLYD(byCurrency[cur] + rem, 3);
    }
  } else if (partnerType === 'supplier') {
    for (const pur of state.purchases || []) {
      if (!pur || pur.status === 'void' || pur.status === 'cancelled') continue;
      if (pur.supplierId !== partnerId) continue;
      const cur = String(pur.currency || 'LYD').toUpperCase();
      const total = roundLYD(Number(pur.total ?? pur.totalLYD ?? 0), 3);
      const paid = roundLYD(Number(pur.paidAmount ?? 0), 3);
      const rem = roundLYD(Math.max(0, total - paid), 3);
      if (byCurrency[cur] === undefined) byCurrency[cur] = 0;
      byCurrency[cur] = roundLYD(byCurrency[cur] + rem, 3);
    }
  }
  return byCurrency;
}

/**
 * 3) سند قبض متعدد العملات مع توزيع تلقائي على الفواتير بالأقدمية (FIFO)
 */
export function createReceiptVoucher(state, {
  customerId = null,
  customerName = '',
  treasuryAccountCode = '1110',
  creditAccountCode = '1130',
  amount,
  currency = 'LYD',
  exchangeRate = 1,
  entryDate = todayISO(),
  costCenterId = 'CC-MAIN',
  note = '',
  actorUserId = null,
  idempotencyKey = null,
} = {}) {
  ensureAccountingState(state);
  const cleanDate = String(entryDate || todayISO()).slice(0, 10);
  assertPeriodOpen(state, cleanDate);

  const cur = normalizeCurrency(currency);
  const rate = cur === 'LYD' ? 1 : roundLYD(Number(exchangeRate || 0), 4);
  if (!Number.isFinite(rate) || rate <= 0) {
    throw createAccError('INVALID_EXCHANGE_RATE', 'سعر الصرف يجب أن يكون أكبر من صفر', 400);
  }
  const cleanAmt = roundLYD(Number(amount || 0), 3);
  if (!Number.isFinite(cleanAmt) || cleanAmt <= 0) {
    throw createAccError('INVALID_AMOUNT', 'مبلغ سند القبض يجب أن يكون أكبر من صفر', 400);
  }
  const amountLYD = roundLYD(cleanAmt * rate, 3);

  if (String(treasuryAccountCode).trim() === String(creditAccountCode).trim()) {
    throw createAccError('SAME_DEBIT_CREDIT_ACCOUNT', 'لا يمكن أن يكون حساب الخزينة وحساب الطرف الدائن نفس الحساب', 422);
  }
  const beforeBalances = customerId ? computePartnerCurrencyBalances(state, { partnerId: customerId, partnerType: 'customer' }) : null;

  const voucherId = generateUUID();
  const voucherNo = `RV-${1000 + state.accountingVouchers.length + 1}`;
  const label = customerName || state.customers.find((c) => c.id === customerId)?.name || 'عميل';
  const desc = note ? `سند قبض ${voucherNo} (${label}): ${note}` : `سند قبض ${voucherNo} من ${label} (${cleanAmt} ${cur})`;

  // Atomic order (STEP 112-R2): post balanced JE FIRST so any idempotency/COA error leaves invoices untouched
  const built = postBalancedJournalBatch(state, {
    entryDate: cleanDate,
    sourceType: 'payment',
    sourceId: voucherId,
    description: desc,
    idempotencyKey: idempotencyKey || `rv:${voucherId}`,
    createdBy: actorUserId,
    lines: [
      { accountCode: treasuryAccountCode, debitLYD: amountLYD, creditLYD: 0, title: desc },
      { accountCode: creditAccountCode, debitLYD: 0, creditLYD: amountLYD, title: desc },
    ],
  });
  const entryHash = sealJournalBatchHash(state, built, { currency: cur, exchangeRate: rate, foreignAmount: cleanAmt, costCenterId });

  // Commit FIFO allocation across customer's open invoices in matching currency
  const allocations = [];
  let remainingToAllocate = cleanAmt;
  if (customerId) {
    const openInvoices = (state.invoices || [])
      .filter((inv) => {
        if (!inv || inv.status === 'void' || inv.status === 'cancelled') return false;
        if (inv.customerId !== customerId) return false;
        const invCur = String(inv.currency || 'LYD').toUpperCase();
        if (invCur !== cur) return false;
        const total = roundLYD(Number(inv.total ?? inv.totalLYD ?? 0), 3);
        const paid = roundLYD(Number(inv.paidAmount ?? 0), 3);
        return roundLYD(total - paid, 3) > 0;
      })
      .sort((a, b) => String(a.date || a.createdAt || '').localeCompare(String(b.date || b.createdAt || '')));

    for (const inv of openInvoices) {
      if (remainingToAllocate <= 0) break;
      const total = roundLYD(Number(inv.total ?? inv.totalLYD ?? 0), 3);
      const paidBefore = roundLYD(Number(inv.paidAmount ?? 0), 3);
      const owed = roundLYD(total - paidBefore, 3);
      const alloc = roundLYD(Math.min(owed, remainingToAllocate), 3);
      inv.paidAmount = roundLYD(paidBefore + alloc, 3);
      inv.remainingAmount = roundLYD(Math.max(0, total - inv.paidAmount), 3);
      inv.paymentStatus = inv.remainingAmount === 0 ? 'paid' : 'partial';
      remainingToAllocate = roundLYD(remainingToAllocate - alloc, 3);
      allocations.push({
        invoiceId: inv.id,
        invoiceNo: inv.invoiceNo || inv.number || inv.id,
        allocatedAmount: alloc,
        currency: cur,
        remainingAfter: inv.remainingAmount,
        statusAfter: inv.paymentStatus,
      });
    }
  }

  const afterBalances = customerId ? computePartnerCurrencyBalances(state, { partnerId: customerId, partnerType: 'customer' }) : null;

  const voucher = {
    id: voucherId,
    voucherNo,
    type: 'receipt',
    status: 'posted',
    entryDate: cleanDate,
    customerId,
    customerName: label,
    treasuryAccountCode,
    creditAccountCode,
    amount: cleanAmt,
    currency: cur,
    exchangeRate: rate,
    amountLYD,
    costCenterId,
    note: String(note || '').trim(),
    allocations,
    unallocatedAmount: remainingToAllocate,
    advanceCredit: remainingToAllocate,
    hasOverpayment: remainingToAllocate > 0,
    beforeBalances,
    afterBalances,
    journalBatchId: built.batch.id,
    entryNo: built.batch.entryNo,
    entryHash,
    createdAt: new Date().toISOString(),
  };
  state.accountingVouchers.unshift(voucher);
  appendAudit(state, { action: 'RECEIPT_VOUCHER_POSTED', entityType: 'voucher', entityId: voucherId, actorUserId, details: `${voucherNo} ${cleanAmt} ${cur}` });
  return { voucher, journal: built };
}

/**
 * 4) سند صرف متعدد العملات (موردين / مصاريف / عمولات مناديب) مع توزيع FIFO لفواتير الشراء
 */
export function createPaymentVoucher(state, {
  supplierId = null,
  repId = null,
  payeeName = '',
  debitAccountCode = '2110',
  treasuryAccountCode = '1110',
  amount,
  currency = 'LYD',
  exchangeRate = 1,
  entryDate = todayISO(),
  costCenterId = 'CC-MAIN',
  note = '',
  actorUserId = null,
  idempotencyKey = null,
} = {}) {
  ensureAccountingState(state);
  const cleanDate = String(entryDate || todayISO()).slice(0, 10);
  assertPeriodOpen(state, cleanDate);

  const cur = normalizeCurrency(currency);
  const rate = cur === 'LYD' ? 1 : roundLYD(Number(exchangeRate || 0), 4);
  if (!Number.isFinite(rate) || rate <= 0) {
    throw createAccError('INVALID_EXCHANGE_RATE', 'سعر الصرف يجب أن يكون أكبر من صفر', 400);
  }
  const cleanAmt = roundLYD(Number(amount || 0), 3);
  if (!Number.isFinite(cleanAmt) || cleanAmt <= 0) {
    throw createAccError('INVALID_AMOUNT', 'مبلغ سند الصرف يجب أن يكون أكبر من صفر', 400);
  }
  const amountLYD = roundLYD(cleanAmt * rate, 3);

  if (String(debitAccountCode).trim() === String(treasuryAccountCode).trim()) {
    throw createAccError('SAME_DEBIT_CREDIT_ACCOUNT', 'لا يمكن أن يكون حساب الصرف وحساب الخزينة نفس الحساب', 422);
  }
  const beforeBalances = supplierId ? computePartnerCurrencyBalances(state, { partnerId: supplierId, partnerType: 'supplier' }) : null;

  const voucherId = generateUUID();
  const voucherNo = `PV-${1000 + state.accountingVouchers.length + 1}`;
  const label = payeeName || state.suppliers.find((s) => s.id === supplierId)?.name || 'مستفيد';
  const desc = note ? `سند صرف ${voucherNo} (${label}): ${note}` : `سند صرف ${voucherNo} إلى ${label} (${cleanAmt} ${cur})`;

  // Atomic order (STEP 112-R2): post balanced JE FIRST before mutating supplier bills
  const built = postBalancedJournalBatch(state, {
    entryDate: cleanDate,
    sourceType: 'payment',
    sourceId: voucherId,
    description: desc,
    idempotencyKey: idempotencyKey || `pv:${voucherId}`,
    createdBy: actorUserId,
    lines: [
      { accountCode: debitAccountCode, debitLYD: amountLYD, creditLYD: 0, title: desc },
      { accountCode: treasuryAccountCode, debitLYD: 0, creditLYD: amountLYD, title: desc },
    ],
  });
  const entryHash = sealJournalBatchHash(state, built, { currency: cur, exchangeRate: rate, foreignAmount: cleanAmt, costCenterId });

  const allocations = [];
  let remainingToAllocate = cleanAmt;
  if (supplierId) {
    const openBills = (state.purchases || [])
      .filter((p) => {
        if (!p || p.status === 'void' || p.status === 'cancelled') return false;
        if (p.supplierId !== supplierId) return false;
        const pCur = String(p.currency || 'LYD').toUpperCase();
        if (pCur !== cur) return false;
        const total = roundLYD(Number(p.total ?? p.totalLYD ?? 0), 3);
        const paid = roundLYD(Number(p.paidAmount ?? 0), 3);
        return roundLYD(total - paid, 3) > 0;
      })
      .sort((a, b) => String(a.date || a.createdAt || '').localeCompare(String(b.date || b.createdAt || '')));

    for (const bill of openBills) {
      if (remainingToAllocate <= 0) break;
      const total = roundLYD(Number(bill.total ?? bill.totalLYD ?? 0), 3);
      const paidBefore = roundLYD(Number(bill.paidAmount ?? 0), 3);
      const owed = roundLYD(total - paidBefore, 3);
      const alloc = roundLYD(Math.min(owed, remainingToAllocate), 3);
      bill.paidAmount = roundLYD(paidBefore + alloc, 3);
      bill.remainingAmount = roundLYD(Math.max(0, total - bill.paidAmount), 3);
      bill.paymentStatus = bill.remainingAmount === 0 ? 'paid' : 'partial';
      remainingToAllocate = roundLYD(remainingToAllocate - alloc, 3);
      allocations.push({
        purchaseId: bill.id,
        allocatedAmount: alloc,
        currency: cur,
        remainingAfter: bill.remainingAmount,
        statusAfter: bill.paymentStatus,
      });
    }
  }

  const afterBalances = supplierId ? computePartnerCurrencyBalances(state, { partnerId: supplierId, partnerType: 'supplier' }) : null;

  const voucher = {
    id: voucherId,
    voucherNo,
    type: 'payment',
    status: 'posted',
    entryDate: cleanDate,
    supplierId,
    repId,
    payeeName: label,
    debitAccountCode,
    treasuryAccountCode,
    amount: cleanAmt,
    currency: cur,
    exchangeRate: rate,
    amountLYD,
    costCenterId,
    note: String(note || '').trim(),
    allocations,
    unallocatedAmount: remainingToAllocate,
    beforeBalances,
    afterBalances,
    journalBatchId: built.batch.id,
    entryNo: built.batch.entryNo,
    entryHash,
    createdAt: new Date().toISOString(),
  };
  state.accountingVouchers.unshift(voucher);
  appendAudit(state, { action: 'PAYMENT_VOUCHER_POSTED', entityType: 'voucher', entityId: voucherId, actorUserId, details: `${voucherNo} ${cleanAmt} ${cur}` });
  return { voucher, journal: built };
}

/**
 * 5) القيد الافتتاحي (أرصدة البداية) والقيد اليومي اليدوي
 */
export function createOpeningBalancesEntry(state, {
  entryDate = todayISO(),
  description = 'القيد الافتتاحي (أرصدة البداية)',
  lines = [],
  autoBalanceTo3190 = true,
  currency = 'LYD',
  exchangeRate = 1,
  costCenterId = 'CC-MAIN',
  actorUserId = null,
  idempotencyKey = null,
} = {}) {
  ensureAccountingState(state);
  const cleanDate = String(entryDate || todayISO()).slice(0, 10);
  assertPeriodOpen(state, cleanDate);
  const cur = normalizeCurrency(currency);
  const rate = cur === 'LYD' ? 1 : roundLYD(Number(exchangeRate), 4);
  if (!Number.isFinite(rate) || rate <= 0) {
    throw createAccError('INVALID_EXCHANGE_RATE', 'سعر الصرف يجب أن يكون رقماً موجباً أكبر من صفر', 400);
  }

  if (!Array.isArray(lines) || lines.length === 0) {
    throw createAccError('OPENING_LINES_REQUIRED', 'يجب إدخال سطر واحد على الأقل في القيد الافتتاحي', 400);
  }

  const normalizedLines = lines.map((l) => ({
    accountCode: String(l.accountCode || '').trim(),
    debitLYD: roundLYD(Number(l.debitLYD ?? l.debit ?? 0) * rate, 3),
    creditLYD: roundLYD(Number(l.creditLYD ?? l.credit ?? 0) * rate, 3),
    title: l.title || description,
  }));

  const drM = normalizedLines.reduce((s, l) => s + toMilliemes(l.debitLYD), 0);
  const crM = normalizedLines.reduce((s, l) => s + toMilliemes(l.creditLYD), 0);
  if (autoBalanceTo3190 && drM !== crM) {
    const diff = fromMilliemes(Math.abs(drM - crM));
    normalizedLines.push({
      accountCode: '3190',
      debitLYD: crM > drM ? diff : 0,
      creditLYD: drM > crM ? diff : 0,
      title: 'توازن الأرصدة الافتتاحية (3190)',
    });
  }

  const built = postBalancedJournalBatch(state, {
    entryDate: cleanDate,
    sourceType: 'opening_inventory',
    sourceId: null,
    description,
    lines: normalizedLines,
    idempotencyKey: idempotencyKey || `opening:${generateUUID()}`,
    createdBy: actorUserId,
  });
  const entryHash = sealJournalBatchHash(state, built, { currency: cur, exchangeRate: rate, costCenterId });
  return { ...built, entryHash };
}

export function createManualJournalEntry(state, {
  entryDate = todayISO(),
  description = 'قيد يومي يدوي',
  lines = [],
  currency = 'LYD',
  exchangeRate = 1,
  costCenterId = 'CC-MAIN',
  actorUserId = null,
  idempotencyKey = null,
} = {}) {
  ensureAccountingState(state);
  const cleanDate = String(entryDate || todayISO()).slice(0, 10);
  assertPeriodOpen(state, cleanDate);
  const cur = normalizeCurrency(currency);
  const rate = cur === 'LYD' ? 1 : roundLYD(Number(exchangeRate), 4);
  if (!Number.isFinite(rate) || rate <= 0) {
    throw createAccError('INVALID_EXCHANGE_RATE', 'سعر الصرف يجب أن يكون رقماً موجباً أكبر من صفر', 400);
  }

  const normalizedLines = (lines || []).map((l) => ({
    accountCode: String(l.accountCode || '').trim(),
    debitLYD: roundLYD(Number(l.debitLYD ?? l.debit ?? 0) * rate, 3),
    creditLYD: roundLYD(Number(l.creditLYD ?? l.credit ?? 0) * rate, 3),
    title: l.title || description,
  }));

  const built = postBalancedJournalBatch(state, {
    entryDate: cleanDate,
    sourceType: 'manual',
    sourceId: null,
    description,
    lines: normalizedLines,
    idempotencyKey: idempotencyKey || `manual:${generateUUID()}`,
    createdBy: actorUserId,
  });
  const entryHash = sealJournalBatchHash(state, built, { currency: cur, exchangeRate: rate, costCenterId });
  return { ...built, entryHash };
}

/**
 * 6) عكس قيد مرحّل مع احترام تاريخ قفل الفترة وسلسلة التجزئة
 */
export function reverseAccountingJournal(state, { batchId, reason, reversalDate = todayISO(), actorUserId = null } = {}) {
  ensureAccountingState(state);
  const orig = state.journalBatches.find((b) => b.id === batchId);
  if (!orig) {
    throw createAccError('JOURNAL_BATCH_NOT_FOUND', 'دفعة القيد غير موجودة', 404);
  }
  assertPeriodOpen(state, orig.entryDate);
  assertPeriodOpen(state, reversalDate);

  const rev = reverseJournalBatch(state, { batchId, reason, reversalDate: assertValidISODate(reversalDate || todayISO()), actorUserId });
  const revBuilt = { batch: rev.reversalBatch, lines: rev.lines, totalDebit: rev.totalDebit, totalCredit: rev.totalCredit };
  const entryHash = sealJournalBatchHash(state, revBuilt, {
    currency: orig.currency || 'LYD',
    exchangeRate: orig.exchangeRate || 1,
    costCenterId: orig.costCenterId || 'CC-MAIN',
  });
  orig.fsmState = 'reversed';
  rev.reversalBatch.fsmState = 'posted';

  const linkedVoucher = state.accountingVouchers.find((v) => v.journalBatchId === orig.id);
  const restoredAllocations = [];
  if (linkedVoucher) {
    linkedVoucher.status = 'reversed';
    linkedVoucher.reversedByBatchId = rev.reversalBatchId;
    if (linkedVoucher.type === 'receipt' && Array.isArray(linkedVoucher.allocations)) {
      for (const al of linkedVoucher.allocations) {
        const inv = (state.invoices || []).find((i) => i.id === al.invoiceId);
        if (!inv) continue;
        const total = roundLYD(Number(inv.total ?? inv.totalLYD ?? 0), 3);
        const curPaid = roundLYD(Number(inv.paidAmount ?? 0), 3);
        inv.paidAmount = roundLYD(Math.max(0, curPaid - Number(al.allocatedAmount || 0)), 3);
        inv.remainingAmount = roundLYD(Math.max(0, total - inv.paidAmount), 3);
        inv.paymentStatus = inv.paidAmount === 0 ? 'unpaid' : inv.remainingAmount === 0 ? 'paid' : 'partial';
        restoredAllocations.push({ invoiceId: inv.id, restoredAmount: al.allocatedAmount, statusAfter: inv.paymentStatus });
      }
    } else if (linkedVoucher.type === 'payment' && Array.isArray(linkedVoucher.allocations)) {
      for (const al of linkedVoucher.allocations) {
        const bill = (state.purchases || []).find((p) => p.id === al.purchaseId);
        if (!bill) continue;
        const total = roundLYD(Number(bill.total ?? bill.totalLYD ?? 0), 3);
        const curPaid = roundLYD(Number(bill.paidAmount ?? 0), 3);
        bill.paidAmount = roundLYD(Math.max(0, curPaid - Number(al.allocatedAmount || 0)), 3);
        bill.remainingAmount = roundLYD(Math.max(0, total - bill.paidAmount), 3);
        bill.paymentStatus = bill.paidAmount === 0 ? 'unpaid' : bill.remainingAmount === 0 ? 'paid' : 'partial';
        restoredAllocations.push({ purchaseId: bill.id, restoredAmount: al.allocatedAmount, statusAfter: bill.paymentStatus });
      }
    }
  }
  return { ...rev, entryHash, restoredAllocations };
}

/**
 * 7) دفتر اليومية المفلتر (Filtered Journal Book)
 */
export function queryJournalBook(state, {
  fromDate = null,
  toDate = null,
  accountCode = null,
  currency = null,
  costCenterId = null,
  sourceType = null,
  status = null,
  search = '',
} = {}) {
  ensureAccountingState(state);
  const q = String(search || '').trim().toLowerCase();
  const batches = state.journalBatches.filter((b) => {
    const d = String(b.entryDate || '').slice(0, 10);
    if (fromDate && d < fromDate) return false;
    if (toDate && d > toDate) return false;
    if (currency && String(b.currency || 'LYD').toUpperCase() !== String(currency).toUpperCase()) return false;
    if (costCenterId && (b.costCenterId || 'CC-MAIN') !== costCenterId) return false;
    if (sourceType && b.sourceType !== sourceType) return false;
    if (status && b.status !== status && b.fsmState !== status) return false;
    if (q && !String(b.description || '').toLowerCase().includes(q) && !String(b.entryNo || '').toLowerCase().includes(q)) return false;
    return true;
  });

  const linesByBatch = new Map();
  for (const l of state.ledger || []) {
    if (!l || !l.journalBatchId) continue;
    let arr = linesByBatch.get(l.journalBatchId);
    if (!arr) { arr = []; linesByBatch.set(l.journalBatchId, arr); }
    arr.push(l);
  }

  let totalDebitM = 0;
  let totalCreditM = 0;
  const entries = [];

  for (const batch of batches) {
    const lines = linesByBatch.get(batch.id) || [];
    if (accountCode && !lines.some((l) => l.accountCode === accountCode)) continue;
    const drM = lines.reduce((s, l) => s + toMilliemes(l.debitLYD || 0), 0);
    const crM = lines.reduce((s, l) => s + toMilliemes(l.creditLYD || 0), 0);
    totalDebitM += drM;
    totalCreditM += crM;
    entries.push({
      ...batch,
      totalDebitLYD: fromMilliemes(drM),
      totalCreditLYD: fromMilliemes(crM),
      lines,
    });
  }

  return {
    entries,
    summary: {
      count: entries.length,
      totalDebitLYD: fromMilliemes(totalDebitM),
      totalCreditLYD: fromMilliemes(totalCreditM),
      isBalanced: totalDebitM === totalCreditM,
    },
    hashChain: verifyJournalHashChain(state),
  };
}

/**
 * 8) أرصدة الحسابات (موحد بالدينار أو مفصل بكل عملة) + شجرة الدليل بجمع تصاعدي (Bottom-Up DFS)
 */
export function computeMultiCurrencyBalances(state, { mode = 'unified', fromDate = null, toDate = null, costCenterId = null } = {}) {
  ensureAccountingState(state);
  const byCode = new Map();

  for (const l of state.ledger || []) {
    if (!l || !l.journalBatchId || !l.accountCode) continue;
    const d = String(l.date || '').slice(0, 10);
    if (fromDate && d < fromDate) continue;
    if (toDate && d > toDate) continue;
    if (costCenterId && (l.costCenterId || 'CC-MAIN') !== costCenterId) continue;

    const cur = String(l.currency || 'LYD').toUpperCase();
    const rec = byCode.get(l.accountCode) || {
      accountCode: l.accountCode,
      debitM: 0,
      creditM: 0,
      byCurrency: {},
    };
    rec.debitM += toMilliemes(l.debitLYD || 0);
    rec.creditM += toMilliemes(l.creditLYD || 0);

    const curRec = rec.byCurrency[cur] || { debit: 0, credit: 0, net: 0 };
    const fDr = l.foreignDebit !== undefined ? Number(l.foreignDebit) : Number(l.debitLYD || 0);
    const fCr = l.foreignCredit !== undefined ? Number(l.foreignCredit) : Number(l.creditLYD || 0);
    curRec.debit = roundLYD(curRec.debit + fDr, 3);
    curRec.credit = roundLYD(curRec.credit + fCr, 3);
    curRec.net = roundLYD(curRec.debit - curRec.credit, 3);
    rec.byCurrency[cur] = curRec;

    byCode.set(l.accountCode, rec);
  }

  const rows = state.chartOfAccounts
    .filter((a) => a.isPosting)
    .map((acc) => {
      const rec = byCode.get(acc.code) || { debitM: 0, creditM: 0, byCurrency: {} };
      const isCreditNormal = acc.accountType === 'liability' || acc.accountType === 'equity' || acc.accountType === 'revenue';
      const netM = isCreditNormal ? (rec.creditM - rec.debitM) : (rec.debitM - rec.creditM);
      const signedByCurrency = {};
      for (const [cCode, cRec] of Object.entries(rec.byCurrency || {})) {
        signedByCurrency[cCode] = {
          debit: cRec.debit,
          credit: cRec.credit,
          net: roundLYD(isCreditNormal ? (cRec.credit - cRec.debit) : (cRec.debit - cRec.credit), 3),
        };
      }
      return {
        code: acc.code,
        nameAr: acc.nameAr,
        accountType: acc.accountType,
        parentCode: acc.parentCode,
        debitLYD: fromMilliemes(rec.debitM),
        creditLYD: fromMilliemes(rec.creditM),
        balanceLYD: fromMilliemes(netM),
        ...(mode === 'split' ? { byCurrency: signedByCurrency } : {}),
      };
    });

  return { mode, rows };
}

export function buildCoaTreeWithBalances(state, opts = {}) {
  ensureAccountingState(state);
  const { rows } = computeMultiCurrencyBalances(state, { ...opts, mode: 'split' });
  const leafBalanceMap = new Map(rows.map((r) => [r.code, r]));

  const nodeMap = new Map();
  for (const acc of state.chartOfAccounts) {
    const leaf = leafBalanceMap.get(acc.code);
    nodeMap.set(acc.code, {
      code: acc.code,
      nameAr: acc.nameAr,
      nameEn: acc.nameEn || '',
      accountType: acc.accountType,
      parentCode: acc.parentCode || null,
      isPosting: Boolean(acc.isPosting),
      isSystem: Boolean(acc.isSystem),
      debitM: leaf ? toMilliemes(leaf.debitLYD) : 0,
      creditM: leaf ? toMilliemes(leaf.creditLYD) : 0,
      balanceM: leaf ? toMilliemes(leaf.balanceLYD) : 0,
      byCurrency: leaf?.byCurrency || {},
      children: [],
    });
  }

  const roots = [];
  for (const node of nodeMap.values()) {
    if (node.parentCode && nodeMap.has(node.parentCode)) {
      nodeMap.get(node.parentCode).children.push(node);
    } else {
      roots.push(node);
    }
  }

  // Recursive Bottom-Up DFS rollup
  function rollup(node) {
    node.children.sort((a, b) => a.code.localeCompare(b.code));
    for (const child of node.children) {
      rollup(child);
      node.debitM += toMilliemes(child.debitLYD);
      node.creditM += toMilliemes(child.creditLYD);
      node.balanceM += toMilliemes(child.balanceLYD);
      for (const [cCode, cRec] of Object.entries(child.byCurrency || {})) {
        const pRec = node.byCurrency[cCode] || { debit: 0, credit: 0, net: 0 };
        pRec.debit = roundLYD(pRec.debit + cRec.debit, 3);
        pRec.credit = roundLYD(pRec.credit + cRec.credit, 3);
        pRec.net = roundLYD(pRec.net + cRec.net, 3);
        node.byCurrency[cCode] = pRec;
      }
    }
    node.debitLYD = fromMilliemes(node.debitM);
    node.creditLYD = fromMilliemes(node.creditM);
    node.balanceLYD = fromMilliemes(node.balanceM);
    delete node.debitM;
    delete node.creditM;
    delete node.balanceM;
    return node;
  }

  roots.sort((a, b) => a.code.localeCompare(b.code));
  roots.forEach(rollup);
  return {
    tree: roots,
    totalAccounts: state.chartOfAccounts.length,
    lockDate: state.accountingSettings.lockDate || null,
  };
}

/**
 * 9) سند تعديل الجرد المخزني (Stock Adjustment Voucher -> 4210 / 5120)
 */
export function createStockAdjustmentVoucher(state, {
  entryDate = todayISO(),
  lines = [],
  costCenterId = 'CC-MAIN',
  note = 'سند تسوية وتعديل جرد مخزني',
  actorUserId = null,
  idempotencyKey = null,
} = {}) {
  ensureAccountingState(state);
  const cleanDate = String(entryDate || todayISO()).slice(0, 10);
  assertPeriodOpen(state, cleanDate);

  if (!Array.isArray(lines) || lines.length === 0) {
    throw createAccError('ADJUSTMENT_LINES_REQUIRED', 'يجب تمرير صنف واحد على الأقل لتعديل الجرد', 400);
  }

  const adjId = generateUUID();
  const adjNo = `ADJ-${1000 + state.stockAdjustments.length + 1}`;
  const idemBase = idempotencyKey || `adj:${adjId}`;

  // Pre-validate ALL lines before mutating any stock (STEP 112-R4 Atomicity)
  const seenItemIds = new Set();
  const validated = lines.map((l) => {
    const item = (state.inventory || []).find((x) => x.id === l.inventoryItemId);
    if (!item) {
      throw createAccError('INVENTORY_ITEM_NOT_FOUND', `الصنف غير موجود: ${l.inventoryItemId}`, 404);
    }
    if (seenItemIds.has(item.id)) {
      throw createAccError('DUPLICATE_ADJUSTMENT_ITEM', `تم تكرار الصنف ${item.name} في نفس سند الجرد`, 400);
    }
    seenItemIds.add(item.id);
    const systemQty = roundLYD(Number(item.qty || 0), 4);
    const actualQty = roundLYD(Number(l.actualQty), 4);
    if (!Number.isFinite(actualQty) || actualQty < 0) {
      throw createAccError('INVALID_ACTUAL_QTY', `الكمية الفعلية غير صالحة للصنف ${item.name}`, 400);
    }
    const unitCost = roundLYD(Number(l.unitCost ?? item.unitCost ?? 0), 3);
    if (!Number.isFinite(unitCost) || unitCost < 0) {
      throw createAccError('INVALID_UNIT_COST', `تكلفة الوحدة غير صالحة للصنف ${item.name}`, 400);
    }
    const delta = roundLYD(actualQty - systemQty, 4);
    const valueLYD = roundLYD(Math.abs(delta) * unitCost, 3);
    return { l, item, systemQty, actualQty, unitCost, delta, valueLYD };
  });

  let overageM = 0;
  let shrinkageM = 0;
  const processedLines = [];

  for (let i = 0; i < validated.length; i += 1) {
    const { l, item, systemQty, actualQty, unitCost, delta, valueLYD } = validated[i];

    if (delta !== 0) {
      recordStockMovement(state, {
        inventoryItemId: item.id,
        type: 'adjustment',
        qtyDelta: delta,
        unitCost,
        referenceType: 'stock_audit',
        referenceId: adjId,
        idempotencyKey: `${idemBase}:line:${i}`,
        note: l.reason || note,
        strictStockPolicy: false,
      });
      if (delta > 0) overageM += toMilliemes(valueLYD);
      else shrinkageM += toMilliemes(valueLYD);
    }

    processedLines.push({
      inventoryItemId: item.id,
      itemName: item.name,
      systemQty,
      actualQty,
      delta,
      unitCost,
      valueLYD,
      direction: delta > 0 ? 'overage' : delta < 0 ? 'shrinkage' : 'matched',
      reason: String(l.reason || '').trim(),
    });
  }

  const journalLines = [];
  const invCode = resolveAccountForOperation(state, 'inventory', '1200');
  if (overageM > 0) {
    const amt = fromMilliemes(overageM);
    journalLines.push({ accountCode: invCode, debitLYD: amt, creditLYD: 0, title: `فائض جرد ${adjNo}` });
    journalLines.push({ accountCode: '4210', debitLYD: 0, creditLYD: amt, title: `فائض جرد مخزني ${adjNo}` });
  }
  if (shrinkageM > 0) {
    const amt = fromMilliemes(shrinkageM);
    journalLines.push({ accountCode: '5120', debitLYD: amt, creditLYD: 0, title: `عجز وتلف جرد ${adjNo}` });
    journalLines.push({ accountCode: invCode, debitLYD: 0, creditLYD: amt, title: `تخفيض المخزون بعجز الجرد ${adjNo}` });
  }

  let journal = null;
  let entryHash = null;
  if (journalLines.length >= 2) {
    journal = postBalancedJournalBatch(state, {
      entryDate: cleanDate,
      sourceType: 'stock_audit',
      sourceId: adjId,
      description: `${note} (${adjNo})`,
      lines: journalLines,
      idempotencyKey: `${idemBase}:je`,
      createdBy: actorUserId,
    });
    entryHash = sealJournalBatchHash(state, journal, { currency: 'LYD', exchangeRate: 1, costCenterId });
  }

  const voucher = {
    id: adjId,
    adjustmentNo: adjNo,
    entryDate: cleanDate,
    costCenterId,
    note,
    lines: processedLines,
    overageLYD: fromMilliemes(overageM),
    shrinkageLYD: fromMilliemes(shrinkageM),
    journalBatchId: journal?.batch?.id || null,
    entryHash,
    createdAt: new Date().toISOString(),
  };
  state.stockAdjustments.unshift(voucher);
  appendAudit(state, { action: 'STOCK_ADJUSTMENT_POSTED', entityType: 'inventory', entityId: adjId, actorUserId, details: `${adjNo} overage=${voucher.overageLYD} shrinkage=${voucher.shrinkageLYD}` });
  return { voucher, journal };
}

/**
 * 10) الأطراف الموسّعة (courier / fulfillment / sales_rep) وعمولات المناديب
 */
export function upsertExtendedPartner(state, {
  id = null,
  partnerKind,
  name,
  phone = '',
  city = '',
  commissionPct = 0,
  storageFeeLYD = 0,
  deliveryFeeLYD = 0,
  isActive = true,
} = {}) {
  ensureAccountingState(state);
  const kind = String(partnerKind || '').trim().toLowerCase();
  if (!['courier', 'fulfillment', 'sales_rep'].includes(kind)) {
    throw createAccError('INVALID_PARTNER_KIND', `نوع الطرف يجب أن يكون courier أو fulfillment أو sales_rep`, 400);
  }
  const cleanName = String(name || '').trim();
  if (!cleanName) throw createAccError('PARTNER_NAME_REQUIRED', 'اسم الطرف مطلوب', 400);
  const cleanComm = roundLYD(Number(commissionPct || 0), 2);
  if (!Number.isFinite(cleanComm) || cleanComm < 0 || cleanComm > 100) {
    throw createAccError('INVALID_COMMISSION_PCT', 'نسبة العمولة يجب أن تكون بين 0 و100%', 400);
  }
  const cleanStorage = roundLYD(Number(storageFeeLYD || 0), 3);
  const cleanDelivery = roundLYD(Number(deliveryFeeLYD || 0), 3);
  if (!Number.isFinite(cleanStorage) || cleanStorage < 0 || !Number.isFinite(cleanDelivery) || cleanDelivery < 0) {
    throw createAccError('INVALID_FEE', 'رسوم التخزين والتوصيل يجب أن تكون صفراً أو قيمة موجبة', 400);
  }

  const existing = id ? state.extendedPartners.find((p) => p.id === id) : null;
  if (existing) {
    existing.name = cleanName;
    existing.phone = String(phone || '').trim();
    existing.city = String(city || '').trim();
    existing.commissionPct = roundLYD(Number(commissionPct || 0), 2);
    existing.storageFeeLYD = roundLYD(Number(storageFeeLYD || 0), 3);
    existing.deliveryFeeLYD = roundLYD(Number(deliveryFeeLYD || 0), 3);
    existing.isActive = Boolean(isActive);
    return existing;
  }

  const created = {
    id: generateUUID(),
    partnerKind: kind,
    name: cleanName,
    phone: String(phone || '').trim(),
    city: String(city || '').trim(),
    commissionPct: roundLYD(Number(commissionPct || 0), 2),
    storageFeeLYD: roundLYD(Number(storageFeeLYD || 0), 3),
    deliveryFeeLYD: roundLYD(Number(deliveryFeeLYD || 0), 3),
    isActive: Boolean(isActive),
    createdAt: new Date().toISOString(),
  };
  state.extendedPartners.push(created);
  return created;
}

export function listPartnersByKind(state, kind = null) {
  ensureAccountingState(state);
  const k = kind ? String(kind).trim().toLowerCase() : null;
  if (k === 'customer') return (state.customers || []).map((c) => ({ ...c, partnerKind: 'customer' }));
  if (k === 'supplier') return (state.suppliers || []).map((s) => ({ ...s, partnerKind: 'supplier' }));
  if (k && ['courier', 'fulfillment', 'sales_rep'].includes(k)) {
    return state.extendedPartners.filter((p) => p.partnerKind === k);
  }
  return {
    customers: state.customers || [],
    suppliers: state.suppliers || [],
    couriers: state.extendedPartners.filter((p) => p.partnerKind === 'courier'),
    fulfillment: state.extendedPartners.filter((p) => p.partnerKind === 'fulfillment'),
    salesReps: state.extendedPartners.filter((p) => p.partnerKind === 'sales_rep'),
  };
}

export function computeRepCommissions(state, { repId = null, fromDate = null, toDate = null } = {}) {
  ensureAccountingState(state);
  const reps = state.extendedPartners.filter((p) => p.partnerKind === 'sales_rep' && (!repId || p.id === repId));

  return reps.map((rep) => {
    const repInvoices = (state.invoices || []).filter((inv) => {
      if (!inv || inv.status === 'void' || inv.status === 'cancelled') return false;
      if (inv.salesRepId !== rep.id && inv.repId !== rep.id) return false;
      const d = String(inv.date || inv.createdAt || '').slice(0, 10);
      if (fromDate && d < fromDate) return false;
      if (toDate && d > toDate) return false;
      return true;
    });
    const totalSalesLYD = roundLYD(repInvoices.reduce((s, inv) => s + Number(inv.totalLYD ?? inv.total ?? 0), 0), 3);
    const earnedCommissionLYD = roundLYD((totalSalesLYD * Number(rep.commissionPct || 0)) / 100, 3);
    const paidCommissionLYD = roundLYD(
      (state.accountingVouchers || [])
        .filter((v) => {
          if (v.type !== 'payment' || v.status !== 'posted' || v.repId !== rep.id) return false;
          const vd = String(v.entryDate || v.createdAt || '').slice(0, 10);
          if (fromDate && vd < fromDate) return false;
          if (toDate && vd > toDate) return false;
          return true;
        })
        .reduce((s, v) => s + Number(v.amountLYD || 0), 0),
      3
    );
    const pendingCommissionLYD = roundLYD(Math.max(0, earnedCommissionLYD - paidCommissionLYD), 3);
    return {
      repId: rep.id,
      name: rep.name,
      commissionPct: rep.commissionPct,
      invoiceCount: repInvoices.length,
      totalSalesLYD,
      earnedCommissionLYD,
      paidCommissionLYD,
      pendingCommissionLYD,
    };
  });
}
