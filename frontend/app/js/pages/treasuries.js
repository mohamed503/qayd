// المحاسبة ← الخزائن (R6-3 الجزء ب): أرصدة الخزائن بعملاتها، وإنشاء خزينة يُنشأ حسابها تلقائياً تحت 1101،
// وجرد الخزينة (العدّ) بفرقه المقيَّد. أدراج الكاشير تُنشأ مع نقاط البيع، فلا تظهر في الإنشاء هنا.
import { h, mount } from '../dom.js';
import { list } from '../api.js';
import { hasAny, getState } from '../state.js';
import { registerPage } from '../router.js';
import { renderTable } from '../components/table.js';
import { openDialog } from '../components/dialog.js';
import { toast } from '../components/toast.js';
import { countNumber, branchName, branchOptions } from './accounting-common.js';
import { TREASURY_KIND, amountIn, runCommand, field, base } from './finance-common.js';

registerPage('treasuries', (container) => {
  const page = h('div.qd-page');
  const box = h('div');
  mount(container, page);
  mount(page, [
    h('div.qd-inv-head', {}, h('h1', {}, 'الخزائن'),
      hasAny(['settings.manage']) ? h('button.qd-btn-secondary', { type: 'button', on: { click: create } }, '+ خزينة') : null),
    box,
    h('p.qd-muted.qd-inv-note', {}, 'لكل خزينة حسابها في الدليل تحت 1101 بعملتها. الجرد يقيّد الفرق بين الرصيد والمعدود.'),
  ]);
  const table = renderTable(box, {
    columns: [
      { key: 'name', label: 'الخزينة', render: (t) => h('div', {}, h('div.qd-inv-name', {}, t.name), h('div.qd-muted.qd-inv-sub', {}, TREASURY_KIND[t.kind] || t.kind)) },
      { key: 'branch', label: 'الفرع', render: (t) => branchName(t.branch_id) },
      { key: 'currency', label: 'العملة', render: (t) => t.currency },
      { key: 'balance', label: 'الرصيد', render: (t) => amountIn(t.balance, t.currency) },
      { key: 'status', label: 'الحالة', render: (t) => (t.status === 'active' ? h('span.qd-chip.qd-chip-success', {}, 'نشطة') : h('span.qd-chip', {}, 'موقوفة')) },
      { key: 'act', label: '', render: (t) => (hasAny(['treasury.count']) && t.status === 'active'
        ? h('button.qd-link-btn', { type: 'button', on: { click: () => count(t) } }, 'جرد') : '') },
    ],
    fetchPage: (after) => list(`${base()}/treasuries`, { after }),
    emptyTitle: 'لا خزائن بعد',
  });

  async function create() {
    const v = { kind: 'safe', name: '', branch: getState().branchId || (getState().branches || [])[0]?.id || '', currency: 'LYD' };
    await openDialog((panel, done) => {
      const note = h('div');
      const ok = h('button.qd-btn-primary', { type: 'button', disabled: true, on: { click: async () => {
        ok.disabled = true;
        const r = await runCommand('treasuries.create', { kind: v.kind, name: v.name.trim(), branch: v.branch, currency: v.currency }, { msg: note, intent: `treasury:${v.name}` });
        if (r) { toast('أُنشئت الخزينة وحسابها.', { kind: 'success' }); done(true); table.reload(); } else check();
      } } }, 'إنشاء');
      const check = () => { ok.disabled = !(v.name.trim() && v.branch && /^[A-Z]{3}$/.test(v.currency)); };
      mount(panel, [h('h2', {}, 'خزينة جديدة'),
        field('النوع', h('select', { 'aria-label': 'نوع الخزينة', on: { change: (e) => { v.kind = e.target.value; } } },
          ...['safe', 'bank', 'wallet', 'terminal'].map((k) => h('option', { value: k, selected: k === v.kind }, TREASURY_KIND[k])))),
        field('الاسم', h('input', { maxlength: 80, 'aria-label': 'اسم الخزينة', on: { input: (e) => { v.name = e.target.value; check(); } } })),
        field('الفرع', h('select', { 'aria-label': 'الفرع', on: { change: (e) => { v.branch = e.target.value; check(); } } }, ...branchOptions(v.branch))),
        field('العملة', h('input', { value: v.currency, maxlength: 3, dir: 'ltr', 'aria-label': 'العملة',
          on: { input: (e) => { e.target.value = e.target.value.toUpperCase(); v.currency = e.target.value; check(); } } })),
        h('p.qd-muted.qd-inv-sub', {}, 'يُنشأ حساب الخزينة تلقائياً تحت 1101 بالعملة نفسها. العملة الأجنبية تحتاج سياسة سعر في «العملات وأسعارها».'),
        note, h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => done(false) } }, 'إلغاء'), ok)]);
    });
  }

  async function count(t) {
    await openDialog((panel, done) => {
      const note = h('div');
      const v = { counted: '', reason: '' };
      const ok = h('button.qd-btn-primary', { type: 'button', disabled: true, on: { click: async () => {
        ok.disabled = true;
        const payload = { treasury: t.id, counted: countNumber(v.counted), ...(v.reason.trim() ? { reason: v.reason.trim() } : {}) };
        const r = await runCommand('treasury.count', payload, { msg: note, intent: `count:${t.id}:${t.version}` });
        if (r) { toast('سُجّل الجرد.', { kind: 'success' }); done(true); table.reload(); } else ok.disabled = false;
      } } }, 'تسجيل الجرد');
      mount(panel, [h('h2', {}, `جرد ${t.name}`), h('p.qd-muted', {}, `الرصيد الدفتري ${amountIn(t.balance, t.currency)}.`),
        field('المعدود', h('input.qd-inv-num', { inputmode: 'decimal', dir: 'ltr', 'aria-label': 'المبلغ المعدود',
          on: { input: (e) => { v.counted = e.target.value; ok.disabled = countNumber(v.counted) === null; } } })),
        field('السبب إن وُجد فرق', h('input', { maxlength: 300, 'aria-label': 'سبب الفرق', on: { input: (e) => { v.reason = e.target.value; } } })),
        note, h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => done(false) } }, 'إلغاء'), ok)]);
    });
  }
});
