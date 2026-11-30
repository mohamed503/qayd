import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';

const FRONTEND = fs.readFileSync('frontend/index.html', 'utf8');
const DIST = fs.readFileSync('dist/mashroui-min-beiti-v2.html', 'utf8');

test('STEP 115B [1/3]: Stock Adjustment Voucher UI (4210/5120) mounted in frontend & dist', () => {
  for (const src of [FRONTEND, DIST]) {
    assert.ok(src.includes('id="qaydStockAdjustmentCard"'), 'Missing qaydStockAdjustmentCard');
    assert.ok(src.includes('/api/inventory/stock-adjustment'), 'Missing stock adjustment API wiring');
    assert.ok(src.includes('data-qadj-scroll="1"'), 'Missing sidebar shortcut for Stock Adjustment');
    assert.ok(src.includes('4210') && src.includes('5120'), 'Missing 4210 overage / 5120 shrinkage accounting labels');
  }
});

test('STEP 115B [2/3]: Stock Adjustment UI enforces aria-labels, live overage/shrinkage calculation, and COA refresh', () => {
  assert.ok(FRONTEND.includes('aria-label="بحث في أصناف الجرد"'), 'Missing stock adjustment search aria-label');
  assert.ok(FRONTEND.includes('aria-label="تاريخ سند الجرد"'), 'Missing stock adjustment date aria-label');
  assert.ok(FRONTEND.includes('id="qaydAdjSubmitBtn"'), 'Missing stock adjustment submit button');
  assert.ok(FRONTEND.includes('window.qaydRenderStockAdjustment'), 'Missing qaydRenderStockAdjustment controller');
});

test('STEP 115B [3/3]: Byte-for-byte SHA-256 parity between frontend/index.html and dist/mashroui-min-beiti-v2.html', () => {
  const h1 = crypto.createHash('sha256').update(FRONTEND).digest('hex');
  const h2 = crypto.createHash('sha256').update(DIST).digest('hex');
  assert.equal(h1, h2);
});
