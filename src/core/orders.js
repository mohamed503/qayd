/**
 * محرك إدارة الطلبات المتكامل
 * يربط: الطلبات ← وصفات المنتجات ← خصم/استرجاع المخزون ← العربون والدفعات الجزئية ← إصدار فاتورة بدون تكرار
 */

import { computePreOrderCostLYD } from './sectors.js';
import { roundLYD, addLYD, subLYD, mulLYD, sumLYD, clampNonNegative, generateId, todayISO } from './money.js';
import { deductInventoryForOrder, restoreInventoryForOrder } from './inventory.js';
import { issueInvoice, recordPayment, recordReturn, appendAudit } from './finance.js';

export const ORDER_STATUSES = {
  pending: { label: 'بانتظار التأكيد', next: 'confirmed', nextLabel: 'تأكيد الطلبية' },
  confirmed: { label: 'مؤكدة', next: 'preparing', nextLabel: 'بدء التجهيز' },
  preparing: { label: 'قيد التجهيز', next: 'ready', nextLabel: 'جاهزة للمندوب' },
  ready: { label: 'جاهزة للمندوب', next: 'with_courier', nextLabel: 'تسليم للمندوب' },
  with_courier: { label: 'مع المندوب', next: 'delivered', nextLabel: 'تم التسليم والتحصيل ✓' },
  delivered: { label: 'تم التسليم', next: null, nextLabel: '' },
  cancelled: { label: 'ملغية', next: null, nextLabel: '' },
  returned: { label: 'مرتجع', next: null, nextLabel: '' },
};

export function createOrder(state, payload) {
  const customer = String(payload.customer || '').trim();
  if (!customer) throw new Error('اسم الزبونة مطلوب');

  const lineItems = Array.isArray(payload.lineItems) && payload.lineItems.length > 0
    ? payload.lineItems.map((li) => {
        const qty = Math.max(0.001, Number(li.qty) || 1);
        const unitPrice = roundLYD(clampNonNegative(li.unitPrice), 3);
        const unitCost = roundLYD(clampNonNegative(li.unitCost), 3);
        return {
          productId: li.productId || null,
          variantId: li.variantId || null,
          variantSku: String(li.variantSku || '').trim().slice(0, 64),
          variantLabel: String(li.variantLabel || '').trim().slice(0, 80),
          variantAttributes: (li.variantAttributes && typeof li.variantAttributes === 'object' && !Array.isArray(li.variantAttributes)) ? li.variantAttributes : {},
          name: String(li.name || 'منتج').trim(),
          qty: roundLYD(qty, 3),
          unitPrice,
          unitCost,
          lineTotal: mulLYD(unitPrice, qty),
        };
      })
    : [];

  const subtotal = lineItems.length > 0
    ? sumLYD(lineItems.map((l) => l.lineTotal))
    : roundLYD(clampNonNegative(payload.total), 3);

  const itemsText = String(payload.items || '').trim() || lineItems.map((l) => `${l.qty} × ${l.name}`).join(' + ');
  if (!itemsText) throw new Error('تفاصيل الطلبية مطلوبة');

  const deliveryFee = roundLYD(clampNonNegative(payload.deliveryFee), 3);
  const deposit = roundLYD(clampNonNegative(payload.deposit), 3);
  const initialStatus = ORDER_STATUSES[payload.status] ? payload.status : 'preparing';
  if (initialStatus === 'cancelled' || initialStatus === 'returned') {
    throw new Error('لا يمكن إنشاء طلبية جديدة بحالة ملغاة أو مرتجعة');
  }
  const grandTotal = addLYD(subtotal, deliveryFee);
  if (deposit > grandTotal) {
    throw new Error(`مبلغ العربون (${deposit.toFixed(3)} د.ل) يتجاوز إجمالي الطلبية (${grandTotal.toFixed(3)} د.ل)`);
  }

  let maxOrdNum = 100;
  for (const b of state.bookings || []) {
    const m = String(b.orderNo || '').match(/ORD-(\d+)/i);
    if (m) maxOrdNum = Math.max(maxOrdNum, parseInt(m[1], 10));
  }
  const orderNo = `ORD-${String(maxOrdNum + 1)}`;
  const order = {
    id: generateId('bk'),
    orderNo,
    customer,
    phone: String(payload.phone || '').trim(),
    items: itemsText,
    lineItems,
    address: String(payload.address || '').trim(),
    date: payload.date || todayISO(),
    time: payload.time || '16:00',
    total: subtotal,
    deliveryFee,
    deposit: 0,
    paid: 0,
    cogs: 0,
    courier: String(payload.courier || '').trim(),
    payMethod: payload.payMethod || 'cod',
    shippingPayer: payload.shippingPayer === 'merchant' ? 'merchant' : 'customer',
    status: initialStatus,
    stockDeducted: false,
    stockRestored: false,
    invoiced: false,
    notes: String(payload.notes || '').trim(),
    variantLabel: String(payload.variantLabel || '').trim().slice(0, 80),
    customNote: String(payload.customNote || '').trim().slice(0, 240),
    preOrder: payload.preOrder && Number(payload.preOrder.fxAmount) > 0 ? { ...computePreOrderCostLYD(payload.preOrder), stage: String(payload.preOrder.stage || 'ordered') } : null,
    createdAt: new Date().toISOString(),
  };

  state.bookings = [order, ...(state.bookings || [])];

  // تسجيل العربون كدفعة مالية حقيقية في السجل المالي
  if (deposit > 0) {
    recordPayment(state, {
      orderId: order.id,
      amount: deposit,
      type: 'deposit',
      method: order.payMethod,
      date: order.date,
      note: `عربون طلبية ${order.orderNo} — ${order.customer}`,
    });
  }

  // إذا أُنشئت الطلبية مباشرة بحالة "تم التسليم"، نُكمل خصم المخزون وإصدار الفاتورة تلقائياً
  if (initialStatus === 'delivered') {
    completeOrderDelivery(state, order.id, { collectRemaining: false });
  }

  appendAudit(state, {
    action: 'ORDER_CREATED',
    entityType: 'order',
    entityId: order.id,
    details: `طلبية ${order.orderNo} للعميلة ${order.customer} بقيمة ${subtotal.toFixed(3)} د.ل`,
  });

  return order;
}

/**
 * تعديل طلبية قائمة (كان معطلاً في النسخة الأصلية)
 */
export function updateOrder(state, orderId, updates) {
  const idx = (state.bookings || []).findIndex((b) => b.id === orderId);
  if (idx === -1) throw new Error('الطلبية غير موجودة');
  const current = state.bookings[idx];

  const isLocked = Boolean(current.invoiced) || ['delivered', 'cancelled', 'returned'].includes(current.status);
  const hasLineItemsUpdate = Array.isArray(updates.lineItems);
  const nextLineItems = hasLineItemsUpdate
    ? updates.lineItems.map((li) => {
        const qty = Math.max(0.001, Number(li.qty) || 1);
        const unitPrice = roundLYD(clampNonNegative(li.unitPrice), 3);
        const unitCost = roundLYD(clampNonNegative(li.unitCost), 3);
        return {
          productId: li.productId || null,
          name: String(li.name || 'منتج').trim(),
          qty: roundLYD(qty, 3),
          unitPrice,
          unitCost,
          lineTotal: mulLYD(unitPrice, qty),
        };
      })
    : (current.lineItems || []);
  const computedLineTotal = hasLineItemsUpdate && nextLineItems.length > 0 ? sumLYD(nextLineItems.map((l) => l.lineTotal)) : current.total;
  const nextTotal = updates.total != null ? roundLYD(clampNonNegative(updates.total), 3) : computedLineTotal;
  const nextDelivery = updates.deliveryFee != null ? roundLYD(clampNonNegative(updates.deliveryFee), 3) : current.deliveryFee;
  const nextItems = updates.items != null
    ? String(updates.items).trim()
    : (hasLineItemsUpdate && nextLineItems.length > 0 ? nextLineItems.map((l) => `${l.qty} × ${l.name}`).join(' + ') : current.items);

  if (isLocked && (hasLineItemsUpdate || nextTotal !== current.total || nextDelivery !== current.deliveryFee || nextItems !== current.items)) {
    throw new Error('لا يمكن تعديل المبالغ أو البنود لطلبية مفوترة أو منتهية');
  }
  const nextGrand = addLYD(nextTotal, nextDelivery);
  if (nextGrand < (Number(current.paid) || 0)) {
    throw new Error('لا يمكن تخفيض إجمالي الطلبية لأقل من المبلغ المدفوع مسبقاً');
  }

  const updated = {
    ...current,
    customer: updates.customer != null ? String(updates.customer).trim() : current.customer,
    phone: updates.phone != null ? String(updates.phone).trim() : current.phone,
    items: nextItems,
    lineItems: nextLineItems,
    address: updates.address != null ? String(updates.address).trim() : current.address,
    date: updates.date || current.date,
    time: updates.time || current.time,
    total: nextTotal,
    deliveryFee: nextDelivery,
    courier: updates.courier != null ? String(updates.courier).trim() : current.courier,
    payMethod: updates.payMethod || current.payMethod,
    shippingPayer: updates.shippingPayer ? (updates.shippingPayer === 'merchant' ? 'merchant' : 'customer') : (current.shippingPayer || 'customer'),
    notes: updates.notes != null ? String(updates.notes).trim() : current.notes,
    updatedAt: new Date().toISOString(),
  };

  state.bookings[idx] = updated;
  appendAudit(state, {
    action: 'ORDER_UPDATED',
    entityType: 'order',
    entityId: orderId,
    details: `تعديل الطلبية ${updated.orderNo}`,
  });
  return updated;
}

/**
 * تسليم الطلبية: خصم المخزون الدقيق + إصدار فاتورة واحدة بدون تكرار + تحصيل المتبقي (اختياري)
 */
export function completeOrderDelivery(state, orderId, { collectRemaining = true, paymentMethod = null } = {}) {
  const order = (state.bookings || []).find((b) => b.id === orderId);
  if (!order) throw new Error('الطلبية غير موجودة');
  if (order.status === 'cancelled' || order.status === 'returned') {
    throw new Error('لا يمكن تسليم طلبية ملغية أو مرتجعة');
  }

  order.status = 'delivered';

  // 1. خصم المخزون المرتبط فعلياً بوصفات المنتجات (Idempotent)
  const stockRes = deductInventoryForOrder(state, order);

  // 2. إصدار الفاتورة (Idempotent — يمنع تكرار الفاتورة لنفس الطلبية)
  const invRes = issueInvoice(state, {
    orderId: order.id,
    customerName: order.customer,
    customerPhone: order.phone,
    item: order.items,
    subtotal: order.total,
    deliveryFee: order.deliveryFee,
    cogs: stockRes.totalCogs,
    payMethod: paymentMethod || order.payMethod,
    initialPaid: order.paid || 0,
    date: todayISO(),
  });
  order.invoiced = true;

  // 3. تحصيل المبلغ المتبقي عند الاستلام إذا طُلب ذلك
  let finalPayment = null;
  const grandTotal = addLYD(order.total, order.deliveryFee);
  const remaining = roundLYD(Math.max(0, subLYD(grandTotal, order.paid || 0)), 3);
  if (collectRemaining && remaining > 0) {
    finalPayment = recordPayment(state, {
      orderId: order.id,
      invoiceId: invRes.invoice.id,
      amount: remaining,
      type: 'final',
      method: paymentMethod || order.payMethod,
      date: todayISO(),
      note: `تحصيل متبقي الطلبية ${order.orderNo}`,
    });
  }

  return { order, stockRes, invoiceRes: invRes, finalPayment };
}

/**
 * إلغاء طلبية مع استرجاع المخزون تلقائياً (إن كان قد خُصم) دون تكرار
 */
export function cancelOrder(state, orderId, { refundDeposit = false, reason = 'إلغاء الطلبية' } = {}) {
  const order = (state.bookings || []).find((b) => b.id === orderId);
  if (!order) throw new Error('الطلبية غير موجودة');
  if (order.status === 'cancelled') return { order, stockRes: { skipped: true, restoredItems: [] } };
  if (order.status === 'returned') throw new Error('لا يمكن إلغاء طلبية تم إرجاعها مسبقاً');

  order.status = 'cancelled';
  const stockRes = restoreInventoryForOrder(state, order, 'cancel_restore');

  // إبطال الفاتورة المرتبطة ومنع الكتابة فوق حالتها عند رد العربون
  const inv = (state.invoices || []).find((i) => i.orderId === order.id);
  if (inv && inv.status !== 'void') {
    inv.status = 'void';
    inv.remaining = 0;
  }

  if (refundDeposit && (order.paid || 0) > 0) {
    recordPayment(state, {
      orderId: order.id,
      invoiceId: inv ? inv.id : null,
      amount: order.paid,
      type: 'refund',
      method: order.payMethod,
      date: todayISO(),
      note: `رد مبلغ بعد إلغاء ${order.orderNo}: ${reason}`,
      skipInvoiceUpdate: Boolean(inv),
    });
  }

  appendAudit(state, {
    action: 'ORDER_CANCELLED',
    entityType: 'order',
    entityId: order.id,
    details: `${reason} — استرجاع مخزون: ${stockRes.restoredItems.length} صنف`,
  });

  return { order, stockRes };
}

/**
 * تسجيل مرتجع لطلبية مُسلّمة (استرجاع مخزون + قيد مرتجع مالي)
 */
export function returnOrder(state, orderId, { refundCash = true, includeDeliveryFee = null, reason = 'مرتجع زبونة' } = {}) {
  const order = (state.bookings || []).find((b) => b.id === orderId);
  if (!order) throw new Error('الطلبية غير موجودة');
  if (order.status === 'cancelled') throw new Error('لا يمكن إرجاع طلبية ملغاة');
  if (order.status === 'returned') return { order, stockRes: { skipped: true, restoredItems: [] } };
  if (order.status !== 'delivered') throw new Error('لا يمكن تسجيل مرتجع إلا لطلبية تم تسليمها');

  const shouldRefundDelivery = typeof includeDeliveryFee === 'boolean'
    ? includeDeliveryFee
    : Boolean(state?.refundDeliveryOnReturn);
  const returnAmount = shouldRefundDelivery
    ? addLYD(order.total || 0, order.deliveryFee || 0)
    : roundLYD(order.total || 0, 3);

  // تسجيل القيد المالي للمرتجع أولاً قبل تغيير الحالة أو استرجاع المخزون لمنع الفساد الجزئي عند الرفض
  const ret = recordReturn(state, {
    orderId: order.id,
    amount: returnAmount,
    cogsToReverse: order.cogs || 0,
    refundCash,
    method: order.payMethod,
    reason,
    date: todayISO(),
  });

  order.status = 'returned';
  const stockRes = restoreInventoryForOrder(state, order, 'return_in');

  return { order, stockRes, returnRecord: ret };
}

export function getOrderRemaining(order) {
  if (!order || ['delivered', 'cancelled', 'returned'].includes(order.status)) return 0;
  const grandTotal = addLYD(order.total || 0, order.deliveryFee || 0);
  return roundLYD(Math.max(0, subLYD(grandTotal, order.paid ?? order.deposit ?? 0)), 3);
}
