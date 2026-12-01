/**
 * src/core/pos.js
 * نواة نظام نقاط البيع الاحترافي (PRO POS) — المرحلة الثامنة (STEP 103 + STEP 104)
 *
 * - دورة حياة الوردية الكاملة: openPosShift, recordShiftCashIO, closePosShift, reopenPosShift
 * - إدارة السلال المعلّقة بالملكية: holdPosCart, listHeldPosCarts, resumePosCart, deleteHeldPosCart
 * - البيع السريع والاستبدال الذري (All-or-Nothing): posCheckout, posExchange
 * - احترام دقة العملة الأساسية للمتجر تلقائياً عبر roundBase (3 خانات لـ LYD/TND/KWD وخانتان لـ USD/EUR/SAR...)
 * - حماية RBAC الصارمة ضمن الصلاحيات الـ 43 المقفلة + Idempotency-Key (DEC-06) + قيود COA متوازنة
 */

import { roundBase, toMilliemes, fromMilliemes, generateUUID, todayISO } from './money.js';
import { ensureDefaultBranchAndWarehouse, getWarehouseBalance, applyWarehouseStockDelta } from './warehouses.js';
import { hasPermission, assertPermission, checkDiscountLimit } from './rbac.js';
import { seedDefaultCoa, postBalancedJournalBatch } from './coa.js';
import { ensurePaymentChannels, normalizePaymentAccount } from './treasury.js';
import { assertNotFrozenByStockAudit } from './stock-audit.js';
import { computeVariantReservations } from './inventory.js';
import { buildInvoiceCodesBundle } from './barcode.js';

function createPosError(code, message, statusCode = 400, details = {}) {
  const err = new Error(message);
  err.code = code;
  err.statusCode = statusCode;
  if (details && Object.keys(details).length > 0) err.details = details;
  return err;
}

function getActorId(actor) {
  return String(actor?.userId || actor?.id || actor?.actorId || 'system');
}

function getActorName(actor) {
  return String(actor?.name || actor?.email || actor?.role || 'مستخدم');
}

function isSupervisor(actor) {
  if (!actor) return true;
  if (actor.role === 'owner') return true;
  return hasPermission(actor, 'pos.shift.close_any');
}

function pushAudit(state, action, actor, details = {}) {
  if (!Array.isArray(state.auditLog)) state.auditLog = [];
  state.auditLog.unshift({
    id: generateUUID(),
    action,
    actorId: getActorId(actor),
    actorName: getActorName(actor),
    at: new Date().toISOString(),
    details,
  });
}

function restoreStateInPlace(target, snapshot) {
  for (const key of Object.keys(target)) {
    if (!(key in snapshot)) delete target[key];
  }
  for (const [k, v] of Object.entries(snapshot)) {
    target[k] = v;
  }
}

export function ensurePosState(state) {
  if (!state || typeof state !== 'object') {
    throw createPosError('INVALID_STATE', 'حالة المشروع غير صالحة', 400);
  }
  if (!Array.isArray(state.posShifts)) state.posShifts = [];
  if (!Array.isArray(state.posShiftCashEvents)) state.posShiftCashEvents = [];
  if (!Array.isArray(state.posHeldCarts)) state.posHeldCarts = [];
  if (!Array.isArray(state.posExchanges)) state.posExchanges = [];
  if (!Array.isArray(state.posReturns)) state.posReturns = [];
  if (!Array.isArray(state.bookings)) state.bookings = [];
  if (!Array.isArray(state.orders)) state.orders = [];
  if (!Array.isArray(state.invoices)) state.invoices = [];
  if (!Array.isArray(state.products)) state.products = [];
  if (!Array.isArray(state.inventory)) state.inventory = [];
  if (!Array.isArray(state.inventoryMovements)) state.inventoryMovements = [];
  if (!Array.isArray(state.auditLog)) state.auditLog = [];
  return state;
}

/**
 * حساب النقد المتوقع بالدرج بدقة المليم داخلياً وتقريب العملة الأساسية
 * expectedCashLYD = openingCashLYD + cashSalesLYD + cashInLYD - cashOutLYD - cashDropsLYD - cashRefundsLYD
 */
export function computeShiftExpectedCash(shift, state = null) {
  const mOpening = toMilliemes(shift?.openingCashLYD || 0);
  const mSales = toMilliemes(shift?.cashSalesLYD || 0);
  const mIn = toMilliemes(shift?.cashInLYD || 0);
  const mOut = toMilliemes(shift?.cashOutLYD || 0);
  const mDrops = toMilliemes(shift?.cashDropsLYD || 0);
  const mRefunds = toMilliemes(shift?.cashRefundsLYD || 0);
  const raw = fromMilliemes(mOpening + mSales + mIn - mOut - mDrops - mRefunds);
  return state ? roundBase(raw, state) : raw;
}

/**
 * فتح وردية كاشير جديدة
 */
export function openPosShift(state, payload = {}, actor = null) {
  ensurePosState(state);
  if (actor) assertPermission(actor, 'pos.shift.open');

  const defaults = ensureDefaultBranchAndWarehouse(state);
  const branchId = String(payload.branchId || defaults.defaultBranch.id).trim();
  const warehouseId = String(payload.warehouseId || defaults.defaultWarehouse.id).trim();

  const branch = (state.branches || []).find((b) => b.id === branchId);
  if (!branch) {
    throw createPosError('BRANCH_NOT_FOUND', 'الفرع المحدد غير موجود', 404, { branchId });
  }
  const warehouse = (state.warehouses || []).find((w) => w.id === warehouseId);
  if (!warehouse) {
    throw createPosError('WAREHOUSE_NOT_FOUND', 'المخزن المحدد غير موجود', 404, { warehouseId });
  }
  if (warehouse.branchId !== branch.id) {
    throw createPosError(
      'ERR_WAREHOUSE_BRANCH_MISMATCH',
      'المخزن المحدد لا يتبع الفرع المختار للوردية',
      400,
      { branchId: branch.id, warehouseId: warehouse.id, warehouseBranchId: warehouse.branchId },
    );
  }

  const rawOpening = payload.openingCashLYD ?? 0;
  const openingNum = Number(rawOpening);
  if (!Number.isFinite(openingNum) || openingNum < 0) {
    throw createPosError('INVALID_OPENING_CASH', 'العهدة الافتتاحية يجب أن تكون رقماً أكبر من أو يساوي صفر', 400);
  }
  const openingCashLYD = roundBase(openingNum, state);

  const actorId = getActorId(actor);
  const existingOpen = state.posShifts.find(
    (s) => s.status === 'open' && s.branchId === branch.id && s.openedBy === actorId,
  );
  if (existingOpen) {
    throw createPosError(
      'ERR_SHIFT_ALREADY_OPEN',
      'لديك وردية مفتوحة بالفعل في هذا الفرع؛ أغلقها قبل فتح وردية جديدة',
      409,
      { activeShiftId: existingOpen.id, branchId: branch.id },
    );
  }

  const now = new Date().toISOString();
  const shift = {
    id: generateUUID(),
    branchId: branch.id,
    warehouseId: warehouse.id,
    openedBy: actorId,
    openedByName: getActorName(actor),
    openedAt: now,
    openingCashLYD,
    cashSalesLYD: 0,
    cardSalesLYD: 0,
    cashInLYD: 0,
    cashOutLYD: 0,
    cashDropsLYD: 0,
    cashRefundsLYD: 0,
    expectedCashLYD: openingCashLYD,
    countedCashLYD: null,
    varianceLYD: null,
    status: 'open',
    closedBy: null,
    closedByName: null,
    closedAt: null,
    closeNote: '',
    firstCloseSnapshot: null,
    reopenHistory: [],
    salesCount: 0,
    exchangeCount: 0,
  };

  state.posShifts.unshift(shift);
  pushAudit(state, 'pos_shift_open', actor, {
    shiftId: shift.id,
    branchId: branch.id,
    warehouseId: warehouse.id,
    openingCashLYD,
  });

  return {
    shift,
    expectedCashLYD: shift.expectedCashLYD,
    varianceLYD: shift.varianceLYD,
  };
}

/**
 * تسجيل حركة نقدية على وردية مفتوحة (تغذية / سحب / توريد للخزينة) محمية بـ Idempotency-Key
 */
export function recordShiftCashIO(state, shiftId, payload = {}, actor = null) {
  ensurePosState(state);
  const shift = state.posShifts.find((s) => s.id === shiftId);
  if (!shift) {
    throw createPosError('SHIFT_NOT_FOUND', 'الوردية غير موجودة', 404, { shiftId });
  }
  if (shift.status !== 'open') {
    throw createPosError('SHIFT_NOT_OPEN', 'لا يمكن تسجيل حركة نقدية على وردية مغلقة', 409, { shiftId });
  }

  const actorId = getActorId(actor);
  if (actor) {
    const canOperateOwn = hasPermission(actor, 'pos.shift.open') && shift.openedBy === actorId;
    if (!canOperateOwn && !isSupervisor(actor)) {
      throw createPosError('FORBIDDEN', 'لا تملك صلاحية تسجيل حركة نقدية على هذه الوردية', 403);
    }
  }

  const eventType = String(payload.eventType || '').trim();
  if (!['cash_in', 'cash_out', 'drop'].includes(eventType)) {
    throw createPosError('INVALID_CASH_EVENT_TYPE', 'نوع الحركة النقدية يجب أن يكون cash_in أو cash_out أو drop', 400);
  }

  const amountNum = Number(payload.amountLYD);
  if (!Number.isFinite(amountNum) || amountNum <= 0) {
    throw createPosError('INVALID_CASH_AMOUNT', 'مبلغ الحركة النقدية يجب أن يكون أكبر من صفر', 400);
  }
  const amountLYD = roundBase(amountNum, state);

  const reason = String(payload.reason || '').trim();
  if (!reason) {
    throw createPosError('CASH_EVENT_REASON_REQUIRED', 'يجب إدخال سبب الحركة النقدية', 400);
  }

  const idempotencyKey = String(payload.idempotencyKey || '').trim();
  if (idempotencyKey) {
    const dup = state.posShiftCashEvents.find((e) => e.idempotencyKey === idempotencyKey);
    if (dup) {
      throw createPosError('DUPLICATE_IDEMPOTENCY_KEY', 'تم تسجيل هذه الحركة النقدية مسبقاً بنفس المفتاح', 409, {
        existingEventId: dup.id,
      });
    }
  }

  const currentExpected = computeShiftExpectedCash(shift, state);
  if ((eventType === 'cash_out' || eventType === 'drop') && toMilliemes(amountLYD) > toMilliemes(currentExpected)) {
    throw createPosError(
      'INSUFFICIENT_SHIFT_CASH',
      'الرصيد النقدي المتوقع في الدرج لا يكفي لتنفيذ السحب أو التوريد',
      409,
      { expectedCashLYD: currentExpected, requestedLYD: amountLYD },
    );
  }

  const event = {
    id: generateUUID(),
    shiftId: shift.id,
    eventType,
    amountLYD,
    reason,
    idempotencyKey: idempotencyKey || null,
    createdBy: actorId,
    createdByName: getActorName(actor),
    createdAt: new Date().toISOString(),
  };

  state.posShiftCashEvents.unshift(event);
  if (eventType === 'cash_in') {
    shift.cashInLYD = roundBase(fromMilliemes(toMilliemes(shift.cashInLYD || 0) + toMilliemes(amountLYD)), state);
  } else if (eventType === 'cash_out') {
    shift.cashOutLYD = roundBase(fromMilliemes(toMilliemes(shift.cashOutLYD || 0) + toMilliemes(amountLYD)), state);
  } else if (eventType === 'drop') {
    shift.cashDropsLYD = roundBase(fromMilliemes(toMilliemes(shift.cashDropsLYD || 0) + toMilliemes(amountLYD)), state);
  }
  shift.expectedCashLYD = computeShiftExpectedCash(shift, state);

  pushAudit(state, `pos_shift_${eventType}`, actor, {
    shiftId: shift.id,
    eventId: event.id,
    amountLYD,
    reason,
    expectedCashLYD: shift.expectedCashLYD,
  });

  return {
    event,
    shift,
    expectedCashLYD: shift.expectedCashLYD,
    varianceLYD: shift.varianceLYD,
  };
}

/**
 * إغلاق وردية مفتوحة وحساب الفارق بدقة العملة الأساسية
 */
export function closePosShift(state, shiftId, payload = {}, actor = null) {
  ensurePosState(state);
  const shift = state.posShifts.find((s) => s.id === shiftId);
  if (!shift) {
    throw createPosError('SHIFT_NOT_FOUND', 'الوردية غير موجودة', 404, { shiftId });
  }
  if (shift.status !== 'open') {
    throw createPosError('SHIFT_ALREADY_CLOSED', 'الوردية مغلقة بالفعل', 409, { shiftId });
  }

  const actorId = getActorId(actor);
  if (actor) {
    if (shift.openedBy === actorId) {
      if (!hasPermission(actor, 'pos.shift.close_own') && !isSupervisor(actor)) {
        throw createPosError('FORBIDDEN', 'لا تملك صلاحية إغلاق الوردية', 403);
      }
    } else if (!isSupervisor(actor)) {
      throw createPosError(
        'ERR_FORBIDDEN_CLOSE_OTHER_SHIFT',
        'لا يمكن إغلاق وردية مستخدم آخر دون صلاحية إشرافية (pos.shift.close_any)',
        403,
        { shiftId, openedBy: shift.openedBy, actorId },
      );
    }
  }

  const countedNum = Number(payload.countedCashLYD);
  if (!Number.isFinite(countedNum) || countedNum < 0) {
    throw createPosError('INVALID_COUNTED_CASH', 'المبلغ المعدود عند الإغلاق يجب أن يكون رقماً >= 0', 400);
  }
  const countedCashLYD = roundBase(countedNum, state);
  const expectedCashLYD = computeShiftExpectedCash(shift, state);
  const varianceLYD = roundBase(fromMilliemes(toMilliemes(countedCashLYD) - toMilliemes(expectedCashLYD)), state);

  const closedAt = new Date().toISOString();
  const closeNote = String(payload.closeNote || '').trim();

  shift.expectedCashLYD = expectedCashLYD;
  shift.countedCashLYD = countedCashLYD;
  shift.varianceLYD = varianceLYD;
  shift.status = 'closed';
  shift.closedBy = actorId;
  shift.closedByName = getActorName(actor);
  shift.closedAt = closedAt;
  shift.closeNote = closeNote;

  if (!shift.firstCloseSnapshot) {
    shift.firstCloseSnapshot = {
      closedBy: actorId,
      closedByName: shift.closedByName,
      closedAt,
      expectedCashLYD,
      countedCashLYD,
      varianceLYD,
      closeNote,
    };
  }

  pushAudit(state, 'pos_shift_close', actor, {
    shiftId: shift.id,
    expectedCashLYD,
    countedCashLYD,
    varianceLYD,
    closeNote,
  });

  return {
    shift,
    expectedCashLYD,
    varianceLYD,
  };
}

/**
 * إعادة فتح وردية مغلقة بصلاحية إشرافية وسبب إلزامي دون مسح سجل الإغلاق الأول
 */
export function reopenPosShift(state, shiftId, payload = {}, actor = null) {
  ensurePosState(state);
  if (actor && !isSupervisor(actor)) {
    throw createPosError('FORBIDDEN', 'إعادة فتح الوردية المغلقة تتطلب صلاحية إشرافية (pos.shift.close_any)', 403);
  }

  const shift = state.posShifts.find((s) => s.id === shiftId);
  if (!shift) {
    throw createPosError('SHIFT_NOT_FOUND', 'الوردية غير موجودة', 404, { shiftId });
  }
  if (shift.status !== 'closed') {
    throw createPosError('SHIFT_NOT_CLOSED', 'الوردية مفتوحة بالفعل', 409, { shiftId });
  }

  const reason = String(payload.reason || '').trim();
  if (!reason) {
    throw createPosError('REOPEN_REASON_REQUIRED', 'يجب كتابة سبب واضح لإعادة فتح الوردية المغلقة', 400);
  }

  const anotherOpen = state.posShifts.find(
    (s) => s.id !== shift.id && s.status === 'open' && s.branchId === shift.branchId && s.openedBy === shift.openedBy,
  );
  if (anotherOpen) {
    throw createPosError(
      'ERR_SHIFT_ALREADY_OPEN',
      'لا يمكن إعادة فتح هذه الوردية لوجود وردية أخرى مفتوحة لنفس الكاشير في هذا الفرع',
      409,
      { activeShiftId: anotherOpen.id },
    );
  }

  if (!Array.isArray(shift.reopenHistory)) shift.reopenHistory = [];
  const reopenedAt = new Date().toISOString();
  shift.reopenHistory.push({
    previousClosedAt: shift.closedAt,
    previousClosedBy: shift.closedBy,
    previousExpectedCashLYD: shift.expectedCashLYD,
    previousCountedCashLYD: shift.countedCashLYD,
    previousVarianceLYD: shift.varianceLYD,
    previousCloseNote: shift.closeNote,
    reopenedAt,
    reopenedBy: getActorId(actor),
    reopenedByName: getActorName(actor),
    reason,
  });

  shift.status = 'open';
  shift.expectedCashLYD = computeShiftExpectedCash(shift, state);

  pushAudit(state, 'pos_shift_reopen', actor, {
    shiftId: shift.id,
    reason,
    preservedFirstCloseAt: shift.firstCloseSnapshot?.closedAt || null,
  });

  return {
    shift,
    expectedCashLYD: shift.expectedCashLYD,
    varianceLYD: shift.varianceLYD,
  };
}

/**
 * تعليق سلة نقاط بيع مع حفظ الملكية والتحقق من تطابق الفرع/الوردية/العميل
 */
export function holdPosCart(state, payload = {}, actor = null) {
  ensurePosState(state);
  if (actor) assertPermission(actor, 'pos.sell');

  const cart = Array.isArray(payload.cart) ? payload.cart : [];
  if (cart.length === 0) {
    throw createPosError('EMPTY_CART', 'لا يمكن تعليق سلة فارغة', 400);
  }

  const defaults = ensureDefaultBranchAndWarehouse(state);
  const branchId = String(payload.branchId || defaults.defaultBranch.id).trim();
  const branch = (state.branches || []).find((b) => b.id === branchId);
  if (!branch) {
    throw createPosError('BRANCH_NOT_FOUND', 'الفرع المحدد غير موجود', 404, { branchId });
  }

  let shiftId = payload.shiftId ? String(payload.shiftId).trim() : null;
  if (shiftId) {
    const shift = state.posShifts.find((s) => s.id === shiftId);
    if (!shift) {
      throw createPosError('SHIFT_NOT_FOUND', 'الوردية المرتبطة بالسلة غير موجودة', 404, { shiftId });
    }
    if (shift.branchId !== branch.id) {
      throw createPosError('ERR_WAREHOUSE_BRANCH_MISMATCH', 'الوردية لا تتبع نفس فرع السلة المعلّقة', 400);
    }
  }

  let customerId = payload.customerId ? String(payload.customerId).trim() : null;
  if (customerId) {
    const customer = (state.customers || []).find((c) => c.id === customerId);
    if (!customer) {
      throw createPosError('CUSTOMER_NOT_FOUND', 'العميل المرتبط بالسلة غير موجود', 404, { customerId });
    }
  }

  const heldCart = {
    id: generateUUID(),
    branchId: branch.id,
    shiftId,
    label: String(payload.label || 'سلة معلقة').trim() || 'سلة معلقة',
    cart: structuredClone(cart),
    customerId,
    createdBy: getActorId(actor),
    createdByName: getActorName(actor),
    createdAt: new Date().toISOString(),
  };

  state.posHeldCarts.unshift(heldCart);
  pushAudit(state, 'pos_cart_hold', actor, {
    heldCartId: heldCart.id,
    branchId: branch.id,
    itemsCount: cart.length,
  });

  return { heldCart };
}

/**
 * استعراض السلال المعلّقة وفق قواعد الملكية
 */
export function listHeldPosCarts(state, query = {}, actor = null) {
  ensurePosState(state);
  if (actor) assertPermission(actor, 'pos.sell');
  const actorId = getActorId(actor);
  const canSeeAll = isSupervisor(actor);
  const branchId = query?.branchId ? String(query.branchId).trim() : null;

  return state.posHeldCarts.filter((c) => {
    if (branchId && c.branchId !== branchId) return false;
    if (canSeeAll) return true;
    return c.createdBy === actorId;
  });
}

/**
 * استئناف سلة معلّقة مع التحقق الصارم من الملكية
 */
export function resumePosCart(state, cartId, actor = null, options = {}) {
  ensurePosState(state);
  if (actor) assertPermission(actor, 'pos.sell');

  const idx = state.posHeldCarts.findIndex((c) => c.id === cartId);
  if (idx === -1) {
    throw createPosError('HELD_CART_NOT_FOUND', 'السلة المعلّقة غير موجودة', 404, { cartId });
  }

  const heldCart = state.posHeldCarts[idx];
  const actorId = getActorId(actor);
  if (actor && heldCart.createdBy !== actorId && !isSupervisor(actor)) {
    throw createPosError(
      'ERR_HELD_CART_OWNERSHIP',
      'لا يمكنك استئناف سلة معلّقة تخص مستخدماً آخر',
      403,
      { cartId, createdBy: heldCart.createdBy, actorId },
    );
  }

  if (!options.keep) {
    state.posHeldCarts.splice(idx, 1);
  }

  pushAudit(state, 'pos_cart_resume', actor, {
    heldCartId: heldCart.id,
    kept: Boolean(options.keep),
  });

  return { heldCart };
}

/**
 * حذف سلة معلّقة مع التحقق الصارم من الملكية
 */
export function deleteHeldPosCart(state, cartId, actor = null) {
  ensurePosState(state);
  if (actor) assertPermission(actor, 'pos.sell');

  const idx = state.posHeldCarts.findIndex((c) => c.id === cartId);
  if (idx === -1) {
    throw createPosError('HELD_CART_NOT_FOUND', 'السلة المعلّقة غير موجودة', 404, { cartId });
  }

  const heldCart = state.posHeldCarts[idx];
  const actorId = getActorId(actor);
  if (actor && heldCart.createdBy !== actorId && !isSupervisor(actor)) {
    throw createPosError(
      'ERR_HELD_CART_OWNERSHIP',
      'لا يمكنك حذف سلة معلّقة تخص مستخدماً آخر',
      403,
      { cartId, createdBy: heldCart.createdBy, actorId },
    );
  }

  state.posHeldCarts.splice(idx, 1);
  pushAudit(state, 'pos_cart_delete', actor, { heldCartId: heldCart.id });
  return { deleted: true, id: heldCart.id };
}

// ---------------------------------------------------------------------------
// STEP 104: helpers for stock, payment channels, discount, checkout & exchange
// ---------------------------------------------------------------------------

function resolvePaymentCoaInfo(state, rawMethod) {
  const channels = ensurePaymentChannels(state);
  const normId = normalizePaymentAccount(rawMethod || 'cash', state);
  const ch = channels.find((c) => c.id === normId) || channels.find((c) => c.id === 'cash') || channels[0];
  const isCash = ch ? (ch.id === 'cash' || ch.coaCode === '1110') : (normId === 'cash');
  const defaultCoaById = {
    cash: '1110',
    bank: '1120',
    mobicash: '1121',
    sadad: '1122',
    tadawul: '1123',
    bank_card: '1124',
  };
  const coaCode = String(ch?.coaCode || defaultCoaById[ch?.id] || '1110');
  return {
    channelId: ch?.id || normId || 'cash',
    channelName: ch?.name || 'نقداً',
    coaCode,
    isCash,
  };
}

function getAllProductsList(state) {
  const out = [];
  if (Array.isArray(state.menuItems)) out.push(...state.menuItems);
  if (Array.isArray(state.products)) out.push(...state.products);
  return out;
}

function resolvePosLineTarget(state, rawItem) {
  const qty = Number(rawItem?.qty ?? 1);
  if (!Number.isFinite(qty) || qty <= 0) {
    throw createPosError('INVALID_ITEM_QTY', 'الكمية يجب أن تكون أكبر من صفر', 400);
  }

  let product = null;
  let variant = null;
  let invItem = null;

  if (rawItem.productId) {
    product = getAllProductsList(state).find((p) => p.id === rawItem.productId) || null;
  }
  if (rawItem.variantId) {
    if (product && Array.isArray(product.variants)) {
      variant = product.variants.find((v) => v.id === rawItem.variantId) || null;
    } else {
      for (const p of getAllProductsList(state)) {
        const found = (p.variants || []).find((v) => v.id === rawItem.variantId);
        if (found) {
          product = p;
          variant = found;
          break;
        }
      }
    }
    if (!variant) {
      throw createPosError('VARIANT_NOT_FOUND', 'المتغير المحدد غير موجود', 404, { variantId: rawItem.variantId });
    }
  }
  if (rawItem.inventoryItemId) {
    invItem = (state.inventory || []).find((i) => i.id === rawItem.inventoryItemId) || null;
    if (!invItem) {
      throw createPosError('INVENTORY_ITEM_NOT_FOUND', 'صنف المخزون غير موجود', 404, { inventoryItemId: rawItem.inventoryItemId });
    }
  }
  if (!product && !variant && !invItem && rawItem.barcode) {
    const code = String(rawItem.barcode).trim();
    for (const p of getAllProductsList(state)) {
      const fv = (p.variants || []).find((v) => v.barcode === code || v.sku === code);
      if (fv) {
        product = p;
        variant = fv;
        break;
      }
      if (p.barcode === code || p.sku === code) {
        product = p;
        break;
      }
    }
    if (!product && !variant) {
      invItem = (state.inventory || []).find((i) => i.barcode === code || i.sku === code) || null;
    }
  }

  if (!product && !variant && !invItem) {
    throw createPosError('POS_ITEM_NOT_FOUND', 'الصنف أو المنتج غير موجود', 404);
  }

  // STEP 105B (Gate 11.1): السعر يُجلب حصراً من سجلات الخادم (تجاهل أي unitPrice مرسل من العميل)
  const unitPriceRaw = Number(variant?.price ?? product?.price ?? invItem?.sellPrice ?? invItem?.unitCost ?? 0);
  if (!Number.isFinite(unitPriceRaw) || unitPriceRaw < 0) {
    throw createPosError('INVALID_UNIT_PRICE', 'سعر الوحدة غير صالح', 400);
  }
  const unitPrice = roundBase(unitPriceRaw, state);
  const name = variant
    ? `${product?.name || 'منتج'} — ${variant.label || variant.sku || variant.id}`
    : (product?.name || invItem?.name || 'صنف');

  return { product, variant, invItem, qty, unitPrice, name };
}

/** أرصدة ما مسّته العملية فقط، ليحدّث العميل شاشته دون إعادة تحميل المتجر. */
function buildStockAfter(state, items) {
  const seen = new Map();
  for (const it of items || []) {
    if (!it?.productId) continue;
    const product = getAllProductsList(state).find((p) => p.id === it.productId);
    const variant = it.variantId ? (product?.variants || []).find((v) => v.id === it.variantId) : null;
    const raw = variant ? (variant.qty ?? variant.stock) : product?.stock;
    seen.set(`${it.productId}:${it.variantId || ''}`, {
      productId: it.productId,
      variantId: it.variantId || null,
      onHand: raw === undefined || raw === null ? null : Number(raw),
    });
  }
  return [...seen.values()];
}

function deductPosStock(state, warehouseId, target, actor, referenceId, movementType = 'pos_sale') {
  const { variant, invItem, product, qty } = target;

  // منتج له متغيرات لا يُباع إلا بمتغير محدد: وإلا صدرت فاتورة بلا خصم مخزون (F29).
  // الفحص عند الخصم لا عند تحديد الصنف، حتى يبقى إرجاع الفواتير القديمة ممكناً.
  if (product && !variant && !invItem && (product.variants || []).length > 0) {
    throw createPosError('VARIANT_REQUIRED', `اختر المقاس أو اللون للصنف (${product.name})`, 400, { productId: product.id });
  }

  // فحص تجميد الجرد (DEC-05 freeze_scope)
  assertNotFrozenByStockAudit(state, warehouseId, {
    variantId: variant?.id || null,
    inventoryItemId: invItem?.id || null,
  });

  let unitCost = 0;

  if (variant) {
    if (variant.isActive === false) {
      throw createPosError('VARIANT_INACTIVE', 'لا يمكن بيع متغير معطّل', 409, { variantId: variant.id });
    }
    const reservations = computeVariantReservations(state, variant.id);
    const onHand = Number(variant.qty ?? variant.stock ?? 0);
    const available = onHand - Number(reservations.reservedQty || 0);
    if (qty > available) {
      throw createPosError(
        'OUT_OF_STOCK_LAST_UNIT',
        `الكمية المتاحة للبيع من (${target.name}) غير كافية: المتاح ${available} والمطلوب ${qty}`,
        409,
        { variantId: variant.id, available, requested: qty },
      );
    }

    const whBal = getWarehouseBalance(state, { warehouseId, variantId: variant.id });
    unitCost = Number(whBal?.avgUnitCostLYD || variant.costPrice || product?.costPrice || 0);

    // خصم من المتغير + تحديث رصيد المخزن ورفع stockRevision
    variant.qty = Number((onHand - qty).toFixed(4));
    if (whBal) {
      applyWarehouseStockDelta(state, { warehouseId, variantId: variant.id, qtyDelta: -qty, unitCostLYD: unitCost });
    } else {
      // مزامنة أولية ثم خصم لرفع stockRevision بشكل رتيب
      applyWarehouseStockDelta(state, { warehouseId, variantId: variant.id, qtyDelta: onHand, unitCostLYD: unitCost });
      applyWarehouseStockDelta(state, { warehouseId, variantId: variant.id, qtyDelta: -qty, unitCostLYD: unitCost });
    }
  } else if (invItem) {
    const onHand = Number(invItem.qty ?? 0);
    if (qty > onHand) {
      throw createPosError(
        'OUT_OF_STOCK_LAST_UNIT',
        `الكمية المتاحة من (${target.name}) غير كافية: المتاح ${onHand} والمطلوب ${qty}`,
        409,
        { inventoryItemId: invItem.id, available: onHand, requested: qty },
      );
    }
    const whBal = getWarehouseBalance(state, { warehouseId, inventoryItemId: invItem.id });
    unitCost = Number(whBal?.avgUnitCostLYD || invItem.unitCost || 0);
    invItem.qty = Number((onHand - qty).toFixed(4));
    if (whBal) {
      applyWarehouseStockDelta(state, { warehouseId, inventoryItemId: invItem.id, qtyDelta: -qty, unitCostLYD: unitCost });
    } else {
      applyWarehouseStockDelta(state, { warehouseId, inventoryItemId: invItem.id, qtyDelta: onHand, unitCostLYD: unitCost });
      applyWarehouseStockDelta(state, { warehouseId, inventoryItemId: invItem.id, qtyDelta: -qty, unitCostLYD: unitCost });
    }
  } else if (product) {
    const hasStockField = product.stock !== undefined && product.stock !== null && Number.isFinite(Number(product.stock));
    if (hasStockField) {
      const onHand = Number(product.stock);
      if (qty > onHand) {
        throw createPosError(
          'OUT_OF_STOCK_LAST_UNIT',
          `الكمية المتاحة من (${target.name}) غير كافية: المتاح ${onHand} والمطلوب ${qty}`,
          409,
          { productId: product.id, available: onHand, requested: qty },
        );
      }
      product.stock = Number((onHand - qty).toFixed(4));
    }
    unitCost = Number(product.costPrice || product.cost || 0);
    const wh = (state.warehouses || []).find((w) => w.id === warehouseId);
    if (wh) wh.stockRevision = (Number(wh.stockRevision) || 1) + 1;
  }

  state.inventoryMovements.unshift({
    id: generateUUID(),
    type: movementType,
    warehouseId,
    productId: product?.id || null,
    variantId: variant?.id || null,
    inventoryItemId: invItem?.id || null,
    qtyDelta: -qty,
    unitCostLYD: roundBase(unitCost, state),
    referenceId,
    actorId: getActorId(actor),
    date: todayISO(),
    createdAt: new Date().toISOString(),
  });

  return roundBase(fromMilliemes(toMilliemes(unitCost * qty)), state);
}

function restockPosItem(state, warehouseId, target, actor, referenceId, movementType = 'pos_exchange_in') {
  const { variant, invItem, product, qty } = target;

  assertNotFrozenByStockAudit(state, warehouseId, {
    variantId: variant?.id || null,
    inventoryItemId: invItem?.id || null,
  });

  let unitCost = 0;
  if (variant) {
    const onHand = Number(variant.qty ?? variant.stock ?? 0);
    const whBal = getWarehouseBalance(state, { warehouseId, variantId: variant.id });
    unitCost = Number(whBal?.avgUnitCostLYD || variant.costPrice || product?.costPrice || 0);
    variant.qty = Number((onHand + qty).toFixed(4));
    applyWarehouseStockDelta(state, { warehouseId, variantId: variant.id, qtyDelta: qty, unitCostLYD: unitCost });
  } else if (invItem) {
    const onHand = Number(invItem.qty ?? 0);
    const whBal = getWarehouseBalance(state, { warehouseId, inventoryItemId: invItem.id });
    unitCost = Number(whBal?.avgUnitCostLYD || invItem.unitCost || 0);
    invItem.qty = Number((onHand + qty).toFixed(4));
    applyWarehouseStockDelta(state, { warehouseId, inventoryItemId: invItem.id, qtyDelta: qty, unitCostLYD: unitCost });
  } else if (product) {
    if (product.stock !== undefined && product.stock !== null && Number.isFinite(Number(product.stock))) {
      product.stock = Number((Number(product.stock) + qty).toFixed(4));
    }
    unitCost = Number(product.costPrice || product.cost || 0);
    const wh = (state.warehouses || []).find((w) => w.id === warehouseId);
    if (wh) wh.stockRevision = (Number(wh.stockRevision) || 1) + 1;
  }

  state.inventoryMovements.unshift({
    id: generateUUID(),
    type: movementType,
    warehouseId,
    productId: product?.id || null,
    variantId: variant?.id || null,
    inventoryItemId: invItem?.id || null,
    qtyDelta: qty,
    unitCostLYD: roundBase(unitCost, state),
    referenceId,
    actorId: getActorId(actor),
    date: todayISO(),
    createdAt: new Date().toISOString(),
  });

  return roundBase(fromMilliemes(toMilliemes(unitCost * qty)), state);
}

/**
 * البيع السريع الذري (All-or-Nothing) مع التراجع الكامل عند أي فشل جزئي
 */
export function posCheckout(state, payload = {}, actor = null, hooks = {}) {
  ensurePosState(state);
  if (actor) assertPermission(actor, 'pos.sell');

  const idempotencyKey = String(payload.idempotencyKey || '').trim();
  if (!idempotencyKey) {
    throw createPosError('MISSING_IDEMPOTENCY_KEY', 'مفتاح منع التكرار (Idempotency-Key) إلزامي لعملية البيع (DEC-06)', 400);
  }
  const existingInv = (state.invoices || []).find((inv) => inv.posIdempotencyKey === idempotencyKey);
  if (existingInv) {
    const recoveredCodes = buildInvoiceCodesBundle(existingInv, { storeName: state.storeName || 'متجر' });
    throw createPosError('DUPLICATE_IDEMPOTENCY_KEY', 'تم تنفيذ عملية البيع هذه مسبقاً بنفس مفتاح منع التكرار', 409, {
      recoverable: true,
      invoiceId: existingInv.id,
      invoiceNo: existingInv.invoiceNo,
      invoice: existingInv,
      codes: recoveredCodes,
    });
  }

  const actorId = getActorId(actor);
  let shift = payload.shiftId
    ? state.posShifts.find((s) => s.id === payload.shiftId)
    : state.posShifts.find((s) => s.status === 'open' && s.openedBy === actorId);
  if (!shift || shift.status !== 'open') {
    throw createPosError('ERR_NO_OPEN_SHIFT', 'يجب فتح وردية كاشير قبل تنفيذ عملية البيع', 409);
  }

  const rawItems = Array.isArray(payload.items) ? payload.items : [];
  if (rawItems.length === 0) {
    throw createPosError('EMPTY_CART', 'السلة فارغة؛ أضف صنفاً واحداً على الأقل قبل الدفع', 400);
  }

  // نسخة احتياطية كاملة لضمان All-or-Nothing Rollback عند أي فشل جزئي
  const snapshot = structuredClone(state);

  try {
    seedDefaultCoa(state);
    ensurePaymentChannels(state);

    // إعادة ربط مرجع الوردية داخل الحالة الحالية
    shift = state.posShifts.find((s) => s.id === shift.id);

    const invoiceId = generateUUID();
    const orderId = generateUUID();
    const invoiceNo = `POS-${1000 + state.invoices.length + 1}`;
    const resolvedLines = [];
    let subtotalM = 0;
    let totalCogsM = 0;

    let lineDiscountsM = 0;
    const lineReasons = [];

    for (const rawItem of rawItems) {
      const target = resolvePosLineTarget(state, rawItem);
      const grossLineTotal = roundBase(fromMilliemes(toMilliemes(target.unitPrice * target.qty)), state);
      const lineCogs = deductPosStock(state, shift.warehouseId, target, actor, invoiceId, 'pos_sale');

      // STEP 105B: خصم على مستوى الصنف (Line-Level Discount: percent / fixed / per_unit)
      let lineDiscountAmount = 0;
      let lineDiscountReason = '';
      const rawLd = rawItem.discount || rawItem.lineDiscount || null;
      if (rawLd && Number(rawLd.value ?? 0) > 0) {
        const ldType = String(rawLd.type || 'percent').trim();
        const ldVal = Number(rawLd.value);
        lineDiscountReason = String(rawLd.reason || '').trim();
        if (!Number.isFinite(ldVal) || ldVal < 0) {
          throw createPosError('INVALID_DISCOUNT', 'قيمة خصم الصنف غير صالحة', 400);
        }
        if (ldType === 'percent') {
          lineDiscountAmount = roundBase((grossLineTotal * ldVal) / 100, state);
        } else if (ldType === 'fixed') {
          lineDiscountAmount = roundBase(ldVal, state);
        } else if (ldType === 'per_unit') {
          lineDiscountAmount = roundBase(ldVal * target.qty, state);
        } else {
          throw createPosError('INVALID_DISCOUNT_TYPE', 'نوع خصم الصنف يجب أن يكون percent أو fixed أو per_unit', 400);
        }
        if (lineDiscountAmount > grossLineTotal) {
          throw createPosError('INVALID_DISCOUNT', 'قيمة خصم الصنف تتجاوز إجمالي السطر', 400);
        }
        if (lineDiscountAmount > 0 && lineDiscountReason) lineReasons.push(lineDiscountReason);
      }

      const netLineTotal = roundBase(fromMilliemes(toMilliemes(grossLineTotal) - toMilliemes(lineDiscountAmount)), state);
      const netUnitPrice = target.qty > 0 ? roundBase(netLineTotal / target.qty, state) : target.unitPrice;
      subtotalM += toMilliemes(grossLineTotal);
      lineDiscountsM += toMilliemes(lineDiscountAmount);
      totalCogsM += toMilliemes(lineCogs);

      resolvedLines.push({
        productId: target.product?.id || null,
        variantId: target.variant?.id || null,
        inventoryItemId: target.invItem?.id || null,
        name: target.name,
        qty: target.qty,
        returnedQty: 0,
        unitPrice: target.unitPrice,
        netUnitPrice,
        grossTotal: grossLineTotal,
        lineDiscountAmount,
        lineDiscountReason,
        total: netLineTotal,
        cogs: lineCogs,
      });
    }

    const subtotal = roundBase(fromMilliemes(subtotalM), state);
    const lineDiscountsTotal = roundBase(fromMilliemes(lineDiscountsM), state);
    const afterLineSubtotalM = subtotalM - lineDiscountsM;
    const afterLineSubtotal = roundBase(fromMilliemes(afterLineSubtotalM), state);
    const totalCogs = roundBase(fromMilliemes(totalCogsM), state);

    // حساب خصم إجمالي الفاتورة + دمج خصم الأسطر والتحقق الخادمي الصارم من pos.discount و pos.discount_max_pct
    let invoiceDiscountAmount = 0;
    let discountReason = '';
    if (payload.discount && Number(payload.discount.value ?? 0) > 0) {
      const dType = String(payload.discount.type || 'percent').trim();
      const dVal = Number(payload.discount.value);
      discountReason = String(payload.discount.reason || '').trim();
      if (!Number.isFinite(dVal) || dVal < 0) {
        throw createPosError('INVALID_DISCOUNT', 'قيمة الخصم غير صالحة', 400);
      }
      if (dType === 'percent') {
        invoiceDiscountAmount = roundBase((afterLineSubtotal * dVal) / 100, state);
      } else if (dType === 'fixed') {
        invoiceDiscountAmount = roundBase(dVal, state);
      } else if (dType === 'final_price') {
        if (dVal > afterLineSubtotal) {
          throw createPosError('INVALID_DISCOUNT', 'السعر النهائي بعد الخصم لا يمكن أن يتجاوز الإجمالي', 400);
        }
        invoiceDiscountAmount = roundBase(fromMilliemes(afterLineSubtotalM - toMilliemes(dVal)), state);
      } else {
        throw createPosError('INVALID_DISCOUNT_TYPE', 'نوع الخصم يجب أن يكون percent أو fixed أو final_price', 400);
      }

      if (invoiceDiscountAmount > afterLineSubtotal) {
        throw createPosError('INVALID_DISCOUNT', 'قيمة الخصم تتجاوز إجمالي الفاتورة', 400);
      }
    }

    const discountAmount = roundBase(fromMilliemes(lineDiscountsM + toMilliemes(invoiceDiscountAmount)), state);
    const discountPct = subtotal > 0 ? (discountAmount / subtotal) * 100 : 0;
    const effectiveReason = discountReason || lineReasons.join(' | ');

    if (discountAmount > 0) {
      if (!effectiveReason) {
        throw createPosError('DISCOUNT_REASON_REQUIRED', 'يجب إدخال سبب الخصم', 400);
      }
      if (actor) {
        const check = checkDiscountLimit(actor, discountPct);
        if (!check.allowed) {
          throw createPosError(
            check.reason === 'ERR_DISCOUNT_LIMIT_EXCEEDED' ? 'POS_DISCOUNT_EXCEEDS_LIMIT' : 'FORBIDDEN',
            check.reason === 'ERR_DISCOUNT_LIMIT_EXCEEDED'
              ? `نسبة الخصم المطلوبة (${discountPct.toFixed(1)}%) تتجاوز الحد الأقصى المسموح لك (${check.maxPct}%)`
              : 'لا تملك صلاحية تطبيق الخصم في نقطة البيع (pos.discount)',
            403,
            { requestedPct: discountPct, maxPct: check.maxPct },
          );
        }
      }
    }
    discountReason = effectiveReason;

    const netTotal = roundBase(fromMilliemes(subtotalM - toMilliemes(discountAmount)), state);

    // التحقق من العميل إن وُجد
    let customer = null;
    if (payload.customerId) {
      customer = (state.customers || []).find((c) => c.id === payload.customerId) || null;
      if (!customer) {
        throw createPosError('CUSTOMER_NOT_FOUND', 'العميل المحدد غير موجود', 404);
      }
    }

    // تحليل المدفوعات (نقد / بطاقة / دفع مختلط / بيع آجل)
    const rawPayments = Array.isArray(payload.payments) ? payload.payments : [];
    const normalizedPayments = [];
    let paidM = 0;

    for (const p of rawPayments) {
      const amt = roundBase(Number(p?.amount ?? 0), state);
      if (!Number.isFinite(amt) || amt <= 0) continue;
      const meta = resolvePaymentCoaInfo(state, p.channelId || p.method || 'cash');
      normalizedPayments.push({
        channelId: meta.channelId,
        channelName: meta.channelName,
        coaCode: meta.coaCode,
        isCash: meta.isCash,
        amount: amt,
      });
      paidM += toMilliemes(amt);
    }

    const paidTotal = roundBase(fromMilliemes(paidM), state);
    if (paidM > toMilliemes(netTotal)) {
      throw createPosError('PAYMENT_EXCEEDS_TOTAL', 'مجموع الدفعات يتجاوز صافي الفاتورة', 400, {
        paidTotal,
        netTotal,
      });
    }

    const creditAmount = roundBase(fromMilliemes(toMilliemes(netTotal) - paidM), state);
    if (creditAmount > 0 && !customer) {
      throw createPosError('CREDIT_REQUIRES_CUSTOMER', 'البيع الآجل أو الدفع الجزئي يتطلب اختيار عميل مسجّل', 400);
    }

    const now = new Date().toISOString();
    const today = todayISO();

    const order = {
      id: orderId,
      source: 'pos',
      shiftId: shift.id,
      branchId: shift.branchId,
      warehouseId: shift.warehouseId,
      customerId: customer?.id || null,
      customerName: customer?.name || 'عميل نقدي (POS)',
      customerPhone: customer?.phone || '',
      items: resolvedLines,
      subtotal,
      discount: discountAmount,
      total: netTotal,
      paid: paidTotal,
      remaining: creditAmount,
      status: 'تم التسليم',
      date: today,
      createdAt: now,
    };

    const invoice = {
      id: invoiceId,
      invoiceNo,
      orderId,
      source: 'pos',
      shiftId: shift.id,
      branchId: shift.branchId,
      warehouseId: shift.warehouseId,
      posIdempotencyKey: idempotencyKey,
      customerId: customer?.id || null,
      customerName: customer?.name || 'عميل نقدي (POS)',
      items: resolvedLines,
      subtotal,
      discountAmount,
      discountPct: Number(discountPct.toFixed(2)),
      discountReason,
      total: netTotal,
      paid: paidTotal,
      remaining: creditAmount,
      status: creditAmount === 0 ? 'مدفوعة' : (paidTotal > 0 ? 'مدفوعة جزئياً' : 'غير مدفوعة'),
      payments: normalizedPayments,
      date: today,
      createdAt: now,
      createdBy: actorId,
    };

    state.bookings.unshift(order);
    state.orders.unshift(order);
    state.invoices.unshift(invoice);

    // نقطة حقن اختبار الفشل الجزئي بعد إنشاء الفاتورة وقبل تحصيل الدفع وترحيل القيد
    if (typeof hooks?.afterInvoiceBeforePayment === 'function') {
      hooks.afterInvoiceBeforePayment({ invoice, order, shift });
    }

    // تحديث عدادات الوردية
    let cashPaidM = 0;
    let cardPaidM = 0;
    for (const pay of normalizedPayments) {
      if (pay.isCash) cashPaidM += toMilliemes(pay.amount);
      else cardPaidM += toMilliemes(pay.amount);
    }
    shift.cashSalesLYD = roundBase(fromMilliemes(toMilliemes(shift.cashSalesLYD || 0) + cashPaidM), state);
    shift.cardSalesLYD = roundBase(fromMilliemes(toMilliemes(shift.cardSalesLYD || 0) + cardPaidM), state);
    shift.expectedCashLYD = computeShiftExpectedCash(shift, state);
    shift.salesCount = (Number(shift.salesCount) || 0) + 1;

    // ترحيل القيد المحاسبي المزدوج المتوازن (COA)
    const journalLines = [];
    for (const pay of normalizedPayments) {
      journalLines.push({
        accountCode: pay.coaCode,
        debitLYD: pay.amount,
        creditLYD: 0,
        title: `تحصيل POS فاتورة ${invoiceNo} (${pay.channelName})`,
      });
    }
    if (creditAmount > 0) {
      journalLines.push({
        accountCode: '1130',
        debitLYD: creditAmount,
        creditLYD: 0,
        title: `بيع آجل POS فاتورة ${invoiceNo} — ${order.customerName}`,
      });
    }
    if (discountAmount > 0) {
      journalLines.push({
        accountCode: '4120',
        debitLYD: discountAmount,
        creditLYD: 0,
        title: `خصم مبيعات POS فاتورة ${invoiceNo}`,
      });
    }
    if (subtotal > 0) {
      journalLines.push({
        accountCode: '4100',
        debitLYD: 0,
        creditLYD: subtotal,
        title: `إيراد مبيعات POS فاتورة ${invoiceNo}`,
      });
    }
    if (totalCogs > 0) {
      journalLines.push({
        accountCode: '5110',
        debitLYD: totalCogs,
        creditLYD: 0,
        title: `تكلفة مبيعات POS فاتورة ${invoiceNo}`,
      });
      journalLines.push({
        accountCode: '1200',
        debitLYD: 0,
        creditLYD: totalCogs,
        title: `صرف مخزون POS فاتورة ${invoiceNo}`,
      });
    }

    let journalBatch = null;
    if (journalLines.length > 0) {
      const posted = postBalancedJournalBatch(state, {
        entryDate: today,
        sourceType: 'sale',
        sourceId: invoiceId,
        description: `فاتورة نقطة بيع ${invoiceNo}`,
        idempotencyKey: `pos-sale-jv-${idempotencyKey}`,
        lines: journalLines,
      });
      journalBatch = posted.batch;
    }

    // حذف السلة المعلّقة إن كانت الفاتورة مستأنفة منها
    if (payload.heldCartId) {
      const hIdx = state.posHeldCarts.findIndex((c) => c.id === payload.heldCartId);
      if (hIdx !== -1) state.posHeldCarts.splice(hIdx, 1);
    }

    const codes = buildInvoiceCodesBundle(invoice, { storeName: state.storeName || 'متجر' });

    pushAudit(state, 'pos_checkout', actor, {
      invoiceId,
      invoiceNo,
      shiftId: shift.id,
      netTotal,
      paidTotal,
      creditAmount,
      discountAmount,
    });

    return {
      invoice,
      order,
      shift,
      journalBatch,
      codes,
      stockAfter: buildStockAfter(state, invoice.items),
    };
  } catch (err) {
    restoreStateInPlace(state, snapshot);
    throw err;
  }
}

/**
 * الاستبدال الذري (All-or-Nothing) في نقطة البيع — مثل استبدال مقاس M -> L مع تسوية فرق السعر
 */
export function posExchange(state, payload = {}, actor = null) {
  ensurePosState(state);
  if (actor) assertPermission(actor, 'pos.exchange');

  const idempotencyKey = String(payload.idempotencyKey || '').trim();
  if (!idempotencyKey) {
    throw createPosError('MISSING_IDEMPOTENCY_KEY', 'مفتاح منع التكرار (Idempotency-Key) إلزامي لعملية الاستبدال (DEC-06)', 400);
  }
  const dupEx = state.posExchanges.find((ex) => ex.idempotencyKey === idempotencyKey);
  if (dupEx) {
    throw createPosError('DUPLICATE_IDEMPOTENCY_KEY', 'تم تنفيذ عملية الاستبدال هذه مسبقاً بنفس المفتاح', 409, {
      exchangeId: dupEx.id,
    });
  }

  const actorId = getActorId(actor);
  let shift = payload.shiftId
    ? state.posShifts.find((s) => s.id === payload.shiftId)
    : state.posShifts.find((s) => s.status === 'open' && s.openedBy === actorId);
  if (!shift || shift.status !== 'open') {
    throw createPosError('ERR_NO_OPEN_SHIFT', 'يجب فتح وردية كاشير قبل تنفيذ عملية الاستبدال', 409);
  }

  const originalInvoice = (state.invoices || []).find((inv) => inv.id === payload.originalInvoiceId);
  if (!originalInvoice) {
    throw createPosError('INVOICE_NOT_FOUND', 'الفاتورة الأصلية غير موجودة', 404, {
      originalInvoiceId: payload.originalInvoiceId,
    });
  }

  if (!payload.returnItem || !payload.replacementItem) {
    throw createPosError('INVALID_EXCHANGE_PAYLOAD', 'يجب تحديد الصنف المُرتجع والصنف البديل معاً', 400);
  }

  const snapshot = structuredClone(state);

  try {
    seedDefaultCoa(state);
    ensurePaymentChannels(state);
    shift = state.posShifts.find((s) => s.id === shift.id);

    const exchangeId = generateUUID();
    const retTarget = resolvePosLineTarget(state, payload.returnItem);
    const repTarget = resolvePosLineTarget(state, payload.replacementItem);

    // STEP 105B (Section 8): التحقق من انتماء الصنف المُرتجع للفاتورة الأصلية وعدم تجاوز الكمية المباعة
    const origInvRef = (state.invoices || []).find((inv) => inv.id === originalInvoice.id);
    const origLine = findMatchingInvoiceLine(origInvRef, retTarget);
    if (!origLine) {
      throw createPosError('RETURN_ITEM_NOT_IN_INVOICE', 'الصنف المُراد استبداله غير موجود ضمن بنود الفاتورة الأصلية', 400);
    }
    const prevReturned = Number(origLine.returnedQty || 0);
    const remainingReturnable = Number((Number(origLine.qty || 0) - prevReturned).toFixed(4));
    if (retTarget.qty > remainingReturnable + 1e-6) {
      throw createPosError(
        'RETURN_QTY_EXCEEDS_SOLD',
        `كمية الاستبدال المطلوبة (${retTarget.qty}) تتجاوز المتبقي القابل للإرجاع في الفاتورة (${remainingReturnable})`,
        422,
        { soldQty: origLine.qty, returnedQty: prevReturned, remainingReturnable, requested: retTarget.qty },
      );
    }
    origLine.returnedQty = Number((prevReturned + retTarget.qty).toFixed(4));

    // 1. إرجاع الصنف الأصلي للمخزن
    const returnedCogs = restockPosItem(state, shift.warehouseId, retTarget, actor, exchangeId, 'pos_exchange_in');
    // 2. صرف الصنف البديل من المخزن (يتحقق من آخر قطعة وتجميد الجرد)
    const replacementCogs = deductPosStock(state, shift.warehouseId, repTarget, actor, exchangeId, 'pos_exchange_out');

    const effectiveRetUnitPrice = roundBase(Number(origLine.netUnitPrice ?? origLine.unitPrice ?? retTarget.unitPrice), state);
    const returnedTotal = roundBase(fromMilliemes(toMilliemes(effectiveRetUnitPrice * retTarget.qty)), state);
    const replacementTotal = roundBase(fromMilliemes(toMilliemes(repTarget.unitPrice * repTarget.qty)), state);
    const deltaLYD = roundBase(fromMilliemes(toMilliemes(replacementTotal) - toMilliemes(returnedTotal)), state);
    const payMeta = resolvePaymentCoaInfo(state, payload.paymentChannelId || payload.paymentMethod || 'cash');

    const journalLines = [];
    if (deltaLYD > 0) {
      // البديل أغلى -> تحصيل الفرق
      if (payMeta.isCash) {
        shift.cashSalesLYD = roundBase(fromMilliemes(toMilliemes(shift.cashSalesLYD || 0) + toMilliemes(deltaLYD)), state);
      } else {
        shift.cardSalesLYD = roundBase(fromMilliemes(toMilliemes(shift.cardSalesLYD || 0) + toMilliemes(deltaLYD)), state);
      }
      journalLines.push({
        accountCode: payMeta.coaCode,
        debitLYD: deltaLYD,
        creditLYD: 0,
        title: `تحصيل فرق استبدال POS (${payMeta.channelName})`,
      });
      journalLines.push({
        accountCode: '4100',
        debitLYD: 0,
        creditLYD: deltaLYD,
        title: `إيراد فرق استبدال فاتورة ${originalInvoice.invoiceNo || originalInvoice.id}`,
      });
    } else if (deltaLYD < 0) {
      // البديل أرخص -> رد الفرق للعميل
      const refundAmt = roundBase(Math.abs(deltaLYD), state);
      if (payMeta.isCash) {
        const currentExpected = computeShiftExpectedCash(shift, state);
        if (toMilliemes(refundAmt) > toMilliemes(currentExpected)) {
          throw createPosError('INSUFFICIENT_SHIFT_CASH', 'النقد المتوفر بالدرج لا يكفي لرد فرق الاستبدال', 409);
        }
        shift.cashRefundsLYD = roundBase(fromMilliemes(toMilliemes(shift.cashRefundsLYD || 0) + toMilliemes(refundAmt)), state);
      }
      journalLines.push({
        accountCode: '4120',
        debitLYD: refundAmt,
        creditLYD: 0,
        title: `رد فرق استبدال فاتورة ${originalInvoice.invoiceNo || originalInvoice.id}`,
      });
      journalLines.push({
        accountCode: payMeta.coaCode,
        debitLYD: 0,
        creditLYD: refundAmt,
        title: `صرف فرق استبدال POS (${payMeta.channelName})`,
      });
    }

    // تسوية فرق التكلفة (WAC) بين 5110 و 1200 إن وُجد
    const cogsDeltaM = toMilliemes(replacementCogs) - toMilliemes(returnedCogs);
    if (cogsDeltaM > 0) {
      const d = roundBase(fromMilliemes(cogsDeltaM), state);
      journalLines.push({ accountCode: '5110', debitLYD: d, creditLYD: 0, title: 'فرق تكلفة استبدال POS' });
      journalLines.push({ accountCode: '1200', debitLYD: 0, creditLYD: d, title: 'فرق مخزون استبدال POS' });
    } else if (cogsDeltaM < 0) {
      const d = roundBase(fromMilliemes(Math.abs(cogsDeltaM)), state);
      journalLines.push({ accountCode: '1200', debitLYD: d, creditLYD: 0, title: 'استرداد فرق مخزون استبدال POS' });
      journalLines.push({ accountCode: '5110', debitLYD: 0, creditLYD: d, title: 'تخفيض تكلفة مبيعات استبدال POS' });
    }

    shift.expectedCashLYD = computeShiftExpectedCash(shift, state);
    shift.exchangeCount = (Number(shift.exchangeCount) || 0) + 1;

    let journalBatch = null;
    if (journalLines.length > 0) {
      const posted = postBalancedJournalBatch(state, {
        entryDate: todayISO(),
        sourceType: 'sale',
        sourceId: exchangeId,
        description: `استبدال POS للفاتورة ${originalInvoice.invoiceNo || originalInvoice.id}`,
        idempotencyKey: `pos-exchange-jv-${idempotencyKey}`,
        lines: journalLines,
      });
      journalBatch = posted.batch;
    }

    const exchange = {
      id: exchangeId,
      shiftId: shift.id,
      branchId: shift.branchId,
      warehouseId: shift.warehouseId,
      originalInvoiceId: originalInvoice.id,
      idempotencyKey,
      returnedItem: {
        productId: retTarget.product?.id || null,
        variantId: retTarget.variant?.id || null,
        name: retTarget.name,
        qty: retTarget.qty,
        unitPrice: retTarget.unitPrice,
        total: returnedTotal,
      },
      replacementItem: {
        productId: repTarget.product?.id || null,
        variantId: repTarget.variant?.id || null,
        name: repTarget.name,
        qty: repTarget.qty,
        unitPrice: repTarget.unitPrice,
        total: replacementTotal,
      },
      deltaLYD,
      paymentChannelId: payMeta.channelId,
      reason: String(payload.reason || 'استبدال مقاس/صنف').trim(),
      createdBy: actorId,
      createdAt: new Date().toISOString(),
    };

    state.posExchanges.unshift(exchange);
    pushAudit(state, 'pos_exchange', actor, {
      exchangeId,
      originalInvoiceId: originalInvoice.id,
      deltaLYD,
    });

    return {
      exchange,
      deltaLYD,
      shift,
      journalBatch,
    };
  } catch (err) {
    restoreStateInPlace(state, snapshot);
    throw err;
  }
}

function findMatchingInvoiceLine(invoice, target) {
  const items = Array.isArray(invoice?.items) ? invoice.items : [];
  return items.find((line) => {
    if (target.variant?.id && line.variantId) return line.variantId === target.variant.id;
    if (target.invItem?.id && line.inventoryItemId) return line.inventoryItemId === target.invItem.id;
    if (target.product?.id && line.productId && !target.variant?.id) return line.productId === target.product.id && !line.variantId;
    return false;
  }) || null;
}

/**
 * STEP 105B: المرتجع التفصيلي من نقطة البيع (مع سياسة الإرجاع عبر الورديات المغلقة — معيار Odoo/ERPNext)
 */
export function posReturn(state, payload = {}, actor = null) {
  ensurePosState(state);
  if (actor) assertPermission(actor, 'pos.sell');

  const idempotencyKey = String(payload.idempotencyKey || '').trim();
  if (!idempotencyKey) {
    throw createPosError('MISSING_IDEMPOTENCY_KEY', 'مفتاح منع التكرار (Idempotency-Key) إلزامي لعملية المرتجع (DEC-06)', 400);
  }
  const dupRet = state.posReturns.find((r) => r.idempotencyKey === idempotencyKey);
  if (dupRet) {
    throw createPosError('DUPLICATE_IDEMPOTENCY_KEY', 'تم تنفيذ عملية المرتجع هذه مسبقاً بنفس المفتاح', 409, {
      recoverable: true,
      returnId: dupRet.id,
      posReturn: dupRet,
    });
  }

  const actorId = getActorId(actor);
  let shift = payload.shiftId
    ? state.posShifts.find((s) => s.id === payload.shiftId)
    : state.posShifts.find((s) => s.status === 'open' && s.openedBy === actorId);
  if (!shift || shift.status !== 'open') {
    throw createPosError('ERR_NO_OPEN_SHIFT', 'يجب فتح وردية كاشير قبل تنفيذ عملية المرتجع', 409);
  }

  const invRefQuery = String(payload.originalInvoiceId || payload.invoiceNo || '').trim();
  const originalInvoice = (state.invoices || []).find(
    (inv) => inv.id === invRefQuery || inv.invoiceNo === invRefQuery,
  );
  if (!originalInvoice) {
    throw createPosError('INVOICE_NOT_FOUND', 'الفاتورة الأصلية غير موجودة', 404, { query: invRefQuery });
  }

  // سياسة الإرجاع عبر الورديات: الوردية المغلقة لا تُعدّل أبداً، وإرجاع فاتورتها يتطلب صلاحية مدير/مالك
  const originalShift = originalInvoice.shiftId
    ? state.posShifts.find((s) => s.id === originalInvoice.shiftId)
    : null;
  const isCrossShiftClosed = Boolean(
    originalInvoice.shiftId && originalInvoice.shiftId !== shift.id && originalShift?.status === 'closed',
  );
  if (isCrossShiftClosed && actor) {
    const canCrossShift = hasPermission(actor, 'pos.shift.close_any')
      || actor.role === 'owner'
      || actor.role === 'manager';
    if (!canCrossShift) {
      throw createPosError(
        'CROSS_SHIFT_RETURN_FORBIDDEN',
        'إرجاع فاتورة من وردية سابقة مغلقة يتطلب صلاحية مدير أو مالك',
        403,
        { originalShiftId: originalInvoice.shiftId, currentShiftId: shift.id },
      );
    }
  }

  const rawItems = Array.isArray(payload.items) ? payload.items : [];
  if (rawItems.length === 0) {
    throw createPosError('EMPTY_RETURN_ITEMS', 'حدد صنفاً واحداً على الأقل للإرجاع', 400);
  }

  const snapshot = structuredClone(state);

  try {
    seedDefaultCoa(state);
    ensurePaymentChannels(state);
    shift = state.posShifts.find((s) => s.id === shift.id);
    const origInvRef = state.invoices.find((inv) => inv.id === originalInvoice.id);

    const returnId = generateUUID();
    const returnedLines = [];
    let refundTotalM = 0;
    let returnedCogsM = 0;

    for (const rawItem of rawItems) {
      const target = resolvePosLineTarget(state, rawItem);
      const origLine = findMatchingInvoiceLine(origInvRef, target);
      if (!origLine) {
        throw createPosError('RETURN_ITEM_NOT_IN_INVOICE', `الصنف (${target.name}) غير موجود في الفاتورة الأصلية`, 400);
      }
      const prevReturned = Number(origLine.returnedQty || 0);
      const remainingReturnable = Number((Number(origLine.qty || 0) - prevReturned).toFixed(4));
      if (target.qty > remainingReturnable + 1e-6) {
        throw createPosError(
          'RETURN_QTY_EXCEEDS_SOLD',
          `كمية الإرجاع (${target.qty}) تتجاوز المتبقي في الفاتورة (${remainingReturnable})`,
          422,
          { soldQty: origLine.qty, returnedQty: prevReturned, remainingReturnable, requested: target.qty },
        );
      }

      origLine.returnedQty = Number((prevReturned + target.qty).toFixed(4));
      const lineCogs = restockPosItem(state, shift.warehouseId, target, actor, returnId, 'pos_return_in');
      const netUnitPrice = roundBase(Number(origLine.netUnitPrice ?? origLine.unitPrice ?? target.unitPrice), state);
      const lineRefund = roundBase(fromMilliemes(toMilliemes(netUnitPrice * target.qty)), state);

      refundTotalM += toMilliemes(lineRefund);
      returnedCogsM += toMilliemes(lineCogs);
      returnedLines.push({
        productId: target.product?.id || null,
        variantId: target.variant?.id || null,
        inventoryItemId: target.invItem?.id || null,
        name: target.name,
        qty: target.qty,
        unitPrice: netUnitPrice,
        refundAmount: lineRefund,
        cogs: lineCogs,
      });
    }

    const refundTotal = roundBase(fromMilliemes(refundTotalM), state);
    const totalReturnedCogs = roundBase(fromMilliemes(returnedCogsM), state);
    const refundMethodRaw = String(payload.refundMethod || payload.paymentChannelId || 'cash').trim();
    const isCreditRefund = refundMethodRaw === 'credit';

    let creditCoaCode = '1110';
    let refundChannelName = 'نقداً';
    if (isCreditRefund) {
      if (!origInvRef.customerId && !payload.customerId) {
        throw createPosError('CREDIT_REQUIRES_CUSTOMER', 'رد المبلغ كرصيد عميل يتطلب وجود عميل مسجّل', 400);
      }
      creditCoaCode = '1130';
      refundChannelName = 'رصيد دائن للعميل';
    } else {
      const payMeta = resolvePaymentCoaInfo(state, refundMethodRaw);
      creditCoaCode = payMeta.coaCode;
      refundChannelName = payMeta.channelName;
      if (payMeta.isCash) {
        const currentExpected = computeShiftExpectedCash(shift, state);
        if (toMilliemes(refundTotal) > toMilliemes(currentExpected)) {
          throw createPosError('INSUFFICIENT_SHIFT_CASH', 'النقد المتوفر في درج الوردية الحالية لا يكفي لرد المبلغ', 409, {
            availableCash: currentExpected,
            requestedRefund: refundTotal,
          });
        }
        shift.cashRefundsLYD = roundBase(fromMilliemes(toMilliemes(shift.cashRefundsLYD || 0) + refundTotalM), state);
      }
    }

    shift.expectedCashLYD = computeShiftExpectedCash(shift, state);
    shift.returnCount = (Number(shift.returnCount) || 0) + 1;
    origInvRef.returnedAmount = roundBase(fromMilliemes(toMilliemes(origInvRef.returnedAmount || 0) + refundTotalM), state);

    const journalLines = [];
    if (refundTotal > 0) {
      journalLines.push({
        accountCode: '4120',
        debitLYD: refundTotal,
        creditLYD: 0,
        title: `مردودات مبيعات POS فاتورة ${origInvRef.invoiceNo || origInvRef.id}`,
      });
      journalLines.push({
        accountCode: creditCoaCode,
        debitLYD: 0,
        creditLYD: refundTotal,
        title: `رد مبلغ مرتجع POS (${refundChannelName})`,
      });
    }
    if (totalReturnedCogs > 0) {
      journalLines.push({
        accountCode: '1200',
        debitLYD: totalReturnedCogs,
        creditLYD: 0,
        title: `إعادة مخزون مرتجع POS فاتورة ${origInvRef.invoiceNo || origInvRef.id}`,
      });
      journalLines.push({
        accountCode: '5110',
        debitLYD: 0,
        creditLYD: totalReturnedCogs,
        title: `عكس تكلفة مبيعات مرتجع POS فاتورة ${origInvRef.invoiceNo || origInvRef.id}`,
      });
    }

    let journalBatch = null;
    if (journalLines.length > 0) {
      const posted = postBalancedJournalBatch(state, {
        entryDate: todayISO(),
        sourceType: 'sale',
        sourceId: returnId,
        description: `مرتجع نقطة بيع للفاتورة ${origInvRef.invoiceNo || origInvRef.id}`,
        idempotencyKey: `pos-return-jv-${idempotencyKey}`,
        lines: journalLines,
      });
      journalBatch = posted.batch;
    }

    const record = {
      id: returnId,
      shiftId: shift.id,
      originalShiftId: origInvRef.shiftId || null,
      isCrossShiftClosed,
      branchId: shift.branchId,
      warehouseId: shift.warehouseId,
      originalInvoiceId: origInvRef.id,
      originalInvoiceNo: origInvRef.invoiceNo || null,
      idempotencyKey,
      items: returnedLines,
      refundTotal,
      refundMethod: refundMethodRaw,
      refundChannelName,
      reason: String(payload.reason || 'مرتجع مبيعات POS').trim(),
      createdBy: actorId,
      createdAt: new Date().toISOString(),
    };

    state.posReturns.unshift(record);
    pushAudit(state, 'pos_return', actor, {
      returnId,
      originalInvoiceId: origInvRef.id,
      originalShiftId: origInvRef.shiftId || null,
      shiftId: shift.id,
      isCrossShiftClosed,
      refundTotal,
    });

    return {
      posReturn: record,
      stockAfter: buildStockAfter(state, record.items || payload.items),
      shift,
      originalInvoice: origInvRef,
      journalBatch,
    };
  } catch (err) {
    restoreStateInPlace(state, snapshot);
    throw err;
  }
}

// Aliases matching concise contract names
export const openShift = openPosShift;
export const recordShiftCashEvent = recordShiftCashIO;
export const closeShift = closePosShift;
export const reopenShift = reopenPosShift;
export const holdCart = holdPosCart;
export const resumeHeldCart = resumePosCart;
