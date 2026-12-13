// المخزون ← الأصناف (R6-2 الجزء أ، حسب النموذج المعتمد R6-2A-inventory.html).
// القائمة من /items: بحث في الخادم بالاسم أو الرقم أو الباركود، وتصفية بالتتبع، والرصيد الكلي فيما يراه المستخدم.
// الضغط على صف يفتح بطاقة الصنف (الرصيد لكل مخزن، والوحدات والباركود). «+ صنف جديد» لصاحب catalog.manage.
import { h, mount } from '../dom.js';
import { list, command } from '../api.js';
import { hasAny } from '../state.js';
import { registerPage, navigate } from '../router.js';
import { renderTable } from '../components/table.js';
import { searchInput } from '../components/search.js';
import { openDialog } from '../components/dialog.js';
import { toast } from '../components/toast.js';
import { errorBox, fieldErrorFor, unknownOutcomeNotice } from '../components/form.js';
import { icon } from '../icons.js';
import { money, int } from '../format.js';
import { base, trackingChip, qty, num } from './inventory-common.js';
import { handoff } from './movements.js';
import { itemFilters, itemsQuery, forgetLookups } from '../components/item-picker.js';
import { loadWarehouses } from './inventory-common.js';


const FILTERS = [['', 'الكل'], ['serial', 'سيريال'], ['lot', 'دفعة']];

const isInternal = (code) => /^200\d{10}$/.test(code || '');
const barcodeCell = (code) => (code
  ? h('span', {}, h('span.qd-code', { dir: 'ltr' }, code), isInternal(code) ? h('span.qd-chip.qd-inv-auto', {}, 'داخلي') : null)
  : h('span.qd-muted', {}, '—'));

const COLUMNS = [
  { key: 'name', label: 'الصنف', render: (p) => h('div', {}, h('div.qd-inv-name', {}, p.name), (p.category || p.brand) ? h('div.qd-muted.qd-inv-sub', {}, [p.category, p.brand].filter(Boolean).join(' · ')) : null) },
  { key: 'code', label: 'الرقم', render: (p) => h('span.qd-code', { dir: 'ltr' }, p.code || '') },
  { key: 'barcode', label: 'الباركود', render: (p) => barcodeCell(p.barcode) },
  { key: 'tracking', label: 'التتبع', render: (p) => trackingChip(p.tracking, { service: p.kind === 'service' }) },
  { key: 'variants', label: 'الأشكال', render: (p) => int(p.variants) },
  { key: 'on_hand', label: 'الرصيد', render: (p) => (p.kind === 'service' ? h('span.qd-muted', {}, '—')
    : h('span', {}, h(`b${Number(p.on_hand) === 0 ? '.qd-inv-zero' : ''}`, {}, qty(p.on_hand)), ' ', h('span.qd-muted', {}, p.base_unit))) },
  { key: 'price', label: 'السعر', render: (p) => (p.price == null ? '' : money(p.price)) },
];

registerPage('products', (container) => {
  const canManage = hasAny(['catalog.manage']);
  // B6: شريط الفلاتر المشترك مع مكوّن الاختيار (الفئة شجرياً، البراند، المخزن ورصيده، التتبع)، والبحث في الخادم
  const f = { q: '', category: '', brand: '', tracking: '', warehouse: '', stock: '', le: 5 };
  let table = null;
  let warehouses = null;
  const listBox = h('div');
  const chips = h('div');
  const page = h('div.qd-page');
  const filtered = () => Boolean(f.q || f.category || f.brand || f.tracking || f.warehouse);

  const url = () => itemsQuery(f);

  async function paintChips() {
    if (!warehouses) warehouses = (await loadWarehouses().catch(() => [])).filter((w) => w.status === 'active');
    mount(chips, [
      h('div.qd-inv-filters', {}, ...FILTERS.map(([k, label]) => h(`button.qd-inv-fchip${f.tracking === k ? '.qd-on' : ''}`, {
        type: 'button', 'aria-pressed': f.tracking === k ? 'true' : 'false', on: { click: () => { f.tracking = k; paintChips(); load(); } },
      }, label))),
      itemFilters(f, (nf) => { Object.assign(f, nf); paintChips(); load(); }, { warehouses, withSearch: false, withTracking: false }),
    ]);
  }

  function load() {
    table = renderTable(listBox, {
      columns: COLUMNS,
      fetchPage: (after) => list(url(), { after }),
      emptyTitle: filtered() ? 'لا نتائج' : 'لا أصناف بعد',
      emptyMessage: f.q ? 'البحث بالاسم، أو برقم الصنف، أو بالباركود الكامل.' : (canManage ? 'أضف أول صنف من «+ صنف جديد».' : undefined),
    });
    // الصف كله يفتح البطاقة (تفويض حدث واحد، فلا تتغير بنية الجدول المشترك)
  }

  listBox.addEventListener('click', (e) => {
    const tr = e.target.closest('tbody tr');
    if (!tr || !table) return;
    const idx = Array.from(tr.parentNode.children).indexOf(tr);
    const row = table.getRows()[idx];
    if (row) showItem(row.id);
  });

  function showList() {
    mount(page, [
      h('div.qd-inv-head', {}, h('h1', {}, 'الأصناف'),
        canManage ? h('button.qd-btn-primary', { type: 'button', on: { click: openAdd } }, '+ صنف جديد') : null),
      h('div.qd-toolbar', {}, searchInput({ placeholder: 'ابحث بالاسم أو امسح الباركود...', onQuery: (v) => { f.q = v.trim(); load(); } })),
      chips,
      listBox,
    ]);
    paintChips();
  }

  async function showItem(id) {
    mount(page, h('div.qd-loading', {}, 'تحميل...'));
    let p;
    try {
      p = await list(`${base()}/items/${id}`);
    } catch (err) {
      mount(page, [backButton(), errorBox(err.message)]);
      return;
    }
    const service = p.kind === 'service';
    const total = (p.balances || []).reduce((a, b) => a + Number(b.onHand), 0);
    const hasValue = (p.balances || []).some((b) => b.value !== undefined);
    const value = (p.balances || []).reduce((a, b) => a + Number(b.value || 0), 0);
    const byWarehouse = new Map();
    for (const b of p.balances || []) {
      const w = byWarehouse.get(b.warehouse) || { name: b.name, onHand: 0 };
      w.onHand += Number(b.onHand);
      byWarehouse.set(b.warehouse, w);
    }
    const multi = (p.variants || []).length > 1;
    const unitRows = (p.variants || []).flatMap((v) => {
      const units = [{ id: null, unit: p.base_unit, factor: 1, price: v.price }, ...(v.units || [])];
      return units.map((u) => {
        const codes = (v.barcodes || []).filter((b) => (b.unit || null) === u.id).map((b) => b.barcode);
        return h('tr', {},
          h('td', {}, h('b', {}, u.unit), multi && v.label ? h('div.qd-muted.qd-inv-sub', {}, v.label) : null),
          h('td', {}, `${qty(u.factor)} ${p.base_unit}`),
          h('td', {}, codes.length ? codes.map((c) => h('div', {}, barcodeCell(c))) : h('span.qd-muted', {}, '—')),
          h('td', {}, u.price == null ? '' : money(u.price)));
      });
    });
    mount(page, [
      backButton(),
      h('div.qd-inv-ph', {},
        h('div.qd-inv-ico', {}, icon('package', { size: 26 })),
        h('div.qd-inv-grow', {}, h('h1', {}, p.name),
          h('div.qd-inv-meta', {}, h('span.qd-code', { dir: 'ltr' }, p.code || ''), p.category ? h('span', {}, p.category) : null, p.brand ? h('span', {}, p.brand) : null,
            trackingChip(p.tracking?.kind, { expiry: p.tracking?.expiry, service }))),
        service ? null : h('button.qd-btn-secondary', { type: 'button', on: { click: () => { handoff.product = p; navigate('#/inventory/movements'); } } }, 'حركة الصنف')),
      service ? null : h('div.qd-coa-facts.qd-inv-facts', {},
        h('div.qd-coa-fact', {}, h('span', {}, 'الرصيد الكلي'), h('b', {}, `${qty(total)} ${p.base_unit}`)),
        hasValue ? h('div.qd-coa-fact', {}, h('span', {}, 'قيمة الرصيد'), h('b', {}, money(value))) : null,
        hasValue && total > 0 ? h('div.qd-coa-fact', {}, h('span', {}, 'متوسط التكلفة'), h('b', {}, money(value / total))) : null,
        h('div.qd-coa-fact', {}, h('span', {}, 'سعر البيع'), h('b', {}, p.price == null ? '—' : money(p.price)))),
      h('div.qd-inv-two', {},
        service ? null : h('section.qd-card', {}, h('h2', {}, 'الرصيد حسب المخزن'),
          byWarehouse.size ? h('table.qd-table', {}, h('tbody', {}, ...[...byWarehouse.values()].map((w) => h('tr', {},
            h('td', {}, w.name), h('td', {}, h(`b${w.onHand === 0 ? '.qd-inv-zero' : ''}`, {}, qty(w.onHand))))))) : h('p.qd-muted', {}, 'لا رصيد بعد.')),
        h('section.qd-card', {}, h('h2', {}, 'الوحدات والباركود'),
          h('table.qd-table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'الوحدة'), h('th', {}, 'فيها'), h('th', {}, 'الباركود'), h('th', {}, 'السعر'))),
            h('tbody', {}, ...unitRows)))),
    ]);
  }

  function backButton() {
    return h('button.qd-link-btn.qd-inv-back', { type: 'button', on: { click: () => { showList(); load(); } } }, '‹ الأصناف');
  }

  async function openAdd() {
    let categories = [];
    try {
      let after = null;
      do {
        // eslint-disable-next-line no-await-in-loop
        const pg = await list(`${base()}/categories`, { after });
        categories = categories.concat(pg.items || []);
        after = pg.next || null;
      } while (after);
    } catch { /* الفئة اختيارية */ }
    let brands = [];
    try { const bp = await list(`${base()}/brands`); brands = (bp.items || []).filter((b) => b.status !== 'inactive'); } catch { /* البراند اختياري */ }
    const created = await openDialog((panel, close) => {
      const name = h('input', { name: 'name', required: true, maxlength: 160, autocomplete: 'off' });
      const kind = h('select', { name: 'kind' }, h('option', { value: 'goods' }, 'بضاعة'), h('option', { value: 'material' }, 'خامة'), h('option', { value: 'service' }, 'خدمة'));
      const category = h('select', { name: 'category' }, h('option', { value: '' }, 'بلا فئة'),
        ...categories.filter((c) => c.status === 'active').sort((a, b) => String(a.code).localeCompare(String(b.code)))
          .map((c) => h('option', { value: c.id }, `${c.code} ${c.name}`)));
      const brand = h('select', { name: 'brand' }, h('option', { value: '' }, 'بلا براند'), ...brands.map((b) => h('option', { value: b.id }, b.name)));
      const addBrand = h('button.qd-link-btn', { type: 'button', on: { click: async () => {
        const nm = await openDialog((p2, c2) => {
          const inp = h('input', { maxlength: 60, 'aria-label': 'اسم البراند' });
          mount(p2, [h('h2', {}, 'براند جديد'), h('label.qd-inv-field', {}, h('span', {}, 'الاسم'), inp),
            h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => c2(undefined) } }, 'إلغاء'),
              h('button.qd-btn-primary', { type: 'button', on: { click: () => c2(inp.value.trim()) } }, 'إضافة'))]);
          setTimeout(() => inp.focus(), 30);
        });
        if (!nm) return;
        const r = await command(`${base()}/commands/catalog.create_brand`, { name: nm }, { intent: `catalog.create_brand:${nm}` });
        if (!r.ok) { mount(err, errorBox(r.unknown ? 'لم تتأكد إضافة البراند. أعد فتح النافذة للتحقق.' : (r.error.code === 'CONFLICT' ? 'هذا البراند موجود.' : r.error.message))); return; }
        const id = (r.result?.result || r.result).id;
        brand.appendChild(h('option', { value: id, selected: true }, nm));
        brand.value = id;
        forgetLookups();
      } } }, '+ براند');
      const unit = h('input', { name: 'unit', value: 'قطعة', required: true, maxlength: 20 });
      const price = h('input', { name: 'price', inputmode: 'decimal', dir: 'ltr', placeholder: '0.000' });
      const barcode = h('input', { name: 'barcode', dir: 'ltr', placeholder: 'فارغ = باركود داخلي يبدأ بـ 200', maxlength: 40 });
      const tracking = h('select', { name: 'tracking' },
        h('option', { value: 'none' }, 'عادي: كمية فقط'), h('option', { value: 'lot' }, 'بالدفعة'),
        h('option', { value: 'expiry' }, 'دفعة وصلاحية'), h('option', { value: 'serial' }, 'رقم تسلسلي لكل قطعة'));
      const unitsBox = h('div.qd-inv-units');
      const extra = [];
      const addUnit = () => {
        const row = { unit: h('input', { placeholder: 'كرتونة', maxlength: 20, 'aria-label': 'اسم الوحدة' }),
          factor: h('input', { inputmode: 'decimal', dir: 'ltr', placeholder: '12', 'aria-label': 'فيها من الوحدة الأساسية' }),
          price: h('input', { inputmode: 'decimal', dir: 'ltr', placeholder: 'السعر', 'aria-label': 'سعر الوحدة' }) };
        extra.push(row);
        const el = h('div.qd-inv-unit-row', {}, row.unit, row.factor, row.price,
          h('button.qd-link-btn', { type: 'button', 'aria-label': 'حذف الوحدة', on: { click: () => { extra.splice(extra.indexOf(row), 1); el.remove(); } } }, '✕'));
        unitsBox.appendChild(el);
      };
      const err = h('div');
      let busy = false;
      const submit = h('button.qd-btn-primary', { type: 'submit' }, 'حفظ الصنف');
      const field = (label, input, hint) => h('label.qd-inv-field', {}, h('span', {}, label), input, hint ? h('small.qd-muted', {}, hint) : null);
      const send = async () => {
        const isService = kind.value === 'service';
        const t = tracking.value;
        const payload = {
          kind: kind.value, name: name.value.trim(), unit: unit.value.trim(), options: [],
          variants: [{ values: [], ...(barcode.value.trim() ? { barcodes: [barcode.value.trim()] } : {}) }],
          ...(category.value ? { category: category.value } : {}),
          ...(brand.value ? { brand: brand.value } : {}),
          ...(price.value.trim() ? { price: num(price.value) } : {}),
          ...(!isService && t !== 'none' ? { tracking: t === 'serial' ? { track_serial: true, valuation: 'specific' } : { track_lot: true, ...(t === 'expiry' ? { track_expiry: true } : {}) } } : {}),
          ...(extra.length ? { units: extra.map((r) => ({ unit: r.unit.value.trim(), factor: num(r.factor.value), ...(r.price.value.trim() ? { price: num(r.price.value) } : {}) })) } : {}),
        };
        busy = true; submit.disabled = true;
        const r = await command(`${base()}/commands/catalog.create_product`, payload, { intent: 'catalog.create_product' });
        busy = false; submit.disabled = false;
        if (r.ok) { close(r.result?.result || r.result); return; }
        if (r.unknown) { mount(err, unknownOutcomeNotice(r.retry, { onSuccess: (res) => close(res?.result || res), onError: (e) => mount(err, errorBox(e.message)) })); return; }
        const fe = ['name', 'unit', 'price', 'units', 'category', 'brand', 'barcodes', 'variants'].map((f) => fieldErrorFor(r.error, f)).find(Boolean);
        mount(err, errorBox(fe || r.error.message));
      };
      const form = h('form.qd-inv-form', { novalidate: true, on: { submit: (e) => { e.preventDefault(); if (!busy && name.value.trim()) send(); } } },
        h('h2', {}, 'صنف جديد'),
        h('p.qd-muted', {}, 'رقم الصنف والباركود الفارغ يُعطيان تلقائياً عند الحفظ.'),
        field('اسم الصنف *', name),
        h('div.qd-inv-grid', {}, field('النوع', kind), field('الفئة', category), field('الوحدة الأساسية *', unit), field('سعر البيع', price)),
        h('div.qd-inv-grid', {}, field('البراند', brand, null), h('div.qd-inv-field', {}, h('span', {}, '\u00a0'), addBrand)),
        field('الباركود', barcode),
        field('التتبع', tracking, 'لا يتغير بعد أول حركة إلا بصلاحية خاصة.'),
        h('fieldset.qd-coa-fieldset', {}, h('legend', {}, 'وحدات أكبر'), unitsBox,
          h('button.qd-link-btn', { type: 'button', on: { click: addUnit } }, '+ وحدة أكبر (كرتونة، علبة...)'),
          h('small.qd-muted', {}, 'كل وحدة تأخذ باركوداً داخلياً يبدأ بـ 200، يُطبع على الملصق ويُباع بالمسح.')),
        err,
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(undefined) } }, 'إلغاء'), submit));
      mount(panel, form);
      setTimeout(() => name.focus(), 30);
    });
    if (created?.id) {
      toast('حُفظ الصنف.', { kind: 'success' });
      showItem(created.id);
    }
  }

  mount(container, page);
  showList();
  load();
});
