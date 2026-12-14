// المحاسبة ← الرواتب والسلف (R6-3 الجزء ب).
// المسيرات: إعداد مسير شهري بسطور الموظفين (الأساسي والبدلات والاستقطاعات وخصم السلفة)، ثم اعتماده برمز التحقق
// (وقد يمر بالموافقة)، ثم صرفه من خزينة برمز التحقق. المسير المعتمد قبل الصرف يُلغى اعتماده بسبب ورمز، والمسودة تُلغى بسبب.
// السلف: رصيد كل موظف، وصرف سلفة برمز التحقق، وسدادها نقداً بسند قبض خارج المسير.
import { h, mount } from '../dom.js';
import { list } from '../api.js';
import { hasAny, getState } from '../state.js';
import { registerPage } from '../router.js';
import { renderTable } from '../components/table.js';
import { openDialog } from '../components/dialog.js';
import { toast } from '../components/toast.js';
import { errorBox } from '../components/form.js';
import { reasonDialog } from '../components/doc-lines.js';
import { accountingError } from '../labels.js';
import { money } from '../format.js';
import { today, amountText, amountNumber, milli, fromMilli, branchName, branchOptions, filterChips } from './accounting-common.js';
import { chip, loadTreasuries, loadParties, treasuryOptions, partyOptions, runCommand, field, info, backTo, readOne, base } from './finance-common.js';

const STATUS = { draft: ['مسودة', 'qd-chip-warn'], approved: ['معتمد', 'qd-chip-info'], paid: ['مصروف', 'qd-chip-success'], cancelled: ['ملغى', 'qd-chip-danger'] };
const monthLabel = (m) => (m ? new Date(`${String(m).slice(0, 10)}T00:00:00`).toLocaleDateString('ar-LY', { month: 'long', year: 'numeric' }) : '');

registerPage('payroll', (container) => {
  const page = h('div.qd-page');
  let tab = 'runs';
  let table = null;
  mount(container, page);

  function show() {
    const box = h('div');
    const tabs = filterChips([['runs', 'المسيرات'], ['advances', 'السلف']], tab, (k) => { tab = k; show(); });
    if (tab === 'advances') {
      mount(page, [h('div.qd-inv-head', {}, h('h1', {}, 'الرواتب والسلف'),
        hasAny(['payroll.manage']) ? h('button.qd-btn-secondary', { type: 'button', on: { click: () => advanceDialog('grant') } }, '+ صرف سلفة') : null,
        hasAny(['payroll.manage']) ? h('button.qd-btn-secondary', { type: 'button', on: { click: () => advanceDialog('repay') } }, '+ سداد سلفة نقداً') : null),
      tabs, box, h('p.qd-muted.qd-inv-note', {}, 'السلفة تُسترد بخصمها في المسير، أو نقداً بسند قبض خارج المسير.')]);
      table = renderTable(box, {
        columns: [
          { key: 'name', label: 'الموظف', render: (a) => a.name },
          { key: 'granted', label: 'المصروف', render: (a) => money(a.granted) },
          { key: 'recovered', label: 'المسترد', render: (a) => money(a.recovered) },
          { key: 'reserved', label: 'محجوز في مسير', render: (a) => money(a.reserved) },
          { key: 'available', label: 'الرصيد القائم', render: (a) => h('b', {}, money(a.available)) },
        ],
        fetchPage: (after) => list(`${base()}/advances`, { after }),
        emptyTitle: 'لا سلف قائمة',
      });
      return;
    }
    mount(page, [h('div.qd-inv-head', {}, h('h1', {}, 'الرواتب والسلف'),
      hasAny(['payroll.manage']) ? h('button.qd-btn-secondary', { type: 'button', on: { click: prepare } }, '+ مسير رواتب') : null), tabs, box]);
    table = renderTable(box, {
      columns: [
        { key: 'number', label: 'المسير', render: (r) => h('div', {}, h('div.qd-inv-name', {}, r.number ? h('span.qd-code', { dir: 'ltr' }, r.number) : 'بلا رقم'),
          h('div.qd-muted.qd-inv-sub', {}, monthLabel(r.month))) },
        { key: 'branch', label: 'الفرع', render: (r) => branchName(r.branch_id) },
        { key: 'lines', label: 'الموظفون', render: (r) => String(r.lines ?? '') },
        { key: 'net', label: 'الصافي', render: (r) => money(r.net_total) },
        { key: 'status', label: 'الحالة', render: (r) => chip(STATUS, r.status) },
      ],
      fetchPage: (after) => list(`${base()}/payroll-runs`, { after }),
      emptyTitle: 'لا مسيرات بعد',
    });
    box.addEventListener('click', (ev) => {
      const tr = ev.target.closest('tbody tr');
      if (!tr) return;
      const row = table.getRows()[Array.from(tr.parentNode.children).indexOf(tr)];
      if (row) openRun(row.id);
    });
  }

  // ——— إعداد مسير ———
  async function prepare() {
    mount(page, h('div.qd-loading', {}, 'تحميل...'));
    const employees = await loadParties('employee');
    const now = today();
    const v = { branch: getState().branchId || (getState().branches || [])[0]?.id || '', month: now.slice(0, 7), lines: [] };
    const msg = h('div');
    const total = h('b', { dir: 'ltr' });
    let ok = null;
    const net = (l) => milli(amountText(l.base) || '0') + milli(amountText(l.allowances) || '0') - milli(amountText(l.deductions) || '0') - milli(amountText(l.advance_deduction) || '0');
    const check = () => {
      total.textContent = fromMilli(v.lines.reduce((a, l) => a + net(l), 0));
      if (ok) ok.disabled = !(v.branch && v.month && v.lines.length && v.lines.every((l) => l.employee && amountText(l.base) && net(l) >= 0));
    };
    function paint() {
      const rows = v.lines.map((l, i) => h('tr', {},
        h('td', {}, h('select', { 'aria-label': `الموظف ${i + 1}`, on: { change: (e) => { l.employee = e.target.value; check(); } } }, ...partyOptions(employees, l.employee, 'اختر الموظف'))),
        ...['base', 'allowances', 'deductions', 'advance_deduction'].map((k, j) => h('td', {}, h('input.qd-inv-num', { inputmode: 'decimal', dir: 'ltr', value: l[k],
          'aria-label': `${['الأساسي', 'البدلات', 'الاستقطاعات', 'خصم السلفة'][j]} ${i + 1}`, on: { input: (e) => { l[k] = e.target.value; check(); } } }))),
        h('td', {}, h('button.qd-link-btn', { type: 'button', 'aria-label': `حذف السطر ${i + 1}`, on: { click: () => { v.lines.splice(i, 1); paint(); } } }, '✕'))));
      ok = h('button.qd-btn-primary', { type: 'button', on: { click: submit } }, 'إعداد المسير');
      mount(page, [backTo('المسيرات', show),
        h('section.qd-card.qd-inv-wb', {},
          h('div.qd-inv-wbtop', {}, h('div.qd-inv-wbtitle', {}, h('b', {}, 'مسير رواتب جديد')), h('div.qd-inv-wbtools', {}, ok)),
          h('div.qd-inv-wbhdr', {},
            field('الفرع', h('select', { 'aria-label': 'الفرع', on: { change: (e) => { v.branch = e.target.value; check(); } } }, ...branchOptions(v.branch))),
            field('الشهر', h('input', { type: 'month', value: v.month, 'aria-label': 'الشهر', on: { input: (e) => { v.month = e.target.value; check(); } } }))),
          h('div.qd-table-wrap', {}, h('table.qd-table.qd-inv-lines', {},
            h('thead', {}, h('tr', {}, ...['الموظف', 'الأساسي', 'البدلات', 'الاستقطاعات', 'خصم السلفة', ''].map((t) => h('th', {}, t)))), h('tbody', {}, ...rows))),
          h('div.qd-inv-actions', {},
            h('button.qd-link-btn', { type: 'button', on: { click: () => { v.lines.push({ employee: '', base: '', allowances: '', deductions: '', advance_deduction: '' }); paint(); } } }, '+ سطر موظف'),
            h('button.qd-link-btn', { type: 'button', on: { click: addEmployee } }, '+ موظف جديد')),
          msg, h('div.qd-je-bar', {}, h('div', {}, h('span.qd-muted', {}, 'صافي المسير '), total))),
      ]);
      check();
    }
    async function addEmployee() {
      const name = await reasonDialog({ title: 'موظف جديد', label: 'اسم الموظف', min: 2, confirmLabel: 'إضافة' });
      if (!name) return;
      const r = await runCommand('parties.create', { kind: 'person', name, roles: ['employee'] }, { msg, intent: `employee:${name}` });
      if (!r) return;
      employees.push({ id: r.id, name });
      v.lines.push({ employee: r.id, base: '', allowances: '', deductions: '', advance_deduction: '' });
      paint();
    }
    async function submit() {
      ok.disabled = true;
      const lines = v.lines.map((l) => Object.fromEntries(Object.entries({ employee: l.employee, base: amountNumber(l.base), allowances: amountNumber(l.allowances),
        deductions: amountNumber(l.deductions), advance_deduction: amountNumber(l.advance_deduction) }).filter(([, x]) => x !== null)));
      const r = await runCommand('payroll.prepare', { branch: v.branch, month: `${v.month}-01`, lines }, { msg, intent: `payroll.prepare:${v.branch}:${v.month}` });
      if (r) { toast('أُعدّ المسير. اعتمده ثم اصرفه.', { kind: 'success' }); openRun(r.id); } else check();
    }
    v.lines.push({ employee: '', base: '', allowances: '', deductions: '', advance_deduction: '' });
    paint();
  }

  // ——— مسير ———
  async function openRun(id) {
    mount(page, h('div.qd-loading', {}, 'تحميل...'));
    let r;
    try { r = await readOne(`/payroll-runs/${id}`); } catch (err) { mount(page, [backTo('المسيرات', show), errorBox(accountingError(err) || err.message)]); return; }
    const note = h('div');
    const btn = (label, fn, cls = 'qd-btn-secondary') => h(`button.${cls}`, { type: 'button', on: { click: fn } }, label);
    const tools = [];
    if (r.status === 'draft' && hasAny(['payroll.approve'])) tools.push(btn('اعتماد المسير', () => approve(r, note), 'qd-btn-primary'));
    if (r.status === 'draft' && hasAny(['payroll.manage'])) tools.push(btn('إلغاء المسير', () => closeRun(r, 'cancel', note)));
    if (r.status === 'approved' && hasAny(['payroll.manage'])) tools.push(btn('صرف المسير', () => pay(r), 'qd-btn-primary'));
    if (r.status === 'approved' && hasAny(['payroll.approve'])) tools.push(btn('إلغاء الاعتماد', () => closeRun(r, 'unapprove', note)));
    mount(page, [backTo('المسيرات', show),
      h('section.qd-card.qd-inv-wb', {},
        h('div.qd-inv-wbtop', {}, h('div.qd-inv-wbtitle', {}, h('b', {}, `مسير ${monthLabel(r.month)}`), r.number ? h('span.qd-code', { dir: 'ltr' }, r.number) : null, chip(STATUS, r.status)),
          h('div.qd-inv-wbtools', {}, ...tools)),
        h('div.qd-inv-wbhdr', {}, info('الفرع', branchName(r.branch_id)), info('الإجمالي', money(r.gross_total)), info('خصم السلف', money(r.advance_total)), info('الصافي', money(r.net_total))),
        h('div.qd-table-wrap', {}, h('table.qd-table.qd-inv-lines', {},
          h('thead', {}, h('tr', {}, ...['الموظف', 'الأساسي', 'البدلات', 'الاستقطاعات', 'خصم السلفة', 'الصافي'].map((t) => h('th', {}, t)))),
          h('tbody', {}, ...(r.lines || []).map((l) => h('tr', {}, h('td', {}, l.name), h('td', {}, money(l.base)), h('td', {}, money(l.allowances || 0)),
            h('td', {}, money(l.deductions || 0)), h('td', {}, money(l.advance_deduction || 0)), h('td', {}, h('b', {}, money(l.net)))))))),
        r.unapprove_reason ? h('p.qd-muted.qd-inv-note', {}, `أُلغي اعتماده سابقاً: ${r.unapprove_reason}`) : null,
        r.cancel_reason ? h('p.qd-muted.qd-inv-note', {}, `سبب الإلغاء: ${r.cancel_reason}`) : null,
        note),
    ]);
  }
  async function approve(r, note) {
    const res = await runCommand('payroll.approve', { run: r.id }, { msg: note, mfa: true, intent: `payroll.approve:${r.id}:${r.version}` });
    if (!res) return;
    toast(res.type === 'approval_request' ? 'أُرسل المسير للموافقة.' : 'اعتُمد المسير وقُيّد استحقاقه.', { kind: 'success' });
    openRun(r.id);
  }
  async function closeRun(r, how, note) {
    const reason = await reasonDialog({ title: how === 'cancel' ? 'إلغاء المسير' : 'إلغاء اعتماد المسير',
      message: how === 'cancel' ? 'يُلغى المسير قبل اعتماده، وتُفكّ حجوزات السلف.' : 'يُعكس قيد الاستحقاق ويعود المسير مسودة لتصحيحه. يُطلب رمز التحقق.',
      confirmLabel: how === 'cancel' ? 'إلغاء المسير' : 'إلغاء الاعتماد', danger: true });
    if (!reason) return;
    const res = await runCommand(how === 'cancel' ? 'payroll.cancel' : 'payroll.unapprove', { run: r.id, reason }, { msg: note, mfa: how === 'unapprove', intent: `payroll.${how}:${r.id}:${r.version}` });
    if (res) { toast(how === 'cancel' ? 'أُلغي المسير.' : 'أُلغي الاعتماد وعُكس قيد الاستحقاق.', { kind: 'success' }); openRun(r.id); }
  }
  async function pay(r) {
    const treasuries = (await loadTreasuries()).filter((t) => t.currency === 'LYD');
    await openDialog((panel, done) => {
      const v = { treasury: '', date: today() };
      const err = h('div');
      const ok = h('button.qd-btn-primary', { type: 'button', disabled: true, on: { click: async () => {
        ok.disabled = true;
        const res = await runCommand('payroll.pay', { run: r.id, treasury: v.treasury, date: v.date }, { msg: err, mfa: true, intent: `payroll.pay:${r.id}` });
        if (res) { toast('صُرف المسير.', { kind: 'success' }); done(true); openRun(r.id); } else ok.disabled = false;
      } } }, 'صرف');
      mount(panel, [h('h2', {}, 'صرف المسير'), h('p.qd-muted', {}, `صافي ${money(r.net_total)} دينار. يُطلب رمز التحقق.`),
        field('الخزينة', h('select', { 'aria-label': 'الخزينة', on: { change: (e) => { v.treasury = e.target.value; ok.disabled = !v.treasury; } } },
          ...treasuryOptions(treasuries, '', { branch: r.branch_id }))),
        field('تاريخ الصرف', h('input', { type: 'date', value: v.date, 'aria-label': 'تاريخ الصرف', on: { input: (e) => { v.date = e.target.value; } } })),
        err, h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => done(false) } }, 'إلغاء'), ok)]);
    });
  }

  // ——— السلف ———
  async function advanceDialog(how) {
    const [employees, treasuries] = await Promise.all([loadParties('employee'), loadTreasuries()]);
    const lyd = treasuries.filter((t) => t.currency === 'LYD');
    await openDialog((panel, done) => {
      const v = { employee: '', amount: '', treasury: '', date: today(), reference: '' };
      const err = h('div');
      const ok = h('button.qd-btn-primary', { type: 'button', disabled: true, on: { click: async () => {
        ok.disabled = true;
        const payload = { employee: v.employee, amount: amountNumber(v.amount), treasury: v.treasury, date: v.date, ...(how === 'repay' && v.reference.trim() ? { reference: v.reference.trim() } : {}) };
        const res = await runCommand(how === 'grant' ? 'advances.grant' : 'advances.repay', payload, { msg: err, mfa: how === 'grant', intent: `advance.${how}:${v.employee}:${v.amount}` });
        if (res) { toast(how === 'grant' ? 'صُرفت السلفة.' : 'سُجّل سداد السلفة بسند قبض.', { kind: 'success' }); done(true); table.reload(); } else check();
      } } }, how === 'grant' ? 'صرف السلفة' : 'تسجيل السداد');
      const check = () => { ok.disabled = !(v.employee && amountText(v.amount) && v.treasury && v.date); };
      mount(panel, [h('h2', {}, how === 'grant' ? 'صرف سلفة لموظف' : 'سداد سلفة نقداً'),
        h('p.qd-muted', {}, how === 'grant' ? 'تُصرف من الخزينة وتُقيَّد على حساب سلف الموظفين. يُطلب رمز التحقق.' : 'سند قبض خارج المسير، ولا يتجاوز رصيد السلفة القائم.'),
        field('الموظف', h('select', { 'aria-label': 'الموظف', on: { change: (e) => { v.employee = e.target.value; check(); } } }, ...partyOptions(employees, '', 'اختر الموظف'))),
        field('المبلغ', h('input.qd-inv-num', { inputmode: 'decimal', dir: 'ltr', 'aria-label': 'المبلغ', on: { input: (e) => { v.amount = e.target.value; check(); } } })),
        field('الخزينة', h('select', { 'aria-label': 'الخزينة', on: { change: (e) => { v.treasury = e.target.value; check(); } } }, ...treasuryOptions(lyd, ''))),
        field('التاريخ', h('input', { type: 'date', value: v.date, 'aria-label': 'التاريخ', on: { input: (e) => { v.date = e.target.value; check(); } } })),
        how === 'repay' ? field('المرجع', h('input', { maxlength: 80, 'aria-label': 'المرجع', on: { input: (e) => { v.reference = e.target.value; } } })) : null,
        err, h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => done(false) } }, 'إلغاء'), ok)]);
    });
  }

  show();
});
