// إشعارات عابرة (R6-0 T6): status للمعلومات/النجاح، alert للأخطاء (قارئ الشاشة يقرأها فوراً).
import { h } from '../dom.js';

let host = null;
function ensureHost() {
  if (host) return host;
  host = h('div.qd-toast-host');
  document.body.appendChild(host);
  return host;
}

/** toast('تم الحفظ') أو toast('فشل الاتصال', {kind:'error'}). kind: 'info'|'success'|'error'. */
export function toast(message, { kind = 'info', duration = 4000 } = {}) {
  const h2 = ensureHost();
  const el = h(`div.qd-toast.qd-toast-${kind}`, { role: kind === 'error' ? 'alert' : 'status' }, message);
  h2.appendChild(el);
  requestAnimationFrame(() => el.classList.add('qd-toast-in'));
  const hide = () => {
    el.classList.remove('qd-toast-in');
    setTimeout(() => el.remove(), 200);
  };
  setTimeout(hide, duration);
  return hide;
}
