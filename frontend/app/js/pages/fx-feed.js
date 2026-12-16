// المحاسبة ← سعر الموازي (Dinarix) — R6-4 الجزء ج (C1–C6):
// آخر جلب يومي من الخادم بحالته، وأسعار آخر لقطة ناجحة (العملات النقدية، والمعادن للعرض فقط)، والمقترح المعلّق لكل عملة
// يُعتمد أو يُرفض بالأمر الموجود fx.approve برمز التحقق. لا اعتماد تلقائي ولا قيد. الإعداد (تفعيل/عملات) لمن يملك fx.feed_settings.
// المفتاح DINARIX_API_KEY في بيئة الخادم وحدها: لا يظهر هنا ولا يُرسل من المتصفح.
import { h, mount } from '../dom.js';
import { list } from '../api.js';
import { hasAny } from '../state.js';
import { registerPage } from '../router.js';
import { toast } from '../components/toast.js';
import { reasonDialog } from '../components/doc-lines.js';
import { chip, runCommand, base } from './finance-common.js';

const ATTEMPT = {
  ok: ['تم الجلب', 'qd-chip-success'], unchanged: ['لا جديد اليوم', 'qd-chip-success'], failed: ['تعذّر الجلب', 'qd-chip-danger'],
  no_key: ['مفتاح المصدر غير مضبوط على الخادم', 'qd-chip-warn'], not_configured: ['المصدر لم يُربط بعد', 'qd-chip-warn'],
};
const dt = (v) => (v ? new Date(v).toLocaleString('ar-LY', { timeZone: 'Africa/Tripoli', dateStyle: 'medium', timeStyle: 'short' }) : '—');
const n = (v) => (v === null || v === undefined ? '—' : String(Number(v)));

registerPage('fx-feed', (container) => {
  const page = h('div.qd-page.qd-fxf');
  mount(container, page);
  const canSet = hasAny(['fx.feed_settings']);
  const canApprove = hasAny(['fx.approve']);
  let data = null;
  let busy = false;

  async function load() {
    mount(page, [h('h1', {}, 'سعر الموازي (Dinarix)'), h('p.qd-muted', {}, 'جارٍ التحميل…')]);
    try {
      const r = await list(`${base()}/fx-feed`);
      data = r && r.settings ? r : { settings: { enabled: true }, quotes: [] };
    } catch (e) {
      mount(page, [h('h1', {}, 'سعر الموازي (Dinarix)'), h('p.qd-muted', {}, 'تعذّر التحميل. أعد المحاولة.')]);
      return;
    }
    paint();
  }

  function paint() {
    const s = data.settings || { enabled: true };
    const la = data.last_attempt;
    const snap = data.snapshot;
    const quotes = data.quotes || [];
    const cur = quotes.filter((q) => q.kind === 'currency' && !q.base);
    const metals = quotes.filter((q) => q.kind === 'metal');
    mount(page, [
      h('div.qd-inv-head', {}, h('h1', {}, 'سعر الموازي (Dinarix)')),
      h('div.qd-fxf-facts.facts', {},
        h('div.fact', {}, h('span.qd-muted', {}, 'آخر محاولة'), la ? chip(ATTEMPT, la.status) : h('b', {}, 'لم يُجلب بعد'), la ? h('div.qd-muted.qd-inv-sub', {}, dt(la.fetched_at)) : null),
        h('div.fact', {}, h('span.qd-muted', {}, 'تاريخ الأسعار'), h('b', {}, snap ? String(snap.as_of) : '—'),
          snap?.stale ? h('div.qd-inv-sub.qd-fxf-stale', {}, 'قديم: لم يصل سعر اليوم بعد') : null),
        h('div.fact', {}, h('span.qd-muted', {}, 'المقترحات'), h('b', {}, s.enabled ? 'مفعّلة' : 'موقوفة'))),
      h('p.qd-muted.qd-inv-note', {}, 'يُجلب السعر مرة يومياً من الخادم بعد السادسة صباحاً بتوقيت طرابلس، ويُقترح سعر البيع معلّقاً لكل عملة لها سياسة صرف. لا يُعتمد شيء تلقائياً ولا يدخل أي قيد.'),
      canSet ? settingsCard(s, quotes) : null,
      h('h2', {}, 'العملات'),
      cur.length ? quotesTable(cur) : h('p.qd-muted', {}, snap ? 'لا عملات في آخر لقطة.' : 'لا توجد لقطة ناجحة بعد.'),
      metals.length ? h('h2', {}, 'المعادن (للعرض فقط)') : null,
      metals.length ? h('table.qd-table.stack', {}, h('thead', {}, h('tr', {}, h('th', {}, 'الرمز'), h('th', {}, 'الشراء'), h('th', {}, 'البيع'))),
        h('tbody', {}, ...metals.map((q) => h('tr', {}, h('td.line', { 'data-l': 'الرمز', dir: 'ltr' }, q.code), h('td.line', { 'data-l': 'الشراء', dir: 'ltr' }, n(q.buy)), h('td.line', { 'data-l': 'البيع', dir: 'ltr' }, n(q.sell)))))) : null,
      metals.length ? h('p.qd-muted.qd-inv-sub', {}, 'المعادن لا تدخل أسعار الصرف ولا تُقترح.') : null,
    ]);
  }

  function quotesTable(rows) {
    return h('table.qd-table.stack.qd-fxf-table', {},
      h('thead', {}, h('tr', {}, ...['العملة', 'سعر البيع', 'الموازي المعتمد', 'المقترح المعلّق', ''].map((t) => h('th', {}, t)))),
      h('tbody', {}, ...rows.map((q) => h('tr', { 'data-code': q.code },
        h('td.line', { 'data-l': 'العملة' }, h('b', { dir: 'ltr' }, q.code), !q.has_policy ? h('div.qd-muted.qd-inv-sub', {}, 'أضف سياسة صرف أولاً') : null),
        h('td.line', { 'data-l': 'سعر البيع', dir: 'ltr' }, n(q.sell)),
        h('td.line', { 'data-l': 'الموازي المعتمد' }, q.approved ? h('span', {}, h('b', { dir: 'ltr' }, n(q.approved.rate)), h('div.qd-muted.qd-inv-sub', {}, dt(q.approved.effective_at))) : '—'),
        h('td.line', { 'data-l': 'المقترح المعلّق' }, q.pending ? h('span', {}, h('b', { dir: 'ltr' }, n(q.pending.rate)), h('div.qd-muted.qd-inv-sub', {}, `مقترح Dinarix · ${dt(q.pending.effective_at)}`),
          q.pending.second_required ? h('div.qd-muted.qd-inv-sub', {}, q.pending.first_approved ? 'ينتظر المعتمد الثاني' : 'يحتاج معتمدين لتجاوزه حد الانحراف') : null) : '—'),
        h('td.line', { 'data-l': '' }, q.pending && canApprove ? h('div.qd-inv-actions', {},
          h('button.qd-link-btn', { type: 'button', disabled: busy, on: { click: () => decide(q, 'approve') } }, 'اعتماد'),
          h('button.qd-link-btn', { type: 'button', disabled: busy, on: { click: () => decide(q, 'reject') } }, 'رفض')) : '')))));
  }

  function settingsCard(s, quotes) {
    const choices = quotes.filter((q) => q.kind === 'currency' && !q.base);
    const picked = new Set(s.currencies ?? choices.filter((q) => q.has_policy).map((q) => q.code));
    let enabled = s.enabled !== false;
    let all = s.currencies === null || s.currencies === undefined;
    const save = h('button.qd-btn-primary', { type: 'button', on: { click: async () => {
      busy = true; save.disabled = true;
      const res = await runCommand('fx.feed_settings', { enabled, currencies: all ? null : [...picked].sort(), ...(s.version ? { version: s.version } : {}) },
        { intent: `fx.feed_settings:${s.version || 0}` });
      busy = false; save.disabled = false;
      if (res) { toast('حُفظ إعداد سعر الموازي.', { kind: 'success' }); load(); }
    } } }, 'حفظ الإعداد');
    const boxes = h('div.qd-fxf-cur', {}, ...choices.map((q) => h('label.qd-inv-radio', {},
      h('input', { type: 'checkbox', disabled: !q.has_policy || all, checked: q.has_policy && (all || picked.has(q.code)), 'aria-label': `اقتراح ${q.code}`,
        on: { change: (e) => { if (e.target.checked) picked.add(q.code); else picked.delete(q.code); } } }),
      h('span', { dir: 'ltr' }, q.code), !q.has_policy ? h('span.qd-muted.qd-inv-sub', {}, ' أضف سياسة صرف أولاً') : null)));
    return h('fieldset.qd-inv-fs.qd-fxf-settings', {}, h('legend', {}, 'الإعداد'),
      h('label.qd-inv-radio', {}, h('input', { type: 'checkbox', checked: enabled, 'aria-label': 'تفعيل المقترحات', on: { change: (e) => { enabled = e.target.checked; } } }), 'اقتراح سعر الموازي يومياً (معلّقاً بانتظار الاعتماد)'),
      h('label.qd-inv-radio', {}, h('input', { type: 'checkbox', checked: all, 'aria-label': 'كل العملات', on: { change: (e) => { all = e.target.checked; for (const i of boxes.querySelectorAll('input')) i.disabled = all || i.closest('label').querySelector('.qd-inv-sub') !== null; } } }), 'كل عملة لها سياسة صرف'),
      choices.length ? boxes : h('p.qd-muted.qd-inv-sub', {}, 'تظهر العملات بعد أول جلب ناجح.'),
      h('div.qd-modal-actions', {}, save));
  }

  async function decide(q, decision) {
    const p = q.pending;
    const reason = await reasonDialog({ title: decision === 'approve' ? `اعتماد مقترح ${q.code}` : `رفض مقترح ${q.code}`,
      message: `المقترح ${n(p.rate)} دينار (${dt(p.effective_at)}). يُطلب رمز التحقق.`, optional: decision === 'approve',
      confirmLabel: decision === 'approve' ? 'اعتماد' : 'رفض', danger: decision === 'reject' });
    if (reason === null || reason === undefined || reason === false) return;
    busy = true;
    const res = await runCommand('fx.approve', { rate: p.id, decision, ...(reason ? { reason } : {}) }, { mfa: true, intent: `fx:${p.id}:${decision}` });
    busy = false;
    if (res) { toast(decision === 'approve' ? 'اعتُمد سعر الموازي.' : 'رُفض المقترح.', { kind: 'success' }); load(); }
  }

  load();
});
