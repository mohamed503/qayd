// R6-3: العمليات المحاسبية الحساسة (ترحيل القيد وعكسه، ترحيل المسودة، إقفال السنة) تطلب جلسة دخلت بالتحقق الثنائي،
// وتأكيد الهوية حديثاً. withSecondFactor يشغّل الأمر، وإن رد الخادم REAUTH_REQUIRED يطلب كلمة المرور والرمز ثم يعيده مرة واحدة.
import { h, mount } from '../dom.js';
import { post } from '../api.js';
import { openDialog } from './dialog.js';
import { errorBox } from './form.js';

/** نافذة تأكيد الهوية: كلمة المرور ورمز التحقق. true عند النجاح. */
export function reauthPrompt(why = 'هذه العملية تمسّ الدفاتر، فيلزمها كلمة المرور ورمز التحقق من تطبيق المصادقة.') {
  return openDialog((panel, close) => {
    const pass = h('input', { type: 'password', autocomplete: 'current-password', required: true });
    const code = h('input', { type: 'text', inputmode: 'numeric', maxlength: 6, autocomplete: 'one-time-code', dir: 'ltr', required: true });
    const err = h('div');
    let busy = false;
    mount(panel, [h('h2', {}, 'تأكيد هويتك'), h('p.qd-muted', {}, why), err,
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

/** go() → نتيجة command(). يعيد النتيجة، أو { ok:false, cancelled:true } إن ألغى المستخدم التأكيد. */
export async function withSecondFactor(go) {
  let r = await go();
  if (!r.ok && !r.unknown && r.error.code === 'REAUTH_REQUIRED') {
    if (!(await reauthPrompt())) return { ok: false, cancelled: true };
    r = await go();
  }
  return r;
}
