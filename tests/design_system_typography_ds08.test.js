import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const surfaces = [
  { name: 'index', file: path.join(rootDir, 'frontend', 'index.html'), hasTables: true },
  { name: 'admin', file: path.join(rootDir, 'frontend', 'admin.html'), hasTables: true },
  { name: 'landing', file: path.join(rootDir, 'frontend', 'landing.html'), hasTables: false },
  { name: 'storefront', file: path.join(rootDir, 'frontend', 'storefront.html'), hasTables: true },
];
const tokensCss = fs.readFileSync(path.join(rootDir, 'frontend', 'design-system', 'tokens.css'), 'utf8');

test('DS-08 [1/3] — توحيد تحميل وتعريف الخطوط الثلاثة المعتمدة (IBM Plex Sans Arabic, Readex Pro, JetBrains Mono) عبر الأسطح الأربع', () => {
  for (const s of surfaces) {
    const html = fs.readFileSync(s.file, 'utf8');
    assert.ok(html.includes('IBM Plex Sans Arabic'), `${s.name}.html must declare IBM Plex Sans Arabic`);
    assert.ok(html.includes('Readex Pro'), `${s.name}.html must declare Readex Pro`);
    assert.ok(html.includes('JetBrains Mono'), `${s.name}.html must declare JetBrains Mono`);
  }
});

test('DS-08 [2/3] — عقد عزل الأرقام (.num) بـ tabular-nums وdirection:ltr وunicode-bidi:isolate وحماية خلايا الجداول td.num', () => {
  for (const s of surfaces) {
    const html = fs.readFileSync(s.file, 'utf8');
    const numMatch = html.match(/\.num\s*\{[^}]+\}/);
    assert.ok(numMatch, `${s.name}.html must define .num rule`);
    const numRule = numMatch[0];
    assert.ok(numRule.includes('tabular-nums'), `${s.name}.html .num must enforce tabular-nums`);
    assert.ok(numRule.includes('direction: ltr') || numRule.includes('direction:ltr'), `${s.name}.html .num must enforce direction: ltr`);
    assert.ok(numRule.includes('unicode-bidi: isolate') || numRule.includes('unicode-bidi:isolate'), `${s.name}.html .num must enforce unicode-bidi: isolate to prevent negative/currency flipping`);
    if (s.hasTables) {
      assert.ok(/td\.num\s*,\s*th\.num\s*\{[^}]*display\s*:\s*table-cell/.test(html), `${s.name}.html must protect td.num, th.num with display: table-cell`);
    }
  }
});

test('DS-08 [3/3] — أدوار الطباعة والباركود/SKU (.ds-heading, .ds-body, .ds-label, .ds-sku, .ds-barcode) معرّفة ومحقونة في النسخة المستقلة', () => {
  for (const cls of ['.ds-heading', '.ds-body', '.ds-label', '.ds-code', '.ds-sku', '.ds-barcode']) {
    assert.ok(tokensCss.includes(cls), `tokens.css must define ${cls}`);
  }
  const distHtml = fs.readFileSync(path.join(rootDir, 'dist', 'mashroui-min-beiti-v2.html'), 'utf8');
  assert.ok(distHtml.includes('.ds-sku') && distHtml.includes('.ds-barcode'), 'dist standalone HTML must include .ds-sku and .ds-barcode');
});
