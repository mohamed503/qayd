// المخزون ← الجرد (R6-2 الجزء ب، النموذج المعتمد): جلسة جرد لمخزن، بالتجميد أو حيّاً، لكل المخزن أو لأصناف مختارة.
// العادّ يرى الأصناف بلا الكمية المتوقعة (جرد أعمى)، والمعتمِد يرى المتوقع والفرق. الصنف العادي بكمية،
// وصنف الدفعات بسطر لكل دفعة، وصنف السيريال بمسح قطعه: الناقص يصير مفقوداً عند الاعتماد، والزائد يرجع للمخزون.
// الصنف المتتبع يُجرد بالتجميد فقط.
import { h, mount } from '../dom.js';
import { list, command } from '../api.js';
import { hasAny } from '../state.js';
import { registerPage } from '../router.js';
import { renderTable } from '../components/table.js';
import { openDialog } from '../components/dialog.js';
import { toast } from '../components/toast.js';
import { errorBox, unknownOutcomeNotice } from '../components/form.js';
import { pickItems } from '../components/item-picker.js';
import { scanDialog, reasonDialog, fromItem } from '../components/doc-lines.js';
import { base, loadAll, loadWarehouses, qty, num, trackingChip, STATUS_WORDS } from './inventory-common.js';

const POLICY = { freeze: 'بالتجميد', live: 'حيّ' };
const SCOPE = { warehouse: 'كل المخزن', lines: 'أصناف مختارة' };
const TONE = { open: 'qd-chip-warn', approved: 'qd-chip-success', cancelled: '' };
const chip = (s) => h(`span.qd-chip${TONE[s] ? `.${TONE[s]}` : ''}`, {}, STATUS_WORDS[s] || s);
const number = (o) => (o.no ? `${o.year}-${String(o.no).padStart(5, '0')}` : '—');

/** رسالة خطأ الجرد: القطعة المجهولة أو التي في مكان آخر تُسمّى برقمها. */
function countError(e, whName) {
  const d = e.details || {};
  if (d.reason === 'SERIAL_UNKNOWN') return `القطعة ${d.serial} غير معروفة في النظام.`;
  if (d.reason === 'SERIAL_ELSEWHERE') return d.warehouse === 'transit' ? `القطعة ${d.serial} في الطريق ضمن مناقلة، فلا تُعدّ هنا.` : `القطعة ${d.serial} مسجلة في ${whName(d.warehouse)}، لا في هذا المخزن.`;
  if (d.reason === 'TRACKED_COUNT_NEEDS_FREEZE') return 'الصنف المتتبع (دفعة أو سيريال) يُجرد بالتجميد فقط.';
  if (e.code === 'VALIDATION' && e.field === 'units') return 'في القطع تكرار، أو قطعة من صنف آخر.';
  if (e.code === 'VALIDATION' && e.field === 'lots') return 'راجع الدفعات: رقم مكرر، أو دفعة جديدة بلا تاريخ انتهاء، أو كمية غير صحيحة.';
  return e.message;
}

registerPage('counts', (container) => {
  const canCount = hasAny(['audit.count']);
  const canApprove = hasAny(['audit.approve']);
  const page = h('div.qd-page');
  const msg = h('div');
  let warehouses = [];
  let whFilter = '';
  let ses = null;
  let busy = false;
  mount(container, page);
  const whName = (id) => warehouses.find((w) => w.id === id)?.name || 'مخزن آخر';

  async function showList() {
    ses = null;
    if (!warehouses.length) warehouses = (await loadWarehouses().catch(() => [])).filter((w) => w.status === 'active' && w.kind !== 'transit');
    const tableBox = h('div');
    mount(page, [
      h('div.qd-inv-head', {}, h('h1', {}, 'الجرد'), canCount ? h('button.qd-btn-primary', { type: 'button', on: { click: start } }, '+ جرد جديد') : null),
      h('div.qd-inv-filters', {}, h('label.qd-inv-field', {}, h('span', {}, 'المخزن'),
        h('select', { on: { change: (e) => { whFilter = e.target.value; showList(); } } }, h('option', { value: '' }, 'كل المخازن'),
          ...warehouses.map((w) => h('option', { value: w.id, selected: whFilter === w.id }, w.name))))),
      tableBox,
      h('p.qd-muted.qd-inv-note', {}, 'جلسة مفتوحة واحدة لكل مخزن. بالتجميد يتوقف البيع والحركة على أصناف الجلسة حتى الاعتماد.'),
    ]);
    const table = renderTable(tableBox, {
      columns: [
        { key: 'no', label: 'الجرد', render: (o) => h('span.qd-code', { dir: 'ltr' }, number(o)) },
        { key: 'warehouse_id', label: 'المخزن', render: (o) => whName(o.warehouse_id) },
        { key: 'policy', label: 'الطريقة', render: (o) => POLICY[o.policy] || o.policy },
        { key: 'scope', label: 'النطاق', render: (o) => SCOPE[o.scope] || o.scope },
        { key: 'created_at', label: 'التاريخ', render: (o) => String(o.created_at || '').slice(0, 10) },
        { key: 'status', label: 'الحالة', render: (o) => chip(o.status) },
      ],
      fetchPage: (after) => list(`${base()}/counts${whFilter ? `?warehouse=${whFilter}` : ''}`, { after }),
      emptyTitle: 'لا جلسات جرد',
    });
    tableBox.addEventListener('click', (e) => {
      const tr = e.target.closest('tbody tr');
      if (!tr) return;
      const row = table.getRows()[Array.from(tr.parentNode.children).indexOf(tr)];
      if (row) openSession(row.id, row);
    });
  }

  async function start() {
    const got = await openDialog((panel, close) => {
      const st = { warehouse: whFilter || warehouses[0]?.id || '', policy: 'freeze', scope: 'warehouse', picked: [] };
      const pickedTxt = h('span.qd-muted');
      const radio = (name, value, label, on) => h('label.qd-inv-radio', {}, h('input', { type: 'radio', name, value, checked: st[name] === value, on: { change: () => { st[name] = value; on?.(); } } }), ` ${label}`);
      const pickBtn = h('button.qd-btn-secondary', { type: 'button', hidden: true, on: { click: async () => {
        const g = await pickItems({ title: 'أصناف الجرد', warehouse: st.warehouse, withQty: false });
        st.picked = g.map((x) => x.variant.id); pickedTxt.textContent = `${st.picked.length} صنفاً`;
      } } }, 'اختيار الأصناف');
      mount(panel, [h('h2', {}, 'جرد جديد'),
        h('label.qd-inv-field', {}, h('span', {}, 'المخزن'), h('select', { on: { change: (e) => { st.warehouse = e.target.value; } } }, ...warehouses.map((w) => h('option', { value: w.id, selected: st.warehouse === w.id }, w.name)))),
        h('fieldset.qd-inv-fs', {}, h('legend', {}, 'الطريقة'), radio('policy', 'freeze', 'بالتجميد (يوقف حركة الأصناف حتى الاعتماد، ولازم للدفعات والسيريال)'), radio('policy', 'live', 'حيّ (البيع مستمر، والفرق يُحسب على الحركة)')),
        h('fieldset.qd-inv-fs', {}, h('legend', {}, 'النطاق'), radio('scope', 'warehouse', 'كل أصناف المخزن', () => { pickBtn.hidden = true; }), radio('scope', 'lines', 'أصناف مختارة', () => { pickBtn.hidden = false; }), pickBtn, pickedTxt),
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(undefined) } }, 'إلغاء'),
          h('button.qd-btn-primary', { type: 'button', on: { click: () => close(st) } }, 'بدء الجرد'))]);
    });
    if (!got || !got.warehouse) return;
    if (got.scope === 'lines' && !got.picked.length) { toast('اختر أصنافاً للجرد.', { kind: 'error' }); return; }
    const r = await command(`${base()}/commands/counts.start`, { warehouse: got.warehouse, policy: got.policy, scope: got.scope, ...(got.scope === 'lines' ? { variants: got.picked } : {}) }, { intent: `counts.start:${got.warehouse}` });
    if (r.ok) { toast('بدأ الجرد.', { kind: 'success' }); const res = r.result?.result || r.result; openSession(res.id); return; }
    toast(r.unknown ? 'لم تتأكد النتيجة. افتح القائمة للتحقق.' : countError(r.error, whName), { kind: 'error' });
  }

  async function openSession(id, head = null) {
    mount(page, h('div.qd-loading', {}, 'تحميل...'));
    mount(msg, []);
    try {
      let rows = [];
      let after = null;
      do {
        // eslint-disable-next-line no-await-in-loop
        const p = await list(`${base()}/counts/${id}`, { after });
        rows = rows.concat(p.items || []);
        after = p.next || null;
      } while (after);
      // جلسة بلا سطور (مخزن فارغ): بياناتها من قائمة الجلسات، فالقراءة ترجع قائمة فارغة لا 404.
      if (!rows.length && !head) head = (await loadAll('/counts')).find((x) => x.id === id) || null;
      const f = rows[0] || {};
      const hd = head || {};
      ses = { id, head, warehouse: f.warehouse_id || hd.warehouse_id, policy: f.policy || hd.policy, scope: f.scope || hd.scope, status: f.status || hd.status,
        blind: rows.every((r) => r.expected_qty == null && r.snapshot_qty == null),
        lines: rows.map((r) => {
          const it = r.item || {};
          return { variant: r.id, name: it.name || '—', code: it.code, label: it.label, baseUnit: it.baseUnit, tracking: it.tracking || 'none', expiry: Boolean(it.expiry),
            counted: r.counted_qty == null ? null : Number(r.counted_qty), expected: r.expected_qty == null ? null : Number(r.expected_qty), delta: r.delta == null ? null : Number(r.delta),
            lots: r.counted_lots || null, units: r.counted_units || null, expLots: r.expected_lots, expUnits: r.expected_units, edit: null };
        }) };
    } catch (err) { mount(page, [back(), errorBox(err.message)]); return; }
    paint();
  }

  function back() { return h('button.qd-link-btn.qd-inv-back', { type: 'button', on: { click: () => showList() } }, '‹ جلسات الجرد'); }

  // زرا «حفظ العدّ» و«اعتماد الجرد» يُحدَّثان مع الكتابة نفسها دون إعادة رسم الجدول (فلا يضيع المؤشر من الخانة)
  let tools = { save: null, approve: null };
  function syncTools() {
    const n = ses.lines.filter((l) => l.edit).length;
    if (tools.save) { tools.save.disabled = busy || !n; tools.save.textContent = `حفظ العدّ${n ? ` (${n})` : ''}`; }
    if (tools.approve) tools.approve.disabled = busy || n > 0;
  }

  function paint() {
    const open = ses.status === 'open';
    const edits = ses.lines.filter((l) => l.edit);
    const counted = ses.lines.filter((l) => l.counted != null).length;
    const b = (label, fn, { primary = false, danger = false, disabled = false } = {}) => h(`button.${primary ? 'qd-btn-primary' : danger ? 'qd-btn-danger' : 'qd-btn-secondary'}`, { type: 'button', disabled: busy || disabled, on: { click: fn } }, label);
    const showExp = !ses.blind;
    const rows = ses.lines.map((l, i) => h('tr', {},
      h('td.qd-muted', {}, String(i + 1)),
      h('td', {}, h('div.qd-inv-name', {}, l.label ? `${l.name} — ${l.label}` : l.name), h('div.qd-muted.qd-inv-sub', {}, h('span.qd-code', { dir: 'ltr' }, l.code || ''), ' ', l.tracking !== 'none' ? trackingChip(l.tracking, { expiry: l.expiry }) : null)),
      h('td', {}, countCell(l, open && canCount)),
      showExp ? h('td', {}, l.expected == null ? '—' : qty(l.expected)) : null,
      showExp ? h('td', {}, l.delta == null ? '—' : h(`b${l.delta < 0 ? '.qd-neg' : ''}`, {}, qty(l.delta))) : null));
    tools = {
      save: open && canCount ? b(`حفظ العدّ${edits.length ? ` (${edits.length})` : ''}`, record, { disabled: !edits.length }) : null,
      approve: open && canApprove ? b('اعتماد الجرد', approve, { primary: true, disabled: edits.length > 0 }) : null,
    };
    mount(page, [
      back(),
      h('section.qd-card.qd-inv-wb', {},
        h('div.qd-inv-wbtop', {},
          h('div.qd-inv-wbtitle', {}, h('b', {}, `جرد ${whName(ses.warehouse)}`), chip(ses.status), ses.head ? h('span.qd-code', { dir: 'ltr' }, number(ses.head)) : null),
          h('div.qd-inv-wbtools', {}, ...(open ? [
            tools.save,
            canCount && ses.scope === 'warehouse' ? b('+ صنف وجدته', addFound) : null,
            canCount ? b('إلغاء الجرد', cancel, { danger: true }) : null,
            tools.approve] : []))),
        h('div.qd-inv-wbhdr', {}, ...[['الطريقة', POLICY[ses.policy]], ['النطاق', SCOPE[ses.scope]], ['المعدود', `${counted} من ${ses.lines.length}`]].map(([k, v]) => h('label.qd-inv-field', {}, h('span', {}, k), h('input', { value: v || '—', disabled: true })))),
        ses.blind && open ? h('p.qd-muted', {}, 'جرد أعمى: اعدد ما تراه فعلاً. الكمية المتوقعة تظهر للمعتمِد فقط.') : null,
        ses.lines.length ? null : h('p.qd-muted.qd-inv-note', {}, open && ses.scope === 'warehouse' && canCount
          ? 'لا أصناف برصيد في هذا المخزن الآن. أضف ما تجده فعلاً بزر «+ صنف وجدته» ثم احفظ العدّ، أو ألغِ الجرد.'
          : 'لا أصناف في هذا الجرد.'),
        h('div.qd-table-wrap', {}, h('table.qd-table.qd-inv-lines', {},
          h('thead', {}, h('tr', {}, ...['م', 'الصنف', 'المعدود', ...(showExp ? ['المتوقع', 'الفرق'] : [])].map((t) => h('th', {}, t)))),
          h('tbody', {}, ...rows))),
        msg),
    ]);
  }

  function countCell(l, editable) {
    if (l.tracking === 'serial') {
      const n = (l.edit?.units || l.units || []).length;
      const has = l.edit || l.units;
      return h(`button.qd-inv-trk${has ? '.qd-good' : '.qd-bad'}`, { type: 'button', disabled: !editable && !has, on: { click: async () => {
        if (!editable) return;
        const got = await scanDialog({ title: `قطع «${l.name}» الموجودة`, initial: (l.edit?.units || (l.units || []).map((u) => u.code)), hint: 'امسح كل قطعة تجدها في المخزن. القطعة غير الممسوحة تُعدّ مفقودة عند الاعتماد.' });
        if (got) { l.edit = { units: got }; paint(); }
      } } }, has ? `${n} قطعة${l.edit ? ' (لم تُحفظ)' : ''}` : 'امسح القطع');
    }
    if (l.tracking === 'lot') {
      const lots = l.edit?.lots || l.lots;
      return h(`button.qd-inv-trk${lots ? '.qd-good' : '.qd-bad'}`, { type: 'button', on: { click: () => editable && editLots(l) } },
        lots ? `${lots.length} دفعة · ${qty(lots.reduce((a, x) => a + Number(x.qty || 0), 0))}${l.edit ? ' (لم تُحفظ)' : ''}` : 'أدخل الدفعات');
    }
    if (!editable) return l.counted == null ? '—' : qty(l.counted);
    const v = l.edit ? l.edit.qty : l.counted;
    return h('input.qd-inv-num', { inputmode: 'decimal', dir: 'ltr', value: v == null ? '' : String(v), 'aria-label': `المعدود من ${l.name}`,
      // بلا paint() هنا: إعادة الرسم عند خروج التركيز تستبدل زر «حفظ العدّ» تحت المؤشر فتضيع النقرة
      on: { input: (e) => { const n = num(e.target.value); l.edit = Number.isFinite(n) && n >= 0 ? { qty: n } : null; syncTools(); } } });
  }

  // جرد كل المخزن: صنف وُجد بلا رصيد مسجل يُضاف سطراً، ويُحفظ مع العدّ (الخادم ينشئ سطره بمتوقع صفر).
  async function addFound() {
    const got = await pickItems({ title: 'أصناف وجدتها في المخزن', warehouse: ses.warehouse, withQty: false, exclude: [] });
    for (const { item, variant } of got) {
      if (ses.lines.some((l) => l.variant === variant.id)) continue;
      const x = fromItem(item, variant);
      ses.lines.push({ variant: x.variant, name: x.name, code: x.code, label: x.label, baseUnit: x.baseUnit, tracking: x.tracking, expiry: x.expiry,
        counted: null, expected: null, delta: null, lots: null, units: null, expLots: null, expUnits: null, edit: null, added: true });
    }
    paint();
  }

  async function editLots(l) {
    const seed = (l.edit?.lots || l.lots || (ses.blind ? null : (l.expLots || []).map((x) => ({ ...x, qty: NaN }))) || []).map((x) => ({ lot: x.lot || null, lot_no: x.lot_no || '', expiry: x.expiry || '', qty: Number.isFinite(Number(x.qty)) ? Number(x.qty) : NaN }));
    const got = await openDialog((panel, close) => {
      const rows = seed.length ? seed : [{ lot: null, lot_no: '', expiry: '', qty: NaN }];
      const box = h('div');
      const draw = () => mount(box, rows.map((x, i) => h('div.qd-inv-unit-row', {},
        h('input', { value: x.lot_no, placeholder: 'رقم الدفعة', dir: 'ltr', disabled: Boolean(x.lot), 'aria-label': 'رقم الدفعة', on: { input: (e) => { x.lot_no = e.target.value.trim(); } } }),
        l.expiry ? h('input', { type: 'date', value: x.expiry ? String(x.expiry).slice(0, 10) : '', disabled: Boolean(x.lot), 'aria-label': 'تاريخ الانتهاء', on: { change: (e) => { x.expiry = e.target.value; } } }) : null,
        h('input', { value: Number.isFinite(x.qty) ? String(x.qty) : '', inputmode: 'decimal', dir: 'ltr', placeholder: 'المعدود', 'aria-label': 'الكمية المعدودة', on: { input: (e) => { x.qty = num(e.target.value); } } }),
        h('button.qd-link-btn', { type: 'button', 'aria-label': 'حذف الدفعة', on: { click: () => { rows.splice(i, 1); draw(); } } }, '✕'))));
      draw();
      mount(panel, [h('h2', {}, `دفعات «${l.name}»`), h('p.qd-muted', {}, 'سطر لكل دفعة وجدتها. الدفعة غير المذكورة تُعدّ صفراً عند الاعتماد.'), box,
        h('button.qd-link-btn', { type: 'button', on: { click: () => { rows.push({ lot: null, lot_no: '', expiry: '', qty: NaN }); draw(); } } }, '+ دفعة'),
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(undefined) } }, 'إلغاء'),
          h('button.qd-btn-primary', { type: 'button', on: { click: () => close(rows.filter((x) => (x.lot || x.lot_no) && Number.isFinite(x.qty))) } }, 'حفظ'))]);
    });
    if (got) { l.edit = { lots: got }; paint(); }
  }

  async function run(type, payload) {
    busy = true; mount(msg, []); paint();
    const r = await command(`${base()}/commands/${type}`, payload, { intent: `${type}:${ses.id}` });
    busy = false;
    if (r.ok) return r.result?.result || r.result || true;
    if (r.unknown) mount(msg, unknownOutcomeNotice(r.retry, { onSuccess: () => openSession(ses.id, ses.head), onError: (e) => mount(msg, errorBox(countError(e, whName))) }));
    else mount(msg, errorBox(countError(r.error, whName)));
    paint();
    return null;
  }

  async function record() {
    const lines = ses.lines.filter((l) => l.edit).map((l) => {
      if (l.edit.units) return { variant: l.variant, units: l.edit.units };
      if (l.edit.lots) return { variant: l.variant, lots: l.edit.lots.map((x) => (x.lot ? { lot: x.lot, qty: x.qty } : { lot_no: x.lot_no, ...(x.expiry ? { expiry: x.expiry } : {}), qty: x.qty })) };
      return { variant: l.variant, qty: l.edit.qty };
    });
    if (await run('counts.record', { session: ses.id, lines })) { toast('حُفظ العدّ.', { kind: 'success' }); openSession(ses.id, ses.head); }
  }

  async function approve() {
    const left = ses.lines.filter((l) => l.counted == null && !l.lots && !l.units).length;
    const why = await reasonDialog({ title: 'اعتماد الجرد', message: `${left ? `${left} صنفاً لم يُعدّ بعد، ويبقى رصيده كما هو. ` : ''}تُطبَّق الفروق على المخزون بمستند واحد، والقطع الناقصة تصير مفقودة. لا رجوع عن هذا.`, confirmLabel: 'اعتماد' });
    if (!why) return;
    if (await run('counts.approve', { session: ses.id, reason: why })) { toast('اعتُمد الجرد وطُبّقت الفروق.', { kind: 'success' }); openSession(ses.id, ses.head); }
  }

  async function cancel() {
    const why = await reasonDialog({ title: 'إلغاء الجرد', message: 'يُلغى العدّ كله، ويرجع البيع والحركة على الأصناف المجمّدة.', confirmLabel: 'إلغاء الجرد', danger: true });
    if (why && await run('counts.cancel', { session: ses.id, reason: why })) { toast('أُلغي الجرد.'); showList(); }
  }

  showList();
});
