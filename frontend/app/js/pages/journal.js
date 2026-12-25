// المحاسبة ← القيود (R6-3 الجزء أ، حسب النموذج المعتمد).
// القائمة بشرائح: المسودات، بانتظار الموافقة، اليدوية، المعكوسة، التلقائية، الكل.
// القيد اليدوي مسودة بشكل الفاتورة: رأس (الفرع، التاريخ، الرقم يُعطى عند الترحيل، البيان، السبب) وسطور
// (الحساب، مدين، دائن، مركز التكلفة، الأبعاد الإلزامية، ملاحظة) وشريط توازن حي يتحدث مع الكتابة.
// المسودة تُحفظ ولو لم تتوازن؛ الترحيل لا يُتاح إلا متوازناً، ويطلب الرمز (التحقق الثنائي)، وكذلك العكس.
// كل القوائم المنسدلة تُجلب من جديد عند فتح شاشة العمل.
import { h, mount , skeleton } from '../dom.js';
import { list, command } from '../api.js';
import { hasAny, getState } from '../state.js';
import { registerPage } from '../router.js';
import { renderTable } from '../components/table.js';
import { confirmDialog } from '../components/dialog.js';
import { toast } from '../components/toast.js';
import { errorBox, unknownOutcomeNotice } from '../components/form.js';
import { reasonDialog } from '../components/doc-lines.js';
import { withSecondFactor } from '../components/second-factor.js';
import { accountingError } from '../labels.js';
import { money } from '../format.js';
import { base, today, day, loadAll, amountText, milli, fromMilli, manualBlock, accountOptions, branchName, branchOptions, filterChips } from './accounting-common.js';

const DRAFT_STATUS = { draft: ['مسودة', 'qd-chip-warn'], submitted: ['بانتظار الموافقة', 'qd-chip-info'], posted: ['مُرحَّل', 'qd-chip-success'], rejected: ['مرفوض', 'qd-chip-danger'] };
const KIND = { manual: 'يدوي', reversal: 'عكسي', event: 'تلقائي', opening: 'افتتاحي' };
const chip = (map, k) => h(`span.qd-chip.${map[k]?.[1] || ''}`, {}, map[k]?.[0] || k);
const emptyLine = () => ({ account: '', debit: '', credit: '', cost_center: '', dimensions: {}, memo: '' });

registerPage('journal', (container) => {
  const canPost = hasAny(['journal.post']);
  const canRead = hasAny(['accounting.rules.manage', 'reports.finance']);
  const page = h('div.qd-page');
  let filter = canPost ? 'drafts' : 'all';
  let doc = null;
  let lookups = null; // { accounts, byId, rules, dims, centers } تُجلب عند كل فتح
  let busy = false;
  let badLine = 0;
  const msg = h('div');
  mount(container, page);

  // ——— القائمة ———
  function showList() {
    doc = null;
    const chips = [
      ...(canPost ? [['drafts', 'المسودات'], ['submitted', 'بانتظار الموافقة']] : []),
      ...(canRead ? [['manual', 'اليدوية'], ['reversed', 'المعكوسة'], ['event', 'التلقائية'], ['all', 'الكل']] : []),
    ];
    const box = h('div');
    mount(page, [
      h('div.qd-inv-head', {}, h('h1', {}, 'القيود'),
        canPost ? h('button.qd-btn-primary', { type: 'button', on: { click: () => openDraft(null) } }, '+ قيد يدوي') : null),
      filterChips(chips, filter, (k) => { filter = k; showList(); }), box,
      h('p.qd-muted.qd-inv-note', {}, 'المسودة لا تأخذ رقماً، فيبقى ترقيم القيود بلا فجوات. الرقم يُعطى عند الترحيل.'),
    ]);
    const drafts = filter === 'drafts' || filter === 'submitted';
    const table = renderTable(box, drafts ? {
      columns: [
        { key: 'number', label: 'القيد', render: (d) => h('div', {}, h('div.qd-inv-name', {}, d.number ? h('span.qd-code', { dir: 'ltr' }, d.number) : 'مسودة بلا رقم'), d.description ? h('div.qd-muted.qd-inv-sub', {}, d.description) : null) },
        { key: 'doc_date', label: 'التاريخ', render: (d) => day(d.doc_date) },
        { key: 'branch_id', label: 'الفرع', render: (d) => branchName(d.branch_id) },
        { key: 'lines', label: 'السطور', render: (d) => String(d.lines) },
        { key: 'debit', label: 'مدين / دائن', render: (d) => h('span', { class: Number(d.debit) === Number(d.credit) ? '' : 'qd-text-warn' }, `${money(d.debit)} / ${money(d.credit)}`) },
        { key: 'status', label: 'الحالة', render: (d) => chip(DRAFT_STATUS, d.status) },
      ],
      fetchPage: (after) => list(`${base()}/journal-drafts?status=${filter === 'drafts' ? 'draft' : 'submitted'}`, { after }),
      emptyTitle: filter === 'drafts' ? 'لا مسودات' : 'لا قيود بانتظار الموافقة',
      emptyMessage: filter === 'drafts' ? 'ابدأ بـ«+ قيد يدوي».' : undefined,
    } : {
      columns: [
        { key: 'number', label: 'القيد', render: (e) => h('div', {}, h('div.qd-inv-name', {}, h('span.qd-code', { dir: 'ltr' }, e.number)), e.description ? h('div.qd-muted.qd-inv-sub', {}, e.description) : null) },
        { key: 'entry_date', label: 'التاريخ', render: (e) => day(e.entry_date) },
        { key: 'kind', label: 'النوع', render: (e) => h('span', {}, KIND[e.kind] || e.kind,
          e.reverses_number ? h('span.qd-muted', {}, ` يعكس ${e.reverses_number}`) : null,
          e.reversed_by_number ? h('span.qd-chip.qd-chip-danger', {}, `معكوس بـ${e.reversed_by_number}`) : null) },
        { key: 'branch_id', label: 'الفرع', render: (e) => branchName(e.branch_id) },
        { key: 'total', label: 'المبلغ', render: (e) => money(e.total) },
      ],
      fetchPage: (after) => list(`${base()}/journal-book${filter === 'all' ? '' : `?kind=${filter}`}`, { after }),
      emptyTitle: 'لا قيود هنا',
    });
    box.addEventListener('click', (ev) => {
      const tr = ev.target.closest('tbody tr');
      if (!tr) return;
      const row = table.getRows()[Array.from(tr.parentNode.children).indexOf(tr)];
      if (!row) return;
      if (drafts) openDraft(row.id); else openEntry(row.id);
    });
  }

  async function loadLookups() {
    const [accounts, rules, dims, centers] = await Promise.all([
      loadAll(`${base()}/accounts`), loadAll(`${base()}/dimension-rules`).catch(() => []),
      loadAll(`${base()}/dimensions`).catch(() => []), loadAll(`${base()}/cost-centers`).catch(() => [])]);
    lookups = { accounts, byId: new Map(accounts.map((a) => [a.id, a])), rules: new Map(rules.map((r) => [r.id, r.dimensions || []])),
      dims: new Map(dims.map((d) => [d.key, d])), centers: centers.filter((c) => c.status === 'active') };
  }
  const accLabel = (id) => { const a = lookups?.byId.get(id); return a ? `${a.code} ${a.name}` : '—'; };

  function backButton() {
    return h('button.qd-link-btn.qd-inv-back', { type: 'button', on: { click: async () => {
      if (doc?.dirty && !(await confirmDialog({ title: 'تغييرات غير محفوظة', message: 'ستُفقد التغييرات منذ آخر حفظ.', confirmLabel: 'خروج بلا حفظ', danger: true }))) return;
      showList();
    } } }, '‹ القيود');
  }

  // ——— مسودة القيد اليدوي ———
  async function openDraft(id) {
    mount(page, skeleton(5));
    badLine = 0; mount(msg, []);
    try {
      await loadLookups();
      if (id) {
        const d = await list(`${base()}/journal-drafts/${id}`);
        doc = { id: d.id, version: d.version, status: d.status, branch: d.branch_id, date: day(d.doc_date), description: d.description || '', reason: d.reason || '',
          number: d.number, entry: d.entry_id, approval: d.approval_status, dirty: false,
          lines: (d.lines || []).map((l) => ({ account: l.account || '', debit: l.debit || '', credit: l.credit || '', cost_center: l.cost_center || '', dimensions: { ...(l.dimensions || {}) }, memo: l.memo || '' })) };
        while (doc.lines.length < 2) doc.lines.push(emptyLine());
      } else {
        doc = { id: null, version: null, status: 'draft', branch: getState().branchId || (getState().branches || [])[0]?.id || '', date: today(), description: '', reason: '', number: null, dirty: false, lines: [emptyLine(), emptyLine()] };
      }
    } catch (err) {
      mount(page, [backButton(), errorBox(accountingError(err) || err.message)]);
      return;
    }
    paint();
  }

  const required = (l) => (l.account && lookups.rules.get(l.account)) || [];
  function lineState(l) {
    const d = amountText(l.debit); const c = amountText(l.credit);
    const acc = lookups.byId.get(l.account);
    const amountOk = (d && !String(l.credit).trim()) || (c && !String(l.debit).trim());
    const dimsOk = required(l).every((x) => l.dimensions[x.key]);
    return { d, c, ok: Boolean(acc && !manualBlock(acc) && amountOk && dimsOk) };
  }
  function totals() {
    let dr = 0; let cr = 0; let bad = 0;
    for (const l of doc.lines) { const s = lineState(l); dr += milli(s.d); cr += milli(s.c); if (!s.ok) bad += 1; }
    return { dr, cr, diff: dr - cr, bad };
  }
  const touch = () => { doc.dirty = true; refreshBar(); };

  // عناصر الشريط تُحدَّث في مكانها مع كل حرف (بلا إعادة رسم تُفقد المؤشر)
  const bar = { dr: h('b', { dir: 'ltr' }), cr: h('b', { dir: 'ltr' }), diff: h('b', { dir: 'ltr' }), state: h('div'), post: null, box: null };
  function refreshBar() {
    if (!doc || !bar.box) return;
    const t = totals();
    bar.dr.textContent = fromMilli(t.dr); bar.cr.textContent = fromMilli(t.cr); bar.diff.textContent = fromMilli(Math.abs(t.diff));
    const balanced = t.diff === 0 && t.dr > 0;
    bar.box.classList.toggle('qd-je-balanced', balanced);
    bar.box.classList.toggle('qd-je-unbalanced', !balanced);
    const reasonOk = doc.reason.trim().length >= 3;
    const why = !balanced ? (t.dr === 0 && t.cr === 0 ? 'أدخل المبالغ.' : `غير متوازن بفرق ${fromMilli(Math.abs(t.diff))}. تُحفظ مسودة، والترحيل ينتظر التوازن.`)
      : t.bad ? `${t.bad === 1 ? 'سطر واحد ينقصه' : `${t.bad} سطور ينقصها`} حساب صالح أو مبلغ في جانب واحد أو بُعد إلزامي.`
        : doc.lines.length < 2 ? 'القيد سطران على الأقل.' : !reasonOk ? 'اكتب سبب القيد (3 أحرف على الأقل).' : '';
    mount(bar.state, why ? h('span.qd-inv-warn', {}, why) : h('span.qd-inv-ok', {}, 'متوازن وجاهز للترحيل.'));
    if (bar.post) bar.post.disabled = busy || Boolean(why);
  }

  function paint() {
    const ro = doc.status !== 'draft' || !canPost;
    const field = (label, input) => h('label.qd-inv-field', {}, h('span', {}, label), input);
    const header = h('div.qd-inv-wbhdr', {},
      field('الفرع *', h('select', { disabled: ro, 'aria-label': 'الفرع', on: { change: (e) => { doc.branch = e.target.value; touch(); } } }, ...branchOptions(doc.branch))),
      field('التاريخ', h('input', { type: 'date', value: doc.date, disabled: ro, on: { input: (e) => { doc.date = e.target.value; touch(); } } })),
      field('رقم القيد', h('input', { value: doc.number || 'يُعطى عند الترحيل', disabled: true, dir: doc.number ? 'ltr' : undefined })),
      field('البيان', h('input', { value: doc.description, maxlength: 300, placeholder: 'وصف القيد', disabled: ro, on: { input: (e) => { doc.description = e.target.value; touch(); } } })),
      field('السبب *', h('input', { value: doc.reason, maxlength: 300, placeholder: 'لماذا هذا القيد؟ يظهر في التدقيق', disabled: ro, on: { input: (e) => { doc.reason = e.target.value; touch(); } } })));

    bar.post = ro ? null : h('button.qd-btn-primary', { type: 'button', 'data-post': '1', on: { click: post } }, 'ترحيل (F9)');
    const tools = ro ? [] : [
      doc.id ? h('button.qd-btn-secondary', { type: 'button', disabled: busy, on: { click: remove } }, 'حذف المسودة') : null,
      h('button.qd-btn-secondary', { type: 'button', disabled: busy, on: { click: () => save() } }, 'حفظ كمسودة'),
      bar.post,
    ];
    bar.box = h('div.qd-je-bar', { role: 'status', 'aria-live': 'polite' },
      h('div', {}, h('span.qd-muted', {}, 'مدين '), bar.dr), h('div', {}, h('span.qd-muted', {}, 'دائن '), bar.cr),
      h('div', {}, h('span.qd-muted', {}, 'الفرق '), bar.diff), bar.state);
    const info = doc.status === 'submitted' ? h('div.qd-inv-ok', {}, 'أُرسل القيد للموافقة. يُرحَّل ويأخذ رقمه عند اعتماده.')
      : doc.status === 'posted' ? h('div.qd-inv-ok', {}, 'مُرحَّل. لا يُعدَّل، ويُصحَّح بقيد عكسي.', doc.entry ? h('button.qd-link-btn', { type: 'button', on: { click: () => openEntry(doc.entry) } }, ' عرض القيد') : null)
        : doc.status === 'rejected' ? h('div.qd-inv-warn', {}, 'رُفض طلب الموافقة على هذا القيد.') : null;

    mount(page, [
      backButton(),
      h('section.qd-card.qd-inv-wb', {},
        h('div.qd-inv-wbtop', {},
          h('div.qd-inv-wbtitle', {}, h('b', {}, 'قيد يدوي'), chip(DRAFT_STATUS, doc.status), doc.number ? h('span.qd-code', { dir: 'ltr' }, doc.number) : null),
          h('div.qd-inv-wbtools', {}, ...tools)),
        header, info, linesView(ro), msg, bar.box),
    ]);
    refreshBar();
  }

  function linesView(ro) {
    const rows = doc.lines.map((l, i) => {
      const acc = lookups.byId.get(l.account);
      const amount = (side, other) => h('input.qd-inv-num', { inputmode: 'decimal', dir: 'ltr', value: l[side], disabled: ro, 'aria-label': `${side === 'debit' ? 'مدين' : 'دائن'} السطر ${i + 1}`,
        on: { input: (e) => {
          l[side] = e.target.value;
          if (e.target.value.trim() && l[other]) { l[other] = ''; e.target.closest('tr').querySelector(`[data-side="${other}"]`).value = ''; }
          e.target.classList.toggle('qd-invalid', Boolean(e.target.value.trim()) && !amountText(e.target.value));
          touch();
        } }, 'data-side': side });
      const accSelect = h('select.qd-je-acc', { disabled: ro, 'aria-label': `حساب السطر ${i + 1}`, on: { change: (e) => { l.account = e.target.value; l.dimensions = {}; touch(); paint(); } } },
        ...accountOptions(lookups.accounts, l.account));
      const center = h('select.qd-inv-mini', { disabled: ro, 'aria-label': `مركز تكلفة السطر ${i + 1}`, on: { change: (e) => { l.cost_center = e.target.value; touch(); } } },
        h('option', { value: '' }, '—'), ...lookups.centers.map((c) => h('option', { value: c.id, selected: c.id === l.cost_center }, `${c.code} ${c.name}`)));
      const dims = required(l).map((x) => {
        const values = (lookups.dims.get(x.key)?.values || []).filter((v) => v.status === 'active' || v.code === l.dimensions[x.key]);
        return h('label.qd-je-dim', {}, h('span', {}, `${x.name} *`), h('select.qd-inv-mini', { disabled: ro, 'aria-label': `${x.name} السطر ${i + 1}`,
          on: { change: (e) => { if (e.target.value) l.dimensions[x.key] = e.target.value; else delete l.dimensions[x.key]; touch(); } } },
        h('option', { value: '' }, 'اختر'), ...values.map((v) => h('option', { value: v.code, selected: v.code === l.dimensions[x.key] }, v.name))));
      });
      const why = acc && manualBlock(acc);
      return h(`tr${badLine === i + 1 ? '.qd-je-badline' : ''}`, {},
        h('td.qd-muted', {}, String(i + 1)),
        h('td', {}, accSelect, why ? h('div.qd-inv-warn.qd-inv-sub', {}, `حساب ${why}: لا يُقيَّد عليه يدوياً.`) : null, dims.length ? h('div.qd-je-dims', {}, ...dims) : null),
        h('td', {}, amount('debit', 'credit')),
        h('td', {}, amount('credit', 'debit')),
        h('td', {}, center),
        h('td', {}, h('input', { value: l.memo, maxlength: 200, disabled: ro, 'aria-label': `ملاحظة السطر ${i + 1}`, on: { input: (e) => { l.memo = e.target.value; touch(); } } })),
        h('td', {}, ro || doc.lines.length <= 2 ? null : h('button.qd-link-btn', { type: 'button', 'aria-label': `حذف السطر ${i + 1}`, on: { click: () => { doc.lines.splice(i, 1); touch(); paint(); } } }, '✕')));
    });
    return h('div', {},
      h('div.qd-table-wrap', {}, h('table.qd-table.qd-inv-lines.qd-je-lines', {},
        h('thead', {}, h('tr', {}, ...['م', 'الحساب', 'مدين', 'دائن', 'مركز التكلفة', 'ملاحظة', ''].map((t) => h('th', {}, t)))),
        h('tbody', {}, ...rows))),
      ro ? null : h('button.qd-link-btn', { type: 'button', on: { click: () => { doc.lines.push(emptyLine()); touch(); paint(); } } }, '+ سطر'));
  }

  function payload() {
    const lines = doc.lines.map((l) => {
      const d = amountText(l.debit); const c = amountText(l.credit);
      const dims = Object.fromEntries(Object.entries(l.dimensions).filter(([, v]) => v));
      return { ...(l.account ? { account: l.account } : {}), ...(d ? { debit: d } : {}), ...(c ? { credit: c } : {}),
        ...(l.cost_center ? { cost_center: l.cost_center } : {}), ...(Object.keys(dims).length ? { dimensions: dims } : {}), ...(l.memo.trim() ? { memo: l.memo.trim() } : {}) };
    });
    return { ...(doc.id ? { draft: doc.id, version: doc.version } : {}), branch: doc.branch, date: doc.date,
      ...(doc.description.trim() ? { description: doc.description.trim() } : {}), ...(doc.reason.trim() ? { reason: doc.reason.trim() } : {}), lines };
  }

  function showError(e) {
    badLine = Number(e.details?.line) || 0;
    paint();
    mount(msg, errorBox(accountingError(e) || e.message));
  }

  async function run(type, body, { mfa = false } = {}) {
    busy = true; mount(msg, []); refreshBar();
    const go = () => command(`${base()}/commands/${type}`, body, { intent: `${type}:${doc.id || 'new'}:${doc.version || 0}` });
    const r = mfa ? await withSecondFactor(go) : await go();
    busy = false;
    if (r.ok) { badLine = 0; return r.result?.result || r.result; }
    if (r.cancelled) { refreshBar(); return null; }
    if (r.unknown) mount(msg, unknownOutcomeNotice(r.retry, { onSuccess: () => { toast('تمّت العملية.'); doc.id ? openDraft(doc.id) : showList(); }, onError: (e) => mount(msg, errorBox(accountingError(e) || e.message)) }));
    else showError(r.error);
    refreshBar();
    return null;
  }

  async function save({ quiet = false } = {}) {
    if (!doc.branch) { mount(msg, errorBox('اختر الفرع.')); return false; }
    const res = await run('journal.save_draft', payload());
    if (!res) return false;
    doc.id = res.id; doc.version = res.version ?? (doc.version || 0) + 1; doc.dirty = false;
    if (!quiet) toast('حُفظت المسودة. تجدها تحت «المسودات».', { kind: 'success' });
    paint();
    return true;
  }

  async function post() {
    if (busy) return;
    const t = totals();
    const ok = await confirmDialog({ title: 'ترحيل القيد',
      message: `${doc.lines.length} سطور بمجموع ${fromMilli(t.dr)} في ${branchName(doc.branch)} بتاريخ ${doc.date}. يأخذ القيد رقمه بالتسلسل عند الترحيل، ولا يُعدَّل بعده بل يُعكس. قد يُطلب منك رمز التحقق.`,
      confirmLabel: 'ترحيل' });
    if (!ok) return;
    if ((doc.dirty || !doc.id) && !(await save({ quiet: true }))) return;
    const res = await run('journal.post_draft', { draft: doc.id, version: doc.version, reason: doc.reason.trim() }, { mfa: true });
    if (!res) return;
    const d = await list(`${base()}/journal-drafts/${doc.id}`).catch(() => null);
    if (d?.status === 'submitted') toast('أُرسل القيد للموافقة. يُرحَّل ويأخذ رقمه عند اعتماده.', { kind: 'success' });
    else toast(d?.number ? `رُحّل القيد ${d.number}.` : 'رُحّل القيد.', { kind: 'success' });
    openDraft(doc.id);
  }

  async function remove() {
    if (!(await confirmDialog({ title: 'حذف المسودة', message: 'تُحذف المسودة نهائياً. لا أثر لها في الدفاتر.', confirmLabel: 'حذف', danger: true }))) return;
    const res = await run('journal.delete_draft', { draft: doc.id, version: doc.version });
    if (res) { toast('حُذفت المسودة.'); showList(); }
  }

  // ——— عرض قيد مُرحَّل، وعكسه ———
  async function openEntry(id) {
    mount(page, skeleton(5));
    doc = null;
    let e; let row;
    try {
      if (!lookups) await loadLookups();
      e = await list(`${base()}/journal/${id}`);
      row = (await list(`${base()}/journal-book?from=${day(e.entry_date)}&to=${day(e.entry_date)}`).catch(() => ({ items: [] }))).items?.find((x) => x.id === id);
    } catch (err) {
      mount(page, [backButton(), errorBox(accountingError(err) || err.message)]);
      return;
    }
    const canReverse = canPost && e.kind === 'manual' && !row?.reversed_by;
    const note = h('div');
    const lines = e.lines || [];
    const dr = lines.reduce((a, l) => a + (Number(l.amount) > 0 ? Number(l.amount) : 0), 0);
    mount(page, [
      backButton(),
      h('section.qd-card.qd-inv-wb', {},
        h('div.qd-inv-wbtop', {},
          h('div.qd-inv-wbtitle', {}, h('b', {}, `قيد ${KIND[e.kind] || e.kind}`), h('span.qd-code', { dir: 'ltr' }, e.number),
            row?.reversed_by_number ? h('span.qd-chip.qd-chip-danger', {}, `معكوس بـ${row.reversed_by_number}`) : null,
            row?.reverses_number ? h('span.qd-chip', {}, `يعكس ${row.reverses_number}`) : null),
          h('div.qd-inv-wbtools', {}, canReverse ? h('button.qd-btn-secondary', { type: 'button', on: { click: () => reverse(e, note) } }, 'عكس القيد') : null)),
        h('div.qd-inv-wbhdr', {},
          ...[['الفرع', branchName(e.branch_id)], ['التاريخ', day(e.entry_date)], ['البيان', e.description || '—'], ['السبب', e.reason || '—']]
            .map(([k, v]) => h('div.qd-inv-field', {}, h('span', {}, k), h('b', {}, v)))),
        h('div.qd-table-wrap', {}, h('table.qd-table.qd-inv-lines', {},
          h('thead', {}, h('tr', {}, ...['م', 'الحساب', 'مدين', 'دائن', 'ملاحظة'].map((t) => h('th', {}, t)))),
          h('tbody', {}, ...lines.map((l) => h('tr', {}, h('td.qd-muted', {}, String(l.line_no)), h('td', {}, accLabel(l.account_id)),
            h('td', {}, Number(l.amount) > 0 ? money(l.amount) : '—'), h('td', {}, Number(l.amount) < 0 ? money(-Number(l.amount)) : '—'), h('td', {}, l.memo || '')))))),
        note,
        h('div.qd-inv-wbfoot', {}, h('div', {}, h('span.qd-muted', {}, 'السطور '), h('b', {}, String(lines.length))),
          e.kind === 'manual' ? null : h('div.qd-muted', {}, 'القيود التلقائية تُصحَّح من مستندها، لا من هنا.'),
          h('div.qd-inv-total', {}, h('span', {}, 'المجموع'), h('b', {}, money(dr))))),
    ]);
  }

  async function reverse(e, note) {
    const reason = await reasonDialog({ title: `عكس القيد ${e.number}`, message: 'يُنشأ قيد عكسي بتاريخ اليوم يلغي أثر هذا القيد، ويبقى الأصل ظاهراً. قد يُطلب منك رمز التحقق.', confirmLabel: 'عكس', danger: true });
    if (!reason) return;
    const go = () => command(`${base()}/commands/journal.reverse`, { entry: e.id, reason }, { intent: `journal.reverse:${e.id}` });
    const r = await withSecondFactor(go);
    if (r.ok) { toast('عُكس القيد، أو أُرسل للموافقة إن كانت سياسة الشركة تطلبها.', { kind: 'success' }); openEntry(e.id); return; }
    if (r.cancelled) return;
    if (r.unknown) mount(note, unknownOutcomeNotice(r.retry, { onSuccess: () => openEntry(e.id), onError: (x) => mount(note, errorBox(accountingError(x) || x.message)) }));
    else mount(note, errorBox(accountingError(r.error) || r.error.message));
  }

  const onKey = (ev) => {
    if (!container.contains(page)) { document.removeEventListener('keydown', onKey); return; }
    if (ev.key === 'F9' && doc) { ev.preventDefault(); page.querySelector('[data-post]:not([disabled])')?.click(); }
  };
  document.addEventListener('keydown', onKey);
  const entryParam = new URLSearchParams((location.hash.split('?')[1] || '')).get('entry');
  if (entryParam && canRead) openEntry(entryParam);
  else showList();
});
