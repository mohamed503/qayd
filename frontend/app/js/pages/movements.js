// المخزون ← حركة الأصناف (R6-2 الجزء أ): قسم مستقل عن الأرصدة، بتصفية الصنف والمخزن والنوع والفترة.
// «الرصيد بعدها» يُعرض حين يُختار صنف ومخزن معاً (المعنى عندها واضح: رصيد هذا الصنف في هذا المخزن).
import { h, mount } from '../dom.js';
import { list } from '../api.js';
import { registerPage } from '../router.js';
import { renderTable } from '../components/table.js';
import { searchInput } from '../components/search.js';
import { money, dateTime } from '../format.js';
import { base, loadWarehouses, qty } from './inventory-common.js';

/** يمرّر صنفاً من بطاقة الصنف إلى هذا القسم (زر «حركة الصنف»). */
export const handoff = { product: null };

export const TYPES = [['opening', 'بضاعة أول المدة'], ['purchase_receipt', 'استلام مشتريات'], ['purchase_return', 'مرتجع مشتريات'], ['sale', 'بيع'],
  ['sale_return', 'مرتجع بيع'], ['adjustment', 'تسوية'], ['count_adjust', 'فرق جرد'], ['damage', 'تلف'], ['loss', 'فقد'],
  ['transfer_out', 'تحويل صادر'], ['transfer_in', 'تحويل وارد'], ['transfer_dispatch', 'إرسال تحويل'], ['transfer_receive', 'استلام تحويل']];

registerPage('movements', async (container) => {
  const f = { product: handoff.product, variant: '', warehouse: '', type: '', from: '', to: '' };
  handoff.product = null;
  const tableBox = h('div');
  const note = h('p.qd-muted.qd-inv-note');
  const itemBox = h('div.qd-inv-field');
  const select = (label, options, key, all) => h('label.qd-inv-field', {}, h('span', {}, label),
    h('select', { on: { change: (e) => { f[key] = e.target.value; load(); } } }, h('option', { value: '' }, all),
      ...options.map(([v, l]) => h('option', { value: v, selected: f[key] === v }, l))));
  const date = (label, key) => h('label.qd-inv-field', {}, h('span', {}, label),
    h('input', { type: 'date', on: { change: (e) => { f[key] = e.target.value; load(); } } }));
  const whBox = h('div');

  mount(container, h('div.qd-page', {},
    h('div.qd-inv-head', {}, h('h1', {}, 'حركة الأصناف')),
    h('section.qd-card.qd-inv-mvf', {}, itemBox, whBox, select('نوع الحركة', TYPES, 'type', 'كل الأنواع'), date('من', 'from'), date('إلى', 'to')),
    tableBox, note));

  function paintItem() {
    if (!f.product) {
      mount(itemBox, [h('span', {}, 'الصنف'), searchInput({ placeholder: 'ابحث عن صنف...', onQuery: pickItem })]);
      return;
    }
    const vs = f.product.variants || [];
    if (!f.variant && vs.length === 1) f.variant = vs[0].id;
    mount(itemBox, [h('span', {}, 'الصنف'),
      h('div.qd-inv-picked', {}, h('b', {}, f.product.name),
        vs.length > 1 ? h('select', { 'aria-label': 'الشكل', on: { change: (e) => { f.variant = e.target.value; load(); } } },
          h('option', { value: '' }, 'اختر الشكل'), ...vs.map((v) => h('option', { value: v.id, selected: f.variant === v.id }, v.label || v.sku || v.id.slice(0, 8)))) : null,
        h('button.qd-link-btn', { type: 'button', 'aria-label': 'إزالة الصنف', on: { click: () => { f.product = null; f.variant = ''; paintItem(); load(); } } }, '✕'))]);
  }

  async function pickItem(raw, signal) {
    const q = raw.trim();
    if (!q) return;
    const res = await list(`${base()}/items?q=${encodeURIComponent(q)}`, { signal });
    const goods = (res.items || []).filter((p) => p.kind !== 'service');
    if (!goods.length) return;
    f.product = await list(`${base()}/items/${goods[0].id}`, { signal });
    f.variant = '';
    paintItem();
    load();
  }

  function url() {
    const p = new URLSearchParams();
    if (f.variant) p.set('variant', f.variant);
    for (const k of ['warehouse', 'type', 'from', 'to']) if (f[k]) p.set(k, f[k]);
    const s = p.toString();
    return `${base()}/stock-movements${s ? `?${s}` : ''}`;
  }

  function load() {
    if (f.product && !f.variant) {
      mount(tableBox, h('p.qd-muted', {}, 'اختر شكل الصنف لعرض حركته.'));
      return;
    }
    const single = Boolean(f.variant && f.warehouse);
    const columns = [
      { key: 'name', label: 'الصنف والنوع', render: (m) => h('div', {}, h('div.qd-inv-name', {}, m.label ? `${m.name} — ${m.label}` : m.name), h('div.qd-muted.qd-inv-sub', {}, m.type_name)) },
      { key: 'at', label: 'التاريخ', render: (m) => dateTime(m.at) },
      { key: 'number', label: 'المستند', render: (m) => h('span.qd-code', { dir: 'ltr' }, m.number || '') },
      { key: 'warehouse', label: 'المخزن' },
      { key: 'qty', label: 'الكمية', render: (m) => (Number(m.qty) >= 0 ? h('span.qd-inv-in', { dir: 'ltr' }, `+${qty(m.qty)}`) : h('span.qd-inv-out', { dir: 'ltr' }, `−${qty(-Number(m.qty))}`)) },
      ...(single ? [{ key: 'on_hand_after', label: 'الرصيد بعدها', render: (m) => h('b', {}, qty(m.on_hand_after)) }] : []),
      { key: 'value', label: 'القيمة', render: (m) => (m.value == null ? '' : money(m.value)) },
    ];
    renderTable(tableBox, { columns, fetchPage: (after) => list(url(), { after }), emptyTitle: 'لا حركات بهذه الشروط' });
    note.textContent = single ? 'الرصيد بعد كل حركة يظهر لأنك اخترت صنفاً ومخزناً.' : 'اختر صنفاً ومخزناً ليظهر الرصيد بعد كل حركة.';
  }

  paintItem();
  try {
    const whs = await loadWarehouses();
    mount(whBox, select('المخزن', whs.map((w) => [w.id, w.name]), 'warehouse', 'كل المخازن'));
  } catch { /* بلا قائمة مخازن: التصفية بالمخزن غير متاحة */ }
  load();
});
