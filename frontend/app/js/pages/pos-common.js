// مشترك شاشات نقطة البيع (R6-5): رسائل الأخطاء، مصدر السعر، الآلة الحاسبة الآمنة، ولون القسم، ونموذج عدّ الدرج.
import { h, mount } from '../dom.js';
import { money } from '../format.js';
import { accountingError } from '../labels.js';
import { command } from '../api.js';
import { getState } from '../state.js';
import { openDialog } from '../components/dialog.js';
import { toast } from '../components/toast.js';
import { unknownOutcomeNotice } from '../components/form.js';

export const cbase = () => `/api/v2/companies/${getState().companyId}`;

/**
 * أمر شركة من شاشات الإدارة والمشرف: يعيد جسم الرد ({ id, type, version, result: {…}, code? }) أو null بعد عرض الخطأ.
 * expectedVersion للأوامر ذات النسخة، وmsg وعاء اختياري للخطأ بدل الإشعار.
 */
export async function run(type, payload, { expectedVersion, msg, intent } = {}) {
  if (msg) mount(msg, []);
  const r = await command(`${cbase()}/commands/${type}`, payload, { intent: intent || `${type}:${JSON.stringify(payload)}`, expectedVersion });
  // جسم الرد { result: {type,id,version}, code? }: يُعاد كما هو (الرمز المكشوف في أعلاه) مع id وtype وversion في أعلاه أيضاً،
  // فيصلح r.id وr.result?.id كلاهما (كما في finance-common).
  if (r.ok) { const body = r.result || {}; return body.result ? { ...body.result, ...body } : body; }
  if (r.unknown) {
    return openDialog((panel, close) => mount(panel, [h('h2', {}, 'لم تصل نتيجة العملية'),
      unknownOutcomeNotice(r.retry, { onSuccess: () => { toast('تمّت العملية.'); close({}); }, onError: (e) => { toast(posError(e), { kind: 'error' }); close(null); } }),
      h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(null) } }, 'إغلاق'))])).then((v) => v || null);
  }
  const text = posError(r.error);
  if (msg) mount(msg, h('p.qd-form-error', { role: 'alert' }, text));
  else toast(text, { kind: 'error' });
  return null;
}

export const SOURCE = { list: 'قائمة أسعار', card: 'سعر بطاقة الصنف', manual: 'سعر يدوي' };
export const LEVEL = { 1: 'زبون', 2: 'فرع', 3: 'الشركة', 4: 'بطاقة الصنف' };

const REASON = {
  APPROVAL_CART_CHANGED: 'تغيّرت السلة بعد الموافقة، فاطلبها من جديد.',
  APPROVAL_EXPIRED: 'انتهت صلاحية الموافقة (دقيقتان). اطلبها من جديد.',
  APPROVAL_INVALID: 'رمز الموافقة غير صحيح.',
  APPROVAL_ISSUED: 'صدر رمز لهذا الطلب من قبل.',
  APPROVAL_OVER_CAP: 'المطلوب يتجاوز سقف المشرف نفسه.',
  APPROVAL_PENDING: 'الطلب ما زال بانتظار المشرف.',
  APPROVAL_REQUIRED: 'هذا الإجراء يحتاج موافقة مشرف.',
  APPROVAL_SELF: 'لا يوافق أحد على طلبه هو.',
  APPROVAL_USED: 'استُعمل رمز الموافقة من قبل.',
  ASSIGNMENT_INACTIVE: 'هذا التعيين ملغى من قبل.',
  CASHIER_HAS_SHIFT: 'عندك وردية مفتوحة على نقطة بيع أخرى. أغلقها أولاً.',
  CLOSE_BLOCKED: 'لا تُغلق الوردية الآن.',
  CODE_UNKNOWN: 'باركود غير معروف.',
  COUNT_MISMATCH: 'العدّ المُرسل يختلف عن العد المسلَّم أول مرة.',
  DUPLICATE: 'مكرر.',
  EXCEEDS_DRAWER: 'المبلغ أكبر مما في الدرج.',
  GROUP_UNKNOWN: 'مجموعة غير معروفة.',
  ITEM_INVALID: 'سطر غير صحيح في القائمة.',
  LIST_INACTIVE: 'قائمة الأسعار موقوفة.',
  NAME_TAKEN: 'الاسم مستعمل من قبل.',
  NO_DEFAULT_SAFE: 'لا خزينة رئيسية للفرع يُورَّد إليها. حدّدها من «المالية ← الخزائن».',
  NO_DRAWER: 'نقطة البيع بلا درج كاشير.',
  NO_PRICE: 'لا سعر بيع لهذا الصنف أو الوحدة.',
  OPENING_REVIEWED: 'رُوجع فرق الافتتاح من قبل.',
  OPEN_SHIFTS: 'في الفترة ورديات مفتوحة.',
  PERIOD_CLOSED: 'الفترة المحاسبية مقفلة.',
  PLU_TAKEN: 'رمز الميزان مستعمل لصنف آخر.',
  POLICY_DENIED: 'الإجراء غير مسموح لدورك.',
  PREVIOUS_OPEN: 'الوردية السابقة على هذا الدرج لم تُغلق.',
  PRODUCT_UNKNOWN: 'صنف غير معروف.',
  SCALE_PLU_UNKNOWN: 'ملصق ميزان برمز صنف غير معروف.',
  SHIFT_ALREADY_OPEN: 'على هذا الدرج وردية مفتوحة.',
  SHIFT_CLOSED: 'الوردية مغلقة.',
  SHIFT_NOT_PENDING: 'الوردية ليست بانتظار اعتماد.',
  SHIFT_NOT_YOURS: 'الوردية ليست لك.',
  SHIFT_PENDING: 'الوردية بانتظار اعتماد فرق الإغلاق.',
  SUM_MISMATCH: 'مجموع الفئات لا يساوي المبلغ.',
  TRANSFER_CLOSED: 'التحويل مغلق.',
  TRANSFER_RECEIVED: 'استُلم التحويل من قبل.',
  UNIT_UNKNOWN: 'وحدة غير معروفة لهذا الصنف.',
  QTY: 'كمية غير صحيحة.',
  // R6-6: البيع والدفع
  QUOTE_STALE: 'تغيّرت الأسعار أو السلة منذ آخر تسعير، فأُعيد التسعير. راجع الإجمالي ثم أتمّ الدفع.',
  CUSTOMER_REQUIRED: 'الآجل يحتاج زبوناً.',
  CREDIT_LIMIT: 'تجاوز حد الائتمان: اطلب موافقة.',
  INSUFFICIENT_STOCK: 'الكمية أكبر من المتاح في المخزن.',
  NOT_AVAILABLE: 'الصنف غير متاح للبيع.',
  NO_TERMINAL: 'لا خزينة بطاقة لهذه النقطة. يحددها المدير من «نقاط البيع».',
  TERMINAL_INVALID: 'خزينة البطاقة غير صالحة لهذا الفرع.',
  INVOICE_POSTED: 'الفاتورة مرحّلة، فلا تُعدَّل. التصحيح بالمرتجع.',
  RESERVATION_CLOSED: 'الحجز ليس مؤكداً أو سُلّم من قبل.',
  SERIAL_NOT_IN_STOCK: 'رقم تسلسلي غير موجود في المخزن.',
  BELOW_RESERVED: 'الكمية تمس المحجوز لزبائن آخرين.',
  PAYMENT_SHORT: 'المدفوع أقل من المستحق.',
  PAYMENT_EXCEEDS: 'الدفع أكثر من المستحق.',
  NO_LINES: 'لا سطور في الفاتورة.',
  ZERO_TOTAL: 'إجمالي الفاتورة صفر.',
  FUTURE_DATE: 'التاريخ في المستقبل.',
  LINE_INVALID: 'سطر غير صحيح.',
  REP_OVERLAP: 'فترة المندوب تتداخل مع تعيين قائم للزبون.',
  // R6-7: المرتجع والاستبدال والفحص
  RETURN_QTY_EXCEEDED: 'الكمية أكبر من المتبقي للإرجاع من هذا السطر.',
  RETURN_EXCEEDS_INVOICE: 'مجموع المرتجعات يتجاوز صافي الفاتورة.',
  RETURN_OTHER_BRANCH: 'الفاتورة من فرع آخر لا صلاحية لك فيه.',
  RETURN_COST_UNKNOWN: 'لا تكلفة معروفة للصنف في هذا المخزن، فلا يُقبل بلا فاتورة.',
  RETURN_POSTED: 'المرتجع مرحّل، فلا يُعدَّل.',
  ALREADY_POSTED: 'المستند مرحّل من قبل.',
  SERIAL_NOT_SOLD_HERE: 'الرقم التسلسلي لم يُبع بهذه الفاتورة.',
  SERIAL_REQUIRED: 'اختر الأرقام التسلسلية المرتجعة.',
  LOT_NEEDS_INVOICE: 'الصنف بتشغيلات، فيُرجع بفاتورته فقط.',
  NO_INVOICE_CREDIT_ONLY: 'المرتجع بلا فاتورة رصيدٌ للزبون لا نقد.',
  STORE_CREDIT_SHORT: 'رصيد الزبون أقل من المطلوب.',
  INSPECT_QTY_EXCEEDED: 'الكمية أكبر مما ينتظر الفحص.',
  WRITEDOWN_EXCEEDED: 'التخفيض أكبر من قيمة الكمية.',
  LINE_REPEATED: 'السطر مكرر.',
  // R6-8: الطلبات والعربون والتوصيل
  DEPOSIT_OPEN: 'على الطلب عربون مفتوح: رُدّه أو صادره أو حوّله رصيداً للزبون أولاً.',
  ORDER_IN_PROGRESS: 'للطلب شحنة مفتوحة، فأغلقها أولاً.',
  ORDER_CLOSED: 'الطلب مغلق.',
  ORDER_NOT_CONFIRMED: 'أكّد الطلب أولاً ليُحجز المخزون.',
  ORDER_FOR_DELIVERY: 'الطلب للتوصيل لا للاستلام من المحل.',
  FORFEIT_TOO_EARLY: 'لا مصادرة قبل انتهاء مهلة الحجز أو رفض الزبون الاستلام.',
  REFUND_LIMIT: 'رد العربون يتجاوز سقف صلاحيتك، فيلزمه من يملك سقفاً أعلى.',
  MERGE_POSTED: 'على هذه البطاقة مستند مرحّل أو رصيد، فلا تُدمج.',
  MANIFEST_SEALED: 'الكشف مختوم.',
  SCAN_UNKNOWN: 'لا صنف ولا رقم تسلسلي بهذا الباركود.',
  SCAN_NOT_IN_ORDER: 'هذا الصنف ليس في الطلب.',
  SCAN_EXCEEDS: 'مسحت أكثر من الكمية المطلوبة.',
  SHIPMENT_CLOSED: 'الشحنة مغلقة.',
  SHIPMENT_NOT_OUT: 'الشحنة ليست مع المندوب.',
  SHIPMENT_NOT_PACKED: 'الشحنة لم يكتمل تجهيزها.',
  SHIPMENT_OUT: 'الشحنة مع المندوب، فلا تُعدَّل.',
  SHIPMENT_QTY_EXCEEDED: 'الكمية أكبر مما مع المندوب.',
};
const CODE = {
  PIN_REQUIRED: 'انتهت جلسة الكاشير. ادخل باسمك ورمزك.',
  OPERATOR_SCOPE: 'لا صلاحية لك على نقطة البيع هذه.',
  SOD_CONFLICT: 'هذا الإجراء يتعارض مع فصل المهام لدورك.',
  FORBIDDEN: 'لا صلاحية لك لهذا الإجراء.',
  DEVICE_NOT_ACTIVE: 'الجهاز غير معتمد أو موقوف.',
  DEVICE_NOT_READY: 'الجهاز غير جاهز. أعد فتح الشاشة.',
  TOO_MANY: 'محاولات كثيرة. انتظر قليلاً ثم أعد المحاولة.',
  PIN_WEAK: 'الرمز سهل التخمين (متكرر أو متسلسل أو شائع). اختر رمزاً آخر.',
  FIELD_INVALID: 'قيمة غير صحيحة.',
  NOT_FOUND: 'غير موجود.',
};

/** جملة عربية لخطأ من أوامر نقطة البيع وقراءاتها. */
export function posError(err) {
  if (!err) return '';
  const r = err.details?.reason;
  if (r && REASON[r]) return err.details?.line ? `السطر ${err.details.line}: ${REASON[r]}` : REASON[r];
  if (CODE[err.code]) return CODE[err.code];
  return accountingError(err) || err.message || 'تعذّرت العملية.';
}

/** آلة حاسبة بمحلّل نزول تعاودي (+ − × ÷ والأقواس)، بلا eval. */
export function calcEval(s) {
  const str = String(s ?? '');
  if (/[^\d.\s+\-*/()×÷]/.test(str)) return null;
  const tk = str.replace(/×/g, '*').replace(/÷/g, '/').match(/\d+(?:\.\d+)?|[-+*/()]/g);
  if (!tk) return null;
  let i = 0;
  const pk = () => tk[i];
  const nx = () => tk[i++];
  let expr;
  const prim = () => {
    const t = nx();
    if (t === '(') { const v = expr(); if (nx() !== ')') throw new Error('paren'); return v; }
    if (t === '-') return -prim();
    if (t === '+') return prim();
    const n = parseFloat(t);
    if (!Number.isFinite(n)) throw new Error('num');
    return n;
  };
  const term = () => { let v = prim(); while (pk() === '*' || pk() === '/') { const o = nx(); const r = prim(); v = o === '*' ? v * r : v / r; } return v; };
  expr = () => { let v = term(); while (pk() === '+' || pk() === '-') { const o = nx(); const r = term(); v = o === '+' ? v + r : v - r; } return v; };
  try {
    const v = expr();
    return i === tk.length && Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}

/** لون ثابت للقسم من اسمه (tint-0..7)، بلا style مضمَّن. */
export function tintOf(name) {
  let x = 0;
  for (const ch of String(name || '')) x = (x * 31 + ch.codePointAt(0)) % 9973;
  return `tint-${x % 8}`;
}

export const DENOMS = [[50, '50 دينار'], [20, '20 دينار'], [10, '10 دنانير'], [5, '5 دنانير'], [1, 'دينار واحد'], [0.5, 'نصف دينار'], [0.25, 'ربع دينار'], [0.1, '100 درهم'], [0.05, '50 درهم']];

const r3 = (n) => Math.round(Number(n) * 1000) / 1000;

/** مجموع العدّ: بالفئات أو المجموع مباشرة. c = { mode: 'den'|'tot', den: {value: count}, total }. */
export function countValue(c) {
  if (c.mode === 'tot') return r3(Number(String(c.total || '').replace(/[^\d.]/g, '')) || 0);
  return r3(DENOMS.reduce((s, [v]) => s + (Number(c.den[v]) || 0) * v, 0));
}

/** نموذج عدّ الدرج بالفئات الليبية (يعيد رسم نفسه داخل وعائه، مع مسح العدّ وإظهار الفرق بالألوان عند توفر المتوقع). */
export function countForm(c, onChange, opts = {}) {
  const host = h('div.qp-count');
  const hasExp = opts.expected !== null && opts.expected !== undefined && Number.isFinite(Number(opts.expected));
  const expVal = hasExp ? r3(Number(opts.expected)) : null;
  const paint = () => {
    const show = h('b', { dir: 'ltr' }, money(countValue(c)));
    const diffEl = h('div.qp-count-diff');
    const paintDiff = () => {
      if (!hasExp) { mount(diffEl, []); return; }
      const d = r3(countValue(c) - expVal);
      const cls = d < 0 ? 'short' : d > 0 ? 'over' : 'zero';
      const lbl = d < 0 ? 'عجز في الدرج' : d > 0 ? 'زيادة في الدرج' : 'متطابق تماماً ✓';
      diffEl.className = `qp-count-diff is-${cls}`;
      mount(diffEl, [h('span', {}, lbl), h('b', { dir: 'ltr' }, d === 0 ? '0.000' : `${d > 0 ? '+' : '−'}${money(Math.abs(d))}`)]);
    };
    const sync = () => { show.textContent = money(countValue(c)); paintDiff(); onChange?.(c); };
    const clearAll = () => { c.den = {}; c.total = ''; paint(); onChange?.(c); };
    mount(host, [
      h('div.qp-count-bar', {},
        h('div.qp-kind', { role: 'group', 'aria-label': 'طريقة العدّ' },
          h(`button${c.mode === 'den' ? '.on' : ''}`, { type: 'button', 'aria-pressed': c.mode === 'den' ? 'true' : 'false', on: { click: () => { c.mode = 'den'; paint(); } } }, 'بالفئات الليبية'),
          h(`button${c.mode === 'tot' ? '.on' : ''}`, { type: 'button', 'aria-pressed': c.mode === 'tot' ? 'true' : 'false', on: { click: () => { c.mode = 'tot'; paint(); } } }, 'المجموع مباشرة')),
        h('button.qd-link-btn.qp-count-clear', { type: 'button', on: { click: clearAll } }, 'مسح العدّ')),
      c.mode === 'den' ? h('div.qp-denoms', {}, ...DENOMS.map(([v, n]) => {
        const sub = h('em', { dir: 'ltr' }, money((Number(c.den[v]) || 0) * v));
        return h('label.qp-den', {}, h('span', {}, n), h('input', { inputmode: 'numeric', dir: 'ltr', placeholder: '0', value: c.den[v] ? String(c.den[v]) : '', 'aria-label': `عدد ${n}`, 'data-den': String(v),
          on: { input: (e) => { const q = Math.max(0, Math.floor(Number(e.target.value.replace(/\D/g, '')) || 0)); c.den[v] = q; sub.textContent = money(q * v); sync(); } } }), sub);
      }))
        : h('label.qd-inv-field.qp-tot', {}, h('span', {}, 'المبلغ المعدود'), h('input', { inputmode: 'decimal', dir: 'ltr', value: c.total || '', placeholder: '0.000', 'aria-label': 'المبلغ المعدود',
          on: { input: (e) => { c.total = e.target.value; sync(); } } })),
      h('div.qp-counted', {}, h('span', {}, 'المعدود الإجمالي'), show),
      hasExp ? diffEl : null,
    ]);
    paintDiff();
  };
  paint();
  return host;
}

export const ACTION = {
  line_discount: 'خصم سطر', invoice_discount: 'خصم الفاتورة', manual_price: 'تعديل السعر يدوياً', below_cost: 'بيع تحت التكلفة', void_cart: 'إلغاء السلة',
  open_drawer: 'فتح الدرج بلا بيع', reprint: 'إعادة طباعة', close_difference: 'فرق إغلاق', cash_move: 'حركة صندوق', credit_over_limit: 'آجل فوق الحد',
  return_without_invoice: 'مرتجع بلا فاتورة', opening_difference: 'فرق افتتاح',
  // R6-7
  return_late: 'مرتجع خارج المهلة', return_non_returnable: 'إرجاع صنف لا يُرجع', refund_card_as_cash: 'رد مدفوع البطاقة نقداً',
};

/** نافذة تعيين رمزي السري (6 أرقام) بأمر pins.set. */
export async function setMyPin() {
  const pin = await openDialog((panel, close) => {
    const a = h('input', { inputmode: 'numeric', maxlength: '6', autocomplete: 'new-password', type: 'password', 'aria-label': 'الرمز الجديد' });
    const b = h('input', { inputmode: 'numeric', maxlength: '6', autocomplete: 'new-password', type: 'password', 'aria-label': 'تأكيد الرمز' });
    const err = h('p.qp-perr', { role: 'alert' });
    mount(panel, [h('h2', {}, 'رمزي السري لنقطة البيع'), h('p.qd-muted', {}, '6 أرقام تكتبها على جهاز الكاشير. تجنّب المتكرر والمتسلسل مثل 111111 و123456.'),
      h('label.qd-inv-field', {}, h('span', {}, 'الرمز الجديد'), a), h('label.qd-inv-field', {}, h('span', {}, 'تأكيد الرمز'), b), err,
      h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(null) } }, 'إلغاء'),
        h('button.qd-btn-primary', { type: 'button', on: { click: () => {
          if (!/^\d{6}$/.test(a.value)) { err.textContent = 'الرمز 6 أرقام.'; return; }
          if (a.value !== b.value) { err.textContent = 'الرمزان غير متطابقين.'; return; }
          close(a.value);
        } } }, 'احفظ الرمز'))]);
    a.focus();
  });
  if (!pin) return false;
  const ok = await run('pins.set', { pin }, { intent: 'pins.set' });
  if (ok) toast('حُفظ رمزك السري', { kind: 'success' });
  return Boolean(ok);
}

