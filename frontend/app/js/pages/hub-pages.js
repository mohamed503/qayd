// الصفحات التجميعية الحقيقية للأقسام الأربعة: الشركة، المستخدمون والأدوار، السياسات، وتقارير المبيعات.
// تعتمد على نقاط القراءة المعتمدة في الخادم دون إرسال أي طلب خارج صلاحيات المستخدم.
import { list } from '../api.js';
import { h, mount } from '../dom.js';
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
  const membersWrap = h('div', {}, h('p.qd-muted', {}, 'جارٍ تحميل قائمة المستخدمين...'));
  const rolesWrap = h('div', {}, '');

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

  if (companyId && hasAny(['members.invite', 'members.suspend'])) {
    try {
      const res = await list(`/api/v2/companies/${companyId}/members`);
      const items = res?.items || [];
      mount(membersWrap, simpleTable(
        ['الاسم', 'البريد الإلكتروني', 'الحالة'],
        items.map((m) => [
          m.display_name || m.name || '—',
          m.email || '—',
          m.status === 'active' ? 'نشط' : (m.status === 'suspended' ? 'موقوف' : (m.status || '—')),
        ]),
        'لا يوجد أعضاء مسجلون بعد.',
      ));
    } catch {
      mount(membersWrap, h('p.qd-muted', {}, 'تعذّر تحميل قائمة الأعضاء حالياً.'));
    }
  } else {
    mount(membersWrap, h('p.qd-muted', {}, 'استخدم شاشة الصلاحيات لعرض الأدوار المتاحة لك.'));
  }

  if (companyId && hasAny(['roles.manage'])) {
    try {
      const res = await list(`/api/v2/companies/${companyId}/roles`);
      const items = res?.items || [];
      mount(rolesWrap, simpleTable(
        ['اسم الدور', 'النوع'],
        items.map((r) => [r.name || r.code || '—', r.is_system ? 'افتراضي' : 'مخصص']),
        'لا توجد أدوار معرّفة.',
      ));
    } catch {
      mount(rolesWrap, h('p.qd-muted', {}, 'تعذّر تحميل الأدوار حالياً.'));
    }
  } else {
    mount(rolesWrap, h('p.qd-muted', {}, 'لا تملك صلاحية عرض الأدوار.'));
  }
});

registerPage('admin-policies', async (container) => {
  const { companyId } = getState();
  const policiesWrap = h('div', {}, h('p.qd-muted', {}, 'جارٍ تحميل سياسات الموافقات...'));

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
  const recentWrap = h('div', {}, h('p.qd-muted', {}, 'جارٍ تحميل ملخص المبيعات...'));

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

  let invTotal = 0;
  let retTotal = 0;
  if (companyId && hasAny(['sales.view', 'sales.create', 'sales.post'])) {
    try {
      const invRes = await list(`/api/v2/companies/${companyId}/sales-invoices`);
      const posted = (invRes?.items || []).filter((x) => x.status === 'posted');
      invCountEl.textContent = String(posted.length);
      invTotal = posted.reduce((acc, x) => acc + Number(x.total || x.grand_total || 0), 0);
      invTotalEl.textContent = fmtNum(invTotal);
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
    } catch {
      mount(recentWrap, h('p.qd-muted', {}, 'تعذّر تحميل فواتير المبيعات حالياً.'));
    }
  } else {
    mount(recentWrap, h('p.qd-muted', {}, 'لا تملك صلاحية استعراض فواتير المبيعات.'));
  }

  if (companyId && hasAny(['sales.return', 'sales.view', 'sales.create', 'sales.post', 'returns.inspect'])) {
    try {
      const retRes = await list(`/api/v2/companies/${companyId}/sales-returns`);
      const postedRets = (retRes?.items || []).filter((x) => x.status === 'posted');
      retTotal = postedRets.reduce((acc, x) => acc + Number(x.total || x.refund_total || 0), 0);
      retTotalEl.textContent = fmtNum(retTotal);
    } catch {
      retTotalEl.textContent = '0.000';
    }
  } else {
    retTotalEl.textContent = '0.000';
  }
  netSalesEl.textContent = fmtNum(invTotal - retTotal);
});
