/**
 * محرك المواعيد والخدمات الاحترافي Pro (PHASE 15 — STEP 69)
 * -----------------------------------------------------------------------------
 * - منع التضارب الذري (Overlap Guard) على مستوى الموظف أو المشروع مع وقت الراحة (Buffer)
 * - ساعات العمل وأيام الإجازة وحساب الفترات المتاحة بدون تسريب بيانات العملاء
 * - ربط العربون والإتمام والفوترة وردّ العربون بالخزينة بدقة 0.001 د.ل
 * - تطبيع رقم الهاتف الليبي وتوليد رابط تذكير واتساب جاهز مع توثيق الإرسال
 */

import { roundLYD, addLYD, subLYD, clampNonNegative, generateId, todayISO } from './money.js';
import { normalizePaymentAccount } from './treasury.js';
import { normalizeLibyanPhone } from './crm.js';

export const APPOINTMENT_STATUSES = ['pending', 'confirmed', 'in_progress', 'completed', 'cancelled', 'no_show'];
export const BLOCKING_APPOINTMENT_STATUSES = new Set(['pending', 'confirmed', 'in_progress']);

export const DEFAULT_APPOINTMENT_SETTINGS = Object.freeze({
  enabled: true,
  publicBookingEnabled: true,
  timezone: 'Africa/Tripoli',
  slotStepMinutes: 30,
  defaultDurationMinutes: 60,
  bufferMinutes: 15,
  minAdvanceMinutes: 60,
  maxAdvanceDays: 60,
  requireDeposit: false,
  defaultDepositPercent: 0,
  workingDays: [0, 1, 2, 3, 4, 6], // 5 = الجمعة إجازة افتراضية
  workingHours: { start: '09:00', end: '20:00' },
  blockedDates: [],
});

function parseHHMM(str, fallbackMinutes) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(str || '').trim());
  if (!m) return fallbackMinutes;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isFinite(h) || !Number.isFinite(min) || h < 0 || h > 23 || min < 0 || min > 59) return fallbackMinutes;
  return h * 60 + min;
}

function formatHHMM(totalMinutes) {
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function normalizeAppointmentSettings(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const workingDays = Array.isArray(src.workingDays)
    ? [...new Set(src.workingDays.map((d) => Number(d)).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => a - b)
    : [...DEFAULT_APPOINTMENT_SETTINGS.workingDays];

  const startMin = parseHHMM(src.workingHours?.start, 9 * 60);
  const rawEndMin = parseHHMM(src.workingHours?.end, 20 * 60);
  const endMin = rawEndMin > startMin ? rawEndMin : Math.min(23 * 60 + 45, startMin + 60);

  const blockedDates = Array.isArray(src.blockedDates)
    ? [...new Set(src.blockedDates.map((d) => String(d || '').trim().slice(0, 10)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)))].sort()
    : [];

  return {
    enabled: src.enabled !== false,
    publicBookingEnabled: src.publicBookingEnabled !== false,
    timezone: String(src.timezone || DEFAULT_APPOINTMENT_SETTINGS.timezone).trim().slice(0, 64) || 'Africa/Tripoli',
    slotStepMinutes: Math.min(240, Math.max(5, Math.round(Number(src.slotStepMinutes) || DEFAULT_APPOINTMENT_SETTINGS.slotStepMinutes))),
    defaultDurationMinutes: Math.min(1440, Math.max(5, Math.round(Number(src.defaultDurationMinutes) || DEFAULT_APPOINTMENT_SETTINGS.defaultDurationMinutes))),
    bufferMinutes: Math.min(240, Math.max(0, Math.round(Number.isFinite(Number(src.bufferMinutes)) ? Number(src.bufferMinutes) : DEFAULT_APPOINTMENT_SETTINGS.bufferMinutes))),
    minAdvanceMinutes: Math.min(43200, Math.max(0, Math.round(Number.isFinite(Number(src.minAdvanceMinutes)) ? Number(src.minAdvanceMinutes) : DEFAULT_APPOINTMENT_SETTINGS.minAdvanceMinutes))),
    maxAdvanceDays: Math.min(365, Math.max(1, Math.round(Number(src.maxAdvanceDays) || DEFAULT_APPOINTMENT_SETTINGS.maxAdvanceDays))),
    requireDeposit: Boolean(src.requireDeposit),
    defaultDepositPercent: Math.min(100, Math.max(0, Number(src.defaultDepositPercent) || 0)),
    workingDays: workingDays.length ? workingDays : [...DEFAULT_APPOINTMENT_SETTINGS.workingDays],
    workingHours: { start: formatHHMM(startMin), end: formatHHMM(endMin) },
    blockedDates,
  };
}

export function normalizeAppointment(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const startMs = Date.parse(src.startAt || '');
  const durationMinutes = Math.min(1440, Math.max(5, Math.round(Number(src.durationMinutes) || 60)));
  const startAt = Number.isFinite(startMs) ? new Date(startMs).toISOString() : new Date().toISOString();
  const parsedEndMs = Date.parse(src.endAt || '');
  const endAt = Number.isFinite(parsedEndMs) && parsedEndMs > Date.parse(startAt)
    ? new Date(parsedEndMs).toISOString()
    : new Date(Date.parse(startAt) + durationMinutes * 60_000).toISOString();

  const price = roundLYD(clampNonNegative(src.price), 3);
  const deposit = Math.min(price, roundLYD(clampNonNegative(src.deposit), 3));
  const paidAmount = roundLYD(clampNonNegative(src.paidAmount ?? deposit), 3);
  const refundedDeposit = roundLYD(clampNonNegative(src.refundedDeposit), 3);
  const status = APPOINTMENT_STATUSES.includes(src.status) ? src.status : 'pending';

  return {
    id: String(src.id || generateId()),
    appointmentNo: String(src.appointmentNo || '').trim().slice(0, 32),
    customerName: String(src.customerName || 'عميل').trim().slice(0, 100),
    customerPhone: normalizeLibyanPhone(src.customerPhone || ''),
    serviceId: src.serviceId ? String(src.serviceId) : null,
    serviceName: String(src.serviceName || 'خدمة').trim().slice(0, 120),
    staffId: src.staffId ? String(src.staffId) : null,
    staffName: String(src.staffName || '').trim().slice(0, 100),
    startAt,
    endAt,
    durationMinutes,
    status,
    price,
    deposit,
    paidAmount,
    refundedDeposit,
    paymentMethod: normalizePaymentAccount(src.paymentMethod || 'cash'),
    source: src.source === 'storefront' ? 'storefront' : 'merchant',
    linkedInvoiceId: src.linkedInvoiceId ? String(src.linkedInvoiceId) : null,
    notes: String(src.notes || '').trim().slice(0, 500),
    reminderSentAt: src.reminderSentAt || null,
    createdAt: src.createdAt || new Date().toISOString(),
    updatedAt: src.updatedAt || new Date().toISOString(),
  };
}

function ensureAppointmentCollections(state) {
  if (!state.appointmentSettings || typeof state.appointmentSettings !== 'object') {
    state.appointmentSettings = normalizeAppointmentSettings({});
  } else {
    state.appointmentSettings = normalizeAppointmentSettings(state.appointmentSettings);
  }
  if (!Array.isArray(state.appointments)) state.appointments = [];
  if (!Array.isArray(state.payments)) state.payments = [];
  if (!Array.isArray(state.invoices)) state.invoices = [];
  if (!Array.isArray(state.auditLog)) state.auditLog = [];
}

function makeError(message, statusCode = 400, code = 'APPOINTMENT_ERROR', extra = {}) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  Object.assign(err, extra);
  return err;
}

/**
 * التحقق من وقوع الموعد داخل ساعات العمل وأيام الدوام (بتوقيت ليبيا UTC+2)
 */
export function validateWorkingWindow(settings, startAtIso, endAtIso, { allowOutsideHours = false } = {}) {
  const cfg = normalizeAppointmentSettings(settings);
  const startMs = Date.parse(startAtIso);
  const endMs = Date.parse(endAtIso);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    throw makeError('توقيت الموعد غير صالح (يجب أن يكون وقت النهاية بعد البداية)', 400, 'INVALID_TIME_RANGE');
  }
  if (allowOutsideHours) return { ok: true };

  // ليبيا Africa/Tripoli ثابتة على UTC+2 بدون توقيت صيفي
  const LIBYA_OFFSET_MS = 2 * 60 * 60_000;
  const localStart = new Date(startMs + LIBYA_OFFSET_MS);
  const localEnd = new Date(endMs + LIBYA_OFFSET_MS);

  const dateStr = localStart.toISOString().slice(0, 10);
  const endDateStr = localEnd.toISOString().slice(0, 10);
  if (dateStr !== endDateStr) {
    throw makeError('لا يمكن للموعد أن يتجاوز منتصف الليل ضمن ساعات العمل الاعتيادية', 400, 'OUTSIDE_WORKING_HOURS');
  }
  if (cfg.blockedDates.includes(dateStr)) {
    throw makeError(`التاريخ ${dateStr} مُغلق كإجازة ولا يقبل حجوزات`, 400, 'BLOCKED_DATE');
  }
  const dayOfWeek = localStart.getUTCDay();
  if (!cfg.workingDays.includes(dayOfWeek)) {
    throw makeError('هذا اليوم خارج أيام العمل المحددة للمشروع', 400, 'NON_WORKING_DAY');
  }

  const startMin = localStart.getUTCHours() * 60 + localStart.getUTCMinutes();
  const endMin = localEnd.getUTCHours() * 60 + localEnd.getUTCMinutes();
  const workStart = parseHHMM(cfg.workingHours.start, 9 * 60);
  const workEnd = parseHHMM(cfg.workingHours.end, 20 * 60);

  if (startMin < workStart || endMin > workEnd) {
    throw makeError(`التوقيت المطلوب خارج ساعات العمل (${cfg.workingHours.start} – ${cfg.workingHours.end})`, 400, 'OUTSIDE_WORKING_HOURS');
  }
  return { ok: true };
}

/**
 * خوارزمية منع تضارب الأوقات (Overlap Guard) مع وقت الراحة Buffer
 */
export function findConflictingAppointment(state, { startAt, endAt, staffId = null, excludeId = null, bufferMinutes = null } = {}) {
  ensureAppointmentCollections(state);
  const cfg = state.appointmentSettings;
  const buf = bufferMinutes !== null && bufferMinutes !== undefined ? Math.max(0, Number(bufferMinutes) || 0) : cfg.bufferMinutes;
  const bufferMs = buf * 60_000;

  const newStartMs = Date.parse(startAt);
  const newEndMs = Date.parse(endAt);
  if (!Number.isFinite(newStartMs) || !Number.isFinite(newEndMs)) return null;

  const targetStaff = staffId ? String(staffId) : null;

  for (const existing of state.appointments) {
    if (!existing) continue;
    if (excludeId && existing.id === excludeId) continue;
    if (!BLOCKING_APPOINTMENT_STATUSES.has(existing.status)) continue;

    // نطاق المورد: موظف معين يتضارب مع نفس الموظف أو حجز شامل للمشروع (staffId === null)
    // أما الحجز الفردي (targetStaff === null) فيتضارب مع أي موعد قائم في المشروع
    const existingStaff = existing.staffId ? String(existing.staffId) : null;
    if (targetStaff !== null && existingStaff !== null && targetStaff !== existingStaff) {
      continue;
    }

    const exStartMs = Date.parse(existing.startAt);
    const exEndMs = Date.parse(existing.endAt);
    if (!Number.isFinite(exStartMs) || !Number.isFinite(exEndMs)) continue;

    if (newStartMs < (exEndMs + bufferMs) && (newEndMs + bufferMs) > exStartMs) {
      return existing;
    }
  }
  return null;
}

/**
 * حساب الفترات المتاحة ليوم محدد (صفر بيانات عملاء في المخرجات)
 */
export function computeAvailableSlots(state, { date, durationMinutes = null, staffId = null, nowIso = null } = {}) {
  ensureAppointmentCollections(state);
  const cfg = state.appointmentSettings;
  const dateStr = String(date || todayISO()).trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    throw makeError('صيغة التاريخ غير صالحة (المطلوب YYYY-MM-DD)', 400, 'INVALID_DATE');
  }

  const dur = Math.min(1440, Math.max(5, Math.round(Number(durationMinutes) || cfg.defaultDurationMinutes)));
  const step = cfg.slotStepMinutes;
  const workStart = parseHHMM(cfg.workingHours.start, 9 * 60);
  const workEnd = parseHHMM(cfg.workingHours.end, 20 * 60);

  // تحقق من يوم الإجازة أو التاريخ المغلق
  const dayMidnightUtc = Date.parse(`${dateStr}T00:00:00+02:00`);
  const dayOfWeek = new Date(dayMidnightUtc + 2 * 60 * 60_000).getUTCDay();
  if (!cfg.enabled || cfg.blockedDates.includes(dateStr) || !cfg.workingDays.includes(dayOfWeek)) {
    return { date: dateStr, durationMinutes: dur, slots: [] };
  }

  const nowMs = nowIso ? Date.parse(nowIso) : Date.now();
  const minAllowedMs = Number.isFinite(nowMs) ? nowMs + cfg.minAdvanceMinutes * 60_000 : 0;

  const slots = [];
  for (let m = workStart; m + dur <= workEnd; m += step) {
    const startMs = dayMidnightUtc + m * 60_000;
    const endMs = startMs + dur * 60_000;
    if (startMs < minAllowedMs) continue;

    const startAt = new Date(startMs).toISOString();
    const endAt = new Date(endMs).toISOString();
    const conflict = findConflictingAppointment(state, { startAt, endAt, staffId });
    if (!conflict) {
      slots.push({
        startAt,
        endAt,
        label: `${formatHHMM(m)} – ${formatHHMM(m + dur)}`,
      });
    }
  }

  return { date: dateStr, durationMinutes: dur, slots };
}

export function updateAppointmentSettings(state, patch = {}) {
  ensureAppointmentCollections(state);
  state.appointmentSettings = normalizeAppointmentSettings({
    ...state.appointmentSettings,
    ...(patch && typeof patch === 'object' ? patch : {}),
    workingHours: {
      ...(state.appointmentSettings.workingHours || {}),
      ...(patch?.workingHours && typeof patch.workingHours === 'object' ? patch.workingHours : {}),
    },
  });
  return state.appointmentSettings;
}

export function listAppointments(state, { from = null, to = null, staffId = null, status = null } = {}) {
  ensureAppointmentCollections(state);
  const fromMs = from ? Date.parse(from) : null;
  const toMs = to ? Date.parse(to) : null;
  return state.appointments
    .filter((a) => {
      if (staffId && String(a.staffId || '') !== String(staffId)) return false;
      if (status && a.status !== status) return false;
      const sMs = Date.parse(a.startAt);
      if (Number.isFinite(fromMs) && sMs < fromMs) return false;
      if (Number.isFinite(toMs) && sMs > toMs) return false;
      return true;
    })
    .sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt));
}

function nextAppointmentNo(state) {
  const maxNum = (state.appointments || []).reduce((max, a) => {
    const m = /^APT-(\d+)$/i.exec(String(a.appointmentNo || ''));
    return m ? Math.max(max, Number(m[1])) : max;
  }, 100);
  return `APT-${maxNum + 1}`;
}

export function createAppointment(state, payload = {}) {
  ensureAppointmentCollections(state);
  const cfg = state.appointmentSettings;

  const customerName = String(payload.customerName || payload.customer || '').trim().slice(0, 100);
  if (customerName.length < 2) {
    throw makeError('اسم العميل مطلوب (حرفان على الأقل)', 400, 'INVALID_CUSTOMER');
  }
  const customerPhone = normalizeLibyanPhone(payload.customerPhone || payload.phone || '');

  // ربط اختياري بالخدمة من القائمة (menuItems) وبالموظف (employees)
  const service = payload.serviceId
    ? (state.menuItems || []).find((m) => m.id === payload.serviceId) || null
    : null;
  const staff = payload.staffId
    ? (state.employees || []).find((e) => e.id === payload.staffId) || null
    : null;

  const serviceName = String(payload.serviceName || service?.name || 'جلسة / خدمة').trim().slice(0, 120);
  const staffName = String(payload.staffName || staff?.name || '').trim().slice(0, 100);

  const durationMinutes = Math.min(
    1440,
    Math.max(5, Math.round(Number(payload.durationMinutes) || Number(service?.durationMinutes) || cfg.defaultDurationMinutes))
  );

  const startMs = Date.parse(payload.startAt || '');
  if (!Number.isFinite(startMs)) {
    throw makeError('تاريخ ووقت الموعد مطلوبان بصيغة ISO صالحة', 400, 'INVALID_START_AT');
  }
  const startAt = new Date(startMs).toISOString();
  const endAt = payload.endAt && Number.isFinite(Date.parse(payload.endAt)) && Date.parse(payload.endAt) > startMs
    ? new Date(Date.parse(payload.endAt)).toISOString()
    : new Date(startMs + durationMinutes * 60_000).toISOString();

  const source = payload.source === 'storefront' ? 'storefront' : 'merchant';
  const allowOutsideHours = source === 'merchant' && Boolean(payload.allowOutsideHours);

  validateWorkingWindow(cfg, startAt, endAt, { allowOutsideHours });

  const conflict = findConflictingAppointment(state, {
    startAt,
    endAt,
    staffId: staff?.id || payload.staffId || null,
  });
  if (conflict) {
    throw makeError(
      source === 'storefront'
        ? 'الوقت المختار محجوز حالياً، يرجى اختيار فترة متاحة أخرى'
        : `تضارب في الموعد مع الحجز ${conflict.appointmentNo || conflict.id} (${conflict.startAt})`,
      409,
      'APPOINTMENT_CONFLICT',
      source === 'storefront' ? {} : { conflictId: conflict.id, conflictStartAt: conflict.startAt, conflictEndAt: conflict.endAt }
    );
  }

  // التسعير الآمن: في الحجز العام يُفرض سعر الخدمة من الخادم
  const price = source === 'storefront' && service
    ? roundLYD(clampNonNegative(service.price), 3)
    : roundLYD(clampNonNegative(payload.price ?? service?.price ?? 0), 3);

  const deposit = roundLYD(clampNonNegative(payload.deposit ?? 0), 3);
  if (deposit > price && price > 0) {
    throw makeError(`العربون (${deposit.toFixed(3)} د.ل) لا يمكن أن يتجاوز سعر الخدمة (${price.toFixed(3)} د.ل)`, 400, 'DEPOSIT_EXCEEDS_PRICE');
  }
  if (source === 'merchant' && deposit > price && price === 0 && deposit > 0) {
    throw makeError('لا يمكن تسجيل عربون لخدمة سعرها 0 د.ل', 400, 'DEPOSIT_EXCEEDS_PRICE');
  }

  const paymentMethod = normalizePaymentAccount(payload.paymentMethod || 'cash');
  const nowIso = new Date().toISOString();
  const appointment = normalizeAppointment({
    id: generateId(),
    appointmentNo: nextAppointmentNo(state),
    customerName,
    customerPhone,
    serviceId: service?.id || (payload.serviceId ? String(payload.serviceId) : null),
    serviceName,
    staffId: staff?.id || (payload.staffId ? String(payload.staffId) : null),
    staffName,
    startAt,
    endAt,
    durationMinutes,
    status: source === 'storefront' ? 'pending' : (APPOINTMENT_STATUSES.includes(payload.status) ? payload.status : 'confirmed'),
    price,
    deposit,
    paidAmount: deposit,
    refundedDeposit: 0,
    paymentMethod,
    source,
    linkedInvoiceId: null,
    notes: String(payload.notes || '').trim().slice(0, 500),
    reminderSentAt: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  state.appointments.push(appointment);

  // تسجيل العربون فورياً في الخزينة (state.payments)
  if (deposit > 0) {
    state.payments.push({
      id: generateId(),
      appointmentId: appointment.id,
      orderId: null,
      invoiceId: null,
      customer: appointment.customerName,
      amount: deposit,
      method: paymentMethod,
      type: 'appointment_deposit',
      date: todayISO(),
      note: `عربون موعد ${appointment.appointmentNo} — ${appointment.serviceName}`,
      createdAt: nowIso,
    });
  }

  state.auditLog.push({
    id: generateId(),
    action: 'appointment_created',
    entityId: appointment.id,
    detail: `${appointment.appointmentNo} — ${appointment.customerName} (${appointment.serviceName})`,
    at: nowIso,
  });

  return appointment;
}

export function updateAppointment(state, id, patch = {}) {
  ensureAppointmentCollections(state);
  const apt = state.appointments.find((a) => a.id === id);
  if (!apt) throw makeError('الموعد غير موجود', 404, 'APPOINTMENT_NOT_FOUND');

  if (patch.staffId !== undefined && String(patch.staffId || '') !== String(apt.staffId || '')) {
    const nextStaffId = patch.staffId ? String(patch.staffId) : null;
    if (BLOCKING_APPOINTMENT_STATUSES.has(apt.status)) {
      const conflict = findConflictingAppointment(state, {
        startAt: apt.startAt,
        endAt: apt.endAt,
        staffId: nextStaffId,
        excludeId: apt.id,
      });
      if (conflict) {
        throw makeError('الموظف المختار لديه موعد متعارض في نفس التوقيت', 409, 'APPOINTMENT_CONFLICT', { conflictId: conflict.id });
      }
    }
    const staff = nextStaffId ? (state.employees || []).find((e) => e.id === nextStaffId) : null;
    apt.staffId = nextStaffId;
    apt.staffName = String(patch.staffName || staff?.name || '').trim().slice(0, 100);
  }

  if (patch.customerName !== undefined) {
    const nm = String(patch.customerName || '').trim().slice(0, 100);
    if (nm.length >= 2) apt.customerName = nm;
  }
  if (patch.customerPhone !== undefined) apt.customerPhone = normalizeLibyanPhone(patch.customerPhone);
  if (patch.serviceName !== undefined) apt.serviceName = String(patch.serviceName || '').trim().slice(0, 120) || apt.serviceName;
  if (patch.notes !== undefined) apt.notes = String(patch.notes || '').trim().slice(0, 500);
  if (patch.price !== undefined && !apt.linkedInvoiceId) {
    const newPrice = roundLYD(clampNonNegative(patch.price), 3);
    if (newPrice < apt.deposit) {
      throw makeError('لا يمكن خفض السعر لأقل من العربون المدفوع', 400, 'PRICE_BELOW_DEPOSIT');
    }
    apt.price = newPrice;
  }
  apt.updatedAt = new Date().toISOString();
  return apt;
}

export function rescheduleAppointment(state, id, { startAt, durationMinutes = null, staffId = undefined, allowOutsideHours = false } = {}) {
  ensureAppointmentCollections(state);
  const apt = state.appointments.find((a) => a.id === id);
  if (!apt) throw makeError('الموعد غير موجود', 404, 'APPOINTMENT_NOT_FOUND');
  if (apt.status === 'completed' || apt.status === 'cancelled') {
    throw makeError('لا يمكن إعادة جدولة موعد مكتمل أو ملغى', 400, 'INVALID_STATUS_TRANSITION');
  }

  const startMs = Date.parse(startAt || '');
  if (!Number.isFinite(startMs)) {
    throw makeError('التوقيت الجديد غير صالح', 400, 'INVALID_START_AT');
  }
  const dur = Math.min(1440, Math.max(5, Math.round(Number(durationMinutes) || apt.durationMinutes)));
  const newStartAt = new Date(startMs).toISOString();
  const newEndAt = new Date(startMs + dur * 60_000).toISOString();
  const targetStaffId = staffId === undefined ? apt.staffId : (staffId ? String(staffId) : null);

  validateWorkingWindow(state.appointmentSettings, newStartAt, newEndAt, { allowOutsideHours });

  const conflict = findConflictingAppointment(state, {
    startAt: newStartAt,
    endAt: newEndAt,
    staffId: targetStaffId,
    excludeId: apt.id,
  });
  if (conflict) {
    throw makeError(`تضارب في الموعد الجديد مع الحجز ${conflict.appointmentNo || conflict.id}`, 409, 'APPOINTMENT_CONFLICT', {
      conflictId: conflict.id,
      conflictStartAt: conflict.startAt,
      conflictEndAt: conflict.endAt,
    });
  }

  apt.startAt = newStartAt;
  apt.endAt = newEndAt;
  apt.durationMinutes = dur;
  if (staffId !== undefined) {
    apt.staffId = targetStaffId;
    const staff = targetStaffId ? (state.employees || []).find((e) => e.id === targetStaffId) : null;
    apt.staffName = staff?.name || '';
  }
  apt.updatedAt = new Date().toISOString();
  state.auditLog.push({
    id: generateId(),
    action: 'appointment_rescheduled',
    entityId: apt.id,
    detail: `إعادة جدولة ${apt.appointmentNo} إلى ${newStartAt}`,
    at: apt.updatedAt,
  });
  return apt;
}

export function transitionAppointmentStatus(state, id, {
  status,
  collectRemaining = true,
  paymentMethod = null,
  refundDeposit = false,
  refundAmount = null,
  note = '',
} = {}) {
  ensureAppointmentCollections(state);
  const apt = state.appointments.find((a) => a.id === id);
  if (!apt) throw makeError('الموعد غير موجود', 404, 'APPOINTMENT_NOT_FOUND');
  if (!APPOINTMENT_STATUSES.includes(status)) {
    throw makeError('حالة الموعد غير صالحة', 400, 'INVALID_STATUS');
  }

  const nowIso = new Date().toISOString();
  const method = normalizePaymentAccount(paymentMethod || apt.paymentMethod || 'cash');
  let createdInvoice = null;
  let paymentRecord = null;

  if (status === 'completed') {
    // حماية كاملة من تكرار الفوترة عند استدعاء الإتمام مرتين
    if (!apt.linkedInvoiceId) {
      const remaining = Math.max(0, subLYD(apt.price, apt.paidAmount));
      const collectedNow = collectRemaining && remaining > 0 ? remaining : 0;
      const totalPaid = addLYD(apt.paidAmount, collectedNow);

      const invNo = `INV-APT-${apt.appointmentNo.replace(/^APT-/i, '') || Date.now().toString().slice(-4)}`;
      createdInvoice = {
        id: generateId(),
        invoiceNo: invNo,
        orderId: null,
        appointmentId: apt.id,
        customer: apt.customerName,
        phone: apt.customerPhone,
        subtotal: apt.price,
        discount: 0,
        deliveryFee: 0,
        total: apt.price,
        paid: totalPaid,
        remaining: Math.max(0, subLYD(apt.price, totalPaid)),
        status: totalPaid >= apt.price ? 'paid' : (totalPaid > 0 ? 'partial' : 'unpaid'),
        date: todayISO(),
        items: [{ name: apt.serviceName, qty: 1, unitPrice: apt.price, lineTotal: apt.price }],
        createdAt: nowIso,
      };
      state.invoices.push(createdInvoice);
      apt.linkedInvoiceId = createdInvoice.id;

      if (collectedNow > 0) {
        paymentRecord = {
          id: generateId(),
          appointmentId: apt.id,
          orderId: null,
          invoiceId: createdInvoice.id,
          customer: apt.customerName,
          amount: collectedNow,
          method,
          type: 'appointment_settlement',
          date: todayISO(),
          note: note || `تسوية إتمام موعد ${apt.appointmentNo} — ${apt.serviceName}`,
          createdAt: nowIso,
        };
        state.payments.push(paymentRecord);
        apt.paidAmount = totalPaid;
      }
    }
    apt.status = 'completed';
  } else if (status === 'cancelled') {
    if (apt.status === 'completed') {
      throw makeError('لا يمكن إلغاء موعد مكتمل ومفوتر بالفعل', 400, 'CANNOT_CANCEL_COMPLETED');
    }
    if (refundDeposit && apt.paidAmount > apt.refundedDeposit) {
      const maxRefundable = subLYD(apt.paidAmount, apt.refundedDeposit);
      const targetRefund = refundAmount !== null && refundAmount !== undefined
        ? Math.min(maxRefundable, roundLYD(clampNonNegative(refundAmount), 3))
        : maxRefundable;
      if (targetRefund > 0) {
        paymentRecord = {
          id: generateId(),
          appointmentId: apt.id,
          orderId: null,
          invoiceId: null,
          customer: apt.customerName,
          amount: -targetRefund,
          method,
          type: 'appointment_deposit_refund',
          date: todayISO(),
          note: note || `رد عربون موعد ملغى ${apt.appointmentNo}`,
          createdAt: nowIso,
        };
        state.payments.push(paymentRecord);
        apt.refundedDeposit = addLYD(apt.refundedDeposit, targetRefund);
      }
    }
    apt.status = 'cancelled';
  } else {
    apt.status = status;
  }

  apt.updatedAt = nowIso;
  state.auditLog.push({
    id: generateId(),
    action: `appointment_${status}`,
    entityId: apt.id,
    detail: `${apt.appointmentNo} -> ${status}${note ? ` (${note})` : ''}`,
    at: nowIso,
  });

  return { appointment: apt, invoice: createdInvoice, payment: paymentRecord };
}

export function buildAppointmentWhatsAppReminder(state, id, { storeName = '', markSent = true } = {}) {
  ensureAppointmentCollections(state);
  const apt = state.appointments.find((a) => a.id === id);
  if (!apt) throw makeError('الموعد غير موجود', 404, 'APPOINTMENT_NOT_FOUND');

  const phoneDigits = String(apt.customerPhone || '').replace(/\D+/g, '');
  const intlPhone = phoneDigits.startsWith('218')
    ? phoneDigits
    : (phoneDigits.startsWith('0') ? `218${phoneDigits.slice(1)}` : (phoneDigits ? `218${phoneDigits}` : ''));

  const LIBYA_OFFSET_MS = 2 * 60 * 60_000;
  const localStart = new Date(Date.parse(apt.startAt) + LIBYA_OFFSET_MS);
  const dateStr = localStart.toISOString().slice(0, 10);
  const timeStr = localStart.toISOString().slice(11, 16);
  const brand = String(storeName || state.projectName || 'مشروعنا').trim();

  const message = `مرحباً ${apt.customerName}، تذكير بموعدك في ${brand} لخدمة (${apt.serviceName}) يوم ${dateStr} الساعة ${timeStr}. رقم الحجز: ${apt.appointmentNo}. بانتظارك!`;
  const whatsappUrl = intlPhone
    ? `https://wa.me/${intlPhone}?text=${encodeURIComponent(message)}`
    : `https://wa.me/?text=${encodeURIComponent(message)}`;

  if (markSent) {
    apt.reminderSentAt = new Date().toISOString();
    apt.updatedAt = apt.reminderSentAt;
  }

  return { appointment: apt, message, whatsappUrl, reminderSentAt: apt.reminderSentAt };
}
