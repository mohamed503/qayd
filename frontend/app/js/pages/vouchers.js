// المحاسبة ← سندات القبض والصرف (R6-3 الجزء ب، حسب النموذج المعتمد).
// القائمة: بحث برقم السند أو الطرف أو المرجع، وتاريخان، وشرائح النوع بما فيها المسودات. وتبويب «دفعات غير مخصصة».
// السند مسودة بلا رقم (finance_drafts): رأس (الفرع، التاريخ، الطرف أو الحساب)، وطرق الدفع بخزائن عملة واحدة
// (مع المرجع البنكي وتاريخ القيمة)، وتخصيص على الفواتير المفتوحة، وسطر تسوية اختياري (عمولة، خصم، تقريب)، وشريط حي.
// الترحيل يمر بأمر R5 نفسه وفحوصه وموافقاته، والرقم عنده. الصرف بنوعيه برمز التحقق، وكذلك عكس السند المرحّل.
import { h, mount } from '../dom.js';
import { list } from '../api.js';
import { hasAny, getState } from '../state.js';
import { registerPage } from '../router.js';
import { renderTable } from '../components/table.js';
import { confirmDialog, openDialog } from '../components/dialog.js';
import { toast } from '../components/toast.js';
import { errorBox } from '../components/form.js';
import { reasonDialog } from '../components/doc-lines.js';
import { accountingError } from '../labels.js';
import { money } from '../format.js';
import { today, amountText, amountNumber, milli, fromMilli, accountOptions, branchName, branchOptions, filterChips } from './accounting-common.js';
import { CHANNEL, chip, amountIn, loadTreasuries, loadParties, treasuryOptions, partyOptions, searchBar, query, runCommand, field, info,
  backTo, readOne, base, day, loadAll } from './finance-common.js';

const KIND = {
  receipt: 'سند قبض', disbursement: 'سند صرف', account_receipt: 'قبض على حساب', account_disbursement: 'صرف على حساب', advance_repayment: 'سداد سلفة',
};
const STATUS = { draft: ['مسودة', 'qd-chip-warn'], submitted: ['بانتظار الموافقة', 'qd-chip-info'], posted: ['مُرحَّل', 'qd-chip-success'], reversed: ['معكوس', 'qd-chip-danger'] };
const ADJ = { fee: 'عمولة بطاقة أو مصرف', discount: 'خصم تسوية', rounding: 'تقريب' };
const PERM = { receipt: 'payments.collect', disbursement: 'payments.disburse', account_receipt: 'payments.collect', account_disbursement: 'payments.disburse' };
const isAccount = (k) => k.startsWith('account_');
const isOut = (k) => k === 'disbursement' || k === 'account_disbursement';
const emptySplit = () => ({ treasury: '', amount: '', channel: 'cash', reference: '', value_date: '' });

registerPage('vouchers', (container) => {
  const page = h('div.qd-page');
  const filters = { q: '', from: '', to: '' };
  let kind = '';
  let tab = 'list';
  let doc = null;
  let lk = null; // { treasuries, parties, accounts, centers, items } تُجلب عند كل فتح
  let busy = false;
  const msg = h('div');
  mount(container, page);

  // ——— القائمة ———
  function showList() {
    doc = null;
    const newBtn = (k, label) => (hasAny([PERM[k]]) ? h('button.qd-btn-secondary', { type: 'button', on: { click: () => openDraft(null, k) } }, label) : null);
    const box = h('div');
    const head = h('div.qd-inv-head', {}, h('h1', {}, 'سندات القبض والصرف'),
      newBtn('receipt', '+ سند قبض'), newBtn('disbursement', '+ سند صرف'), newBtn('account_receipt', '+ قبض على حساب'), newBtn('account_disbursement', '+ صرف على حساب'));
    const tabs = filterChips([['list', 'السندات'], ['unallocated', 'دفعات غير مخصصة']], tab, (k) => { tab = k; showList(); });
    if (tab === 'unallocated') { mount(page, [head, tabs, box]); unallocated(box); return; }
    const reload = () => { table.reload(); };
    mount(page, [head, tabs, searchBar(filters, reload),
      filterChips([['', 'الكل'], ['draft', 'المسودات'], ['receipt', 'القبض'], ['disbursement', 'الصرف'], ['account_receipt', 'قبض على حساب'],
        ['account_disbursement', 'صرف على حساب'], ['advance_repayment', 'سداد السلف']], kind, (k) => { kind = k; showList(); }), box,
      h('p.qd-muted.qd-inv-note', {}, 'المسودة لا تأخذ رقماً؛ الرقم يُعطى عند الترحيل فلا فجوات في الترقيم.')]);
    const table = renderTable(box, {
      columns: [
        { key: 'number', label: 'السند', render: (v) => h('div', {}, h('div.qd-inv-name', {}, v.number ? h('span.qd-code', { dir: 'ltr' }, v.number) : 'مسودة بلا رقم'),
          h('div.qd-muted.qd-inv-sub', {}, KIND[v.kind] || v.kind)) },
        { key: 'doc_date', label: 'التاريخ', render: (v) => day(v.doc_date) },
        { key: 'party', label: 'الطرف أو الحساب', render: (v) => v.party_name || v.account_name || '—' },
        { key: 'amount', label: 'المبلغ', render: (v) => amountIn(v.amount, v.currency) },
        { key: 'reference', label: 'المرجع', render: (v) => v.reference || '' },
        { key: 'status', label: 'الحالة', render: (v) => chip(STATUS, v.status) },
      ],
      fetchPage: (after) => list(query('/vouchers', filters, { kind }), { after }),
      emptyTitle: 'لا سندات هنا',
      emptyMessage: filters.q ? 'جرّب كلمة أخرى أو وسّع التاريخين.' : undefined,
    });
    box.addEventListener('click', (ev) => {
      const tr = ev.target.closest('tbody tr');
      if (!tr) return;
      const row = table.getRows()[Array.from(tr.parentNode.children).indexOf(tr)];
      if (!row) return;
      if (row.source === 'draft') openDraft(row.id); else openVoucher(row);
    });
  }

  // ——— الدفعات غير المخصصة: رصيد دائن (دفعة مقدمة) وبنود مفتوحة مقابلة ———
  function unallocated(box) {
    const t = renderTable(box, {
      columns: [
        { key: 'name', label: 'الطرف', render: (p) => p.name },
        { key: 'accounts', label: 'الدفعات المعلقة والفواتير المفتوحة', render: (p) => h('div', {}, ...(p.accounts || []).map((a) => h('div.qd-inv-sub', {},
          `دائن معلق ${money(a.credit_open)} · مدين مفتوح ${money(a.debit_open)}`))) },
        { key: 'go', label: '', render: (p) => (hasAny(['payments.collect', 'payments.disburse']) ? h('button.qd-btn-secondary', { type: 'button', on: { click: () => allocateDialog(p, () => t.reload()) } }, 'تخصيص') : '') },
      ],
      fetchPage: (after) => list(`${base()}/unallocated-parties`, { after }),
      emptyTitle: 'لا دفعات معلقة', emptyMessage: 'كل الدفعات المقدمة مخصصة على فواتير.',
    });
  }

  async function allocateDialog(p, done) {
    let items = [];
    try { items = await loadAll(`${base()}/open-items?party=${p.id}`); } catch (e) { toast(accountingError(e) || e.message, { kind: 'error' }); return; }
    const credits = items.filter((i) => i.side === 'credit' && Number(i.open) > 0);
    const debits = items.filter((i) => i.side === 'debit' && Number(i.open) > 0);
    const pick = { credit: credits[0]?.id || '', debit: debits[0]?.id || '', amount: '' };
    const label = (i) => `${day(i.due_date) || ''} — مفتوح ${money(i.open)}${i.currency ? ` ${i.currency}` : ''}`;
    await openDialog((panel, close) => {
      const note = h('div');
      const ok = h('button.qd-btn-primary', { type: 'button', disabled: true, on: { click: async () => {
        ok.disabled = true;
        const r = await runCommand('payments.allocate', { debit_item: pick.debit, credit_item: pick.credit, amount: amountNumber(pick.amount) }, { msg: note, intent: `alloc:${pick.debit}:${pick.credit}` });
        if (r) { toast('خُصّصت الدفعة.', { kind: 'success' }); close(true); done(); } else ok.disabled = false;
      } } }, 'تخصيص');
      const check = () => { ok.disabled = !(pick.credit && pick.debit && amountText(pick.amount)); };
      const sel = (key, list, aria) => h('select', { 'aria-label': aria, on: { change: (e) => { pick[key] = e.target.value; check(); } } },
        ...list.map((i) => h('option', { value: i.id, selected: i.id === pick[key] }, label(i))));
      mount(panel, [h('h2', {}, `تخصيص دفعات ${p.name}`),
        h('p.qd-muted', {}, 'اختر الدفعة المقدمة (الدائنة) والفاتورة المفتوحة (المدينة) والمبلغ.'),
        field('الدفعة المعلقة', sel('credit', credits, 'الدفعة المعلقة')), field('الفاتورة المفتوحة', sel('debit', debits, 'الفاتورة المفتوحة')),
        field('المبلغ', h('input', { inputmode: 'decimal', dir: 'ltr', 'aria-label': 'مبلغ التخصيص', on: { input: (e) => { pick.amount = e.target.value; check(); } } })),
        note, h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(false) } }, 'إلغاء'), ok)]);
    });
  }

  // ——— مسودة السند ———
  async function loadLookups(k) {
    const [treasuries, parties, accounts, centers] = await Promise.all([loadTreasuries(), isAccount(k) ? [] : loadParties(),
      isAccount(k) ? loadAll(`${base()}/accounts`) : [], isAccount(k) ? loadAll(`${base()}/cost-centers`).catch(() => []) : []]);
    lk = { treasuries, byT: new Map(treasuries.map((t) => [t.id, t])), parties, accounts, centers: centers.filter((c) => c.status === 'active'), items: [] };
  }
  async function loadItems() {
    lk.items = [];
    lk.partyNetMilli = null;
    if (!doc.party || isAccount(doc.kind)) return;
    const allOpen = await loadAll(`${base()}/open-items?party=${doc.party}`).catch(() => []);
    const debitOpen = allOpen.filter((i) => i.side === 'debit' && Number(i.open) > 0).reduce((s, i) => s + milli(String(i.open)), 0);
    const creditOpen = allOpen.filter((i) => i.side === 'credit' && Number(i.open) > 0).reduce((s, i) => s + milli(String(i.open)), 0);
    lk.partyNetMilli = debitOpen - creditOpen;
    const side = doc.kind === 'receipt' ? 'debit' : 'credit';
    lk.items = allOpen.filter((i) => i.side === side && Number(i.open) > 0);
  }

  async function openDraft(id, k) {
    mount(page, h('div.qd-loading', {}, 'تحميل...'));
    mount(msg, []);
    try {
      let d = null;
      if (id) d = await readOne(`/finance-drafts/${id}`);
      const kd = d ? d.kind : k;
      await loadLookups(kd);
      const b = d?.body || {};
      doc = {
        id: d?.id || null, version: d?.version || null, kind: kd, status: d?.status || 'draft', approval: d?.approval_status, document: d?.document_id,
        branch: d?.branch_id || getState().branchId || (getState().branches || [])[0]?.id || '', date: d ? day(d.doc_date) : today(),
        party: b.party || '', reason: b.reason || '',
        splits: (b.splits || []).map((s) => ({ ...emptySplit(), ...s, amount: s.amount ?? '', reference: s.reference || '', value_date: s.value_date || '' })),
        alloc: Object.fromEntries((b.allocations || []).map((a) => [a.item, a.amount ?? ''])),
        adjKind: b.adjustment?.kind || '', adjAmount: b.adjustment?.amount ?? '',
        treasury: b.treasury || '', account: b.account || '', amount: b.amount ?? '', channel: b.channel || 'cash', reference: b.reference || '',
        value_date: b.value_date || '', cost_center: b.cost_center || '', description: b.description || '', dirty: false,
      };
      if (!isAccount(kd) && !doc.splits.length) doc.splits.push(emptySplit());
      await loadItems();
    } catch (err) {
      mount(page, [backTo('السندات', showList), errorBox(accountingError(err) || err.message)]);
      return;
    }
    paint();
  }

  const ro = () => doc.status !== 'draft' || !hasAny([PERM[doc.kind]]);
  const touch = () => { doc.dirty = true; refreshBar(); };
  const curOf = () => { const t = lk.byT.get(isAccount(doc.kind) ? doc.treasury : doc.splits.find((s) => s.treasury)?.treasury); return t?.currency || ''; };
  function totals() {
    if (isAccount(doc.kind)) return { paid: milli(amountText(doc.amount)), alloc: 0, adj: 0 };
    const paid = doc.splits.reduce((a, s) => a + milli(amountText(s.amount)), 0);
    const alloc = Object.entries(doc.alloc).reduce((a, [item, v]) => a + (amountText(v) ? milli(amountText(v)) : milli(String(lk.items.find((i) => i.id === item)?.open || 0))), 0);
    return { paid, alloc, adj: doc.adjKind ? milli(amountText(doc.adjAmount)) : 0 };
  }
  function problem() {
    if (!doc.branch) return 'اختر الفرع.';
    if (isAccount(doc.kind)) {
      if (!doc.account) return 'اختر الحساب.';
      if (!doc.treasury) return 'اختر الخزينة.';
      if (!amountText(doc.amount)) return 'اكتب المبلغ.';
      if (!doc.description.trim()) return 'اكتب البيان.';
      return '';
    }
    if (!doc.party) return 'اختر الطرف.';
    const bad = doc.splits.findIndex((s) => !s.treasury || !amountText(s.amount));
    if (bad >= 0) return `طريقة الدفع ${bad + 1} ينقصها خزينة أو مبلغ.`;
    const curs = new Set(doc.splits.map((s) => lk.byT.get(s.treasury)?.currency));
    if (curs.size > 1) return 'كل طرق الدفع في السند بعملة واحدة.';
    const t = totals();
    if (doc.adjKind && !amountText(doc.adjAmount)) return 'اكتب مبلغ سطر التسوية.';
    if (doc.adjKind && !Object.keys(doc.alloc).length) return 'سطر التسوية يحتاج تخصيصاً على فاتورة.';
    if (t.alloc > t.paid + t.adj) return 'المخصص أكبر من المدفوع مع التسوية.';
    return '';
  }

  const bar = { paid: h('b', { dir: 'ltr' }), alloc: h('b', { dir: 'ltr' }), adv: h('b', { dir: 'ltr' }), state: h('div'), post: null, box: null, balBox: null };
  function fmtPartyBal(netMilli, cur) {
    const suffix = cur ? ` ${cur}` : '';
    if (netMilli > 0) return { text: `عليه ${fromMilli(netMilli)}${suffix}`, cls: 'is-debit' };
    if (netMilli < 0) return { text: `له ${fromMilli(Math.abs(netMilli))}${suffix}`, cls: 'is-credit' };
    return { text: `متزن 0.000${suffix}`, cls: 'is-zero' };
  }
  function refreshBar() {
    if (!doc || !bar.box) return;
    const t = totals();
    bar.paid.textContent = fromMilli(t.paid); bar.alloc.textContent = fromMilli(t.alloc + t.adj);
    bar.adv.textContent = fromMilli(Math.max(0, t.paid + t.adj - t.alloc));
    if (bar.balBox && !isAccount(doc.kind)) {
      if (doc.party && lk.partyNetMilli !== null && lk.partyNetMilli !== undefined) {
        const cur = curOf() || 'LYD';
        const before = lk.partyNetMilli;
        const delta = t.paid + t.adj;
        const after = doc.kind === 'receipt' ? before - delta : before + delta;
        const bFmt = fmtPartyBal(before, cur);
        const aFmt = fmtPartyBal(after, cur);
        bar.balBox.hidden = false;
        mount(bar.balBox, [
          h(`div.qd-vbal-pill.${bFmt.cls}`, {}, h('span', {}, 'الرصيد الحالي (مفتوح)'), h('b', { dir: 'ltr' }, bFmt.text)),
          h(`div.qd-vbal-pill.${aFmt.cls}`, {}, h('span', {}, 'الرصيد بعد هذا السند'), h('b', { dir: 'ltr' }, aFmt.text)),
        ]);
      } else {
        bar.balBox.hidden = true;
        mount(bar.balBox, []);
      }
    }
    const why = problem();
    bar.box.classList.toggle('qd-je-balanced', !why); bar.box.classList.toggle('qd-je-unbalanced', Boolean(why));
    mount(bar.state, why ? h('span.qd-inv-warn', {}, why) : h('span.qd-inv-ok', {}, 'جاهز للترحيل.'));
    if (bar.post) bar.post.disabled = busy || Boolean(why);
  }

  function paint() {
    const r = ro();
    const header = h('div.qd-inv-wbhdr', {},
      field('الفرع *', h('select', { disabled: r, 'aria-label': 'الفرع', on: { change: (e) => { doc.branch = e.target.value; touch(); paint(); } } }, ...branchOptions(doc.branch))),
      field('التاريخ', h('input', { type: 'date', value: doc.date, disabled: r, 'aria-label': 'التاريخ', on: { input: (e) => { doc.date = e.target.value; touch(); } } })),
      field('رقم السند', h('input', { value: 'يُعطى عند الترحيل', disabled: true })),
      isAccount(doc.kind)
        ? field('الحساب *', h('select.qd-je-acc', { disabled: r, 'aria-label': 'الحساب', on: { change: (e) => { doc.account = e.target.value; touch(); } } }, ...accountOptions(lk.accounts, doc.account)))
        : field('الطرف *', h('select', { disabled: r, 'aria-label': 'الطرف', on: { change: async (e) => { doc.party = e.target.value; doc.alloc = {}; touch(); await loadItems(); paint(); } } },
          ...partyOptions(lk.parties, doc.party))),
      isOut(doc.kind) && !isAccount(doc.kind)
        ? field('السبب', h('input', { value: doc.reason, maxlength: 300, disabled: r, 'aria-label': 'السبب', on: { input: (e) => { doc.reason = e.target.value; touch(); } } }))
        : isAccount(doc.kind) ? field('البيان *', h('input', { value: doc.description, maxlength: 300, disabled: r, 'aria-label': 'البيان', on: { input: (e) => { doc.description = e.target.value; touch(); } } })) : null);
    bar.post = r ? null : h('button.qd-btn-primary', { type: 'button', 'data-post': '1', on: { click: post } }, 'ترحيل (F9)');
    const tools = r ? [] : [
      doc.id ? h('button.qd-btn-secondary', { type: 'button', disabled: busy, on: { click: remove } }, 'حذف المسودة') : null,
      h('button.qd-btn-secondary', { type: 'button', disabled: busy, on: { click: () => save() } }, 'حفظ كمسودة'), bar.post];
    bar.box = h('div.qd-je-bar', { role: 'status', 'aria-live': 'polite' },
      h('div', {}, h('span.qd-muted', {}, 'المدفوع '), bar.paid),
      isAccount(doc.kind) ? null : h('div', {}, h('span.qd-muted', {}, 'المخصص مع التسوية '), bar.alloc),
      isAccount(doc.kind) ? null : h('div', {}, h('span.qd-muted', {}, 'دفعة مقدمة '), bar.adv), bar.state);
    const state = doc.status === 'submitted' ? h('div.qd-inv-ok', {}, 'أُرسل السند للموافقة. يُرحَّل ويأخذ رقمه عند اعتماده.') : null;
    mount(page, [
      backTo('السندات', async () => {
        if (doc?.dirty && !(await confirmDialog({ title: 'تغييرات غير محفوظة', message: 'ستُفقد التغييرات منذ آخر حفظ.', confirmLabel: 'خروج بلا حفظ', danger: true }))) return;
        showList();
      }),
      h('section.qd-card.qd-inv-wb', {},
        h('div.qd-inv-wbtop', {}, h('div.qd-inv-wbtitle', {}, h('b', {}, KIND[doc.kind]), chip(STATUS, doc.status), curOf() ? h('span.qd-chip', {}, curOf()) : null),
          h('div.qd-inv-wbtools', {}, ...tools)),
        header, (bar.balBox = isAccount(doc.kind) ? null : h('div.qd-vbal-strip', { 'aria-live': 'polite' })), state, isAccount(doc.kind) ? accountBody(r) : [splitsView(r), allocView(r), adjView(r)], msg, bar.box),
    ]);
    refreshBar();
  }

  function accountBody(r) {
    return h('div.qd-inv-wbhdr', {},
      field('الخزينة *', h('select', { disabled: r, 'aria-label': 'الخزينة', on: { change: (e) => { doc.treasury = e.target.value; touch(); paint(); } } }, ...treasuryOptions(lk.treasuries, doc.treasury, { branch: doc.branch }))),
      field('المبلغ *', h('input.qd-inv-num', { inputmode: 'decimal', dir: 'ltr', value: doc.amount, disabled: r, 'aria-label': 'المبلغ', on: { input: (e) => { doc.amount = e.target.value; touch(); } } })),
      field('طريقة الدفع', h('select', { disabled: r, 'aria-label': 'طريقة الدفع', on: { change: (e) => { doc.channel = e.target.value; touch(); } } },
        ...Object.entries(CHANNEL).map(([k, v]) => h('option', { value: k, selected: k === doc.channel }, v)))),
      field('المرجع البنكي', h('input', { value: doc.reference, maxlength: 80, disabled: r, 'aria-label': 'المرجع البنكي', on: { input: (e) => { doc.reference = e.target.value; touch(); } } })),
      field('تاريخ القيمة', h('input', { type: 'date', value: doc.value_date, disabled: r, 'aria-label': 'تاريخ القيمة', on: { input: (e) => { doc.value_date = e.target.value; touch(); } } })),
      field('مركز التكلفة', h('select', { disabled: r, 'aria-label': 'مركز التكلفة', on: { change: (e) => { doc.cost_center = e.target.value; touch(); } } },
        h('option', { value: '' }, '—'), ...lk.centers.map((c) => h('option', { value: c.id, selected: c.id === doc.cost_center }, `${c.code} ${c.name}`)))));
  }

  function splitsView(r) {
    const rows = doc.splits.map((s, i) => h('tr', {},
      h('td.qd-muted', {}, String(i + 1)),
      h('td', {}, h('select', { disabled: r, 'aria-label': `خزينة الدفع ${i + 1}`, on: { change: (e) => { s.treasury = e.target.value; touch(); paint(); } } },
        ...treasuryOptions(lk.treasuries, s.treasury, { branch: doc.branch }))),
      h('td', {}, h('input.qd-inv-num', { inputmode: 'decimal', dir: 'ltr', value: s.amount, disabled: r, 'aria-label': `مبلغ الدفع ${i + 1}`,
        on: { input: (e) => { s.amount = e.target.value; e.target.classList.toggle('qd-invalid', Boolean(e.target.value.trim()) && !amountText(e.target.value)); touch(); } } })),
      h('td', {}, h('select.qd-inv-mini', { disabled: r, 'aria-label': `طريقة الدفع ${i + 1}`, on: { change: (e) => { s.channel = e.target.value; touch(); } } },
        ...Object.entries(CHANNEL).map(([k, v]) => h('option', { value: k, selected: k === s.channel }, v)))),
      h('td', {}, h('input', { value: s.reference, maxlength: 80, disabled: r, 'aria-label': `مرجع الدفع ${i + 1}`, on: { input: (e) => { s.reference = e.target.value; touch(); } } })),
      h('td', {}, h('input', { type: 'date', value: s.value_date, disabled: r, 'aria-label': `تاريخ قيمة الدفع ${i + 1}`, on: { input: (e) => { s.value_date = e.target.value; touch(); } } })),
      h('td', {}, r || doc.splits.length <= 1 ? null : h('button.qd-link-btn', { type: 'button', 'aria-label': `حذف الدفع ${i + 1}`, on: { click: () => { doc.splits.splice(i, 1); touch(); paint(); } } }, '✕'))));
    return h('div', {}, h('h3.qd-fin-h', {}, 'طرق الدفع'),
      h('div.qd-table-wrap', {}, h('table.qd-table.qd-inv-lines', {},
        h('thead', {}, h('tr', {}, ...['م', 'الخزينة', 'المبلغ', 'الطريقة', 'المرجع البنكي', 'تاريخ القيمة', ''].map((t) => h('th', {}, t)))), h('tbody', {}, ...rows))),
      r || doc.splits.length >= 10 ? null : h('button.qd-link-btn', { type: 'button', on: { click: () => { doc.splits.push(emptySplit()); touch(); paint(); } } }, '+ طريقة دفع'));
  }

  function allocView(r) {
    if (!doc.party) return null;
    if (!lk.items.length) return h('p.qd-muted.qd-inv-note', {}, 'لا فواتير مفتوحة لهذا الطرف. المبلغ كله دفعة مقدمة تُخصَّص لاحقاً.');
    return h('div', {}, h('h3.qd-fin-h', {}, 'التخصيص على الفواتير المفتوحة'),
      h('div.qd-table-wrap', {}, h('table.qd-table.qd-inv-lines', {},
        h('thead', {}, h('tr', {}, ...['', 'الاستحقاق', 'الأصل', 'المفتوح', 'يُخصَّص'].map((t) => h('th', {}, t)))),
        h('tbody', {}, ...lk.items.map((it) => {
          const on = it.id in doc.alloc;
          return h('tr', {},
            h('td', {}, h('input', { type: 'checkbox', checked: on, disabled: r, 'aria-label': `تخصيص الفاتورة المستحقة ${day(it.due_date)}`,
              on: { change: (e) => { if (e.target.checked) doc.alloc[it.id] = ''; else delete doc.alloc[it.id]; touch(); paint(); } } })),
            h('td', {}, day(it.due_date)), h('td', {}, amountIn(it.original, it.currency)), h('td', {}, amountIn(it.open, it.currency)),
            h('td', {}, on ? h('input.qd-inv-num', { inputmode: 'decimal', dir: 'ltr', value: doc.alloc[it.id], placeholder: 'كامل المفتوح', disabled: r,
              'aria-label': `مبلغ تخصيص الفاتورة ${day(it.due_date)}`, on: { input: (e) => { doc.alloc[it.id] = e.target.value; touch(); } } }) : ''));
        })))));
  }

  function adjView(r) {
    return h('div.qd-fin-adj', {},
      field('سطر تسوية', h('select', { disabled: r, 'aria-label': 'سطر التسوية', on: { change: (e) => { doc.adjKind = e.target.value; touch(); paint(); } } },
        h('option', { value: '' }, 'بلا تسوية'), ...Object.entries(ADJ).filter(([k]) => doc.kind === 'receipt' || k !== 'fee')
          .map(([k, v]) => h('option', { value: k, selected: k === doc.adjKind }, v)))),
      doc.adjKind ? field('مبلغ التسوية', h('input.qd-inv-num', { inputmode: 'decimal', dir: 'ltr', value: doc.adjAmount, disabled: r, 'aria-label': 'مبلغ التسوية',
        on: { input: (e) => { doc.adjAmount = e.target.value; touch(); } } })) : null,
      h('p.qd-muted.qd-inv-sub', {}, 'لإغلاق الفاتورة كاملة دون بقايا صغيرة: عمولة البطاقة أو المصرف، أو خصم تسوية، أو فرق تقريب.'));
  }

  function body() {
    if (isAccount(doc.kind)) {
      return Object.fromEntries(Object.entries({ treasury: doc.treasury, account: doc.account, amount: amountNumber(doc.amount), channel: doc.channel,
        reference: doc.reference.trim(), value_date: doc.value_date, cost_center: doc.cost_center, description: doc.description.trim() }).filter(([, v]) => v));
    }
    const splits = doc.splits.filter((s) => s.treasury || amountText(s.amount)).map((s) => Object.fromEntries(Object.entries({
      treasury: s.treasury, amount: amountNumber(s.amount), channel: s.channel, reference: s.reference.trim(), value_date: s.value_date }).filter(([, v]) => v)));
    const allocations = Object.entries(doc.alloc).map(([item, v]) => (amountText(v) ? { item, amount: amountNumber(v) } : { item }));
    return {
      ...(doc.party ? { party: doc.party } : {}), ...(splits.length ? { splits } : {}), ...(allocations.length ? { allocations } : {}),
      ...(doc.adjKind && amountText(doc.adjAmount) ? { adjustment: { kind: doc.adjKind, amount: amountNumber(doc.adjAmount) } } : {}),
      ...(isOut(doc.kind) && doc.reason.trim().length >= 3 ? { reason: doc.reason.trim() } : {}),
    };
  }

  async function run(type, payload, opts = {}) {
    busy = true; refreshBar();
    const res = await runCommand(type, payload, { msg, intent: `${type}:${doc.id || 'new'}:${doc.version || 0}`, onRetried: () => (doc.id ? openDraft(doc.id) : showList()), ...opts });
    busy = false; refreshBar();
    return res;
  }
  async function save({ quiet = false } = {}) {
    if (!doc.branch) { mount(msg, errorBox('اختر الفرع.')); return false; }
    const res = await run('finance.save_draft', { ...(doc.id ? { draft: doc.id, version: doc.version } : {}), kind: doc.kind, branch: doc.branch, date: doc.date, body: body() });
    if (!res) return false;
    doc.id = res.id; doc.version = res.version; doc.dirty = false;
    if (!quiet) toast('حُفظت المسودة. تجدها تحت «المسودات».', { kind: 'success' });
    paint();
    return true;
  }
  async function post() {
    if (busy || problem()) return;
    const t = totals();
    const ok = await confirmDialog({ title: `ترحيل ${KIND[doc.kind]}`,
      message: `${KIND[doc.kind]} بمبلغ ${fromMilli(t.paid)} ${curOf()} في ${branchName(doc.branch)} بتاريخ ${doc.date}. يأخذ رقمه بالتسلسل، ولا يُعدَّل بعده بل يُعكس.${isOut(doc.kind) ? ' يُطلب رمز التحقق.' : ''}`,
      confirmLabel: 'ترحيل' });
    if (!ok) return;
    if ((doc.dirty || !doc.id) && !(await save({ quiet: true }))) return;
    const res = await run('finance.post_draft', { draft: doc.id, version: doc.version }, { mfa: isOut(doc.kind) });
    if (!res) return;
    const d = await readOne(`/finance-drafts/${doc.id}`).catch(() => null);
    if (d?.status === 'submitted') { toast('أُرسل السند للموافقة. يُرحَّل ويأخذ رقمه عند اعتماده.', { kind: 'success' }); openDraft(doc.id); return; }
    toast('رُحّل السند.', { kind: 'success' });
    showList();
  }
  async function remove() {
    if (!(await confirmDialog({ title: 'حذف المسودة', message: 'تُحذف المسودة نهائياً. لا أثر لها في الدفاتر.', confirmLabel: 'حذف', danger: true }))) return;
    if (await run('finance.delete_draft', { draft: doc.id, version: doc.version })) { toast('حُذفت المسودة.'); showList(); }
  }

  // ——— سند مرحّل، وعكسه ———
  async function openVoucher(row) {
    mount(page, h('div.qd-loading', {}, 'تحميل...'));
    let p = null;
    let tn = new Map();
    try {
      if (row.source === 'payment') {
        const [pay, ts] = await Promise.all([readOne(`/payments/${row.id}`), loadTreasuries()]);
        p = pay; tn = new Map(ts.map((t) => [t.id, t.name]));
      }
    } catch (err) { mount(page, [backTo('السندات', showList), errorBox(accountingError(err) || err.message)]); return; }
    const note = h('div');
    const canReverse = row.status === 'posted' && row.source !== 'advance_repayment' && hasAny([PERM[row.kind]]);
    const splits = p?.splits || [];
    mount(page, [
      backTo('السندات', showList),
      h('section.qd-card.qd-inv-wb', {},
        h('div.qd-inv-wbtop', {}, h('div.qd-inv-wbtitle', {}, h('b', {}, KIND[row.kind] || row.kind), h('span.qd-code', { dir: 'ltr' }, row.number), chip(STATUS, row.status)),
          h('div.qd-inv-wbtools', {}, canReverse ? h('button.qd-btn-secondary', { type: 'button', on: { click: () => reverse(row, note) } }, 'عكس السند') : null)),
        h('div.qd-inv-wbhdr', {}, info('الفرع', branchName(row.branch_id)), info('التاريخ', day(row.doc_date)), info('الطرف أو الحساب', row.party_name || row.account_name),
          info('المبلغ', amountIn(row.amount, row.currency)), info('البيان أو السبب', row.description || p?.reason || '—')),
        splits.length ? h('div.qd-table-wrap', {}, h('table.qd-table.qd-inv-lines', {},
          h('thead', {}, h('tr', {}, ...['م', 'الخزينة', 'المبلغ', 'الطريقة', 'المرجع البنكي'].map((t) => h('th', {}, t)))),
          h('tbody', {}, ...splits.map((s, i) => h('tr', {}, h('td.qd-muted', {}, String(i + 1)), h('td', {}, tn.get(s.treasury_id) || '—'),
            h('td', {}, money(s.amount)), h('td', {}, CHANNEL[s.channel] || s.channel || ''), h('td', {}, s.reference || ''))))))
          : row.reference ? h('p.qd-muted.qd-inv-note', {}, `المرجع البنكي: ${row.reference}`) : null,
        note,
        h('p.qd-muted.qd-inv-note', {}, row.status === 'reversed' ? 'السند معكوس: أُلغي أثره وفُكّ تخصيصه، فعادت فواتيره مفتوحة.' : 'السند المرحّل لا يُعدَّل. يُصحَّح بعكسه ثم إنشاء غيره.')),
    ]);
  }
  async function reverse(row, note) {
    const reason = await reasonDialog({ title: `عكس السند ${row.number}`,
      message: 'يُعكس قيد السند بتاريخ اليوم، ويُفكّ تخصيصه فتعود فواتيره مفتوحة في أعمار الديون. يُطلب رمز التحقق.', confirmLabel: 'عكس', danger: true });
    if (!reason) return;
    const r = await runCommand('payments.reverse', { document: row.id, reason }, { msg: note, mfa: true, intent: `payments.reverse:${row.id}`, onRetried: showList });
    if (r) { toast('عُكس السند وعادت فواتيره مفتوحة.', { kind: 'success' }); showList(); }
  }

  const onKey = (ev) => {
    if (!container.contains(page)) { document.removeEventListener('keydown', onKey); return; }
    if (ev.key === 'F9' && doc) { ev.preventDefault(); page.querySelector('[data-post]:not([disabled])')?.click(); }
  };
  document.addEventListener('keydown', onKey);
  showList();
});
