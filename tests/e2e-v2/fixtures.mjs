// تجهيزات مشتركة (R6-0 T9): كل صفحة تجمع pageerror، وتمنع وتسجّل أي طلب لأصل غير أصل الخادم، وأي نافذة
// alert/confirm (حمولة XSS ناجحة تظهر هنا)، وأي مخالفة CSP؛ ويفشل الاختبار إن وُجد أي منها. role يختار جلسة محفوظة.
// مخالفات CSP تُراقَب لأن CSP يمنع الطلب الخارجي في المتصفح قبل أن يراه page.route (وُجد بالطفرة M13).
import fs from 'node:fs';
import { test as base, expect } from '@playwright/test';
import pg from 'pg';
import { STATE_FILE, ORIGIN, authFile } from './paths.mjs';

// تُقرأ عند أول استعمال لا عند الاستيراد: Playwright قد يحمّل ملفات المواصفات قبل أن يكتبها globalSetup.
let cached = null;
export function S() {
  cached ??= JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  return cached;
}
export { expect };

export const test = base.extend({
  role: [null, { option: true }],
  storageState: async ({ role }, use, testInfo) => {
    await use(role ? authFile(role, testInfo.project.name) : { cookies: [], origins: [] });
  },
  cspAllowed: [false, { option: true }], // اختبار CSP نفسه (S1) يتوقع مخالفة
  watch: [async ({ page, cspAllowed }, use) => {
    const w = { errors: [], external: [], dialogs: [], csp: [] };
    page.on('pageerror', (e) => w.errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error' && /Content Security Policy/i.test(m.text())) w.csp.push(m.text()); });
    page.on('dialog', (d) => { w.dialogs.push(`${d.type()}: ${d.message()}`); d.dismiss().catch(() => {}); });
    await page.route((url) => url.origin !== ORIGIN && /^https?:$/.test(url.protocol), (route) => {
      w.external.push(route.request().url());
      return route.abort('blockedbyclient');
    });
    await use(w);
    expect(w.errors, 'أخطاء JavaScript في الصفحة').toEqual([]);
    expect(w.external, 'طلبات لأصل خارجي').toEqual([]);
    expect(w.dialogs, 'نوافذ alert/confirm غير متوقعة').toEqual([]);
    if (!cspAllowed) expect(w.csp, 'مخالفات CSP').toEqual([]);
  }, { auto: true }],
  project: async ({}, use, testInfo) => { await use(S().perProject[testInfo.project.name]); },
});

/** اتصال مدير بالقاعدة المؤقتة (للعدّ في القاعدة نفسها، لا عبر API). */
export async function dbQuery(sql, params = []) {
  const client = new pg.Client(S().db);
  await client.connect();
  try { return (await client.query(sql, params)).rows; } finally { await client.end(); }
}

/** يفتح مساراً بإعادة تحميل كاملة (لا تنقّل هاش داخل الصفحة نفسها) وينتظر هيكل التطبيق. */
export async function open(page, hash = '#/home') {
  await page.goto(`/${hash}`);
  // #app يمتلئ بشاشة «جارٍ التحميل» أولاً؛ الهيكل جاهز حين يظهر شريط التبويبات نفسه.
  await expect(visibleTabs(page).first()).toBeVisible();
}

/** التبويبات الظاهرة (الشريط الجانبي على الحاسوب، والسفلي على الجوال). */
export function visibleTabs(page) {
  return page.locator('nav[aria-label="التبويبات"]').filter({ visible: true }).locator('.qd-nav-item');
}

/** كل التبويبات التي يصل إليها المستخدم: الظاهرة، وما داخل «المزيد» على الجوال (ثم تُغلق النافذة). */
export async function reachableTabs(page) {
  const shown = (await visibleTabs(page).allTextContents()).map((t) => t.trim());
  if (!shown.includes('المزيد')) return shown;
  await visibleTabs(page).filter({ hasText: 'المزيد' }).click();
  const more = page.locator('dialog .qd-more-list .qd-nav-item');
  await expect(more.first()).toBeVisible();
  const rest = (await more.allTextContents()).map((t) => t.trim());
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog')).toHaveCount(0);
  return [...shown.filter((t) => t !== 'المزيد'), ...rest];
}

/** ينتظر انتهاء حركة الدخول (GSAP يبدأ من autoAlpha:0) قبل القراءة أو اللقطة. */
export async function settle(page) {
  await page.waitForFunction(() => {
    const m = document.querySelector('.qd-page-host') || document.querySelector('main');
    return !m || getComputedStyle(m).opacity === '1';
  });
}
