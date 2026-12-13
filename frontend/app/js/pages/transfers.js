// المخزون ← المناقلة (R6-2 الجزء ب، النموذج المعتمد): فاتورة مناقلة بشكل باقي الفواتير.
// القائمة: الكل / المسودات / بانتظار الاعتماد / معتمدة / في الطريق / مستلمة جزئياً / مستلمة / ملغاة.
// المسودة تُعدَّل وتُحفظ بلا رقم، و«إرسال للاعتماد» يعطيها رقمها. بعدها: اعتماد، ومسح القطع لسطور السيريال،
// وإرسال (الخروج من مخزن المصدر)، واستلام كامل أو جزئي، وإقفال بفقد الباقي بسبب، أو إلغاء قبل الإرسال.
import { h, mount } from '../dom.js';
import { list, command } from '../api.js';
import { hasAny } from '../state.js';
import { registerPage } from '../router.js';
import { renderTable } from '../components/table.js';
import { openDialog, confirmDialog } from '../components/dialog.js';
import { toast } from '../components/toast.js';
import { errorBox, unknownOutcomeNotice } from '../components/form.js';
import { dateOnly } from '../format.js';
import { linesTable, fromCard, baseQty, scanDialog, reasonDialog } from '../components/doc-lines.js';
import { base, loadWarehouses, today, qty, num, STATUS_WORDS } from './inventory-common.js';

const TONE = { draft: 'qd-chip-warn', pending: 'qd-chip-warn', approved: 'qd-chip-info', transit: 'qd-chip-info', partial: 'qd-chip-warn', received: 'qd-chip-success', cancelled: '' };
const WORDS = { ...STATUS_WORDS, transit: 'في الطريق' };
const statusChip = (s) => h(`span.qd-chip${TONE[s] ? `.${TONE[s]}` : ''}`, {}, WORDS[s] || s);
const LOG = { saved: 'حُفظت المسودة', created: 'أُرسلت للاعتماد', approved: 'اعتُمدت', dispatched: 'خرجت من مخزن المصدر', received: 'اكتمل الاستلام', cancelled: 'أُلغيت' };
const FILTERS = [['', 'الكل'], ['draft', 'المسودات'], ['pending', 'بانتظار الاعتماد'], ['approved', 'معتمدة'], ['transit', 'في الطريق'], ['partial', 'مستلمة جزئياً'], ['received', 'مستلمة'], ['cancelled', 'ملغاة']];

registerPage('transfers', (container) => {
  const canCreate = hasAny(['transfers.create']);
  const canApprove = hasAny(['transfers.approve']);
  const canReceive = hasAny(['inventory.receive']);
  const page = h('div.qd-page');
  const msg = h('div');
  let filter = '';
  let warehouses = [];
  let doc = null;
  let tab = 'lines';
  let busy = false;
  mount(container, page);

  function showList() {
    doc = null;
    const tableBox = h('div');
    mount(page, [
      h('div.qd-inv-head', {}, h('h1', {}, 'المناقلة بين المخازن'),
        canCreate ? h('button.qd-btn-primary', { type: 'button', on: { click: () => openDoc(null) } }, '+ فاتورة مناقلة') : null),
      h('div.qd-inv-filters', {}, ...FILTERS.map(([k, l]) => h(`button.qd-inv-fchip${filter === k ? '.qd-on' : ''}`, {
        type: 'button', 'aria-pressed': filter === k ? 'true' : 'false', on: { click: () => { filter = k; showList(); } } }, l))),
      tableBox,
      h('p.qd-muted.qd-inv-note', {}, 'المسودة لا تأخذ رقماً. الرقم يُعطى عند الإرسال للاعتماد.'),
    ]);
    const table = renderTable(tableBox, {
      columns: [
        { key: 'number', label: 'الفاتورة', render: (o) => h('div', {}, h('div.qd-inv-name', {}, o.number ? h('span.qd-code', { dir: 'ltr' }, o.number) : 'مسودة بلا رقم'), o.note ? h('div.qd-muted.qd-inv-sub', {}, o.note) : null) },
        { key: 'doc_date', label: 'التاريخ', render: (o) => String(o.doc_date || '').slice(0, 10) },
        { key: 'from_name', label: 'من ← إلى', render: (o) => `${o.from_name} ← ${o.to_name}` },
        { key: 'lines', label: 'البنود', render: (o) => String(o.lines) },
        { key: 'qty', label: 'الكمية', render: (o) => qty(o.qty || 0) },
        { key: 'status', label: 'الحالة', render: (o) => statusChip(o.status) },
      ],
      fetchPage: (after) => list(`${base()}/transfer-docs${filter ? `?status=${filter}` : ''}`, { after }),
      emptyTitle: 'لا فواتير مناقلة هنا',
      emptyMessage: canCreate && !filter ? 'ابدأ بـ«+ فاتورة مناقلة».' : undefined,
    });
    tableBox.addEventListener('click', (e) => {
      const tr = e.target.closest('tbody tr');
      if (!tr) return;
      const row = table.getRows()[Array.from(tr.parentNode.children).indexOf(tr)];
      if (row) openDoc(row.id);
    });
  }

  async function openDoc(id) {
    mount(page, h('div.qd-loading', {}, 'تحميل...'));
    mount(msg, []);
    try {
      // تُقرأ المخازن عند كل فتح، فيظهر المخزن المضاف حديثاً بلا تحديث الصفحة.
      warehouses = (await loadWarehouses()).filter((w) => w.status === 'active' && w.kind !== 'transit');
      if (id) {
        const d = await list(`${base()}/transfer-docs/${id}`);
        doc = { id: d.id, kind: d.kind, status: d.status, number: d.number, version: d.version, from: d.from_warehouse_id, to: d.to_warehouse_id,
          fromName: d.from_name, toName: d.to_name, date: String(d.doc_date).slice(0, 10), note: d.note || '', log: d.log || [], dirty: false,
          lines: (d.lines || []).map((l) => ({ ...fromCard(l), line: l.line, dispatched: Number(l.dispatched || 0), received: Number(l.received || 0),
            lost: Number(l.lost || 0), lostReason: l.lostReason, picked: Array.isArray(l.serials) ? l.serials.filter((s) => s && typeof s === 'object') : [], lots: l.lots })) };
      } else {
        doc = { id: null, kind: 'draft', status: 'draft', number: null, version: null, from: warehouses[0]?.id || '', to: warehouses[1]?.id || '', date: today(), note: '', log: [], lines: [], dirty: false };
      }
    } catch (err) { mount(page, [back(), errorBox(err.message)]); return; }
    tab = 'lines';
    paint();
  }

  function back() {
    return h('button.qd-link-btn.qd-inv-back', { type: 'button', on: { click: async () => {
      if (doc?.dirty && !(await confirmDialog({ title: 'تغييرات غير محفوظة', message: 'ستُفقد التغييرات منذ آخر حفظ.', confirmLabel: 'خروج بلا حفظ', danger: true }))) return;
      showList();
    } } }, '‹ فواتير المناقلة');
  }

  const isDraft = () => doc.kind === 'draft';
  const touch = () => { doc.dirty = true; };
  const missingSerials = () => doc.lines.filter((l) => l.tracking === 'serial' && (isDraft() ? l.serials.length !== baseQty(l) : l.picked.length !== Number(l.qty)));

  function paint() {
    const ro = !isDraft() || !canCreate;
    const field = (label, input) => h('label.qd-inv-field', {}, h('span', {}, label), input);
    // خيار فارغ حين لا قيمة، فلا يظهر مخزن واحد في الحقلين وكأنه مختار فيهما.
    const whSel = (value, onSet) => {
      const s = h('select', { disabled: ro, on: { change: (e) => { onSet(e.target.value); touch(); paint(); } } },
        ...(value ? [] : [h('option', { value: '', selected: true }, '— اختر مخزناً —')]), ...warehouses.map((w) => h('option', { value: w.id, selected: value === w.id }, w.name)));
      if (value && !warehouses.some((w) => w.id === value)) s.appendChild(h('option', { value, selected: true }, value === doc.from ? doc.fromName || 'مخزن' : doc.toName || 'مخزن'));
      return s;
    };
    const header = h('div.qd-inv-wbhdr', {},
      field('من مخزن *', whSel(doc.from, (v) => { doc.from = v; })),
      field('إلى مخزن *', whSel(doc.to, (v) => { doc.to = v; })),
      field('التاريخ', h('input', { type: 'date', value: doc.date, disabled: ro, on: { change: (e) => { doc.date = e.target.value; touch(); } } })),
      field('رقم الفاتورة', h('input', { value: doc.number || 'يُعطى عند الإرسال للاعتماد', disabled: true, dir: doc.number ? 'ltr' : undefined })),
      field('ملاحظة', h('input', { value: doc.note, maxlength: 300, placeholder: 'بيان أو مرجع', disabled: ro, on: { input: (e) => { doc.note = e.target.value; touch(); } } })));
    const tabs = h('div.qd-section-tabs.qd-inv-wtabs', { role: 'tablist' },
      ...[['lines', `تفاصيل الفاتورة (${doc.lines.length})`], ['log', 'سجل الفاتورة']].map(([k, l]) => h(`button.qd-section-tab${tab === k ? '.active' : ''}`, {
        type: 'button', role: 'tab', 'aria-selected': tab === k ? 'true' : 'false', on: { click: () => { tab = k; paint(); } } }, l)));
    const miss = missingSerials().length;
    const total = doc.lines.reduce((a, l) => a + baseQty(l), 0);
    mount(page, [
      back(),
      h('section.qd-card.qd-inv-wb', {},
        h('div.qd-inv-wbtop', {},
          h('div.qd-inv-wbtitle', {}, h('b', {}, 'فاتورة مناقلة'), statusChip(doc.status), doc.number ? h('span.qd-code', { dir: 'ltr' }, doc.number) : null),
          h('div.qd-inv-wbtools', {}, ...tools(miss))),
        header, isDraft() && warehouses.length < 2 ? h('p.qd-muted.qd-inv-note', {}, 'المناقلة تحتاج مخزنين على الأقل. أضف مخزناً ثانياً من الإعدادات، ثم افتح الفاتورة من جديد.') : null, tabs,
        tab === 'log' ? logView() : isDraft() ? draftLines(ro) : docLines(),
        msg,
        h('div.qd-inv-wbfoot', {},
          h('div', {}, h('span.qd-muted', {}, 'عدد البنود '), h('b', {}, String(doc.lines.length))),
          footState(miss),
          h('div.qd-inv-total', {}, h('span', {}, 'مجموع الكمية'), h('b', {}, qty(total))))),
    ]);
  }

  function footState(miss) {
    if (doc.status === 'cancelled') return h('div.qd-muted', {}, 'أُلغيت الفاتورة، ولا أثر لها في المخزون.');
    if (doc.status === 'received') return h('div.qd-inv-ok', {}, 'استُلمت كل البنود.');
    if (miss && ['draft', 'pending', 'approved'].includes(doc.status)) {
      return h('div.qd-inv-warn', {}, `${miss === 1 ? 'سطر سيريال واحد ينقصه' : `${miss} سطور سيريال ينقصها`} مسح القطع. يمكن الحفظ، والإرسال من المخزن ينتظر المسح.`);
    }
    if (doc.status === 'transit' || doc.status === 'partial') return h('div.qd-inv-ok', {}, 'البضاعة في الطريق. الاستلام من مخزن الوجهة.');
    return doc.lines.length ? h('div.qd-inv-ok', {}, 'البنود جاهزة.') : h('div.qd-muted', {}, 'أضف أصنافاً من السطر الأخير، أو «اختيار من القائمة».');
  }

  function tools(miss) {
    const b = (label, fn, { primary = false, danger = false, disabled = false } = {}) => h(`button.${primary ? 'qd-btn-primary' : danger ? 'qd-btn-danger' : 'qd-btn-secondary'}`,
      { type: 'button', disabled: busy || disabled, on: { click: fn } }, label);
    if (isDraft()) {
      if (!canCreate) return [];
      return [doc.id ? b('حذف المسودة', removeDraft) : null, b('حفظ كمسودة', () => save()),
        b('إرسال للاعتماد', submit, { primary: true, disabled: !doc.lines.length || !doc.from || !doc.to || doc.from === doc.to })];
    }
    const s = doc.status;
    return [
      s === 'pending' && canApprove ? b('اعتماد', approve, { primary: true }) : null,
      s === 'approved' && canCreate ? b('إرسال من المخزن', dispatch, { primary: true, disabled: miss > 0 }) : null,
      (s === 'transit' || s === 'partial') && canReceive ? b('استلام', receive, { primary: true }) : null,
      (s === 'transit' || s === 'partial') && canReceive ? b('إقفال بفقد الباقي', closeLost, { danger: true }) : null,
      (s === 'pending' || s === 'approved') && canCreate ? b('إلغاء الفاتورة', cancel, { danger: true }) : null,
    ];
  }

  function draftLines(ro) {
    return linesTable({ lines: doc.lines, ro, warehouse: doc.from, onChange: () => { touch(); paint(); },
      extra: [{ label: 'القطع', render: (l) => (l.tracking !== 'serial' ? h('span.qd-muted', {}, '—')
        : h(`button.qd-inv-trk${l.serials.length === baseQty(l) ? '.qd-good' : '.qd-bad'}`, { type: 'button', disabled: ro, on: { click: async () => {
          const got = await scanDialog({ title: `قطع «${l.name}»`, need: baseQty(l), initial: l.serials });
          if (got) { l.serials = got; touch(); paint(); }
        } } }, `${l.serials.length} من ${qty(baseQty(l))} قطعة`)) }] });
  }

  function docLines() {
    const rows = doc.lines.map((l, i) => {
      const left = round(l.dispatched - l.received - l.lost);
      const pickCell = l.tracking !== 'serial' ? h('span.qd-muted', {}, '—')
        : ['pending', 'approved'].includes(doc.status) && canCreate
          ? h(`button.qd-inv-trk${l.picked.length === Number(l.qty) ? '.qd-good' : '.qd-bad'}`, { type: 'button', on: { click: () => pickUnits(l) } }, `${l.picked.length} من ${qty(l.qty)} قطعة`)
          : h('span', {}, `${l.picked.length} قطعة`, l.picked.some((u) => u.state === 'lost') ? h('span.qd-chip.qd-chip-danger', {}, ' فيها مفقود') : null);
      return h('tr', {},
        h('td.qd-muted', {}, String(i + 1)),
        h('td', {}, h('div.qd-inv-name', {}, l.label ? `${l.name} — ${l.label}` : l.name), h('div.qd-muted.qd-inv-sub', {}, h('span.qd-code', { dir: 'ltr' }, l.code || ''))),
        h('td', {}, `${qty(l.qty)} ${l.baseUnit}`),
        h('td', {}, qty(l.dispatched)), h('td', {}, qty(l.received)),
        h('td', {}, l.lost ? h('span', { title: l.lostReason || '' }, qty(l.lost)) : '0'),
        h('td', {}, left > 0 ? h('b', {}, qty(left)) : '0'),
        h('td', {}, pickCell));
    });
    return h('div.qd-table-wrap', {}, h('table.qd-table.qd-inv-lines', {},
      h('thead', {}, h('tr', {}, ...['م', 'الصنف', 'المطلوب', 'المُرسَل', 'المُستلَم', 'المفقود', 'في الطريق', 'القطع'].map((t) => h('th', {}, t)))),
      h('tbody', {}, ...rows)));
  }
  const round = (n) => Math.round(n * 1000) / 1000;

  function logView() {
    if (!doc.log.length) return h('p.qd-muted', {}, 'لا سجل بعد.');
    return h('ul.qd-inv-log', {}, ...doc.log.map((e) => h('li', {}, h('b', {}, LOG[e.action] || e.action), ' · ', dateOnly(e.at), ' ', String(e.at || '').slice(11, 16))));
  }

  // ——— الأوامر ———
  async function run(type, payload, opts = {}) {
    busy = true; mount(msg, []); paint();
    const r = await command(`${base()}/commands/${type}`, payload, { intent: `${type}:${doc.id || 'new'}`, ...opts });
    busy = false;
    if (r.ok) return r.result?.result || r.result;
    if (r.unknown) {
      mount(msg, unknownOutcomeNotice(r.retry, { onSuccess: () => { toast('تمّت العملية.'); doc.id ? openDoc(doc.id) : showList(); }, onError: (e) => mount(msg, errorBox(e.message)) }));
    } else {
      const e = r.error;
      const hints = { VERSION_CONFLICT: 'عدّل أحدٌ هذه الفاتورة بعد فتحها. أعد فتحها ثم كرّر.', INSUFFICIENT_STOCK: 'الرصيد في مخزن المصدر لا يكفي.',
        EXCEEDS_DISPATCHED: 'الكمية أكبر من الباقي في الطريق.', SOD_CONFLICT: 'لا يعتمد الفاتورة من أنشأها.' };
      mount(msg, errorBox(hints[e.details?.reason || e.code] || hints[e.code] || e.message));
    }
    paint();
    return null;
  }

  async function save() {
    if (!doc.from || !doc.to || doc.from === doc.to) { mount(msg, errorBox('اختر مخزنين مختلفين.')); paint(); return false; }
    const payload = { ...(doc.id ? { draft: doc.id, version: doc.version } : {}), from: doc.from, to: doc.to, date: doc.date,
      ...(doc.note.trim() ? { note: doc.note.trim() } : {}),
      lines: doc.lines.map((l) => ({ variant: l.variant, ...(l.unit ? { unit: l.unit } : {}), qty: l.qty, ...(l.tracking === 'serial' && l.serials.length ? { serials: l.serials } : {}) })) };
    const res = await run('transfer_drafts.save', payload);
    if (!res) return false;
    doc.id = res.id; doc.version = res.version ?? (doc.version || 0) + 1; doc.dirty = false;
    toast('حُفظت المسودة. تجدها تحت «المسودات».', { kind: 'success' });
    paint();
    return true;
  }

  async function submit() {
    if (busy) return;
    const ok = await confirmDialog({ title: 'إرسال للاعتماد', message: `${doc.lines.length} بنود من ${name(doc.from)} إلى ${name(doc.to)}. تأخذ الفاتورة رقمها الآن، ولا تُعدَّل بنودها بعده.`, confirmLabel: 'إرسال' });
    if (!ok) return;
    if ((doc.dirty || !doc.id) && !(await save())) return;
    const res = await run('transfer_drafts.submit', { draft: doc.id, version: doc.version });
    if (!res) return;
    toast('أُرسلت الفاتورة للاعتماد.', { kind: 'success' });
    openDoc(res.id || doc.id);
  }
  const name = (id) => warehouses.find((w) => w.id === id)?.name || '';

  async function removeDraft() {
    if (!(await confirmDialog({ title: 'حذف المسودة', message: 'تُحذف المسودة نهائياً. لا أثر لها في المخزون.', confirmLabel: 'حذف', danger: true }))) return;
    if (await run('transfer_drafts.delete', { draft: doc.id, version: doc.version })) { toast('حُذفت المسودة.'); showList(); }
  }

  async function approve() {
    const why = await reasonDialog({ title: 'اعتماد المناقلة', message: 'بعد الاعتماد يُرسلها أمين مخزن المصدر.', label: 'ملاحظة', optional: true, confirmLabel: 'اعتماد' });
    if (why === undefined) return;
    if (await run('transfers.approve', { transfer: doc.id, ...(why ? { reason: why } : {}) })) { toast('اعتُمدت.', { kind: 'success' }); openDoc(doc.id); }
  }

  async function pickUnits(l) {
    const got = await scanDialog({ title: `قطع «${l.name}» من ${doc.fromName}`, need: Number(l.qty), initial: l.picked.map((u) => (u.ids && u.ids[0]) || u.unit),
      hint: 'امسح كل قطعة تخرج من المخزن. القطعة يجب أن تكون في مخزن المصدر.' });
    if (!got) return;
    if (await run('transfers.pick', { transfer: doc.id, line: l.line, units: got }, { intent: `transfers.pick:${doc.id}:${l.line}` })) { toast('حُفظت القطع.'); openDoc(doc.id); }
  }

  async function dispatch() {
    if (!(await confirmDialog({ title: 'إرسال من المخزن', message: `تخرج البضاعة من ${doc.fromName} وتصير في الطريق إلى ${doc.toName}.`, confirmLabel: 'إرسال' }))) return;
    if (await run('transfers.dispatch', { transfer: doc.id })) { toast('خرجت البضاعة، وهي الآن في الطريق.', { kind: 'success' }); openDoc(doc.id); }
  }

  async function receive() {
    const open = doc.lines.filter((l) => round(l.dispatched - l.received - l.lost) > 0);
    const got = await openDialog((panel, close) => {
      const state = open.map((l) => ({ l, qty: round(l.dispatched - l.received - l.lost), units: null }));
      const draw = () => mount(panel, [h('h2', {}, `استلام في ${doc.toName}`), h('p.qd-muted', {}, 'عدّل الكمية لما وصل فعلاً. الباقي يبقى في الطريق.'),
        h('div.qd-table-wrap', {}, h('table.qd-table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'الصنف'), h('th', {}, 'الباقي'), h('th', {}, 'المُستلَم'), h('th', {}, 'القطع'))),
          h('tbody', {}, ...state.map((s) => h('tr', {}, h('td', {}, s.l.name), h('td', {}, qty(round(s.l.dispatched - s.l.received - s.l.lost))),
            h('td', {}, h('input.qd-inv-num', { inputmode: 'decimal', dir: 'ltr', value: String(s.qty), 'aria-label': `مستلم ${s.l.name}`, on: { change: (e) => { s.qty = num(e.target.value); } } })),
            h('td', {}, s.l.tracking !== 'serial' ? '—' : h('button.qd-link-btn', { type: 'button', on: { click: async () => {
              const u = await scanDialog({ title: `القطع الواصلة من «${s.l.name}»`, need: s.qty, initial: s.units || [] });
              if (u) { s.units = u; s.qty = u.length; draw(); }
            } } }, s.units ? `${s.units.length} قطعة` : 'كل القطع المرسلة'))))))),
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(undefined) } }, 'إلغاء'),
          h('button.qd-btn-primary', { type: 'button', on: { click: () => close(state.filter((s) => s.qty > 0)) } }, 'استلام'))]);
      draw();
    });
    if (!got?.length) return;
    const lines = got.map((s) => ({ line: s.l.line, qty: s.qty, ...(s.units ? { units: s.units } : {}) }));
    if (await run('transfers.receive', { transfer: doc.id, lines })) { toast('سُجّل الاستلام.', { kind: 'success' }); openDoc(doc.id); }
  }

  async function closeLost() {
    const why = await reasonDialog({ title: 'إقفال بفقد الباقي', message: 'كل ما بقي في الطريق يُسجَّل مفقوداً بقيمته، والقطع الباقية تصير مفقودة. لا رجوع عن هذا.', confirmLabel: 'إقفال', danger: true });
    if (!why) return;
    if (await run('transfers.receive', { transfer: doc.id, lines: [], final: true, reason: why })) { toast('أُقفلت الفاتورة.'); openDoc(doc.id); }
  }

  async function cancel() {
    const why = await reasonDialog({ title: 'إلغاء الفاتورة', message: 'تُلغى قبل خروج البضاعة، ولا أثر لها في المخزون.', confirmLabel: 'إلغاء الفاتورة', danger: true });
    if (!why) return;
    if (await run('transfers.cancel', { transfer: doc.id, reason: why })) { toast('أُلغيت الفاتورة.'); openDoc(doc.id); }
  }

  showList();
});
