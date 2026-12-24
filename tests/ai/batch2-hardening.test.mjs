import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import test from 'node:test';
import { decryptApiKey, encryptApiKey } from '../../server/v2/ai/crypto.js';
import { normalizeAndValidateDraft } from '../../server/v2/ai/drafts.js';
import { callProvider, validateImageAttachment } from '../../server/v2/ai/providers.js';
import { checkAiRateLimit } from '../../server/v2/ai/rate-limit.js';

test('Crypto: يرفض غلاف AES-256-GCM بـ IV غير 12 بايت أو AuthTag مقصوص', () => {
  const kr = { current: 1, keys: new Map([[1, crypto.randomBytes(32)]]) };
  const enc = encryptApiKey(kr, 'AQ.TestSecretKey123456');
  assert.equal(decryptApiKey(kr, enc), 'AQ.TestSecretKey123456');

  const parts = enc.split(':');
  // تقصير AuthTag إلى 8 بايت
  const shortTag = Buffer.from(parts[3], 'base64url').subarray(0, 8).toString('base64url');
  assert.throws(() => decryptApiKey(kr, [parts[0], parts[1], parts[2], shortTag, parts[4]].join(':')), /AI_KEY_CORRUPT/);

  // IV بطول 8 بايت بدل 12
  const shortIv = Buffer.from(parts[2], 'base64url').subarray(0, 8).toString('base64url');
  assert.throws(() => decryptApiKey(kr, [parts[0], parts[1], shortIv, parts[3], parts[4]].join(':')), /AI_KEY_CORRUPT/);
});

test('Images: يتحقق من Magic Bytes للصور (JPEG/PNG/WebP) ويرفض الملفات المزيفة', () => {
  const pngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const jpgB64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]).toString('base64');
  const webpB64 = Buffer.from('RIFF\x1a\x00\x00\x00WEBPVP8 ', 'latin1').toString('base64');
  const htmlB64 = Buffer.from('&lt;html&gt;&lt;script&gt;alert(1)&lt;/script&gt;&lt;/html&gt;', 'utf8').toString('base64');

  assert.equal(validateImageAttachment({ mimeType: 'image/png', data: pngB64 }).mimeType, 'image/png');
  assert.equal(validateImageAttachment({ mimeType: 'image/jpeg', data: jpgB64 }).mimeType, 'image/jpeg');
  assert.equal(validateImageAttachment({ mimeType: 'image/webp', data: webpB64 }).mimeType, 'image/webp');

  assert.throws(() => validateImageAttachment({ mimeType: 'image/png', data: htmlB64 }), { code: 'AI_IMAGE_INVALID' });
  assert.throws(() => validateImageAttachment({ mimeType: 'image/jpeg', data: pngB64 }), { code: 'AI_IMAGE_INVALID' });
  assert.throws(() => validateImageAttachment({ mimeType: 'image/webp', data: jpgB64 }), { code: 'AI_IMAGE_INVALID' });
});

test('Drafts: يرفض الحقول غير المسموحة في finance.save_draft body', () => {
  const branch = '01950000-0000-7000-8000-000000000011';
  const ok = normalizeAndValidateDraft('prepare_finance_draft', {
    kind: 'expense',
    branch,
    date: '2026-12-24',
    body: { amount: 150, description: 'كهرباء المحل' },
  });
  assert.equal(ok.payload.body.amount, 150);

  assert.throws(() => normalizeAndValidateDraft('prepare_finance_draft', {
    kind: 'expense',
    branch,
    date: '2026-12-24',
    body: { amount: 150, evil_hidden_flag: true },
  }), { code: 'DRAFT_INVALID', field: 'body.evil_hidden_flag' });
});

test('Providers: يمرّر AbortSignal الخارجي لإلغاء نداء المزوّد فوراً عند قطع الاتصال', async () => {
  const ac = new AbortController();
  ac.abort();
  const fakeFetch = async (_url, init) => {
    if (init.signal?.aborted) {
      const e = new Error('aborted');
      e.name = 'AbortError';
      throw e;
    }
    return { ok: true, status: 200, text: async () => '{}' };
  };
  await assert.rejects(() => callProvider({
    provider: 'gemini',
    apiKey: 'AQ.Test',
    system: 's',
    userMessage: 'u',
    fetchImpl: fakeFetch,
    signal: ac.signal,
  }), { code: 'AI_TIMEOUT' });
});

test('Router: يفرض حد الطلبات AI Rate Limit ويعيد retryAfter', () => {
  const key = `test-rl-${Date.now()}`;
  const t0 = 1_700_000_000_000;
  assert.equal(checkAiRateLimit(key, 2, 60_000, t0).ok, true);
  assert.equal(checkAiRateLimit(key, 2, 60_000, t0 + 1000).ok, true);
  const blocked = checkAiRateLimit(key, 2, 60_000, t0 + 2000);
  assert.equal(blocked.ok, false);
  assert.ok(blocked.retryAfter >= 58);
  assert.equal(checkAiRateLimit(key, 2, 60_000, t0 + 61_000).ok, true);
});

test('Frontend & Migration 0121: تحقق بنيوي من dom.js وai-assistant.js وHSTS والترحيل 0121', () => {
  const domSrc = fs.readFileSync('frontend/app/js/dom.js', 'utf8');
  assert.match(domSrc, /SAFE_URL_RE/);
  assert.match(domSrc, /key === 'href' \|\| key === 'src'/);

  const aiPageSrc = fs.readFileSync('frontend/app/js/pages/ai-assistant.js', 'utf8');
  assert.equal(/\bstyle\s*:/.test(aiPageSrc), false, 'لا يجب وجود أي سمة style: داخل h() في ai-assistant.js');
  assert.match(aiPageSrc, /if \(saving\) return;/);

  const staticSrc = fs.readFileSync('server/v2/http/static.js', 'utf8');
  assert.match(staticSrc, /X-Frame-Options/);
  assert.match(staticSrc, /Strict-Transport-Security/);

  const routerSrc = fs.readFileSync('server/v2/http/router.js', 'utf8');
  assert.match(routerSrc, /app\.ai_test_config\(\)/);
  assert.match(routerSrc, /Strict-Transport-Security/);

  const sql = fs.readFileSync('database/v2/migrations/0121_ai_security_hardening.sql', 'utf8');
  assert.match(sql, /CREATE OR REPLACE FUNCTION app\.ai_test_config\(\)/);
  assert.match(sql, /PERFORM app_private\.require\('ai\.settings\.manage', NULL\)/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION app\.reap_stuck_ai_drafts\(\)/);
  assert.match(sql, /SET search_path = pg_catalog, app, pg_temp/);
});
