// نقطة البيع ← المرتجع والاستبدال (R6-7، R2–R16 وR22): نافذة من «أدوات» الكاشير على نموذج R6-7 المعتمد.
// الفاتورة برقمها (أو آخر إيصال)، وسطورها بالمباع والمرتجع سابقاً والمتبقي وعلم «لا يُرجع»، وعمرها مقابل المهلة.
// الاسترداد نقداً أو رصيداً للزبون، والآجل غير المسدد يُخفَّض أولاً (R8). كل سياسة لازمة (متأخر، لا يُرجع، بلا فاتورة،
// رد البطاقة نقداً) يسمّيها الخادم في رفضه، فتطلب الشاشة موافقتها بأمر pos.request_return_approval وتعيد الأمر بها.
// الاستبدال: سلة البيع الحالية هي البديل، فيُرسل الأمر pos.exchange المرتجع والسلة ببصمتها معاً، والفرق يُدفع أو يُرد.
// القيم المعروضة قبل التأكيد تقديرية من سطور الفاتورة؛ المرجع ما يحسبه الخادم ويطبعه الإيصال.
import { h, mount } from '../dom.js';
import { get } from '../api.js';
import { money } from '../format.js';
import { toast } from '../components/toast.js';
import { openDialog } from '../components/dialog.js';
import { printReturn } from '../sales-doc.js';
import { POS } from '../pos-device.js';
import { posError, ACTION } from './pos-common.js';

const r3 = (n) => Math.round(Number(n) * 1000) / 1000;
const num = (v) => {
  const n = Number(String(v ?? '').replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/[^\d.]/g, ''));
  return Number.isFinite(n) ? n : 0;
};
const RETURN_ACTIONS = ['return_without_invoice', 'return_late', 'return_non_returnable', 'refund_card_as_cash'];

/** قيمة تقديرية لكمية من سطر الفاتورة: صافي الوحدة بعد خصم السطر، ثم حصة خصم الفاتورة. */
function lineEstimate(inv, l, qty) {
  if (!qty || !Number(l.qty)) return 0;
  return r3((Number(l.net) / Number(l.qty)) * qty * (1 - Number(inv.discountPct || 0) / 100));
}

/** t: شاشة الكاشير (op/read/approval/shift/st…). يعيد بعد الإغلاق. */
export async function returnFlow(t) {
  const shift = t.shift();
  if (!shift || !shift.mine || shift.status !== 'open') { toast('المرتجع على ورديتك المفتوحة فقط', { kind: 'error' }); return; }
  const st = t.st;
  const S = { q: '', inv: null, noinv: false, qty: {}, serials: {}, free: [], refund: 'cash', mode: 'return', note: '', busy: false, err: '', approvals: [], code: '', sc: null };
  await openDialog((panel, close) => {
    panel.parentElement?.classList.add('qp-wide-dlg');
    panel.classList.add('qp-ret');
    const findIn = h('input', { type: 'search', dir: 'ltr', autocomplete: 'off', placeholder: 'B01-SI-2026-000012', 'aria-label': 'رقم الفاتورة' });
    const find = async (q) => {
      const v = String(q || '').trim();
      if (!v) { S.err = 'اكتب رقم الفاتورة كما على الإيصال.'; paint(); return; }
      S.err = '';
      try {
        const r = (await get(`${POS}/return-invoice?q=${encodeURIComponent(v)}`)).body;
        Object.assign(S, { inv: r.invoice, noinv: false, qty: {}, serials: {}, approvals: [], refund: 'cash' });
      } catch (e) {
        S.err = e.code === 'NOT_FOUND' ? 'لا فاتورة مرحّلة بهذا الرقم في فروعك.' : posError(e);
      }
      paint();
    };
    findIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); find(findIn.value); } });

    const customerId = () => (S.inv ? S.inv.customer : st.cart.customer) || null;
    const customerName = () => (S.inv ? S.inv.customerName : st.cart.customerName) || null;
    const loadCredit = async () => {
      const c = customerId();
      if (!c || S.sc?.id === c) return;
      try { const r = (await get(`${POS}/customers/${c}/credit`)).body; S.sc = { id: c, amount: Number(r.store_credit || 0) }; } catch { S.sc = { id: c, amount: 0 }; }
      paint();
    };

    const picked = () => (S.inv ? S.inv.lines.filter((l) => Number(S.qty[l.line] || 0) > 0) : S.free.filter((l) => l.qty > 0));
    const body = () => {
      const b = S.inv
        ? { invoice: S.inv.id, lines: picked().map((l) => ({ line: l.line, qty: r3(S.qty[l.line]), ...(l.tracking === 'serial' ? { serials: [...(S.serials[l.line] || [])] } : {}) })) }
        : { customer: st.cart.customer, lines: picked().map((l) => ({ variant: l.variant, unit: l.unit, qty: r3(l.qty) })) };
      return { ...b, refund: S.refund };
    };
    const estimate = () => (S.inv ? r3(picked().reduce((s, l) => s + lineEstimate(S.inv, l, Number(S.qty[l.line])), 0)) : null);
    const lateDays = () => {
      if (!S.inv) return 0;
      const days = S.mode === 'exchange' && S.inv.exchangeDays != null ? Number(S.inv.exchangeDays) : Number(S.inv.returnDays);
      return Math.max(0, Number(S.inv.ageDays) - days);
    };
    const cartReady = () => st.cart.lines.length > 0 && t.fresh() && st.quote && !st.quoteErr;

    const setQty = (l, v) => {
      const max = Number(l.remaining);
      S.qty[l.line] = Math.max(0, Math.min(max, r3(v)));
      S.approvals = [];
      paint();
    };
    const toggleSerial = (l, unit) => {
      const set = new Set(S.serials[l.line] || []);
      if (set.has(unit)) set.delete(unit); else set.add(unit);
      S.serials[l.line] = set;
      S.qty[l.line] = set.size / Number(l.factor || 1);
      S.approvals = [];
      paint();
    };
    const addFree = async (code) => {
      const v = String(code || '').trim();
      if (!v) return;
      try {
        const r = (await get(`${POS}/lookup?code=${encodeURIComponent(v)}`)).body;
        const ex = S.free.find((x) => x.variant === r.variant_id && x.unit === r.unit);
        if (ex) ex.qty = r3(ex.qty + (r.weighed ? Number(r.quantity) : 1));
        else S.free.push({ variant: r.variant_id, unit: r.unit, name: r.product_name, label: r.variant_label, qty: r.weighed ? Number(r.quantity) : 1 });
        S.err = '';
        S.approvals = [];
      } catch (e) {
        S.err = e.details?.reason === 'CODE_UNKNOWN' || e.code === 'NOT_FOUND' ? `باركود غير معروف: ${v}` : posError(e);
      }
      paint();
    };

    // الإرسال: سياسة لازمة ⇒ موافقتها ثم إعادة الأمر (حتى 4 سياسات)
    const submit = async () => {
      if (S.busy) return;
      const ret = body();
      if (!ret.lines.length) { S.err = 'اختر كمية للإرجاع.'; paint(); return; }
      const bad = S.inv && picked().find((l) => l.tracking === 'serial' && (S.serials[l.line]?.size || 0) / Number(l.factor || 1) !== Number(S.qty[l.line]));
      if (bad) { S.err = `اختر الأرقام التسلسلية المرتجعة لـ${bad.name}.`; paint(); return; }
      const exchange = S.mode === 'exchange';
      if (exchange && !cartReady()) { S.err = 'الاستبدال يأخذ البديل من سلة البيع: أضف البديل إلى السلة وانتظر تسعيرها، ثم افتح الاستبدال.'; paint(); return; }
      if (exchange && customerId() && st.cart.customer !== customerId()) { S.err = 'زبون السلة غير زبون الفاتورة. اضغط «اجعل زبون الفاتورة زبون السلة».'; paint(); return; }
      const pay = exchange ? S.pay() : null;
      if (exchange && !pay) return;
      S.busy = true;
      S.err = '';
      paint();
      try {
        const saleAp = exchange && st.approval ? [{ request: st.approval.request, code: st.approval.code }] : [];
        const aps = () => [...saleAp, ...S.approvals.map(({ request, code }) => ({ request, code }))];
        const retBody = { ...ret };
        delete retBody.refund;
        const payload = () => (exchange
          ? { shift: shift.id, return: retBody, refund: S.refund, cart: t.cartPayload(), fingerprint: st.quote.fingerprint, pay, approvals: aps() }
          : { shift: shift.id, ...ret, approvals: aps(), ...(S.note.trim() ? { note: S.note.trim() } : {}) });
        const type = exchange ? 'pos.exchange' : 'pos.return';
        let r = await t.op(type, payload());
        for (let i = 0; i < 4 && t.reason(r) === 'APPROVAL_REQUIRED' && RETURN_ACTIONS.includes(r.error?.details?.action); i += 1) {
          const action = r.error.details.action;
          const ask = { shift: shift.id, action, return: ret, refund: S.refund, ...(exchange ? { cart: t.cartPayload() } : {}) };
          const value = action === 'return_late' ? `${lateDays()} يوماً بعد المهلة` : S.inv ? `${money(estimate())} د.ل تقريباً` : 'مرتجع بلا فاتورة';
          const ap = await t.approval(ask, ACTION[action] || action, value, 'pos.request_return_approval');
          if (!ap) return;
          S.approvals = [...S.approvals.filter((x) => x.action !== action), { ...ap, action }];
          r = await t.op(type, payload());
        }
        if (r.unknown) { close(); return; }
        if (r.error) {
          const why = t.reason(r);
          if (why === 'POLICY_DENIED' && r.error.details?.action) S.err = `غير مسموح لدورك: ${ACTION[r.error.details.action] || r.error.details.action}.`;
          else if (why === 'QUOTE_STALE' || why === 'APPROVAL_CART_CHANGED') { S.err = posError(r.error); t.requote(); }
          else S.err = posError(r.error);
          return;
        }
        close();
        await done(r.result, exchange, pay);
      } finally {
        S.busy = false;
        if (panel.isConnected) paint();
      }
    };

    // دفع فرق الاستبدال: نقد مدفوع (يُقرَّب ويُعاد الباقي) أو بطاقة، والرصيد إن كان للزبون
    const payIn = { cash: h('input', { inputmode: 'decimal', dir: 'ltr', placeholder: '0.000', 'aria-label': 'نقد مدفوع للفرق' }),
      card: h('input', { inputmode: 'decimal', dir: 'ltr', placeholder: '0.000', 'aria-label': 'بطاقة للفرق' }) };
    S.pay = () => {
      const est = estimate();
      const total = Number(st.quote?.total || 0);
      const diff = est === null ? null : r3(total - est);
      const cash = num(payIn.cash.value);
      const card = num(payIn.card.value);
      if (diff !== null && diff > 0 && cash + card <= 0) { S.err = `على الزبون فرق تقديره ${money(diff)} د.ل: اكتب النقد المدفوع أو مبلغ البطاقة.`; paint(); return null; }
      return { ...(cash > 0 ? { cash: r3(cash) } : {}), ...(card > 0 ? { card: r3(card) } : {}) };
    };

    const done = async (res, exchange, pay) => {
      let rc = null;
      try { rc = (await get(`${POS}/return-receipts/${res.id}`)).body.receipt; } catch { /* يُطبع من المكتب */ }
      const parts = rc ? [Number(rc.credit) ? `خُفّض الآجل ${money(rc.credit)}` : null, Number(rc.storeCredit) ? `رصيد للزبون ${money(rc.storeCredit)}` : null,
        !exchange && Number(rc.cash) ? `رُدّ نقداً ${money(rc.cash)}` : null].filter(Boolean) : [];
      toast(`تمّ ${exchange ? 'الاستبدال' : 'المرتجع'}${rc?.number ? ` ${rc.number}` : ''}${parts.length ? `: ${parts.join('، ')}` : ''}`, { kind: 'success' });
      if (rc && st.settings?.print_on_checkout !== false) printReturn(rc, 'receipt');
      // فاتورة الاستبدال من إيصال المرتجع (نتيجة الأمر قياسية بلا فاتورة)
      if (exchange && rc?.exchangeInvoice?.id) await t.afterSale(rc.exchangeInvoice.id, { credit: 0, cash: pay?.cash || 0 });
      t.refreshDrawer?.();
    };

    const field = (label, el) => h('label.qd-inv-field', {}, h('span', {}, label), el);
    const lineRow = (l) => {
      const q = Number(S.qty[l.line] || 0);
      const off = Number(l.remaining) <= 0;
      const stepper = l.tracking === 'serial' ? null : h('span.qp-step', {},
        h('button', { type: 'button', 'aria-label': `أنقص ${l.name}`, disabled: off || q <= 0, on: { click: () => setQty(l, q - 1) } }, '−'),
        h('input', { inputmode: 'decimal', dir: 'ltr', value: q ? String(q) : '', placeholder: '0', disabled: off, 'aria-label': `كمية إرجاع ${l.name}`,
          on: { change: (e) => setQty(l, num(e.target.value)) } }),
        h('button', { type: 'button', 'aria-label': `زد ${l.name}`, disabled: off || q >= Number(l.remaining), on: { click: () => setQty(l, Math.min(Number(l.remaining), q + 1)) } }, '+'));
      return h(`div.qp-rl${q > 0 ? '.on' : ''}${off ? '.off' : ''}`, {},
        h('div.nm', {}, h('b', {}, `${l.name}${l.label ? ` · ${l.label}` : ''}`), h('span.qd-muted', {}, ` (${l.unit})`),
          l.returnable === false ? h('span.qd-chip.qd-chip-danger', {}, 'لا يُرجع: يحتاج موافقة') : null),
        h('div.qs', {}, h('span', {}, `المباع ${r3(l.qty)}`), h('span', {}, `أُرجع ${r3(Number(l.returnedBase) / Number(l.factor || 1))}`), h('b', {}, `المتبقي ${r3(l.remaining)}`)),
        off ? h('span.qd-muted', {}, 'أُرجع كله سابقاً') : stepper,
        l.tracking === 'serial' && !off ? h('div.qp-sns', { role: 'group', 'aria-label': `الأرقام التسلسلية لـ${l.name}` }, ...(l.serials || []).map((s) => h(`button.qd-chip${S.serials[l.line]?.has(s.unit) ? '.qd-chip-accent' : ''}`,
          { type: 'button', 'aria-pressed': S.serials[l.line]?.has(s.unit) ? 'true' : 'false', on: { click: () => toggleSerial(l, s.unit) } }, s.code || s.unit.slice(0, 8)))) : null,
        h('b.am', { dir: 'ltr' }, q > 0 ? money(lineEstimate(S.inv, l, q)) : ''));
    };
    const freeRow = (l, i) => h('div.qp-rl.on', {},
      h('div.nm', {}, h('b', {}, `${l.name}${l.label ? ` · ${l.label}` : ''}`), h('span.qd-muted', {}, ` (${l.unit})`)),
      h('span.qp-step', {},
        h('button', { type: 'button', 'aria-label': `أنقص ${l.name}`, on: { click: () => { l.qty = r3(l.qty - 1); if (l.qty <= 0) S.free.splice(i, 1); S.approvals = []; paint(); } } }, '−'),
        h('input', { inputmode: 'decimal', dir: 'ltr', value: String(l.qty), 'aria-label': `كمية ${l.name}`, on: { change: (e) => { l.qty = r3(num(e.target.value)); S.approvals = []; paint(); } } }),
        h('button', { type: 'button', 'aria-label': `زد ${l.name}`, on: { click: () => { l.qty = r3(l.qty + 1); S.approvals = []; paint(); } } }, '+')),
      h('span.qd-muted', {}, 'يُسعَّر عند التأكيد'));

    const paint = () => {
      if (!S.inv && !S.noinv) {
        mount(panel, [h('h2', {}, 'المرتجع والاستبدال'),
          h('p.qd-muted', {}, 'اكتب رقم الفاتورة كما على الإيصال، أو اختر آخر إيصال من هذه النقطة.'),
          h('div.qp-retfind', {}, findIn, h('button.qd-btn-primary', { type: 'button', on: { click: () => find(findIn.value) } }, 'بحث')),
          h('div.qp-retquick', {},
            st.lastSale ? h('button.qd-chip', { type: 'button', on: { click: () => find(st.lastSale.number || st.lastSale.id) } }, `آخر إيصال ${st.lastSale.number || ''}`) : null,
            h('button.qd-chip.qd-chip-warn', { type: 'button', on: { click: () => { S.noinv = true; S.refund = 'store_credit'; S.err = ''; paint(); } } }, 'مرتجع بلا فاتورة')),
          h('p.qp-perr', { role: 'alert' }, S.err),
          h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'إغلاق'))]);
        findIn.focus();
        return;
      }
      loadCredit();
      const late = lateDays();
      const est = estimate();
      const exchange = S.mode === 'exchange';
      const cartTotal = cartReady() ? Number(st.quote.total) : null;
      const anyNonRet = S.inv && picked().some((l) => l.returnable === false);
      const banner = S.noinv
        ? h('div.qp-banner.warn', {}, h('span', {}, `مرتجع بلا فاتورة: يحتاج موافقة مشرف، ويُسعَّر بأقل سعر بيع للصنف في 90 يوماً، ويُرد رصيداً للزبون فقط.${st.cart.customer ? '' : ' اختر الزبون من شاشة البيع أولاً.'}`))
        : late > 0 ? h('div.qp-banner.warn', {}, h('span', {}, `خارج مهلة ${exchange ? 'الاستبدال' : 'المرتجع'} بـ${late} يوماً (الفاتورة من ${S.inv.ageDays} يوماً). يُطلب رمز موافقة المشرف عند التأكيد.`))
          : h('div.qp-banner.ok', {}, h('span', {}, `داخل المهلة: مضى ${S.inv.ageDays} من ${exchange && S.inv.exchangeDays != null ? S.inv.exchangeDays : S.inv.returnDays} يوماً.`));
      const head = S.inv
        ? h('div.qp-rethead', {}, h('b', { dir: 'ltr' }, S.inv.number), h('span.qd-muted', {}, ` · ${S.inv.date} · ${S.inv.branchName || ''}`),
          h('span.qd-muted', {}, ` · ${[Number(S.inv.cash) ? `نقد ${money(S.inv.cash)}` : null, Number(S.inv.card) ? `بطاقة ${money(S.inv.card)}` : null,
            Number(S.inv.credit) ? `آجل ${money(S.inv.credit)}` : null, Number(S.inv.storeCredit) ? `رصيد ${money(S.inv.storeCredit)}` : null].filter(Boolean).join(' + ')}`),
          h('button.qd-link-btn', { type: 'button', on: { click: () => { Object.assign(S, { inv: null, noinv: false, qty: {}, serials: {}, free: [], approvals: [], err: '' }); findIn.value = ''; paint(); } } }, 'فاتورة أخرى'))
        : h('div.qp-rethead', {}, h('b', {}, 'أصناف بلا فاتورة'),
          h('button.qd-link-btn', { type: 'button', on: { click: () => { Object.assign(S, { inv: null, noinv: false, free: [], approvals: [], err: '' }); paint(); } } }, 'رجوع'));
      const scanFree = h('input', { type: 'search', dir: 'ltr', autocomplete: 'off', placeholder: 'باركود الصنف', 'aria-label': 'باركود الصنف المرتجع' });
      scanFree.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addFree(scanFree.value); } });
      const lines = S.inv ? S.inv.lines.map(lineRow) : [h('div.qp-retfind', {}, scanFree, h('button.qd-btn-secondary', { type: 'button', on: { click: () => addFree(scanFree.value) } }, 'أضف')),
        ...S.free.map(freeRow)];
      const cu = customerName();
      const openCredit = S.inv ? Number(S.inv.openCredit || 0) : 0;
      const sc = S.sc && S.sc.id === customerId() ? S.sc.amount : null;
      const diff = exchange && est !== null && cartTotal !== null ? r3(cartTotal - est) : null;
      const refundBox = h('div.qp-retrefund', { role: 'radiogroup', 'aria-label': 'طريقة الاسترداد' },
        h('span.qd-muted', {}, exchange ? 'إن زاد المرتجع على البديل يُرد الباقي' : 'طريقة الاسترداد'),
        ...[['cash', 'نقداً من الدرج', S.noinv], ['store_credit', cu ? `رصيد دائن لـ${cu}` : 'رصيد دائن (يحتاج زبوناً)', !customerId()]].map(([k, label, dis]) => h(`label.qp-radio${S.refund === k ? '.on' : ''}${dis ? '.off' : ''}`, {},
          h('input', { type: 'radio', name: 'qp-refund', value: k, checked: S.refund === k, disabled: dis, on: { change: () => { S.refund = k; S.approvals = []; paint(); } } }), h('span', {}, label))),
        openCredit > 0 ? h('p.qd-muted', {}, `على الفاتورة آجل غير مسدد ${money(openCredit)}: يُخفَّض أولاً، والباقي يُرد.`) : null,
        S.inv && Number(S.inv.card) > 0 && S.refund === 'cash' ? h('p.qd-muted', {}, 'دُفع جزء بالبطاقة: النقد فوق ما دُفع نقداً يحتاج موافقة.') : null);
      const exch = exchange ? h('div.qp-retx', {},
        cartReady() ? h('div.r', {}, h('span', {}, `البديل في السلة (${st.cart.lines.length} سطر)`), h('b', { dir: 'ltr' }, money(cartTotal)))
          : h('p.qp-warn', {}, 'أضف البديل إلى سلة البيع وانتظر تسعيرها، ثم افتح الاستبدال.'),
        customerId() && st.cart.customer !== customerId() ? h('button.qd-btn-secondary', { type: 'button', on: { click: async () => {
          t.setCustomer({ id: S.inv.customer, name: S.inv.customerName });
          await t.requote();
          paint();
        } } }, 'اجعل زبون الفاتورة زبون السلة') : null,
        diff !== null && diff > 0 ? h('div', {}, h('div.r.big', {}, h('span', {}, 'على الزبون (تقديري)'), h('b', { dir: 'ltr' }, money(diff))),
          field('نقد مدفوع', payIn.cash), field('بطاقة', payIn.card))
          : diff !== null ? h('div.r.big', {}, h('span', {}, diff < 0 ? 'يُرد للزبون (تقديري)' : 'متعادل'), h('b', { dir: 'ltr' }, money(Math.abs(diff)))) : null) : null;
      const side = h('div.qp-retside', {},
        h('div.qp-seg', { role: 'group', 'aria-label': 'نوع العملية' },
          h(`button${!exchange ? '.on' : ''}`, { type: 'button', 'aria-pressed': !exchange ? 'true' : 'false', on: { click: () => { S.mode = 'return'; S.approvals = []; paint(); } } }, 'مرتجع'),
          h(`button${exchange ? '.on' : ''}`, { type: 'button', 'aria-pressed': exchange ? 'true' : 'false', disabled: S.noinv, on: { click: () => { S.mode = 'exchange'; S.approvals = []; paint(); } } }, 'استبدال')),
        h('div.r', {}, h('span', {}, 'الزبون'), h('b', {}, cu || 'زبون نقدي')),
        sc !== null && sc > 0 ? h('div.r', {}, h('span', {}, 'رصيده الدائن الآن'), h('b', { dir: 'ltr' }, money(sc))) : null,
        h('div.r.big', {}, h('span', {}, S.inv ? 'قيمة المرتجع (تقديرية)' : 'قيمة المرتجع'), h('b', { dir: 'ltr' }, est === null ? 'عند التأكيد' : money(est))),
        exch,
        !exchange || (diff !== null && diff < 0) ? refundBox : null,
        anyNonRet ? h('p.qp-warn', {}, 'في المختار صنف لا يُرجع: يحتاج موافقة.') : null,
        !exchange ? field('ملاحظة (اختيارية)', h('input', { value: S.note, maxlength: '500', 'aria-label': 'ملاحظة المرتجع', on: { input: (e) => { S.note = e.target.value; } } })) : null,
        h('p.qd-muted', {}, 'المرتجع يدخل «مخزن الفحص» بتكلفته، ولا يعود للبيع قبل الفحص.'));
      mount(panel, [h('h2', {}, exchange ? 'استبدال' : 'مرتجع'), banner, head,
        h('div.qp-retgrid', {}, h('div.qp-retlines', {}, ...lines), side),
        h('p.qp-perr', { role: 'alert' }, S.err),
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'إلغاء'),
          h('button.qd-btn-primary', { type: 'button', disabled: S.busy || !picked().length || (S.refund === 'store_credit' && !customerId()), on: { click: () => submit() } },
            S.busy ? 'جارٍ التنفيذ…' : exchange ? 'أكّد الاستبدال' : 'أكّد المرتجع'))]);
    };
    paint();
  });
}
