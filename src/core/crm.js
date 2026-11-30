/**
 * محرك CRM المتقدم، الولاء والمكافآت، الاحتفاظ بالعملاء والنمو التجاري للسوق الليبي (STEP 56 — PHASE CRM)
 * - تحقق صارم لأرقام الهواتف الليبية لمنع خلط الأرقام المتشابهة أو غير الصالحة
 * - معالجة المرتجعات الكاملة والجزئية واستبعاد الطلبات الملغاة
 * - فصل صارم بين الإيرادات (Revenue) وهامش المساهمة (Contribution Margin)
 * - إدارة العملاء المحتملين (Leads Pipeline) وموافقات التواصل وإلغاء الاشتراك
 * - قوالب رسائل عربية واضحة للسوق الليبي مع التصريح بعدم وجود تكامل واتساب آلي
 */

import { roundLYD, addLYD, subLYD, sumLYD, divLYD, pctLYD, clampNonNegative, generateUUID, daysBetweenISO, todayISO } from './money.js';

export const LIBYAN_CITIES = [
  'طرابلس', 'تاجوراء', 'جنزور', 'بنغازي', 'مصراتة', 'الزاوية', 'سبها',
  'زليتن', 'الخمس', 'البيضاء', 'درنة', 'سرت', 'طبرق', 'غريان',
  'أجدابيا', 'صبراتة', 'مسلاتة', 'ترهونة', 'المرج', 'شحات', 'بني وليد', 'نالوت', 'زوارة',
];

export const LEAD_STAGES = ['new_lead', 'contacted', 'quoted', 'won', 'lost'];

export function normalizeLibyanPhone(phone) {
  let d = String(phone || '').replace(/\D/g, '');
  if (!d) return '';
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('0')) d = '218' + d.slice(1);
  else if (d.length === 9 && d.startsWith('9')) d = '218' + d;
  return d;
}

/**
 * التحقق الصارم من صحة رقم الهاتف الليبي (نقال 2189[1-5]XXXXXXX أو أرضي 2182[1-9]XXXXXX/X)
 */
export function validateLibyanPhone(phone) {
  const raw = String(phone || '').trim();
  if (!raw) return { valid: false, normalized: '', raw, reason: 'empty' };
  const normalized = normalizeLibyanPhone(raw);
  const isLibyanMobile = /^2189[1-5]\d{7}$/.test(normalized);
  const isLibyanLandline = /^2182[1-9]\d{6,7}$/.test(normalized);
  const valid = isLibyanMobile || isLibyanLandline;
  return {
    valid,
    normalized: valid ? normalized : '',
    raw,
    type: isLibyanMobile ? 'mobile' : isLibyanLandline ? 'landline' : 'invalid',
    reason: valid ? null : 'invalid_libyan_phone_format',
  };
}

export function normalizeLibyanCity(addressOrCity) {
  const text = String(addressOrCity || '').trim();
  if (!text) return 'غير محدد';
  for (const city of LIBYAN_CITIES) {
    if (text.includes(city)) return city;
  }
  return 'أخرى';
}

export function buildCustomerDirectory(state, refDate = todayISO()) {
  const map = new Map();
  const crmData = state.crm || { notes: {}, done: {}, loyaltyPoints: {}, optIn: {}, consentLog: {}, leads: [] };

  // منع خلط الأرقام المتشابهة أو غير الصالحة: لا يُستخدم الهاتف كمفتاح دمج إلا إذا كان رقماً ليبياً صالحاً
  const keyOf = (name, phone) => {
    const check = validateLibyanPhone(phone);
    if (check.valid) return check.normalized;
    const rawDigits = String(phone || '').replace(/\D/g, '');
    const cleanN = String(name || '').trim().toLowerCase();
    return rawDigits ? `u:${cleanN}:${rawDigits}` : `n:${cleanN}`;
  };

  // تجميع المرتجعات حسب الفاتورة والطلبية لطرحها من قيمة العميل التاريخية
  const returnsByInvoice = new Map();
  const returnsByOrder = new Map();
  for (const r of state.returns || []) {
    const amt = roundLYD(clampNonNegative(r.amount), 3);
    const cogsRev = roundLYD(clampNonNegative(r.cogsReversed), 3);
    if (r.invoiceId) {
      const prev = returnsByInvoice.get(r.invoiceId) || { amount: 0, cogsReversed: 0 };
      returnsByInvoice.set(r.invoiceId, { amount: addLYD(prev.amount, amt), cogsReversed: addLYD(prev.cogsReversed, cogsRev) });
    } else if (r.orderId) {
      const prev = returnsByOrder.get(r.orderId) || { amount: 0, cogsReversed: 0 };
      returnsByOrder.set(r.orderId, { amount: addLYD(prev.amount, amt), cogsReversed: addLYD(prev.cogsReversed, cogsRev) });
    }
  }

  const ingest = ({ name, phone, amount, returnedAmount = 0, cogs = 0, cogsReversed = 0, date, item, status, address = '', city = '' }) => {
    const cleanName = String(name || '').trim();
    if (!cleanName) return;
    const phoneInfo = validateLibyanPhone(phone);
    const k = keyOf(cleanName, phone);
    const c = map.get(k) || {
      key: k,
      name: cleanName,
      phone: String(phone || '').trim(),
      phoneValid: phoneInfo.valid,
      normalizedPhone: phoneInfo.normalized,
      city: normalizeLibyanCity(city || address),
      ordersCount: 0,
      grossRevenueLYD: 0,
      returnsLYD: 0,
      totalSpent: 0, // صافي الإنفاق بعد طرح المرتجعات (netLTV)
      estimatedCogsLYD: 0,
      firstOrderDate: null,
      lastOrderDate: null,
      lastStatus: null,
      cancelsCount: 0,
      returnsCount: 0,
      itemsHistory: [],
    };
    if (phone && !c.phone) {
      c.phone = String(phone).trim();
      c.phoneValid = phoneInfo.valid;
      c.normalizedPhone = phoneInfo.normalized;
    }
    if ((city || address) && c.city === 'غير محدد') {
      c.city = normalizeLibyanCity(city || address);
    }

    if (status === 'cancelled') {
      c.cancelsCount += 1;
      map.set(k, c);
      return;
    }
    if (status === 'returned' || status === 'refunded') {
      c.returnsCount += 1;
      c.returnsLYD = addLYD(c.returnsLYD, clampNonNegative(returnedAmount || amount));
      map.set(k, c);
      return;
    }

    const gross = roundLYD(clampNonNegative(amount), 3);
    const retAmt = roundLYD(Math.min(gross, clampNonNegative(returnedAmount)), 3);
    const netAmt = roundLYD(Math.max(0, subLYD(gross, retAmt)), 3);
    const netCogs = roundLYD(Math.max(0, subLYD(clampNonNegative(cogs), clampNonNegative(cogsReversed))), 3);

    c.ordersCount += 1;
    c.grossRevenueLYD = addLYD(c.grossRevenueLYD, gross);
    if (retAmt > 0) {
      c.returnsCount += 1;
      c.returnsLYD = addLYD(c.returnsLYD, retAmt);
    }
    c.totalSpent = addLYD(c.totalSpent, netAmt);
    c.estimatedCogsLYD = addLYD(c.estimatedCogsLYD, netCogs);
    c.itemsHistory.push({ item: String(item || ''), amount: netAmt, date: String(date || '') });
    if (!c.lastOrderDate || String(date) > String(c.lastOrderDate)) {
      c.lastOrderDate = date;
      c.lastStatus = status || 'delivered';
    }
    if (!c.firstOrderDate || String(date) < String(c.firstOrderDate)) {
      c.firstOrderDate = date;
    }
    map.set(k, c);
  };

  // تجنب العد المزدوج: الطلبيات غير المسلمة من bookings + المسلمة من invoices
  const orderAddressMap = new Map((state.bookings || []).map((b) => [b.id, b.address || '']));
  for (const b of state.bookings || []) {
    if (b.status !== 'delivered') {
      const ordRet = returnsByOrder.get(b.id) || { amount: 0, cogsReversed: 0 };
      ingest({
        name: b.customer,
        phone: b.phone,
        amount: b.total,
        returnedAmount: b.status === 'returned' ? b.total : ordRet.amount,
        cogs: b.cogs || 0,
        cogsReversed: ordRet.cogsReversed,
        date: b.date,
        item: b.items,
        status: b.status,
        address: b.address || '',
      });
    }
  }
  for (const inv of state.invoices || []) {
    if (inv.status === 'void') continue;
    const invRetRec = returnsByInvoice.get(inv.id) || { amount: 0, cogsReversed: 0 };
    const retAmt = Math.max(roundLYD(clampNonNegative(inv.returnedAmount), 3), invRetRec.amount);
    ingest({
      name: inv.customer,
      phone: inv.phone,
      amount: inv.subtotal ?? inv.amount,
      returnedAmount: inv.status === 'refunded' ? (inv.subtotal ?? inv.amount) : retAmt,
      cogs: inv.cogs || 0,
      cogsReversed: invRetRec.cogsReversed,
      date: inv.date,
      item: inv.item,
      status: inv.status === 'refunded' ? 'refunded' : 'delivered',
      address: inv.orderId ? (orderAddressMap.get(inv.orderId) || '') : '',
    });
  }

  return [...map.values()]
    .map((c) => {
      const daysInactive = daysBetweenISO(c.lastOrderDate, refDate);
      const avgOrderValue = c.ordersCount > 0 ? divLYD(c.totalSpent, c.ordersCount) : 0;
      const contributionMarginLYD = subLYD(c.totalSpent, c.estimatedCogsLYD);
      const contributionMarginPct = c.totalSpent > 0 ? pctLYD(contributionMarginLYD, c.totalSpent, 2) : 0;
      const basePoints = Math.floor(Math.max(0, c.totalSpent) / 10);
      const bonusPoints = Number((crmData.loyaltyPoints || {})[c.key] || 0);
      const loyaltyPoints = basePoints + bonusPoints;

      let segment = 'new';
      if (c.ordersCount === 0) segment = 'lead';
      else if (daysInactive > 30 && c.lastStatus === 'delivered') segment = 'inactive';
      else if (c.ordersCount >= 4 || c.totalSpent >= 300) segment = 'vip';
      else if (c.ordersCount >= 2) segment = 'repeat';

      const churnStage = c.ordersCount === 0
        ? 'lead'
        : daysInactive > 60
          ? 'churned'
          : daysInactive > 30
            ? 'at_risk'
            : 'active';

      const consentRec = (crmData.consentLog || {})[c.key] || null;
      const marketingOptIn = Boolean((crmData.optIn || {})[c.key]);

      return {
        ...c,
        netLTV: roundLYD(c.totalSpent, 3),
        contributionMarginLYD: roundLYD(contributionMarginLYD, 3),
        contributionMarginPct,
        daysInactive,
        avgOrderValue,
        loyaltyPoints,
        segment,
        churnStage,
        isAtRisk: churnStage === 'at_risk',
        isChurned: churnStage === 'churned',
        notes: (crmData.notes || {})[c.key] || {},
        marketingOptIn,
        preferredChannel: consentRec?.channel || 'whatsapp_manual',
        consentUpdatedAt: consentRec?.updatedAt || null,
      };
    })
    .sort((a, b) => b.totalSpent - a.totalSpent);
}

/**
 * 5. تسجيل وتحديث العملاء المحتملين ومتابعة مراحل البيع (Leads Pipeline)
 */
export function upsertLead(state, { id = null, name, phone = '', city = '', source = 'مباشر', stage = 'new_lead', estimatedValueLYD = 0, nextFollowUpDate = '', notes = '' } = {}) {
  const cleanName = String(name || '').trim().slice(0, 120);
  if (!cleanName) throw new Error('اسم العميل المحتمل مطلوب');
  const validStage = LEAD_STAGES.includes(stage) ? stage : 'new_lead';
  const phoneCheck = validateLibyanPhone(phone);

  state.crm = state.crm || { notes: {}, done: {}, loyaltyPoints: {}, optIn: {}, consentLog: {}, leads: [] };
  state.crm.leads = Array.isArray(state.crm.leads) ? state.crm.leads : [];

  const now = new Date().toISOString();
  if (id) {
    const idx = state.crm.leads.findIndex((l) => l.id === id);
    if (idx !== -1) {
      state.crm.leads[idx] = {
        ...state.crm.leads[idx],
        name: cleanName,
        phone: String(phone || '').trim().slice(0, 40),
        phoneValid: phoneCheck.valid,
        normalizedPhone: phoneCheck.normalized,
        city: normalizeLibyanCity(city || state.crm.leads[idx].city),
        source: String(source || state.crm.leads[idx].source || 'مباشر').trim().slice(0, 60),
        stage: validStage,
        estimatedValueLYD: roundLYD(clampNonNegative(estimatedValueLYD), 3),
        nextFollowUpDate: String(nextFollowUpDate || '').slice(0, 10),
        notes: String(notes || '').trim().slice(0, 300),
        updatedAt: now,
      };
      return state.crm.leads[idx];
    }
  }

  const lead = {
    id: generateUUID(),
    name: cleanName,
    phone: String(phone || '').trim().slice(0, 40),
    phoneValid: phoneCheck.valid,
    normalizedPhone: phoneCheck.normalized,
    city: normalizeLibyanCity(city),
    source: String(source || 'مباشر').trim().slice(0, 60),
    stage: validStage,
    estimatedValueLYD: roundLYD(clampNonNegative(estimatedValueLYD), 3),
    nextFollowUpDate: String(nextFollowUpDate || '').slice(0, 10),
    notes: String(notes || '').trim().slice(0, 300),
    createdAt: now,
    updatedAt: now,
  };
  state.crm.leads.unshift(lead);
  return lead;
}

/**
 * 10. إدارة موافقات التواصل التسويقي وإمكانية إلغاء الاشتراك
 */
export function setMarketingConsent(state, { customerKey, optIn, channel = 'whatsapp_manual', reason = '' } = {}) {
  const key = String(customerKey || '').trim();
  if (!key) throw new Error('معرّف العميل مطلوب لتحديث موافقة التواصل');
  state.crm = state.crm || { notes: {}, done: {}, loyaltyPoints: {}, optIn: {}, consentLog: {}, leads: [] };
  state.crm.optIn = state.crm.optIn || {};
  state.crm.consentLog = state.crm.consentLog || {};

  const allowedChannels = ['whatsapp_manual', 'phone_manual', 'sms_manual', 'facebook_manual'];
  const safeChannel = allowedChannels.includes(channel) ? channel : 'whatsapp_manual';
  const consented = Boolean(optIn);
  const now = new Date().toISOString();

  state.crm.optIn[key] = consented;
  state.crm.consentLog[key] = {
    customerKey: key,
    optIn: consented,
    channel: safeChannel,
    reason: String(reason || '').trim().slice(0, 160),
    consentedAt: consented ? now : (state.crm.consentLog[key]?.consentedAt || null),
    unsubscribedAt: consented ? null : now,
    updatedAt: now,
  };
  return state.crm.consentLog[key];
}

/**
 * 6 & 10. تجهيز حملة استعادة العملاء مع احترام صارم لموافقة التواصل وعدم الإرسال الآلي
 */
export function prepareRetentionCampaign(state, { targetSegment = 'at_risk', couponCode = '', storeName = 'مشروعنا', refDate = todayISO(), approvedByUser = false } = {}) {
  const directory = buildCustomerDirectory(state, refDate);
  const matchingSegment = directory.filter((c) => {
    if (targetSegment === 'at_risk') return c.isAtRisk || c.isChurned;
    if (targetSegment === 'churned') return c.isChurned;
    if (targetSegment === 'vip') return c.segment === 'vip';
    if (targetSegment === 'repeat') return c.segment === 'repeat';
    return c.ordersCount > 0;
  });

  // استبعاد صارم لكل من لم يمنح موافقة تواصل تسويقي أو ألغى اشتراكه
  const eligible = matchingSegment.filter((c) => c.marketingOptIn === true);
  const excludedNoConsentCount = matchingSegment.length - eligible.length;

  const couponNote = couponCode ? ` استخدمي كود الخصم (${String(couponCode).trim().toUpperCase()}).` : '';
  const messages = eligible.map((c) => ({
    customerKey: c.key,
    name: c.name,
    phone: c.phone,
    phoneValid: c.phoneValid,
    city: c.city,
    channel: c.preferredChannel || 'whatsapp_manual',
    messageText: `${suggestFollowUpMessage(targetSegment === 'vip' ? 'vip' : 'winback', c, storeName)}${couponNote}`,
  }));

  return {
    tenantId: state.tenantId || null,
    targetSegment,
    couponCode: String(couponCode || '').trim().toUpperCase() || null,
    totalInSegment: matchingSegment.length,
    eligibleCount: eligible.length,
    excludedNoConsentCount,
    requiresUserApproval: true,
    approvedByUser: Boolean(approvedByUser),
    status: approvedByUser ? 'ready_for_manual_send' : 'pending_approval',
    sentCount: 0,
    automatedWhatsAppApiConnected: false,
    channelNotice: 'التواصل عبر واتساب أو الهاتف يتم يدوياً فقط بعد موافقتك — لا يوجد تكامل واتساب API آلي مفعّل حالياً.',
    messages: approvedByUser ? messages : messages.slice(0, 3),
  };
}

/**
 * التحليل الشامل للاحتفاظ بالعملاء وربحية الشرائح والنمو التجاري (STEP 56 — PHASE CRM)
 */
export function buildCustomerRetentionAnalytics(state, refDate = todayISO()) {
  const directory = buildCustomerDirectory(state, refDate);
  const buyingCustomers = directory.filter((c) => c.ordersCount > 0);
  const repeatCustomers = buyingCustomers.filter((c) => c.ordersCount >= 2);
  const atRiskCustomers = buyingCustomers.filter((c) => c.isAtRisk);
  const churnedCustomers = buyingCustomers.filter((c) => c.isChurned);
  const optedInCount = directory.filter((c) => c.marketingOptIn === true).length;

  const repeatCustomerRatePct = buyingCustomers.length > 0
    ? pctLYD(repeatCustomers.length, buyingCustomers.length, 2)
    : 0;

  // 7. تحليل ربحية شرائح العملاء (فصل صارم بين الإيرادات وهامش المساهمة)
  const segGroups = ['vip', 'repeat', 'new', 'inactive', 'lead'];
  const segmentProfitability = segGroups.map((seg) => {
    const list = directory.filter((c) => c.segment === seg);
    const netRevenueLYD = sumLYD(list.map((c) => c.totalSpent));
    const estimatedCogsLYD = sumLYD(list.map((c) => c.estimatedCogsLYD));
    const contributionMarginLYD = subLYD(netRevenueLYD, estimatedCogsLYD);
    return {
      segment: seg,
      customersCount: list.length,
      netRevenueLYD,
      estimatedCogsLYD,
      contributionMarginLYD,
      contributionMarginPct: netRevenueLYD > 0 ? pctLYD(contributionMarginLYD, netRevenueLYD, 2) : 0,
      avgLtvLYD: list.length > 0 ? divLYD(netRevenueLYD, list.length) : 0,
      revenueIsNotProfit: true,
    };
  });

  // توزيع المدن الليبية
  const cityMap = new Map();
  for (const c of buyingCustomers) {
    const city = c.city || 'غير محدد';
    const cur = cityMap.get(city) || { city, customersCount: 0, netRevenueLYD: 0 };
    cur.customersCount += 1;
    cur.netRevenueLYD = addLYD(cur.netRevenueLYD, c.totalSpent);
    cityMap.set(city, cur);
  }
  const byCity = [...cityMap.values()].sort((a, b) => b.netRevenueLYD - a.netRevenueLYD);

  const leads = Array.isArray(state.crm?.leads) ? state.crm.leads : [];
  const leadsByStage = LEAD_STAGES.reduce((acc, stg) => {
    acc[stg] = leads.filter((l) => l.stage === stg).length;
    return acc;
  }, {});

  return {
    tenantId: state.tenantId || null,
    asOfDate: refDate,
    revenueIsNotProfit: true,
    automatedWhatsAppApiConnected: false,
    summary: {
      totalCustomers: directory.length,
      buyingCustomersCount: buyingCustomers.length,
      repeatCustomersCount: repeatCustomers.length,
      repeatCustomerRatePct,
      atRiskCount: atRiskCustomers.length,
      churnedCount: churnedCustomers.length,
      optedInCount,
      totalNetLtvLYD: sumLYD(buyingCustomers.map((c) => c.totalSpent)),
      totalContributionMarginLYD: sumLYD(buyingCustomers.map((c) => c.contributionMarginLYD)),
      leadsCount: leads.length,
    },
    segmentProfitability,
    atRiskCustomers: atRiskCustomers.slice(0, 20),
    churnedCustomers: churnedCustomers.slice(0, 20),
    byCity,
    leadsPipeline: { total: leads.length, byStage: leadsByStage, leads: leads.slice(0, 50) },
    suggestedWinbackPreview: prepareRetentionCampaign(state, { targetSegment: 'at_risk', refDate, approvedByUser: false }),
  };
}

export function suggestFollowUpMessage(type, customer, storeName = 'مشروعنا') {
  const firstName = String(customer.name || 'غاليتي').split(' ')[0];
  const lastItem = (customer.itemsHistory[customer.itemsHistory.length - 1] || {}).item || 'طلبيتك الأخيرة';
  const templates = {
    review: `مساء الخير ${firstName} 🌷 نتمنى تكون ${lastItem} نالت إعجابك! رأيك يهمنا جداً في ${storeName}، ولو تشاركي تجربتك معانا تحصلين على 15 نقطة ولاء إضافية 🎁`,
    reorder: `أهلين ${firstName} 🌸 جهّزنا دفعة جديدة في ${storeName} هالأسبوع. تحبي نحجزلك ${lastItem} أو تجربي صنف جديد؟`,
    winback: `أهلاً ${firstName} 💛 اشتقنالك في ${storeName}! رصيدك الحالي ${customer.loyaltyPoints || 0} نقطة ولاء — لك هدية تغليف مجاني على طلبيتك الجاية.`,
    vip: `${firstName} 👑 إنتي من عملائنا المميزين VIP في ${storeName} (رصيدك ${customer.loyaltyPoints || 0} نقطة). لك أولوية الحجز قبل الإعلان العام في تشكيلة هذا الأسبوع!`,
    referral: `${firstName} 🎁 لو حد من معارفك طلب من ${storeName} وذكر اسمك، لك وله خصم أو هدية فورية + 25 نقطة ولاء.`,
  };
  return templates[type] || templates.reorder;
}

// =============================================================================
// STEP 89 — كشف حساب العميل + أعمار ديون العملاء (AR Aging) + تنبيه التشابه (صفر دمج صامت)
// =============================================================================

function customerKeyOf(name, phone) {
  const check = validateLibyanPhone(phone);
  if (check.valid) return check.normalized;
  const rawDigits = String(phone || '').replace(/\D/g, '');
  const cleanN = String(name || '').trim().toLowerCase();
  return rawDigits ? `u:${cleanN}:${rawDigits}` : `n:${cleanN}`;
}

function normalizeArabicText(str) {
  return String(str || '')
    .trim()
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '') // إزالة التشكيل
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ');
}

function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j += 1) dp[0][j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[a.length][b.length];
}

function assertValidOptionalDate(val, label) {
  if (val == null || val === '') return null;
  const s = String(val).trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const err = new Error(`صيغة التاريخ غير صالحة (${label}): ${String(val)}`);
    err.status = 400;
    err.statusCode = 400;
    err.code = 'INVALID_DATE_RANGE';
    throw err;
  }
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() + 1 !== m || dt.getUTCDate() !== d) {
    const err = new Error(`تاريخ غير صالح (${label}): ${s}`);
    err.status = 400;
    err.statusCode = 400;
    err.code = 'INVALID_DATE_RANGE';
    throw err;
  }
  return s;
}

/**
 * تنبيه تشابه العملاء (قراءة فقط — صفر دمج صامت، معزول داخل المشروع الحالي فقط).
 */
export function findSimilarCustomers(state, { phone = '', name = '', excludeKey = null } = {}) {
  const dir = buildCustomerDirectory(state);
  const rawPhone = String(phone || '').trim();
  const phoneDigits = rawPhone.replace(/\D/g, '');
  const normPhoneInfo = validateLibyanPhone(rawPhone);
  const phoneTail7 = phoneDigits.length >= 7 ? phoneDigits.slice(-7) : '';
  const normQueryName = normalizeArabicText(name);

  if (!phoneDigits && !normQueryName) {
    return {
      query: { phone: rawPhone, name: String(name || '').trim() },
      possibleDuplicates: [],
      silentMerged: false,
    };
  }

  const matches = [];
  for (const c of dir) {
    if (excludeKey && c.key === excludeKey) continue;
    const cDigits = String(c.phone || '').replace(/\D/g, '');
    const cTail7 = cDigits.length >= 7 ? cDigits.slice(-7) : '';
    const cNormName = normalizeArabicText(c.name);

    let matchType = null;
    let score = 0;
    let reason = '';

    if (normPhoneInfo.valid && c.normalizedPhone && c.normalizedPhone === normPhoneInfo.normalized) {
      matchType = 'phone_exact';
      score = 100;
      reason = 'تطابق تام في رقم الهاتف الليبي';
    } else if (phoneTail7 && cTail7 && phoneTail7 === cTail7) {
      matchType = 'phone_similar';
      score = 92;
      reason = 'تشابه قوي في آخر 7 أرقام من الهاتف';
    } else if (phoneDigits.length >= 8 && cDigits.length >= 8 && levenshtein(phoneDigits.slice(-9), cDigits.slice(-9)) <= 1) {
      matchType = 'phone_typo';
      score = 85;
      reason = 'اختلاف رقم واحد محتمل في الهاتف';
    }

    if (normQueryName && cNormName) {
      if (normQueryName === cNormName) {
        if (score < 90) {
          matchType = matchType ? 'phone_and_name' : 'name_exact';
          score = Math.max(score, 90);
          reason = matchType === 'phone_and_name' ? 'تطابق الهاتف والاسم معاً' : 'تطابق تام في الاسم بعد التطبيع';
        } else {
          matchType = 'phone_and_name';
          score = 100;
          reason = 'تطابق الهاتف والاسم معاً';
        }
      } else if (
        normQueryName.length >= 4 &&
        cNormName.length >= 4 &&
        (cNormName.includes(normQueryName) || normQueryName.includes(cNormName))
      ) {
        if (score < 78) {
          matchType = matchType || 'name_partial';
          score = Math.max(score, 78);
          reason = reason || 'تشابه جزئي في الاسم';
        }
      } else if (
        normQueryName.length >= 4 &&
        cNormName.length >= 4 &&
        levenshtein(normQueryName, cNormName) <= 2
      ) {
        if (score < 74) {
          matchType = matchType || 'name_similar';
          score = Math.max(score, 74);
          reason = reason || 'تشابه إملائي قريب في الاسم';
        }
      }
    }

    if (matchType) {
      matches.push({
        key: c.key,
        name: c.name,
        phone: c.phone,
        city: c.city,
        ordersCount: c.ordersCount,
        totalSpent: c.totalSpent,
        matchType,
        score,
        reason,
      });
    }
  }

  matches.sort((a, b) => b.score - a.score || b.totalSpent - a.totalSpent);

  return {
    query: { phone: rawPhone, name: String(name || '').trim() },
    possibleDuplicates: matches,
    silentMerged: false,
  };
}

/**
 * أعمار ديون العملاء (AR Aging) — شرائح: 0-30 / 31-60 / 61-90 / +90 يوماً مع مطابقة 0.000 د.ل.
 */
export function computeCustomerAging(state, { refDate = todayISO(), customerKey = null } = {}) {
  const cleanRef = assertValidOptionalDate(refDate, 'refDate') || todayISO();
  const buckets = {
    current_0_30: 0,
    days_31_60: 0,
    days_61_90: 0,
    days_90_plus: 0,
  };
  const byCustomerMap = new Map();

  for (const inv of state.invoices || []) {
    if (inv.status === 'void') continue;
    const invKey = customerKeyOf(inv.customer || inv.customerName, inv.phone || inv.customerPhone);
    if (customerKey && invKey !== customerKey) continue;

    const gross = roundLYD(clampNonNegative(inv.total ?? inv.amount ?? 0), 3);
    const returned = roundLYD(clampNonNegative(inv.returnedAmount ?? 0), 3);
    const paid = roundLYD(clampNonNegative(inv.paid ?? 0), 3);
    const remaining = roundLYD(Math.max(0, subLYD(subLYD(gross, returned), paid)), 3);
    if (remaining <= 0) continue;

    const ageDays = Math.max(0, daysBetweenISO(inv.dueDate || inv.date, cleanRef));
    const bucketKey =
      ageDays <= 30 ? 'current_0_30' :
      ageDays <= 60 ? 'days_31_60' :
      ageDays <= 90 ? 'days_61_90' :
      'days_90_plus';

    buckets[bucketKey] = addLYD(buckets[bucketKey], remaining);

    const rec = byCustomerMap.get(invKey) || {
      key: invKey,
      name: inv.customer || inv.customerName || 'عميل',
      phone: inv.phone || inv.customerPhone || '',
      current_0_30: 0,
      days_31_60: 0,
      days_61_90: 0,
      days_90_plus: 0,
      totalOutstandingLYD: 0,
      openInvoicesCount: 0,
    };
    rec[bucketKey] = addLYD(rec[bucketKey], remaining);
    rec.totalOutstandingLYD = addLYD(rec.totalOutstandingLYD, remaining);
    rec.openInvoicesCount += 1;
    byCustomerMap.set(invKey, rec);
  }

  const totalOutstandingLYD = sumLYD([
    buckets.current_0_30,
    buckets.days_31_60,
    buckets.days_61_90,
    buckets.days_90_plus,
  ]);
  const byCustomer = Array.from(byCustomerMap.values()).sort(
    (a, b) => b.totalOutstandingLYD - a.totalOutstandingLYD
  );

  return {
    refDate: cleanRef,
    buckets,
    totalOutstandingLYD,
    byCustomer,
  };
}

/**
 * كشف حساب العميل التفصيلي مع الرصيد الافتتاحي والرصيد الجاري وأعمار الديون وتنبيه التشابه (مطابقة 0.000 د.ل).
 */
export function buildCustomerStatement(
  state,
  {
    customerId = null,
    customerKey = null,
    customerName = '',
    customerPhone = '',
    fromDate = null,
    toDate = null,
    refDate = todayISO(),
  } = {}
) {
  const cleanFrom = assertValidOptionalDate(fromDate, 'from');
  const cleanTo = assertValidOptionalDate(toDate, 'to');
  if (cleanFrom && cleanTo && cleanFrom > cleanTo) {
    const err = new Error('تاريخ البداية (from) لا يمكن أن يكون بعد تاريخ النهاية (to).');
    err.status = 400;
    err.statusCode = 400;
    err.code = 'INVALID_DATE_RANGE';
    throw err;
  }

  const dir = buildCustomerDirectory(state, refDate);
  const lookupId = String(customerId || customerKey || '').trim();
  const lookupPhoneNorm = validateLibyanPhone(customerPhone || lookupId);
  const lookupNameNorm = normalizeArabicText(customerName || lookupId);

  const customer = dir.find((c) => {
    if (lookupId && c.key === lookupId) return true;
    if (lookupPhoneNorm.valid && c.normalizedPhone && c.normalizedPhone === lookupPhoneNorm.normalized) return true;
    if (customerPhone && String(c.phone || '').trim() === String(customerPhone).trim()) return true;
    if (lookupNameNorm && normalizeArabicText(c.name) === lookupNameNorm) return true;
    return false;
  });

  if (!customer) {
    const err = new Error('العميل غير موجود في هذا المشروع.');
    err.status = 404;
    err.statusCode = 404;
    err.code = 'CUSTOMER_NOT_FOUND';
    throw err;
  }

  const custKey = customer.key;
  const custInvoiceIds = new Set();
  const custOrderIds = new Set();
  const allEvents = [];

  for (const b of state.bookings || []) {
    if (customerKeyOf(b.customer, b.phone) === custKey) {
      custOrderIds.add(b.id);
    }
  }

  // 1. فواتير البيع (مدين على العميل)
  let totalInvoiceGross = 0;
  let totalInvoiceReturnedField = 0;
  let totalInvoicePaidField = 0;
  for (const inv of state.invoices || []) {
    if (inv.status === 'void') continue;
    if (customerKeyOf(inv.customer || inv.customerName, inv.phone || inv.customerPhone) !== custKey) continue;
    custInvoiceIds.add(inv.id);
    if (inv.orderId) custOrderIds.add(inv.orderId);
    const invTotal = roundLYD(clampNonNegative(inv.total ?? inv.amount ?? 0), 3);
    totalInvoiceGross = addLYD(totalInvoiceGross, invTotal);
    totalInvoiceReturnedField = addLYD(totalInvoiceReturnedField, clampNonNegative(inv.returnedAmount ?? 0));
    totalInvoicePaidField = addLYD(totalInvoicePaidField, clampNonNegative(inv.paid ?? 0));
    allEvents.push({
      id: inv.id,
      date: String(inv.date || todayISO()).slice(0, 10),
      type: 'invoice',
      typePriority: 1,
      ref: inv.invoiceNo || inv.id,
      description: `فاتورة مبيعات (${inv.item || 'مبيعات'})`,
      debitLYD: invTotal,
      creditLYD: 0,
      fxCurrency: inv.fxCurrency || null,
      fxTotalAmount: inv.fxTotalAmount || 0,
    });
  }

  // 2. المرتجعات (دائن للعميل — إشعار دائن يخفض ذمته)
  const accountedReturnsByInv = new Map();
  for (const r of state.returns || []) {
    const belongs =
      (r.invoiceId && custInvoiceIds.has(r.invoiceId)) ||
      (r.orderId && custOrderIds.has(r.orderId));
    if (!belongs) continue;
    const retAmt = roundLYD(clampNonNegative(r.amount), 3);
    if (retAmt <= 0) continue;
    if (r.invoiceId) {
      accountedReturnsByInv.set(r.invoiceId, addLYD(accountedReturnsByInv.get(r.invoiceId) || 0, retAmt));
    }
    allEvents.push({
      id: r.id || generateUUID(),
      date: String(r.date || todayISO()).slice(0, 10),
      type: 'return',
      typePriority: 2,
      ref: r.invoiceNo || r.invoiceId || r.orderId || 'RET',
      description: `مرتجع مبيعات${r.reason ? ` (${r.reason})` : ''}`,
      debitLYD: 0,
      creditLYD: retAmt,
    });
  }

  // 3. الدفعات والتحصيلات (دائن للعميل يخفض ذمته؛ والرد النقدي refund مدين يعكس التحصيل)
  for (const p of state.payments || []) {
    const belongs =
      (p.invoiceId && custInvoiceIds.has(p.invoiceId)) ||
      (p.orderId && custOrderIds.has(p.orderId));
    if (!belongs) continue;
    // استخدام القيمة الدفترية المقفلة للذمة (bookAmountLYD) عند وجود فرق عملة لضمان تطابق 0.000
    const settledAmt = roundLYD(
      clampNonNegative(p.bookAmountLYD != null ? p.bookAmountLYD : p.amount),
      3
    );
    if (settledAmt <= 0) continue;
    const isRefund = p.type === 'refund';
    allEvents.push({
      id: p.id || generateUUID(),
      date: String(p.date || todayISO()).slice(0, 10),
      type: isRefund ? 'refund' : 'payment',
      typePriority: isRefund ? 4 : 3,
      ref: p.invoiceId || p.orderId || p.id,
      method: p.method || 'cash',
      description: isRefund
        ? `رد نقدي للعميل (${p.method || 'cash'})`
        : `تحصيل دفعة (${p.method || 'cash'})${p.note ? ` — ${p.note}` : ''}`,
      debitLYD: isRefund ? settledAmt : 0,
      creditLYD: isRefund ? 0 : settledAmt,
      cashAmountLYD: roundLYD(clampNonNegative(p.amount), 3),
      fxVarianceLYD: roundLYD(Number(p.fxVarianceLYD || 0), 3),
    });
  }

  allEvents.sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    if (a.typePriority !== b.typePriority) return a.typePriority - b.typePriority;
    return String(a.id).localeCompare(String(b.id));
  });

  let openingBalance = 0;
  let running = 0;
  let totalDebitLYD = 0;
  let totalCreditLYD = 0;
  let invoiceCount = 0;
  let paymentCount = 0;
  let returnCount = 0;
  const rows = [];

  for (const ev of allEvents) {
    if (cleanFrom && ev.date < cleanFrom) {
      openingBalance = roundLYD(addLYD(openingBalance, subLYD(ev.debitLYD, ev.creditLYD)), 3);
      continue;
    }
    if (cleanTo && ev.date > cleanTo) continue;
    if (rows.length === 0) running = openingBalance;
    running = roundLYD(addLYD(running, subLYD(ev.debitLYD, ev.creditLYD)), 3);
    totalDebitLYD = addLYD(totalDebitLYD, ev.debitLYD);
    totalCreditLYD = addLYD(totalCreditLYD, ev.creditLYD);
    if (ev.type === 'invoice') invoiceCount += 1;
    else if (ev.type === 'payment') paymentCount += 1;
    else if (ev.type === 'return') returnCount += 1;
    rows.push({
      id: ev.id,
      date: ev.date,
      type: ev.type,
      ref: ev.ref,
      description: ev.description,
      method: ev.method || null,
      debitLYD: ev.debitLYD,
      creditLYD: ev.creditLYD,
      balanceLYD: running,
    });
  }

  const closingBalance = rows.length ? running : openingBalance;
  // حساب الرصيد الكلي التراكمي للعميل خارج الفلتر لمطابقة 0.000 د.ل مع الفواتير
  let fullLedgerBalance = 0;
  for (const ev of allEvents) {
    fullLedgerBalance = roundLYD(addLYD(fullLedgerBalance, subLYD(ev.debitLYD, ev.creditLYD)), 3);
  }
  const invoicesOpenBalance = roundLYD(
    subLYD(subLYD(totalInvoiceGross, totalInvoiceReturnedField), totalInvoicePaidField),
    3
  );
  const reconciliationDiffLYD = roundLYD(Math.abs(subLYD(fullLedgerBalance, invoicesOpenBalance)), 3);

  const aging = computeCustomerAging(state, { refDate, customerKey: custKey });
  const dupResult = findSimilarCustomers(state, {
    phone: customer.phone,
    name: customer.name,
    excludeKey: custKey,
  });

  return {
    customer: {
      key: customer.key,
      name: customer.name,
      phone: customer.phone,
      city: customer.city,
      segment: customer.segment,
      ordersCount: customer.ordersCount,
      totalSpent: customer.totalSpent,
    },
    fromDate: cleanFrom,
    toDate: cleanTo,
    openingBalance,
    rows,
    closingBalance,
    totals: {
      totalDebitLYD,
      totalCreditLYD,
      invoiceCount,
      paymentCount,
      returnCount,
    },
    agingBuckets: {
      ...aging.buckets,
      totalOutstandingLYD: aging.totalOutstandingLYD,
    },
    possibleDuplicates: dupResult.possibleDuplicates,
    reconciliationDiffLYD,
  };
}
