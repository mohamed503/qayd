// سطور الفاتورة المشتركة لفواتير المخزون (المناقلة، الطلب من فرع): جدول بوحدة وكمية لكل سطر،
// وسطر إدخال أخير (باركود بـEnter، أو اسم باقتراحات)، وزر «اختيار من القائمة» يفتح مكوّن الاختيار الموحّد.
// سطر = { variant, unit, qty, name, code, label, baseUnit, unitName, factor, tracking, expiry, units, serials? }.
import { h, mount } from '../dom.js';
import { list, get } from '../api.js';
import { openDialog } from './dialog.js';
import { toast } from './toast.js';
import { icon } from '../icons.js';
import { pickItems } from './item-picker.js';
import { base, qty, num, trackingChip } from '../pages/inventory-common.js';

export const round3 = (n) => Math.round(n * 1000) / 1000;
export const baseQty = (l) => round3((Number.isFinite(l.qty) ? l.qty : 0) * (l.factor || 1));

/** سطر من بطاقة الخادم (variant_card مدموجة في سطر المسودة أو المستند). */
export function fromCard(c) {
  return {
    variant: c.variant, unit: c.unit || null, qty: Number(c.qty), name: c.name, code: c.code, label: c.label, baseUnit: c.baseUnit,
    unitName: c.unitName || c.baseUnit, factor: Number(c.factor) || 1, tracking: c.tracking || 'none', expiry: Boolean(c.expiry),
    units: c.units || [], serials: Array.isArray(c.serials) ? c.serials.filter((s) => typeof s === 'string') : [],
  };
}

/** سطر من قراءة الصنف وشكله. */
export function fromItem(p, v, unitId = null, q = 1) {
  const u = (v.units || []).find((x) => x.id === unitId);
  return {
    variant: v.id, unit: u ? u.id : null, qty: q, name: p.name, code: p.code, label: (p.variants || []).length > 1 ? v.label : null,
    baseUnit: p.base_unit, unitName: u ? u.unit : p.base_unit, factor: u ? Number(u.factor) : 1,
    tracking: p.tracking?.kind || 'none', expiry: Boolean(p.tracking?.expiry), units: v.units || [], serials: [],
  };
}

/**
 * يرسم جدول السطور. opts: { lines, ro, warehouse (لفلتر الرصيد في الاختيار), onChange(), extra: [{ label, render(l, i) }], serialScan }.
 * serialScan: يُظهر زر مسح القطع لسطور السيريال (المناقلة).
 */
export function linesTable(opts) {
  const { lines, ro, onChange, extra = [] } = opts;
  const add = (line) => {
    const same = lines.find((l) => l.variant === line.variant && l.unit === line.unit);
    if (same) same.qty = round3((Number.isFinite(same.qty) ? same.qty : 0) + (Number.isFinite(line.qty) ? line.qty : 1));
    else lines.push(line);
    onChange();
  };
  const rows = lines.map((l, i) => {
    const unitCell = ro || !l.units.length ? h('span', {}, l.unitName || l.baseUnit)
      : h('select.qd-inv-mini', { 'aria-label': 'الوحدة', on: { change: (e) => {
        const u = l.units.find((x) => x.id === e.target.value);
        l.unit = u ? u.id : null; l.unitName = u ? u.unit : l.baseUnit; l.factor = u ? Number(u.factor) : 1; onChange();
      } } }, h('option', { value: '', selected: !l.unit }, l.baseUnit), ...l.units.map((u) => h('option', { value: u.id, selected: l.unit === u.id }, u.unit)));
    return h('tr', {},
      h('td.qd-muted', {}, String(i + 1)),
      h('td', {}, h('div.qd-inv-name', {}, l.label ? `${l.name} — ${l.label}` : l.name),
        h('div.qd-muted.qd-inv-sub', {}, h('span.qd-code', { dir: 'ltr' }, l.code || ''), ' ', l.tracking !== 'none' ? trackingChip(l.tracking, { expiry: l.expiry }) : null)),
      h('td', {}, unitCell, l.factor > 1 ? h('span.qd-muted', {}, ` (${qty(l.factor)} ${l.baseUnit})`) : null),
      h('td', {}, ro ? qty(l.qty) : h('input.qd-inv-num', { inputmode: 'decimal', dir: 'ltr', value: Number.isFinite(l.qty) ? String(l.qty) : '', 'aria-label': 'الكمية',
        on: { change: (e) => { l.qty = num(e.target.value); onChange(); } } })),
      ...extra.map((c) => h('td', {}, c.render(l, i))),
      h('td', {}, ro ? null : h('button.qd-link-btn', { type: 'button', 'aria-label': 'حذف السطر', on: { click: () => { lines.splice(i, 1); onChange(); } } }, '✕')));
  });
  return h('div.qd-table-wrap', {}, h('table.qd-table.qd-inv-lines', {},
    h('thead', {}, h('tr', {}, ...['م', 'الصنف', 'الوحدة', 'الكمية', ...extra.map((c) => c.label), ''].map((t) => h('th', {}, t)))),
    h('tbody', {}, ...rows, ro ? null : entryRow(add, () => opts.warehouse, extra.length + 5))));
}

function entryRow(add, warehouse, cols) {
  let suggest = [];
  let at = 0;
  const codeIn = h('input.qd-inv-mini', { dir: 'ltr', placeholder: 'باركود', 'aria-label': 'الباركود', autocomplete: 'off',
    on: { keydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); byBarcode(e.target.value.trim()); e.target.value = ''; } } } });
  const nameIn = h('input.qd-inv-mini.qd-inv-grow', { placeholder: 'اكتب اسم الصنف أو رقمه', 'aria-label': 'إضافة صنف', autocomplete: 'off' });
  const menu = h('div.qd-inv-acmenu', { role: 'listbox' });
  menu.hidden = true;
  let timer = null;
  let ctl = null;
  const draw = () => {
    menu.hidden = !suggest.length;
    mount(menu, suggest.map((p, k) => h(`div.qd-inv-aci${k === at ? '.qd-on' : ''}`, { role: 'option', 'aria-selected': k === at ? 'true' : 'false',
      on: { mousedown: (e) => { e.preventDefault(); pick(p); } } }, h('b', {}, p.name), h('span.qd-muted', {}, ` ${p.code || ''} · ${p.base_unit}`))));
  };
  async function variantOf(p) {
    const vs = (p.variants || []).filter((v) => v.status !== 'inactive');
    if (vs.length <= 1) return vs[0];
    return openDialog((panel, close) => mount(panel, [h('h2', {}, `اختر شكل «${p.name}»`),
      h('div.qd-inv-choices', {}, ...vs.map((x) => h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(x) } }, x.label || x.sku || 'بلا اسم'))),
      h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(undefined) } }, 'إلغاء'))]));
  }
  async function pick(item) {
    suggest = []; draw(); nameIn.value = '';
    try {
      const p = await list(`${base()}/items/${item.id}`);
      const v = await variantOf(p);
      if (v) { add(fromItem(p, v)); toast(`أُضيف «${p.name}»`); }
    } catch (err) { toast(err.message, { kind: 'error' }); }
  }
  async function byBarcode(code) {
    if (!code) return;
    try {
      const { body } = await get(`${base()}/barcodes?code=${encodeURIComponent(code)}`);
      if (!body?.variant_id || body.kind === 'service') { toast('لا صنف مخزني بهذا الباركود', { kind: 'error' }); return; }
      const p = await list(`${base()}/items/${body.product_id}`);
      const v = (p.variants || []).find((x) => x.id === body.variant_id);
      if (v) add(fromItem(p, v, body.unit_id));
    } catch (err) { toast(err.code === 'NOT_FOUND' || err.code === 'VALIDATION' ? 'لا صنف بهذا الباركود' : err.message, { kind: 'error' }); }
  }
  nameIn.addEventListener('input', () => {
    clearTimeout(timer);
    const q = nameIn.value.trim();
    if (!q) { suggest = []; draw(); return; }
    timer = setTimeout(async () => {
      ctl?.abort(); ctl = new AbortController();
      try {
        const res = await list(`${base()}/items?q=${encodeURIComponent(q)}`, { signal: ctl.signal });
        suggest = (res.items || []).filter((p) => p.kind !== 'service' && p.status === 'active').slice(0, 6);
        at = 0; draw();
      } catch (err) { if (err.name !== 'AbortError') toast(err.message, { kind: 'error' }); }
    }, 200);
  });
  nameIn.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' && suggest.length) { e.preventDefault(); at = (at + 1) % suggest.length; draw(); }
    if (e.key === 'ArrowUp' && suggest.length) { e.preventDefault(); at = (at - 1 + suggest.length) % suggest.length; draw(); }
    if (e.key === 'Enter') { e.preventDefault(); if (suggest[at]) pick(suggest[at]); }
    if (e.key === 'Escape') { suggest = []; draw(); }
  });
  nameIn.addEventListener('blur', () => setTimeout(() => { suggest = []; draw(); }, 150));
  const fromList = h('button.qd-btn-secondary.qd-inv-mini', { type: 'button', on: { click: async () => {
    const got = await pickItems({ warehouse: warehouse() || null });
    for (const g of got) add(fromItem(g.item, g.variant, null, g.qty));
    if (got.length) toast(`أُضيف ${got.length} صنفاً`);
  } } }, 'اختيار من القائمة');
  return h('tr.qd-inv-entry', {}, h('td.qd-muted', {}, '+'), h('td', { colspan: cols - 1 },
    h('div.qd-inv-acwrap', {}, codeIn, nameIn, icon('search', { size: 16 }), menu, fromList)));
}

/** نافذة مسح أرقام القطع (سيريال أو IMEI): رقم في كل سطر. تعيد المصفوفة أو undefined. */
export function scanDialog({ title, need = null, initial = [], hint = 'رقم في كل سطر، أو امسحها بالقارئ واحداً بعد الآخر.' }) {
  return openDialog((panel, close) => {
    const area = h('textarea.qd-inv-serials', { rows: 8, dir: 'ltr', 'aria-label': 'الأرقام التسلسلية' });
    area.value = initial.join('\n');
    const count = h('p.qd-muted');
    const vals = () => [...new Set(area.value.split(/\s+/).filter(Boolean))];
    const upd = () => { count.textContent = need == null ? `${vals().length} قطعة` : `${vals().length} من ${qty(need)}`; };
    area.addEventListener('input', upd); upd();
    mount(panel, [h('h2', {}, title), h('p.qd-muted', {}, hint), area, count,
      h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(undefined) } }, 'إلغاء'),
        h('button.qd-btn-primary', { type: 'button', on: { click: () => close(vals()) } }, 'حفظ'))]);
    setTimeout(() => area.focus(), 30);
  });
}

/** نافذة نص قصير (سبب، ملاحظة). تعيد النص أو undefined. min: أقل طول. */
export function reasonDialog({ title, message, label = 'السبب', min = 3, confirmLabel = 'تأكيد', danger = false, optional = false }) {
  return openDialog((panel, close) => {
    const input = h('textarea', { rows: 3, maxlength: 300, 'aria-label': label });
    const err = h('p.qd-field-error');
    mount(panel, [h('h2', {}, title), message ? h('p.qd-muted', {}, message) : null, h('label.qd-inv-field', {}, h('span', {}, optional ? `${label} (اختياري)` : label), input), err,
      h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(undefined) } }, 'إلغاء'),
        h(`button.${danger ? 'qd-btn-danger' : 'qd-btn-primary'}`, { type: 'button', on: { click: () => {
          const v = input.value.trim();
          if (!(optional && !v) && v.length < min) { err.textContent = `اكتب ${label} (${min} أحرف على الأقل).`; return; }
          close(v);
        } } }, confirmLabel))]);
    setTimeout(() => input.focus(), 30);
  });
}
