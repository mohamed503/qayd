// المبيعات ← الطلبات والتوصيل (R6-8): النموذج المعتمد SUPERVISION/prototypes/R6-8-orders-delivery.html.
// لوحة بست مراحل بأعدادها (بانتظار التأكيد، محجوز، تجهيز، مع المندوب، راجع، مغلق)، وبطاقة الطلب: الزبون بالهاتف وواتساب،
// السطور، العربون وحركاته، الشحنة ورسمها ومن يدفعه وما يحصّله المندوب، وأزرار كل مرحلة.
// التجهيز بمسح الباركود سطراً بسطر (كل مسح أمر shipments.pack)، وكشف التسليم للمندوب يُطبع A4 بالتوقيعين،
// والتسليم الكامل والجزئي والاستبدال عند الباب ومحاولات التوصيل والفقد، واستلام الراجع بالمسح إلى مخزن الفحص ثم الفحص.
// كل كتابة أمر على الخادم، والمبالغ (الإجمالي والعربون والتحصيل) من قراءة الخادم لا من حساب الواجهة.
import { h, mount , skeleton } from '../dom.js';
import { list, command } from '../api.js';
import { hasAny, getState } from '../state.js';
import { registerPage } from '../router.js';
import { openDialog, confirmDialog } from '../components/dialog.js';
import { toast } from '../components/toast.js';
import { errorBox, unknownOutcomeNotice } from '../components/form.js';
import { reasonDialog, scanDialog } from '../components/doc-lines.js';
import { pickItems } from '../components/item-picker.js';
import { withSecondFactor } from '../components/second-factor.js';
import { printPurchaseDoc } from '../print-doc.js';
import { icon } from '../icons.js';
import { money, dateTime } from '../format.js';
import { base, loadWarehouses, loadAll, qty, num } from './inventory-common.js';
import { field, info, backTo } from './finance-common.js';
import { posError } from './pos-common.js';

export const STAGES = [['pending', 'بانتظار التأكيد', 'qd-chip-warn'], ['reserved', 'محجوز', 'qd-chip-info'], ['packing', 'تجهيز', 'qd-chip-info'],
  ['out', 'مع المندوب', 'qd-chip-accent'], ['returning', 'راجع', 'qd-chip-danger'], ['closed', 'مغلق', 'qd-chip-success']];
export const stageName = (s) => STAGES.find((x) => x[0] === s)?.[1] || s;
const stageChip = (s) => h(`span.qd-chip.${STAGES.find((x) => x[0] === s)?.[2] || ''}`, {}, stageName(s));
const SOURCE = { whatsapp: 'واتساب', facebook: 'فيسبوك', phone: 'هاتف', walk_in: 'في المحل', storefront: 'المتجر الإلكتروني', other: 'أخرى' };
const PAYER = { customer: 'الزبون', store: 'المحل (توصيل مجاني)', split: 'مناصفة (المحل يدعم جزءاً)' };
const CLOSE = { delivered: 'سُلِّم', picked_up: 'استُلم من المحل', cancelled: 'أُلغي', returned: 'رجع ولم يُسلَّم' };
const DEP_KIND = { received: 'قبض', refunded: 'رد', forfeited: 'مصادرة', applied: 'خُصم من الفاتورة', to_credit: 'حُوِّل رصيداً للزبون' };
const ATTEMPT = { no_answer: 'لم يرد على الهاتف', postponed: 'طلب التأجيل', refused: 'رفض الاستلام', wrong_address: 'عنوان خاطئ', delivered: 'سُلِّم', partial: 'تسليم جزئي' };
const SHIP = { created: 'قيد التجهيز', packed: 'جاهزة للكشف', out: 'مع المندوب', returning: 'راجعة', closed: 'مغلقة' };
const RESULT = { delivered: 'سُلِّمت كاملة', partial: 'سُلِّمت جزئياً', refused: 'رُفضت', lost: 'فُقدت', cancelled: 'أُلغيت' };
const DECISION = { sound: 'سليم: يعود للبيع', discounted: 'مخفَّض: يعود بقيمة أقل', scrap: 'تالف: يُشطب' };
const r3 = (n) => Math.round(Number(n) * 1000) / 1000;
const hashParam = (k) => new URLSearchParams((window.location.hash.split('?')[1]) || '').get(k);
const tel = (p) => (p ? h('span.qd-or-tel', { dir: 'ltr' }, p) : '—');

/** رسالة الخطأ: أسباب الطلبات من قائمة الكاشير، والتسلسلي في التجهيز له نصه. */
const TPL_ERR = {
  THREE_PL_WAREHOUSE_MISMATCH: 'مخزن هذا الطلب ليس مخزن شركة التوصيل. اختر مخزن الشركة عند إنشاء الطلب.',
  SERIAL_NOT_ALLOWED_3PL: 'الأصناف ذات الرقم التسلسلي غير مفعّلة لهذه الشركة. فعّلها من ملف الشركة أولاً.',
  USE_3PL_DISPATCH: 'هذه الشحنة تُجهَّز لدى شركة التوصيل لا هنا؛ استخدم «تأكيد خروج الشحنة» بدلاً من الباركود والكشف.',
  NOT_3PL_SHIPMENT: 'هذا الإجراء للشحنات المخزّنة لدى شركة التوصيل فقط.',
  THREE_PL_COMPANY_ONLY: 'خيار التخزين لدى شركة التوصيل متاح لشركات التوصيل فقط لا لمندوب المحل.',
  MODE_LOCKED: 'لا يمكن إلغاء وضع التخزين لدى الشركة بعد إنشاء مخازنها.',
};

export function orderError(e, { packing = false } = {}) {
  const why = e?.details?.reason;
  if (why && TPL_ERR[why]) return TPL_ERR[why];
  if (packing && why === 'SERIAL_REQUIRED') return 'الصنف تسلسلي: امسح الرقم التسلسلي للقطعة نفسها لا باركود الصنف.';
  if (e?.code === 'MFA_REQUIRED') return 'هذا الإجراء يلزمه دخول بالتحقق الثنائي. فعّله من «حسابي» ثم سجّل الدخول من جديد.';
  return posError(e);
}

/** أمر بنتيجة موحدة. mfa: يطلب تأكيد الهوية إن ردّ الخادم REAUTH_REQUIRED. */
export async function run(type, payload, msg, { mfa = false, quiet = false, expectedVersion, packing = false } = {}) {
  if (msg) mount(msg, []);
  const go = () => command(`${base()}/commands/${type}`, payload, { intent: `${type}:${payload.reservation || payload.shipment || payload.party || 'new'}:${JSON.stringify(payload).length}`, expectedVersion });
  const r = mfa ? await withSecondFactor(go) : await go();
  if (r.ok) return { ok: true, result: r.result?.result || r.result || {} };
  if (r.cancelled) return { ok: false, cancelled: true };
  if (r.unknown) {
    if (msg) mount(msg, unknownOutcomeNotice(r.retry, { onSuccess: () => toast('تمّت العملية.'), onError: (e) => mount(msg, errorBox(orderError(e))) }));
    else toast('لم تتأكد النتيجة. حدّث الصفحة قبل الإعادة.', { kind: 'error' });
    return { ok: false, unknown: true };
  }
  if (!quiet) { if (msg) mount(msg, errorBox(orderError(r.error, { packing }))); else toast(orderError(r.error, { packing }), { kind: 'error' }); }
  return { ok: false, error: r.error };
}

/** صوت المسح كما في الكاشير: نغمة قصيرة للمقبول ونغمتان منخفضتان للمرفوض. */
let ac = null;
function beep(ok) {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    ac = ac || new Ctx();
    const tone = (f, t0, dur) => {
      const o = ac.createOscillator();
      const g = ac.createGain();
      const c = ac.currentTime;
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, c + t0);
      g.gain.exponentialRampToValueAtTime(0.12, c + t0 + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, c + t0 + dur);
      o.connect(g).connect(ac.destination);
      o.start(c + t0);
      o.stop(c + t0 + dur + 0.03);
    };
    if (ok) tone(1320, 0, 0.08); else { tone(330, 0, 0.12); tone(247, 0.16, 0.18); }
  } catch { /* بلا صوت */ }
}

/** رابط واتساب برسالة جاهزة (تطبيق واتساب على الجهاز، لا موقع خارجي). */
function waLink(phone, text) {
  const d = String(phone || '').replace(/[^0-9]/g, '');
  if (!d) return null;
  return h('a.qd-or-wa', { href: `whatsapp://send?phone=${d}&text=${encodeURIComponent(text)}`, rel: 'noopener', 'aria-label': 'مراسلة الزبون على واتساب' }, 'واتساب');
}

const kv = (label, value, cls = '') => h(`div.qd-or-kv${cls}`, {}, h('span', {}, label), h('b', {}, value ?? '—'));
const sel = (options, onChange, aria) => h('select', { 'aria-label': aria, on: { change: (e) => onChange(e.target.value) } }, ...options);
const opt = (value, label, selected) => h('option', { value, selected: value === selected }, label);
const box = (title, ...kids) => h('section.qd-card.qd-or-box', {}, h('h3', {}, title), ...kids);

// ——— بيانات مشتركة ———
const cache = { companyId: null, branches: null, warehouses: null, treasuries: null, couriers: null, cities: null };
function syncCacheCompany() {
  const cid = getState().companyId || null;
  if (cache.companyId !== cid) {
    cache.companyId = cid;
    cache.branches = cache.warehouses = cache.treasuries = cache.couriers = cache.cities = null;
  }
}
const COURIER_PERMS = ['logistics.view', 'courier.manage', 'shipments.dispatch', 'shipments.deliver'];
const TREASURY_PERMS = ['reports.finance', 'treasury.count', 'bank.reconcile', 'courier.remittance.record', 'courier.remittance.settle', 'courier.remittance.resolve', 'logistics.settle'];

async function loadCouriers(force = false) {
  syncCacheCompany();
  if (!hasAny(COURIER_PERMS)) { cache.couriers = []; return cache.couriers; }
  if (cache.couriers && !force) return cache.couriers;
  cache.couriers = await list(`${base()}/couriers`).then((x) => x.items || []).catch(() => []);
  return cache.couriers;
}
export async function lookups(force = false) {
  syncCacheCompany();
  if (cache.branches && !force) return cache;
  const [b, w, t, k, c] = await Promise.all([
    hasAny(['branches.view']) ? loadAll('/branches').catch(() => []) : Promise.resolve(getState().branches || []),
    loadWarehouses().catch(() => []),
    hasAny(TREASURY_PERMS) ? loadAll('/treasuries').catch(() => []) : Promise.resolve([]),
    !hasAny(COURIER_PERMS) ? Promise.resolve([]) : (cache.couriers && !force ? Promise.resolve(cache.couriers) : list(`${base()}/couriers`).then((x) => x.items || []).catch(() => [])),
    list(`${base()}/cities`).then((x) => x.items || []).catch(() => []),
  ]);
  cache.branches = b.filter((x) => x.status !== 'inactive');
  cache.warehouses = w.filter((x) => x.status === 'active' && (x.kind === 'sales' || x.kind === 'central'));
  cache.treasuries = t.filter((x) => x.status === 'active');
  cache.couriers = k;
  cache.cities = c;
  return cache;
}
const whOf = (branch) => cache.warehouses.filter((w) => !w.home_branch_id || w.home_branch_id === branch);
/** خزائن القبض أو الرد في فرع الطلب: النقد من درج أو خزنة، والبطاقة من جهاز أو مصرف. */
const treasuriesFor = (branch, method) => cache.treasuries.filter((t) => t.branch_id === branch && (method === 'card' ? ['terminal', 'bank', 'wallet'].includes(t.kind) : ['drawer', 'safe'].includes(t.kind)));
const courierName = (id) => cache.couriers?.find((c) => c.id === id)?.name || '—';

registerPage('orders', (container) => {
  const can = {
    create: hasAny(['reservations.create']),
    confirm: hasAny(['reservations.confirm', 'reservations.create']),
    release: hasAny(['reservations.release']),
    deposit: hasAny(['reservations.take_deposit']),
    forfeit: hasAny(['reservations.forfeit_deposit']),
    pack: hasAny(['shipments.pack']),
    dispatch: hasAny(['shipments.dispatch']),
    deliver: hasAny(['shipments.deliver']),
    receive: hasAny(['shipments.receive_return']),
    loss: hasAny(['shipments.report_loss']),
    inspect: hasAny(['returns.inspect']),
    pickup: hasAny(['sales.create', 'sales.post']),
  };
  const page = h('div.qd-page.qd-or');
  const f = { stage: hashParam('stage') || 'pending', courier: hashParam('courier') || '', q: '' };
  let order = null;
  mount(container, page);

  // ——— اللوحة ———
  async function showBoard() {
    order = null;
    syncCacheCompany();
    const counts = h('div.qd-or-tabs', { role: 'tablist', 'aria-label': 'مراحل الطلب' });
    const cards = h('div.qd-or-kan', { 'aria-live': 'polite' }, skeleton(4));
    const more = h('div');
    const search = h('input', { type: 'search', placeholder: 'بحث برقم الطلب أو الزبون أو الهاتف أو المنطقة', 'aria-label': 'بحث', value: f.q,
      on: { change: (e) => { f.q = e.target.value.trim(); showBoard(); } } });
    const canCouriers = hasAny(COURIER_PERMS);
    const courierSel = canCouriers
      ? sel([opt('', 'كل المناديب', f.courier), ...(cache.couriers || []).map((c) => opt(c.id, c.name, f.courier))], (v) => { f.courier = v; showBoard(); }, 'المندوب')
      : null;
    if (canCouriers && !cache.couriers) {
      loadCouriers().then((cs) => mount(courierSel, [opt('', 'كل المناديب', f.courier), ...cs.map((c) => opt(c.id, c.name, f.courier))]));
    }
    mount(page, [
      h('div.qd-inv-head', {}, h('h1', {}, 'الطلبات والتوصيل'),
        h('div.qd-inv-wbtools', {}, can.dispatch ? h('button.qd-btn-secondary', { type: 'button', on: { click: () => manifestDialog() } }, icon('truck', { size: 16 }), ' كشف تسليم للمندوب') : null,
          can.create ? h('button.qd-btn-primary.qd-pi-headadd', { type: 'button', on: { click: () => newOrderDialog() } }, '+ طلب جديد') : null)),
      counts,
      h('div.qd-or-filters', {}, courierSel ? h('label.qd-or-flabel', {}, h('span.qd-muted', {}, 'المندوب'), courierSel) : null, search),
      cards, more,
      can.create ? h('button.qd-btn-primary.qd-coa-fab', { type: 'button', on: { click: () => newOrderDialog() } }, '+ طلب') : null,
    ]);
    list(`${base()}/order-counts`).then((b) => {
      const n = Object.fromEntries((b.items || []).map((x) => [x.id, x.count]));
      mount(counts, STAGES.map(([k, l]) => h(`button.qd-or-tab${f.stage === k ? '.qd-on' : ''}`, { type: 'button', role: 'tab', 'aria-selected': f.stage === k ? 'true' : 'false',
        on: { click: () => { f.stage = k; showBoard(); } } }, l, ' ', h('span.qd-or-n', {}, String(n[k] ?? 0)))));
    }).catch(() => mount(counts, STAGES.map(([k, l]) => h(`button.qd-or-tab${f.stage === k ? '.qd-on' : ''}`, { type: 'button', on: { click: () => { f.stage = k; showBoard(); } } }, l))));
    let rows = [];
    const load = async (after) => {
      try {
        const p = new URLSearchParams({ stage: f.stage });
        if (f.courier) p.set('courier', f.courier);
        if (f.q) p.set('q', f.q);
        const b = await list(`${base()}/orders?${p}`, { after });
        rows = rows.concat(b.items || []);
        mount(cards, rows.length ? rows.map(card) : [h('p.qd-muted', {}, 'لا طلبات في هذه المرحلة.')]);
        mount(more, b.next ? h('button.qd-btn-secondary.qd-load-more', { type: 'button', on: { click: () => load(b.next) } }, 'تحميل المزيد') : []);
      } catch (e) { mount(cards, errorBox(orderError(e))); }
    };
    load();
  }

  function card(o) {
    return h('button.qd-card.qd-or-card', { type: 'button', on: { click: () => openOrder(o.id) } },
      h('div.qd-or-r', {}, h('b.qd-code', { dir: 'ltr' }, o.number), h('span.qd-chip', {}, SOURCE[o.source] || o.source || '—')),
      h('div.qd-or-r', {}, h('b', {}, o.customer_name || '—'), tel(o.phone)),
      h('div.qd-or-r.qd-muted', {}, h('span', {}, o.fulfillment === 'pickup' ? 'يستلم من المحل' : [o.city, o.area].filter(Boolean).join(' · ') || '—')),
      h('div.qd-or-r', {}, h('span', {}, o.fulfillment === 'pickup' ? 'استلام من المحل' : (o.courier_name || 'بلا مندوب')), h('b', {}, money(o.total))),
      Number(o.deposit_balance) > 0 ? h('div.qd-or-r', {}, h('span.qd-chip.qd-chip-success', {}, `عربون ${money(o.deposit_balance)}`)) : null,
      Number(o.attempts) > 0 ? h('div.qd-or-r', {}, h('span.qd-chip.qd-chip-warn', {}, `محاولات: ${o.attempts}`)) : null,
      o.overdue ? h('div.qd-or-r', {}, h('span.qd-chip.qd-chip-danger', {}, 'تأخر رجوعه')) : null,
      o.close_reason ? h('div.qd-or-r', {}, h('span.qd-chip.qd-chip-success', {}, CLOSE[o.close_reason] || o.close_reason)) : null);
  }

  // ——— بطاقة الطلب ———
  async function openOrder(id) {
    await lookups();
    try { order = (await list(`${base()}/orders/${id}`)).sales_order; } catch (e) { toast(orderError(e), { kind: 'error' }); showBoard(); return; }
    paint();
  }
  const reload = () => openOrder(order.id);

  function paint() {
    const o = order;
    const msg = h('div');
    const idx = STAGES.findIndex((x) => x[0] === o.stage);
    const active = (o.shipments || []).filter((s) => s.status !== 'closed');
    const due = r3(Number(o.total) - Number(o.depositBalance));
    const flow = h('div.qd-or-flow', { 'aria-label': 'مسار الطلب' }, ...STAGES.map(([k, l], i) => h(`span${i < idx ? '.done' : i === idx ? '.cur' : ''}`, {}, l)));
    const lines = box('السطور', h('div.qd-table-wrap', {}, h('table.qd-table', {},
      h('thead', {}, h('tr', {}, ...['الصنف', 'الكمية', 'محجوز', 'لم يُشحن', 'السعر', 'المبلغ'].map((x) => h('th', {}, x)))),
      h('tbody', {}, ...(o.lines || []).map((l) => h('tr', {}, h('td', {}, l.name, l.label ? h('span.qd-muted', {}, ` · ${l.label}`) : null),
        h('td', {}, qty(l.qty)), h('td', {}, qty(l.held)), h('td', {}, qty(l.unshipped)), h('td', {}, money(l.price)), h('td', {}, money(Number(l.qty) * Number(l.price)))))))),
    Number(o.discount) ? kv('خصم الطلب', money(o.discount)) : null,
    kv('الإجمالي بعد الخصم', `${money(o.total)} د.ل`, '.qd-or-big'));
    const customer = box('الزبون', h('div.qd-or-r', {}, h('b', {}, o.customerName || '—'), tel(o.phone),
      waLink(o.phone, `طلبك رقم ${o.number} لدينا${Number(o.depositBalance) ? `، والعربون المقبوض ${money(o.depositBalance)} د.ل` : ''}، والمطلوب عند الاستلام ${money(due)} د.ل.`)),
    h('p.qd-muted', {}, o.fulfillment === 'pickup' ? 'يستلم من المحل' : [o.cityName, o.area, o.street, o.landmark].filter(Boolean).join(' · ') || 'بلا عنوان'),
    o.phone2 ? h('p.qd-muted', {}, 'هاتف ثانٍ: ', tel(o.phone2)) : null,
    h('p.qd-muted', {}, `المصدر: ${SOURCE[o.source] || o.source || '—'}${o.note ? ` · ${o.note}` : ''}`));
    const deposits = box('العربون', kv('رصيد العربون لهذا الطلب', `${money(o.depositBalance)} د.ل`),
      (o.deposits || []).length ? h('div.qd-table-wrap', {}, h('table.qd-table', {}, h('thead', {}, h('tr', {}, ...['الحركة', 'التاريخ', 'السند', 'المبلغ'].map((x) => h('th', {}, x)))),
        h('tbody', {}, ...o.deposits.map((d) => h('tr', {}, h('td', {}, DEP_KIND[d.kind] || d.kind, d.treasuryName ? h('span.qd-muted', {}, ` · ${d.treasuryName}`) : null),
          h('td', {}, dateTime(d.at)), h('td', {}, d.number ? h('span.qd-code', { dir: 'ltr' }, d.number) : '—'), h('td', {}, money(d.amount))))))) : h('p.qd-muted', {}, 'لا عربون.'),
      h('p.qd-muted', {}, 'العربون التزام على المحل (عربون الزبائن) لا إيراد، حتى يُسلَّم الطلب أو يُرد أو يُصادر.'));
    const ships = (o.shipments || []).filter((s) => s.result !== 'cancelled').map((s) => shipmentBox(s));
    const shipInfo = o.fulfillment === 'pickup' ? box('الاستلام', kv('الطريقة', 'من المحل'), kv('يدفعه عند الاستلام', `${money(due)} د.ل`),
      h('p.qd-muted', {}, 'تصدر فاتورة بيع عند التسليم في المحل، ويُخصم منها العربون.'))
      : !ships.length ? box('التوصيل', kv('المندوب', o.courierName || '—'), kv('رسم التوصيل', money(o.fee)), kv('يدفعه', PAYER[o.feePayer] || '—'),
        o.feePayer === 'split' ? kv('يتحمل المحل', money(o.storeShare)) : null, kv('يُسمح بفتح الطرد', o.allowOpen ? 'نعم' : 'لا'),
        h('p.qd-muted', {}, 'الشحنة تُنشأ عند «إلى التجهيز»، وما يحصّله المندوب يُحسب عندها.')) : null;
    const invoices = (o.invoices || []).length ? box('الفواتير', ...o.invoices.map((i) => h('div.qd-or-r', {}, h('span.qd-code', { dir: 'ltr' }, i.number), h('b', {}, money(i.total)),
      Number(i.deposit) ? h('span.qd-muted', {}, `عربون ${money(i.deposit)}`) : null, Number(i.cod) ? h('span.qd-muted', {}, `تحصيل ${money(i.cod)}`) : null))) : null;
    mount(page, [
      backTo('الطلبات والتوصيل', showBoard),
      h('div.qd-inv-head', {}, h('h1', {}, 'طلب ', h('span.qd-code', { dir: 'ltr' }, o.number), ' ', stageChip(o.stage),
        o.closeReason ? h('span.qd-chip.qd-chip-success', {}, ` ${CLOSE[o.closeReason] || o.closeReason}`) : null),
        h('div.qd-inv-wbtools', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => printOrder(o) } }, icon('printer', { size: 16 }), ' A4'))),
      flow, msg,
      h('div.qd-or-grid', {},
        h('div.qd-or-col', {}, customer, lines, ...active.filter((s) => ['created', 'packed'].includes(s.status)).map((s) => (s.mode === '3pl' ? tplDispatchBox(s, msg) : packingBox(s, msg))),
          h('div.qd-or-actions', {}, ...actions(o, active, msg))),
        h('div.qd-or-col', {}, deposits, shipInfo, ...ships, invoices)),
    ]);
  }

  function shipmentBox(s) {
    return box(`الشحنة ${s.number}`, h('div.qd-or-r', {}, h('span.qd-chip', {}, SHIP[s.status] || s.status),
      s.mode === '3pl' ? h('span.qd-chip.qd-chip-info', {}, 'تخزين لديها') : null,
      s.result ? h('span.qd-chip.qd-chip-success', {}, RESULT[s.result] || s.result) : null),
      kv('المندوب', courierName(s.courier)), kv('البوليصة', s.waybill || (s.mode === '3pl' ? 'تُكتب عند تأكيد خروج الشحنة' : 'تصدر مع الكشف')),
      s.externalRef ? kv('مرجع الشركة', s.externalRef) : null,
      s.manifestNumber ? h('div.qd-or-kv', {}, h('span', {}, 'كشف التسليم'), h('button.qd-link-btn', { type: 'button', on: { click: () => printManifest(s.manifest) } }, s.manifestNumber, ' ', icon('printer', { size: 14 }))) : null,
      kv('رسم التوصيل', money(s.fee)), Number(s.storeFee) ? kv('يتحمله المحل', money(s.storeFee)) : null,
      kv('يُسمح بفتح الطرد', s.allowOpen ? 'نعم' : 'لا'), kv('القيمة المصرَّح بها', money(s.declared)),
      h('div.qd-or-due', {}, h('span', {}, 'يحصّله المندوب من الزبون'), h('b', {}, `${money(s.cod)} د.ل`)),
      s.returnDueAt && s.status === 'returning' ? kv('يُستلم الراجع قبل', dateTime(s.returnDueAt)) : null,
      ['out', 'returning'].includes(s.status) || s.quarantine ? h('div.qd-table-wrap', {}, h('table.qd-table.qd-or-slines', {},
        h('thead', {}, h('tr', {}, ...['الصنف', 'المرسَل', 'سُلِّم', 'مع المندوب', 'رجع', 'فُحص'].map((x) => h('th', {}, x)))),
        h('tbody', {}, ...(s.lines || []).map((l) => h('tr', {}, h('td', {}, l.name || '—'), h('td', {}, qty(l.packed)), h('td', {}, qty(l.delivered)),
          h('td', {}, qty(l.withCourier)), h('td', {}, qty(l.received)), h('td', {}, qty(l.inspected))))))) : null,
      (s.attemptsLog || []).length ? h('div.qd-or-tl', {}, ...s.attemptsLog.map((a) => h('div', {}, h('b', {}, ATTEMPT[a.result] || a.result), a.note ? ` · ${a.note}` : '', h('div.qd-muted', {}, dateTime(a.at))))) : null);
  }

  function tplDispatchBox(s, msg) {
    const wb = h('input', { type: 'text', dir: 'ltr', maxlength: '80', placeholder: 'مثال: VNX-2026-001', 'aria-label': 'رقم البوليصة' });
    const ext = h('input', { type: 'text', dir: 'ltr', maxlength: '80', placeholder: 'اختياري', 'aria-label': 'مرجع الشركة' });
    return box(`إخراج الشحنة من عند الشركة · ${s.number}`,
      h('p.qd-muted', {}, 'البضاعة موجودة عند شركة التوصيل وهي من تجهّزها. أدخل رقم البوليصة إن وُجد ثم أكّد خروج الشحنة لتتحول إلى «مع المندوب».'),
      h('div.qd-or-two', {}, field('رقم البوليصة (اختياري)', wb), field('مرجع الشركة (اختياري)', ext)),
      h('div.qd-or-actions', {},
        can.pack || can.dispatch ? h('button.qd-btn-secondary', { type: 'button', on: { click: async () => {
          if (!(await confirmDialog({ title: 'إلغاء الشحنة؟', message: 'يعود الطلب إلى «محجوز» بمخزونه، ويمكن إعادة الشحن لاحقاً.', confirmLabel: 'ألغِ الشحنة', danger: true }))) return;
          if ((await run('shipments.cancel', { shipment: s.id }, msg)).ok) reload();
        } } }, 'ألغِ الشحنة') : null,
        can.dispatch ? h('button.qd-btn-primary', { type: 'button', on: { click: async () => {
          const p = { shipment: s.id, ...(wb.value.trim() ? { waybill: wb.value.trim() } : {}), ...(ext.value.trim() ? { external_ref: ext.value.trim() } : {}) };
          if ((await run('shipments.dispatch_tpl', p, msg)).ok) { toast('خرجت الشحنة من عند الشركة وصارت مع المندوب', { kind: 'success' }); reload(); }
        } } }, 'تأكيد خروج الشحنة') : null));
  }

  function packingBox(s, msg) {
    const input = h('input.qd-or-scan', { type: 'text', dir: 'ltr', autocomplete: 'off', placeholder: 'امسح باركود الصنف أو رقمه التسلسلي', 'aria-label': 'مسح للتجهيز', disabled: !can.pack });
    const scan = async () => {
      const code = input.value.trim();
      if (!code) return;
      input.value = '';
      const r = await run('shipments.pack', { shipment: s.id, scans: [code] }, msg, { packing: true });
      beep(r.ok);
      if (r.ok) { await reload(); page.querySelector('.qd-or-scan')?.focus(); } else input.focus();
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); scan(); } });
    setTimeout(() => { if (document.activeElement === document.body || !document.activeElement) input.focus(); }, 50);
    const done = (s.lines || []).every((l) => Number(l.packed) >= Number(l.qty));
    return box(`التجهيز بالباركود · ${s.number}`,
      h('div.qd-sr-findrow', {}, input, h('button.qd-btn-secondary', { type: 'button', disabled: !can.pack, on: { click: scan } }, 'امسح')),
      ...(s.lines || []).map((l) => {
        const ok = Number(l.packed) >= Number(l.qty);
        return h(`div.qd-or-scanline${ok ? '.done' : ''}`, {}, h('span.qd-or-tick', {}, ok ? '✓' : qty(l.packed)), h('span.qd-inv-grow', {}, l.name || '—'),
          h('b', {}, `${qty(l.packed)}/${qty(l.qty)}`));
      }),
      h('p.qd-muted', {}, done ? 'اكتمل التجهيز: الشحنة جاهزة لكشف التسليم.' : 'امسح كل قطعة. الصنف الذي ليس في الطلب يُرفض بصوت تنبيه، ولا تدخل الشحنة الكشف حتى تكتمل كل السطور.'),
      h('div.qd-or-actions', {},
        Number((s.lines || []).reduce((a, l) => a + Number(l.packed), 0)) > 0 && can.pack ? h('button.qd-btn-secondary', { type: 'button', on: { click: async () => {
          if (!(await confirmDialog({ title: 'إفراغ التجهيز؟', message: 'تعود القطع إلى الرف ويبدأ المسح من جديد.', confirmLabel: 'أفرغ' }))) return;
          if ((await run('shipments.unpack', { shipment: s.id }, msg)).ok) reload();
        } } }, 'أفرغ التجهيز') : null,
        can.pack || can.dispatch ? h('button.qd-btn-secondary', { type: 'button', on: { click: async () => {
          if (!(await confirmDialog({ title: 'إلغاء الشحنة؟', message: 'يعود الطلب إلى «محجوز» بمخزونه، ويمكن تجهيزه من جديد.', confirmLabel: 'ألغِ الشحنة', danger: true }))) return;
          if ((await run('shipments.cancel', { shipment: s.id }, msg)).ok) reload();
        } } }, 'ألغِ الشحنة') : null,
        done && can.dispatch ? h('button.qd-btn-primary', { type: 'button', on: { click: () => manifestDialog(s.courier) } }, 'كشف تسليم للمندوب') : null));
  }

  function actions(o, active, msg) {
    const b = (label, fn, primary = false) => h(primary ? 'button.qd-btn-primary' : 'button.qd-btn-secondary', { type: 'button', on: { click: fn } }, label);
    const dep = Number(o.depositBalance) > 0;
    const out = active.filter((s) => s.status === 'out');
    const back = active.filter((s) => s.status === 'returning');
    const a = [];
    if (o.stage === 'pending') {
      if (can.confirm) a.push(b('أكّد واحجز المخزون', async () => { if ((await run('reservations.confirm', { reservation: o.id }, msg)).ok) { toast('حُجزت الكميات للطلب', { kind: 'success' }); reload(); } }, true));
      if (can.deposit) a.push(b('اقبض عربوناً', () => depositDialog(o)));
      if (can.create) a.push(b('عدّل', () => editDialog(o)));
    }
    if (o.stage === 'reserved') {
      if (o.fulfillment === 'pickup') { if (can.pickup) a.push(b('سلّم في المحل وأصدر الفاتورة', () => pickupDialog(o), true)); } else if (can.pack || can.dispatch) a.push(b(o.courierMode === '3pl' ? 'تجهيز لدى الشركة' : 'إلى التجهيز', () => toPacking(o, msg), true));
      if (can.deposit) a.push(b('اقبض عربوناً', () => depositDialog(o)));
      if (can.create) a.push(b('عدّل', () => editDialog(o)));
      if (dep && can.release) a.push(b('رد العربون', () => refundDialog(o)));
      if (dep && can.forfeit) a.push(b('صادر العربون', () => forfeitDialog(o)));
    }
    for (const s of out) {
      if (can.deliver) {
        a.push(b(out.length > 1 ? `سُلِّم كاملاً · ${s.number}` : 'سُلِّم كاملاً', () => deliverDialog(o, s, 'full'), true));
        a.push(b('تسليم جزئي عند الباب', () => deliverDialog(o, s, 'partial')));
        a.push(b('استبدال عند الباب', () => deliverDialog(o, s, 'swap')));
        a.push(b('سجّل محاولة', () => attemptDialog(s)));
        a.push(b('يرجع مع المندوب', () => returningDialog(s)));
      }
      if (can.loss) a.push(b('أبلغ عن فقد', () => lossDialog(s)));
    }
    for (const s of back) {
      const pending = (s.lines || []).some((l) => Number(l.withCourier) > 0);
      if (pending && can.receive) a.push(b(`استلم الراجع إلى الفحص${back.length > 1 ? ` · ${s.number}` : ''}`, () => receiveDialog(s), true));
      if (pending && can.loss) a.push(b('أبلغ عن فقد', () => lossDialog(s)));
    }
    for (const s of (o.shipments || []).filter((x) => x.quarantine)) {
      for (const l of (s.lines || []).filter((x) => Number(x.received) - Number(x.inspected) > 0)) {
        if (can.inspect) a.push(b(`افحص ${l.name || ''} (${qty(Number(l.received) - Number(l.inspected))})`, () => inspectDialog(s, l)));
      }
    }
    if (dep && o.stage !== 'closed' && !active.length && can.release && o.stage !== 'reserved') a.push(b('العربون الزائد وإغلاق الطلب', () => closeDialog(o, 'excess'), true));
    if (['pending', 'reserved'].includes(o.stage) && can.release) a.push(b('ألغِ الطلب', () => closeDialog(o, 'cancel')));
    return a.length ? a : [h('p.qd-muted', {}, o.stage === 'closed' ? 'الطلب مغلق.' : 'لا إجراء متاح لك في هذه المرحلة.')];
  }

  async function toPacking(o, msg) {
    let k = o.courier;
    if (!k) {
      k = await openDialog((panel, close) => {
        let v = cache.couriers.find((c) => c.status === 'active')?.id || '';
        mount(panel, [h('h2', {}, 'اختر المندوب'), field('المندوب أو شركة التوصيل', sel(cache.couriers.filter((c) => c.status === 'active').map((c) => opt(c.id, c.name, v)), (x) => { v = x; }, 'المندوب')),
          h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'إلغاء'), h('button.qd-btn-primary', { type: 'button', on: { click: () => close(v) } }, 'إلى التجهيز'))]);
      });
      if (!k) return;
    }
    const r = await run('shipments.create', { reservation: o.id, courier: k }, msg);
    if (r.ok) {
      const is3pl = cache.couriers.find((c) => c.id === k)?.mode === '3pl';
      toast(is3pl ? 'أُنشئت الشحنة: أكّد خروجها الآن من عند الشركة' : 'أُنشئت الشحنة: امسح القطع للتجهيز', { kind: 'success' });
      reload();
    }
  }

  // ——— النوافذ ———
  async function depositDialog(o) {
    const ok = await openDialog((panel, close) => {
      const msg = h('div');
      const s = { amount: '', method: 'cash', treasury: '' };
      const paint = () => {
        const ts = treasuriesFor(o.branch, s.method);
        if (!ts.some((t) => t.id === s.treasury)) s.treasury = ts[0]?.id || '';
        mount(panel, [h('h2', {}, `قبض عربون · ${o.number}`), msg, kv('إجمالي الطلب', money(o.total)), kv('عربون سابق', money(o.depositBalance)),
          field('المبلغ (د.ل)', h('input', { inputmode: 'decimal', dir: 'ltr', value: s.amount, 'aria-label': 'مبلغ العربون', on: { input: (e) => { s.amount = e.target.value; } } })),
          field('الطريقة', sel([opt('cash', 'نقداً', s.method), opt('card', 'بطاقة أو تحويل', s.method)], (v) => { s.method = v; paint(); }, 'الطريقة')),
          field('استُلم في', sel(ts.length ? ts.map((t) => opt(t.id, t.name, s.treasury)) : [opt('', 'لا خزينة مناسبة في فرع الطلب', '')], (v) => { s.treasury = v; }, 'الخزينة')),
          h('p.qd-muted', {}, 'القيد: من الخزينة المختارة إلى «عربون الزبائن». ويُطبع سند قبض العربون.'),
          h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'إلغاء'),
            h('button.qd-btn-primary', { type: 'button', on: { click: async () => {
              const a = num(s.amount);
              if (!(a > 0)) { mount(msg, errorBox('اكتب مبلغ العربون.')); return; }
              if (!s.treasury) { mount(msg, errorBox('اختر الخزينة.')); return; }
              const r = await run('orders.take_deposit', { reservation: o.id, amount: a, method: s.method, treasury: s.treasury }, msg);
              if (r.ok) close(r.result.id);
            } } }, 'اقبض واطبع السند'))]);
      };
      paint();
    });
    if (!ok) return;
    toast('قُبض العربون', { kind: 'success' });
    await reload();
    const d = (order.deposits || []).find((x) => x.id === ok);
    if (d) printDeposit(order, d);
  }

  async function refundDialog(o) {
    const done = await openDialog((panel, close) => {
      const msg = h('div');
      const s = { amount: String(Number(o.depositBalance)), method: 'cash', treasury: '', reason: '' };
      const paint = () => {
        const ts = treasuriesFor(o.branch, s.method);
        if (!ts.some((t) => t.id === s.treasury)) s.treasury = ts[0]?.id || '';
        mount(panel, [h('h2', {}, 'رد العربون'), msg, kv('رصيد العربون', money(o.depositBalance)),
          field('يُرد للزبون (د.ل)', h('input', { inputmode: 'decimal', dir: 'ltr', value: s.amount, 'aria-label': 'مبلغ الرد', on: { input: (e) => { s.amount = e.target.value; } } })),
          field('الطريقة', sel([opt('cash', 'نقداً', s.method), opt('card', 'بطاقة أو تحويل', s.method)], (v) => { s.method = v; paint(); }, 'الطريقة')),
          field('يُرد من', sel(ts.map((t) => opt(t.id, t.name, s.treasury)), (v) => { s.treasury = v; }, 'الخزينة')),
          field('السبب', h('input', { value: s.reason, maxlength: '300', 'aria-label': 'السبب', on: { input: (e) => { s.reason = e.target.value; } } })),
          h('p.qd-muted', {}, 'الرد فوق سقف صلاحيتك يُرفض، ويرده من يملك سقفاً أعلى.'),
          h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'إلغاء'),
            h('button.qd-btn-primary', { type: 'button', on: { click: async () => {
              const a = num(s.amount);
              if (!(a > 0) || a > Number(o.depositBalance)) { mount(msg, errorBox(`المبلغ بين 0 و${money(o.depositBalance)}.`)); return; }
              if (s.reason.trim().length < 3) { mount(msg, errorBox('اكتب السبب (3 أحرف على الأقل).')); return; }
              if ((await run('orders.refund_deposit', { reservation: o.id, amount: a, method: s.method, treasury: s.treasury, reason: s.reason.trim() }, msg)).ok) close(true);
            } } }, 'رد'))]);
      };
      paint();
    });
    if (done) { toast('رُدّ العربون', { kind: 'success' }); reload(); }
  }

  async function forfeitDialog(o) {
    const done = await openDialog((panel, close) => {
      const msg = h('div');
      const s = { amount: String(Number(o.depositBalance)), reason: '' };
      mount(panel, [h('h2', {}, 'مصادرة العربون'), msg,
        h('div.qd-sr-banner.warn', {}, 'حسب سياسة الحجز المحفوظة على الطلب: بعد انتهاء مهلة الحجز أو رفض الزبون الاستلام. المصادرة الجزئية تُرد بقيتها للزبون.'),
        kv('رصيد العربون', money(o.depositBalance)),
        field('المبلغ المصادَر (د.ل)', h('input', { inputmode: 'decimal', dir: 'ltr', value: s.amount, 'aria-label': 'المبلغ المصادر', on: { input: (e) => { s.amount = e.target.value; } } })),
        field('السبب', h('input', { maxlength: '300', 'aria-label': 'السبب', on: { input: (e) => { s.reason = e.target.value; } } })),
        h('p.qd-muted', {}, 'القيد: من «عربون الزبائن» إلى «إيراد مصادرة العربون». يلزمه تأكيد هويتك.'),
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'إلغاء'),
          h('button.qd-btn-danger', { type: 'button', on: { click: async () => {
            const a = num(s.amount);
            if (!(a > 0) || a > Number(o.depositBalance)) { mount(msg, errorBox(`المبلغ بين 0 و${money(o.depositBalance)}.`)); return; }
            if (s.reason.trim().length < 3) { mount(msg, errorBox('اكتب السبب (3 أحرف على الأقل).')); return; }
            const treasury = treasuriesFor(o.branch, 'cash')[0]?.id;
            const p = { reservation: o.id, amount: a, reason: s.reason.trim(), ...(a < Number(o.depositBalance) && treasury ? { method: 'cash', treasury } : {}) };
            if ((await run('orders.forfeit_deposit', p, msg, { mfa: true })).ok) close(true);
          } } }, 'صادر'))]);
    });
    if (done) { toast('صودر العربون', { kind: 'success' }); reload(); }
  }

  async function closeDialog(o, mode) {
    const dep = Number(o.depositBalance) > 0;
    const done = await openDialog((panel, close) => {
      const msg = h('div');
      const s = { deposit: 'credit', method: 'cash', treasury: '', reason: '' };
      const paint = () => {
        const ts = treasuriesFor(o.branch, s.method);
        if (!ts.some((t) => t.id === s.treasury)) s.treasury = ts[0]?.id || '';
        mount(panel, [h('h2', {}, mode === 'cancel' ? 'إلغاء الطلب' : 'العربون الزائد وإغلاق الطلب'), msg,
          h('p.qd-muted', {}, mode === 'cancel' ? 'يتحرر حجز المخزون ويُغلق الطلب.' : 'لا شيء باقٍ على الطلب إلا العربون الزائد عن المسلَّم.'),
          dep ? kv('العربون على الطلب', money(o.depositBalance)) : null,
          dep ? h('div.qd-sr-dec', { role: 'radiogroup', 'aria-label': 'مصير العربون' }, ...[['credit', 'يُحوَّل رصيداً دائناً للزبون (يستعمله في شراء قادم)'], ['refund', 'يُرد للزبون الآن']].map(([k, l]) =>
            h(`label.qp-radio${s.deposit === k ? '.on' : ''}`, {}, h('input', { type: 'radio', name: 'qd-or-dep', value: k, checked: s.deposit === k, on: { change: () => { s.deposit = k; paint(); } } }), h('span', {}, l)))) : null,
          dep && s.deposit === 'refund' ? field('الطريقة', sel([opt('cash', 'نقداً', s.method), opt('card', 'بطاقة أو تحويل', s.method)], (v) => { s.method = v; paint(); }, 'الطريقة')) : null,
          dep && s.deposit === 'refund' ? field('يُرد من', sel(ts.map((t) => opt(t.id, t.name, s.treasury)), (v) => { s.treasury = v; }, 'الخزينة')) : null,
          field('السبب', h('input', { value: s.reason, maxlength: '300', 'aria-label': 'السبب', on: { input: (e) => { s.reason = e.target.value; } } })),
          h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'رجوع'),
            h(mode === 'cancel' ? 'button.qd-btn-danger' : 'button.qd-btn-primary', { type: 'button', on: { click: async () => {
              if (s.reason.trim().length < 3) { mount(msg, errorBox('اكتب السبب (3 أحرف على الأقل).')); return; }
              const p = { reservation: o.id, reason: s.reason.trim(), ...(dep ? { deposit: s.deposit } : {}), ...(dep && s.deposit === 'refund' ? { method: s.method, treasury: s.treasury } : {}) };
              if ((await run('orders.close', p, msg)).ok) close(true);
            } } }, mode === 'cancel' ? 'ألغِ الطلب' : 'أغلق الطلب'))]);
      };
      paint();
    });
    if (done) { toast(mode === 'cancel' ? 'أُلغي الطلب وتحرر الحجز' : 'أُغلق الطلب', { kind: 'success' }); reload(); }
  }

  async function pickupDialog(o) {
    const due = r3(Number(o.total) - Number(o.depositBalance));
    const serialLines = (o.lines || []).filter((l) => l.tracking === 'serial');
    const done = await openDialog((panel, close) => {
      const msg = h('div');
      const s = { cash: String(due), card: '', cashT: treasuriesFor(o.branch, 'cash')[0]?.id || '', cardT: treasuriesFor(o.branch, 'card')[0]?.id || '', serials: {} };
      const paint = () => mount(panel, [h('h2', {}, 'تسليم في المحل'), msg, kv('إجمالي الطلب', money(o.total)), Number(o.depositBalance) ? kv('يُخصم من العربون', money(Math.min(Number(o.depositBalance), Number(o.total)))) : null,
        h('div.qd-or-due', {}, h('span', {}, 'يدفعه الآن'), h('b', {}, `${money(Math.max(0, due))} د.ل`)),
        field('نقداً (د.ل)', h('input', { inputmode: 'decimal', dir: 'ltr', value: s.cash, 'aria-label': 'المدفوع نقداً', on: { input: (e) => { s.cash = e.target.value; } } })),
        field('خزينة النقد', sel(treasuriesFor(o.branch, 'cash').map((t) => opt(t.id, t.name, s.cashT)), (v) => { s.cashT = v; }, 'خزينة النقد')),
        field('بطاقة (د.ل)', h('input', { inputmode: 'decimal', dir: 'ltr', value: s.card, 'aria-label': 'المدفوع بالبطاقة', on: { input: (e) => { s.card = e.target.value; } } })),
        field('خزينة البطاقة', sel([opt('', '—', s.cardT), ...treasuriesFor(o.branch, 'card').map((t) => opt(t.id, t.name, s.cardT))], (v) => { s.cardT = v; }, 'خزينة البطاقة')),
        ...serialLines.map((l) => h('div.qd-or-r', {}, h('span', {}, `${l.name}: ${(s.serials[l.line] || []).length}/${qty(l.qty)} رقم تسلسلي`),
          h('button.qd-btn-secondary', { type: 'button', on: { click: async () => { const v = await scanDialog({ title: `أرقام ${l.name}`, need: Number(l.qty), initial: s.serials[l.line] || [] }); if (v) { s.serials[l.line] = v; paint(); } } } }, 'الأرقام التسلسلية'))),
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'إلغاء'),
          h('button.qd-btn-primary', { type: 'button', on: { click: async () => {
            const cash = num(s.cash) || 0;
            const card = num(s.card) || 0;
            if (r3(cash + card) !== Math.max(0, due)) { mount(msg, errorBox(`المدفوع يساوي ${money(Math.max(0, due))} د.ل بالضبط.`)); return; }
            const pay = { ...(cash ? { cash, cash_treasury: s.cashT } : {}), ...(card ? { card, card_treasury: s.cardT } : {}) };
            const p = { reservation: o.id, ...(Object.keys(pay).length ? { pay } : {}),
              ...(serialLines.length ? { serials: serialLines.map((l) => ({ line: l.line, serials: s.serials[l.line] || [] })) } : {}) };
            if ((await run('sales.pickup', p, msg)).ok) close(true);
          } } }, 'سلّم وأصدر الفاتورة'))]);
      paint();
    });
    if (done) { toast('سُلِّم الطلب وصدرت الفاتورة', { kind: 'success' }); reload(); }
  }

  async function deliverDialog(o, s, mode) {
    const serialLines = (s.lines || []).filter((l) => (o.lines || []).find((x) => x.line === l.orderLine)?.tracking === 'serial');
    const done = await openDialog((panel, close) => {
      panel.parentElement?.classList.add('qp-wide-dlg');
      const msg = h('div');
      const st = { take: Object.fromEntries((s.lines || []).map((l) => [l.line, mode === 'partial' ? 0 : Number(l.withCourier)])), credit: '', note: '', serials: {} };
      const value = () => r3((s.lines || []).reduce((a, l) => a + Number(st.take[l.line] || 0) * Number(l.price), 0));
      const paint = () => mount(panel, [h('h2', {}, mode === 'full' ? 'سُلِّم كاملاً' : mode === 'partial' ? 'تسليم جزئي عند الباب' : 'استبدال عند الباب'), msg,
        mode === 'swap' ? h('div.qd-sr-banner.warn', {}, 'الاستبدال: سجّل مرتجع القطعة القديمة من «مرتجع المبيعات» رصيداً للزبون، ثم سلّم الجديدة هنا واخصم الرصيد من التحصيل، فلا يكون التحصيل سالباً.') : null,
        mode === 'full' ? h('div.qd-or-due', {}, h('span', {}, 'يحصّله المندوب'), h('b', {}, `${money(s.cod)} د.ل`)) : null,
        mode !== 'full' ? h('div.qd-table-wrap', {}, h('table.qd-table', {}, h('thead', {}, h('tr', {}, ...['الصنف', 'مع المندوب', 'أخذه الزبون', 'يرجع'].map((x) => h('th', {}, x)))),
          h('tbody', {}, ...(s.lines || []).map((l) => h('tr', {}, h('td', {}, l.name || '—'), h('td', {}, qty(l.withCourier)),
            h('td', {}, h('span.qd-or-stepper', {}, h('button', { type: 'button', 'aria-label': `أنقص ${l.name}`, on: { click: () => { st.take[l.line] = Math.max(0, Number(st.take[l.line]) - 1); paint(); } } }, '−'),
              h('b', {}, qty(st.take[l.line])), h('button', { type: 'button', 'aria-label': `زد ${l.name}`, on: { click: () => { st.take[l.line] = Math.min(Number(l.withCourier), Number(st.take[l.line]) + 1); paint(); } } }, '+'))),
            h('td', {}, qty(Number(l.withCourier) - Number(st.take[l.line]))))))))
          : null,
        mode !== 'full' ? kv('قيمة المسلَّم قبل نصيبه من الخصم والعربون', money(value())) : null,
        mode !== 'full' ? h('p.qd-muted', {}, 'الإيراد بقدر المسلَّم فقط، ونصيبه من خصم الطلب بالنسبة، والعربون يُخصم منه. الباقي يرجع مع المندوب حتى يُستلم بالمسح إلى الفحص.') : null,
        ...(mode !== 'full' ? serialLines.filter((l) => Number(st.take[l.line]) > 0) : []).map((l) => h('div.qd-or-r', {}, h('span', {}, `${l.name}: ${(st.serials[l.line] || []).length}/${qty(st.take[l.line])} رقم`),
          h('button.qd-btn-secondary', { type: 'button', on: { click: async () => { const v = await scanDialog({ title: `أرقام ${l.name} المسلَّمة`, need: Number(st.take[l.line]), initial: st.serials[l.line] || [] }); if (v) { st.serials[l.line] = v; paint(); } } } }, 'الأرقام التسلسلية'))),
        mode !== 'partial' ? field('يُخصم من رصيد الزبون الدائن (د.ل)', h('input', { inputmode: 'decimal', dir: 'ltr', value: st.credit, placeholder: '0', 'aria-label': 'من رصيد الزبون', on: { input: (e) => { st.credit = e.target.value; } } })) : null,
        field('ملاحظة', h('input', { maxlength: '300', value: st.note, 'aria-label': 'ملاحظة', on: { input: (e) => { st.note = e.target.value; } } })),
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'إلغاء'),
          h('button.qd-btn-primary', { type: 'button', on: { click: async () => {
            const p = { shipment: s.id };
            if (mode !== 'full') {
              const ls = (s.lines || []).filter((l) => Number(st.take[l.line]) > 0);
              if (!ls.length) { mount(msg, errorBox('حدّد ما أخذه الزبون.')); return; }
              p.lines = ls.map((l) => ({ line: l.line, qty: Number(st.take[l.line]), ...(st.serials[l.line] ? { serials: st.serials[l.line] } : {}) }));
            }
            const credit = num(st.credit);
            if (credit > 0) p.store_credit = credit;
            if (st.note.trim()) p.note = st.note.trim();
            if ((await run('shipments.deliver', p, msg)).ok) close(true);
          } } }, mode === 'full' ? 'اعتمد التسليم' : 'اعتمد التسليم الجزئي'))]);
      paint();
    });
    if (done) { toast('سُجّل التسليم وصدرت الفاتورة، وزادت عهدة المندوب بما حصّله', { kind: 'success' }); reload(); }
  }

  async function attemptDialog(s) {
    const done = await openDialog((panel, close) => {
      const msg = h('div');
      const st = { result: 'no_answer', note: '' };
      mount(panel, [h('h2', {}, 'محاولة توصيل'), msg,
        field('النتيجة', sel(['no_answer', 'postponed', 'refused', 'wrong_address'].map((k) => opt(k, ATTEMPT[k], st.result)), (v) => { st.result = v; }, 'النتيجة')),
        field('ملاحظة', h('input', { maxlength: '300', 'aria-label': 'ملاحظة', on: { input: (e) => { st.note = e.target.value; } } })),
        h('p.qd-muted', {}, 'تبلغ المحاولات حدها في سياسة الطلبات فيرجع الطرد مع المندوب.'),
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'إلغاء'),
          h('button.qd-btn-primary', { type: 'button', on: { click: async () => {
            if ((await run('shipments.record_attempt', { shipment: s.id, result: st.result, ...(st.note.trim() ? { note: st.note.trim() } : {}) }, msg)).ok) close(true);
          } } }, 'سجّل'))]);
    });
    if (done) { toast('سُجّلت المحاولة', { kind: 'success' }); reload(); }
  }

  async function returningDialog(s) {
    const done = await openDialog((panel, close) => {
      const msg = h('div');
      const st = { reason: '', fee: false };
      mount(panel, [h('h2', {}, 'الطرد يرجع مع المندوب'), msg, h('p.qd-muted', {}, 'يبقى «راجعاً في الطريق» حتى يُستلم بالمسح إلى مخزن الفحص.'),
        field('السبب', h('input', { maxlength: '300', 'aria-label': 'السبب', on: { input: (e) => { st.reason = e.target.value; } } })),
        h('label.qd-or-check', {}, h('input', { type: 'checkbox', on: { change: (e) => { st.fee = e.target.checked; } } }), ' يُحمَّل المحل رسم الرفض للمندوب'),
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'إلغاء'),
          h('button.qd-btn-primary', { type: 'button', on: { click: async () => {
            if (st.reason.trim().length < 3) { mount(msg, errorBox('اكتب السبب (3 أحرف على الأقل).')); return; }
            if ((await run('shipments.mark_returning', { shipment: s.id, reason: st.reason.trim(), refusal_fee: st.fee }, msg)).ok) close(true);
          } } }, 'سجّل الرجوع'))]);
    });
    if (done) { toast('الطرد راجع مع المندوب', { kind: 'success' }); reload(); }
  }

  async function lossDialog(s) {
    const done = await openDialog((panel, close) => {
      const msg = h('div');
      const st = { reason: '', ack: false };
      mount(panel, [h('h2', {}, 'إبلاغ عن فقد'), msg,
        h('div.qd-sr-banner.warn', {}, 'ما مع المندوب يُشطب من مخزنه. إن كان المندوب مسؤولاً عن الفقد في ملفه وأقر به تصير قيمته مطالبة عليه، وإلا فخسارة على المحل.'),
        field('السبب', h('input', { maxlength: '300', 'aria-label': 'السبب', on: { input: (e) => { st.reason = e.target.value; } } })),
        h('label.qd-or-check', {}, h('input', { type: 'checkbox', on: { change: (e) => { st.ack = e.target.checked; } } }), ' المندوب يقر بالفقد'),
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'إلغاء'),
          h('button.qd-btn-danger', { type: 'button', on: { click: async () => {
            if (st.reason.trim().length < 3) { mount(msg, errorBox('اكتب السبب (3 أحرف على الأقل).')); return; }
            if ((await run('shipments.report_loss', { shipment: s.id, reason: st.reason.trim(), acknowledged: st.ack }, msg, { mfa: true })).ok) close(true);
          } } }, 'سجّل الفقد'))]);
    });
    if (done) { toast('سُجّل الفقد', { kind: 'success' }); reload(); }
  }

  async function receiveDialog(s) {
    const pend = (s.lines || []).filter((l) => Number(l.withCourier) > 0);
    if (s.mode === '3pl') {
      const done = await openDialog((panel, close) => {
        panel.parentElement?.classList.add('qp-wide-dlg');
        const msg = h('div');
        const st = Object.fromEntries(pend.map((l) => [l.line, Number(l.withCourier)]));
        const paint = () => mount(panel, [h('h2', {}, `استلام راجع لدى الشركة · ${s.number}`), msg,
          h('p.qd-muted', {}, 'تُقيَّد القطع الراجعة في «فحص راجع الشركة» بتكلفتها، ولا تعود لمخزونك المتاح للبيع عندها قبل الفحص.'),
          h('div.qd-table-wrap', {}, h('table.qd-table', {}, h('thead', {}, h('tr', {}, ...['الصنف', 'مع المندوب', 'الكمية الراجعة'].map((x) => h('th', {}, x)))),
            h('tbody', {}, ...pend.map((l) => h('tr', {}, h('td', {}, l.name || '—'), h('td', {}, qty(l.withCourier)),
              h('td', {}, h('span.qd-or-stepper', {},
                h('button', { type: 'button', 'aria-label': `أنقص ${l.name}`, on: { click: () => { st[l.line] = Math.max(0, Number(st[l.line]) - 1); paint(); } } }, '−'),
                h('b', {}, qty(st[l.line])),
                h('button', { type: 'button', 'aria-label': `زد ${l.name}`, on: { click: () => { st[l.line] = Math.min(Number(l.withCourier), Number(st[l.line]) + 1); paint(); } } }, '+')))))))),
          h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'إلغاء'),
            h('button.qd-btn-primary', { type: 'button', on: { click: async () => {
              const lines = pend.filter((l) => Number(st[l.line]) > 0).map((l) => ({ line: l.line, qty: Number(st[l.line]) }));
              if (!lines.length) { mount(msg, errorBox('حدّد الكمية الراجعة أولاً.')); return; }
              if ((await run('shipments.receive_return', { shipment: s.id, lines }, msg)).ok) close(true);
            } } }, 'تأكيد استلام الراجع للفحص'))]);
        paint();
      });
      if (done) { toast('استُلم الراجع إلى فحص الشركة: افحصه الآن', { kind: 'success' }); reload(); }
      return;
    }
    const done = await openDialog((panel, close) => {
      panel.parentElement?.classList.add('qp-wide-dlg');
      const msg = h('div');
      const scans = [];
      const input = h('input.qd-or-scan', { type: 'text', dir: 'ltr', autocomplete: 'off', placeholder: 'امسح كل قطعة راجعة', 'aria-label': 'مسح الراجع' });
      const add = () => { const c = input.value.trim(); if (!c) return; scans.push(c); input.value = ''; beep(true); paint(); input.focus(); };
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
      const paint = () => mount(panel, [h('h2', {}, `استلام الراجع · ${s.number}`), msg,
        h('p.qd-muted', {}, 'امسح القطع التي أعادها المندوب. تدخل «مخزن الفحص» في الفرع بتكلفتها، ولا تعود للبيع قبل الفحص.'),
        h('div.qd-sr-findrow', {}, input, h('button.qd-btn-secondary', { type: 'button', on: { click: add } }, 'أضف')),
        ...pend.map((l) => kv(l.name || '—', `مع المندوب ${qty(l.withCourier)}`)),
        h('p', {}, `ممسوح: ${scans.length}`), scans.length ? h('div.qd-sr-sns', {}, ...scans.map((c, i) => h('button.qd-chip', { type: 'button', 'aria-label': `احذف ${c}`, on: { click: () => { scans.splice(i, 1); paint(); } } }, c, ' ×'))) : null,
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'إلغاء'),
          h('button.qd-btn-primary', { type: 'button', on: { click: async () => {
            if (!scans.length) { mount(msg, errorBox('امسح القطع الراجعة أولاً.')); return; }
            const r = await run('shipments.receive_return', { shipment: s.id, scans }, msg, { packing: true });
            beep(r.ok);
            if (r.ok) close(true);
          } } }, 'استلم إلى الفحص'))]);
      paint();
      setTimeout(() => input.focus(), 30);
    });
    if (done) { toast('استُلم الراجع إلى مخزن الفحص: افحصه الآن', { kind: 'success' }); reload(); }
  }

  async function inspectDialog(s, l) {
    const wait = r3(Number(l.received) - Number(l.inspected));
    const whs = whOf(order.branch);
    const done = await openDialog((panel, close) => {
      const msg = h('div');
      const st = { decision: 'sound', qty: String(wait), amount: '', reason: '', warehouse: whs.find((w) => w.id === order.warehouse)?.id || whs[0]?.id || '' };
      const paint = () => mount(panel, [h('h2', {}, `فحص ${l.name || ''}`), h('p.qd-muted', {}, `${s.number} · ينتظر ${qty(wait)}`), msg,
        h('div.qd-sr-dec', { role: 'radiogroup', 'aria-label': 'القرار' }, ...Object.entries(DECISION).map(([k, t]) => h(`label.qp-radio${st.decision === k ? '.on' : ''}`, {},
          h('input', { type: 'radio', name: 'qd-or-dec', value: k, checked: st.decision === k, on: { change: () => { st.decision = k; paint(); } } }), h('span', {}, t)))),
        field('الكمية', h('input', { inputmode: 'decimal', value: st.qty, 'aria-label': 'الكمية', on: { input: (e) => { st.qty = e.target.value; } } })),
        st.decision !== 'scrap' ? field('إلى مخزن البيع', sel(whs.map((w) => opt(w.id, w.name, st.warehouse)), (v) => { st.warehouse = v; }, 'مخزن البيع')) : null,
        st.decision === 'discounted' ? field('مبلغ التخفيض (د.ل)', h('input', { inputmode: 'decimal', value: st.amount, 'aria-label': 'مبلغ التخفيض', on: { input: (e) => { st.amount = e.target.value; } } })) : null,
        st.decision !== 'sound' ? field('السبب', h('input', { maxlength: '300', value: st.reason, 'aria-label': 'السبب', on: { input: (e) => { st.reason = e.target.value; } } })) : null,
        st.decision !== 'sound' ? h('p.qd-muted', {}, 'يلزمه تأكيد هويتك بالتحقق الثنائي.') : null,
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'إلغاء'),
          h('button.qd-btn-primary', { type: 'button', on: { click: async () => {
            const q = num(st.qty);
            if (!(q > 0) || q > wait) { mount(msg, errorBox(`الكمية بين 0 و${qty(wait)}.`)); return; }
            if (st.decision !== 'sound' && st.reason.trim().length < 3) { mount(msg, errorBox('اكتب السبب (3 أحرف على الأقل).')); return; }
            if (st.decision === 'discounted' && !(num(st.amount) > 0)) { mount(msg, errorBox('اكتب مبلغ التخفيض.')); return; }
            const p = { shipment: s.id, line: l.line, qty: q, decision: st.decision, ...(st.decision !== 'scrap' && st.warehouse ? { warehouse: st.warehouse } : {}),
              ...(st.decision === 'discounted' ? { amount: num(st.amount) } : {}), ...(st.reason.trim() ? { reason: st.reason.trim() } : {}) };
            if ((await run('shipments.inspect', p, msg, { mfa: st.decision !== 'sound' })).ok) close(true);
          } } }, 'سجّل القرار'))]);
      paint();
    });
    if (done) { toast('سُجّل قرار الفحص', { kind: 'success' }); reload(); }
  }

  // ——— الطلب الجديد والتعديل ———
  function addressFields(d, paint) {
    const s = (k) => (e) => { d[k] = e.target.value; };
    const activeCouriers = cache.couriers.filter((c) => c.status === 'active');
    return [
      h('div.qd-or-two', {}, field('المدينة', sel([opt('', 'اختر المدينة', String(d.city || '')), ...cache.cities.map((c) => opt(String(c.id), c.name, String(d.city || '')))], (v) => { d.city = v ? Number(v) : null; }, 'المدينة')),
        field('المنطقة أو الحي', h('input', { value: d.area || '', maxlength: '120', placeholder: 'حي الأندلس', 'aria-label': 'المنطقة', on: { input: s('area') } }))),
      h('div.qd-or-two', {}, field('الشارع', h('input', { value: d.street || '', maxlength: '200', 'aria-label': 'الشارع', on: { input: s('street') } })),
        field('علامة مميزة', h('input', { value: d.landmark || '', maxlength: '200', placeholder: 'قرب جامع الصحابة', 'aria-label': 'علامة مميزة', on: { input: s('landmark') } }))),
      h('div.qd-or-two', {}, field('هاتف ثانٍ (اختياري)', h('input', { value: d.phone2 || '', dir: 'ltr', inputmode: 'tel', 'aria-label': 'هاتف ثان', on: { input: s('phone2') } })),
        field('المندوب أو شركة التوصيل', sel([opt('', 'يُحدَّد لاحقاً', d.courier || ''), ...activeCouriers.map((c) => opt(c.id, c.mode === '3pl' ? `${c.name} (تخزين لديها)` : c.name, d.courier || ''))], (v) => {
          d.courier = v || null;
          const c = activeCouriers.find((x) => x.id === v);
          if (c && !d.feeTouched) d.fee = String(Number(c.fee));
          if (c && c.mode === '3pl' && c.storage_warehouse_id && 'warehouse' in d) d.warehouse = c.storage_warehouse_id;
          paint();
        }, 'المندوب'))),
      h('div.qd-or-two', {}, field('رسم التوصيل (د.ل)', h('input', { value: d.fee ?? '', inputmode: 'decimal', dir: 'ltr', 'aria-label': 'رسم التوصيل', on: { input: (e) => { d.fee = e.target.value; d.feeTouched = true; } } })),
        field('من يدفع الرسم', sel(Object.entries(PAYER).map(([k, l]) => opt(k, l, d.payer)), (v) => { d.payer = v; paint(); }, 'من يدفع الرسم'))),
      d.payer === 'split' ? field('ما يتحمله المحل (د.ل)', h('input', { value: d.share ?? '', inputmode: 'decimal', dir: 'ltr', 'aria-label': 'ما يتحمله المحل', on: { input: s('share') } })) : null,
      h('label.qd-or-check', {}, h('input', { type: 'checkbox', checked: !!d.open, on: { change: (e) => { d.open = e.target.checked; } } }), ' يُسمح للزبون بفتح الطرد قبل الدفع (يُطبع على الكشف)'),
      cache.couriers.find((c) => c.id === d.courier)?.mode === '3pl'
        ? h('div.qd-sr-banner.ok', {}, 'بضاعة هذه الشركة مخزّنة عندها: اختير مخزنها تلقائياً، وستخرج الشحنة من عندها مباشرة بلا مسح باركود.') : null,
      h('p.qd-muted', {}, cache.couriers.find((c) => c.id === d.courier)?.principal === 'store'
        ? 'المندوب موظف والمحل أصيل في التوصيل: ما يدفعه الزبون من الرسم إيراد للمحل.'
        : 'شركة التوصيل أصيلة: ما يدفعه الزبون من الرسم لها لا للمحل، وما يتحمله المحل مصروف توصيل يُخصم من التوريد.'),
    ];
  }
  function orderFields(d) {
    const pickup = d.fulfillment === 'pickup';
    return { fulfillment: d.fulfillment, city: pickup ? null : d.city || null, ...(pickup ? {} : { area: d.area?.trim() || undefined, street: d.street?.trim() || undefined, landmark: d.landmark?.trim() || undefined }),
      ...(d.phone2?.trim() ? { phone2: d.phone2.trim() } : {}), discount: num(d.discount) || 0, ...(pickup ? { courier: null, fee: 0 } : { courier: d.courier || null, fee: num(d.fee) || 0, fee_payer: d.payer,
        ...(d.payer === 'split' ? { store_share: num(d.share) || 0 } : {}), allow_open: !!d.open }), ...(d.note?.trim() ? { note: d.note.trim() } : {}) };
  }
  const clean = (p) => Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined));

  async function newOrderDialog() {
    await lookups();
    const st = getState();
    const branch = cache.branches.find((b) => b.id === st.branchId)?.id || cache.branches[0]?.id || '';
    const d = { branch, warehouse: whOf(branch)[0]?.id || '', phone: '', name: '', source: 'whatsapp', lines: [], discount: '', fulfillment: 'courier', city: null, area: '', street: '',
      landmark: '', phone2: '', courier: cache.couriers.find((c) => c.status === 'active')?.id || null, fee: '', payer: 'customer', share: '', open: false, note: '', matches: [], customer: null };
    if (d.courier) {
      const c0 = cache.couriers.find((c) => c.id === d.courier);
      d.fee = String(Number(c0.fee));
      if (c0.mode === '3pl' && c0.storage_warehouse_id) d.warehouse = c0.storage_warehouse_id;
    }
    const id = await openDialog((panel, close) => {
      panel.parentElement?.classList.add('qp-wide-dlg');
      const msg = h('div');
      const phMsg = h('div');
      let seq = 0;
      const lookPhone = async () => {
        const my = ++seq;
        const v = d.phone.trim();
        if (v.replace(/[^0-9٠-٩]/g, '').length < 9) { d.matches = []; d.customer = null; mount(phMsg, []); return; }
        try {
          const b = await list(`${base()}/order-customers?phone=${encodeURIComponent(v)}`);
          if (my !== seq) return;
          d.matches = (b.items || []).filter((x) => x.is_customer);
          d.customer = d.matches[0]?.id || null;
          if (d.matches[0] && !d.name) { d.name = d.matches[0].name; nameIn.value = d.name; }
          paintPhone();
        } catch { /* البحث اختياري */ }
      };
      const paintPhone = () => mount(phMsg, d.matches.length > 1 ? h('div.qd-sr-banner.warn', {}, `بهذا الرقم بطاقتان: ${d.matches.map((m) => `${m.name} (${m.code})`).join(' و')}. سيُربط الطلب بالأقدم. `,
        hasAny(['customers.merge']) ? h('button.qd-link-btn', { type: 'button', on: { click: () => mergeDialog(d.matches).then((ok) => { if (ok) lookPhone(); }) } }, 'راجع التكرار') : null)
        : d.matches.length ? h('div.qd-sr-banner.ok', {}, `الرقم لزبون موجود: ${d.matches[0].name}. سيُربط الطلب ببطاقته نفسها، فلا يُسجَّل مرتين.`)
          : d.phone.trim() ? h('p.qd-muted', {}, 'زبون جديد: تُنشأ بطاقته بهذا الرقم.') : []);
      const phoneIn = h('input', { dir: 'ltr', inputmode: 'tel', value: d.phone, placeholder: '091 234 5678', 'aria-label': 'هاتف الزبون', on: { input: (e) => { d.phone = e.target.value; lookPhone(); } } });
      const nameIn = h('input', { value: d.name, maxlength: '120', 'aria-label': 'اسم الزبون', on: { input: (e) => { d.name = e.target.value; } } });
      const est = () => r3(d.lines.reduce((a, l) => a + l.qty * l.price, 0) - (num(d.discount) || 0));
      const addLines = async () => {
        const got = await pickItems({ title: 'أصناف الطلب', warehouse: d.warehouse, stockOnly: true });
        for (const g of got) {
          const ex = d.lines.find((l) => l.variant === g.variant.id);
          if (ex) ex.qty += g.qty || 1;
          else d.lines.push({ variant: g.variant.id, name: g.item.name, label: (g.item.variants || []).length > 1 ? g.variant.label : null, qty: g.qty || 1, price: Number(g.variant.price ?? g.item.price) || 0 });
        }
        paint();
      };
      const paint = () => {
        mount(panel, [h('h2', {}, 'طلب جديد'), msg,
          cache.branches.length > 1 || whOf(d.branch).length > 1 ? h('div.qd-or-two', {},
            field('الفرع', sel(cache.branches.map((b) => opt(b.id, b.name, d.branch)), (v) => { d.branch = v; d.warehouse = whOf(v)[0]?.id || ''; paint(); }, 'الفرع')),
            field('المخزن', sel(whOf(d.branch).map((w) => opt(w.id, w.name, d.warehouse)), (v) => { d.warehouse = v; }, 'المخزن'))) : null,
          h('div.qd-or-two', {}, field('هاتف الزبون', phoneIn), field('الاسم', nameIn)), phMsg,
          h('div.qd-or-two', {}, field('المصدر', sel(Object.entries(SOURCE).map(([k, l]) => opt(k, l, d.source)), (v) => { d.source = v; }, 'المصدر')),
            field('خصم الطلب (د.ل)', h('input', { inputmode: 'decimal', dir: 'ltr', value: d.discount, placeholder: '0', 'aria-label': 'خصم الطلب', on: { input: (e) => { d.discount = e.target.value; } } }))),
          h('h3', {}, 'الأصناف'),
          d.lines.length ? h('div.qd-or-nlines', {}, ...d.lines.map((l, i) => h('div.qd-or-r', {}, h('span.qd-inv-grow', {}, l.name, l.label ? h('span.qd-muted', {}, ` · ${l.label}`) : null),
            h('span.qd-or-stepper', {}, h('button', { type: 'button', 'aria-label': `أنقص ${l.name}`, on: { click: () => { l.qty = Math.max(1, l.qty - 1); paint(); } } }, '−'), h('b', {}, String(l.qty)),
              h('button', { type: 'button', 'aria-label': `زد ${l.name}`, on: { click: () => { l.qty += 1; paint(); } } }, '+')),
            h('button.qd-link-btn', { type: 'button', 'aria-label': `احذف ${l.name}`, on: { click: () => { d.lines.splice(i, 1); paint(); } } }, icon('x', { size: 14 }))))) : h('p.qd-muted', {}, 'لا أصناف بعد.'),
          h('button.qd-btn-secondary', { type: 'button', on: { click: addLines } }, icon('plus', { size: 16 }), ' أضف أصنافاً'),
          h('div.qd-or-seg', { role: 'radiogroup', 'aria-label': 'طريقة الاستلام' }, ...[['courier', 'توصيل'], ['pickup', 'يستلم من المحل']].map(([k, l]) => h(`button.qd-btn-secondary${d.fulfillment === k ? '.qd-on' : ''}`,
            { type: 'button', role: 'radio', 'aria-checked': d.fulfillment === k ? 'true' : 'false', on: { click: () => { d.fulfillment = k; paint(); } } }, l))),
          ...(d.fulfillment === 'courier' ? addressFields(d, paint) : [h('p.qd-muted', {}, 'لا شحنة ولا رسم: يدفع في المحل، ويُخصم العربون من الفاتورة.')]),
          field('ملاحظة', h('input', { maxlength: '500', value: d.note, 'aria-label': 'ملاحظة', on: { input: (e) => { d.note = e.target.value; } } })),
          kv('إجمالي الطلب بعد الخصم (تقديري)', `${money(est())} د.ل`),
          h('p.qd-muted', {}, 'السعر النهائي يحسبه الخادم بقائمة أسعار الفرع. الطلب يُحفظ «بانتظار التأكيد» بلا حجز، ويُحجز المخزون عند التأكيد أو قبض العربون.'),
          h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'إلغاء'),
            h('button.qd-btn-primary', { type: 'button', on: { click: save } }, 'احفظ بانتظار التأكيد'))]);
      };
      const save = async () => {
        if (!d.lines.length) { mount(msg, errorBox('أضف صنفاً واحداً على الأقل.')); return; }
        if (!d.customer && (!d.phone.trim() || !d.name.trim())) { mount(msg, errorBox('اكتب هاتف الزبون واسمه.')); return; }
        if (d.fulfillment === 'courier' && !d.city) { mount(msg, errorBox('اختر مدينة التوصيل.')); return; }
        const p = clean({ branch: d.branch, warehouse: d.warehouse, ...(d.customer ? { customer: d.customer } : { phone: d.phone.trim(), name: d.name.trim() }), source: d.source,
          lines: d.lines.map((l) => ({ variant: l.variant, qty: l.qty })), ...orderFields(d) });
        const r = await run('orders.create', p, msg);
        if (r.ok) close(r.result.id);
      };
      paint();
      setTimeout(() => phoneIn.focus(), 30);
    });
    if (!id) return;
    toast('حُفظ الطلب بانتظار التأكيد، ولا حجز للمخزون بعد', { kind: 'success' });
    f.stage = 'pending';
    openOrder(id);
  }

  async function editDialog(o) {
    const d = { fulfillment: o.fulfillment || 'courier', city: o.city, area: o.area || '', street: o.street || '', landmark: o.landmark || '', phone2: o.phone2 || '', courier: o.courier,
      fee: String(Number(o.fee || 0)), feeTouched: true, payer: o.feePayer || 'customer', share: String(Number(o.storeShare || 0)), open: !!o.allowOpen, discount: String(Number(o.discount || 0)), note: o.note || '' };
    const done = await openDialog((panel, close) => {
      panel.parentElement?.classList.add('qp-wide-dlg');
      const msg = h('div');
      const paint = () => mount(panel, [h('h2', {}, `تعديل ${o.number}`), msg,
        h('div.qd-or-seg', { role: 'radiogroup', 'aria-label': 'طريقة الاستلام' }, ...[['courier', 'توصيل'], ['pickup', 'يستلم من المحل']].map(([k, l]) => h(`button.qd-btn-secondary${d.fulfillment === k ? '.qd-on' : ''}`,
          { type: 'button', role: 'radio', 'aria-checked': d.fulfillment === k ? 'true' : 'false', on: { click: () => { d.fulfillment = k; paint(); } } }, l))),
        ...(d.fulfillment === 'courier' ? addressFields(d, paint) : []),
        field('خصم الطلب (د.ل)', h('input', { inputmode: 'decimal', dir: 'ltr', value: d.discount, 'aria-label': 'خصم الطلب', on: { input: (e) => { d.discount = e.target.value; } } })),
        field('ملاحظة', h('input', { maxlength: '500', value: d.note, 'aria-label': 'ملاحظة', on: { input: (e) => { d.note = e.target.value; } } })),
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'إلغاء'),
          h('button.qd-btn-primary', { type: 'button', on: { click: async () => {
            if (d.fulfillment === 'courier' && !d.city) { mount(msg, errorBox('اختر مدينة التوصيل.')); return; }
            if ((await run('orders.update', clean({ reservation: o.id, ...orderFields(d) }), msg, { expectedVersion: o.version })).ok) close(true);
          } } }, 'احفظ'))]);
      paint();
    });
    if (done) { toast('حُفظ الطلب', { kind: 'success' }); reload(); }
  }

  // ——— كشف التسليم ———
  async function manifestDialog(courier) {
    await lookups();
    const done = await openDialog((panel, close) => {
      panel.parentElement?.classList.add('qp-wide-dlg');
      const msg = h('div');
      const selfCouriers = cache.couriers.filter((c) => c.status === 'active' && c.mode !== '3pl');
      const st = { courier: courier || selfCouriers[0]?.id || '', rows: null, pick: new Set(), notReady: [] };
      const load = async () => {
        st.rows = null; paint();
        try {
          const b = await list(`${base()}/orders?stage=packing&courier=${st.courier}`);
          const full = await Promise.all((b.items || []).slice(0, 50).map((x) => list(`${base()}/orders/${x.id}`).then((y) => y.sales_order).catch(() => null)));
          st.rows = [];
          st.notReady = [];
          for (const o of full.filter(Boolean)) {
            for (const s of (o.shipments || []).filter((x) => x.courier === st.courier && ['created', 'packed'].includes(x.status))) {
              if (s.status === 'packed') st.rows.push({ o, s }); else st.notReady.push(o.number);
            }
          }
          st.pick = new Set(st.rows.map((x) => x.s.id));
        } catch (e) { st.rows = []; mount(msg, errorBox(orderError(e))); }
        paint();
      };
      const total = () => r3((st.rows || []).filter((x) => st.pick.has(x.s.id)).reduce((a, x) => a + Number(x.s.cod), 0));
      const paint = () => mount(panel, [h('h2', {}, 'كشف تسليم للمندوب'), msg,
        field('المندوب أو شركة التوصيل', sel(selfCouriers.map((c) => opt(c.id, c.name, st.courier)), (v) => { st.courier = v; load(); }, 'المندوب')),
        st.rows === null ? h('p.qd-muted', {}, 'جارٍ التحميل…') : st.rows.length ? h('div.qd-table-wrap', {}, h('table.qd-table', {},
          h('thead', {}, h('tr', {}, ...['', 'الطلب', 'الزبون', 'المدينة', 'التحصيل'].map((x) => h('th', {}, x)))),
          h('tbody', {}, ...st.rows.map(({ o, s }) => h('tr', {}, h('td', {}, h('input', { type: 'checkbox', checked: st.pick.has(s.id), 'aria-label': `ضمّ ${o.number}`,
            on: { change: (e) => { if (e.target.checked) st.pick.add(s.id); else st.pick.delete(s.id); paint(); } } })),
          h('td', {}, h('span.qd-code', { dir: 'ltr' }, o.number)), h('td', {}, o.customerName || '—'), h('td', {}, o.cityName || '—'), h('td', {}, money(s.cod))))))) : h('p.qd-muted', {}, 'لا شحنات مكتملة التجهيز لهذا المندوب.'),
        st.notReady.length ? h('p.qd-muted', {}, `لم يكتمل تجهيزها بعد: ${st.notReady.join('، ')}`) : null,
        kv('إجمالي التحصيل المطلوب', `${money(total())} د.ل`),
        h('p.qd-muted', {}, 'القيد عند التسليم: البضاعة من المخزن إلى «في الطريق» بمخزن المندوب، بلا إيراد حتى يُسلَّم الطلب.'),
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'إلغاء'),
          h('button.qd-btn-primary', { type: 'button', disabled: !st.pick.size, on: { click: async () => {
            const r = await run('shipments.handover', { courier: st.courier, shipments: [...st.pick] }, msg);
            if (r.ok) close(r.result.id);
          } } }, 'أصدر الكشف وسلّم'))]);
      load();
    });
    if (!done) return;
    toast('صدر كشف التسليم وخرجت الشحنات مع المندوب', { kind: 'success' });
    await printManifest(done);
    if (order) reload(); else showBoard();
  }

  if (hashParam('open')) openOrder(hashParam('open'));
  else showBoard();
});

// ——— الطباعة بالشكل الموحد ———
export async function printManifest(id) {
  let m;
  try { m = (await list(`${base()}/manifests/${id}`)).manifest; } catch (e) { toast(orderError(e), { kind: 'error' }); return; }
  printPurchaseDoc({ kind: 'a4', title: 'كشف تسليم للمندوب',
    meta: [['رقم الكشف', m.number], ['المندوب', m.courierName], ['الفرع', m.branchName], ['التاريخ', dateTime(m.at)], ['عدد الطرود', m.shipments]],
    head: ['#', 'الشحنة', 'الطلب', 'الزبون', 'الهاتف', 'العنوان', 'القطع', 'المصرَّح بها', 'فتح الطرد', 'التحصيل'],
    rows: (m.lines || []).map((l, i) => [i + 1, l.shipment, l.order, l.customer, [l.phone, l.phone2].filter(Boolean).join(' / '), [l.city, l.area, l.street, l.landmark].filter(Boolean).join(' · '),
      qty(l.items), money(l.declared), l.allowOpen ? 'يُسمح' : 'لا', money(l.cod)]),
    sums: h('div.qd-pi-psums', {}, h('div', {}, h('span', {}, 'إجمالي التحصيل المطلوب: '), h('b', {}, `${money(m.codTotal)} د.ل`)),
      h('div', {}, h('span', {}, 'إجمالي القيمة المصرَّح بها: '), h('b', {}, money(m.declaredTotal)))),
    signs: h('div.qd-pi-psigns', {}, h('span', {}, 'سلّمه: أمين المخزن ............'), h('span', {}, `استلمه: ${m.courierName} ............`)) });
}

function printOrder(o) {
  printPurchaseDoc({ kind: 'a4', title: `أمر بيع · ${stageName(o.stage)}`,
    meta: [['الطلب', o.number], ['الزبون', o.customerName], ['الهاتف', o.phone], ['العنوان', o.fulfillment === 'pickup' ? 'يستلم من المحل' : [o.cityName, o.area, o.street, o.landmark].filter(Boolean).join(' · ')],
      ['المندوب', o.courierName || '—'], ['التاريخ', dateTime(o.createdAt)]],
    head: ['#', 'الصنف', 'الكمية', 'السعر', 'المبلغ'],
    rows: (o.lines || []).map((l, i) => [i + 1, `${l.name}${l.label ? ` · ${l.label}` : ''}`, qty(l.qty), money(l.price), money(Number(l.qty) * Number(l.price))]),
    sums: h('div.qd-pi-psums', {}, Number(o.discount) ? h('div', {}, h('span', {}, 'خصم الطلب: '), h('b', {}, money(o.discount))) : null,
      h('div', {}, h('span', {}, 'الإجمالي: '), h('b', {}, money(o.total))), h('div', {}, h('span', {}, 'العربون: '), h('b', {}, money(o.depositBalance))),
      h('div', {}, h('span', {}, 'المطلوب عند الاستلام: '), h('b', {}, money(r3(Number(o.total) - Number(o.depositBalance)))))),
    signs: h('div.qd-pi-psigns', {}, h('span', {}, 'توقيع الزبون ............'), h('span', {}, 'ختم المحل ............')) });
}

function printDeposit(o, d) {
  printPurchaseDoc({ kind: 'receipt', title: 'سند قبض عربون',
    meta: [['السند', d.number || '—'], ['الطلب', o.number], ['الزبون', o.customerName], ['الهاتف', o.phone || '—'], ['التاريخ', dateTime(d.at)], ['استُلم في', d.treasuryName || '—']],
    head: ['البيان', 'المبلغ'], rows: [['عربون الطلب', money(d.amount)], ['إجمالي الطلب', money(o.total)], ['رصيد العربون الآن', money(o.depositBalance)]],
    sums: h('p', {}, 'العربون يُخصم من فاتورة الطلب عند التسليم، ويُرد أو يُصادر حسب سياسة الحجز.') });
}

// ——— دمج الزبون المكرر (D3، O3): الدمج الفعلي للتكرار النظيف فقط ———
export async function mergeDialog(matches) {
  const sorted = [...matches].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  const keep = sorted[0];
  const dup = sorted[1];
  const cardOf = (c, tag) => h('section.qd-card.qd-or-box', {}, h('h3', {}, tag), kv('الاسم', c.name), kv('الرمز', c.code), kv('منذ', String(c.created_at || '').slice(0, 10)),
    kv('عليه مستند مرحّل أو رصيد', c.posted ? 'نعم' : 'لا'), kv('طلبات مفتوحة', String(c.open_orders ?? 0)));
  return openDialog((panel, close) => {
    panel.parentElement?.classList.add('qp-wide-dlg');
    const msg = h('div');
    mount(panel, [h('h2', {}, 'مراجعة الزبون المكرر'), msg, h('div.qd-or-two', {}, cardOf(keep, 'تبقى'), cardOf(dup, dup.posted ? 'نفس الشخص؟' : 'تُدمج فيها')),
      dup.posted ? h('div.qd-sr-banner.warn', {}, `لا تُدمج: البطاقة ${dup.code} عليها مستند مرحّل أو رصيد، والمستند المختوم لا يُعاد ربطه. يبقى الطلب على البطاقة الأقدم.`)
        : h('div.qd-sr-banner.ok', {}, `دمج نظيف: البطاقة ${dup.code} بلا مستند مرحّل ولا رصيد، فتُنقل طلباتها إلى ${keep.code} وتُوقف.`),
      h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(false) } }, 'إغلاق'),
        dup.posted ? null : h('button.qd-btn-primary', { type: 'button', on: { click: async () => {
          if ((await run('customers.merge', { from: dup.id, into: keep.id }, msg, { mfa: true })).ok) { toast('دُمجت البطاقتان', { kind: 'success' }); close(true); }
        } } }, 'ادمج'))]);
  });
}

