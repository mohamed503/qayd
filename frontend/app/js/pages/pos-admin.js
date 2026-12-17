// الإدارة ← نقطة البيع (R6-5، P10 وP21 وP25): الأجهزة ونقاط البيع، والرمز السري، وسياسات الإجراءات، وإعدادات نقطة البيع.
// كل تغيير بأمر من الخادم؛ الشاشة لا تقرر صلاحية ولا سعراً.
import { h, mount } from '../dom.js';
import { list, get } from '../api.js';
import { hasAny } from '../state.js';
import { registerPage } from '../router.js';
import { dateTime } from '../format.js';
import { toast } from '../components/toast.js';
import { openDialog } from '../components/dialog.js';
import { pickItems } from '../components/item-picker.js';
import { loadAll } from './accounts.js';
import { run, cbase, posError, ACTION, setMyPin } from './pos-common.js';

const page = (title, lead, ...kids) => h('div.qd-page.qp-admin', {}, h('div.qd-coa-head', {}, h('h1', {}, title)), lead ? h('p.qd-muted', {}, lead) : null, ...kids);

/** نافذة سبب إلزامي (3–300 حرف). تعيد النص أو null. */
export function askReason(title, hint, label = 'نفّذ', danger = false) {
  return openDialog((panel, close) => {
    const inp = h('textarea', { rows: '2', maxlength: '300', 'aria-label': 'السبب' });
    const err = h('p.qp-perr', { role: 'alert' });
    mount(panel, [h('h2', {}, title), hint ? h('p.qd-muted', {}, hint) : null, h('label.qd-inv-field', {}, h('span', {}, 'السبب'), inp), err,
      h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(null) } }, 'إلغاء'),
        h(`button.${danger ? 'qd-btn-danger' : 'qd-btn-primary'}`, { type: 'button', on: { click: () => { const v = inp.value.trim(); if (v.length < 3) { err.textContent = 'اكتب السبب (3 أحرف على الأقل).'; return; } close(v); } } }, label))]);
    inp.focus();
  }).then((v) => v || null);
}

// ── الأجهزة ونقاط البيع ──
const DSTATUS = { pending: ['بانتظار الاعتماد', 'qd-chip-warn'], active: ['معتمد', 'qd-chip-success'], suspended: ['موقوف', 'qd-chip-danger'], revoked: ['ملغى', ''] };

registerPage('pos-devices', (container) => {
  const s = { devices: [], registers: [] };
  const box = h('section.qd-card.qp-card-pad');
  mount(container, page('الأجهزة ونقاط البيع', 'جهاز الكاشير متصفح مسجَّل بمفتاح لا يغادره. أصدر رمز تسجيل (15 دقيقة) واكتبه في «نقطة البيع ← الكاشير» على الجهاز، ثم اعتمده وعيّنه لنقطة بيع.',
    h('div.qd-modal-actions', {}, h('button.qd-btn-primary', { type: 'button', on: { click: () => issueCode() } }, '+ رمز تسجيل جهاز')), box));
  const regName = (id) => s.registers.find((r) => r.id === id)?.name || '—';

  async function load() {
    try {
      [s.devices, s.registers] = await Promise.all([loadAll(`${cbase()}/devices`), loadAll(`${cbase()}/registers`).catch(() => [])]);
    } catch (e) { toast(posError(e), { kind: 'error' }); }
    paint();
  }
  function paint() {
    const live = s.devices.filter((d) => d.status !== 'revoked');
    mount(box, live.length ? h('table.qd-table.stack.qp-devices', {}, h('thead', {}, h('tr', {}, ...['الجهاز', 'الحالة', 'نقطة البيع', 'بصمة المفتاح', ''].map((x) => h('th', {}, x)))),
      h('tbody', {}, ...live.map((d) => h('tr', { 'data-device': d.id },
        h('td.line', { 'data-l': 'الجهاز' }, h('b', {}, d.label), h('div.qd-muted', {}, dateTime(d.created_at))),
        h('td.line', { 'data-l': 'الحالة' }, h(`span.qd-chip.${DSTATUS[d.status]?.[1] || ''}`, {}, DSTATUS[d.status]?.[0] || d.status)),
        h('td.line', { 'data-l': 'نقطة البيع' }, d.register_id ? regName(d.register_id) : h('span.qd-muted', {}, 'غير معيَّن')),
        h('td.line', { 'data-l': 'بصمة المفتاح' }, h('code', { dir: 'ltr' }, d.fingerprint || '—')),
        h('td', {}, h('div.qp-rowacts', {}, ...actions(d))))))) : h('p.qp-empty', {}, 'لا أجهزة بعد.'));
  }
  function actions(d) {
    const b = (label, fn, cls = '.qd-btn-secondary') => h(`button${cls}`, { type: 'button', on: { click: fn } }, label);
    if (d.status === 'pending') return [b('اعتماد وتعيين لنقطة بيع', () => approve(d), '.qd-btn-primary'), b('إلغاء', () => setStatus(d, 'revoked'), '.qd-link-btn')];
    if (d.status === 'active') return [b(d.register_id ? 'نقل' : 'تعيين', () => assign(d)), d.register_id ? b('إلغاء التعيين', () => unassign(d)) : null, b('إيقاف', () => setStatus(d, 'suspended'), '.qd-link-btn')];
    if (d.status === 'suspended') return [b('تفعيل', () => setStatus(d, 'active')), b('إلغاء نهائي', () => setStatus(d, 'revoked'), '.qd-link-btn')];
    return [];
  }
  async function issueCode() {
    const label = await openDialog((panel, close) => {
      const inp = h('input', { maxlength: '80', placeholder: 'مثلاً: كاشير 1 · فرع طرابلس', 'aria-label': 'اسم الجهاز' });
      mount(panel, [h('h2', {}, 'رمز تسجيل جهاز'), h('label.qd-inv-field', {}, h('span', {}, 'اسم الجهاز'), inp),
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close('') } }, 'إلغاء'),
          h('button.qd-btn-primary', { type: 'button', on: { click: () => close(inp.value.trim()) } }, 'أصدر الرمز'))]);
      inp.focus();
    });
    if (!label) return;
    const out = await run('devices.issue_code', { label });
    if (!out?.code) return;
    await openDialog((panel, close) => mount(panel, [h('h2', {}, `رمز تسجيل «${label}»`), h('p.qd-muted', {}, 'اكتبه على الجهاز في «نقطة البيع ← الكاشير». صالح 15 دقيقة ولمرة واحدة، ولا يظهر مرة أخرى.'),
      h('div.qp-bigcode', { dir: 'ltr' }, out.code), h('div.qd-modal-actions', {}, h('button.qd-btn-primary', { type: 'button', on: { click: () => close() } }, 'تم'))]));
    load();
  }
  function pickRegister(title, current) {
    return openDialog((panel, close) => {
      const sel = h('select', { 'aria-label': 'نقطة البيع' }, ...s.registers.filter((r) => r.status !== 'inactive').map((r) => h('option', { value: r.id, selected: r.id === current }, `${r.name} (${r.code})`)));
      mount(panel, [h('h2', {}, title), s.registers.length ? h('label.qd-inv-field', {}, h('span', {}, 'نقطة البيع'), sel) : h('p.qd-muted', {}, 'لا نقاط بيع. أضفها من «الإدارة ← الفروع».'),
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(null) } }, 'إلغاء'),
          h('button.qd-btn-primary', { type: 'button', disabled: !s.registers.length, on: { click: () => close(sel.value) } }, 'متابعة'))]);
    });
  }
  async function approve(d) {
    const reg = await pickRegister(`اعتماد «${d.label}»`, null);
    if (!reg) return;
    if (await run('devices.approve', { device: d.id, register: reg }, { expectedVersion: d.version })) { toast('اعتُمد الجهاز وعُيّن', { kind: 'success' }); load(); }
  }
  async function assign(d) {
    const reg = await pickRegister(`نقل «${d.label}»`, d.register_id);
    if (!reg || reg === d.register_id) return;
    const reason = await askReason('سبب النقل');
    if (reason && await run('devices.assign', { device: d.id, register: reg, reason }, { expectedVersion: d.version })) load();
  }
  async function unassign(d) {
    const reason = await askReason(`إلغاء تعيين «${d.label}»`, 'يتوقف البيع عليه حتى يُعيَّن من جديد.');
    if (reason && await run('devices.unassign', { device: d.id, reason }, { expectedVersion: d.version })) load();
  }
  async function setStatus(d, status) {
    const t = { suspended: 'إيقاف الجهاز', active: 'تفعيل الجهاز', revoked: 'إلغاء الجهاز نهائياً' }[status];
    const reason = await askReason(`${t}: ${d.label}`, status === 'revoked' ? 'لا رجعة فيه؛ يلزم تسجيل الجهاز من جديد.' : null, t, status !== 'active');
    if (reason && await run('devices.set_status', { device: d.id, status, reason }, { expectedVersion: d.version })) load();
  }
  load();
});

// ── الرمز السري ──
const PIN = { set: ['معيَّن', 'qd-chip-success'], none: ['بلا رمز', ''], locked: ['مقفل بعد 5 محاولات', 'qd-chip-danger'] };

registerPage('pos-pins', (container) => {
  const box = h('section.qd-card.qp-card-pad');
  let rows = [];
  mount(container, page('الرمز السري', 'لكل عضو رمز من 6 أرقام يدخل به نقطة البيع وحدها، يعيّنه بنفسه. بعد 5 محاولات خاطئة يُقفل حتى يمسحه المالك هنا فيعيّن صاحبه رمزاً جديداً.',
    h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: async () => { if (await setMyPin()) load(); } } }, 'عيّن رمزي السري')), box));
  async function load() {
    try { rows = await loadAll(`${cbase()}/member-pins`); } catch (e) { rows = []; toast(posError(e), { kind: 'error' }); }
    mount(box, rows.length ? h('table.qd-table.stack.qp-pins', {}, h('thead', {}, h('tr', {}, ...['العضو', 'الرمز', 'عُيّن في', ''].map((x) => h('th', {}, x)))),
      h('tbody', {}, ...rows.map((m) => h('tr', { 'data-member': m.id },
        h('td.line', { 'data-l': 'العضو' }, h('b', {}, m.display_name), m.status !== 'active' ? h('span.qd-chip', {}, m.status) : null),
        h('td.line', { 'data-l': 'الرمز' }, h(`span.qd-chip.${PIN[m.pin]?.[1] || ''}`, {}, PIN[m.pin]?.[0] || m.pin)),
        h('td.line', { 'data-l': 'عُيّن في' }, m.pin_set_at ? dateTime(m.pin_set_at) : '—'),
        h('td', {}, m.pin !== 'none' ? h('button.qd-btn-secondary', { type: 'button', on: { click: () => clear(m) } }, 'مسح الرمز') : null))))) : h('p.qp-empty', {}, 'لا أعضاء.'));
  }
  async function clear(m) {
    const reason = await askReason(`مسح رمز ${m.display_name}`, 'يُمسح الرمز فلا يدخل نقطة البيع حتى يعيّن رمزاً جديداً بنفسه.', 'امسح الرمز', true);
    if (reason && await run('pins.clear', { membership: m.id, reason })) { toast('مُسح الرمز', { kind: 'success' }); load(); }
  }
  load();
});

// ── سياسات الإجراءات ──
const MODE = { allow: 'مسموح', cap: 'مسموح حتى سقف', approval: 'بموافقة مشرف', deny: 'ممنوع' };
const POLICY_ACTIONS = ['line_discount', 'invoice_discount', 'manual_price', 'below_cost', 'void_cart', 'open_drawer', 'reprint', 'close_difference', 'cash_move', 'credit_over_limit', 'return_without_invoice'];
const isPct = (a) => a === 'line_discount' || a === 'invoice_discount';

registerPage('pos-policies', (container) => {
  const box = h('section.qd-card.qp-card-pad');
  let rows = [];
  let role = null;
  mount(container, page('سياسات الإجراءات', 'لكل دور ولكل إجراء حساس: مسموح، أو مسموح حتى سقف، أو بموافقة مشرف لحظية، أو ممنوع. السقف 0 يعني سقف «إعدادات نقطة البيع». الخادم يفرضها عند كل أمر.', box));
  async function load() {
    try { rows = (await list(`${cbase()}/pos-policies`)).items || []; } catch (e) { rows = []; toast(posError(e), { kind: 'error' }); }
    const roles = [...new Map(rows.map((r) => [r.role_id, r])).values()];
    if (!role || !roles.some((r) => r.role_id === role)) role = roles[0]?.role_id || null;
    paint(roles);
  }
  function paint(roles) {
    if (!roles.length) { mount(box, h('p.qp-empty', {}, 'لا أدوار.')); return; }
    const mine = rows.filter((r) => r.role_id === role);
    mount(box, [h('label.qd-inv-field.qp-role', {}, h('span', {}, 'الدور'), h('select', { on: { change: (e) => { role = e.target.value; paint(roles); } } },
      ...roles.map((r) => h('option', { value: r.role_id, selected: r.role_id === role }, r.role_name)))),
    h('table.qd-table.stack.qp-policies', {}, h('thead', {}, h('tr', {}, h('th', {}, 'الإجراء'), h('th', {}, 'القرار'), h('th', {}, 'السقف'), h('th', {}, ''))),
      h('tbody', {}, ...POLICY_ACTIONS.map((a) => {
        const p = mine.find((r) => r.action === a) || { mode: 'approval', cap: null };
        const f = { mode: p.mode, cap: p.cap === null || p.cap === undefined ? '' : String(Number(p.cap)) };
        const cap = h('input.qd-inv-num', { inputmode: 'decimal', dir: 'ltr', value: f.cap, disabled: f.mode !== 'cap', 'aria-label': `سقف ${ACTION[a]}`, on: { input: (e) => { f.cap = e.target.value; } } });
        return h('tr', { 'data-action': a },
          h('td.line', { 'data-l': 'الإجراء' }, ACTION[a] || a, p.custom ? h('span.qd-chip.qd-chip-accent', {}, 'مخصص') : null),
          h('td.line', { 'data-l': 'القرار' }, h('select', { 'aria-label': `قرار ${ACTION[a]}`, on: { change: (e) => { f.mode = e.target.value; cap.disabled = f.mode !== 'cap'; } } },
            ...Object.entries(MODE).map(([k, v]) => h('option', { value: k, selected: f.mode === k }, v)))),
          h('td.line', { 'data-l': isPct(a) ? 'السقف %' : 'السقف د.ل' }, cap, h('span.qd-muted', {}, isPct(a) ? ' %' : ' د.ل')),
          h('td', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: async () => {
            const payload = { role, action: a, mode: f.mode, ...(f.mode === 'cap' ? { cap: Number(f.cap || 0) } : {}) };
            if (await run('pos.set_policy', payload)) { toast('حُفظت السياسة', { kind: 'success' }); load(); }
          } } }, 'احفظ')));
      })))]);
  }
  load();
});

// ── إعدادات نقطة البيع ──
const COLORS = { emerald: 'زمردي', sky: 'سماوي', amber: 'كهرماني', rose: 'وردي', violet: 'بنفسجي', slate: 'رمادي' };

registerPage('pos-settings', (container) => {
  const canEdit = hasAny(['pos.settings.manage']);
  const box = h('div');
  mount(container, page('إعدادات نقطة البيع', 'سقوف الخصم والفروق، وتقريب النقد (معطّل افتراضياً)، والميزان، وطريقة عرض الأصناف، والمجموعات السريعة.', box));
  let st = null;
  async function load() {
    try {
      const r = await get(`${cbase()}/pos-settings`);
      st = r.body.items ? r.body.items[0] : r.body;
    } catch (e) { mount(box, h('p.qd-form-error', {}, posError(e))); return; }
    paint();
  }
  function paint() {
    const s = { ...st.settings };
    const msg = h('div');
    const numIn = (k, label, suffix) => h('label.qd-inv-field', {}, h('span', {}, label), h('span.qp-inline', {}, h('input.qd-inv-num', { inputmode: 'decimal', dir: 'ltr', disabled: !canEdit, value: s[k] === null || s[k] === undefined ? '' : String(Number(s[k])), 'aria-label': label,
      on: { input: (e) => { s[k] = e.target.value === '' ? null : Number(e.target.value); } } }), suffix ? h('span.qd-muted', {}, suffix) : null));
    const sel = (k, label, opts) => h('label.qd-inv-field', {}, h('span', {}, label), h('select', { disabled: !canEdit, 'aria-label': label, on: { change: (e) => { s[k] = opts.find(([v]) => String(v) === e.target.value)[0]; } } },
      ...opts.map(([v, l]) => h('option', { value: String(v), selected: String(s[k]) === String(v) }, l))));
    const chk = (k, label) => h('label.qp-check', {}, h('input', { type: 'checkbox', checked: Boolean(s[k]), disabled: !canEdit, on: { change: (e) => { s[k] = e.target.checked; } } }), label);
    const save = async () => {
      const keys = ['discount_max_pct', 'cash_difference_max', 'approve_cash_difference_max', 'approve_discount_max_pct', 'rounding_step', 'rounding_mode', 'scale_enabled', 'scale_weight_prefix', 'scale_price_prefix', 'scale_plu_digits', 'scale_divisor', 'product_view', 'scan_sound'];
      const payload = {};
      for (const k of keys) if (s[k] !== undefined && !(s[k] === null && k !== 'rounding_step')) payload[k] = s[k];
      if (await run('pos.set_settings', payload, { msg })) { toast('حُفظت الإعدادات', { kind: 'success' }); load(); }
    };
    mount(box, [
      h('section.qd-card.qp-card-pad', {}, h('h2', {}, 'السقوف'),
        h('div.qp-grid2', {}, numIn('discount_max_pct', 'أقصى خصم للكاشير', '%'), numIn('approve_discount_max_pct', 'أقصى خصم بموافقة مشرف', '%'),
          numIn('cash_difference_max', 'فرق الصندوق المسموح للكاشير', 'د.ل'), numIn('approve_cash_difference_max', 'فرق الصندوق بموافقة مشرف', 'د.ل'))),
      h('section.qd-card.qp-card-pad', {}, h('h2', {}, 'تقريب النقد'),
        h('p.qd-muted', {}, 'معطّل افتراضياً. عند تفعيله يُقرَّب مبلغ النقد وحده، ويُقيَّد الفرق في حساب «فروق التقريب».'),
        h('div.qp-grid2', {}, sel('rounding_step', 'خطوة التقريب', [[null, 'معطّل'], [0.05, '0.050'], [0.1, '0.100'], [0.25, '0.250'], [0.5, '0.500'], [1, '1.000']]),
          sel('rounding_mode', 'الاتجاه', [['nearest', 'لأقرب قيمة'], ['customer', 'لصالح الزبون (للأسفل)']]))),
      h('section.qd-card.qp-card-pad', {}, h('h2', {}, 'الميزان وملصقاته'),
        chk('scale_enabled', 'تفعيل الميزان وملصقات الوزن والسعر'),
        h('div.qp-grid2', {}, sel('scale_weight_prefix', 'بادئة ملصق الوزن', [...Array(10)].map((_, i) => [`2${i}`, `2${i}`])),
          sel('scale_price_prefix', 'بادئة ملصق السعر', [...Array(10)].map((_, i) => [`2${i}`, `2${i}`])),
          sel('scale_plu_digits', 'خانات رمز الصنف PLU', [[4, '4'], [5, '5'], [6, '6']]),
          sel('scale_divisor', 'قاسم القيمة', [[1, '1'], [10, '10'], [100, '100'], [1000, '1000 (الوزن بالغرام)']])),
        canEdit ? h('button.qd-btn-secondary', { type: 'button', on: { click: () => setPlu() } }, 'رمز الميزان لصنف') : null),
      h('section.qd-card.qp-card-pad', {}, h('h2', {}, 'شاشة الكاشير'),
        h('div.qp-grid2', {}, sel('product_view', 'عرض الأصناف الافتراضي', [['compact', 'مضغوط بلا صور'], ['images', 'بالصور']]), chk('scan_sound', 'صوت عند المسح'))),
      msg,
      canEdit ? h('div.qd-modal-actions', {}, h('button.qd-btn-primary', { type: 'button', on: { click: save } }, 'احفظ الإعدادات')) : null,
      groupsCard(),
    ]);
  }
  async function setPlu() {
    const [x] = await pickItems({ title: 'صنف موزون', withQty: false });
    if (!x) return;
    const plu = await openDialog((panel, close) => {
      const inp = h('input', { inputmode: 'numeric', maxlength: '6', dir: 'ltr', 'aria-label': 'رمز الميزان' });
      mount(panel, [h('h2', {}, `رمز الميزان: ${x.item.name}${x.variant.label ? ` · ${x.variant.label}` : ''}`), h('p.qd-muted', {}, '4 إلى 6 أرقام كما في الميزان. اتركه فارغاً لإزالته.'),
        h('label.qd-inv-field', {}, h('span', {}, 'PLU'), inp),
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(undefined) } }, 'إلغاء'),
          h('button.qd-btn-primary', { type: 'button', on: { click: () => close(inp.value.trim()) } }, 'احفظ'))]);
    });
    if (plu === undefined) return;
    if (await run('pos.set_scale_plu', { variant: x.variant.id, ...(plu ? { plu } : {}) })) toast(plu ? `عُيّن الرمز ${plu}` : 'أُزيل رمز الميزان', { kind: 'success' });
  }
  function groupsCard() {
    const groups = (st.quick_groups || []).map((g) => ({ ...g, products: [...(g.products || [])] }));
    const host = h('section.qd-card.qp-card-pad');
    const msg = h('div');
    const paintG = () => mount(host, [h('h2', {}, 'المجموعات السريعة'), h('p.qd-muted', {}, 'حتى 12 مجموعة تظهر أعلى شاشة الكاشير، في كل منها حتى 60 صنفاً.'),
      ...groups.map((g, i) => h('div.qp-group', {},
        h('input', { value: g.name, maxlength: '40', disabled: !canEdit, 'aria-label': 'اسم المجموعة', on: { input: (e) => { g.name = e.target.value; } } }),
        h('select', { disabled: !canEdit, 'aria-label': 'اللون', on: { change: (e) => { g.color = e.target.value; } } }, ...Object.entries(COLORS).map(([k, v]) => h('option', { value: k, selected: (g.color || 'emerald') === k }, v))),
        h('span.qd-muted', {}, `${g.products.length} صنف`),
        canEdit ? h('button.qd-btn-secondary', { type: 'button', on: { click: async () => {
          const picked = await pickItems({ title: `أصناف «${g.name}»`, withQty: false });
          if (!picked.length) return;
          for (const { item } of picked) if (!g.products.includes(item.id)) g.products.push(item.id);
          g.products = g.products.slice(0, 60);
          paintG();
        } } }, '+ أصناف') : null,
        canEdit && g.products.length ? h('button.qd-link-btn', { type: 'button', on: { click: () => { g.products = []; paintG(); } } }, 'إفراغ') : null,
        canEdit ? h('button.qd-link-btn', { type: 'button', on: { click: () => { groups.splice(i, 1); paintG(); } } }, 'حذف') : null)),
      canEdit && groups.length < 12 ? h('button.qd-btn-secondary', { type: 'button', on: { click: () => { groups.push({ name: 'مجموعة جديدة', color: 'emerald', products: [] }); paintG(); } } }, '+ مجموعة') : null,
      msg,
      canEdit ? h('div.qd-modal-actions', {}, h('button.qd-btn-primary', { type: 'button', on: { click: async () => {
        const payload = { groups: groups.map((g) => ({ ...(g.id ? { id: g.id } : {}), name: g.name.trim(), color: g.color || 'emerald', products: g.products })) };
        if (await run('pos.set_quick_groups', payload, { msg })) { toast('حُفظت المجموعات', { kind: 'success' }); load(); }
      } } }, 'احفظ المجموعات')) : null]);
    paintG();
    return host;
  }
  load();
});

