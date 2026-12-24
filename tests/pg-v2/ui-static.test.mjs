// تقديم الواجهة من خادم v2 (R6-0 T1): مسارات معروفة، رفض كل محاولة خروج من الجذر، ورؤوس الأمان.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { APP_ROOT } from '../../server/v2/http/static.js';
import { startApp } from './app.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const ROOT = path.resolve(HERE, '../..');

test('T1 يقدّم الواجهة ومسارات البريد وtokens.css', async () => {
  const app = await startApp();
  const c = app.client();
  for (const p of ['/', '/verify', '/reset', '/mfa-reset', '/mfa-cancel', '/invitation']) {
    const r = await c.raw('GET', p);
    assert.equal(r.status, 200, p);
    assert.match(r.headers['content-type'], /text\/html/);
    assert.match(r.text, /<html/);
    assert.ok(r.headers['content-security-policy'], `CSP على ${p}`);
    assert.equal(r.headers['x-content-type-options'], 'nosniff');
    assert.equal(r.headers['referrer-policy'], 'no-referrer');
    assert.equal(r.headers['cross-origin-opener-policy'], 'same-origin');
    assert.ok(r.headers.etag);
    assert.equal(r.headers['cache-control'], 'no-cache');
  }
  const css = await c.raw('GET', '/design-system/tokens.css');
  assert.equal(css.status, 200);
  assert.match(css.headers['content-type'], /text\/css/);
  assert.match(css.text, /--ds-accent/);
  const js = await c.raw('GET', '/js/main.js');
  assert.equal(js.status, 200);
  assert.match(js.headers['content-type'], /text\/javascript/);
});

test('T1 يرفض كل محاولة خروج من الجذر أو ملف مخفي أو امتداد غير مسموح', async () => {
  const app = await startApp();
  const c = app.client();
  const attacks = ['/..%2f..%2fpackage.json', '/%2e%2e/server/v2/config.js', '/.env', '/js/../../../package.json', '/app.exe'];
  for (const p of attacks) {
    const r = await c.raw('GET', p);
    assert.equal(r.status, 404, p);
  }
});

test('T1 مسار رمزي يخرج من الجذر يُرفض', async () => {
  const app = await startApp();
  const c = app.client();
  const junction = path.join(APP_ROOT, '_escape_test');
  fs.symlinkSync(ROOT, junction, 'junction');
  try {
    const r = await c.raw('GET', '/_escape_test/package.json');
    assert.equal(r.status, 404);
  } finally {
    try { fs.unlinkSync(junction); } catch { fs.rmSync(junction, { recursive: true, force: true }); }
  }
});

test('T1 لا يغيّر سلوك /api: 401 بالرؤوس القديمة، وHEAD بلا جسم، وPOST / يعطي 404', async () => {
  const app = await startApp();
  const c = app.client();
  const me = await c.raw('GET', '/api/v2/auth/me');
  assert.equal(me.status, 401);
  assert.equal(me.body.error, 'SIGN_IN_REQUIRED');
  assert.equal(me.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(me.headers['content-security-policy'], "default-src 'none'; frame-ancestors 'none'");

  const head = await c.raw('HEAD', '/');
  assert.equal(head.status, 200);
  assert.equal(head.text, '');

  const post = await c.raw('POST', '/', { body: '{}', headers: { origin: app.config.origin, 'content-type': 'application/json', 'x-qayd-request': '1' } });
  assert.equal(post.status, 404);
});
