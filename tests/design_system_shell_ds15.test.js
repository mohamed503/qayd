import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const indexHtml = fs.readFileSync(path.join(rootDir, 'frontend', 'index.html'), 'utf8');
const distHtml = fs.readFileSync(path.join(rootDir, 'dist', 'mashroui-min-beiti-v2.html'), 'utf8');

test('DS-15 [1/3] — سلامة عناصر إطار «قيد — QAYD» الرئيسي (القائمة الشجرية، الهيدر، التنقل السفلي، ومبدّل الثيمات)', () => {
  for (const needle of ['id="qaydSidebarNav"', 'id="qaydSidebarLogo"', 'id="qaydMobileLogo"', 'id="qaydMobMenuBtn"', 'qayd-top-header', 'mobile-nav', 'theme-dot-btn', 'qayd-sb-grp-btn']) {
    assert.ok(indexHtml.includes(needle), `Missing main shell element: ${needle}`);
  }
});

test('DS-15 [2/3] — الحفاظ الكامل على اختلاف تكوين الثيمات الثلاثة Light/Dark وتبويبات Phase 6', () => {
  for (const themeScope of ['html.t-emerald', 'html.dark.t-emerald', 'html.t-violet', 'html.dark.t-violet', 'html.t-cloud', 'html.dark.t-cloud']) {
    assert.ok(indexHtml.includes(themeScope), `Missing theme/mode scope: ${themeScope}`);
  }
  assert.ok(indexHtml.includes('STEP 24: Distinct Per-Theme Identity'), 'Per-theme identity CSS block (STEP 24) must remain intact');
  assert.ok(indexHtml.includes('id="qaydThemeReportsShowcase"'), 'Theme executive charts (STEP 115D) must remain intact');
});

test('DS-15 [3/3] — تحصين التركيز بلوحة المفاتيح واللمس وتقليل الحركة على الإطار الرئيسي وتطابق النسخة المستقلة', () => {
  assert.ok(indexHtml.includes('.qayd-sb-grp-btn:focus-visible'), 'Shell sidebar group buttons must have :focus-visible');
  assert.ok(indexHtml.includes('.theme-dot-btn:focus-visible'), 'Theme switcher buttons must have :focus-visible');
  assert.ok(indexHtml.includes('.m-nav-btn:focus-visible'), 'Mobile nav buttons must have :focus-visible');
  assert.strictEqual(indexHtml, distHtml, 'frontend/index.html must match dist/mashroui-min-beiti-v2.html byte-for-byte');
});
