// المحاسبة ← تحويل الخزائن وصرف العملة (R6-3 الجزء ب).
// التحويل يخرج من الخزينة المرسلة فوراً ويبقى «في الطريق» حتى يستلمه أمين الخزينة المستلمة بالعدّ،
// ويُلغيه المرسل أو يرفضه المستلم قبل الاستلام فيعود المبلغ. صرف العملة بين خزينتين بعملتين برمز التحقق.
// المرجع البنكي وتاريخ القيمة يُحفظان على الحركة تمهيداً لمطابقة المصرف في الجزء ج.
import { h, mount } from '../dom.js';
import { list } from '../api.js';
import { hasAny } from '../state.js';
import { registerPage } from '../router.js';
import { renderTable } from '../components/table.js';
import { openDialog } from '../components/dialog.js';
import { toast } from '../components/toast.js';
import { reasonDialog } from '../components/doc-lines.js';
import { money } from '../format.js';
import { amountText, amountNumber, countNumber, filterChips } from './accounting-common.js';
import { chip, amountIn, loadTreasuries, treasuryOptions, searchBar, query, runCommand, field, day } from './finance-common.js';

const STATUS = { sent: ['في الطريق', 'qd-chip-warn'], received: ['مُستلَم', 'qd-chip-success'], cancelled: ['ألغاه المرسل', 'qd-chip-danger'],
  rejected: ['رفضه المستلم', 'qd-chip-danger'], posted: ['مُرحَّل', 'qd-chip-success'] };

registerPage('treasury-moves', (container) => {
  const page = h('div.qd-page');
  const filters = { q: '', from: '', to: '' };
  let kind = '';
  let table = null;
  mount(container, page);

  function show() {
    const box = h('div');
    const reload = () => table.reload();
    mount(page, [
      h('div.qd-inv-head', {}, h('h1', {}, 'تحويل الخزائن وصرف العملة'),
        hasAny(['treasury.transfer']) ? h('button.qd-btn-secondary', { type: 'button', on: { click: () => moveDialog('transfer') } }, '+ تحويل بين خزينتين') : null,
        hasAny(['treasury.transfer']) ? h('button.qd-btn-secondary', { type: 'button', on: { click: () => moveDialog('exchange') } }, '+ صرف عملة') : null),
      searchBar(filters, reload, 'بحث برقم المستند أو الخزينة أو المرجع'),
      filterChips([['', 'الكل'], ['transfer', 'التحويلات'], ['exchange', 'صرف العملة']], kind, (k) => { kind = k; show(); }),
      box,
      h('p.qd-muted.qd-inv-note', {}, 'التحويل يبقى «في الطريق» حتى تستلمه الخزينة الأخرى بالعدّ. الفرق بين المرسل والمعدود يُقيَّد فرقَ عدّ.'),
    ]);
    table = renderTable(box, {
      columns: [
        { key: 'number', label: 'المستند', render: (m) => h('div', {}, h('div.qd-inv-name', {}, m.number ? h('span.qd-code', { dir: 'ltr' }, m.number) : '—'),
          h('div.qd-muted.qd-inv-sub', {}, m.kind === 'exchange' ? 'صرف عملة' : 'تحويل')) },
        { key: 'doc_date', label: 'التاريخ', render: (m) => day(m.doc_date) },
        { key: 'from', label: 'من', render: (m) => h('div', {}, m.from_name, h('div.qd-muted.qd-inv-sub', {}, amountIn(m.amount, m.from_currency))) },
        { key: 'to', label: 'إلى', render: (m) => h('div', {}, m.to_name, h('div.qd-muted.qd-inv-sub', {},
          m.received_amount !== null && m.received_amount !== undefined ? `عُدّ ${amountIn(m.received_amount, m.to_currency)}` : amountIn(m.amount_to, m.to_currency))) },
        { key: 'reference', label: 'المرجع', render: (m) => h('div', {}, m.reference || '', m.value_date ? h('div.qd-muted.qd-inv-sub', {}, `قيمة ${day(m.value_date)}`) : null) },
        { key: 'status', label: 'الحالة', render: (m) => h('div', {}, chip(STATUS, m.status), m.close_reason ? h('div.qd-muted.qd-inv-sub', {}, m.close_reason) : null) },
        { key: 'act', label: '', render: (m) => (m.status === 'sent' ? actions(m) : '') },
      ],
      fetchPage: (after) => list(query('/treasury-moves', filters, { kind }), { after }),
      emptyTitle: 'لا حركات هنا',
    });
  }

  function actions(m) {
    return h('div.qd-inv-actions', {},
      hasAny(['treasury.count']) ? h('button.qd-link-btn', { type: 'button', on: { click: () => receive(m) } }, 'استلام') : null,
      hasAny(['treasury.count']) ? h('button.qd-link-btn', { type: 'button', on: { click: () => close(m, 'reject') } }, 'رفض') : null,
      hasAny(['treasury.transfer']) ? h('button.qd-link-btn', { type: 'button', on: { click: () => close(m, 'cancel') } }, 'إلغاء') : null);
  }

  async function close(m, how) {
    const reason = await reasonDialog({
      title: how === 'cancel' ? `إلغاء التحويل ${m.number || ''}` : `رفض التحويل ${m.number || ''}`,
      message: `يعود ${amountIn(m.amount, m.from_currency)} إلى ${m.from_name} بقيد عكسي.`, confirmLabel: how === 'cancel' ? 'إلغاء التحويل' : 'رفض التحويل', danger: true });
    if (!reason) return;
    const r = await runCommand(how === 'cancel' ? 'treasury.cancel_transfer' : 'treasury.reject_transfer', { transfer: m.id, reason }, { intent: `${how}:${m.id}` });
    if (r) { toast(how === 'cancel' ? 'أُلغي التحويل وعاد المبلغ.' : 'رُفض التحويل وعاد المبلغ.', { kind: 'success' }); table.reload(); }
  }

  async function receive(m) {
    await openDialog((panel, done) => {
      const note = h('div');
      let counted = '';
      const ok = h('button.qd-btn-primary', { type: 'button', disabled: true, on: { click: async () => {
        ok.disabled = true;
        const r = await runCommand('treasury.receive_transfer', { transfer: m.id, counted: countNumber(counted) }, { msg: note, intent: `receive:${m.id}` });
        if (r) { toast('استُلم التحويل.', { kind: 'success' }); done(true); table.reload(); } else ok.disabled = false;
      } } }, 'استلام');
      mount(panel, [h('h2', {}, `استلام التحويل ${m.number || ''}`),
        h('p.qd-muted', {}, `أُرسل ${amountIn(m.amount, m.from_currency)} من ${m.from_name} إلى ${m.to_name}. اكتب المبلغ المعدود فعلاً.`),
        field('المعدود', h('input.qd-inv-num', { inputmode: 'decimal', dir: 'ltr', 'aria-label': 'المبلغ المعدود',
          on: { input: (e) => { counted = e.target.value; ok.disabled = countNumber(counted) === null; } } })),
        note, h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => done(false) } }, 'إغلاق'), ok)]);
    });
  }

  async function moveDialog(kindOf) {
    const treasuries = await loadTreasuries();
    const v = { from: '', to: '', amount: '', amount_to: '', reference: '', value_date: '' };
    const byId = new Map(treasuries.map((t) => [t.id, t]));
    const ex = kindOf === 'exchange';
    await openDialog((panel, done) => {
      const note = h('div');
      const rate = h('div.qd-muted.qd-inv-sub', { 'aria-live': 'polite' });
      const ok = h('button.qd-btn-primary', { type: 'button', disabled: true, on: { click: submit } }, ex ? 'صرف العملة' : 'إرسال التحويل');
      const toSel = h('select', { 'aria-label': 'إلى الخزينة', on: { change: (e) => { v.to = e.target.value; check(); } } });
      function fillTo() {
        const f = byId.get(v.from);
        const opts = treasuryOptions(treasuries, v.to, { exclude: v.from }).filter((o) => !o.value || !f || (ex ? byId.get(o.value).currency !== f.currency : byId.get(o.value).currency === f.currency));
        if (v.to && !opts.some((o) => o.value === v.to)) v.to = '';
        mount(toSel, opts);
      }
      function check() {
        const f = byId.get(v.from); const t = byId.get(v.to);
        const a = amountText(v.amount); const b = amountText(v.amount_to);
        mount(rate, ex && f && t && a && b ? `السعر الضمني: 1 ${t.currency} = ${money(Number(a) / Number(b))} ${f.currency}` : '');
        ok.disabled = !(f && t && a && (!ex || b));
      }
      async function submit() {
        ok.disabled = true;
        const extra = Object.fromEntries(Object.entries({ reference: v.reference.trim(), value_date: v.value_date }).filter(([, x]) => x));
        const payload = ex ? { from: v.from, to: v.to, amount_from: amountNumber(v.amount), amount_to: amountNumber(v.amount_to), ...extra }
          : { from: v.from, to: v.to, amount: amountNumber(v.amount), ...extra };
        const r = await runCommand(ex ? 'treasury.exchange' : 'treasury.transfer', payload, { msg: note, mfa: ex, intent: `${kindOf}:${v.from}:${v.to}` });
        if (r?.type === 'approval_request') { toast('أُرسل صرف العملة للموافقة.', { kind: 'success' }); done(true); table.reload(); return; }
        if (r) { toast(ex ? 'رُحّل صرف العملة.' : 'أُرسل التحويل. يبقى في الطريق حتى استلامه.', { kind: 'success' }); done(true); table.reload(); } else check();
      }
      fillTo();
      const input = (key, aria) => h('input.qd-inv-num', { inputmode: 'decimal', dir: 'ltr', 'aria-label': aria, on: { input: (e) => { v[key] = e.target.value; check(); } } });
      mount(panel, [h('h2', {}, ex ? 'صرف عملة بين خزينتين' : 'تحويل بين خزينتين'),
        h('p.qd-muted', {}, ex ? 'خزينتان بعملتين مختلفتين. يُطلب رمز التحقق، وقد يمر بالموافقة حسب سياسة الشركة.' : 'خزينتان بالعملة نفسها.'),
        field('من الخزينة', h('select', { 'aria-label': 'من الخزينة', on: { change: (e) => { v.from = e.target.value; fillTo(); check(); } } }, ...treasuryOptions(treasuries, ''))),
        field('إلى الخزينة', toSel),
        field(ex ? 'المبلغ المصروف' : 'المبلغ', input('amount', ex ? 'المبلغ المصروف' : 'المبلغ')),
        ex ? field('المبلغ المستلم', input('amount_to', 'المبلغ المستلم')) : null, rate,
        field('المرجع البنكي', h('input', { maxlength: 80, 'aria-label': 'المرجع البنكي', on: { input: (e) => { v.reference = e.target.value; } } })),
        field('تاريخ القيمة', h('input', { type: 'date', 'aria-label': 'تاريخ القيمة', on: { input: (e) => { v.value_date = e.target.value; } } })),
        note, h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => done(false) } }, 'إلغاء'), ok)]);
    });
  }

  show();
});
