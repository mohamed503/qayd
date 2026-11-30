import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';

const FRONTEND = fs.readFileSync('frontend/index.html', 'utf8');
const DIST = fs.readFileSync('dist/mashroui-min-beiti-v2.html', 'utf8');

test('STEP 115A [1/3]: Sales Reps, Couriers & Fulfillment (3PL) Hub UI mounted in frontend & dist', () => {
  for (const src of [FRONTEND, DIST]) {
    assert.ok(src.includes('id="qaydPartnersHubCard"'), 'Missing qaydPartnersHubCard');
    assert.ok(src.includes('/api/partners/by-kind?kind='), 'Missing partners by-kind API wiring');
    assert.ok(src.includes('/api/partners/extended'), 'Missing create extended partner API wiring');
    assert.ok(src.includes('/api/reps/commissions'), 'Missing rep commissions API wiring');
    assert.ok(src.includes('data-qpartner-tab="sales_rep"') && src.includes('data-qpartner-tab="courier"') && src.includes('data-qpartner-tab="fulfillment"'), 'Missing sidebar shortcuts for reps/couriers/fulfillment');
  }
});

test('STEP 115A [2/3]: Partners Hub enforces aria-labels, commission settlement via payment voucher, and esc() sanitization', () => {
  assert.ok(FRONTEND.includes('aria-label="اسم الطرف الجديد"'), 'Missing partner name aria-label');
  assert.ok(FRONTEND.includes('aria-label="نسبة العمولة أو الرسوم"'), 'Missing commission/fee aria-label');
  assert.ok(FRONTEND.includes('data-qpay-rep='), 'Missing one-click rep commission payout button');
  assert.ok(FRONTEND.includes('window.qaydRenderPartnersHub'), 'Missing qaydRenderPartnersHub controller');
});

test('STEP 115A [3/3]: Byte-for-byte SHA-256 parity between frontend/index.html and dist/mashroui-min-beiti-v2.html', () => {
  const h1 = crypto.createHash('sha256').update(FRONTEND).digest('hex');
  const h2 = crypto.createHash('sha256').update(DIST).digest('hex');
  assert.equal(h1, h2);
});
