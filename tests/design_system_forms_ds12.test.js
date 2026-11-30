import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const tokensCss = fs.readFileSync(path.join(rootDir, 'frontend', 'design-system', 'tokens.css'), 'utf8');
const surfaces = [
  { name: 'index', file: path.join(rootDir, 'frontend', 'index.html') },
  { name: 'admin', file: path.join(rootDir, 'frontend', 'admin.html') },
  { name: 'landing', file: path.join(rootDir, 'frontend', 'landing.html') },
  { name: 'storefront', file: path.join(rootDir, 'frontend', 'storefront.html') },
];

test('DS-12 [1/3] — حالات النماذج (:focus-visible، :disabled، aria-invalid، accent-color) مفعّلة في الأسطح الأربع', () => {
  for (const s of surfaces) {
    const html = fs.readFileSync(s.file, 'utf8');
    assert.ok(html.includes('input:focus-visible'), `${s.name}.html must define input:focus-visible`);
    assert.ok(html.includes('aria-invalid="true"'), `${s.name}.html must style [aria-invalid="true"]`);
    assert.ok(html.includes('accent-color'), `${s.name}.html must style checkbox/radio accent-color`);
    assert.ok(html.includes('pointer: coarse') || html.includes('pointer:coarse'), `${s.name}.html must enforce touch-target rules on coarse pointers`);
    assert.ok(html.includes('font-size: 16px') || html.includes('font-size:16px'), `${s.name}.html must enforce 16px input font-size on touch devices to prevent iOS zoom`);
  }
});

test('DS-12 [2/3] — دعم النصوص المختلطة (RTL/LTR) ورسائل التلميح والخطأ (.ds-field-hint/.ds-field-error) في tokens.css', () => {
  assert.ok(tokensCss.includes('.ds-field-hint'), 'tokens.css must define .ds-field-hint');
  assert.ok(tokensCss.includes('.ds-field-error'), 'tokens.css must define .ds-field-error');
  assert.ok(tokensCss.includes('input[readonly]'), 'tokens.css must style readonly inputs');
  assert.ok(tokensCss.includes('input[type="tel"]') && tokensCss.includes('unicode-bidi: plaintext'), 'tokens.css must protect LTR mixed inputs (tel/email/decimal)');
});

test('DS-12 [3/3] — تطابق النسخة المستقلة بايت-ببايت واحتواؤها على عقد DS-12', () => {
  const indexHtml = fs.readFileSync(path.join(rootDir, 'frontend', 'index.html'), 'utf8');
  const distHtml = fs.readFileSync(path.join(rootDir, 'dist', 'mashroui-min-beiti-v2.html'), 'utf8');
  assert.strictEqual(indexHtml, distHtml, 'frontend/index.html must match dist/mashroui-min-beiti-v2.html');
  assert.ok(distHtml.includes('.ds-field-error') && distHtml.includes('aria-invalid="true"'), 'dist standalone HTML must include DS-12 rules');
});
