// المشتريات — الجزء ب (R6-4 B1–B14):
// 1) أوامر الشراء (purchase-orders): مسودة → اعتماد (بلا قيد/مخزون) → استلام جزئي/كلي أو إغلاق الباقي مع سبب.
// 2) أذونات الاستلام (purchase-receipts): من أمر شراء أو مستقل، ترحيل المخزون والقيد (D مخزون / C لم تُفوتر)، وعكس بالرمز.
// 3) التكاليف الإضافية (landed-costs): ربط 1+ فاتورة مرحّلة، 5 طرق توزيع، الآجل بمورد والنقدي باختياري (B5)، وعكس بالرمز.
// 4) مرتجع المشتريات (purchase-returns): من فاتورة مرحّلة بسعرها وصرفها المجمَّدين، معاينة القيد، وعكس بالرمز.
import { h, mount } from '../dom.js';
import { list, command } from '../api.js';
import { hasAny } from '../state.js';
import { registerPage } from '../router.js';
import { renderTable } from '../components/table.js';
import { openDialog, confirmDialog } from '../components/dialog.js';
import { toast } from '../components/toast.js';
import { errorBox, unknownOutcomeNotice } from '../components/form.js';
import { withSecondFactor } from '../components/second-factor.js';
import { reasonDialog } from '../components/doc-lines.js';
import { pickItems } from '../components/item-picker.js';
import { accountingError } from '../labels.js';
import { icon } from '../icons.js';
import { money, dateOnly, dateTime } from '../format.js';
import { printPurchaseDoc, printMenuItems } from '../print-doc.js';
import { base, loadWarehouses, loadAll, today, qty, num } from './inventory-common.js';
import { searchBar, query, treasuryOptions } from './finance-common.js';

const round3 = (n) => Math.round(n * 1000) / 1000;
const fin = (n) => Number.isFinite(n);
const curName = (c) => (c === 'LYD' ? 'د.ل' : c || 'د.ل');
const BASIS = { official: 'رسمي', market: 'السوق الموازي', actual: 'فعلي' };
const METHODS = { value: 'بالقيمة (افتراضي)', qty: 'بالكمية', weight: 'بالوزن (كجم)', volume: 'بالحجم (م³)', manual: 'يدوي' };

const ST_PO = { draft: ['مسودة', 'qd-chip-warn'], approved: ['معتمد', 'qd-chip-success'], closed: ['مغلق', ''] };
const ST_DOC = { draft: ['مسودة', 'qd-chip-warn'], posted: ['مُرحَّل', 'qd-chip-success'], reversed: ['معكوس', 'qd-chip-danger'] };
const chip = (map, s) => h(`span.qd-chip.${map[s]?.[1] || ''}`, {}, map[s]?.[0] || s);

function hashParams() {
  return new URLSearchParams((window.location.hash.split('?')[1] || ''));
}

function menuButton(label, items, { cls = 'qd-btn-secondary', aria } = {}) {
  const menu = h('div.qd-pi-menu', { role: 'menu' });
  menu.hidden = true;
  const close = () => { menu.hidden = true; document.removeEventListener('click', outside, true); };
  const outside = (e) => { if (!wrap.contains(e.target)) close(); };
  const btn = h(`button.${cls}`, { type: 'button', 'aria-haspopup': 'menu', 'aria-label': aria || undefined, on: { click: () => {
    menu.hidden = !menu.hidden;
    if (!menu.hidden) document.addEventListener('click', outside, true);
  } } }, label);
  mount(menu, items.filter(Boolean).map((it) => h('button.qd-pi-mi', { type: 'button', role: 'menuitem', disabled: it.disabled, title: it.title,
    on: { click: () => { close(); it.onClick?.(); } } }, it.label)));
  const wrap = h('div.qd-pi-menuwrap', {}, btn, menu);
  return wrap;
}

async function execCmd(msg, type, body, { id = 'new', mfa = false, onRetrySuccess } = {}) {
  mount(msg, []);
  const go = () => command(`${base()}/commands/${type}`, body, { intent: `${type}:${id}` });
  const r = mfa ? await withSecondFactor(go) : await go();
  if (r.ok) return r.result?.result || r.result || {};
  if (r.cancelled) return null;
  if (r.unknown) {
    mount(msg, unknownOutcomeNotice(r.retry, { onSuccess: () => { toast('تمّت العملية.'); onRetrySuccess?.(); }, onError: (e) => mount(msg, errorBox(accountingError(e) || e.message)) }));
    return null;
  }
  mount(msg, errorBox(accountingError(r.error) || r.error.message));
  return { error: r.error };
}

// =========================================================================
// 1) أوامر الشراء — purchase-orders (#/purchases/orders)
// =========================================================================
registerPage('purchase-orders', (container) => {
  const canEdit = hasAny(['procurement.order']);
  const page = h('div.qd-page.qd-pi');
  const filters = { status: '', q: '' };
  const msg = h('div');
  let warehouses = []; let suppliers = []; let branches = [];
  let doc = null; let busy = false;
  mount(container, page);

  async function lookups() {
    if (warehouses.length) return;
    const [w, s, b] = await Promise.all([loadWarehouses().catch(() => []), loadAll('/parties?role=supplier').catch(() => []), loadAll('/branches').catch(() => [])]);
    warehouses = w.filter((x) => x.status === 'active');
    suppliers = s;
    branches = b.filter((x) => x.status !== 'inactive');
  }
  const whName = (id) => warehouses.find((w) => w.id === id)?.name || '—';
  const supName = (id) => suppliers.find((s) => s.id === id)?.name || doc?.supplierName || '—';

  function showList() {
    doc = null;
    const tableBox = h('div');
    const chips = h('div.qd-inv-filters', {}, ...[['', 'الكل'], ['draft', 'مسودات'], ['approved', 'معتمدة'], ['closed', 'مغلقة']].map(([k, l]) =>
      h(`button.qd-inv-fchip${filters.status === k ? '.qd-on' : ''}`, { type: 'button', 'aria-pressed': filters.status === k ? 'true' : 'false',
        on: { click: () => { filters.status = k; showList(); } } }, l)));
    mount(page, [
      h('div.qd-inv-head', {}, h('h1', {}, 'أوامر الشراء'),
        h('div.qd-inv-wbtools', {}, canEdit ? h('button.qd-btn-primary.qd-pi-headadd', { type: 'button', on: { click: () => openDoc(null) } }, '+ أمر شراء') : null)),
      chips,
      searchBar(filters, () => showList(), 'بحث برقم الأمر أو المورد'),
      tableBox,
      h('p.qd-muted.qd-inv-note', {}, 'أمر الشراء لا يُنشئ قيداً ولا حركة مخزون. بعد اعتماده يمكنك استلام البضاعة منه جزئياً أو كلياً.'),
      canEdit ? h('button.qd-btn-primary.qd-coa-fab', { type: 'button', on: { click: () => openDoc(null) } }, '+ أمر شراء') : null,
    ]);
    const table = renderTable(tableBox, {
      columns: [
        { key: 'number', label: 'الأمر', render: (o) => (o.number ? h('span.qd-code', { dir: 'ltr' }, o.number) : 'مسودة بلا رقم') },
        { key: 'doc_date', label: 'التاريخ', render: (o) => String(o.doc_date || '').slice(0, 10) },
        { key: 'supplier_name', label: 'المورد', render: (o) => o.supplier_name || '—' },
        { key: 'total_tx', label: 'الإجمالي', render: (o) => (o.total_tx == null ? '—' : `${money(o.total_tx)} ${curName(o.currency)}`) },
        { key: 'status', label: 'الحالة', render: (o) => chip(ST_PO, o.status) },
      ],
      fetchPage: (after) => list(query('/purchase-orders', filters, { status: filters.status }), { after }),
      emptyTitle: 'لا أوامر شراء هنا',
      emptyMessage: canEdit ? 'ابدأ بـ«+ أمر شراء».' : undefined,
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
    try {
      await lookups();
      if (id) {
        const d = await list(`${base()}/purchase-orders/${id}`);
        doc = {
          id: d.id, version: d.version, status: d.status, number: d.number, warehouse: d.warehouse_id, branch: d.branch_id,
          supplier: d.supplier_id || '', supplierName: d.supplier_name, date: String(d.doc_date).slice(0, 10),
          expected: d.expected_date ? String(d.expected_date).slice(0, 10) : '', currency: d.currency || 'LYD',
          basis: d.rate_basis || 'official', rate: d.draft_rate != null ? Number(d.draft_rate) : NaN, note: d.note || '',
          closeReason: d.close_reason, receipts: d.receipts || [],
          lines: (d.lines || []).map((l) => ({
            line_no: l.line_no, variant: l.variant, unit: l.unit || null, unitName: l.unit_name || l.base_unit,
            name: l.product_name, label: l.label, qty: Number(l.qty || 0), received: Number(l.received_qty || 0),
            price: Number(l.price || 0), discount: Number(l.discount || 0), note: l.note || '',
          })),
        };
      } else {
        const w = warehouses[0];
        doc = {
          id: null, version: null, status: 'draft', number: null, warehouse: w?.id || '', branch: w?.home_branch_id || branches[0]?.id || '',
          supplier: '', date: today(), expected: '', currency: 'LYD', basis: 'official', rate: NaN, note: '', receipts: [], lines: [],
        };
      }
    } catch (err) { mount(page, [h('button.qd-link-btn', { type: 'button', on: { click: showList } }, '‹ أوامر الشراء'), errorBox(err.message)]); return; }
    mount(msg, []);
    paint();
  }

  function paint() {
    if (!doc) return;
    const ro = doc.status !== 'draft' || !canEdit;
    const total = round3(doc.lines.reduce((a, l) => a + Math.max(0, round3((l.qty || 0) * (l.price || 0) - (l.discount || 0))), 0));
    const printItems = printMenuItems((k) => doPrint(k, total), { a4Label: 'أمر شراء A4', showNoPrice: true });
    const field = (label, input) => h('label.qd-inv-field', {}, h('span', {}, label), input);

    const actions = [];
    if (doc.status === 'draft' && canEdit) {
      if (doc.id) actions.push(h('button.qd-btn-danger.qd-pi-sec', { type: 'button', disabled: busy, on: { click: remove } }, 'حذف'));
      actions.push(h('button.qd-btn-secondary', { type: 'button', disabled: busy, on: { click: save } }, 'حفظ'));
      actions.push(h('button.qd-btn-primary', { type: 'button', disabled: busy || !doc.supplier || !doc.lines.length, on: { click: approve } }, 'اعتماد الأمر'));
    } else if (doc.status === 'approved' && canEdit) {
      actions.push(h('button.qd-btn-primary', { type: 'button', disabled: busy, on: { click: () => { window.location.hash = `#/purchases/receipts?order=${doc.id}`; } } }, 'استلام بضاعة'));
      actions.push(h('button.qd-btn-secondary', { type: 'button', disabled: busy, on: { click: closePo } }, 'إغلاق الباقي'));
    }

    mount(page, [
      h('button.qd-link-btn.qd-inv-back', { type: 'button', on: { click: showList } }, '‹ أوامر الشراء'),
      h('section.qd-card.qd-inv-wb.qd-pi-wb', {},
        h('div.qd-pi-bar', {},
          h('div.qd-pi-ttl', {}, h('b', {}, 'أمر شراء'), chip(ST_PO, doc.status), doc.number ? h('span.qd-code', { dir: 'ltr' }, doc.number) : null),
          h('div.qd-pi-tools', {},
            doc.receipts.length ? h('button.qd-btn-secondary', { type: 'button', on: { click: () => { window.location.hash = `#/purchases/receipts?open=${doc.receipts[0].id}`; } } }, `الاستلام (${doc.receipts.length})`) : null,
            menuButton(h('span', {}, icon('printer', { size: 16 }), ' طباعة ▾'), printItems, { aria: 'طباعة' }),
            ...actions)),
        h('div.qd-pi-hdr', {},
          field('المورد *', h('select', { disabled: ro, 'aria-label': 'المورد', on: { change: (e) => { doc.supplier = e.target.value; paint(); } } },
            h('option', { value: '', selected: !doc.supplier }, 'اختر المورد'),
            ...suppliers.map((s) => h('option', { value: s.id, selected: doc.supplier === s.id }, s.name)))),
          field('التاريخ', h('input', { type: 'date', value: doc.date, disabled: ro, on: { change: (e) => { doc.date = e.target.value; } } })),
          field('تاريخ التسليم المتوقع', h('input', { type: 'date', value: doc.expected, disabled: ro, on: { change: (e) => { doc.expected = e.target.value; } } })),
          field('المخزن *', h('select', { disabled: ro, 'aria-label': 'المخزن', on: { change: (e) => { doc.warehouse = e.target.value; const w = warehouses.find((x) => x.id === doc.warehouse); if (w?.home_branch_id) doc.branch = w.home_branch_id; } } },
            ...warehouses.map((w) => h('option', { value: w.id, selected: doc.warehouse === w.id }, w.name)))),
          field('العملة', h('select', { disabled: ro, 'aria-label': 'العملة', on: { change: (e) => { doc.currency = e.target.value; paint(); } } },
            ...['LYD', 'USD', 'EUR'].map((c) => h('option', { value: c, selected: doc.currency === c }, curName(c))))),
          field('ملاحظة', h('input', { value: doc.note, maxlength: 300, disabled: ro, placeholder: 'ملاحظات الأمر', on: { input: (e) => { doc.note = e.target.value; } } }))),
        h('div.qd-pi-tabbody', {},
          !ro ? h('div.qd-pi-linetools', {}, h('button.qd-btn-secondary.qd-inv-mini', { type: 'button', on: { click: addItems } }, '+ اختيار أصناف')) : null,
          h('div.qd-table-wrap', {}, h('table.qd-table.qd-inv-lines', {},
            h('thead', {}, h('tr', {}, h('th', {}, 'م'), h('th', {}, 'الصنف'), h('th', {}, 'الكمية'), doc.status !== 'draft' ? h('th', {}, 'المستلم') : null, h('th', {}, 'السعر'), h('th', {}, 'الخصم'), h('th', {}, 'الإجمالي'), !ro ? h('th', {}, '') : null)),
            h('tbody', {}, ...doc.lines.map((l, i) => h('tr', {},
              h('td', {}, String(i + 1)),
              h('td', {}, l.label ? `${l.name} — ${l.label}` : l.name),
              h('td', {}, ro ? qty(l.qty) : h('input.qd-inv-num', { inputmode: 'decimal', dir: 'ltr', value: String(l.qty), 'aria-label': 'الكمية', on: { change: (e) => { l.qty = num(e.target.value) || 0; paint(); } } })),
              doc.status !== 'draft' ? h('td', {}, `${qty(l.received)} / ${qty(l.qty)}`) : null,
              h('td', {}, ro ? money(l.price) : h('input.qd-inv-num', { inputmode: 'decimal', dir: 'ltr', value: String(l.price), 'aria-label': 'السعر', on: { change: (e) => { l.price = num(e.target.value) || 0; paint(); } } })),
              h('td', {}, ro ? money(l.discount) : h('input.qd-inv-num', { inputmode: 'decimal', dir: 'ltr', value: String(l.discount), 'aria-label': 'الخصم', on: { change: (e) => { l.discount = num(e.target.value) || 0; paint(); } } })),
              h('td', {}, h('b', {}, money(round3((l.qty || 0) * (l.price || 0) - (l.discount || 0))))),
              !ro ? h('td', {}, h('button.qd-link-btn', { type: 'button', on: { click: () => { doc.lines.splice(i, 1); paint(); } } }, '✕')) : null))))),
          doc.closeReason ? h('p.qd-muted.qd-inv-note', {}, `سبب الإغلاق: ${doc.closeReason}`) : null),
        msg,
        h('div.qd-inv-wbfoot', {},
          h('div', {}, h('span.qd-muted', {}, 'عدد البنود '), h('b', {}, String(doc.lines.length))),
          h('div.qd-muted', {}, 'لا يُنشئ قيداً ولا حركة مخزون.'),
          h('div.qd-inv-total', {}, h('span', {}, 'الإجمالي'), h('b', {}, `${money(total)} ${curName(doc.currency)}`))))]);
  }

  async function addItems() {
    const got = await pickItems({ title: 'أصناف أمر الشراء', warehouse: doc.warehouse });
    for (const g of got) doc.lines.push({ variant: g.variant.id, unit: null, unitName: g.item.base_unit, name: g.item.name, label: g.variant.label, qty: g.qty || 1, received: 0, price: 0, discount: 0, note: '' });
    if (got.length) paint();
  }

  async function save() {
    busy = true; paint();
    const res = await execCmd(msg, 'po.save', {
      ...(doc.id ? { order: doc.id, version: doc.version } : {}),
      branch: doc.branch, warehouse: doc.warehouse, ...(doc.supplier ? { supplier: doc.supplier } : {}),
      date: doc.date, ...(doc.expected ? { expected_date: doc.expected } : {}), currency: doc.currency,
      ...(doc.note.trim() ? { note: doc.note.trim() } : {}),
      lines: doc.lines.map((l) => ({ variant: l.variant, ...(l.unit ? { unit: l.unit } : {}), qty: l.qty, price: l.price, ...(l.discount > 0 ? { discount: l.discount } : {}) })),
    }, { id: doc.id || 'new', onRetrySuccess: () => showList() });
    busy = false;
    if (res && !res.error) { doc.id = res.id; doc.version = res.version ?? (doc.version || 0) + 1; toast('حُفظ أمر الشراء.', { kind: 'success' }); }
    paint();
    return Boolean(res && !res.error);
  }

  async function approve() {
    if (!(await confirmDialog({ title: 'اعتماد أمر الشراء', message: 'يُجمّد الأمر ويأخذ رقماً رسمياً لبدء الاستلام منه.', confirmLabel: 'اعتماد' }))) return;
    if (!(await save())) return;
    busy = true; paint();
    const res = await execCmd(msg, 'po.approve', { order: doc.id, version: doc.version }, { id: doc.id });
    busy = false;
    if (res && !res.error) { toast('اعتُمد أمر الشراء.', { kind: 'success' }); openDoc(doc.id); } else paint();
  }

  async function closePo() {
    const why = await reasonDialog({ title: 'إغلاق باقي أمر الشراء', message: 'يُغلق الأمر نهائياً ولن يقبل استلاماً إضافياً. اكتب السبب.', confirmLabel: 'إغلاق' });
    if (!why) return;
    busy = true; paint();
    const res = await execCmd(msg, 'po.close', { order: doc.id, version: doc.version, reason: why }, { id: doc.id });
    busy = false;
    if (res && !res.error) { toast('أُغلق أمر الشراء.', { kind: 'success' }); openDoc(doc.id); } else paint();
  }

  async function remove() {
    if (!(await confirmDialog({ title: 'حذف مسودة الأمر', message: 'تُحذف المسودة نهائياً.', confirmLabel: 'حذف', danger: true }))) return;
    busy = true; paint();
    const res = await execCmd(msg, 'po.delete', { order: doc.id, version: doc.version }, { id: doc.id });
    busy = false;
    if (res && !res.error) { toast('حُذفت المسودة.'); showList(); } else paint();
  }

  function doPrint(kind, total) {
    const priced = kind !== 'grn';
    printPurchaseDoc({
      kind, title: priced ? 'أمر شراء' : 'أمر شراء (بدون أسعار)', statusChip: chip(ST_PO, doc.status),
      meta: [['الرقم', doc.number || 'مسودة'], ['التاريخ', doc.date], ['المورد', supName(doc.supplier)], ['المخزن', whName(doc.warehouse)], ['العملة', curName(doc.currency)]],
      head: priced ? ['م', 'الصنف', 'الكمية', 'السعر', 'الخصم', 'الإجمالي'] : ['م', 'الصنف', 'الكمية'],
      rows: doc.lines.map((l, i) => (priced ? [i + 1, l.name, qty(l.qty), money(l.price), money(l.discount), money(round3(l.qty * l.price - l.discount))] : [i + 1, l.name, qty(l.qty)])),
      sums: priced ? h('div.qd-pi-psum', {}, h('b', {}, `الإجمالي ${money(total)} ${curName(doc.currency)}`)) : null,
    });
  }

  const qs = hashParams();
  if (qs.get('open')) openDoc(qs.get('open'));
  else showList();
});

// =========================================================================
// 2) أذونات الاستلام — purchase-receipts (#/purchases/receipts)
// =========================================================================
registerPage('purchase-receipts', (container) => {
  const canEdit = hasAny(['procurement.receive']);
  const page = h('div.qd-page.qd-pi');
  const filters = { status: '', q: '' };
  const msg = h('div');
  let warehouses = []; let suppliers = []; let branches = [];
  let doc = null; let busy = false;
  mount(container, page);

  async function lookups() {
    if (warehouses.length) return;
    const [w, s, b] = await Promise.all([loadWarehouses().catch(() => []), loadAll('/parties?role=supplier').catch(() => []), loadAll('/branches').catch(() => [])]);
    warehouses = w.filter((x) => x.status === 'active');
    suppliers = s;
    branches = b.filter((x) => x.status !== 'inactive');
  }
  const whName = (id) => warehouses.find((w) => w.id === id)?.name || '—';
  const supName = (id) => suppliers.find((s) => s.id === id)?.name || doc?.supplierName || '—';

  function showList() {
    doc = null;
    const tableBox = h('div');
    const chips = h('div.qd-inv-filters', {}, ...[['', 'الكل'], ['draft', 'مسودات'], ['posted', 'مُرحَّلة'], ['reversed', 'معكوسة']].map(([k, l]) =>
      h(`button.qd-inv-fchip${filters.status === k ? '.qd-on' : ''}`, { type: 'button', on: { click: () => { filters.status = k; showList(); } } }, l)));
    mount(page, [
      h('div.qd-inv-head', {}, h('h1', {}, 'أذونات الاستلام'),
        h('div.qd-inv-wbtools', {}, canEdit ? h('button.qd-btn-primary.qd-pi-headadd', { type: 'button', on: { click: () => openDoc(null) } }, '+ أذن استلام') : null)),
      chips,
      searchBar(filters, () => showList(), 'بحث برقم الاستلام أو المورد'),
      tableBox,
      h('p.qd-muted.qd-inv-note', {}, 'ترحيل أذن الاستلام يُدخل البضاعة المخزون ويقيّدها في حساب «بضاعة مستلمة لم تُفوتر» حتى تصل الفاتورة.'),
      canEdit ? h('button.qd-btn-primary.qd-coa-fab', { type: 'button', on: { click: () => openDoc(null) } }, '+ أذن استلام') : null,
    ]);
    const table = renderTable(tableBox, {
      columns: [
        { key: 'number', label: 'الاستلام', render: (o) => (o.number ? h('span.qd-code', { dir: 'ltr' }, o.number) : 'مسودة بلا رقم') },
        { key: 'doc_date', label: 'التاريخ', render: (o) => String(o.doc_date || '').slice(0, 10) },
        { key: 'supplier_name', label: 'المورد', render: (o) => o.supplier_name || '—' },
        { key: 'total_base', label: 'القيمة (د.ل)', render: (o) => (o.total_base == null ? '—' : `${money(o.total_base)} د.ل`) },
        { key: 'status', label: 'الحالة', render: (o) => chip(ST_DOC, o.status) },
      ],
      fetchPage: (after) => list(query('/purchase-receipts', filters, { status: filters.status }), { after }),
      emptyTitle: 'لا أذونات استلام هنا',
      emptyMessage: canEdit ? 'أنشئ أذن استلام مستقلاً أو من أمر شراء معتمد.' : undefined,
    });
    tableBox.addEventListener('click', (e) => {
      const tr = e.target.closest('tbody tr');
      if (!tr) return;
      const row = table.getRows()[Array.from(tr.parentNode.children).indexOf(tr)];
      if (row) openDoc(row.id);
    });
  }

  async function openDoc(id, { fromOrderId = null } = {}) {
    mount(page, h('div.qd-loading', {}, 'تحميل...'));
    try {
      await lookups();
      if (id) {
        const d = await list(`${base()}/purchase-receipts/${id}`);
        doc = {
          id: d.id, version: d.version, status: d.status, number: d.number, order: d.order_id || null, orderNumber: d.order_number || null,
          warehouse: d.warehouse_id, branch: d.branch_id, supplier: d.supplier_id || '', supplierName: d.supplier_name,
          date: String(d.doc_date).slice(0, 10), currency: d.currency || 'LYD', basis: d.rate_basis || 'official',
          rate: d.rate != null ? Number(d.rate) : NaN, totalBase: d.total_base, note: d.note || '',
          lines: (d.lines || []).map((l) => ({
            line_no: l.line_no, order_line: l.order_line_no || null, variant: l.variant, unit: l.unit || null, unitName: l.unit_name || l.base_unit,
            name: l.product_name, label: l.label, qty: Number(l.qty || 0), bonus: Number(l.bonus || 0), price: Number(l.price || 0),
            discount: Number(l.discount || 0), invoiced: Number(l.invoiced_qty || 0),
          })),
        };
      } else if (fromOrderId) {
        const po = await list(`${base()}/purchase-orders/${fromOrderId}`);
        doc = {
          id: null, version: null, status: 'draft', number: null, order: po.id, orderNumber: po.number,
          warehouse: po.warehouse_id, branch: po.branch_id, supplier: po.supplier_id || '', supplierName: po.supplier_name,
          date: today(), currency: po.currency || 'LYD', basis: po.rate_basis || 'official', rate: NaN, note: '',
          lines: (po.lines || []).filter((l) => Number(l.qty) - Number(l.received_qty || 0) > 0).map((l) => ({
            order_line: l.line_no, variant: l.variant, unit: l.unit || null, unitName: l.unit_name || l.base_unit,
            name: l.product_name, label: l.label, qty: round3(Number(l.qty) - Number(l.received_qty || 0)), bonus: 0,
            price: Number(l.price || 0), discount: Number(l.discount || 0), invoiced: 0,
          })),
        };
      } else {
        const w = warehouses[0];
        doc = {
          id: null, version: null, status: 'draft', number: null, order: null, orderNumber: null,
          warehouse: w?.id || '', branch: w?.home_branch_id || branches[0]?.id || '',
          supplier: '', date: today(), currency: 'LYD', basis: 'official', rate: NaN, note: '', lines: [],
        };
      }
    } catch (err) { mount(page, [h('button.qd-link-btn', { type: 'button', on: { click: showList } }, '‹ أذونات الاستلام'), errorBox(err.message)]); return; }
    mount(msg, []);
    paint();
  }

  function paint() {
    if (!doc) return;
    const ro = doc.status !== 'draft' || !canEdit;
    const total = round3(doc.lines.reduce((a, l) => a + Math.max(0, round3((l.qty || 0) * (l.price || 0) - (l.discount || 0))), 0));
    const printItems = printMenuItems((k) => doPrint(k, total), { a4Label: 'أذن استلام A4', showNoPrice: true });
    const field = (label, input) => h('label.qd-inv-field', {}, h('span', {}, label), input);

    const actions = [];
    if (doc.status === 'draft' && canEdit) {
      if (doc.id) actions.push(h('button.qd-btn-danger.qd-pi-sec', { type: 'button', disabled: busy, on: { click: remove } }, 'حذف'));
      actions.push(h('button.qd-btn-secondary', { type: 'button', disabled: busy, on: { click: save } }, 'حفظ'));
      actions.push(h('button.qd-btn-primary', { type: 'button', disabled: busy || !doc.supplier || !doc.lines.length, on: { click: post } }, 'ترحيل الاستلام'));
    } else if (doc.status === 'posted' && canEdit) {
      actions.push(h('button.qd-btn-danger', { type: 'button', disabled: busy, on: { click: reverse } }, 'عكس الاستلام'));
    }

    mount(page, [
      h('button.qd-link-btn.qd-inv-back', { type: 'button', on: { click: showList } }, '‹ أذونات الاستلام'),
      h('section.qd-card.qd-inv-wb.qd-pi-wb', {},
        h('div.qd-pi-bar', {},
          h('div.qd-pi-ttl', {}, h('b', {}, 'أذن استلام بضاعة'), chip(ST_DOC, doc.status),
            doc.number ? h('span.qd-code', { dir: 'ltr' }, doc.number) : null,
            doc.orderNumber ? h('span.qd-chip', {}, `من أمر ${doc.orderNumber}`) : null),
          h('div.qd-pi-tools', {},
            doc.order ? h('button.qd-btn-secondary', { type: 'button', on: { click: () => { window.location.hash = `#/purchases/orders?open=${doc.order}`; } } }, 'فتح أمر الشراء') : null,
            menuButton(h('span', {}, icon('printer', { size: 16 }), ' طباعة ▾'), printItems, { aria: 'طباعة' }),
            ...actions)),
        h('div.qd-pi-hdr', {},
          field('المورد *', h('select', { disabled: ro || Boolean(doc.order), 'aria-label': 'المورد', on: { change: (e) => { doc.supplier = e.target.value; paint(); } } },
            h('option', { value: '', selected: !doc.supplier }, 'اختر المورد'),
            ...suppliers.map((s) => h('option', { value: s.id, selected: doc.supplier === s.id }, s.name)))),
          field('التاريخ', h('input', { type: 'date', value: doc.date, disabled: ro, on: { change: (e) => { doc.date = e.target.value; } } })),
          field('المخزن *', h('select', { disabled: ro, 'aria-label': 'المخزن', on: { change: (e) => { doc.warehouse = e.target.value; const w = warehouses.find((x) => x.id === doc.warehouse); if (w?.home_branch_id) doc.branch = w.home_branch_id; } } },
            ...warehouses.map((w) => h('option', { value: w.id, selected: doc.warehouse === w.id }, w.name)))),
          field('العملة', h('select', { disabled: ro || Boolean(doc.order), 'aria-label': 'العملة', on: { change: (e) => { doc.currency = e.target.value; paint(); } } },
            ...['LYD', 'USD', 'EUR'].map((c) => h('option', { value: c, selected: doc.currency === c }, curName(c))))),
          doc.currency !== 'LYD' ? field('أساس الصرف', h('select', { disabled: ro, on: { change: (e) => { doc.basis = e.target.value; paint(); } } },
            ...Object.entries(BASIS).map(([k, l]) => h('option', { value: k, selected: doc.basis === k }, l)))) : null,
          field('ملاحظة', h('input', { value: doc.note, maxlength: 300, disabled: ro, on: { input: (e) => { doc.note = e.target.value; } } }))),
        h('div.qd-pi-tabbody', {},
          !ro && !doc.order ? h('div.qd-pi-linetools', {}, h('button.qd-btn-secondary.qd-inv-mini', { type: 'button', on: { click: addItems } }, '+ اختيار أصناف')) : null,
          h('div.qd-table-wrap', {}, h('table.qd-table.qd-inv-lines', {},
            h('thead', {}, h('tr', {}, h('th', {}, 'م'), h('th', {}, 'الصنف'), h('th', {}, 'الكمية المستلمة'), h('th', {}, 'السعر'), h('th', {}, 'الإجمالي'), doc.status === 'posted' ? h('th', {}, 'المفوتر') : null, !ro ? h('th', {}, '') : null)),
            h('tbody', {}, ...doc.lines.map((l, i) => h('tr', {},
              h('td', {}, String(i + 1)),
              h('td', {}, l.label ? `${l.name} — ${l.label}` : l.name),
              h('td', {}, ro ? qty(l.qty) : h('input.qd-inv-num', { inputmode: 'decimal', dir: 'ltr', value: String(l.qty), 'aria-label': 'الكمية', on: { change: (e) => { l.qty = num(e.target.value) || 0; paint(); } } })),
              h('td', {}, ro ? money(l.price) : h('input.qd-inv-num', { inputmode: 'decimal', dir: 'ltr', value: String(l.price), 'aria-label': 'السعر', on: { change: (e) => { l.price = num(e.target.value) || 0; paint(); } } })),
              h('td', {}, h('b', {}, money(round3((l.qty || 0) * (l.price || 0) - (l.discount || 0))))),
              doc.status === 'posted' ? h('td', {}, `${qty(l.invoiced)} / ${qty(l.qty)}`) : null,
              !ro ? h('td', {}, h('button.qd-link-btn', { type: 'button', on: { click: () => { doc.lines.splice(i, 1); paint(); } } }, '✕')) : null))))),
          h('div.qd-inv-je', {}, h('h3', {}, 'معاينة القيد المحاسبي'),
            h('table.qd-table', {},
              h('thead', {}, h('tr', {}, h('th', {}, 'الحساب'), h('th', {}, 'مدين'), h('th', {}, 'دائن'))),
              h('tbody', {},
                h('tr', {}, h('td', {}, 'المخزون'), h('td', {}, money(total)), h('td', {}, '—')),
                h('tr', {}, h('td', {}, 'بضاعة مستلمة لم تُفوتر (GRNI)'), h('td', {}, '—'), h('td', {}, money(total))))))),
        msg,
        h('div.qd-inv-wbfoot', {},
          h('div', {}, h('span.qd-muted', {}, 'عدد البنود '), h('b', {}, String(doc.lines.length))),
          h('div.qd-inv-total', {}, h('span', {}, 'الإجمالي'), h('b', {}, `${money(total)} ${curName(doc.currency)}`))))]);
  }

  async function addItems() {
    const got = await pickItems({ title: 'أصناف أذن الاستلام', warehouse: doc.warehouse });
    for (const g of got) doc.lines.push({ order_line: null, variant: g.variant.id, unit: null, unitName: g.item.base_unit, name: g.item.name, label: g.variant.label, qty: g.qty || 1, bonus: 0, price: 0, discount: 0, invoiced: 0 });
    if (got.length) paint();
  }

  async function save() {
    busy = true; paint();
    const res = await execCmd(msg, 'gr.save', {
      ...(doc.id ? { receipt: doc.id, version: doc.version } : {}),
      branch: doc.branch, warehouse: doc.warehouse, ...(doc.supplier ? { supplier: doc.supplier } : {}),
      ...(doc.order ? { order: doc.order } : {}), date: doc.date, currency: doc.currency,
      ...(doc.currency !== 'LYD' ? { rate_basis: doc.basis } : {}),
      ...(doc.note.trim() ? { note: doc.note.trim() } : {}),
      lines: doc.lines.map((l) => ({
        variant: l.variant, ...(l.unit ? { unit: l.unit } : {}), qty: l.qty, price: l.price,
        ...(l.order_line ? { order_line: l.order_line } : {}),
      })),
    }, { id: doc.id || 'new', onRetrySuccess: () => showList() });
    busy = false;
    if (res && !res.error) { doc.id = res.id; doc.version = res.version ?? (doc.version || 0) + 1; toast('حُفظ أذن الاستلام.', { kind: 'success' }); }
    paint();
    return Boolean(res && !res.error);
  }

  async function post() {
    if (!(await confirmDialog({ title: 'ترحيل أذن الاستلام', message: 'تدخل البضاعة المخزون ويُرحَّل قيد الاستلام.', confirmLabel: 'ترحيل' }))) return;
    if (!(await save())) return;
    busy = true; paint();
    const res = await execCmd(msg, 'gr.post', { receipt: doc.id, version: doc.version }, { id: doc.id });
    busy = false;
    if (res && !res.error) { toast('رُحّل أذن الاستلام.', { kind: 'success' }); openDoc(doc.id); } else paint();
  }

  async function reverse() {
    const why = await reasonDialog({ title: 'عكس أذن الاستلام', message: 'تخرج البضاعة من المخزون ويُعكس قيد الاستلام. يلزم التحقق الثنائي.', confirmLabel: 'عكس', danger: true });
    if (!why) return;
    busy = true; paint();
    const res = await execCmd(msg, 'gr.reverse', { receipt: doc.id, version: doc.version, reason: why }, { id: doc.id, mfa: true });
    busy = false;
    if (res && !res.error) { toast('عُكس أذن الاستلام.', { kind: 'success' }); openDoc(doc.id); } else paint();
  }

  async function remove() {
    if (!(await confirmDialog({ title: 'حذف مسودة الاستلام', message: 'تُحذف المسودة نهائياً.', confirmLabel: 'حذف', danger: true }))) return;
    busy = true; paint();
    const res = await execCmd(msg, 'gr.delete', { receipt: doc.id, version: doc.version }, { id: doc.id });
    busy = false;
    if (res && !res.error) { toast('حُذفت المسودة.'); showList(); } else paint();
  }

  function doPrint(kind, total) {
    const priced = kind !== 'grn';
    printPurchaseDoc({
      kind, title: 'أذن استلام بضاعة', statusChip: chip(ST_DOC, doc.status),
      meta: [['الرقم', doc.number || 'مسودة'], ['التاريخ', doc.date], ['المورد', supName(doc.supplier)], ['المخزن', whName(doc.warehouse)]],
      head: priced ? ['م', 'الصنف', 'الكمية', 'السعر', 'الإجمالي'] : ['م', 'الصنف', 'الكمية', 'المخزن'],
      rows: doc.lines.map((l, i) => (priced ? [i + 1, l.name, qty(l.qty), money(l.price), money(round3(l.qty * l.price))] : [i + 1, l.name, qty(l.qty), whName(doc.warehouse)])),
      sums: priced ? h('div.qd-pi-psum', {}, h('b', {}, `الإجمالي ${money(total)} ${curName(doc.currency)}`)) : null,
      signs: kind === 'grn' ? h('div.qd-pi-psign', {}, h('div', {}, 'المستلم: ____________'), h('div', {}, 'أمين المخزن: ____________')) : null,
    });
  }

  const qs = hashParams();
  if (qs.get('open')) openDoc(qs.get('open'));
  else if (qs.get('order')) openDoc(null, { fromOrderId: qs.get('order') });
  else showList();
});

// =========================================================================
// 3) التكاليف الإضافية — landed-costs (#/purchases/landed-costs)
// =========================================================================
registerPage('landed-costs', (container) => {
  const canEdit = hasAny(['procurement.landed_cost']);
  const page = h('div.qd-page.qd-pi');
  const filters = { status: '', q: '', from: '', to: '' };
  const msg = h('div');
  let branches = []; let suppliers = []; let treasuries = []; let costTypes = []; let postedInvoices = [];
  let doc = null; let busy = false;
  mount(container, page);

  async function lookups() {
    if (branches.length) return;
    const [b, s, t, ct, invs] = await Promise.all([
      loadAll('/branches').catch(() => []), loadAll('/parties?role=supplier').catch(() => []),
      loadAll('/treasuries').catch(() => []), loadAll('/landed-cost-types').catch(() => []),
      loadAll('/purchase-invoices?status=posted').catch(() => []),
    ]);
    branches = b.filter((x) => x.status !== 'inactive');
    suppliers = s;
    treasuries = t.filter((x) => x.status !== 'inactive');
    costTypes = ct;
    postedInvoices = invs;
  }

  function showList() {
    doc = null;
    const tableBox = h('div');
    const chips = h('div.qd-inv-filters', {}, ...[['', 'الكل'], ['draft', 'مسودات'], ['posted', 'مُرحَّلة'], ['reversed', 'معكوسة']].map(([k, l]) =>
      h(`button.qd-inv-fchip${filters.status === k ? '.qd-on' : ''}`, { type: 'button', on: { click: () => { filters.status = k; showList(); } } }, l)));
    mount(page, [
      h('div.qd-inv-head', {}, h('h1', {}, 'التكاليف الإضافية (IAS 2)'),
        h('div.qd-inv-wbtools', {}, canEdit ? h('button.qd-btn-primary.qd-pi-headadd', { type: 'button', on: { click: () => openDoc(null) } }, '+ سند تكاليف إضافية') : null)),
      chips,
      searchBar(filters, () => showList(), 'بحث برقم السند أو الملاحظة'),
      tableBox,
      h('p.qd-muted.qd-inv-note', {}, 'تُرسمل التكاليف المؤهلة (جمارك، شحن، تخليص، مناولة) على المخزون بخمس طرق توزيع، ويُرحَّل نصيب المباع تلقائياً إلى تكلفة المبيعات.'),
      canEdit ? h('button.qd-btn-primary.qd-coa-fab', { type: 'button', on: { click: () => openDoc(null) } }, '+ سند تكاليف') : null,
    ]);
    const table = renderTable(tableBox, {
      columns: [
        { key: 'number', label: 'السند', render: (o) => (o.number ? h('span.qd-code', { dir: 'ltr' }, o.number) : 'مسودة بلا رقم') },
        { key: 'doc_date', label: 'التاريخ', render: (o) => String(o.doc_date || '').slice(0, 10) },
        { key: 'total_base', label: 'الإجمالي (د.ل)', render: (o) => (o.total_base == null ? '—' : `${money(o.total_base)} د.ل`) },
        { key: 'status', label: 'الحالة', render: (o) => chip(ST_DOC, o.status) },
      ],
      fetchPage: (after) => list(query('/landed-costs', filters, { status: filters.status }), { after }),
      emptyTitle: 'لا سندات تكاليف إضافية هنا',
      emptyMessage: canEdit ? 'ابدأ بـ«+ سند تكاليف إضافية» واربِطه بفاتورة شراء مُرحَّلة أو أكثر.' : undefined,
    });
    tableBox.addEventListener('click', (e) => {
      const tr = e.target.closest('tbody tr');
      if (!tr) return;
      const row = table.getRows()[Array.from(tr.parentNode.children).indexOf(tr)];
      if (row) openDoc(row.id);
    });
  }

  async function openDoc(id, { preInvoice = null } = {}) {
    mount(page, h('div.qd-loading', {}, 'تحميل...'));
    try {
      await lookups();
      if (id) {
        const d = await list(`${base()}/landed-costs/${id}`);
        doc = {
          id: d.id, version: d.version, status: d.status, number: d.number, branch: d.branch_id,
          date: String(d.doc_date).slice(0, 10), note: d.note || '', totalBase: d.total_base,
          invoices: (d.invoices || []).map((x) => x.id),
          lines: (d.lines || []).map((l) => ({
            cost_type: l.cost_type, party: l.party_id || '', settlement: l.settlement || 'credit', treasury: l.treasury_id || '',
            currency: l.currency || 'LYD', rate_basis: l.rate_basis || 'official', rate: l.rate != null ? Number(l.rate) : NaN,
            amount: Number(l.amount || 0), method: l.method || 'value', manual: l.manual || [], note: l.note || '',
          })),
          allocations: d.allocations || [],
        };
      } else {
        doc = {
          id: null, version: null, status: 'draft', number: null, branch: branches[0]?.id || '',
          date: today(), note: '', invoices: preInvoice ? [preInvoice] : [],
          lines: [{ cost_type: 'freight', party: '', settlement: 'credit', treasury: '', currency: 'LYD', rate_basis: 'official', rate: NaN, amount: 0, method: 'value', manual: [], note: '' }],
          allocations: [],
        };
      }
    } catch (err) { mount(page, [h('button.qd-link-btn', { type: 'button', on: { click: showList } }, '‹ التكاليف الإضافية'), errorBox(err.message)]); return; }
    mount(msg, []);
    paint();
  }

  function paint() {
    if (!doc) return;
    const ro = doc.status !== 'draft' || !canEdit;
    const total = round3(doc.lines.reduce((a, l) => a + (Number(l.amount) || 0), 0));
    const printItems = printMenuItems((k) => doPrint(k, total), { a4Label: 'سند تكاليف A4', showNoPrice: false });
    const field = (label, input) => h('label.qd-inv-field', {}, h('span', {}, label), input);

    const actions = [];
    if (doc.status === 'draft' && canEdit) {
      if (doc.id) actions.push(h('button.qd-btn-danger.qd-pi-sec', { type: 'button', disabled: busy, on: { click: remove } }, 'حذف'));
      actions.push(h('button.qd-btn-secondary', { type: 'button', disabled: busy, on: { click: save } }, 'حفظ'));
      actions.push(h('button.qd-btn-primary', { type: 'button', disabled: busy || !doc.invoices.length || !doc.lines.length, on: { click: post } }, 'ترحيل التكاليف'));
    } else if (doc.status === 'posted' && canEdit) {
      actions.push(h('button.qd-btn-danger', { type: 'button', disabled: busy, on: { click: reverse } }, 'عكس السند'));
    }

    mount(page, [
      h('button.qd-link-btn.qd-inv-back', { type: 'button', on: { click: showList } }, '‹ التكاليف الإضافية'),
      h('section.qd-card.qd-inv-wb.qd-pi-wb', {},
        h('div.qd-pi-bar', {},
          h('div.qd-pi-ttl', {}, h('b', {}, 'سند تكاليف إضافية'), chip(ST_DOC, doc.status), doc.number ? h('span.qd-code', { dir: 'ltr' }, doc.number) : null),
          h('div.qd-pi-tools', {},
            menuButton(h('span', {}, icon('printer', { size: 16 }), ' طباعة ▾'), printItems, { aria: 'طباعة' }),
            ...actions)),
        h('div.qd-pi-hdr', {},
          field('الفرع *', h('select', { disabled: ro, on: { change: (e) => { doc.branch = e.target.value; paint(); } } },
            ...branches.map((b) => h('option', { value: b.id, selected: doc.branch === b.id }, b.name)))),
          field('التاريخ', h('input', { type: 'date', value: doc.date, disabled: ro, on: { change: (e) => { doc.date = e.target.value; } } })),
          field('ملاحظة', h('input', { value: doc.note, maxlength: 300, disabled: ro, on: { input: (e) => { doc.note = e.target.value; } } }))),
        h('div.qd-pi-tabbody', {},
          h('fieldset.qd-inv-fs', {}, h('legend', {}, `الفواتير المرتبطة (${doc.invoices.length})`),
            !ro ? h('div.qd-pi-linetools', {}, h('button.qd-btn-secondary.qd-inv-mini', { type: 'button', on: { click: pickInvoices } }, '+ ربط فواتير شراء مُرحَّلة')) : null,
            doc.invoices.length ? h('ul.qd-inv-log', {}, ...doc.invoices.map((invId) => {
              const found = postedInvoices.find((x) => x.id === invId);
              return h('li', {}, h('span.qd-code', { dir: 'ltr' }, found?.number || invId.slice(0, 8)), found ? ` · ${found.supplier_name || ''} · ${money(found.total_tx)} ${curName(found.currency)}` : '',
                !ro ? h('button.qd-link-btn', { type: 'button', on: { click: () => { doc.invoices = doc.invoices.filter((x) => x !== invId); paint(); } } }, ' إزالة') : null);
            })) : h('p.qd-muted', {}, 'اختر فاتورة شراء مُرحَّلة واحدة أو أكثر لتوزيع التكاليف عليها.')),
          !ro ? h('div.qd-pi-linetools', {}, h('button.qd-btn-secondary.qd-inv-mini', { type: 'button', on: { click: () => { doc.lines.push({ cost_type: 'customs', party: '', settlement: 'credit', treasury: '', currency: 'LYD', rate_basis: 'official', rate: NaN, amount: 0, method: 'value', manual: [], note: '' }); paint(); } } }, '+ بند تكلفة')) : null,
          h('div.qd-table-wrap', {}, h('table.qd-table.qd-inv-lines', {},
            h('thead', {}, h('tr', {}, h('th', {}, 'نوع التكلفة'), h('th', {}, 'الدفع'), h('th', {}, 'المورد (إلزامي للآجل، اختياري للنقدي)'), h('th', {}, 'الخزينة'), h('th', {}, 'العملة'), h('th', {}, 'المبلغ'), h('th', {}, 'طريقة التوزيع'), !ro ? h('th', {}, '') : null)),
            h('tbody', {}, ...doc.lines.map((l, i) => h('tr', {},
              h('td', {}, h('select.qd-inv-mini', { disabled: ro, 'aria-label': 'نوع التكلفة', on: { change: (e) => { l.cost_type = e.target.value; paint(); } } },
                ...costTypes.map((ct) => h('option', { value: ct.code, selected: l.cost_type === ct.code }, `${ct.name}${ct.capitalizable ? '' : ' (غير قابل للرسملة)'}`)))),
              h('td', {}, h('select.qd-inv-mini', { disabled: ro, 'aria-label': 'الدفع', on: { change: (e) => { l.settlement = e.target.value; if (l.settlement === 'credit') l.treasury = ''; paint(); } } },
                h('option', { value: 'credit', selected: l.settlement === 'credit' }, 'آجل'),
                h('option', { value: 'cash', selected: l.settlement === 'cash' }, 'نقداً'))),
              h('td', {}, h('select.qd-inv-mini', { disabled: ro, 'aria-label': 'الجهة', on: { change: (e) => { l.party = e.target.value; paint(); } } },
                h('option', { value: '', selected: !l.party }, l.settlement === 'cash' ? 'بلا جهة (مباشر من الخزينة)' : 'اختر المورد *'),
                ...suppliers.map((s) => h('option', { value: s.id, selected: l.party === s.id }, s.name)))),
              h('td', {}, l.settlement === 'cash'
                ? h('select.qd-inv-mini', { disabled: ro, 'aria-label': 'الخزينة', on: { change: (e) => { l.treasury = e.target.value; } } }, ...treasuryOptions(treasuries, l.treasury, { branch: doc.branch, currency: l.currency }))
                : h('span.qd-muted', {}, '—')),
              h('td', {}, h('select.qd-inv-mini', { disabled: ro, 'aria-label': 'العملة', on: { change: (e) => { l.currency = e.target.value; l.treasury = ''; paint(); } } },
                ...['LYD', 'USD', 'EUR'].map((c) => h('option', { value: c, selected: l.currency === c }, curName(c))))),
              h('td', {}, ro ? money(l.amount) : h('input.qd-inv-num', { inputmode: 'decimal', dir: 'ltr', value: String(l.amount || ''), 'aria-label': 'المبلغ', on: { change: (e) => { l.amount = num(e.target.value) || 0; paint(); } } })),
              h('td', {}, h('select.qd-inv-mini', { disabled: ro, 'aria-label': 'طريقة التوزيع', on: { change: (e) => { l.method = e.target.value; paint(); } } },
                ...Object.entries(METHODS).map(([k, v]) => h('option', { value: k, selected: l.method === k }, v)))),
              !ro ? h('td', {}, h('button.qd-link-btn', { type: 'button', on: { click: () => { doc.lines.splice(i, 1); paint(); } } }, '✕')) : null))))),
          doc.allocations?.length ? h('div.qd-inv-je', {}, h('h3', {}, `التوزيع المُرحَّل (${doc.allocations.length})`),
            h('table.qd-table', {},
              h('thead', {}, h('tr', {}, h('th', {}, 'الصنف'), h('th', {}, 'إجمالي الحصة'), h('th', {}, 'للمخزون'), h('th', {}, 'لتكلفة المبيعات (مباع)'))),
              h('tbody', {}, ...doc.allocations.map((a) => h('tr', {}, h('td', {}, a.product_name || a.variant_id?.slice(0, 8)), h('td', {}, money(a.allocated_base)), h('td', {}, money(a.to_inventory_base)), h('td', {}, money(a.to_cogs_base))))))) : null),
        msg,
        h('div.qd-inv-wbfoot', {},
          h('div', {}, h('span.qd-muted', {}, 'بنود التكلفة '), h('b', {}, String(doc.lines.length))),
          h('div.qd-muted', {}, 'وسيط التكاليف الإضافية يصفو إلى 0 داخل السند.'),
          h('div.qd-inv-total', {}, h('span', {}, 'الإجمالي'), h('b', {}, `${money(doc.totalBase ?? total)} د.ل`))))]);
  }

  async function pickInvoices() {
    const picked = new Set(doc.invoices);
    const got = await openDialog((panel, close) => mount(panel, [
      h('h2', {}, 'ربط فواتير شراء مُرحَّلة'),
      h('div.qd-table-wrap', {}, h('table.qd-table', {},
        h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, 'الفاتورة'), h('th', {}, 'المورد'), h('th', {}, 'الإجمالي'))),
        h('tbody', {}, ...postedInvoices.map((inv) => h('tr', {},
          h('td', {}, h('input', { type: 'checkbox', checked: picked.has(inv.id), on: { change: (e) => { if (e.target.checked) picked.add(inv.id); else picked.delete(inv.id); } } })),
          h('td', {}, h('span.qd-code', { dir: 'ltr' }, inv.number)),
          h('td', {}, inv.supplier_name || '—'),
          h('td', {}, `${money(inv.total_tx)} ${curName(inv.currency)}`)))))),
      h('div.qd-modal-actions', {},
        h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(null) } }, 'إلغاء'),
        h('button.qd-btn-primary', { type: 'button', on: { click: () => close([...picked]) } }, 'اعتماد الاختيار')),
    ]));
    if (got) { doc.invoices = got; paint(); }
  }

  async function save() {
    busy = true; paint();
    const res = await execCmd(msg, 'lc.save', {
      ...(doc.id ? { landed_cost: doc.id, version: doc.version } : {}),
      branch: doc.branch, date: doc.date, ...(doc.note.trim() ? { note: doc.note.trim() } : {}),
      invoices: doc.invoices,
      lines: doc.lines.map((l) => ({
        cost_type: l.cost_type, ...(l.party ? { party: l.party } : {}), settlement: l.settlement,
        ...(l.settlement === 'cash' && l.treasury ? { treasury: l.treasury } : {}),
        currency: l.currency, ...(l.currency !== 'LYD' ? { rate_basis: l.rate_basis } : {}),
        amount: l.amount, method: l.method, ...(l.method === 'manual' && l.manual?.length ? { manual: l.manual } : {}),
      })),
    }, { id: doc.id || 'new', onRetrySuccess: () => showList() });
    busy = false;
    if (res && !res.error) { doc.id = res.id; doc.version = res.version ?? (doc.version || 0) + 1; toast('حُفظ سند التكاليف.', { kind: 'success' }); }
    paint();
    return Boolean(res && !res.error);
  }

  async function post() {
    if (!(await confirmDialog({ title: 'ترحيل سند التكاليف الإضافية', message: 'تُضاف التكاليف إلى قيمة المخزون المتبقي وتُحمَّل حصة المباع على تكلفة المبيعات.', confirmLabel: 'ترحيل' }))) return;
    if (!(await save())) return;
    busy = true; paint();
    const res = await execCmd(msg, 'lc.post', { landed_cost: doc.id, version: doc.version }, { id: doc.id, mfa: true });
    busy = false;
    if (res && !res.error) { toast('رُحّل سند التكاليف.', { kind: 'success' }); openDoc(doc.id); } else paint();
  }

  async function reverse() {
    const why = await reasonDialog({ title: 'عكس سند التكاليف الإضافية', message: 'يُعكس القيد وتعديلات تكلفة المخزون. يلزم التحقق الثنائي.', confirmLabel: 'عكس', danger: true });
    if (!why) return;
    busy = true; paint();
    const res = await execCmd(msg, 'lc.reverse', { landed_cost: doc.id, version: doc.version, reason: why }, { id: doc.id, mfa: true });
    busy = false;
    if (res && !res.error) { toast('عُكس سند التكاليف.', { kind: 'success' }); openDoc(doc.id); } else paint();
  }

  async function remove() {
    if (!(await confirmDialog({ title: 'حذف مسودة التكاليف', message: 'تُحذف المسودة نهائياً.', confirmLabel: 'حذف', danger: true }))) return;
    busy = true; paint();
    const res = await execCmd(msg, 'lc.delete', { landed_cost: doc.id, version: doc.version }, { id: doc.id });
    busy = false;
    if (res && !res.error) { toast('حُذفت المسودة.'); showList(); } else paint();
  }

  function doPrint(kind, total) {
    printPurchaseDoc({
      kind, title: 'سند تكاليف إضافية', statusChip: chip(ST_DOC, doc.status),
      meta: [['الرقم', doc.number || 'مسودة'], ['التاريخ', doc.date], ['عدد الفواتير', doc.invoices.length]],
      head: ['م', 'النوع', 'الدفع', 'المبلغ', 'الطريقة'],
      rows: doc.lines.map((l, i) => [i + 1, costTypes.find((x) => x.code === l.cost_type)?.name || l.cost_type, l.settlement === 'cash' ? 'نقداً' : 'آجل', `${money(l.amount)} ${curName(l.currency)}`, METHODS[l.method] || l.method]),
      sums: h('div.qd-pi-psum', {}, h('b', {}, `الإجمالي ${money(doc.totalBase ?? total)} د.ل`)),
    });
  }

  const qs = hashParams();
  if (qs.get('open')) openDoc(qs.get('open'));
  else if (qs.get('invoice')) openDoc(null, { preInvoice: qs.get('invoice') });
  else showList();
});

// =========================================================================
// 4) مرتجع المشتريات — purchase-returns (#/purchases/returns)
// =========================================================================
registerPage('purchase-returns', (container) => {
  const canEdit = hasAny(['procurement.return_draft']);
  const canPost = hasAny(['procurement.return']); // الترحيل والعكس للمشتريات والمحاسب، والمسودة لأمين المخزن (C10)
  const page = h('div.qd-page.qd-pi');
  const filters = { status: '', q: '', from: '', to: '' };
  const msg = h('div');
  let postedInvoices = [];
  let doc = null; let busy = false;
  mount(container, page);

  async function lookups() {
    if (postedInvoices.length) return;
    postedInvoices = await loadAll('/purchase-invoices?status=posted').catch(() => []);
  }

  function showList() {
    doc = null;
    const tableBox = h('div');
    const chips = h('div.qd-inv-filters', {}, ...[['', 'الكل'], ['draft', 'مسودات'], ['posted', 'مُرحَّلة'], ['reversed', 'معكوسة']].map(([k, l]) =>
      h(`button.qd-inv-fchip${filters.status === k ? '.qd-on' : ''}`, { type: 'button', on: { click: () => { filters.status = k; showList(); } } }, l)));
    mount(page, [
      h('div.qd-inv-head', {}, h('h1', {}, 'مرتجع المشتريات'),
        h('div.qd-inv-wbtools', {}, canEdit ? h('button.qd-btn-primary.qd-pi-headadd', { type: 'button', on: { click: () => pickInvoiceAndOpen() } }, '+ مرتجع مشتريات') : null)),
      chips,
      searchBar(filters, () => showList(), 'بحث برقم المرتجع أو الفاتورة أو المورد'),
      tableBox,
      h('p.qd-muted.qd-inv-note', {}, 'المرتجع يُنشأ من فاتورة شراء مُرحَّلة بسعرها وسعر صرفها المجمَّدين والضريبة النسبية، ويُخصَّص إشعاره الدائن تلقائياً.'),
      canEdit ? h('button.qd-btn-primary.qd-coa-fab', { type: 'button', on: { click: () => pickInvoiceAndOpen() } }, '+ مرتجع') : null,
    ]);
    const table = renderTable(tableBox, {
      columns: [
        { key: 'number', label: 'المرتجع', render: (o) => (o.number ? h('span.qd-code', { dir: 'ltr' }, o.number) : 'مسودة بلا رقم') },
        { key: 'doc_date', label: 'التاريخ', render: (o) => String(o.doc_date || '').slice(0, 10) },
        { key: 'supplier_name', label: 'المورد', render: (o) => o.supplier_name || '—' },
        { key: 'total_tx', label: 'الإجمالي', render: (o) => (o.total_tx == null ? '—' : `${money(o.total_tx)} ${curName(o.currency)}`) },
        { key: 'status', label: 'الحالة', render: (o) => chip(ST_DOC, o.status) },
      ],
      fetchPage: (after) => list(query('/purchase-returns', filters, { status: filters.status }), { after }),
      emptyTitle: 'لا مرتجعات مشتريات هنا',
      emptyMessage: canEdit ? 'ابدأ بـ«+ مرتجع مشتريات» واختر فاتورة شراء مُرحَّلة.' : undefined,
    });
    tableBox.addEventListener('click', (e) => {
      const tr = e.target.closest('tbody tr');
      if (!tr) return;
      const row = table.getRows()[Array.from(tr.parentNode.children).indexOf(tr)];
      if (row) openDoc(row.id);
    });
  }

  async function pickInvoiceAndOpen() {
    await lookups();
    if (!postedInvoices.length) { toast('لا توجد فواتير شراء مُرحَّلة لإنشاء مرتجع منها.', { kind: 'error' }); return; }
    const invId = await openDialog((panel, close) => mount(panel, [
      h('h2', {}, 'اختر فاتورة الشراء المراد الإرجاع منها'),
      h('div.qd-inv-choices', {}, ...postedInvoices.map((inv) => h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(inv.id) } },
        `${inv.number} · ${inv.supplier_name || ''} · ${money(inv.total_tx)} ${curName(inv.currency)}`))),
      h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(null) } }, 'إلغاء')),
    ]));
    if (invId) openDoc(null, { fromInvoiceId: invId });
  }

  async function openDoc(id, { fromInvoiceId = null } = {}) {
    mount(page, h('div.qd-loading', {}, 'تحميل...'));
    try {
      await lookups();
      if (id) {
        const d = await list(`${base()}/purchase-returns/${id}`);
        doc = {
          id: d.id, version: d.version, status: d.status, number: d.number, invoice: d.invoice_id, invoiceNumber: d.invoice_number,
          supplierName: d.supplier_name, currency: d.currency || 'LYD', rate: Number(d.rate || 1),
          date: String(d.doc_date).slice(0, 10), reason: d.reason || '', note: d.note || '',
          goodsTx: d.goods_tx, taxTx: d.tax_tx, totalTx: d.total_tx,
          lines: (d.lines || []).map((l) => ({
            invoice_line_no: l.invoice_line_no, name: l.product_name, label: l.label, unitName: l.unit_name || l.base_unit,
            maxQty: Number(l.qty), qty: Number(l.qty), price: Number(l.price || 0), taxUnit: Number(l.qty) > 0 ? Number(l.tax || 0) / Number(l.qty) : 0,
          })),
        };
      } else if (fromInvoiceId) {
        const inv = await list(`${base()}/purchase-invoices/${fromInvoiceId}`);
        doc = {
          id: null, version: null, status: 'draft', number: null, invoice: inv.id, invoiceNumber: inv.number,
          supplierName: inv.supplier_name, currency: inv.currency || 'LYD', rate: Number(inv.rate || 1),
          date: today(), reason: '', note: '',
          lines: (inv.lines || []).map((l, idx) => {
            const rem = round3(Number(l.qty || 0) - Number(l.returned_qty || 0));
            return {
              invoice_line_no: l.line_no || idx + 1, name: l.product_name, label: l.label, unitName: l.unit_name || l.base_unit,
              maxQty: rem, qty: rem > 0 ? rem : 0, price: Number(l.qty) > 0 ? round3(Number(l.net || 0) / Number(l.qty)) : Number(l.price || 0),
              taxUnit: Number(l.qty) > 0 ? Number(l.tax || 0) / Number(l.qty) : 0,
            };
          }).filter((x) => x.maxQty > 0),
        };
      }
    } catch (err) { mount(page, [h('button.qd-link-btn', { type: 'button', on: { click: showList } }, '‹ مرتجع المشتريات'), errorBox(err.message)]); return; }
    mount(msg, []);
    paint();
  }

  function paint() {
    if (!doc) return;
    const ro = doc.status !== 'draft' || !canEdit;
    const activeLines = doc.lines.filter((l) => l.qty > 0);
    const goods = doc.status === 'draft' ? round3(activeLines.reduce((a, l) => a + round3(l.qty * l.price), 0)) : Number(doc.goodsTx || 0);
    const tax = doc.status === 'draft' ? round3(activeLines.reduce((a, l) => a + round3(l.qty * l.taxUnit), 0)) : Number(doc.taxTx || 0);
    const total = round3(goods + tax);
    const printItems = printMenuItems((k) => doPrint(k, goods, tax, total), { a4Label: 'إشعار مرتجع A4', showNoPrice: true });
    const field = (label, input) => h('label.qd-inv-field', {}, h('span', {}, label), input);

    const actions = [];
    if (doc.status === 'draft' && canEdit) {
      if (doc.id) actions.push(h('button.qd-btn-danger.qd-pi-sec', { type: 'button', disabled: busy, on: { click: remove } }, 'حذف'));
      actions.push(h('button.qd-btn-secondary', { type: 'button', disabled: busy, on: { click: save } }, 'حفظ'));
      if (canPost) actions.push(h('button.qd-btn-primary', { type: 'button', disabled: busy || !activeLines.length || doc.reason.trim().length < 3, on: { click: post } }, 'ترحيل المرتجع'));
      else actions.push(h('span.qd-muted.qd-inv-sub', {}, 'مسودة لأمين المخزن: يرحّلها مسؤول المشتريات أو المحاسب.'));
    } else if (doc.status === 'posted' && canPost) {
      actions.push(h('button.qd-btn-danger', { type: 'button', disabled: busy, on: { click: reverse } }, 'عكس المرتجع'));
    }

    mount(page, [
      h('button.qd-link-btn.qd-inv-back', { type: 'button', on: { click: showList } }, '‹ مرتجع المشتريات'),
      h('section.qd-card.qd-inv-wb.qd-pi-wb', {},
        h('div.qd-pi-bar', {},
          h('div.qd-pi-ttl', {}, h('b', {}, 'مرتجع مشتريات'), chip(ST_DOC, doc.status),
            doc.number ? h('span.qd-code', { dir: 'ltr' }, doc.number) : null,
            doc.invoiceNumber ? h('span.qd-chip', {}, `من فاتورة ${doc.invoiceNumber}`) : null),
          h('div.qd-pi-tools', {},
            h('button.qd-btn-secondary', { type: 'button', on: { click: () => { window.location.hash = `#/purchases/invoices?open=${doc.invoice}`; } } }, 'فتح الفاتورة الأصلية'),
            menuButton(h('span', {}, icon('printer', { size: 16 }), ' طباعة ▾'), printItems, { aria: 'طباعة' }),
            ...actions)),
        h('div.qd-pi-hdr', {},
          field('المورد', h('input', { value: doc.supplierName || '—', disabled: true })),
          field('التاريخ', h('input', { type: 'date', value: doc.date, disabled: ro, on: { change: (e) => { doc.date = e.target.value; } } })),
          field('سبب الإرجاع *', h('input', { value: doc.reason, maxlength: 300, disabled: ro, placeholder: 'عيب تصنيعي، خطأ في التوريد...', 'aria-label': 'سبب الإرجاع', on: { input: (e) => { doc.reason = e.target.value; paint(); } } })),
          field('العملة والصرف', h('input', { value: `${curName(doc.currency)} · ${doc.rate}`, disabled: true, dir: 'ltr' }))),
        h('div.qd-pi-tabbody', {},
          h('div.qd-table-wrap', {}, h('table.qd-table.qd-inv-lines', {},
            h('thead', {}, h('tr', {}, h('th', {}, 'م'), h('th', {}, 'الصنف'), h('th', {}, 'المتاح للإرجاع'), h('th', {}, 'الكمية المرتجعة'), h('th', {}, 'سعر الفاتورة'), h('th', {}, 'الإجمالي'))),
            h('tbody', {}, ...doc.lines.map((l, i) => h('tr', {},
              h('td', {}, String(i + 1)),
              h('td', {}, l.label ? `${l.name} — ${l.label}` : l.name),
              h('td', {}, `${qty(l.maxQty)} ${l.unitName}`),
              h('td', {}, ro ? qty(l.qty) : h('input.qd-inv-num', { inputmode: 'decimal', dir: 'ltr', value: String(l.qty), 'aria-label': 'الكمية المرتجعة', on: { change: (e) => { l.qty = Math.max(0, num(e.target.value) || 0); paint(); } } })),
              h('td', {}, money(l.price)),
              h('td', {}, h('b', {}, money(round3(l.qty * l.price))))))))),
          h('div.qd-inv-je', {}, h('h3', {}, 'معاينة القيد المحاسبي'),
            h('table.qd-table', {},
              h('thead', {}, h('tr', {}, h('th', {}, 'الحساب'), h('th', {}, 'مدين'), h('th', {}, 'دائن'))),
              h('tbody', {},
                h('tr', {}, h('td', {}, 'ذمم المورد (إشعار دائن)'), h('td', {}, money(round3(total * doc.rate))), h('td', {}, '—')),
                h('tr', {}, h('td', {}, 'المخزون (بالتكلفة الفعلية، والفرق إلى فروقات المشتريات)'), h('td', {}, '—'), h('td', {}, money(round3(goods * doc.rate)))),
                tax > 0 ? h('tr', {}, h('td', {}, 'ضريبة قابلة للاسترداد'), h('td', {}, '—'), h('td', {}, money(round3(tax * doc.rate)))) : null)))),
        msg,
        h('div.qd-inv-wbfoot', {},
          h('div', {}, h('span.qd-muted', {}, 'بنود مرتجعة '), h('b', {}, String(activeLines.length))),
          h('div.qd-inv-total', {}, h('span', {}, 'إجمالي الإشعار'), h('b', {}, `${money(total)} ${curName(doc.currency)}`))))]);
  }

  async function save() {
    busy = true; paint();
    const res = await execCmd(msg, 'purchase_returns.save', {
      ...(doc.id ? { return: doc.id, version: doc.version } : {}),
      invoice: doc.invoice, date: doc.date, ...(doc.reason.trim() ? { reason: doc.reason.trim() } : {}),
      lines: doc.lines.filter((l) => l.qty > 0).map((l) => ({ invoice_line_no: l.invoice_line_no, qty: l.qty })),
    }, { id: doc.id || 'new', onRetrySuccess: () => showList() });
    busy = false;
    if (res && !res.error) { doc.id = res.id; doc.version = res.version ?? (doc.version || 0) + 1; toast('حُفظ المرتجع.', { kind: 'success' }); }
    paint();
    return Boolean(res && !res.error);
  }

  async function post() {
    if (!(await confirmDialog({ title: 'ترحيل مرتجع المشتريات', message: 'تخرج الكميات المرتجعة من المخزون ويُخصم الإشعار من حساب المورد.', confirmLabel: 'ترحيل' }))) return;
    if (!(await save())) return;
    busy = true; paint();
    const res = await execCmd(msg, 'purchase_returns.post', { return: doc.id, version: doc.version }, { id: doc.id });
    busy = false;
    if (res && !res.error) { toast('رُحّل المرتجع.', { kind: 'success' }); openDoc(doc.id); } else paint();
  }

  async function reverse() {
    const why = await reasonDialog({ title: 'عكس مرتجع المشتريات', message: 'تعود البضاعة للمخزون ويُلغى الإشعار الدائن. يلزم التحقق الثنائي.', confirmLabel: 'عكس', danger: true });
    if (!why) return;
    busy = true; paint();
    const res = await execCmd(msg, 'purchase_returns.reverse', { return: doc.id, version: doc.version, reason: why }, { id: doc.id, mfa: true });
    busy = false;
    if (res && !res.error) { toast('عُكس المرتجع.', { kind: 'success' }); openDoc(doc.id); } else paint();
  }

  async function remove() {
    if (!(await confirmDialog({ title: 'حذف مسودة المرتجع', message: 'تُحذف المسودة نهائياً.', confirmLabel: 'حذف', danger: true }))) return;
    busy = true; paint();
    const res = await execCmd(msg, 'purchase_returns.delete', { return: doc.id, version: doc.version }, { id: doc.id });
    busy = false;
    if (res && !res.error) { toast('حُذفت المسودة.'); showList(); } else paint();
  }

  function doPrint(kind, goods, tax, total) {
    const priced = kind !== 'grn';
    printPurchaseDoc({
      kind, title: 'مرتجع مشتريات', statusChip: chip(ST_DOC, doc.status),
      meta: [['الرقم', doc.number || 'مسودة'], ['التاريخ', doc.date], ['الفاتورة الأصلية', doc.invoiceNumber || '—'], ['المورد', doc.supplierName || '—'], ['السبب', doc.reason || '—']],
      head: priced ? ['م', 'الصنف', 'الكمية', 'السعر', 'الإجمالي'] : ['م', 'الصنف', 'الكمية'],
      rows: doc.lines.filter((l) => l.qty > 0).map((l, i) => (priced ? [i + 1, l.name, qty(l.qty), money(l.price), money(round3(l.qty * l.price))] : [i + 1, l.name, qty(l.qty)])),
      sums: priced ? h('div.qd-pi-psum', {}, h('div', {}, `البضاعة ${money(goods)}`), tax ? h('div', {}, `الضريبة ${money(tax)}`) : null, h('b', {}, `الإجمالي ${money(total)} ${curName(doc.currency)}`)) : null,
    });
  }

  const qs = hashParams();
  if (qs.get('open')) openDoc(qs.get('open'));
  else if (qs.get('invoice')) openDoc(null, { fromInvoiceId: qs.get('invoice') });
  else showList();
});
