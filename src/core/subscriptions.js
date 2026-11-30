/**
 * نظام الاشتراكات وجاهزية المنتج التجاري SaaS ولوحة الإدارة المحمية (STEP 58 — PHASE SAAS)
 * - كتالوج باقات قابل للتهيئة من لوحة الإدارة (دون اعتماد أسعار تجارية نهائية قبل دراسة التكلفة واختبار السوق)
 * - حدود واضحة للمستخدمين والفروع والمنتجات والتخزين والعمليات + حدود منفصلة لاستهلاك الذكاء الاصطناعي
 * - منع تكرار الدفع عند التجديد (Idempotency Key)، والحفاظ التام على بيانات العميل بعد الانتهاء مع إتاحة التصدير الكامل
 * - دعم التحقق من الدفع اليدوي في المرحلة الأولى (pending_verification -> verified | rejected | failed)
 * - قياس تكلفة تشغيل كل مستأجر (تخزين + AI + دعم) ومؤشرات الاحتفاظ بالعملاء (Retention / Conversion / Churn)
 */

import crypto from 'node:crypto';
import { roundLYD, addLYD, sumLYD, mulLYD, pctLYD, clampNonNegative, todayISO, addDaysISO, daysBetweenISO, generateUUID } from './money.js';

export const PLANS = {
  trial: {
    id: 'trial',
    name: 'تجريبية',
    pricingStatus: 'pending_market_study',
    price: 0,
    configuredPriceLYD: 0,
    defaultDays: 7,
    trialDays: 7,
    limits: {
      maxProducts: 15,
      maxStaff: 1,
      maxUsers: 2,
      maxBranches: 1,
      maxStorageMB: 10,
      maxMonthlyOperations: 100,
      storefront: true,
      advancedReports: true,
      feasibility: true,
      ai: { dailyRequests: 10, monthlyRequests: 50, monthlyTokenBudget: 60000 },
    },
  },
  basic: {
    id: 'basic',
    name: 'الأساسية',
    pricingStatus: 'pending_market_study',
    price: 15, // قيمة تجريبية للتوافق فقط وليست سعراً تجارياً نهائياً قبل دراسة التكلفة والسوق
    configuredPriceLYD: null,
    defaultDays: 30,
    trialDays: 7,
    limits: {
      maxProducts: 60,
      maxStaff: 2,
      maxUsers: 3,
      maxBranches: 1,
      maxStorageMB: 50,
      maxMonthlyOperations: 500,
      storefront: true,
      advancedReports: true,
      feasibility: true,
      ai: { dailyRequests: 30, monthlyRequests: 300, monthlyTokenBudget: 400000 },
    },
  },
  full: {
    id: 'full',
    name: 'الكاملة',
    pricingStatus: 'pending_market_study',
    price: 25, // قيمة تجريبية للتوافق فقط وليست سعراً تجارياً نهائياً قبل دراسة التكلفة والسوق
    configuredPriceLYD: null,
    defaultDays: 30,
    trialDays: 7,
    limits: {
      maxProducts: 500,
      maxStaff: 10,
      maxUsers: 11,
      maxBranches: 5,
      maxStorageMB: 250,
      maxMonthlyOperations: 5000,
      storefront: true,
      advancedReports: true,
      feasibility: true,
      ai: { dailyRequests: 100, monthlyRequests: 1500, monthlyTokenBudget: 2000000 },
    },
  },
};

function cloneDefaultPlans() {
  return JSON.parse(JSON.stringify(PLANS));
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generateUniqueActivationCode(existingCodes = new Set()) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const bytes = crypto.randomBytes(8);
    let part1 = '';
    let part2 = '';
    for (let i = 0; i < 4; i++) {
      part1 += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
      part2 += CODE_ALPHABET[bytes[i + 4] % CODE_ALPHABET.length];
    }
    const code = `LY-${part1}-${part2}`;
    if (!existingCodes.has(code)) {
      existingCodes.add(code);
      return code;
    }
  }
  throw new Error('تعذر توليد كود تفعيل فريد');
}

export class SubscriptionService {
  constructor(authService, initialData = null) {
    this.auth = authService;
    this.planCatalog = cloneDefaultPlans();
    this.subscriptions = new Map();
    this.codesIndex = new Set();
    this.payments = [];
    this.manualPaymentRequests = [];
    this.tenantUsageMetrics = [];
    this.supportLogs = [];
    this.costModel = { lydPerUSD: 5.5, lydPerStorageMB: 0.05, lydPerSupportMinute: 0.25 };
    this.adminAudit = [];
    this.vouchers = [];
    this.announcements = [];
    if (initialData) this.hydrate(initialData);
  }

  getPlan(planId) {
    return this.planCatalog[planId] || this.planCatalog.trial || PLANS.trial;
  }

  listPlans() {
    return Object.values(this.planCatalog);
  }

  serialize() {
    return {
      planCatalog: this.planCatalog,
      subscriptions: [...this.subscriptions.values()],
      payments: this.payments,
      manualPaymentRequests: this.manualPaymentRequests.slice(0, 500),
      tenantUsageMetrics: this.tenantUsageMetrics.slice(0, 1000),
      supportLogs: this.supportLogs.slice(0, 500),
      costModel: this.costModel,
      adminAudit: this.adminAudit.slice(0, 500),
      vouchers: this.vouchers.slice(0, 1000),
      announcements: this.announcements.slice(0, 100),
    };
  }

  hydrate(data) {
    if (!data || typeof data !== 'object') return;
    this.planCatalog = cloneDefaultPlans();
    if (data.planCatalog && typeof data.planCatalog === 'object') {
      for (const [k, v] of Object.entries(data.planCatalog)) {
        if (v && typeof v === 'object') {
          this.planCatalog[k] = {
            ...(this.planCatalog[k] || {}),
            ...v,
            limits: {
              ...(this.planCatalog[k]?.limits || {}),
              ...(v.limits || {}),
              ai: {
                ...(this.planCatalog[k]?.limits?.ai || {}),
                ...(v.limits?.ai || {}),
              },
            },
          };
        }
      }
    }
    this.subscriptions.clear();
    this.codesIndex.clear();
    for (const s of data.subscriptions || []) {
      if (s && s.tenantId) {
        this.subscriptions.set(s.tenantId, s);
        if (s.code) this.codesIndex.add(s.code);
      }
    }
    this.payments = Array.isArray(data.payments) ? data.payments : [];
    this.manualPaymentRequests = Array.isArray(data.manualPaymentRequests) ? data.manualPaymentRequests : [];
    this.tenantUsageMetrics = Array.isArray(data.tenantUsageMetrics) ? data.tenantUsageMetrics : [];
    this.supportLogs = Array.isArray(data.supportLogs) ? data.supportLogs : [];
    if (data.costModel && typeof data.costModel === 'object') {
      this.costModel = { ...this.costModel, ...data.costModel };
    }
    this.adminAudit = Array.isArray(data.adminAudit) ? data.adminAudit : [];
    this.vouchers = Array.isArray(data.vouchers) ? data.vouchers : [];
    for (const v of this.vouchers) {
      if (v && v.code) this.codesIndex.add(v.code);
    }
    this.announcements = Array.isArray(data.announcements) ? data.announcements : [];
  }

  /**
   * 1 & 2 & 3. تهيئة/تحديث باقة من لوحة الإدارة فقط (حدود الاستخدام + حدود AI + حالة التسعير)
   */
  upsertPlanConfig(adminToken, planId, patch = {}, { skipAuthCheck = false } = {}) {
    if (!skipAuthCheck) this.auth.assertAdminAccess(adminToken);
    const id = String(planId || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
    if (!id) throw new Error('معرّف الباقة غير صالح');
    const current = this.planCatalog[id] || {
      id,
      name: id,
      pricingStatus: 'pending_market_study',
      price: 0,
      configuredPriceLYD: null,
      defaultDays: 30,
      trialDays: 7,
      limits: {
        maxProducts: 50,
        maxStaff: 2,
        maxUsers: 3,
        maxBranches: 1,
        maxStorageMB: 50,
        maxMonthlyOperations: 500,
        storefront: true,
        advancedReports: true,
        feasibility: true,
        ai: { dailyRequests: 20, monthlyRequests: 200, monthlyTokenBudget: 250000 },
      },
    };

    const allowedPricingStatuses = ['pending_market_study', 'draft', 'published'];
    const pricingStatus = allowedPricingStatuses.includes(patch.pricingStatus)
      ? patch.pricingStatus
      : current.pricingStatus;
    const configuredPriceLYD = patch.configuredPriceLYD === null
      ? null
      : patch.configuredPriceLYD != null && Number.isFinite(Number(patch.configuredPriceLYD))
        ? roundLYD(clampNonNegative(patch.configuredPriceLYD), 3)
        : current.configuredPriceLYD;

    const NUMERIC_LIMIT_KEYS = ['maxProducts', 'maxStaff', 'maxUsers', 'maxBranches', 'maxStorageMB', 'maxMonthlyOperations'];
    const BOOL_FEATURE_KEYS = ['storefront', 'advancedReports', 'feasibility'];
    const AI_LIMIT_KEYS = ['dailyRequests', 'monthlyRequests', 'monthlyTokenBudget'];

    if (patch.limits && typeof patch.limits === 'object') {
      for (const k of NUMERIC_LIMIT_KEYS) {
        if (k in patch.limits && patch.limits[k] !== null && patch.limits[k] !== undefined) {
          const v = Number(patch.limits[k]);
          if (!Number.isFinite(v) || v < 0) {
            throw new Error(`قيمة الحد (${k}) غير صالحة: يجب أن تكون 0 أو أكبر أو null (غير محدود)`);
          }
        }
      }
      for (const k of BOOL_FEATURE_KEYS) {
        if (k in patch.limits && typeof patch.limits[k] !== 'boolean') {
          throw new Error(`قيمة الميزة (${k}) يجب أن تكون قيمة منطقية (true أو false)`);
        }
      }
      if (patch.limits.ai && typeof patch.limits.ai === 'object') {
        for (const k of AI_LIMIT_KEYS) {
          if (k in patch.limits.ai && patch.limits.ai[k] !== null && patch.limits.ai[k] !== undefined) {
            const v = Number(patch.limits.ai[k]);
            if (!Number.isFinite(v) || v < 0) {
              throw new Error(`قيمة حد الذكاء الاصطناعي (ai.${k}) غير صالحة: يجب أن تكون 0 أو أكبر`);
            }
          }
        }
      }
    }

    const mergedLimits = {
      ...current.limits,
      ...(patch.limits && typeof patch.limits === 'object' ? patch.limits : {}),
      ai: {
        ...(current.limits?.ai || {}),
        ...(patch.limits?.ai && typeof patch.limits.ai === 'object' ? patch.limits.ai : {}),
      },
    };

    const updated = {
      ...current,
      id,
      name: patch.name != null ? String(patch.name).trim().slice(0, 60) || current.name : current.name,
      pricingStatus,
      configuredPriceLYD,
      price: configuredPriceLYD != null ? configuredPriceLYD : current.price,
      defaultDays: patch.defaultDays != null ? Math.max(1, Math.floor(Number(patch.defaultDays) || current.defaultDays)) : current.defaultDays,
      trialDays: patch.trialDays != null ? Math.max(0, Math.floor(Number(patch.trialDays) || 0)) : current.trialDays,
      limits: mergedLimits,
      updatedAt: new Date().toISOString(),
    };
    this.planCatalog[id] = updated;
    this._logAdmin('admin', 'PLAN_CONFIG_UPDATED', id, `تحديث إعدادات الباقة ${updated.name} (${pricingStatus})`);
    return updated;
  }

  createSubscription({ adminToken = null, tenantId, projectName, phone = '', plan = 'trial', days = null, paymentMethod = 'يدوي', isSelfTrial = false, skipAuthCheck = false }) {
    if (!isSelfTrial && !skipAuthCheck) {
      this.auth.assertAdminAccess(adminToken);
    }
    const planDef = this.getPlan(plan);
    const durationDays = Number(days) || (planDef.id === 'trial' ? (planDef.trialDays || planDef.defaultDays) : planDef.defaultDays);
    const startDate = todayISO();
    const expiresAt = addDaysISO(startDate, durationDays);
    const code = generateUniqueActivationCode(this.codesIndex);
    const effectivePrice = planDef.configuredPriceLYD != null ? planDef.configuredPriceLYD : (planDef.price || 0);

    const sub = {
      id: generateUUID(),
      tenantId,
      projectName: String(projectName || '').trim(),
      phone: String(phone || '').trim(),
      plan: planDef.id,
      price: roundLYD(effectivePrice, 3),
      code,
      paymentMethod,
      status: 'active',
      isTrial: planDef.id === 'trial',
      autoRenew: false,
      cancelAtPeriodEnd: false,
      cancelledAt: null,
      startsAt: startDate,
      expiresAt,
      createdAt: new Date().toISOString(),
    };
    this.subscriptions.set(tenantId, sub);

    if (effectivePrice > 0) {
      this.payments.unshift({
        id: generateUUID(),
        subscriptionId: sub.id,
        tenantId,
        amount: roundLYD(effectivePrice, 3),
        paymentMethod,
        status: 'verified',
        date: startDate,
        note: `تفعيل باقة ${planDef.name}`,
      });
    }

    this._logAdmin(adminToken ? 'admin' : 'system', 'SUBSCRIPTION_CREATED', sub.id, `${projectName} (${planDef.id}) حتى ${expiresAt}`);
    return sub;
  }

  verifySubscription(tenantId, referenceDate = todayISO()) {
    const sub = this.subscriptions.get(tenantId);
    if (!sub) return { valid: false, status: 'none', reason: 'لا يوجد اشتراك مفعّل لهذا المشروع', dataPreserved: true, exportAllowed: true };
    const planConfig = this.getPlan(sub.plan);
    const daysRemaining = daysBetweenISO(referenceDate, sub.expiresAt);
    const expiryNotice = daysRemaining < 0
      ? { level: 'expired', daysRemaining: 0, message: 'انتهى اشتراكك — جميع بياناتك محفوظة ويمكنك تصديرها بالكامل في أي وقت.' }
      : daysRemaining <= 7
        ? { level: 'expiring_soon', daysRemaining, message: `ينتهي اشتراكك خلال ${daysRemaining} يوم (${sub.expiresAt}) — يرجى التجديد لتجنب التوقف.` }
        : null;

    if (sub.status === 'paused') {
      return { valid: false, status: 'paused', reason: 'الاشتراك موقوف مؤقتاً من قبل الإدارة', subscription: sub, planConfig, daysRemaining, expiryNotice, dataPreserved: true, exportAllowed: true };
    }
    if (sub.status === 'cancelled' && (!sub.cancelAtPeriodEnd || daysRemaining < 0)) {
      return { valid: false, status: 'cancelled', reason: 'تم إلغاء الاشتراك', subscription: sub, planConfig, daysRemaining, expiryNotice, dataPreserved: true, exportAllowed: true };
    }
    if (String(sub.expiresAt).slice(0, 10) < String(referenceDate).slice(0, 10)) {
      sub.status = 'expired';
      return { valid: false, status: 'expired', reason: 'انتهت صلاحية الاشتراك، يرجى التجديد (بياناتك محفوظة والتصدير متاح)', subscription: sub, planConfig, daysRemaining: 0, expiryNotice, dataPreserved: true, exportAllowed: true };
    }
    return {
      valid: true,
      status: 'active',
      subscription: sub,
      planConfig,
      daysRemaining,
      expiryNotice,
      dataPreserved: true,
      exportAllowed: true,
    };
  }

  /**
   * فرض حدود الباقة على الـ API (يُرجع 403 PLAN_LIMIT_EXCEEDED عند التجاوز)
   */
  assertPlanLimit(tenantId, resourceKey, currentCount, { increment = 1 } = {}) {
    const check = this.verifySubscription(tenantId);
    const planConfig = check.planConfig || this.getPlan('trial');
    const rawLimit = planConfig?.limits?.[resourceKey];
    // الدلالة الصريحة: null/undefined = غير محدود، 0 = محظور تماماً (صفر مسموح)، >0 = سقف صارم
    if (rawLimit === null || rawLimit === undefined) return { allowed: true, limit: null };
    const limit = Number(rawLimit);
    if (!Number.isFinite(limit)) return { allowed: true, limit: null };
    const nextVal = Number(currentCount || 0) + Number(increment || 0);
    if (limit === 0 || nextVal > limit) {
      const err = new Error(
        limit === 0
          ? `الميزة أو المورد (${resourceKey}) غير متاح في باقتك الحالية (${planConfig.name}) — الحد المسموح: 0`
          : `تجاوزت حد الباقة (${planConfig.name}) لعنصر ${resourceKey}: الحد الأقصى ${limit}`
      );
      err.statusCode = 403;
      err.code = 'PLAN_LIMIT_EXCEEDED';
      err.resource = resourceKey;
      err.limit = limit;
      err.current = Number(currentCount || 0);
      throw err;
    }
    return { allowed: true, limit, current: Number(currentCount || 0), remaining: Math.max(0, limit - nextVal) };
  }

  assertFeatureEnabled(tenantId, featureKey) {
    const check = this.verifySubscription(tenantId);
    const planConfig = check.planConfig || this.getPlan('trial');
    const enabled = planConfig?.limits?.[featureKey];
    if (enabled === false) {
      const err = new Error(`ميزة (${featureKey}) غير مفعّلة في باقتك الحالية (${planConfig.name})`);
      err.statusCode = 403;
      err.code = 'PLAN_FEATURE_DISABLED';
      err.feature = featureKey;
      throw err;
    }
    return { enabled: true, feature: featureKey };
  }

  /**
   * 4. تجديد الاشتراك مع منع تكرار الدفع (Idempotency Key)
   */
  renewSubscription(adminToken, tenantId, { days = 30, paymentMethod = 'موبي كاش', amount = null, idempotencyKey = '', skipAuthCheck = false } = {}) {
    if (!skipAuthCheck) this.auth.assertAdminAccess(adminToken);
    if (!Number.isFinite(Number(days)) || Number(days) <= 0) {
      throw new Error('عدد أيام التجديد يجب أن يكون أكبر من صفر');
    }
    const sub = this.subscriptions.get(tenantId);
    if (!sub) throw new Error('الاشتراك غير موجود');

    const cleanIdem = String(idempotencyKey || '').trim();
    if (cleanIdem) {
      const existingPay = this.payments.find((p) => p.tenantId === tenantId && p.idempotencyKey === cleanIdem);
      if (existingPay) {
        return { ...sub, duplicateRenewalPrevented: true };
      }
    }

    const baseDate = sub.expiresAt > todayISO() ? sub.expiresAt : todayISO();
    sub.expiresAt = addDaysISO(baseDate, days);
    sub.status = 'active';
    sub.cancelAtPeriodEnd = false;
    sub.paymentMethod = paymentMethod;

    const planDef = this.getPlan(sub.plan);
    const defaultPrice = planDef.configuredPriceLYD != null ? planDef.configuredPriceLYD : (planDef.price || 0);
    const paidAmt = roundLYD(amount != null ? amount : defaultPrice, 3);
    if (paidAmt > 0 || cleanIdem) {
      this.payments.unshift({
        id: generateUUID(),
        subscriptionId: sub.id,
        tenantId,
        amount: paidAmt,
        paymentMethod,
        status: 'verified',
        idempotencyKey: cleanIdem || null,
        date: todayISO(),
        note: `تجديد +${days} يوم`,
      });
    }

    this._logAdmin('admin', 'SUBSCRIPTION_RENEWED', sub.id, `تجديد +${days} يوم حتى ${sub.expiresAt} (${paidAmt.toFixed(3)} د.ل)`);
    return sub;
  }

  /**
   * إلغاء الاشتراك من طرف صاحب المشروع (يوقف التجديد وفق السياسة دون حذف البيانات)
   */
  requestCancellation(tenantId, { cancelAtPeriodEnd = true, reason = '' } = {}) {
    const sub = this.subscriptions.get(tenantId);
    if (!sub) throw new Error('الاشتراك غير موجود');
    sub.autoRenew = false;
    sub.cancelAtPeriodEnd = Boolean(cancelAtPeriodEnd);
    sub.cancelledAt = new Date().toISOString();
    sub.cancellationReason = String(reason || '').trim().slice(0, 200);
    if (!sub.cancelAtPeriodEnd) {
      sub.status = 'cancelled';
    }
    this._logAdmin('tenant', 'SUBSCRIPTION_CANCEL_REQUESTED', sub.id, `إلغاء التجديد (${sub.cancelAtPeriodEnd ? 'عند نهاية الفترة' : 'فوري'})`);
    return {
      subscription: sub,
      policy: sub.cancelAtPeriodEnd
        ? `تم إيقاف التجديد — يستمر وصولك حتى ${sub.expiresAt} وتبقى بياناتك محفوظة وقابلة للتصدير دائماً.`
        : 'تم إلغاء الاشتراك فوراً مع حفظ كامل بياناتك وإتاحة تصديرها بالكامل.',
      dataPreserved: true,
      exportAllowed: true,
    };
  }

  /**
   * 10. تقديم طلب تحقق من دفع يدوي (المرحلة الأولى — لا يمنح اشتراكاً قبل موافقة الإدارة)
   */
  submitManualPaymentRequest(tenantId, { plan = 'basic', days = 30, amountLYD = 0, paymentMethod = 'موبي كاش', referenceNo = '', note = '', idempotencyKey = '' } = {}) {
    const planDef = this.getPlan(plan);
    const amt = roundLYD(clampNonNegative(amountLYD), 3);
    if (amt <= 0) throw new Error('مبلغ الدفع يجب أن يكون أكبر من صفر');
    const cleanIdem = String(idempotencyKey || '').trim();
    if (cleanIdem) {
      const existing = this.manualPaymentRequests.find((r) => r.tenantId === tenantId && r.idempotencyKey === cleanIdem);
      if (existing) return { request: existing, duplicated: true };
    }
    const reqObj = {
      id: generateUUID(),
      tenantId,
      plan: planDef.id,
      days: Math.max(1, Math.min(365, Math.floor(Number(days) || planDef.defaultDays))),
      amountLYD: amt,
      paymentMethod: String(paymentMethod || 'موبي كاش').trim().slice(0, 60),
      referenceNo: String(referenceNo || '').trim().slice(0, 80),
      note: String(note || '').trim().slice(0, 200),
      status: 'pending_verification',
      idempotencyKey: cleanIdem || null,
      adminNote: '',
      verifiedAt: null,
      createdAt: new Date().toISOString(),
    };
    this.manualPaymentRequests.unshift(reqObj);
    this._logAdmin('tenant', 'MANUAL_PAYMENT_SUBMITTED', reqObj.id, `طلب تحقق دفع يدوي ${amt.toFixed(3)} د.ل (${reqObj.paymentMethod})`);
    return { request: reqObj, duplicated: false };
  }

  /**
   * التحقق الإداري من طلب الدفع اليدوي (approve يمنح الاشتراك، reject/fail لا يمنح اشتراكاً أبداً)
   */
  verifyManualPaymentRequest(adminToken, requestId, { decision = 'approve', adminNote = '', skipAuthCheck = false } = {}) {
    if (!skipAuthCheck) this.auth.assertAdminAccess(adminToken);
    const reqObj = this.manualPaymentRequests.find((r) => r.id === requestId);
    if (!reqObj) throw new Error('طلب الدفع غير موجود');
    if (reqObj.status !== 'pending_verification') {
      throw new Error(`لا يمكن تعديل طلب دفع بحالة (${reqObj.status})`);
    }
    reqObj.adminNote = String(adminNote || '').trim().slice(0, 200);
    reqObj.verifiedAt = new Date().toISOString();

    if (decision === 'reject' || decision === 'fail') {
      reqObj.status = decision === 'fail' ? 'failed' : 'rejected';
      this._logAdmin('admin', 'MANUAL_PAYMENT_REJECTED', reqObj.id, `حالة الدفع: ${reqObj.status} — لم يُمنح اشتراك مدفوع`);
      return { request: reqObj, subscriptionGranted: false, subscription: this.subscriptions.get(reqObj.tenantId) || null };
    }

    if (decision !== 'approve') throw new Error('قرار غير صالح (approve | reject | fail)');
    reqObj.status = 'verified';

    let sub = this.subscriptions.get(reqObj.tenantId);
    if (!sub) {
      sub = this.createSubscription({
        adminToken,
        tenantId: reqObj.tenantId,
        projectName: 'مشروعي',
        plan: reqObj.plan,
        days: reqObj.days,
        paymentMethod: reqObj.paymentMethod,
        skipAuthCheck: true,
      });
    } else {
      sub.plan = reqObj.plan;
      sub.isTrial = reqObj.plan === 'trial';
      sub = this.renewSubscription(adminToken, reqObj.tenantId, {
        days: reqObj.days,
        paymentMethod: reqObj.paymentMethod,
        amount: reqObj.amountLYD,
        idempotencyKey: `mpr:${reqObj.id}`,
        skipAuthCheck: true,
      });
    }
    this._logAdmin('admin', 'MANUAL_PAYMENT_VERIFIED', reqObj.id, `اعتماد دفع يدوي ${reqObj.amountLYD.toFixed(3)} د.ل وتفعيل باقة ${reqObj.plan}`);
    return { request: reqObj, subscriptionGranted: true, subscription: sub };
  }

  /**
   * 9. عرض سجل مدفوعات المستأجر المعزول
   */
  upsertTenantUsageMetric(tenantId, metric = {}) {
    if (!tenantId) return null;
    const monthKey = String(metric.monthKey || todayISO().slice(0, 7)).trim();
    const existing = this.tenantUsageMetrics.find((u) => u.tenantId === tenantId && u.monthKey === monthKey);
    const updated = {
      id: existing?.id || (metric.id && String(metric.id)) || generateUUID(),
      tenantId,
      monthKey,
      storageBytes: Math.max(0, Math.floor(Number(metric.storageBytes) || 0)),
      operationsCount: Math.max(0, Math.floor(Number(metric.operationsCount) || 0)),
      aiTokens: Math.max(0, Math.floor(Number(metric.aiTokens) || 0)),
      aiCostUSD: roundLYD(clampNonNegative(metric.aiCostUSD), 6),
      supportMinutes: Math.max(0, Math.floor(Number(metric.supportMinutes) || 0)),
      estimatedCostLYD: roundLYD(clampNonNegative(metric.estimatedCostLYD), 3),
      updatedAt: new Date().toISOString(),
    };
    if (existing) {
      Object.assign(existing, updated);
    } else {
      this.tenantUsageMetrics.unshift(updated);
    }
    return updated;
  }

  getTenantPayments(tenantId) {
    return {
      tenantId,
      verifiedPayments: this.payments.filter((p) => p.tenantId === tenantId),
      manualPaymentRequests: this.manualPaymentRequests.filter((r) => r.tenantId === tenantId),
    };
  }

  /**
   * 12 & 13 & 14. قياس تكلفة تشغيل المستأجرين ومراقبة AI والتخزين والدعم ومؤشرات الاحتفاظ
   */
  computeSaaSMetrics(tenantSnapshots = [], referenceDate = todayISO()) {
    const allSubs = [...this.subscriptions.values()];
    const total = allSubs.length;
    const paidActive = allSubs.filter((s) => this.verifySubscription(s.tenantId, referenceDate).status === 'active' && s.plan !== 'trial').length;
    const trialTotal = allSubs.filter((s) => s.isTrial || s.plan === 'trial').length;
    const convertedFromTrial = allSubs.filter((s) => s.plan !== 'trial' && this.payments.some((p) => p.tenantId === s.tenantId)).length;
    const churned = allSubs.filter((s) => {
      const st = this.verifySubscription(s.tenantId, referenceDate).status;
      return st === 'expired' || st === 'cancelled';
    }).length;

    const trialToPaidRatePct = total > 0 ? pctLYD(convertedFromTrial, Math.max(1, trialTotal + convertedFromTrial), 2) : 0;
    const retentionRatePct = total > 0 ? pctLYD(total - churned, total, 2) : 0;
    const churnRatePct = total > 0 ? pctLYD(churned, total, 2) : 0;

    const tenantCosts = tenantSnapshots.map(({ tenantId, projectName, state }) => {
      const jsonBytes = Buffer.byteLength(JSON.stringify(state || {}), 'utf8');
      const storageMB = roundLYD(jsonBytes / (1024 * 1024), 4);
      const aiUsage = state?.aiUsage || {};
      const aiTokensMonth = Number(aiUsage.tokensMonth) || 0;
      const aiCostUSD = roundLYD(Number(aiUsage.estimatedCostMonthUSD) || 0, 6);
      const aiCostLYD = mulLYD(aiCostUSD, this.costModel.lydPerUSD);
      const storageCostLYD = mulLYD(storageMB, this.costModel.lydPerStorageMB);
      const supportMinutes = this.supportLogs
        .filter((l) => l.tenantId === tenantId)
        .reduce((acc, l) => acc + (Number(l.minutes) || 0), 0);
      const supportCostLYD = mulLYD(supportMinutes, this.costModel.lydPerSupportMinute);
      const estimatedMonthlyCostLYD = sumLYD([aiCostLYD, storageCostLYD, supportCostLYD]);
      const operationsCount = (state?.bookings?.length || 0) + (state?.invoices?.length || 0) + (state?.inventoryMovements?.length || 0);
      const monthKey = String(referenceDate || todayISO()).slice(0, 7);
      const metricEntry = {
        tenantId,
        projectName: projectName || state?.storeName || tenantId,
        plan: this.subscriptions.get(tenantId)?.plan || 'none',
        monthKey,
        storageBytes: jsonBytes,
        storageMB,
        operationsCount,
        aiTokensMonth,
        aiCostUSD,
        aiCostLYD,
        storageCostLYD,
        supportMinutes,
        supportCostLYD,
        estimatedMonthlyCostLYD,
      };
      this.upsertTenantUsageMetric(tenantId, {
        monthKey,
        storageBytes: jsonBytes,
        operationsCount,
        aiTokens: aiTokensMonth,
        aiCostUSD,
        supportMinutes,
        estimatedCostLYD: estimatedMonthlyCostLYD,
      });
      return metricEntry;
    });

    return {
      asOfDate: referenceDate,
      costModel: this.costModel,
      retention: {
        totalTenants: total,
        paidActiveCount: paidActive,
        churnedCount: churned,
        trialToPaidRatePct,
        retentionRatePct,
        churnRatePct,
        pendingManualPaymentsCount: this.manualPaymentRequests.filter((r) => r.status === 'pending_verification').length,
      },
      totalEstimatedMonthlyCostLYD: sumLYD(tenantCosts.map((t) => t.estimatedMonthlyCostLYD)),
      tenantCosts,
    };
  }

  setSubscriptionStatus(adminToken, tenantId, status, { skipAuthCheck = false } = {}) {
    if (!skipAuthCheck) this.auth.assertAdminAccess(adminToken);
    const sub = this.subscriptions.get(tenantId);
    if (!sub) throw new Error('الاشتراك غير موجود');
    if (!['active', 'paused', 'cancelled'].includes(status)) throw new Error('حالة غير صالحة');
    sub.status = status;
    this._logAdmin('admin', 'SUBSCRIPTION_STATUS_CHANGED', sub.id, `تغيير الحالة إلى ${status}`);
    return sub;
  }

  changePlan(adminToken, tenantId, plan, { skipAuthCheck = false } = {}) {
    if (!skipAuthCheck) this.auth.assertAdminAccess(adminToken);
    const sub = this.subscriptions.get(tenantId);
    if (!sub) throw new Error('الاشتراك غير موجود');
    if (!this.planCatalog[plan]) throw new Error('الباقة المطلوبة غير صالحة');
    const oldPlan = sub.plan;
    const pDef = this.planCatalog[plan];
    sub.plan = pDef.id;
    sub.isTrial = pDef.id === 'trial';
    sub.price = roundLYD(pDef.configuredPriceLYD != null ? pDef.configuredPriceLYD : (pDef.price || 0), 3);
    this._logAdmin('admin', 'PLAN_CHANGED', sub.id, `تغيير الباقة من ${oldPlan} إلى ${sub.plan}`);
    return sub;
  }

  generateVouchers(adminToken, { plan = 'full', days = 30, count = 1, price = null, note = '', skipAuthCheck = false } = {}) {
    if (!skipAuthCheck) this.auth.assertAdminAccess(adminToken);
    const planDef = this.getPlan(plan);
    const qty = Math.max(1, Math.min(50, Math.floor(Number(count) || 1)));
    const durationDays = Math.max(1, Math.min(3650, Math.floor(Number(days) || planDef.defaultDays)));
    const defaultPrice = planDef.configuredPriceLYD != null ? planDef.configuredPriceLYD : (planDef.price || 0);
    const voucherPrice = roundLYD(price != null && Number.isFinite(Number(price)) ? Number(price) : defaultPrice, 3);
    const created = [];
    const now = new Date().toISOString();
    for (let i = 0; i < qty; i++) {
      const v = {
        id: generateUUID(),
        code: generateUniqueActivationCode(this.codesIndex),
        plan: planDef.id,
        days: durationDays,
        price: voucherPrice,
        note: String(note || '').trim().slice(0, 140),
        status: 'unused',
        createdAt: now,
        usedAt: null,
        usedByTenantId: null,
      };
      this.vouchers.unshift(v);
      created.push(v);
    }
    this._logAdmin('admin', 'VOUCHERS_GENERATED', created[0].id, `توليد ${qty} كود تفعيل (${planDef.id} / ${durationDays} يوم)`);
    return created;
  }

  revokeVoucher(adminToken, code, { skipAuthCheck = false } = {}) {
    if (!skipAuthCheck) this.auth.assertAdminAccess(adminToken);
    const norm = String(code || '').trim().toUpperCase();
    const v = this.vouchers.find((x) => x.code === norm);
    if (!v) throw new Error('كود التفعيل غير موجود');
    if (v.status !== 'unused') throw new Error('لا يمكن إلغاء كود مستخدم أو ملغى مسبقاً');
    v.status = 'revoked';
    v.revokedAt = new Date().toISOString();
    this._logAdmin('admin', 'VOUCHER_REVOKED', v.id, `إلغاء كود التفعيل ${v.code}`);
    return v;
  }

  redeemVoucher(tenantId, code, { projectName = '' } = {}) {
    const norm = String(code || '').trim().toUpperCase();
    const v = this.vouchers.find((x) => x.code === norm);
    if (!v) throw new Error('كود التفعيل غير صحيح');
    if (v.status === 'used') throw new Error('كود التفعيل مستخدم مسبقاً');
    if (v.status === 'revoked') throw new Error('كود التفعيل ملغى من قبل الإدارة');

    let sub = this.subscriptions.get(tenantId);
    const today = todayISO();
    const pDef = this.getPlan(v.plan);
    if (!sub) {
      sub = this.createSubscription({
        tenantId,
        projectName: projectName || 'مشروعي',
        plan: v.plan,
        days: v.days,
        paymentMethod: 'كود تفعيل',
        isSelfTrial: true,
      });
    } else {
      const baseDate = sub.expiresAt && sub.expiresAt > today ? sub.expiresAt : today;
      sub.plan = v.plan;
      sub.isTrial = v.plan === 'trial';
      sub.price = roundLYD(pDef.configuredPriceLYD != null ? pDef.configuredPriceLYD : (pDef.price ?? v.price), 3);
      sub.expiresAt = addDaysISO(baseDate, v.days);
      sub.status = 'active';
      sub.cancelAtPeriodEnd = false;
      sub.paymentMethod = 'كود تفعيل';
    }

    v.status = 'used';
    v.usedAt = new Date().toISOString();
    v.usedByTenantId = tenantId;

    if (v.price > 0) {
      this.payments.unshift({
        id: generateUUID(),
        subscriptionId: sub.id,
        tenantId,
        amount: roundLYD(v.price, 3),
        paymentMethod: 'كود تفعيل',
        status: 'verified',
        idempotencyKey: `voucher:${v.code}`,
        date: today,
        note: `تفعيل بالكود ${v.code} (+${v.days} يوم)`,
      });
    }
    this._logAdmin('tenant', 'VOUCHER_REDEEMED', sub.id, `استخدام الكود ${v.code} للمشروع ${tenantId}`);
    return { subscription: sub, voucher: v };
  }

  createAnnouncement(adminToken, { title, body, tone = 'info', active = true, skipAuthCheck = false } = {}) {
    if (!skipAuthCheck) this.auth.assertAdminAccess(adminToken);
    const cleanTitle = String(title || '').trim().slice(0, 120);
    const cleanBody = String(body || '').trim().slice(0, 400);
    if (!cleanTitle) throw new Error('عنوان الإعلان مطلوب');
    const ann = {
      id: generateUUID(),
      title: cleanTitle,
      body: cleanBody,
      tone: ['info', 'success', 'warning'].includes(tone) ? tone : 'info',
      active: Boolean(active),
      createdAt: new Date().toISOString(),
    };
    this.announcements.unshift(ann);
    this._logAdmin('admin', 'ANNOUNCEMENT_CREATED', ann.id, cleanTitle);
    return ann;
  }

  toggleAnnouncement(adminToken, id, active, { skipAuthCheck = false } = {}) {
    if (!skipAuthCheck) this.auth.assertAdminAccess(adminToken);
    const ann = this.announcements.find((a) => a.id === id);
    if (!ann) throw new Error('الإعلان غير موجود');
    ann.active = Boolean(active);
    this._logAdmin('admin', 'ANNOUNCEMENT_TOGGLED', ann.id, `${ann.title} -> ${ann.active ? 'active' : 'inactive'}`);
    return ann;
  }

  getActiveAnnouncements() {
    return this.announcements.filter((a) => a.active);
  }

  getAdminDashboard(adminToken, referenceDate = todayISO(), { skipAuthCheck = false } = {}) {
    if (!skipAuthCheck) this.auth.assertAdminAccess(adminToken);
    const soonLimit = addDaysISO(referenceDate, 7);
    let active = 0;
    let expired = 0;
    let paused = 0;
    let trialCount = 0;
    let paidActiveCount = 0;
    let mrr = 0;
    const expiringSoon = [];

    const all = [...this.subscriptions.values()].map((s) => {
      const check = this.verifySubscription(s.tenantId, referenceDate);
      const enriched = { ...s, effectiveStatus: check.status, daysRemaining: check.daysRemaining };
      if (check.status === 'active') {
        active++;
        if (s.plan === 'trial') trialCount++;
        else {
          paidActiveCount++;
          const pDef = this.getPlan(s.plan);
          mrr = roundLYD(mrr + (pDef.configuredPriceLYD != null ? pDef.configuredPriceLYD : (pDef.price ?? s.price ?? 0)), 3);
        }
        if (String(s.expiresAt).slice(0, 10) <= soonLimit) {
          expiringSoon.push(enriched);
        }
      } else if (check.status === 'expired') expired++;
      else if (check.status === 'paused') paused++;
      return enriched;
    });

    const verifiedRevenue = sumLYD(this.payments.filter((p) => p.status !== 'failed' && p.status !== 'rejected').map((p) => p.amount));
    const unusedVouchers = this.vouchers.filter((v) => v.status === 'unused').length;
    const usedVouchers = this.vouchers.filter((v) => v.status === 'used').length;

    return {
      activeCount: active,
      inactiveCount: all.length - active,
      totalSubscribers: all.length,
      totalProjects: all.length,
      expiredCount: expired,
      pausedCount: paused,
      trialCount,
      paidActiveCount,
      mrr,
      expiringSoonCount: expiringSoon.length,
      expiringSoon,
      verifiedRevenue,
      totalRevenue: verifiedRevenue,
      unusedVouchers,
      usedVouchers,
      plans: this.planCatalog,
      manualPaymentRequests: this.manualPaymentRequests,
      subscriptions: all,
      payments: this.payments,
      vouchers: this.vouchers,
      announcements: this.announcements,
      adminAudit: this.adminAudit,
      auditLogs: this.adminAudit,
    };
  }

  _logAdmin(actor, action, targetId, details) {
    this.adminAudit.unshift({
      id: generateUUID(),
      actor,
      action,
      targetId,
      details,
      createdAt: new Date().toISOString(),
    });
  }
}
