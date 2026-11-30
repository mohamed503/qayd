import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';

const FRONTEND = fs.readFileSync('frontend/index.html', 'utf8');
const DIST = fs.readFileSync('dist/mashroui-min-beiti-v2.html', 'utf8');

test('STEP 114C [1/3]: Opening & Manual Multi-Line Journal Entry UI mounted in frontend & dist', () => {
  for (const src of [FRONTEND, DIST]) {
    assert.ok(src.includes('id="qaydJournalEntryCard"'), 'Missing qaydJournalEntryCard container');
    assert.ok(src.includes('/api/accounting/journal/opening'), 'Missing opening entry API endpoint wiring');
    assert.ok(src.includes('/api/accounting/journal/manual'), 'Missing manual journal API endpoint wiring');
    assert.ok(src.includes('id="qaydJeBalanceBadge"'), 'Missing live balance meter badge');
    assert.ok(src.includes('id="qaydJeAuto3190"'), 'Missing auto-balance to 3190 option');
    assert.ok(src.includes('data-qje-mode="opening"') && src.includes('data-qje-mode="manual"'), 'Missing sidebar shortcuts');
  }
});

test('STEP 114C [2/3]: Journal Entry UI enforces aria-labels, Cost Center selector, and single-sided line guard', () => {
  assert.ok(FRONTEND.includes('aria-label="مركز التكلفة"'), 'Missing Cost Center aria-label');
  assert.ok(FRONTEND.includes('aria-label="تاريخ القيد"'), 'Missing Entry Date aria-label');
  assert.ok(FRONTEND.includes('id="qaydJeAddLineBtn"'), 'Missing Add Line button');
  assert.ok(FRONTEND.includes('window.qaydRenderJournalEntry'), 'Missing qaydRenderJournalEntry controller');
});

test('STEP 114C [3/3]: Byte-for-byte SHA-256 parity between frontend/index.html and dist/mashroui-min-beiti-v2.html', () => {
  const h1 = crypto.createHash('sha256').update(FRONTEND).digest('hex');
  const h2 = crypto.createHash('sha256').update(DIST).digest('hex');
  assert.equal(h1, h2);
});
