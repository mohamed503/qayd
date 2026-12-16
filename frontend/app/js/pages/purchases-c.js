// R6-4 الجزء ج: المشتريات ← «الهوامش وتكلفة الاستبدال» (C7–C9) و«تقارير المشتريات» (C11)،
// والإدارة ← «إعدادات الفواتير» و«الصلاحيات» (C10، C13). كله قراءة إلا حفظ الإعدادات. لا قيد ولا تعديل تكلفة ولا سعر بيع.
// C14: البحث input.qsearch يحدّث صفوف الجدول وحدها فيبقى المؤشر في الحقل؛ كل جدول table.stack وخلاياه .line بـdata-l.
import { h, mount } from '../dom.js';
import { list, command } from '../api.js';
import { hasAny } from '../state.js';
import { registerPage } from '../router.js';
import { toast } from '../components/toast.js';
import { accountingError } from '../labels.js';
import { money } from '../format.js';
import { base, loadAll, branchName, branchOptions, filterChips } from './accounting-common.js';
import { companyScope, downloadCsv, num, printReport, PRESETS, presetRange, periodText } from './report-common.js';
import { PROCUREMENT_KEYS, ROLES, MATRIX } from '../permission-matrix.js';

const dt = (v) => (v ? new Date(v).toLocaleString('ar-LY', { timeZone: 'Africa/Tripoli', dateStyle: 'short', timeStyle: 'short' }) : '');
const nv = (v, d = 3) => (v === null || v === undefined ? '—' : Number(v).toFixed(d).replace(/\.?0+$/, '') || '0');
const pct = (v) => (v === null || v === undefined ? '—' : `${Number(v).toFixed(1)}%`);
const qstr = (o) => { const p = new URLSearchParams(); for (const [k, v] of Object.entries(o)) if (v) p.set(k, v); const s = p.toString(); return s ? `?${s}` : ''; };

/** جدول مكدّس: thead ثابت وtbody يُستبدل وحده. cols: [label, (row)=>node|text, {dir}] */
function stackTable(cols, cls = '') {
  const body = h('tbody');
  const table = h(`table.qd-table.stack${cls}`, {}, h('thead', {}, h('tr', {}, ...cols.map(([l]) => h('th', {}, l)))), body);
  const fill = (rows, empty = 'لا توجد سطور.') => {
    body.replaceChildren(...(rows.length ? rows.map((r) => h('tr', {}, ...cols.map(([l, f, o = {}]) => h('td.line', { 'data-l': l, ...(o.dir ? { dir: o.dir } : {}) }, f(r) ?? '—'))))
      : [h('tr', {}, h('td.line', { colspan: String(cols.length) }, h('span.qd-muted', {}, empty)))]));
  };
  return { table, fill };
}

// ——— الهوامش وتكلفة الاستبدال ———
const STATUS = { no_purchase: 'لا توجد فاتورة شراء سابقة', no_rate: 'لا سعر موازٍ معتمد لعملتها', ok: '' };

registerPage('purchase-margins', (container) => {
  const page = h('div.qd-page.qd-margins');
  mount(container, page);
  const st = { q: '', alerts: '' };
  let seq = 0;
  const msg = h('div');
  const { table, fill } = stackTable([
    ['الصنف', (r) => h('span', {}, h('b', {}, r.name), r.label ? h('div.qd-muted.qd-inv-sub', {}, r.label) : null, r.sku ? h('div.qd-muted.qd-inv-sub', { dir: 'ltr' }, r.sku) : null)],
    ['سعر البيع', (r) => money(r.sale_price ?? 0)],
    ['آخر شراء', (r) => (r.status === 'no_purchase' ? h('span.qd-muted', {}, STATUS.no_purchase)
      : h('span', {}, h('b', { dir: 'ltr' }, `${nv(r.unit_tx, 3)} ${r.currency}`), h('div.qd-muted.qd-inv-sub', {}, `${r.invoice_number || ''} · ${r.invoice_date || ''}`)))],
    ['السعر المستعمل', (r) => (r.status === 'no_purchase' ? '—' : r.status === 'no_rate' ? h('span.qd-chip.qd-chip-warn', {}, STATUS.no_rate)
      : r.rate_at ? h('span', {}, h('b', { dir: 'ltr' }, nv(r.rate_used, 4)), h('div.qd-muted.qd-inv-sub', {}, `موازٍ معتمد · ${dt(r.rate_at)}`)) : h('span.qd-muted', {}, 'بالدينار'))],
    ['مقترح Dinarix', (r) => (r.proposal_rate ? h('span', {}, h('b', { dir: 'ltr' }, nv(r.proposal_rate, 4)), h('div.qd-muted.qd-inv-sub', {}, `غير معتمد · ${dt(r.proposal_at)}`)) : '—')],
    ['تكلفة الاستبدال', (r) => (r.replacement === null || r.replacement === undefined ? '—' : h('span', {}, h('b', {}, money(r.replacement)),
      Number(r.landed_unit) ? h('div.qd-muted.qd-inv-sub', {}, `منها تكاليف إضافية ${money(r.landed_unit)}`) : null))],
    ['الهامش', (r) => (r.margin_pct === null || r.margin_pct === undefined ? '—'
      : h(`span.qd-chip.${r.alert ? 'qd-chip-danger' : 'qd-chip-success'}`, { 'data-alert': r.alert ? '1' : '0' }, pct(r.margin_pct)))],
  ], '.qd-margins-table');
  let rows = [];

  async function load() {
    const my = ++seq;
    try {
      const got = await loadAll(`${base()}/replacement-costs${qstr({ q: st.q, alerts: st.alerts })}`);
      if (my !== seq) return;
      rows = got;
      fill(rows, st.alerts ? 'لا أصناف تحت حد التنبيه.' : 'لا أصناف.');
      mount(msg, []);
    } catch (e) {
      if (my === seq) mount(msg, h('p.qd-muted', {}, 'تعذّر التحميل.'));
    }
  }
  let timer = null;
  const search = h('input.qsearch', { type: 'search', placeholder: 'بحث باسم الصنف أو رمزه', 'aria-label': 'بحث في الأصناف', autocomplete: 'off',
    on: { input: (e) => { clearTimeout(timer); timer = setTimeout(() => { st.q = e.target.value.trim(); load(); }, 250); } } });
  const chipsBox = h('div');
  const paintChips = () => mount(chipsBox, filterChips([['', 'كل الأصناف'], ['only', 'تحت حد التنبيه']], st.alerts, (k) => { st.alerts = k; paintChips(); load(); }));
  paintChips();
  mount(page, [
    h('div.qd-inv-head', {}, h('h1', {}, 'الهوامش وتكلفة الاستبدال'),
      h('button.qd-btn-secondary', { type: 'button', on: { click: () => downloadCsv('replacement-costs.csv', ['الهوامش وتكلفة الاستبدال', new Date().toISOString().slice(0, 10)],
        ['الصنف', 'المتغير', 'سعر البيع', 'العملة', 'آخر سعر شراء', 'السعر المستعمل', 'التكاليف الإضافية للقطعة', 'تكلفة الاستبدال', 'الهامش %', 'تنبيه'],
        rows.map((r) => [r.name, r.label || '', num(r.sale_price), r.currency || '', r.unit_tx === null ? '' : Number(r.unit_tx), r.rate_used === null ? '' : Number(r.rate_used),
          num(r.landed_unit), r.replacement === null ? '' : Number(r.replacement), r.margin_pct === null ? '' : Number(r.margin_pct), r.alert ? 'نعم' : ''])) } }, 'CSV')),
    h('p.qd-muted.qd-inv-note', {}, 'آخر سعر شراء لكل صنف × سعر الموازي المعتمد اليوم + نصيب القطعة من التكاليف الإضافية. للعرض فقط: لا يغيّر التكلفة ولا سعر البيع ولا يُنشئ قيداً. حد التنبيه من «إعدادات الفواتير».'),
    h('div.qd-margins-tools', {}, search, chipsBox),
    msg, h('div.qd-table-wrap', {}, table),
  ]);
  load();
});

// ——— تقارير المشتريات ———
const REPORTS = [
  ['by-supplier', 'حسب المورد', 'الفواتير والمرتجعات المرحّلة لكل مورد والصافي.', true],
  ['by-item', 'حسب الصنف', 'الكمية بالوحدة الأساسية والمجانية والقيمة ومتوسط تكلفة القطعة.', true],
  ['grni', 'مستلم لم يُفوتر', 'الكميات المستلمة غير المفوترة بأعمارها، ومجموعها رصيد حساب «بضاعة مستلمة لم تُفوتر».', false],
  ['open-orders', 'أوامر الشراء المفتوحة', 'الأوامر المعتمدة بالكميات الباقية والمتأخر منها.', false],
  ['variances', 'فروق السعر والعملة', 'حركة حساب فروق الشراء مجمّعة بالمستند المصدر، ومجموعها حركة الحساب.', true],
  ['landed-costs', 'التكاليف الإضافية', 'السندات المرحّلة بمبالغ التوزيع المجمَّدة بالدينار: مخزون وتكلفة مبيعات.', true],
];
const SRC = { purchase_invoice: 'فاتورة شراء', purchase_return: 'مرتجع مشتريات', other: 'أخرى' };
const COLS = {
  'by-supplier': [['المورد', (r) => r.supplier_name || '—'], ['الفواتير', (r) => String(r.invoices)], ['قيمة البضاعة', (r) => money(r.goods_base)],
    ['الإجمالي', (r) => money(r.total_base)], ['المرتجعات', (r) => money(r.returns_base)], ['الصافي', (r) => h('b', {}, money(r.net_base))]],
  'by-item': [['الصنف', (r) => h('span', {}, r.name, r.label ? h('div.qd-muted.qd-inv-sub', {}, r.label) : null)], ['الكمية', (r) => nv(r.qty_base)],
    ['المجانية', (r) => nv(r.bonus_base)], ['القيمة', (r) => money(r.value_base)], ['تكلفة القطعة', (r) => nv(r.unit_cost, 3)]],
  grni: [['الإذن', (r) => h('span', {}, r.receipt_number, h('div.qd-muted.qd-inv-sub', {}, r.doc_date))], ['المورد', (r) => r.supplier_name || '—'],
    ['الصنف', (r) => `${r.name}${r.label ? ` · ${r.label}` : ''}`], ['الكمية المفتوحة', (r) => nv(r.open_qty)], ['القيمة', (r) => money(r.open_base)],
    ['العمر', (r) => h('span.qd-chip', {}, `${r.bucket} يوم`)]],
  'open-orders': [['الأمر', (r) => h('span', {}, r.order_number, h('div.qd-muted.qd-inv-sub', {}, r.doc_date))], ['المورد', (r) => r.supplier_name || '—'],
    ['الصنف', (r) => `${r.name}${r.label ? ` · ${r.label}` : ''}`], ['المطلوب', (r) => nv(r.qty)], ['المستلم', (r) => nv(r.received_qty)],
    ['الباقي', (r) => h('b', {}, nv(r.remaining_qty))], ['قيمته', (r) => `${money(r.remaining_tx)} ${r.currency}`],
    ['التسليم', (r) => (r.expected_date ? h(`span${r.late ? '.qd-chip.qd-chip-danger' : ''}`, {}, r.expected_date) : '—')]],
  variances: [['المستند', (r) => h('span', {}, r.document_number || SRC[r.source_type] || r.source_type, h('div.qd-muted.qd-inv-sub', {}, SRC[r.source_type] || SRC.other))],
    ['التاريخ', (r) => r.entry_date], ['الفرق (مدين +)', (r) => h('b', {}, money(r.amount))]],
  'landed-costs': [['السند', (r) => h('span', {}, r.document_number, h('div.qd-muted.qd-inv-sub', {}, r.doc_date))], ['الإجمالي', (r) => money(r.total_base)],
    ['على المخزون', (r) => money(r.inventory_base)], ['على تكلفة المبيعات', (r) => money(r.cogs_base)], ['الفواتير', (r) => String(r.invoices)]],
};
const CSV = {
  'by-supplier': [['المورد', 'الفواتير', 'البضاعة', 'الإجمالي', 'المرتجعات', 'الصافي'], (r) => [r.supplier_name || '', r.invoices, num(r.goods_base), num(r.total_base), num(r.returns_base), num(r.net_base)]],
  'by-item': [['الصنف', 'المتغير', 'الكمية', 'المجانية', 'القيمة', 'تكلفة القطعة'], (r) => [r.name, r.label || '', num(r.qty_base), num(r.bonus_base), num(r.value_base), num(r.unit_cost)]],
  grni: [['الإذن', 'التاريخ', 'المورد', 'الصنف', 'الكمية المفتوحة', 'القيمة', 'العمر بالأيام', 'الشريحة'], (r) => [r.receipt_number, r.doc_date, r.supplier_name || '', r.name, num(r.open_qty), num(r.open_base), r.age_days, r.bucket]],
  'open-orders': [['الأمر', 'التاريخ', 'المورد', 'الصنف', 'المطلوب', 'المستلم', 'الباقي', 'قيمة الباقي', 'العملة', 'التسليم'], (r) => [r.order_number, r.doc_date, r.supplier_name || '', r.name, num(r.qty), num(r.received_qty), num(r.remaining_qty), num(r.remaining_tx), r.currency, r.expected_date || '']],
  variances: [['المستند', 'النوع', 'التاريخ', 'الفرق'], (r) => [r.document_number || '', SRC[r.source_type] || SRC.other, r.entry_date, num(r.amount)]],
  'landed-costs': [['السند', 'التاريخ', 'الإجمالي', 'على المخزون', 'على تكلفة المبيعات', 'الفواتير'], (r) => [r.document_number, r.doc_date, num(r.total_base), num(r.inventory_base), num(r.cogs_base), r.invoices]],
};
const TOTAL = { 'by-supplier': 'net_base', 'by-item': 'value_base', grni: 'open_base', 'open-orders': null, variances: 'amount', 'landed-costs': 'total_base' };

registerPage('purchase-reports', (container) => {
  const page = h('div.qd-page.qd-preps');
  mount(container, page);
  const all = companyScope('procurement.view') || companyScope('reports.finance');
  const [from0, to0] = presetRange('month');
  const st = { view: 'hub', preset: 'month', from: from0, to: to0, branch: '', supplier: '' };
  let suppliers = [];
  let rows = [];
  let seq = 0;
  const go = (v) => { st.view = v; render(); };

  function render() {
    if (st.view === 'hub') {
      mount(page, [h('div.qd-inv-head', {}, h('h1', {}, 'تقارير المشتريات')),
        h('div.qd-rep-hub', {}, ...REPORTS.map(([k, t, d]) => h('button.qd-rep-card', { type: 'button', 'data-report': k, on: { click: () => go(k) } }, h('b', {}, t), h('span.qd-muted', {}, d))))]);
      return;
    }
    const [k, title, , dated] = REPORTS.find((r) => r[0] === st.view);
    const { table, fill } = stackTable(COLS[k], '.qd-prep-table');
    const totalBox = h('div.qd-prep-total');
    const msg = h('div');
    const sel = (label, opts, value, pick) => h('label.qd-inv-field', {}, h('span', {}, label),
      h('select', { 'aria-label': label, on: { change: (e) => pick(e.target.value) } }, ...opts.map(([v, t]) => h('option', { value: v, selected: String(v) === String(value) }, t))));
    const date = (label, key) => h('label.qd-inv-field', {}, h('span', {}, label), h('input', { type: 'date', value: st[key], 'aria-label': label, disabled: st.preset !== 'custom',
      on: { change: (e) => { st[key] = e.target.value; load(); } } }));
    const filters = h('div.qd-rep-filters', {},
      dated ? sel('الفترة', PRESETS, st.preset, (v) => { st.preset = v; if (v !== 'custom') [st.from, st.to] = presetRange(v); render(); }) : null,
      dated ? date('من', 'from') : null, dated ? date('إلى', 'to') : null,
      sel('الفرع', [['', all ? 'كل الفروع' : 'كل فروعك'], ...branchOptions(st.branch).map((o) => [o.value, o.textContent])], st.branch, (v) => { st.branch = v; load(); }),
      ['by-item', 'grni', 'open-orders'].includes(k) ? sel('المورد', [['', 'كل الموردين'], ...suppliers.map((s) => [s.id, s.name])], st.supplier, (v) => { st.supplier = v; load(); }) : null);
    const period = dated ? periodText(st.from, st.to) : `حتى ${new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Tripoli' })}`;
    const scope = st.branch ? `فرع ${branchName(st.branch)}` : all ? 'كل الفروع' : 'كل فروعك';
    mount(page, [
      h('button.qd-link-btn.qd-inv-back', { type: 'button', on: { click: () => go('hub') } }, '‹ تقارير المشتريات'),
      h('div.qd-inv-head', {}, h('h1', {}, title),
        h('button.qd-btn-secondary', { type: 'button', on: { click: () => downloadCsv(`purchases-${k}.csv`, [title, period, scope], CSV[k][0], rows.map(CSV[k][1])) } }, 'CSV'),
        h('button.qd-btn-secondary', { type: 'button', on: { click: () => printReport({ title, period, scope, table: table.cloneNode(true) }) } }, 'طباعة')),
      filters, msg, h('div.qd-table-wrap', {}, table), totalBox]);
    async function load() {
      const my = ++seq;
      const params = { ...(dated ? { from: st.from, to: st.to } : {}), branch: st.branch, ...(['by-item', 'grni', 'open-orders'].includes(k) ? { supplier: st.supplier } : {}) };
      try {
        const got = await loadAll(`${base()}/purchase-reports/${k}${qstr(params)}`);
        if (my !== seq) return;
        rows = got;
        fill(rows);
        const key = TOTAL[k];
        mount(totalBox, key ? h('p', {}, 'المجموع: ', h('b', { 'data-total': k }, money(rows.reduce((a, r) => a + Number(r[key] || 0), 0)))) : []);
        mount(msg, []);
      } catch (e) {
        if (my === seq) mount(msg, h('p.qd-muted', {}, accountingError(e) || 'تعذّر التحميل.'));
      }
    }
    load();
  }
  loadAll(`${base()}/parties?role=supplier`).then((s) => { suppliers = s; if (st.view !== 'hub') render(); }).catch(() => {});
  render();
});

// ——— الإدارة ← إعدادات الفواتير ———
const KINDS = [['purchase_invoice', 'فاتورة الشراء'], ['purchase_order', 'أمر الشراء'], ['purchase_receipt', 'إذن الاستلام'], ['landed_cost', 'سند التكاليف الإضافية'], ['purchase_return', 'مرتجع المشتريات']];
const BASIS = [['official', 'الرسمي'], ['market', 'الموازي'], ['actual', 'الفعلي']];
const LC = [['value', 'بالقيمة'], ['qty', 'بالكمية'], ['weight', 'بالوزن'], ['volume', 'بالحجم'], ['manual', 'يدوي']];

registerPage('invoice-settings', (container) => {
  const page = h('div.qd-page.qd-invset');
  mount(container, page);
  let kind = 'purchase_invoice';
  async function load() {
    const got = await list(`${base()}/invoice-settings?kind=${kind}`).catch(() => null);
    const s = { require_supplier_no: false, show_last_price: true, default_settlement: 'credit', default_rate_basis: 'official', print_format: 'a4', match_tolerance_pct: 0, margin_alert_pct: 25, default_lc_method: 'value', ...(got?.settings || {}) };
    const version = got?.version ?? null;
    const chipsBox = filterChips(KINDS, kind, (k) => { kind = k; load(); });
    const sel = (label, key, opts) => h('label.qd-inv-field', {}, h('span', {}, label), h('select', { 'aria-label': label, on: { change: (e) => { s[key] = e.target.value; } } },
      ...opts.map(([v, l]) => h('option', { value: v, selected: s[key] === v }, l))));
    const chk = (label, key) => h('label.qd-inv-radio', {}, h('input', { type: 'checkbox', checked: Boolean(s[key]), 'aria-label': label, on: { change: (e) => { s[key] = e.target.checked; } } }), label);
    const numIn = (label, key) => h('label.qd-inv-field', {}, h('span', {}, label), h('input.qd-inv-num', { inputmode: 'decimal', dir: 'ltr', 'aria-label': label, value: String(s[key] ?? ''),
      on: { change: (e) => { const v = Number(e.target.value); s[key] = Number.isFinite(v) && v >= 0 && v <= 100 ? v : s[key]; e.target.value = String(s[key]); } } }));
    const fieldsFor = {
      purchase_invoice: [chk('رقم فاتورة المورد إلزامي للترحيل', 'require_supplier_no'), chk('إظهار «آخر سعر شراء من هذا المورد»', 'show_last_price'),
        sel('الدفع الافتراضي', 'default_settlement', [['credit', 'آجل'], ['cash', 'نقداً']]), sel('أساس سعر الصرف الافتراضي', 'default_rate_basis', BASIS),
        sel('شكل الطباعة الافتراضي', 'print_format', [['a4', 'A4'], ['receipt80', 'إيصال 80mm']]),
        numIn('سماحية فرق سعر المطابقة الثلاثية (%)', 'match_tolerance_pct'), numIn('حد تنبيه الهامش (%)', 'margin_alert_pct')],
      landed_cost: [sel('طريقة التوزيع الافتراضية', 'default_lc_method', LC)],
    };
    const keep = { purchase_invoice: ['require_supplier_no', 'show_last_price', 'default_settlement', 'default_rate_basis', 'print_format', 'match_tolerance_pct', 'margin_alert_pct', 'required_columns', 'hidden_columns'],
      landed_cost: ['default_lc_method', 'required_columns', 'hidden_columns'] }[kind] || ['print_format', 'required_columns', 'hidden_columns'];
    const msg = h('div');
    const save = h('button.qd-btn-primary', { type: 'button', on: { click: async () => {
      save.disabled = true;
      const settings = Object.fromEntries(Object.entries(s).filter(([k, v]) => keep.includes(k) && v !== undefined && v !== null));
      const r = await command(`${base()}/commands/invoice_settings.set`, { kind, ...(version ? { version } : {}), settings }, { intent: `invoice_settings.set:${kind}:${version || 0}` });
      save.disabled = false;
      if (!r.ok) { mount(msg, h('p.qd-form-error', {}, r.unknown ? 'تعذّر التأكد من الحفظ. أعد فتح الإعدادات.' : (accountingError(r.error) || r.error.message))); return; }
      toast('حُفظت الإعدادات.', { kind: 'success' }); load();
    } } }, 'حفظ');
    mount(page, [h('div.qd-inv-head', {}, h('h1', {}, 'إعدادات الفواتير')), h('p.qd-muted', {}, 'تسري على كل مستخدمي الشركة. أعمدة الفاتورة الاختيارية تُضبط من ⚙ داخل الفاتورة.'),
      chipsBox, h('fieldset.qd-inv-fs', {}, h('legend', {}, KINDS.find((x) => x[0] === kind)[1]),
        ...(fieldsFor[kind] || [sel('شكل الطباعة الافتراضي', 'print_format', [['a4', 'A4'], ['receipt80', 'إيصال 80mm']])])),
      msg, h('div.qd-modal-actions', {}, save)]);
  }
  load();
});

// ——— الإدارة ← الصلاحيات (مصفوفة المشتريات للأدوار الجاهزة) ———
registerPage('permissions', (container) => {
  const { table, fill } = stackTable([['الصلاحية', (r) => h('span', {}, h('b', {}, r[1]), h('div.qd-muted.qd-inv-sub', { dir: 'ltr' }, r[0]))],
    ...ROLES.map(([role, label]) => [label, (r) => (MATRIX[role].includes(r[0]) ? h('span.qd-perm-yes', { 'aria-label': 'نعم' }, '✓') : h('span.qd-muted', { 'aria-label': 'لا' }, '—'))])], '.qd-perm-table');
  fill(PROCUREMENT_KEYS);
  mount(container, h('div.qd-page.qd-perms', {}, h('div.qd-inv-head', {}, h('h1', {}, 'الصلاحيات')),
    h('p.qd-muted', {}, 'صلاحيات المشتريات للأدوار الجاهزة. أمين المخزن يستلم ويحضّر مسودة المرتجع فقط؛ ترحيل المرتجع لمسؤول المشتريات والمحاسب لأنه ينشئ إشعاراً مديناً على المورد.'),
    h('div.qd-table-wrap', {}, table),
    hasAny(['roles.manage']) ? h('p.qd-muted.qd-inv-sub', {}, 'تعديل الأدوار الخاصة يأتي في «المستخدمون والأدوار».') : null));
});
