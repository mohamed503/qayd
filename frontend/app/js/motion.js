// حركة موحّدة بـGSAP/Lenis (R6-0 T4b، مأذون بهما بقرار 2026-12-12 §9 بخمسة شروط).
// تحترم prefers-reduced-motion دائماً، ومددها من --ds-duration-* (140–320ms)، ولا تؤخر أي إدخال
// (الحركة تصاحب عنصراً صار تفاعلياً بالفعل، لا تُعطّله قبلها).
import { gsap } from '../vendor/gsap/index.js';
import Lenis from '../vendor/lenis.js';

function cssSeconds(varName, fallbackMs) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
  const n = parseFloat(v);
  return (Number.isFinite(n) ? n : fallbackMs) / 1000;
}

export const duration = {
  fast: () => cssSeconds('--ds-duration-fast', 140),
  base: () => cssSeconds('--ds-duration-base', 220),
  slow: () => cssSeconds('--ds-duration-slow', 320),
};

export function reducedMotion() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** دخول محتوى صفحة عند تبديل تبويب أو مسار: تلاشٍ خفيف + انزلاق صغير للأعلى. */
export function pageEnter(el) {
  if (!el) return;
  if (reducedMotion()) { gsap.set(el, { autoAlpha: 1, y: 0 }); return; }
  gsap.fromTo(el, { autoAlpha: 0, y: 8 }, { autoAlpha: 1, y: 0, duration: duration.base(), ease: 'power2.out' });
}

/** دخول متدرّج لعناصر قائمة أو بطاقات، كل عنصر بعد الذي قبله بفارق صغير. */
export function staggerIn(elements) {
  const list = Array.from(elements || []);
  if (!list.length) return;
  if (reducedMotion()) { gsap.set(list, { autoAlpha: 1, y: 0 }); return; }
  gsap.fromTo(list, { autoAlpha: 0, y: 10 }, { autoAlpha: 1, y: 0, duration: duration.base(), ease: 'power2.out', stagger: 0.05 });
}

/** فتح حوار أو قائمة منسدلة: مقياس + تلاشٍ. */
export function openPanel(el) {
  if (!el) return;
  if (reducedMotion()) { gsap.set(el, { autoAlpha: 1, scale: 1 }); return; }
  gsap.fromTo(el, { autoAlpha: 0, scale: 0.96 }, { autoAlpha: 1, scale: 1, duration: duration.fast(), ease: 'power2.out' });
}

/** إغلاق حوار أو قائمة منسدلة؛ onClosed يُستدعى بعد انتهاء الحركة (لإزالة العنصر من DOM مثلاً). */
export function closePanel(el, onClosed) {
  if (!el) { onClosed?.(); return; }
  if (reducedMotion()) { gsap.set(el, { autoAlpha: 0 }); onClosed?.(); return; }
  gsap.to(el, { autoAlpha: 0, scale: 0.96, duration: duration.fast(), ease: 'power2.in', onComplete: onClosed });
}

/** كشف تدريجي لصفوف جدول عند أول تحميل فقط (ليس عند كل إعادة رسم). */
export function revealRows(rows) {
  const list = Array.from(rows || []);
  if (!list.length) return;
  if (reducedMotion()) { gsap.set(list, { autoAlpha: 1, x: 0 }); return; }
  // التدرّج مسقوف بـ0.3 ثانية إجمالاً: 20ms لكل صف كانت تُبقي الصف 130 مخفياً ~2.7 ثانية (وُجد حياً في T6).
  gsap.fromTo(list, { autoAlpha: 0, x: 6 }, { autoAlpha: 1, x: 0, duration: duration.fast(), ease: 'power1.out', stagger: Math.min(0.02, 0.3 / list.length) });
}

/** عدّاد رقمي من 0 إلى value بأرقام لاتينية؛ format اختياري (افتراضياً عدد صحيح). */
export function countUp(el, value, { format = (n) => String(Math.round(n)) } = {}) {
  if (!el) return;
  if (reducedMotion()) { el.textContent = format(value); return; }
  const obj = { n: 0 };
  gsap.to(obj, { n: value, duration: duration.slow(), ease: 'power1.out', onUpdate: () => { el.textContent = format(obj.n); } });
}

// Lenis: فقط للصفحات الطويلة (تقارير، كشوف حساب...)، أبداً لنقطة البيع أو الجداول الكثيفة (قرار §9 شرط 3).
// لا صفحة في R6-0 طويلة بما يكفي بعد؛ هذه الدالة جاهزة لأول صفحة تقرير طويلة (R6-3 فما بعد).
let lenisInstance = null;
export function initLenis(wrapper, content) {
  if (reducedMotion() || lenisInstance) return lenisInstance;
  lenisInstance = new Lenis({ wrapper, content, smoothWheel: true });
  const raf = (time) => { lenisInstance.raf(time); requestAnimationFrame(raf); };
  requestAnimationFrame(raf);
  return lenisInstance;
}

export function destroyLenis() {
  lenisInstance?.destroy();
  lenisInstance = null;
}
