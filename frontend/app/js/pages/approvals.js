// المحاسبة ← الموافقات (R6-3 الجزء ب): الطلبات بحالتها، واعتمادها أو رفضها ممن له الصلاحية في خطوتها،
// وإلغاء طالبها لها؛ وسياسات الموافقة لكل عملية (فرع اختياري، حد أدنى للمبلغ، خطوات بصلاحية وعدد معتمدين)،
// وتغيير السياسة برمز التحقق.
import { h, mount } from '../dom.js';
import { list } from '../api.js';
import { hasAny } from '../state.js';
import { registerPage } from '../router.js';
import { renderTable } from '../components/table.js';
import { openDialog } from '../components/dialog.js';
import { toast } from '../components/toast.js';
import { reasonDialog } from '../components/doc-lines.js';
import { money } from '../format.js';
import { amountText, amountNumber, branchName, branchOptions, filterChips } from './accounting-common.js';
import { chip, runCommand, field, base } from './finance-common.js';

export const OPERATION = {
  'journal.post': 'ترحيل قيد يدوي', 'journal.reverse': 'عكس قيد', 'receivables.write_off': 'إعدام دين', 'periods.reopen': 'إعادة فتح فترة',
  'payroll.approve': 'اعتماد مسير رواتب', 'expenses.create': 'مصروف', 'payments.disburse': 'سند صرف', 'treasury.exchange': 'صرف عملة',
};
const PERMISSION = {
  'approvals.manage': 'إدارة الموافقات', 'journal.post': 'ترحيل القيود', 'payments.disburse': 'صرف السندات', 'treasury.transfer': 'تحويل الخزائن',
  'payroll.approve': 'اعتماد الرواتب', 'writeoff.approve': 'اعتماد الإعدام', 'expenses.create': 'تسجيل المصروفات',
};
const STATUS = { pending: ['بانتظار القرار', 'qd-chip-warn'], approved: ['معتمد', 'qd-chip-success'], rejected: ['مرفوض', 'qd-chip-danger'],
  cancelled: ['ملغى', 'qd-chip'], expired: ['منتهي', 'qd-chip'] };
const dt = (v) => (v ? new Date(v).toLocaleString('ar-LY', { dateStyle: 'medium', timeStyle: 'short' }) : '—');

registerPage('approvals', (container) => {
  const page = h('div.qd-page');
  let tab = 'pending';
  let table = null;
  mount(container, page);

  function show() {
    const box = h('div');
    const tabs = filterChips([['pending', 'بانتظار القرار'], ['', 'كل الطلبات'], ['policies', 'السياسات']], tab, (k) => { tab = k; show(); });
    if (tab === 'policies') {
      mount(page, [h('div.qd-inv-head', {}, h('h1', {}, 'الموافقات'),
        hasAny(['approvals.manage']) ? h('button.qd-btn-secondary', { type: 'button', on: { click: policyDialog } }, '+ سياسة موافقة') : null), tabs, box,
      h('p.qd-muted.qd-inv-note', {}, 'العملية التي تطابق سياسة تُرسل للموافقة بدل ترحيلها، ولا يعتمدها طالبها.')]);
      table = renderTable(box, {
        columns: [
          { key: 'operation', label: 'العملية', render: (p) => OPERATION[p.operation] || p.operation },
          { key: 'branch', label: 'الفرع', render: (p) => (p.branch_id ? branchName(p.branch_id) : 'كل الفروع') },
          { key: 'min', label: 'من مبلغ', render: (p) => (p.min_amount ? money(p.min_amount) : 'أي مبلغ') },
          { key: 'steps', label: 'الخطوات', render: (p) => h('div', {}, ...(p.steps || []).map((s, i) => h('div.qd-inv-sub', {},
            `${i + 1}. ${PERMISSION[s.permission] || s.permission} × ${s.approvers}`))) },
        ],
        fetchPage: (after) => list(`${base()}/approval-policies`, { after }),
        emptyTitle: 'لا سياسات موافقة', emptyMessage: 'العمليات تُرحَّل مباشرة ما لم تُضف سياسة.',
      });
      return;
    }
    mount(page, [h('div.qd-inv-head', {}, h('h1', {}, 'الموافقات')), tabs, box]);
    table = renderTable(box, {
      columns: [
        { key: 'operation', label: 'العملية', render: (r) => h('div', {}, h('div.qd-inv-name', {}, OPERATION[r.operation] || r.operation),
          h('div.qd-muted.qd-inv-sub', {}, r.branch_id ? branchName(r.branch_id) : '')) },
        { key: 'amount', label: 'المبلغ', render: (r) => (r.amount !== null && r.amount !== undefined ? money(r.amount) : '—') },
        { key: 'step', label: 'الخطوة', render: (r) => `${r.current_step ?? '—'} من ${r.steps ?? '—'}` },
        { key: 'created_at', label: 'الطلب', render: (r) => h('div', {}, dt(r.created_at), r.overdue ? h('div.qd-inv-warn', {}, 'تجاوز المهلة') : null) },
        { key: 'status', label: 'الحالة', render: (r) => chip(STATUS, r.status) },
        { key: 'act', label: '', render: (r) => (r.status === 'pending' ? h('div.qd-inv-actions', {},
          r.can_decide ? h('button.qd-link-btn', { type: 'button', on: { click: () => decide(r, 'approve') } }, 'اعتماد') : null,
          r.can_decide ? h('button.qd-link-btn', { type: 'button', on: { click: () => decide(r, 'reject') } }, 'رفض') : null,
          h('button.qd-link-btn', { type: 'button', on: { click: () => cancel(r) } }, 'سحب الطلب')) : '') },
      ],
      fetchPage: (after) => list(`${base()}/approvals${tab ? `?status=${tab}` : ''}`, { after }),
      emptyTitle: tab === 'pending' ? 'لا طلبات بانتظار القرار' : 'لا طلبات',
    });
  }

  async function decide(r, decision) {
    const reason = await reasonDialog({ title: decision === 'approve' ? `اعتماد: ${OPERATION[r.operation] || r.operation}` : `رفض: ${OPERATION[r.operation] || r.operation}`,
      message: decision === 'approve' ? 'إن كانت هذه آخر خطوة يُرحَّل المستند ويأخذ رقمه.' : 'يعود المستند لطالبه مسودةً أو يُلغى حسب نوعه.',
      optional: decision === 'approve', confirmLabel: decision === 'approve' ? 'اعتماد' : 'رفض', danger: decision === 'reject' });
    if (reason === undefined) return;
    const res = await runCommand('approvals.decide', { request: r.id, decision, ...(reason ? { reason } : {}) }, { intent: `decide:${r.id}:${r.version}` });
    if (res) { toast(decision === 'approve' ? 'سُجّل الاعتماد.' : 'رُفض الطلب.', { kind: 'success' }); table.reload(); }
  }
  async function cancel(r) {
    const res = await runCommand('approvals.cancel', { request: r.id }, { intent: `cancel:${r.id}` });
    if (res) { toast('سُحب الطلب.', { kind: 'success' }); table.reload(); }
  }

  async function policyDialog() {
    const v = { operation: 'payments.disburse', branch: '', min_amount: '', steps: [{ permission: 'approvals.manage', approvers: 1 }] };
    await openDialog((panel, done) => {
      const err = h('div');
      const stepsBox = h('div');
      const ok = h('button.qd-btn-primary', { type: 'button', on: { click: async () => {
        ok.disabled = true;
        const payload = { operation: v.operation, ...(v.branch ? { branch: v.branch } : {}), ...(amountText(v.min_amount) ? { min_amount: amountNumber(v.min_amount) } : {}),
          steps: v.steps.map((s) => ({ permission: s.permission, approvers: Number(s.approvers) })) };
        const res = await runCommand('approvals.set_policy', payload, { msg: err, mfa: true, intent: `policy:${v.operation}:${v.branch}` });
        if (res) { toast('حُفظت سياسة الموافقة.', { kind: 'success' }); done(true); table.reload(); } else ok.disabled = false;
      } } }, 'حفظ');
      function paintSteps() {
        mount(stepsBox, [...v.steps.map((s, i) => h('div.qd-inv-wbhdr', {},
          field(`الخطوة ${i + 1}: صلاحية المعتمد`, h('select', { 'aria-label': `صلاحية الخطوة ${i + 1}`, on: { change: (e) => { s.permission = e.target.value; } } },
            ...Object.entries(PERMISSION).map(([k, t]) => h('option', { value: k, selected: k === s.permission }, t)))),
          field('عدد المعتمدين', h('select', { 'aria-label': `عدد معتمدي الخطوة ${i + 1}`, on: { change: (e) => { s.approvers = Number(e.target.value); } } },
            ...[1, 2, 3].map((n) => h('option', { value: n, selected: n === s.approvers }, String(n))))),
          v.steps.length > 1 ? h('button.qd-link-btn', { type: 'button', 'aria-label': `حذف الخطوة ${i + 1}`, on: { click: () => { v.steps.splice(i, 1); paintSteps(); } } }, '✕') : null)),
        v.steps.length < 5 ? h('button.qd-link-btn', { type: 'button', on: { click: () => { v.steps.push({ permission: 'approvals.manage', approvers: 1 }); paintSteps(); } } }, '+ خطوة') : null]);
      }
      paintSteps();
      mount(panel, [h('h2', {}, 'سياسة موافقة'),
        field('العملية', h('select', { 'aria-label': 'العملية', on: { change: (e) => { v.operation = e.target.value; } } },
          ...Object.entries(OPERATION).map(([k, t]) => h('option', { value: k, selected: k === v.operation }, t)))),
        field('الفرع', h('select', { 'aria-label': 'الفرع', on: { change: (e) => { v.branch = e.target.value; } } }, h('option', { value: '' }, 'كل الفروع'),
          ...branchOptions('').filter((o) => o.value))),
        field('من مبلغ (اختياري)', h('input.qd-inv-num', { inputmode: 'decimal', dir: 'ltr', 'aria-label': 'من مبلغ', on: { input: (e) => { v.min_amount = e.target.value; } } })),
        stepsBox, h('p.qd-muted.qd-inv-sub', {}, 'تغيير السياسة يطلب رمز التحقق. سياسة العملية نفسها في الفرع نفسه تحل محل السابقة.'),
        err, h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => done(false) } }, 'إلغاء'), ok)]);
    });
  }

  show();
});
