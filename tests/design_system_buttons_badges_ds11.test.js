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

test('DS-11 [1/3] — حالات :disabled و[aria-disabled="true"] و[aria-busy="true"] و:focus-visible مفعّلة في جميع الأسطح الأربع', () => {
  for (const s of surfaces) {
    const html = fs.readFileSync(s.file, 'utf8');
    assert.ok(html.includes(':disabled') && html.includes('cursor:not-allowed') || (html.includes(':disabled') && html.includes('cursor: not-allowed')), `${s.name}.html must style :disabled with cursor: not-allowed`);
    assert.ok(html.includes('pointer-events:none') || html.includes('pointer-events: none'), `${s.name}.html must disable pointer-events on disabled buttons`);
    assert.ok(html.includes('aria-busy="true"'), `${s.name}.html must define loading state [aria-busy="true"]`);
    assert.ok(html.includes(':focus-visible'), `${s.name}.html must define :focus-visible ring`);
  }
});

test('DS-11 [2/3] — فصل الألوان الدلالية للشارات والأزرار الخطيرة عن Brand Accent في tokens.css', () => {
  assert.ok(tokensCss.includes('.ds-badge-ok { background: var(--ds-ok-bg); color: var(--ds-ok); }'), 'Success badge must use --ds-ok, never --ds-accent');
  assert.ok(tokensCss.includes('.ds-badge-warn { background: var(--ds-warn-bg); color: var(--ds-warn); }'), 'Warning badge must use --ds-warn');
  assert.ok(tokensCss.includes('.ds-badge-danger { background: var(--ds-danger-bg); color: var(--ds-danger); }'), 'Danger badge must use --ds-danger');
  assert.ok(tokensCss.includes('.ds-badge-info { background: var(--ds-info-bg); color: var(--ds-info); }'), 'Info badge must use --ds-info');
  assert.ok(tokensCss.includes('.ds-btn-danger') && tokensCss.includes('var(--ds-danger)'), 'Danger button must use --ds-danger');
});

test('DS-11 [3/3] — احترام prefers-reduced-motion وتطابق النسخة المستقلة بايت-ببايت', () => {
  const indexHtml = fs.readFileSync(path.join(rootDir, 'frontend', 'index.html'), 'utf8');
  const distHtml = fs.readFileSync(path.join(rootDir, 'dist', 'mashroui-min-beiti-v2.html'), 'utf8');
  assert.strictEqual(indexHtml, distHtml, 'frontend/index.html must match dist/mashroui-min-beiti-v2.html');
  for (const s of surfaces) {
    const html = fs.readFileSync(s.file, 'utf8');
    assert.ok(html.includes('prefers-reduced-motion'), `${s.name}.html must respect prefers-reduced-motion`);
  }
});
