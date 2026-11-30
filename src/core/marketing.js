/**
 * محرك الذكاء التسويقي ومدرب التسويق الذكي (STEP 50 — Intelligent Marketing Coach)
 * - يراعي نوع المشروع، المنتج، السعر (بدقة 3 خانات عشرية للدينار الليبي)، الجمهور، الهدف، المدينة، والموسم الليبي
 * - يحلل الحملات (الإنفاق، الإيرادات، الطلبات، العملاء المحتملون، CAC، ROAS، والتمييز الصارم بين الإيراد والربح)
 * - يحلل المنتجات المناسبة للتسويق حسب هامش المساهمة والطلب وتغير الأسعار والتكاليف (ويستبعد الخاسرة)
 * - يبني خطة أسبوعية بميزانية قابلة للتعديل وافتراضات واضحة ومؤشرات نجاح KPIs
 * - يدير توصيات غير مكررة مدعومة بالأدلة الرقمية مع قبول/رفض/تأجيل وسجل نتائج (دون ادعاء ML غير موجود)
 * - لا ينشر أي إعلان ولا يرسل أي رسالة تلقائياً دون موافقة المستخدم
 */

import {
  roundLYD,
  addLYD,
  subLYD,
  mulLYD,
  divLYD,
  sumLYD,
  pctLYD,
  formatLYD,
  clampNonNegative,
  generateId,
  generateUUID,
  todayISO,
  addDaysISO,
} from './money.js';
import { computeFinancialSummary, appendAudit } from './finance.js';
import { buildCustomerDirectory } from './crm.js';
import { getSectorConfig } from './sectors.js';

export const LIBYAN_CITIES = ['طرابلس', 'بنغازي', 'مصراتة', 'الزاوية', 'سبها', 'زليتن', 'الخمس', 'البيضاء', 'طبرق', 'سرت'];

export const LIBYAN_SEASONS = [
  { id: 'ramadan', name: 'رمضان والعيد', hook: 'ضيافة تشرفك في رمضان والعيد بدون تعب المطبخ' },
  { id: 'weddings', name: 'موسم الأعراس والمناسبات', hook: 'توزيعات وحجوزات أعراس بكميات وتغليف فاخر' },
  { id: 'school', name: 'العودة للمدارس', hook: 'تجهيز مرتب وعملي يوفر وقت الأمهات' },
  { id: 'winter', name: 'موسم الشتاء واللمات', hook: 'دفا اللمة الليبية بطعم وتغليف يفرق' },
  { id: 'general', name: 'عرض أسبوعي عام', hook: 'شغل متقون وخامات درجة أولى توصلك لباب الحوش' },
];

export function generateSmartLibyanAd({
  brandName = 'مشروعنا',
  projectType = 'sweets',
  productName = 'منتجنا المميز',
  price = 50,
  audience = 'الأمهات والعائلات',
  goal = 'messages', // messages | direct_order | awareness | winback
  angle = 'gift', // gift | scarcity | quality | bundle | story
  city = 'طرابلس',
  season = 'general',
  paymentNote = 'الدفع عند الاستلام أو موبي كاش / سداد',
}) {
  const priceText = `${formatLYD(price)} د.ل`;
  const seasonObj = LIBYAN_SEASONS.find((s) => s.id === season) || LIBYAN_SEASONS[4];

  const ctaByGoal = {
    messages: `💬 اكتبي «مهتمة» في التعليقات أو ابعتيلنا رسالة على ماسنجر نبعثولك المنيو طول!`,
    direct_order: `🛍️ اطلبي مباشرة من رابط المتجر أو ابعتي رقمك ومنطقتك في ${city} لتثبيت الحجز فوراً.`,
    awareness: `📌 احفظي المنشور وشاركيه مع صاحبتك اللي تدور على شغل مضمون في ${city}!`,
    winback: `🎁 عرض خاص لزبوناتنا السابقات في ${brandName}: ابعتي كلمة «رجعت» وخذِي هدية فورية مع طلبيتك.`,
  };

  const nicheLine = {
    sweets: 'مجهّز طازة بالطلب بخامات نظيفة وزبدة طبيعية',
    food: 'مجهّز طازة بالطلب بخامات نظيفة وطعم بيتي مضمون',
    fashion: 'تفصيل وخامات مختارة بمقاسات مضبوطة على الطلب',
    preorder: 'مختار بعناية ومطابق للصور مع متابعة واضحة حتى الاستلام',
    gifts: 'تغليف هدايا راقي مع كرت إهداء باسم من تحبين',
    beauty: 'ثبات عالي ورائحة مميزة بعبوة فاخرة',
    sewing: 'خياطة متقنة ومقاسات مضبوطة على الطلب',
    ecom: 'منتج عملي ومجرّب بنفس الصورة على الطبيعة',
    services: 'تنفيذ احترافي والتزام تام بالمواعيد',
    repairs: 'فحص دقيق وقطع غيار مضمونة مع متابعة بعد الصيانة',
  }[projectType] || 'جودة عالية واهتمام بأدق التفاصيل';

  const bodies = {
    gift: `✨ لكل ${audience} في ${city} — ${seasonObj.hook}!\n\nجهّزنالكم «${productName}» من ${brandName} (${nicheLine}).\n💰 السعر: ${priceText} فقط + هدية تغليف أنيق مجاناً لأول 10 حجوزات!\n🚚 توصيل سريع داخل ${city} وباقي المدن · ${paymentNote}.\n\n${ctaByGoal[goal] || ctaByGoal.messages}`,
    scarcity: `⏳ تنبيه سريع لأهل ${city}!\nفتحنا باب الحجز لدفعة هذا الأسبوع المحدودة من «${productName}» في ${brandName}.\n✅ ${nicheLine}\n💰 السعر: ${priceText} (${paymentNote}).\nالكمية محدودة باش نضمنوا أعلى جودة لكل طلبية.\n\n${ctaByGoal[goal] || ctaByGoal.messages}`,
    quality: `🤍 الفرق يبان من أول تجربة!\nفي ${brandName} نشتغلوا على «${productName}» كأنه لحوشنا — ${nicheLine}.\nمناسب جداً لـ ${audience} في ${city}.\n💰 السعر الواضح بدون مفاجآت: ${priceText} (${paymentNote}).\n\n${ctaByGoal[goal] || ctaByGoal.messages}`,
    bundle: `🌿 باقة التوفير الذكية من ${brandName}!\nليش تاخذي قطعة وحدة لما تقدري توفّري؟\n• قطعة «${productName}» بـ ${priceText}\n• قطعتين مع بعض: توصيل مخفّض + كرت إهداء مجاني داخل ${city}!\n💳 ${paymentNote}.\n\n${ctaByGoal[goal] || ctaByGoal.messages}`,
    story: `👋 قصة صغيرة من كواليس ${brandName}...\nبدأنا «${productName}» لأن ${audience} في ${city} تعبوا من الوعود بدون جودة. اليوم كل طلبية تطلع بـ ${nicheLine}.\n💰 السعر: ${priceText} · ${paymentNote}.\n\n${ctaByGoal[goal] || ctaByGoal.messages}`,
  };

  return bodies[angle] || bodies.gift;
}

export function generateWeeklyContentCalendar({ productName = 'المنتج الرئيسي', city = 'طرابلس' }) {
  return [
    { day: 'الأحد', type: 'كواليس (فيديو 15 ثانية)', idea: `صوّري تجهيز وتغليف «${productName}» بضي النهار مع تعليق صوتي بسيط باللهجة الليبية.` },
    { day: 'الثلاثاء', type: 'إثبات اجتماعي', idea: 'انشري سكرين شوت تقييم زبونة راضية أو صورة الطلبية على طاولة الضيوف.' },
    { day: 'الخميس', type: 'عرض وحجز محدود', idea: `إعلان دفعة نهاية الأسبوع داخل ${city} بكمية محدودة + هدية بدل خصم.` },
    { day: 'السبت', type: 'تعليمي / منيو', idea: 'صورة واضحة للمنيو بالأسعار وطرق الدفع (عند الاستلام / موبي كاش / سداد).' },
  ];
}

export function recordCampaign(
  state,
  {
    name,
    channel = 'فيسبوك',
    spend = 0,
    leads = 0,
    orders = 0,
    revenue = 0,
    date = todayISO(),
    productId = null,
    cogsLYD = null,
    contributionMarginPct = null,
    expectedRevenue = null,
    expectedOrders = null,
    expectedRoas = null,
    notes = '',
  } = {}
) {
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new Error('اسم الحملة مطلوب');
  const sp = roundLYD(clampNonNegative(spend), 3);
  const ld = Math.max(0, parseInt(leads, 10) || 0);
  const ord = Math.max(0, parseInt(orders, 10) || 0);
  const rev = roundLYD(clampNonNegative(revenue), 3);
  // لا نعرض CAC مضللاً عند انعدام الإنفاق أو انعدام الطلبات
  const cac = sp > 0 && ord > 0 ? divLYD(sp, ord) : null;
  const roas = sp > 0 ? roundLYD(rev / sp, 2) : null;

  const parseOptNonNeg = (v) => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) ? roundLYD(clampNonNegative(v), 3) : null);
  const parseOptSigned = (v) => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) ? roundLYD(Number(v), 2) : null);

  const camp = {
    id: generateId('cmp'),
    name: cleanName,
    channel: String(channel || 'فيسبوك').trim().slice(0, 60),
    spend: sp,
    leads: ld,
    orders: ord,
    revenue: rev,
    cac,
    roas,
    date: String(date || todayISO()).slice(0, 10),
    ...(productId ? { productId: String(productId).trim() } : {}),
    ...(parseOptNonNeg(cogsLYD) !== null ? { cogsLYD: parseOptNonNeg(cogsLYD) } : {}),
    ...(parseOptSigned(contributionMarginPct) !== null ? { contributionMarginPct: parseOptSigned(contributionMarginPct) } : {}),
    ...(parseOptNonNeg(expectedRevenue) !== null ? { expectedRevenue: parseOptNonNeg(expectedRevenue) } : {}),
    ...(expectedOrders !== null && expectedOrders !== undefined && expectedOrders !== '' && Number.isFinite(Number(expectedOrders))
      ? { expectedOrders: Math.max(0, parseInt(expectedOrders, 10) || 0) }
      : {}),
    ...(parseOptNonNeg(expectedRoas) !== null ? { expectedRoas: roundLYD(clampNonNegative(expectedRoas), 2) } : {}),
    ...(notes ? { notes: String(notes).trim().slice(0, 240) } : {}),
  };
  state.campaigns = [camp, ...(state.campaigns || [])];
  appendAudit(state, {
    action: 'CAMPAIGN_RECORDED',
    entityType: 'campaign',
    entityId: camp.id,
    details: `${camp.name}: إنفاق ${sp.toFixed(3)} د.ل · إيراد ${rev.toFixed(3)} د.ل · طلبات ${ord}`,
  });
  return camp;
}

// ============================================================================
// STEP 50 — محرك مدرب التسويق الذكي (Intelligent Marketing Coach)
// ============================================================================

/**
 * أولاً: تحليل الحملات الإعلانية بدقة مالية (0.001 د.ل)
 * - يميز بوضوح بين الإيراد المنسوب للحملة والربح الصافي بعد تكلفة البضاعة والإنفاق الإعلاني
 * - لا يفترض أن كل طلب في المتجر ناتج عن الإعلان
 * - لا يعرض CAC أو ROAS مضللاً عند نقص البيانات، ويكشف البيانات الناقصة صراحة
 * - لا يصنّف أي حملة ذات هامش مساهمة سلبي كحملة ناجحة حتى لو ارتفع إيرادها
 */
export function analyzeCampaigns(state) {
  const campaigns = Array.isArray(state?.campaigns) ? state.campaigns : [];
  const menuItems = Array.isArray(state?.menuItems) ? state.menuItems : [];
  const fin = computeFinancialSummary(state || {});
  const totalStoreOrders = (state?.bookings || []).filter((b) => b.status !== 'cancelled').length;

  // هامش الربح الإجمالي المرجعي للمتجر (يُستخدم فقط عند توفر تكلفة بضاعة حقيقية وإيراد حقيقي)
  const hasStoreMarginBasis = fin.netRevenue > 0 && fin.cogs > 0;
  const storeGrossMarginPct = hasStoreMarginBasis ? roundLYD(fin.grossMarginPct, 2) : null;

  const productById = new Map(menuItems.map((m) => [m.id, m]));

  const analyzed = campaigns.map((c) => {
    const spendLYD = roundLYD(clampNonNegative(c.spend), 3);
    const revenueLYD = roundLYD(clampNonNegative(c.revenue), 3);
    const leads = Math.max(0, parseInt(c.leads, 10) || 0);
    const orders = Math.max(0, parseInt(c.orders, 10) || 0);

    const missingData = [];
    if (spendLYD <= 0) missingData.push('الإنفاق الإعلاني غير مسجّل أو يساوي صفراً');
    if (orders <= 0) missingData.push('عدد الطلبات المنسوبة للحملة غير مسجّل');
    if (revenueLYD <= 0) missingData.push('الإيراد المنسوب للحملة غير مسجّل');
    if (leads <= 0) missingData.push('عدد العملاء المحتملين (الرسائل/الاستفسارات) غير مسجّل');

    // حساب ROAS وCAC فقط عند توافر البيانات الصالحة
    const roas = spendLYD > 0 ? roundLYD(revenueLYD / spendLYD, 2) : null;
    const cacLYD = spendLYD > 0 && orders > 0 ? divLYD(spendLYD, orders) : null;
    const cplLYD = spendLYD > 0 && leads > 0 ? divLYD(spendLYD, leads) : null;
    const leadToOrderRatePct = leads > 0 ? pctLYD(orders, leads, 1) : null;

    // التمييز بين الإيراد والربح (حساب هامش المساهمة وتكلفة البضاعة بدقة 0.001 د.ل)
    let contributionMarginPct = null;
    let estimatedCogsLYD = null;
    let estimatedGrossProfitLYD = null;
    let estimatedNetProfitLYD = null;
    let profitBasis = 'unknown';

    if (c.cogsLYD !== null && c.cogsLYD !== undefined && Number.isFinite(Number(c.cogsLYD))) {
      estimatedCogsLYD = roundLYD(clampNonNegative(c.cogsLYD), 3);
      estimatedGrossProfitLYD = subLYD(revenueLYD, estimatedCogsLYD);
      contributionMarginPct = revenueLYD > 0 ? pctLYD(estimatedGrossProfitLYD, revenueLYD, 2) : null;
      estimatedNetProfitLYD = subLYD(estimatedGrossProfitLYD, spendLYD);
      profitBasis = 'campaign_cogs';
    } else if (c.contributionMarginPct !== null && c.contributionMarginPct !== undefined && Number.isFinite(Number(c.contributionMarginPct))) {
      contributionMarginPct = roundLYD(Number(c.contributionMarginPct), 2);
      estimatedGrossProfitLYD = roundLYD(mulLYD(revenueLYD, contributionMarginPct / 100), 3);
      estimatedCogsLYD = subLYD(revenueLYD, estimatedGrossProfitLYD);
      estimatedNetProfitLYD = subLYD(estimatedGrossProfitLYD, spendLYD);
      profitBasis = 'campaign_margin';
    } else if (c.productId && productById.has(c.productId)) {
      const prod = productById.get(c.productId);
      const pPrice = roundLYD(clampNonNegative(prod.price), 3);
      const pCost = roundLYD(clampNonNegative(prod.unitCost), 3);
      if (pPrice > 0 && pCost > 0) {
        contributionMarginPct = pctLYD(subLYD(pPrice, pCost), pPrice, 2);
        estimatedGrossProfitLYD = roundLYD(mulLYD(revenueLYD, contributionMarginPct / 100), 3);
        estimatedCogsLYD = subLYD(revenueLYD, estimatedGrossProfitLYD);
        estimatedNetProfitLYD = subLYD(estimatedGrossProfitLYD, spendLYD);
        profitBasis = 'linked_product_margin';
      } else {
        missingData.push(`تكلفة المنتج المرتبط «${prod.name}» غير مكتملة لحساب الربح الصافي`);
      }
    } else if (hasStoreMarginBasis) {
      contributionMarginPct = storeGrossMarginPct;
      estimatedGrossProfitLYD = roundLYD(mulLYD(revenueLYD, contributionMarginPct / 100), 3);
      estimatedCogsLYD = subLYD(revenueLYD, estimatedGrossProfitLYD);
      estimatedNetProfitLYD = subLYD(estimatedGrossProfitLYD, spendLYD);
      profitBasis = 'store_gross_margin_estimate';
    } else {
      missingData.push('تكلفة البضاعة أو هامش المساهمة غير متوفرين لحساب الربح الصافي بعد الإعلان');
    }

    // تصنيف الحملة بقاعدة صارمة: هامش سلبي أو خسارة صافية لا يُصنّف أبداً كناجح
    let verdict = 'needs_optimization';
    let verdictLabel = 'تحتاج تحسين';
    let isSuccessful = false;

    if (spendLYD <= 0 || (orders <= 0 && revenueLYD <= 0 && leads <= 0)) {
      verdict = 'insufficient_data';
      verdictLabel = 'بيانات ناقصة';
      isSuccessful = false;
    } else if (
      (contributionMarginPct !== null && contributionMarginPct <= 0) ||
      (estimatedNetProfitLYD !== null && estimatedNetProfitLYD < 0)
    ) {
      verdict = 'unprofitable';
      verdictLabel = contributionMarginPct !== null && contributionMarginPct <= 0
        ? 'غير مربحة (هامش مساهمة سلبي/صفري)'
        : 'خاسرة بعد خصم التكلفة والإعلان';
      isSuccessful = false;
    } else if (estimatedNetProfitLYD !== null && estimatedNetProfitLYD > 0) {
      if (roas !== null && roas >= 2) {
        verdict = 'profitable';
        verdictLabel = 'مربحة';
        isSuccessful = true;
      } else {
        verdict = 'marginal_profit';
        verdictLabel = 'ربح هامشي';
        isSuccessful = false;
      }
    } else if (roas !== null && roas >= 2) {
      // الإيراد مرتفع لكن التكلفة غير معروفة — لا ندّعي الربح الصافي دون دليل
      verdict = 'high_roas_unverified_profit';
      verdictLabel = 'ROAS مرتفع (بانتظار تأكيد هامش الربح)';
      isSuccessful = false;
    }

    // مقارنة التوقعات بالنتائج الفعلية إن وُجدت
    const expectedRevenueLYD = c.expectedRevenue != null && Number.isFinite(Number(c.expectedRevenue))
      ? roundLYD(clampNonNegative(c.expectedRevenue), 3)
      : null;
    const expectedOrders = c.expectedOrders != null && Number.isFinite(Number(c.expectedOrders))
      ? Math.max(0, parseInt(c.expectedOrders, 10) || 0)
      : null;
    const expectedRoas = c.expectedRoas != null && Number.isFinite(Number(c.expectedRoas))
      ? roundLYD(clampNonNegative(c.expectedRoas), 2)
      : null;

    const variance = {
      hasExpectations: expectedRevenueLYD !== null || expectedOrders !== null || expectedRoas !== null,
      revenueDiffLYD: expectedRevenueLYD !== null ? subLYD(revenueLYD, expectedRevenueLYD) : null,
      ordersDiff: expectedOrders !== null ? orders - expectedOrders : null,
      roasDiff: expectedRoas !== null && roas !== null ? roundLYD(roas - expectedRoas, 2) : null,
    };

    return {
      id: c.id,
      name: c.name,
      channel: c.channel || 'فيسبوك',
      date: c.date || '',
      productId: c.productId || null,
      spendLYD,
      leads,
      orders,
      revenueLYD,
      roas,
      cacLYD,
      cplLYD,
      leadToOrderRatePct,
      contributionMarginPct,
      estimatedCogsLYD,
      estimatedGrossProfitLYD,
      estimatedNetProfitLYD,
      profitBasis,
      profitEqualsRevenue: false, // توكيد صريح بأن الإيراد لا يساوي الربح
      verdict,
      verdictLabel,
      isSuccessful,
      missingData,
      variance,
    };
  });

  const totalSpendLYD = sumLYD(analyzed.map((c) => c.spendLYD));
  const totalAttributedRevenueLYD = sumLYD(analyzed.map((c) => c.revenueLYD));
  const totalLeads = analyzed.reduce((a, c) => a + c.leads, 0);
  const totalAttributedOrders = analyzed.reduce((a, c) => a + c.orders, 0);

  const spendWithOrdersLYD = sumLYD(analyzed.filter((c) => c.spendLYD > 0 && c.orders > 0).map((c) => c.spendLYD));
  const ordersWithSpend = analyzed.filter((c) => c.spendLYD > 0 && c.orders > 0).reduce((a, c) => a + c.orders, 0);

  const blendedRoas = totalSpendLYD > 0 ? roundLYD(totalAttributedRevenueLYD / totalSpendLYD, 2) : null;
  const blendedCacLYD = spendWithOrdersLYD > 0 && ordersWithSpend > 0 ? divLYD(spendWithOrdersLYD, ordersWithSpend) : null;

  const profitTracked = analyzed.filter((c) => c.estimatedNetProfitLYD !== null);
  const totalEstimatedNetProfitLYD = profitTracked.length === analyzed.length && analyzed.length > 0
    ? sumLYD(profitTracked.map((c) => c.estimatedNetProfitLYD))
    : (profitTracked.length > 0 ? sumLYD(profitTracked.map((c) => c.estimatedNetProfitLYD)) : null);

  // أداء القنوات
  const byChannelMap = new Map();
  for (const c of analyzed) {
    const ch = c.channel || 'فيسبوك';
    if (!byChannelMap.has(ch)) {
      byChannelMap.set(ch, { channel: ch, campaignsCount: 0, spendLYD: 0, revenueLYD: 0, orders: 0, leads: 0, roas: null, cacLYD: null });
    }
    const row = byChannelMap.get(ch);
    row.campaignsCount += 1;
    row.spendLYD = addLYD(row.spendLYD, c.spendLYD);
    row.revenueLYD = addLYD(row.revenueLYD, c.revenueLYD);
    row.orders += c.orders;
    row.leads += c.leads;
  }
  const channelPerformance = [...byChannelMap.values()].map((row) => ({
    ...row,
    roas: row.spendLYD > 0 ? roundLYD(row.revenueLYD / row.spendLYD, 2) : null,
    cacLYD: row.spendLYD > 0 && row.orders > 0 ? divLYD(row.spendLYD, row.orders) : null,
  })).sort((a, b) => (b.roas ?? -1) - (a.roas ?? -1));

  const portfolioMissingData = [];
  if (analyzed.length === 0) portfolioMissingData.push('لا توجد حملات تسويقية مسجّلة بعد');
  if (analyzed.some((c) => c.spendLYD <= 0)) portfolioMissingData.push('توجد حملات بدون إنفاق إعلاني مسجّل (لا يمكن حساب ROAS/CAC لها)');
  if (analyzed.some((c) => c.leads <= 0)) portfolioMissingData.push('توجد حملات بدون عدد العملاء المحتملين (الرسائل/الاستفسارات)');
  if (analyzed.some((c) => c.profitBasis === 'unknown')) portfolioMissingData.push('تكلفة البضاعة/هامش المساهمة ناقصة لبعض الحملات — الإيراد لا يساوي الربح');

  return {
    campaignsCount: analyzed.length,
    totalSpendLYD,
    totalAttributedRevenueLYD,
    totalLeads,
    totalAttributedOrders,
    totalStoreOrders,
    attributedOrdersSharePct: totalStoreOrders > 0 ? pctLYD(Math.min(totalAttributedOrders, totalStoreOrders), totalStoreOrders, 1) : null,
    blendedRoas,
    blendedCacLYD,
    storeGrossMarginPct,
    totalEstimatedNetProfitLYD,
    revenueVsProfitNote: 'الإيراد المنسوب للحملة يمثل قيمة المبيعات فقط ولا يساوي الربح الصافي؛ الربح الحقيقي يُحسب بعد خصم تكلفة البضاعة المباعة (COGS) وتكلفة الإعلان.',
    attributionNote: 'لا يفترض النظام أن جميع طلبات المتجر ناتجة عن الإعلانات؛ التحليل يقتصر حصراً على الطلبات والإيرادات المنسوبة لكل حملة.',
    portfolioMissingData,
    channelPerformance,
    campaigns: analyzed,
  };
}

/**
 * ثانياً: تحليل المنتجات المناسبة للتسويق
 * - يعتمد على هامش المساهمة الفعلي والطلب الفعلي
 * - يستبعد نهائياً أي منتج يحقق خسارة أو هامش مساهمة صفري حتى لو كانت مبيعاته مرتفعة
 * - يحلل تغيّر التكاليف من حركات الشراء والمخزون
 */
export function analyzeProductsForMarketing(state) {
  const menuItems = Array.isArray(state?.menuItems) ? state.menuItems : [];
  const bookings = Array.isArray(state?.bookings) ? state.bookings : [];
  const invoices = Array.isArray(state?.invoices) ? state.invoices : [];
  const movements = Array.isArray(state?.inventoryMovements) ? state.inventoryMovements : [];

  // حساب الطلب الفعلي لكل منتج (من lineItems للطلبيات المسلمة، أو من الفواتير غير الملغاة عند غياب lineItems)
  const demandById = new Map();
  const demandByName = new Map();
  const addDemand = (map, key, qty, revLYD, orderFlag = 1) => {
    if (!key) return;
    const cur = map.get(key) || { unitsSold: 0, ordersCount: 0, revenueLYD: 0 };
    cur.unitsSold = roundLYD(cur.unitsSold + (Number(qty) || 0), 3);
    cur.ordersCount += orderFlag;
    cur.revenueLYD = addLYD(cur.revenueLYD, revLYD);
    map.set(key, cur);
  };

  const invoicedOrderIds = new Set();
  for (const b of bookings) {
    if (b.status !== 'delivered') continue;
    invoicedOrderIds.add(b.id);
    if (Array.isArray(b.lineItems) && b.lineItems.length > 0) {
      for (const li of b.lineItems) {
        const qty = Math.max(0, Number(li.qty) || 0);
        if (qty <= 0) continue;
        const lineRev = li.lineTotal != null ? roundLYD(li.lineTotal, 3) : mulLYD(li.unitPrice || 0, qty);
        if (li.productId) addDemand(demandById, li.productId, qty, lineRev, 1);
        else if (li.name) addDemand(demandByName, String(li.name).trim(), qty, lineRev, 1);
      }
    }
  }
  for (const inv of invoices) {
    if (inv.status === 'void' || inv.status === 'refunded') continue;
    if (inv.orderId && invoicedOrderIds.has(inv.orderId)) continue;
    const itemStr = String(inv.item || '');
    for (const p of menuItems) {
      if (p.name && itemStr.includes(p.name)) {
        addDemand(demandById, p.id, 1, inv.subtotal ?? inv.amount ?? 0, 1);
      }
    }
  }

  // تحليل تغيّر تكلفة المواد الخام المرتبطة بوصفات المنتجات من حركات purchase_in
  const purchaseHistoryByInvId = new Map();
  for (const m of movements) {
    if (m.type !== 'purchase_in' || !m.inventoryItemId || !(Number(m.unitCost) > 0)) continue;
    if (!purchaseHistoryByInvId.has(m.inventoryItemId)) purchaseHistoryByInvId.set(m.inventoryItemId, []);
    purchaseHistoryByInvId.get(m.inventoryItemId).push({
      unitCost: roundLYD(Number(m.unitCost), 3),
      date: m.date || String(m.createdAt || '').slice(0, 10),
    });
  }

  const products = menuItems.map((p) => {
    const priceLYD = roundLYD(clampNonNegative(p.price), 3);
    const hasUnitCost = p.unitCost !== null && p.unitCost !== undefined && Number(p.unitCost) > 0;
    const unitCostLYD = hasUnitCost ? roundLYD(clampNonNegative(p.unitCost), 3) : null;
    const contributionMarginLYD = hasUnitCost ? subLYD(priceLYD, unitCostLYD) : null;
    const contributionMarginPct = hasUnitCost && priceLYD > 0 ? pctLYD(contributionMarginLYD, priceLYD, 2) : null;

    const d1 = demandById.get(p.id) || { unitsSold: 0, ordersCount: 0, revenueLYD: 0 };
    const d2 = demandByName.get(String(p.name || '').trim()) || { unitsSold: 0, ordersCount: 0, revenueLYD: 0 };
    const unitsSold = roundLYD(d1.unitsSold + d2.unitsSold, 3);
    const ordersCount = d1.ordersCount + d2.ordersCount;
    const revenueLYD = addLYD(d1.revenueLYD, d2.revenueLYD);

    // تتبّع تغيّر التكلفة أو السعر (إن وُجدت بيانات تاريخية في الوصفة أو priceHistory/costHistory)
    let costTrend = 'unknown';
    let costDeltaLYD = null;
    let priceDeltaLYD = null;
    const costNotes = [];

    if (Array.isArray(p.costHistory) && p.costHistory.length >= 2) {
      const latest = roundLYD(Number(p.costHistory[0].unitCost ?? p.costHistory[0]), 3);
      const prev = roundLYD(Number(p.costHistory[1].unitCost ?? p.costHistory[1]), 3);
      costDeltaLYD = subLYD(latest, prev);
      costTrend = costDeltaLYD > 0 ? 'rising' : costDeltaLYD < 0 ? 'falling' : 'stable';
      if (costDeltaLYD > 0) costNotes.push(`ارتفعت تكلفة الوحدة بمقدار +${formatLYD(costDeltaLYD, 3, 3)} د.ل`);
      else if (costDeltaLYD < 0) costNotes.push(`انخفضت تكلفة الوحدة بمقدار ${formatLYD(costDeltaLYD, 3, 3)} د.ل`);
    } else if (Array.isArray(p.recipe) && p.recipe.length > 0) {
      let recipeDelta = 0;
      let observedAny = false;
      for (const r of p.recipe) {
        const hist = purchaseHistoryByInvId.get(r.inventoryItemId);
        if (hist && hist.length >= 2) {
          observedAny = true;
          const diff = subLYD(hist[0].unitCost, hist[1].unitCost);
          recipeDelta = addLYD(recipeDelta, mulLYD(diff, Number(r.qtyPerUnit) || 0));
        }
      }
      if (observedAny) {
        costDeltaLYD = roundLYD(recipeDelta, 3);
        costTrend = costDeltaLYD > 0 ? 'rising' : costDeltaLYD < 0 ? 'falling' : 'stable';
        if (costDeltaLYD > 0) costNotes.push(`ارتفعت تكلفة مكونات الوصفة بمقدار +${formatLYD(costDeltaLYD, 3, 3)} د.ل للوحدة`);
        else if (costDeltaLYD < 0) costNotes.push(`انخفضت تكلفة مكونات الوصفة بمقدار ${formatLYD(costDeltaLYD, 3, 3)} د.ل للوحدة`);
      }
    }

    if (Array.isArray(p.priceHistory) && p.priceHistory.length >= 2) {
      const latestP = roundLYD(Number(p.priceHistory[0].price ?? p.priceHistory[0]), 3);
      const prevP = roundLYD(Number(p.priceHistory[1].price ?? p.priceHistory[1]), 3);
      priceDeltaLYD = subLYD(latestP, prevP);
    }

    // قاعدة الأهلية الصارمة للتسويق: لا نختار منتجاً خاسراً أبداً مهما ارتفعت مبيعاته
    let eligibleForMarketing = false;
    let ineligibleReason = null;
    let marketingScore = 0;

    if (p.isActive === false) {
      ineligibleReason = 'المنتج غير نشط حالياً في المتجر';
    } else if (priceLYD <= 0) {
      ineligibleReason = 'سعر البيع غير محدد';
    } else if (!hasUnitCost) {
      ineligibleReason = 'تكلفة الوحدة غير مسجّلة — يجب إدخال التكلفة قبل الترويج لتجنب التسويق لمنتج خاسر';
    } else if (contributionMarginLYD <= 0) {
      ineligibleReason = `المنتج يحقق خسارة/هامش صفري (${formatLYD(contributionMarginLYD, 3, 3)} د.ل للقطعة) — يُمنع الترويج له قبل تعديل السعر أو التكلفة`;
    } else if (contributionMarginPct < 15) {
      ineligibleReason = `هامش المساهمة ضعيف جداً (${contributionMarginPct}%) ولا يتحمل تكلفة الإعلانات الممولة`;
    } else {
      eligibleForMarketing = true;
      // درجة حتمية تجمع قوة الهامش (حتى 60 نقطة) مع إثبات الطلب الفعلي (حتى 40 نقطة)
      const marginScore = Math.min(60, Math.round(contributionMarginPct * 1.2));
      const demandScore = Math.min(40, ordersCount * 8);
      marketingScore = Math.min(100, marginScore + demandScore);
      if (costTrend === 'rising') marketingScore = Math.max(10, marketingScore - 10);
    }

    return {
      id: p.id,
      name: p.name,
      category: p.category || 'عام',
      priceLYD,
      unitCostLYD,
      contributionMarginLYD,
      contributionMarginPct,
      unitsSold,
      ordersCount,
      revenueLYD,
      costTrend,
      costDeltaLYD,
      priceDeltaLYD,
      costNotes,
      eligibleForMarketing,
      ineligibleReason,
      marketingScore,
    };
  });

  const recommendedProducts = products
    .filter((p) => p.eligibleForMarketing)
    .sort((a, b) => b.marketingScore - a.marketingScore || b.contributionMarginLYD - a.contributionMarginLYD);

  const lossMakingProducts = products
    .filter((p) => p.contributionMarginLYD !== null && p.contributionMarginLYD <= 0)
    .sort((a, b) => b.revenueLYD - a.revenueLYD);

  const missingCostProducts = products.filter((p) => p.unitCostLYD === null && p.priceLYD > 0);
  const risingCostProducts = products.filter((p) => p.costTrend === 'rising');
  const slowMovingProfitable = recommendedProducts.filter((p) => p.ordersCount <= 1);

  return {
    totalProducts: products.length,
    recommendedProducts,
    lossMakingProducts,
    missingCostProducts,
    risingCostProducts,
    slowMovingProfitable,
    products,
  };
}

/**
 * ثالثاً: بناء خطة التسويق الأسبوعية القابلة للتعديل مع توضيح الافتراضات ومؤشرات النجاح
 */
export function buildWeeklyMarketingPlan(state, { budgetLYD = null, city = null, season = 'general' } = {}) {
  const sector = getSectorConfig(state?.businessSector);
  const fin = computeFinancialSummary(state || {});
  const prodAnalysis = analyzeProductsForMarketing(state);
  const campAnalysis = analyzeCampaigns(state);
  const customers = buildCustomerDirectory(state || {});

  const topProd = prodAnalysis.recommendedProducts[0] || null;
  const targetCity = String(city || 'طرابلس').trim();
  const inactiveCount = customers.filter((c) => c.segment === 'inactive').length;
  const repeatCount = customers.filter((c) => c.segment === 'repeat' || c.segment === 'vip').length;
  const repeatRatePct = customers.length > 0 ? pctLYD(repeatCount, customers.length, 1) : 0;

  // اختيار القناة الأنسب بناءً على بيانات الحملات المربحة أولاً، ثم افتراضي السوق الليبي حسب القطاع
  const bestTrackedChannel = campAnalysis.channelPerformance.find((ch) => ch.roas !== null && ch.roas >= 2);
  const sectorChannelMap = {
    food: 'فيسبوك + واتساب (مجموعات الأحياء وإعادة استهداف الزبائن)',
    fashion: 'إنستغرام + فيسبوك ريلز',
    preorder: 'تيك توك + إنستغرام + تيليجرام/واتساب',
    gifts: 'إنستغرام + فيسبوك (إعلانات رسائل)',
    services: 'إنستغرام + فيسبوك (حجز مواعيد)',
    repairs: 'فيسبوك (استهداف محلي حسب المدينة) + واتساب',
    custom: 'فيسبوك + واتساب',
  };
  const recommendedChannel = bestTrackedChannel
    ? `${bestTrackedChannel.channel} (الأعلى عائداً في سجل حملاتك بـ ROAS ${bestTrackedChannel.roas}x)`
    : (sectorChannelMap[sector.id] || 'فيسبوك + واتساب');

  const audienceBySector = {
    food: `العائلات والأمهات والموظفات في ${targetCity} (22–50 سنة) الباحثات عن ضيافة وطعام بيتي مضمون`,
    fashion: `السيدات والشابات في ${targetCity} المهتمات بالأزياء والتفصيل والمناسبات`,
    preorder: `المتسوقون أونلاين في ${targetCity} المهتمون بالمنتجات المستوردة بأسعار واضحة`,
    gifts: `الباحثون عن هدايا ومناسبات وأعراس في ${targetCity}`,
    services: `العملاء المحليون في ${targetCity} الباحثون عن خدمات احترافية بالحجز المسبق`,
    repairs: `أصحاب المنازل والأجهزة في ${targetCity} الباحثون عن صيانة موثوقة وسريعة`,
    custom: `العملاء المهتمون بمنتجات «${state?.storeName || 'المشروع'}» في ${targetCity}`,
  };
  const targetAudience = audienceBySector[sector.id] || audienceBySector.custom;

  // اقتراح ميزانية أسبوعية قابلة للتعديل مع توضيح الافتراضات صراحةً
  const hasCustomBudget = budgetLYD !== null && budgetLYD !== undefined && Number.isFinite(Number(budgetLYD)) && Number(budgetLYD) > 0;
  const revenueBasedWeeklyBudget = fin.netRevenue > 0 ? roundLYD(Math.max(30, Math.min(500, fin.netRevenue * 0.08 / 4)), 3) : 60;
  const suggestedBudgetLYD = hasCustomBudget ? roundLYD(clampNonNegative(budgetLYD), 3) : revenueBasedWeeklyBudget;
  const minBudgetLYD = roundLYD(Math.max(20, mulLYD(suggestedBudgetLYD, 0.5)), 3);
  const maxBudgetLYD = roundLYD(mulLYD(suggestedBudgetLYD, 2), 3);

  // سقف تكلفة اكتساب العميل الآمن (لا يتجاوز 50% من هامش المساهمة للقطعة)
  const maxSafeCacLYD = topProd && topProd.contributionMarginLYD > 0
    ? roundLYD(mulLYD(topProd.contributionMarginLYD, 0.5), 3)
    : null;

  const assumedCacForEstimateLYD = campAnalysis.blendedCacLYD || (maxSafeCacLYD || 12);
  const estimatedOrdersRangeLow = assumedCacForEstimateLYD > 0 ? Math.max(1, Math.floor((suggestedBudgetLYD / assumedCacForEstimateLYD) * 0.7)) : 0;
  const estimatedOrdersRangeHigh = assumedCacForEstimateLYD > 0 ? Math.max(estimatedOrdersRangeLow, Math.ceil((suggestedBudgetLYD / assumedCacForEstimateLYD) * 1.2)) : 0;

  const budgetAssumptions = [
    hasCustomBudget
      ? `تم بناء الخطة على الميزانية التي أدخلتها (${formatLYD(suggestedBudgetLYD, 3, 3)} د.ل/أسبوع).`
      : (fin.netRevenue > 0
        ? `تم اقتراح ميزانية تعادل ~8% من صافي الإيرادات مقسّمة أسبوعياً (${formatLYD(suggestedBudgetLYD, 3, 3)} د.ل/أسبوع).`
        : `لا توجد إيرادات كافية بعد، لذا تم اقتراح ميزانية اختبارية محافظة (${formatLYD(suggestedBudgetLYD, 3, 3)} د.ل/أسبوع) لتقليل المخاطرة.`),
    campAnalysis.blendedCacLYD
      ? `تقدير الطلبات المتوقعة (${estimatedOrdersRangeLow}–${estimatedOrdersRangeHigh} طلبية) مبني على متوسط CAC الفعلي السابق (${formatLYD(campAnalysis.blendedCacLYD, 3, 3)} د.ل).`
      : `تقدير الطلبات (${estimatedOrdersRangeLow}–${estimatedOrdersRangeHigh} طلبية) افتراض استرشادي بمتوسط تكلفة اكتساب ${formatLYD(assumedCacForEstimateLYD, 3, 3)} د.ل — يجب تحديثه بعد أول حملة فعلية.`,
    'هذه الأرقام تقديرات تخطيطية قابلة للتعديل وليست ضماناً للمبيعات.',
  ];

  const heroProductName = topProd ? topProd.name : 'المنتج المؤهّل الأعلى هامشاً';
  const heroPrice = topProd ? topProd.priceLYD : 50;

  const weeklySchedule = [
    {
      day: 'الأحد',
      channel: 'ريلز / تيك توك / فيسبوك',
      goal: 'جذب الانتباه وبناء الثقة',
      task: topProd
        ? `تصوير فيديو 20–30 ثانية لتجهيز «${topProd.name}» وإبراز الجودة والسعر الواضح (${formatLYD(topProd.priceLYD)} د.ل).`
        : 'أدخل تكلفة منتجاتك أولاً في المتجر أو الحاسبة لتحديد أفضل منتج للتركيز عليه هذا الأسبوع.',
    },
    {
      day: 'الثلاثاء',
      channel: 'واتساب / CRM',
      goal: 'مبيعات بتكلفة إعلان صفر',
      task: inactiveCount > 0
        ? `مراسلة ${Math.min(10, inactiveCount)} عملاء غير نشطين (>30 يوماً) بعرض باقة أو هدية تغليف (بعد موافقتك اليدوية).`
        : 'مشاركة تقييم زبونة حقيقية أو صورة طلبية مسلّمة مع رابط المتجر.',
    },
    {
      day: 'الخميس',
      channel: recommendedChannel,
      goal: 'تحويل رسائل إلى طلبيات',
      task: `إطلاق إعلان مموّل بميزانية ${formatLYD(suggestedBudgetLYD, 3, 3)} د.ل على «${heroProductName}» بزاوية الهدية أو الدفعة المحدودة داخل ${targetCity}.`,
    },
    {
      day: 'السبت',
      channel: 'مراجعة الأداء (داخل المنصة)',
      goal: 'قياس ROAS وCAC والربح الصافي',
      task: 'تسجيل الإنفاق والرسائل والطلبات المنسوبة للحملة ومقارنة الربح الصافي بالتوقعات قبل زيادة الميزانية.',
    },
  ];

  const adIdeas = topProd
    ? ['gift', 'scarcity', 'bundle'].map((angle) => ({
        angle,
        label: angle === 'gift' ? 'زاوية الهدية بدل الخصم' : angle === 'scarcity' ? 'زاوية الدفعة المحدودة' : 'زاوية باقة التوفير',
        productName: topProd.name,
        copy: generateSmartLibyanAd({
          brandName: state?.storeName || 'مشروعنا',
          projectType: sector.id,
          productName: topProd.name,
          price: topProd.priceLYD,
          audience: targetAudience,
          goal: 'messages',
          angle,
          city: targetCity,
          season,
        }),
        requiresManualApproval: true,
      }))
    : [];

  const kpis = [
    {
      id: 'kpi_max_cac',
      label: 'الحد الأقصى الآمن لتكلفة العميل (CAC)',
      target: maxSafeCacLYD !== null ? `أقل من ${formatLYD(maxSafeCacLYD, 3, 3)} د.ل` : 'يُحدد بعد إدخال تكلفة المنتج',
      reason: 'لضمان بقاء ربح صافي بعد تغطية تكلفة البضاعة والإعلان.',
    },
    {
      id: 'kpi_roas',
      label: 'العائد المستهدف على الإنفاق (ROAS)',
      target: topProd && topProd.contributionMarginPct > 0
        ? `أعلى من ${roundLYD(Math.max(2, 100 / Math.max(15, topProd.contributionMarginPct) * 1.5), 2)}x`
        : 'أعلى من 3.0x (مبدئياً)',
      reason: 'محسوب بحيث يغطي تكلفة البضاعة والإنفاق الإعلاني مع هامش ربح حقيقي.',
    },
    {
      id: 'kpi_lead_conv',
      label: 'معدل تحويل الرسائل إلى طلبيات',
      target: '15% – 25% على الأقل',
      reason: 'يميز بين مشكلة في الإعلان نفسه ومشكلة في سرعة الرد وإغلاق البيع.',
    },
    {
      id: 'kpi_repeat',
      label: 'نسبة تكرار الشراء الحالية',
      target: `${repeatRatePct}% حالياً (الهدف ≥ 25%)`,
      reason: 'رفع التكرار يخفض اعتماد المشروع على الإعلانات الممولة.',
    },
  ];

  return {
    sectorId: sector.id,
    sectorName: sector.name,
    city: targetCity,
    season,
    heroProduct: topProd,
    targetAudience,
    recommendedChannel,
    budget: {
      suggestedBudgetLYD,
      minBudgetLYD,
      maxBudgetLYD,
      adjustable: true,
      assumptions: budgetAssumptions,
    },
    weeklySchedule,
    adIdeas,
    kpis,
    customerContext: {
      totalCustomers: customers.length,
      repeatCount,
      repeatRatePct,
      inactiveCount,
    },
  };
}

/**
 * رابعاً وخامساً: توليد توصيات منضبطة غير مكررة ومدعومة بالأدلة الرقمية مع دعم القبول/الرفض/التأجيل
 */
export function buildMarketingRecommendations(
  state,
  { campaignAnalysis = null, productAnalysis = null, weeklyPlan = null, refDate = todayISO(), syncState = true } = {}
) {
  const cAnalysis = campaignAnalysis || analyzeCampaigns(state);
  const pAnalysis = productAnalysis || analyzeProductsForMarketing(state);
  const wPlan = weeklyPlan || buildWeeklyMarketingPlan(state);

  const generated = [];

  // 1. تحذير فوري من الحملات غير المربحة (هامش سلبي أو خسارة صافية)
  for (const camp of cAnalysis.campaigns) {
    if (camp.verdict === 'unprofitable') {
      generated.push({
        dedupeKey: `stop_unprofitable_campaign:${camp.id}`,
        category: 'campaign_risk',
        priority: 100,
        title: `أوقف أو أعد هيكلة حملة «${camp.name}» — غير مربحة رغم الإيراد`,
        summary: camp.contributionMarginPct !== null && camp.contributionMarginPct <= 0
          ? `الحملة تحقق هامش مساهمة سلبياً/صفرياً (${camp.contributionMarginPct}%)؛ زيادة الإنفاق ستضاعف الخسارة.`
          : `بعد خصم التكلفة التقديرية والإنفاق (${formatLYD(camp.spendLYD, 3, 3)} د.ل)، صافي الحملة سالب (${formatLYD(camp.estimatedNetProfitLYD, 3, 3)} د.ل).`,
        actionText: 'راجع تسعير المنتج المستهدف أو أوقف الإعلان مؤقتاً حتى يصبح هامش المساهمة موجباً.',
        evidence: [
          { label: 'الإنفاق', value: `${formatLYD(camp.spendLYD, 3, 3)} د.ل` },
          { label: 'الإيراد المنسوب', value: `${formatLYD(camp.revenueLYD, 3, 3)} د.ل` },
          { label: 'هامش المساهمة', value: camp.contributionMarginPct !== null ? `${camp.contributionMarginPct}%` : 'غير متوفر' },
          { label: 'الربح الصافي التقديري', value: camp.estimatedNetProfitLYD !== null ? `${formatLYD(camp.estimatedNetProfitLYD, 3, 3)} د.ل` : 'غير محدد' },
        ],
      });
    } else if (camp.verdict === 'insufficient_data') {
      generated.push({
        dedupeKey: `complete_campaign_data:${camp.id}`,
        category: 'data_quality',
        priority: 82,
        title: `أكمل البيانات الناقصة لحملة «${camp.name}»`,
        summary: `لا يمكن حساب CAC أو ROAS بدقة بسبب نقص: ${camp.missingData.join('، ')}.`,
        actionText: 'سجّل الإنفاق الفعلي وعدد الرسائل والطلبات المنسوبة للحملة للحصول على تقييم دقيق.',
        evidence: [
          { label: 'الإنفاق', value: `${formatLYD(camp.spendLYD, 3, 3)} د.ل` },
          { label: 'الطلبات المنسوبة', value: String(camp.orders) },
          { label: 'العملاء المحتملون', value: String(camp.leads) },
        ],
      });
    }
  }

  // 2. منع الترويج للمنتجات الخاسرة حتى لو ارتفعت مبيعاتها
  for (const lp of pAnalysis.lossMakingProducts.slice(0, 2)) {
    generated.push({
      dedupeKey: `reprice_loss_product:${lp.id}`,
      category: 'product_pricing',
      priority: 96,
      title: `لا تسوّق لـ «${lp.name}» قبل إصلاح السعر — يحقق خسارة`,
      summary: `سعر البيع (${formatLYD(lp.priceLYD, 3, 3)} د.ل) أقل من أو يساوي تكلفة الوحدة (${formatLYD(lp.unitCostLYD, 3, 3)} د.ل)، لذا تم استبعاده تلقائياً من خطة الإعلانات.`,
      actionText: 'ارفع السعر في حاسبة التسعير أو خفّض تكلفة المكونات ليصبح هامش المساهمة ≥ 30%.',
      evidence: [
        { label: 'سعر البيع', value: `${formatLYD(lp.priceLYD, 3, 3)} د.ل` },
        { label: 'تكلفة الوحدة', value: `${formatLYD(lp.unitCostLYD, 3, 3)} د.ل` },
        { label: 'هامش المساهمة', value: `${formatLYD(lp.contributionMarginLYD, 3, 3)} د.ل` },
        { label: 'المبيعات المسجّلة', value: `${formatLYD(lp.revenueLYD, 3, 3)} د.ل` },
      ],
    });
  }

  // 3. تنبيه المنتجات ذات التكلفة المرتفعة مؤخراً
  for (const rp of pAnalysis.risingCostProducts.slice(0, 2)) {
    generated.push({
      dedupeKey: `review_rising_cost:${rp.id}`,
      category: 'cost_alert',
      priority: 88,
      title: `راجع هامش «${rp.name}» بعد ارتفاع تكلفة المكونات`,
      summary: `ارتفعت تكلفة الوحدة بمقدار +${formatLYD(rp.costDeltaLYD, 3, 3)} د.ل مقارنة بآخر شراء سابق، مما يقلّص ربحك الفعلي من الإعلانات.`,
      actionText: 'حدّث السعر أو استخدم باقة مجمّعة لحماية هامش الربح قبل إطلاق حملة جديدة.',
      evidence: [
        { label: 'تغير التكلفة', value: `+${formatLYD(rp.costDeltaLYD, 3, 3)} د.ل` },
        { label: 'هامش المساهمة الحالي', value: rp.contributionMarginPct !== null ? `${rp.contributionMarginPct}%` : 'غير متوفر' },
      ],
    });
  }

  // 4. أفضل منتج مؤهّل للتسويق هذا الأسبوع
  if (pAnalysis.recommendedProducts.length > 0) {
    const best = pAnalysis.recommendedProducts[0];
    generated.push({
      dedupeKey: `promote_top_product:${best.id}`,
      category: 'growth_opportunity',
      priority: 85,
      title: `ركّز ميزانية الأسبوع على «${best.name}»`,
      summary: `يجمع بين هامش مساهمة قوي (${best.contributionMarginPct}% / ${formatLYD(best.contributionMarginLYD, 3, 3)} د.ل للقطعة) ومناسبة تامة للإعلانات عبر ${wPlan.recommendedChannel}.`,
      actionText: `خصّص ميزانية اختبارية ${formatLYD(wPlan.budget.suggestedBudgetLYD, 3, 3)} د.ل وتابع أن يبقى CAC أقل من ${formatLYD(mulLYD(best.contributionMarginLYD, 0.5), 3, 3)} د.ل.`,
      evidence: [
        { label: 'هامش المساهمة', value: `${formatLYD(best.contributionMarginLYD, 3, 3)} د.ل (${best.contributionMarginPct}%)` },
        { label: 'الطلبات المسجّلة', value: String(best.ordersCount) },
        { label: 'درجة الجاهزية', value: `${best.marketingScore}/100` },
      ],
    });
  } else if (pAnalysis.missingCostProducts.length > 0) {
    generated.push({
      dedupeKey: 'add_missing_product_costs',
      category: 'data_quality',
      priority: 84,
      title: `أدخل تكلفة ${pAnalysis.missingCostProducts.length} منتجات لتحديد الأنسب للتسويق`,
      summary: 'النظام لا يوصي بالترويج لمنتجات مجهولة التكلفة حتى لا تنفق إعلانات على منتج هامشه ضعيف أو خاسر.',
      actionText: 'أدخل تكلفة الوحدة أو اربط وصفة المكونات من تبويب المتجر والتسعير.',
      evidence: [
        { label: 'منتجات بدون تكلفة', value: String(pAnalysis.missingCostProducts.length) },
        { label: 'إجمالي المنتجات', value: String(pAnalysis.totalProducts) },
      ],
    });
  }

  // 5. استعادة العملاء غير النشطين بدون تكلفة إعلانات
  if (wPlan.customerContext.inactiveCount > 0) {
    generated.push({
      dedupeKey: 'reactivate_inactive_customers',
      category: 'retention',
      priority: 76,
      title: `أعد تنشيط ${wPlan.customerContext.inactiveCount} عملاء غير نشطين (>30 يوماً)`,
      summary: 'التواصل اليدوي الودّي مع عملاء سابقين يحقق مبيعات بتكلفة استحواذ صفر مقارنة بالإعلانات الممولة.',
      actionText: 'اختر قالب استعادة العملاء من تبويب القوالب وأرسله يدوياً بعد مراجعتك.',
      evidence: [
        { label: 'عملاء غير نشطين', value: String(wPlan.customerContext.inactiveCount) },
        { label: 'معدل التكرار الحالي', value: `${wPlan.customerContext.repeatRatePct}%` },
      ],
    });
  }

  // دمج غير مكرر مع السجل المحفوظ (Deduplication by dedupeKey) مع الحفاظ على قرارات المستخدم
  const existingStore = state?.marketingCoach && Array.isArray(state.marketingCoach.recommendations)
    ? state.marketingCoach.recommendations
    : [];
  const existingByKey = new Map();
  for (const rec of existingStore) {
    if (rec && rec.dedupeKey && !existingByKey.has(rec.dedupeKey)) {
      existingByKey.set(rec.dedupeKey, rec);
    }
  }

  const mergedByKey = new Map(existingByKey);
  const nowIso = new Date().toISOString();

  for (const item of generated) {
    const prev = mergedByKey.get(item.dedupeKey);
    if (prev) {
      // إذا كانت مؤجلة وانتهى وقت التأجيل تعود إلى pending؛ وإلا نحتفظ بقرار المستخدم (accepted/rejected/snoozed)
      let status = prev.status || 'pending';
      let snoozeUntil = prev.snoozeUntil || null;
      if (status === 'snoozed' && snoozeUntil && String(snoozeUntil).slice(0, 10) <= String(refDate).slice(0, 10)) {
        status = 'pending';
        snoozeUntil = null;
      }
      mergedByKey.set(item.dedupeKey, {
        ...prev,
        title: item.title,
        summary: item.summary,
        actionText: item.actionText,
        priority: item.priority,
        category: item.category,
        evidence: item.evidence,
        status,
        snoozeUntil,
        requiresUserApproval: true,
        updatedAt: nowIso,
      });
    } else {
      mergedByKey.set(item.dedupeKey, {
        id: generateUUID(),
        dedupeKey: item.dedupeKey,
        category: item.category,
        priority: item.priority,
        title: item.title,
        summary: item.summary,
        actionText: item.actionText,
        evidence: item.evidence,
        status: 'pending',
        snoozeUntil: null,
        decisionAt: null,
        decisionNote: '',
        outcome: null,
        requiresUserApproval: true,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    }
  }

  const recommendations = [...mergedByKey.values()].sort((a, b) => (b.priority || 0) - (a.priority || 0));

  if (syncState && state && typeof state === 'object') {
    state.marketingCoach = {
      ...(state.marketingCoach || {}),
      recommendations,
      lastAnalyzedAt: nowIso,
    };
  }

  return recommendations;
}

/**
 * تسجيل قرار المستخدم على توصية (قبول / رفض / تأجيل) أو تسجيل نتيجة فعلية
 * - لا يحذف أي بيانات حملة عند رفض التوصية أبداً
 * - لا ينفّذ أي نشر إعلان أو إرسال رسالة تلقائياً
 */
export function updateRecommendationDecision(
  state,
  { id = null, dedupeKey = null, status = 'pending', snoozeDays = 7, note = '', outcome = null } = {}
) {
  const allowedStatuses = ['pending', 'accepted', 'rejected', 'snoozed'];
  if (!allowedStatuses.includes(status)) {
    throw new Error('حالة القرار غير صالحة (المسموح: accepted, rejected, snoozed, pending)');
  }
  state.marketingCoach = state.marketingCoach || { recommendations: [], budgetOverrideLYD: null, lastAnalyzedAt: null };
  state.marketingCoach.recommendations = Array.isArray(state.marketingCoach.recommendations)
    ? state.marketingCoach.recommendations
    : [];

  let rec = state.marketingCoach.recommendations.find(
    (r) => (id && r.id === id) || (dedupeKey && r.dedupeKey === dedupeKey)
  );
  if (!rec) {
    // توليد التوصيات أولاً في حال لم تكن مخزنة بعد في الجلسة
    buildMarketingRecommendations(state, { syncState: true });
    rec = state.marketingCoach.recommendations.find(
      (r) => (id && r.id === id) || (dedupeKey && r.dedupeKey === dedupeKey)
    );
  }
  if (!rec) throw new Error('التوصية غير موجودة');

  const nowIso = new Date().toISOString();
  rec.status = status;
  rec.decisionAt = nowIso;
  rec.decisionNote = String(note || '').trim().slice(0, 240);
  rec.snoozeUntil = status === 'snoozed' ? addDaysISO(todayISO(), Math.max(1, Math.min(90, parseInt(snoozeDays, 10) || 7))) : null;
  rec.updatedAt = nowIso;

  if (outcome && typeof outcome === 'object') {
    rec.outcome = {
      actualSpendLYD: outcome.actualSpendLYD != null ? roundLYD(clampNonNegative(outcome.actualSpendLYD), 3) : null,
      actualRevenueLYD: outcome.actualRevenueLYD != null ? roundLYD(clampNonNegative(outcome.actualRevenueLYD), 3) : null,
      actualOrders: outcome.actualOrders != null ? Math.max(0, parseInt(outcome.actualOrders, 10) || 0) : null,
      note: String(outcome.note || '').trim().slice(0, 240),
      recordedAt: nowIso,
    };
  }

  appendAudit(state, {
    action: 'MARKETING_RECOMMENDATION_DECISION',
    entityType: 'marketing_recommendation',
    entityId: rec.id,
    details: `${rec.dedupeKey} -> ${status}${rec.snoozeUntil ? ` حتى ${rec.snoozeUntil}` : ''}`,
  });

  return rec;
}

/**
 * رابعاً: تقرير التعلم من النتائج (بشفافية كاملة: مقارنة رقمية حتمية وليست ML تلقائي)
 */
export function buildLearningReport(state, campaignAnalysis = null) {
  const cAnalysis = campaignAnalysis || analyzeCampaigns(state);
  const recs = Array.isArray(state?.marketingCoach?.recommendations) ? state.marketingCoach.recommendations : [];

  const comparedCampaigns = cAnalysis.campaigns
    .filter((c) => c.variance && c.variance.hasExpectations)
    .map((c) => ({
      id: c.id,
      name: c.name,
      date: c.date,
      actualRevenueLYD: c.revenueLYD,
      revenueDiffLYD: c.variance.revenueDiffLYD,
      actualOrders: c.orders,
      ordersDiff: c.variance.ordersDiff,
      actualRoas: c.roas,
      roasDiff: c.variance.roasDiff,
      metRevenueGoal: c.variance.revenueDiffLYD !== null ? c.variance.revenueDiffLYD >= 0 : null,
    }));

  const stats = {
    totalRecommendations: recs.length,
    pending: recs.filter((r) => r.status === 'pending').length,
    accepted: recs.filter((r) => r.status === 'accepted').length,
    rejected: recs.filter((r) => r.status === 'rejected').length,
    snoozed: recs.filter((r) => r.status === 'snoozed').length,
    withRecordedOutcome: recs.filter((r) => Boolean(r.outcome)).length,
  };

  return {
    isAutomatedML: false,
    learningModeNote: 'يعتمد مدرب التسويق على مقارنة رقمية حتمية بين التوقعات والنتائج الفعلية وسجل قراراتك السابقة، ولا يستخدم تعلماً آلياً تلقائياً (Machine Learning).',
    campaignsComparedCount: comparedCampaigns.length,
    comparedCampaigns,
    recommendationStats: stats,
    history: recs.map((r) => ({
      id: r.id,
      dedupeKey: r.dedupeKey,
      title: r.title,
      status: r.status,
      snoozeUntil: r.snoozeUntil,
      decisionAt: r.decisionAt,
      decisionNote: r.decisionNote,
      outcome: r.outcome,
    })),
  };
}

/**
 * الحزمة الكاملة لمدرب التسويق الذكي (STEP 50)
 */
export function buildMarketingCoachBundle(state, { budgetLYD = null, city = null, season = 'general', refDate = todayISO(), syncState = true } = {}) {
  const effectiveBudget = budgetLYD !== null && budgetLYD !== undefined && Number.isFinite(Number(budgetLYD)) && Number(budgetLYD) > 0
    ? roundLYD(clampNonNegative(budgetLYD), 3)
    : (state?.marketingCoach?.budgetOverrideLYD ?? null);

  if (syncState && state && typeof state === 'object' && budgetLYD !== null && budgetLYD !== undefined && Number.isFinite(Number(budgetLYD)) && Number(budgetLYD) > 0) {
    state.marketingCoach = {
      ...(state.marketingCoach || { recommendations: [] }),
      budgetOverrideLYD: effectiveBudget,
    };
  }

  const campaignAnalysis = analyzeCampaigns(state);
  const productAnalysis = analyzeProductsForMarketing(state);
  const weeklyPlan = buildWeeklyMarketingPlan(state, { budgetLYD: effectiveBudget, city, season });
  const recommendations = buildMarketingRecommendations(state, {
    campaignAnalysis,
    productAnalysis,
    weeklyPlan,
    refDate,
    syncState,
  });
  const learningReport = buildLearningReport(state, campaignAnalysis);

  return {
    generatedAt: new Date().toISOString(),
    requiresManualApprovalNote: 'جميع التوصيات والأفكار الإعلانية استشارية فقط — لا يتم نشر أي إعلان أو إرسال أي رسالة دون موافقتك وتنفيذك اليدوي.',
    campaignAnalysis,
    productAnalysis,
    weeklyPlan,
    recommendations,
    learningReport,
  };
}
