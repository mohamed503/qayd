// بناء DOM بلا innerHTML/outerHTML. السمات من قائمة مسموحة، والمعالجات دوال JS حقيقية لا نص،
// والنص داخل العناصر دائماً عبر createTextNode (يُهرّب تلقائياً، لا تفسير HTML مطلقاً).
const ALLOWED_ATTRS = new Set([
  'id', 'role', 'tabindex', 'type', 'href', 'target', 'rel', 'name', 'value', 'placeholder', 'title',
  'for', 'autocomplete', 'inputmode', 'pattern', 'min', 'max', 'step', 'maxlength', 'minlength', 'rows', 'cols',
  'src', 'alt', 'width', 'height', 'colspan', 'rowspan', 'scope', 'open', 'dir', 'lang', 'method', 'novalidate',
  'draggable', 'list',
]);
const BOOL_PROPS = new Set(['checked', 'disabled', 'required', 'readOnly', 'selected', 'multiple', 'autofocus']);
const SAFE_URL_RE = /^(#|\/|https?:\/\/|mailto:|tel:|whatsapp:\/\/send\?|blob:|data:image\/(png|jpeg|webp|gif);base64,)/i;

function setAttr(el, key, value) {
  if (value === null || value === undefined || value === false) return;
  if (key === 'readonly') { el.readOnly = Boolean(value); return; }
  if (BOOL_PROPS.has(key)) { el[key] = Boolean(value); return; }
  if (key.startsWith('data-') || key.startsWith('aria-') || ALLOWED_ATTRS.has(key)) {
    const str = value === true ? '' : String(value);
    if ((key === 'href' || key === 'src') && str && !SAFE_URL_RE.test(str.trim())) return;
    el.setAttribute(key, str);
  }
  // سمة غير معروفة (مثل style أو on* نصياً): تُتجاهل بصمت عمداً، لا تُكتب أبداً.
}

function appendChildren(el, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) { appendChildren(el, child); continue; }
    el.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

/**
 * h('button.primary.lg', { on: { click: fn }, 'aria-busy': busy }, 'نص')
 * - tagSpec: 'tag', 'tag.class1.class2', 'tag#id.class' (شكل hyperscript مختصر؛ تحليل نصي محلي، بلا تفسير HTML).
 * - class في attrs كسلسلة أو مصفوفة، تُدمَج مع كلاسات tagSpec.
 * - on: { eventName: handler } معالجات حقيقية فقط. ref: (el) => ... لأخذ مرجع العنصر بعد بنائه.
 */
export function h(tagSpec, attrs = {}, ...children) {
  const [tag, ...parts] = tagSpec.split(/(?=[.#])/);
  const el = document.createElement(tag || 'div');
  const classes = [];
  for (const part of parts) {
    if (part.startsWith('.')) classes.push(part.slice(1));
    else if (part.startsWith('#')) el.id = part.slice(1);
  }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === 'on' && v) {
      for (const [ev, fn] of Object.entries(v)) if (typeof fn === 'function') el.addEventListener(ev, fn);
      continue;
    }
    if (k === 'ref' && typeof v === 'function') { v(el); continue; }
    if (k === 'class') { classes.push(...(Array.isArray(v) ? v : String(v || '').split(/\s+/))); continue; }
    setAttr(el, k, v);
  }
  if (classes.length) el.className = classes.filter(Boolean).join(' ');
  appendChildren(el, children);
  return el;
}

export const text = (s) => document.createTextNode(String(s ?? ''));

export function clear(el) {
  // يُفقد التركيز قبل الإزالة: المتصفح يطلق blur/change أثناء removeChild، ومعالجها قد يعيد الرسم في el نفسه وسط الحلقة.
  const a = document.activeElement;
  if (a && a !== el && el.contains(a) && typeof a.blur === 'function') a.blur();
  while (el.firstChild) el.removeChild(el.firstChild);
}

/** يفرغ el ثم يضيف children (عنصر واحد أو مصفوفة). */
export function mount(el, children) {
  clear(el);
  appendChildren(el, Array.isArray(children) ? children : [children]);
}

/** هيكل تحميل (Skeleton) خفيف مطابق لكلاسات app.css لمنع القفزات البصرية أثناء جلب البيانات. */
export function skeleton(rows = 4) {
  return h('div.qd-table-skeleton', { 'aria-busy': 'true', 'aria-label': 'جارٍ التحميل' },
    ...Array.from({ length: rows }, () => h('div.qd-skeleton-row')));
}
