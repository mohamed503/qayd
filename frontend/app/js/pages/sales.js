// المبيعات ← فواتير البيع والعملاء (R6-6، P27–P29): النموذج المعتمد SUPERVISION/prototypes/R6-6-sales.html.
// فاتورة المكتب مسودة بلا رقم ثم ترحيل بالتسعير من الخادم في تاريخها؛ تغيير الزبون أو التاريخ أو الفرع أو الوحدة يعيد طلب
// سعر كل سطر من /sales-price (ملاحظة النموذج 4). المرحّلة مختومة (O4): التصحيح بمرتجع R6-7. فواتير الكاشير تُعرض هنا للقراءة والطباعة.
// العملاء (O1): قائمة واحدة من الأطراف بدور الزبون، والبطاقة: الرصيد والحد ومدة السداد (O3) والمندوب بتواريخه (O6) والأعمار وآخر الفواتير.
import { h, mount } from '../dom.js';
import { list, command } from '../api.js';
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
import { printSale, saleTotals, SALE_STATUS, PAY_METHOD } from '../sales-doc.js';
import { base, loadWarehouses, loadAll, today, qty, num } from './inventory-common.js';
import { searchBar, query, treasuryOptions, partyOptions, runCommand, field, info, backTo } from './finance-common.js';
import { posError as salesError, SOURCE } from './pos-common.js';

const r3 = (n) => Math.round(Number(n) * 1000) / 1000;
const fin = (n) => Number.isFinite(n);
const chip = (s) => h(`span.qd-chip.${SALE_STATUS[s]?.[1] || ''}`, {}, SALE_STATUS[s]?.[0] || s);
const CHANNEL = { pos: 'الكاشير', office: 'المكتب' };
const openParam = () => new URLSearchParams((window.location.hash.split('?')[1]) || '').get('open');

/** قائمة الطباعة (التحذير 3): تُغلق بالنقر خارجها. هدفٌ فُصل عن الصفحة (زر أعاد رسم نفسه) لا يُعدّ نقراً خارجها. */
function printMenu(onPrint) {
  const menu = h('div.qd-pi-menu', { role: 'menu' });
  menu.hidden = true;
  const close = () => { menu.hidden = true; document.removeEventListener('click', outside, true); };
  const outside = (e) => {
    const t = e.target;
    if (!(t instanceof Node) || !t.isConnected) return;
    if (!wrap.contains(t)) close();
  };
  const btn = h('button.qd-btn-secondary', { type: 'button', 'aria-haspopup': 'menu', on: { click: () => {
    menu.hidden = !menu.hidden;
    if (!menu.hidden) document.addEventListener('click', outside, true); else close();
  } } }, icon('printer', { size: 16 }), ' طباعة ▾');
  mount(menu, [['a4', 'فاتورة A4'], ['receipt', 'إيصال 80mm'], ['grn', 'إذن تسليم بلا أسعار']].map(([k, l]) => h('button.qd-pi-mi', { type: 'button', role: 'menuitem',
    on: { click: () => { close(); onPrint(k); } } }, l)));
  const wrap = h('div.qd-pi-menuwrap', {}, btn, menu);
  return wrap;
}

/** أمر من صفحات المبيعات: { ok, result } أو { ok:false, error } مع رسالة عربية في msg. */
async function run(type, payload, msg, { quiet = false } = {}) {
  if (msg) mount(msg, []);
  const r = await command(`${base()}/commands/${type}`, payload, { intent: `${type}:${payload.invoice || payload.party || payload.customer || 'new'}:${JSON.stringify(payload).length}` });
  if (r.ok) return { ok: true, result: r.result?.result || r.result || {} };
  if (r.unknown) {
    if (msg) mount(msg, unknownOutcomeNotice(r.retry, { onSuccess: () => toast('تمّت العملية.'), onError: (e) => mount(msg, errorBox(salesError(e))) }));
    return { ok: false, unknown: true };
  }
  if (msg) mount(msg, errorBox(salesError(r.error)));
  else if (!quiet) toast(salesError(r.error), { kind: 'error' });
  return { ok: false, error: r.error };
}

registerPage('sales-invoices', (container) => {
  const canEdit = hasAny(['sales.create']);
  const canPost = hasAny(['sales.post']);
  const canOverride = hasAny(['sales.credit_override']);
  const canRep = hasAny(['sales.set_rep']);
  const page = h('div.qd-page.qd-pi.qd-si');
  const filters = { status: '', channel: '', q: '', from: '', to: '' };
  let branches = [];
  let warehouses = [];
  let customers = [];
  let employees = [];
  let treasuries = [];
  let doc = null;
  mount(container, page);

  async function lookups() {
    if (branches.length) return;
    const [b, w, c, e, t] = await Promise.all([loadAll('/branches').catch(() => []), loadWarehouses().catch(() => []),
      loadAll('/sales-customers').catch(() => []), loadAll('/parties?role=employee').catch(() => []), loadAll('/treasuries').catch(() => [])]);
    branches = b.filter((x) => x.status !== 'inactive');
    warehouses = w.filter((x) => x.status === 'active');
    customers = c.filter((x) => x.status === 'active');
    employees = e;
    treasuries = t.filter((x) => x.status === 'active');
  }

  // ——— القائمة ———
  function showList() {
    doc = null;
    const tableBox = h('div');
    const fchip = (key, val, label) => h(`button.qd-inv-fchip${filters[key] === val ? '.qd-on' : ''}`, { type: 'button', 'aria-pressed': filters[key] === val ? 'true' : 'false',
      on: { click: () => { filters[key] = val; showList(); } } }, label);
    const add = () => openDoc(null);
    mount(page, [
      h('div.qd-inv-head', {}, h('h1', {}, 'فواتير البيع'),
        h('div.qd-inv-wbtools', {}, canEdit ? h('button.qd-btn-primary.qd-pi-headadd', { type: 'button', on: { click: add } }, '+ فاتورة بيع') : null)),
      h('div.qd-inv-filters', {}, fchip('status', '', 'الكل'), fchip('status', 'draft', 'المسودات'), fchip('status', 'posted', 'المرحّلة'),
        h('span.qd-muted', {}, ' · '), fchip('channel', '', 'كل القنوات'), fchip('channel', 'pos', 'الكاشير'), fchip('channel', 'office', 'المكتب')),
      searchBar(filters, () => showList(), 'بحث برقم الفاتورة أو الزبون أو هاتفه'),
      tableBox,
      h('p.qd-muted.qd-inv-note', {}, 'المسودة لا تأخذ رقماً، والرقم يُعطى عند الترحيل من تسلسل الفرع للكاشير والمكتب معاً. المرحّلة لا تُعدَّل، وتصحيحها بالمرتجع.'),
      canEdit ? h('button.qd-btn-primary.qd-coa-fab', { type: 'button', on: { click: add } }, '+ فاتورة بيع') : null,
    ]);
    const table = renderTable(tableBox, {
      columns: [
        { key: 'number', label: 'الفاتورة', render: (o) => (o.number ? h('span.qd-code', { dir: 'ltr' }, o.number) : 'مسودة بلا رقم') },
        { key: 'doc_date', label: 'التاريخ', render: (o) => String(o.doc_date || '').slice(0, 10) },
        { key: 'customer_name', label: 'الزبون', render: (o) => o.customer_name || 'زبون نقدي' },
        { key: 'channel', label: 'القناة', render: (o) => `${CHANNEL[o.channel] || o.channel}${o.register_name ? ` · ${o.register_name}` : ''}` },
        { key: 'total', label: 'الإجمالي', render: (o) => (o.total == null ? '—' : money(o.total)) },
        { key: 'credit', label: 'الآجل', render: (o) => (Number(o.credit) ? money(o.credit) : '—') },
        { key: 'status', label: 'الحالة', render: (o) => chip(o.status) },
      ],
      fetchPage: (after) => list(query('/sales-invoices', filters, { status: filters.status, channel: filters.channel }), { after }),
      emptyTitle: 'لا فواتير هنا',
      emptyMessage: canEdit && !filters.status ? 'ابدأ بـ«+ فاتورة بيع»، أو بِع من الكاشير.' : undefined,
    });
    tableBox.addEventListener('click', (e) => {
      const tr = e.target.closest('tbody tr');
      if (!tr) return;
      const row = table.getRows()[Array.from(tr.parentNode.children).indexOf(tr)];
      if (row) openDoc(row.id);
    });
  }

  // ——— الفاتورة ———
  function blank() {
    const st = getState();
    const branch = branches.find((b) => b.id === st.branchId)?.id || branches[0]?.id || '';
    return { id: null, version: null, status: 'draft', channel: 'office', number: null, branch, warehouse: whOf(branch)[0]?.id || '', customer: '', date: today(),
      dueDate: '', rep: '', marketer: '', discountPct: 0, note: '', lines: [], pay: { cash: '', card: '', cash_treasury: '', card_treasury: '' }, dirty: false };
  }
  const whOf = (branch) => warehouses.filter((w) => !w.home_branch_id || w.home_branch_id === branch);

  async function openDoc(id) {
    await lookups();
    if (!id) { doc = blank(); paint(); return; }
    try {
      const inv = (await list(`${base()}/sales-invoices/${id}`)).invoice;
      doc = inv.status === 'posted' ? { ...inv, view: true } : {
        id: inv.id, version: inv.version, status: inv.status, channel: inv.channel, number: null, branch: inv.branch, warehouse: inv.warehouse, customer: inv.customer || '',
        date: inv.date, dueDate: inv.dueDate || '', rep: inv.repManual ? inv.rep || '' : '', marketer: inv.marketer || '', discountPct: Number(inv.discountPct || 0), note: inv.note || '',
        pay: { cash: inv.pay?.cash ?? '', card: inv.pay?.card ?? '', cash_treasury: inv.pay?.cash_treasury || '', card_treasury: inv.pay?.card_treasury || '' },
        lines: (inv.lines || []).map((l) => ({ variant: l.variant, name: l.name, label: l.label, unit: l.unit, units: null, qty: Number(l.qty),
          price: l.manualPrice == null ? null : Number(l.manualPrice), serverPrice: l.manualPrice == null ? (l.price == null ? null : Number(l.price)) : undefined,
          source: l.manualPrice == null ? l.source : null, disc: Number(l.discount || 0), serials: (l.serials || []).join('، '), tracking: (l.serials || []).length ? 'serial' : 'none' })),
        repName: inv.repName, dirty: false };
      if (doc.status === 'draft') requoteAll();
      paint();
    } catch (e) { toast(salesError(e), { kind: 'error' }); showList(); }
  }

  const priceOf = (l) => (l.price != null && fin(l.price) ? l.price : l.serverPrice);
  const netOf = (l) => (fin(priceOf(l)) && fin(l.qty) ? r3(l.qty * priceOf(l) * (1 - (fin(l.disc) ? l.disc : 0) / 100)) : null);
  const totals = () => {
    const sub = r3(doc.lines.reduce((s, l) => s + (netOf(l) || 0), 0));
    const total = r3(sub * (1 - (Number(doc.discountPct) || 0) / 100));
    const cash = num(doc.pay.cash) || 0;
    const card = num(doc.pay.card) || 0;
    return { sub, total, disc: r3(sub - total), cash, card, credit: r3(total - cash - card) };
  };

  /** ملاحظة النموذج 4: السعر من الخادم بالزبون والتاريخ والفرع والوحدة؛ السعر اليدوي يبقى كما كتبه المستخدم. */
  async function requote(l) {
    const p = new URLSearchParams({ variant: l.variant, branch: doc.branch, date: doc.date });
    if (l.unit) p.set('unit', l.unit);
    if (doc.customer) p.set('customer', doc.customer);
    const key = p.toString();
    l.qkey = key;
    try {
      const r = await list(`${base()}/sales-price?${key}`);
      if (l.qkey !== key) return;
      l.serverPrice = r.price == null ? null : Number(r.price);
      l.source = r.source;
    } catch { if (l.qkey === key) { l.serverPrice = null; l.source = null; } }
    if (doc?.lines.includes(l)) paint();
  }
  const requoteAll = () => { for (const l of doc.lines) requote(l); };

  const touch = () => { doc.dirty = true; };

  function paint() {
    if (doc.view) { paintPosted(); return; }
    const T = totals();
    const msg = h('div');
    const sel = (options, value, onChange, aria) => h('select', { 'aria-label': aria, on: { change: (e) => onChange(e.target.value) } }, ...options(value));
    const cu = customers.find((c) => c.id === doc.customer);
    const head = h('div.qd-si-head', {},
      field('الفرع', sel((v) => branches.map((b) => h('option', { value: b.id, selected: b.id === v }, b.name)), doc.branch, (v) => {
        doc.branch = v; if (!whOf(v).some((w) => w.id === doc.warehouse)) doc.warehouse = whOf(v)[0]?.id || '';
        doc.pay.cash_treasury = ''; doc.pay.card_treasury = ''; touch(); requoteAll(); paint();
      }, 'الفرع')),
      field('المخزن', sel((v) => whOf(doc.branch).map((w) => h('option', { value: w.id, selected: w.id === v }, w.name)), doc.warehouse, (v) => { doc.warehouse = v; touch(); }, 'المخزن')),
      field('الزبون', sel((v) => partyOptions(customers, v, 'زبون نقدي'), doc.customer, (v) => { doc.customer = v; touch(); requoteAll(); paint(); }, 'الزبون')),
      field('التاريخ', h('input', { type: 'date', value: doc.date, max: today(), 'aria-label': 'التاريخ', on: { change: (e) => { doc.date = e.target.value; touch(); requoteAll(); paint(); } } })),
      field('الاستحقاق', h('input', { type: 'date', value: doc.dueDate, 'aria-label': 'تاريخ الاستحقاق', title: 'فارغ: من مدة سداد الزبون أو الافتراضية',
        on: { change: (e) => { doc.dueDate = e.target.value; touch(); } } })),
      field('المندوب', sel((v) => partyOptions(employees, v, cu?.rep_name ? `تلقائي: ${cu.rep_name}` : 'تلقائي حسب تعيين الزبون'), doc.rep, (v) => { doc.rep = v; touch(); }, 'المندوب')),
      field('المسوّق', sel((v) => partyOptions(employees, v, 'بلا مسوّق'), doc.marketer, (v) => { doc.marketer = v; touch(); }, 'المسوّق')));
    if (!canRep) head.querySelector('[aria-label="المندوب"]').disabled = true;
    const lineRow = (l, i) => {
      const unitCell = l.units && l.units.length > 1 ? h('select.qd-inv-mini', { 'aria-label': 'الوحدة', on: { change: (e) => { l.unit = e.target.value || null; l.price = null; touch(); requote(l); } } },
        ...l.units.map((u) => h('option', { value: u.base ? '' : u.unit, selected: (l.unit || '') === (u.base ? '' : u.unit) }, `${u.unit}${Number(u.factor) > 1 ? ` (${qty(u.factor)})` : ''}`))) : (l.unit || l.baseUnit || '—');
      return h('tr', {}, h('td.qd-muted', {}, String(i + 1)),
        h('td', {}, h('div', {}, l.name || '—', l.label ? h('span.qd-muted', {}, ` · ${l.label}`) : null),
          l.tracking === 'serial' ? h('input.qd-inv-mini', { value: l.serials || '', placeholder: 'الأرقام التسلسلية، بفاصلة', 'aria-label': 'الأرقام التسلسلية', on: { change: (e) => { l.serials = e.target.value; touch(); } } }) : null),
        h('td', {}, unitCell),
        h('td', {}, h('input.qd-inv-mini', { inputmode: 'decimal', value: String(l.qty), 'aria-label': 'الكمية', on: { change: (e) => { l.qty = num(e.target.value); touch(); paint(); } } })),
        h('td', {}, h('input.qd-inv-mini', { inputmode: 'decimal', value: l.price == null ? '' : String(l.price), placeholder: l.serverPrice == null ? 'لا سعر' : String(l.serverPrice), 'aria-label': 'السعر',
          on: { change: (e) => { const v = e.target.value.trim(); l.price = v === '' ? null : num(v); touch(); paint(); } } }),
          h('div.qd-muted.qd-inv-sub', {}, l.price != null ? 'سعر يدوي' : l.source ? SOURCE[l.source] || l.source : (l.serverPrice === null ? 'لا سعر بيع' : '…'))),
        h('td', {}, h('input.qd-inv-mini', { inputmode: 'decimal', value: l.disc ? String(l.disc) : '', placeholder: '0', 'aria-label': 'الخصم %', on: { change: (e) => { l.disc = num(e.target.value) || 0; touch(); paint(); } } })),
        h('td', {}, netOf(l) == null ? '—' : money(netOf(l))),
        h('td', {}, h('button.qd-link-btn', { type: 'button', 'aria-label': 'حذف السطر', on: { click: () => { doc.lines.splice(i, 1); touch(); paint(); } } }, icon('x', { size: 14 }))));
    };
    const tr = (b) => treasuries.filter((t) => t.branch_id === doc.branch && (b ? ['terminal', 'bank'].includes(t.kind) : t.kind !== 'terminal'));
    const payBox = h('div.qd-si-pay', {},
      field('نقداً', h('input', { inputmode: 'decimal', value: String(doc.pay.cash ?? ''), placeholder: '0.000', 'aria-label': 'المقبوض نقداً', on: { change: (e) => { doc.pay.cash = e.target.value.trim(); touch(); paint(); } } })),
      field('خزينة النقد', h('select', { 'aria-label': 'خزينة النقد', on: { change: (e) => { doc.pay.cash_treasury = e.target.value; touch(); } } }, ...treasuryOptions(tr(false), doc.pay.cash_treasury))),
      field('بطاقة', h('input', { inputmode: 'decimal', value: String(doc.pay.card ?? ''), placeholder: '0.000', 'aria-label': 'المقبوض بطاقة', on: { change: (e) => { doc.pay.card = e.target.value.trim(); touch(); paint(); } } })),
      field('خزينة البطاقة', h('select', { 'aria-label': 'خزينة البطاقة', on: { change: (e) => { doc.pay.card_treasury = e.target.value; touch(); } } }, ...treasuryOptions(tr(true), doc.pay.card_treasury))),
      info('آجل على الزبون', T.credit > 0 ? money(T.credit) : '—'),
      cu ? info('متاح للزبون', money(r3(Number(cu.credit_limit || 0) - Number(cu.balance || 0)))) : null);
    mount(page, [
      backTo('فواتير البيع', leave),
      h('div.qd-inv-head', {}, h('h1', {}, doc.id ? 'فاتورة بيع (مسودة)' : 'فاتورة بيع جديدة', ' ', chip('draft')),
        h('div.qd-inv-wbtools', {}, printMenu((k) => printSale(asInvoice(), k)),
          doc.id && canEdit ? h('button.qd-btn-secondary', { type: 'button', on: { click: remove } }, 'حذف المسودة') : null,
          canEdit ? h('button.qd-btn-secondary', { type: 'button', on: { click: () => save(msg) } }, 'حفظ مسودة') : null,
          canPost ? h('button.qd-btn-primary', { type: 'button', on: { click: () => postDoc(msg) } }, 'ترحيل') : null)),
      msg, head,
      h('div.qd-table-wrap', {}, h('table.qd-table.qd-si-lines', {},
        h('thead', {}, h('tr', {}, ...['م', 'الصنف', 'الوحدة', 'الكمية', 'السعر', 'الخصم %', 'الصافي', ''].map((x) => h('th', {}, x)))),
        h('tbody', {}, ...doc.lines.map(lineRow),
          h('tr.qd-inv-entry', {}, h('td.qd-muted', {}, '+'), h('td', { colspan: 7 }, h('button.qd-btn-secondary', { type: 'button', on: { click: addItems } }, icon('plus', { size: 16 }), ' أضف أصنافاً')))))),
      h('div.qd-si-foot', {},
        h('div', {}, h('h3', {}, 'الدفع'), payBox, field('ملاحظة', h('input', { value: doc.note, maxlength: '500', 'aria-label': 'ملاحظة', on: { change: (e) => { doc.note = e.target.value; touch(); } } }))),
        h('div.qd-si-totals', {}, info('المجموع', money(T.sub)),
          field('خصم الفاتورة %', h('input', { inputmode: 'decimal', value: doc.discountPct ? String(doc.discountPct) : '', placeholder: '0', 'aria-label': 'خصم الفاتورة %', on: { change: (e) => { doc.discountPct = num(e.target.value) || 0; touch(); paint(); } } })),
          T.disc ? info('الخصم', `−${money(T.disc)}`) : null, h('div.qd-si-grand', {}, h('span', {}, 'الإجمالي التقديري'), h('b', {}, `${money(T.total)} د.ل`)),
          h('p.qd-muted', {}, 'الأسعار من الخادم بالزبون والتاريخ؛ والترحيل يعيد التسعير في تاريخ الفاتورة.'))),
    ]);
  }

  /** المسودة بشكل الفاتورة للطباعة (بعلامة «مسودة»). */
  function asInvoice() {
    const T = totals();
    return { status: 'draft', number: null, date: doc.date, customerName: customers.find((c) => c.id === doc.customer)?.name, branchName: branches.find((b) => b.id === doc.branch)?.name,
      discountPct: doc.discountPct, lines: doc.lines.map((l) => ({ name: l.name, label: l.label, unit: l.unit || l.baseUnit, qty: l.qty, price: priceOf(l), discount: l.disc, net: netOf(l) })), total: T.total };
  }

  async function addItems() {
    const got = await pickItems({ title: 'أصناف فاتورة البيع', warehouse: doc.warehouse });
    for (const g of got) {
      const v = g.variant;
      const units = [{ unit: g.item.base_unit, factor: 1, base: true }, ...(v.units || []).filter((u) => Number(u.factor) !== 1 && u.canSell !== false)];
      const def = (v.units || []).find((u) => u.sellDefault && u.canSell !== false && Number(u.factor) !== 1);
      const l = { variant: v.id, name: g.item.name, label: (g.item.variants || []).length > 1 ? v.label : null, unit: def ? def.unit : null, baseUnit: g.item.base_unit, units,
        qty: g.qty || 1, price: null, serverPrice: undefined, source: null, disc: 0, serials: '', tracking: g.item.tracking?.kind || 'none' };
      doc.lines.push(l);
      requote(l);
    }
    if (got.length) { touch(); paint(); }
  }

  function payload() {
    const p = { branch: doc.branch, warehouse: doc.warehouse, date: doc.date, lines: doc.lines.map((l) => ({ variant: l.variant, ...(l.unit ? { unit: l.unit } : {}), qty: l.qty,
      ...(l.price != null && fin(l.price) ? { price: l.price } : {}), ...(l.disc ? { discount: l.disc } : {}),
      ...(l.tracking === 'serial' && l.serials ? { serials: String(l.serials).split(/[,،\s]+/).map((s) => s.trim()).filter(Boolean) } : {}) })) };
    if (doc.id) { p.invoice = doc.id; p.version = doc.version; }
    if (doc.customer) p.customer = doc.customer;
    if (doc.dueDate) p.due_date = doc.dueDate;
    if (doc.rep) p.rep = doc.rep;
    if (doc.marketer) p.marketer = doc.marketer;
    if (doc.discountPct) p.discount = doc.discountPct;
    if (doc.note.trim()) p.note = doc.note.trim();
    const pay = {};
    const cash = num(doc.pay.cash);
    const card = num(doc.pay.card);
    if (cash > 0) { pay.cash = cash; if (doc.pay.cash_treasury) pay.cash_treasury = doc.pay.cash_treasury; }
    if (card > 0) { pay.card = card; if (doc.pay.card_treasury) pay.card_treasury = doc.pay.card_treasury; }
    if (Object.keys(pay).length) p.pay = pay;
    return p;
  }

  async function save(msg, { quiet = false } = {}) {
    if (!doc.lines.length) { mount(msg, errorBox('أضف صنفاً واحداً على الأقل.')); return null; }
    const r = await run('sales.save', payload(), msg);
    if (!r.ok) return null;
    doc.id = r.result.id;
    doc.version = r.result.version;
    doc.dirty = false;
    if (!quiet) toast('حُفظت المسودة بلا رقم', { kind: 'success' });
    return r.result;
  }

  async function postDoc(msg) {
    const T = totals();
    if (T.credit > 0 && !doc.customer) { mount(msg, errorBox('الآجل يحتاج زبوناً، فاختر الزبون أو اكتب المقبوض كاملاً.')); return; }
    if (doc.dirty || !doc.id) { if (!(await save(msg, { quiet: true }))) return; }
    const ok = await confirmDialog({ title: 'ترحيل الفاتورة؟', message: `تأخذ رقماً وتُقيَّد وتُخرج البضاعة من المخزن، ولا تُعدَّل بعدها. الإجمالي التقديري ${money(T.total)} د.ل${T.credit > 0 ? `، منه آجل ${money(T.credit)}` : ''}.`, confirmLabel: 'رحّل' });
    if (!ok) return;
    let r = await run('sales.post', { invoice: doc.id, version: doc.version }, null, { quiet: true });
    if (!r.ok && r.error?.details?.reason === 'CREDIT_LIMIT') {
      if (!canOverride) { mount(msg, errorBox('تجاوز حد ائتمان الزبون. يرحّلها من له صلاحية تجاوز الحد بسبب مكتوب.')); return; }
      const reason = await reasonDialog({ title: 'تجاوز حد الائتمان', message: 'الآجل أكبر من المتاح للزبون. يُرحَّل بتجاوز مسجَّل باسمك وسببه.', confirmLabel: 'رحّل بتجاوز' });
      if (!reason) return;
      r = await run('sales.post', { invoice: doc.id, version: doc.version, override: true, reason }, msg);
    } else if (!r.ok && !r.unknown) mount(msg, errorBox(salesError(r.error)));
    if (!r.ok) return;
    toast('رُحّلت الفاتورة', { kind: 'success' });
    openDoc(doc.id);
  }

  async function remove() {
    const ok = await confirmDialog({ title: 'حذف المسودة؟', message: 'تُحذف المسودة نهائياً، ولا أثر لها في الترقيم.', confirmLabel: 'احذف', danger: true });
    if (!ok) return;
    const r = await run('sales.delete', { invoice: doc.id, version: doc.version }, null);
    if (r.ok) { toast('حُذفت المسودة'); showList(); }
  }

  async function leave() {
    if (doc?.dirty && !doc.view && !(await confirmDialog({ title: 'تغييرات غير محفوظة', message: 'تخرج بلا حفظ؟', confirmLabel: 'اخرج بلا حفظ' }))) return;
    showList();
  }

  function paintPosted() {
    const inv = doc;
    mount(page, [
      backTo('فواتير البيع', showList),
      h('div.qd-inv-head', {}, h('h1', {}, 'فاتورة بيع ', h('span.qd-code', { dir: 'ltr' }, inv.number || ''), ' ', chip('posted')),
        h('div.qd-inv-wbtools', {}, printMenu((k) => printSale(inv, k)),
          inv.entry && hasAny(['accounting.rules.manage', 'reports.finance']) ? h('a.qd-btn-secondary', { href: `#/accounting/journal?entry=${inv.entry}` }, icon('calculator', { size: 16 }), ' القيد المحاسبي') : null,
          hasAny(['sales.return']) ? h('button.qd-btn-secondary', { type: 'button', on: { click: () => { window.location.hash = `#/sales/returns?invoice=${inv.id}`; } } }, 'مرتجع') : null)),
      h('div.qd-si-head', {}, info('التاريخ', inv.date), info('القناة', `${CHANNEL[inv.channel] || inv.channel}${inv.registerName ? ` · ${inv.registerName}` : ''}`),
        info('الزبون', inv.customerName || 'زبون نقدي'), info('الفرع', inv.branchName), Number(inv.credit) ? info('الاستحقاق', inv.dueDate) : null,
        info('المندوب', inv.repName || '—'), inv.marketerName ? info('المسوّق', inv.marketerName) : null, info('رحّلها', inv.cashier || '—')),
      h('div.qd-table-wrap', {}, h('table.qd-table', {},
        h('thead', {}, h('tr', {}, ...['م', 'الصنف', 'الوحدة', 'الكمية', 'السعر', 'المصدر', 'الخصم %', 'الصافي'].map((x) => h('th', {}, x)))),
        h('tbody', {}, ...(inv.lines || []).map((l, i) => h('tr', {}, h('td', {}, String(i + 1)), h('td', {}, `${l.name}${l.label ? ` · ${l.label}` : ''}`), h('td', {}, l.unit),
          h('td', {}, qty(l.qty)), h('td', {}, money(l.price)), h('td.qd-muted', {}, SOURCE[l.source] || l.source || '—'), h('td', {}, Number(l.discount) ? qty(l.discount) : '—'), h('td', {}, money(l.net))))))),
      h('div.qd-si-foot', {},
        h('div', {}, h('h3', {}, 'الدفع'), ...(inv.payments || []).map((p) => info(PAY_METHOD[p.method] || p.method, `${money(p.amount)}${p.treasuryName ? ` · ${p.treasuryName}` : ''}`)),
          Number(inv.rounding) ? info('تقريب النقد', money(inv.rounding)) : null, Number(inv.change) ? info('الباقي للزبون', money(inv.change)) : null),
        h('div.qd-si-totals', {}, info('المجموع', money(saleTotals(inv).subtotal)), Number(inv.discount) ? info('الخصم', `−${money(inv.discount)}`) : null,
          h('div.qd-si-grand', {}, h('span', {}, 'الإجمالي'), h('b', {}, `${money(inv.total)} د.ل`)),
          h('p.qd-muted', {}, 'الفاتورة المرحّلة مختومة؛ تصحيحها بمرتجع المبيعات («مرتجع» أعلاه).'))),
    ]);
  }

  if (openParam()) openDoc(openParam()); else showList();
});

// ——— العملاء ———
registerPage('sales-customers', (container) => {
  const canLimit = hasAny(['credit.override']);
  const canRep = hasAny(['parties.assign_rep']);
  const page = h('div.qd-page.qd-si');
  const filters = { q: '' };
  let employees = null;
  mount(container, page);

  function showList() {
    const tableBox = h('div');
    mount(page, [h('div.qd-inv-head', {}, h('h1', {}, 'العملاء')),
      searchBar(filters, () => showList(), 'بحث باسم الزبون أو هاتفه'), tableBox,
      h('p.qd-muted.qd-inv-note', {}, 'قائمة واحدة من الأطراف بدور الزبون. الزبون السريع من الكاشير يظهر هنا بحد ائتمان صفر حتى يحدده المدير.')]);
    const table = renderTable(tableBox, {
      columns: [
        { key: 'name', label: 'الزبون', render: (o) => h('div', {}, h('div.qd-inv-name', {}, o.name), o.phone ? h('div.qd-muted.qd-inv-sub', { dir: 'ltr' }, o.phone) : null) },
        { key: 'balance', label: 'الرصيد', render: (o) => money(o.balance) },
        { key: 'credit_limit', label: 'حد الائتمان', render: (o) => money(o.credit_limit) },
        { key: 'payment_terms_days', label: 'مدة السداد', render: (o) => (o.payment_terms_days == null ? 'الافتراضية' : `${o.payment_terms_days} يوماً`) },
        { key: 'rep_name', label: 'المندوب', render: (o) => o.rep_name || '—' },
        { key: 'status', label: 'الحالة', render: (o) => (o.status === 'active' ? 'فعّال' : 'موقوف') },
      ],
      fetchPage: (after) => list(query('/sales-customers', filters), { after }),
      emptyTitle: 'لا زبائن',
    });
    tableBox.addEventListener('click', (e) => {
      const tr = e.target.closest('tbody tr');
      if (!tr) return;
      const row = table.getRows()[Array.from(tr.parentNode.children).indexOf(tr)];
      if (row) openCard(row.id);
    });
  }

  async function openCard(id) {
    let c;
    try { c = (await list(`${base()}/sales-customers/${id}`)).customer; } catch (e) { toast(salesError(e), { kind: 'error' }); return; }
    const msg = h('div');
    const a = c.aging || {};
    const avail = r3(Number(c.creditLimit || 0) - Number(c.balance || 0));
    mount(page, [backTo('العملاء', showList),
      h('div.qd-inv-head', {}, h('h1', {}, c.name), h('div.qd-inv-wbtools', {},
        canLimit ? h('button.qd-btn-secondary', { type: 'button', on: { click: () => setLimit(c, msg) } }, 'حد الائتمان') : null,
        canLimit ? h('button.qd-btn-secondary', { type: 'button', on: { click: () => setTerms(c, msg) } }, 'مدة السداد') : null,
        canRep ? h('button.qd-btn-primary', { type: 'button', on: { click: () => assignRep(c, msg) } }, 'تعيين مندوب') : null)),
      msg,
      h('div.qd-si-head', {}, info('الهاتف', c.phone || '—'), info('الرصيد المستحق', money(c.balance)), info('حد الائتمان', money(c.creditLimit)),
        info('المتاح آجلاً', money(Math.max(0, avail))), info('مدة السداد', c.paymentTermsDays == null ? `الافتراضية (${c.defaultTermsDays} يوماً)` : `${c.paymentTermsDays} يوماً`),
        info('الحالة', c.status === 'active' ? 'فعّال' : 'موقوف')),
      h('h3', {}, 'أعمار الذمة'),
      h('div.qd-si-head', {}, info('غير مستحق', money(a.current || 0)), info('1–30 يوماً', money(a.d30 || 0)), info('31–60', money(a.d60 || 0)), info('61–90', money(a.d90 || 0)), info('أكثر من 90', money(a.over90 || 0))),
      h('h3', {}, 'المندوب بتواريخه'),
      (c.reps || []).length ? h('table.qd-table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'المندوب'), h('th', {}, 'من'), h('th', {}, 'إلى'))),
        h('tbody', {}, ...c.reps.map((r) => h('tr', {}, h('td', {}, r.name), h('td', {}, r.from), h('td', {}, r.to || 'حتى الآن'))))) : h('p.qd-muted', {}, 'لا مندوب معيَّن.'),
      h('h3', {}, 'آخر الفواتير'),
      (c.invoices || []).length ? h('table.qd-table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'الفاتورة'), h('th', {}, 'التاريخ'), h('th', {}, 'الإجمالي'), h('th', {}, 'الآجل'), h('th', {}, 'الاستحقاق'))),
        h('tbody', {}, ...c.invoices.map((x) => h('tr', {}, h('td', { dir: 'ltr' }, x.number), h('td', {}, x.date), h('td', {}, money(x.total)), h('td', {}, Number(x.credit) ? money(x.credit) : '—'), h('td', {}, x.dueDate || '—')))))
        : h('p.qd-muted', {}, 'لا فواتير مرحّلة.')]);
  }

  async function ask(title, build) {
    return openDialog((panel, close) => {
      const inp = build();
      mount(panel, [h('h2', {}, title), inp.node, h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'إلغاء'),
        h('button.qd-btn-primary', { type: 'button', on: { click: () => close(inp.value()) } }, 'حفظ'))]);
    });
  }

  async function setLimit(c, msg) {
    const v = await ask('حد الائتمان', () => { const i = h('input', { inputmode: 'decimal', value: String(Number(c.creditLimit || 0)), 'aria-label': 'حد الائتمان' });
      return { node: field('الحد بالدينار (صفر: لا آجل)', i), value: () => i.value }; });
    if (v === undefined) return;
    const n = num(v);
    if (!(n >= 0)) { toast('حد غير صحيح', { kind: 'error' }); return; }
    if (await runCommand('credit.set_limit', { party: c.id, limit: n }, { msg, mfa: true })) { toast('حُفظ الحد', { kind: 'success' }); openCard(c.id); }
  }

  async function setTerms(c, msg) {
    const v = await ask('مدة السداد', () => { const i = h('input', { inputmode: 'numeric', value: c.paymentTermsDays == null ? '' : String(c.paymentTermsDays), placeholder: `الافتراضية ${c.defaultTermsDays}`, 'aria-label': 'مدة السداد بالأيام' });
      return { node: field('بالأيام (فارغ: الافتراضية للشركة)', i), value: () => i.value.trim() }; });
    if (v === undefined) return;
    const days = v === '' ? null : num(v);
    if (days !== null && !(Number.isInteger(days) && days >= 0 && days <= 365)) { toast('مدة بين 0 و365 يوماً', { kind: 'error' }); return; }
    const r = await run('credit.set_terms', { party: c.id, days }, msg);
    if (r.ok) { toast('حُفظت مدة السداد', { kind: 'success' }); openCard(c.id); }
  }

  async function assignRep(c, msg) {
    if (!employees) employees = await loadAll('/parties?role=employee').catch(() => []);
    const v = await ask('تعيين مندوب', () => {
      const s = h('select', { 'aria-label': 'المندوب' }, ...partyOptions(employees, '', 'اختر المندوب'));
      const d = h('input', { type: 'date', value: today(), 'aria-label': 'من تاريخ' });
      return { node: h('div', {}, field('المندوب', s), field('من تاريخ', d), h('p.qd-muted', {}, 'يُغلق التعيين السابق قبل هذا التاريخ. والفاتورة تُجمِّد مندوبها عند الترحيل.')), value: () => ({ rep: s.value, from: d.value }) };
    });
    if (!v) return;
    if (!v.rep || !v.from) { toast('اختر المندوب والتاريخ', { kind: 'error' }); return; }
    const r = await run('parties.assign_rep', { customer: c.id, rep: v.rep, from: v.from }, msg);
    if (r.ok) { toast('عُيّن المندوب', { kind: 'success' }); openCard(c.id); }
  }

  if (openParam()) openCard(openParam()); else showList();
});
