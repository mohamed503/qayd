// المشتريات ← فواتير الشراء (R6-4 الجزء أ): النموذج المعتمد SUPERVISION/prototypes/R6-4-purchases.html مع ملاحظات المالك (14-12-2026).
// منصة الفاتورة الموحدة بثلاث طبقات: شريط علوي ثابت بأزرار ذكية، ورأس بصف واحد، وجدول إدخال سريع بلوحة المفاتيح
// بأعمدة يختارها كل مستخدم (⚙)، وخمسة تبويبات. المسودة بلا رقم، والرقم يُعطى عند الترحيل؛ والمُرحَّلة تُصحَّح بالعكس.
// Ctrl+S حفظ، Ctrl+Enter ترحيل، F2 سطر الإدخال، Ctrl+D تكرار السطر، Ctrl+Delete حذفه.
import { h, mount } from '../dom.js';
import { list, get, command } from '../api.js';
import { hasAny } from '../state.js';
import { registerPage } from '../router.js';
import { renderTable } from '../components/table.js';
import { openDialog, confirmDialog } from '../components/dialog.js';
import { toast } from '../components/toast.js';
import { errorBox, unknownOutcomeNotice } from '../components/form.js';
import { withSecondFactor } from '../components/second-factor.js';
import { reasonDialog, scanDialog } from '../components/doc-lines.js';
import { pickItems } from '../components/item-picker.js';
import { accountingError } from '../labels.js';
import { icon } from '../icons.js';
import { money, dateOnly, dateTime } from '../format.js';
import { printPurchaseDoc, printMenuItems } from '../print-doc.js';
import { base, loadWarehouses, loadAll, today, qty, num, trackingChip } from './inventory-common.js';
import { searchBar, query, treasuryOptions } from './finance-common.js';

const STATUS = { draft: ['مسودة', 'qd-chip-warn'], posted: ['مُرحَّلة', 'qd-chip-success'], reversed: ['معكوسة', 'qd-chip-danger'] };
const statusChip = (s) => h(`span.qd-chip.${STATUS[s]?.[1] || ''}`, {}, STATUS[s]?.[0] || s);
const BASIS = { official: 'رسمي', market: 'السوق الموازي', actual: 'فعلي' };
const round3 = (n) => Math.round(n * 1000) / 1000;
const fin = (n) => Number.isFinite(n);

// الأعمدة: الثابتة لا تُخفى، والاختيارية يختارها المستخدم من ⚙، والمدير يفرض أو يمنع من إعدادات الفاتورة.
const COLS = [
  { key: 'unit', label: 'الوحدة', def: true },
  { key: 'qty', label: 'الكمية', def: true, fixed: true },
  { key: 'bonus', label: 'البونص (مجاني)' },
  { key: 'price', label: 'السعر', def: true, fixed: true },
  { key: 'disc', label: 'الخصم %', def: true },
  { key: 'tax', label: 'الضريبة' },
  { key: 'total', label: 'الإجمالي', def: true, fixed: true },
  { key: 'avail', label: 'المتاح في المخزن' },
  { key: 'wh', label: 'مخزن السطر' },
  { key: 'note', label: 'ملاحظة السطر' },
];
const SCREEN = 'purchases.lines';
// K11: الحقول المخصصة المعلَّمة «عمود في الفاتورة» أعمدة اختيارية إضافية بمفتاح cf_<المفتاح>، تُقرأ قيمها من بطاقة الصنف.
let cfDefs = [];
const allCols = () => [...COLS, ...cfDefs.filter((f) => f.status === 'active' && f.invoice_column).map((f) => ({ key: `cf_${f.key}`, label: f.name, cf: f.key }))];
const cfOfItem = (p) => Object.fromEntries((p.fields || []).map((x) => [cfDefs.find((d) => d.id === x.field)?.key, x.text]).filter(([k]) => k));
// K11: تحت اسم الصنف في الطباعة: الحقول المعلَّمة «يظهر في الطباعة»، كلها في A4 وأول اثنين في الإيصال 80mm.
const printedCf = (l, kind) => cfDefs.filter((f) => f.status === 'active' && f.print && l.cf?.[f.key]).slice(0, kind === 'receipt' ? 2 : 30).map((f) => `${f.name}: ${l.cf[f.key]}`).join(' · ');
// K7: الوحدة المقترحة للشراء: افتراضي الشراء إن وُجد، والقائمة بلا الوحدات غير المتاحة للشراء.
const buyUnits = (units, current) => (units || []).filter((u) => u.canBuy !== false || u.id === current);

const gross = (l) => (fin(l.qty) && fin(l.price) ? round3(l.qty * l.price) : 0);
const discAmt = (l) => (fin(l.disc) && l.disc > 0 ? round3((gross(l) * l.disc) / 100) : 0);
const netOf = (l) => round3(gross(l) - discAmt(l));
const taxOf = (l) => (fin(l.tax) ? l.tax : 0);
const needQty = (l) => round3(((fin(l.qty) ? l.qty : 0) + (fin(l.bonus) ? l.bonus : 0)) * (l.factor || 1));
function trackingOk(l) {
  if (l.tracking === 'serial') return l.serials.length === needQty(l);
  if (l.tracking === 'lot') return l.lots.length > 0 && round3(l.lots.reduce((a, x) => a + Number(x.qty || 0), 0)) === needQty(l) && (!l.expiry || l.lots.every((x) => x.expiry));
  return true;
}
const lineOk = (l) => l.qty > 0 && fin(l.price) && l.price >= 0 && (!fin(l.disc) || (l.disc >= 0 && l.disc <= 100)) && trackingOk(l);

/** زر بقائمة منسدلة (الطباعة، المزيد). items: [{ label, onClick, disabled, title }] */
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

registerPage('purchase-invoices', (container) => {
  const canEdit = hasAny(['procurement.invoice']);
  const canLc = hasAny(['procurement.landed_cost']);
  const canRet = hasAny(['procurement.return_draft', 'procurement.return']);
  const canSettings = hasAny(['settings.manage']);
  const page = h('div.qd-page.qd-pi');
  const filters = { status: '', q: '', from: '', to: '' };
  let warehouses = [];
  let suppliers = [];
  let treasuries = [];
  let branches = [];
  let prefs = { columns: null, version: null };
  let settings = { settings: {}, version: null };
  let doc = null;
  mount(container, page);

  async function lookups() {
    if (warehouses.length) return;
    const [w, s, t, b, p, st, cf] = await Promise.all([
      loadWarehouses().catch(() => []), loadAll('/parties?role=supplier').catch(() => []),
      loadAll('/treasuries').catch(() => []), loadAll('/branches').catch(() => []),
      list(`${base()}/ui-prefs?screen=${SCREEN}`).catch(() => null), list(`${base()}/invoice-settings?kind=purchase_invoice`).catch(() => null),
      loadAll('/item-fields').catch(() => [])]);
    cfDefs = cf.sort((x, y) => x.position - y.position);
    warehouses = w.filter((x) => x.status === 'active');
    suppliers = s;
    treasuries = t.filter((x) => x.status !== 'inactive');
    branches = b.filter((x) => x.status !== 'inactive');
    prefs = { columns: Array.isArray(p?.prefs?.columns) ? p.prefs.columns : null, version: p?.version ?? null };
    settings = { settings: st?.settings || {}, version: st?.version ?? null };
  }

  // ——— القائمة ———
  function showList() {
    doc = null;
    const tableBox = h('div');
    const chips = h('div.qd-inv-filters', {}, ...[['', 'الكل'], ['draft', 'المسودات'], ['posted', 'المُرحَّلة'], ['reversed', 'المعكوسة']].map(([k, l]) => h(`button.qd-inv-fchip${filters.status === k ? '.qd-on' : ''}`, {
      type: 'button', 'aria-pressed': filters.status === k ? 'true' : 'false', on: { click: () => { filters.status = k; showList(); } },
    }, l)));
    const add = () => openDoc(null);
    mount(page, [
      h('div.qd-inv-head', {}, h('h1', {}, 'فواتير الشراء'),
        h('div.qd-inv-wbtools', {},
          canSettings ? h('button.qd-btn-secondary', { type: 'button', 'aria-label': 'إعدادات فاتورة الشراء', on: { click: settingsDialog } }, icon('settings', { size: 16 }), ' إعدادات الفاتورة') : null,
          canEdit ? h('button.qd-btn-primary.qd-pi-headadd', { type: 'button', on: { click: add } }, '+ فاتورة شراء') : null)),
      chips,
      searchBar(filters, () => showList(), 'بحث برقم الفاتورة أو المورد أو رقم فاتورة المورد'),
      tableBox,
      h('p.qd-muted.qd-inv-note', {}, 'المسودة لا تأخذ رقماً، فيبقى الترقيم بلا فجوات. الرقم يُعطى عند الترحيل.'),
      // الجوال: زر الرأس يختفي، فيظهر الزر العائم
      canEdit ? h('button.qd-btn-primary.qd-coa-fab', { type: 'button', on: { click: add } }, '+ فاتورة شراء') : null,
    ]);
    const table = renderTable(tableBox, {
      columns: [
        { key: 'number', label: 'الفاتورة', render: (o) => h('div', {}, h('div.qd-inv-name', {}, o.number ? h('span.qd-code', { dir: 'ltr' }, o.number) : 'مسودة بلا رقم'),
          o.supplier_no ? h('div.qd-muted.qd-inv-sub', {}, `فاتورة المورد ${o.supplier_no}`) : null) },
        { key: 'doc_date', label: 'التاريخ', render: (o) => String(o.doc_date || '').slice(0, 10) },
        { key: 'supplier_name', label: 'المورد', render: (o) => o.supplier_name || '—' },
        { key: 'total_tx', label: 'الإجمالي', render: (o) => (o.total_tx == null ? '—' : `${money(o.total_tx)} ${o.currency === 'LYD' ? 'د.ل' : o.currency}`) },
        { key: 'settlement', label: 'الدفع', render: (o) => (o.settlement === 'cash' ? 'نقداً' : 'آجل') },
        { key: 'status', label: 'الحالة', render: (o) => statusChip(o.status) },
      ],
      fetchPage: (after) => list(query('/purchase-invoices', filters, { status: filters.status }), { after }),
      emptyTitle: 'لا فواتير هنا',
      emptyMessage: canEdit && !filters.status ? 'ابدأ بـ«+ فاتورة شراء».' : undefined,
    });
    tableBox.addEventListener('click', (e) => {
      const tr = e.target.closest('tbody tr');
      if (!tr) return;
      const row = table.getRows()[Array.from(tr.parentNode.children).indexOf(tr)];
      if (row) openDoc(row.id);
    });
  }

  // ——— فتح الفاتورة ———
  function blankDoc() {
    const w = warehouses[0];
    const s = settings.settings;
    return {
      id: null, version: null, status: 'draft', number: null, warehouse: w?.id || '', branch: w?.home_branch_id || branches[0]?.id || '',
      supplier: '', date: today(), due: '', currency: 'LYD', basis: s.default_rate_basis || 'official', rate: NaN, rateRef: '',
      supplierNo: '', settlement: s.default_settlement || 'credit', treasury: '', advances: [], note: '', lines: [], links: null,
      prev: null, next: null, dirty: false, summary: null, dup: null,
    };
  }

  async function openDoc(id, { copyOf = null } = {}) {
    mount(page, h('div.qd-loading', {}, 'تحميل...'));
    try {
      await lookups();
      if (id) {
        const d = await list(`${base()}/purchase-invoices/${id}`);
        doc = {
          id: d.id, version: d.version, status: d.status, number: d.number, warehouse: d.warehouse_id, branch: d.branch_id, supplier: d.supplier_id || '',
          supplierName: d.supplier_name, date: String(d.doc_date).slice(0, 10), due: d.due_date ? String(d.due_date).slice(0, 10) : '', currency: d.currency,
          basis: d.rate_basis || 'official', rate: d.status === 'draft' ? (d.draft_rate == null ? NaN : Number(d.draft_rate)) : Number(d.rate),
          rateRef: d.rate_reference || '', refRate: d.ref_rate, refType: d.ref_rate_type, deviation: d.deviation_pct,
          supplierNo: d.supplier_no || '', settlement: d.settlement, treasury: d.treasury_id || '', note: d.note || '',
          advances: (d.advances || []).map((a) => ({ item: a.item, amount: Number(a.amount) })),
          totals: { goods: d.goods_tx, tax: d.tax_tx, total: d.total_tx, base: d.total_base, advance: d.advance_tx },
          links: d.links, prev: d.prev_id, next: d.next_id, postedAt: d.posted_at, reversedAt: d.reversed_at, reversalReason: d.reversal_reason, createdAt: d.created_at,
          lines: (d.lines || []).map(lineFromServer), dirty: false, summary: null, dup: null,
        };
      } else if (copyOf) {
        doc = { ...blankDoc(), supplier: copyOf.supplier, currency: copyOf.currency, basis: copyOf.basis, warehouse: copyOf.warehouse, branch: copyOf.branch,
          settlement: copyOf.settlement, treasury: copyOf.treasury, note: copyOf.note,
          lines: copyOf.lines.map((l) => ({ ...l, lots: [], serials: [], avail: undefined })), dirty: true };
      } else {
        doc = blankDoc();
      }
    } catch (err) {
      mount(page, [backButton(), errorBox(err.message)]);
      return;
    }
    tab = 'lines';
    paint();
    if (doc.supplier) loadSummary();
    loadUnits();
    if (doc.status === 'draft' && doc.supplier && doc.supplierNo) checkNo();
    if (shown('avail')) doc.lines.forEach(loadAvail);
  }

  function lineFromServer(l) {
    const g = fin(Number(l.qty)) && fin(Number(l.price)) ? Number(l.qty) * Number(l.price) : 0;
    const dAmt = Number(l.discount || 0);
    return {
      variant: l.variant, unit: l.unit || null, units: [], unitName: l.unit_name || l.base_unit, factor: Number(l.factor) || 1, baseUnit: l.base_unit,
      name: l.product_name, label: l.label, code: '', qty: l.qty == null ? NaN : Number(l.qty), bonus: Number(l.bonus || 0),
      price: l.price == null ? NaN : Number(l.price), disc: g > 0 && dAmt > 0 ? Math.round((dAmt / g) * 10000) / 100 : 0, tax: Number(l.tax || 0),
      warehouse: l.warehouse || null, note: l.note || '', tracking: l.track_serial ? 'serial' : l.track_lot ? 'lot' : 'none', expiry: false,
      lots: (l.lots || []).map((x) => ({ lot_no: x.lot_no, expiry: x.expiry || '', qty: Number(x.qty) })), serials: l.serials || [], lastPrice: undefined,
      receipt: l.receipt || null, receipt_line: l.receipt_line || null, receiptNumber: l.receipt_number || null,
      receiptPrice: l.receipt_price != null ? Number(l.receipt_price) : null,
      priceDeviation: l.price_deviation_pct != null ? Number(l.price_deviation_pct) : null,
      overrideReason: l.match_override_reason || null, returnedQty: Number(l.returned_qty || 0), cf: l.cf || {},
    };
  }

  /** وحدات الأصناف (للاختيار في السطر) تُقرأ بدفعات متوازية محدودة مع منع التكرار لكل متغير/صنف. */
  async function loadUnits() {
    if (doc.status !== 'draft') return;
    const pendingLines = doc.lines.filter((l) => !l.units.length && l.variant);
    if (!pendingLines.length) return;
    const byVariant = new Map();
    for (const l of pendingLines) {
      if (!byVariant.has(l.variant)) byVariant.set(l.variant, []);
      byVariant.get(l.variant).push(l);
    }
    const searchCache = new Map();
    const productCache = new Map();
    const entries = [...byVariant.entries()];
    const BATCH = 5;
    for (let i = 0; i < entries.length; i += BATCH) {
      // eslint-disable-next-line no-await-in-loop
      await Promise.all(entries.slice(i, i + BATCH).map(async ([variantId, linesGroup]) => {
        const sample = linesGroup[0];
        try {
          const qKey = String(sample.name || '');
          let items = searchCache.get(qKey);
          if (!items) {
            const res = await list(`${base()}/items?q=${encodeURIComponent(qKey)}`);
            items = res.items || [];
            searchCache.set(qKey, items);
          }
          const p = items.find((x) => (x.variants || []).some((v) => v.id === variantId));
          if (!p) return;
          let full = productCache.get(p.id);
          if (!full) {
            full = await list(`${base()}/items/${p.id}`);
            productCache.set(p.id, full);
          }
          const v = (full.variants || []).find((x) => x.id === variantId);
          for (const l of linesGroup) {
            l.units = v?.units || [];
            l.code = full.code;
            l.expiry = Boolean(full.tracking?.expiry);
          }
        } catch { /* الوحدة الأساسية تكفي */ }
      }));
    }
    if (doc) live();
  }

  let tab = 'lines';
  let busy = false;
  const msg = h('div');
  const touch = () => { if (doc) doc.dirty = true; };
  const whName = (id) => warehouses.find((w) => w.id === id)?.name || '—';
  const curName = (c) => (c === 'LYD' ? 'د.ل' : c);
  const ro = () => doc.status !== 'draft' || !canEdit;
  const totals = () => {
    const goods = round3(doc.lines.reduce((a, l) => a + netOf(l), 0));
    const tax = round3(doc.lines.reduce((a, l) => a + taxOf(l), 0));
    return { goods, tax, total: round3(goods + tax) };
  };
  const rateNow = () => (doc.currency === 'LYD' ? 1 : doc.status !== 'draft' ? Number(doc.rate) : fin(doc.rate) ? doc.rate : NaN);

  // أعمدة ظاهرة = تفضيل المستخدم (أو الافتراضي)، مع ما يفرضه المدير، بلا ما يمنعه
  function shown(key) {
    const c = allCols().find((x) => x.key === key);
    if (!c) return false;
    if (c.fixed) return true;
    const req = settings.settings.required_columns || [];
    const hid = settings.settings.hidden_columns || [];
    if (req.includes(key)) return true;
    if (hid.includes(key)) return false;
    return prefs.columns ? prefs.columns.includes(key) : Boolean(c.def);
  }

  function backButton() {
    return h('button.qd-link-btn.qd-inv-back', { type: 'button', on: { click: async () => { if (await leaveOk()) showList(); } } }, '‹ فواتير الشراء');
  }
  async function leaveOk() {
    return !doc?.dirty || confirmDialog({ title: 'تغييرات غير محفوظة', message: 'ستُفقد التغييرات منذ آخر حفظ.', confirmLabel: 'خروج بلا حفظ', danger: true });
  }

  // ——— الرسم ———
  // حماية من إعادة الدخول: معالج change/blur لحقل مُركَّز قد يستدعي paint() وسط mount، فيُؤجَّل الرسم ويُعاد بعد انتهائه.
  let painting = false;
  let repaint = false;
  function paint() {
    if (!doc) return;
    if (painting) { repaint = true; return; }
    painting = true;
    try {
      let n = 0;
      do { repaint = false; paintNow(); n += 1; } while (repaint && doc && n < 5);
    } finally { painting = false; }
  }
  function paintNow() {
    const st = state();
    const page2 = [
      backButton(),
      h('section.qd-card.qd-inv-wb.qd-pi-wb', {},
        topBar(st.postable),
        header(),
        tbar(st),
        tabsBar(),
        h('div.qd-pi-tabbody', {}, tabBody(st.T)),
        msg,
        foot(st)),
    ];
    mount(page, page2);
  }

  function state() {
    const T = totals();
    const r = rateNow();
    const bad = doc.lines.filter((l) => !lineOk(l)).length;
    const noNeeded = settings.settings.require_supplier_no && !doc.supplierNo.trim();
    const cashNoTreasury = doc.settlement === 'cash' && !doc.treasury;
    const postable = doc.lines.length && !bad && doc.supplier && !noNeeded && !doc.dup?.duplicate && !cashNoTreasury && (doc.currency === 'LYD' || doc.basis !== 'actual' || fin(doc.rate));
    return { T, r, bad, noNeeded, postable };
  }
  function tbar({ T, r }) {
    return h('div.qd-pi-tbar', {},
      h('div', {}, h('span', {}, `إجمالي الفاتورة (${curName(doc.currency)})`), h('b', {}, money(doc.status === 'draft' ? T.total : doc.totals.total))),
      h('div', {}, h('span', {}, 'سعر الصرف'), h('b', { dir: 'ltr' }, doc.currency === 'LYD' ? '1' : fin(r) ? String(r) : '—')),
      h('div', {}, h('span', {}, 'المعادل بالدينار'), h('b', {}, doc.status === 'draft' ? (fin(r) ? money(round3(T.total * r)) : '—') : money(doc.totals.base))),
      h('div', {}, h('span', {}, 'التكاليف الإضافية'), h('b', {}, money(0))));
  }
  function tabBody(T) {
    return tab === 'lc' ? landedView() : tab === 'pay' ? payView(T) : tab === 'notes' ? notesView() : tab === 'log' ? logView(T) : linesView();
  }
  function foot({ T, r, bad, noNeeded }) {
    return h('div.qd-inv-wbfoot', {},
      h('div', {}, h('span.qd-muted', {}, 'عدد البنود '), h('b', {}, String(doc.lines.length))),
      footState(bad, noNeeded),
      h('div.qd-inv-total', {}, h('span', {}, 'الإجمالي بالدينار'),
        h('b', {}, doc.status === 'draft' ? (fin(r) ? `${money(round3(T.total * r))} د.ل` : '—') : `${money(doc.totals.base)} د.ل`)));
  }

  // تحديث موضعي بعد الطلبات الخلفية (ملخص المورد، فحص التكرار، آخر سعر، المتاح، الوحدات):
  // لا يُعاد بناء الصفحة، فلا يُمسح حقل يكتب فيه المستخدم ولا يضيع التركيز ولا تنفصل قائمة الاقتراحات.
  // كل جزء يُستبدل وحده، ويُترك إن كان التركيز داخله.
  function live() {
    if (!doc) return;
    if (painting) { repaint = true; return; }
    const wb = page.querySelector('.qd-pi-wb');
    if (!wb) return;
    const st = state();
    const swap = (root, sel, make) => {
      const old = root.querySelector(sel);
      if (!old || old.contains(document.activeElement)) return;
      old.replaceWith(make());
    };
    swap(wb, '.qd-pi-sumslot', sumSlot);
    swap(wb, '.qd-pi-dupslot', dupSlot);
    swap(wb, '.qd-pi-cur', curSelect);
    swap(wb, '.qd-pi-rate', rateBox);
    swap(wb, '.qd-pi-tbar', () => tbar(st));
    swap(wb, '.qd-inv-wbfoot', () => foot(st));
    const pb = wb.querySelector('[data-post]');
    if (pb) pb.disabled = Boolean(busy || !st.postable);
    if (tab === 'pay' || tab === 'log') {
      const body = wb.querySelector('.qd-pi-tabbody');
      if (body && !body.contains(document.activeElement)) mount(body, tabBody(st.T));
    } else if (tab === 'lines') {
      for (const tr of wb.querySelectorAll('tr[data-i]')) {
        const l = doc.lines[Number(tr.dataset.i)];
        if (!l) continue;
        for (const k of ['unit', 'avail']) {
          const td = tr.querySelector(`td.qd-pi-c-${k}`);
          if (td && !td.contains(document.activeElement)) mount(td, lineCell(l, COLS.find((c) => c.key === k)));
        }
        for (const c of allCols().filter((x) => x.cf)) { // قيم الحقول المخصصة تصل بعد إضافة السطر
          const td = tr.querySelector(`td.qd-pi-c-${c.key}`);
          if (td) mount(td, lineCell(l, c));
        }
        const slot = tr.querySelector('.qd-pi-lastslot');
        if (slot) mount(slot, lastPriceHint(l));
      }
    }
  }

  function footState(bad, noNeeded) {
    if (doc.status === 'posted') return h('div.qd-inv-ok', {}, 'مُرحَّلة. لا تُعدَّل، وتُصحَّح بالعكس.');
    if (doc.status === 'reversed') return h('div.qd-inv-warn', {}, `معكوسة${doc.reversalReason ? `: ${doc.reversalReason}` : ''}.`);
    if (doc.dup?.duplicate) return h('div.qd-inv-warn', {}, 'رقم فاتورة المورد مُسجَّل من قبل. صحّحه قبل الترحيل.');
    if (bad) return h('div.qd-inv-warn', {}, `${bad === 1 ? 'بند واحد ينقصه' : `${bad} بنود ينقصها`} الكمية أو السعر أو التتبع. تُحفظ كمسودة، والترحيل ينتظر إكمالها.`);
    if (!doc.supplier) return h('div.qd-inv-warn', {}, 'اختر المورد قبل الترحيل.');
    if (noNeeded) return h('div.qd-inv-warn', {}, 'رقم فاتورة المورد إلزامي في إعدادات الشركة.');
    if (doc.settlement === 'cash' && !doc.treasury) return h('div.qd-inv-warn', {}, 'اختر الخزينة من تبويب «السداد» للفاتورة النقدية.');
    if (doc.currency !== 'LYD' && doc.basis === 'actual' && !fin(doc.rate)) return h('div.qd-inv-warn', {}, 'أدخل سعر الصرف الفعلي.');
    return doc.lines.length ? h('div.qd-inv-ok', {}, 'كل البنود مكتملة وجاهزة للترحيل.') : h('div.qd-muted', {}, 'أضف أصنافاً من السطر الأخير في الجدول.');
  }

  // الشريط العلوي: العنوان والحالة، والسابق/التالي بترتيب القائمة (الأحدث أولاً)، والأزرار الذكية
  function topBar(postable) {
    const nav = (id, label, glyph) => h('button.qd-btn-secondary.qd-pi-nav', { type: 'button', disabled: !id, 'aria-label': label, title: label,
      on: { click: async () => { if (id && await leaveOk()) openDoc(id); } } }, glyph);
    const printItems = printMenuItems((k) => printDoc(k), { a4Label: 'فاتورة A4', showNoPrice: true });
    const links = doc.links || {};
    const entries = (links.entries || []).length;
    const receipts = links.receipts || [];
    const retList = links.return_list || [];
    const secondary = doc.status === 'draft' ? [
      canEdit ? { label: 'من استلام', onClick: fromReceiptDialog } : null,
      doc.lines.length ? { label: 'تكرار الفاتورة', onClick: duplicate } : null,
      doc.id && canEdit ? { label: 'حذف المسودة', onClick: remove } : null,
    ] : [
      receipts.length ? { label: `الاستلام (${receipts.length})`, onClick: () => openLinkedList('أذونات الاستلام المرتبطة', receipts, '#/purchases/receipts') } : null,
      { label: `التكاليف الإضافية (${links.landed_costs || 0})`, onClick: () => { tab = 'lc'; paint(); } },
      { label: `المرتجع (${links.returns || 0})`, onClick: () => openReturnsSmart(retList) },
      { label: `القيد (${entries})`, onClick: () => { tab = 'log'; paint(); } },
      canEdit ? { label: 'تكرار الفاتورة', onClick: duplicate } : null,
      doc.status === 'posted' && canEdit ? { label: 'عكس الفاتورة', onClick: reverse, danger: true } : null,
    ];
    const sec = secondary.filter(Boolean);
    const primary = doc.status === 'draft' && canEdit ? [
      h('button.qd-btn-secondary.qd-pi-save', { type: 'button', disabled: busy, on: { click: () => save() } }, 'حفظ', h('span.qd-pi-kbd', {}, 'Ctrl+S')),
      h('button.qd-btn-primary', { type: 'button', disabled: busy || !postable, 'data-post': '1', on: { click: post } }, 'ترحيل', h('span.qd-pi-kbd', {}, 'Ctrl+↵')),
    ] : [];
    return h('div.qd-pi-bar', {},
      h('div.qd-pi-ttl', {}, h('b', {}, 'فاتورة شراء'), statusChip(doc.status), doc.number ? h('span.qd-code', { dir: 'ltr' }, doc.number) : null),
      h('div.qd-pi-navs', {}, nav(doc.prev, 'الأحدث', '›'), nav(doc.next, 'الأقدم', '‹')),
      h('div.qd-pi-tools', {},
        // على الشاشة الواسعة: الأزرار الذكية ظاهرة؛ على الجوال تنتقل إلى «المزيد»
        ...sec.map((it) => h(`button.${it.danger ? 'qd-btn-danger' : 'qd-btn-secondary'}.qd-pi-sec`, { type: 'button', disabled: it.disabled || busy, title: it.title, on: { click: it.onClick } }, it.label)),
        h('div.qd-pi-sec', {}, menuButton(h('span', {}, icon('printer', { size: 16 }), ' طباعة ▾'), printItems, { aria: 'طباعة' })),
        h('div.qd-pi-more', {}, menuButton('المزيد ▾', [...sec, ...printItems.map((x) => ({ ...x, label: `طباعة: ${x.label}` }))])),
        ...primary));
  }

  function header() {
    const dis = ro();
    const field = (label, input, cls = '') => h(`label.qd-inv-field${cls}`, {}, h('span', {}, label), input);
    const supSel = h('select', { disabled: dis, 'aria-label': 'المورد', on: { change: (e) => { doc.supplier = e.target.value; touch(); doc.summary = null; doc.advances = []; loadSummary(true); checkNo(); paint(); } } },
      h('option', { value: '', selected: !doc.supplier }, 'اختر المورد'), ...suppliers.map((s) => h('option', { value: s.id, selected: doc.supplier === s.id }, s.name)));
    if (doc.supplier && !suppliers.some((s) => s.id === doc.supplier)) supSel.appendChild(h('option', { value: doc.supplier, selected: true }, doc.supplierName || 'مورد'));
    const noIn = h('input', { value: doc.supplierNo, maxlength: 60, dir: 'ltr', disabled: dis, 'aria-label': 'رقم فاتورة المورد', placeholder: settings.settings.require_supplier_no ? 'إلزامي' : 'اختياري',
      on: { input: (e) => { doc.supplierNo = e.target.value; touch(); }, change: () => { checkNo(); } } });
    const whSel = h('select', { disabled: dis, 'aria-label': 'المخزن', on: { change: (e) => { doc.warehouse = e.target.value; const w = warehouses.find((x) => x.id === doc.warehouse); if (w?.home_branch_id) doc.branch = w.home_branch_id; touch(); if (shown('avail')) doc.lines.forEach((l) => { l.avail = undefined; loadAvail(l); }); paint(); } } },
      ...warehouses.map((w) => h('option', { value: w.id, selected: doc.warehouse === w.id }, w.name)));
    if (doc.warehouse && !warehouses.some((w) => w.id === doc.warehouse)) whSel.appendChild(h('option', { value: doc.warehouse, selected: true }, 'مخزن غير متاح'));
    const paySel = h('select', { disabled: dis, 'aria-label': 'الدفع', on: { change: (e) => { doc.settlement = e.target.value; touch(); paint(); } } },
      h('option', { value: 'credit', selected: doc.settlement === 'credit' }, 'آجل'), h('option', { value: 'cash', selected: doc.settlement === 'cash' }, 'نقداً'));
    return h('div.qd-pi-hdr', {},
      h('div.qd-pi-supcell', {}, field('المورد *', supSel), sumSlot()),
      h('div', {}, field('رقم فاتورة المورد', noIn), dupSlot()),
      field('التاريخ', h('input', { type: 'date', value: doc.date, disabled: dis, 'aria-label': 'التاريخ', on: { change: (e) => { doc.date = e.target.value; touch(); checkNo(); } } })),
      field('المخزن *', whSel),
      field('العملة', curSelect()),
      h('div.qd-inv-field.qd-pi-ratecell', {}, h('span', {}, 'سعر الصرف'), rateBox()),
      field('الدفع', paySel));
  }

  function sumSlot() {
    const sm = doc.summary;
    return h('div.qd-pi-sumslot', {}, !doc.supplier ? null : !sm ? h('small.qd-muted.qd-pi-sum', {}, '...')
      : h('small.qd-pi-sum', {}, `الرصيد المستحق ${money(sm.balance)} د.ل`,
        sm.advances?.length ? h('span.qd-text-warn', {}, ` · دفعة مقدمة متاحة ${sm.advances.map((a) => `${money(a.open_tx)} ${curName(a.currency)}`).join('، ')}`) : null));
  }
  function dupSlot() {
    return h('div.qd-pi-dupslot', { 'aria-live': 'polite' }, !doc.dup ? null : doc.dup.duplicate ? h('small.qd-pi-dup.qd-bad', {}, `مكرر: مُسجَّل في ${doc.dup.number || 'فاتورة مُرحَّلة'}`)
      : doc.dup.nearby?.length ? h('small.qd-pi-dup', {}, `للمورد ${doc.dup.nearby.length} ${doc.dup.nearby.length === 1 ? 'فاتورة' : 'فواتير'} قريبة التاريخ. تأكد أنها ليست نفسها.`) : null);
  }
  function curSelect() {
    const curs = [...new Set(['LYD', 'USD', 'EUR', ...(doc.currency ? [doc.currency] : []), ...treasuries.map((t) => t.currency)])];
    return h('select.qd-pi-cur', { disabled: ro(), 'aria-label': 'العملة', on: { change: (e) => { doc.currency = e.target.value; if (doc.currency === 'LYD') doc.rate = NaN; doc.advances = []; doc.treasury = ''; touch(); paint(); } } },
      ...curs.map((c) => h('option', { value: c, selected: doc.currency === c }, c === 'LYD' ? 'دينار' : c)));
  }
  function rateBox() {
    const dis = ro();
    return doc.currency === 'LYD' ? h('div.qd-pi-rate', {}, h('span.qd-muted', {}, 'عملة الشركة: السعر 1'))
      : h('div.qd-pi-rate', {},
        h('div.qd-pi-basis', { role: 'group', 'aria-label': 'أساس السعر' }, ...Object.entries(BASIS).map(([k, l]) => h(`button.qd-inv-fchip${doc.basis === k ? '.qd-on' : ''}`, {
          type: 'button', disabled: dis, 'aria-pressed': doc.basis === k ? 'true' : 'false', on: { click: () => { doc.basis = k; touch(); paint(); } } }, l))),
        doc.status !== 'draft' ? h('span', { dir: 'ltr' }, String(doc.rate))
          : doc.basis === 'actual' ? h('input.qd-inv-num', { inputmode: 'decimal', dir: 'ltr', value: fin(doc.rate) ? String(doc.rate) : '', 'aria-label': 'سعر الصرف', placeholder: 'السعر',
            on: { change: (e) => { doc.rate = num(e.target.value); touch(); paint(); } } })
            : h('small.qd-muted', {}, `يُثبَّت عند الترحيل من السعر ${BASIS[doc.basis]} المعتمد بتاريخ الفاتورة`),
        doc.status === 'draft' && doc.basis === 'actual' ? h('input', { value: doc.rateRef, maxlength: 120, placeholder: 'مرجع السعر (حوالة، صراف)', 'aria-label': 'مرجع السعر', disabled: dis,
          on: { input: (e) => { doc.rateRef = e.target.value; touch(); } } }) : null,
        doc.status !== 'draft' && doc.refRate ? h('small.qd-muted', {}, `المرجع ${BASIS[doc.refType] || ''} ${doc.refRate}${doc.deviation != null ? ` · انحراف ${doc.deviation}%` : ''}`) : null);
  }

  function tabsBar() {
    const t = (k, l) => h(`button.qd-section-tab${tab === k ? '.active' : ''}`, { type: 'button', role: 'tab', 'aria-selected': tab === k ? 'true' : 'false', on: { click: () => { tab = k; paint(); } } }, l);
    return h('div.qd-section-tabs.qd-inv-wtabs', { role: 'tablist' },
      t('lines', `الأصناف (${doc.lines.length})`), t('lc', 'التكاليف الإضافية'), t('pay', 'السداد'), t('notes', 'الملاحظات'), t('log', 'السجل والقيد'));
  }

  // ——— الأصناف ———
  function linesView() {
    const dis = ro();
    const cols = allCols().filter((c) => shown(c.key));
    const tracked = doc.lines.some((l) => l.tracking !== 'none');
    const rows = doc.lines.map((l, i) => h(`tr${lineOk(l) ? '' : '.qd-je-badline'}`, { 'data-i': String(i) },
      h('td.qd-muted', {}, String(i + 1)),
      h('td.qd-pi-item', {}, h('div.qd-inv-name', {}, l.label ? `${l.name} — ${l.label}` : l.name),
        l.code ? h('div.qd-muted.qd-inv-sub', {}, h('span.qd-code', { dir: 'ltr' }, l.code)) : null,
        l.receipt ? h('div.qd-inv-sub', {}, h('span.qd-chip', {}, `من استلام ${l.receiptNumber || ''}`),
          l.priceDeviation > 0 ? h('span.qd-chip.qd-chip-warn', {}, ` انحراف ${l.priceDeviation}%`) : null) : null),
      ...cols.map((c) => h(`td.qd-pi-c-${c.key}`, { 'data-label': c.label }, lineCell(l, c))),
      tracked ? h('td', { 'data-label': 'التتبع' }, trackingButton(l, dis)) : null,
      h('td.qd-pi-del', {}, dis ? null : h('button.qd-link-btn', { type: 'button', 'aria-label': `حذف السطر ${i + 1}`, on: { click: () => { doc.lines.splice(i, 1); touch(); paint(); } } }, '✕'))));
    const gear = h('button.qd-btn-secondary.qd-inv-mini.qd-pi-gear', { type: 'button', 'aria-label': 'تخصيص الأعمدة', title: 'تخصيص الأعمدة', on: { click: columnsDialog } }, icon('settings', { size: 14 }), ' الأعمدة');
    const span = 3 + cols.length + (tracked ? 1 : 0);
    return h('div', {},
      h('div.qd-pi-linetools', {}, gear,
        dis ? null : h('button.qd-btn-secondary.qd-inv-mini', { type: 'button', on: { click: importDialog } }, icon('upload', { size: 14 }), ' استيراد من إكسل'),
        dis ? null : h('span.qd-muted.qd-pi-keys', {}, 'Enter التالي · ↑↓ بين السطور · F2 سطر الإدخال · Ctrl+D تكرار السطر · Ctrl+Delete حذفه')),
      h('div.qd-table-wrap', {}, h('table.qd-table.qd-inv-lines.qd-pi-lines', { on: { keydown: gridKeys } },
        h('thead', {}, h('tr', {}, h('th', {}, 'م'), h('th', {}, 'الصنف'), ...cols.map((c) => h('th', {}, c.label)), tracked ? h('th', {}, 'التتبع') : null, h('th', { 'aria-label': 'حذف' }))),
        h('tbody', {}, ...rows, dis ? null : entryRow(span)))));
  }

  function lineCell(l, c) {
    const dis = ro();
    const numIn = (l, key, label, after) => h('input.qd-inv-num', { inputmode: 'decimal', dir: 'ltr', value: fin(l[key]) ? String(l[key]) : '', 'aria-label': label, 'data-k': key,
      on: { change: (e) => { l[key] = num(e.target.value); after?.(); touch(); paint(); } } });
    const cell = (c) => {
      switch (c.key) {
        case 'unit': return dis || !l.units.length ? h('span', {}, l.unitName || l.baseUnit, l.factor > 1 ? h('span.qd-muted', {}, ` ×${qty(l.factor)}`) : null)
          : h('select.qd-inv-mini', { 'aria-label': 'الوحدة', on: { change: (e) => setUnit(l, e.target.value) } },
            h('option', { value: '', selected: !l.unit }, l.baseUnit), ...buyUnits(l.units, l.unit).map((u) => h('option', { value: u.id, selected: l.unit === u.id }, `${u.unit} ×${qty(u.factor)}`)));
        case 'qty': return dis ? qty(l.qty) : numIn(l, 'qty', 'الكمية');
        case 'bonus': return dis ? qty(l.bonus) : numIn(l, 'bonus', 'البونص');
        case 'price': return h('div', {}, dis ? money(l.price) : numIn(l, 'price', 'السعر'), h('span.qd-pi-lastslot', {}, lastPriceHint(l)));
        case 'disc': return dis ? (l.disc ? `${l.disc}%` : '—') : numIn(l, 'disc', 'الخصم %');
        case 'tax': return dis ? money(l.tax) : numIn(l, 'tax', 'الضريبة');
        case 'total': return h('b', {}, money(netOf(l)));
        case 'avail': return h('span.qd-muted', {}, l.avail === undefined ? '…' : l.avail === null ? '—' : qty(l.avail));
        case 'wh': return dis ? whName(l.warehouse || doc.warehouse)
          : h('select.qd-inv-mini', { 'aria-label': 'مخزن السطر', on: { change: (e) => { l.warehouse = e.target.value || null; touch(); } } },
            h('option', { value: '', selected: !l.warehouse }, 'مخزن الفاتورة'), ...warehouses.map((w) => h('option', { value: w.id, selected: l.warehouse === w.id }, w.name)));
        case 'note': return dis ? (l.note || '—') : h('input.qd-inv-mini', { value: l.note, maxlength: 200, 'aria-label': 'ملاحظة السطر', on: { input: (e) => { l.note = e.target.value; touch(); } } });
        default: return c.cf ? (l.cf?.[c.cf] || h('span.qd-muted', {}, '—')) : '';
      }
    };
    return cell(c);
  }

  function lastPriceHint(l) {
    if (settings.settings.show_last_price === false || !doc.supplier || ro()) return null;
    if (l.lastPrice === undefined) { loadLastPrice(l); return null; }
    if (!l.lastPrice) return null;
    const lp = l.lastPrice;
    return h('small.qd-muted.qd-pi-last', { title: lp.number || '' }, `آخر سعر من المورد ${money(lp.price)} ${curName(lp.currency)}${lp.factor > 1 ? ` (×${qty(lp.factor)})` : ''} · ${dateOnly(lp.doc_date)}`);
  }
  async function loadLastPrice(l) {
    l.lastPrice = null;
    try {
      const r = await list(`${base()}/suppliers/${doc.supplier}/last-price?variant=${l.variant}`);
      l.lastPrice = r?.price != null ? r : null;
      if (l.lastPrice && doc) live();
    } catch { /* بلا تلميح */ }
  }
  async function loadAvail(l) {
    if (l.avail !== undefined) return;
    l.avail = null;
    try {
      const res = await list(`${base()}/stock-balances?q=${encodeURIComponent(l.code || l.name)}&warehouse=${l.warehouse || doc.warehouse}`);
      const row = (res.items || []).find((x) => x.id === l.variant);
      l.avail = row ? Number(row.total) : 0;
    } catch { l.avail = null; }
    if (doc) live();
  }

  function setUnit(l, unitId) {
    const u = l.units.find((x) => x.id === unitId);
    const f = u ? Number(u.factor) : 1;
    if (fin(l.price)) l.price = round3((l.price / l.factor) * f); // السعر يتبع الوحدة
    l.unit = u ? u.id : null; l.unitName = u ? u.unit : l.baseUnit; l.factor = f;
    touch(); paint();
  }

  function trackingButton(l, dis) {
    if (l.tracking !== 'serial' && l.tracking !== 'lot') return h('span.qd-muted', {}, '—');
    const need = needQty(l);
    const txt = l.tracking === 'serial' ? `${l.serials.length} من ${qty(need)}` : l.lots.length ? l.lots.map((x) => `دفعة ${x.lot_no}`).join('، ') : 'أدخل الدفعة';
    return h(`button.qd-inv-trk${trackingOk(l) ? '.qd-good' : '.qd-bad'}`, { type: 'button', on: { click: () => editTracking(l, dis) } }, trackingChip(l.tracking, { expiry: l.expiry }), ' ', txt);
  }

  async function editTracking(l, dis) {
    const need = needQty(l);
    if (l.tracking === 'serial') {
      if (dis) { toast(l.serials.join('، ') || 'بلا أرقام'); return; }
      const got = await scanDialog({ title: `الأرقام التسلسلية: ${l.name}`, need, initial: l.serials });
      if (got) { l.serials = got; touch(); paint(); }
      return;
    }
    const rows = l.lots.map((x) => ({ ...x }));
    if (!rows.length) rows.push({ lot_no: '', expiry: '', qty: need });
    const done = await openDialog((panel, close) => {
      const box = h('div');
      const sum = h('p.qd-muted');
      const paintSum = () => { sum.textContent = `مجموع الدفعات ${qty(rows.reduce((a, x) => a + (fin(x.qty) ? x.qty : 0), 0))} من ${qty(need)} ${l.baseUnit}`; };
      const draw = () => {
        mount(box, rows.map((x, i) => h('div.qd-inv-unit-row', {},
          h('input', { value: x.lot_no, placeholder: 'رقم الدفعة', dir: 'ltr', disabled: dis, 'aria-label': 'رقم الدفعة', on: { input: (e) => { x.lot_no = e.target.value.trim(); } } }),
          h('input', { type: 'date', value: x.expiry || '', disabled: dis, 'aria-label': 'تاريخ الانتهاء', on: { change: (e) => { x.expiry = e.target.value; } } }),
          h('input', { value: fin(x.qty) ? String(x.qty) : '', inputmode: 'decimal', dir: 'ltr', placeholder: 'الكمية', disabled: dis, 'aria-label': 'كمية الدفعة', on: { input: (e) => { x.qty = num(e.target.value); paintSum(); } } }),
          dis ? null : h('button.qd-link-btn', { type: 'button', 'aria-label': 'حذف الدفعة', on: { click: () => { rows.splice(i, 1); draw(); } } }, '✕'))));
        paintSum();
      };
      draw();
      mount(panel, [h('h2', {}, `الدفعات: ${l.name}`), h('p.qd-muted', {}, 'الكمية المطلوبة تشمل البونص، بالوحدة الأساسية.'), box,
        dis ? null : h('button.qd-link-btn', { type: 'button', on: { click: () => { rows.push({ lot_no: '', expiry: '', qty: NaN }); draw(); } } }, '+ دفعة'), sum,
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(undefined) } }, 'إلغاء'),
          dis ? null : h('button.qd-btn-primary', { type: 'button', on: { click: () => close(rows.filter((x) => x.lot_no)) } }, 'حفظ'))]);
    });
    if (!done || dis) return;
    l.lots = done; touch(); paint();
  }

  // ——— سطر الإدخال: باركود أو اسم (اقتراحات) أو المنتقي المفلتر ———
  let suggest = [];
  let suggestAt = 0;
  let entryText = '';
  function entryRow(span) {
    const codeIn = h('input.qd-inv-mini', { dir: 'ltr', placeholder: 'باركود', 'aria-label': 'الباركود', autocomplete: 'off',
      on: { keydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); byBarcode(e.target.value.trim()); } } } });
    const nameIn = h('input.qd-inv-mini.qd-inv-grow#enName', { value: entryText, placeholder: 'اكتب اسم الصنف أو رقمه', 'aria-label': 'إضافة صنف', autocomplete: 'off' });
    const menu = h('div.qd-inv-acmenu', { role: 'listbox' });
    menu.hidden = true;
    let timer = null;
    let ctl = null;
    const drawMenu = () => {
      if (!menu.isConnected) return;
      menu.hidden = !suggest.length;
      mount(menu, suggest.map((p, k) => h(`div.qd-inv-aci${k === suggestAt ? '.qd-on' : ''}`, { role: 'option', 'aria-selected': k === suggestAt ? 'true' : 'false',
        on: { mousedown: (e) => { e.preventDefault(); pick(p); } } }, h('b', {}, p.name), h('span.qd-muted', {}, ` ${p.code || ''} · ${p.base_unit}`))));
    };
    nameIn.addEventListener('input', () => {
      clearTimeout(timer);
      entryText = nameIn.value;
      const q = nameIn.value.trim();
      if (!q) { suggest = []; drawMenu(); return; }
      timer = setTimeout(async () => {
        ctl?.abort(); ctl = new AbortController();
        try {
          const res = await list(`${base()}/items?q=${encodeURIComponent(q)}`, { signal: ctl.signal });
          if (!nameIn.isConnected) return;
          suggest = (res.items || []).filter((p) => p.kind !== 'service' && p.status === 'active').slice(0, 6);
          suggestAt = 0; drawMenu();
        } catch (err) { if (err.name !== 'AbortError') toast(err.message, { kind: 'error' }); }
      }, 200);
    });
    nameIn.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' && suggest.length) { e.preventDefault(); suggestAt = (suggestAt + 1) % suggest.length; drawMenu(); }
      if (e.key === 'ArrowUp' && suggest.length) { e.preventDefault(); suggestAt = (suggestAt - 1 + suggest.length) % suggest.length; drawMenu(); }
      if (e.key === 'Enter') { e.preventDefault(); if (suggest[suggestAt]) pick(suggest[suggestAt]); }
      if (e.key === 'Escape') { suggest = []; drawMenu(); }
    });
    nameIn.addEventListener('blur', () => setTimeout(() => { suggest = []; drawMenu(); }, 150));
    // .ipk: زر المنتقي المفلتر بجانب حقل الإدخال السريع
    const ipk = h('button.qd-btn-secondary.qd-inv-mini.qd-pi-ipk', { type: 'button', 'aria-label': 'منتقي الأصناف المفلتر', title: 'منتقي الأصناف المفلتر', on: { click: fromPicker } }, icon('filter', { size: 16 }));
    return h('tr.qd-inv-entry', {}, h('td.qd-muted', {}, '+'), h('td', { colspan: span - 1 }, h('div.qd-inv-acwrap', {}, codeIn, nameIn, ipk, menu)));
  }

  async function fromPicker() {
    const got = await pickItems({ title: 'أصناف فاتورة الشراء', warehouse: doc.warehouse });
    for (const g of got) doc.lines.push(newLine(g.item, g.variant, null, g.qty));
    if (got.length) { touch(); paint(); toast(`أُضيف ${got.length} صنفاً`); }
  }

  function newLine(p, v, unitId, q = 1) {
    const u = unitId ? (v.units || []).find((x) => x.id === unitId) : (v.units || []).find((x) => x.buyDefault && x.canBuy !== false);
    const l = {
      variant: v.id, unit: u ? u.id : null, units: v.units || [], unitName: u ? u.unit : p.base_unit, factor: u ? Number(u.factor) : 1, baseUnit: p.base_unit,
      name: p.name, code: p.code, label: (p.variants || []).length > 1 ? v.label : null, qty: q, bonus: 0, price: NaN, disc: 0, tax: 0, warehouse: null, note: '',
      tracking: p.tracking?.kind || 'none', expiry: Boolean(p.tracking?.expiry), lots: [], serials: [], lastPrice: undefined, avail: undefined, cf: cfOfItem(p),
    };
    if (shown('avail')) loadAvail(l);
    if (!p.fields && p.id && cfDefs.some((f) => f.status === 'active' && (f.invoice_column || f.print))) loadCf(l, p.id);
    return l;
  }

  // نتيجة البحث بلا قيم الحقول المخصصة: تُقرأ من بطاقة الصنف وتُكتب في السطر دون إعادة رسم ما يُكتب فيه
  async function loadCf(l, productId) {
    try {
      const full = await list(`${base()}/items/${productId}`);
      l.cf = cfOfItem(full);
      if (doc && doc.lines.includes(l)) live();
    } catch { /* يبقى السطر بلا قيم حتى يُعاد فتح الفاتورة */ }
  }

  function addLine(line) {
    const same = doc.lines.find((l) => l.variant === line.variant && l.unit === line.unit && l.tracking === 'none' && !l.note);
    if (same) same.qty = round3((fin(same.qty) ? same.qty : 0) + 1);
    else doc.lines.push(line);
    touch(); paint();
    toast(`أُضيف «${line.name}»`);
    // التركيز على سعر السطر المضاف، فالإدخال السريع يكمل بالسعر
    setTimeout(() => page.querySelector(`tr[data-i="${doc.lines.indexOf(same || line)}"] input[data-k="price"]`)?.focus(), 20);
  }

  async function itemWithVariant(productId, variantId) {
    const p = await list(`${base()}/items/${productId}`);
    const vs = (p.variants || []).filter((v) => v.status !== 'inactive');
    let v = variantId ? vs.find((x) => x.id === variantId) : vs[0];
    if (!variantId && vs.length > 1) {
      v = await openDialog((panel, close) => mount(panel, [h('h2', {}, `اختر شكل «${p.name}»`),
        h('div.qd-inv-choices', {}, ...vs.map((x) => h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(x) } }, x.label || x.sku || 'بلا اسم'))),
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(undefined) } }, 'إلغاء'))]));
    }
    return { p, v };
  }

  async function pick(item) {
    suggest = [];
    entryText = '';
    try {
      const { p, v } = await itemWithVariant(item.id, null);
      if (v) addLine(newLine(p, v, null));
    } catch (err) { toast(err.message, { kind: 'error' }); }
  }

  async function byBarcode(code) {
    if (!code) return;
    try {
      const { body } = await get(`${base()}/barcodes?code=${encodeURIComponent(code)}`);
      if (!body?.variant_id || body.kind === 'service') { toast('لا صنف مخزني بهذا الباركود', { kind: 'error' }); return; }
      const { p, v } = await itemWithVariant(body.product_id, body.variant_id);
      if (v) addLine(newLine(p, v, body.unit_id));
    } catch (err) {
      toast(err.code === 'NOT_FOUND' || err.code === 'VALIDATION' ? 'لا صنف بهذا الباركود' : err.message, { kind: 'error' });
    }
  }

  // لوحة المفاتيح في الجدول: Enter للحقل التالي، ↑↓ بين السطور، Ctrl+D تكرار، Ctrl+Delete حذف
  function gridKeys(e) {
    const tr = e.target.closest('tr[data-i]');
    if (!tr || ro()) return;
    const i = Number(tr.dataset.i);
    const key = e.target.dataset?.k;
    if (e.ctrlKey && (e.key === 'd' || e.key === 'D')) {
      e.preventDefault();
      e.target.dispatchEvent(new Event('change'));
      doc.lines.splice(i + 1, 0, { ...doc.lines[i], lots: [], serials: [] });
      touch(); paint(); return;
    }
    if (e.ctrlKey && e.key === 'Delete') { e.preventDefault(); doc.lines.splice(i, 1); touch(); paint(); return; }
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && key) {
      e.preventDefault();
      e.target.dispatchEvent(new Event('change'));
      const j = e.key === 'ArrowDown' ? i + 1 : i - 1;
      setTimeout(() => (page.querySelector(`tr[data-i="${j}"] input[data-k="${key}"]`) || page.querySelector('#enName'))?.focus(), 10);
      return;
    }
    if (e.key === 'Enter' && e.target.tagName === 'INPUT') {
      e.preventDefault();
      const inputs = [...tr.querySelectorAll('input')];
      const at = inputs.indexOf(e.target);
      e.target.dispatchEvent(new Event('change'));
      setTimeout(() => {
        const row = page.querySelector(`tr[data-i="${i}"]`);
        const next = row ? [...row.querySelectorAll('input')][at + 1] : null;
        (next || page.querySelector(`tr[data-i="${i + 1}"] input`) || page.querySelector('#enName'))?.focus();
      }, 10);
    }
  }

  // ——— ⚙ اختيار الأعمدة لكل مستخدم ———
  async function columnsDialog() {
    const req = settings.settings.required_columns || [];
    const hid = settings.settings.hidden_columns || [];
    const opt = allCols().filter((c) => !c.fixed);
    const chosen = new Set(opt.filter((c) => shown(c.key)).map((c) => c.key));
    const got = await openDialog((panel, close) => mount(panel, [h('h2', {}, 'أعمدة جدول الأصناف'),
      h('p.qd-muted', {}, 'اختيارك يُحفظ لك وحدك. الكمية والسعر والإجمالي ثابتة.'),
      ...opt.map((c) => h('label.qd-inv-radio', {}, h('input', { type: 'checkbox', checked: chosen.has(c.key), disabled: req.includes(c.key) || hid.includes(c.key),
        on: { change: (e) => { if (e.target.checked) chosen.add(c.key); else chosen.delete(c.key); } } }), c.label,
        req.includes(c.key) ? h('span.qd-muted', {}, ' (يفرضه المدير)') : hid.includes(c.key) ? h('span.qd-muted', {}, ' (أخفاه المدير)') : null)),
      h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(undefined) } }, 'إلغاء'),
        h('button.qd-btn-primary', { type: 'button', on: { click: () => close([...chosen]) } }, 'حفظ'))]));
    if (!got) return;
    const r = await command(`${base()}/commands/ui.set_prefs`, { screen: SCREEN, prefs: { columns: got } }, { intent: `ui.set_prefs:${SCREEN}` });
    if (!r.ok) { toast(r.error?.message || 'تعذّر حفظ الأعمدة', { kind: 'error' }); return; }
    prefs.columns = got;
    if (shown('avail')) doc.lines.forEach(loadAvail);
    paint();
    toast('حُفظت الأعمدة.');
  }

  // ——— استيراد Excel/CSV: لصق من Excel أو ملف CSV (عمود الباركود أو رقم الصنف، الكمية، السعر، الخصم %) ———
  async function importDialog() {
    const rows = await openDialog((panel, close) => {
      const area = h('textarea.qd-inv-serials', { rows: 8, dir: 'ltr', 'aria-label': 'بيانات الاستيراد', placeholder: 'barcode,qty,price,discount%' });
      const file = h('input', { type: 'file', accept: '.csv,text/csv,text/plain', 'aria-label': 'ملف جدول بيانات',
        on: { change: async (e) => { const f = e.target.files?.[0]; if (f) area.value = await f.text(); } } });
      mount(panel, [h('h2', {}, 'استيراد أصناف'),
        h('p.qd-muted', {}, 'انسخ الأعمدة من إكسل والصقها هنا، أو اختر ملف جدول بيانات (CSV). الأعمدة بالترتيب: الباركود أو رقم الصنف، الكمية، السعر، الخصم %.'),
        file, area,
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(undefined) } }, 'إلغاء'),
          h('button.qd-btn-primary', { type: 'button', on: { click: () => close(area.value) } }, 'استيراد'))]);
    });
    if (!rows) return;
    const lines = rows.split(/\r?\n/).map((s) => s.split(/\t|,|;/).map((x) => x.trim().replace(/^"|"$/g, ''))).filter((c) => c[0]);
    let added = 0;
    const missed = [];
    for (const [code, q, price, disc] of lines) {
      if (!fin(num(q)) && added === 0 && missed.length === 0 && !/^\d/.test(code)) continue; // سطر العناوين
      try {
        // eslint-disable-next-line no-await-in-loop
        let found = await get(`${base()}/barcodes?code=${encodeURIComponent(code)}`).then((r) => r.body, () => null);
        let pv = null;
        if (found?.variant_id) pv = await itemWithVariant(found.product_id, found.variant_id); // eslint-disable-line no-await-in-loop
        else {
          const res = await list(`${base()}/items?q=${encodeURIComponent(code)}`); // eslint-disable-line no-await-in-loop
          const p = (res.items || []).find((x) => x.code === code && x.kind !== 'service');
          if (p) { pv = await itemWithVariant(p.id, (p.variants || [])[0]?.id); found = { unit_id: null }; } // eslint-disable-line no-await-in-loop
        }
        if (!pv?.v) { missed.push(code); continue; }
        const l = newLine(pv.p, pv.v, found?.unit_id || null, fin(num(q)) ? num(q) : 1);
        if (fin(num(price))) l.price = num(price);
        if (fin(num(disc))) l.disc = num(disc);
        doc.lines.push(l);
        added += 1;
      } catch { missed.push(code); }
    }
    touch(); paint();
    toast(`أُضيف ${added} سطراً${missed.length ? `، ولم يُعرف ${missed.length}: ${missed.slice(0, 5).join('، ')}` : ''}`, { kind: missed.length ? 'error' : 'success' });
  }

  // ——— التبويبات الأخرى ———
  function landedView() {
    const listLc = doc.links?.landed_cost_list || [];
    return h('div.qd-inv-je', {},
      h('p', {}, 'التكاليف الإضافية (الشحن، الجمارك، التخليص، المناولة) تُرسمل على تكلفة المخزون وفق IAS 2 بخمس طرق توزيع: القيمة، الكمية، الوزن، الحجم، أو يدوياً.'),
      doc.status === 'posted' && canLc ? h('p', {}, h('button.qd-btn-primary', { type: 'button', on: { click: () => { window.location.hash = `#/purchases/landed-costs?invoice=${doc.id}`; } } }, '+ سند تكاليف إضافية لهذه الفاتورة')) : null,
      listLc.length ? h('ul.qd-inv-log', {}, ...listLc.map((x) => h('li', {},
        h('span.qd-code', { dir: 'ltr' }, x.number || 'مسودة'), ` · ${dateOnly(x.date)} · ${money(x.total_base)} د.ل · `,
        h('a', { href: `#/purchases/landed-costs?open=${x.id}` }, 'فتح السند'))))
        : h('p.qd-muted', {}, 'لا سندات تكاليف إضافية مرتبطة بهذه الفاتورة بعد.'));
  }

  async function openLinkedList(title, items, baseHash) {
    if (items.length === 1) { window.location.hash = `${baseHash}?open=${items[0].id}`; return; }
    await openDialog((panel, close) => mount(panel, [
      h('h2', {}, title),
      h('div.qd-inv-choices', {}, ...items.map((x) => h('button.qd-btn-secondary', { type: 'button', on: { click: () => { close(); window.location.hash = `${baseHash}?open=${x.id}`; } } },
        `${x.number || 'مستند'} · ${x.date ? dateOnly(x.date) : ''}`))),
      h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'إغلاق')),
    ]));
  }

  async function openReturnsSmart(retList) {
    if (!retList.length) {
      if (doc.status === 'posted' && canRet) window.location.hash = `#/purchases/returns?invoice=${doc.id}`;
      else toast('لا مرتجعات على هذه الفاتورة.');
      return;
    }
    if (retList.length === 1 && doc.status !== 'posted') { window.location.hash = `#/purchases/returns?open=${retList[0].id}`; return; }
    await openDialog((panel, close) => mount(panel, [
      h('h2', {}, 'مرتجعات الفاتورة'),
      h('div.qd-inv-choices', {}, ...retList.map((x) => h('button.qd-btn-secondary', { type: 'button', on: { click: () => { close(); window.location.hash = `#/purchases/returns?open=${x.id}`; } } },
        `${x.number || 'مسودة'} · ${dateOnly(x.date)} · ${money(x.total_tx)} ${curName(doc.currency)}`))),
      h('div.qd-modal-actions', {},
        doc.status === 'posted' && canRet ? h('button.qd-btn-primary', { type: 'button', on: { click: () => { close(); window.location.hash = `#/purchases/returns?invoice=${doc.id}`; } } }, '+ مرتجع جديد') : null,
        h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'إغلاق')),
    ]));
  }

  async function fromReceiptDialog() {
    if (!doc.supplier) { toast('اختر المورد أولاً لإظهار أذونات الاستلام المفتوحة له.', { kind: 'error' }); return; }
    let items = [];
    try {
      const res = await list(`${base()}/open-receipt-lines?supplier=${doc.supplier}`);
      items = (res.items || []).filter((x) => x.currency === doc.currency);
    } catch (err) { toast(err.message, { kind: 'error' }); return; }
    if (!items.length) { toast('لا سطور استلام غير مفوترة لهذا المورد بهذه العملة.'); return; }
    const picked = new Set();
    const got = await openDialog((panel, close) => mount(panel, [
      h('h2', {}, 'إدراج أصناف من أذن استلام'),
      h('p.qd-muted', {}, 'اختر السطور غير المفوترة لتطابق الفاتورة مع الاستلام (المطابقة الثلاثية).'),
      h('div.qd-table-wrap', {}, h('table.qd-table', {},
        h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, 'الاستلام'), h('th', {}, 'الصنف'), h('th', {}, 'المتبقي'), h('th', {}, 'سعر الاستلام'))),
        h('tbody', {}, ...items.map((it, idx) => h('tr', {},
          h('td', {}, h('input', { type: 'checkbox', on: { change: (e) => { if (e.target.checked) picked.add(idx); else picked.delete(idx); } } })),
          h('td', {}, h('span.qd-code', { dir: 'ltr' }, it.receipt_number)),
          h('td', {}, it.label ? `${it.product_name} — ${it.label}` : it.product_name),
          h('td', {}, `${qty(it.uninvoiced_qty)} ${it.unit_name || it.base_unit}`),
          h('td', {}, money(it.price))))))),
      h('div.qd-modal-actions', {},
        h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(null) } }, 'إلغاء'),
        h('button.qd-btn-primary', { type: 'button', on: { click: () => close([...picked].map((i) => items[i])) } }, 'إدراج المختار')),
    ]));
    if (!got?.length) return;
    for (const it of got) {
      doc.lines.push({
        variant: it.variant_id, unit: it.unit_id || null, units: [], unitName: it.unit_name || it.base_unit,
        factor: Number(it.factor || 1), baseUnit: it.base_unit, name: it.product_name, label: it.label, code: '',
        qty: Number(it.uninvoiced_qty), bonus: 0, price: Number(it.price), disc: 0, tax: 0, warehouse: it.warehouse_id || null,
        note: '', tracking: 'none', expiry: false, lots: [], serials: [], lastPrice: undefined, avail: undefined,
        receipt: it.receipt_id, receipt_line: Number(it.line_no), receiptNumber: it.receipt_number, receiptPrice: Number(it.price),
      });
    }
    touch(); paint();
    toast(`أُدرج ${got.length} سطر من الاستلام.`);
  }

  function payView(T) {
    const dis = ro();
    const field = (label, input) => h('label.qd-inv-field', {}, h('span', {}, label), input);
    const tre = doc.settlement === 'cash' ? field('الخزينة *', h('select', { disabled: dis, 'aria-label': 'الخزينة', on: { change: (e) => { doc.treasury = e.target.value; touch(); } } },
      ...treasuryOptions(treasuries, doc.treasury, { branch: doc.branch, currency: doc.currency }))) : null;
    const avail = (doc.summary?.advances || []).filter((a) => a.currency === doc.currency);
    const advRows = avail.map((a) => {
      const cur = doc.advances.find((x) => x.item === a.item);
      return h('div.qd-inv-unit-row', {}, h('span', {}, `دفعة ${dateOnly(a.date)} · المتبقي ${money(a.open_tx)} ${curName(a.currency)}`),
        h('input.qd-inv-num', { inputmode: 'decimal', dir: 'ltr', disabled: dis, value: cur ? String(cur.amount) : '', placeholder: 'المخصوم', 'aria-label': 'المخصوم من الدفعة',
          on: { change: (e) => { const v = num(e.target.value); doc.advances = doc.advances.filter((x) => x.item !== a.item); if (fin(v) && v > 0) doc.advances.push({ item: a.item, amount: v }); touch(); paint(); } } }));
    });
    const used = round3(doc.advances.reduce((s, x) => s + x.amount, 0));
    const total = doc.status === 'draft' ? T.total : Number(doc.totals.total);
    return h('div.qd-inv-je', {},
      h('div.qd-inv-grid.qd-pi-paygrid', {},
        field('طريقة الدفع', h('select', { disabled: dis, on: { change: (e) => { doc.settlement = e.target.value; touch(); paint(); } } },
          h('option', { value: 'credit', selected: doc.settlement === 'credit' }, 'آجل (على حساب المورد)'), h('option', { value: 'cash', selected: doc.settlement === 'cash' }, 'نقداً من خزينة'))),
        tre,
        doc.settlement === 'credit' ? field('تاريخ الاستحقاق', h('input', { type: 'date', value: doc.due, disabled: dis, on: { change: (e) => { doc.due = e.target.value; touch(); } } })) : null),
      doc.settlement === 'credit' && (avail.length || doc.advances.length) ? h('fieldset.qd-inv-fs', {}, h('legend', {}, 'الخصم من دفعات مقدمة للمورد'), ...advRows,
        h('p.qd-muted', {}, `المخصوم ${money(used)} · الباقي على المورد ${money(round3(total - used))} ${curName(doc.currency)}`)) : null,
      doc.settlement === 'credit' && !avail.length ? h('p.qd-muted', {}, 'لا دفعات مقدمة مفتوحة لهذا المورد بعملة الفاتورة.') : null);
  }

  function notesView() {
    const dis = ro();
    return h('div.qd-inv-je', {},
      h('label.qd-inv-field', {}, h('span', {}, 'ملاحظات الفاتورة'),
        h('textarea', { rows: 4, maxlength: 1000, disabled: dis, value: doc.note, 'aria-label': 'ملاحظات الفاتورة', on: { input: (e) => { doc.note = e.target.value; touch(); } } })),
      h('p.qd-muted', {}, 'رفع المرفقات (صورة فاتورة المورد وغيرها) يُضاف بعد قرار مكان التخزين.'));
  }

  function logView(T) {
    const r = rateNow();
    const ents = doc.links?.entries || [];
    const kind = { purchase_receipt: 'استلام البضاعة', purchase_invoice: 'فاتورة المورد' };
    const preview = doc.status === 'draft' ? h('table.qd-table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'الحساب'), h('th', {}, 'مدين'), h('th', {}, 'دائن'))),
      h('tbody', {},
        h('tr', {}, h('td', {}, 'المخزون'), h('td', {}, fin(r) ? money(round3(T.goods * r)) : '—'), h('td', {}, '—')),
        T.tax ? h('tr', {}, h('td', {}, 'ضريبة قابلة للاسترداد'), h('td', {}, fin(r) ? money(round3(T.tax * r)) : '—'), h('td', {}, '—')) : null,
        h('tr', {}, h('td', {}, doc.settlement === 'cash' ? 'الخزينة' : 'ذمم المورد'), h('td', {}, '—'), h('td', {}, fin(r) ? money(round3(T.total * r)) : '—')))) : null;
    return h('div.qd-inv-je', {},
      h('ul.qd-inv-log', {},
        doc.createdAt ? h('li', {}, `أُنشئت ${dateTime(doc.createdAt)}`) : h('li', {}, 'لم تُحفظ بعد'),
        doc.postedAt ? h('li', {}, `رُحّلت ${dateTime(doc.postedAt)}`) : null,
        doc.reversedAt ? h('li', {}, `عُكست ${dateTime(doc.reversedAt)}${doc.reversalReason ? `: ${doc.reversalReason}` : ''}`) : null),
      ents.length ? h('div', {}, h('h3', {}, `القيود (${ents.length})`), h('ul.qd-inv-log', {}, ...ents.map((e) => h('li', {}, `${e.kind === 'reversal' ? 'عكس ' : ''}${kind[e.event] || e.event || 'قيد'}`,
        ' · ', h('a', { href: `#/accounting/journal?entry=${e.id}` }, 'فتح في دفتر القيود'))))) : null,
      preview, preview ? h('p.qd-muted', {}, 'يُرحَّل القيد تلقائياً عند ترحيل الفاتورة بحسابات قواعد الترحيل في الشركة.') : null);
  }

  // ——— قراءات الرأس ———
  async function loadSummary(applyDefaults = false) {
    const s = doc.supplier;
    try {
      const sm = await list(`${base()}/suppliers/${s}/summary`);
      if (!doc || doc.supplier !== s) return;
      doc.summary = sm;
      if (applyDefaults && doc.status === 'draft') {
        if (sm.currency && !doc.lines.length) doc.currency = sm.currency;
        if (sm.rate_basis) doc.basis = sm.rate_basis;
        if (sm.payment_terms_days && doc.date) {
          const d = new Date(`${doc.date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + Number(sm.payment_terms_days)); doc.due = d.toISOString().slice(0, 10);
        }
      }
      doc.lines.forEach((l) => { l.lastPrice = undefined; });
      live();
    } catch { if (doc && doc.supplier === s) { doc.summary = { balance: 0, advances: [] }; live(); } }
  }

  let checkSeq = 0;
  async function checkNo() {
    const n = doc.supplierNo.trim();
    if (!doc.supplier || !n || doc.status !== 'draft') { checkSeq += 1; doc.dup = null; live(); return; }
    const seq = ++checkSeq;
    try {
      const r = await list(`${base()}/suppliers/${doc.supplier}/invoice-no-check?no=${encodeURIComponent(n)}&date=${doc.date}${doc.id ? `&invoice=${doc.id}` : ''}`);
      if (seq === checkSeq && doc) { doc.dup = r; live(); }
    } catch { /* الخادم يمنع المكرر عند الترحيل على أي حال */ }
  }

  // ——— الأوامر ———
  function payload() {
    const s = (v) => (v && String(v).trim() ? String(v).trim() : undefined);
    return {
      ...(doc.id ? { invoice: doc.id, version: doc.version } : {}),
      branch: doc.branch, warehouse: doc.warehouse, ...(doc.supplier ? { supplier: doc.supplier } : {}), date: doc.date,
      ...(doc.settlement === 'credit' && doc.due ? { due_date: doc.due } : {}), currency: doc.currency,
      ...(doc.currency !== 'LYD' ? { rate_basis: doc.basis } : {}),
      ...(doc.currency !== 'LYD' && doc.basis === 'actual' && fin(doc.rate) ? { rate: String(doc.rate) } : {}),
      ...(doc.basis === 'actual' && s(doc.rateRef) ? { rate_reference: s(doc.rateRef) } : {}),
      ...(s(doc.supplierNo) ? { supplier_no: s(doc.supplierNo) } : {}),
      settlement: doc.settlement, ...(doc.settlement === 'cash' && doc.treasury ? { treasury: doc.treasury } : {}),
      ...(doc.settlement === 'credit' && doc.advances.length ? { advances: doc.advances } : {}),
      ...(s(doc.note) ? { note: s(doc.note) } : {}),
      lines: doc.lines.map((l) => ({
        variant: l.variant, ...(l.unit ? { unit: l.unit } : {}), ...(fin(l.qty) ? { qty: l.qty } : {}),
        ...(fin(l.bonus) && l.bonus > 0 ? { bonus: l.bonus } : {}), ...(fin(l.price) ? { price: l.price } : {}),
        ...(discAmt(l) > 0 ? { discount: discAmt(l) } : {}), ...(fin(l.tax) && l.tax > 0 ? { tax: l.tax } : {}),
        ...(l.warehouse ? { warehouse: l.warehouse } : {}), ...(l.note.trim() ? { note: l.note.trim() } : {}),
        ...(l.tracking === 'lot' && l.lots.length ? { lots: l.lots.map((x) => ({ lot_no: x.lot_no, ...(x.expiry ? { expiry: x.expiry } : {}), qty: x.qty })) } : {}),
        ...(l.tracking === 'serial' && l.serials.length ? { serials: l.serials } : {}),
        ...(l.receipt ? { receipt: l.receipt, receipt_line: l.receipt_line } : {}),
      })),
    };
  }

  async function run(type, body, { mfa = false } = {}) {
    busy = true; mount(msg, []); paint();
    const go = () => command(`${base()}/commands/${type}`, body, { intent: `${type}:${doc.id || 'new'}` });
    const r = mfa ? await withSecondFactor(go) : await go();
    busy = false;
    if (r.ok) return r.result?.result || r.result || {};
    if (r.cancelled) { paint(); return null; }
    if (r.unknown) {
      mount(msg, unknownOutcomeNotice(r.retry, { onSuccess: () => { toast('تمّت العملية.'); if (doc.id) openDoc(doc.id); else showList(); }, onError: (e) => mount(msg, errorBox(accountingError(e) || e.message)) }));
    } else {
      mount(msg, errorBox(accountingError(r.error) || r.error.message));
      r.error.reasonCode = r.error.details?.reason;
    }
    paint();
    return r.unknown ? null : { error: r.error };
  }

  async function save() {
    if (!doc.warehouse || !doc.branch) { mount(msg, errorBox('اختر المخزن.')); paint(); return false; }
    const res = await run('purchases.save', payload());
    if (!res || res.error) return false;
    doc.id = res.id; doc.version = res.version ?? (doc.version || 0) + 1; doc.dirty = false;
    toast('حُفظت المسودة.', { kind: 'success' });
    paint();
    return true;
  }

  async function post() {
    if (busy) return;
    const T = totals();
    const sName = suppliers.find((s) => s.id === doc.supplier)?.name || '';
    const ok = await confirmDialog({ title: 'ترحيل فاتورة الشراء',
      message: `${doc.lines.length} بنود من ${sName} إلى ${whName(doc.warehouse)} بتاريخ ${doc.date}، بإجمالي ${money(T.total)} ${curName(doc.currency)}${doc.settlement === 'cash' ? ' نقداً' : ' آجلة'}. تدخل البضاعة المخزون، ويُرحَّل القيد، وتأخذ الفاتورة رقمها. لا تُعدَّل بعده، وتُصحَّح بالعكس.`,
      confirmLabel: 'ترحيل' });
    if (!ok) return;
    if ((doc.dirty || !doc.id) && !(await save())) return;
    let res = await run('purchases.post', { invoice: doc.id, version: doc.version }, { mfa: true });
    if (res?.error?.details?.reason === 'FX_RATE_DEVIATION' || res?.error?.details?.reason === 'MATCH_PRICE_DEVIATION') {
      const isMatch = res.error.details.reason === 'MATCH_PRICE_DEVIATION';
      const why = await reasonDialog({
        title: isMatch ? 'سعر الفاتورة خارج سماحية المطابقة' : 'سعر الصرف خارج الحد',
        message: isMatch ? 'سعر أحد الأصناف يختلف عن سعر أذن الاستلام بأكثر من نسبة السماحية المعتمدة. اكتب سبب التجاوز، ويلزم التحقق الثنائي.' : 'السعر الفعلي يبتعد عن السعر المرجعي أكثر من حد سياسة العملة. اكتب السبب (مثل: سعر الحوالة الفعلي)، ويلزم التحقق الثنائي.',
        confirmLabel: 'ترحيل بالسبب',
      });
      if (!why) return;
      res = await run('purchases.post', { invoice: doc.id, version: doc.version, reason: why }, { mfa: true });
    }
    if (!res || res.error) return;
    doc.dirty = false;
    toast('رُحّلت الفاتورة.', { kind: 'success' });
    openDoc(doc.id);
  }

  async function reverse() {
    const why = await reasonDialog({ title: 'عكس فاتورة الشراء', message: 'تخرج البضاعة من المخزون، ويُعكس القيد، وتُعاد الدفعات المقدمة المخصومة. يلزم التحقق الثنائي.', confirmLabel: 'عكس', danger: true });
    if (!why) return;
    const res = await run('purchases.reverse', { invoice: doc.id, version: doc.version, reason: why }, { mfa: true });
    if (!res || res.error) return;
    toast('عُكست الفاتورة.', { kind: 'success' });
    openDoc(doc.id);
  }

  async function remove() {
    if (!(await confirmDialog({ title: 'حذف المسودة', message: 'تُحذف المسودة نهائياً. لا أثر لها في المخزون ولا الدفاتر.', confirmLabel: 'حذف', danger: true }))) return;
    const res = await run('purchases.delete', { invoice: doc.id, version: doc.version });
    if (res && !res.error) { toast('حُذفت المسودة.'); doc.dirty = false; showList(); }
  }

  async function duplicate() {
    if (!(await leaveOk())) return;
    const src = doc;
    await openDoc(null, { copyOf: src });
    toast('نسخة جديدة كمسودة بالأصناف والأسعار نفسها، بلا رقم فاتورة المورد ولا التتبع.');
  }

  // ——— الطباعة: فاتورة A4، إيصال 80mm، إذن استلام بلا أسعار ———
  function printDoc(kind) {
    const T = doc.status === 'draft' ? totals() : { goods: doc.totals.goods, tax: doc.totals.tax, total: doc.totals.total };
    const sName = suppliers.find((s) => s.id === doc.supplier)?.name || doc.supplierName || '—';
    const title = kind === 'grn' ? 'إذن استلام بضاعة' : 'فاتورة شراء';
    const meta = [['الرقم', doc.number || 'مسودة'], ['التاريخ', doc.date], ['المورد', sName], ['فاتورة المورد', doc.supplierNo || '—'], ['المخزن', whName(doc.warehouse)],
      ...(kind === 'grn' ? [] : [['العملة', `${doc.currency}${doc.currency !== 'LYD' && fin(rateNow()) ? ` · السعر ${rateNow()}` : ''}`], ['الدفع', doc.settlement === 'cash' ? 'نقداً' : 'آجل']])];
    const priced = kind !== 'grn';
    const head = priced ? ['م', 'الصنف', 'الوحدة', 'الكمية', 'البونص', 'السعر', 'الخصم', 'الإجمالي'] : ['م', 'الصنف', 'الوحدة', 'الكمية', 'البونص', 'المخزن'];
    const nameCell = (l) => { const n = l.label ? `${l.name} — ${l.label}` : l.name; const sub = printedCf(l, kind); return sub ? h('div', {}, h('b', {}, n), h('div.qd-pi-pcf', {}, sub)) : n; };
    const rows = doc.lines.map((l, i) => (priced
      ? [i + 1, nameCell(l), l.unitName, qty(l.qty), qty(l.bonus), money(l.price), money(discAmt(l)), money(netOf(l))]
      : [i + 1, nameCell(l), l.unitName, qty(l.qty), qty(l.bonus), whName(l.warehouse || doc.warehouse)]));
    const sums = priced ? h('div.qd-pi-psum', {}, h('div', {}, `قيمة الأصناف ${money(T.goods)}`), T.tax ? h('div', {}, `الضريبة ${money(T.tax)}`) : null, h('b', {}, `الإجمالي ${money(T.total)} ${curName(doc.currency)}`)) : null;
    const signs = kind === 'grn' ? h('div.qd-pi-psign', {}, h('div', {}, 'المستلم: ____________'), h('div', {}, 'أمين المخزن: ____________')) : null;
    printPurchaseDoc({ kind, title, statusChip: statusChip(doc.status), meta, head, rows, sums, signs });
  }

  // ——— إعدادات المدير (عامة للشركة) ———
  async function settingsDialog() {
    await lookups().catch(() => {});
    const s = { required_columns: [], hidden_columns: [], require_supplier_no: false, default_settlement: 'credit', default_rate_basis: 'official', print_format: 'a4', show_last_price: true, match_tolerance_pct: 0, ...settings.settings };
    const got = await openDialog((panel, close) => {
      const colRow = (c) => h('div.qd-inv-unit-row', {}, h('span', {}, c.label),
        h('select.qd-inv-mini', { 'aria-label': `عمود ${c.label}`, on: { change: (e) => {
          s.required_columns = s.required_columns.filter((k) => k !== c.key); s.hidden_columns = s.hidden_columns.filter((k) => k !== c.key);
          if (e.target.value === 'req') s.required_columns.push(c.key); if (e.target.value === 'hid') s.hidden_columns.push(c.key);
        } } }, h('option', { value: '', selected: !s.required_columns.includes(c.key) && !s.hidden_columns.includes(c.key) }, 'يختاره المستخدم'),
        h('option', { value: 'req', selected: s.required_columns.includes(c.key) }, 'ظاهر للجميع'), h('option', { value: 'hid', selected: s.hidden_columns.includes(c.key) }, 'مخفي للجميع')));
      const sel = (label, key, opts) => h('label.qd-inv-field', {}, h('span', {}, label), h('select', { on: { change: (e) => { s[key] = e.target.value; } } }, ...opts.map(([v, l]) => h('option', { value: v, selected: s[key] === v }, l))));
      const chk = (label, key) => h('label.qd-inv-radio', {}, h('input', { type: 'checkbox', checked: Boolean(s[key]), on: { change: (e) => { s[key] = e.target.checked; } } }), label);
      mount(panel, [h('h2', {}, 'إعدادات فاتورة الشراء'), h('p.qd-muted', {}, 'تسري على كل مستخدمي الشركة.'),
        chk('رقم فاتورة المورد إلزامي للترحيل', 'require_supplier_no'), chk('إظهار «آخر سعر شراء من هذا المورد»', 'show_last_price'),
        sel('الدفع الافتراضي', 'default_settlement', [['credit', 'آجل'], ['cash', 'نقداً']]),
        sel('أساس سعر الصرف الافتراضي', 'default_rate_basis', Object.entries(BASIS)),
        sel('شكل الطباعة الافتراضي', 'print_format', [['a4', 'A4'], ['receipt80', 'إيصال 80mm']]),
        h('label.qd-inv-field', {}, h('span', {}, 'سماحية فرق سعر المطابقة الثلاثية (%)'), h('input.qd-inv-num', { inputmode: 'decimal', dir: 'ltr', value: String(s.match_tolerance_pct ?? 0), on: { change: (e) => { const v = num(e.target.value); s.match_tolerance_pct = fin(v) && v >= 0 ? v : 0; } } })),
        h('fieldset.qd-inv-fs', {}, h('legend', {}, 'الأعمدة الاختيارية'), ...allCols().filter((c) => !c.fixed).map(colRow)),
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(undefined) } }, 'إلغاء'),
          h('button.qd-btn-primary', { type: 'button', on: { click: () => close(s) } }, 'حفظ'))]);
    });
    if (!got) return;
    const r = await command(`${base()}/commands/invoice_settings.set`, { kind: 'purchase_invoice', ...(settings.version ? { version: settings.version } : {}), settings: got },
      { intent: 'invoice_settings.set:purchase_invoice' });
    if (!r.ok) { toast(r.unknown ? 'تعذّر التأكد من الحفظ. أعد فتح الإعدادات.' : (accountingError(r.error) || r.error.message), { kind: 'error' }); return; }
    settings = { settings: got, version: r.result?.result?.version ?? r.result?.version ?? (settings.version || 0) + 1 };
    toast('حُفظت إعدادات فاتورة الشراء.', { kind: 'success' });
    if (doc) paint();
  }

  // Ctrl+S حفظ، Ctrl+Enter ترحيل، F2 سطر الإدخال. المستمع يُزال حين تُغادر الصفحة.
  const onKey = (e) => {
    if (!container.contains(page)) { document.removeEventListener('keydown', onKey); return; }
    if (!doc || doc.status !== 'draft' || !canEdit) return;
    if (e.ctrlKey && (e.key === 's' || e.key === 'S')) { e.preventDefault(); e.target?.dispatchEvent?.(new Event('change')); if (!busy) save(); }
    if (e.ctrlKey && e.key === 'Enter') { e.preventDefault(); e.target?.dispatchEvent?.(new Event('change')); page.querySelector('[data-post]:not([disabled])')?.click(); }
    if (e.key === 'F2') { e.preventDefault(); tab = 'lines'; if (!page.querySelector('#enName')) paint(); page.querySelector('#enName')?.focus(); }
  };
  document.addEventListener('keydown', onKey);

  const qs = new URLSearchParams((window.location.hash.split('?')[1] || ''));
  if (qs.get('open')) openDoc(qs.get('open'));
  else showList();
});
