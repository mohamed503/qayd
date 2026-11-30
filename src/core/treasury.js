/**
 * محرك خزائن قنوات الدفع الليبية + شركات التوصيل والتخزين (Fulfillment) وتسوية الـ COD + مؤشر مخاطر الراجع (STEP 47)
 */

import { roundLYD, addLYD, subLYD, sumLYD, clampNonNegative, generateUUID, todayISO } from './money.js';
import { addLedgerEntry, appendAudit, recordPayment } from './finance.js';
import { postBalancedJournalBatch, resolveAccountForOperation, seedDefaultChartOfAccounts, upsertCoaAccount, setAccountMapping } from './coa.js';

export const PAYMENT_ACCOUNTS = {
  cash: { id: 'cash', code: 'CH-01', name: 'الصندوق النقدي (كاش)', type: 'liquid', coaAccountCode: '1110' },
  bank_lypay: { id: 'bank_lypay', code: 'CH-02', name: 'حساب مصرفي / LYPay', type: 'liquid', coaAccountCode: '1120' },
  bank_card: { id: 'bank_card', code: 'CH-03', name: 'بطاقة مصرفية', type: 'liquid', coaAccountCode: '1124' },
  wallet_sadad: { id: 'wallet_sadad', code: 'CH-04', name: 'محفظة سداد', type: 'liquid', coaAccountCode: '1122' },
  wallet_mobicash: { id: 'wallet_mobicash', code: 'CH-05', name: 'موبي كاش (مصرف الوحدة)', type: 'liquid', coaAccountCode: '1121' },
  pos_tadawul: { id: 'pos_tadawul', code: 'CH-06', name: 'بطاقات تداول / معاملات / إدفعلي', type: 'liquid', coaAccountCode: '1123' },
  courier_cod: { id: 'courier_cod', code: 'CH-07', name: 'عهدة شركات التوصيل والمناديب (COD)', type: 'clearing', coaAccountCode: '1140' },
};

function createTreasuryError(code, message, statusCode = 400) {
  const err = new Error(message || code);
  err.code = code;
  err.statusCode = statusCode;
  return err;
}

export function getNextPaymentChannelCode(channels = []) {
  let maxNum = 0;
  for (const ch of channels) {
    const m = String(ch.code || '').match(/^CH-(\d+)$/i);
    if (m) maxNum = Math.max(maxNum, Number(m[1]) || 0);
  }
  return `CH-${String(maxNum + 1).padStart(2, '0')}`;
}

function getNextCoaChannelAccountCode(state) {
  seedDefaultChartOfAccounts(state);
  const used = new Set((state.chartOfAccounts || []).map((a) => String(a.code || '')));
  for (let n = 1125; n <= 1129; n += 1) {
    if (!used.has(String(n))) return String(n);
  }
  for (let n = 1151; n <= 1199; n += 1) {
    if (!used.has(String(n))) return String(n);
  }
  throw createTreasuryError('COA_RANGE_EXHAUSTED', 'لا يوجد كود حساب فرعي متاح تحت الأصول المتداولة 1100', 422);
}

/**
 * سجل قنوات الدفع الموحّد بترقيم متسلسل واحد (CH-01, CH-02, ...)
 * جميع القنوات (الافتراضية والمضافة) متساوية في التعديل والربط والحذف عند خلوّها من العمليات
 */
export function ensurePaymentChannels(state) {
  if (!state || typeof state !== 'object') {
    return Object.values(PAYMENT_ACCOUNTS).map((a) => ({ ...a, isActive: true }));
  }
  seedDefaultChartOfAccounts(state);
  if (!Array.isArray(state.paymentChannels)) {
    state.paymentChannels = Object.values(PAYMENT_ACCOUNTS).map((a) => ({
      id: a.id,
      code: a.code,
      name: a.name,
      type: a.type,
      coaAccountCode: state.accountMappings?.[a.id] || a.coaAccountCode || '1110',
      isActive: true,
    }));
  } else {
    state.paymentChannels.forEach((ch, idx) => {
      if (!ch.code) ch.code = `CH-${String(idx + 1).padStart(2, '0')}`;
      if (ch.isActive === undefined) ch.isActive = true;
      if (!ch.coaAccountCode) ch.coaAccountCode = state.accountMappings?.[ch.id] || PAYMENT_ACCOUNTS[ch.id]?.coaAccountCode || '1110';
    });
  }
  return state.paymentChannels;
}

export function countChannelTransactions(state, channelId) {
  if (!state || !channelId) return 0;
  let count = 0;
  for (const e of state.ledger || []) {
    if (e && (e.accountId === channelId || e.method === channelId)) count += 1;
  }
  for (const p of state.payments || []) {
    if (p && (p.method === channelId || p.accountId === channelId)) count += 1;
  }
  for (const cs of state.courierSettlements || []) {
    if (cs && cs.targetAccount === channelId) count += 1;
  }
  for (const b of state.bookings || []) {
    if (b && b.payMethod === channelId) count += 1;
  }
  return count;
}

export function listPaymentChannels(state) {
  const channels = ensurePaymentChannels(state);
  const coaMap = new Map((state.chartOfAccounts || []).map((a) => [a.code, a]));
  const enriched = channels.map((ch) => {
    const coaCode = state.accountMappings?.[ch.id] || ch.coaAccountCode || '1110';
    const coaAcc = coaMap.get(coaCode);
    const txCount = countChannelTransactions(state, ch.id);
    return {
      ...ch,
      coaAccountCode: coaCode,
      coaAccountName: coaAcc ? coaAcc.nameAr : coaCode,
      txCount,
      canDelete: txCount === 0,
    };
  });
  const postingAccounts = (state.chartOfAccounts || [])
    .filter((a) => a.isPosting === true && a.isActive !== false && a.accountType === 'asset')
    .map((a) => ({ code: a.code, nameAr: a.nameAr, parentCode: a.parentCode }));
  return {
    channels: enriched,
    nextCode: getNextPaymentChannelCode(channels),
    postingAccounts,
  };
}

export function addPaymentChannel(state, {
  name,
  type = 'liquid',
  coaMode = 'auto',
  coaAccountCode = null,
} = {}) {
  const channels = ensurePaymentChannels(state);
  const cleanName = String(name || '').trim().slice(0, 80);
  if (!cleanName) throw createTreasuryError('INVALID_CHANNEL_NAME', 'اسم قناة الدفع مطلوب', 400);
  if (channels.some((c) => c.name.toLowerCase() === cleanName.toLowerCase())) {
    throw createTreasuryError('DUPLICATE_CHANNEL_NAME', 'توجد قناة دفع بنفس الاسم مسبقاً', 409);
  }
  const code = getNextPaymentChannelCode(channels);
  const id = `ch_${code.toLowerCase().replace('-', '_')}_${generateUUID().slice(0, 6)}`;
  let resolvedCoaCode = String(coaAccountCode || '').trim();
  if (coaMode === 'auto' || !resolvedCoaCode) {
    resolvedCoaCode = getNextCoaChannelAccountCode(state);
    upsertCoaAccount(state, {
      code: resolvedCoaCode,
      nameAr: cleanName,
      nameEn: cleanName,
      accountType: 'asset',
      parentCode: '1100',
      isPosting: true,
    });
  }
  setAccountMapping(state, id, resolvedCoaCode);
  const ch = {
    id,
    code,
    name: cleanName,
    type: type === 'clearing' ? 'clearing' : 'liquid',
    coaAccountCode: resolvedCoaCode,
    isActive: true,
    createdAt: new Date().toISOString(),
  };
  channels.push(ch);
  appendAudit(state, { action: 'PAYMENT_CHANNEL_CREATED', entityType: 'treasury', entityId: id, details: `${code} ${cleanName} -> COA ${resolvedCoaCode}` });
  const coaAcc = (state.chartOfAccounts || []).find((a) => a.code === resolvedCoaCode);
  return {
    ...ch,
    coaAccountName: coaAcc ? coaAcc.nameAr : resolvedCoaCode,
    txCount: 0,
    canDelete: true,
  };
}

export function updatePaymentChannel(state, channelId, {
  name,
  type,
  coaAccountCode,
  isActive,
} = {}) {
  const channels = ensurePaymentChannels(state);
  const ch = channels.find((c) => c.id === channelId);
  if (!ch) throw createTreasuryError('PAYMENT_CHANNEL_NOT_FOUND', 'قناة الدفع غير موجودة', 404);

  if (name !== undefined) {
    const cleanName = String(name || '').trim().slice(0, 80);
    if (!cleanName) throw createTreasuryError('INVALID_CHANNEL_NAME', 'اسم قناة الدفع مطلوب', 400);
    if (channels.some((c) => c.id !== ch.id && c.name.toLowerCase() === cleanName.toLowerCase())) {
      throw createTreasuryError('DUPLICATE_CHANNEL_NAME', 'توجد قناة دفع أخرى بنفس الاسم', 409);
    }
    ch.name = cleanName;
  }
  if (type !== undefined) {
    ch.type = type === 'clearing' ? 'clearing' : 'liquid';
  }
  if (coaAccountCode !== undefined && String(coaAccountCode).trim()) {
    const code = String(coaAccountCode).trim();
    setAccountMapping(state, ch.id, code);
    ch.coaAccountCode = code;
  }
  if (isActive !== undefined) {
    const nextActive = Boolean(isActive);
    if (!nextActive && ch.type === 'liquid') {
      const otherActiveLiquid = channels.filter((c) => c.id !== ch.id && c.type === 'liquid' && c.isActive !== false);
      if (otherActiveLiquid.length === 0) {
        throw createTreasuryError('LAST_ACTIVE_CHANNEL', 'يجب الإبقاء على قناة دفع نشطة واحدة على الأقل', 422);
      }
    }
    ch.isActive = nextActive;
  }
  appendAudit(state, { action: 'PAYMENT_CHANNEL_UPDATED', entityType: 'treasury', entityId: ch.id, details: `${ch.code} ${ch.name} (COA ${ch.coaAccountCode}, active=${ch.isActive})` });
  const coaAcc = (state.chartOfAccounts || []).find((a) => a.code === ch.coaAccountCode);
  const txCount = countChannelTransactions(state, ch.id);
  return {
    ...ch,
    coaAccountName: coaAcc ? coaAcc.nameAr : ch.coaAccountCode,
    txCount,
    canDelete: txCount === 0,
  };
}

export function deletePaymentChannel(state, channelId) {
  const channels = ensurePaymentChannels(state);
  const idx = channels.findIndex((c) => c.id === channelId);
  if (idx === -1) throw createTreasuryError('PAYMENT_CHANNEL_NOT_FOUND', 'قناة الدفع غير موجودة', 404);
  const ch = channels[idx];
  const txCount = countChannelTransactions(state, ch.id);
  if (txCount > 0) {
    throw createTreasuryError(
      'CHANNEL_HAS_TRANSACTIONS',
      `لا يمكن حذف القناة (${ch.name}) لوجود ${txCount} عملية مسجّلة تحتها؛ يمكنك تعطيلها بدلاً من الحذف`,
      409
    );
  }
  if (ch.type === 'liquid' && ch.isActive !== false) {
    const otherActiveLiquid = channels.filter((c) => c.id !== ch.id && c.type === 'liquid' && c.isActive !== false);
    if (otherActiveLiquid.length === 0) {
      throw createTreasuryError('LAST_ACTIVE_CHANNEL', 'يجب الإبقاء على قناة دفع نشطة واحدة على الأقل', 422);
    }
  }
  channels.splice(idx, 1);
  if (state.accountMappings && state.accountMappings[ch.id]) {
    delete state.accountMappings[ch.id];
  }
  appendAudit(state, { action: 'PAYMENT_CHANNEL_DELETED', entityType: 'treasury', entityId: ch.id, details: `حذف القناة ${ch.code} ${ch.name}` });
  return { deleted: true, id: ch.id, code: ch.code, name: ch.name };
}

export function resolveChannelMeta(state, channelId) {
  const channels = state ? ensurePaymentChannels(state) : Object.values(PAYMENT_ACCOUNTS);
  return channels.find((c) => c.id === channelId) || PAYMENT_ACCOUNTS[channelId] || { id: channelId, code: '', name: channelId, type: 'liquid', coaAccountCode: '1110' };
}

export function normalizePaymentAccount(method, state = null) {
  const raw = String(method || 'cash').trim();
  const m = raw.toLowerCase();
  if (state && Array.isArray(state.paymentChannels)) {
    const byId = state.paymentChannels.find((c) => c.id === raw || c.id.toLowerCase() === m);
    if (byId) return byId.id;
    const byName = state.paymentChannels.find((c) => c.name.toLowerCase() === m);
    if (byName) return byName.id;
  }
  if (PAYMENT_ACCOUNTS[m]) return m;
  if (m.includes('تداول') || m.includes('معاملات') || m.includes('إدفعلي') || m.includes('tadawul')) return 'pos_tadawul';
  if (m.includes('bank_card') || m.includes('بطاقة') || m.includes('card') || m.includes('visa') || m.includes('mastercard')) return 'bank_card';
  if (m.includes('lypay') || m.includes('تحويل') || m.includes('مصرف')) return 'bank_lypay';
  if (m.includes('سداد') || m.includes('sadad')) return 'wallet_sadad';
  if (m.includes('موبي') || m.includes('mobi')) return 'wallet_mobicash';
  if (m.includes('cod') || m.includes('مندوب') || m.includes('توصيل')) return 'courier_cod';
  return 'cash';
}

export function computeAccountBalances(state) {
  const channels = ensurePaymentChannels(state);
  const balances = {};
  const accountsObj = {};
  for (const ch of channels) {
    balances[ch.id] = 0;
    accountsObj[ch.id] = ch;
  }

  const ACCRUAL_ONLY = new Set(['revenue', 'cogs', 'opex']);
  for (const e of state.ledger || []) {
    if (e && e.journalBatchId) continue;
    if (ACCRUAL_ONLY.has(e.entryType)) continue;
    const acc = normalizePaymentAccount(e.accountId || e.method || 'cash', state);
    const amt = roundLYD(Math.max(0, Number(e.amount) || 0), 3);
    const isIn = e.direction === 'in' || ((e.entryType === 'cash_in' || e.entryType === 'payment') && e.direction === 'credit');
    const isOut = e.direction === 'out' || ((e.entryType === 'cash_out' || e.entryType === 'refund') && e.direction === 'debit');
    if (isIn) balances[acc] = addLYD(balances[acc] || 0, amt);
    else if (isOut) balances[acc] = subLYD(balances[acc] || 0, amt);
  }

  const totalLiquidLYD = sumLYD(
    channels
      .filter((a) => a.type === 'liquid')
      .map((a) => balances[a.id] || 0)
  );
  return {
    balances,
    totalLiquidLYD,
    pendingCourierCodLYD: roundLYD(balances.courier_cod || 0, 3),
    accounts: accountsObj,
    channels,
  };
}

/**
 * تحويل داخلي بين قناتي دفع (مثلاً من موبي كاش إلى الصندوق النقدي)
 * لا يؤثر على الإيرادات أو المصاريف في قائمة الدخل (P&L)
 */
export function recordInternalTransfer(state, { fromAccount, toAccount, amount, note = '', date = todayISO() }) {
  const fromId = normalizePaymentAccount(fromAccount, state);
  const toId = normalizePaymentAccount(toAccount, state);
  if (fromId === toId) throw new Error('يجب اختيار قناتي دفع مختلفتين للتحويل الداخلي');
  const amt = roundLYD(clampNonNegative(amount), 3);
  if (amt <= 0) throw new Error('مبلغ التحويل يجب أن يكون أكبر من صفر');

  const transferId = generateUUID();
  const label = note ? `تحويل داخلي: ${note}` : `تحويل داخلي (${resolveChannelMeta(state, fromId).name} ← ${resolveChannelMeta(state, toId).name})`;

  addLedgerEntry(state, {
    entryType: 'internal_transfer',
    category: 'تحويل داخلي',
    title: label,
    amount: amt,
    direction: 'out',
    referenceType: 'transfer',
    referenceId: transferId,
    method: fromId,
    accountId: fromId,
    date,
  });
  addLedgerEntry(state, {
    entryType: 'internal_transfer',
    category: 'تحويل داخلي',
    title: label,
    amount: amt,
    direction: 'in',
    referenceType: 'transfer',
    referenceId: transferId,
    method: toId,
    accountId: toId,
    date,
  });
  postBalancedJournalBatch(state, {
    entryDate: date,
    sourceType: 'transfer',
    sourceId: transferId,
    description: label,
    idempotencyKey: `trf:${transferId}`,
    lines: [
      { accountCode: resolveAccountForOperation(state, toId, '1110'), debitLYD: amt, title: label },
      { accountCode: resolveAccountForOperation(state, fromId, '1110'), creditLYD: amt, title: label },
    ],
  });
  appendAudit(state, { action: 'INTERNAL_TRANSFER', entityType: 'treasury', entityId: transferId, details: `${amt.toFixed(3)} د.ل من ${fromId} إلى ${toId}` });
  return { transferId, fromAccount: fromId, toAccount: toId, amount: amt, date };
}

/**
 * تسجيل شركة توصيل أو شركة تخزين وشحن (Fulfillment) مثل ڤانكس أو درب السبيل أو مندوب خاص
 */
export function addLogisticsPartner(state, {
  name,
  type = 'courier', // 'courier' | 'fulfillment'
  phone = '',
  defaultShipFee = 0,
  returnFee = 0,
  storageFeePerOrder = 0,
  warehouseNotes = '',
} = {}) {
  const cleanName = String(name || '').trim().slice(0, 100);
  if (!cleanName) throw new Error('اسم شركة التوصيل أو المندوب مطلوب');
  state.logisticsPartners = state.logisticsPartners || [];
  const partner = {
    id: generateUUID(),
    name: cleanName,
    type: type === 'fulfillment' ? 'fulfillment' : 'courier',
    phone: String(phone || '').trim().slice(0, 40),
    defaultShipFee: roundLYD(clampNonNegative(defaultShipFee), 3),
    returnFee: roundLYD(clampNonNegative(returnFee), 3),
    storageFeePerOrder: roundLYD(clampNonNegative(storageFeePerOrder), 3),
    warehouseNotes: String(warehouseNotes || '').trim().slice(0, 200),
    createdAt: new Date().toISOString(),
  };
  state.logisticsPartners.unshift(partner);
  appendAudit(state, { action: 'LOGISTICS_PARTNER_ADDED', entityType: 'logistics', entityId: partner.id, details: `${cleanName} (${partner.type})` });
  return partner;
}

/**
 * كشف تسوية شركات التوصيل والتخزين:
 * - إذا كان الشحن على الزبون (shippingPayer = 'customer'): يقبض المندوب رسوم الشحن لنفسه، ويستحق للتاجر ثمن البضاعة فقط (total - deposit)
 * - إذا كان الشحن على التاجر (shippingPayer = 'merchant'): يُخصم الشحن من صافي المستحق للتاجر ويُسجل كمصروف شحن
 * - تُطرح الدفعات المسوّاة مسبقاً من صافي العهدة المعلّقة لدى الشركة
 */
export function computeCourierSettlementSummary(state) {
  const map = new Map();
  const ensure = (name) => {
    const key = String(name || 'مندوب مباشر').trim() || 'مندوب مباشر';
    if (!map.has(key)) {
      const partner = (state.logisticsPartners || []).find((p) => p.name === key);
      map.set(key, {
        partnerId: partner ? partner.id : null,
        courierName: key,
        type: partner ? partner.type : 'courier',
        deliveredCount: 0,
        returnedCount: 0,
        grossCollectedForMerchantLYD: 0,
        merchantShippingCostLYD: 0,
        customerPaidShippingLYD: 0,
        settledLYD: 0,
        deductedFeesLYD: 0,
        pendingNetLYD: 0,
      });
    }
    return map.get(key);
  };

  for (const p of state.logisticsPartners || []) ensure(p.name);

  for (const b of state.bookings || []) {
    if (!b.courier && b.status !== 'with_courier') continue;
    const row = ensure(b.courier || 'مندوب مباشر');
    const payer = b.shippingPayer === 'merchant' ? 'merchant' : 'customer';
    const goodsTotal = roundLYD(clampNonNegative(b.total), 3);
    const shipFee = roundLYD(clampNonNegative(b.deliveryFee), 3);
    const deposit = roundLYD(clampNonNegative(b.deposit), 3);

    if (b.status === 'delivered') {
      row.deliveredCount += 1;
      const goodsDueToMerchant = Math.max(0, subLYD(goodsTotal, deposit));
      if (payer === 'customer') {
        row.customerPaidShippingLYD = addLYD(row.customerPaidShippingLYD, shipFee);
        row.grossCollectedForMerchantLYD = addLYD(row.grossCollectedForMerchantLYD, goodsDueToMerchant);
      } else {
        row.merchantShippingCostLYD = addLYD(row.merchantShippingCostLYD, shipFee);
        row.grossCollectedForMerchantLYD = addLYD(row.grossCollectedForMerchantLYD, Math.max(0, subLYD(goodsDueToMerchant, shipFee)));
      }
    } else if (b.status === 'returned') {
      row.returnedCount += 1;
    }
  }

  for (const st of state.courierSettlements || []) {
    const row = ensure(st.courierName);
    row.settledLYD = addLYD(row.settledLYD, roundLYD(st.amount, 3));
    row.deductedFeesLYD = addLYD(row.deductedFeesLYD, addLYD(roundLYD(st.storageFees || 0, 3), roundLYD(st.returnFees || 0, 3)));
  }

  const list = [...map.values()].map((r) => {
    const signedBalanceLYD = roundLYD(subLYD(r.grossCollectedForMerchantLYD, addLYD(r.settledLYD, r.deductedFeesLYD)), 3);
    const balanceDirection = signedBalanceLYD > 0 ? 'receivable' : signedBalanceLYD < 0 ? 'payable' : 'settled';
    return {
      ...r,
      signedBalanceLYD,
      balanceDirection,
      pendingNetLYD: signedBalanceLYD,
    };
  });

  return {
    couriers: list,
    totalPendingNetLYD: sumLYD(list.map((c) => c.pendingNetLYD)),
    totalSettledLYD: sumLYD(list.map((c) => c.settledLYD)),
  };
}

/**
 * تسوية دفعة مستلمة من شركة توصيل أو تخزين إلى خزينة التاجر (كاش / LYPay)
 * مع تسجيل أي رسوم تخزين أو رواجع مقتطعة كمصروف تشغيلي دقيق
 */
export function settleCourierBalance(state, {
  partnerId = null,
  courierName = '',
  amount = null,
  amountLYD = null,
  targetAccount = null,
  method = null,
  storageFees = 0,
  returnFees = 0,
  note = '',
  date = todayISO(),
  idempotencyKey = null,
} = {}) {
  const resolvedPartner = partnerId
    ? (state.logisticsPartners || []).find((p) => p.id === partnerId)
    : (state.logisticsPartners || []).find((p) => p.name === String(courierName || '').trim());
  const cleanName = String(courierName || resolvedPartner?.name || '').trim();
  if (!cleanName) {
    const err = new Error('اسم شركة التوصيل أو معرّفها مطلوب');
    err.statusCode = 400;
    throw err;
  }
  const rawAmount = amountLYD !== null && amountLYD !== undefined ? amountLYD : amount;
  const amt = roundLYD(Number(rawAmount || 0), 3);
  const stFee = roundLYD(clampNonNegative(storageFees), 3);
  const retFee = roundLYD(clampNonNegative(returnFees), 3);
  if (!Number.isFinite(amt) || amt < 0 || (amt <= 0 && stFee <= 0 && retFee <= 0)) {
    const err = new Error('INVALID_SETTLEMENT_AMOUNT: مبلغ التسوية يجب أن يكون أكبر من صفر');
    err.code = 'INVALID_SETTLEMENT_AMOUNT';
    err.statusCode = 400;
    throw err;
  }

  const dest = normalizePaymentAccount(targetAccount || method || 'cash', state);
  if (dest === 'courier_cod') throw new Error('يجب اختيار قناة استلام نقدية أو مصرفية للتسوية');

  state.courierSettlements = state.courierSettlements || [];
  const cleanIdem = idempotencyKey ? String(idempotencyKey).trim() : null;
  if (cleanIdem && state.courierSettlements.some((s) => s.idempotencyKey === cleanIdem)) {
    const err = new Error('DUPLICATE_IDEMPOTENCY_KEY: تم تسجيل هذه التسوية مسبقاً بنفس مفتاح منع التكرار');
    err.code = 'DUPLICATE_IDEMPOTENCY_KEY';
    err.statusCode = 409;
    throw err;
  }

  const settlement = {
    id: generateUUID(),
    partnerId: resolvedPartner ? resolvedPartner.id : (partnerId || null),
    courierName: cleanName,
    amount: amt,
    targetAccount: dest,
    storageFees: stFee,
    returnFees: retFee,
    idempotencyKey: cleanIdem,
    note: String(note || '').trim().slice(0, 160),
    date,
    createdAt: new Date().toISOString(),
  };
  state.courierSettlements.unshift(settlement);

  if (amt > 0) {
    addLedgerEntry(state, {
      entryType: 'courier_settlement',
      category: 'تسوية توصيل',
      title: `تسوية مستحقات ${cleanName} إلى ${resolveChannelMeta(state, dest).name}`,
      amount: amt,
      direction: 'in',
      referenceType: 'courier_settlement',
      referenceId: settlement.id,
      idempotencyKey: `cset:in:${settlement.id}`,
      method: dest,
      accountId: dest,
      date,
    });
    // خصم مبلغ التسوية من عهدة شركات التوصيل (courier_cod) لمنع تضخم الرصيد المعلّق (STEP 51)
    addLedgerEntry(state, {
      entryType: 'courier_settlement',
      category: 'تسوية توصيل',
      title: `تخفيض عهدة ${cleanName} بعد التسوية إلى ${resolveChannelMeta(state, dest).name}`,
      amount: amt,
      direction: 'out',
      referenceType: 'courier_settlement',
      referenceId: settlement.id,
      idempotencyKey: `cset:out:${settlement.id}`,
      method: 'courier_cod',
      accountId: 'courier_cod',
      date,
    });
  }
  const totalDeducted = addLYD(stFee, retFee);
  if (totalDeducted > 0) {
    state.expenses = state.expenses || [];
    state.expenses.unshift({
      id: generateUUID(),
      title: `رسوم تخزين/رواجع — ${cleanName}`,
      amount: totalDeducted,
      cat: 'توصيل',
      date,
      note: `تخزين: ${stFee.toFixed(3)} · رواجع: ${retFee.toFixed(3)}`,
    });
    addLedgerEntry(state, {
      entryType: 'expense',
      category: 'توصيل',
      title: `رسوم تخزين/رواجع مقتطعة (${cleanName})`,
      amount: totalDeducted,
      direction: 'out',
      referenceType: 'courier_settlement',
      referenceId: settlement.id,
      method: 'courier_cod',
      accountId: 'courier_cod',
      date,
    });
  }

  const settleTotal = roundLYD(addLYD(amt, totalDeducted), 3);
  if (settleTotal > 0) {
    const settleLines = [];
    if (amt > 0) {
      settleLines.push({ accountCode: resolveAccountForOperation(state, dest, '1110'), debitLYD: amt, title: `تسوية شركة التوصيل ${cleanName}` });
    }
    if (totalDeducted > 0) {
      settleLines.push({ accountCode: resolveAccountForOperation(state, 'operating_expense', '5240'), debitLYD: totalDeducted, title: `رسوم شركة التوصيل ${cleanName}` });
    }
    settleLines.push({ accountCode: '1140', creditLYD: settleTotal, title: `إقفال رصيد شركة التوصيل ${cleanName}` });
    if (settleLines.length >= 2) {
      postBalancedJournalBatch(state, {
        entryDate: date,
        sourceType: 'courier_settlement',
        sourceId: settlement.id,
        description: `تسوية شركة التوصيل ${cleanName}`,
        idempotencyKey: `cset:${settlement.id}`,
        lines: settleLines,
      });
    }
  }
  appendAudit(state, { action: 'COURIER_SETTLED', entityType: 'logistics', entityId: settlement.id, details: `${cleanName}: استلام ${amt.toFixed(3)} د.ل (${dest}) · رسوم ${totalDeducted.toFixed(3)} د.ل` });
  return settlement;
}

/**
 * مؤشر موثوقية العميل ومخاطر الراجع (قبل الشحن)
 */
export function computeCustomerReturnRisk(state, customerNameOrPhone) {
  const q = String(customerNameOrPhone || '').trim().toLowerCase();
  if (!q) return { level: 'low', delivered: 0, returned: 0, cancelled: 0, recommendDepositPct: 0 };
  let delivered = 0;
  let returned = 0;
  let cancelled = 0;
  for (const b of state.bookings || []) {
    const match = String(b.customer || '').trim().toLowerCase() === q || (b.phone && String(b.phone).trim().toLowerCase() === q);
    if (!match) continue;
    if (b.status === 'delivered') delivered++;
    else if (b.status === 'returned') returned++;
    else if (b.status === 'cancelled') cancelled++;
  }
  const bad = returned + cancelled;
  const total = delivered + bad;
  const badRatio = total > 0 ? bad / total : 0;
  if (returned >= 2 || (total >= 2 && badRatio >= 0.5)) {
    return { level: 'high', delivered, returned, cancelled, recommendDepositPct: 30 };
  }
  if (returned === 1 || cancelled >= 2) {
    return { level: 'medium', delivered, returned, cancelled, recommendDepositPct: 20 };
  }
  return { level: 'low', delivered, returned, cancelled, recommendDepositPct: 0 };
}

/**
 * تحصيل دفعة مختلطة (Split Payment) على أكثر من قناة دفع لنفس الطلبية أو الفاتورة
 * مثال: 60 د.ل كاش + 40 د.ل حوالة مصرفية (LYPay) أو بطاقة تداول
 */
export function recordSplitPayment(state, { orderId = null, invoiceId = null, splits = [], date = todayISO(), note = '' } = {}) {
  const clean = (Array.isArray(splits) ? splits : [])
    .map((s) => ({
      accountId: normalizePaymentAccount(s.method || s.accountId || 'cash', state),
      amount: roundLYD(clampNonNegative(s.amount), 3),
    }))
    .filter((s) => s.amount > 0);
  if (!clean.length) throw new Error('يرجى إدخال قناة دفع ومبلغ واحد على الأقل');

  const results = [];
  for (const leg of clean) {
    const pay = recordPayment(state, {
      orderId,
      invoiceId,
      amount: leg.amount,
      type: 'partial',
      method: leg.accountId,
      date,
      note: note ? `${note} (${resolveChannelMeta(state, leg.accountId).name})` : `دفعة مختلطة — ${resolveChannelMeta(state, leg.accountId).name}`,
    });
    // ضمان تسجيل accountId الدقيق في القيد المرتبط بالدفعة في دفتر القيود
    const ledgerMatch = (state.ledger || []).find((e) => e.referenceId === pay.id);
    if (ledgerMatch) {
      ledgerMatch.method = leg.accountId;
      ledgerMatch.accountId = leg.accountId;
    } else {
      addLedgerEntry(state, {
        entryType: 'payment',
        category: 'تحصيل مبيعات',
        title: `تحصيل (${resolveChannelMeta(state, leg.accountId).name})`,
        amount: leg.amount,
        direction: 'in',
        referenceType: 'payment',
        referenceId: pay.id,
        method: leg.accountId,
        accountId: leg.accountId,
        date,
      });
    }
    results.push({ ...pay, accountId: leg.accountId });
  }
  return {
    splitsCount: results.length,
    totalCollectedLYD: sumLYD(results.map((r) => r.amount)),
    payments: results,
  };
}

/**
 * كشف حساب شركة التوصيل التفصيلي (7 بنود COD + الرصيد الموقّع DEC-08 + سجل الحركات الزمني)
 */
export function buildCourierStatement(state, { partnerId = null, courierName = '', fromDate = null, toDate = null } = {}) {
  const partner = partnerId
    ? (state.logisticsPartners || []).find((p) => p.id === partnerId)
    : (state.logisticsPartners || []).find((p) => p.name === String(courierName || '').trim());
  const targetName = String(courierName || partner?.name || '').trim();
  if (!targetName) {
    const err = new Error('شركة التوصيل غير موجودة');
    err.statusCode = 404;
    throw err;
  }
  const inRange = (d) => {
    const ds = String(d || '').slice(0, 10);
    if (fromDate && ds && ds < fromDate) return false;
    if (toDate && ds && ds > toDate) return false;
    return true;
  };

  let codCollectedLYD = 0;
  let customerPaidShippingLYD = 0;
  let merchantShippingCostLYD = 0;
  let returnFeesLYD = 0;
  let storageFeesLYD = 0;
  let settledCashLYD = 0;
  const transactions = [];

  for (const b of state.bookings || []) {
    if (String(b.courier || '').trim() !== targetName) continue;
    if (!inRange(b.date || b.createdAt)) continue;
    const payer = b.shippingPayer === 'merchant' ? 'merchant' : 'customer';
    const goodsTotal = roundLYD(clampNonNegative(b.total), 3);
    const shipFee = roundLYD(clampNonNegative(b.deliveryFee), 3);
    const deposit = roundLYD(clampNonNegative(b.deposit), 3);

    if (b.status === 'delivered') {
      const goodsDue = Math.max(0, subLYD(goodsTotal, deposit));
      const netDue = payer === 'merchant' ? Math.max(0, subLYD(goodsDue, shipFee)) : goodsDue;
      codCollectedLYD = addLYD(codCollectedLYD, netDue);
      if (payer === 'customer') customerPaidShippingLYD = addLYD(customerPaidShippingLYD, shipFee);
      else merchantShippingCostLYD = addLYD(merchantShippingCostLYD, shipFee);
      transactions.push({
        date: String(b.date || b.createdAt || '').slice(0, 10),
        type: 'order_delivered',
        ref: b.orderNo || b.id,
        description: `تسليم طلبية ${b.customer || ''}`.trim(),
        deltaLYD: netDue,
      });
    } else if (b.status === 'returned') {
      transactions.push({
        date: String(b.date || b.createdAt || '').slice(0, 10),
        type: 'order_returned',
        ref: b.orderNo || b.id,
        description: `مرتجع طلبية ${b.customer || ''}`.trim(),
        deltaLYD: 0,
      });
    }
  }

  for (const st of state.courierSettlements || []) {
    if (String(st.courierName || '').trim() !== targetName) continue;
    if (!inRange(st.date || st.createdAt)) continue;
    const amt = roundLYD(st.amount || 0, 3);
    const rFee = roundLYD(st.returnFees || 0, 3);
    const sFee = roundLYD(st.storageFees || 0, 3);
    settledCashLYD = addLYD(settledCashLYD, amt);
    returnFeesLYD = addLYD(returnFeesLYD, rFee);
    storageFeesLYD = addLYD(storageFeesLYD, sFee);
    const totalOut = addLYD(amt, addLYD(rFee, sFee));
    transactions.push({
      date: String(st.date || st.createdAt || '').slice(0, 10),
      type: 'settlement',
      ref: st.id,
      description: st.note || `تسوية (${st.targetAccount})`,
      deltaLYD: roundLYD(-totalOut, 3),
    });
  }

  transactions.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  let running = 0;
  for (const tx of transactions) {
    running = roundLYD(running + tx.deltaLYD, 3);
    tx.runningBalanceLYD = running;
  }

  const totalDeductions = addLYD(settledCashLYD, addLYD(returnFeesLYD, storageFeesLYD));
  const signedBalanceLYD = roundLYD(subLYD(codCollectedLYD, totalDeductions), 3);
  const balanceDirection = signedBalanceLYD > 0 ? 'receivable' : signedBalanceLYD < 0 ? 'payable' : 'settled';

  return {
    partnerId: partner ? partner.id : null,
    courierName: targetName,
    items7: {
      codCollectedLYD,
      customerPaidShippingLYD,
      merchantShippingCostLYD,
      returnFeesLYD,
      storageFeesLYD,
      settledCashLYD,
      signedBalanceLYD,
    },
    signedBalanceLYD,
    balanceDirection,
    transactions,
  };
}

export function computeCourierPerformance(state) {
  const summary = computeCourierSettlementSummary(state);
  const couriers = summary.couriers.map((c) => {
    const totalShipments = c.deliveredCount + c.returnedCount;
    const deliveryRatePct = totalShipments > 0 ? roundLYD((c.deliveredCount / totalShipments) * 100, 2) : 0;
    const returnRatePct = totalShipments > 0 ? roundLYD((c.returnedCount / totalShipments) * 100, 2) : 0;
    return {
      partnerId: c.partnerId,
      courierName: c.courierName,
      deliveredCount: c.deliveredCount,
      returnedCount: c.returnedCount,
      totalShipments,
      deliveryRatePct,
      returnRatePct,
      grossCollectedForMerchantLYD: c.grossCollectedForMerchantLYD,
      settledLYD: c.settledLYD,
      signedBalanceLYD: c.signedBalanceLYD,
      balanceDirection: c.balanceDirection,
    };
  });
  return { couriers };
}
