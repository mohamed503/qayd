import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';

const FRONTEND = fs.readFileSync('frontend/index.html', 'utf8');
const DIST = fs.readFileSync('dist/mashroui-min-beiti-v2.html', 'utf8');

test('STEP 115D [1/3]: Per-Theme Signature Executive Charts & POS/Invoice polish mounted in frontend & dist', () => {
  for (const src of [FRONTEND, DIST]) {
    assert.ok(src.includes('id="qaydThemeReportsShowcase"'), 'Missing qaydThemeReportsShowcase');
    assert.ok(src.includes('window.qaydRenderThemeReports'), 'Missing qaydRenderThemeReports controller');
    assert.ok(src.includes('html.t-emerald #posCheckoutBtn'), 'Missing Emerald POS checkout theme polish');
    assert.ok(src.includes('html.t-violet #posCheckoutBtn'), 'Missing Violet POS checkout theme polish');
    assert.ok(src.includes('html.t-cloud #posCheckoutBtn'), 'Missing Cloud POS checkout theme polish');
  }
});

test('STEP 115D [2/3]: Each of the 3 themes renders its distinct SVG chart architecture', () => {
  assert.ok(FRONTEND.includes('#C9A24A') && FRONTEND.includes('الأعمدة الزمردية'), 'Missing Emerald dual bar+gold line chart');
  assert.ok(FRONTEND.includes('id="qaydViGrad"') && FRONTEND.includes('توزيع القنوات'), 'Missing Violet arc gauge & donut chart');
  assert.ok(FRONTEND.includes('Zenvest') && FRONTEND.includes('التدفق النقدي'), 'Missing Cloud/Zenvest dual-wave spline & vertical tick chart');
});

test('STEP 115D [3/3]: Byte-for-byte SHA-256 parity between frontend/index.html and dist/mashroui-min-beiti-v2.html', () => {
  const h1 = crypto.createHash('sha256').update(FRONTEND).digest('hex');
  const h2 = crypto.createHash('sha256').update(DIST).digest('hex');
  assert.equal(h1, h2);
});
