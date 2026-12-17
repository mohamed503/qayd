// نقطة البيع ← الوردية والدرج (R6-5، P20 وP22): شاشة المشرف داخل التطبيق.
// طلبات الموافقة اللحظية (إصدار رمز من 6 أرقام يمليه المشرف للكاشير)، والورديات: اعتماد فرق الإغلاق فوق حد الكاشير،
// ومراجعة فرق الافتتاح، وتفاصيل الوردية وتقرير Z بطراز الطباعة الموحد. الكاشير يعمل على شاشته بملء الشاشة.
import { h, mount } from '../dom.js';
import { list, get } from '../api.js';
import { hasAny } from '../state.js';
import { registerPage } from '../router.js';
import { icon } from '../icons.js';
import { money, dateTime } from '../format.js';
import { toast } from '../components/toast.js';
import { openDialog, confirmDialog } from '../components/dialog.js';
import { run, cbase, posError, ACTION } from './pos-common.js';
import { printZ } from './pos.js';

const STATUS = { open: ['مفتوحة', 'qd-chip-success'], pending: ['بانتظار اعتماد الفرق', 'qd-chip-warn'], closed: ['مغلقة', ''] };
const FILTERS = [['', 'الكل'], ['open', 'مفتوحة'], ['pending', 'بانتظار الاعتماد'], ['review', 'فرق افتتاح للمراجعة'], ['closed', 'مغلقة']];

registerPage('pos-shift', (container) => {
  const canApprove = hasAny(['pos.approve']);
  const canClose = hasAny(['pos.shift.close_any']);
  const s = { reqs: [], shifts: [], filter: canClose ? 'pending' : '', err: '' };
  const reqBox = h('section.qd-card.qp-card-pad', { 'aria-label': 'طلبات الموافقة' });
  const shBox = h('section.qd-card.qp-card-pad', { 'aria-label': 'الورديات' });
  mount(container, h('div.qd-page.qp-admin', {}, h('div.qd-coa-head', {}, h('h1', {}, 'الوردية والدرج'),
    h('p.qd-muted', {}, 'البيع والعدّ على شاشة الكاشير بملء الشاشة. هنا يعتمد المشرف الفروق ويصدر رموز الموافقة.')), canApprove ? reqBox : null, shBox));

  async function loadReqs() {
    if (!canApprove) return;
    try { s.reqs = (await get(`${cbase()}/pos-approval-requests`)).body.items || []; s.err = ''; } catch (e) { s.reqs = []; s.err = posError(e); }
    paintReqs();
  }
  function paintReqs() {
    mount(reqBox, [h('div.qp-dhead', {}, h('h2', {}, 'طلبات الموافقة اللحظية'), h('button.qd-btn-secondary', { type: 'button', on: { click: () => loadReqs() } }, 'تحديث')),
      h('p.qd-muted', {}, 'طلبات آخر 10 دقائق على نقاط البيع في نطاقك. الرمز لمرة واحدة، صالح دقيقتين، ومربوط بالطلب نفسه.'),
      s.reqs.length ? h('div.qp-reqs', {}, ...s.reqs.map((r) => h('div.qp-req', { 'data-request': r.id },
        h('div', {}, h('b', {}, ACTION[r.action] || r.action), r.value !== null && r.value !== undefined ? h('span', {}, ` · ${['line_discount', 'invoice_discount'].includes(r.action) ? `${Number(r.value)}%` : money(r.value)}`) : null,
          h('div.qd-muted', {}, `${r.requested_by} · ${r.register} · ${dateTime(r.requested_at)}`)),
        h('button.qd-btn-primary', { type: 'button', on: { click: () => issue(r) } }, 'أصدر رمزاً'))))
        : s.err ? h('p.qd-form-error', { role: 'alert' }, s.err) : h('p.qp-empty', {}, 'لا طلبات الآن.')]);
  }
  async function issue(r) {
    const out = await run('pos.issue_approval', { request: r.id });
    if (!out?.code) return;
    const until = Date.now() + 120000;
    // يتوقف العدّاد دائماً عند الإغلاق، ولو أُغلق الحوار بـEsc أو بالنقر خارجه
    let t;
    try {
      await openDialog((panel, close) => {
        const left = h('span');
        const tick = () => { const sec = Math.max(0, Math.ceil((until - Date.now()) / 1000)); left.textContent = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`; if (!sec) { clearInterval(t); close(); } };
        t = setInterval(tick, 1000);
        tick();
        mount(panel, [h('h2', {}, `رمز الموافقة: ${ACTION[r.action] || r.action}`), h('p.qd-muted', {}, `أمله على ${r.requested_by}. يسقط بعد `, left),
          h('div.qp-bigcode', { dir: 'ltr', 'aria-label': 'رمز الموافقة' }, out.code),
          h('div.qd-modal-actions', {}, h('button.qd-btn-primary', { type: 'button', on: { click: () => { clearInterval(t); close(); } } }, 'تم'))]);
      });
    } finally {
      clearInterval(t);
    }
    loadReqs();
  }

  async function loadShifts() {
    try {
      const q = s.filter ? `?status=${s.filter}` : '';
      s.shifts = (await list(`${cbase()}/pos-shifts${q}`)).items || [];
    } catch (e) { s.shifts = []; toast(posError(e), { kind: 'error' }); }
    paintShifts();
  }
  function paintShifts() {
    mount(shBox, [h('div.qp-dhead', {}, h('h2', {}, 'الورديات'),
      h('select', { 'aria-label': 'حالة الوردية', on: { change: (e) => { s.filter = e.target.value; loadShifts(); } } }, ...FILTERS.map(([k, l]) => h('option', { value: k, selected: s.filter === k }, l)))),
    s.shifts.length ? h('table.qd-table.stack.qp-shifts', {}, h('thead', {}, h('tr', {}, ...['الوردية', 'نقطة البيع', 'الكاشير', 'الحالة', 'المعدود', 'الفرق', ''].map((x) => h('th', {}, x)))),
      h('tbody', {}, ...s.shifts.map(({ shift: x, register_name: reg }) => h('tr', { 'data-shift': x.id },
        h('td.line', { 'data-l': 'الوردية' }, h('span', { dir: 'ltr' }, x.number)),
        h('td.line', { 'data-l': 'نقطة البيع' }, reg),
        h('td.line', { 'data-l': 'الكاشير' }, x.openedBy?.name || '—'),
        h('td.line', { 'data-l': 'الحالة' }, h(`span.qd-chip.${STATUS[x.status]?.[1] || ''}`, {}, STATUS[x.status]?.[0] || x.status),
          Number(x.openingDifference) && !x.openingReviewed ? h('span.qd-chip.qd-chip-warn', {}, `فرق افتتاح ${money(x.openingDifference)}`) : null),
        h('td.line', { 'data-l': 'المعدود' }, x.counted === null || x.counted === undefined ? '—' : money(x.counted)),
        h('td.line', { 'data-l': 'الفرق' }, x.difference === null || x.difference === undefined ? '—' : money(x.difference)),
        h('td', {}, h('div.qp-rowacts', {},
          x.status === 'pending' && canClose ? h('button.qd-btn-primary', { type: 'button', on: { click: () => approveClose(x) } }, 'اعتمد الفرق') : null,
          Number(x.openingDifference) && !x.openingReviewed && canClose ? h('button.qd-btn-secondary', { type: 'button', on: { click: () => review(x) } }, 'راجعت فرق الافتتاح') : null,
          h('button.qd-link-btn', { type: 'button', on: { click: () => details(x, reg) } }, 'التفاصيل'))))))) : h('p.qp-empty', {}, 'لا ورديات بهذه الحالة.')]);
  }

  async function approveClose(x) {
    const d = Number(x.difference || 0);
    const ok = await confirmDialog({ title: `اعتماد فرق الوردية ${x.number}؟`,
      message: `المتوقع ${money(x.expected)}، والمعدود ${money(x.counted)}، و${d < 0 ? 'العجز' : 'الزيادة'} ${money(Math.abs(d))}. يُقيَّد الفرق باسم ${x.openedBy?.name || 'الكاشير'} في «فروق الصندوق» وتُغلق الوردية.`,
      confirmLabel: 'اعتمد وأغلق' });
    if (!ok) return;
    if (await run('pos.close_shift', { shift: x.id, count: Number(x.counted) })) { toast('اعتُمد الفرق وأُغلقت الوردية', { kind: 'success' }); loadShifts(); }
  }
  async function review(x) {
    if (await run('pos.review_opening_difference', { shift: x.id })) { toast('سُجّلت مراجعة فرق الافتتاح', { kind: 'success' }); loadShifts(); }
  }
  async function details(x, reg) {
    let z;
    try { z = await list(`${cbase()}/pos-shifts/${x.id}`); } catch (e) { toast(posError(e), { kind: 'error' }); return; }
    const sh = z.shift || x;
    openDialog((panel, close) => mount(panel, [h('h2', {}, 'الوردية ', h('span', { dir: 'ltr' }, sh.number)),
      h('dl.qp-apsum', {}, h('dt', {}, 'نقطة البيع'), h('dd', {}, reg), h('dt', {}, 'الكاشير'), h('dd', {}, sh.openedBy?.name || '—'),
        h('dt', {}, 'الفتح'), h('dd', {}, dateTime(sh.openedAt)), h('dt', {}, 'الافتتاحي'), h('dd', {}, money(sh.openingCount)),
        h('dt', {}, 'التوريد / التعزيز'), h('dd', {}, `−${money(sh.drops)} / +${money(sh.floats)}`),
        h('dt', {}, 'المتوقع'), h('dd', {}, sh.expected === null ? '—' : money(sh.expected)), h('dt', {}, 'المعدود'), h('dd', {}, sh.counted === null ? '—' : money(sh.counted)),
        sh.approvedBy ? [h('dt', {}, 'اعتمد الفرق'), h('dd', {}, sh.approvedBy.name || '—')] : null),
      (z.moves || []).length ? h('table.qd-table.qp-moves', {}, h('thead', {}, h('tr', {}, h('th', {}, 'الحركة'), h('th', {}, 'المبلغ'), h('th', {}, 'الحالة'))),
        h('tbody', {}, ...z.moves.map((m) => h('tr', {}, h('td', {}, m.kind === 'drop' ? 'توريد من الدرج' : 'تعزيز'), h('td', {}, money(m.amount)), h('td', {}, m.status === 'received' ? 'مستلم' : 'في الطريق'))))) : null,
      h('div.qd-modal-actions', {}, sh.status !== 'open' ? h('button.qd-btn-secondary', { type: 'button', on: { click: () => printZ(z, reg) } }, icon('printer', { size: 16 }), ' تقرير Z 80mm') : null,
        h('button.qd-btn-primary', { type: 'button', on: { click: () => close() } }, 'إغلاق'))]));
  }

  paintReqs();
  loadReqs();
  loadShifts();
  const timer = setInterval(() => { if (!document.body.contains(shBox)) { clearInterval(timer); return; } loadReqs(); }, 15000);
});
