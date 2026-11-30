import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';

const FRONTEND = fs.readFileSync('frontend/index.html', 'utf8');
const DIST = fs.readFileSync('dist/mashroui-min-beiti-v2.html', 'utf8');

test('STEP 115C [1/3]: How QAYD Works (6-step guide) & 8-Lesson Marketing Academy mounted in frontend & dist', () => {
  for (const src of [FRONTEND, DIST]) {
    assert.ok(src.includes('id="qaydHowItWorksCard"'), 'Missing qaydHowItWorksCard');
    assert.ok(src.includes('id="qaydMarketingAcademyCard"'), 'Missing qaydMarketingAcademyCard');
    assert.ok(src.includes('window.qaydRenderHowItWorks'), 'Missing qaydRenderHowItWorks controller');
    assert.ok(src.includes('window.qaydRenderMarketingAcademy'), 'Missing qaydRenderMarketingAcademy controller');
  }
});

test('STEP 115C [2/3]: Guide includes 6 actionable Libyan-friendly steps & Marketing Academy includes 8 lessons with progress bar', () => {
  for (let i = 1; i <= 6; i += 1) {
    assert.ok(FRONTEND.includes(`n: '${i}'`), `Missing guide step ${i}`);
  }
  for (let i = 1; i <= 8; i += 1) {
    assert.ok(FRONTEND.includes(`id: 'ml${i}'`), `Missing marketing lesson ml${i}`);
  }
  assert.ok(FRONTEND.includes('qayd_mkt_lessons_done_v1'), 'Missing persistent lesson progress storage key');
});

test('STEP 115C [3/3]: Byte-for-byte SHA-256 parity between frontend/index.html and dist/mashroui-min-beiti-v2.html', () => {
  const h1 = crypto.createHash('sha256').update(FRONTEND).digest('hex');
  const h2 = crypto.createHash('sha256').update(DIST).digest('hex');
  assert.equal(h1, h2);
});
