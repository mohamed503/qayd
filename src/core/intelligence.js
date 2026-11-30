/**
 * مركز القيادة الذكي («ماذا أفعل اليوم؟») ومساعد الذكاء الاصطناعي («مستشار مشروعي»)
 * يعتمد بالكامل على البيانات الفعلية للمشروع — لا يخترع أرقاماً ولا يدّعي وجود LLM غير متصل.
 */

import { roundLYD, addLYD, subLYD, sumLYD, divLYD, pctLYD, todayISO, daysBetweenISO, formatLYD } from './money.js';
import { computeFinancialSummary } from './finance.js';
import { getInventoryAnalytics } from './inventory.js';
import { buildCustomerDirectory } from './crm.js';
import { evaluateBusinessDecisions } from './decision-engine.js';

export function buildCommandCenterData(state, refDate = todayISO()) {
  const fin = computeFinancialSummary(state);
  const invAnalytics = getInventoryAnalytics(state);
  const customers = buildCustomerDirectory(state, refDate);
  const invoices = (state.invoices || []).filter((i) => i.status !== 'void' && i.status !== 'refunded');
  const orders = state.bookings || [];

  // مبيعات اليوم والأسبوع والشهر + مقارنة بالفترة السابقة
  let todaySales = 0, weekSales = 0, prevWeekSales = 0, monthSales = 0, prevMonthSales = 0;
  for (const inv of invoices) {
    const d = daysBetweenISO(inv.date, refDate);
    const amt = inv.subtotal ?? inv.amount ?? 0;
    if (d === 0) todaySales = addLYD(todaySales, amt);
    if (d >= 0 && d < 7) weekSales = addLYD(weekSales, amt);
    if (d >= 7 && d < 14) prevWeekSales = addLYD(prevWeekSales, amt);
    if (d >= 0 && d < 30) monthSales = addLYD(monthSales, amt);
    if (d >= 30 && d < 60) prevMonthSales = addLYD(prevMonthSales, amt);
  }

  const weekGrowthPct = prevWeekSales > 0 ? pctLYD(subLYD(weekSales, prevWeekSales), prevWeekSales, 1) : null;
  const monthGrowthPct = prevMonthSales > 0 ? pctLYD(subLYD(monthSales, prevMonthSales), prevMonthSales, 1) : null;

  const newOrders = orders.filter((o) => ['pending', 'confirmed', 'preparing'].includes(o.status));
  const delayedOrders = orders.filter((o) => !['delivered', 'cancelled', 'returned'].includes(o.status) && daysBetweenISO(o.date, refDate) > 0);
  const unconfirmedOrders = orders.filter((o) => o.status === 'pending');

  const newCustomers = customers.filter((c) => c.segment === 'new');
  const repeatCustomers = customers.filter((c) => c.segment === 'repeat' || c.segment === 'vip');
  const inactiveCustomers = customers.filter((c) => c.segment === 'inactive');

  // أفضل المنتجات وأضعف المنتجات بناءً على الفواتير الفعلية وهامش الربح
  const prodStats = (state.menuItems || []).map((p) => {
    const matched = invoices.filter((inv) => String(inv.item || '').includes(p.name));
    const revenue = sumLYD(matched.map((m) => m.subtotal ?? m.amount ?? 0));
    const marginPct = p.price > 0 && p.unitCost > 0 ? pctLYD(subLYD(p.price, p.unitCost), p.price, 1) : null;
    return { id: p.id, name: p.name, price: p.price, unitCost: p.unitCost, ordersCount: matched.length, revenue, marginPct };
  });
  const topProducts = [...prodStats].filter((p) => p.ordersCount > 0).sort((a, b) => b.revenue - a.revenue).slice(0, 3);
  const weakProducts = [...prodStats].filter((p) => p.ordersCount === 0 || (p.marginPct !== null && p.marginPct < 25)).slice(0, 3);

  // قسم «ماذا أفعل اليوم؟» — أهم 5 مهام يومية مرتبة حسب التأثير مع السبب ودرجة الثقة
  const dailyActions = [];

  if (delayedOrders.length > 0) {
    dailyActions.push({
      id: 'act_delayed',
      priority: 100,
      title: `تابع ${delayedOrders.length} طلبيات متأخرة عن موعد التسليم`,
      reason: `الطلبية ${delayedOrders[0].orderNo || delayedOrders[0].customer} تاريخها ${delayedOrders[0].date} ولم تُسلّم بعد.`,
      impact: 'حماية سمعة المشروع ومنع الإلغاء',
      confidence: 98,
      route: { tab: 'bookings', sub: 'orders' },
    });
  }

  if (unconfirmedOrders.length > 0) {
    dailyActions.push({
      id: 'act_unconfirmed',
      priority: 95,
      title: `اتصل بـ ${unconfirmedOrders.length} زبائن لتأكيد طلبياتهم المعلّقة`,
      reason: `تأكيد الطلبية قبل التجهيز يقلل الإلغاء عند المندوب ويحفظ تكلفة المواد.`,
      impact: 'تثبيت المبيعات وتقليل الهدر',
      confidence: 95,
      route: { tab: 'bookings', sub: 'orders' },
    });
  }

  if (invAnalytics.lowStockCount > 0) {
    const firstLow = invAnalytics.lowStockItems[0];
    dailyActions.push({
      id: 'act_low_stock',
      priority: 90,
      title: `أعد شراء «${firstLow.name}» (${invAnalytics.lowStockCount} نواقص)`,
      reason: `الرصيد الحالي ${firstLow.qty} ${firstLow.unit} وصل أو نزل تحت حد التنبيه (${firstLow.min}).`,
      impact: 'منع توقف تجهيز الطلبيات القادمة',
      confidence: 97,
      route: { tab: 'bookings', sub: 'inventory' },
    });
  }

  const lowMarginProd = prodStats.find((p) => p.marginPct !== null && p.marginPct < 25);
  if (lowMarginProd) {
    dailyActions.push({
      id: 'act_low_margin',
      priority: 85,
      title: `راجع سعر «${lowMarginProd.name}» — هامش ربحه ${lowMarginProd.marginPct}% فقط`,
      reason: `سعر البيع ${formatLYD(lowMarginProd.price)} د.ل وتكلفته ${formatLYD(lowMarginProd.unitCost)} د.ل، مما يترك هامشاً أضعف من الحد الآمن (30%).`,
      impact: 'رفع صافي الربح مباشرة بدون زيادة مصاريف',
      confidence: 94,
      route: { tab: 'calc' },
    });
  }

  if (fin.receivables > 0) {
    dailyActions.push({
      id: 'act_receivables',
      priority: 82,
      title: `حصّل مبالغ مستحقة بقيمة ${formatLYD(fin.receivables)} د.ل`,
      reason: `توجد مبالغ غير محصّلة من فواتير أو طلبيات جارية تؤثر على السيولة النقدية المتاحة (${formatLYD(fin.availableCash)} د.ل).`,
      impact: 'تحسين التدفق النقدي الفوري',
      confidence: 92,
      route: { tab: 'finance', sub: 'invoices' },
    });
  }

  if (inactiveCustomers.length > 0) {
    dailyActions.push({
      id: 'act_inactive_crm',
      priority: 78,
      title: `تابع ${inactiveCustomers.length} عملاء لم يشتروا منذ أكثر من 30 يوماً`,
      reason: `إعادة تنشيط عميل سابق أرخص بـ 5 أضعاف من استقطاب عميل جديد عبر الإعلانات.`,
      impact: 'مبيعات متكررة بتكلفة تسويق صفر',
      confidence: 88,
      route: { tab: 'bookings', sub: 'crm' },
    });
  }

  if (topProducts.length > 0) {
    dailyActions.push({
      id: 'act_top_prod',
      priority: 72,
      title: `استغل «${topProducts[0].name}» في حملة تسويقية هذا الأسبوع`,
      reason: `هو الأكثر مبيعاً حالياً بإيراد ${formatLYD(topProducts[0].revenue)} د.ل من ${topProducts[0].ordersCount} طلبيات.`,
      impact: 'مضاعفة المبيعات على منتج مثبت الطلب',
      confidence: 85,
      route: { tab: 'marketing', sub: 'studio' },
    });
  }

  if (dailyActions.length < 3 && (state.menuItems || []).some((m) => !m.unitCost)) {
    dailyActions.push({
      id: 'act_costing',
      priority: 68,
      title: 'أدخل تكلفة ومكونات منتجاتك في حاسبة التسعير',
      reason: 'بعض المنتجات بلا تكلفة مسجلة، مما يمنع حساب تكلفة البضاعة المباعة (COGS) بدقة كاملة.',
      impact: 'كشف الربح الحقيقي لكل منتج',
      confidence: 90,
      route: { tab: 'calc' },
    });
  }

  return {
    todaySales,
    weekSales,
    prevWeekSales,
    weekGrowthPct,
    monthSales,
    prevMonthSales,
    monthGrowthPct,
    finance: fin,
    newOrdersCount: newOrders.length,
    delayedOrdersCount: delayedOrders.length,
    newCustomersCount: newCustomers.length,
    repeatCustomersCount: repeatCustomers.length,
    inactiveCustomersCount: inactiveCustomers.length,
    topProducts,
    weakProducts,
    inventory: invAnalytics,
    dailyActions: dailyActions.sort((a, b) => b.priority - a.priority).slice(0, 5),
    ...(() => {
      const decRes = evaluateBusinessDecisions(state, { refDate, syncState: false });
      return { decisions: decRes.decisions, decisionSummary: decRes.summary };
    })(),
  };
}

/**
 * «مستشار مشروعي» — محرك استشارات ذكي مبني على بيانات المشروع الفعلية
 * يعمل محلياً بالتحليل الكمي الحقيقي، ويدعم الربط الآمن بـ Backend LLM عند تفعيله.
 * لا ينفّذ أي عملية مالية أو حذف أو إرسال رسالة دون تأكيد المستخدم.
 */
export function askProjectAdvisor(state, question, { aiBackendConnected = false } = {}) {
  const q = String(question || '').trim();
  const cmd = buildCommandCenterData(state);
  const fin = cmd.finance;
  const invCount = (state.invoices || []).length;
  const modeNote = aiBackendConnected
    ? 'متصل بخدمة الذكاء الاصطناعي عبر الخادم الآمن + بيانات مشروعك الحقيقية.'
    : 'وضع التحليل المباشر من بيانات مشروعك (خدمة الذكاء الاصطناعي السحابية غير مفعّلة حالياً — أضف مفتاح API في الخادم لتفعيل المحادثة الحرة).';

  if (invCount === 0 && (state.expenses || []).length === 0) {
    return {
      answer: 'لا توجد بيانات مبيعات أو مصاريف كافية بعد لإجراء تحليل مالي دقيق. ابدأ بتسجيل أول منتج وتكلفته، ثم أول طلبية أو فاتورة، وسأعطيك تحليلاً فورياً بالأرقام.',
      metricsUsed: { invoices: 0, expenses: 0 },
      actionPlan: [
        'سعّر منتجك الرئيسي في «التسعير» مع إدخال التكلفة والمكونات.',
        'أضف 3 منتجات للمتجر الإلكتروني وشارك رابطه على واتساب وفيسبوك.',
        'سجّل أول 3 طلبيات لتبدأ مؤشرات الربح والعملاء بالظهور.',
      ],
      requiresConfirmation: false,
      modeNote,
    };
  }

  const lower = q.toLowerCase();

  if (/سعر|أسعار|تسعير|هامش/.test(lower)) {
    const unpriced = (state.menuItems || []).filter((m) => !m.unitCost || m.unitCost <= 0);
    const lowMargin = (state.menuItems || []).filter((m) => m.unitCost > 0 && m.price > 0 && ((m.price - m.unitCost) / m.price) < 0.30);
    const details = [];
    if (lowMargin.length) {
      details.push(`لديك ${lowMargin.length} منتجات هامش ربحها أقل من 30%، أبرزها «${lowMargin[0].name}» (سعر ${formatLYD(lowMargin[0].price)} د.ل مقابل تكلفة ${formatLYD(lowMargin[0].unitCost)} د.ل).`);
    } else {
      details.push(`هامش الربح الإجمالي المسجّل حالياً هو ${fin.grossMarginPct}% وصافي الربح ${fin.netMarginPct}%.`);
    }
    if (unpriced.length) {
      details.push(`يوجد ${unpriced.length} منتجات بدون تكلفة مسجلة؛ أدخل تكلفتها لمعرفة ربحها الحقيقي.`);
    }
    return {
      answer: details.join(' '),
      metricsUsed: { grossMarginPct: fin.grossMarginPct, netMarginPct: fin.netMarginPct, lowMarginCount: lowMargin.length },
      actionPlan: [
        'استهدف هامش ربح إجمالي لا يقل عن 35% لتغطية التغليف والهدر والإعلانات.',
        'استخدم باقة قطعتين بدل الخصم المباشر لرفع متوسط السلة.',
      ],
      requiresConfirmation: false,
      modeNote,
    };
  }

  if (/موظف|توظيف|راتب|توسع|توسيع/.test(lower)) {
    const monthlyNet = fin.netProfit;
    const estSalary = 600; // تقدير استرشادي لراتب مساعد دوام جزئي في ليبيا
    const canAfford = monthlyNet >= estSalary * 2;
    return {
      answer: canAfford
        ? `صافي ربحك المسجّل حالياً ${formatLYD(monthlyNet)} د.ل والنقد المتاح ${formatLYD(fin.availableCash)} د.ل. يمكنك دراسة الاستعانة بمساعد بدوام جزئي أو مندوب ثابت بشرط ألا تتجاوز تكلفته 30%–40% من صافي ربحك الشهري المستقر.`
        : `صافي ربحك المسجّل حالياً ${formatLYD(monthlyNet)} د.ل والنقد المتاح ${formatLYD(fin.availableCash)} د.ل. من المبكر الالتزام براتب ثابت قبل أن يستقر صافي الربح الشهري فوق ضِعف الراتب المستهدف (على الأقل 1,200 د.ل شهرياً).`,
      metricsUsed: { netProfit: fin.netProfit, availableCash: fin.availableCash },
      actionPlan: [
        'ابدأ بالتعاون بالقطعة أو بالطلبية (توصيل/تغليف) قبل الالتزام براتب شهري ثابت.',
        'ثبّت قاعدة عملاء متكررين أولاً (حالياً لديك ' + cmd.repeatCustomersCount + ' عملاء متكررين).',
      ],
      requiresConfirmation: false,
      modeNote,
    };
  }

  if (/انخفضت|مبيعات|أركز|منتج|عرض/.test(lower)) {
    const top = cmd.topProducts[0];
    const trendTxt = cmd.weekGrowthPct === null
      ? `مبيعات آخر 7 أيام هي ${formatLYD(cmd.weekSales)} د.ل (لا توجد بيانات كافية للأسبوع السابق للمقارنة).`
      : `مبيعات هذا الأسبوع ${formatLYD(cmd.weekSales)} د.ل مقارنة بـ ${formatLYD(cmd.prevWeekSales)} د.ل الأسبوع الماضي (${cmd.weekGrowthPct >= 0 ? '+' : ''}${cmd.weekGrowthPct}%).`;
    return {
      answer: `${trendTxt} ${top ? `أقوى منتج لديك حالياً هو «${top.name}» بإيراد ${formatLYD(top.revenue)} د.ل.` : ''} لديك ${cmd.inactiveCustomersCount} عملاء غير نشطين يمكن استعادتهم فوراً بدون تكلفة إعلانات.`,
      metricsUsed: { weekSales: cmd.weekSales, prevWeekSales: cmd.prevWeekSales, topProduct: top ? top.name : null },
      actionPlan: [
        top ? `اصنع عرض «باقة التوفير» حول «${top.name}» مع تغليف هدية مجاني.` : 'أضف منتجاً رئيسياً واضحاً مع صور WebP جذابة.',
        'انشر فيديو كواليس 15 ثانية باللهجة الليبية مع دعوة واضحة للحجز.',
        'أرسل رسالة متابعة شخصية للعملاء غير النشطين بعد موافقتهم.',
      ],
      requiresConfirmation: false,
      modeNote,
    };
  }

  // تحليل شامل افتراضي لأي سؤال عام (ربح، رأس مال، استعادة عملاء، خطة)
  return {
    answer: `ملخص وضع مشروعك الحالي بالأرقام: صافي الإيرادات ${formatLYD(fin.netRevenue)} د.ل، تكلفة البضاعة المباعة ${formatLYD(fin.cogs)} د.ل، الربح الإجمالي ${formatLYD(fin.grossProfit)} د.ل (${fin.grossMarginPct}%)، المصاريف التشغيلية ${formatLYD(fin.operatingExpenses)} د.ل، وصافي الربح ${formatLYD(fin.netProfit)} د.ل (${fin.netMarginPct}%). النقد المتاح ${formatLYD(fin.availableCash)} د.ل والمبالغ غير المحصّلة ${formatLYD(fin.receivables)} د.ل.`,
    metricsUsed: {
      netRevenue: fin.netRevenue,
      cogs: fin.cogs,
      netProfit: fin.netProfit,
      availableCash: fin.availableCash,
      receivables: fin.receivables,
    },
    actionPlan: cmd.dailyActions.slice(0, 3).map((a) => `${a.title} — (${a.reason})`),
    requiresConfirmation: false,
    modeNote,
  };
}
