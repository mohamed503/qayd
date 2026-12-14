// أدوات مشتركة لتقارير الجزء ج (R6-3C): ورقة طباعة A4 بترويسة الشركة والفترة، وتصدير CSV موحّد لكل التقارير.
// CSV: ‏UTF-8 مع BOM ليقرأه Excel بالعربية، فاصلة، أرقام بثلاث منازل بلا فواصل آلاف، أربعة سطور ترويسة ثم سطر فارغ ثم الجدول.
// الحقول النصية محصّنة من حقن الصيغ (CSV Formula Injection): ما يبدأ بـ = أو + أو - أو @ أو تبويب أو سطر جديد يُسبق بـ «'».
import { h } from '../dom.js';
import { getState } from '../state.js';
import { printSheetA4 } from '../print.js';
import { money } from '../format.js';
import { today } from './accounting-common.js';

/** اسم الشركة المختارة (من قائمة شركات المستخدم). */
export function companyName() {
  const s = getState();
  return (s.me?.companies || []).find((c) => c.company_id === s.companyId)?.name || '';
}

/** هل نطاق الصلاحية الشركة كلها؟ القيمة من my-permissions (app_private.my_scopes): { all: true } للكل، أو { company: true, branches: [...] }. */
export function companyScope(perm) {
  const p = getState().permissions?.[perm];
  return p?.all === true || p?.company === true;
}
export function scopeBranches(perm) {
  const p = getState().permissions?.[perm];
  return Array.isArray(p?.branches) ? p.branches : [];
}

// ——— CSV ———
const RISKY = /^[=+\-@\t\r\n]/;
/** خلية نصية: تُحصَّن من الصيغ، وتُقتبس إن احتوت فاصلة أو علامة اقتباس أو سطراً جديداً. الرقم (Number) يُكتب بثلاث منازل كما هو. */
export function csvCell(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? v.toFixed(3) : '';
  let s = String(v);
  if (RISKY.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
/** نص الملف كاملاً (بلا BOM): أربعة سطور ترويسة، سطر فارغ، رأس الجدول، ثم السطور. */
export function csvText(meta, head, rows) {
  const line = (cells) => cells.map(csvCell).join(',');
  return [...meta.slice(0, 4).map((m) => line([m])), '', line(head), ...rows.map(line)].join('\r\n');
}
/** ينزّل الملف من المتصفح بلا مسار خادم. */
export function downloadCsv(filename, meta, head, rows) {
  const blob = new Blob(['﻿', csvText(meta, head, rows)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url });
  a.setAttribute('download', filename); // ليست ضمن سمات h المسموحة
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
/** رقم للملف: مبلغ بثلاث منازل، أو فارغ للصفر حين يُطلب. */
export const num = (v, blankZero = false) => {
  const n = Number(v || 0);
  return blankZero && Math.abs(n) < 0.0005 ? '' : n;
};

// ——— الطباعة ———
const nowText = () => new Date().toLocaleString('en-GB', { timeZone: 'Africa/Tripoli', hour12: false }).replace(',', '');

/**
 * يطبع تقريراً على ورقة A4: ترويسة الشركة، العنوان، الفترة، النطاق، ووقت الطباعة والطابع. wide: بالعرض (الميزان).
 * الورقة تُضاف للصفحة وقت الطباعة فقط ثم تُزال. رأس الجدول يتكرر في كل صفحة، والسطر لا ينقسم (app.css).
 */
export function printReport({ title, period, scope, table, wide = false }) {
  const me = getState().me;
  const sheet = printSheetA4(
    h('div.qd-rep-phead', {},
      h('div', {}, h('div.qd-rep-co', {}, companyName()), h('h2', {}, title)),
      h('div.qd-rep-pmeta', {}, h('div', {}, period), h('div', {}, `${scope} · المبالغ بعملة الشركة`), h('div', {}, `طُبع ${nowText()}${me?.displayName ? ` · ${me.displayName}` : ''}`))),
    table,
  );
  sheet.classList.add('qd-print-active', 'qd-print-report');
  if (wide) sheet.classList.add('qd-print-wide');
  document.body.appendChild(sheet);
  document.body.classList.add('qd-printing-report');
  const done = () => { sheet.remove(); document.body.classList.remove('qd-printing-report'); window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  window.print();
  setTimeout(done, 60000); // إن لم يصل afterprint
}

// ——— الفترة ———
const pad = (n) => String(n).padStart(2, '0');
const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
export const addDays = (s, n) => { const d = new Date(`${s}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const span = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5);

export const PRESETS = [['month', 'هذا الشهر'], ['prev', 'الشهر السابق'], ['ytd', 'من أول السنة'], ['custom', 'فترة مخصصة']];
export function presetRange(k, t = today()) {
  const y = Number(t.slice(0, 4)); const m = Number(t.slice(5, 7));
  if (k === 'prev') { const py = m === 1 ? y - 1 : y; const pm = m === 1 ? 12 : m - 1; return [iso(py, pm, 1), iso(py, pm, lastDay(py, pm))]; }
  if (k === 'ytd') return [iso(y, 1, 1), t];
  return [iso(y, m, 1), t];
}
/** الفترة شهر كامل؟ (أوله إلى آخره) */
const fullMonth = (from, to) => from.slice(8) === '01' && from.slice(0, 7) === to.slice(0, 7) && Number(to.slice(8)) === lastDay(Number(to.slice(0, 4)), Number(to.slice(5, 7)));
/** الفترة السابقة المماثلة: الشهر السابق كاملاً إن كانت الفترة شهراً كاملاً، وإلا العدد نفسه من الأيام قبل «من» مباشرة. */
export function previousPeriod(from, to) {
  if (fullMonth(from, to)) { const [a, b] = presetRange('prev', to); return [a, b]; }
  const n = span(from, to);
  const end = addDays(from, -1);
  return [addDays(end, -n), end];
}
/** نفس الفترة من العام الماضي (29 فبراير يصير 28). */
export function lastYear(from, to) {
  const back = (s) => { const y = Number(s.slice(0, 4)) - 1; const m = Number(s.slice(5, 7)); return iso(y, m, Math.min(Number(s.slice(8)), lastDay(y, m))); };
  return [back(from), back(to)];
}
export const periodText = (from, to) => `من ${from} إلى ${to}`;

/** مبلغ للعرض، وفارغ للصفر حين يُطلب؛ السالب بين قوسين. */
export const amt = (v, { blankZero = false, paren = false } = {}) => {
  const n = Number(v || 0);
  if (blankZero && Math.abs(n) < 0.0005) return '';
  return paren && n < 0 ? `(${money(-n)})` : money(n);
};
