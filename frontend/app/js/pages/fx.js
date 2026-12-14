// المحاسبة ← العملات وأسعارها (R6-3 الجزء ب): أسعار الصرف بحالتها، وإدخال سعر، واعتماده أو رفضه برمز التحقق،
// وسياسة السعر لكل عملة (أقصى عمر وأقصى انحراف). المستندات تأخذ أقرب سعر معتمد في تاريخها أو قبله.
import { h, mount } from '../dom.js';
import { list } from '../api.js';
import { hasAny } from '../state.js';
import { registerPage } from '../router.js';
import { renderTable } from '../components/table.js';
import { openDialog } from '../components/dialog.js';
import { toast } from '../components/toast.js';
import { reasonDialog } from '../components/doc-lines.js';
import { filterChips } from './accounting-common.js';
import { chip, runCommand, field, base } from './finance-common.js';

const STATUS = { pending: ['بانتظار الاعتماد', 'qd-chip-warn'], approved: ['معتمد', 'qd-chip-success'], rejected: ['مرفوض', 'qd-chip-danger'] };
const TYPE = { official: 'رسمي', market: 'سوق' };
const dt = (v) => (v ? new Date(v).toLocaleString('ar-LY', { dateStyle: 'medium', timeStyle: 'short' }) : '—');

registerPage('fx', (container) => {
  const page = h('div.qd-page');
  let status = '';
  let table = null;
  mount(container, page);

  function show() {
    const box = h('div');
    mount(page, [
      h('div.qd-inv-head', {}, h('h1', {}, 'العملات وأسعارها'),
        hasAny(['fx.enter']) ? h('button.qd-btn-secondary', { type: 'button', on: { click: enter } }, '+ سعر صرف') : null,
        hasAny(['accounting.rules.manage']) ? h('button.qd-btn-secondary', { type: 'button', on: { click: policy } }, 'سياسة عملة') : null),
      filterChips([['', 'الكل'], ['pending', 'بانتظار الاعتماد'], ['approved', 'المعتمدة'], ['rejected', 'المرفوضة']], status, (k) => { status = k; show(); }),
      box,
      h('p.qd-muted.qd-inv-note', {}, 'السند أو المستند بعملة أجنبية يأخذ أقرب سعر معتمد سارٍ في تاريخه أو قبله، لا آخر سعر اليوم.'),
    ]);
    table = renderTable(box, {
      columns: [
        { key: 'currency', label: 'العملة', render: (r) => h('div', {}, h('b', { dir: 'ltr' }, r.currency), h('div.qd-muted.qd-inv-sub', {}, TYPE[r.rate_type] || r.rate_type)) },
        { key: 'rate', label: 'السعر بالدينار', render: (r) => h('span', { dir: 'ltr' }, String(Number(r.rate))) },
        { key: 'effective_at', label: 'سارٍ من', render: (r) => dt(r.effective_at) },
        { key: 'status', label: 'الحالة', render: (r) => h('div', {}, chip(STATUS, r.status),
          r.second_required && r.status === 'pending' ? h('div.qd-muted.qd-inv-sub', {}, 'يحتاج معتمداً ثانياً') : null,
          r.reason ? h('div.qd-muted.qd-inv-sub', {}, r.reason) : null) },
        { key: 'act', label: '', render: (r) => (r.status === 'pending' && hasAny(['fx.approve'])
          ? h('div.qd-inv-actions', {}, h('button.qd-link-btn', { type: 'button', on: { click: () => decide(r, 'approve') } }, 'اعتماد'),
            h('button.qd-link-btn', { type: 'button', on: { click: () => decide(r, 'reject') } }, 'رفض')) : '') },
      ],
      fetchPage: (after) => list(`${base()}/fx-rates${status ? `?status=${status}` : ''}`, { after }),
      emptyTitle: 'لا أسعار هنا',
    });
  }

  async function decide(r, decision) {
    const reason = await reasonDialog({ title: decision === 'approve' ? `اعتماد سعر ${r.currency}` : `رفض سعر ${r.currency}`,
      message: `السعر ${Number(r.rate)} دينار. يُطلب رمز التحقق.`, optional: decision === 'approve',
      confirmLabel: decision === 'approve' ? 'اعتماد' : 'رفض', danger: decision === 'reject' });
    if (reason === null || reason === undefined || reason === false) return;
    const res = await runCommand('fx.approve', { rate: r.id, decision, ...(reason ? { reason } : {}) }, { mfa: true, intent: `fx:${r.id}:${decision}` });
    if (res) { toast(decision === 'approve' ? 'اعتُمد السعر.' : 'رُفض السعر.', { kind: 'success' }); table.reload(); }
  }

  async function enter() {
    const now = new Date();
    const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    const v = { currency: '', rate_type: 'official', rate: '', effective_at: local };
    await openDialog((panel, done) => {
      const note = h('div');
      const ok = h('button.qd-btn-primary', { type: 'button', disabled: true, on: { click: async () => {
        ok.disabled = true;
        const r = await runCommand('fx.enter', { currency: v.currency, rate_type: v.rate_type, rate: v.rate.trim(), effective_at: new Date(v.effective_at).toISOString() },
          { msg: note, intent: `fx.enter:${v.currency}:${v.effective_at}` });
        if (r) { toast('أُدخل السعر، وينتظر الاعتماد.', { kind: 'success' }); done(true); table.reload(); } else check();
      } } }, 'إدخال');
      const check = () => { ok.disabled = !(/^[A-Z]{3}$/.test(v.currency) && /^[0-9]{1,10}(\.[0-9]{1,10})?$/.test(v.rate.trim()) && v.effective_at); };
      mount(panel, [h('h2', {}, 'سعر صرف جديد'),
        field('العملة', h('input', { maxlength: 3, dir: 'ltr', 'aria-label': 'العملة', on: { input: (e) => { e.target.value = e.target.value.toUpperCase(); v.currency = e.target.value; check(); } } })),
        field('نوع السعر', h('select', { 'aria-label': 'نوع السعر', on: { change: (e) => { v.rate_type = e.target.value; } } },
          ...Object.entries(TYPE).map(([k, t]) => h('option', { value: k }, t)))),
        field('السعر (دينار لكل وحدة)', h('input', { inputmode: 'decimal', dir: 'ltr', 'aria-label': 'السعر', on: { input: (e) => { v.rate = e.target.value; check(); } } })),
        field('سارٍ من', h('input', { type: 'datetime-local', value: v.effective_at, 'aria-label': 'سارٍ من', on: { input: (e) => { v.effective_at = e.target.value; check(); } } })),
        note, h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => done(false) } }, 'إلغاء'), ok)]);
    });
  }

  async function policy() {
    const v = { currency: '', rate_type: 'official', max_age_hours: '', max_deviation_pct: '' };
    await openDialog((panel, done) => {
      const note = h('div');
      const ok = h('button.qd-btn-primary', { type: 'button', disabled: true, on: { click: async () => {
        ok.disabled = true;
        const payload = { currency: v.currency, rate_type: v.rate_type, max_deviation_pct: Number(v.max_deviation_pct), ...(v.max_age_hours ? { max_age_hours: Number(v.max_age_hours) } : {}) };
        const r = await runCommand('fx.set_policy', payload, { msg: note, intent: `fx.policy:${v.currency}` });
        if (r) { toast('حُفظت سياسة العملة.', { kind: 'success' }); done(true); } else check();
      } } }, 'حفظ');
      const check = () => { ok.disabled = !(/^[A-Z]{3}$/.test(v.currency) && v.max_deviation_pct !== '' && Number(v.max_deviation_pct) >= 0); };
      const num = (key, aria) => h('input', { inputmode: 'decimal', dir: 'ltr', 'aria-label': aria, on: { input: (e) => { v[key] = e.target.value.trim(); check(); } } });
      mount(panel, [h('h2', {}, 'سياسة عملة'),
        field('العملة', h('input', { maxlength: 3, dir: 'ltr', 'aria-label': 'العملة', on: { input: (e) => { e.target.value = e.target.value.toUpperCase(); v.currency = e.target.value; check(); } } })),
        field('نوع السعر المعتمد', h('select', { 'aria-label': 'نوع السعر', on: { change: (e) => { v.rate_type = e.target.value; } } },
          ...Object.entries(TYPE).map(([k, t]) => h('option', { value: k }, t)))),
        field('أقصى عمر للسعر بالساعات (اختياري)', num('max_age_hours', 'أقصى عمر بالساعات')),
        field('أقصى انحراف بالنسبة المئوية', num('max_deviation_pct', 'أقصى انحراف')),
        h('p.qd-muted.qd-inv-sub', {}, 'السعر الذي ينحرف أكثر من الحد عن السابق يحتاج معتمداً ثانياً.'),
        note, h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => done(false) } }, 'إلغاء'), ok)]);
    });
  }

  show();
});
