import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const indexHtml = fs.readFileSync(path.join(rootDir, 'frontend', 'index.html'), 'utf8');
const distHtml = fs.readFileSync(path.join(rootDir, 'dist', 'mashroui-min-beiti-v2.html'), 'utf8');
const adminHtml = fs.readFileSync(path.join(rootDir, 'frontend', 'admin.html'), 'utf8');
const landingHtml = fs.readFileSync(path.join(rootDir, 'frontend', 'landing.html'), 'utf8');
const storefrontHtml = fs.readFileSync(path.join(rootDir, 'frontend', 'storefront.html'), 'utf8');

test('DS-14 [1/3] — سمات ARIA للنوافذ الحوارية والـ Toasts وإغلاق Escape متوفرة في جميع الأسطح', () => {
  const dialogsIdx = (indexHtml.match(/role="dialog"/g) || []).length;
  const modalsIdx = (indexHtml.match(/aria-modal="true"/g) || []).length;
  assert.ok(dialogsIdx >= 27 && modalsIdx >= 27, `index.html dialogs/aria-modal count mismatch (${dialogsIdx}/${modalsIdx})`);
  assert.ok(indexHtml.includes('id="toast"') && indexHtml.includes('role="status"') && indexHtml.includes('aria-live="polite"'), 'index.html toast must carry role="status" aria-live="polite"');
  assert.ok(indexHtml.includes("Escape"), 'index.html must handle Escape key');

  assert.ok(adminHtml.includes('id="admToast"') && adminHtml.includes('role="status"') && adminHtml.includes('aria-live="polite"'), 'admin.html toast must carry role="status" aria-live="polite"');
  assert.ok(landingHtml.includes('role="dialog"') && landingHtml.includes('aria-modal="true"') && landingHtml.includes("Escape"), 'landing.html modal must carry ARIA and Escape handler');
  assert.ok(storefrontHtml.includes('role="dialog"') && storefrontHtml.includes('aria-modal="true"') && storefrontHtml.includes("Escape"), 'storefront.html modal must carry ARIA and Escape handler');
});

test('DS-14 [2/3] — تعريف حالات الفراغ والتحميل (.ds-empty, .ds-skeleton) واحترام prefers-reduced-motion عبر الأسطح الأربع', () => {
  for (const [name, html] of [['index', indexHtml], ['admin', adminHtml], ['landing', landingHtml], ['storefront', storefrontHtml]]) {
    assert.ok(html.includes('.ds-empty'), `${name}.html must define .ds-empty`);
    assert.ok(html.includes('.ds-skeleton'), `${name}.html must define .ds-skeleton`);
    assert.ok(html.includes('prefers-reduced-motion'), `${name}.html must respect prefers-reduced-motion`);
  }
});

test('DS-14 [3/3] — تطابق النسخة المستقلة بايت-ببايت واحتواؤها على عقد DS-14', () => {
  assert.strictEqual(indexHtml, distHtml, 'frontend/index.html must match dist/mashroui-min-beiti-v2.html');
  assert.ok(distHtml.includes('.ds-empty') && distHtml.includes('.ds-skeleton'), 'dist standalone HTML must include DS-14 empty/loading contracts');
});
