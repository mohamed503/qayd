import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { callProvider, isBlockedIp, resolveSafeBaseUrl, validateBaseUrl } from '../../server/v2/ai/providers.js';
import { buildDraftPreview, resolveAuthoritativeLabels } from '../../server/v2/ai/drafts.js';

test('SSRF: يحظر IPv6-mapped IPv4 الست عشري والعشري والشبكات الخاصة', () => {
  assert.equal(isBlockedIp('::ffff:7f00:1', '8080'), true);
  assert.equal(isBlockedIp('::ffff:127.0.0.1', '8080'), true);
  assert.equal(isBlockedIp('::ffff:a9fe:a9fe', '80'), true); // 169.254.169.254
  assert.equal(isBlockedIp('10.0.0.5', '443'), true);
  assert.equal(isBlockedIp('172.16.0.1', '443'), true);
  assert.equal(isBlockedIp('100.64.0.1', '443'), true);
  assert.equal(isBlockedIp('93.184.216.34', '443'), false);

  assert.throws(() => validateBaseUrl('http://[::ffff:127.0.0.1]:8080/v1'), { code: 'AI_BASE_URL_BLOCKED' });
  assert.throws(() => validateBaseUrl('http://[::ffff:7f00:1]:8080/v1'), { code: 'AI_BASE_URL_BLOCKED' });
});

test('SSRF: يحظر منفذ Ollama المحلي 11434 في الإنتاج ما لم يُفعَّل صراحةً', () => {
  const prevEnv = process.env.NODE_ENV;
  const prevFlag = process.env.QAYD_AI_ALLOW_LOCAL_OLLAMA;
  try {
    process.env.NODE_ENV = 'production';
    delete process.env.QAYD_AI_ALLOW_LOCAL_OLLAMA;
    assert.throws(() => validateBaseUrl('http://127.0.0.1:11434/v1'), { code: 'AI_BASE_URL_BLOCKED' });
    assert.throws(() => validateBaseUrl('http://localhost:11434/v1'), { code: 'AI_BASE_URL_BLOCKED' });

    process.env.QAYD_AI_ALLOW_LOCAL_OLLAMA = '1';
    assert.equal(validateBaseUrl('http://127.0.0.1:11434/v1'), 'http://127.0.0.1:11434/v1');
  } finally {
    if (prevEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prevEnv;
    if (prevFlag === undefined) delete process.env.QAYD_AI_ALLOW_LOCAL_OLLAMA; else process.env.QAYD_AI_ALLOW_LOCAL_OLLAMA = prevFlag;
  }
});

test('SSRF: يحظر نطاقاً يُحل عبر DNS إلى 169.254.169.254 أو 127.0.0.1', async () => {
  await assert.rejects(
    () => resolveSafeBaseUrl('https://evil-imds.example/v1', async () => [{ address: '169.254.169.254', family: 4 }]),
    { code: 'AI_BASE_URL_BLOCKED' },
  );
  await assert.rejects(
    () => resolveSafeBaseUrl('https://evil-loop.example/v1', async () => [{ address: '::ffff:7f00:1', family: 6 }]),
    { code: 'AI_BASE_URL_BLOCKED' },
  );
  const ok = await resolveSafeBaseUrl('https://api.example.com/v1', async () => [{ address: '93.184.216.34', family: 4 }]);
  assert.equal(ok.url, 'https://api.example.com/v1');
  assert.equal(ok.pinnedAddress, '93.184.216.34');
});

test('SSRF: يمرّر redirect:manual ويرفض استجابات 301/302/307/308', async () => {
  let capturedInit = null;
  const fakeFetch = async (_url, init) => {
    capturedInit = init;
    return { status: 302, ok: false, text: async () => '' };
  };
  await assert.rejects(
    () => callProvider({
      provider: 'openai_compat',
      baseUrl: 'https://public.example/v1',
      apiKey: 'k',
      system: 's',
      userMessage: 'u',
      fetchImpl: fakeFetch,
      lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
    }),
    { code: 'AI_BASE_URL_BLOCKED' },
  );
  assert.equal(capturedInit?.redirect, 'manual');
});

test('Drafts: جلب الأسماء المرجعية من قاعدة البيانات ورفض المعرّفات غير الموجودة', async () => {
  const bId = '11111111-1111-4111-8111-111111111111';
  const wId = '22222222-2222-4222-8222-222222222222';
  const cId = '33333333-3333-4333-8333-333333333333';
  const vId = '44444444-4444-4444-8444-444444444444';
  const missingVId = '55555555-5555-4555-8555-555555555555';

  const fakeClient = {
    async query(sql) {
      if (sql.includes('app.begin_context')) return { rows: [{ user_id: bId, session_id: wId, company_status: 'active' }] };
      if (sql.includes('app.list_branches')) return { rows: [{ id: bId, name: 'الفرع الرئيسي' }] };
      if (sql.includes('app.list_warehouses')) return { rows: [{ id: wId, name: 'المخزن الرئيسي' }] };
      if (sql.includes('app.list_parties')) return { rows: [{ id: cId, name: 'شركة الأفق الحقيقية' }] };
      if (sql.includes('app.list_balances')) return { rows: [{ id: vId, name: 'زيت زيتون', label: '1 لتر' }] };
      return { command: String(sql).trim().split(/\s+/)[0].toUpperCase(), rows: [] };
    },
    on() {},
    off() {},
    removeListener() {},
    release() {},
  };
  const fakePool = { async connect() { return fakeClient; } };

  const labels = await resolveAuthoritativeLabels({
    pool: fakePool,
    token: Buffer.alloc(32, 1),
    companyId: '00000000-0000-4000-8000-000000000001',
    commandType: 'sales.save',
    payload: { branch: bId, warehouse: wId, customer: cId, lines: [{ variant: vId, qty: 2, price: 15 }] },
  });
  assert.equal(labels.branch, 'الفرع الرئيسي');
  assert.equal(labels.customer, 'شركة الأفق الحقيقية');
  assert.equal(labels.variants[vId], 'زيت زيتون (1 لتر)');

  const preview = buildDraftPreview('sales.save', {
    branch: bId, warehouse: wId, customer: cId, date: '2026-12-24', lines: [{ variant: vId, qty: 2, price: 15 }],
  }, labels);
  assert.equal(preview.lines[0].item, 'زيت زيتون (1 لتر)');

  const zeroStockLabels = await resolveAuthoritativeLabels({
    pool: fakePool,
    token: Buffer.alloc(32, 1),
    companyId: '00000000-0000-4000-8000-000000000001',
    commandType: 'sales.save',
    payload: { branch: bId, warehouse: wId, lines: [{ variant: missingVId, qty: 1, price: 10 }] },
  });
  assert.equal(zeroStockLabels.variants[missingVId], undefined);
  const zeroPreview = buildDraftPreview('sales.save', {
    branch: bId, warehouse: wId, date: '2026-12-24', lines: [{ variant: missingVId, qty: 1, price: 10 }],
  }, zeroStockLabels);
  assert.equal(zeroPreview.lines[0].item, 'صنف رقم 1');

  await assert.rejects(
    () => resolveAuthoritativeLabels({
      pool: fakePool,
      token: Buffer.alloc(32, 1),
      companyId: '00000000-0000-4000-8000-000000000001',
      commandType: 'sales.save',
      payload: { branch: bId, warehouse: wId, customer: missingVId, lines: [{ variant: vId, qty: 1, price: 10 }] },
    }),
    { code: 'ENTITY_NOT_FOUND', field: 'customer' },
  );
});

test('Runner / POS / Main: التحقق البنيوي من عزل بيانات الأدوات وتعافي POS والإيقاف الآمن', () => {
  const runnerSrc = fs.readFileSync('server/v2/ai/runner.js', 'utf8');
  assert.match(runnerSrc, /<tool_data_untrusted>/);

  const posSrc = fs.readFileSync('frontend/app/js/pages/pos.js', 'utf8');
  assert.match(posSrc, /if \(resolved\) return \{ result: resolved, recovered: true \};/);

  const mainSrc = fs.readFileSync('server/v2/main.js', 'utf8');
  assert.match(mainSrc, /connectionTimeoutMillis:\s*3000/);
  assert.match(mainSrc, /for \(const sig of \['SIGTERM', 'SIGINT'\]\)/);
  assert.match(mainSrc, /await worker\.stop\(\)/);
});
