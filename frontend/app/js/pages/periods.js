// المحاسبة ← الفترات والإقفال (R6-3 الجزء أ، حسب النموذج المعتمد).
// السنوات المالية وفتراتها الشهرية بحالاتها (مفتوحة، مقفلة مبدئياً، مقفلة)، وقائمة فحص الإقفال لكل فترة،
// والإقفال المبدئي ثم النهائي، وإعادة الفتح بسبب، وإقفال السنة (بالرمز)، وأقفال الفروع حتى تاريخ.
import { h, mount } from '../dom.js';
import { list, command } from '../api.js';
import { hasAny } from '../state.js';
import { registerPage } from '../router.js';
import { confirmDialog, openDialog } from '../components/dialog.js';
import { toast } from '../components/toast.js';
import { errorBox, unknownOutcomeNotice } from '../components/form.js';
import { reasonDialog } from '../components/doc-lines.js';
import { withSecondFactor } from '../components/second-factor.js';
import { accountingError } from '../labels.js';
import { base, day, today, loadAll, branchName, branchOptions } from './accounting-common.js';

const PERIOD = { open: ['مفتوحة', 'qd-chip-success'], soft_closed: ['مقفلة مبدئياً', 'qd-chip-warn'], closed: ['مقفلة', 'qd-chip-danger'] };
const YEAR = { open: ['مفتوحة', 'qd-chip-success'], closed: ['مقفلة', 'qd-chip-danger'] };
const chip = (map, s) => h(`span.qd-chip.${map[s]?.[1] || ''}`, {}, map[s]?.[0] || s);
const MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const monthName = (d) => { const x = day(d); return `${MONTHS[Number(x.slice(5, 7)) - 1]} ${x.slice(0, 4)}`; };
const CHECK = {
  unbalanced_entry: 'قيود غير متوازنة', trial_balance: 'ميزان المراجعة متوازن', inventory: 'المخزون يطابق حسابه', treasury: 'الخزائن تطابق حساباتها',
  party: 'أرصدة الأطراف تطابق حساباتها', document_entry: 'كل مستند له قيده', pending_approval: 'لا طلبات موافقة معلقة', open_shift: 'لا ورديات مفتوحة',
  treasury_transit: 'لا تحويلات خزائن معلقة', revaluation: 'إعادة تقييم العملات منفذة', stock_in_transit: 'لا بضاعة في الطريق',
};

registerPage('periods', (container) => {
  const canClose = hasAny(['periods.close']);
  const canReopen = hasAny(['periods.reopen']);
  const page = h('div.qd-page');
  const msg = h('div');
  let selected = null; // الفترة المعروضة قائمة فحصها
  mount(container, page);

  async function run(type, payload, { mfa = false, ok } = {}) {
    mount(msg, []);
    const go = () => command(`${base()}/commands/${type}`, payload, { intent: `${type}:${Object.values(payload)[0]}:${Date.now()}` });
    const r = mfa ? await withSecondFactor(go) : await go();
    if (r.ok) { if (ok) toast(ok, { kind: 'success' }); await load(); return r.result?.result || r.result; }
    if (r.cancelled) return null;
    if (r.unknown) mount(msg, unknownOutcomeNotice(r.retry, { onSuccess: () => load(), onError: (e) => mount(msg, errorBox(accountingError(e) || e.message)) }));
    else mount(msg, errorBox(accountingError(r.error) || r.error.message));
    return null;
  }

  async function load() {
    mount(page, [h('div.qd-inv-head', {}, h('h1', {}, 'الفترات والإقفال')), h('div.qd-loading', {}, 'تحميل...')]);
    let years; let locks;
    try {
      [years, locks] = await Promise.all([loadAll(`${base()}/fiscal-years`), loadAll(`${base()}/branch-locks`).catch(() => [])]);
    } catch (err) {
      mount(page, [h('h1', {}, 'الفترات والإقفال'), errorBox(accountingError(err) || err.message)]);
      return;
    }
    years.sort((a, b) => day(b.start_date).localeCompare(day(a.start_date)));
    const yearBlocks = years.map((y) => {
      const periods = (y.periods || []).slice().sort((a, b) => a.no - b.no);
      const allClosed = periods.length && periods.every((p) => p.status === 'closed');
      return h('section.qd-card.qd-acc-block', {},
        h('div.qd-acc-blockhead', {},
          h('div', {}, h('b', {}, `السنة المالية ${day(y.start_date)} ← ${day(y.end_date)}`), ' ', chip(YEAR, y.status)),
          canClose && y.status === 'open' ? h('button.qd-btn-secondary', { type: 'button', title: allClosed ? '' : 'تُقفل السنة بعد إقفال فتراتها كلها',
            on: { click: () => closeYear(y) } }, 'إقفال السنة') : null),
        h('div.qd-table-wrap', {}, h('table.qd-table.qd-per-table', {},
          h('thead', {}, h('tr', {}, ...['الفترة', 'من', 'إلى', 'الحالة', ''].map((t) => h('th', {}, t)))),
          h('tbody', {}, ...periods.map((p) => h(`tr${selected === p.id ? '.qd-per-on' : ''}`, {},
            h('td', {}, monthName(p.start_date)), h('td', {}, day(p.start_date)), h('td', {}, day(p.end_date)), h('td', {}, chip(PERIOD, p.status)),
            h('td.qd-per-actions', {}, ...periodActions(p))))))));
    });
    mount(page, [
      h('div.qd-inv-head', {}, h('h1', {}, 'الفترات والإقفال'),
        canClose ? h('button.qd-btn-secondary', { type: 'button', on: { click: () => run('periods.open_year', {}, { ok: 'فُتحت السنة المالية التالية.' }) } }, '+ فتح السنة التالية') : null),
      msg,
      h('p.qd-muted.qd-inv-note', {}, 'الإقفال المبدئي يمنع القيود التلقائية الجديدة ويُبقي القيد اليدوي للتسويات، والإقفال النهائي يمنع كل قيد. إقفال السنة يرحّل نتيجتها إلى الأرباح المحتجزة ويطلب رمز التحقق.'),
      selected ? h('div', { id: 'qd-checklist' }) : null,
      ...(yearBlocks.length ? yearBlocks : [h('p.qd-muted', {}, 'لا سنوات مالية بعد. تُفتح السنة الأولى تلقائياً مع أول ترحيل.')]),
      locksBlock(locks),
    ]);
    if (selected) showChecklist(selected);
  }

  function periodActions(p) {
    const b = (label, click, cls = 'qd-link-btn') => h(`button.${cls}`, { type: 'button', on: { click } }, label);
    const out = [b('قائمة الفحص', () => { selected = p.id; load(); })];
    if (canClose && p.status === 'open') out.push(b('إقفال مبدئي', async () => {
      if (await confirmDialog({ title: `إقفال ${monthName(p.start_date)} مبدئياً`, message: 'تتوقف القيود التلقائية في هذه الفترة، ويبقى القيد اليدوي متاحاً للتسويات حتى الإقفال النهائي.', confirmLabel: 'إقفال مبدئي' })) {
        run('periods.soft_close', { period: p.id }, { ok: 'أُقفلت الفترة مبدئياً.' });
      }
    }));
    if (canClose && p.status === 'soft_closed') out.push(b('إقفال نهائي', async () => {
      if (await confirmDialog({ title: `إقفال ${monthName(p.start_date)} نهائياً`, message: 'تُفحص الفترة أولاً، ولا تُقفل إن بقي بند يمنع الإقفال في قائمة الفحص. بعد الإقفال لا يُقبل أي قيد بتاريخها.', confirmLabel: 'إقفال نهائي' })) {
        run('periods.close', { period: p.id }, { ok: 'أُقفلت الفترة.' });
      }
    }));
    if (canReopen && p.status === 'closed') out.push(b('إعادة فتح', async () => {
      const reason = await reasonDialog({ title: `إعادة فتح ${monthName(p.start_date)}`, message: 'تُحذف لقطة أرصدة الفترة وتعود مفتوحة. قد تحتاج موافقة بحسب سياسة الشركة.', confirmLabel: 'إعادة فتح', danger: true });
      if (reason) run('periods.reopen', { period: p.id, reason }, { ok: 'أُعيد فتح الفترة، أو أُرسل الطلب للموافقة.' });
    }));
    return out;
  }

  async function showChecklist(periodId) {
    const box = page.querySelector('#qd-checklist');
    if (!box) return;
    mount(box, h('section.qd-card.qd-acc-block', {}, h('div.qd-loading', {}, 'تحميل قائمة الفحص...')));
    let items = [];
    try { items = await loadAll(`${base()}/periods/${periodId}/checklist`); } catch (err) { mount(box, errorBox(accountingError(err) || err.message)); return; }
    const runAt = items[0]?.run_at;
    const blocked = items.filter((x) => x.status !== 'ok').length;
    mount(box, h('section.qd-card.qd-acc-block.qd-per-check', {},
      h('div.qd-acc-blockhead', {},
        h('div', {}, h('b', {}, 'قائمة فحص الإقفال'), runAt ? h('span.qd-muted', {}, ` · آخر فحص ${day(runAt)} ${String(runAt).slice(11, 16)}`) : h('span.qd-muted', {}, ' · لم تُفحص بعد')),
        h('div', {},
          canClose ? h('button.qd-btn-primary', { type: 'button', on: { click: async () => { await run('periods.check', { period: periodId }, { ok: 'اكتمل الفحص.' }); } } }, 'افحص الآن') : null,
          h('button.qd-link-btn', { type: 'button', on: { click: () => { selected = null; load(); } } }, 'إغلاق'))),
      items.length ? h('ul.qd-per-items', {}, ...items.map((x) => h(`li.${x.status === 'ok' ? 'qd-per-ok' : 'qd-per-bad'}`, {},
        h('span', { 'aria-hidden': 'true' }, x.status === 'ok' ? '✓' : '✕'), ' ', CHECK[x.item] || x.item,
        x.status !== 'ok' && x.detail && typeof x.detail === 'object' && x.detail.count != null ? h('span.qd-muted', {}, ` (${x.detail.count})`) : null)))
        : h('p.qd-muted', {}, 'اضغط «افحص الآن» لتشغيل الفحص على هذه الفترة.'),
      items.length ? (blocked ? h('div.qd-inv-warn', {}, `${blocked === 1 ? 'بند واحد يمنع' : `${blocked} بنود تمنع`} الإقفال النهائي.`) : h('div.qd-inv-ok', {}, 'لا شيء يمنع الإقفال النهائي.')) : null));
  }

  async function closeYear(y) {
    const ok = await confirmDialog({ title: `إقفال السنة ${day(y.start_date).slice(0, 4)}`,
      message: 'يُرحَّل صافي الإيرادات والمصروفات إلى الأرباح المحتجزة بقيد إقفال، ولا يُقبل بعدها أي قيد في السنة. يلزم أن تكون فتراتها كلها مقفلة، وسيُطلب رمز التحقق.',
      confirmLabel: 'إقفال السنة', danger: true });
    if (ok) run('periods.close_year', { year: y.id }, { mfa: true, ok: 'أُقفلت السنة المالية.' });
  }

  function locksBlock(locks) {
    const rows = locks.map((l) => h('tr', {}, h('td', {}, branchName(l.branch_id)), h('td', {}, day(l.locked_through))));
    return h('section.qd-card.qd-acc-block', {},
      h('div.qd-acc-blockhead', {}, h('div', {}, h('b', {}, 'أقفال الفروع'), h('span.qd-muted', {}, ' · يمنع أي قيد للفرع بتاريخ حتى اليوم المحدد')),
        canClose ? h('button.qd-btn-secondary', { type: 'button', on: { click: lockBranch } }, '+ قفل فرع') : null),
      rows.length ? h('div.qd-table-wrap', {}, h('table.qd-table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'الفرع'), h('th', {}, 'مقفل حتى'))), h('tbody', {}, ...rows)))
        : h('p.qd-muted', {}, 'لا أقفال على الفروع.'));
  }

  async function lockBranch() {
    const values = await openDialog((panel, close) => {
      const br = h('select', { 'aria-label': 'الفرع' }, ...branchOptions());
      const through = h('input', { type: 'date', value: today(), 'aria-label': 'حتى تاريخ' });
      const save = h('button.qd-btn-primary', { type: 'submit' }, 'قفل');
      mount(panel, [h('h2', {}, 'قفل فرع حتى تاريخ'), h('p.qd-muted', {}, 'لا يُقبل قيد لهذا الفرع بتاريخ يسبق اليوم المحدد أو يساويه. القفل يتقدم ولا يتراجع.'),
        h('form', { on: { submit: (e) => { e.preventDefault(); close({ branch: br.value, through: through.value }); } } },
          h('label', {}, 'الفرع', br), h('label', {}, 'حتى تاريخ', through),
          h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(null) } }, 'إلغاء'), save))]);
      through.addEventListener('input', () => { save.disabled = !through.value; });
    });
    if (values?.branch && values.through) run('periods.lock_branch', values, { ok: 'قُفل الفرع.' });
  }

  load();
});
