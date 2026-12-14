// المحاسبة ← التقارير المالية (R6-3 الجزء ج، حسب النموذج المعتمد R6-3C):
// ميزان المراجعة الشجري، كشف الحساب برصيد جارٍ، قائمة الدخل بالمقارنة، قائمة المركز المالي، أعمار الذمم.
// كل تقرير يُجلب عند فتحه أو تغيير مرشحاته (بلا نسخة قديمة)، ويُطبع A4 ويُصدَّر CSV بالدالة الموحدة في report-common.js.
// كل مبلغ من القيود المرحّلة فقط. المركز المالي للشركة كلها: نطاق الفرع يُمنع في الخادم (COMPANY_SCOPE_REQUIRED) والواجهة تقول ذلك.
import { h, mount } from '../dom.js';
import { list } from '../api.js';
import { hasAny, getState } from '../state.js';
import { registerPage } from '../router.js';
import { openDialog } from '../components/dialog.js';
import { errorBox } from '../components/form.js';
import { accountingError } from '../labels.js';
import { money } from '../format.js';
import { base, day, today, loadAll, branchName } from './accounting-common.js';
import {
  companyName, companyScope, scopeBranches, downloadCsv, num, printReport, PRESETS, presetRange, previousPeriod, lastYear, periodText, amt, addDays,
} from './report-common.js';

const REPORTS = [
  ['tb', 'ميزان المراجعة', 'الأرصدة الافتتاحية والحركة والختامية لكل حساب، بمستوى الشجرة الذي تختاره.'],
  ['st', 'كشف حساب', 'حركة حساب أو مجموعة برصيد أول المدة والرصيد الجاري، وكل سطر يفتح قيده.'],
  ['pl', 'قائمة الدخل', 'مجمل الربح والربح التشغيلي وصافي الربح، مع المقارنة بفترة سابقة.'],
  ['bs', 'قائمة المركز المالي', 'الأصول والالتزامات متداولة وغير متداولة، وحقوق الملكية، بتاريخ تختاره.'],
  ['ag', 'أعمار الذمم', 'المدينة والدائنة بشرائح الاستحقاق لكل طرف، مطابقة لرصيد الدفتر.'],
];
const TITLE = Object.fromEntries(REPORTS.map(([k, t]) => [k, t]));
const SIDE = (v) => (Math.abs(Number(v || 0)) < 0.0005 ? '' : Number(v) > 0 ? 'مدين' : 'دائن');
const balText = (v) => (Math.abs(Number(v || 0)) < 0.0005 ? money(0) : `${money(Math.abs(Number(v)))} ${SIDE(v)}`);
const ENTRY_KIND = { manual: 'قيد يدوي', reversal: 'قيد عكسي', opening: 'افتتاحي', sale: 'بيع', purchase: 'شراء', payment: 'سند', closing: 'إقفال' };

registerPage('reports', (container) => {
  const page = h('div.qd-page');
  mount(container, page);
  const all = companyScope('reports.finance');
  const myBranches = scopeBranches('reports.finance');
  const [from0, to0] = presetRange('month');
  const st = {
    view: 'hub',
    f: { preset: 'month', from: from0, to: to0, branch: '' },
    tb: { lv: 4, zero: true },
    stm: { account: '', cc: '' },
    pl: { cmp: 'none', lv: 3 },
    bs: { asof: today(), cmp: 'none', detail: 'groups' },
    ag: { kind: 'receivable', asof: today() },
  };
  let seq = 0; // كل تحميل يلغي أثر ما قبله إن وصل متأخراً

  const scopeText = () => (st.f.branch ? `فرع ${branchName(st.f.branch)}` : all ? 'كل الفروع' : 'كل فروعك');
  const q = (o) => { const p = new URLSearchParams(); for (const [k, v] of Object.entries(o)) if (v) p.set(k, v); const s = p.toString(); return s ? `?${s}` : ''; };
  const head = (title, ...extra) => h('div.qd-inv-head', {}, h('h1', {}, title), ...extra);
  const back = () => h('button.qd-link-btn.qd-inv-back', { type: 'button', on: { click: () => go('hub') } }, '‹ التقارير المالية');
  const go = (v) => { st.view = v; render(); };

  // ——— المرشحات ———
  function select(label, options, value, onPick, cls = '') {
    return h(`label.qd-inv-field${cls}`, {}, h('span', {}, label),
      h('select', { 'aria-label': label, on: { change: (e) => onPick(e.target.value) } },
        ...options.map(([v, t]) => h('option', { value: v, selected: String(v) === String(value) }, t))));
  }
  function dateInput(label, value, onPick, { disabled = false, max } = {}) {
    return h('label.qd-inv-field', {}, h('span', {}, label),
      h('input', { type: 'date', value, max, disabled, 'aria-label': label, on: { change: (e) => { if (e.target.value) onPick(e.target.value); } } }));
  }
  function branchSelect() {
    const branches = (getState().branches || []).filter((b) => all || myBranches.includes(b.id));
    return select('الفرع', [['', all ? 'كل الفروع' : 'كل فروعك'], ...branches.map((b) => [b.id, b.name])], st.f.branch, (v) => { st.f.branch = v; render(); });
  }
  function periodBar(...extra) {
    return h('div.qd-card.qd-rep-bar', {},
      h('div.qd-inv-field.qd-rep-grow', {}, h('span', {}, 'الفترة'),
        h('div.qd-inv-filters', {}, ...PRESETS.map(([k, t]) => h(`button.qd-inv-fchip${st.f.preset === k ? '.qd-on' : ''}`, {
          type: 'button', 'aria-pressed': st.f.preset === k ? 'true' : 'false',
          on: { click: () => { st.f.preset = k; if (k !== 'custom') [st.f.from, st.f.to] = presetRange(k); render(); } },
        }, t)))),
      dateInput('من', st.f.from, (v) => { st.f.from = v; st.f.preset = 'custom'; render(); }, { disabled: st.f.preset !== 'custom' }),
      dateInput('إلى', st.f.to, (v) => { st.f.to = v; st.f.preset = 'custom'; render(); }, { disabled: st.f.preset !== 'custom' }),
      branchSelect(), ...extra);
  }
  /** ورقة التقرير: ترويسة، أدوات (شارة التوازن، CSV، طباعة)، والجدول. */
  function sheet(title, period, table, { tools = [], onCsv, onPrint } = {}) {
    return h('section.qd-card.qd-rep-doc', {},
      h('div.qd-rep-dochead', {}, h('div', {}, h('h2', {}, title)), h('div.qd-muted.qd-rep-meta', {}, h('div', {}, period), h('div', {}, `${scopeText()} · المبالغ بعملة الشركة`))),
      h('div.qd-rep-tools', {}, ...tools, h('div.qd-rep-spacer'),
        onCsv ? h('button.qd-btn-secondary', { type: 'button', on: { click: onCsv } }, 'تصدير CSV') : null,
        onPrint ? h('button.qd-btn-secondary', { type: 'button', on: { click: onPrint } }, 'طباعة A4') : null),
      h('div.qd-table-wrap', {}, table));
  }
  const chipOk = (ok, yes, no) => h(`span.qd-chip.${ok ? 'qd-chip-success' : 'qd-chip-danger'}`, {}, ok ? yes : no);
  const loading = (title) => [back(), head(title), h('div.qd-loading', {}, 'تحميل...')];
  const failed = (title, err, ...bar) => mount(page, [back(), head(title), ...bar, errorBox(accountingError(err) || err.message)]);

  function render() {
    seq += 1;
    if (st.view === 'hub') return hub();
    if (st.view === 'tb') return tb(seq);
    if (st.view === 'st') return stmt(seq);
    if (st.view === 'pl') return pl(seq);
    if (st.view === 'bs') return bs(seq);
    if (st.view === 'ag') return ag(seq);
    return hub();
  }

  // ——— اللوحة ———
  function hub() {
    const bank = hasAny(['bank.reconcile']);
    mount(page, [
      head('التقارير المالية'),
      all ? null : h('div.qd-card.qd-rep-scope', {}, `نطاق صلاحيتك فرعي، فكل تقرير يعرض حركة ${myBranches.length > 1 ? 'فروعك' : 'فرعك'} فقط. المركز المالي للشركة كلها لا يظهر لنطاق فرع.`),
      h('div.qd-rep-hub', {},
        ...REPORTS.map(([k, t, d]) => h('button.qd-rep-card', { type: 'button', 'data-report': k, on: { click: () => go(k) } }, h('b', {}, t), h('span.qd-muted', {}, d))),
        bank ? h('a.qd-rep-card', { href: '#/accounting/bank', 'data-report': 'bank' }, h('b', {}, 'تسوية المصرف'), h('span.qd-muted', {}, 'مطابقة كشف المصرف مع حركات الدفتر حتى يصير الفرق صفراً.')) : null),
      h('p.qd-muted.qd-inv-note', {}, 'كل مبلغ في التقارير محسوب من القيود المرحّلة فقط. المسودات وما ينتظر الموافقة لا تدخل.'),
    ]);
  }

  // ——— ميزان المراجعة ———
  async function tb(my) {
    const title = TITLE.tb;
    const lvSel = select('المستوى', [[1, '1 · الرئيسي'], [2, '2'], [3, '3'], [4, '4 · التفصيلي'], [5, '5']], st.tb.lv, (v) => { st.tb.lv = Number(v); render(); });
    const zero = h('label.qd-rep-check', {}, h('input', { type: 'checkbox', checked: st.tb.zero, 'aria-label': 'إخفاء الحسابات الصفرية', on: { change: (e) => { st.tb.zero = e.target.checked; render(); } } }), 'إخفاء الحسابات الصفرية');
    const bar = periodBar(lvSel, zero);
    mount(page, [back(), head(title), bar, h('div.qd-loading', {}, 'تحميل...')]);
    let rows;
    try {
      rows = await loadAll(`${base()}/reports/trial-balance-tree${q({ from: st.f.from, to: st.f.to, branch: st.f.branch, level: st.tb.lv })}`);
    } catch (err) { if (my === seq) failed(title, err, bar); return; }
    if (my !== seq) return;
    const lv = st.tb.lv;
    const shown = rows.filter((r) => !st.tb.zero || [r.opening, r.debit, r.credit, r.closing].some((v) => Math.abs(Number(v)) > 0.0005));
    // الإجمالي من الحسابات الطرفية في المستوى المختار فقط (المستوى نفسه، أو حساب قيد أقصر منه)، فلا يتكرر مبلغ
    const leaf = (r) => r.level === lv || r.is_posting;
    const T = { od: 0, oc: 0, md: 0, mc: 0, cd: 0, cc: 0 };
    for (const r of rows.filter(leaf)) {
      const o = Number(r.opening); const c = Number(r.closing);
      T.od += Math.max(o, 0); T.oc += Math.max(-o, 0); T.md += Number(r.debit); T.mc += Number(r.credit); T.cd += Math.max(c, 0); T.cc += Math.max(-c, 0);
    }
    const eq = (a, b) => Math.abs(a - b) < 0.0005;
    const ok = eq(T.od, T.oc) && eq(T.md, T.mc) && eq(T.cd, T.cc);
    const cols = ['الرمز', 'الحساب', 'افتتاحي مدين', 'افتتاحي دائن', 'حركة مدين', 'حركة دائن', 'ختامي مدين', 'ختامي دائن'];
    const line = (r) => [r.code, r.name, num(Math.max(Number(r.opening), 0)), num(Math.max(-Number(r.opening), 0)), num(r.debit), num(r.credit), num(Math.max(Number(r.closing), 0)), num(Math.max(-Number(r.closing), 0))];
    const table = (print) => h('table.qd-table.qd-rep-table', {},
      h('thead', {}, h('tr', {}, ...cols.map((t, i) => h(`th${i > 1 ? '.qd-num' : ''}${i === 2 || i === 3 ? '.qd-rep-hide-t' : ''}${i === 4 || i === 5 ? '.qd-rep-hide-p' : ''}`, {}, t)))),
      h('tbody', {},
        ...shown.map((r) => h(`tr.qd-rep-l${Math.min(r.level, 5)}${r.is_posting ? '' : '.qd-rep-group'}${print ? '' : '.qd-rep-click'}`, print ? {} : { on: { click: () => { st.stm.account = r.id; st.stm.cc = ''; go('st'); } }, title: 'فتح كشف الحساب' },
          h('td.qd-code', { dir: 'ltr' }, r.code), h('td.qd-rep-name', {}, r.name),
          h('td.qd-num.qd-rep-hide-t', {}, amt(Math.max(Number(r.opening), 0), { blankZero: true })), h('td.qd-num.qd-rep-hide-t', {}, amt(Math.max(-Number(r.opening), 0), { blankZero: true })),
          h('td.qd-num.qd-rep-hide-p', {}, amt(r.debit, { blankZero: true })), h('td.qd-num.qd-rep-hide-p', {}, amt(r.credit, { blankZero: true })),
          h('td.qd-num', {}, amt(Math.max(Number(r.closing), 0), { blankZero: true })), h('td.qd-num', {}, amt(Math.max(-Number(r.closing), 0), { blankZero: true })))),
        shown.length ? null : h('tr', {}, h('td.qd-rep-empty', { colspan: 8 }, 'لا حركة ولا أرصدة في هذه الفترة.')),
        h('tr.qd-rep-total', {}, h('td'), h('td', {}, `الإجمالي (مستوى ${lv})`),
          h('td.qd-num.qd-rep-hide-t', {}, money(T.od)), h('td.qd-num.qd-rep-hide-t', {}, money(T.oc)), h('td.qd-num.qd-rep-hide-p', {}, money(T.md)), h('td.qd-num.qd-rep-hide-p', {}, money(T.mc)),
          h('td.qd-num', {}, money(T.cd)), h('td.qd-num', {}, money(T.cc)))));
    const period = periodText(st.f.from, st.f.to);
    mount(page, [back(), head(title), bar,
      sheet(title, period, table(false), {
        tools: [chipOk(ok, 'الميزان متوازن في الأعمدة الثلاثة', 'الميزان غير متوازن')],
        onCsv: () => downloadCsv(`ميزان-المراجعة_${st.f.from}_${st.f.to}.csv`, [companyName(), title, period, scopeText()], cols,
          [...shown.map(line), ['', `الإجمالي (مستوى ${lv})`, T.od, T.oc, T.md, T.mc, T.cd, T.cc]]),
        onPrint: () => printReport({ title, period, scope: scopeText(), table: table(true), wide: true }),
      }),
      h('p.qd-muted.qd-inv-note', {}, 'المجموعات بخط عريض تجمع أبناءها، والإجمالي يجمع حسابات المستوى المختار فقط فلا يتكرر مبلغ. اضغط على أي حساب لتفتح كشفه بالفترة نفسها. على الجهاز اللوحي تختفي أعمدة الافتتاحي، وتعود في الطباعة.'),
    ]);
  }

  // ——— كشف الحساب ———
  async function stmt(my) {
    const title = TITLE.st;
    mount(page, loading(title));
    let accounts; let centers;
    try {
      [accounts, centers] = await Promise.all([loadAll(`${base()}/accounts`), loadAll(`${base()}/cost-centers`).catch(() => [])]);
    } catch (err) { if (my === seq) failed(title, err); return; }
    if (my !== seq) return;
    accounts.sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }));
    if (!st.stm.account || !accounts.some((a) => a.id === st.stm.account)) st.stm.account = accounts.find((a) => a.is_posting)?.id || '';
    const acc = accounts.find((a) => a.id === st.stm.account);
    const byId = new Map(accounts.map((a) => [a.id, a]));
    const depth = (a) => { let n = 0; let x = a; while (x?.parent_id && byId.has(x.parent_id)) { n += 1; x = byId.get(x.parent_id); } return n; };
    const accSel = select('الحساب', accounts.map((a) => [a.id, `${'  '.repeat(depth(a))}${a.code} · ${a.name}${a.is_posting ? '' : ' (مجموعة)'}`]), st.stm.account,
      (v) => { st.stm.account = v; render(); }, '.qd-rep-grow');
    const ccSel = select('مركز التكلفة', [['', 'الكل'], ...centers.map((c) => [c.id, `${c.code ? `${c.code} · ` : ''}${c.name}`])], st.stm.cc, (v) => { st.stm.cc = v; render(); });
    const bar = periodBar(accSel, ccSel);
    if (!acc) { mount(page, [back(), head(title), bar, h('p.qd-muted', {}, 'لا حسابات في الدليل بعد.')]); return; }
    mount(page, [back(), head(title), bar, h('div.qd-loading', {}, 'تحميل...')]);
    const path = `${base()}/reports/account-statement/${acc.id}${q({ from: st.f.from, to: st.f.to, branch: st.f.branch, cost_center: st.stm.cc })}`;
    const rows = []; let next = null;
    const more = async () => { const p = await list(path, { after: next }); rows.push(...p.items); next = p.next || null; };
    try { await more(); } catch (err) { if (my === seq) failed(title, err, bar); return; }
    if (my !== seq) return;
    const ccName = st.stm.cc ? centers.find((c) => c.id === st.stm.cc)?.name : '';
    const period = `${periodText(st.f.from, st.f.to)}${ccName ? ` · مركز التكلفة: ${ccName}` : ''}`;
    const sheetTitle = `كشف حساب: ${acc.code} · ${acc.name}`;
    const group = !acc.is_posting;
    const box = h('div');
    const cols = ['التاريخ', 'المستند', ...(group ? ['الحساب'] : []), 'البيان', 'مدين', 'دائن', 'الرصيد'];

    function table(print) {
      const opening = rows.find((r) => r.row_kind === 'opening');
      const lines = rows.filter((r) => r.row_kind === 'line');
      const dr = lines.reduce((s, r) => s + Number(r.debit), 0); const cr = lines.reduce((s, r) => s + Number(r.credit), 0);
      const closing = lines.length ? lines[lines.length - 1].balance : opening?.balance ?? 0;
      const span = group ? 3 : 2;
      return h('table.qd-table.qd-rep-table', {},
        h('thead', {}, h('tr', {}, ...cols.map((t, i) => h(`th${i >= cols.length - 3 ? '.qd-num' : ''}${t === 'البيان' ? '.qd-rep-hide-t' : ''}`, {}, t)))),
        h('tbody', {},
          h('tr.qd-rep-opening', {}, h('td', {}, st.f.from), h('td', { colspan: span }, 'رصيد أول المدة'), h('td.qd-num'), h('td.qd-num'), h('td.qd-num', {}, balText(opening?.balance ?? 0))),
          ...lines.map((r) => h('tr', {},
            h('td', {}, day(r.entry_date)),
            h('td', {}, print ? h('span.qd-code', { dir: 'ltr' }, r.number) : h('button.qd-link-btn.qd-code', { type: 'button', dir: 'ltr', on: { click: () => showEntry(r.entry_id) } }, r.number),
              ' ', h('span.qd-muted', {}, ENTRY_KIND[r.entry_kind] || r.entry_kind || ''),
              r.reversed ? h('span.qd-chip.qd-rep-rev', {}, 'معكوس') : null),
            group ? h('td', {}, h('span.qd-code', { dir: 'ltr' }, r.account_code), ' ', r.account_name) : null,
            h('td.qd-rep-hide-t', {}, r.description || '', r.cost_center_name ? h('span.qd-muted', {}, ` · ${r.cost_center_name}`) : null),
            h('td.qd-num', {}, amt(r.debit, { blankZero: true })), h('td.qd-num', {}, amt(r.credit, { blankZero: true })), h('td.qd-num', {}, balText(r.balance)))),
          lines.length ? null : h('tr', {}, h('td.qd-rep-empty', { colspan: cols.length }, 'لا حركة في هذه الفترة.')),
          next ? null : h('tr.qd-rep-total', {}, h('td', {}, st.f.to), h('td', { colspan: span }, 'مجموع الحركة والرصيد الختامي'), h('td.qd-num', {}, money(dr)), h('td.qd-num', {}, money(cr)), h('td.qd-num', {}, balText(closing)))));
    }
    async function loadRest() { while (next) await more(); } // eslint-disable-line no-await-in-loop
    async function csv() {
      await loadRest();
      const lines = rows.filter((r) => r.row_kind === 'line');
      const opening = rows.find((r) => r.row_kind === 'opening');
      const dr = lines.reduce((s, r) => s + Number(r.debit), 0); const cr = lines.reduce((s, r) => s + Number(r.credit), 0);
      downloadCsv(`كشف-حساب_${acc.code}_${st.f.from}_${st.f.to}.csv`, [companyName(), sheetTitle, period, scopeText()], cols, [
        [st.f.from, '', ...(group ? [''] : []), 'رصيد أول المدة', '', '', num(opening?.balance)],
        ...lines.map((r) => [day(r.entry_date), r.number, ...(group ? [`${r.account_code} ${r.account_name}`] : []), `${r.description || ''}${r.reversed ? ' (معكوس)' : ''}`, num(r.debit), num(r.credit), num(r.balance)]),
        [st.f.to, '', ...(group ? [''] : []), 'مجموع الحركة والرصيد الختامي', dr, cr, num(lines.length ? lines[lines.length - 1].balance : opening?.balance)],
      ]);
      draw();
    }
    function draw() {
      const count = rows.filter((r) => r.row_kind === 'line').length;
      mount(box, [
        sheet(sheetTitle, period, table(false), {
          tools: [h('span.qd-chip', {}, `${count} سطراً${next ? ' حتى الآن' : ''}`), group ? h('span.qd-chip.qd-chip-info', {}, 'مجموعة: تشمل كل حساباتها الفرعية') : null],
          onCsv: csv,
          onPrint: async () => { await loadRest(); draw(); printReport({ title: sheetTitle, period, scope: scopeText(), table: table(true) }); },
        }),
        next ? h('div.qd-rep-more', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: async () => { await more(); draw(); } } }, 'تحميل المزيد')) : null,
      ]);
    }
    draw();
    mount(page, [back(), head(title), bar,
      st.stm.cc ? h('p.qd-muted.qd-rep-ccnote', {}, 'مع مرشح مركز التكلفة يُحسب رصيد أول المدة من سطور هذا المركز فقط، لا من رصيد الحساب كله.') : null,
      box,
      h('p.qd-muted.qd-inv-note', {}, 'اضغط رقم القيد لتعرض سطوره. القيد المعكوس عليه شارة «معكوس»، وأثره وأثر عكسه ظاهران كلاهما. لكشف عميل أو مورد بعينه استعمل كشف الطرف من بطاقته.'),
    ]);
  }
  async function showEntry(id) {
    let e;
    try { e = await list(`${base()}/journal/${id}`); } catch (err) { return openDialog((panel, close) => mount(panel, [errorBox(accountingError(err) || err.message), h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'إغلاق'))])); }
    const accounts = await loadAll(`${base()}/accounts`).catch(() => []);
    const name = (aid) => { const a = accounts.find((x) => x.id === aid); return a ? `${a.code} ${a.name}` : ''; };
    return openDialog((panel, close) => mount(panel, [
      h('h2', {}, `قيد ${e.number}`),
      h('p.qd-muted', {}, `${day(e.entry_date)} · ${branchName(e.branch_id)}${e.description ? ` · ${e.description}` : ''}`),
      h('div.qd-table-wrap', {}, h('table.qd-table', {},
        h('thead', {}, h('tr', {}, ...['الحساب', 'مدين', 'دائن'].map((t) => h('th', {}, t)))),
        h('tbody', {}, ...(e.lines || []).map((l) => h('tr', {}, h('td', {}, name(l.account_id)),
          h('td.qd-num', {}, Number(l.amount) > 0 ? money(l.amount) : ''), h('td.qd-num', {}, Number(l.amount) < 0 ? money(-Number(l.amount)) : '')))))),
      h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'إغلاق')),
    ]));
  }

  // ——— قائمة الدخل ———
  const PL_ORDER = ['41', '51', '52', '42', '53']; // مجموعات المستوى الثاني في قالب الدليل الإصدار 2 (C-5)
  async function pl(my) {
    const title = TITLE.pl;
    const ranges = [[st.f.from, st.f.to]];
    if (st.pl.cmp === 'prev') ranges.push(previousPeriod(st.f.from, st.f.to));
    if (st.pl.cmp === 'ly') ranges.push(lastYear(st.f.from, st.f.to));
    const bar = periodBar(
      select('المقارنة', [['none', 'بلا مقارنة'], ['prev', 'الفترة السابقة المماثلة'], ['ly', 'نفس الفترة من العام الماضي']], st.pl.cmp, (v) => { st.pl.cmp = v; render(); }),
      select('التفصيل', [[2, 'المجموعات الرئيسية'], [3, 'المستوى 3'], [4, 'الحسابات التفصيلية']], st.pl.lv, (v) => { st.pl.lv = Number(v); render(); }));
    mount(page, [back(), head(title), bar, h('div.qd-loading', {}, 'تحميل...')]);
    let sets;
    try {
      sets = await Promise.all(ranges.map(([a, b]) => loadAll(`${base()}/reports/profit-loss${q({ from: a, to: b, branch: st.f.branch })}`)));
    } catch (err) { if (my === seq) failed(title, err, bar); return; }
    if (my !== seq) return;
    const nodes = new Map();
    sets.forEach((set) => set.forEach((r) => { if (!nodes.has(r.id)) nodes.set(r.id, { ...r }); }));
    const val = sets.map((set) => new Map(set.map((r) => [r.id, Number(r.amount)])));
    const v = (id, i) => val[i].get(id) || 0;
    const depth = (n) => { let d = 1; let x = n; while (x.parent_id && nodes.has(x.parent_id)) { d += 1; x = nodes.get(x.parent_id); } return d; };
    const list2 = [...nodes.values()].filter((n) => depth(n) === 2);
    const byCode = (c) => list2.find((n) => n.code === c);
    const rest = list2.filter((n) => !PL_ORDER.includes(n.code)).sort((a, b) => (a.type === b.type ? a.code.localeCompare(b.code, 'en', { numeric: true }) : a.type === 'income' ? -1 : 1));
    const kids = (id) => [...nodes.values()].filter((n) => n.parent_id === id).sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }));
    const g = (c, i) => (byCode(c) ? v(byCode(c).id, i) : 0);
    const roots = [...nodes.values()].filter((n) => depth(n) === 1);
    const net = (i) => roots.reduce((s, n) => s + (n.type === 'income' ? v(n.id, i) : -v(n.id, i)), 0);
    const gross = (i) => g('41', i) - g('51', i);
    const oper = (i) => gross(i) - g('52', i);
    const sales = (i) => g('41', i);
    const cmp = ranges.length > 1;
    const pct = (a, i) => (sales(i) ? `${((a / sales(i)) * 100).toFixed(1)}٪` : '');
    const rowsOut = []; // [label, kind, values[], code]
    const walk = (n) => {
      const d = depth(n);
      if (d > st.pl.lv) return;
      const vals = ranges.map((_, i) => v(n.id, i));
      if (d > 2 && vals.every((x) => Math.abs(x) < 0.0005)) return;
      rowsOut.push({ label: n.name, code: d > 2 ? n.code : '', kind: `l${d}`, vals, id: n.id, posting: n.is_posting });
      kids(n.id).forEach(walk);
    };
    const calc = (label, f) => rowsOut.push({ label, kind: 'calc', vals: ranges.map((_, i) => f(i)) });
    if (byCode('41')) walk(byCode('41'));
    if (byCode('51')) walk(byCode('51'));
    if (byCode('41') || byCode('51')) calc('مجمل الربح', gross);
    if (byCode('52')) { walk(byCode('52')); calc('الربح التشغيلي', oper); }
    if (byCode('42')) walk(byCode('42'));
    if (byCode('53')) walk(byCode('53'));
    rest.forEach(walk);
    calc('صافي الربح', net);
    const headDates = ranges.map(([a, b]) => `${a} ← ${b}`);
    const cols = ['البند', ...(cmp ? [headDates[0], 'من صافي المبيعات', headDates[1], 'التغير'] : ['المبلغ', 'من صافي المبيعات'])];
    const table = () => h('table.qd-table.qd-rep-table', {},
      h('thead', {}, h('tr', {}, ...cols.map((t, i) => h(`th${i ? '.qd-num' : ''}${i === 2 ? '.qd-rep-hide-p' : ''}`, {}, t)))),
      h('tbody', {}, ...rowsOut.map((r) => h(`tr.qd-rep-${r.kind}${r.kind === 'calc' && r.vals[0] < 0 ? '.qd-rep-neg' : ''}`, {},
        h('td.qd-rep-name', {}, r.code ? h('span.qd-code', { dir: 'ltr' }, `${r.code} `) : null, r.label),
        h('td.qd-num', {}, amt(r.vals[0], { paren: true })), h('td.qd-num.qd-rep-hide-p', {}, pct(r.vals[0], 0)),
        cmp ? h('td.qd-num', {}, amt(r.vals[1], { paren: true })) : null,
        cmp ? h('td.qd-num', {}, amt(r.vals[0] - r.vals[1], { paren: true })) : null))));
    const period = `${periodText(st.f.from, st.f.to)}${cmp ? ` · المقارنة: ${periodText(...ranges[1])}` : ''}`;
    mount(page, [back(), head(title), bar,
      sheet(title, period, table(), {
        onCsv: () => downloadCsv(`قائمة-الدخل_${st.f.from}_${st.f.to}.csv`, [companyName(), title, period, scopeText()], cols,
          rowsOut.map((r) => [`${r.code ? `${r.code} ` : ''}${r.label}`, num(r.vals[0]), pct(r.vals[0], 0), ...(cmp ? [num(r.vals[1]), num(r.vals[0] - r.vals[1])] : [])])),
        onPrint: () => printReport({ title, period, scope: scopeText(), table: table() }),
      }),
      h('p.qd-muted.qd-inv-note', {}, 'الترتيب من مجموعات المستوى الثاني في الدليل: إيرادات النشاط، ثم تكلفة المبيعات ومجمل الربح، ثم المصروفات التشغيلية والربح التشغيلي، ثم الإيرادات الأخرى والخسائر. «الفترة السابقة المماثلة» هي الشهر السابق كاملاً حين تكون الفترة شهراً كاملاً، وإلا العدد نفسه من الأيام قبل بدايتها مباشرة.'),
    ]);
  }

  // ——— قائمة المركز المالي ———
  async function bs(my) {
    const title = TITLE.bs;
    const asofIn = dateInput('كما في', st.bs.asof, (v) => { st.bs.asof = v; render(); }, { max: today() });
    const bar = h('div.qd-card.qd-rep-bar', {}, asofIn,
      select('المقارنة', [['none', 'بلا مقارنة'], ['prevm', 'نهاية الشهر السابق'], ['prevy', 'نهاية السنة السابقة']], st.bs.cmp, (v) => { st.bs.cmp = v; render(); }),
      select('التفصيل', [['groups', 'المجموعات'], ['accounts', 'الحسابات التفصيلية']], st.bs.detail, (v) => { st.bs.detail = v; render(); }));
    if (!all) {
      mount(page, [back(), head(title), h('div.qd-card.qd-rep-scope', {}, 'قائمة المركز المالي للشركة كلها، ونطاق صلاحيتك فرع فقط. يمكنك قراءة ميزان المراجعة وقائمة الدخل لفرعك.')]);
      return;
    }
    const a = st.bs.asof;
    const dates = [a];
    if (st.bs.cmp === 'prevm') dates.push(addDays(`${a.slice(0, 7)}-01`, -1));
    if (st.bs.cmp === 'prevy') dates.push(`${Number(a.slice(0, 4)) - 1}-12-31`);
    mount(page, [back(), head(title), bar, h('div.qd-loading', {}, 'تحميل...')]);
    let sets;
    try { sets = await Promise.all(dates.map((d) => loadAll(`${base()}/reports/balance-sheet${q({ as_of: d })}`))); } catch (err) { if (my === seq) failed(title, err, bar); return; }
    if (my !== seq) return;
    const cmp = dates.length > 1;
    const acc = new Map();
    sets.forEach((set) => set.forEach((r) => { if (!acc.has(r.id)) acc.set(r.id, r); }));
    const val = sets.map((set) => new Map(set.map((r) => [r.id, Number(r.balance)])));
    const v = (id, i) => val[i].get(id) || 0;
    const sum = (pred, i) => [...acc.values()].filter(pred).reduce((s, r) => s + v(r.id, i), 0);
    const TERM = { current: 'متداولة', non_current: 'غير متداولة' };
    const out = [];
    const vals = (f) => dates.map((_, i) => f(i));
    function section(sec, label) {
      const inSec = [...acc.values()].filter((r) => r.section === sec);
      const terms = sec === 'equity' ? [null] : ['current', 'non_current', null];
      for (const t of terms) {
        const rows = inSec.filter((r) => sec === 'equity' || (r.term || null) === t);
        if (!rows.length) continue;
        if (sec !== 'equity') out.push({ label: t ? `${label} ${TERM[t]}` : `${label} غير مصنفة`, kind: 'term', vals: vals((i) => rows.reduce((s, r) => s + v(r.id, i), 0)) });
        const groups = [...new Map(rows.map((r) => [r.level2_id || r.id, r])).values()].sort((x, y) => (x.level2_code || x.code).localeCompare(y.level2_code || y.code, 'en', { numeric: true }));
        for (const gr of groups) {
          const key = gr.level2_id || gr.id;
          const members = rows.filter((r) => (r.level2_id || r.id) === key).sort((x, y) => x.code.localeCompare(y.code, 'en', { numeric: true }));
          out.push({ label: gr.level2_name || gr.name, code: gr.level2_code || gr.code, kind: 'group', vals: vals((i) => members.reduce((s, r) => s + v(r.id, i), 0)) });
          if (st.bs.detail === 'accounts') members.forEach((r) => out.push({ label: r.name, code: r.code, kind: 'acc', vals: vals((i) => v(r.id, i)) }));
        }
      }
    }
    const assets = vals((i) => sum((r) => r.section === 'asset', i));
    const liab = vals((i) => sum((r) => r.section === 'liability', i));
    const profit = vals((i) => sum((r) => r.section === 'profit', i));
    const equity = vals((i) => sum((r) => r.section === 'equity', i) + profit[i]);
    out.push({ label: 'الأصول', kind: 'head' });
    section('asset', 'الأصول');
    out.push({ label: 'مجموع الأصول', kind: 'total', vals: assets });
    out.push({ label: 'الالتزامات', kind: 'head' });
    section('liability', 'الالتزامات');
    out.push({ label: 'مجموع الالتزامات', kind: 'sub', vals: liab });
    out.push({ label: 'حقوق الملكية', kind: 'head' });
    section('equity', 'حقوق الملكية');
    out.push({ label: 'ربح الفترة (لم يُقفل بعد)', kind: 'group', vals: profit });
    out.push({ label: 'مجموع حقوق الملكية', kind: 'sub', vals: equity });
    out.push({ label: 'مجموع الالتزامات وحقوق الملكية', kind: 'total', vals: vals((i) => liab[i] + equity[i]) });
    const diff = assets[0] - liab[0] - equity[0];
    const cols = ['البند', ...dates];
    const table = () => h('table.qd-table.qd-rep-table', {},
      h('thead', {}, h('tr', {}, ...cols.map((t, i) => h(`th${i ? '.qd-num' : ''}`, {}, i ? `كما في ${t}` : t)))),
      h('tbody', {}, ...out.map((r) => h(`tr.qd-rep-bs-${r.kind}`, {},
        h('td.qd-rep-name', r.kind === 'head' ? { colspan: cols.length } : {}, r.code ? h('span.qd-code', { dir: 'ltr' }, `${r.code} `) : null, r.label),
        ...(r.kind === 'head' ? [] : (r.vals || []).map((x) => h('td.qd-num', {}, amt(x, { paren: true }))))))));
    const period = `كما في ${a}${cmp ? ` · المقارنة كما في ${dates[1]}` : ''}`;
    mount(page, [back(), head(title), bar,
      sheet(title, period, table(), {
        tools: [chipOk(Math.abs(diff) < 0.0005, 'الأصول = الالتزامات + حقوق الملكية', `فرق ${money(diff)}`)],
        onCsv: () => downloadCsv(`المركز-المالي_${a}.csv`, [companyName(), title, period, 'كل الفروع'], cols,
          out.map((r) => [`${r.code ? `${r.code} ` : ''}${r.label}`, ...(r.vals || []).map((x) => num(x))])),
        onPrint: () => printReport({ title, period, scope: 'كل الفروع', table: table() }),
      }),
      h('p.qd-muted.qd-inv-note', {}, 'التصنيف متداول وغير متداول من مجموعة المستوى الثاني لكل حساب، فالحساب الذي تضيفه تحتها يظهر في مكانه. الرصيد المعاكس لطبيعة القسم يظهر بين قوسين، مثل مجمع الإهلاك تحت الأصول.'),
    ]);
  }

  // ——— أعمار الذمم ———
  async function ag(my) {
    const title = st.ag.kind === 'receivable' ? 'أعمار الذمم المدينة' : 'أعمار الذمم الدائنة';
    const bar = h('div.qd-card.qd-rep-bar', {},
      h('div.qd-inv-field', {}, h('span', {}, 'النوع'), h('div.qd-inv-filters', {},
        ...[['receivable', 'الذمم المدينة (العملاء)'], ['payable', 'الذمم الدائنة (الموردون)']].map(([k, t]) => h(`button.qd-inv-fchip${st.ag.kind === k ? '.qd-on' : ''}`, {
          type: 'button', 'aria-pressed': st.ag.kind === k ? 'true' : 'false', on: { click: () => { st.ag.kind = k; render(); } },
        }, t)))),
      dateInput('كما في', st.ag.asof, (v) => { st.ag.asof = v; render(); }, { max: today() }));
    mount(page, [back(), head(TITLE.ag), bar, h('div.qd-loading', {}, 'تحميل...')]);
    let rows;
    try { rows = await loadAll(`${base()}/reports/aging${q({ kind: st.ag.kind, as_of: st.ag.asof })}`); } catch (err) { if (my === seq) failed(TITLE.ag, err, bar); return; }
    if (my !== seq) return;
    const B = [['not_due', 'غير مستحق'], ['d1_30', '1 إلى 30 يوماً'], ['d31_60', '31 إلى 60'], ['d61_90', '61 إلى 90'], ['d90_plus', 'أكثر من 90']];
    const T = Object.fromEntries([...B.map(([k]) => [k, 0]), ['total', 0]]);
    rows.forEach((r) => { B.forEach(([k]) => { T[k] += Number(r[k]); }); T.total += Number(r.total); });
    const ledger = rows.length ? Number(rows[0].ledger) : 0;
    const ok = Math.abs(ledger - T.total) < 0.0005;
    const cols = [st.ag.kind === 'receivable' ? 'العميل' : 'المورد', ...B.map(([, t]) => t), 'الإجمالي'];
    const table = () => h('table.qd-table.qd-rep-table', {},
      h('thead', {}, h('tr', {}, ...cols.map((t, i) => h(`th${i ? '.qd-num' : ''}${i >= 2 && i <= 4 ? '.qd-rep-hide-p' : ''}`, {}, t)))),
      h('tbody', {},
        ...rows.map((r) => h('tr', {}, h('td', {}, r.name),
          ...B.map(([k], i) => h(`td.qd-num${i >= 1 && i <= 3 ? '.qd-rep-hide-p' : ''}${i >= 2 && Number(r[k]) ? '.qd-rep-late' : ''}`, {}, amt(r[k], { blankZero: true }))),
          h('td.qd-num', {}, h('b', {}, money(r.total))))),
        rows.length ? null : h('tr', {}, h('td.qd-rep-empty', { colspan: cols.length }, 'لا أرصدة مفتوحة في هذا التاريخ.')),
        h('tr.qd-rep-total', {}, h('td', {}, 'الإجمالي'), ...B.map(([k], i) => h(`td.qd-num${i >= 1 && i <= 3 ? '.qd-rep-hide-p' : ''}`, {}, money(T[k]))), h('td.qd-num', {}, money(T.total)))));
    const period = `كما في ${st.ag.asof}`;
    mount(page, [back(), head(TITLE.ag), bar,
      sheet(title, period, table(), {
        tools: [chipOk(ok, `يطابق رصيد حسابات ${st.ag.kind === 'receivable' ? 'الذمم المدينة' : 'الذمم الدائنة'} في الدفتر: ${money(ledger)}`, `الفرق عن الدفتر ${money(ledger - T.total)}`)],
        onCsv: () => downloadCsv(`أعمار-الذمم_${st.ag.kind}_${st.ag.asof}.csv`, [companyName(), title, period, scopeText()], cols,
          [...rows.map((r) => [r.name, ...B.map(([k]) => num(r[k])), num(r.total)]), ['الإجمالي', ...B.map(([k]) => T[k]), T.total]]),
        onPrint: () => printReport({ title, period, scope: scopeText(), table: table() }),
      }),
      h('p.qd-muted.qd-inv-note', {}, 'العمر من تاريخ الاستحقاق، والبند بلا أجل يستحق يوم قيده. المفتوح محسوب كما في التاريخ المختار: ما سُدد أو خُصص بعده لا يُنقصه، فيطابق رصيد الدفتر في ذلك اليوم.'),
    ]);
  }

  render();
});

