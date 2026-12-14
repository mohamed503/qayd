// المحاسبة ← المصروفات (R6-3 الجزء ب): قائمة بالبحث والتاريخين والحالة (بما فيها المسودات)،
// ومسودة مصروف بلا رقم: نوع المصروف من حسابات المصروفات في الدليل، ومركز التكلفة، ونقداً من خزينة أو آجلاً على مورد.
// الترحيل بأمر R5 نفسه (وقد يمر بالموافقة)، والرقم عنده. المصروف المرحّل يُعكس بسبب ورمز التحقق، ولا يُعدَّل.
import { h, mount } from '../dom.js';
import { list } from '../api.js';
import { hasAny, getState } from '../state.js';
import { registerPage } from '../router.js';
import { renderTable } from '../components/table.js';
import { confirmDialog } from '../components/dialog.js';
import { toast } from '../components/toast.js';
import { errorBox } from '../components/form.js';
import { reasonDialog } from '../components/doc-lines.js';
import { accountingError } from '../labels.js';
import { money } from '../format.js';
import { today, amountText, amountNumber, milli, fromMilli, branchName, branchOptions, filterChips } from './accounting-common.js';
import { chip, loadTreasuries, loadParties, treasuryOptions, partyOptions, searchBar, query, runCommand, field, info, backTo, readOne, base, day, loadAll } from './finance-common.js';

const STATUS = { draft: ['مسودة', 'qd-chip-warn'], submitted: ['بانتظار الموافقة', 'qd-chip-info'], pending_approval: ['بانتظار الموافقة', 'qd-chip-info'], posted: ['مُرحَّل', 'qd-chip-success'], reversed: ['معكوس', 'qd-chip-danger'] };
const SETTLE = { cash: 'نقداً من خزينة', credit: 'آجلاً على مورد' };

registerPage('expenses', (container) => {
  const page = h('div.qd-page');
  const filters = { q: '', from: '', to: '' };
  let status = '';
  let doc = null;
  let lk = null;
  let busy = false;
  const msg = h('div');
  mount(container, page);

  function showList() {
    doc = null;
    const box = h('div');
    const reload = () => table.reload();
    mount(page, [
      h('div.qd-inv-head', {}, h('h1', {}, 'المصروفات'),
        hasAny(['expenses.create']) ? h('button.qd-btn-secondary', { type: 'button', on: { click: () => openDraft(null) } }, '+ مصروف') : null),
      searchBar(filters, reload, 'بحث برقم المستند أو المورد أو البيان'),
      filterChips([['', 'الكل'], ['draft', 'المسودات'], ['pending_approval', 'بانتظار الموافقة'], ['posted', 'المرحّلة'], ['reversed', 'المعكوسة']], status, (k) => { status = k; showList(); }),
      box,
    ]);
    const table = renderTable(box, {
      columns: [
        { key: 'number', label: 'المصروف', render: (e) => h('div', {}, h('div.qd-inv-name', {}, e.number ? h('span.qd-code', { dir: 'ltr' }, e.number) : 'مسودة بلا رقم'),
          h('div.qd-muted.qd-inv-sub', {}, e.account_name || '')) },
        { key: 'doc_date', label: 'التاريخ', render: (e) => day(e.doc_date) },
        { key: 'description', label: 'البيان', render: (e) => h('div', {}, e.description || '', e.party_name ? h('div.qd-muted.qd-inv-sub', {}, e.party_name) : null) },
        { key: 'total', label: 'الإجمالي', render: (e) => money(e.total ?? e.net) },
        { key: 'settlement', label: 'السداد', render: (e) => SETTLE[e.settlement] || '' },
        { key: 'status', label: 'الحالة', render: (e) => chip(STATUS, e.status) },
      ],
      fetchPage: (after) => list(query('/expenses', filters, { status }), { after }),
      emptyTitle: 'لا مصروفات هنا',
    });
    box.addEventListener('click', (ev) => {
      const tr = ev.target.closest('tbody tr');
      if (!tr) return;
      const row = table.getRows()[Array.from(tr.parentNode.children).indexOf(tr)];
      if (!row) return;
      if (row.source === 'draft') openDraft(row.id); else openExpense(row);
    });
  }

  async function openDraft(id) {
    mount(page, h('div.qd-loading', {}, 'تحميل...'));
    mount(msg, []);
    try {
      const [d, treasuries, parties, accounts, centers] = await Promise.all([id ? readOne(`/finance-drafts/${id}`) : null, loadTreasuries(), loadParties('supplier'),
        loadAll(`${base()}/accounts`).catch(() => []), loadAll(`${base()}/cost-centers`).catch(() => [])]);
      lk = { treasuries, parties, centers: centers.filter((c) => c.status === 'active'),
        accounts: accounts.filter((a) => a.type === 'expense' && a.is_posting && a.status === 'active' && !a.control_kind)
          .sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true })) };
      const b = d?.body || {};
      doc = { id: d?.id || null, version: d?.version || null, status: d?.status || 'draft',
        branch: d?.branch_id || getState().branchId || (getState().branches || [])[0]?.id || '', date: d ? day(d.doc_date) : today(),
        account: b.account || '', cost_center: b.cost_center || '', net: b.net ?? '', tax: b.tax ?? '', settlement: b.settlement || 'cash',
        treasury: b.treasury || '', party: b.party || '', description: b.description || '', dirty: false };
    } catch (err) {
      mount(page, [backTo('المصروفات', showList), errorBox(accountingError(err) || err.message)]);
      return;
    }
    paint();
  }

  const ro = () => doc.status !== 'draft' || !hasAny(['expenses.create']);
  const touch = () => { doc.dirty = true; refresh(); };
  function problem() {
    if (!doc.branch) return 'اختر الفرع.';
    if (!doc.account) return 'اختر نوع المصروف.';
    if (!amountText(doc.net)) return 'اكتب المبلغ.';
    if (String(doc.tax).trim() && !amountText(doc.tax)) return 'الضريبة رقم غير صالح.';
    if (doc.settlement === 'cash' && !doc.treasury) return 'اختر الخزينة.';
    if (doc.settlement === 'credit' && !doc.party) return 'اختر المورد.';
    if (!doc.description.trim()) return 'اكتب البيان.';
    return '';
  }
  const bar = { total: h('b', { dir: 'ltr' }), state: h('div'), post: null, box: null };
  function refresh() {
    if (!doc || !bar.box) return;
    bar.total.textContent = fromMilli(milli(amountText(doc.net) || '0') + milli(amountText(doc.tax) || '0'));
    const why = problem();
    bar.box.classList.toggle('qd-je-balanced', !why); bar.box.classList.toggle('qd-je-unbalanced', Boolean(why));
    mount(bar.state, why ? h('span.qd-inv-warn', {}, why) : h('span.qd-inv-ok', {}, 'جاهز للترحيل.'));
    if (bar.post) bar.post.disabled = busy || Boolean(why);
  }

  function paint() {
    const r = ro();
    const sel = (aria, key, opts, after) => h('select', { disabled: r, 'aria-label': aria, on: { change: (e) => { doc[key] = e.target.value; touch(); if (after) paint(); } } }, ...opts);
    const inp = (aria, key, attrs = {}) => h('input', { value: doc[key], disabled: r, 'aria-label': aria, ...attrs, on: { input: (e) => { doc[key] = e.target.value; touch(); } } });
    bar.post = r ? null : h('button.qd-btn-primary', { type: 'button', 'data-post': '1', on: { click: post } }, 'ترحيل (F9)');
    bar.box = h('div.qd-je-bar', { role: 'status', 'aria-live': 'polite' }, h('div', {}, h('span.qd-muted', {}, 'الإجمالي '), bar.total), bar.state);
    mount(page, [
      backTo('المصروفات', async () => {
        if (doc?.dirty && !(await confirmDialog({ title: 'تغييرات غير محفوظة', message: 'ستُفقد التغييرات منذ آخر حفظ.', confirmLabel: 'خروج بلا حفظ', danger: true }))) return;
        showList();
      }),
      h('section.qd-card.qd-inv-wb', {},
        h('div.qd-inv-wbtop', {}, h('div.qd-inv-wbtitle', {}, h('b', {}, 'مصروف'), chip(STATUS, doc.status)),
          h('div.qd-inv-wbtools', {}, ...(r ? [] : [
            doc.id ? h('button.qd-btn-secondary', { type: 'button', on: { click: remove } }, 'حذف المسودة') : null,
            h('button.qd-btn-secondary', { type: 'button', on: { click: () => save() } }, 'حفظ كمسودة'), bar.post]))),
        h('div.qd-inv-wbhdr', {},
          field('الفرع *', sel('الفرع', 'branch', branchOptions(doc.branch), true)),
          field('التاريخ', inp('التاريخ', 'date', { type: 'date' })),
          field('رقم المصروف', h('input', { value: 'يُعطى عند الترحيل', disabled: true })),
          field('نوع المصروف *', sel('نوع المصروف', 'account', [h('option', { value: '' }, 'اختر حساب المصروف'),
            ...lk.accounts.map((a) => h('option', { value: a.id, selected: a.id === doc.account }, `${a.code} ${a.name}`))])),
          field('مركز التكلفة', sel('مركز التكلفة', 'cost_center', [h('option', { value: '' }, '—'),
            ...lk.centers.map((c) => h('option', { value: c.id, selected: c.id === doc.cost_center }, `${c.code} ${c.name}`))])),
          field('المبلغ قبل الضريبة *', inp('المبلغ', 'net', { inputmode: 'decimal', dir: 'ltr' })),
          field('الضريبة', inp('الضريبة', 'tax', { inputmode: 'decimal', dir: 'ltr' })),
          field('السداد', sel('السداد', 'settlement', Object.entries(SETTLE).map(([k, v]) => h('option', { value: k, selected: k === doc.settlement }, v)), true)),
          doc.settlement === 'cash'
            ? field('الخزينة *', sel('الخزينة', 'treasury', treasuryOptions(lk.treasuries, doc.treasury, { branch: doc.branch, currency: 'LYD' })))
            : field('المورد *', sel('المورد', 'party', partyOptions(lk.parties, doc.party, 'اختر المورد'))),
          field('البيان *', inp('البيان', 'description', { maxlength: 300 }))),
        doc.status === 'submitted' ? h('div.qd-inv-ok', {}, 'أُرسل المصروف للموافقة. يُرحَّل ويأخذ رقمه عند اعتماده.') : null,
        msg, bar.box),
    ]);
    refresh();
  }

  function body() {
    return Object.fromEntries(Object.entries({ account: doc.account, cost_center: doc.cost_center, net: amountNumber(doc.net), tax: amountNumber(doc.tax),
      settlement: doc.settlement, treasury: doc.settlement === 'cash' ? doc.treasury : '', party: doc.settlement === 'credit' ? doc.party : '',
      description: doc.description.trim() }).filter(([, v]) => v));
  }
  async function run(type, payload, opts = {}) {
    busy = true; refresh();
    const res = await runCommand(type, payload, { msg, intent: `${type}:${doc.id || 'new'}:${doc.version || 0}`, onRetried: showList, ...opts });
    busy = false; refresh();
    return res;
  }
  async function save({ quiet = false } = {}) {
    if (!doc.branch) { mount(msg, errorBox('اختر الفرع.')); return false; }
    const res = await run('finance.save_draft', { ...(doc.id ? { draft: doc.id, version: doc.version } : {}), kind: 'expense', branch: doc.branch, date: doc.date, body: body() });
    if (!res) return false;
    doc.id = res.id; doc.version = res.version; doc.dirty = false;
    if (!quiet) toast('حُفظت المسودة. تجدها تحت «المسودات».', { kind: 'success' });
    paint();
    return true;
  }
  async function post() {
    if (busy || problem()) return;
    const ok = await confirmDialog({ title: 'ترحيل المصروف',
      message: `مصروف بإجمالي ${bar.total.textContent} دينار في ${branchName(doc.branch)} بتاريخ ${doc.date}. يأخذ رقمه بالتسلسل، ولا يُعدَّل بعده بل يُعكس.`, confirmLabel: 'ترحيل' });
    if (!ok) return;
    if ((doc.dirty || !doc.id) && !(await save({ quiet: true }))) return;
    if (!(await run('finance.post_draft', { draft: doc.id, version: doc.version }))) return;
    const d = await readOne(`/finance-drafts/${doc.id}`).catch(() => null);
    if (d?.status === 'submitted') { toast('أُرسل المصروف للموافقة.', { kind: 'success' }); openDraft(doc.id); return; }
    toast('رُحّل المصروف.', { kind: 'success' });
    showList();
  }
  async function remove() {
    if (!(await confirmDialog({ title: 'حذف المسودة', message: 'تُحذف المسودة نهائياً. لا أثر لها في الدفاتر.', confirmLabel: 'حذف', danger: true }))) return;
    if (await run('finance.delete_draft', { draft: doc.id, version: doc.version })) { toast('حُذفت المسودة.'); showList(); }
  }

  function openExpense(e) {
    const note = h('div');
    const canReverse = e.status === 'posted' && hasAny(['expenses.create']);
    mount(page, [
      backTo('المصروفات', showList),
      h('section.qd-card.qd-inv-wb', {},
        h('div.qd-inv-wbtop', {}, h('div.qd-inv-wbtitle', {}, h('b', {}, 'مصروف'), e.number ? h('span.qd-code', { dir: 'ltr' }, e.number) : null, chip(STATUS, e.status)),
          h('div.qd-inv-wbtools', {}, canReverse ? h('button.qd-btn-secondary', { type: 'button', on: { click: () => reverse(e, note) } }, 'عكس المصروف') : null)),
        h('div.qd-inv-wbhdr', {}, info('الفرع', branchName(e.branch_id)), info('التاريخ', day(e.doc_date)), info('نوع المصروف', e.account_name || '—'),
          info('المبلغ', money(e.net)), info('الضريبة', money(e.tax || 0)), info('الإجمالي', money(e.total ?? e.net)), info('السداد', SETTLE[e.settlement]),
          e.settlement === 'credit' ? info('المورد', e.party_name || '—') : null, info('البيان', e.description)),
        e.reversal_reason ? h('p.qd-muted.qd-inv-note', {}, `سبب العكس: ${e.reversal_reason}`) : null,
        note),
    ]);
  }
  async function reverse(e, note) {
    const reason = await reasonDialog({ title: `عكس المصروف ${e.number || ''}`, message: 'يُعكس قيد المصروف بقيد مقابل. يُطلب رمز التحقق.', confirmLabel: 'عكس', danger: true });
    if (!reason) return;
    const r = await runCommand('expenses.reverse', { expense: e.id, reason }, { msg: note, mfa: true, intent: `expenses.reverse:${e.id}`, onRetried: showList });
    if (r) { toast('عُكس المصروف.', { kind: 'success' }); showList(); }
  }

  const onKey = (ev) => {
    if (!container.contains(page)) { document.removeEventListener('keydown', onKey); return; }
    if (ev.key === 'F9' && doc) { ev.preventDefault(); page.querySelector('[data-post]:not([disabled])')?.click(); }
  };
  document.addEventListener('keydown', onKey);
  showList();
});
