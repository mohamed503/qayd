// المحاسبة ← تسوية المصرف (R6-3 الجزء ج، C-10): لكل حساب مصرفي بعملة الشركة تسويات متتالية.
// التسوية = كشف المصرف (استيراد CSV أو سطر يدوي) مقابل حركات الدفتر على حساب الخزينة حتى نهاية الكشف (مع المعلّق من التسويات السابقة).
// المطابقة يدوية (مجموع متساوٍ) أو تلقائية (المرجع ثم المبلغ والتاريخ القريب)، والإنهاء برمز التحقق حين يصير الفرق صفراً.
// السطر غير المسجَّل في الدفتر يُحوَّل هنا إلى مسودة (مصروف، أو سند قبض أو صرف على أي حساب) تُرحَّل من صفحتها ثم تُطابَق.
// القيد اليدوي لا يمس حساب الخزينة (رقابي، قاعدة 0070)، فالسند على حساب هو مقابله هنا.
// كل نتيجة أمر تعيد {type,id,version} فقط، فالأعداد تُقرأ من التسوية بعد كل عملية.
import { h, mount } from '../dom.js';
import { list } from '../api.js';
import { hasAny } from '../state.js';
import { registerPage, navigate } from '../router.js';
import { openDialog, confirmDialog } from '../components/dialog.js';
import { errorBox } from '../components/form.js';
import { toast } from '../components/toast.js';
import { reasonDialog } from '../components/doc-lines.js';
import { accountingError } from '../labels.js';
import { money } from '../format.js';
import { base, day, today, loadAll, branchName, accountOptions } from './accounting-common.js';
import { runCommand, field, info, backTo, readOne } from './finance-common.js';

const STATUS = { draft: ['مسودة', 'qd-chip-warn'], finished: ['منتهية', 'qd-chip-success'] };
const statusChip = (s) => h(`span.qd-chip.${STATUS[s]?.[1] || ''}`, {}, STATUS[s]?.[0] || s);
const signed = (v) => (Number(v) < 0 ? `(${money(-Number(v))})` : money(v));
const zero = (v) => Math.abs(Number(v || 0)) < 0.0005;
/** رصيد أو مبلغ كشف بإشارة: يقبل الصفر والسالب، حتى 3 منازل. null إن لم يكن رقماً صالحاً. */
const sAmt = (raw) => {
  const s = String(raw ?? '').trim().replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/[٫,]/g, '.').replace(/^−/, '-');
  return /^-?\d{1,15}(\.\d{1,3})?$/.test(s) ? Number(s) : null;
};

registerPage('bank', (container) => {
  const page = h('div.qd-page');
  mount(container, page);
  let seq = 0;

  async function showList() {
    const my = ++seq; // eslint-disable-line no-plusplus
    mount(page, [h('div.qd-inv-head', {}, h('h1', {}, 'تسوية المصرف')), h('div.qd-loading', {}, 'تحميل...')]);
    let treasuries; let recs;
    try {
      [treasuries, recs] = await Promise.all([loadAll(`${base()}/treasuries`), loadAll(`${base()}/bank-reconciliations`)]);
    } catch (err) { if (my === seq) mount(page, [h('h1', {}, 'تسوية المصرف'), errorBox(accountingError(err) || err.message)]); return; }
    if (my !== seq) return;
    const banks = treasuries.filter((t) => t.kind === 'bank');
    mount(page, [
      h('div.qd-inv-head', {}, h('h1', {}, 'تسوية المصرف'),
        banks.some((t) => t.status === 'active') ? h('button.qd-btn-primary', { type: 'button', on: { click: () => start(banks) } }, '+ تسوية جديدة') : null),
      banks.length ? null : h('div.qd-card.qd-rep-scope', {}, 'لا حساب مصرفي بعد. أضف خزينة من نوع «حساب مصرفي» في صفحة الخزائن، ثم ارجع هنا.'),
      ...banks.map((t) => {
        const mine = recs.filter((r) => r.treasury_id === t.id);
        return h('section.qd-card.qd-bank-acc', { 'data-treasury': t.id },
          h('div.qd-bank-acchead', {}, h('div', {}, h('b', {}, t.name), h('span.qd-muted', {}, ` · ${branchName(t.branch_id)} · ${t.currency}`)),
            h('div.qd-muted', {}, `رصيد الدفتر ${money(t.balance)}`)),
          mine.length ? h('div.qd-table-wrap', {}, h('table.qd-table', {},
            h('thead', {}, h('tr', {}, ...['فترة الكشف', 'رصيد الكشف الختامي', 'سطور غير مطابقة', 'الحالة'].map((x) => h('th', {}, x)))),
            h('tbody', {}, ...mine.map((r) => h('tr.qd-rep-click', { on: { click: () => showRec(r.id) } },
              h('td', {}, h('button.qd-link-btn', { type: 'button' }, `${day(r.statement_from)} ← ${day(r.statement_to)}`)),
              h('td.qd-num', {}, signed(r.closing_balance)),
              h('td.qd-num', {}, r.unmatched_lines ? `${r.unmatched_lines} من ${r.statement_lines}` : `0 من ${r.statement_lines}`),
              h('td', {}, statusChip(r.status)))))))
            : h('p.qd-muted', {}, 'لا تسويات لهذا الحساب بعد.'));
      }),
      h('p.qd-muted.qd-inv-note', {}, 'التسوية لحساب مصرفي بعملة الشركة. أول تسوية تحدد تاريخ البداية، وكل تسوية تالية تبدأ برصيد ختام سابقتها وتحمل معها حركات الدفتر غير المطابقة.'),
    ]);
  }

  async function start(banks) {
    const active = banks.filter((t) => t.status === 'active');
    const v = { treasury: active[0]?.id || '', from: `${today().slice(0, 7)}-01`, to: today(), opening: '', closing: '' };
    const id = await openDialog((panel, close) => {
      const msg = h('div');
      const go = h('button.qd-btn-primary', { type: 'button', on: { click: save } }, 'بدء التسوية');
      const ready = () => { go.disabled = !(v.treasury && v.from && v.to && sAmt(v.closing) !== null); };
      const inp = (key, attrs) => h('input', { ...attrs, value: v[key], on: { input: (e) => { v[key] = e.target.value; ready(); } } });
      mount(panel, [h('h2', {}, 'تسوية مصرف جديدة'),
        h('div.qd-inv-grid', {},
          field('الحساب المصرفي', h('select', { 'aria-label': 'الحساب المصرفي', on: { change: (e) => { v.treasury = e.target.value; ready(); } } },
            ...active.map((t) => h('option', { value: t.id, selected: t.id === v.treasury }, `${t.name} (${t.currency})`)))),
          field('بداية الكشف', inp('from', { type: 'date', 'aria-label': 'بداية الكشف' })),
          field('نهاية الكشف', inp('to', { type: 'date', 'aria-label': 'نهاية الكشف' })),
          field('رصيد أول الكشف', inp('opening', { inputmode: 'decimal', placeholder: '0.000', 'aria-label': 'رصيد أول الكشف' })),
          field('رصيد آخر الكشف', inp('closing', { inputmode: 'decimal', placeholder: '0.000', 'aria-label': 'رصيد آخر الكشف' }))),
        h('p.qd-muted', {}, 'رصيد أول الكشف يُؤخذ في أول تسوية فقط. التسوية التالية تبدأ تلقائياً من رصيد ختام سابقتها.'),
        msg,
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'إلغاء'), go)]);
      ready();
      async function save() {
        go.disabled = true;
        const res = await runCommand('bank.start', { treasury: v.treasury, statement_from: v.from, statement_to: v.to,
          ...(sAmt(v.opening) !== null ? { opening_balance: sAmt(v.opening) } : {}), closing_balance: sAmt(v.closing) }, { msg });
        if (res) close(res.id); else ready();
      }
    });
    if (id) showRec(id); else showList();
  }

  // ——— التسوية ———
  async function showRec(id, keep = {}) {
    const my = ++seq; // eslint-disable-line no-plusplus
    if (!keep.quiet) mount(page, [backTo('تسوية المصرف', showList), h('div.qd-loading', {}, 'تحميل...')]);
    let r;
    try { r = await readOne(`/bank-reconciliations/${id}`); } catch (err) {
      if (my === seq) mount(page, [backTo('تسوية المصرف', showList), errorBox(accountingError(err) || err.message)]);
      return;
    }
    if (my !== seq) return;
    const draft = r.status === 'draft';
    const sel = { st: new Set(), bk: new Set() };
    const msg = h('div');
    const view = { side: keep.side || 'statement' };
    const cols = h(`div.qd-bank-cols.qd-bank-show-${view.side}`);
    const matchBar = h('div.qd-bank-matchbar');
    const st = r.statement_lines || [];
    const bk = r.book_lines || [];
    const sumOf = (rows, set) => rows.filter((x) => set.has(x.id)).reduce((s, x) => s + Number(x.amount), 0);

    async function run(type, payload, opts = {}) {
      const res = await runCommand(type, { reconciliation: r.id, version: r.version, ...payload }, { msg, intent: `${type}:${r.id}:${r.version}:${JSON.stringify(payload).length}`, onRetried: () => showRec(r.id), ...opts });
      return res;
    }
    const reload = () => showRec(r.id, { quiet: true, side: view.side });

    function paintMatchBar() {
      const a = sumOf(st, sel.st); const b = sumOf(bk, sel.bk);
      const ok = sel.st.size && sel.bk.size && Math.abs(a - b) < 0.0005;
      mount(matchBar, draft ? [
        h('span', {}, `المحدد من الكشف ${money(a)} · من الدفتر ${money(b)}`),
        sel.st.size && sel.bk.size && !ok ? h('span.qd-chip.qd-chip-danger', {}, `الفرق ${money(a - b)}`) : null,
        h('button.qd-btn-primary', { type: 'button', disabled: !ok, on: { click: async () => {
          if (await run('bank.match', { statement_lines: [...sel.st], book_lines: [...sel.bk] })) { toast('طوبقت السطور.', { kind: 'success' }); reload(); }
        } } }, 'مطابقة المحدد'),
      ] : []);
    }
    const pick = (set, rowId) => h('input', { type: 'checkbox', 'aria-label': 'تحديد للمطابقة', on: { change: (e) => { if (e.target.checked) set.add(rowId); else set.delete(rowId); paintMatchBar(); } } });
    const matchedChip = (m) => h('span.qd-bank-m', {}, h('span.qd-chip.qd-chip-success', {}, 'مطابَق'),
      draft ? h('button.qd-link-btn', { type: 'button', on: { click: async () => { if (await run('bank.unmatch', { match: m })) reload(); } } }, 'فكّ') : null);

    function statementTable() {
      return h('section.qd-card.qd-bank-side.qd-bank-statement', {},
        h('div.qd-bank-sidehead', {}, h('h2', {}, `سطور الكشف (${st.filter((x) => x.included).length})`),
          draft ? h('div.qd-inv-actions', {},
            h('button.qd-btn-secondary', { type: 'button', on: { click: () => importCsv(r, reload) } }, 'استيراد CSV'),
            h('button.qd-btn-secondary', { type: 'button', on: { click: () => manualLine(r, reload) } }, '+ سطر يدوي')) : null),
        st.length ? h('div.qd-table-wrap', {}, h('table.qd-table.qd-bank-table', {},
          h('thead', {}, h('tr', {}, h('th'), ...['التاريخ', 'البيان', 'المرجع', 'المبلغ', ''].map((x, i) => h(`th${i === 3 ? '.qd-num' : ''}`, {}, x)))),
          h('tbody', {}, ...st.map((x) => h(`tr${x.included ? '' : '.qd-bank-off'}`, { 'data-line': x.id },
            h('td', {}, draft && x.included && !x.match ? pick(sel.st, x.id) : null),
            h('td', {}, day(x.date)), h('td', {}, x.description || ''), h('td.qd-code', { dir: 'ltr' }, x.reference || ''),
            h('td.qd-num', {}, signed(x.amount)),
            h('td.qd-bank-act', {},
              x.match ? matchedChip(x.match) : null,
              x.possible_duplicate ? h('span.qd-chip.qd-chip-warn', {}, 'محتمل مكرر') : null,
              draft && !x.match && x.possible_duplicate ? h('button.qd-link-btn', { type: 'button', on: { click: async () => { if (await run('bank.set_line', { line: x.id, included: !x.included })) reload(); } } },
                x.included ? 'استبعاد' : 'استيراده') : null,
              draft && x.included && !x.match ? h('button.qd-link-btn', { type: 'button', on: { click: () => record(r, x) } }, 'تسجيل في الدفتر') : null,
              draft && !x.match ? h('button.qd-link-btn.qd-bank-danger', { type: 'button', on: { click: async () => {
                if (await confirmDialog({ title: 'حذف سطر الكشف', message: `${day(x.date)} · ${signed(x.amount)}`, confirmLabel: 'حذف', danger: true }) && await run('bank.delete_line', { line: x.id })) reload();
              } } }, 'حذف') : null))))))
          : h('p.qd-muted', {}, draft ? 'لا سطور بعد. استورد ملف الكشف (CSV) من المصرف أو أضف سطراً يدوياً.' : 'لا سطور.'));
    }
    function bookTable() {
      return h('section.qd-card.qd-bank-side.qd-bank-book', {},
        h('div.qd-bank-sidehead', {}, h('h2', {}, `حركات الدفتر (${bk.length})`)),
        bk.length ? h('div.qd-table-wrap', {}, h('table.qd-table.qd-bank-table', {},
          h('thead', {}, h('tr', {}, h('th'), ...['التاريخ', 'القيد', 'البيان', 'المبلغ', ''].map((x, i) => h(`th${i === 3 ? '.qd-num' : ''}`, {}, x)))),
          h('tbody', {}, ...bk.map((x) => h('tr', { 'data-book': x.id },
            h('td', {}, draft && !x.match ? pick(sel.bk, x.id) : null),
            h('td', {}, day(x.date)), h('td.qd-code', { dir: 'ltr' }, x.number || ''), h('td', {}, x.description || ''),
            h('td.qd-num', {}, signed(x.amount)), h('td.qd-bank-act', {}, x.match ? matchedChip(x.match) : null))))))
          : h('p.qd-muted', {}, 'لا حركات على هذا الحساب حتى نهاية الكشف.'));
    }
    // الجاهزية للإنهاء كما يفحصها الخادم: فرق صفر، ومجموع السطور = فرق الرصيدين، ولا سطر كشف بلا مطابقة
    const ready = zero(r.diff) && zero(r.statement_gap) && Number(r.unrecorded_count || 0) === 0;
    function summary() {
      const ok = zero(r.diff);
      const why = !ok ? `الفرق ${signed(r.diff)}`
        : !zero(r.statement_gap) ? 'الفرق صفر، لكن مجموع سطور الكشف لا يساوي الفرق بين رصيديه'
        : Number(r.unrecorded_count || 0) > 0 ? `الفرق صفر، لكن في الكشف ${r.unrecorded_count} سطراً غير مطابَق. طابِقه أو سجّله في الدفتر أو استبعده.`
        : 'الفرق صفر، يمكن إنهاء التسوية';
      return h('section.qd-card.qd-bank-summary', {},
        h('div.qd-bank-sumgrid', {},
          info('رصيد أول الكشف', signed(r.opening_balance)), info('رصيد آخر الكشف', signed(r.closing_balance)),
          info('مجموع سطور الكشف', signed(r.statement_total)),
          info('فرق الكشف عن رصيديه', zero(r.statement_gap) ? money(0) : signed(r.statement_gap)),
          info('رصيد الدفتر في نهاية الكشف', signed(r.book_balance)),
          info('إيداعات في الطريق', money(r.outstanding_deposits)), info('مدفوعات لم تُصرف بعد', money(r.outstanding_payments)),
          info(`سطور كشف غير مسجلة (${r.unrecorded_count})`, signed(r.unrecorded_total)),
          info('رصيد المصرف المعدَّل', signed(r.adjusted_bank)), info('رصيد الدفتر المعدَّل', signed(r.adjusted_book))),
        h('div.qd-bank-diff', {}, h(`span.qd-chip.${ready ? 'qd-chip-success' : ok ? 'qd-chip-warn' : 'qd-chip-danger'}`, {}, why),
          ok || zero(r.statement_gap) ? null : h('span.qd-muted', {}, ' مجموع سطور الكشف لا يساوي الفرق بين رصيديه. راجع السطور أو الرصيدين.')));
    }

    mount(cols, [statementTable(), bookTable()]);
    paintMatchBar();
    const seg = h('div.qd-inv-filters.qd-bank-seg', {}, ...[['statement', 'الكشف'], ['book', 'الدفتر']].map(([k, t]) => h(`button.qd-inv-fchip${view.side === k ? '.qd-on' : ''}`, {
      type: 'button', 'aria-pressed': view.side === k ? 'true' : 'false',
      on: { click: (e) => { view.side = k; cols.className = `qd-bank-cols qd-bank-show-${k}`; [...seg.children].forEach((b) => { const on = b === e.currentTarget; b.classList.toggle('qd-on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); }); } },
    }, t)));
    mount(page, [
      backTo('تسوية المصرف', showList),
      h('div.qd-inv-head', {}, h('h1', {}, `${r.treasury_name}: ${day(r.statement_from)} ← ${day(r.statement_to)}`), statusChip(r.status)),
      r.reopen_reason && draft ? h('p.qd-muted', {}, `أعيد فتحها: ${r.reopen_reason}`) : null,
      summary(),
      h('div.qd-inv-actions.qd-bank-actions', {},
        draft ? h('button.qd-btn-secondary', { type: 'button', on: { click: () => editHeader(r, reload) } }, 'تعديل الرصيدين والفترة') : null,
        draft ? h('button.qd-btn-secondary', { type: 'button', on: { click: async () => {
          const before = st.filter((x) => x.match).length;
          if (!await run('bank.auto_match', {})) return;
          const after = (await readOne(`/bank-reconciliations/${r.id}`)).statement_lines.filter((x) => x.match).length;
          toast(after > before ? `طوبق ${after - before} سطراً تلقائياً.` : 'لم يُعثر على مطابقة تلقائية جديدة.', { kind: after > before ? 'success' : 'info' });
          reload();
        } } }, 'مطابقة تلقائية') : null,
        draft ? h('button.qd-btn-primary', { type: 'button', disabled: !ready, on: { click: async () => {
          if (await run('bank.finish', {}, { mfa: true })) { toast('أُنهيت التسوية.', { kind: 'success' }); reload(); }
        } } }, 'إنهاء التسوية') : null,
        !draft ? h('button.qd-btn-secondary', { type: 'button', on: { click: async () => {
          const reason = await reasonDialog({ title: 'إعادة فتح التسوية', message: 'تُفتح للتعديل فقط إن لم تكن بعدها تسوية أحدث لهذا الحساب.', confirmLabel: 'إعادة الفتح' });
          if (reason && await run('bank.reopen', { reason }, { mfa: true })) reload();
        } } }, 'إعادة فتح') : null,
        draft ? h('button.qd-btn-secondary.qd-bank-danger', { type: 'button', on: { click: async () => {
          if (await confirmDialog({ title: 'حذف التسوية', message: 'تُحذف المسودة بسطورها ومطابقاتها. لا أثر لها في الدفتر.', confirmLabel: 'حذف', danger: true })
            && await run('bank.delete', {})) showList();
        } } }, 'حذف المسودة') : null),
      msg, seg, matchBar, cols,
      h('p.qd-muted.qd-inv-note', {}, 'حدد سطراً أو أكثر من الكشف وما يساويه من الدفتر ثم «مطابقة المحدد». المطابقة التلقائية تبدأ بالمرجع ثم بالمبلغ نفسه في تاريخ قريب. السطر المستبعد لا يدخل في المجموع.'),
    ]);
  }

  async function editHeader(r, reload) {
    const v = { to: day(r.statement_to), opening: String(r.opening_balance), closing: String(r.closing_balance) };
    const done = await openDialog((panel, close) => {
      const msg = h('div');
      const go = h('button.qd-btn-primary', { type: 'button', on: { click: save } }, 'حفظ');
      const inp = (key, attrs) => h('input', { ...attrs, value: v[key], on: { input: (e) => { v[key] = e.target.value; go.disabled = !(v.to && sAmt(v.closing) !== null); } } });
      mount(panel, [h('h2', {}, 'تعديل التسوية'),
        h('div.qd-inv-grid', {},
          field('نهاية الكشف', inp('to', { type: 'date', 'aria-label': 'نهاية الكشف' })),
          r.opening_editable ? field('رصيد أول الكشف', inp('opening', { inputmode: 'decimal', 'aria-label': 'رصيد أول الكشف' })) : info('رصيد أول الكشف', signed(r.opening_balance)),
          field('رصيد آخر الكشف', inp('closing', { inputmode: 'decimal', 'aria-label': 'رصيد آخر الكشف' }))),
        msg, h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(false) } }, 'إلغاء'), go)]);
      async function save() {
        go.disabled = true;
        const res = await runCommand('bank.update', { reconciliation: r.id, version: r.version, statement_to: v.to, closing_balance: sAmt(v.closing),
          ...(r.opening_editable && sAmt(v.opening) !== null ? { opening_balance: sAmt(v.opening) } : {}) }, { msg });
        if (res) close(true); else go.disabled = false;
      }
    });
    if (done) reload();
  }

  async function manualLine(r, reload) {
    const v = { date: day(r.statement_to), description: '', reference: '', amount: '' };
    const ok = await openDialog((panel, close) => {
      const msg = h('div');
      const go = h('button.qd-btn-primary', { type: 'button', disabled: true, on: { click: save } }, 'إضافة');
      const valid = () => v.date && sAmt(v.amount) !== null && !zero(sAmt(v.amount));
      const inp = (key, attrs) => h('input', { ...attrs, value: v[key], on: { input: (e) => { v[key] = e.target.value; go.disabled = !valid(); } } });
      mount(panel, [h('h2', {}, 'سطر كشف يدوي'),
        h('div.qd-inv-grid', {},
          field('التاريخ', inp('date', { type: 'date', 'aria-label': 'التاريخ' })),
          field('المبلغ', inp('amount', { inputmode: 'decimal', placeholder: 'موجب للإيداع، سالب للسحب', 'aria-label': 'المبلغ' })),
          field('البيان', inp('description', { maxlength: 200, 'aria-label': 'البيان' })),
          field('المرجع', inp('reference', { maxlength: 60, 'aria-label': 'المرجع' }))),
        msg, h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(false) } }, 'إلغاء'), go)]);
      async function save() {
        go.disabled = true;
        const line = { date: v.date, amount: sAmt(v.amount), ...(v.description.trim() ? { description: v.description.trim() } : {}), ...(v.reference.trim() ? { reference: v.reference.trim() } : {}) };
        const res = await runCommand('bank.add_lines', { reconciliation: r.id, version: r.version, source: 'manual', lines: [line] }, { msg });
        if (res) close(true); else go.disabled = false;
      }
    });
    if (ok) reload();
  }

  // ——— سطر غير مسجَّل في الدفتر: مسودة جاهزة في صفحتها ———
  async function record(r, x) {
    const amount = Number(x.amount);
    const canAcc = hasAny(['accounting.rules.manage', 'reports.finance']);
    let accounts = []; let treasury;
    try {
      [accounts, treasury] = await Promise.all([canAcc ? loadAll(`${base()}/accounts`) : [], loadAll(`${base()}/treasuries`).then((ts) => ts.find((t) => t.id === r.treasury_id))]);
    } catch (err) { toast(accountingError(err) || err.message, { kind: 'error' }); return; }
    const kinds = [
      ...(amount < 0 && hasAny(['expenses.create']) ? [['expense', 'مصروف']] : []),
      ...(hasAny([amount > 0 ? 'payments.collect' : 'payments.disburse']) ? [['voucher', amount > 0 ? 'سند قبض على حساب' : 'سند صرف على حساب']] : []),
    ];
    const desc = [x.description, x.reference].filter(Boolean).join(' · ') || 'سطر كشف المصرف';
    const v = { kind: kinds[0]?.[0] || '', account: '' };
    const made = await openDialog((panel, close) => {
      const msg = h('div');
      const go = h('button.qd-btn-primary', { type: 'button', disabled: true, on: { click: save } }, 'إنشاء المسودة');
      const ready = () => { go.disabled = !(v.kind && v.account); };
      if (!kinds.length || !canAcc) {
        mount(panel, [h('h2', {}, 'تسجيل السطر في الدفتر'), h('p', {}, 'لا تملك صلاحية إنشاء مصروف أو سند أو قيد يدوي. اطلب من المحاسب تسجيل هذا السطر ثم طابقه هنا.'),
          h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'إغلاق'))]);
        return;
      }
      mount(panel, [h('h2', {}, 'تسجيل السطر في الدفتر'),
        h('p.qd-muted', {}, `${day(x.date)} · ${desc} · ${signed(amount)}`),
        h('div.qd-inv-grid', {},
          field('النوع', h('select', { 'aria-label': 'النوع', on: { change: (e) => { v.kind = e.target.value; ready(); } } }, ...kinds.map(([k, t]) => h('option', { value: k }, t)))),
          field('الحساب المقابل', h('select', { 'aria-label': 'الحساب المقابل', on: { change: (e) => { v.account = e.target.value; ready(); } } }, ...accountOptions(accounts.filter((a) => a.id !== treasury?.account_id), '')))),
        h('p.qd-muted', {}, 'تُحفظ مسودة بالتاريخ والمبلغ والبيان من الكشف على خزينة هذا الحساب. راجعها ورحّلها من صفحتها، ثم ارجع وطابقها. السند على حساب يقابل أي حساب في الدليل، وهو طريق القيد اليدوي هنا لأن حساب الخزينة رقابي لا يدخل في القيد اليدوي.'),
        msg, h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'إلغاء'), go)]);
      async function save() {
        go.disabled = true;
        const abs = Math.abs(amount);
        const branch = treasury?.branch_id || r.branch_id;
        let res;
        if (v.kind === 'expense') {
          res = await runCommand('finance.save_draft', { kind: 'expense', branch, date: day(x.date), body: { account: v.account, net: abs, settlement: 'cash', treasury: r.treasury_id, description: desc } }, { msg });
        } else {
          res = await runCommand('finance.save_draft', { kind: amount > 0 ? 'account_receipt' : 'account_disbursement', branch, date: day(x.date),
            body: { treasury: r.treasury_id, account: v.account, amount: abs, channel: 'transfer', ...(x.reference ? { reference: x.reference } : {}), value_date: day(x.date), description: desc } }, { msg });
        }
        if (res) close(v.kind); else go.disabled = false;
      }
    });
    if (!made) return;
    const where = { expense: ['المصروفات', '#/accounting/expenses'], voucher: ['سندات القبض والصرف', '#/accounting/payments'] }[made];
    const ask = await confirmDialog({ title: 'حُفظت المسودة', message: `تجدها تحت «المسودات» في صفحة ${where[0]}. بعد ترحيلها تظهر حركتها هنا للمطابقة.`, confirmLabel: `فتح ${where[0]}`, cancelLabel: 'البقاء هنا' });
    if (ask) navigate(where[1]);
  }

  showList();
});

// ——— استيراد CSV ———
const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const latin = (s) => String(s ?? '').replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d))).replace(/٫/g, '.').replace(/٬/g, ',');

/** يقسّم نص CSV إلى صفوف، مع الحقول المقتبسة والفاصلة أو الفاصلة المنقوطة أو التبويب. */
export function parseCsv(text) {
  const src = text.replace(/^﻿/, '');
  const first = src.split(/\r?\n/, 1)[0] || '';
  const sep = [',', ';', '\t'].map((c) => [c, first.split(c).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = []; let row = []; let cell = ''; let q = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (q) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i += 1; } else if (ch === '"') q = false; else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === sep) { row.push(cell); cell = ''; } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      row.push(cell); cell = '';
      if (row.some((c) => c.trim())) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim())) rows.push(row);
  return rows.map((r) => r.map((c) => c.trim()));
}
/** تاريخ من الكشف: YYYY-MM-DD أو YYYY/MM/DD أو DD/MM/YYYY أو DD-MM-YYYY أو DD.MM.YYYY. */
export function csvDate(raw) {
  const s = latin(raw).trim();
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return iso(m[1], m[2], m[3]);
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/);
  if (m) return iso(m[3], m[2], m[1]);
  return null;
}
function iso(y, mo, d) {
  const t = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const dt = new Date(`${t}T00:00:00Z`);
  return Number.isNaN(dt.getTime()) || dt.toISOString().slice(0, 10) !== t ? null : t;
}
/** مبلغ من الكشف: يحذف فواصل الآلاف والعملة، ويقبل القوسين أو الإشارة للسالب. */
export function csvAmount(raw) {
  let s = latin(raw).replace(/\s|[A-Za-z؀-ۿ]/g, '');
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (s.endsWith('-')) { neg = true; s = s.slice(0, -1); }
  if (/^\d{1,3}(\.\d{3})+,\d+$/.test(s)) s = s.replace(/\./g, '').replace(',', '.'); else s = s.replace(/,/g, '');
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return Math.round((neg ? -n : n) * 1000) / 1000;
}

async function importCsv(r, reload) {
  const file = await new Promise((resolve) => {
    const input = h('input', { type: 'file' });
    input.setAttribute('accept', '.csv,text/csv,text/plain');
    input.addEventListener('change', () => resolve(input.files?.[0] || null));
    input.click();
  });
  if (!file) return;
  if (file.size > 2 * 1024 * 1024) { toast('الملف أكبر من 2 ميغابايت. قسّم الكشف إلى فترات أقصر.', { kind: 'error' }); return; }
  const rows = parseCsv(await file.text());
  if (!rows.length) { toast('الملف فارغ.', { kind: 'error' }); return; }
  const width = Math.max(...rows.map((x) => x.length));
  const guess = (re) => { const i = rows[0].findIndex((c) => re.test(c)); return i >= 0 ? String(i) : ''; };
  const headerLike = rows[0].every((c) => csvAmount(c) === null || !c) || rows[0].some((c) => /تاريخ|date|مبلغ|amount|بيان|desc/i.test(c));
  const map = { header: headerLike, date: guess(/تاريخ|date/i) || '0', description: guess(/بيان|وصف|desc|details|narr/i), reference: guess(/مرجع|ref/i),
    mode: guess(/مدين|سحب|debit|withdraw/i) ? 'two' : 'one', amount: guess(/مبلغ|amount/i), credit: guess(/دائن|إيداع|ايداع|credit|deposit/i), debit: guess(/مدين|سحب|debit|withdraw/i) };
  const colOptions = (sel, empty) => [...(empty ? [h('option', { value: '', selected: !sel }, empty)] : []),
    ...Array.from({ length: width }, (_, i) => h('option', { value: String(i), selected: String(i) === sel }, `${i + 1}: ${(map.header ? rows[0][i] : rows[0][i]) || ''}`.slice(0, 40)))];
  function parse() {
    const body = map.header ? rows.slice(1) : rows;
    const good = []; const bad = [];
    body.forEach((x, i) => {
      const date = csvDate(x[Number(map.date)]);
      let amount = null;
      if (map.mode === 'one') amount = map.amount === '' ? null : csvAmount(x[Number(map.amount)]);
      else {
        const cr = map.credit === '' ? 0 : csvAmount(x[Number(map.credit)]) || 0;
        const dr = map.debit === '' ? 0 : csvAmount(x[Number(map.debit)]) || 0;
        amount = Math.round((Math.abs(cr) - Math.abs(dr)) * 1000) / 1000;
      }
      const line = (map.header ? 2 : 1) + i;
      if (!date || amount === null || zero(amount)) { bad.push(line); return; }
      const description = map.description === '' ? '' : String(x[Number(map.description)] || '').slice(0, 200);
      const reference = map.reference === '' ? '' : String(x[Number(map.reference)] || '').slice(0, 60);
      good.push({ date, amount, ...(description ? { description } : {}), ...(reference ? { reference } : {}) });
    });
    return { good, bad };
  }
  const before = (await readOne(`/bank-reconciliations/${r.id}`)).statement_lines;
  const done = await openDialog((panel, close) => {
    const msg = h('div'); const preview = h('div');
    const go = h('button.qd-btn-primary', { type: 'button', on: { click: save } }, 'استيراد');
    const sel = (label, key, empty) => field(label, h('select', { 'aria-label': label, on: { change: (e) => { map[key] = e.target.value; paint(); } } }, ...colOptions(map[key], empty)));
    const modeBox = h('div');
    function paint() {
      mount(modeBox, map.mode === 'one' ? [sel('عمود المبلغ', 'amount', 'اختر العمود')] : [sel('عمود الإيداع', 'credit', 'لا يوجد'), sel('عمود السحب', 'debit', 'لا يوجد')]);
      const { good, bad } = parse();
      const outside = good.filter((g) => g.date < day(r.statement_from) || g.date > day(r.statement_to)).length;
      go.disabled = !good.length || good.length > 2000;
      mount(preview, [
        h('p', {}, `${good.length} سطراً صالحاً${bad.length ? `، و${bad.length} لا يُقرأ تاريخه أو مبلغه (الصفوف ${bad.slice(0, 8).join('، ')}${bad.length > 8 ? '...' : ''})` : ''}.`),
        outside ? h('p.qd-muted', {}, `${outside} سطراً خارج فترة الكشف، وسيرفضها الخادم. عدّل الفترة أولاً إن كانت منه.`) : null,
        good.length > 2000 ? h('p.qd-field-error', {}, 'أكثر من 2000 سطر. قسّم الكشف إلى فترات أقصر.') : null,
        h('div.qd-table-wrap', {}, h('table.qd-table', {}, h('thead', {}, h('tr', {}, ...['التاريخ', 'البيان', 'المرجع', 'المبلغ'].map((t) => h('th', {}, t)))),
          h('tbody', {}, ...good.slice(0, 5).map((g) => h('tr', {}, h('td', {}, g.date), h('td', {}, g.description || ''), h('td', {}, g.reference || ''), h('td.qd-num', {}, signed(g.amount))))))),
      ]);
    }
    mount(panel, [h('h2', {}, `استيراد كشف: ${file.name}`),
      h('label.qd-rep-check', {}, h('input', { type: 'checkbox', checked: map.header, 'aria-label': 'الصف الأول عناوين', on: { change: (e) => { map.header = e.target.checked; paint(); } } }), 'الصف الأول عناوين أعمدة'),
      h('div.qd-inv-grid', {},
        sel('عمود التاريخ', 'date'), sel('عمود البيان', 'description', 'لا يوجد'), sel('عمود المرجع', 'reference', 'لا يوجد'),
        field('المبالغ', h('select', { 'aria-label': 'المبالغ', on: { change: (e) => { map.mode = e.target.value; paint(); } } },
          h('option', { value: 'one', selected: map.mode === 'one' }, 'عمود واحد بإشارة'), h('option', { value: 'two', selected: map.mode === 'two' }, 'عمودان: إيداع وسحب'))),
        modeBox),
      preview,
      h('p.qd-muted', {}, 'السطر الذي يحمل مرجعاً موجوداً في الكشف يُتجاهل تلقائياً. السطر المطابق في التاريخ والمبلغ بلا مرجع يُستورد بوسم «محتمل مكرر» ويمكنك استبعاده.'),
      msg, h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(false) } }, 'إلغاء'), go)]);
    paint();
    async function save() {
      go.disabled = true;
      const { good } = parse();
      let version = r.version;
      for (let i = 0; i < good.length; i += 500) {
        // eslint-disable-next-line no-await-in-loop
        const res = await runCommand('bank.add_lines', { reconciliation: r.id, version, source: 'import', lines: good.slice(i, i + 500) }, { msg, intent: `bank.add_lines:${r.id}:${version}:${i}` });
        if (!res) { go.disabled = false; if (i) close(true); return; }
        version = res.version;
      }
      close(true);
    }
  });
  if (!done) return;
  const after = (await readOne(`/bank-reconciliations/${r.id}`)).statement_lines;
  const added = after.length - before.length;
  const flagged = after.filter((x) => x.possible_duplicate).length - before.filter((x) => x.possible_duplicate).length;
  toast(`استُورد ${added} سطراً${flagged ? `، منها ${flagged} بوسم «محتمل مكرر»` : ''}.`, { kind: 'success' });
  reload();
}
