// تنسيق الأرقام والمبالغ والتواريخ (R6-0 §9): أرقام لاتينية دائماً، وتاريخ YYYY-MM-DD.
const MONEY = new Intl.NumberFormat('ar-LY-u-nu-latn', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
const INT = new Intl.NumberFormat('ar-LY-u-nu-latn');

/** مبلغ بثلاث منازل بأرقام لاتينية، مع رمز العملة إن أُعطي (لا يفرض موضعه، النص العربي عادة بعده). */
export function money(value, currency) {
  const n = Number(value);
  const formatted = MONEY.format(Number.isFinite(n) ? n : 0);
  return currency ? `${formatted} ${currency}` : formatted;
}

export function int(value) {
  const n = Number(value);
  return INT.format(Number.isFinite(n) ? n : 0);
}

/** تاريخ YYYY-MM-DD من ISO أو Date. */
export function dateOnly(value) {
  if (!value) return '';
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 10);
}

/** تاريخ ووقت محليان مبسّطان للعرض فقط (ليس للإرسال). */
export function dateTime(value) {
  if (!value) return '';
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return `${dateOnly(d)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
