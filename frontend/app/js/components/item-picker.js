// مكوّن اختيار الأصناف الموحّد (R6-02B-PLAN، معيار الفواتير): فلاتر تُرسل للخادم كلها
// (الفئة شجرياً بالبادئة، البراند أو «بلا براند»، الرصيد في مخزن الفاتورة، التتبع، والبحث)،
// واختيار عدة أصناف بكمية لكل منها، و«تحديد الكل الظاهر» مع «كمية للكل».
// itemFilters: شريط الفلاتر نفسه، تستعمله صفحة الأصناف أيضاً. pickItems: النافذة، تعيد [{ item, variant, qty }].
import { h, mount } from '../dom.js';
import { list } from '../api.js';
import { openDialog } from './dialog.js';
import { toast } from './toast.js';
import { base, loadAll, qty, num, trackingChip } from '../pages/inventory-common.js';

let cache = null;
async function lookups() {
  if (!cache) {
    const [categories, brands] = await Promise.all([loadAll('/categories').catch(() => []), loadAll('/brands').catch(() => [])]);
    cache = {
      categories: categories.filter((c) => c.status === 'active').sort((a, b) => String(a.code).localeCompare(String(b.code))),
      brands: brands.filter((b) => b.status !== 'inactive').sort((a, b) => a.name.localeCompare(b.name, 'ar')),
    };
  }
  return cache;
}
export function forgetLookups() { cache = null; }

/** الفلاتر كاستعلام: f = { q, category, brand, tracking, stock, le, warehouse }. */
export function itemsQuery(f) {
  const p = new URLSearchParams();
  for (const k of ['q', 'category', 'brand', 'tracking', 'warehouse']) if (f[k]) p.set(k, f[k]);
  if (f.warehouse && f.stock) {
    p.set('stock', f.stock);
    if (f.stock === 'le') p.set('le', String(Number.isFinite(f.le) ? f.le : 0));
  }
  const s = p.toString();
  return `${base()}/items${s ? `?${s}` : ''}`;
}

/** شريط الفلاتر. withStock: يظهر فلتر الرصيد حين يُعرف مخزن (الفاتورة أو المختار). */
// onPending: يُستدعى فور الكتابة في البحث (قبل انتهاء المهلة)، لتعطّل النافذة ما يعتمد على النتائج القديمة.
export function itemFilters(f, onChange, { warehouses = null, withSearch = true, withTracking = true, onPending = null } = {}) {
  const bar = h('div.qd-pick-filters');
  const fire = () => onChange({ ...f });
  let timer = null;
  (async () => {
    const { categories, brands } = await lookups();
    const sel = (label, value, options, onSet) => h('label.qd-inv-field.qd-pick-f', {}, h('span', {}, label),
      h('select', { on: { change: (e) => { onSet(e.target.value); fire(); } } }, ...options.map(([v, t]) => h('option', { value: v, selected: value === v }, t))));
    const le = h('input.qd-inv-num', { inputmode: 'numeric', dir: 'ltr', value: Number.isFinite(f.le) ? String(f.le) : '5', 'aria-label': 'حتى كمية',
      hidden: f.stock !== 'le', on: { change: (e) => { f.le = num(e.target.value); fire(); } } });
    mount(bar, [
      withSearch ? h('label.qd-inv-field.qd-pick-q', {}, h('span', {}, 'بحث'),
        h('input', { value: f.q || '', placeholder: 'الاسم أو الرقم أو الباركود', autocomplete: 'off',
          on: { input: (e) => { onPending?.(); clearTimeout(timer); timer = setTimeout(() => { f.q = e.target.value.trim(); fire(); }, 250); } } })) : null,
      // الفئة الأب تعرض أصنافها وأصناف كل فروعها (بادئة الرمز)
      sel('الفئة', f.category || '', [['', 'كل الفئات'], ...categories.map((c) => [c.code, `${'· '.repeat(Math.max(0, (c.depth || 1) - 1))}${c.name}`])], (v) => { f.category = v; }),
      sel('البراند', f.brand || '', [['', 'كل البراندات'], ['none', 'بلا براند'], ...brands.map((b) => [b.id, b.name])], (v) => { f.brand = v; }),
      warehouses ? sel('المخزن', f.warehouse || '', [['', 'كل المخازن'], ...warehouses.map((w) => [w.id, w.name])], (v) => { f.warehouse = v; if (!v) f.stock = ''; }) : null,
      f.warehouse ? h('div.qd-pick-stock', {}, sel('الرصيد', f.stock || '', [['', 'الكل'], ['in', 'متوفر'], ['out', 'نفد'], ['le', 'حتى حد']], (v) => { f.stock = v; le.hidden = v !== 'le'; if (v === 'le' && !Number.isFinite(f.le)) f.le = 5; }), le) : null,
      !withTracking ? null : sel('التتبع', f.tracking || '', [['', 'الكل'], ['none', 'عادي'], ['lot', 'دفعة'], ['serial', 'سيريال']], (v) => { f.tracking = v; }),
    ]);
  })();
  return bar;
}

/** أصناف الصنف متعدد الأشكال: نافذة اختيار الشكل. */
async function chooseVariant(p) {
  const vs = (p.variants || []).filter((v) => v.status !== 'inactive');
  if (vs.length <= 1) return vs[0] || null;
  return openDialog((panel, close) => mount(panel, [h('h2', {}, `اختر شكل «${p.name}»`),
    h('div.qd-inv-choices', {}, ...vs.map((x) => h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(x) } }, x.label || x.sku || 'بلا اسم'))),
    h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(null) } }, 'تخطّي'))]));
}

/**
 * نافذة الاختيار. warehouse: مخزن الفاتورة (يُفعّل فلتر الرصيد وعموده). withQty=false للجرد (بلا كميات).
 * تعيد مصفوفة { item, variant, qty } (item = قراءة الصنف كاملة)، أو [] عند الإلغاء.
 */
export async function pickItems({ title = 'اختيار أصناف', warehouse = null, withQty = true, stockOnly = false, exclude = [] } = {}) {
  const f = { q: '', category: '', brand: '', tracking: '', warehouse: warehouse || '', stock: stockOnly && warehouse ? 'in' : '', le: 5 };
  const chosen = new Map(); // id ⇒ { row, qty }
  const picked = await openDialog((panel, close) => {
    const listBox = h('div.qd-pick-list');
    const count = h('span.qd-muted');
    const allQty = h('input.qd-inv-num', { inputmode: 'decimal', dir: 'ltr', value: '1', 'aria-label': 'كمية للكل' });
    let rows = [];
    let next = null;
    let ctl = null;
    let seq = 0; // رقم آخر طلب: الاستجابة الأقدم تُهمل
    // «تحديد الكل الظاهر» معطّل من أول حرف في البحث أو تغيير فلتر حتى تصل النتائج الجديدة وتُرسم.
    const allBtn = h('button.qd-btn-secondary', { type: 'button', disabled: true, on: { click: () => selectAll() } }, 'تحديد الكل الظاهر');
    const pending = () => { allBtn.disabled = true; };
    const paintCount = () => { count.textContent = `${chosen.size} مختار`; };
    const rowEl = (r) => {
      const on = chosen.has(r.id);
      const q = h('input.qd-inv-num', { inputmode: 'decimal', dir: 'ltr', value: on ? String(chosen.get(r.id).qty) : '1', 'aria-label': `كمية ${r.name}`, hidden: !withQty || !on,
        on: { change: (e) => { const v = num(e.target.value); if (chosen.has(r.id)) chosen.get(r.id).qty = v; } } });
      const box = h('input', { type: 'checkbox', checked: on, 'aria-label': `اختيار ${r.name}`,
        on: { change: (e) => { if (e.target.checked) chosen.set(r.id, { row: r, qty: num(q.value) || 1 }); else chosen.delete(r.id); q.hidden = !withQty || !e.target.checked; paintCount(); } } });
      return h('label.qd-pick-row', {}, box,
        h('div.qd-inv-grow', {}, h('div.qd-inv-name', {}, r.name),
          h('div.qd-muted.qd-inv-sub', {}, h('span.qd-code', { dir: 'ltr' }, r.code || ''), r.category ? ` · ${r.category}` : '', r.brand ? ` · ${r.brand}` : '')),
        trackingChip(r.tracking),
        h('span.qd-pick-oh', {}, `${qty(r.on_hand)} ${r.base_unit}`), q);
    };
    const paint = () => mount(listBox, rows.length ? [...rows.map(rowEl), next ? h('button.qd-link-btn', { type: 'button', on: { click: () => load(true) } }, 'المزيد') : null]
      : h('p.qd-muted', {}, 'لا أصناف بهذه الفلاتر.'));
    const load = async (more = false) => {
      ctl?.abort(); ctl = new AbortController();
      const my = ++seq;
      pending();
      try {
        const res = await list(itemsQuery(f), { after: more ? next : null, signal: ctl.signal });
        if (my !== seq) return;
        const got = (res.items || []).filter((x) => x.kind !== 'service' && x.status === 'active' && !exclude.includes(x.id));
        rows = more ? rows.concat(got) : got;
        next = res.next || null;
        paint();
        allBtn.disabled = !rows.length;
      } catch (err) { if (err.name !== 'AbortError' && my === seq) mount(listBox, h('p.qd-muted', {}, err.message)); }
    };
    const selectAll = () => {
      if (allBtn.disabled) return;
      const v = num(allQty.value) || 1;
      for (const r of rows) chosen.set(r.id, { row: r, qty: v });
      paint(); paintCount();
    };
    mount(panel, [
      h('h2', {}, title),
      itemFilters(f, (nf) => { Object.assign(f, nf); load(); }, { onPending: pending }),
      h('div.qd-pick-bulk', {}, allBtn,
        withQty ? h('label.qd-pick-allq', {}, 'كمية للكل ', allQty) : null, count),
      listBox,
      h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close([]) } }, 'إلغاء'),
        h('button.qd-btn-primary', { type: 'button', on: { click: () => close([...chosen.values()]) } }, 'إدراج المختار')),
    ]);
    paintCount();
    load();
  });
  if (!picked?.length) return [];
  const out = [];
  for (const { row, qty: q } of picked) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const item = await list(`${base()}/items/${row.id}`);
      // eslint-disable-next-line no-await-in-loop
      const variant = await chooseVariant(item);
      if (variant) out.push({ item, variant, qty: withQty ? (Number.isFinite(q) && q > 0 ? q : 1) : null });
    } catch (err) { toast(err.message, { kind: 'error' }); }
  }
  return out;
}
