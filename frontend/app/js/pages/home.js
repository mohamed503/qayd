import { h, mount } from '../dom.js';
import { icon } from '../icons.js';
import { list } from '../api.js';
import { money, int } from '../format.js';
import { getState, hasAny } from '../state.js';
import { registerPage } from '../router.js';
import { openDailyClose, canUseDailyClose } from '../components/daily-close.js';
import { staggerIn } from '../motion.js';

const CAN_ADMIN_TAB = ['company.manage', 'members.invite', 'members.suspend', 'roles.manage', 'devices.approve', 'pos.policies.manage', 'pos.settings.manage'];

function todayIso() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

// بطاقات بداية مخصّصة لكل دور حسب صلاحياته الفعلية (أسلوب ERPNext Workspaces — بلا بطاقات «يُستكمل لاحقاً»).
const SHORTCUTS = [
  { href: '#/pos', icon: 'store', title: 'نقطة البيع (الكاشير)', desc: 'فتح شاشة الكاشير، البيع السريع، وإدارة الوردية.', perms: ['pos.sell', 'pos.view'] },
  { href: '#/sales/orders', icon: 'shopping-bag', title: 'الطلبات والتوصيل', desc: 'متابعة الطلبات، العربون، التجهيز، والشحن.', perms: ['reservations.view', 'orders.view', 'shipments.dispatch', 'shipments.deliver'] },
  { href: '#/sales/remittances', icon: 'wallet', title: 'التوريد والتسوية', desc: 'تسوية كشوف المناديب وشركات التوصيل (COD).', perms: ['courier.remittance.record', 'courier.remittance.settle', 'courier.remittance.resolve', 'logistics.settle'] },
  { href: '#/sales/invoices', icon: 'receipt', title: 'فواتير البيع', desc: 'إصدار ومراجعة فواتير البيع وتحصيل الذمم.', perms: ['sales.view', 'sales.create', 'sales.post'] },
  { href: '#/purchases/orders', icon: 'truck', title: 'أوامر الشراء', desc: 'إدارة المشتريات وطلبات التوريد من الموردين.', perms: ['procurement.order', 'procurement.view'] },
  { href: '#/purchases/receipts', icon: 'package', title: 'أذونات الاستلام', desc: 'استلام البضاعة الواردة ومطابقة الكميات بالمخزن.', perms: ['procurement.receive'], hideIf: ['procurement.order'] },
  { href: '#/inventory/balances', icon: 'boxes', title: 'أرصدة المخزون', desc: 'فحص الكميات المتاحة، المناقلات، والجرد.', perms: ['inventory.view'] },
  { href: '#/inventory/products', icon: 'tag', title: 'الأصناف والكتالوج', desc: 'تصفح الأصناف، المتغيرات، الصور، والأسعار.', perms: ['catalog.view'] },
  { href: '#/accounting/journal', icon: 'calculator', title: 'القيود اليومية', desc: 'مراجعة القيود المحاسبية وترحيل المسودات.', perms: ['accounting.rules.manage', 'reports.finance'] },
  { href: '#/accounting/reports', icon: 'bar-chart-3', title: 'التقارير المالية', desc: 'ميزان المراجعة، قائمة الدخل، والميزانية العمومية.', perms: ['reports.finance'] },
  { href: '#/accounting/approvals', icon: 'check-circle-2', title: 'الموافقات', desc: 'اعتماد الطلبات والتسويات المعلّقة.', perms: ['approvals.manage', 'writeoff.approve', 'payroll.approve'] },
  { href: '#/admin/branches', icon: 'building-2', title: 'الفروع والهيكل', desc: 'إدارة فروع الشركة، المخازن، والمستخدمين.', perms: ['branches.view'], requireAll: [CAN_ADMIN_TAB] },
];

function buildKpiSpecs(cid, baseCurrency) {
  const base = `/api/v2/companies/${cid}`;
  const today = todayIso();
  const specs = [
    {
      key: 'sales_today',
      title: 'مبيعات اليوم',
      icon: 'receipt',
      href: '#/sales/invoices',
      perms: ['sales.view', 'sales.create', 'sales.post'],
      load: async () => {
        const items = [];
        let after = null;
        let more = '';
        for (let pg = 0; pg < 10; pg += 1) {
          const res = await list(`${base}/sales-invoices?status=posted&from=${today}&to=${today}`, after ? { after } : {});
          items.push(...(res.items || []));
          if (!res.next) { more = ''; break; }
          after = res.next;
          more = '+';
        }
        const total = items.reduce((s, r) => s + (Number(r.total) || 0), 0);
        const credit = items.reduce((s, r) => s + (Number(r.credit) || 0), 0);
        return {
          val: money(total, baseCurrency),
          sub: items.length
            ? `${int(items.length)}${more} فاتورة مرحّلة${credit > 0 ? ` · آجل ${money(credit, baseCurrency)}` : ''}`
            : 'لا فواتير مرحّلة اليوم بعد',
          tone: items.length ? 'ok' : '',
        };
      },
    },
    {
      key: 'treasuries',
      title: 'السيولة بالخزائن والمصارف',
      icon: 'landmark',
      href: '#/accounting/treasuries',
      perms: ['reports.finance', 'treasury.count', 'bank.reconcile', 'courier.remittance.record', 'courier.remittance.settle', 'courier.remittance.resolve', 'logistics.settle'],
      load: async () => {
        const res = await list(`${base}/treasuries`);
        const active = (res.items || []).filter((t) => t.status === 'active');
        const main = active.filter((t) => !baseCurrency || t.currency === baseCurrency);
        const other = active.length - main.length;
        const total = main.reduce((s, t) => s + (Number(t.balance) || 0), 0);
        return {
          val: money(total, baseCurrency),
          sub: active.length
            ? `${int(main.length)} خزينة/مصرف نشط${other > 0 ? ` (+${int(other)} بعملات أخرى)` : ''}`
            : 'لا خزائن نشطة مسجّلة',
          tone: total < 0 ? 'bad' : 'ok',
        };
      },
    },
    {
      key: 'orders',
      title: 'الطلبات النشطة',
      icon: 'shopping-bag',
      href: '#/sales/orders',
      perms: ['reservations.view', 'orders.view', 'shipments.dispatch', 'shipments.deliver'],
      load: async () => {
        const res = await list(`${base}/order-counts`);
        const rows = res.items || [];
        const byStage = Object.fromEntries(rows.map((r) => [r.id, Number(r.count) || 0]));
        const active = rows.filter((r) => r.id !== 'closed').reduce((s, r) => s + (Number(r.count) || 0), 0);
        const out = (byStage.out || 0) + (byStage.returning || 0);
        const prep = (byStage.pending || 0) + (byStage.reserved || 0) + (byStage.packing || 0);
        return {
          val: int(active),
          sub: active ? `${int(prep)} قيد التجهيز · ${int(out)} في الشحن` : 'كل الطلبات مكتملة',
          tone: active > 0 ? '' : 'ok',
        };
      },
    },
    {
      key: 'approvals',
      title: 'موافقات معلّقة',
      icon: 'check-circle-2',
      href: '#/accounting/approvals',
      perms: ['approvals.manage', 'writeoff.approve', 'payroll.approve'],
      load: async () => {
        const res = await list(`${base}/approvals?status=pending`);
        const n = (res.items || []).length;
        const more = res.next ? '+' : '';
        return {
          val: `${int(n)}${more}`,
          sub: n ? 'طلبات بانتظار الاعتماد' : 'لا توجد موافقات معلّقة',
          tone: n > 0 ? 'warn' : 'ok',
        };
      },
    },
    {
      key: 'expiring',
      title: 'صلاحيات قريبة (30 يوماً)',
      icon: 'alert-triangle',
      href: '#/inventory/tracking',
      perms: ['inventory.view'],
      load: async () => {
        const res = await list(`${base}/lots-expiring?days=30`);
        const n = (res.items || []).length;
        const more = res.next ? '+' : '';
        return {
          val: `${int(n)}${more}`,
          sub: n ? 'دفعات تنتهي قريباً أو منتهية' : 'كل الدفعات ضمن الصلاحية الآمنة',
          tone: n > 0 ? 'bad' : 'ok',
        };
      },
    },
    {
      key: 'shifts',
      title: 'ورديات الكاشير المفتوحة',
      icon: 'store',
      href: '#/pos/shift',
      perms: ['pos.shift.close_any', 'pos.sell'],
      load: async () => {
        const res = await list(`${base}/pos-shifts?status=open`);
        const n = (res.items || []).length;
        return {
          val: int(n),
          sub: n ? 'وردية نشطة حالياً' : 'لا ورديات مفتوحة الآن',
          tone: n > 0 ? 'ok' : '',
        };
      },
    },
  ];
  return specs.filter((k) => hasAny(k.perms));
}

function renderKpiCard(spec, data, loading) {
  const toneClass = data?.tone ? `.is-${data.tone}` : '';
  return h(`a.qd-kpi-card${toneClass}`, { href: spec.href },
    h('div.qd-kpi-top', {},
      h('span', {}, spec.title),
      h('span.qd-kpi-icon', { 'aria-hidden': 'true' }, icon(spec.icon, { size: 18 })),
    ),
    loading
      ? h('div.qd-kpi-skel', { 'aria-label': 'جاري التحميل' })
      : h('div.qd-kpi-val', {}, data ? data.val : '—'),
    h('div.qd-kpi-sub', {}, loading ? 'جاري جلب البيانات الحية…' : (data ? data.sub : 'غير متاح في هذا النطاق')),
  );
}

registerPage('home', (container) => {
  const { me, companyId, branches, branchId } = getState();
  const company = me?.companies?.find((c) => c.company_id === companyId);
  const activeBranch = branches.find((b) => b.id === branchId) || branches[0] || null;
  const baseCurrency = company?.base_currency || 'LYD';

  const cards = SHORTCUTS.filter((s) => {
    if (!hasAny(s.perms)) return false;
    if (s.hideIf && hasAny(s.hideIf)) return false;
    if (s.requireAll && !s.requireAll.every((grp) => hasAny(grp))) return false;
    return true;
  }).slice(0, 8);

  const subParts = [];
  if (company) subParts.push(`الشركة: ${company.name}`);
  if (activeBranch) subParts.push(`الفرع النشط: ${activeBranch.name}${branches.length > 1 ? ` (${branches.length} فروع)` : ''}`);

  const kpiSpecs = companyId ? buildKpiSpecs(companyId, baseCurrency) : [];
  const kpiGrid = h('div.qd-kpi-grid', { 'aria-live': 'polite' });
  const updatedEl = h('span.qd-muted.qd-kpi-sub');
  const refreshBtn = h('button.qd-btn-secondary', {
    type: 'button',
    on: { click: () => loadKpis() },
  }, icon('clock', { size: 15 }), ' تحديث المؤشرات');
  const dailyCloseBtn = (companyId && canUseDailyClose()) ? h('button.qd-btn-primary.qd-home-dc-btn', {
    type: 'button',
    on: { click: () => openDailyClose() },
  }, icon('check-circle-2', { size: 15 }), ' إقفال اليوم') : null;

  async function loadKpis() {
    if (!kpiSpecs.length) return;
    const cid = getState().companyId;
    refreshBtn.disabled = true;
    mount(kpiGrid, kpiSpecs.map((spec) => renderKpiCard(spec, null, true)));
    const results = await Promise.all(kpiSpecs.map((spec) => spec.load().catch(() => null)));
    if (!container.isConnected || getState().companyId !== cid) return;
    mount(kpiGrid, kpiSpecs.map((spec, i) => renderKpiCard(spec, results[i], false)));
    const now = new Date().toLocaleTimeString('ar-LY', { hour: '2-digit', minute: '2-digit' });
    updatedEl.textContent = `آخر تحديث: ${now}`;
    refreshBtn.disabled = false;
  }

  mount(container, h('div.qd-home', {},
    h('div.qd-home-head', {},
      h('div', {},
        h('h1', {}, `أهلاً ${me?.displayName || ''}`),
        subParts.length ? h('p.qd-muted', {}, subParts.join(' · ')) : null,
      ),
      (kpiSpecs.length || dailyCloseBtn) ? h('div.qd-home-meta', {}, updatedEl, kpiSpecs.length ? refreshBtn : null, dailyCloseBtn) : null,
    ),
    kpiSpecs.length ? kpiGrid : null,
    cards.length ? h('h2.qd-home-section-title', {}, 'اختصارات سريعة') : null,
    cards.length
      ? h('div.qd-cards', {}, ...cards.map((c) => h('a.qd-card.qd-home-card', { href: c.href },
          icon(c.icon),
          h('h3', {}, c.title),
          h('p.qd-muted', {}, c.desc),
        )))
      : h('div.qd-card', {}, icon('lock'), h('h3', {}, 'لا توجد أقسام مفعّلة لحسابك'), h('p.qd-muted', {}, 'تواصل مع مالك الشركة لتعيين صلاحيات دورك.')),
  ));

  staggerIn(container.querySelectorAll('.qd-card'));
  if (kpiSpecs.length) loadKpis();
});
