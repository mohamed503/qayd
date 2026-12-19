// المبيعات ← مرتجع المبيعات (R6-7، R2 وR17–R19 وR23–R28): النموذج المعتمد SUPERVISION/prototypes/R6-7-returns.html.
// القائمة لمرتجعات الكاشير والمكتب معاً، والمستند المرحّل يُطبع إشعاراً دائناً A4 أو إيصالاً 80mm.
// مرتجع المكتب مسودة ثم ترحيل: فرع الاستلام ومخزنه وخزينته (ضابط المالك 2)، والكمية من المتبقي في الفاتورة،
// والاسترداد نقداً من خزينة نقدية أو رصيداً للزبون، والآجل غير المسدد يُخفَّض أولاً. المتأخر وغير القابل للإرجاع وبلا فاتورة
// يلزمها سبب مكتوب عند الترحيل (صلاحية sales.return عالية الخطورة بدل موافقة الكاشير).
// «سياسة المرتجع»: المهلتان، وقابلية الإرجاع لكل فئة (تسري على فروعها) ولكل صنف يستثنى منها (ضابط المالك 3).
// المخزون ← فحص المرتجعات (R20–R21، R27): ما ينتظر في مخزن الفحص، بقرار سليم أو مخفَّض أو تالف.
import { h, mount } from '../dom.js';
import { list, command, post } from '../api.js';
import { hasAny, getState } from '../state.js';
import { registerPage } from '../router.js';
import { renderTable } from '../components/table.js';
import { openDialog, confirmDialog } from '../components/dialog.js';
import { toast } from '../components/toast.js';
import { errorBox, unknownOutcomeNotice } from '../components/form.js';
import { reasonDialog } from '../components/doc-lines.js';
import { pickItems } from '../components/item-picker.js';
import { icon } from '../icons.js';
import { money } from '../format.js';
import { printReturn, RETURN_STATUS, REFUND_METHOD } from '../sales-doc.js';
import { base, loadWarehouses, loadAll, today, qty, num } from './inventory-common.js';
import { searchBar, query, treasuryOptions, partyOptions, field, info, backTo } from './finance-common.js';
import { posError as salesError } from './pos-common.js';

const r3 = (n) => Math.round(Number(n) * 1000) / 1000;
const chip = (s) => h(`span.qd-chip.${RETURN_STATUS[s]?.[1] || ''}`, {}, RETURN_STATUS[s]?.[0] || s);
const CHANNEL = { pos: 'الكاشير', office: 'المكتب' };
const hashParam = (k) => new URLSearchParams((window.location.hash.split('?')[1]) || '').get(k);

async function run(type, payload, msg, { quiet = false } = {}) {
  if (msg) mount(msg, []);
  const r = await command(`${base()}/commands/${type}`, payload, { intent: `${type}:${payload.return || payload.invoice || 'new'}:${JSON.stringify(payload).length}` });
  if (r.ok) return { ok: true, result: r.result?.result || r.result || {} };
  if (r.unknown) {
    if (msg) mount(msg, unknownOutcomeNotice(r.retry, { onSuccess: () => toast('تمّت العملية.'), onError: (e) => mount(msg, errorBox(salesError(e))) }));
    return { ok: false, unknown: true };
  }
  if (msg && !quiet) mount(msg, errorBox(salesError(r.error)));
  else if (!quiet) toast(salesError(r.error), { kind: 'error' });
  return { ok: false, error: r.error };
}

/** قائمة طباعة المرتجع: إشعار دائن A4 أو إيصال 80mm. */
function printButtons(r) {
  return [h('button.qd-btn-secondary', { type: 'button', on: { click: () => printReturn(r, 'a4') } }, icon('printer', { size: 16 }), ' إشعار دائن A4'),
    h('button.qd-btn-secondary', { type: 'button', on: { click: () => printReturn(r, 'receipt') } }, 'إيصال 80mm')];
}

registerPage('sales-returns', (container) => {
  const canReturn = hasAny(['sales.return']);
  const canSettings = hasAny(['returns.settings']);
  const page = h('div.qd-page.qd-pi.qd-si.qd-sr');
  const filters = { status: '', channel: '', kind: '', q: '', from: '', to: '' };
  let branches = [];
  let warehouses = [];
  let customers = [];
  let treasuries = [];
  let doc = null;
  mount(container, page);

  async function lookups() {
    if (branches.length) return;
    const [b, w, c, t] = await Promise.all([loadAll('/branches').catch(() => []), loadWarehouses().catch(() => []),
      loadAll('/sales-customers').catch(() => []), loadAll('/treasuries').catch(() => [])]);
    branches = b.filter((x) => x.status !== 'inactive');
    warehouses = w.filter((x) => x.status === 'active' && x.kind !== 'quarantine');
    customers = c.filter((x) => x.status === 'active');
    treasuries = t.filter((x) => x.status === 'active');
  }
  const whOf = (branch) => warehouses.filter((w) => !w.home_branch_id || w.home_branch_id === branch);

  // ——— القائمة ———
  function showList() {
    doc = null;
    const tableBox = h('div');
    const fchip = (key, val, label) => h(`button.qd-inv-fchip${filters[key] === val ? '.qd-on' : ''}`, { type: 'button', 'aria-pressed': filters[key] === val ? 'true' : 'false',
      on: { click: () => { filters[key] = val; showList(); } } }, label);
    const add = () => openNew(null);
    mount(page, [
      h('div.qd-inv-head', {}, h('h1', {}, 'مرتجعات المبيعات'),
        h('div.qd-inv-wbtools', {}, canSettings ? h('button.qd-btn-secondary', { type: 'button', on: { click: () => settingsDialog() } }, icon('settings', { size: 16 }), ' سياسة المرتجع') : null,
          canReturn ? h('button.qd-btn-primary.qd-pi-headadd', { type: 'button', on: { click: add } }, '+ مرتجع') : null)),
      h('div.qd-inv-filters', {}, fchip('status', '', 'الكل'), fchip('status', 'draft', 'المسودات'), fchip('status', 'posted', 'المرحّلة'),
        h('span.qd-muted', {}, ' · '), fchip('channel', '', 'كل القنوات'), fchip('channel', 'pos', 'الكاشير'), fchip('channel', 'office', 'المكتب'),
        h('span.qd-muted', {}, ' · '), fchip('kind', '', 'كل الأنواع'), fchip('kind', 'invoice', 'بفاتورة'), fchip('kind', 'no_invoice', 'بلا فاتورة'), fchip('kind', 'exchange', 'استبدال')),
      searchBar(filters, () => showList(), 'بحث برقم المرتجع أو الفاتورة أو الزبون'),
      tableBox,
      h('p.qd-muted.qd-inv-note', {}, 'المرتجع يدخل «مخزن الفحص» في فرع الاستلام بتكلفة الأصل، ولا يعود للبيع قبل الفحص. المرحّل لا يُعدَّل.'),
      canReturn ? h('button.qd-btn-primary.qd-coa-fab', { type: 'button', on: { click: add } }, '+ مرتجع') : null,
    ]);
    const refundText = (o) => [Number(o.credit) ? `${REFUND_METHOD.credit} ${money(o.credit)}` : null, Number(o.store_credit) ? `${REFUND_METHOD.store_credit} ${money(o.store_credit)}` : null,
      Number(o.cash) ? `${o.exchange ? 'للبديل' : REFUND_METHOD.cash} ${money(o.cash)}` : null].filter(Boolean).join(' + ') || '—';
    const table = renderTable(tableBox, {
      columns: [
        { key: 'number', label: 'المرتجع', render: (o) => (o.number ? h('span.qd-code', { dir: 'ltr' }, o.number) : 'مسودة بلا رقم') },
        { key: 'doc_date', label: 'التاريخ', render: (o) => String(o.doc_date || '').slice(0, 10) },
        { key: 'invoice_number', label: 'الفاتورة', render: (o) => (o.invoice_number ? h('span.qd-code', { dir: 'ltr' }, o.invoice_number) : h('span.qd-chip.qd-chip-warn', {}, 'بلا فاتورة')) },
        { key: 'customer_name', label: 'الزبون', render: (o) => o.customer_name || 'زبون نقدي' },
        { key: 'channel', label: 'القناة', render: (o) => `${CHANNEL[o.channel] || o.channel}${o.register_name ? ` · ${o.register_name}` : ''}${o.exchange ? ' · استبدال' : ''}` },
        { key: 'total', label: 'القيمة', render: (o) => (o.total == null ? '—' : money(o.total)) },
        { key: 'refund', label: 'الاسترداد', render: refundText },
        { key: 'status', label: 'الحالة', render: (o) => h('span', {}, chip(o.status), o.late ? h('span.qd-chip.qd-chip-warn', {}, ' متأخر') : null) },
      ],
      fetchPage: (after) => list(query('/sales-returns', filters, { status: filters.status, channel: filters.channel, kind: filters.kind }), { after }),
      emptyTitle: 'لا مرتجعات هنا',
      emptyMessage: canReturn && !filters.status ? 'المرتجع من الكاشير («أدوات ← المرتجع والاستبدال») أو من هنا بـ«+ مرتجع».' : undefined,
    });
    tableBox.addEventListener('click', (e) => {
      const tr = e.target.closest('tbody tr');
      if (!tr) return;
      const row = table.getRows()[Array.from(tr.parentNode.children).indexOf(tr)];
      if (row) openDoc(row.id);
    });
  }

  // ——— المستند ———
  function blank() {
    const st = getState();
    const branch = branches.find((b) => b.id === st.branchId)?.id || branches[0]?.id || '';
    return { id: null, version: null, branch, warehouse: whOf(branch)[0]?.id || '', inv: null, noinv: false, customer: '', date: today(), refund: 'cash', treasury: '',
      note: '', qty: {}, serials: {}, free: [], dirty: false };
  }

  async function fetchInvoice(q) {
    return (await list(`${base()}/return-invoice?q=${encodeURIComponent(q)}`)).invoice;
  }

  async function openNew(invoiceId) {
    await lookups();
    doc = blank();
    if (invoiceId) {
      try { doc.inv = await fetchInvoice(invoiceId); } catch (e) { toast(e.code === 'NOT_FOUND' ? 'الفاتورة غير متاحة للإرجاع.' : salesError(e), { kind: 'error' }); }
    }
    paint();
  }

  async function openDoc(id) {
    await lookups();
    try {
      const r = (await list(`${base()}/sales-returns/${id}`)).sales_return;
      if (r.status === 'posted') { doc = { ...r, view: true }; paint(); return; }
      doc = { ...blank(), id: r.id, version: r.version, branch: r.branch, warehouse: r.warehouse, customer: r.customer || '', date: r.date, refund: r.refund || 'cash',
        treasury: r.cashTreasury || '', note: r.note || '' };
      if (r.invoice) {
        doc.inv = await fetchInvoice(r.invoice);
        for (const l of r.lines || []) { doc.qty[l.line] = Number(l.qty); if (l.serials) doc.serials[l.line] = new Set(l.serials); }
      } else {
        doc.noinv = true;
        doc.free = (r.lines || []).map((l) => ({ variant: l.variant, unit: l.unit, qty: Number(l.qty), name: 'صنف محفوظ', label: null }));
      }
      paint();
    } catch (e) { toast(salesError(e), { kind: 'error' }); showList(); }
  }

  const touch = () => { doc.dirty = true; };
  const picked = () => (doc.inv ? doc.inv.lines.filter((l) => Number(doc.qty[l.line] || 0) > 0) : doc.free.filter((l) => l.qty > 0));
  const estimate = () => (doc.inv ? r3(picked().reduce((s, l) => s + (Number(l.net) / Number(l.qty)) * Number(doc.qty[l.line]) * (1 - Number(doc.inv.discountPct || 0) / 100), 0)) : null);
  const cashTreasuries = () => treasuries.filter((t) => t.branch_id === doc.branch && t.kind !== 'terminal');

  function paint() {
    if (doc.view) { paintPosted(); return; }
    const msg = h('div');
    if (!doc.inv && !doc.noinv) {
      const q = h('input', { type: 'search', dir: 'ltr', autocomplete: 'off', placeholder: 'B01-SI-2026-000012', 'aria-label': 'رقم الفاتورة' });
      const go = async () => {
        if (!q.value.trim()) return;
        try { doc.inv = await fetchInvoice(q.value.trim()); doc.customer = doc.inv.customer || ''; paint(); } catch (e) { mount(msg, errorBox(e.code === 'NOT_FOUND' ? 'لا فاتورة مرحّلة بهذا الرقم في فروعك.' : salesError(e))); }
      };
      q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
      mount(page, [backTo('مرتجعات المبيعات', showList), h('div.qd-inv-head', {}, h('h1', {}, 'مرتجع جديد من المكتب')), msg,
        h('div.qd-card.qd-sr-find', {}, h('h3', {}, 'الفاتورة الأصلية'), h('p.qd-muted', {}, 'اكتب رقم الفاتورة كما هو مطبوع عليها.'),
          h('div.qd-sr-findrow', {}, q, h('button.qd-btn-primary', { type: 'button', on: { click: go } }, 'بحث')),
          h('button.qd-btn-secondary', { type: 'button', on: { click: () => { doc.noinv = true; doc.refund = 'store_credit'; paint(); } } }, 'مرتجع بلا فاتورة'))]);
      q.focus();
      return;
    }
    const inv = doc.inv;
    const late = inv ? Math.max(0, Number(inv.ageDays) - Number(inv.returnDays)) : 0;
    const nonRet = inv && picked().some((l) => l.returnable === false);
    const needReason = doc.noinv || late > 0 || nonRet;
    const sel = (options, onChange, aria) => h('select', { 'aria-label': aria, on: { change: (e) => onChange(e.target.value) } }, ...options);
    const head = h('div.qd-si-head', {},
      field('فرع الاستلام', sel(branches.map((b) => h('option', { value: b.id, selected: b.id === doc.branch }, b.name)), (v) => {
        doc.branch = v; if (!whOf(v).some((w) => w.id === doc.warehouse)) doc.warehouse = whOf(v)[0]?.id || ''; doc.treasury = ''; touch(); paint();
      }, 'فرع الاستلام')),
      field('مخزن البيع بعد الفحص', sel(whOf(doc.branch).map((w) => h('option', { value: w.id, selected: w.id === doc.warehouse }, w.name)), (v) => { doc.warehouse = v; touch(); }, 'مخزن البيع')),
      inv ? info('الزبون', inv.customerName || 'زبون نقدي')
        : field('الزبون', sel(partyOptions(customers, doc.customer, 'اختر الزبون'), (v) => { doc.customer = v; touch(); paint(); }, 'الزبون')),
      field('التاريخ', h('input', { type: 'date', value: doc.date, max: today(), 'aria-label': 'التاريخ', on: { change: (e) => { doc.date = e.target.value; touch(); } } })),
      field('الاسترداد', sel([h('option', { value: 'cash', selected: doc.refund === 'cash', disabled: doc.noinv }, 'نقداً من خزينة'),
        h('option', { value: 'store_credit', selected: doc.refund === 'store_credit' }, 'رصيد دائن للزبون')], (v) => { doc.refund = v; touch(); paint(); }, 'طريقة الاسترداد')),
      doc.refund === 'cash' ? field('خزينة النقد', sel(treasuryOptions(cashTreasuries(), doc.treasury), (v) => { doc.treasury = v; touch(); }, 'خزينة النقد')) : null);
    const banner = doc.noinv ? h('div.qd-sr-banner.warn', {}, 'مرتجع بلا فاتورة: يُسعَّر بأقل سعر بيع للصنف في 90 يوماً (أو سعر البطاقة)، ويُرد رصيداً للزبون فقط، ويلزمه سبب عند الترحيل.')
      : late > 0 ? h('div.qd-sr-banner.warn', {}, `خارج المهلة بـ${late} يوماً (الفاتورة ${inv.number} من ${inv.ageDays} يوماً، والمهلة ${inv.returnDays}). يلزمه سبب عند الترحيل.`)
        : h('div.qd-sr-banner.ok', {}, `الفاتورة ${inv.number} بتاريخ ${inv.date}: داخل المهلة (${inv.ageDays} من ${inv.returnDays} يوماً).`);
    const setQ = (l, v) => { doc.qty[l.line] = Math.max(0, Math.min(Number(l.remaining), r3(v))); touch(); paint(); };
    const invRow = (l) => {
      const off = Number(l.remaining) <= 0;
      const set = doc.serials[l.line] || new Set();
      return h('tr', {}, h('td', {}, h('div', {}, l.name, l.label ? h('span.qd-muted', {}, ` · ${l.label}`) : null),
        l.returnable === false ? h('span.qd-chip.qd-chip-danger', {}, 'لا يُرجع') : null,
        l.tracking === 'serial' && !off ? h('div.qd-sr-sns', {}, ...(l.serials || []).map((s) => h(`button.qd-chip${set.has(s.unit) ? '.qd-chip-accent' : ''}`, { type: 'button', 'aria-pressed': set.has(s.unit) ? 'true' : 'false',
          on: { click: () => { if (set.has(s.unit)) set.delete(s.unit); else set.add(s.unit); doc.serials[l.line] = set; doc.qty[l.line] = set.size / Number(l.factor || 1); touch(); paint(); } } }, s.code || s.unit.slice(0, 8)))) : null),
        h('td', {}, l.unit), h('td', {}, qty(l.qty)), h('td', {}, qty(Number(l.returnedBase) / Number(l.factor || 1))), h('td', {}, h('b', {}, qty(l.remaining))),
        h('td', {}, off || l.tracking === 'serial' ? (off ? '—' : qty(doc.qty[l.line] || 0)) : h('input.qd-inv-mini', { inputmode: 'decimal', value: doc.qty[l.line] ? String(doc.qty[l.line]) : '', placeholder: '0',
          'aria-label': `كمية إرجاع ${l.name}`, on: { change: (e) => setQ(l, num(e.target.value) || 0) } })),
        h('td', {}, Number(doc.qty[l.line]) ? money((Number(l.net) / Number(l.qty)) * Number(doc.qty[l.line]) * (1 - Number(inv.discountPct || 0) / 100)) : '—'));
    };
    const freeRow = (l, i) => h('tr', {}, h('td', {}, l.name, l.label ? h('span.qd-muted', {}, ` · ${l.label}`) : null), h('td', {}, l.unit || '—'), h('td', {}, '—'), h('td', {}, '—'), h('td', {}, '—'),
      h('td', {}, h('input.qd-inv-mini', { inputmode: 'decimal', value: String(l.qty), 'aria-label': `كمية ${l.name}`, on: { change: (e) => { l.qty = num(e.target.value) || 0; touch(); paint(); } } })),
      h('td', {}, h('button.qd-link-btn', { type: 'button', 'aria-label': 'حذف السطر', on: { click: () => { doc.free.splice(i, 1); touch(); paint(); } } }, icon('x', { size: 14 }))));
    const est = estimate();
    mount(page, [
      backTo('مرتجعات المبيعات', leave),
      h('div.qd-inv-head', {}, h('h1', {}, doc.id ? 'مرتجع مبيعات (مسودة)' : 'مرتجع جديد من المكتب', ' ', chip('draft')),
        h('div.qd-inv-wbtools', {}, doc.id ? h('button.qd-btn-secondary', { type: 'button', on: { click: remove } }, 'حذف المسودة') : null,
          h('button.qd-btn-secondary', { type: 'button', on: { click: () => save(msg) } }, 'حفظ مسودة'),
          h('button.qd-btn-primary', { type: 'button', on: { click: () => postDoc(msg, needReason) } }, 'ترحيل'))),
      msg, banner, head,
      h('div.qd-table-wrap', {}, h('table.qd-table.qd-sr-lines', {},
        h('thead', {}, h('tr', {}, ...['الصنف', 'الوحدة', 'المباع', 'أُرجع سابقاً', 'المتبقي', 'الإرجاع', inv ? 'القيمة التقديرية' : ''].map((x) => h('th', {}, x)))),
        h('tbody', {}, ...(inv ? inv.lines.map(invRow) : doc.free.map(freeRow)),
          doc.noinv ? h('tr.qd-inv-entry', {}, h('td', { colspan: 7 }, h('button.qd-btn-secondary', { type: 'button', on: { click: addFree } }, icon('plus', { size: 16 }), ' أضف أصنافاً'))) : null))),
      h('div.qd-si-foot', {},
        h('div', {}, field('ملاحظة', h('input', { value: doc.note, maxlength: '500', 'aria-label': 'ملاحظة', on: { change: (e) => { doc.note = e.target.value; touch(); } } })),
          inv && Number(inv.openCredit) > 0 ? h('p.qd-muted', {}, `على الفاتورة آجل غير مسدد ${money(inv.openCredit)}: يُخفَّض أولاً، والباقي يُرد.`) : null,
          nonRet ? h('p.qd-muted', {}, 'في المختار صنف لا يُرجع: يلزمه سبب عند الترحيل.') : null),
        h('div.qd-si-totals', {}, h('div.qd-si-grand', {}, h('span', {}, inv ? 'القيمة التقديرية' : 'القيمة'), h('b', {}, est === null ? 'عند الترحيل' : `${money(est)} د.ل`)),
          h('p.qd-muted', {}, 'القيمة النهائية يحسبها الخادم عند الترحيل بنسبة خصم الفاتورة، والمرتجع الأخير من السطر يأخذ الباقي كله.'))),
    ]);
  }

  async function addFree() {
    const got = await pickItems({ title: 'أصناف المرتجع بلا فاتورة', warehouse: doc.warehouse });
    for (const g of got) doc.free.push({ variant: g.variant.id, unit: g.item.base_unit, name: g.item.name, label: (g.item.variants || []).length > 1 ? g.variant.label : null, qty: g.qty || 1 });
    if (got.length) { touch(); paint(); }
  }

  function payload() {
    const p = { branch: doc.branch, warehouse: doc.warehouse, date: doc.date, refund: doc.refund,
      lines: doc.inv ? picked().map((l) => ({ line: l.line, qty: r3(doc.qty[l.line]), ...(l.tracking === 'serial' ? { serials: [...(doc.serials[l.line] || [])] } : {}) }))
        : picked().map((l) => ({ variant: l.variant, ...(l.unit ? { unit: l.unit } : {}), qty: r3(l.qty) })) };
    if (doc.id) { p.return = doc.id; p.version = doc.version; }
    if (doc.inv) p.invoice = doc.inv.id; else if (doc.customer) p.customer = doc.customer;
    if (doc.refund === 'cash' && doc.treasury) p.cash_treasury = doc.treasury;
    if (doc.note.trim()) p.note = doc.note.trim();
    return p;
  }

  async function save(msg, { quiet = false } = {}) {
    if (!picked().length) { mount(msg, errorBox('اختر كمية للإرجاع.')); return null; }
    if (!doc.inv && !doc.customer) { mount(msg, errorBox('المرتجع بلا فاتورة يحتاج زبوناً.')); return null; }
    const r = await run('sales.return_save', payload(), msg);
    if (!r.ok) return null;
    doc.id = r.result.id;
    doc.version = r.result.version;
    doc.dirty = false;
    if (!quiet) toast('حُفظت مسودة المرتجع بلا رقم', { kind: 'success' });
    return r.result;
  }

  async function postDoc(msg, needReason) {
    if (doc.refund === 'cash' && !doc.treasury && !doc.noinv) { mount(msg, errorBox('اختر خزينة النقد التي يُرد منها.')); return; }
    if (doc.dirty || !doc.id) { if (!(await save(msg, { quiet: true }))) return; }
    const est = estimate();
    let reason;
    if (needReason) {
      reason = await reasonDialog({ title: 'سبب المرتجع', message: 'المرتجع متأخر أو بلا فاتورة أو فيه صنف لا يُرجع، فيُسجَّل باسمك وسببك.', confirmLabel: 'رحّل' });
      if (!reason) return;
    } else {
      const ok = await confirmDialog({ title: 'ترحيل المرتجع؟', message: `يأخذ رقماً ويُقيَّد، وتدخل البضاعة مخزن الفحص، ولا يُعدَّل بعده.${est !== null ? ` القيمة التقديرية ${money(est)} د.ل.` : ''}`, confirmLabel: 'رحّل' });
      if (!ok) return;
    }
    let r = await run('sales.return_post', { return: doc.id, version: doc.version, ...(reason ? { reason } : {}) }, msg, { quiet: true });
    if (!r.ok && r.error?.code === 'VALIDATION' && r.error.field === 'reason' && !reason) {
      reason = await reasonDialog({ title: 'سبب المرتجع', message: 'هذا المرتجع يتجاوز سياسة الإرجاع (مثل رد مدفوع البطاقة نقداً)، فيلزمه سبب.', confirmLabel: 'رحّل' });
      if (!reason) return;
      r = await run('sales.return_post', { return: doc.id, version: doc.version, reason }, msg, { quiet: true });
    }
    if (!r.ok) { if (!r.unknown) mount(msg, errorBox(salesError(r.error))); return; }
    toast('رُحّل المرتجع', { kind: 'success' });
    openDoc(doc.id);
  }

  async function remove() {
    const ok = await confirmDialog({ title: 'حذف المسودة؟', message: 'تُحذف المسودة نهائياً، ولا أثر لها في الترقيم.', confirmLabel: 'احذف', danger: true });
    if (!ok) return;
    const r = await run('sales.return_delete', { return: doc.id, version: doc.version }, null);
    if (r.ok) { toast('حُذفت المسودة'); showList(); }
  }

  async function leave() {
    if (doc?.dirty && !doc.view && !(await confirmDialog({ title: 'تغييرات غير محفوظة', message: 'تخرج بلا حفظ؟', confirmLabel: 'اخرج بلا حفظ' }))) return;
    showList();
  }

  function paintPosted() {
    const r = doc;
    mount(page, [
      backTo('مرتجعات المبيعات', showList),
      h('div.qd-inv-head', {}, h('h1', {}, 'مرتجع مبيعات ', h('span.qd-code', { dir: 'ltr' }, r.number || ''), ' ', chip('posted'), r.late ? h('span.qd-chip.qd-chip-warn', {}, ' متأخر') : null),
        h('div.qd-inv-wbtools', {}, ...printButtons(r))),
      h('div.qd-si-head', {}, info('التاريخ', r.date), info('القناة', `${CHANNEL[r.channel] || r.channel}${r.registerName ? ` · ${r.registerName}` : ''}`),
        info('الفاتورة الأصلية', r.invoiceNumber || 'بلا فاتورة'), info('الزبون', r.customerName || 'زبون نقدي'), info('فرع الاستلام', r.branchName),
        info('المندوب', r.repName || '—'), r.exchangeInvoice ? info('فاتورة الاستبدال', r.exchangeInvoice.number) : null, info('رحّله', r.cashier || '—'),
        r.note ? info('ملاحظة', r.note) : null),
      h('div.qd-table-wrap', {}, h('table.qd-table', {},
        h('thead', {}, h('tr', {}, ...['م', 'الصنف', 'الوحدة', 'الكمية', 'السعر', 'حصة الخصم', 'الصافي', 'الفحص'].map((x) => h('th', {}, x)))),
        h('tbody', {}, ...(r.lines || []).map((l, i) => h('tr', {}, h('td', {}, String(i + 1)), h('td', {}, `${l.name}${l.label ? ` · ${l.label}` : ''}`, l.returnable === false ? h('span.qd-chip.qd-chip-danger', {}, ' لا يُرجع') : null),
          h('td', {}, l.unit), h('td', {}, qty(l.qty)), h('td', {}, money(l.price)), h('td', {}, Number(l.lineDiscount) + Number(l.invoiceDiscountShare) ? money(Number(l.lineDiscount) + Number(l.invoiceDiscountShare)) : '—'),
          h('td', {}, money(l.net)), h('td', {}, Number(l.inspected) >= Number(l.baseQty) ? h('span.qd-chip.qd-chip-success', {}, 'فُحص') : h('span.qd-chip.qd-chip-warn', {}, `ينتظر ${qty(Number(l.baseQty) - Number(l.inspected))}`))))))),
      h('div.qd-si-foot', {},
        h('div', {}, h('h3', {}, 'الاسترداد'), Number(r.credit) ? info(REFUND_METHOD.credit, money(r.credit)) : null,
          Number(r.storeCredit) ? info(REFUND_METHOD.store_credit, money(r.storeCredit)) : null,
          ...(r.refunds || []).filter((f) => f.method === 'cash').map((f) => info(r.exchange ? 'حُسب من البديل' : 'نقداً', `${money(f.amount)}${f.treasuryName ? ` · ${f.treasuryName}` : ''}`)),
          Number(r.rounding) ? info('تقريب النقد', money(r.rounding)) : null),
        h('div.qd-si-totals', {}, info('الإجمالي قبل الخصم', money(r.gross)), Number(r.discount) ? info('حصة الخصم', `−${money(r.discount)}`) : null,
          h('div.qd-si-grand', {}, h('span', {}, 'قيمة المرتجع'), h('b', {}, `${money(r.total)} د.ل`)),
          h('p.qd-muted', {}, 'المرتجع المرحّل مختوم، وبضاعته في مخزن الفحص حتى يُفحص.'))),
    ]);
  }

  if (hashParam('open')) openDoc(hashParam('open'));
  else if (hashParam('invoice') && canReturn) openNew(hashParam('invoice'));
  else showList();
});

// ——— سياسة المرتجع (O2/R13 وضابط المالك 3) ———
async function settingsDialog() {
  let s;
  try { s = await list(`${base()}/return-settings`); } catch (e) { toast(salesError(e), { kind: 'error' }); return; }
  await openDialog((panel, close) => {
    panel.parentElement?.classList.add('qp-wide-dlg');
    const msg = h('div');
    const rd = h('input.qd-inv-mini', { inputmode: 'numeric', value: String(s.policy?.returnDays ?? 14), 'aria-label': 'مهلة المرتجع بالأيام' });
    const xd = h('input.qd-inv-mini', { inputmode: 'numeric', value: s.policy?.exchangeDays == null ? '' : String(s.policy.exchangeDays), placeholder: 'مثل المرتجع', 'aria-label': 'مهلة الاستبدال بالأيام' });
    const savePolicy = async () => {
      const x = xd.value.trim();
      const r = await run('returns.set_policy', { return_days: Math.round(num(rd.value) || 0), exchange_days: x === '' ? null : Math.round(num(x) || 0) }, msg);
      if (r.ok) toast('حُفظت المهلتان', { kind: 'success' });
    };
    const setFlag = async (payload) => {
      const r = await run('returns.set_returnable', payload, msg);
      if (!r.ok) return;
      s = await list(`${base()}/return-settings`).catch(() => s);
      paint();
    };
    const addProduct = async () => {
      const got = await pickItems({ title: 'صنف يستثنى من فئته' });
      for (const g of got) await setFlag({ product: g.item.id, returnable: false });
    };
    const paint = () => mount(panel, [h('h2', {}, 'سياسة المرتجع'), msg,
      h('div.qd-sr-pol', {}, field('مهلة المرتجع (يوماً)', rd), field('مهلة الاستبدال (يوماً)', xd), h('button.qd-btn-primary', { type: 'button', on: { click: savePolicy } }, 'احفظ المهلتين')),
      h('h3', {}, 'الفئات'), h('p.qd-muted', {}, 'الفئة غير القابلة للإرجاع تسري على فروعها كلها، والصنف يرث حكم فئته إلا إن استُثني. الحكم يُنسخ إلى سطر الفاتورة لحظة البيع.'),
      h('div.qd-sr-cats', {}, ...(s.categories || []).map((c) => h('label.qd-sr-cat', { 'data-depth': String(Math.min(Number(c.depth || 1), 4)) },
        h('input', { type: 'checkbox', checked: c.returnable !== false, 'aria-label': `${c.name} قابلة للإرجاع`, on: { change: (e) => setFlag({ category: c.id, returnable: e.target.checked }) } }),
        h('span', {}, c.name), c.returnable === false ? h('span.qd-chip.qd-chip-danger', {}, 'لا يُرجع') : null))),
      h('h3', {}, 'أصناف مستثناة من فئتها'),
      h('div.qd-sr-cats', {}, ...(s.products || []).map((p) => h('div.qd-sr-cat', {}, h('span', {}, p.name), h(`span.qd-chip.${p.returnable ? 'qd-chip-success' : 'qd-chip-danger'}`, {}, p.returnable ? 'يُرجع' : 'لا يُرجع'),
        h('button.qd-link-btn', { type: 'button', on: { click: () => setFlag({ product: p.id, returnable: !p.returnable }) } }, p.returnable ? 'اجعله لا يُرجع' : 'اجعله يُرجع'),
        h('button.qd-link-btn', { type: 'button', on: { click: () => setFlag({ product: p.id, returnable: null }) } }, 'أعده لحكم فئته'))),
        h('button.qd-btn-secondary', { type: 'button', on: { click: addProduct } }, icon('plus', { size: 16 }), ' استثنِ صنفاً')),
      h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'إغلاق'))]);
    paint();
  });
}

// ——— المخزون ← فحص المرتجعات ———
function reauthPrompt() {
  return openDialog((panel, close) => {
    const pass = h('input', { type: 'password', autocomplete: 'current-password', required: true });
    const code = h('input', { type: 'text', inputmode: 'numeric', maxlength: 6, autocomplete: 'one-time-code', dir: 'ltr', required: true });
    const err = h('div');
    let busy = false;
    mount(panel, [h('h2', {}, 'تأكيد هويتك'), h('p.qd-muted', {}, 'التخفيض والإتلاف يمسّان الحسابات، فيلزمهما كلمة المرور ورمز التحقق.'), err,
      h('form', { on: { submit: async (e) => {
        e.preventDefault();
        if (busy) return;
        busy = true; mount(err, []);
        try { await post('/api/v2/auth/reauth', { password: pass.value, code: code.value.trim() }); close(true); } catch (x) { busy = false; mount(err, errorBox(x.message)); }
      } } }, h('label', {}, 'كلمة المرور', pass), h('label', {}, 'رمز التحقق', code),
      h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(false) } }, 'إلغاء'), h('button.qd-btn-primary', { type: 'submit' }, 'تأكيد')))]);
    setTimeout(() => pass.focus(), 30);
  });
}

const DECISION = { sound: 'سليم: يعود للبيع', discounted: 'مخفَّض: يعود بقيمة أقل', scrap: 'تالف: يُشطب' };

registerPage('returns-inspection', (container) => {
  const page = h('div.qd-page.qd-sr');
  mount(container, page);
  let warehouses = [];

  async function load() {
    mount(page, [h('h1', {}, 'فحص المرتجعات'), h('p.qd-muted', {}, 'جارٍ التحميل…')]);
    let rows = [];
    try {
      [rows, warehouses] = await Promise.all([list(`${base()}/quarantine`).then((b) => b.items || []), warehouses.length ? warehouses : loadWarehouses().catch(() => [])]);
    } catch (e) { mount(page, [h('h1', {}, 'فحص المرتجعات'), errorBox(salesError(e))]); return; }
    const cards = rows.map((r) => h('div.qd-card.qd-sr-q', {},
      h('div.qd-sr-qhead', {}, h('b', {}, `${r.name}${r.label ? ` · ${r.label}` : ''}`), r.tracking ? h('span.qd-chip', {}, r.tracking === 'serial' ? 'تسلسلي' : 'تشغيلات') : null),
      h('div.qd-sr-qmeta', {}, h('span.qd-code', { dir: 'ltr' }, r.return_number || ''), h('span', {}, r.branch_name), h('span', {}, r.customer_name || 'زبون نقدي'),
        h(`span${Number(r.age_days) > 7 ? '.qd-chip.qd-chip-warn' : ''}`, {}, `منذ ${r.age_days} يوماً`)),
      h('div.qd-sr-qmeta', {}, h('span', {}, `ينتظر ${qty(r.remaining)} من ${qty(r.base_qty)}`), h('span', {}, `تكلفة الوحدة ${r.unit_cost == null ? '—' : money(r.unit_cost)}`)),
      h('button.qd-btn-primary', { type: 'button', on: { click: () => decide(r) } }, 'افحص')));
    mount(page, [h('div.qd-inv-head', {}, h('h1', {}, 'فحص المرتجعات')),
      h('p.qd-muted', {}, 'ما أُرجع ينتظر هنا في «مخزن الفحص» لفرعه. السليم يعود إلى مخزن البيع بتكلفته، والمخفَّض بتخفيض قيمته، والتالف يُشطب خسارة.'),
      rows.length ? h('div.qd-sr-qlist', {}, ...cards) : h('div.qd-card', {}, h('p', {}, 'لا شيء ينتظر الفحص.'))]);
  }

  async function decide(r) {
    const res = await openDialog((panel, close) => {
      const msg = h('div');
      const s = { decision: 'sound', qty: String(Number(r.remaining)), amount: '', reason: '', warehouse: r.warehouse_id };
      const paint = () => {
        const whs = warehouses.filter((w) => w.status === 'active' && w.kind !== 'quarantine' && (!w.home_branch_id || w.home_branch_id === r.branch_id));
        mount(panel, [h('h2', {}, `فحص ${r.name}`), h('p.qd-muted', {}, `${r.return_number} · ينتظر ${qty(r.remaining)}`), msg,
          h('div.qd-sr-dec', { role: 'radiogroup', 'aria-label': 'القرار' }, ...Object.entries(DECISION).map(([k, l]) => h(`label.qp-radio${s.decision === k ? '.on' : ''}`, {},
            h('input', { type: 'radio', name: 'qd-dec', value: k, checked: s.decision === k, on: { change: () => { s.decision = k; paint(); } } }), h('span', {}, l)))),
          field('الكمية', h('input', { inputmode: 'decimal', value: s.qty, 'aria-label': 'الكمية', on: { input: (e) => { s.qty = e.target.value; } } })),
          s.decision !== 'scrap' ? field('إلى مخزن البيع', h('select', { 'aria-label': 'مخزن البيع', on: { change: (e) => { s.warehouse = e.target.value; } } },
            ...whs.map((w) => h('option', { value: w.id, selected: w.id === s.warehouse }, w.name)))) : null,
          s.decision === 'discounted' ? field('مبلغ التخفيض (د.ل)', h('input', { inputmode: 'decimal', value: s.amount, placeholder: '0.000', 'aria-label': 'مبلغ التخفيض', on: { input: (e) => { s.amount = e.target.value; } } })) : null,
          s.decision !== 'sound' ? field('السبب', h('input', { value: s.reason, maxlength: '300', 'aria-label': 'السبب', on: { input: (e) => { s.reason = e.target.value; } } })) : null,
          s.decision !== 'sound' ? h('p.qd-muted', {}, 'يلزمه تأكيد هويتك بالتحقق الثنائي.') : null,
          h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'إلغاء'),
            h('button.qd-btn-primary', { type: 'button', on: { click: async () => {
              const q = num(s.qty);
              if (!(q > 0) || q > Number(r.remaining)) { mount(msg, errorBox(`الكمية بين 0 و${qty(r.remaining)}.`)); return; }
              if (s.decision !== 'sound' && s.reason.trim().length < 3) { mount(msg, errorBox('اكتب السبب (3 أحرف على الأقل).')); return; }
              if (s.decision === 'discounted' && !(num(s.amount) > 0)) { mount(msg, errorBox('اكتب مبلغ التخفيض.')); return; }
              const payload = { return: r.return_id, line: Number(r.line_no), qty: q, decision: s.decision,
                ...(s.decision !== 'scrap' && s.warehouse ? { warehouse: s.warehouse } : {}), ...(s.decision === 'discounted' ? { amount: num(s.amount) } : {}),
                ...(s.reason.trim() ? { reason: s.reason.trim() } : {}) };
              const go = () => command(`${base()}/commands/returns.inspect`, payload, { intent: `returns.inspect:${r.id}:${JSON.stringify(payload).length}` });
              let x = await go();
              if (!x.ok && !x.unknown && x.error.code === 'REAUTH_REQUIRED') { if (!(await reauthPrompt())) return; x = await go(); }
              if (x.ok) { close(true); return; }
              if (x.unknown) { mount(msg, errorBox('لم تتأكد النتيجة. حدّث القائمة قبل الإعادة.')); return; }
              mount(msg, errorBox(x.error.code === 'MFA_REQUIRED' ? 'القرار يلزمه دخول بالتحقق الثنائي. فعّله من «حسابي» ثم سجّل الدخول من جديد.' : salesError(x.error)));
            } } }, 'سجّل القرار'))]);
      };
      paint();
    });
    if (res) { toast('سُجّل قرار الفحص', { kind: 'success' }); load(); }
  }

  load();
});
