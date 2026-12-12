// الإدارة ← إعدادات الترقيم (R6-1 T7، حسب النموذج الموافَق عليه qayd-r6-1/numbering-settings.html): عرض فقط.
// يقرأ /numbering (عرض كل مستوى لكل كيان، وبادئة كل نوع مستند) و/branches (اختصار الفرع في المستندات).
// لا تعديل هنا: الأرقام تُعطى تلقائياً ولا تتغير بعد الحفظ.
import { h, mount } from '../dom.js';
import { getState } from '../state.js';
import { registerPage } from '../router.js';
import { errorBox } from '../components/form.js';
import { loadAll } from './accounts.js';

const ENTITY_NAMES = {
  account: 'الحسابات',
  category: 'فئات الأصناف',
  cost_center: 'مراكز التكلفة',
  product: 'الأصناف',
  party: 'العملاء والموردون',
  branch: 'الفروع',
  warehouse: 'المخازن',
  register: 'نقاط البيع',
  treasury: 'الخزائن',
  activity: 'الأنشطة',
  dimension_value: 'قيم الأبعاد',
};
const ORDER = Object.keys(ENTITY_NAMES);

const ORDINALS = ['الأول', 'الثاني', 'الثالث', 'الرابع', 'الخامس'];
/** أجزاء رقم مثال كما في النموذج: 1 لكل مستوى أعلى، و2 لآخر مستوى (مثل 1·1·01·002). */
function exampleParts(widths) {
  return widths.map((w, i) => String(i === widths.length - 1 ? Math.min(2, 10 ** w - 1) : 1).padStart(w, '0'));
}
const capacity = (w) => (10 ** w - 1).toLocaleString('ar-LY');

function cell(label, ...children) {
  return h('td', { 'data-label': label }, ...children);
}

registerPage('numbering', (container) => {
  const companyId = getState().companyId;
  const year = new Date().getFullYear();
  const schemesBox = h('div', {}, h('div.qd-loading', {}, 'تحميل...'));
  const docsBox = h('div');

  mount(container, h('div.qd-page', {},
    h('h1', {}, 'إعدادات الترقيم'),
    h('p.qd-num-note', { role: 'note' }, 'هذه الصفحة للعرض فقط. الأرقام تُعطى تلقائياً بالتسلسل ولا تتغير بعد الحفظ.'),
    h('section.qd-card.qd-num-section', { 'aria-labelledby': 'num-data' },
      h('h2#num-data', {}, 'أرقام البيانات'),
      h('p.qd-muted', {}, 'كل مستوى يضيف أرقاماً بعد رقم الأب.'),
      schemesBox),
    h('section.qd-card.qd-num-section', { 'aria-labelledby': 'num-docs' },
      h('h2#num-docs', {}, 'أرقام المستندات'),
      h('p.qd-muted', {}, `لكل فرع ونوع وسنة تسلسل خاص يبدأ من 1.`),
      docsBox),
  ));

  function schemesTable(items) {
    const byKey = new Map();
    for (const r of items.filter((x) => x.kind === 'scheme')) {
      if (!byKey.has(r.key)) byKey.set(r.key, []);
      byKey.get(r.key).push(r);
    }
    const keys = [...byKey.keys()].sort((a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99));
    const rows = keys.map((key) => {
      const levels = byKey.get(key).sort((a, b) => a.level - b.level);
      const widths = levels.map((l) => l.width);
      const parts = exampleParts(widths);
      const last = widths[widths.length - 1];
      return h('tr', {},
        cell('النوع', h('strong', {}, ENTITY_NAMES[key] || key)),
        cell('المستويات', h('span.qd-num-levels', {}, ...(widths.length > 1
          ? widths.map((w, i) => h('span.qd-chip', {}, `${ORDINALS[i]}: ${w}`))
          : [h('span.qd-chip', {}, `${last} أرقام`)]))),
        cell('مثال', h('span.qd-num-example', { dir: 'ltr' }, parts.slice(0, -1).join(''), h('strong', {}, parts[parts.length - 1]))),
        cell('السعة', widths.length > 1 ? `${capacity(last)} تحت كل أب` : `حتى ${capacity(last)}`),
      );
    });
    return h('div.qd-table-wrap', {}, h('table.qd-table.qd-num-table', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'النوع'), h('th', {}, 'المستويات'), h('th', {}, 'مثال'), h('th', {}, 'السعة'))),
      h('tbody', {}, ...rows)));
  }

  function docsView(items, branches) {
    const docs = items.filter((x) => x.kind === 'document');
    const body = h('tbody');
    const anatomy = h('p.qd-num-anatomy', { dir: 'ltr' });
    const select = h('select.qd-input', { 'aria-label': 'الفرع', on: { change: () => paint() } },
      ...branches.map((b) => h('option', { value: b.id }, `${b.name} (${b.doc_prefix})`)));
    function paint() {
      const prefix = (branches.find((b) => b.id === select.value) || branches[0] || {}).doc_prefix || '—';
      mount(anatomy, [
        h('span.qd-num-part', {}, prefix), '-', h('span.qd-num-part', {}, 'SI'), '-',
        h('span.qd-num-part', {}, String(year)), '-', h('span.qd-num-part', {}, '000001'),
      ]);
      mount(body, docs.map((d) => h('tr', {},
        cell('المستند', d.name),
        cell('الاختصار', h('span.qd-coa-code', { dir: 'ltr' }, d.prefix)),
        cell('مثال', h('span.qd-num-example', { dir: 'ltr' }, `${prefix}-${d.prefix}-${year}-000001`)),
      )));
    }
    paint();
    return [
      branches.length > 1 ? h('label.qd-num-branch', {}, 'الفرع ', select) : null,
      anatomy,
      h('p.qd-muted', {}, 'الفرع ثم نوع المستند ثم السنة ثم الرقم المتسلسل.'),
      h('div.qd-table-wrap', {}, h('table.qd-table.qd-num-table', {},
        h('thead', {}, h('tr', {}, h('th', {}, 'المستند'), h('th', {}, 'الاختصار'), h('th', {}, 'مثال'))),
        body)),
    ];
  }

  Promise.all([
    loadAll(`/api/v2/companies/${companyId}/numbering`),
    loadAll(`/api/v2/companies/${companyId}/branches`),
  ]).then(([items, branches]) => {
    mount(schemesBox, schemesTable(items));
    mount(docsBox, docsView(items, branches.filter((b) => b.status === 'active')));
  }).catch((err) => {
    mount(schemesBox, errorBox(err?.message || 'تعذر تحميل إعدادات الترقيم'));
  });
});
