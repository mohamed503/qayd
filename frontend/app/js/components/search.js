// حقل بحث بتأخير 250ms وAbortController (R6-0 T6): يُلغي الطلب السابق قبل إطلاق التالي، فلا تتزاحم
// النتائج (استجابة بحث قديمة تصل بعد استجابة أحدث لا تُعرض أبداً لأنها مُلغاة قبل أن تبدأ أصلاً).
import { h } from '../dom.js';
import { icon } from '../icons.js';

/** searchInput({placeholder, onQuery(value, signal)}) → عنصر <div> يحوي أيقونة وحقل بحث. */
export function searchInput({ placeholder = 'بحث...', delay = 250, onQuery } = {}) {
  let timer = null;
  let controller = null;
  const input = h('input.qd-search-input', { type: 'search', placeholder, autocomplete: 'off' });
  input.addEventListener('input', () => {
    clearTimeout(timer);
    const value = input.value;
    timer = setTimeout(() => {
      controller?.abort();
      controller = new AbortController();
      Promise.resolve(onQuery?.(value, controller.signal)).catch((err) => {
        if (err?.name !== 'AbortError') throw err;
      });
    }, delay);
  });
  return h('div.qd-search', {}, icon('search', { size: 16 }), input);
}
