// نقطة البيع ← الكاشير (R6-5، P20 وP24–P34): شاشة الكاشير الاحترافية على أساس V12 مربوطة بالخادم.
// داخل التطبيق (#/pos بجلسة مستخدم): تسجيل هذا المتصفح جهازاً برمز من الإدارة، ثم فتح الشاشة.
// على جهاز مسجَّل: شاشة بملء الشاشة بلا تبويبات التطبيق، قفل بالاسم والرمز السري (6 أرقام)، ثم البيع والوردية.
// التسعير كله من الخادم (pos/quote بعد كل تغيير)، فلا تحسب الشاشة سعراً. والمرتجع والاستبدال من «أدوات» (R6-7، pos-return.js).
// R6-6 (P25–P26): الزبون والزبون السريع، والدفع نقداً وبطاقة وآجلاً وتقسيماً مع تقريب النقد، والبيع ببصمة السلة،
// والإيصال 80mm وإعادة طباعته «نسخة رقم n» بموافقة، وفتح الدرج بلا بيع بسبب وموافقة.
import { h, mount } from '../dom.js';
import { get, post, command } from '../api.js';
import { registerPage } from '../router.js';
import { icon } from '../icons.js';
import { money } from '../format.js';
import { toast } from '../components/toast.js';
import { openDialog } from '../components/dialog.js';
import { unknownOutcomeNotice } from '../components/form.js';
import { printPurchaseDoc } from '../print-doc.js';
import { printSale } from '../sales-doc.js';
import { readyDevice, enrollDevice, forgetDevice, POS, posCommandPath } from '../pos-device.js';
import { posError, SOURCE, calcEval, tintOf, DENOMS, countForm, countValue, setMyPin } from './pos-common.js';
import { returnFlow } from './pos-return.js';
import { depositFlow } from './pos-deposit.js';
import { DISPLAY_CHANNEL } from './pos-display.js';

const r3 = (n) => Math.round(Number(n) * 1000) / 1000;
const num = (v) => {
  const n = Number(String(v ?? '').replace(/[^\d.\-]/g, ''));
  return Number.isFinite(n) ? n : 0;
};
const qtyText = (q, weighed) => (weighed ? r3(q).toFixed(3) : String(r3(q)));

// ── داخل التطبيق: تسجيل هذا المتصفح جهازاً، أو فتح الشاشة إن كان مسجَّلاً ──
registerPage('pos', (container) => {
  const page = h('div.qd-page.qp-enrol-page');
  mount(container, page);
  (async () => {
    mount(page, [h('h1', {}, 'الكاشير'), h('p.qd-muted', {}, 'جارٍ فحص هذا المتصفح…')]);
    const ready = await readyDevice();
    if (ready?.me) {
      mount(page, [h('h1', {}, 'الكاشير'), h('div.qd-card.qp-enrol', {},
        h('p', {}, `هذا المتصفح مسجَّل جهازاً: ${ready.me.label || ''}`),
        h('p.qd-muted', {}, 'شاشة الكاشير تعمل بملء الشاشة بدخول الكاشير باسمه ورمزه السري.'),
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => setMyPin() } }, 'رمزي السري'),
          h('button.qd-btn-primary', { type: 'button', on: { click: () => { location.reload(); } } }, 'افتح شاشة الكاشير')))]);
      return;
    }
    mount(page, [h('h1', {}, 'الكاشير'), enrolCard(ready),
      h('div.qd-card.qp-enrol', {}, h('h2', {}, 'رمزي السري لنقطة البيع'), h('p.qd-muted', {}, 'تدخل به شاشة الكاشير على أي جهاز معتمد (6 أرقام، تعيّنه بنفسك).'),
        h('button.qd-btn-secondary', { type: 'button', on: { click: () => setMyPin() } }, 'عيّن رمزي السري'))]);
  })();
});

function enrolCard(ready) {
  const msg = h('div.qp-msg', { 'aria-live': 'polite' });
  if (ready?.rec) {
    const why = ready.error?.code === 'DEVICE_NOT_ACTIVE' ? 'هذا المتصفح سُجّل جهازاً وينتظر الاعتماد والتعيين لنقطة بيع من «الإدارة ← الأجهزة ونقاط البيع»، أو أُوقف.' : 'تعذّر دخول الجهاز. أعد المحاولة.';
    return h('div.qd-card.qp-enrol', {},
      h('h2', {}, 'الجهاز بانتظار الإدارة'),
      h('p', {}, why),
      h('p.qd-muted', {}, 'بصمة المفتاح: ', h('b', { dir: 'ltr' }, ready.rec.fingerprint || '—')),
      h('div.qd-modal-actions', {},
        h('button.qd-btn-primary', { type: 'button', on: { click: () => location.reload() } }, 'أعد المحاولة'),
        h('button.qd-btn-secondary', { type: 'button', on: { click: async () => { await forgetDevice(); location.reload(); } } }, 'ألغِ تسجيل هذا المتصفح')));
  }
  const code = h('input', { type: 'text', inputmode: 'text', autocomplete: 'off', maxlength: '20', 'aria-label': 'رمز التسجيل', placeholder: 'XXXX-XXXX' });
  const go = h('button.qd-btn-primary', { type: 'button' }, 'سجّل هذا المتصفح');
  go.addEventListener('click', async () => {
    if (!code.value.trim()) { mount(msg, h('p.qd-form-error', { role: 'alert' }, 'اكتب رمز التسجيل.')); return; }
    go.disabled = true;
    try {
      const rec = await enrollDevice(code.value);
      mount(msg, [h('p.qd-form-notice', {}, `سُجّل الجهاز. بصمته ${rec.fingerprint}. اعتمده وعيّنه لنقطة بيع من الإدارة ثم افتح الشاشة.`),
        h('div.qd-modal-actions', {}, h('button.qd-btn-primary', { type: 'button', on: { click: () => location.reload() } }, 'افتح شاشة الكاشير'))]);
    } catch (e) {
      mount(msg, h('p.qd-form-error', { role: 'alert' }, e.code === 'CODE_INVALID' ? 'الرمز غير صحيح أو انتهت صلاحيته (15 دقيقة).' : posError(e)));
    } finally {
      go.disabled = false;
    }
  });
  return h('div.qd-card.qp-enrol', {},
    h('h2', {}, 'تسجيل هذا المتصفح جهاز كاشير'),
    h('p.qd-muted', {}, 'من «الإدارة ← الأجهزة ونقاط البيع» أصدر رمز تسجيل (صالح 15 دقيقة) واكتبه هنا. يُولَّد مفتاح الجهاز في هذا المتصفح ولا يغادره.'),
    h('label.qd-inv-field', {}, h('span', {}, 'رمز التسجيل'), code),
    h('div.qd-modal-actions', {}, go), msg);
}

// ── على الجهاز: الشاشة بملء الشاشة ──
/** يُستدعى من main.js قبل جلسة المستخدم إن كان المسار #/pos وهذا المتصفح جهاز داخل. */
export function renderTerminal(app, ready) {
  const t = new Terminal(app, ready);
  t.start();
}

const HELD_KEY = (shift) => `qayd.pos.held.${shift}`;
const VIEW_KEY = 'qayd.pos.view';

class Terminal {
  constructor(app, ready) {
    this.app = app;
    this.me = ready.me;
    this.st = {
      tab: 'sale', ops: [], sel: null, pin: '', pinErr: '', busy: false,
      drawer: null, settings: null, groups: [], policies: {}, discountCap: 0,
      rows: [], q: '', grp: 'all', cat: 'all', view: null, pick: null, mtab: 'cat', tools: false, sound: true,
      cart: { lines: [], discount: 0, customer: null }, quote: null, quoteErr: null, active: null,
      padMode: 'qty', padBuf: '', padFresh: true, delArm: null, flash: null, approval: null, apMsg: null,
      count: { mode: 'den', den: {}, total: '' }, floats: [], lastClosed: null, lastSale: null, paying: false,
    };
    this.info = new Map(); // variant → {name, label, base, units, weighed, plu, category}
    this.displayCh = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(DISPLAY_CHANNEL) : null;
    if (this.displayCh) {
      this.displayCh.onmessage = (ev) => { if (ev.data?.type === 'hello') this.broadcastCart(); };
    }
    this.scanBuf = '';
    this.scanAt = 0;
    this.onKey = this.onKey.bind(this);
    this.onDocClick = this.onDocClick.bind(this);
  }

  // ── أدوات الخادم ──
  async read(path) {
    return (await get(`${POS}${path}`)).body;
  }
  /** أمر من الجهاز: { result } أو { error } أو { unknown }. */
  async op(type, payload) {
    const r = await command(posCommandPath(type), payload, { intent: `pos:${type}:${JSON.stringify(payload).length}` });
    if (r.ok) return { result: r.result?.result || r.result || {} };
    if (r.unknown) {
      let resolved = null;
      await openDialog((panel, close) => mount(panel, [h('h2', {}, 'نتيجة غير معروفة'),
        unknownOutcomeNotice(r.retry, {
          onSuccess: (res) => { resolved = res?.result || res || {}; toast('تمّت العملية.'); close(); },
          onError: (e) => { toast(posError(e), { kind: 'error' }); close(); },
        }),
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'إغلاق'))]));
      if (resolved) return { result: resolved, recovered: true };
      return { unknown: true };
    }
    if (r.error?.code === 'PIN_REQUIRED') this.locked();
    return { error: r.error };
  }
  reason(r) {
    return r?.error?.details?.reason || r?.error?.code;
  }

  start() {
    document.addEventListener('keydown', this.onKey);
    document.addEventListener('click', this.onDocClick);
    window.addEventListener('hashchange', () => { if (!location.hash.startsWith('#/pos')) { document.removeEventListener('keydown', this.onKey); document.removeEventListener('click', this.onDocClick); location.reload(); } }, { once: true });
    if (this.me.operator) this.enter();
    else this.lock();
  }

  locked() {
    this.me.operator = null;
    this.lock();
  }

  // ── القفل: الاسم ثم الرمز السري ──
  async lock() {
    clearInterval(this.timer);
    const st = this.st;
    st.sel = null; st.pin = ''; st.pinErr = '';
    if (!this.me.registerId) {
      mount(this.app, h('div.qp-term.qp-lock-host', {}, h('div.qp-lock.qd-card', {},
        h('h2', {}, this.me.label || 'جهاز كاشير'),
        h('p', {}, 'الجهاز غير معيَّن لنقطة بيع. عيّنه من «الإدارة ← الأجهزة ونقاط البيع».'),
        h('a.qd-link-btn', { href: '#/home' }, 'إلى التطبيق'))));
      return;
    }
    try {
      st.ops = (await get('/api/v2/devices/operators')).body.items || [];
    } catch (e) {
      st.ops = [];
      toast(posError(e), { kind: 'error' });
    }
    this.paintLock();
  }

  paintLock() {
    const st = this.st;
    const sel = st.ops.find((o) => o.membershipId === st.sel);
    const dots = h('div.qp-dots', { 'aria-label': `أُدخل ${st.pin.length} من 6` }, ...[0, 1, 2, 3, 4, 5].map((i) => h(`i${i < st.pin.length ? '.f' : ''}`)));
    const key = (k, label = k, cls = '') => h(`button.qp-key${cls}`, { type: 'button', 'aria-label': label, on: { click: () => this.pinKey(k) } }, label);
    mount(this.app, h('div.qp-term.qp-lock-host', {}, h('div.qp-lock.qd-card', {},
      icon('lock', { size: 28 }),
      h('h2', {}, this.me.label || 'جهاز كاشير'),
      h('p.qd-muted', {}, 'اختر اسمك واكتب رمزك السري. الرمز يفتح نقطة البيع وحدها.'),
      h('div.qp-ops', { role: 'group', 'aria-label': 'الكاشير' }, ...(st.ops.length ? st.ops.map((o) => h(`button.qp-op${st.sel === o.membershipId ? '.on' : ''}${o.locked ? '.lk' : ''}`, {
        type: 'button', 'aria-pressed': st.sel === o.membershipId ? 'true' : 'false',
        on: { click: () => { st.sel = o.membershipId; st.pin = ''; st.pinErr = ''; this.paintLock(); } },
      }, h('span.qp-avatar', {}, (o.displayName || '?').trim()[0]), h('span', {}, o.displayName), h('small', {}, o.locked ? 'مقفل' : 'رمز معيَّن'))) : [h('p.qd-muted', {}, 'لا أحد له رمز سري على نقطة البيع هذه بعد.')])),
      sel ? (sel.locked ? h('p.qp-perr', { role: 'alert' }, `رمز ${sel.displayName} مقفل بعد 5 محاولات خاطئة. يمسحه المالك من «الإدارة ← الرمز السري» ثم يعيّن رمزاً جديداً.`)
        : h('div.qp-pinbox', {}, dots,
          h('div.qp-pad', {}, ...['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => key(d)), key('del', 'مسح', '.k2'), key('0'), key('ok', 'دخول', '.k2')),
          h('p.qp-perr', { role: 'alert' }, st.pinErr))) : h('p.qd-muted', {}, 'اضغط اسماً للمتابعة'),
      h('a.qd-link-btn.qp-out', { href: '#/home' }, 'إلى التطبيق (إدارة)'))));
  }

  async pinKey(k) {
    const st = this.st;
    if (st.busy) return;
    if (k === 'del') st.pin = st.pin.slice(0, -1);
    else if (k !== 'ok' && st.pin.length < 6) st.pin += k;
    if ((k === 'ok' || st.pin.length === 6) && st.pin.length === 6) {
      st.busy = true;
      try {
        await post('/api/v2/devices/pin', { membershipId: st.sel, pin: st.pin });
        st.busy = false;
        this.me = (await get('/api/v2/devices/me')).body;
        this.enter();
        return;
      } catch (e) {
        st.busy = false;
        st.pin = '';
        st.pinErr = e.code === 'PIN_LOCKED' ? 'أُقفل الرمز بعد 5 محاولات خاطئة.' : e.code === 'AUTH_FAILED' ? 'رمز خاطئ.' : posError(e);
        if (e.code === 'PIN_LOCKED') { const o = st.ops.find((x) => x.membershipId === st.sel); if (o) o.locked = true; }
      }
    }
    this.paintLock();
  }

  async logoutOperator() {
    try { await post('/api/v2/devices/pin/logout', {}); } catch { /* الجلسة انتهت أصلاً */ }
    this.locked();
  }

  // ── بعد الدخول ──
  async enter() {
    const st = this.st;
    mount(this.app, h('div.qp-term', {}, h('p.qp-loading', {}, 'تحميل…')));
    try {
      const [drawer, settings, pol] = await Promise.all([this.read('/drawer'), this.read('/settings'), this.read('/policies')]);
      st.drawer = drawer;
      st.settings = settings.settings || {};
      st.groups = settings.quick_groups || [];
      st.policies = pol.policies || {};
      st.discountCap = Number(pol.discount_cap ?? 0);
      st.sound = st.settings.scan_sound !== false;
      st.view = localStorage.getItem(VIEW_KEY) || st.settings.product_view || 'compact';
    } catch (e) {
      if (e.code === 'PIN_REQUIRED') { this.locked(); return; }
      mount(this.app, h('div.qp-term.qp-lock-host', {}, h('div.qp-lock.qd-card', {}, h('p', {}, posError(e)),
        h('button.qd-btn-primary', { type: 'button', on: { click: () => this.enter() } }, 'أعد المحاولة'))));
      return;
    }
    await this.loadCatalog();
    this.build();
    this.timer = setInterval(() => this.tick(), 1000);
  }

  shift() {
    return this.st.drawer?.shift || null;
  }
  open() {
    return this.shift()?.status === 'open';
  }

  async loadCatalog(q = '') {
    try {
      const rows = (await this.read(`/catalog${q ? `?q=${encodeURIComponent(q)}` : ''}`)).items || [];
      for (const r of rows) this.remember(r);
      if (!q) this.st.all = rows;
      this.st.rows = rows;
    } catch (e) {
      this.st.rows = [];
      if (e.code === 'PIN_REQUIRED') { this.locked(); return; }
      toast(posError(e), { kind: 'error' });
    }
  }

  remember(r) {
    const units = [{ unit: r.base_unit, factor: 1 }, ...(r.units || []).filter((u) => Number(u.factor) !== 1 && u.unit !== r.base_unit).map((u) => ({ unit: u.unit, factor: Number(u.factor) }))];
    this.info.set(r.variant_id, { product: r.product_id, name: r.product_name, label: r.variant_label, base: r.base_unit, units, weighed: Boolean(r.plu), plu: r.plu,
      category: r.category, price: r.price, source: r.source, onHand: Number(r.on_hand || 0), barcode: r.barcode });
  }

  // ── البناء: هيكل ثابت، وكل جزء يُعاد رسمه وحده ──
  build() {
    const st = this.st;
    this.topEl = h('header.qp-top');
    this.menuEl = h('div.qp-menu-host');
    this.bannerEl = h('div.qp-banner-host');
    this.bodyEl = h('div.qp-body');
    mount(this.app, h('div.qp-term', { class: st.tab === 'shift' ? 'qp-shift-mode' : '' }, this.topEl, this.menuEl, this.bannerEl, this.bodyEl));
    this.paintTop();
    this.paintBanner();
    this.paintBody();
  }

  paintAll() {
    this.paintTop();
    this.paintBanner();
    this.paintBody();
  }

  held() {
    const s = this.shift();
    if (!s) return [];
    try { return JSON.parse(localStorage.getItem(HELD_KEY(s.id)) || '[]'); } catch { return []; }
  }
  setHeld(list) {
    const s = this.shift();
    if (s) localStorage.setItem(HELD_KEY(s.id), JSON.stringify(list));
  }

  paintTop() {
    const st = this.st;
    const s = this.shift();
    const reg = st.drawer?.register;
    const op = this.me.operator;
    const hn = this.held().length;
    const tb = (act, ic, label, { key, title, extra = '', badge, attrs = {} } = {}) => h(`button.tb${extra}`, { type: 'button', title: title || label, 'aria-label': title || label, on: { click: act }, ...attrs },
      icon(ic, { size: 18 }), h('span', {}, label), key ? h('kbd', {}, key) : null, badge ? h('b.hn', {}, String(badge)) : null);
    const shTxt = !s ? 'لا وردية · افتح' : s.status === 'pending' ? 'بانتظار اعتماد الفرق' : 'الوردية وتقرير Z';
    mount(this.topEl, [
      h('div.grp', {},
        h('span.ttl', {}, icon('store', { size: 18 }), 'نقطة البيع'),
        h('span.vp.reg', {}, `${reg?.name || ''} · ${this.me.label || ''}`),
        h('span.vp', {}, h('span.qp-avatar.xs', {}, (op?.displayName || '?').trim()[0]), op?.displayName || '')),
      h('div.grp.tabs', { role: 'tablist', 'aria-label': 'نقطة البيع' },
        h(`button.qp-tab${st.tab === 'sale' ? '.on' : ''}`, { type: 'button', role: 'tab', 'aria-selected': st.tab === 'sale' ? 'true' : 'false', on: { click: () => this.goTab('sale') } }, 'شاشة البيع'),
        h(`button.qp-tab${st.tab === 'shift' ? '.on' : ''}`, { type: 'button', role: 'tab', 'aria-selected': st.tab === 'shift' ? 'true' : 'false', on: { click: () => this.goTab('shift') } }, 'الوردية والدرج')),
      h('div.grp.tools', {},
        tb(() => this.priceCheck(), 'tag', 'فحص سعر', { key: 'F6', title: 'فحص السعر (F6)' }),
        tb(() => this.hold(), 'clock', 'تعليق', { key: 'F8', title: 'تعليق الفاتورة (F8)', badge: hn || null }),
        tb(() => this.goTab('shift'), s ? 'receipt' : 'clock', shTxt, { title: 'الوردية وإغلاقها وتقرير Z', extra: !s ? '.bad' : s.status === 'pending' ? '.warn' : '' }),
        tb(() => { st.tools = !st.tools; this.paintTop(); }, 'wrench', 'أدوات ▾', { title: 'أدوات', extra: st.tools ? '.on' : '', attrs: { 'aria-haspopup': 'menu', 'aria-expanded': st.tools ? 'true' : 'false' } }),
        tb(() => this.logoutOperator(), 'lock', 'قفل', { title: 'قفل وتبديل الكاشير' })),
    ]);
    mount(this.menuEl, st.tools ? this.toolsMenu() : []);
  }

  toolsMenu() {
    const st = this.st;
    const mi = (fn, ic, label, tail, { disabled = false, cls = '' } = {}) => h(`button.mi${cls}`, { type: 'button', role: 'menuitem', disabled, on: { click: () => { st.tools = false; this.paintTop(); fn(); } } },
      icon(ic, { size: 19 }), h('span', {}, label), tail);
    return h('div.qp-tmenu', { role: 'menu', 'aria-label': 'أدوات الكاشير' },
      mi(() => this.calculator(), 'calculator', 'الآلة الحاسبة', h('kbd', {}, 'F7')),
      mi(() => this.cashMove(), 'wallet', 'حركة الصندوق: توريد وتعزيز'),
      mi(() => this.openDrawer(), 'wallet', 'فتح الدرج بلا بيع'),
      mi(() => this.reprintLast(), 'printer', 'إعادة طباعة آخر إيصال', st.lastSale ? h('span.st', { dir: 'ltr' }, st.lastSale.number) : null, { disabled: !st.lastSale }),
      h('hr'),
      st.settings?.scale_enabled ? mi(() => this.readScale(), 'scale', 'قراءة الميزان', h('span.st', {}, 'Web Serial')) : null,
      mi(() => { st.sound = !st.sound; toast(st.sound ? 'صوت المسح مفعّل' : 'صوت المسح صامت'); }, 'bell', 'صوت المسح', h(`span.st${st.sound ? '.on' : ''}`, {}, st.sound ? 'مفعّل' : 'صامت')),
      h('hr'),
      mi(() => returnFlow(this), 'receipt', 'المرتجع والاستبدال', h('span.st', {}, 'بالفاتورة أو بلا فاتورة'), { disabled: !this.shift() }),
      mi(() => depositFlow(this), 'wallet', 'سند عربون', h('span.st', {}, 'لطلب برقمه'), { disabled: !this.shift() }),
      mi(() => { window.open('/#/pos-display', 'qayd-customer-display', 'width=960,height=680'); setTimeout(() => this.broadcastCart(), 400); }, 'eye', 'شاشة الزبون', h('span.st', {}, 'عرض السلة والإجمالي للزبون')),
      mi(() => { window.open('/#/price-kiosk', 'qayd-price-kiosk', 'width=960,height=680'); }, 'tag', 'كشك فحص السعر (للزبون)', h('span.st', {}, 'شاشة الممرات بأسعار القطعة والصندوق')));
  }

  paintBanner() {
    const s = this.shift();
    const st = this.st;
    let b = null;
    if (st.tab === 'sale' && !s) b = h('div.qp-banner.warn', { role: 'status' }, icon('alert-triangle', { size: 18 }), h('span', {}, 'لا وردية مفتوحة على هذا الدرج، فلا بيع. افتح ورديتك بعدّ الدرج.'),
      h('button.qd-link-btn', { type: 'button', on: { click: () => this.goTab('shift') } }, 'افتح الوردية'));
    else if (st.tab === 'sale' && s && s.status !== 'open') b = h('div.qp-banner.warn', { role: 'status' }, icon('lock', { size: 18 }), h('span', {}, 'الدرج مقفل للبيع حتى يعتمد مشرف فرق الإغلاق.'),
      h('button.qd-link-btn', { type: 'button', on: { click: () => this.goTab('shift') } }, 'الوردية'));
    else if (s && !s.mine && st.tab === 'sale') b = h('div.qp-banner.warn', { role: 'status' }, icon('alert-triangle', { size: 18 }), h('span', {}, `الوردية المفتوحة على هذا الدرج لـ${s.openedBy?.name || 'كاشير آخر'}.`));
    mount(this.bannerEl, b ? [b] : []);
  }

  goTab(tab) {
    this.st.tab = tab;
    this.st.tools = false;
    this.build();
  }

  paintBody() {
    if (this.st.tab === 'shift') { this.paintShift(); return; }
    const st = this.st;
    this.catEl = h('section.qp-pane.cat', { 'aria-label': 'الأصناف والبحث' });
    this.cartEl = h('section.qp-pane.cart', { 'aria-label': 'السلة' });
    const cnt = st.cart.lines.length;
    mount(this.bodyEl, [
      h('div.qp-mtabs', { role: 'tablist' },
        h(`button${st.mtab === 'cat' ? '.on' : ''}`, { type: 'button', role: 'tab', 'aria-selected': st.mtab === 'cat' ? 'true' : 'false', on: { click: () => { st.mtab = 'cat'; this.paintBody(); } } }, icon('search', { size: 15 }), 'الأصناف والبحث'),
        h(`button${st.mtab === 'cart' ? '.on' : ''}`, { type: 'button', role: 'tab', 'aria-selected': st.mtab === 'cart' ? 'true' : 'false', on: { click: () => { st.mtab = 'cart'; this.paintBody(); } } }, icon('shopping-bag', { size: 15 }), 'السلة ', h('b.cnt', {}, String(cnt)))),
      h(`div.qp-grid.m-${st.mtab}`, {}, this.catEl, this.cartEl),
    ]);
    this.paintCat();
    this.paintCart();
  }

  // ── الأصناف ──
  products() {
    const st = this.st;
    const byProduct = new Map();
    const g = st.groups.find((x) => x.id === st.grp);
    for (const r of st.rows) {
      if (g && !(g.products || []).includes(r.product_id)) continue;
      if (st.cat !== 'all' && (r.category || '') !== st.cat) continue;
      if (!byProduct.has(r.product_id)) byProduct.set(r.product_id, { id: r.product_id, name: r.product_name, category: r.category, image_url: r.image_url || null, variants: [] });
      byProduct.get(r.product_id).variants.push(r);
    }
    return [...byProduct.values()];
  }

  paintCat() {
    const st = this.st;
    const im = st.view === 'images';
    this.scanIn = h('input', { id: 'qp-scan', value: st.q, placeholder: 'امسح الباركود، أو 4*باركود، أو ابحث بالاسم', 'aria-label': 'الباركود أو البحث', autocomplete: 'off', enterkeyhint: 'done',
      on: {
        keydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); const v = this.scanIn.value; this.scanIn.value = ''; st.q = ''; this.entry(v); } },
        input: () => { st.q = this.scanIn.value; this.searchSoon(); },
      } });
    const cats = [...new Set((st.all || st.rows).map((r) => r.category).filter(Boolean))];
    this.wallEl = h(`div.qp-wall${im ? '.img' : ''}`);
    this.pickEl = h('div.qp-pick-host');
    mount(this.catEl, [
      h('div.qp-srow', {},
        h('label.qp-scan', {}, icon('search', { size: 20 }), this.scanIn, h('kbd', {}, 'F2')),
        h('div.qp-vtog', { role: 'group', 'aria-label': 'طريقة عرض الأصناف' },
          h(`button${im ? '' : '.on'}`, { type: 'button', 'aria-pressed': im ? 'false' : 'true', title: 'عرض مضغوط بلا صور', 'aria-label': 'عرض مضغوط', on: { click: () => this.setView('compact') } }, icon('layers', { size: 19 })),
          h(`button${im ? '.on' : ''}`, { type: 'button', 'aria-pressed': im ? 'true' : 'false', title: 'عرض بالصور', 'aria-label': 'عرض بالصور', on: { click: () => this.setView('images') } }, icon('package', { size: 19 })))),
      st.groups.length ? h('div.qp-row', {}, h('span.lbl', {}, 'مجموعات سريعة'), h('div.pills', {}, ...[{ id: 'all', name: 'الكل' }, ...st.groups].map((g) => h(`button.vp.sm${st.grp === g.id ? '.on' : ''}${g.color ? `.g-${g.color}` : ''}`, {
        type: 'button', 'aria-pressed': st.grp === g.id ? 'true' : 'false', on: { click: () => { st.grp = g.id; this.paintCat(); } } }, g.name)))) : null,
      cats.length ? h('div.qp-row', {}, h('span.lbl', {}, 'الأقسام'), h('div.pills', {}, ...['all', ...cats].map((c) => h(`button.vp.sm${st.cat === c ? '.on' : ''}${c === 'all' ? '' : `.${tintOf(c)}`}`, {
        type: 'button', 'aria-pressed': st.cat === c ? 'true' : 'false', on: { click: () => { st.cat = c; this.paintCat(); } } }, c === 'all' ? 'كل الأقسام' : [h('i.cdot'), c])))) : null,
      this.wallEl, this.pickEl,
    ]);
    this.paintWall();
    this.paintPick();
  }

  setView(v) {
    this.st.view = v;
    localStorage.setItem(VIEW_KEY, v);
    this.paintCat();
  }

  searchSoon() {
    clearTimeout(this.searchT);
    this.searchT = setTimeout(async () => {
      const q = this.st.q.trim();
      if (q && /^\d+\*?$|^\*/.test(q)) return; // كمية أو باركود يُكتب: لا بحث بالاسم
      await this.loadCatalog(q);
      this.paintWall();
    }, 250);
  }

  paintWall() {
    const st = this.st;
    const items = this.products();
    mount(this.wallEl, items.length ? items.map((p) => this.card(p)) : [h('p.qp-empty', {}, st.rows.length ? 'لا أصناف مطابقة للبحث أو الفلتر.' : 'لا أصناف معروضة. أضف أصنافاً بسعر بيع من «المخزون ← الأصناف».')]);
  }

  card(p) {
    const v = p.variants[0];
    const info = this.info.get(v.variant_id);
    const oh = r3(p.variants.reduce((s, x) => s + Number(x.on_hand || 0), 0));
    const nv = p.variants.length;
    const tags = [info.weighed ? h('span.bdg.wt', {}, `موزون · ${info.base}`) : null, nv > 1 ? h('span.bdg', {}, `${nv} متغيرات`) : null,
      ...info.units.slice(1).map((u) => h('span.bdg.pk', {}, `${u.unit} ${u.factor}`))].filter(Boolean);
    const stock = h(`span.stk${oh <= 0 ? '.out' : oh < 5 ? '.low' : ''}`, {}, oh <= 0 ? 'نفد' : `مخزون ${info.weighed ? oh.toFixed(3) : oh}`);
    const price = h('span.pr', {}, nv > 1 ? h('small', {}, 'من ') : null, v.price === null ? '—' : money(v.price), h('small', {}, ` د.ل / ${info.base}`));
    const cls = `button.qp-card.${tintOf(p.category || '')}${oh <= 0 ? '.out' : ''}${this.st.view === 'images' ? '.im' : ''}`;
    if (this.st.view === 'images') {
      return h(cls, { type: 'button', 'data-product': p.id, on: { click: () => this.openPick(p) } },
        h('span.ph', {}, p.image_url ? h('img.qp-img', { src: p.image_url, alt: p.name, loading: 'lazy', decoding: 'async' }) : h('b', {}, (p.name || '?').trim()[0]), stock), h('span.t', {}, p.name), tags.length ? h('span.tags', {}, ...tags) : null, price);
    }
    return h(cls, { type: 'button', 'data-product': p.id, on: { click: () => this.openPick(p) } },
      h('span.t', {}, p.name), h('span.tags', {}, ...tags),
      h('span.meta', {}, h('span.code', { dir: 'ltr' }, info.weighed ? `PLU ${info.plu}` : (v.barcode || v.sku || '')), stock), price);
  }

  canSell() {
    const s = this.shift();
    if (!s) { toast('افتح ورديتك أولاً', { kind: 'error' }); return false; }
    if (s.status !== 'open') { toast('الدرج مقفل للبيع حتى يُعتمد فرق الإغلاق', { kind: 'error' }); return false; }
    return true;
  }

  openPick(p) {
    if (!this.canSell()) return;
    const info = this.info.get(p.variants[0].variant_id);
    if (p.variants.length === 1 && info.units.length === 1 && !info.weighed) { this.addLine(p.variants[0].variant_id, info.base, 1); return; }
    this.st.pick = { product: p, variant: (p.variants.find((x) => Number(x.on_hand) > 0) || p.variants[0]).variant_id, qty: 1, weight: '' };
    this.paintPick();
  }

  paintPick() {
    const st = this.st;
    const pk = st.pick;
    if (!pk) { mount(this.pickEl, []); return; }
    const p = pk.product;
    const info = this.info.get(pk.variant);
    const head = (sub) => h('div.ph', {}, h('b', {}, p.name), h('span.sub', {}, sub),
      h('button.x', { type: 'button', 'aria-label': 'إغلاق', on: { click: () => { st.pick = null; this.paintPick(); } } }, icon('x', { size: 16 })));
    if (info.weighed) {
      const w = h('input', { id: 'qp-weight', inputmode: 'decimal', placeholder: '0.000', value: pk.weight, 'aria-label': `الوزن (${info.base})`,
        on: { input: (e) => { pk.weight = e.target.value; }, keydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); this.addWeighed(); } } } });
      mount(this.pickEl, h('div.qp-pick', {}, head('صنف موزون، أو امسح ملصق الميزان مباشرة'),
        h('div.wrow', {}, h('label.qd-inv-field', {}, h('span', {}, `الوزن (${info.base})`), w),
          st.settings?.scale_enabled ? h('button.qd-btn-secondary', { type: 'button', on: { click: () => this.readScale() } }, icon('scale', { size: 16 }), ' اقرأ من الميزان') : null,
          h('button.qd-btn-primary', { type: 'button', on: { click: () => this.addWeighed() } }, 'أضف')),
        h('p.sub', {}, `سعر ${info.base} من الخادم: `, h('b', {}, info.price === null ? '—' : money(info.price)), ` (${SOURCE[info.source] || info.source || '—'})`)));
      w.focus();
      return;
    }
    const pickUnit = (u) => { st.pick = null; this.paintPick(); this.addLine(pk.variant, u.unit, pk.qty); };
    mount(this.pickEl, h('div.qp-pick', { on: { keydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); pickUnit(info.units[0]); } } } },
      head(p.variants.length > 1 ? 'اختر المتغير، ثم اضغط الوحدة فتُضاف' : 'اضغط الوحدة فتُضاف'),
      p.variants.length > 1 ? h('div.prow', {}, h('span.lbl', {}, 'المتغير'), ...p.variants.map((x) => h(`button.vchip${x.variant_id === pk.variant ? '.on' : ''}`, {
        type: 'button', 'aria-pressed': x.variant_id === pk.variant ? 'true' : 'false', on: { click: () => { pk.variant = x.variant_id; this.paintPick(); } } },
      h('b', {}, x.variant_label || '—'), h('small', {}, Number(x.on_hand) > 0 ? `مخزون ${r3(x.on_hand)}` : 'نفد')))) : null,
      h('div.prow', {}, h('span.lbl', {}, 'الوحدة'), ...info.units.map((u) => h('button.uchip', { type: 'button', on: { click: () => pickUnit(u) } },
        h('b', {}, `+ ${u.unit}${u.factor > 1 ? ` (${u.factor})` : ''}`), u.factor === 1 && info.price !== null ? h('span', {}, money(info.price)) : h('small', {}, 'يُسعَّر من الخادم')))),
      h('div.prow', {}, h('span.lbl', {}, 'الكمية'), h('span.qbox', {},
        h('button', { type: 'button', 'aria-label': 'أنقص', on: { click: () => { pk.qty = Math.max(1, pk.qty - 1); this.paintPick(); } } }, '−'), h('span', {}, String(pk.qty)),
        h('button', { type: 'button', 'aria-label': 'زِد', on: { click: () => { pk.qty += 1; this.paintPick(); } } }, '+')), h('span.sub', {}, `Enter يضيف ${info.base} · Esc يغلق`))));
    this.pickEl.querySelector('.uchip')?.focus();
  }

  addWeighed() {
    const pk = this.st.pick;
    const q = r3(num(pk.weight));
    if (!(q > 0)) { toast('اكتب الوزن', { kind: 'error' }); return; }
    const info = this.info.get(pk.variant);
    this.st.pick = null;
    this.paintPick();
    this.addLine(pk.variant, info.base, q);
  }

  // ── السلة ──
  key(l) {
    return `${l.variant}|${l.unit}`;
  }
  activeLine() {
    return this.st.cart.lines.find((l) => this.key(l) === this.st.active) || null;
  }

  addLine(variant, unit, qty = 1, via) {
    if (!this.canSell()) return false;
    const st = this.st;
    const k = `${variant}|${unit}`;
    const ex = st.cart.lines.find((l) => this.key(l) === k);
    if (ex) ex.qty = r3(ex.qty + qty);
    else st.cart.lines.push({ variant, unit, qty: r3(qty), via });
    st.active = k;
    st.padBuf = '';
    st.padFresh = true;
    st.padMode = 'qty';
    st.flash = k;
    setTimeout(() => { if (st.flash === k) { st.flash = null; this.cartEl?.querySelector('.qp-line.flash')?.classList.remove('flash'); } }, 800);
    this.changed();
    return true;
  }

  broadcastCart() {
    if (!this.displayCh) return;
    const st = this.st;
    const store = this.me?.companyName || st.drawer?.register?.name || 'قيد';
    const register = st.drawer?.register?.name || '';
    if (!st.cart.lines.length) {
      this.displayCh.postMessage({ type: 'idle', store, register });
      return;
    }
    const q = st.quote;
    const lines = st.cart.lines.map((sl, i) => {
      const info = this.info.get(sl.variant);
      const ql = q?.lines?.[i];
      const price = ql ? Number(ql.price || 0) : 0;
      const total = ql ? Number(ql.net ?? (Number(ql.qty || sl.qty) * price)) : 0;
      return { name: info?.name || 'صنف', unit: sl.unit, qty: sl.qty, price, total };
    });
    const gross = q ? r3(q.lines.reduce((s, l) => s + Number(l.qty) * Number(l.price), 0)) : 0;
    const total = q ? Number(q.total ?? gross) : 0;
    const disc = r3(Math.max(0, gross - total));
    const currency = this.me?.currency || this.me?.baseCurrency || 'د.ل';
    this.displayCh.postMessage({ type: 'cart', store, register, currency, lines, total, disc, customerName: st.cart.customerName || '' });
  }

  /** بعد كل تغيير في السلة: تسعير من الخادم، وتسقط الموافقة السارية إن تغيّرت البصمة. */
  changed() {
    this.paintCart();
    this.broadcastCart();
    this.paintTop();
    clearTimeout(this.quoteT);
    this.quoteT = setTimeout(() => this.requote(), 120);
  }

  cartPayload() {
    const c = this.st.cart;
    return {
      lines: c.lines.map((l) => ({ variant: l.variant, unit: l.unit, qty: r3(l.qty), ...(l.price !== undefined ? { price: r3(l.price) } : {}), ...(l.discount ? { discount: l.discount } : {}) })),
      ...(c.discount ? { discount: c.discount } : {}),
      ...(c.customer ? { customer: c.customer } : {}),
    };
  }

  async requote() {
    clearTimeout(this.quoteT);
    const st = this.st;
    if (!st.cart.lines.length) { this.quoteSeq = (this.quoteSeq || 0) + 1; st.quote = null; st.quoteKey = undefined; st.quoteErr = null; this.dropApproval('فُرّغت السلة'); this.paintCart(); return; }
    const seq = (this.quoteSeq = (this.quoteSeq || 0) + 1);
    const cart = this.cartPayload();
    const key = JSON.stringify(cart);
    try {
      const q = (await post(`${POS}/quote`, { cart })).body;
      if (seq !== this.quoteSeq) return;
      st.quote = q;
      st.quoteKey = key;
      st.quoteErr = null;
      if (st.approval && st.approval.fingerprint !== q.fingerprint) this.dropApproval('السلة تغيّرت');
    } catch (e) {
      if (seq !== this.quoteSeq) return;
      if (e.code === 'PIN_REQUIRED') { this.locked(); return; }
      st.quote = null;
      st.quoteKey = key;
      st.quoteErr = e.details?.reason === 'NO_PRICE' ? `السطر ${e.details?.line ?? ''}: لا سعر بيع لهذا الصنف أو الوحدة.` : posError(e);
    }
    this.paintCart();
    this.broadcastCart();
  }

  /** التسعير الحالي فقط: رد الخادم لسلة غير السلة المعروضة (تغيّرت قبل وصوله أو بعده) لا يُعرض ولا يُبنى عليه، وإلا زحفت أسعار السطور بعد حذف سطر. */
  fresh() {
    const st = this.st;
    return st.quoteKey !== undefined && st.quoteKey === JSON.stringify(this.cartPayload());
  }

  quoteLine(i) {
    return this.fresh() && !this.st.quoteErr ? this.st.quote?.lines?.[i] || null : null;
  }

  paintCart() {
    const st = this.st;
    if (!this.cartEl || st.tab !== 'sale') return;
    const cnt = st.cart.lines.length;
    // عدّاد تبويب السلة على الجوال يُبنى في paintBody مرة واحدة، فيُحدَّث هنا مع كل إعادة رسم للسلة
    const tabCnt = this.bodyEl?.querySelector('.qp-mtabs .cnt');
    if (tabCnt) tabCnt.textContent = String(cnt);
    const fresh = this.fresh();
    const q = fresh && !st.quoteErr ? st.quote : null;
    // «…» تعني انتظار التسعير، و«—» تعني أن التسعير فشل لهذه السلة (لا تبقى «…» عالقة)
    const err = Boolean(fresh && st.quoteErr);
    const pend = err ? '—' : '…';
    const sl = this.activeLine();
    const heldList = this.held();
    const lines = st.cart.lines.map((l, i) => {
      const k = this.key(l);
      const ql = this.quoteLine(i);
      const info = this.info.get(l.variant) || {};
      const src = ql ? (SOURCE[ql.source] || ql.source) + (ql.derived ? ' · مشتق من الأساسية' : '') : pend;
      return h(`div.qp-line${st.active === k ? '.sel' : ''}${st.flash === k ? '.flash' : ''}`, { role: 'button', tabindex: '0', 'data-line': k, 'aria-pressed': st.active === k ? 'true' : 'false',
        on: { click: (e) => { if (e.target.closest('button')) return; this.select(k); }, keydown: (e) => { if (e.key === 'Enter' && e.target === e.currentTarget) this.select(k); } } },
      h('div.info', {}, h('div.nm', {}, h('b', {}, info.name || '…'), info.label ? h('span.sub', {}, info.label) : null, h('span.un', {}, l.unit)),
        h('div.src', {}, icon('tag', { size: 12 }), ` ${src} · `, h('span', {}, ql ? money(ql.price) : pend),
          l.discount ? h(`span.qd-chip${l.approval ? '.qd-chip-warn' : '.qd-chip-success'}`, {}, `خصم ${l.discount}%${l.approval ? ' بموافقة' : ''}`) : null,
          l.price !== undefined ? h('span.qd-chip.qd-chip-warn', {}, 'سعر يدوي') : null, l.via === 'scale' ? h('span.qd-chip', {}, 'ملصق ميزان') : null)),
      h('span.qbox', {},
        h('button', { type: 'button', 'aria-label': `أنقص ${info.name || ''}`, on: { click: () => { this.select(k, false); this.bump(-1); } } }, '−'),
        h('span', {}, qtyText(l.qty, info.weighed)),
        h('button', { type: 'button', 'aria-label': `زِد ${info.name || ''}`, on: { click: () => { this.select(k, false); this.bump(1); } } }, '+')),
      h('b.amt', {}, ql ? money(ql.net) : pend));
    });
    const arm = sl && st.delArm === this.key(sl);
    const dis = !sl;
    const acts = cnt ? h('div.qp-acts', { role: 'group', 'aria-label': 'إجراءات السطر المحدد' },
      h('button.ab', { type: 'button', disabled: dis, on: { click: () => this.padTo('disc') } }, h('b', {}, '%'), ' خصم السطر'),
      h('button.ab', { type: 'button', disabled: dis, on: { click: () => this.padTo('price') } }, icon('tag', { size: 16 }), ' سعر يدوي'),
      h('button.ab', { type: 'button', disabled: !sl || (this.info.get(sl.variant)?.units.length || 0) < 2, on: { click: () => this.swapUnit() } }, '⇄ الوحدة'),
      h('span.sp'),
      h(`button.ab.del${arm ? '.arm' : ''}`, { type: 'button', disabled: dis, on: { click: () => this.removeArm() } }, icon('x', { size: 16 }), arm ? ' اضغط مرة ثانية للحذف' : ' حذف السطر')) : null;
    let ban = null;
    if (st.approval) {
      ban = h('div.qp-banner.ok', { role: 'status' }, icon('check-circle-2', { size: 18 }), h('span', {}, `موافقة سارية: ${st.approval.label}. مربوطة ببصمة السلة ${st.approval.fingerprint.slice(0, 8)}…`),
        h('span.cd', { ref: (el) => { this.cdEl = el; } }, this.left()));
    } else if (st.apMsg) {
      ban = h('div.qp-banner.bad', { role: 'alert' }, icon('alert-triangle', { size: 18 }), h('span', {}, st.apMsg), h('button.qd-link-btn', { type: 'button', on: { click: () => { st.apMsg = null; this.paintCart(); } } }, 'حسناً'));
    }
    const gross = q ? r3(q.lines.reduce((s, l) => s + Number(l.qty) * Number(l.price), 0)) : 0;
    const disc = q ? r3(gross - Number(q.total)) : 0;
    const rd = q ? r3(Number(q.cash_total) - Number(q.total)) : 0;
    const pm = st.padMode;
    const slInfo = sl ? this.info.get(sl.variant) || {} : {};
    const disp = !sl ? 'اختر سطراً من السلة' : pm === 'qty' ? `كمية ${slInfo.name || ''}: ${st.padBuf || qtyText(sl.qty, slInfo.weighed)}` : pm === 'disc' ? `خصم %: ${st.padBuf || '—'} ثم «تطبيق»` : `سعر الوحدة: ${st.padBuf || '—'} ثم «تطبيق»`;
    const K = [['7'], ['8'], ['9'], ['qty', 'كمية'], ['4'], ['5'], ['6'], ['disc', 'خصم %'], ['1'], ['2'], ['3'], ['price', 'سعر'], ['.'], ['0'], ['⌫'], ['ap', 'تطبيق ↵']];
    const can = Boolean(cnt && q && !err && this.fresh() && this.open() && !st.paying);
    const cashDue = q ? Number(q.cash_total) : 0;
    mount(this.cartEl, [
      h('div.qp-custrow', {},
        h('button.qp-cust', { type: 'button', title: 'اختيار الزبون للبيع الآجل أو لسعره الخاص', on: { click: () => this.pickCustomer() } }, icon('users', { size: 16 }),
          st.cart.customer ? (st.cart.customerName || 'زبون محدد') : 'زبون نقدي', h('span.qd-muted', {}, ' ▾')),
        st.cart.customer ? h('button.qd-link-btn', { type: 'button', on: { click: () => this.setCustomer(null) } }, 'بيع نقدي') : null,
        h('button.qd-btn-secondary', { type: 'button', disabled: !cnt, on: { click: () => this.clearCart() } }, 'تفريغ السلة')),
      heldList.length ? h('div.qp-held', {}, ...heldList.map((x, i) => h('button.vp.sm', { type: 'button', on: { click: () => this.resume(i) } }, icon('clock', { size: 14 }), ` معلّقة ${i + 1} · ${x.cart.lines.length} سطر${x.total == null ? '' : ` · ${money(x.total)}`}`))) : null,
      ban,
      err ? h('p.qd-form-error', { role: 'alert' }, st.quoteErr, ' ',
        h('button.qd-link-btn', { type: 'button', on: { click: () => { st.quoteKey = undefined; st.quoteErr = null; this.paintCart(); this.requote(); } } }, 'إعادة المحاولة')) : null,
      h('div.qp-lines', {}, ...(lines.length ? lines : [h('p.qp-empty', {}, 'السلة فارغة. امسح باركوداً أو اختر صنفاً من الأصناف.')])),
      acts,
      h('div.qp-tot', {},
        h('div.r', {}, h('span', {}, `المجموع الفرعي (${cnt} صنف)`), h('b', {}, `${money(gross)} د.ل`)),
        h('div.r', {}, h('button.discbtn', { type: 'button', disabled: !cnt, on: { click: () => this.invoiceDiscount() } }, `خصم الفاتورة${st.cart.discount ? ` ${st.cart.discount}%` : ''} والسطور (اضغط للتعديل)`),
          h('b.amber', {}, `−${money(disc)} د.ل`)),
        h('div.r.grand', {}, h('span', {}, 'الإجمالي الصافي المستحق'), h('b', {}, cnt && !q ? pend : `${money(q ? q.total : 0)} د.ل`)),
        h('div.r.small', {}, h('span', {}, st.settings?.rounding_step ? `نقداً بعد التقريب: ${money(q ? q.cash_total : 0)} (${rd > 0 ? '+' : ''}${money(rd)})` : 'تقريب النقد معطّل: النقد = الإجمالي'),
          h('span', {}, 'بصمة السلة ', h('span.fp', { dir: 'ltr' }, q?.fingerprint ? `${q.fingerprint.slice(0, 8)}…` : '—'))),
        ),
      h('div.qp-console', {},
        h('div.np', {}, h('div.npdisp', { 'aria-live': 'polite' }, disp),
          h('div.np2', {}, ...K.map(([k, n]) => (n ? (k === 'ap' ? h('button.ap', { type: 'button', on: { click: () => this.padApply() } }, n)
            : h(`button.m${pm === k ? '.on' : ''}`, { type: 'button', 'aria-pressed': pm === k ? 'true' : 'false', on: { click: () => this.padTo(k) } }, n))
            : h('button', { type: 'button', 'aria-label': k === '⌫' ? 'حذف رقم' : k, on: { click: () => this.padKey(k) } }, k))))),
        h('div.payc', {}, h('div.ph2', {}, h('span', {}, 'وسائل الدفع'), st.cart.customer && st.cart.customerAvail !== undefined ? h('span', {}, `متاح آجلاً ${money(st.cart.customerAvail)}`) : null),
          h('div.legs', {}, ...[['cash', 'نقد'], ['card', 'بطاقة'], ['credit', 'آجل على الزبون'], ['split', 'تقسيم الدفع']].map(([k, x]) => h('button.leg', {
            type: 'button', disabled: !can || (k === 'credit' && !st.cart.customer), title: k === 'credit' && !st.cart.customer ? 'الآجل يحتاج زبوناً' : '', on: { click: () => this.pay(k) } }, x))),
          h('div.tender', {}, h('button', { type: 'button', disabled: !can, title: 'المبلغ المستحق نقداً بلا باقٍ', on: { click: () => this.quickCash(cashDue) } }, 'مطابق'),
            ...[20, 50, 100].map((x) => h('button', { type: 'button', disabled: !can || x < cashDue, title: x < cashDue ? 'أقل من المستحق' : `استلم ${x}`, on: { click: () => this.quickCash(x) } }, String(x)))),
          h('button.qp-pay', { type: 'button', 'aria-disabled': can ? 'false' : 'true', on: { click: () => this.pay('cash') } }, icon('receipt', { size: 18 }), ' إتمام البيع والطباعة ', h('kbd', {}, 'F9')))),
    ]);
  }

  select(k, paint = true) {
    const st = this.st;
    if (st.active !== k) { st.active = k; st.padBuf = ''; st.padFresh = true; st.padMode = 'qty'; st.delArm = null; }
    if (paint) this.paintCart();
  }

  bump(d) {
    const sl = this.activeLine();
    if (!sl) { toast('لا سطر نشط'); return; }
    const w = this.info.get(sl.variant)?.weighed;
    const step = w ? 0.25 : 1;
    sl.qty = r3(Math.max(step, sl.qty + d * step));
    this.st.flash = this.key(sl);
    this.changed();
  }

  setQty(v) {
    const sl = this.activeLine();
    if (!sl) { toast('لا سطر نشط لتغيير كميته', { kind: 'error' }); return false; }
    if (!(v > 0)) { toast('كمية غير صحيحة', { kind: 'error' }); return false; }
    const w = this.info.get(sl.variant)?.weighed;
    sl.qty = w ? r3(v) : Math.max(1, Math.round(v));
    this.st.padFresh = true;
    this.st.padBuf = '';
    this.st.flash = this.key(sl);
    this.changed();
    return true;
  }

  padTo(mode) {
    const st = this.st;
    if (!this.activeLine()) { toast('اختر سطراً من السلة أولاً'); return; }
    st.padMode = mode;
    st.padBuf = '';
    st.padFresh = true;
    this.paintCart();
  }

  padKey(k) {
    const st = this.st;
    const sl = this.activeLine();
    if (!sl) { toast('اختر سطراً من السلة أولاً'); return; }
    const w = this.info.get(sl.variant)?.weighed;
    let b = st.padFresh ? '' : st.padBuf;
    st.padFresh = false;
    if (k === '⌫') b = b.slice(0, -1);
    else if (k === '.') { if (st.padMode === 'qty' && !w) return; if (!b.includes('.')) b = `${b || '0'}.`; } else b = (b + k).slice(0, 9);
    st.padBuf = b;
    if (st.padMode === 'qty') {
      const v = num(b);
      if (v > 0) { sl.qty = w ? r3(v) : Math.round(v); this.changed(); return; }
    }
    this.paintCart();
  }

  padApply() {
    const st = this.st;
    const sl = this.activeLine();
    if (!sl) { toast('اختر سطراً من السلة أولاً'); return; }
    const v = num(st.padBuf);
    if (st.padMode === 'qty') { if (st.padBuf) this.setQty(v); return; }
    if (st.padMode === 'disc') { this.applyDiscount(sl, v); return; }
    if (st.padMode === 'price') this.applyManual(sl, v);
  }

  /** قرار السياسة للعرض فقط؛ الخادم يفرضه عند البيع (R6-6) ويربط الموافقة ببصمة السلة. */
  decide(action, value) {
    const p = this.st.policies[action] || { mode: 'approval' };
    if (p.mode === 'deny') return 'deny';
    if (p.mode === 'allow') return action.endsWith('discount') && value > this.st.discountCap ? 'approval' : 'ok';
    if (p.mode === 'cap') {
      const cap = action.endsWith('discount') ? Math.min(Number(p.cap ?? 0), this.st.discountCap) : Number(p.cap ?? 0);
      return value <= cap ? 'ok' : 'approval';
    }
    return 'approval';
  }

  async gate(action, value, label, apply, revert) {
    const d = this.decide(action, value);
    if (d === 'deny') { toast(`«${label}» غير مسموح لدورك`, { kind: 'error' }); return; }
    apply();
    if (d === 'ok') { this.changed(); return; }
    if (this.st.approval) { revert(); this.changed(); toast('أكمل البيع بالموافقة السارية أو اتركها تسقط أولاً', { kind: 'error' }); return; }
    await this.requote();
    if (!this.st.quote || this.st.quoteErr || !this.fresh()) { revert(); this.changed(); return; }
    const ap = await this.approval({ action, value, cart: this.cartPayload() }, label, `${value}${action.endsWith('discount') ? '%' : ' د.ل'}`);
    if (!ap) { revert(); this.changed(); return; }
    this.st.approval = { ...ap, action, label, fingerprint: this.st.quote.fingerprint, expires: Date.now() + 120000 };
    this.st.apMsg = null;
    this.changed();
  }

  applyDiscount(sl, pct) {
    if (!(pct >= 0 && pct <= 100)) { toast('نسبة غير صحيحة', { kind: 'error' }); return; }
    const old = { discount: sl.discount, approval: sl.approval };
    this.st.padBuf = ''; this.st.padFresh = true; this.st.padMode = 'qty';
    this.gate('line_discount', pct, 'خصم السطر', () => { sl.discount = pct || undefined; sl.approval = this.decide('line_discount', pct) === 'approval'; }, () => Object.assign(sl, old));
  }

  applyManual(sl, price) {
    if (!(price >= 0)) { toast('سعر غير صحيح', { kind: 'error' }); return; }
    const old = { price: sl.price, approval: sl.approval };
    this.st.padBuf = ''; this.st.padFresh = true; this.st.padMode = 'qty';
    this.gate('manual_price', price, 'تعديل السعر يدوياً', () => { sl.price = r3(price); sl.approval = this.decide('manual_price', price) === 'approval'; }, () => Object.assign(sl, old));
  }

  invoiceDiscount() {
    const st = this.st;
    openDialog((panel, close) => {
      const inp = h('input', { inputmode: 'decimal', value: st.cart.discount ? String(st.cart.discount) : '', 'aria-label': 'خصم الفاتورة %' });
      mount(panel, [h('h2', {}, 'خصم الفاتورة %'), h('p.qd-muted', {}, `سقف خصمك ${st.discountCap}%؛ ما فوقه يحتاج موافقة مشرف.`), h('label.qd-inv-field', {}, h('span', {}, 'النسبة'), inp),
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'إلغاء'),
          h('button.qd-btn-primary', { type: 'button', on: { click: () => close(num(inp.value)) } }, 'تطبيق'))]);
      inp.focus();
    }).then((v) => {
      if (v === undefined) return;
      if (!(v >= 0 && v <= 100)) { toast('نسبة غير صحيحة', { kind: 'error' }); return; }
      const old = st.cart.discount;
      this.gate('invoice_discount', v, 'خصم الفاتورة', () => { st.cart.discount = v || 0; }, () => { st.cart.discount = old; });
    });
  }

  swapUnit() {
    const sl = this.activeLine();
    if (!sl) return;
    const units = this.info.get(sl.variant)?.units || [];
    if (units.length < 2) return;
    const i = units.findIndex((u) => u.unit === sl.unit);
    const next = units[(i + 1) % units.length].unit;
    if (this.st.cart.lines.some((l) => l !== sl && l.variant === sl.variant && l.unit === next)) { toast('للوحدة الأخرى سطر قائم في السلة'); return; }
    sl.unit = next;
    delete sl.price;
    this.st.active = this.key(sl);
    this.changed();
  }

  removeArm() {
    const st = this.st;
    const sl = this.activeLine();
    if (!sl) return;
    const k = this.key(sl);
    if (st.delArm !== k) { st.delArm = k; this.paintCart(); clearTimeout(this.armT); this.armT = setTimeout(() => { if (st.delArm === k) { st.delArm = null; this.paintCart(); } }, 3000); return; }
    st.cart.lines = st.cart.lines.filter((l) => l !== sl);
    st.delArm = null;
    st.active = st.cart.lines.length ? this.key(st.cart.lines[st.cart.lines.length - 1]) : null;
    this.changed();
  }

  async clearCart() {
    const st = this.st;
    if (!st.cart.lines.length) return;
    const ok = await openDialog((panel, close) => mount(panel, [h('h2', {}, 'تفريغ السلة؟'), h('p.qd-muted', {}, 'تُحذف كل السطور من السلة الحالية.'),
      h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(false) } }, 'إلغاء'),
        h('button.qd-btn-danger', { type: 'button', on: { click: () => close(true) } }, 'فرّغ السلة'))]));
    if (!ok) return;
    st.cart = { lines: [], discount: 0, customer: null };
    st.active = null;
    this.dropApproval('فُرّغت السلة', true);
    this.changed();
  }

  dropApproval(why, silent = false) {
    const st = this.st;
    if (!st.approval) return;
    const { label, action } = st.approval;
    st.approval = null;
    if (action === 'invoice_discount') st.cart.discount = 0;
    for (const l of st.cart.lines) {
      if (l.approval) { if (l.discount) delete l.discount; if (l.price !== undefined) delete l.price; l.approval = false; }
    }
    if (!silent) st.apMsg = `سقطت الموافقة على «${label}» لأن ${why}. أُزيل أثرها، فاطلبها من جديد.`;
    clearTimeout(this.quoteT);
    this.quoteT = setTimeout(() => this.requote(), 50);
  }

  left() {
    const a = this.st.approval;
    if (!a) return '';
    const s = Math.max(0, Math.ceil((a.expires - Date.now()) / 1000));
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  }

  tick() {
    const a = this.st.approval;
    if (!a) return;
    if (Date.now() > a.expires) { this.dropApproval('انتهت الدقيقتان'); this.paintCart(); return; }
    if (this.cdEl) this.cdEl.textContent = this.left();
  }

  // ── الموافقة اللحظية: طلب من الخادم، ثم رمز المشرف على هذا الجهاز أو رمز من جواله ──
  /** يعيد { request, code } أو null عند الإلغاء. ask: حمولة pos.request_approval (أو type آخر: pos.request_return_approval للمرتجع). */
  async approval(ask, label, valueText, type = 'pos.request_approval') {
    const req = await this.op(type, ask);
    if (!req.result?.id) {
      if (req.error) toast(posError(req.error), { kind: 'error' });
      return null;
    }
    const request = req.result.id;
    const st = this.st;
    const approvers = st.ops.filter((o) => o.membershipId !== this.me.operator?.membershipId && !o.locked);
    return openDialog((panel, close) => {
      const s = { method: 'pin', who: null, pin: '', err: '' };
      const paint = () => {
        const dots = h('div.qp-dots', {}, ...[0, 1, 2, 3, 4, 5].map((i) => h(`i${i < s.pin.length ? '.f' : ''}`)));
        const codeIn = h('input.qp-codein', { inputmode: 'numeric', maxlength: '6', autocomplete: 'off', placeholder: '000000', 'aria-label': 'رمز الموافقة من المشرف' });
        const key = (k, l = k) => h('button.qp-key', { type: 'button', on: { click: () => press(k) } }, l);
        const press = async (k) => {
          if (k === 'del') s.pin = s.pin.slice(0, -1);
          else if (k !== 'ok' && s.pin.length < 6) s.pin += k;
          if (s.pin.length === 6 && (k === 'ok' || k !== 'del')) {
            try {
              const r = (await post(`${POS}/approvals/pin`, { request, membershipId: s.who, pin: s.pin })).body;
              close({ request, code: r.code });
              return;
            } catch (e) {
              s.pin = '';
              s.err = e.code === 'AUTH_FAILED' ? 'رمز خاطئ.' : e.code === 'PIN_LOCKED' ? 'أُقفل رمز المشرف بعد 5 محاولات.' : posError(e);
            }
          }
          paint();
        };
        mount(panel, [
          h('h2', {}, 'طلب موافقة لحظية'),
          h('dl.qp-apsum', {}, h('dt', {}, 'الإجراء'), h('dd', {}, label), h('dt', {}, 'المطلوب'), h('dd', {}, valueText),
            h('dt', {}, 'الطالب'), h('dd', {}, this.me.operator?.displayName || ''), h('dt', {}, 'الصلاحية'), h('dd', {}, 'رمز لمرة واحدة، صالح دقيقتين')),
          h('div.qp-kind', { role: 'group' },
            h(`button${s.method === 'pin' ? '.on' : ''}`, { type: 'button', 'aria-pressed': s.method === 'pin' ? 'true' : 'false', on: { click: () => { s.method = 'pin'; s.err = ''; paint(); } } }, 'رمز المشرف هنا'),
            h(`button${s.method === 'code' ? '.on' : ''}`, { type: 'button', 'aria-pressed': s.method === 'code' ? 'true' : 'false', on: { click: () => { s.method = 'code'; s.err = ''; paint(); } } }, 'رمز من المشرف')),
          s.method === 'pin' ? h('div', {},
            h('div.qp-ops.small', {}, ...(approvers.length ? approvers.map((o) => h(`button.qp-op${s.who === o.membershipId ? '.on' : ''}`, { type: 'button', on: { click: () => { s.who = o.membershipId; s.pin = ''; s.err = ''; paint(); } } },
              h('span.qp-avatar', {}, (o.displayName || '?').trim()[0]), h('span', {}, o.displayName))) : [h('p.qd-muted', {}, 'لا مشرف برمز على هذا الجهاز. اطلب الرمز من المشرف.')])),
            s.who ? h('div.qp-pinbox', {}, dots, h('div.qp-pad', {}, ...['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => key(d)), key('del', 'مسح'), key('0'), key('ok', 'وافق')))
              : h('p.qd-muted', {}, 'المشرف يختار اسمه ويكتب رمزه السري على هذا الجهاز (لا تنتهي جلستك).'))
            : h('div', {}, h('p.qd-muted', {}, 'يظهر الطلب للمشرف في «نقطة البيع ← الوردية والدرج»، فيصدر رمزاً من 6 أرقام يمليه عليك.'),
              h('label.qd-inv-field', {}, h('span', {}, 'الرمز'), codeIn),
              h('div.qd-modal-actions', {}, h('button.qd-btn-primary', { type: 'button', on: { click: () => { const c = codeIn.value.replace(/\D/g, ''); if (c.length !== 6) { s.err = 'الرمز 6 أرقام'; paint(); return; } close({ request, code: c }); } } }, 'تحقّق'))),
          h('p.qp-perr', { role: 'alert' }, s.err),
          h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(null) } }, 'إلغاء')),
        ]);
      };
      paint();
    }).then((v) => v || null);
  }

  // ── المسح والإدخال (P34) ──
  async entry(raw) {
    const t = String(raw || '').trim();
    if (!t) return;
    let m;
    let ok = false;
    if ((m = t.match(/^(\d{1,3})\*(\S+)$/))) ok = await this.scan(m[2], Number(m[1]) || 1);
    else if ((m = t.match(/^\*(\d+(?:\.\d+)?)$/)) || (m = t.match(/^(\d{1,3}(?:\.\d{1,3})?)$/))) ok = this.setQty(num(m[1]));
    else ok = await this.scan(t, 1);
    this.beep(ok ? 'ok' : 'err');
    if (!ok) {
      const lab = this.catEl?.querySelector('.qp-scan');
      lab?.classList.add('err');
      setTimeout(() => lab?.classList.remove('err'), 900);
    }
    if (this.st.q) { this.st.q = ''; await this.loadCatalog(); this.paintWall(); }
    this.scanIn?.focus();
  }

  async scan(code, mult) {
    if (!this.canSell()) return false;
    if (/^[0-9A-Za-z-]{4,64}$/.test(code) && /\d/.test(code)) {
      try {
        const r = (await get(`${POS}/lookup?code=${encodeURIComponent(code)}${this.st.cart.customer ? `&customer=${this.st.cart.customer}` : ''}`)).body;
        if (!this.info.has(r.variant_id)) {
          const rows = (await this.read(`/catalog?q=${encodeURIComponent(code)}`)).items || [];
          for (const x of rows) this.remember(x);
        }
        if (!this.info.has(r.variant_id)) this.info.set(r.variant_id, { name: r.product_name, label: r.variant_label, base: r.unit, units: [{ unit: r.unit, factor: 1 }], weighed: r.weighed, price: r.price, source: r.source });
        const qty = r.weighed ? Number(r.quantity) : Number(r.quantity || 1) * mult;
        this.addLine(r.variant_id, r.unit, qty, r.weighed ? 'scale' : undefined);
        if (r.weighed) toast(`ملصق ميزان: ${r.product_name} ${Number(r.quantity).toFixed(3)}`);
        return true;
      } catch (e) {
        if (e.code === 'PIN_REQUIRED') { this.locked(); return false; }
        if (e.details?.reason !== 'CODE_UNKNOWN' && e.code !== 'NOT_FOUND') { toast(posError(e), { kind: 'error' }); return false; }
        if (/^\d{6,}$/.test(code)) { toast(`باركود غير معروف: ${code}`, { kind: 'error' }); return false; }
      }
    }
    await this.loadCatalog(code);
    const ps = this.products();
    this.paintWall();
    if (ps.length === 1) { this.openPick(ps[0]); return true; }
    toast(ps.length ? `${ps.length} أصناف مطابقة، اختر من الشبكة` : 'لا صنف بهذا الباركود أو الاسم');
    return ps.length > 0;
  }

  beep(kind) {
    if (!this.st.sound) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      this.ac = this.ac || new Ctx();
      const ac = this.ac;
      const tone = (f, t0, dur) => {
        const o = ac.createOscillator();
        const g = ac.createGain();
        const c = ac.currentTime;
        o.type = 'sine';
        o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, c + t0);
        g.gain.exponentialRampToValueAtTime(0.12, c + t0 + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, c + t0 + dur);
        o.connect(g).connect(ac.destination);
        o.start(c + t0);
        o.stop(c + t0 + dur + 0.03);
      };
      if (kind === 'ok') tone(1320, 0, 0.08);
      else { tone(330, 0, 0.12); tone(247, 0.16, 0.18); }
    } catch { /* بلا صوت */ }
  }

  /** P31: النقر خارج قائمة «أدوات ▾» وزرها يغلقها. */
  onDocClick(e) {
    if (!this.st.tools) return;
    const t = e.target;
    // زر «أدوات ▾» يعيد رسم الشريط في معالجه، فيصل النقر هنا وهدفه مفصول عن الصفحة: لا يُعدّ نقراً خارج القائمة
    if (!(t instanceof Node) || !t.isConnected) return;
    if (this.menuEl?.contains(t) || this.topEl?.querySelector('.tools')?.contains(t)) return;
    this.st.tools = false;
    this.paintTop();
  }

  /** لوحة المفاتيح: الاختصارات، والتقاط القارئ خارج الحقول (إعادة بعد 800ms). */
  onKey(e) {
    if (!this.me?.operator || !document.body.contains(this.topEl || null)) return;
    if (document.querySelector('dialog[open]')) return;
    const st = this.st;
    const inField = e.target instanceof HTMLElement && e.target.closest('input, select, textarea');
    const fk = { F2: () => { if (st.tab !== 'sale') this.goTab('sale'); this.scanIn?.focus(); }, F6: () => this.priceCheck(), F7: () => this.calculator(), F8: () => this.hold(),
      F9: () => { if (st.tab === 'sale') this.pay('cash'); } };
    if (fk[e.key]) { e.preventDefault(); fk[e.key](); return; }
    if (e.key === 'Escape') { if (st.pick) { st.pick = null; this.paintPick(); } else if (st.tools) { st.tools = false; this.paintTop(); } return; }
    if (inField || st.tab !== 'sale') return;
    if (e.key === '+' || e.key === '-') { e.preventDefault(); this.bump(e.key === '+' ? 1 : -1); return; }
    if (e.key === 'Enter') {
      if (this.scanBuf) { e.preventDefault(); const v = this.scanBuf; this.scanBuf = ''; this.entry(v); }
      return;
    }
    if (e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const now = Date.now();
      if (now - this.scanAt > 800) this.scanBuf = '';
      this.scanAt = now;
      this.scanBuf += e.key;
    }
  }

  // ── F8 التعليق: على هذا الجهاز لهذه الوردية (O9) ──
  hold() {
    const st = this.st;
    if (!st.cart.lines.length) { toast('السلة فارغة، فلا شيء يُعلَّق'); return; }
    if (!this.shift()) { toast('افتح ورديتك أولاً', { kind: 'error' }); return; }
    this.dropApproval('عُلّقت السلة', true);
    const list = this.held();
    list.push({ cart: { ...st.cart, lines: st.cart.lines.map((l) => ({ variant: l.variant, unit: l.unit, qty: l.qty, via: l.via })) }, total: this.fresh() && !st.quoteErr ? Number(st.quote?.total || 0) : null, at: new Date().toISOString() });
    this.setHeld(list);
    st.cart = { lines: [], discount: 0, customer: null };
    st.active = null;
    this.changed();
    toast(`عُلّقت الفاتورة رقم ${list.length} على هذا الجهاز لورديتك. اضغطها في الشريط لاسترجاعها`);
  }

  resume(i) {
    const st = this.st;
    const list = this.held();
    const x = list.splice(i, 1)[0];
    if (!x) return;
    this.dropApproval('بُدّلت السلة', true);
    if (st.cart.lines.length) list.push({ cart: { ...st.cart, lines: st.cart.lines.map((l) => ({ variant: l.variant, unit: l.unit, qty: l.qty, via: l.via })) }, total: this.fresh() && !st.quoteErr ? Number(st.quote?.total || 0) : null, at: new Date().toISOString() });
    this.setHeld(list);
    st.cart = { lines: x.cart.lines, discount: 0, customer: x.cart.customer || null, customerName: x.cart.customerName, customerAvail: x.cart.customerAvail };
    st.active = null;
    this.changed();
    toast('استُرجعت المعلّقة وأُعيد تسعيرها من الخادم');
  }

  // ── F6 فاحص السعر ──
  priceCheck() {
    const st = this.st;
    openDialog((panel, close) => {
      const out = h('div.qp-pc');
      const inp = h('input', { autocomplete: 'off', placeholder: 'باركود أو اسم الصنف', 'aria-label': 'امسح أو اكتب الاسم' });
      const show = async (variant) => {
        try {
          const r = (await get(`${POS}/price?variant=${variant}${st.cart.customer ? `&customer=${st.cart.customer}` : ''}`)).body;
          mount(out, [h('p', {}, h('b', {}, r.product_name), r.variant_label ? ` · ${r.variant_label}` : '', h('span.qd-muted', {}, ` · مخزون ${r3(r.on_hand)}`)),
            h('table.qd-table.qp-pct', {}, h('thead', {}, h('tr', {}, h('th', {}, 'الوحدة'), h('th', {}, 'السعر'), h('th', {}, 'المصدر'), h('th', {}, ''))),
              h('tbody', {}, ...(r.units || []).map((u) => h('tr', {}, h('td', {}, `${u.unit}${Number(u.factor) > 1 ? ` (${Number(u.factor)})` : ''}`), h('td', {}, h('b', {}, u.price === null ? '—' : money(u.price))),
                h('td.qd-muted', {}, `${SOURCE[u.source] || u.source || '—'}${u.derived ? ' · مشتق' : ''}`),
                h('td', {}, h('button.qd-link-btn', { type: 'button', on: { click: () => { close(); if (!this.info.has(variant)) this.info.set(variant, { name: r.product_name, label: r.variant_label, base: r.units[0]?.unit, units: r.units.map((x) => ({ unit: x.unit, factor: Number(x.factor) })) }); this.addLine(variant, u.unit, 1); } } }, 'أضف')))))),
            h('p.qd-muted', {}, 'التفاصيل الكاملة لكل المرشحين في «المبيعات ← قوائم الأسعار ← معاينة السعر».')]);
        } catch (e) { mount(out, h('p.qd-form-error', {}, posError(e))); }
      };
      const find = async () => {
        const q = inp.value.trim();
        if (!q) return;
        try {
          const r = (await get(`${POS}/lookup?code=${encodeURIComponent(q)}`)).body;
          show(r.variant_id);
          return;
        } catch { /* ليس رمزاً: بحث بالاسم */ }
        const rows = (await this.read(`/catalog?q=${encodeURIComponent(q)}`).catch(() => ({ items: [] }))).items || [];
        for (const x of rows) this.remember(x);
        mount(out, rows.length ? h('div.pills', {}, ...rows.slice(0, 30).map((x) => h('button.vp.sm', { type: 'button', on: { click: () => show(x.variant_id) } }, `${x.product_name}${x.variant_label ? ` · ${x.variant_label}` : ''}`))) : h('p.qp-empty', {}, 'لا صنف مطابق'));
      };
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); find(); } });
      mount(panel, [h('h2', {}, 'فاحص السعر (F6)'), h('p.qd-muted', {}, 'من الخادم لكل وحدة تعبئة، مع المصدر.'), h('label.qd-inv-field', {}, h('span', {}, 'امسح أو اكتب الاسم'), inp), out,
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'إغلاق'))]);
      inp.focus();
    });
  }

  // ── F7 الآلة الحاسبة (محلّل آمن بلا eval) ──
  calculator() {
    const st = this.st;
    openDialog((panel, close) => {
      const inp = h('input.qp-calcin', { dir: 'ltr', autocomplete: 'off', placeholder: '45*3+12.5', 'aria-label': 'التعبير' });
      const out = h('div.qp-calcout', { 'aria-live': 'polite' }, '0.000');
      const show = () => { const v = calcEval(inp.value); out.textContent = v === null ? '…' : money(v); };
      inp.addEventListener('input', show);
      const keys = ['7', '8', '9', '÷', '4', '5', '6', '×', '1', '2', '3', '−', '0', '.', 'C', '+', '(', ')', '⌫', '='];
      mount(panel, [h('h2', {}, 'آلة حاسبة فورية (F7)'), inp, out,
        h('div.qp-ckeys', {}, ...keys.map((k) => h('button', { type: 'button', on: { click: () => {
          inp.value = k === 'C' ? '' : k === '⌫' ? inp.value.slice(0, -1) : k === '=' ? String(calcEval(inp.value) ?? inp.value) : inp.value + ({ '−': '-' }[k] || k);
          show();
        } } }, k))),
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'إغلاق'),
          h('button.qd-btn-primary', { type: 'button', on: { click: () => { const v = calcEval(inp.value); if (v === null) { toast('التعبير غير مكتمل'); return; } st.padBuf = String(r3(v)); st.padFresh = false; close(); this.paintCart(); toast(this.activeLine() ? 'نُقل الناتج إلى لوحة الأرقام، فاضغط «تطبيق»' : 'نُقل الناتج، فاختر سطراً ثم «تطبيق»'); } } }, 'انقل إلى لوحة الأرقام'))]);
      inp.focus();
    });
  }

  // ── الزبون (P25، O8): بحث بالاسم أو الهاتف، أو زبون سريع بالاسم والهاتف بحد ائتمان صفر ──
  setCustomer(c) {
    const st = this.st;
    if ((c?.id || null) === (st.cart.customer || null)) return;
    st.cart.customer = c?.id || null;
    st.cart.customerName = c?.name;
    st.cart.customerAvail = c ? r3(Number(c.credit_limit || 0) - Number(c.balance || 0)) : undefined;
    st.cart.customerSC = undefined;
    this.dropApproval('تغيّر الزبون');
    this.changed();
    // R6-7: رصيد الزبون الدائن (من المرتجعات) يظهر رِجلاً في الدفع
    if (c?.id) {
      get(`${POS}/customers/${c.id}/credit`).then((r) => {
        if (st.cart.customer === c.id) { st.cart.customerSC = Number(r.body.store_credit || 0); this.paintCart(); }
      }).catch(() => {});
    }
  }

  async pickCustomer() {
    const res = await openDialog((panel, close) => {
      const out = h('div.qp-custs');
      const inp = h('input', { autocomplete: 'off', placeholder: 'الاسم أو الهاتف (حرفان على الأقل)', 'aria-label': 'بحث الزبون' });
      const nm = h('input', { maxlength: '120', autocomplete: 'off', 'aria-label': 'اسم الزبون الجديد' });
      const ph = h('input', { inputmode: 'tel', dir: 'ltr', maxlength: '20', autocomplete: 'off', 'aria-label': 'هاتف الزبون الجديد' });
      const err = h('p.qp-perr', { role: 'alert' });
      let seq = 0;
      let t;
      const find = async () => {
        const q = inp.value.trim();
        const my = (seq += 1);
        if (q.length < 2) { mount(out, []); return; }
        try {
          const rows = (await this.read(`/customers?q=${encodeURIComponent(q)}`)).items || [];
          if (my !== seq) return;
          mount(out, rows.length ? rows.map((c) => h('button.qp-custopt', { type: 'button', on: { click: () => close(c) } },
            h('b', {}, c.name), h('span.qd-muted', { dir: 'ltr' }, c.phone || ''),
            h('span.qd-muted', {}, `الرصيد ${money(c.balance)} · الحد ${money(c.credit_limit)}`)))
            : h('p.qp-empty', {}, 'لا زبون مطابق. أضفه زبوناً سريعاً بالأسفل.'));
        } catch (e) {
          if (e.code === 'PIN_REQUIRED') { close(); this.locked(); return; }
          mount(out, h('p.qd-form-error', {}, posError(e)));
        }
      };
      inp.addEventListener('input', () => { clearTimeout(t); t = setTimeout(find, 250); });
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(t); find(); } });
      const quick = async () => {
        const name = nm.value.trim();
        if (!name) { mount(err, 'اكتب اسم الزبون'); return; }
        const phone = ph.value.trim();
        const r = await this.op('pos.quick_customer', { name, ...(phone ? { phone } : {}) });
        if (r.unknown) return;
        if (r.error) { mount(err, posError(r.error)); return; }
        if (r.result?.warnings?.length) toast('الهاتف مسجَّل لطرف آخر أيضاً، فتأكد أنه ليس الزبون نفسه');
        close({ id: r.result.id, name, phone, credit_limit: 0, balance: 0 });
      };
      mount(panel, [h('h2', {}, 'زبون الفاتورة'),
        h('p.qd-muted', {}, 'الزبون يغيّر السعر إن كان له سعر خاص، ويلزم للبيع الآجل.'),
        h('label.qd-inv-field', {}, h('span', {}, 'بحث'), inp), out,
        h('details.qp-quick', {}, h('summary', {}, 'زبون سريع بالاسم والهاتف'),
          h('p.qd-muted', {}, 'يُنشأ بحد ائتمان صفر، فلا آجل عليه حتى يحدد المدير حده.'),
          h('label.qd-inv-field', {}, h('span', {}, 'الاسم'), nm), h('label.qd-inv-field', {}, h('span', {}, 'الهاتف'), ph), err,
          h('div.qd-modal-actions', {}, h('button.qd-btn-primary', { type: 'button', on: { click: quick } }, 'أضف واختر'))),
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close('cash') } }, 'بيع نقدي بلا زبون'),
          h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'إغلاق'))]);
      inp.focus();
    });
    if (res === 'cash') this.setCustomer(null);
    else if (res?.id) this.setCustomer(res);
  }

  /** تقريب النقد المستحق للعرض بقاعدة الخادم (app.cash_round)؛ الخادم يعيد الحساب ويفرضه عند البيع. */
  roundCash(v) {
    const step = Number(this.st.settings?.rounding_step || 0);
    if (!(step > 0) || !v) return r3(v);
    const k = this.st.settings?.rounding_mode === 'customer' ? Math.sign(v) * Math.floor(Math.abs(v) / step + 1e-9) : Math.round(v / step + 1e-9);
    return r3(k * step);
  }

  async ready() {
    const st = this.st;
    if (!st.cart.lines.length) { toast('السلة فارغة'); return false; }
    if (!this.canSell() || st.paying) return false;
    if (!this.fresh() || st.quoteErr || !st.quote) await this.requote();
    if (!this.fresh() || st.quoteErr || !st.quote) { toast('تعذّر تسعير السلة، فأعد المحاولة', { kind: 'error' }); return false; }
    return true;
  }

  /** أزرار المبلغ السريع: نقد بلا نافذة (المطابق أو فئة ورقية ≥ المستحق). */
  async quickCash(tendered) {
    if (!(await this.ready())) return;
    const due = Number(this.st.quote.cash_total);
    if (tendered < due) { toast('المبلغ أقل من المستحق نقداً', { kind: 'error' }); return; }
    this.checkout({ cash: r3(tendered), card: 0, credit: 0 });
  }

  // ── F9 الدفع (P26): أرجل نقد وبطاقة وآجل؛ الحقول تحفظ النص الخام (45.5 و45.500 لا 455) ──
  async pay(kind = 'cash') {
    if (!(await this.ready())) return;
    const st = this.st;
    if (kind === 'credit' && !st.cart.customer) { toast('الآجل يحتاج زبوناً. اختر الزبون أولاً', { kind: 'error' }); return; }
    const total = Number(st.quote.total);
    const legs = await openDialog((panel, close) => {
      const raw = { cash: '', card: kind === 'card' ? String(total) : '', credit: kind === 'credit' ? String(total) : '', store: '' };
      const scAvail = st.cart.customer && Number(st.cart.customerSC) > 0 ? Number(st.cart.customerSC) : 0;
      let at = kind === 'card' || kind === 'credit' ? kind : 'cash';
      const ins = {};
      const sum = h('div.qp-paysum', { 'aria-live': 'polite' });
      const err = h('p.qp-perr', { role: 'alert' });
      const clean = (v) => {
        const [a, ...b] = String(v).replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/٫/g, '.').replace(/[^\d.]/g, '').split('.');
        return b.length ? `${a.slice(0, 9)}.${b.join('').slice(0, 3)}` : a.slice(0, 9);
      };
      const calc = () => {
        const card = r3(num(raw.card));
        const credit = r3(num(raw.credit));
        const sc = r3(num(raw.store));
        const tend = r3(num(raw.cash));
        const dueCash = r3(total - card - credit - sc);
        const cash = dueCash > 0 ? this.roundCash(dueCash) : dueCash;
        return { card, credit, sc, tend, dueCash, cash, rest: r3(cash - tend), change: r3(tend - cash) };
      };
      const why = (c) => {
        if (c.dueCash < 0) return 'البطاقة والآجل والرصيد معاً أكثر من الإجمالي';
        if (c.sc > scAvail) return `رصيد الزبون ${money(scAvail)} فقط`;
        if (c.credit > 0 && !st.cart.customer) return 'الآجل يحتاج زبوناً';
        if (c.cash <= 0 && c.tend > 0) return 'لا نقد مستحق، فامسح مبلغ النقد';
        return '';
      };
      const done = h('button.qd-btn-primary.qp-paydone', { type: 'button', on: { click: () => finish() } }, 'إتمام البيع ', h('kbd', {}, 'Enter'));
      const show = () => {
        const c = calc();
        const w = why(c);
        const avail = st.cart.customerAvail;
        const r = (k, v, cls = '') => h(`div.r${cls}`, {}, h('span', {}, k), h('b', {}, v));
        mount(sum, [r('الإجمالي المستحق', `${money(total)} د.ل`, '.big'),
          c.cash !== c.dueCash ? r('النقد بعد التقريب', `${money(c.cash)} (${c.cash > c.dueCash ? '+' : ''}${money(r3(c.cash - c.dueCash))})`) : null,
          c.rest > 0 ? r('المتبقي', money(c.rest), '.rest') : r('الباقي للزبون', money(Math.max(0, c.change)), '.change'),
          c.credit > 0 && avail !== undefined && c.credit > avail ? h('p.qp-warn', {}, `تجاوز حد الائتمان بـ ${money(r3(c.credit - avail))}: اطلب موافقة عند الإتمام`) : null]);
        mount(err, w);
        done.disabled = Boolean(w) || c.rest > 0;
      };
      const mark = () => { for (const [k, el] of Object.entries(ins)) el.closest('label')?.classList.toggle('on', k === at); };
      const field = (k, label) => {
        const el = h('input', { inputmode: 'decimal', dir: 'ltr', autocomplete: 'off', placeholder: '0.000', value: raw[k], 'aria-label': label });
        el.addEventListener('focus', () => { at = k; mark(); });
        el.addEventListener('input', () => { raw[k] = clean(el.value); if (raw[k] !== el.value) el.value = raw[k]; show(); });
        ins[k] = el;
        return h('label.qd-inv-field.qp-leg', {}, h('span', {}, label), el);
      };
      const press = (k) => {
        if (k === 'due') {
          const c = calc();
          const others = { card: c.credit + c.sc, credit: c.card + c.sc, store: c.card + c.credit }[at];
          raw[at] = String(at === 'cash' ? Math.max(0, c.cash) : r3(Math.max(0, at === 'store' ? Math.min(scAvail, total - others) : total - others)));
        } else raw[at] = k === '⌫' ? raw[at].slice(0, -1) : k === 'C' ? '' : clean(raw[at] + k);
        ins[at].value = raw[at];
        ins[at].focus();
        show();
      };
      const finish = () => {
        const c = calc();
        if (why(c) || c.rest > 0) return;
        close({ cash: c.cash > 0 ? c.tend : 0, card: c.card, credit: c.credit, store_credit: c.sc });
      };
      panel.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); finish(); } });
      const keys = ['7', '8', '9', '4', '5', '6', '1', '2', '3', '.', '0', '⌫'];
      mount(panel, [h('h2', {}, 'الدفع'),
        h(`div.qp-paylegs${scAvail ? '.four' : ''}`, {}, field('cash', 'نقد مدفوع'), field('card', 'بطاقة'), field('credit', st.cart.customer ? `آجل على ${st.cart.customerName || 'الزبون'}` : 'آجل (يحتاج زبوناً)'),
          scAvail ? field('store', `رصيد الزبون (${money(scAvail)})`) : null),
        h('div.qp-paybody', {}, h('div.np2.qp-paypad', {}, ...keys.map((k) => h('button', { type: 'button', 'aria-label': k === '⌫' ? 'حذف رقم' : k, on: { click: () => press(k) } }, k)),
          h('button.m', { type: 'button', on: { click: () => press('C') } }, 'مسح'), h('button.m', { type: 'button', on: { click: () => press('due') } }, 'المستحق')), sum),
        err,
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'رجوع ', h('kbd', {}, 'Esc')), done)]);
      mark();
      show();
      ins[at].focus();
    });
    if (legs) this.checkout(legs);
  }

  /** البيع: السلة ببصمتها والأرجل والموافقات؛ الخادم يعيد التسعير ويرفض البصمة القديمة. */
  async checkout(legs) {
    const st = this.st;
    if (st.paying) return;
    const s = this.shift();
    const q = st.quote;
    if (!s || !q || !this.fresh()) { toast('تغيّرت السلة، فأعد الدفع بعد التسعير', { kind: 'error' }); this.requote(); return; }
    const approvals = st.approval ? [{ request: st.approval.request, code: st.approval.code }] : [];
    const payload = () => ({ shift: s.id, cart: this.cartPayload(), fingerprint: q.fingerprint,
      pay: { cash: legs.cash, card: legs.card, credit: legs.credit, ...(legs.store_credit > 0 ? { store_credit: legs.store_credit } : {}) }, approvals });
    st.paying = true;
    this.paintCart();
    try {
      let r = await this.op('pos.checkout', payload());
      const avail = st.cart.customerAvail;
      if (this.reason(r) === 'APPROVAL_REQUIRED' && legs.credit > 0 && (avail === undefined || legs.credit > avail)) {
        const ap = await this.approval({ action: 'credit_over_limit', shift: s.id, amount: legs.credit, cart: this.cartPayload() }, 'آجل فوق حد الائتمان',
          `${money(legs.credit)} د.ل آجلاً على ${st.cart.customerName || 'الزبون'}`);
        if (!ap) return;
        approvals.push(ap);
        r = await this.op('pos.checkout', payload());
      }
      if (r.unknown) return;
      if (r.error) {
        const why = this.reason(r);
        if (why === 'QUOTE_STALE' || why === 'APPROVAL_CART_CHANGED') { st.quoteKey = undefined; this.requote(); }
        toast(posError(r.error), { kind: 'error' });
        return;
      }
      await this.afterSale(r.result.id, legs);
    } finally {
      st.paying = false;
      this.paintCart();
    }
  }

  async afterSale(id, legs) {
    const st = this.st;
    let rc = null;
    try { rc = (await this.read(`/receipts/${id}`)).receipt; } catch { /* يُطبع لاحقاً من «إعادة طباعة آخر إيصال» */ }
    st.lastSale = { id, number: rc?.number || '' };
    st.cart = { lines: [], discount: 0, customer: null };
    st.active = null;
    st.approval = null;
    st.apMsg = null;
    this.changed();
    const change = rc ? Number(rc.change || 0) : 0;
    if (this.displayCh) {
      this.displayCh.postMessage({
        type: 'paid',
        store: this.me?.companyName || st.drawer?.register?.name || 'قيد',
        register: st.drawer?.register?.name || '',
        number: rc?.number || '',
        total: rc ? Number(rc.total || 0) : r3((legs.cash || 0) + (legs.card || 0) + (legs.credit || 0)),
        paid: r3((legs.cash || 0) + (legs.card || 0)),
        change,
      });
    }
    toast(`تمّ البيع${rc?.number ? ` ${rc.number}` : ''}.${change > 0 ? ` الباقي للزبون ${money(change)} د.ل` : ''}${legs.credit > 0 ? ` وآجلاً ${money(legs.credit)}` : ''}`, { kind: 'success' });
    if (rc && st.settings?.print_on_checkout !== false) printSale(rc, 'receipt');
  }

  /** إعادة طباعة آخر إيصال من هذه النقطة: «نسخة رقم n»، بسياسة reprint. */
  async reprintLast() {
    const st = this.st;
    const s = this.shift();
    if (!st.lastSale) { toast('لا إيصال سابق في هذه الجلسة'); return; }
    if (!s || !s.mine || s.status !== 'open') { toast('إعادة الطباعة على ورديتك المفتوحة فقط', { kind: 'error' }); return; }
    const ok = await this.withApproval('pos.reprint', { shift: s.id, invoice: st.lastSale.id }, { action: 'reprint', shift: s.id, invoice: st.lastSale.id }, 'إعادة طباعة إيصال', st.lastSale.number);
    if (!ok) return;
    try {
      const rc = (await this.read(`/receipts/${st.lastSale.id}`)).receipt;
      printSale(rc, 'receipt', { copy: Number(rc.reprints || 0) + 1 });
    } catch (e) { toast(posError(e), { kind: 'error' }); }
  }

  /** O5: فتح الدرج بلا بيع حدثٌ مسجَّل بسبب وموافقة، يظهر في تقرير Z؛ الفتح الفعلي من الطابعة. */
  async openDrawer() {
    const s = this.shift();
    if (!s || !s.mine || s.status !== 'open') { toast('فتح الدرج على ورديتك المفتوحة فقط', { kind: 'error' }); return; }
    const reason = await openDialog((panel, close) => {
      const why = h('input', { maxlength: '300', autocomplete: 'off', placeholder: 'مثلاً: فكّة لزبون', 'aria-label': 'سبب فتح الدرج' });
      const err = h('p.qp-perr', { role: 'alert' });
      const go = () => { const v = why.value.trim(); if (v.length < 3) { mount(err, 'اكتب السبب (3 أحرف على الأقل)'); return; } close(v); };
      why.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
      mount(panel, [h('h2', {}, 'فتح الدرج بلا بيع'), h('p.qd-muted', {}, 'يُسجَّل باسمك وسببه في الوردية ويظهر في تقرير الإغلاق.'),
        h('label.qd-inv-field', {}, h('span', {}, 'السبب'), why), err,
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'إلغاء'),
          h('button.qd-btn-primary', { type: 'button', on: { click: go } }, 'سجّل وافتح'))]);
      why.focus();
    });
    if (!reason) return;
    const ok = await this.withApproval('pos.open_drawer', { shift: s.id, reason }, { action: 'open_drawer', shift: s.id }, 'فتح الدرج بلا بيع', reason);
    if (ok) toast('سُجّل فتح الدرج', { kind: 'success' });
  }

  async readScale() {
    if (!('serial' in navigator)) { toast('المتصفح لا يدعم الاتصال بالميزان (Web Serial). اكتب الوزن أو امسح ملصق الميزان.'); return; }
    try {
      const port = await navigator.serial.requestPort();
      await port.open({ baudRate: 9600 });
      const reader = port.readable.getReader();
      let text = '';
      const until = Date.now() + 2000;
      while (Date.now() < until && !/\d+\.\d+/.test(text)) {
        const { value, done } = await reader.read();
        if (done) break;
        text += new TextDecoder().decode(value);
      }
      reader.releaseLock();
      await port.close();
      const w = text.match(/(\d+\.\d+)/);
      if (!w) { toast('لم يُقرأ وزن من الميزان'); return; }
      if (this.st.pick) { this.st.pick.weight = w[1]; this.paintPick(); } else toast(`الوزن: ${w[1]}`);
    } catch { toast('تعذّرت قراءة الميزان'); }
  }

  // ── حركة الصندوق: توريد من الدرج، أو استلام تعزيز ──
  async cashMove() {
    const s = this.shift();
    if (!s || !s.mine || s.status !== 'open') { toast('حركة الصندوق على ورديتك المفتوحة فقط', { kind: 'error' }); return; }
    let floats = [];
    try { floats = (await this.read('/floats')).items || []; } catch (e) {
      if (e.code === 'PIN_REQUIRED') { this.locked(); return; }
      toast(posError(e), { kind: 'error' });
    }
    const res = await openDialog((panel, close) => {
      const m = { kind: 'drop' };
      const amt = h('input', { inputmode: 'decimal', placeholder: '0.000', 'aria-label': 'المبلغ' });
      const why = h('input', { placeholder: 'مثلاً: توريد منتصف اليوم', 'aria-label': 'السبب', maxlength: '300' });
      const err = h('p.qp-perr', { role: 'alert' });
      const paint = () => mount(panel, [h('h2', {}, 'حركة صندوق'), h('p.qd-muted', {}, 'تُسجَّل باسمك على ورديتك بتحويل خزائن.'),
        h('div.qp-kind', { role: 'group' },
          h(`button${m.kind === 'drop' ? '.on' : ''}`, { type: 'button', on: { click: () => { m.kind = 'drop'; paint(); } } }, 'توريد من الدرج'),
          h(`button${m.kind === 'float' ? '.on' : ''}`, { type: 'button', on: { click: () => { m.kind = 'float'; paint(); } } }, 'استلام تعزيز فكة')),
        m.kind === 'drop' ? h('div', {}, h('label.qd-inv-field', {}, h('span', {}, 'المبلغ'), amt), h('label.qd-inv-field', {}, h('span', {}, 'السبب'), why),
          h('p.qd-muted', {}, 'يخرج المبلغ من الدرج الآن فيقلّ المتوقع، ويبقى «في الطريق» حتى يستلمه أمين الخزينة.'), err,
          h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'إلغاء'),
            h('button.qd-btn-primary', { type: 'button', on: { click: () => {
              const a = r3(num(amt.value));
              if (!(a > 0)) { mount(err, 'اكتب المبلغ'); return; }
              if (why.value.trim().length < 3) { mount(err, 'اكتب السبب'); return; }
              close({ kind: 'drop', amount: a, reason: why.value.trim() });
            } } }, 'سجّل التوريد')))
          : h('div', {}, floats.length ? h('div.qp-floats', {}, ...floats.map((f) => h('div.fl', {}, h('div', {}, h('b', {}, money(f.amount)), h('div.qd-muted', {}, `من ${f.from_name || 'الخزينة'}`)),
            h('button.qd-btn-secondary', { type: 'button', on: { click: () => close({ kind: 'float', transfer: f.transfer_id, amount: f.amount }) } }, 'استلم')))) : h('p.qp-empty', {}, 'لا تعزيز مرسل إلى هذا الدرج.'),
            h('p.qd-muted', {}, 'التعزيز يرسله المحاسب من «المحاسبة ← حركات الخزائن»، والكاشير يستلمه هنا.'),
            h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'إغلاق')))]);
      paint();
    });
    if (!res) return;
    if (res.kind === 'drop') {
      const ok = await this.withApproval('pos.cash_drop', { shift: s.id, amount: res.amount, reason: res.reason }, { action: 'cash_move', shift: s.id, kind: 'drop', amount: res.amount }, 'توريد من الدرج', `${money(res.amount)} د.ل`);
      if (ok) toast(`سُجّل توريد ${money(res.amount)} (في الطريق إلى الخزينة)`, { kind: 'success' });
    } else {
      const ok = await this.withApproval('pos.receive_float', { shift: s.id, transfer: res.transfer }, { action: 'cash_move', shift: s.id, kind: 'float', transfer: res.transfer }, 'استلام تعزيز', `${money(res.amount)} د.ل`);
      if (ok) toast(`استُلم تعزيز ${money(res.amount)} في الدرج`, { kind: 'success' });
    }
    await this.refreshDrawer();
  }

  /** ينفّذ الأمر، وإن رد APPROVAL_REQUIRED يطلب الموافقة ويعيده بها. */
  async withApproval(type, payload, ask, label, valueText) {
    let r = await this.op(type, payload);
    if (this.reason(r) === 'APPROVAL_REQUIRED') {
      const ap = await this.approval(ask, label, valueText);
      if (!ap) return null;
      r = await this.op(type, { ...payload, approval: ap });
    }
    if (r.error) { toast(posError(r.error), { kind: 'error' }); return null; }
    return r.result || null;
  }

  async refreshDrawer() {
    try { this.st.drawer = await this.read('/drawer'); } catch (e) {
      if (e.code === 'PIN_REQUIRED') { this.locked(); return; }
      toast(posError(e), { kind: 'error' });
    }
    this.paintAll();
  }

  // ── الوردية والدرج ──
  paintShift() {
    const st = this.st;
    const s = this.shift();
    const reg = st.drawer?.register;
    const host = h('div.qp-shift');
    mount(this.bodyEl, host);
    if (st.lastClosed && !s) { this.paintClosed(host, st.lastClosed); return; }
    if (!s) {
      const prev = st.drawer?.previous;
      const form = countForm(st.count, () => {});
      mount(host, [
        h('div.qp-kpis', {}, h('div.kpi', {}, h('span', {}, 'الدرج'), h('b', {}, st.drawer?.drawer?.name || '—')),
          h('div.kpi', {}, h('span', {}, 'نقطة البيع'), h('b', {}, reg?.name || '—')),
          h('div.kpi', {}, h('span', {}, 'آخر إغلاق'), h('b', {}, prev ? `${prev.number} · ${prev.cashier || ''}` : '—'))),
        h('div.qd-card.qp-card-pad', {}, h('h2', {}, 'فتح الوردية برصيد افتتاحي'),
          h('p.qd-muted', {}, prev ? `عُدّ الفكة في الدرج. إن اختلف عدّك عن رصيد الدرج الدفتري يُسجَّل «فرق افتتاح» بمرجع الوردية السابقة ${prev.number} ولا يُحسب في عجزك. ضمن الحد تُفتح ويظهر الفرق للمشرف، وفوقه تحتاج موافقة مشرف.`
            : 'عُدّ الفكة في الدرج واكتبها بالفئات أو مجموعاً.'),
          form,
          h('div.qd-modal-actions', {}, h('button.qd-btn-primary', { type: 'button', on: { click: () => this.openShift() } }, 'افتح الوردية'))),
      ]);
      return;
    }
    const sup = st.drawer?.supervisor;
    const heldN = this.held().length;
    const kpis = h('div.qp-kpis', {},
      h('div.kpi', {}, h('span', {}, 'الوردية'), h('b', { dir: 'ltr' }, s.number), h('span.qd-chip', {}, { open: 'مفتوحة', pending: 'بانتظار اعتماد الفرق' }[s.status] || s.status)),
      h('div.kpi', {}, h('span', {}, 'فتحها'), h('b', {}, s.openedBy?.name || '—')),
      h('div.kpi', {}, h('span', {}, 'الافتتاحي'), h('b', {}, money(s.openingCount))),
      h('div.kpi', {}, h('span', {}, 'التوريد والتعزيز'), h('b', {}, `−${money(s.drops)} / +${money(s.floats)}`)),
      h('div.kpi', {}, h('span', {}, 'المتوقع في الدرج'), h('b', {}, sup && s.expected !== null ? money(s.expected) : 'مخفي حتى تسليم العد')));
    if (s.status === 'pending') {
      mount(host, [kpis, h('div.qd-card.qp-card-pad', {}, h('h2', {}, 'الفرق فوق حد الكاشير'),
        h('p', {}, `المعدود ${money(s.counted)}. الدرج مقفل للبيع حتى يعتمد مشرف الفرق من «نقطة البيع ← الوردية والدرج» في التطبيق. لا إعادة عدّ.`))]);
      return;
    }
    if (!s.mine) {
      mount(host, [kpis, h('div.qd-card.qp-card-pad', {}, h('p', {}, `هذه وردية ${s.openedBy?.name || 'كاشير آخر'}، ويغلقها صاحبها بالعدّ الأعمى.`))]);
      return;
    }
    mount(host, [kpis,
      h('div.qd-card.qp-card-pad', {}, h('h2', {}, 'إغلاق الوردية بعدٍّ أعمى'),
        heldN ? h('div.qp-banner.warn', { role: 'status' }, icon('clock', { size: 18 }), h('span', {}, `${heldN} ${heldN > 1 ? 'فواتير معلّقة' : 'فاتورة معلّقة'} على هذا الجهاز لهذه الوردية، وتُحذف عند الإغلاق.`),
          h('button.qd-link-btn', { type: 'button', on: { click: () => this.goTab('sale') } }, 'شاشة البيع')) : null,
        h('p.qd-muted', {}, 'عُدّ كل ما في الدرج. لن ترى المتوقع قبل التسليم، ويُسلَّم العد مرة واحدة، والفرق يُسجَّل باسمك في «فروق الصندوق».'),
        countForm(st.count, () => {}, { expected: sup && s.expected !== null ? Number(s.expected) : null }),
        h('div.qd-modal-actions', {}, h('button.qd-btn-primary', { type: 'button', on: { click: () => this.closeShift() } }, 'سلّم العد وأغلق')))]);
  }

  countPayload() {
    const c = this.st.count;
    const v = countValue(c);
    const denominations = c.mode === 'den' ? DENOMS.filter(([d]) => Number(c.den[d]) > 0).map(([d]) => ({ value: d, quantity: Number(c.den[d]) })) : undefined;
    return { value: v, denominations };
  }

  async openShift() {
    const { value, denominations } = this.countPayload();
    const payload = { openingCount: value, ...(denominations?.length ? { denominations } : {}) };
    const r = await this.withApproval('pos.open_shift', payload, { action: 'opening_difference', count: value }, 'فرق الافتتاح', `${money(value)} د.ل معدود`);
    if (!r) return;
    this.st.count = { mode: 'den', den: {}, total: '' };
    this.st.lastClosed = null;
    toast('فُتحت الوردية', { kind: 'success' });
    await this.refreshDrawer();
    this.goTab('sale');
  }

  async closeShift() {
    const s = this.shift();
    const { value, denominations } = this.countPayload();
    const sure = await openDialog((panel, close) => mount(panel, [h('h2', {}, `تسليم العد ${money(value)} د.ل؟`), h('p.qd-muted', {}, 'يُسلَّم العد مرة واحدة ولا يُعدَّل بعده.'),
      this.held().length ? h('p.qd-form-error', {}, 'الفواتير المعلّقة على هذا الجهاز تُحذف عند الإغلاق.') : null,
      h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(false) } }, 'رجوع'),
        h('button.qd-btn-primary', { type: 'button', on: { click: () => close(true) } }, 'سلّم وأغلق'))]));
    if (!sure) return;
    const r = await this.op('pos.close_shift', { shift: s.id, count: value, ...(denominations?.length ? { denominations } : {}) });
    if (r.error) { toast(posError(r.error), { kind: 'error' }); return; }
    if (r.unknown) return;
    localStorage.removeItem(HELD_KEY(s.id));
    this.st.count = { mode: 'den', den: {}, total: '' };
    try {
      const z = await this.read(`/shifts/${s.id}`);
      this.st.lastClosed = z;
    } catch { this.st.lastClosed = null; }
    await this.refreshDrawer();
  }

  paintClosed(host, z) {
    const s = z.shift;
    const d = Number(s.difference || 0);
    mount(host, h('div.qd-card.qp-card-pad', {}, h('h2', {}, `${s.status === 'pending' ? 'سُلّم العد، والفرق بانتظار المشرف' : 'أُغلقت الوردية'} `, h('span', { dir: 'ltr' }, s.number)),
      h('div.qp-res', {}, h('div', {}, h('span', {}, 'المتوقع'), h('b', {}, s.expected === null ? '—' : money(s.expected))), h('div', {}, h('span', {}, 'المعدود'), h('b', {}, money(s.counted))),
        h(`div.${d < 0 ? 'short' : d > 0 ? 'over' : 'zero'}`, {}, h('span', {}, d < 0 ? 'عجز' : d > 0 ? 'زيادة' : 'لا فرق'), h('b', {}, money(Math.abs(d))))),
      h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => printZ(z, this.st.drawer?.register?.name) } }, icon('printer', { size: 16 }), ' تقرير الإغلاق 80mm'),
        h('button.qd-btn-primary', { type: 'button', on: { click: () => { this.st.lastClosed = null; this.paintShift(); } } }, 'وردية جديدة'))));
  }
}

/** تقرير Z بطراز الطباعة الموحد (إيصال 80mm). */
export function printZ(z, registerName) {
  const s = z.shift;
  const d = Number(s.difference || 0);
  // R6-6: المبيعات بأرجلها والتقريب الفعلي من فواتير الوردية المرحّلة (لا صفر ثابت)، وأحداث الدرج وإعادة الطباعة
  const rows = [['عدد الفواتير', String(s.invoices || 0)], ['إجمالي المبيعات', money(s.sales || 0)], Number(s.discounts) ? ['منها خصومات', money(s.discounts)] : null,
    ['مبيعات بطاقة', money(s.cardSales || 0)], ['مبيعات آجلة', money(s.creditSales || 0)], ['تقريب النقد', money(s.rounding || 0)],
    ['الافتتاحي', money(s.openingCount)], ['مقبوض نقداً', money(s.cashSales || 0)],
    Number(s.floats) ? ['تعزيز مستلم', money(s.floats)] : null, Number(s.drops) ? ['توريد من الدرج', `−${money(s.drops)}`] : null,
    Number(s.openingDifference) ? ['فرق الافتتاح', money(s.openingDifference)] : null,
    ['المتوقع', s.expected === null ? '—' : money(s.expected)], ['المعدود', money(s.counted)], [d < 0 ? 'عجز' : d > 0 ? 'زيادة' : 'الفرق', money(Math.abs(d))],
    ['فتح الدرج بلا بيع', String(s.drawerOpens || 0)], ['إعادة طباعة إيصال', String(s.reprints || 0)]].filter(Boolean);
  printPurchaseDoc({ kind: 'receipt', title: 'تقرير إغلاق الوردية', meta: [['الوردية', s.number], ['نقطة البيع', registerName || '—'], ['الكاشير', s.openedBy?.name || '—'],
    ['الفتح', s.openedAt ? new Date(s.openedAt).toLocaleString('ar-LY', { timeZone: 'Africa/Tripoli' }) : '—'], ['الإغلاق', s.closedAt ? new Date(s.closedAt).toLocaleString('ar-LY', { timeZone: 'Africa/Tripoli' }) : '—']],
  head: ['البند', 'المبلغ'], rows, signs: h('p', {}, 'توقيع الكاشير ............') });
}
