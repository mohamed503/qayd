// الصفحات التجميعية الحقيقية للأقسام الأربعة: الشركة، المستخدمون والأدوار، السياسات، وتقارير المبيعات.
// تعتمد على نقاط القراءة المعتمدة في الخادم دون إرسال أي طلب خارج صلاحيات المستخدم.
import { list } from '../api.js';
import { h, mount, skeleton } from '../dom.js';
import { icon } from '../icons.js';
import { registerPage } from '../router.js';
import { getState, hasAny } from '../state.js';

const OP_LABELS = {
  'journal.post': 'ترحيل قيد يدوي',
  'journal.reverse': 'عكس قيد يومية',
  'receivables.write_off': 'شطب ذمة مدينة',
  'periods.reopen': 'إعادة فتح فترة محاسبية',
  'payroll.approve': 'اعتماد مسير رواتب',
  'expenses.create': 'اعتماد مصروف',
  'payments.disburse': 'سند صرف',
  'treasury.exchange': 'صرف عملة بين خزينتين',
};

function fmtNum(v) {
  const n = Number(v || 0);
  if (!Number.isFinite(n)) return '0.000';
  return n.toLocaleString('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
}

function quickCard(ic, title, desc, href, btnText) {
  return h('div.qd-card', {},
    icon(ic),
    h('h3', {}, title),
    h('p.qd-muted', {}, desc),
    href ? h('a.qd-btn', { href }, btnText || 'فتح') : '',
  );
}

function simpleTable(headers, rows, emptyText) {
  if (!rows.length) return h('p.qd-muted', {}, emptyText);
  return h('div.qd-table-wrap', {},
    h('table.qd-table', {},
      h('thead', {}, h('tr', {}, ...headers.map((t) => h('th', {}, t)))),
      h('tbody', {}, ...rows.map((cells) => h('tr', {}, ...cells.map((c) => h('td', {}, String(c ?? '—')))))),
    ),
  );
}

registerPage('admin-company', async (container) => {
  const { me, companyId, branches } = getState();
  const company = me?.companies?.find((c) => c.company_id === companyId);
  const whCountEl = h('strong', {}, '—');

  mount(container, h('div.qd-home', {},
    h('h1', {}, 'الشركة'),
    h('p.qd-muted', {}, company ? `${company.name} · العملة الأساسية والهيكل التشغيلي` : 'ملخص بيانات الشركة والهيكل الإداري'),
    h('div.qd-cards', {},
      h('div.qd-card', {}, icon('building-2'), h('h3', {}, 'الفروع النشطة'), h('p.qd-muted', {}, h('strong', {}, String(branches.length)), ' فرع'), h('a.qd-btn', { href: '#/admin/branches' }, 'إدارة الفروع')),
      h('div.qd-card', {}, icon('building-2'), h('h3', {}, 'المخازن'), h('p.qd-muted', {}, whCountEl, ' مخزن'), h('a.qd-btn', { href: '#/admin/warehouses' }, 'إدارة المخازن')),
      quickCard('file-plus', 'إعدادات الترقيم', 'بادئات وتسلسل المستندات والفواتير', '#/admin/numbering', 'فتح الترقيم'),
      quickCard('check-circle-2', 'إعدادات الفواتير', 'سياسات الترقيم والخصم وفواتير الشراء', '#/admin/invoice-settings', 'فتح الإعدادات'),
    ),
  ));

  if (companyId && hasAny(['inventory.view'])) {
    try {
      const res = await list(`/api/v2/companies/${companyId}/warehouses`);
      whCountEl.textContent = String((res?.items || []).length);
    } catch {
      whCountEl.textContent = '—';
    }
  }
});

registerPage('admin-users', async (container) => {
  const { companyId } = getState();
  const membersWrap = h('div', {}, skeleton(3));
  const rolesWrap = h('div', {}, skeleton(3));

  mount(container, h('div.qd-home', {},
    h('h1', {}, 'المستخدمون والأدوار'),
    h('p.qd-muted', {}, 'عرض أعضاء الشركة والأدوار المفعّلة مع وصول سريع للصلاحيات والرمز السري.'),
    h('div.qd-cards', {},
      quickCard('users-round', 'إدارة الصلاحيات', 'إنشاء الأدوار وتعيين صلاحيات الفروع والمخازن', '#/admin/permissions', 'فتح الصلاحيات'),
      quickCard('check-circle-2', 'الرمز السري للكاشير', 'تعيين أو إعادة ضبط رمز الدخول السريع لنقطة البيع', '#/admin/pins', 'فتح الرمز السري'),
    ),
    h('h2', {}, 'الأعضاء الحاليون'),
    membersWrap,
    h('h2', {}, 'الأدوار المعرّفة'),
    rolesWrap,
  ));

  const canMembers = Boolean(companyId && hasAny(['members.invite', 'members.suspend']));
  const canRoles = Boolean(companyId && hasAny(['roles.manage']));
  const [membersRes, rolesRes] = await Promise.all([
    canMembers ? list(`/api/v2/companies/${companyId}/members`).catch(() => null) : Promise.resolve({ skipped: true }),
    canRoles ? list(`/api/v2/companies/${companyId}/roles`).catch(() => null) : Promise.resolve({ skipped: true }),
  ]);

  if (!canMembers) {
    mount(membersWrap, h('p.qd-muted', {}, 'استخدم شاشة الصلاحيات لعرض الأدوار المتاحة لك.'));
  } else if (!membersRes) {
    mount(membersWrap, h('p.qd-muted', {}, 'تعذّر تحميل قائمة الأعضاء حالياً.'));
  } else {
    const items = membersRes.items || [];
    mount(membersWrap, simpleTable(
      ['الاسم', 'البريد الإلكتروني', 'الحالة'],
      items.map((m) => [
        m.display_name || m.name || '—',
        m.email || '—',
        m.status === 'active' ? 'نشط' : (m.status === 'suspended' ? 'موقوف' : (m.status || '—')),
      ]),
      'لا يوجد أعضاء مسجلون بعد.',
    ));
  }

  if (!canRoles) {
    mount(rolesWrap, h('p.qd-muted', {}, 'لا تملك صلاحية عرض الأدوار.'));
  } else if (!rolesRes) {
    mount(rolesWrap, h('p.qd-muted', {}, 'تعذّر تحميل الأدوار حالياً.'));
  } else {
    const items = rolesRes.items || [];
    mount(rolesWrap, simpleTable(
      ['اسم الدور', 'النوع'],
      items.map((r) => [r.name || r.code || '—', r.is_system ? 'افتراضي' : 'مخصص']),
      'لا توجد أدوار معرّفة.',
    ));
  }
});

registerPage('admin-policies', async (container) => {
  const { companyId } = getState();
  const policiesWrap = h('div', {}, skeleton(3));

  mount(container, h('div.qd-home', {},
    h('h1', {}, 'السياسات'),
    h('p.qd-muted', {}, 'ملخص سياسات الموافقات المالية والوصول السريع لسياسات نقطة البيع والفواتير.'),
    h('div.qd-cards', {},
      quickCard('check-circle-2', 'الموافقات المالية', 'إدارة حدود الاعتماد وخطوات الموافقة والطلبات المعلّقة', '#/accounting/approvals', 'فتح الموافقات'),
      quickCard('shopping-bag', 'سياسات إجراءات نقطة البيع', 'سقف الخصم والمرتجعات وفتح الدرج بموافقة المشرف', '#/admin/pos-policies', 'فتح سياسات البيع'),
      quickCard('file-plus', 'إعدادات نقطة البيع', 'التقريب النقدي وإغلاق الوردية الأعمى وسقف الفرق', '#/admin/pos-settings', 'فتح إعدادات البيع'),
    ),
    h('h2', {}, 'سياسات الموافقات النشطة'),
    policiesWrap,
  ));

  if (companyId && hasAny(['approvals.manage', 'reports.finance'])) {
    try {
      const res = await list(`/api/v2/companies/${companyId}/approval-policies`);
      const items = (res?.items || []).filter((p) => !p.status || p.status === 'active');
      mount(policiesWrap, simpleTable(
        ['العملية', 'الحد الأدنى', 'عدد الخطوات', 'الحالة'],
        items.map((p) => [
          OP_LABELS[p.operation] || p.operation || '—',
          p.min_amount == null ? 'كل المبالغ' : fmtNum(p.min_amount),
          Array.isArray(p.steps) ? p.steps.length : (p.steps_count ?? '—'),
          'نشطة',
        ]),
        'لا توجد سياسات موافقات مفعّلة حالياً.',
      ));
    } catch {
      mount(policiesWrap, h('p.qd-muted', {}, 'تعذّر تحميل سياسات الموافقات حالياً.'));
    }
  } else {
    mount(policiesWrap, h('p.qd-muted', {}, 'لا تملك صلاحية استعراض سياسات الموافقات المالية.'));
  }
});

registerPage('sales-reports', async (container) => {
  const { companyId } = getState();
  const invCountEl = h('strong', {}, '—');
  const invTotalEl = h('strong', {}, '—');
  const retTotalEl = h('strong', {}, '—');
  const netSalesEl = h('strong', {}, '—');
  const recentWrap = h('div', {}, skeleton(4));

  mount(container, h('div.qd-home', {},
    h('h1', {}, 'تقارير المبيعات'),
    h('p.qd-muted', {}, 'ملخص فواتير البيع المرحّلة والمرتجعات مع روابط مباشرة للتقارير المالية.'),
    h('div.qd-cards', {},
      h('div.qd-card', {}, icon('shopping-bag'), h('h3', {}, 'الفواتير المرحّلة'), h('p.qd-muted', {}, invCountEl, ' فاتورة')),
      h('div.qd-card', {}, icon('bar-chart-3'), h('h3', {}, 'إجمالي المبيعات'), h('p.qd-muted', {}, invTotalEl)),
      h('div.qd-card', {}, icon('bar-chart-3'), h('h3', {}, 'إجمالي المرتجعات'), h('p.qd-muted', {}, retTotalEl)),
      h('div.qd-card', {}, icon('check-circle-2'), h('h3', {}, 'صافي المبيعات'), h('p.qd-muted', {}, netSalesEl)),
    ),
    h('div.qd-cards', {},
      quickCard('shopping-bag', 'فواتير البيع', 'استعراض وبحث كافة الفواتير وتفاصيلها', '#/sales/invoices', 'فتح الفواتير'),
      quickCard('bar-chart-3', 'التقارير المالية', 'قائمة الدخل وميزان المراجعة وأعمار الذمم', '#/accounting/reports', 'فتح التقارير'),
    ),
    h('h2', {}, 'أحدث الفواتير المرحّلة'),
    recentWrap,
  ));

  async function loadAllPages(url, maxPages = 20) {
    const items = [];
    let after = null;
    let truncated = false;
    for (let i = 0; i < maxPages; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const res = await list(url, after ? { after } : {});
      items.push(...(res?.items || []));
      if (!res?.next) return { items, truncated: false };
      after = res.next;
      if (i === maxPages - 1) truncated = true;
    }
    return { items, truncated };
  }

  const canInv = Boolean(companyId && hasAny(['sales.view', 'sales.create', 'sales.post']));
  const canRet = Boolean(companyId && hasAny(['sales.return', 'sales.view', 'sales.create', 'sales.post', 'returns.inspect']));

  const [invOut, retOut] = await Promise.all([
    canInv
      ? loadAllPages(`/api/v2/companies/${companyId}/sales-invoices?status=posted`).catch(() => null)
      : Promise.resolve({ skipped: true }),
    canRet
      ? loadAllPages(`/api/v2/companies/${companyId}/sales-returns?status=posted`).catch(() => null)
      : Promise.resolve({ skipped: true }),
  ]);

  let invTotal = 0;
  let retTotal = 0;
  let partial = false;

  if (!canInv) {
    mount(recentWrap, h('p.qd-muted', {}, 'لا تملك صلاحية استعراض فواتير المبيعات.'));
  } else if (!invOut) {
    mount(recentWrap, h('p.qd-muted', {}, 'تعذّر تحميل فواتير المبيعات حالياً.'));
  } else {
    const posted = invOut.items;
    partial = partial || invOut.truncated;
    invCountEl.textContent = invOut.truncated ? `${posted.length}+` : String(posted.length);
    invTotal = posted.reduce((acc, x) => acc + Number(x.total || x.grand_total || 0), 0);
    invTotalEl.textContent = invOut.truncated ? `${fmtNum(invTotal)}+` : fmtNum(invTotal);
    mount(recentWrap, simpleTable(
      ['رقم الفاتورة', 'التاريخ', 'العميل', 'الإجمالي'],
      posted.slice(0, 10).map((x) => [
        x.doc_no || x.number || '—',
        String(x.doc_date || x.date || '').slice(0, 10) || '—',
        x.customer_name || 'عميل نقدي',
        fmtNum(x.total || x.grand_total || 0),
      ]),
      'لا توجد فواتير مبيعات مرحّلة بعد.',
    ));
  }

  if (!canRet || !retOut) {
    retTotalEl.textContent = '0.000';
  } else {
    const postedRets = retOut.items;
    partial = partial || retOut.truncated;
    retTotal = postedRets.reduce((acc, x) => acc + Number(x.total || x.refund_total || 0), 0);
    retTotalEl.textContent = retOut.truncated ? `${fmtNum(retTotal)}+` : fmtNum(retTotal);
  }
  netSalesEl.textContent = partial ? `${fmtNum(invTotal - retTotal)}+` : fmtNum(invTotal - retTotal);
});
