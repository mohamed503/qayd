import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const indexHtml = fs.readFileSync(path.join(rootDir, 'frontend', 'index.html'), 'utf8');
const distHtml = fs.readFileSync(path.join(rootDir, 'dist', 'mashroui-min-beiti-v2.html'), 'utf8');
const tokensCss = fs.readFileSync(path.join(rootDir, 'frontend', 'design-system', 'tokens.css'), 'utf8');

test('DS-17 [1/3] — الحفاظ الكامل على معمارية PRO POS V12 بعمودين وتكيّف #posCheckoutBtn للثيمات الثلاثة', () => {
  for (const cls of ['.pos-v12-shell', '.pos-v12-grid', '.pos-v12-totals', '.pos-v12-calc-screen', 'html.t-emerald #posCheckoutBtn', 'html.t-violet #posCheckoutBtn', 'html.t-cloud #posCheckoutBtn']) {
    assert.ok(indexHtml.includes(cls), `Missing protected POS workspace rule: ${cls}`);
  }
});

test('DS-17 [2/3] — تحصين التركيز بلوحة المفاتيح وعزل أرقام POS وأهداف اللمس وتقليل الحركة في tokens.css', () => {
  assert.ok(tokensCss.includes('#posCheckoutBtn:focus-visible'), 'POS checkout button must have :focus-visible');
  assert.ok(tokensCss.includes('.pos-v12-card:focus-visible'), 'POS product cards must have :focus-visible');
  assert.ok(tokensCss.includes('.pos-v12-calc-screen') && tokensCss.includes('unicode-bidi: isolate'), 'POS numeric displays must enforce unicode-bidi: isolate');
  assert.ok(tokensCss.includes('#posCheckoutBtn { min-height: 48px; }'), 'POS checkout button must enforce 48px touch target on coarse pointers');
});

test('DS-17 [3/3] — تطابق النسخة المستقلة بايت-ببايت واحتواؤها على عقد DS-17', () => {
  assert.strictEqual(indexHtml, distHtml, 'frontend/index.html must match dist/mashroui-min-beiti-v2.html byte-for-byte');
  assert.ok(distHtml.includes('#posCheckoutBtn:focus-visible'), 'dist standalone HTML must include DS-17 POS hardening');
});
