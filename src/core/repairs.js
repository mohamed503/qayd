/**
 * محرك الصيانة والضمان الاحترافي Pro (PHASE 16 — STEP 72)
 * -----------------------------------------------------------------------------
 * - تذاكر صيانة منظّمة (RPR-101) مع Serial/IMEI وتقارير فحص وفني مسؤول
 * - آلة حالات صارمة (received -> diagnosing -> awaiting_approval -> repairing -> ready -> delivered | cancelled | warranty_return)
 * - خصم ذري All-or-Nothing لقطع الغيار من state.inventory واسترجاعها تلقائياً عند الإلغاء
 * - حساب دقيق لإجمالي التذكرة وصافي الربح والفوترة بدقة 0.001 د.ل
 * - حساب تلقائي لصلاحية الضمان والتحقق الفوري برقم التذكرة أو Serial/IMEI ورسائل واتساب
 */

import { roundLYD, addLYD, subLYD, mulLYD, clampNonNegative, generateId, todayISO } from './money.js';
import { normalizePaymentAccount } from './treasury.js';
import { normalizeLibyanPhone } from './crm.js';

export const REPAIR_STATUSES = [
  'received',
  'diagnosing',
  'awaiting_approval',
  'repairing',
  'ready',
  'delivered',
  'cancelled',
  'warranty_return',
];

export const ALLOWED_REPAIR_TRANSITIONS = Object.freeze({
  received: new Set(['diagnosing', 'awaiting_approval', 'repairing', 'cancelled']),
  diagnosing: new Set(['awaiting_approval', 'repairing', 'cancelled']),
  awaiting_approval: new Set(['repairing', 'cancelled']),
  repairing: new Set(['ready', 'awaiting_approval', 'cancelled']),
  ready: new Set(['delivered', 'repairing', 'cancelled']),
  delivered: new Set(['warranty_return']),
  warranty_return: new Set(['diagnosing', 'repairing', 'ready', 'delivered', 'cancelled']),
  cancelled: new Set([]),
});

const DEDUCT_TRIGGER_STATUSES = new Set(['repairing', 'ready', 'delivered']);

function makeError(message, statusCode = 400, code = 'REPAIR_ERROR', extra = {}) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  Object.assign(err, extra);
  return err;
}

function ensureRepairCollections(state) {
  if (!Array.isArray(state.repairTickets)) state.repairTickets = [];
  if (!Array.isArray(state.inventory)) state.inventory = [];
  if (!Array.isArray(state.inventoryMovements)) state.inventoryMovements = [];
  if (!Array.isArray(state.payments)) state.payments = [];
  if (!Array.isArray(state.invoices)) state.invoices = [];
  if (!Array.isArray(state.auditLog)) state.auditLog = [];
}

export function normalizeRepairPart(raw = {}, state = null) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const invItem = src.inventoryItemId && state && Array.isArray(state.inventory)
    ? state.inventory.find((i) => i.id === src.inventoryItemId) || null
    : null;
  const qty = roundLYD(Math.max(0.001, Number(src.qty) || 1), 3);
  const unitCost = roundLYD(clampNonNegative(src.unitCost ?? invItem?.unitCost ?? 0), 3);
  const unitPrice = roundLYD(clampNonNegative(src.unitPrice ?? unitCost), 3);
  return {
    id: String(src.id || generateId()),
    inventoryItemId: invItem?.id || (src.inventoryItemId ? String(src.inventoryItemId) : null),
    name: String(src.name || invItem?.name || 'قطعة غيار').trim().slice(0, 120),
    qty,
    unitCost,
    unitPrice,
    lineCost: mulLYD(unitCost, qty),
    lineTotal: mulLYD(unitPrice, qty),
  };
}

export function recalculateTicketTotals(ticket) {
  const parts = Array.isArray(ticket.parts) ? ticket.parts : [];
  const partsSaleTotal = roundLYD(parts.reduce((s, p) => addLYD(s, mulLYD(p.unitPrice, p.qty)), 0), 3);
  const partsCostTotal = roundLYD(parts.reduce((s, p) => addLYD(s, mulLYD(p.unitCost, p.qty)), 0), 3);
  const inspectionFee = roundLYD(clampNonNegative(ticket.inspectionFee), 3);
  const laborFee = roundLYD(clampNonNegative(ticket.laborFee), 3);
  const total = addLYD(addLYD(inspectionFee, laborFee), partsSaleTotal);
  const netProfit = subLYD(total, partsCostTotal);
  ticket.inspectionFee = inspectionFee;
  ticket.laborFee = laborFee;
  ticket.partsSaleTotal = partsSaleTotal;
  ticket.partsCostTotal = partsCostTotal;
  ticket.total = total;
  ticket.netProfit = netProfit;
  return ticket;
}

export function normalizeRepairTicket(raw = {}, state = null) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const parts = Array.isArray(src.parts) ? src.parts.map((p) => normalizeRepairPart(p, state)) : [];
  const status = REPAIR_STATUSES.includes(src.status) ? src.status : 'received';
  const ticket = {
    id: String(src.id || generateId()),
    ticketNo: String(src.ticketNo || '').trim().slice(0, 32),
    customerName: String(src.customerName || 'عميل').trim().slice(0, 100),
    customerPhone: normalizeLibyanPhone(src.customerPhone || ''),
    deviceType: String(src.deviceType || '').trim().slice(0, 80),
    deviceBrandModel: String(src.deviceBrandModel || '').trim().slice(0, 120),
    serialOrImei: String(src.serialOrImei || '').trim().slice(0, 80),
    faultDescription: String(src.faultDescription || '').trim().slice(0, 500),
    diagnosisNotes: String(src.diagnosisNotes || '').trim().slice(0, 1000),
    technicianId: src.technicianId ? String(src.technicianId) : null,
    technicianName: String(src.technicianName || '').trim().slice(0, 100),
    status,
    inspectionFee: roundLYD(clampNonNegative(src.inspectionFee), 3),
    laborFee: roundLYD(clampNonNegative(src.laborFee), 3),
    partsSaleTotal: 0,
    partsCostTotal: 0,
    total: 0,
    netProfit: 0,
    deposit: roundLYD(clampNonNegative(src.deposit), 3),
    paidAmount: roundLYD(clampNonNegative(src.paidAmount ?? src.deposit ?? 0), 3),
    paymentMethod: normalizePaymentAccount(src.paymentMethod || 'cash'),
    parts,
    partsDeducted: Boolean(src.partsDeducted),
    warrantyDays: Math.min(1095, Math.max(0, Math.round(Number.isFinite(Number(src.warrantyDays)) ? Number(src.warrantyDays) : 30))),
    deliveredAt: src.deliveredAt || null,
    warrantyExpiresAt: src.warrantyExpiresAt || null,
    linkedInvoiceId: src.linkedInvoiceId ? String(src.linkedInvoiceId) : null,
    parentTicketId: src.parentTicketId ? String(src.parentTicketId) : null,
    createdAt: src.createdAt || new Date().toISOString(),
    updatedAt: src.updatedAt || new Date().toISOString(),
  };
  return recalculateTicketTotals(ticket);
}

function nextTicketNo(state) {
  const maxNum = (state.repairTickets || []).reduce((max, t) => {
    const m = /^RPR-(\d+)$/i.exec(String(t.ticketNo || ''));
    return m ? Math.max(max, Number(m[1])) : max;
  }, 100);
  return `RPR-${maxNum + 1}`;
}

/**
 * خصم ذري All-or-Nothing لقطع الغيار من state.inventory (مرة واحدة فقط)
 */
function deductTicketPartsAtomic(state, ticket) {
  if (ticket.partsDeducted) return [];
  const linkedParts = (ticket.parts || []).filter((p) => p.inventoryItemId);
  if (!linkedParts.length) {
    ticket.partsDeducted = true;
    return [];
  }

  // تجميع الكميات المطلوبة لكل عنصر مخزون لمنع الخصم الجزئي عند تكرار نفس القطعة
  const requiredByItem = new Map();
  for (const p of linkedParts) {
    requiredByItem.set(p.inventoryItemId, addLYD(requiredByItem.get(p.inventoryItemId) || 0, p.qty));
  }

  // المرحلة 1: فحص التوفر الكامل قبل أي خصم (All-or-Nothing)
  for (const [itemId, needQty] of requiredByItem.entries()) {
    const inv = state.inventory.find((i) => i.id === itemId);
    if (!inv) {
      throw makeError(`قطعة الغيار غير موجودة في المخزون (${itemId})`, 409, 'INSUFFICIENT_PART_STOCK');
    }
    if (Number(inv.qty || 0) < needQty) {
      throw makeError(`الكمية غير كافية لقطعة الغيار (${inv.name}): المتاح ${inv.qty} والمطلوب ${needQty}`, 409, 'INSUFFICIENT_PART_STOCK');
    }
  }

  // المرحلة 2: تنفيذ الخصم وتسجيل الحركات
  const nowIso = new Date().toISOString();
  const movements = [];
  for (const [itemId, needQty] of requiredByItem.entries()) {
    const inv = state.inventory.find((i) => i.id === itemId);
    inv.qty = subLYD(Number(inv.qty || 0), needQty);
    const mov = {
      id: generateId(),
      itemId: inv.id,
      itemName: inv.name,
      type: 'repair_part_deduct',
      qtyDelta: -needQty,
      balanceAfter: inv.qty,
      ticketId: ticket.id,
      note: `صرف قطعة غيار لتذكرة الصيانة ${ticket.ticketNo}`,
      date: todayISO(),
      createdAt: nowIso,
    };
    state.inventoryMovements.push(mov);
    movements.push(mov);
  }
  ticket.partsDeducted = true;
  return movements;
}

function restoreTicketPartsAtomic(state, ticket) {
  if (!ticket.partsDeducted) return [];
  const linkedParts = (ticket.parts || []).filter((p) => p.inventoryItemId);
  const nowIso = new Date().toISOString();
  const movements = [];
  for (const p of linkedParts) {
    const inv = state.inventory.find((i) => i.id === p.inventoryItemId);
    if (!inv) continue;
    inv.qty = addLYD(Number(inv.qty || 0), p.qty);
    const mov = {
      id: generateId(),
      itemId: inv.id,
      itemName: inv.name,
      type: 'repair_part_restore',
      qtyDelta: p.qty,
      balanceAfter: inv.qty,
      ticketId: ticket.id,
      note: `إرجاع قطعة غيار بعد إلغاء تذكرة الصيانة ${ticket.ticketNo}`,
      date: todayISO(),
      createdAt: nowIso,
    };
    state.inventoryMovements.push(mov);
    movements.push(mov);
  }
  ticket.partsDeducted = false;
  return movements;
}

export function listRepairTickets(state, { status = null, q = '' } = {}) {
  ensureRepairCollections(state);
  const needle = String(q || '').trim().toLowerCase();
  return state.repairTickets
    .filter((t) => {
      if (status && t.status !== status) return false;
      if (needle) {
        const hay = `${t.ticketNo} ${t.customerName} ${t.customerPhone} ${t.deviceType} ${t.deviceBrandModel} ${t.serialOrImei}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    })
    .sort((a, b) => Date.parse(b.createdAt || '') - Date.parse(a.createdAt || ''));
}

export function createRepairTicket(state, payload = {}) {
  ensureRepairCollections(state);
  const customerName = String(payload.customerName || payload.customer || '').trim().slice(0, 100);
  if (customerName.length < 2) {
    throw makeError('اسم العميل مطلوب (حرفان على الأقل)', 400, 'INVALID_CUSTOMER');
  }
  const deviceBrandModel = String(payload.deviceBrandModel || payload.deviceModel || '').trim().slice(0, 120);
  const faultDescription = String(payload.faultDescription || payload.fault || '').trim().slice(0, 500);
  if (!deviceBrandModel && !payload.deviceType) {
    throw makeError('يرجى تحديد نوع الجهاز أو الموديل', 400, 'INVALID_DEVICE');
  }

  const tech = payload.technicianId
    ? (state.employees || []).find((e) => e.id === payload.technicianId) || null
    : null;
  const nowIso = new Date().toISOString();
  const ticket = normalizeRepairTicket({
    ...payload,
    id: generateId(),
    ticketNo: nextTicketNo(state),
    customerName,
    customerPhone: payload.customerPhone || payload.phone || '',
    deviceBrandModel,
    faultDescription,
    technicianId: tech?.id || (payload.technicianId ? String(payload.technicianId) : null),
    technicianName: String(payload.technicianName || tech?.name || '').trim().slice(0, 100),
    status: 'received',
    partsDeducted: false,
    createdAt: nowIso,
    updatedAt: nowIso,
  }, state);

  if (ticket.deposit > 0 && ticket.total > 0 && ticket.deposit > ticket.total) {
    throw makeError('العربون لا يمكن أن يتجاوز إجمالي التذكرة', 400, 'DEPOSIT_EXCEEDS_TOTAL');
  }

  state.repairTickets.push(ticket);

  if (ticket.deposit > 0) {
    state.payments.push({
      id: generateId(),
      ticketId: ticket.id,
      orderId: null,
      invoiceId: null,
      customer: ticket.customerName,
      amount: ticket.deposit,
      method: ticket.paymentMethod,
      type: 'repair_deposit',
      date: todayISO(),
      note: `عربون صيانة ${ticket.ticketNo} — ${ticket.deviceBrandModel || ticket.deviceType}`,
      createdAt: nowIso,
    });
  }

  state.auditLog.push({
    id: generateId(),
    action: 'repair_ticket_created',
    entityId: ticket.id,
    detail: `${ticket.ticketNo} — ${ticket.customerName} (${ticket.deviceBrandModel || ticket.deviceType})`,
    at: nowIso,
  });

  return ticket;
}

export function updateRepairTicket(state, id, patch = {}) {
  ensureRepairCollections(state);
  const ticket = state.repairTickets.find((t) => t.id === id);
  if (!ticket) throw makeError('تذكرة الصيانة غير موجودة', 404, 'TICKET_NOT_FOUND');
  if (ticket.status === 'cancelled') {
    throw makeError('لا يمكن تعديل تذكرة ملغاة', 400, 'TICKET_CANCELLED');
  }

  if (patch.deviceType !== undefined) ticket.deviceType = String(patch.deviceType || '').trim().slice(0, 80);
  if (patch.deviceBrandModel !== undefined) ticket.deviceBrandModel = String(patch.deviceBrandModel || '').trim().slice(0, 120);
  if (patch.serialOrImei !== undefined) ticket.serialOrImei = String(patch.serialOrImei || '').trim().slice(0, 80);
  if (patch.faultDescription !== undefined) ticket.faultDescription = String(patch.faultDescription || '').trim().slice(0, 500);
  if (patch.diagnosisNotes !== undefined) ticket.diagnosisNotes = String(patch.diagnosisNotes || '').trim().slice(0, 1000);
  if (patch.inspectionFee !== undefined) ticket.inspectionFee = roundLYD(clampNonNegative(patch.inspectionFee), 3);
  if (patch.laborFee !== undefined) ticket.laborFee = roundLYD(clampNonNegative(patch.laborFee), 3);
  if (patch.warrantyDays !== undefined) ticket.warrantyDays = Math.min(1095, Math.max(0, Math.round(Number(patch.warrantyDays) || 0)));
  if (patch.technicianId !== undefined) {
    const tid = patch.technicianId ? String(patch.technicianId) : null;
    const tech = tid ? (state.employees || []).find((e) => e.id === tid) : null;
    ticket.technicianId = tid;
    ticket.technicianName = String(patch.technicianName || tech?.name || '').trim().slice(0, 100);
  }

  if (Array.isArray(patch.parts)) {
    if (ticket.partsDeducted) {
      throw makeError('لا يمكن تعديل قائمة قطع الغيار بعد صرفها من المخزون', 400, 'PARTS_ALREADY_DEDUCTED');
    }
    ticket.parts = patch.parts.map((p) => normalizeRepairPart(p, state));
  }

  recalculateTicketTotals(ticket);
  ticket.updatedAt = new Date().toISOString();
  return ticket;
}

export function transitionRepairStatus(state, id, {
  status,
  collectRemaining = true,
  paymentMethod = null,
  note = '',
  forceWarrantyReturn = false,
} = {}) {
  ensureRepairCollections(state);
  const ticket = state.repairTickets.find((t) => t.id === id);
  if (!ticket) throw makeError('تذكرة الصيانة غير موجودة', 404, 'TICKET_NOT_FOUND');
  if (!REPAIR_STATUSES.includes(status)) {
    throw makeError('حالة التذكرة غير صالحة', 400, 'INVALID_REPAIR_STATUS');
  }

  // السماح بإعادة استدعاء نفس الحالة delivered بأمان دون تكرار الفاتورة
  if (ticket.status === 'delivered' && status === 'delivered') {
    return { ticket, invoice: null, payment: null };
  }

  const allowed = ALLOWED_REPAIR_TRANSITIONS[ticket.status] || new Set();
  if (!allowed.has(status)) {
    throw makeError(
      `انتقال غير مسموح من الحالة (${ticket.status}) إلى (${status})`,
      400,
      'INVALID_REPAIR_TRANSITION'
    );
  }

  const nowIso = new Date().toISOString();
  const method = normalizePaymentAccount(paymentMethod || ticket.paymentMethod || 'cash');
  let createdInvoice = null;
  let paymentRecord = null;

  if (status === 'warranty_return') {
    const expMs = ticket.warrantyExpiresAt ? Date.parse(ticket.warrantyExpiresAt) : 0;
    const isUnderWarranty = expMs > Date.now();
    if (!isUnderWarranty && !forceWarrantyReturn) {
      throw makeError('انتهت فترة الضمان لهذه التذكرة', 400, 'WARRANTY_EXPIRED');
    }
  }

  if (DEDUCT_TRIGGER_STATUSES.has(status) && !ticket.partsDeducted) {
    deductTicketPartsAtomic(state, ticket);
  }

  if (status === 'cancelled' && ticket.partsDeducted) {
    restoreTicketPartsAtomic(state, ticket);
  }

  if (status === 'delivered') {
    recalculateTicketTotals(ticket);
    if (!ticket.deliveredAt) {
      ticket.deliveredAt = nowIso;
      ticket.warrantyExpiresAt = ticket.warrantyDays > 0
        ? new Date(Date.parse(nowIso) + ticket.warrantyDays * 86_400_000).toISOString()
        : null;
    }

    if (!ticket.linkedInvoiceId) {
      const remaining = Math.max(0, subLYD(ticket.total, ticket.paidAmount));
      const collectedNow = collectRemaining && remaining > 0 ? remaining : 0;
      const totalPaid = addLYD(ticket.paidAmount, collectedNow);
      const invNo = `INV-RPR-${ticket.ticketNo.replace(/^RPR-/i, '') || Date.now().toString().slice(-4)}`;

      createdInvoice = {
        id: generateId(),
        invoiceNo: invNo,
        orderId: null,
        ticketId: ticket.id,
        customer: ticket.customerName,
        phone: ticket.customerPhone,
        subtotal: ticket.total,
        discount: 0,
        deliveryFee: 0,
        total: ticket.total,
        paid: totalPaid,
        remaining: Math.max(0, subLYD(ticket.total, totalPaid)),
        status: totalPaid >= ticket.total ? 'paid' : (totalPaid > 0 ? 'partial' : 'unpaid'),
        date: todayISO(),
        items: [{
          name: `صيانة ${ticket.deviceBrandModel || ticket.deviceType} (${ticket.ticketNo})`,
          qty: 1,
          unitPrice: ticket.total,
          lineTotal: ticket.total,
        }],
        createdAt: nowIso,
      };
      state.invoices.push(createdInvoice);
      ticket.linkedInvoiceId = createdInvoice.id;

      if (collectedNow > 0) {
        paymentRecord = {
          id: generateId(),
          ticketId: ticket.id,
          orderId: null,
          invoiceId: createdInvoice.id,
          customer: ticket.customerName,
          amount: collectedNow,
          method,
          type: 'repair_settlement',
          date: todayISO(),
          note: note || `تسوية تسليم تذكرة الصيانة ${ticket.ticketNo}`,
          createdAt: nowIso,
        };
        state.payments.push(paymentRecord);
        ticket.paidAmount = totalPaid;
      }
    }
  }

  ticket.status = status;
  ticket.updatedAt = nowIso;
  state.auditLog.push({
    id: generateId(),
    action: `repair_status_${status}`,
    entityId: ticket.id,
    detail: `${ticket.ticketNo} -> ${status}${note ? ` (${note})` : ''}`,
    at: nowIso,
  });

  return { ticket, invoice: createdInvoice, payment: paymentRecord };
}

export function checkWarrantyStatus(state, query, nowIso = null) {
  ensureRepairCollections(state);
  const needle = String(query || '').trim().toLowerCase();
  if (!needle) throw makeError('يرجى إدخال رقم التذكرة أو الرقم التسلسلي/IMEI', 400, 'INVALID_QUERY');

  const matches = state.repairTickets
    .filter((t) =>
      String(t.ticketNo || '').toLowerCase() === needle
      || (t.serialOrImei && String(t.serialOrImei).toLowerCase() === needle)
    )
    .sort((a, b) => Date.parse(b.deliveredAt || b.createdAt || '') - Date.parse(a.deliveredAt || a.createdAt || ''));

  if (!matches.length) {
    return { found: false, valid: false, daysRemaining: 0, warrantyExpiresAt: null, ticket: null };
  }

  const ticket = matches[0];
  const nowMs = nowIso ? Date.parse(nowIso) : Date.now();
  const expMs = ticket.warrantyExpiresAt ? Date.parse(ticket.warrantyExpiresAt) : 0;
  const valid = Boolean(ticket.deliveredAt && expMs > nowMs);
  const daysRemaining = valid ? Math.ceil((expMs - nowMs) / 86_400_000) : 0;

  return {
    found: true,
    valid,
    daysRemaining,
    warrantyExpiresAt: ticket.warrantyExpiresAt,
    ticket,
  };
}

export function buildRepairWhatsAppMessage(state, id, { kind = 'ready', storeName = '' } = {}) {
  ensureRepairCollections(state);
  const ticket = state.repairTickets.find((t) => t.id === id);
  if (!ticket) throw makeError('تذكرة الصيانة غير موجودة', 404, 'TICKET_NOT_FOUND');

  const phoneDigits = String(ticket.customerPhone || '').replace(/\D+/g, '');
  const intlPhone = phoneDigits.startsWith('218')
    ? phoneDigits
    : (phoneDigits.startsWith('0') ? `218${phoneDigits.slice(1)}` : (phoneDigits ? `218${phoneDigits}` : ''));

  const brand = String(storeName || state.projectName || 'ورشة الصيانة').trim();
  const dev = ticket.deviceBrandModel || ticket.deviceType || 'جهازك';
  let message = '';
  if (kind === 'receipt') {
    message = `مرحباً ${ticket.customerName}، تم استلام (${dev}) في ${brand} برقم تذكرة ${ticket.ticketNo}. الإجمالي المبدئي: ${ticket.total.toFixed(3)} د.ل.`;
  } else if (kind === 'warranty') {
    const exp = ticket.warrantyExpiresAt ? ticket.warrantyExpiresAt.slice(0, 10) : 'بدون ضمان';
    message = `مرحباً ${ticket.customerName}، إيصال تسليم وضمان من ${brand} — التذكرة ${ticket.ticketNo} (${dev}). الإجمالي: ${ticket.total.toFixed(3)} د.ل. الضمان ساري حتى: ${exp}.`;
  } else {
    message = `مرحباً ${ticket.customerName}، جهازك (${dev}) جاهز للاستلام في ${brand}! رقم التذكرة: ${ticket.ticketNo}، المتبقي للدفع: ${Math.max(0, subLYD(ticket.total, ticket.paidAmount)).toFixed(3)} د.ل.`;
  }

  const whatsappUrl = intlPhone
    ? `https://wa.me/${intlPhone}?text=${encodeURIComponent(message)}`
    : `https://wa.me/?text=${encodeURIComponent(message)}`;

  return { ticket, message, whatsappUrl };
}
