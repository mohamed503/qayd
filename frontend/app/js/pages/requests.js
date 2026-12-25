// المخزون ← الطلب من فرع (R6-2 الجزء ب، النموذج المعتمد): فاتورة طلب بعدة سطور بشكل باقي الفواتير.
// ثلاث قوائم: طلباتي (الصادرة) / الطلبات الواردة / المسودات. المسودة تُعدَّل وتُحفظ، و«إرسال الطلب» يرسلها للفرع المورّد.
// الوارد: قبول (بكميات لكل سطر، فيُحجز الرصيد) أو رفض بسبب، ثم شحن (ينشئ مناقلة) أو تحرير الحجز. الصادر: إلغاء بسبب.
import { h, mount } from '../dom.js';
import { list, command } from '../api.js';
import { hasAny, getState } from '../state.js';
import { registerPage } from '../router.js';
import { renderTable } from '../components/table.js';
import { openDialog, confirmDialog } from '../components/dialog.js';
import { toast } from '../components/toast.js';
import { errorBox, unknownOutcomeNotice } from '../components/form.js';
import { linesTable, fromCard, reasonDialog } from '../components/doc-lines.js';
import { base, loadAll, today, qty, num, STATUS_WORDS } from './inventory-common.js';

const WORDS = { ...STATUS_WORDS, requested: 'بانتظار الرد', held: 'مقبول ومحجوز', fulfilled: 'مستلم', draft: 'مسودة' };
const TONE = { requested: 'qd-chip-warn', held: 'qd-chip-info', shipped: 'qd-chip-info', fulfilled: 'qd-chip-success', rejected: 'qd-chip-danger', draft: 'qd-chip-warn' };
const chip = (s) => h(`span.qd-chip${TONE[s] ? `.${TONE[s]}` : ''}`, {}, WORDS[s] || s);
const KIND = { pickup_there: 'يستلمها الزبون هناك', ship_here: 'تُشحن إلى فرعنا' };
const REJECT = [['sold', 'بيعت'], ['damaged', 'تالفة'], ['reserved', 'محجوزة لغيره'], ['other', 'سبب آخر']];
const BOXES = [['outgoing', 'طلباتي'], ['incoming', 'الطلبات الواردة'], ['drafts', 'المسودات']];

registerPage('requests', (container) => {
  const canCreate = hasAny(['stock_requests.create']);
  const canRespond = hasAny(['stock_requests.respond']);
  const page = h('div.qd-page');
  const msg = h('div');
  let box = canCreate ? 'outgoing' : 'incoming';
  let branches = [];
  let doc = null;
  let busy = false;
  mount(container, page);
  const bname = (id) => branches.find((b) => b.id === id)?.name || getState().branches.find((b) => b.id === id)?.name || '—';
  const number = (o) => (o.no ? `${o.year}-${String(o.no).padStart(5, '0')}` : null);

  // تُقرأ الفروع عند كل فتح، فيظهر الفرع المضاف حديثاً بلا تحديث الصفحة.
  async function ensureBranches() {
    branches = hasAny(['branches.view']) ? await loadAll('/branches').catch(() => (branches.length ? branches : getState().branches || [])) : (getState().branches || []);
    branches = branches.filter((b) => b.status !== 'inactive');
  }

  async function showList() {
    doc = null;
    await ensureBranches();
    const tableBox = h('div');
    mount(page, [
      h('div.qd-inv-head', {}, h('h1', {}, 'الطلب من فرع'),
        canCreate ? h('button.qd-btn-primary', { type: 'button', on: { click: () => openDraft(null) } }, '+ طلب من فرع') : null),
      h('div.qd-inv-filters', {}, ...BOXES.filter(([k]) => (k === 'incoming' ? canRespond : canCreate)).map(([k, l]) => h(`button.qd-inv-fchip${box === k ? '.qd-on' : ''}`, {
        type: 'button', 'aria-pressed': box === k ? 'true' : 'false', on: { click: () => { box = k; showList(); } } }, l))),
      tableBox,
    ]);
    const drafts = box === 'drafts';
    const table = renderTable(tableBox, {
      columns: drafts ? [
        { key: 'supplier', label: 'من فرع', render: (o) => h('div', {}, h('div.qd-inv-name', {}, o.supplier), o.note ? h('div.qd-muted.qd-inv-sub', {}, o.note) : null) },
        { key: 'branch', label: 'لفرع' },
        { key: 'kind', label: 'التسليم', render: (o) => KIND[o.kind] || o.kind },
        { key: 'lines', label: 'البنود', render: (o) => String(o.lines) },
        { key: 'doc_date', label: 'التاريخ', render: (o) => String(o.doc_date || '').slice(0, 10) },
      ] : [
        { key: 'no', label: 'الطلب', render: (o) => h('span.qd-code', { dir: 'ltr' }, number(o) || '—') },
        { key: 'requester', label: box === 'incoming' ? 'من فرع' : 'إلى فرع', render: (o) => bname(box === 'incoming' ? o.requester_branch_id : o.supplier_branch_id) },
        { key: 'kind', label: 'التسليم', render: (o) => KIND[o.kind] || o.kind },
        { key: 'created_at', label: 'التاريخ', render: (o) => String(o.created_at || '').slice(0, 10) },
        { key: 'status', label: 'الحالة', render: (o) => chip(o.status) },
      ],
      fetchPage: (after) => list(drafts ? `${base()}/request-drafts` : `${base()}/stock-requests?box=${box}`, { after }),
      emptyTitle: drafts ? 'لا مسودات' : 'لا طلبات هنا',
    });
    tableBox.addEventListener('click', (e) => {
      const tr = e.target.closest('tbody tr');
      if (!tr) return;
      const row = table.getRows()[Array.from(tr.parentNode.children).indexOf(tr)];
      if (row) (drafts ? openDraft(row.id) : openRequest(row.id));
    });
  }

  function back() {
    return h('button.qd-link-btn.qd-inv-back', { type: 'button', on: { click: async () => {
      if (doc?.dirty && !(await confirmDialog({ title: 'تغييرات غير محفوظة', message: 'ستُفقد التغييرات منذ آخر حفظ.', confirmLabel: 'خروج بلا حفظ', danger: true }))) return;
      showList();
    } } }, '‹ الطلبات');
  }

  async function run(type, payload) {
    busy = true; mount(msg, []); paint();
    const r = await command(`${base()}/commands/${type}`, payload, { intent: `${type}:${doc.id || 'new'}` });
    busy = false;
    if (r.ok) return r.result?.result || r.result;
    if (r.unknown) mount(msg, unknownOutcomeNotice(r.retry, { onSuccess: () => { toast('تمّت العملية.'); showList(); }, onError: (e) => mount(msg, errorBox(e.message)) }));
    else {
      const e = r.error;
      const hints = { VERSION_CONFLICT: 'عدّل أحدٌ هذا الطلب بعد فتحه. أعد فتحه ثم كرّر.', INSUFFICIENT_STOCK: 'الرصيد في المخزن لا يكفي.', REQUEST_LIMIT: 'بلغ فرعك حد الطلبات المفتوحة (10). انتظر رداً على بعضها.',
        BRANCH_NOT_SHARING: 'الفرع المورّد لم يفعّل مشاركة التوفر، فلا يُطلب منه.', SUPPLIER_NO_WAREHOUSE: 'الفرع المورّد ليس له مخزن بيع نشط مرتبط به.' };
      mount(msg, errorBox(hints[e.details?.reason || e.code] || hints[e.code] || e.message));
    }
    paint();
    return null;
  }
  let paint = () => {};

  // ——— المسودة ———
  async function openDraft(id) {
    mount(page, h('div.qd-loading', {}, 'تحميل...'));
    mount(msg, []);
    try {
      await ensureBranches();
      if (id) {
        const d = await list(`${base()}/request-drafts/${id}`);
        doc = { id: d.id, version: d.version, branch: d.branch_id, supplier: d.supplier_branch_id, kind: d.kind, customer: d.customer_id, date: String(d.doc_date).slice(0, 10),
          note: d.note || '', lines: (d.lines || []).map(fromCard), dirty: false };
      } else {
        const mine = getState().branchId || getState().branches[0]?.id || branches[0]?.id || '';
        doc = { id: null, version: null, branch: mine, supplier: branches.find((b) => b.id !== mine)?.id || '', kind: 'ship_here', customer: null, date: today(), note: '', lines: [], dirty: false };
      }
    } catch (err) { mount(page, [back(), errorBox(err.message)]); return; }
    paint = paintDraft;
    paint();
  }

  function paintDraft() {
    const ro = !canCreate;
    const touch = () => { doc.dirty = true; };
    const field = (label, input) => h('label.qd-inv-field', {}, h('span', {}, label), input);
    // خيار فارغ حين لا قيمة صالحة، فلا يظهر فرع لم يُختر وكأنه مختار.
    const sel = (value, opts, onSet, empty = null) => {
      const ok = opts.some(([v]) => v === value);
      return h('select', { disabled: ro, on: { change: (e) => { onSet(e.target.value); touch(); paint(); } } },
        ...(empty && !ok ? [h('option', { value: '', selected: true }, empty)] : []), ...opts.map(([v, t]) => h('option', { value: v, selected: value === v }, t)));
    };
    if (doc.supplier === doc.branch) doc.supplier = '';
    const suppliers = branches.filter((b) => b.id !== doc.branch);
    const myBranches = getState().branches.length ? getState().branches : branches;
    mount(page, [
      back(),
      h('section.qd-card.qd-inv-wb', {},
        h('div.qd-inv-wbtop', {}, h('div.qd-inv-wbtitle', {}, h('b', {}, 'فاتورة طلب من فرع'), chip('draft')),
          h('div.qd-inv-wbtools', {}, ...(ro ? [] : [
            doc.id ? h('button.qd-btn-secondary', { type: 'button', disabled: busy, on: { click: removeDraft } }, 'حذف المسودة') : null,
            h('button.qd-btn-secondary', { type: 'button', disabled: busy, on: { click: () => saveDraft() } }, 'حفظ كمسودة'),
            h('button.qd-btn-primary', { type: 'button', disabled: busy || !doc.lines.length || !doc.branch || !doc.supplier || doc.branch === doc.supplier, on: { click: submit } }, 'إرسال الطلب')]))),
        h('div.qd-inv-wbhdr', {},
          field('لفرع *', sel(doc.branch, myBranches.map((b) => [b.id, b.name]), (v) => { doc.branch = v; }, '— اختر فرعاً —')),
          field('من فرع *', sel(doc.supplier, suppliers.map((b) => [b.id, b.name]), (v) => { doc.supplier = v; }, '— اختر فرعاً —')),
          field('التسليم', sel(doc.kind, Object.entries(KIND), (v) => { doc.kind = v; })),
          field('التاريخ', h('input', { type: 'date', value: doc.date, disabled: ro, on: { change: (e) => { doc.date = e.target.value; touch(); } } })),
          field('ملاحظة', h('input', { value: doc.note, maxlength: 300, placeholder: 'بيان أو اسم الزبون', disabled: ro, on: { input: (e) => { doc.note = e.target.value; touch(); } } }))),
        suppliers.length ? null : h('p.qd-muted.qd-inv-note', {}, 'لا فرع آخر تطلب منه. أضف فرعاً ثانياً من الإعدادات، ثم افتح الطلب من جديد.'),
        h('div.qd-section-tabs.qd-inv-wtabs', {}, h('button.qd-section-tab.active', { type: 'button' }, `تفاصيل الطلب (${doc.lines.length})`)),
        linesTable({ lines: doc.lines, ro, warehouse: null, onChange: () => { touch(); paint(); } }),
        msg,
        h('div.qd-inv-wbfoot', {}, h('div', {}, h('span.qd-muted', {}, 'عدد البنود '), h('b', {}, String(doc.lines.length))),
          h('div.qd-muted', {}, 'يرد الفرع المورّد بقبول الكميات أو رفضها، والمقبول يُحجز حتى الشحن.'))),
    ]);
  }

  async function saveDraft() {
    if (!doc.branch || !doc.supplier || doc.branch === doc.supplier) { mount(msg, errorBox('اختر فرعين مختلفين.')); paint(); return false; }
    const payload = { ...(doc.id ? { draft: doc.id, version: doc.version } : {}), branch: doc.branch, supplier_branch: doc.supplier, kind: doc.kind,
      ...(doc.customer ? { customer: doc.customer } : {}), date: doc.date, ...(doc.note.trim() ? { note: doc.note.trim() } : {}),
      lines: doc.lines.map((l) => ({ variant: l.variant, ...(l.unit ? { unit: l.unit } : {}), qty: l.qty })) };
    const res = await run('request_drafts.save', payload);
    if (!res) return false;
    doc.id = res.id; doc.version = res.version ?? (doc.version || 0) + 1; doc.dirty = false;
    toast('حُفظت المسودة. تجدها تحت «المسودات».', { kind: 'success' });
    paint();
    return true;
  }

  async function submit() {
    if (!(await confirmDialog({ title: 'إرسال الطلب', message: `${doc.lines.length} بنود إلى ${bname(doc.supplier)}. يصلهم الطلب الآن ليردوا عليه.`, confirmLabel: 'إرسال' }))) return;
    if ((doc.dirty || !doc.id) && !(await saveDraft())) return;
    const res = await run('request_drafts.submit', { draft: doc.id, version: doc.version });
    if (!res) return;
    toast('أُرسل الطلب.', { kind: 'success' });
    box = 'outgoing';
    openRequest(res.id);
  }

  async function removeDraft() {
    if (!(await confirmDialog({ title: 'حذف المسودة', message: 'تُحذف المسودة نهائياً.', confirmLabel: 'حذف', danger: true }))) return;
    if (await run('request_drafts.delete', { draft: doc.id, version: doc.version })) { toast('حُذفت المسودة.'); showList(); }
  }

  // ——— الطلب المرسَل ———
  async function openRequest(id) {
    mount(page, h('div.qd-loading', {}, 'تحميل...'));
    mount(msg, []);
    try {
      const d = await list(`${base()}/stock-requests/${id}`);
      const r = Array.isArray(d.items) ? d.items[0] : d;
      doc = { ...r, lines: (r.lines || []).map((l) => ({ ...fromCard(l), line: l.line, accepted: l.acceptedQty == null ? null : Number(l.acceptedQty) })), dirty: false };
    } catch (err) { mount(page, [back(), errorBox(err.message)]); return; }
    paint = paintRequest;
    paint();
  }

  function paintRequest() {
    const s = doc.status;
    const incoming = box === 'incoming';
    const b = (label, fn, { primary = false, danger = false } = {}) => h(`button.${primary ? 'qd-btn-primary' : danger ? 'qd-btn-danger' : 'qd-btn-secondary'}`, { type: 'button', disabled: busy, on: { click: fn } }, label);
    const actions = incoming && canRespond ? [
      s === 'requested' ? b('رفض', reject, { danger: true }) : null,
      s === 'requested' ? b('قبول وحجز', accept, { primary: true }) : null,
      s === 'held' ? b('تحرير الحجز', release, { danger: true }) : null,
      s === 'held' ? b('شحن', ship, { primary: true }) : null,
    ] : canCreate && (s === 'requested' || s === 'held') ? [b('إلغاء الطلب', cancelReq, { danger: true })] : [];
    const field = (label, value) => h('label.qd-inv-field', {}, h('span', {}, label), h('input', { value: value || '—', disabled: true }));
    mount(page, [
      back(),
      h('section.qd-card.qd-inv-wb', {},
        h('div.qd-inv-wbtop', {}, h('div.qd-inv-wbtitle', {}, h('b', {}, 'طلب من فرع'), chip(s), number(doc) ? h('span.qd-code', { dir: 'ltr' }, number(doc)) : null),
          h('div.qd-inv-wbtools', {}, ...actions)),
        h('div.qd-inv-wbhdr', {}, field('الفرع الطالب', bname(doc.requester_branch_id)), field('الفرع المورّد', bname(doc.supplier_branch_id)),
          field('التسليم', KIND[doc.kind]), field('الزبون', doc.customer_name ? `${doc.customer_name} ${doc.customer_phone || ''}` : null),
          field('الرد قبل', doc.answer_by ? String(doc.answer_by).slice(0, 16).replace('T', ' ') : null), field('ملاحظة', doc.note)),
        h('div.qd-table-wrap', {}, h('table.qd-table.qd-inv-lines', {},
          h('thead', {}, h('tr', {}, ...['م', 'الصنف', 'المطلوب', 'المقبول'].map((t) => h('th', {}, t)))),
          h('tbody', {}, ...doc.lines.map((l, i) => h('tr', {}, h('td.qd-muted', {}, String(i + 1)),
            h('td', {}, h('div.qd-inv-name', {}, l.label ? `${l.name} — ${l.label}` : l.name), h('div.qd-muted.qd-inv-sub', {}, h('span.qd-code', { dir: 'ltr' }, l.code || ''))),
            h('td', {}, `${qty(l.qty)} ${l.baseUnit}`), h('td', {}, l.accepted == null ? '—' : qty(l.accepted))))))),
        doc.reason_code ? h('p.qd-inv-warn', {}, `سبب الرفض: ${REJECT.find(([k]) => k === doc.reason_code)?.[1] || doc.reason_code}`) : null,
        doc.transfer_id ? h('p.qd-muted', {}, 'شُحن بفاتورة مناقلة تجدها في «المناقلة».') : null,
        msg),
    ]);
  }

  async function accept() {
    const got = await openDialog((panel, close) => {
      const st = doc.lines.map((l) => ({ l, qty: Number(l.qty) }));
      mount(panel, [h('h2', {}, 'قبول الطلب'), h('p.qd-muted', {}, 'عدّل الكمية لما يتوفر. المقبول يُحجز في مخزنك حتى الشحن.'),
        ...st.map((s) => h('div.qd-inv-unit-row', {}, h('span.qd-inv-grow', {}, s.l.name),
          h('input.qd-inv-num', { inputmode: 'decimal', dir: 'ltr', value: String(s.qty), 'aria-label': `مقبول ${s.l.name}`, on: { change: (e) => { s.qty = num(e.target.value); } } }),
          h('span.qd-muted', {}, `من ${qty(s.l.qty)}`))),
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(undefined) } }, 'إلغاء'),
          h('button.qd-btn-primary', { type: 'button', on: { click: () => close(st) } }, 'قبول وحجز'))]);
    });
    if (!got) return;
    const partial = got.some((s) => s.qty !== Number(s.l.qty));
    let reason;
    if (partial) { reason = await reasonDialog({ title: 'قبول جزئي', message: 'اكتب سبب نقص الكمية ليعرفه الفرع الطالب.' }); if (!reason) return; }
    const payload = { request: doc.id, ...(partial ? { lines: got.map((s) => ({ line: s.l.line, qty: s.qty })), reason } : {}) };
    if (await run('stock_requests.accept', payload)) { toast('قُبل الطلب وحُجز الرصيد.', { kind: 'success' }); openRequest(doc.id); }
  }

  async function reject() {
    const got = await openDialog((panel, close) => {
      let code = 'sold';
      const note = h('input', { maxlength: 300, 'aria-label': 'ملاحظة' });
      mount(panel, [h('h2', {}, 'رفض الطلب'), h('label.qd-inv-field', {}, h('span', {}, 'السبب'),
        h('select', { on: { change: (e) => { code = e.target.value; } } }, ...REJECT.map(([k, t]) => h('option', { value: k }, t)))),
      h('label.qd-inv-field', {}, h('span', {}, 'ملاحظة (مطلوبة مع «سبب آخر»)'), note),
      h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(undefined) } }, 'إلغاء'),
        h('button.qd-btn-danger', { type: 'button', on: { click: () => close({ reason_code: code, note: note.value.trim() }) } }, 'رفض'))]);
    });
    if (!got) return;
    if (await run('stock_requests.reject', { request: doc.id, reason_code: got.reason_code, ...(got.note ? { note: got.note } : {}) })) { toast('رُفض الطلب.'); openRequest(doc.id); }
  }

  async function ship() {
    if (!(await confirmDialog({ title: 'شحن الطلب', message: 'تُنشأ فاتورة مناقلة بالكميات المقبولة إلى الفرع الطالب. القطع ذات السيريال تُمسح فيها قبل الإرسال.', confirmLabel: 'شحن' }))) return;
    if (await run('stock_requests.ship', { request: doc.id })) { toast('أُنشئت فاتورة المناقلة. أكملها من «المناقلة».', { kind: 'success' }); openRequest(doc.id); }
  }

  async function release() {
    const why = await reasonDialog({ title: 'تحرير الحجز', message: 'يرجع الرصيد المحجوز متاحاً للبيع، ويُقفل الطلب.', confirmLabel: 'تحرير', danger: true });
    if (why && await run('stock_requests.release', { request: doc.id, reason: why })) { toast('حُرر الحجز.'); openRequest(doc.id); }
  }

  async function cancelReq() {
    const why = await reasonDialog({ title: 'إلغاء الطلب', confirmLabel: 'إلغاء الطلب', danger: true });
    if (why && await run('stock_requests.cancel', { request: doc.id, reason: why })) { toast('أُلغي الطلب.'); openRequest(doc.id); }
  }

  showList();
});
