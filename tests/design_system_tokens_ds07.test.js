import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const tokensCss = fs.readFileSync(path.join(rootDir, 'frontend', 'design-system', 'tokens.css'), 'utf8');
const indexHtml = fs.readFileSync(path.join(rootDir, 'frontend', 'index.html'), 'utf8');
const distHtml = fs.readFileSync(path.join(rootDir, 'dist', 'mashroui-min-beiti-v2.html'), 'utf8');

test('DS-06/DS-07 [1/3] — وجود ملف tokens.css وحقنه في #qayd-design-tokens وتطابق النسخة المستقلة', () => {
  assert.ok(tokensCss.includes('--ds-accent:'), 'tokens.css must define canonical --ds-* tokens');
  assert.ok(indexHtml.includes('<style id="qayd-design-tokens">'), 'index.html must include #qayd-design-tokens');
  assert.ok(distHtml.includes('<style id="qayd-design-tokens">'), 'dist standalone HTML must include #qayd-design-tokens');
  assert.strictEqual(indexHtml, distHtml, 'frontend/index.html and dist/mashroui-min-beiti-v2.html must match byte-for-byte');
});

test('DS-06/DS-07 [2/3] — تغطية جميع الثيمات الثلاثة Light/Dark وهوية قيد (QAYD) داخل tokens.css', () => {
  const requiredScopes = [
    ':root, html.t-emerald',
    'html.dark.t-emerald',
    'html.t-violet',
    'html.dark.t-violet',
    'html.t-cloud',
    'html.dark.t-cloud',
    'html.dark',
  ];
  for (const scope of requiredScopes) {
    assert.ok(tokensCss.includes(scope), `Missing theme/mode scope in tokens.css: ${scope}`);
  }
  for (const qaydTok of ['--ds-logo-sb-primary', '--ds-logo-sb-accent', '--ds-mob-hdr-bg']) {
    assert.ok(tokensCss.includes(qaydTok), `Missing QAYD brand token in tokens.css: ${qaydTok}`);
  }
});

test('DS-07 [3/3] — طبقة الـ Aliases الانتقالية تغلق جميع مراجع var() غير المعرّفة في frontend/index.html دون alias خاطئ لـ --sunset', () => {
  const expectedAliases = [
    ['--surface-2', 'var(--ds-surface-subtle)'],
    ['--soft', 'var(--ds-surface-subtle)'],
    ['--bd', 'var(--ds-border)'],
    ['--ink-3', 'var(--ds-text-muted)'],
    ['--text', 'var(--ds-text-primary)'],
    ['--accent-soft', 'var(--ds-accent-subtle)'],
    ['--hero-bg', 'var(--ds-hero-bg)'],
    ['--bad', 'var(--ds-danger)'],
    ['--shadow', 'var(--ds-shadow-card)'],
  ];
  for (const [alias, target] of expectedAliases) {
    assert.ok(tokensCss.includes(`${alias}: ${target};`), `Missing alias ${alias} -> ${target}`);
  }
  assert.ok(!tokensCss.includes('--sunset:'), 'Must NOT alias --sunset due to semantic divergence in t-cloud Light (D-03)');

  // Verify zero undefined var(--*) references remain in frontend/index.html
  const styleBlocks = [...indexHtml.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]).join('\n');
  const defined = new Set([...styleBlocks.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)].map((m) => m[1]));
  const used = new Set([...indexHtml.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)/g)].map((m) => m[1]));
  const undefinedVars = [...used].filter((v) => !defined.has(v));
  assert.deepStrictEqual(undefinedVars, [], `Found undefined CSS custom properties in index.html: ${undefinedVars.join(', ')}`);
});
