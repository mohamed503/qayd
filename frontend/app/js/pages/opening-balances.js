// المحاسبة ← الأرصدة الافتتاحية (R6-3 الجزء أ، حسب النموذج المعتمد): مستند افتتاح بمسودة بطراز الفاتورة.
// كل سطر بند افتتاح (خزينة، زبون، مورد، موظف، مندوب) مقابل «أرصدة افتتاحية»، والإجماليات وحالة زر الترحيل
// تتحدث مع الكتابة (input). الترحيل ذري: إما تُرحَّل كل السطور أو لا شيء، ويفتح السنوات الماضية حتى الحالية.
// الخزائن والأطراف تُجلب من جديد عند كل فتح لشاشة العمل.
import { h, mount } from '../dom.js';
import { list, command } from '../api.js';
import { hasAny, getState } from '../state.js';
import { registerPage } from '../router.js';
import { renderTable } from '../components/table.js';
import { confirmDialog } from '../components/dialog.js';
import { toast } from '../components/toast.js';
import { errorBox, unknownOutcomeNotice } from '../components/form.js';
import { accountingError } from '../labels.js';
import { money } from '../format.js';
import { base, today, day, loadAll, branchName, branchOptions, filterChips } from './accounting-common.js';

// البند: اسمه، وجانبه، ومن يُطلب له (خزينة/طرف بدور/موظف)، وهل له تاريخ استحقاق أو اتجاه
const EVENTS = {
  opening_treasury: { label: 'رصيد خزينة أو مصرف', side: 'debit', target: 'treasury' },
  opening_receivable: { label: 'ذمة مدينة على زبون', side: 'debit', target: 'customer', due: true },
  opening_customer_credit: { label: 'رصيد دائن لزبون', side: 'credit', target: 'customer' },
  opening_customer_deposit: { label: 'عربون مقبوض من زبون', side: 'credit', target: 'customer' },
  opening_payable: { label: 'ذمة دائنة لمورد', side: 'credit', target: 'supplier', due: true },
  opening_supplier_advance: { label: 'دفعة مقدمة لمورد', side: 'debit', target: 'supplier' },
  opening_employee_advance: { label: 'سلفة موظف', side: 'debit', target: 'employee' },
  opening_courier_custody: { label: 'عهدة مندوب توصيل', side: 'debit', target: 'courier', direction: true },
};
const sideOf = (l) => (l.event === 'opening_courier_custody' && l.direction === 'credit' ? 'credit' : EVENTS[l.event]?.side);
const STATUS = { draft: ['مسودة', 'qd-chip-warn'], posted: ['مُرحَّل', 'qd-chip-success'] };
const chip = (s) => h(`span.qd-chip.${STATUS[s]?.[1] || ''}`, {}, STATUS[s]?.[0] || s);
const emptyLine = () => ({ event: '', target: '', amount: '', due_date: '', direction: 'debit', description: '' });
const amountOf = (v) => { const s = String(v ?? '').trim().replace(/[٫,]/g, '.'); return /^\d{1,15}(\.\d{1,3})?$/.test(s) && Number(s) > 0 ? Number(s) : null; };

registerPage('opening-balances', (container) => {
  const canPost = hasAny(['coa.manage']);
  const page = h('div.qd-page');
  let filter = '';
  let doc = null;
  let lk = null; // { treasuries, parties: {customer, supplier, employee, courier}, base }
  let busy = false;
  let badLine = 0;
  const msg = h('div');
  mount(container, page);

  function showList() {
    doc = null;
    const box = h('div');
    mount(page, [
      h('div.qd-inv-head', {}, h('h1', {}, 'الأرصدة الافتتاحية'),
        canPost ? h('button.qd-btn-primary', { type: 'button', on: { click: () => openDoc(null) } }, '+ مستند افتتاح') : null),
      filterChips([['', 'الكل'], ['draft', 'المسودات'], ['posted', 'المُرحَّلة']], filter, (k) => { filter = k; showList(); }), box,
      h('p.qd-muted.qd-inv-note', {}, 'مستند الافتتاح يُحفظ مسودة ويُرحَّل مرة واحدة. كل سطر يُقابَل بحساب «أرصدة افتتاحية» ويأخذ رقم قيد عند الترحيل.'),
    ]);
    const table = renderTable(box, {
      columns: [
        { key: 'doc_date', label: 'التاريخ', render: (d) => h('div', {}, h('div.qd-inv-name', {}, day(d.doc_date)), d.note ? h('div.qd-muted.qd-inv-sub', {}, d.note) : null) },
        { key: 'branch_id', label: 'الفرع', render: (d) => branchName(d.branch_id) },
        { key: 'lines', label: 'البنود', render: (d) => String(d.lines) },
        { key: 'debit', label: 'مدين / دائن', render: (d) => `${money(d.debit)} / ${money(d.credit)}` },
        { key: 'entries', label: 'القيود', render: (d) => (d.status === 'posted' ? String(d.entries) : '—') },
        { key: 'status', label: 'الحالة', render: (d) => chip(d.status) },
      ],
      fetchPage: (after) => list(`${base()}/opening-drafts${filter ? `?status=${filter}` : ''}`, { after }),
      emptyTitle: 'لا مستندات افتتاح',
      emptyMessage: canPost && !filter ? 'ابدأ بـ«+ مستند افتتاح».' : undefined,
    });
    box.addEventListener('click', (e) => {
      const tr = e.target.closest('tbody tr');
      if (!tr) return;
      const row = table.getRows()[Array.from(tr.parentNode.children).indexOf(tr)];
      if (row) openDoc(row.id);
    });
  }

  async function loadLookups() {
    const roles = ['customer', 'supplier', 'employee', 'courier'];
    const [profile, treasuries, ...parties] = await Promise.all([list(`${base()}/accounting-profile`),
      loadAll(`${base()}/treasuries`).catch(() => []), ...roles.map((r) => loadAll(`${base()}/parties?role=${r}`).catch(() => []))]);
    lk = { base: profile.base_currency, treasuries: treasuries.filter((t) => t.status === 'active'), parties: Object.fromEntries(roles.map((r, i) => [r, parties[i]])) };
  }

  async function openDoc(id) {
    mount(page, h('div.qd-loading', {}, 'تحميل...'));
    badLine = 0; mount(msg, []);
    try {
      await loadLookups();
      if (id) {
        const d = await list(`${base()}/opening-drafts/${id}`);
        doc = { id: d.id, version: d.version, status: d.status, branch: d.branch_id, date: day(d.doc_date), note: d.note || '', entries: d.entries || [], dirty: false,
          lines: (d.lines || []).map((l) => ({ event: l.event || '', target: l.treasury_id || l.party || l.employee || '', amount: l.amount == null ? '' : String(l.amount),
            currency: l.currency || '', due_date: l.due_date || '', direction: l.direction || 'debit', description: l.description || '' })) };
        if (!doc.lines.length) doc.lines.push(emptyLine());
      } else {
        doc = { id: null, version: null, status: 'draft', branch: getState().branchId || (getState().branches || [])[0]?.id || '', date: today(), note: '', entries: [], dirty: false, lines: [emptyLine()] };
      }
    } catch (err) {
      mount(page, [backButton(), errorBox(accountingError(err) || err.message)]);
      return;
    }
    paint();
  }

  function backButton() {
    return h('button.qd-link-btn.qd-inv-back', { type: 'button', on: { click: async () => {
      if (doc?.dirty && !(await confirmDialog({ title: 'تغييرات غير محفوظة', message: 'ستُفقد التغييرات منذ آخر حفظ.', confirmLabel: 'خروج بلا حفظ', danger: true }))) return;
      showList();
    } } }, '‹ الأرصدة الافتتاحية');
  }

  const targets = (l) => {
    const t = EVENTS[l.event]?.target;
    if (!t) return [];
    if (t === 'treasury') return lk.treasuries.map((x) => ({ id: x.id, name: `${x.name}${x.currency ? ` (${x.currency})` : ''}`, currency: x.currency }));
    return (lk.parties[t] || []).map((x) => ({ id: x.id, name: x.name }));
  };
  // العملة تُرسل للخزينة الأجنبية وحدها؛ خزينة بعملة الشركة بلا عملة (كإجماليات القائمة في الخادم)
  const currencyOf = (l) => { const c = EVENTS[l.event]?.target === 'treasury' ? lk.treasuries.find((x) => x.id === l.target)?.currency || '' : ''; return c && c !== lk.base ? c : ''; };
  const lineOk = (l) => Boolean(EVENTS[l.event] && l.target && amountOf(l.amount));

  const bar = { dr: h('b', { dir: 'ltr' }), cr: h('b', { dir: 'ltr' }), net: h('span'), state: h('div'), post: null, box: null };
  function refresh() {
    if (!doc || !bar.box) return;
    let dr = 0; let cr = 0; let fx = 0; let bad = 0;
    for (const l of doc.lines) {
      const a = amountOf(l.amount);
      if (!lineOk(l)) bad += 1;
      if (!a) continue;
      if (currencyOf(l)) { fx += 1; continue; }
      if (sideOf(l) === 'credit') cr += Math.round(a * 1000); else dr += Math.round(a * 1000);
    }
    bar.dr.textContent = (dr / 1000).toFixed(3); bar.cr.textContent = (cr / 1000).toFixed(3);
    const net = dr - cr;
    bar.net.textContent = net === 0 ? 'لا فرق على «أرصدة افتتاحية».' : `يُقيَّد الفرق ${(Math.abs(net) / 1000).toFixed(3)} في الجانب ${net > 0 ? 'الدائن' : 'المدين'} من «أرصدة افتتاحية».`;
    const why = !doc.lines.length ? 'أضف بنداً.' : bad ? `${bad === 1 ? 'بند واحد ينقصه' : `${bad} بنود ينقصها`} النوع أو الخزينة أو الطرف أو المبلغ. تُحفظ مسودة، والترحيل ينتظر إكمالها.` : '';
    mount(bar.state, [why ? h('span.qd-inv-warn', {}, why) : h('span.qd-inv-ok', {}, 'كل البنود مكتملة وجاهزة للترحيل.'),
      fx ? h('span.qd-muted', {}, ` ${fx === 1 ? 'بند واحد' : `${fx} بنود`} بعملة أجنبية تُحوَّل بالسعر المعتمد عند الترحيل ولا تدخل هذه الإجماليات.`) : null]);
    if (bar.post) bar.post.disabled = busy || Boolean(why);
  }
  const touch = () => { doc.dirty = true; refresh(); };

  function paint() {
    const ro = doc.status !== 'draft' || !canPost;
    const field = (label, input) => h('label.qd-inv-field', {}, h('span', {}, label), input);
    bar.post = ro ? null : h('button.qd-btn-primary', { type: 'button', 'data-post': '1', on: { click: post } }, 'ترحيل الافتتاح (F9)');
    bar.box = h('div.qd-je-bar.qd-ob-bar', { role: 'status', 'aria-live': 'polite' },
      h('div', {}, h('span.qd-muted', {}, 'مدين '), bar.dr), h('div', {}, h('span.qd-muted', {}, 'دائن '), bar.cr), h('div.qd-muted', {}, bar.net), bar.state);
    const rows = doc.lines.map((l, i) => {
      const ev = EVENTS[l.event];
      const tg = targets(l);
      const evSel = h('select', { disabled: ro, 'aria-label': `نوع البند ${i + 1}`, on: { change: (e) => { l.event = e.target.value; l.target = ''; touch(); paint(); } } },
        h('option', { value: '' }, 'اختر نوع البند'), ...Object.entries(EVENTS).map(([k, v]) => h('option', { value: k, selected: l.event === k }, v.label)));
      const tgSel = h('select', { disabled: ro || !ev, 'aria-label': `صاحب البند ${i + 1}`, on: { change: (e) => { l.target = e.target.value; touch(); paint(); } } },
        h('option', { value: '' }, ev ? (ev.target === 'treasury' ? 'اختر الخزينة' : 'اختر الطرف') : '—'), ...tg.map((x) => h('option', { value: x.id, selected: x.id === l.target }, x.name)));
      const noTargets = ev && !tg.length ? h('div.qd-inv-warn.qd-inv-sub', {}, ev.target === 'treasury' ? 'لا خزائن نشطة.' : 'لا أطراف بهذا الدور بعد.') : null;
      const cur = currencyOf(l);
      return h(`tr${badLine === i + 1 ? '.qd-je-badline' : ''}`, {},
        h('td.qd-muted', {}, String(i + 1)),
        h('td', {}, evSel),
        h('td', {}, tgSel, noTargets),
        h('td', {}, h('input.qd-inv-num', { inputmode: 'decimal', dir: 'ltr', value: l.amount, disabled: ro, 'aria-label': `مبلغ البند ${i + 1}`,
          on: { input: (e) => { l.amount = e.target.value; e.target.classList.toggle('qd-invalid', Boolean(e.target.value.trim()) && !amountOf(e.target.value)); touch(); } } }),
        cur ? h('span.qd-muted', { dir: 'ltr' }, ` ${cur}`) : null),
        h('td', {}, ev ? (sideOf(l) === 'credit' ? 'دائن' : 'مدين') : '—',
          ev?.direction ? h('select.qd-inv-mini', { disabled: ro, 'aria-label': `اتجاه العهدة ${i + 1}`, on: { change: (e) => { l.direction = e.target.value; touch(); paint(); } } },
            h('option', { value: 'debit', selected: l.direction !== 'credit' }, 'على المندوب'), h('option', { value: 'credit', selected: l.direction === 'credit' }, 'للمندوب')) : null),
        h('td', {}, ev?.due ? h('input', { type: 'date', value: l.due_date, disabled: ro, 'aria-label': `استحقاق البند ${i + 1}`, on: { input: (e) => { l.due_date = e.target.value; touch(); } } }) : '—'),
        h('td', {}, h('input', { value: l.description, maxlength: 300, disabled: ro, 'aria-label': `بيان البند ${i + 1}`, on: { input: (e) => { l.description = e.target.value; touch(); } } })),
        h('td', {}, ro ? null : h('button.qd-link-btn', { type: 'button', 'aria-label': `حذف البند ${i + 1}`, on: { click: () => { doc.lines.splice(i, 1); touch(); paint(); } } }, '✕')));
    });
    const posted = doc.status === 'posted' ? h('div.qd-inv-je', {}, h('p', {}, h('b', {}, 'القيود المرحَّلة')),
      h('table.qd-table', {}, h('tbody', {}, ...doc.entries.map((e) => h('tr', {}, h('td', {}, h('span.qd-code', { dir: 'ltr' }, e.number)), h('td', {}, EVENTS[e.event]?.label || e.event), h('td', {}, money(e.amount))))))) : null;
    mount(page, [
      backButton(),
      h('section.qd-card.qd-inv-wb', {},
        h('div.qd-inv-wbtop', {},
          h('div.qd-inv-wbtitle', {}, h('b', {}, 'مستند أرصدة افتتاحية'), chip(doc.status)),
          h('div.qd-inv-wbtools', {}, ...(ro ? [] : [
            doc.id ? h('button.qd-btn-secondary', { type: 'button', disabled: busy, on: { click: remove } }, 'حذف المسودة') : null,
            h('button.qd-btn-secondary', { type: 'button', disabled: busy, on: { click: () => save() } }, 'حفظ كمسودة'), bar.post]))),
        h('div.qd-inv-wbhdr', {},
          field('الفرع *', h('select', { disabled: ro, 'aria-label': 'الفرع', on: { change: (e) => { doc.branch = e.target.value; touch(); } } }, ...branchOptions(doc.branch))),
          field('تاريخ الافتتاح', h('input', { type: 'date', value: doc.date, disabled: ro, on: { input: (e) => { doc.date = e.target.value; touch(); } } })),
          field('الحساب المقابل', h('input', { value: 'أرصدة افتتاحية', disabled: true })),
          field('ملاحظة', h('input', { value: doc.note, maxlength: 300, placeholder: 'بيان أو مرجع', disabled: ro, on: { input: (e) => { doc.note = e.target.value; touch(); } } }))),
        posted || h('div', {},
          h('div.qd-table-wrap', {}, h('table.qd-table.qd-inv-lines', {},
            h('thead', {}, h('tr', {}, ...['م', 'نوع البند', 'الخزينة أو الطرف', 'المبلغ', 'الجانب', 'الاستحقاق', 'البيان', ''].map((t) => h('th', {}, t)))),
            h('tbody', {}, ...rows))),
          ro ? null : h('button.qd-link-btn', { type: 'button', on: { click: () => { doc.lines.push(emptyLine()); touch(); paint(); } } }, '+ بند')),
        msg, posted ? h('div.qd-inv-ok', {}, 'مُرحَّل. يُصحَّح بقيد يدوي أو عكسي، لا بتعديل المستند.') : bar.box),
    ]);
    refresh();
  }

  function payload() {
    const lines = doc.lines.map((l) => {
      const ev = EVENTS[l.event];
      const a = amountOf(l.amount);
      const cur = currencyOf(l);
      const t = ev?.target;
      return { ...(ev ? { event: l.event } : {}), ...(a ? { amount: a } : {}), ...(cur ? { currency: cur } : {}),
        ...(l.target && t === 'treasury' ? { treasury_id: l.target } : {}), ...(l.target && t === 'employee' ? { employee: l.target } : {}),
        ...(l.target && t && t !== 'treasury' && t !== 'employee' ? { party: l.target } : {}),
        ...(ev?.due && l.due_date ? { due_date: l.due_date } : {}), ...(ev?.direction ? { direction: l.direction === 'credit' ? 'credit' : 'debit' } : {}),
        ...(l.description.trim() ? { description: l.description.trim() } : {}) };
    });
    return { ...(doc.id ? { draft: doc.id, version: doc.version } : {}), branch: doc.branch, date: doc.date, ...(doc.note.trim() ? { note: doc.note.trim() } : {}), lines };
  }

  async function run(type, body) {
    busy = true; mount(msg, []); refresh();
    const r = await command(`${base()}/commands/${type}`, body, { intent: `${type}:${doc.id || 'new'}:${doc.version || 0}` });
    busy = false;
    if (r.ok) { badLine = 0; return r.result?.result || r.result; }
    if (r.unknown) mount(msg, unknownOutcomeNotice(r.retry, { onSuccess: () => { toast('تمّت العملية.'); doc.id ? openDoc(doc.id) : showList(); }, onError: (e) => mount(msg, errorBox(accountingError(e) || e.message)) }));
    else { badLine = Number(r.error.details?.line) || 0; paint(); mount(msg, errorBox(accountingError(r.error) || r.error.message)); }
    refresh();
    return null;
  }

  async function save({ quiet = false } = {}) {
    if (!doc.branch) { mount(msg, errorBox('اختر الفرع.')); return false; }
    const res = await run('opening.save_draft', payload());
    if (!res) return false;
    doc.id = res.id; doc.version = res.version ?? (doc.version || 0) + 1; doc.dirty = false;
    if (!quiet) toast('حُفظت المسودة. تجدها تحت «المسودات».', { kind: 'success' });
    paint();
    return true;
  }

  async function post() {
    if (busy) return;
    const ok = await confirmDialog({ title: 'ترحيل الأرصدة الافتتاحية',
      message: `${doc.lines.length} بنود بتاريخ ${doc.date} في ${branchName(doc.branch)}. تُرحَّل كلها معاً أو لا يُرحَّل شيء، ولكل بند قيد مقابل «أرصدة افتتاحية». إن كان التاريخ في سنة ماضية تُفتح السنوات حتى الحالية.`,
      confirmLabel: 'ترحيل' });
    if (!ok) return;
    if ((doc.dirty || !doc.id) && !(await save({ quiet: true }))) return;
    const res = await run('opening.post_draft', { draft: doc.id, version: doc.version });
    if (!res) return;
    toast('رُحّلت الأرصدة الافتتاحية.', { kind: 'success' });
    openDoc(doc.id);
  }

  async function remove() {
    if (!(await confirmDialog({ title: 'حذف المسودة', message: 'تُحذف المسودة نهائياً. لا أثر لها في الدفاتر.', confirmLabel: 'حذف', danger: true }))) return;
    const res = await run('opening.delete_draft', { draft: doc.id, version: doc.version });
    if (res) { toast('حُذفت المسودة.'); showList(); }
  }

  const onKey = (e) => {
    if (!container.contains(page)) { document.removeEventListener('keydown', onKey); return; }
    if (e.key === 'F9' && doc) { e.preventDefault(); page.querySelector('[data-post]:not([disabled])')?.click(); }
  };
  document.addEventListener('keydown', onKey);
  showList();
});
