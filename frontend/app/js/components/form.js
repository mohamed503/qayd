// أدوات نموذج مشتركة (R6-0 T6): رسالة خطأ عامة/حقل من استجابة الخادم، وشريط «نتيجة غير معروفة» + تحقّق
// لأوامر command() (الاسم الحقيقي لإبقاء operationId نفسه عبر إعادة المحاولة يتكفّل به api.js's command نفسها؛
// هذا الملف هو واجهة العرض فوقها فقط).
import { h } from '../dom.js';

export function errorBox(message) {
  return message ? h('p.qd-form-error', { role: 'alert' }, message) : null;
}

/** نص خطأ حقل بعينه من ApiError، أو null إن كان الخطأ لحقل آخر أو عاماً. */
export function fieldErrorFor(err, field) {
  return err && err.field === field ? err.message : null;
}

/**
 * unknownOutcomeNotice(retry, {onSuccess, onError}) → عنصر يعرض تحذير «نتيجة غير معروفة» وزر «تحقّق»
 * يستدعي retry() (نفس operationId من command() الأصلية). onSuccess(result)/onError(err) حسب نتيجة التحقّق،
 * وإن تحقّقت النتيجة مرة أخرى بـunknown يبقى الزر معروضاً لإعادة المحاولة.
 */
export function unknownOutcomeNotice(retry, { onSuccess, onError } = {}) {
  let busy = false;
  const box = h('div.qd-form-notice.qd-unknown-outcome');
  function paint() {
    box.replaceChildren(
      h('p', {}, 'نتيجة العملية غير معروفة (قد تكون نُفِّذت أو لا). لا تكرّرها يدوياً؛ اضغط «تحقّق».'),
      h('button.qd-btn-secondary', {
        type: 'button',
        disabled: busy,
        on: {
          click: async () => {
            busy = true; paint();
            const r = await retry();
            busy = false;
            if (r.ok) onSuccess?.(r.result);
            else if (r.unknown) paint();
            else onError?.(r.error);
          },
        },
      }, busy ? 'جارٍ التحقّق...' : 'تحقّق'),
    );
  }
  paint();
  return box;
}
