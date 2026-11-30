import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';

const FRONTEND = fs.readFileSync('frontend/index.html', 'utf8');
const DIST = fs.readFileSync('dist/mashroui-min-beiti-v2.html', 'utf8');

test('STEP 114D [1/3]: Journal Book, Multi-Currency Balances & Period Lock Settings mounted in frontend & dist', () => {
  for (const src of [FRONTEND, DIST]) {
    assert.ok(src.includes('id="qaydJournalBookCard"'), 'Missing qaydJournalBookCard');
    assert.ok(src.includes('id="qaydBalancesCard"'), 'Missing qaydBalancesCard');
    assert.ok(src.includes('id="qaydAccountingSettingsCard"'), 'Missing qaydAccountingSettingsCard');
    assert.ok(src.includes('id="qaydHashChainBadge"'), 'Missing SHA-256 integrity badge');
    assert.ok(src.includes('/api/accounting/journal'), 'Missing journal book API wiring');
    assert.ok(src.includes('/api/accounting/balances?mode='), 'Missing multi-currency balances API wiring');
    assert.ok(src.includes('/api/accounting/settings'), 'Missing accounting settings API wiring');
  }
});

test('STEP 114D [2/3]: Stage D UI enforces aria-labels, FSM reversal, unified/split toggle, and sidebar shortcuts', () => {
  assert.ok(FRONTEND.includes('aria-label="تاريخ إقفال الفترة المحاسبية"'), 'Missing lock date aria-label');
  assert.ok(FRONTEND.includes('aria-label="اسم مركز التكلفة الجديد"'), 'Missing cost center aria-label');
  assert.ok(FRONTEND.includes('id="qaydBalUniBtn"') && FRONTEND.includes('id="qaydBalSplBtn"'), 'Missing unified/split balance mode toggles');
  assert.ok(FRONTEND.includes('data-qacc-scroll="qaydJournalBookCard"'), 'Missing sidebar shortcut for Journal Book');
  assert.ok(FRONTEND.includes('data-qacc-scroll="qaydAccountingSettingsCard"'), 'Missing sidebar shortcut for Lock Date & Cost Centers');
});

test('STEP 114D [3/3]: Byte-for-byte SHA-256 parity between frontend/index.html and dist/mashroui-min-beiti-v2.html', () => {
  const h1 = crypto.createHash('sha256').update(FRONTEND).digest('hex');
  const h2 = crypto.createHash('sha256').update(DIST).digest('hex');
  assert.equal(h1, h2);
});
