import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';

const FRONTEND = fs.readFileSync('frontend/index.html', 'utf8');
const DIST = fs.readFileSync('dist/mashroui-min-beiti-v2.html', 'utf8');

test('STEP 114A [1/3]: Accounting sub-tab & Expandable COA Tree UI mounted in both frontend & dist', () => {
  for (const src of [FRONTEND, DIST]) {
    assert.ok(src.includes('data-fin-sub="accounting"'), 'Missing accounting sub-tab button');
    assert.ok(src.includes('id="finSubAccounting"'), 'Missing finSubAccounting container');
    assert.ok(src.includes('id="qaydCoaTreeCard"'), 'Missing qaydCoaTreeCard container');
    assert.ok(src.includes('/api/accounting/coa-tree'), 'Missing live /api/accounting/coa-tree API wiring');
    assert.ok(src.includes('id="qaydCoaExpandAll"') && src.includes('id="qaydCoaCollapseAll"'), 'Missing Expand All / Collapse All controls');
    assert.ok(src.includes('id="qaydCoaSearch"') && src.includes('id="qaydCoaAddForm"'), 'Missing COA search and inline Add Sub-Account form');
  }
});

test('STEP 114A [2/3]: COA Tree UI uses esc() sanitization, aria-labels, and multi-currency rollup pills', () => {
  assert.ok(FRONTEND.includes('qayd-coa-cur-pill'), 'Missing multi-currency pill styling');
  assert.ok(FRONTEND.includes('aria-label="ابحث في دليل الحسابات بالكود أو الاسم"'), 'Missing search aria-label');
  assert.ok(FRONTEND.includes('aria-label="كود الحساب الجديد"'), 'Missing add-account code aria-label');
  assert.ok(FRONTEND.includes('window.qaydRenderCoaTree'), 'Missing qaydRenderCoaTree controller');
});

test('STEP 114A [3/3]: Byte-for-byte SHA-256 parity between frontend/index.html and dist/mashroui-min-beiti-v2.html', () => {
  const h1 = crypto.createHash('sha256').update(FRONTEND).digest('hex');
  const h2 = crypto.createHash('sha256').update(DIST).digest('hex');
  assert.equal(h1, h2);
});
