// المخزون ← بضاعة أول المدة (R6-2 الجزء أ، حسب النموذج المعتمد): فاتورة حقيقية بشكل واجهة الفاتورة.
// القائمة: الكل / المسودات / المُرحَّلة. المسودة بلا رقم (الترقيم بلا فجوات)، والرقم يُعطى عند الترحيل.
// شاشة العمل: رأس (المخزن، التاريخ، الرقم، الحساب المقابل، ملاحظة)، وسطور بسطر إدخال أخير (باركود أو اسم)،
// والوحدة لكل سطر، والتتبع (دفعة أو سيريال)، والقيد المرفق، وحفظ كمسودة، وترحيل F9.
import { h, mount } from '../dom.js';
import { list, get, command } from '../api.js';
import { hasAny } from '../state.js';
import { registerPage } from '../router.js';
import { renderTable } from '../components/table.js';
import { openDialog, confirmDialog } from '../components/dialog.js';
import { toast } from '../components/toast.js';
import { errorBox, unknownOutcomeNotice } from '../components/form.js';
import { icon } from '../icons.js';
import { money, dateOnly } from '../format.js';
import { base, loadWarehouses, sellable, today, qty, num, trackingChip } from './inventory-common.js';
import { pickItems } from '../components/item-picker.js';

const STATUS = { draft: ['مسودة', 'qd-chip-warn'], posted: ['مُرحَّلة', 'qd-chip-success'] };
const statusChip = (s) => h(`span.qd-chip.${STATUS[s]?.[1] || ''}`, {}, STATUS[s]?.[0] || s);
const round3 = (n) => Math.round(n * 1000) / 1000;
const lineTotal = (l) => (Number.isFinite(l.qty) && Number.isFinite(l.cost) ? round3(l.qty * l.cost) : 0);
const baseQty = (l) => round3((Number.isFinite(l.qty) ? l.qty : 0) * (l.factor || 1));

/** السطر مكتمل التتبع؟ دفعة: مجموع كميات الدفعات = الكمية بالوحدة الأساسية؛ سيريال: عدد الأرقام = الكمية. */
function trackingOk(l) {
  if (l.tracking === 'serial') return l.serials.length === baseQty(l);
  if (l.tracking === 'lot') return l.lots.length > 0 && round3(l.lots.reduce((a, x) => a + Number(x.qty || 0), 0)) === baseQty(l) && (!l.expiry || l.lots.every((x) => x.expiry));
  return true;
}
const lineOk = (l) => l.qty > 0 && Number.isFinite(l.cost) && l.cost >= 0 && trackingOk(l);

registerPage('opening', (container) => {
  const canEdit = hasAny(['inventory.adjust']);
  const page = h('div.qd-page');
  let filter = '';
  let warehouses = [];
  let doc = null; // شاشة العمل الحالية
  mount(container, page);

  // ——— القائمة ———
  function showList() {
    doc = null;
    const tableBox = h('div');
    const chips = h('div.qd-inv-filters', {}, ...[['', 'الكل'], ['draft', 'المسودات'], ['posted', 'المُرحَّلة']].map(([k, l]) => h(`button.qd-inv-fchip${filter === k ? '.qd-on' : ''}`, {
      type: 'button', 'aria-pressed': filter === k ? 'true' : 'false', on: { click: () => { filter = k; showList(); } },
    }, l)));
    mount(page, [
      h('div.qd-inv-head', {}, h('h1', {}, 'بضاعة أول المدة'),
        canEdit ? h('button.qd-btn-primary', { type: 'button', on: { click: () => openDoc(null) } }, '+ فاتورة أول المدة') : null),
      chips, tableBox,
      h('p.qd-muted.qd-inv-note', {}, 'المسودة لا تأخذ رقماً، فيبقى الترقيم بلا فجوات. الرقم يُعطى عند الترحيل.'),
    ]);
    const table = renderTable(tableBox, {
      columns: [
        { key: 'number', label: 'الفاتورة', render: (o) => h('div', {}, h('div.qd-inv-name', {}, o.number ? h('span.qd-code', { dir: 'ltr' }, o.number) : 'مسودة بلا رقم'), o.note ? h('div.qd-muted.qd-inv-sub', {}, o.note) : null) },
        { key: 'doc_date', label: 'التاريخ', render: (o) => String(o.doc_date || '').slice(0, 10) },
        { key: 'warehouse', label: 'المخزن' },
        { key: 'lines', label: 'البنود', render: (o) => String(o.lines) },
        { key: 'total', label: 'القيمة', render: (o) => (o.total == null ? '—' : money(o.total)) },
        { key: 'status', label: 'الحالة', render: (o) => statusChip(o.status) },
      ],
      fetchPage: (after) => list(`${base()}/opening-stock${filter ? `?status=${filter}` : ''}`, { after }),
      emptyTitle: 'لا فواتير هنا',
      emptyMessage: canEdit && !filter ? 'ابدأ بـ«+ فاتورة أول المدة».' : undefined,
    });
    tableBox.addEventListener('click', (e) => {
      const tr = e.target.closest('tbody tr');
      if (!tr) return;
      const row = table.getRows()[Array.from(tr.parentNode.children).indexOf(tr)];
      if (row) openDoc(row.id);
    });
  }

  // ——— شاشة العمل ———
  async function openDoc(id) {
    mount(page, h('div.qd-loading', {}, 'تحميل...'));
    try {
      if (!warehouses.length) warehouses = (await loadWarehouses()).filter(sellable);
      if (id) {
        const d = await list(`${base()}/opening-stock/${id}`);
        doc = {
          id: d.id, version: d.version, status: d.status, number: d.number, warehouse: d.warehouse_id, date: String(d.doc_date).slice(0, 10),
          note: d.note || '', journal: d.journal || [], updated: d.updated_at, dirty: false,
          lines: (d.lines || []).map((l) => ({
            variant: l.variant, unit: l.unit || null, qty: Number(l.qty), cost: l.cost == null ? NaN : Number(l.cost),
            lots: (l.lots || []).map((x) => ({ lot_no: x.lot_no, expiry: x.expiry || '', qty: Number(x.qty) })), serials: l.serials || [],
            name: l.name, code: l.code, label: l.label, baseUnit: l.baseUnit, unitName: l.unitName, factor: Number(l.factor) || 1,
            tracking: l.tracking, expiry: Boolean(l.expiry), units: l.units || [],
          })),
        };
      } else {
        doc = { id: null, version: null, status: 'draft', number: null, warehouse: warehouses[0]?.id || '', date: today(), note: '', journal: [], lines: [], dirty: false };
      }
    } catch (err) {
      mount(page, [backButton(), errorBox(err.message)]);
      return;
    }
    tab = 'lines';
    paint();
  }

  let tab = 'lines';
  let busy = false;
  const msg = h('div');

  function backButton() {
    return h('button.qd-link-btn.qd-inv-back', { type: 'button', on: { click: async () => {
      if (doc?.dirty && !(await confirmDialog({ title: 'تغييرات غير محفوظة', message: 'ستُفقد التغييرات منذ آخر حفظ.', confirmLabel: 'خروج بلا حفظ', danger: true }))) return;
      showList();
    } } }, '‹ فواتير أول المدة');
  }

  const total = () => round3(doc.lines.reduce((a, l) => a + lineTotal(l), 0));
  const touch = () => { doc.dirty = true; };

  function paint() {
    const ro = doc.status === 'posted' || !canEdit;
    const bad = doc.lines.filter((l) => !lineOk(l)).length;
    const T = total();
    const field = (label, input) => h('label.qd-inv-field', {}, h('span', {}, label), input);
    const whSelect = h('select', { disabled: ro, on: { change: (e) => { doc.warehouse = e.target.value; touch(); } } },
      ...warehouses.map((w) => h('option', { value: w.id, selected: doc.warehouse === w.id }, w.name)));
    if (doc.warehouse && !warehouses.some((w) => w.id === doc.warehouse)) whSelect.appendChild(h('option', { value: doc.warehouse, selected: true }, 'مخزن غير متاح'));
    const header = h('div.qd-inv-wbhdr', {},
      field('المخزن *', whSelect),
      field('تاريخ أول المدة', h('input', { type: 'date', value: doc.date, disabled: ro, on: { change: (e) => { doc.date = e.target.value; touch(); } } })),
      field('رقم الفاتورة', h('input', { value: doc.number || 'يُعطى عند الترحيل', disabled: true, dir: doc.number ? 'ltr' : undefined })),
      field('الحساب المقابل', h('input', { value: 'حقوق ملكية افتتاحية', disabled: true })),
      field('ملاحظة', h('input', { value: doc.note, maxlength: 300, placeholder: 'بيان أو مرجع', disabled: ro, on: { input: (e) => { doc.note = e.target.value; touch(); } } })));

    const tools = ro ? [] : [
      doc.id && doc.status === 'draft' ? h('button.qd-btn-secondary', { type: 'button', disabled: busy, on: { click: remove } }, 'حذف المسودة') : null,
      h('button.qd-btn-secondary', { type: 'button', disabled: busy, on: { click: () => save() } }, 'حفظ كمسودة'),
      h('button.qd-btn-primary', { type: 'button', disabled: busy || bad > 0 || !doc.lines.length, 'data-post': '1', on: { click: post } }, 'ترحيل (F9)'),
    ];
    const tabs = h('div.qd-section-tabs.qd-inv-wtabs', { role: 'tablist' },
      h(`button.qd-section-tab${tab === 'lines' ? '.active' : ''}`, { type: 'button', role: 'tab', 'aria-selected': tab === 'lines' ? 'true' : 'false', on: { click: () => { tab = 'lines'; paint(); } } }, `تفاصيل الفاتورة (${doc.lines.length})`),
      h(`button.qd-section-tab${tab === 'je' ? '.active' : ''}`, { type: 'button', role: 'tab', 'aria-selected': tab === 'je' ? 'true' : 'false', on: { click: () => { tab = 'je'; paint(); } } }, 'القيد المرفق'));

    const footState = doc.status === 'posted' ? h('div.qd-inv-ok', {}, 'مُرحَّلة. لا تُعدَّل، وتُصحَّح بمستند عكسي.')
      : bad ? h('div.qd-inv-warn', {}, `${bad === 1 ? 'بند واحد ينقصه' : `${bad} بنود ينقصها`} الكمية أو التكلفة أو التتبع (سيريال أو دفعة). تُحفظ كمسودة، والترحيل ينتظر إكمالها.`)
        : doc.lines.length ? h('div.qd-inv-ok', {}, 'كل البنود مكتملة وجاهزة للترحيل.') : h('div.qd-muted', {}, 'أضف أصنافاً من السطر الأخير في الجدول.');

    mount(page, [
      backButton(),
      h('section.qd-card.qd-inv-wb', {},
        h('div.qd-inv-wbtop', {},
          h('div.qd-inv-wbtitle', {}, h('b', {}, 'فاتورة بضاعة أول المدة'), statusChip(doc.status), doc.number ? h('span.qd-code', { dir: 'ltr' }, doc.number) : null),
          h('div.qd-inv-wbtools', {}, ...tools)),
        header, tabs,
        tab === 'je' ? journalView(T) : linesView(ro),
        msg,
        h('div.qd-inv-wbfoot', {},
          h('div', {}, h('span.qd-muted', {}, 'عدد البنود '), h('b', {}, String(doc.lines.length))),
          footState,
          h('div.qd-inv-total', {}, h('span', {}, 'قيمة البضاعة'), h('b', {}, `${money(T)} د.ل`)))),
    ]);
  }

  function journalView(T) {
    if (doc.status === 'posted' && doc.journal.length) {
      return h('div.qd-inv-je', {}, ...doc.journal.map((je) => h('div', {},
        h('p', {}, h('span.qd-code', { dir: 'ltr' }, je.number), ' · ', dateOnly(je.date)),
        h('table.qd-table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'الحساب'), h('th', {}, 'مدين'), h('th', {}, 'دائن'))),
          h('tbody', {}, ...(je.lines || []).map((l) => h('tr', {}, h('td', {}, h('span.qd-code', { dir: 'ltr' }, l.code), ' ', l.account),
            h('td', {}, Number(l.amount) > 0 ? money(l.amount) : '—'), h('td', {}, Number(l.amount) < 0 ? money(-Number(l.amount)) : '—')))))),
      ), h('p.qd-muted', {}, 'هذا القيد رُحّل مع الفاتورة.'));
    }
    return h('div.qd-inv-je', {},
      h('table.qd-table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'الحساب'), h('th', {}, 'مدين'), h('th', {}, 'دائن'))),
        h('tbody', {},
          h('tr', {}, h('td', {}, 'المخزون'), h('td', {}, money(T)), h('td', {}, '—')),
          h('tr', {}, h('td', {}, 'حقوق ملكية افتتاحية'), h('td', {}, '—'), h('td', {}, money(T))))),
      h('p.qd-muted', {}, 'يُرحَّل هذا القيد تلقائياً عند ترحيل الفاتورة، بحسابات قواعد الترحيل في الشركة.'));
  }

  function linesView(ro) {
    const rows = doc.lines.map((l, i) => {
      const unitCell = ro || !l.units.length ? h('span', {}, l.unitName || l.baseUnit)
        : h('select.qd-inv-mini', { 'aria-label': 'الوحدة', on: { change: (e) => setUnit(l, e.target.value) } },
          h('option', { value: '', selected: !l.unit }, l.baseUnit), ...l.units.map((u) => h('option', { value: u.id, selected: l.unit === u.id }, u.unit)));
      const numInput = (value, label, onSet) => h('input.qd-inv-num', { inputmode: 'decimal', dir: 'ltr', value: Number.isFinite(value) ? String(value) : '', 'aria-label': label,
        on: { change: (e) => { onSet(num(e.target.value)); touch(); paint(); } } });
      return h('tr', {},
        h('td.qd-muted', {}, String(i + 1)),
        h('td', {}, h('div.qd-inv-name', {}, l.label ? `${l.name} — ${l.label}` : l.name), h('div.qd-muted.qd-inv-sub', {}, h('span.qd-code', { dir: 'ltr' }, l.code || ''))),
        h('td', {}, unitCell, l.factor > 1 ? h('span.qd-muted', {}, ` (${qty(l.factor)} ${l.baseUnit})`) : null),
        h('td', {}, ro ? qty(l.qty) : numInput(l.qty, 'الكمية', (v) => { l.qty = v; })),
        h('td', {}, ro ? money(l.cost) : numInput(l.cost, 'تكلفة الوحدة', (v) => { l.cost = v; })),
        h('td', {}, h('b', {}, money(lineTotal(l)))),
        h('td', {}, trackingButton(l, ro)),
        h('td', {}, ro ? null : h('button.qd-link-btn', { type: 'button', 'aria-label': 'حذف السطر', on: { click: () => { doc.lines.splice(i, 1); touch(); paint(); } } }, '✕')));
    });
    const entry = ro ? null : entryRow();
    return h('div.qd-table-wrap', {}, h('table.qd-table.qd-inv-lines', {},
      h('thead', {}, h('tr', {}, ...['م', 'الصنف', 'الوحدة', 'الكمية', 'تكلفة الوحدة', 'الإجمالي', 'التتبع', ''].map((t) => h('th', {}, t)))),
      h('tbody', {}, ...rows, entry)));
  }

  function setUnit(l, unitId) {
    const u = l.units.find((x) => x.id === unitId);
    const f = u ? Number(u.factor) : 1;
    if (Number.isFinite(l.cost)) l.cost = round3((l.cost / l.factor) * f); // التكلفة تتبع الوحدة
    l.unit = u ? u.id : null; l.unitName = u ? u.unit : l.baseUnit; l.factor = f;
    touch(); paint();
  }

  function trackingButton(l, ro) {
    if (l.tracking !== 'serial' && l.tracking !== 'lot') return h('span.qd-muted', {}, '—');
    const need = baseQty(l);
    const txt = l.tracking === 'serial' ? `${l.serials.length} من ${qty(need)} رقماً تسلسلياً`
      : l.lots.length ? l.lots.map((x) => `دفعة ${x.lot_no}${x.expiry ? ` · تنتهي ${x.expiry}` : ''}`).join('، ') : 'أدخل رقم الدفعة';
    return h(`button.qd-inv-trk${trackingOk(l) ? '.qd-good' : '.qd-bad'}`, { type: 'button', on: { click: () => editTracking(l, ro) } }, trackingChip(l.tracking, { expiry: l.expiry }), ' ', txt);
  }

  async function editTracking(l, ro) {
    const need = baseQty(l);
    const done = await openDialog((panel, close) => {
      if (l.tracking === 'serial') {
        const area = h('textarea.qd-inv-serials', { rows: 8, dir: 'ltr', disabled: ro, 'aria-label': 'الأرقام التسلسلية' });
        area.value = l.serials.join('\n');
        const count = h('p.qd-muted');
        const upd = () => { const n = area.value.split(/\s+/).filter(Boolean).length; count.textContent = `${n} من ${qty(need)}`; };
        area.addEventListener('input', upd); upd();
        mount(panel, [h('h2', {}, `الأرقام التسلسلية: ${l.name}`), h('p.qd-muted', {}, 'رقم في كل سطر، أو امسحها بالقارئ واحداً بعد الآخر.'), area, count,
          h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(undefined) } }, 'إلغاء'),
            ro ? null : h('button.qd-btn-primary', { type: 'button', on: { click: () => close({ serials: [...new Set(area.value.split(/\s+/).filter(Boolean))] }) } }, 'حفظ'))]);
        setTimeout(() => area.focus(), 30);
        return;
      }
      const rows = l.lots.map((x) => ({ ...x }));
      const box = h('div');
      const sum = h('p.qd-muted');
      const draw = () => {
        mount(box, rows.map((x, i) => h('div.qd-inv-unit-row', {},
          h('input', { value: x.lot_no, placeholder: 'رقم الدفعة', dir: 'ltr', disabled: ro, 'aria-label': 'رقم الدفعة', on: { input: (e) => { x.lot_no = e.target.value.trim(); } } }),
          l.expiry ? h('input', { type: 'date', value: x.expiry || '', disabled: ro, 'aria-label': 'تاريخ الانتهاء', on: { change: (e) => { x.expiry = e.target.value; } } }) : null,
          h('input', { value: Number.isFinite(x.qty) ? String(x.qty) : '', inputmode: 'decimal', dir: 'ltr', placeholder: 'الكمية', disabled: ro, 'aria-label': 'كمية الدفعة',
            on: { input: (e) => { x.qty = num(e.target.value); paintSum(); } } }),
          ro ? null : h('button.qd-link-btn', { type: 'button', 'aria-label': 'حذف الدفعة', on: { click: () => { rows.splice(i, 1); draw(); } } }, '✕'))));
        paintSum();
      };
      const paintSum = () => { sum.textContent = `مجموع الدفعات ${qty(rows.reduce((a, x) => a + (Number.isFinite(x.qty) ? x.qty : 0), 0))} من ${qty(need)} ${l.baseUnit}`; };
      if (!rows.length) rows.push({ lot_no: '', expiry: '', qty: need });
      draw();
      mount(panel, [h('h2', {}, `الدفعات: ${l.name}`), l.expiry ? h('p.qd-muted', {}, 'الأقرب انتهاءً يخرج أولاً عند البيع.') : null, box,
        ro ? null : h('button.qd-link-btn', { type: 'button', on: { click: () => { rows.push({ lot_no: '', expiry: '', qty: NaN }); draw(); } } }, '+ دفعة'), sum,
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(undefined) } }, 'إلغاء'),
          ro ? null : h('button.qd-btn-primary', { type: 'button', on: { click: () => close({ lots: rows.filter((x) => x.lot_no) }) } }, 'حفظ'))]);
    });
    if (!done || ro) return;
    if (done.serials) l.serials = done.serials;
    if (done.lots) l.lots = done.lots;
    touch(); paint();
  }

  // ——— سطر الإدخال: باركود (Enter) أو اسم (اقتراحات) ———
  let suggest = [];
  let suggestAt = 0;
  function entryRow() {
    const codeIn = h('input.qd-inv-mini', { dir: 'ltr', placeholder: 'باركود', 'aria-label': 'الباركود', autocomplete: 'off',
      on: { keydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); byBarcode(e.target.value.trim()); } } } });
    const nameIn = h('input.qd-inv-mini.qd-inv-grow', { placeholder: 'اكتب اسم الصنف أو رقمه', 'aria-label': 'إضافة صنف', autocomplete: 'off' });
    const menu = h('div.qd-inv-acmenu', { role: 'listbox' });
    menu.hidden = true;
    let timer = null;
    let ctl = null;
    const drawMenu = () => {
      menu.hidden = !suggest.length;
      mount(menu, suggest.map((p, k) => h(`div.qd-inv-aci${k === suggestAt ? '.qd-on' : ''}`, { role: 'option', 'aria-selected': k === suggestAt ? 'true' : 'false',
        on: { mousedown: (e) => { e.preventDefault(); pick(p); } } },
        h('b', {}, p.name), h('span.qd-muted', {}, ` ${p.code || ''} · ${p.base_unit}`))));
    };
    nameIn.addEventListener('input', () => {
      clearTimeout(timer);
      const q = nameIn.value.trim();
      if (!q) { suggest = []; drawMenu(); return; }
      timer = setTimeout(async () => {
        ctl?.abort(); ctl = new AbortController();
        try {
          const res = await list(`${base()}/items?q=${encodeURIComponent(q)}`, { signal: ctl.signal });
          suggest = (res.items || []).filter((p) => p.kind !== 'service' && p.status === 'active').slice(0, 6);
          suggestAt = 0; drawMenu();
        } catch (err) { if (err.name !== 'AbortError') toast(err.message, { kind: 'error' }); }
      }, 200);
    });
    nameIn.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' && suggest.length) { e.preventDefault(); suggestAt = (suggestAt + 1) % suggest.length; drawMenu(); }
      if (e.key === 'ArrowUp' && suggest.length) { e.preventDefault(); suggestAt = (suggestAt - 1 + suggest.length) % suggest.length; drawMenu(); }
      if (e.key === 'Enter') { e.preventDefault(); if (suggest[suggestAt]) pick(suggest[suggestAt]); }
      if (e.key === 'Escape') { suggest = []; drawMenu(); }
    });
    nameIn.addEventListener('blur', () => setTimeout(() => { suggest = []; drawMenu(); }, 150));
    return h('tr.qd-inv-entry', {}, h('td.qd-muted', {}, '+'), h('td', { colspan: 7 },
      h('div.qd-inv-acwrap', {}, codeIn, nameIn, icon('search', { size: 16 }), menu,
        // B6: مكوّن الاختيار الموحّد لإدراج عدة أصناف بكمياتها دفعة واحدة
        h('button.qd-btn-secondary.qd-inv-mini', { type: 'button', on: { click: fromPicker } }, 'اختيار من القائمة'))));
  }

  async function fromPicker() {
    const got = await pickItems({ title: 'أصناف أول المدة' });
    for (const g of got) {
      const line = newLine(g.item, g.variant, null);
      line.qty = g.qty;
      doc.lines.push(line);
    }
    if (got.length) { touch(); paint(); toast(`أُضيف ${got.length} صنفاً`); }
  }

  function newLine(p, v, unitId) {
    const u = (v.units || []).find((x) => x.id === unitId);
    return {
      variant: v.id, unit: u ? u.id : null, qty: 1, cost: NaN, lots: [], serials: [],
      name: p.name, code: p.code, label: (p.variants || []).length > 1 ? v.label : null, baseUnit: p.base_unit, unitName: u ? u.unit : p.base_unit,
      factor: u ? Number(u.factor) : 1, tracking: p.tracking?.kind || 'none', expiry: Boolean(p.tracking?.expiry), units: v.units || [],
    };
  }

  function addLine(line) {
    const same = doc.lines.find((l) => l.variant === line.variant && l.unit === line.unit && l.tracking === 'none');
    if (same) same.qty = round3((Number.isFinite(same.qty) ? same.qty : 0) + 1);
    else doc.lines.push(line);
    touch(); paint();
    toast(`أُضيف «${line.name}»`);
    setTimeout(() => page.querySelector('.qd-inv-entry input.qd-inv-grow')?.focus(), 20);
  }

  async function pick(item) {
    suggest = [];
    try {
      const p = await list(`${base()}/items/${item.id}`);
      const vs = (p.variants || []).filter((v) => v.status !== 'inactive');
      let v = vs[0];
      if (vs.length > 1) {
        v = await openDialog((panel, close) => mount(panel, [h('h2', {}, `اختر شكل «${p.name}»`),
          h('div.qd-inv-choices', {}, ...vs.map((x) => h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(x) } }, x.label || x.sku || 'بلا اسم'))),
          h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(undefined) } }, 'إلغاء'))]));
      }
      if (v) addLine(newLine(p, v, null));
    } catch (err) { toast(err.message, { kind: 'error' }); }
  }

  async function byBarcode(code) {
    if (!code) return;
    try {
      const { body } = await get(`${base()}/barcodes?code=${encodeURIComponent(code)}`);
      if (!body?.variant_id || body.kind === 'service') { toast('لا صنف مخزني بهذا الباركود', { kind: 'error' }); return; }
      const p = await list(`${base()}/items/${body.product_id}`);
      const v = (p.variants || []).find((x) => x.id === body.variant_id);
      if (v) addLine(newLine(p, v, body.unit_id));
      setTimeout(() => page.querySelector('.qd-inv-entry input[dir="ltr"]')?.focus(), 30);
    } catch (err) {
      toast(err.code === 'NOT_FOUND' || err.code === 'VALIDATION' ? 'لا صنف بهذا الباركود' : err.message, { kind: 'error' });
    }
  }

  // ——— الأوامر ———
  function payloadLines() {
    return doc.lines.map((l) => ({
      variant: l.variant, ...(l.unit ? { unit: l.unit } : {}), qty: l.qty, ...(Number.isFinite(l.cost) ? { cost: l.cost } : {}),
      ...(l.tracking === 'lot' && l.lots.length ? { lots: l.lots.map((x) => ({ lot_no: x.lot_no, ...(x.expiry ? { expiry: x.expiry } : {}), qty: x.qty })) } : {}),
      ...(l.tracking === 'serial' && l.serials.length ? { serials: l.serials } : {}),
    }));
  }

  async function run(type, payload, opts = {}) {
    busy = true; mount(msg, []); paint();
    const r = await command(`${base()}/commands/${type}`, payload, { intent: `${type}:${doc.id || 'new'}`, ...opts });
    busy = false;
    if (r.ok) return r.result?.result || r.result;
    if (r.unknown) {
      mount(msg, unknownOutcomeNotice(r.retry, { onSuccess: () => { toast('تمّت العملية.'); doc.id ? openDoc(doc.id) : showList(); }, onError: (e) => mount(msg, errorBox(e.message)) }));
    } else {
      const e = r.error;
      const hint = e.code === 'VERSION_CONFLICT' ? 'عدّل أحدٌ هذه الفاتورة بعد فتحها. أعد فتحها ثم كرّر.' : null;
      mount(msg, errorBox(hint || e.message));
    }
    paint();
    return null;
  }

  async function save() {
    if (!doc.warehouse) { mount(msg, errorBox('اختر المخزن.')); paint(); return false; }
    const payload = { ...(doc.id ? { draft: doc.id, version: doc.version } : {}), warehouse: doc.warehouse, date: doc.date,
      ...(doc.note.trim() ? { note: doc.note.trim() } : {}), lines: payloadLines() };
    const res = await run('opening_stock.save', payload);
    if (!res) return false;
    doc.id = res.id; doc.version = res.version ?? (doc.version || 0) + 1; doc.dirty = false;
    toast('حُفظت المسودة. تجدها في قائمة فواتير أول المدة تحت «المسودات».', { kind: 'success' });
    paint();
    return true;
  }

  async function post() {
    if (busy) return;
    const T = total();
    const whName = warehouses.find((w) => w.id === doc.warehouse)?.name || '';
    const ok = await confirmDialog({ title: 'ترحيل فاتورة أول المدة',
      message: `${doc.lines.length} بنود في ${whName} بتاريخ ${doc.date}. من حـ/ المخزون ${money(T)} إلى حـ/ حقوق ملكية افتتاحية ${money(T)}. تأخذ الفاتورة رقمها بالتسلسل عند الترحيل، ولا تُعدَّل بعده.`,
      confirmLabel: 'ترحيل' });
    if (!ok) return;
    if ((doc.dirty || !doc.id) && !(await save())) return;
    // تاريخ العملية = تاريخ الفاتورة (ظهراً بتوقيت طرابلس)، والخادم يرفض أي اختلاف بينهما
    const res = await run('opening_stock.post', { draft: doc.id, version: doc.version }, { occurredAt: `${doc.date}T10:00:00Z` });
    if (!res) return;
    toast('رُحّلت الفاتورة.', { kind: 'success' });
    openDoc(doc.id);
  }

  async function remove() {
    if (!(await confirmDialog({ title: 'حذف المسودة', message: 'تُحذف المسودة نهائياً. لا أثر لها في المخزون.', confirmLabel: 'حذف', danger: true }))) return;
    const res = await run('opening_stock.delete', { draft: doc.id, version: doc.version });
    if (res) { toast('حُذفت المسودة.'); showList(); }
  }

  // F9 للترحيل من شاشة العمل؛ يُزال المستمع حين تُغادر الصفحة (container لم يعد يحوي page)
  const onKey = (e) => {
    if (!container.contains(page)) { document.removeEventListener('keydown', onKey); return; }
    if (e.key === 'F9' && doc) { e.preventDefault(); page.querySelector('[data-post]:not([disabled])')?.click(); }
  };
  document.addEventListener('keydown', onKey);

  showList();
});
