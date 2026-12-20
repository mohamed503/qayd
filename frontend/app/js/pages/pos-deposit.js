// الكاشير ← أدوات ← سند عربون (R6-8): الكاشير يقبض عربون طلب برقمه المطبوع على درج ورديته المفتوحة (pos.take_deposit)،
// ويُطبع سند قبض العربون 80mm. العربون التزام على المحل (عربون الزبائن) لا إيراد، حتى يُسلَّم الطلب أو يُرد أو يُصادر.
import { h, mount } from '../dom.js';
import { get } from '../api.js';
import { money, dateTime } from '../format.js';
import { toast } from '../components/toast.js';
import { openDialog } from '../components/dialog.js';
import { printPurchaseDoc } from '../print-doc.js';
import { POS } from '../pos-device.js';
import { posError } from './pos-common.js';

const STAGE = { pending: 'بانتظار التأكيد', reserved: 'محجوز', packing: 'تجهيز', out: 'مع المندوب', returning: 'راجع', closed: 'مغلق' };
const num = (v) => { const n = Number(String(v ?? '').replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/,/g, '')); return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : NaN; };

/** يطبع سند قبض العربون 80mm من الطلب كما قرأه الخادم بعد القبض. */
export function printDepositReceipt(o, dep, registerName) {
  printPurchaseDoc({ kind: 'receipt', title: 'سند قبض عربون',
    meta: [['السند', dep?.number || '—'], ['الطلب', o.number], ['الزبون', o.customerName || '—'], ['الهاتف', o.phone || '—'], ['التاريخ', dateTime(dep?.at || new Date().toISOString())],
      ['نقطة البيع', registerName || '—'], ['الطريقة', dep?.method === 'card' ? 'بطاقة' : 'نقداً']],
    head: ['البيان', 'المبلغ'],
    rows: [['عربون الطلب', money(dep?.amount)], ['إجمالي الطلب', money(o.total)], ['رصيد العربون الآن', money(o.depositBalance)]],
    sums: h('p', {}, 'العربون يُخصم من فاتورة الطلب عند التسليم، ويُرد أو يُصادر حسب سياسة الحجز.') });
}

export async function depositFlow(t) {
  const shift = t.shift();
  if (!shift || !shift.mine || shift.status !== 'open') { toast('العربون على ورديتك المفتوحة فقط', { kind: 'error' }); return; }
  const S = { order: null, amount: '', method: 'cash', err: '', busy: false };
  await openDialog((panel, close) => {
    const q = h('input', { type: 'search', dir: 'ltr', autocomplete: 'off', placeholder: 'B01-RS-2026-000012', 'aria-label': 'رقم الطلب' });
    const find = async () => {
      const v = q.value.trim();
      if (!v) { S.err = 'اكتب رقم الطلب كما هو مطبوع.'; paint(); return; }
      try {
        S.order = (await get(`${POS}/order?q=${encodeURIComponent(v)}`)).body.sales_order;
        S.err = S.order.stage === 'closed' ? 'الطلب مغلق، فلا عربون عليه.' : '';
        S.amount = '';
      } catch (e) { S.order = null; S.err = e.code === 'NOT_FOUND' ? 'لا طلب بهذا الرقم في فروعك.' : posError(e); }
      paint();
    };
    q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); find(); } });
    const take = async () => {
      if (S.busy) return;
      const a = num(S.amount);
      if (!(a > 0)) { S.err = 'اكتب مبلغ العربون.'; paint(); return; }
      S.busy = true;
      const r = await t.op('pos.take_deposit', { shift: shift.id, reservation: S.order.id, amount: a, method: S.method });
      S.busy = false;
      if (r.error) { S.err = posError(r.error); paint(); return; }
      if (r.unknown) { close(); return; }
      let o = S.order;
      try { o = (await get(`${POS}/order?q=${encodeURIComponent(S.order.number)}`)).body.sales_order; } catch { /* يطبع من القراءة السابقة */ }
      const dep = (o.deposits || []).find((d) => d.id === r.result.id) || { amount: a, method: S.method };
      printDepositReceipt(o, dep, t.st.drawer?.register?.name);
      toast(`قُبض عربون ${money(a)} د.ل على ${o.number}`, { kind: 'success' });
      close(true);
    };
    const paint = () => {
      const o = S.order;
      mount(panel, [h('h2', {}, 'سند عربون'),
        h('p.qd-muted', {}, 'اقبض عربون طلب هاتفي أو من واتساب على درجك. يدخل «عربون الزبائن» لا الإيراد، ويُخصم من الفاتورة عند التسليم.'),
        h('div.qd-sr-findrow', {}, q, h('button.qd-btn-secondary', { type: 'button', on: { click: find } }, 'بحث')),
        S.err ? h('p.qd-field-error', { role: 'alert' }, S.err) : null,
        o ? h('div.qd-card.qd-or-posdep', {},
          h('div.qd-or-kv', {}, h('span', {}, 'الطلب'), h('b', { dir: 'ltr' }, o.number)),
          h('div.qd-or-kv', {}, h('span', {}, 'الزبون'), h('b', {}, o.customerName || '—')),
          h('div.qd-or-kv', {}, h('span', {}, 'الحالة'), h('b', {}, STAGE[o.stage] || o.stage)),
          h('div.qd-or-kv', {}, h('span', {}, 'الإجمالي'), h('b', {}, money(o.total))),
          h('div.qd-or-kv', {}, h('span', {}, 'عربون سابق'), h('b', {}, money(o.depositBalance))),
          o.sameBranch ? null : h('p.qd-muted', {}, `الطلب من فرع ${o.branchName}.`)) : null,
        o && o.stage !== 'closed' ? h('div.qd-or-form', {},
          h('label.qd-inv-field', {}, h('span', {}, 'المبلغ (د.ل)'), h('input', { inputmode: 'decimal', dir: 'ltr', value: S.amount, 'aria-label': 'مبلغ العربون', on: { input: (e) => { S.amount = e.target.value; } } })),
          h('div.qd-or-seg', { role: 'radiogroup', 'aria-label': 'طريقة القبض' }, ...[['cash', 'نقداً'], ['card', 'بطاقة']].map(([k, l]) => h(`button.qd-btn-secondary${S.method === k ? '.qd-on' : ''}`,
            { type: 'button', role: 'radio', 'aria-checked': S.method === k ? 'true' : 'false', on: { click: () => { S.method = k; paint(); } } }, l)))) : null,
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'إغلاق'),
          o && o.stage !== 'closed' ? h('button.qd-btn-primary', { type: 'button', disabled: S.busy, on: { click: take } }, 'اقبض واطبع السند') : null)]);
      if (!o) setTimeout(() => q.focus(), 30);
    };
    paint();
  });
}
