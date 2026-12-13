// المخزون ← تخفيض القيمة (R6-2 الجزء ب، B4): تخفيض قيمة صنف في مخزن دون تغيير كميته، أو عكس تخفيض سابق.
// يلزمه في كل مرة: جلسة دخلت بالتحقق الثنائي، وتأكيد الهوية بكلمة المرور والرمز خلال آخر 10 دقائق. السبب مطلوب.
import { h, mount } from '../dom.js';
import { post, command } from '../api.js';
import { hasAny } from '../state.js';
import { registerPage } from '../router.js';
import { openDialog, confirmDialog } from '../components/dialog.js';
import { toast } from '../components/toast.js';
import { errorBox } from '../components/form.js';
import { pickItems } from '../components/item-picker.js';
import { money } from '../format.js';
import { base, loadWarehouses, num } from './inventory-common.js';

/** نافذة تأكيد الهوية: كلمة المرور ورمز التحقق. true عند النجاح. */
function reauthPrompt() {
  return openDialog((panel, close) => {
    const pass = h('input', { type: 'password', autocomplete: 'current-password', required: true });
    const code = h('input', { type: 'text', inputmode: 'numeric', maxlength: 6, autocomplete: 'one-time-code', dir: 'ltr', required: true });
    const err = h('div');
    let busy = false;
    mount(panel, [h('h2', {}, 'تأكيد هويتك'), h('p.qd-muted', {}, 'تخفيض القيمة يمسّ الحسابات، فيلزمه كلمة المرور ورمز التحقق من تطبيق المصادقة.'), err,
      h('form', { on: { submit: async (e) => {
        e.preventDefault();
        if (busy) return;
        busy = true; mount(err, []);
        try { await post('/api/v2/auth/reauth', { password: pass.value, code: code.value.trim() }); close(true); } catch (x) { busy = false; mount(err, errorBox(x.message)); }
      } } }, h('label', {}, 'كلمة المرور', pass), h('label', {}, 'رمز التحقق', code),
      h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(false) } }, 'إلغاء'), h('button.qd-btn-primary', { type: 'submit' }, 'تأكيد')))]);
    setTimeout(() => pass.focus(), 30);
  });
}

registerPage('writedown', async (container) => {
  const page = h('div.qd-page');
  const msg = h('div');
  mount(container, page);
  if (!hasAny(['inventory.adjust'])) { mount(page, errorBox('لا صلاحية لك على تخفيض القيمة.')); return; }
  const warehouses = (await loadWarehouses().catch(() => [])).filter((w) => w.status === 'active' && w.kind !== 'transit');
  const st = { reverse: false, warehouse: warehouses[0]?.id || '', item: null, amount: NaN, reason: '' };

  function paint() {
    const field = (label, input) => h('label.qd-inv-field', {}, h('span', {}, label), input);
    mount(page, [
      h('div.qd-inv-head', {}, h('h1', {}, 'تخفيض قيمة المخزون')),
      h('section.qd-card.qd-inv-wb', {},
        h('div.qd-inv-filters', {}, ...[[false, 'تخفيض'], [true, 'عكس تخفيض سابق']].map(([v, l]) => h(`button.qd-inv-fchip${st.reverse === v ? '.qd-on' : ''}`, { type: 'button', 'aria-pressed': st.reverse === v ? 'true' : 'false', on: { click: () => { st.reverse = v; paint(); } } }, l))),
        h('div.qd-inv-wbhdr', {},
          field('المخزن', h('select', { on: { change: (e) => { st.warehouse = e.target.value; } } }, ...warehouses.map((w) => h('option', { value: w.id, selected: st.warehouse === w.id }, w.name)))),
          field('الصنف', h('button.qd-btn-secondary', { type: 'button', on: { click: async () => {
            const got = await pickItems({ title: 'اختر الصنف', warehouse: st.warehouse, withQty: false, stockOnly: true });
            if (got[0]) { st.item = got[0]; paint(); }
          } } }, st.item ? `${st.item.item.name}${st.item.variant.label && (st.item.item.variants || []).length > 1 ? ` — ${st.item.variant.label}` : ''}` : 'اختيار الصنف')),
          field('المبلغ (د.ل)', h('input.qd-inv-num', { inputmode: 'decimal', dir: 'ltr', value: Number.isFinite(st.amount) ? String(st.amount) : '', on: { change: (e) => { st.amount = num(e.target.value); } } })),
          field('السبب *', h('input', { maxlength: 300, value: st.reason, placeholder: 'مثال: انخفاض سعر السوق', on: { input: (e) => { st.reason = e.target.value; } } }))),
        h('p.qd-muted', {}, st.reverse ? 'يرجع جزءاً من تخفيض سابق إلى قيمة المخزون.' : 'تنقص قيمة الصنف في المخزن بالمبلغ، والكمية كما هي. يُرحَّل قيد الخسارة تلقائياً.'),
        msg,
        h('div.qd-modal-actions', {}, h('button.qd-btn-primary', { type: 'button', on: { click: submit } }, st.reverse ? 'عكس التخفيض' : 'تخفيض'))),
    ]);
  }

  async function submit() {
    mount(msg, []);
    if (!st.warehouse || !st.item || !(st.amount > 0) || st.reason.trim().length < 3) { mount(msg, errorBox('اختر المخزن والصنف، واكتب مبلغاً أكبر من صفر وسبباً (3 أحرف على الأقل).')); return; }
    const ok = await confirmDialog({ title: st.reverse ? 'عكس تخفيض' : 'تخفيض القيمة', message: `${st.item.item.name}: ${money(st.amount)} د.ل. سيُطلب منك تأكيد هويتك بالرمز.`, confirmLabel: 'متابعة' });
    if (!ok) return;
    const type = st.reverse ? 'stock.writedown_reverse' : 'stock.writedown';
    const payload = { warehouse: st.warehouse, variant: st.item.variant.id, amount: st.amount, reason: st.reason.trim() };
    const go = () => command(`${base()}/commands/${type}`, payload, { intent: `${type}:${st.warehouse}:${st.item.variant.id}` });
    let r = await go();
    if (!r.ok && !r.unknown && r.error.code === 'REAUTH_REQUIRED') {
      if (!(await reauthPrompt())) return;
      r = await go();
    }
    if (r.ok) { toast(st.reverse ? 'عُكس التخفيض.' : 'خُفّضت القيمة.', { kind: 'success' }); st.amount = NaN; st.reason = ''; paint(); return; }
    if (r.unknown) { mount(msg, errorBox('لم تتأكد النتيجة. راجع حركة الصنف قبل الإعادة.')); return; }
    const e = r.error;
    mount(msg, errorBox(e.code === 'MFA_REQUIRED' ? 'التخفيض يلزمه دخول بالتحقق الثنائي. فعّله من «حسابي» ثم سجّل الدخول من جديد.' : e.message));
  }

  paint();
});
