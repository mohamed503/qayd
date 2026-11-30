import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';

const FRONTEND = fs.readFileSync('frontend/index.html', 'utf8');
const DIST = fs.readFileSync('dist/mashroui-min-beiti-v2.html', 'utf8');

test('STEP 113 [1/3]: QAYD Adaptive Logo + 3-Theme Mobile Header Tokens + Rock-Solid Table Alignment in frontend & dist', () => {
  for (const src of [FRONTEND, DIST]) {
    assert.ok(src.includes('id="qaydSidebarLogo"'), 'Missing QAYD sidebar SVG logo');
    assert.ok(src.includes('id="qaydMobileLogo"'), 'Missing QAYD mobile SVG logo');
    assert.ok(src.includes('--logo-sb-p: #F6F3EA') && src.includes('--logo-sb-a: #C9A24A'), 'Missing Emerald QAYD logo tokens');
    assert.ok(src.includes('--logo-sb-p: #5B3DF5') && src.includes('--logo-sb-a: #10B981'), 'Missing Violet QAYD logo tokens');
    assert.ok(src.includes('--logo-sb-p: #0F1115') && src.includes('--logo-sb-a: #6366F1'), 'Missing Cloud QAYD logo tokens');
    assert.ok(src.includes('td.num, th.num { display: table-cell !important;'), 'Missing rock-solid td.num table-cell fix');
    assert.ok(src.includes('@media (min-width: 768px)') && src.includes('.mobile-nav { display: none !important; }'), 'Missing desktop bottom-nav hide guard');
  }
});

test('STEP 113 [2/3]: 9-Module Collapsible Nested-Tree Sidebar + Mobile Drawer + Separated Invoice Locks', () => {
  for (const grp of ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8']) {
    assert.ok(FRONTEND.includes(`data-qgrp="${grp}"`), `Missing sidebar group ${grp}`);
    assert.ok(FRONTEND.includes(`data-qgrp-toggle="${grp}"`), `Missing sidebar toggle ${grp}`);
  }
  assert.ok(FRONTEND.includes('id="qaydSidebarSearch"'), 'Missing sidebar search input');
  assert.ok(FRONTEND.includes('id="qaydMobMenuBtn"'), 'Missing mobile drawer toggle button');
  assert.ok(FRONTEND.includes('id="qaydSbBackdrop"'), 'Missing mobile drawer backdrop');

  for (const docType of ['sales_invoice', 'sales_return', 'purchase_invoice', 'purchase_return', 'opening_invoice']) {
    assert.ok(FRONTEND.includes(`data-doc-lock="${docType}"`), `Missing separated invoice lock for ${docType}`);
  }
  assert.ok(FRONTEND.includes('window.qaydOpenLockedVoucher'), 'Missing qaydOpenLockedVoucher handler');
});

test('STEP 113 [3/3]: Byte-for-byte SHA-256 parity between frontend/index.html and dist/mashroui-min-beiti-v2.html', () => {
  const h1 = crypto.createHash('sha256').update(FRONTEND).digest('hex');
  const h2 = crypto.createHash('sha256').update(DIST).digest('hex');
  assert.equal(h1, h2, 'dist/mashroui-min-beiti-v2.html must match frontend/index.html byte-for-byte');
});
