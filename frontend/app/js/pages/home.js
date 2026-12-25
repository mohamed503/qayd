import { h, mount } from '../dom.js';
import { icon } from '../icons.js';
import { getState, hasAny } from '../state.js';
import { registerPage } from '../router.js';
import { staggerIn } from '../motion.js';

const CAN_ADMIN_TAB = ['company.manage', 'members.invite', 'members.suspend', 'roles.manage', 'devices.approve', 'pos.policies.manage', 'pos.settings.manage'];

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

registerPage('home', (container) => {
  const { me, companyId, branches, branchId } = getState();
  const company = me?.companies?.find((c) => c.company_id === companyId);
  const activeBranch = branches.find((b) => b.id === branchId) || branches[0] || null;

  const cards = SHORTCUTS.filter((s) => {
    if (!hasAny(s.perms)) return false;
    if (s.hideIf && hasAny(s.hideIf)) return false;
    if (s.requireAll && !s.requireAll.every((grp) => hasAny(grp))) return false;
    return true;
  }).slice(0, 8);

  const subParts = [];
  if (company) subParts.push(`الشركة: ${company.name}`);
  if (activeBranch) subParts.push(`الفرع النشط: ${activeBranch.name}${branches.length > 1 ? ` (${branches.length} فروع)` : ''}`);

  mount(container, h('div.qd-home', {},
    h('h1', {}, `أهلاً ${me?.displayName || ''}`),
    subParts.length ? h('p.qd-muted', {}, subParts.join(' · ')) : null,
    cards.length
      ? h('div.qd-cards', {}, ...cards.map((c) => h('a.qd-card.qd-home-card', { href: c.href },
          icon(c.icon),
          h('h3', {}, c.title),
          h('p.qd-muted', {}, c.desc),
        )))
      : h('div.qd-card', {}, icon('lock'), h('h3', {}, 'لا توجد أقسام مفعّلة لحسابك'), h('p.qd-muted', {}, 'تواصل مع مالك الشركة لتعيين صلاحيات دورك.')),
  ));
  staggerIn(container.querySelectorAll('.qd-card'));
});
