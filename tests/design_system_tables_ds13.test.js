import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const tokensCss = fs.readFileSync(path.join(rootDir, 'frontend', 'design-system', 'tokens.css'), 'utf8');
const indexHtml = fs.readFileSync(path.join(rootDir, 'frontend', 'index.html'), 'utf8');
const distHtml = fs.readFileSync(path.join(rootDir, 'dist', 'mashroui-min-beiti-v2.html'), 'utf8');
const adminHtml = fs.readFileSync(path.join(rootDir, 'frontend', 'admin.html'), 'utf8');

test('DS-13 [1/3] — عقد الجداول والفلاتر والترقيم وحماية الأرقام المالية في tokens.css والنسخة المستقلة', () => {
  for (const cls of ['.ds-table-wrap', '.ds-filter-bar', '.ds-pagination', '.ds-table-empty']) {
    assert.ok(tokensCss.includes(cls), `tokens.css must define ${cls}`);
    assert.ok(distHtml.includes(cls), `dist standalone HTML must include ${cls}`);
  }
  assert.ok(tokensCss.includes('overflow-wrap: anywhere'), 'tokens.css must protect table cells with overflow-wrap: anywhere');
  assert.ok(tokensCss.includes('-webkit-overflow-scrolling: touch'), 'tokens.css must support smooth horizontal scroll on touch devices');
  assert.ok(/td\.num[\s\S]*display:\s*table-cell\s*!important/.test(tokensCss), 'tokens.css must enforce display: table-cell !important on td.num/th.num');
});

test('DS-13 [2/3] — حماية الجداول والأعمدة الرقمية في لوحة إدارة المنصة (frontend/admin.html)', () => {
  assert.ok(adminHtml.includes('/* DS-13:'), 'admin.html must include DS-13 table contract');
  assert.ok(adminHtml.includes('overflow-wrap: anywhere'), 'admin.html tables must prevent clipping via overflow-wrap: anywhere');
  assert.ok(adminHtml.includes('display: table-cell !important'), 'admin.html must protect td.num/th.num as table-cell');
  assert.ok(adminHtml.includes('-webkit-overflow-scrolling: touch'), 'admin.html must enable smooth horizontal table scroll');
});

test('DS-13 [3/3] — تطابق النسخة المستقلة بايت-ببايت دون المساس بـ landing.html وstorefront.html', () => {
  assert.strictEqual(indexHtml, distHtml, 'frontend/index.html must match dist/mashroui-min-beiti-v2.html');
});
