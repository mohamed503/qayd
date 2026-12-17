// المبيعات ← قوائم الأسعار (R6-5، P21 وK1–K18): القوائم، وبنودها بالمتغير ووحدة التعبئة، وتعيينها، ومعاينة السعر.
// الترتيب «الأخص يغلب» يحسبه الخادم وحده (preview_price)؛ الشاشة تعرض المرشحين والفائز كما يعيدهم.
import { h, mount } from '../dom.js';
import { list, get } from '../api.js';
import { getState, hasAny } from '../state.js';
import { registerPage } from '../router.js';
import { icon } from '../icons.js';
import { money } from '../format.js';
import { toast } from '../components/toast.js';
import { openDialog, confirmDialog } from '../components/dialog.js';
import { pickItems } from '../components/item-picker.js';
import { loadAll } from './accounts.js';
import { run, cbase, posError, SOURCE, LEVEL } from './pos-common.js';

const SCOPE = { company: 'الشركة كلها', branch: 'فرع', customer: 'زبون' };
const num = (v) => {
  const n = Number(String(v ?? '').replace(/[^\d.]/g, ''));
  return Number.isFinite(n) ? n : NaN;
};
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Tripoli' });

registerPage('price-lists', (container) => {
  const canManage = hasAny(['prices.manage']);
  const s = { lists: [], sel: null, doc: null, rows: [], dirty: false, tab: 'lists', customers: null };
  const head = h('div.qd-coa-head');
  const body = h('div');
  mount(container, h('div.qd-page.qp-admin', {}, head, body));

  const paintHead = () => mount(head, [h('h1', {}, 'قوائم الأسعار'),
    h('div.qp-kind', { role: 'tablist' },
      h(`button${s.tab === 'lists' ? '.on' : ''}`, { type: 'button', role: 'tab', 'aria-selected': s.tab === 'lists' ? 'true' : 'false', on: { click: () => { s.tab = 'lists'; paint(); } } }, 'القوائم'),
      h(`button${s.tab === 'preview' ? '.on' : ''}`, { type: 'button', role: 'tab', 'aria-selected': s.tab === 'preview' ? 'true' : 'false', on: { click: () => { s.tab = 'preview'; paint(); } } }, 'معاينة السعر')),
    canManage && s.tab === 'lists' ? h('button.qd-btn-primary', { type: 'button', on: { click: () => createList() } }, '+ قائمة أسعار') : null]);

  async function loadLists() {
    try { s.lists = (await list(`${cbase()}/price-lists`)).items || []; } catch (e) { toast(posError(e), { kind: 'error' }); s.lists = []; }
  }
  async function openList(id) {
    s.sel = id;
    s.dirty = false;
    try {
      const r = await list(`${cbase()}/price-lists/${id}`);
      // الرد { list, items } مباشرة (المسار page: 1)؛ items هنا بنود القائمة لا صفوف قائمة
      const row = r.list ? r : r.items?.[0];
      if (!row?.list) throw new Error('تعذّرت قراءة القائمة');
      s.doc = row.list;
      s.rows = (row.items || []).map((i) => ({ ...i, priceText: String(Number(i.price)) }));
    } catch (e) { toast(posError(e), { kind: 'error' }); s.doc = null; s.rows = []; }
    paint();
  }

  function paint() {
    paintHead();
    if (s.tab === 'preview') { mount(body, previewPane()); return; }
    const listBox = h('section.qd-card.qp-plist', { 'aria-label': 'القوائم' }, ...(s.lists.length ? s.lists.map((l) => h(`button.qp-prow${l.id === s.sel ? '.on' : ''}`, {
      type: 'button', 'data-list': l.id, on: { click: () => openList(l.id) } },
    h('b', {}, l.name), h('span.qd-muted', {}, `رقم ${l.no} · ${l.items} بند`),
    h('span.qp-asg', {}, ...((l.assignments || []).length ? l.assignments.map((a) => h('span.qd-chip.qd-chip-accent', {}, a.scope === 'company' ? SCOPE.company : `${SCOPE[a.scope]}: ${a.branchName || a.customerName || ''}`)) : [h('span.qd-chip', {}, 'غير معيَّنة')])),
    l.status === 'inactive' ? h('span.qd-chip.qd-chip-warn', {}, 'موقوفة') : null)) : [h('p.qp-empty', {}, canManage ? 'لا قوائم أسعار بعد. السعر الآن من بطاقة الصنف. أنشئ قائمة لفرع أو زبون أو للشركة.' : 'لا قوائم أسعار بعد.')]));
    mount(body, h('div.qp-pgrid', {}, listBox, h('section.qd-card.qp-pdetail', { 'aria-live': 'polite' }, s.doc ? detail() : h('p.qp-empty', {}, 'اختر قائمة لعرض بنودها وتعيينها.'))));
  }

  function detail() {
    const d = s.doc;
    const meta = s.lists.find((l) => l.id === d.id) || { assignments: [] };
    const msg = h('div');
    const rowEl = (r, i) => {
      const units = [r.baseUnit, r.unit, ...(r.units || [])].filter((u, k, a) => u && a.indexOf(u) === k);
      return h('tr', {},
        h('td.line', { 'data-l': 'الصنف' }, h('b', {}, r.productName), r.variant ? h('span.qd-muted', {}, ` · ${r.variantLabel || r.sku || ''}`) : h('span.qd-chip', {}, 'كل المتغيرات')),
        h('td.line', { 'data-l': 'الوحدة' }, canManage ? h('select', { 'aria-label': 'الوحدة', on: { change: (e) => { r.unit = e.target.value; s.dirty = true; } } },
          ...units.map((u) => h('option', { value: u, selected: u === r.unit }, u))) : r.unit),
        h('td.line', { 'data-l': 'سعر القائمة' }, canManage ? h('input.qd-inv-num', { inputmode: 'decimal', dir: 'ltr', value: r.priceText, 'aria-label': `سعر ${r.productName}`,
          on: { input: (e) => { r.priceText = e.target.value; s.dirty = true; } } }) : money(r.price)),
        h('td.line.qd-muted', { 'data-l': 'سعر البطاقة' }, r.cardPrice === null || r.cardPrice === undefined ? '—' : money(r.cardPrice)),
        canManage ? h('td', {}, h('button.qd-link-btn', { type: 'button', 'aria-label': `احذف ${r.productName}`, on: { click: () => { s.rows.splice(i, 1); s.dirty = true; paint(); } } }, icon('trash-2', { size: 16 }))) : null);
    };
    return [
      h('div.qp-dhead', {}, h('h2', {}, d.name), h('span.qd-muted', {}, `رقم ${d.no} · ${d.currency}`),
        d.status === 'inactive' ? h('span.qd-chip.qd-chip-warn', {}, 'موقوفة') : h('span.qd-chip.qd-chip-success', {}, 'فعّالة'),
        canManage ? h('button.qd-btn-secondary', { type: 'button', on: { click: () => renameList(d) } }, 'تعديل الاسم') : null,
        canManage ? h('button.qd-btn-secondary', { type: 'button', on: { click: () => toggleList(d) } }, d.status === 'inactive' ? 'تفعيل' : 'إيقاف') : null),
      h('h3', {}, 'التعيين'),
      h('p.qd-muted', {}, 'الأخص يغلب: قائمة الزبون، ثم قائمة الفرع، ثم قائمة الشركة، ثم سعر بطاقة الصنف. سعر الكرتونة بلا بند يُشتق من سعر الوحدة الأساسية × المعامل ويُوسم «مشتق».'),
      h('div.qp-asgs', {}, ...((meta.assignments || []).length ? meta.assignments.map((a) => h('div.qp-asgrow', {},
        h('span', {}, a.scope === 'company' ? SCOPE.company : `${SCOPE[a.scope]}: ${a.branchName || a.customerName || '—'}`),
        h('span.qd-muted', {}, `من ${a.startsOn}${a.endsOn ? ` إلى ${a.endsOn}` : ' بلا نهاية'}`),
        canManage ? h('button.qd-link-btn', { type: 'button', on: { click: () => unassign(a) } }, 'إلغاء التعيين') : null)) : [h('p.qd-muted', {}, 'غير معيَّنة، فلا تُستعمل في التسعير.')])),
      canManage ? h('button.qd-btn-secondary', { type: 'button', on: { click: () => assign(d) } }, '+ تعيين') : null,
      h('h3', {}, `البنود (${s.rows.length})`),
      s.rows.length ? h('table.qd-table.stack.qp-items', {}, h('thead', {}, h('tr', {}, h('th', {}, 'الصنف'), h('th', {}, 'الوحدة'), h('th', {}, 'سعر القائمة'), h('th', {}, 'سعر البطاقة'), canManage ? h('th', {}, '') : null)),
        h('tbody', {}, ...s.rows.map(rowEl))) : h('p.qp-empty', {}, 'لا بنود. أضف أصنافاً وحدّد سعر كل وحدة.'),
      msg,
      canManage ? h('div.qd-modal-actions', {},
        h('button.qd-btn-secondary', { type: 'button', on: { click: () => addItems() } }, '+ أصناف'),
        h('button.qd-btn-primary', { type: 'button', on: { click: () => saveItems(msg) } }, 'احفظ البنود')) : null,
    ];
  }

  async function createList() {
    const name = await askText('قائمة أسعار جديدة', 'الاسم', '');
    if (!name) return;
    const r = await run('prices.create_list', { name });
    if (!r) return;
    toast('أُنشئت القائمة', { kind: 'success' });
    await loadLists();
    // المعرّف من الرد، وإلا من القائمة المحدَّثة بالاسم (رقم القائمة الأكبر)
    const id = r.result?.id || r.id || s.lists.filter((l) => l.name === name).sort((a, b) => b.no - a.no)[0]?.id;
    if (id) await openList(id); else paint();
  }
  async function renameList(d) {
    const name = await askText('تعديل اسم القائمة', 'الاسم', d.name);
    if (!name || name === d.name) return;
    if (await run('prices.update_list', { list: d.id, name }, { expectedVersion: d.version })) { await loadLists(); openList(d.id); }
  }
  async function toggleList(d) {
    const to = d.status === 'inactive' ? 'active' : 'inactive';
    if (to === 'inactive' && !(await confirmDialog({ title: 'إيقاف القائمة؟', message: 'تتوقف عن التسعير فوراً في كل نقاط البيع، ويعود السعر للمستوى الأعم.', confirmLabel: 'أوقف', danger: true }))) return;
    if (await run('prices.update_list', { list: d.id, status: to }, { expectedVersion: d.version })) { await loadLists(); openList(d.id); }
  }

  async function addItems() {
    const picked = await pickItems({ title: 'أصناف القائمة', withQty: false });
    for (const { item, variant } of picked) {
      const units = (variant.units || []).filter((u) => Number(u.factor) !== 1).map((u) => u.unit);
      const many = (item.variants || []).filter((v) => v.status !== 'inactive').length > 1;
      s.rows.push({ product: item.id, productName: item.name, variant: many ? variant.id : null, variantLabel: variant.label, sku: variant.sku,
        unit: item.base_unit, baseUnit: item.base_unit, units, price: null, priceText: '', cardPrice: variant.price });
    }
    if (picked.length) { s.dirty = true; paint(); }
  }

  async function saveItems(msg) {
    const items = [];
    for (const [i, r] of s.rows.entries()) {
      const p = num(r.priceText);
      if (!(p >= 0) || r.priceText === '') { mount(msg, h('p.qd-form-error', { role: 'alert' }, `السطر ${i + 1}: اكتب السعر.`)); return; }
      items.push({ ...(r.variant ? { variant: r.variant } : { product: r.product }), unit: r.unit, price: p });
    }
    const r = await run('prices.set_items', { list: s.doc.id, items }, { msg });
    if (!r) return;
    toast('حُفظت البنود', { kind: 'success' });
    await loadLists();
    openList(s.doc.id);
  }

  async function assign(d) {
    if (!s.customers) s.customers = await loadAll(`${cbase()}/parties?role=customer`).catch(() => []);
    const branches = getState().branches || [];
    const out = await openDialog((panel, close) => {
      const f = { scope: 'branch', branch: branches[0]?.id || '', customer: '', startsOn: today(), endsOn: '' };
      const err = h('div');
      const pnt = () => mount(panel, [h('h2', {}, `تعيين «${d.name}»`),
        h('label.qd-inv-field', {}, h('span', {}, 'النطاق'), h('select', { on: { change: (e) => { f.scope = e.target.value; pnt(); } } },
          ...Object.entries(SCOPE).map(([k, v]) => h('option', { value: k, selected: f.scope === k }, v)))),
        f.scope === 'branch' ? h('label.qd-inv-field', {}, h('span', {}, 'الفرع'), h('select', { on: { change: (e) => { f.branch = e.target.value; } } },
          ...branches.map((b) => h('option', { value: b.id, selected: f.branch === b.id }, b.name)))) : null,
        f.scope === 'customer' ? h('label.qd-inv-field', {}, h('span', {}, 'الزبون'), h('select', { on: { change: (e) => { f.customer = e.target.value; } } },
          h('option', { value: '' }, s.customers.length ? 'اختر الزبون' : 'لا زبائن مسجّلون'), ...s.customers.map((c) => h('option', { value: c.id, selected: f.customer === c.id }, c.name)))) : null,
        h('div.qp-two', {}, h('label.qd-inv-field', {}, h('span', {}, 'من تاريخ'), h('input', { type: 'date', value: f.startsOn, on: { input: (e) => { f.startsOn = e.target.value; } } })),
          h('label.qd-inv-field', {}, h('span', {}, 'إلى تاريخ (اختياري)'), h('input', { type: 'date', value: f.endsOn, on: { input: (e) => { f.endsOn = e.target.value; } } }))),
        err,
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(null) } }, 'إلغاء'),
          h('button.qd-btn-primary', { type: 'button', on: { click: async () => {
            const payload = { list: d.id, scope: f.scope, ...(f.scope === 'branch' ? { branch: f.branch } : {}), ...(f.scope === 'customer' ? { customer: f.customer } : {}),
              ...(f.startsOn ? { startsOn: f.startsOn } : {}), ...(f.endsOn ? { endsOn: f.endsOn } : {}) };
            if (await run('prices.assign', payload, { msg: err })) close(true);
          } } }, 'عيّن'))]);
      pnt();
    });
    if (out) { toast('عُيّنت القائمة', { kind: 'success' }); await loadLists(); paint(); }
  }

  async function unassign(a) {
    if (!(await confirmDialog({ title: 'إلغاء التعيين؟', message: 'يتوقف استعمال القائمة لهذا النطاق.', confirmLabel: 'ألغِ التعيين', danger: true }))) return;
    if (await run('prices.unassign', { assignment: a.id })) { await loadLists(); paint(); }
  }

  // ── معاينة السعر ──
  const pv = { item: null, variant: null, unit: '', customer: '', branch: getState().branchId || '', date: today(), rows: null, err: '' };
  function previewPane() {
    const branches = getState().branches || [];
    const units = pv.variant ? [pv.item.base_unit, ...(pv.variant.units || []).filter((u) => Number(u.factor) !== 1).map((u) => u.unit)] : [];
    const out = h('div');
    if (pv.rows) {
      mount(out, pv.rows.length ? h('table.qd-table.stack.qp-cands', {}, h('thead', {}, h('tr', {}, h('th', {}, 'المستوى'), h('th', {}, 'المصدر'), h('th', {}, 'السعر'), h('th', {}, ''))),
        h('tbody', {}, ...pv.rows.map((c) => h(`tr${c.winner ? '.qp-win' : ''}`, {},
          h('td.line', { 'data-l': 'المستوى' }, LEVEL[c.level] || c.level),
          h('td.line', { 'data-l': 'المصدر' }, c.source === 'list' ? `قائمة «${c.list_name}»${c.starts_on ? ` من ${c.starts_on}` : ''}` : SOURCE[c.source] || c.source),
          h('td.line', { 'data-l': 'السعر' }, h('b', {}, money(c.price)), c.by_factor ? h('span.qd-chip.qd-chip-info', {}, `مشتق ×${Number(c.factor)}`) : null),
          h('td.line', { 'data-l': '' }, c.winner ? h('span.qd-chip.qd-chip-success', {}, 'السعر المطبَّق') : h('span.qd-muted', {}, 'أعم، لا يُطبَّق')))))) : h('p.qp-empty', {}, 'لا سعر بيع لهذا الصنف أو الوحدة.'));
    } else if (pv.err) mount(out, h('p.qd-form-error', { role: 'alert' }, pv.err));
    return h('section.qd-card.qp-preview', {},
      h('p.qd-muted', {}, 'اختر صنفاً ووحدة، ثم الزبون أو الفرع والتاريخ، فيعرض الخادم كل السعر المرشح والفائز.'),
      h('div.qp-pvform', {},
        h('div.qd-inv-field', {}, h('span', {}, 'الصنف'), h('button.qd-btn-secondary', { type: 'button', on: { click: async () => {
          const [x] = await pickItems({ title: 'صنف للمعاينة', withQty: false });
          if (x) { pv.item = x.item; pv.variant = x.variant; pv.unit = x.item.base_unit; pv.rows = null; paint(); }
        } } }, pv.item ? `${pv.item.name}${pv.variant?.label ? ` · ${pv.variant.label}` : ''}` : 'اختر صنفاً')),
        h('label.qd-inv-field', {}, h('span', {}, 'الوحدة'), h('select', { disabled: !pv.variant, on: { change: (e) => { pv.unit = e.target.value; } } }, ...units.map((u) => h('option', { value: u, selected: u === pv.unit }, u)))),
        h('label.qd-inv-field', {}, h('span', {}, 'الفرع'), h('select', { on: { change: (e) => { pv.branch = e.target.value; } } }, h('option', { value: '' }, '—'),
          ...branches.map((b) => h('option', { value: b.id, selected: pv.branch === b.id }, b.name)))),
        h('label.qd-inv-field', {}, h('span', {}, 'الزبون'), h('select', { on: { focus: async (e) => {
          if (s.customers) return;
          s.customers = await loadAll(`${cbase()}/parties?role=customer`).catch(() => []);
          mount(e.target, [h('option', { value: '' }, 'زبون نقدي'), ...s.customers.map((c) => h('option', { value: c.id }, c.name))]);
        }, change: (e) => { pv.customer = e.target.value; } } }, h('option', { value: '' }, 'زبون نقدي'), ...(s.customers || []).map((c) => h('option', { value: c.id, selected: pv.customer === c.id }, c.name)))),
        h('label.qd-inv-field', {}, h('span', {}, 'التاريخ'), h('input', { type: 'date', value: pv.date, on: { input: (e) => { pv.date = e.target.value; } } })),
        h('button.qd-btn-primary', { type: 'button', disabled: !pv.variant, on: { click: () => preview() } }, 'اعرض السعر')),
      out);
  }
  async function preview() {
    const q = new URLSearchParams({ variant: pv.variant.id, unit: pv.unit });
    if (pv.customer) q.set('customer', pv.customer);
    if (pv.branch) q.set('branch', pv.branch);
    if (pv.date) q.set('date', pv.date);
    try {
      pv.rows = (await get(`${cbase()}/price-preview?${q}`)).body.items || [];
      pv.err = '';
    } catch (e) { pv.rows = null; pv.err = posError(e); }
    paint();
  }

  paint();
  loadLists().then(() => paint());
});

function askText(title, label, value) {
  return openDialog((panel, close) => {
    const inp = h('input', { value, maxlength: '80', 'aria-label': label });
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); close(inp.value.trim()); } });
    mount(panel, [h('h2', {}, title), h('label.qd-inv-field', {}, h('span', {}, label), inp),
      h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close('') } }, 'إلغاء'),
        h('button.qd-btn-primary', { type: 'button', on: { click: () => close(inp.value.trim()) } }, 'حفظ'))]);
    inp.focus();
  });
}
