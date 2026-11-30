import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const tokensCss = fs.readFileSync(path.join(rootDir, 'frontend', 'design-system', 'tokens.css'), 'utf8');
const indexHtml = fs.readFileSync(path.join(rootDir, 'frontend', 'index.html'), 'utf8');
const distHtml = fs.readFileSync(path.join(rootDir, 'dist', 'mashroui-min-beiti-v2.html'), 'utf8');

test('DS-09 [1/3] — تعريف سلالم Spacing وRadius وElevation كاملة في tokens.css وحقنها في النسخة المستقلة', () => {
  for (const tok of ['--ds-space-1', '--ds-space-4', '--ds-space-8', '--ds-radius-sm', '--ds-radius-md', '--ds-radius-card', '--ds-radius-pill', '--ds-elev-0', '--ds-elev-1', '--ds-elev-2', '--ds-elev-3']) {
    assert.ok(tokensCss.includes(`${tok}:`), `tokens.css must define ${tok}`);
    assert.ok(distHtml.includes(tok), `dist standalone HTML must include ${tok}`);
  }
});

test('DS-09 [2/3] — مواءمة قيم الانحناء الشاذة (9px و13px) إلى توكنز معيارية دون تسطيح الكبسولات أو POS', () => {
  const sStart = indexHtml.indexOf('<style>');
  const sEnd = indexHtml.indexOf('</style>', sStart);
  const headStyle = indexHtml.slice(sStart, sEnd);
  assert.ok(!/border-radius:\s*9px\b/.test(headStyle), 'Off-by-1px border-radius: 9px should be aligned to --ds-radius-sm');
  assert.ok(!/border-radius:\s*13px\b/.test(headStyle), 'Off-by-1px border-radius: 13px should be aligned to --ds-radius-md');
  assert.ok(headStyle.includes('var(--ds-radius-sm, 10px)'), 'Aligned 9px rule must use --ds-radius-sm');
  assert.ok(headStyle.includes('var(--ds-radius-md, 14px)'), 'Aligned 13px rules must use --ds-radius-md');
  assert.ok(headStyle.includes('999px'), 'Pill radii (999px) must be preserved');
  assert.ok(headStyle.includes('0.75rem'), 'POS-specific radii must be preserved');
});

test('DS-09 [3/3] — تطابق النسخة المستقلة بايت-ببايت ووجود تقرير المواءمة', () => {
  assert.strictEqual(indexHtml, distHtml, 'frontend/index.html must match dist/mashroui-min-beiti-v2.html');
  assert.ok(fs.existsSync(path.join(rootDir, 'docs', 'design-system', 'SPACING_RADIUS_ELEVATION_REPORT.md')), 'DS-09 report must exist');
});
