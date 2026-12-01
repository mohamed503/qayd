/**
 * اختبارات محاكاة محلية لأداة التشخيص الحي (scripts/live-diagnostics.js) — STEP 60.4
 * تنبيه مهم: هذه اختبارات محاكاة محلية (LOCAL SIMULATION) باستخدام fetch وهمي محقون،
 * ولا تمثّل اختباراً حياً لقاعدة Supabase أو Gemini الحقيقية.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runLiveDiagnostics, ALLOWED_STATUSES, EXPECTED_MIGRATIONS, verifyMigrationsRegistry, redactSecrets } from '../scripts/live-diagnostics.js';

const MOCK_ENV_FULL = {
  SUPABASE_URL: 'https://sim-test-proj.supabase.co',
  SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiJ9.SIM_ANON_SECRET_999',
  SUPABASE_SERVICE_ROLE_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.SIM_SVC_SECRET_999',
  GEMINI_API_KEY: 'AIzaSySimSecretGeminiKey1234567890ABCDEF',
  SMTP_HOST: 'smtp-relay.brevo.com',
  SMTP_USER: 'owner@real-business.ly',
  SMTP_PASS: 'SuperSecretSmtpPass!2026',
  AI_MODEL: 'gemini-2.5-flash',
};

const OPENAPI_ALL_RPCS = JSON.stringify({
  paths: {
    '/rpc/save_complete_system_state_atomic': {},
    '/rpc/save_system_state_atomic': {},
    '/rpc/save_complete_system_state_atomic': {},
    '/rpc/save_tenant_snapshot_atomic': {},
    '/rpc/save_tenant_phase11_12_atomic': {},
  },
});

function mkResp(status, body = '[]') {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    headers: new Map(),
  };
}

function findCheck(report, id) {
  return report.checks.find((c) => c.id === id);
}

test('[LOCAL SIMULATION] 1. Supabase غير مهيأ + Gemini غير مهيأ -> لا ينهار ولا يدّعي نجاحاً + MD/JSON صالحان', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmb-diag-empty-'));
  try {
    const { report, markdown, json } = await runLiveDiagnostics({
      rootDir: process.cwd(),
      env: {},
      writeReports: false,
      runAppSelfCheck: true,
    });
    assert.ok(JSON.parse(json));
    assert.match(markdown, /LIVE_DIAGNOSTICS_REPORT\.md/);
    assert.equal(findCheck(report, 'supabase_connection').status, 'NOT TESTED');
    assert.equal(findCheck(report, 'supabase_saas_tables').status, 'NOT TESTED');
    assert.equal(findCheck(report, 'supabase_rpc_check').status, 'NOT TESTED');
    assert.equal(findCheck(report, 'gemini_live_check').status, 'NOT TESTED');
    assert.equal(findCheck(report, 'app_self_check_health').status, 'PASS');
    for (const c of report.checks) {
      assert.ok(ALLOWED_STATUSES.includes(c.status), `حالة غير مسموحة: ${c.status}`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('[LOCAL SIMULATION] 2. Supabase متصل + Gemini متصل + حماية الأسرار الصارمة في JSON و Markdown', async () => {
  const mockFetch = async (url, opts = {}) => {
    const u = String(url);
    const isAnon = String(opts.headers?.apikey || '').includes('SIM_ANON_SECRET_999');
    if (u.includes('generativelanguage.googleapis.com')) {
      return mkResp(200, { candidates: [{ content: { parts: [{ text: 'جاهز' }] } }] });
    }
    if (u.endsWith('/rest/v1/')) {
      return mkResp(200, isAnon ? JSON.stringify({ paths: {} }) : OPENAPI_ALL_RPCS);
    }
    if (u.includes('schema_migrations')) {
      return mkResp(404, '{"code":"PGRST106","message":"schema not exposed"}');
    }
    // جداول anon تُعيد 401 أو [] (آمن)
    if (isAnon) return mkResp(200, '[]');
    return mkResp(200, '[]');
  };

  const { report, markdown, json } = await runLiveDiagnostics({
    rootDir: process.cwd(),
    env: MOCK_ENV_FULL,
    fetchImpl: mockFetch,
    writeReports: false,
    runAppSelfCheck: false,
  });

  assert.equal(findCheck(report, 'local_env_config').status, 'PASS');
  assert.equal(findCheck(report, 'supabase_connection').status, 'PASS');
  assert.equal(findCheck(report, 'supabase_migrations').status, 'NOT VERIFIABLE');
  assert.equal(findCheck(report, 'supabase_saas_tables').status, 'PASS');
  assert.equal(findCheck(report, 'supabase_rpc_check').status, 'PASS');
  // عند كون الجداول فارغة (0 صفوف)، ممنوع إصدار PASS لـ RLS -> يجب NOT VERIFIABLE!
  assert.equal(findCheck(report, 'supabase_rls_anon').status, 'NOT VERIFIABLE');
  assert.equal(findCheck(report, 'supabase_rls_enabled').status, 'NOT VERIFIABLE');
  assert.equal(findCheck(report, 'supabase_rls_policies').status, 'NOT VERIFIABLE');
  assert.equal(findCheck(report, 'supabase_rls_role_privileges').status, 'WARNING');
  assert.equal(findCheck(report, 'supabase_rls_tenant_isolation').status, 'NOT TESTED');
  assert.equal(findCheck(report, 'supabase_rls_cross_tenant_protection').status, 'NOT TESTED');
  assert.equal(findCheck(report, 'gemini_live_check').status, 'PASS');
  assert.equal(findCheck(report, 'storage_mode_status').status, 'PASS');
  assert.equal(findCheck(report, 'browser_e2e_status').status, 'NOT TESTED');

  // التأكد التام من عدم تسرب أي سر أو بريد حقيقي أو JWT في التقريرين
  for (const secret of [
    'SIM_ANON_SECRET_999',
    'SIM_SVC_SECRET_999',
    'AIzaSySimSecretGeminiKey1234567890ABCDEF',
    'SuperSecretSmtpPass!2026',
    'owner@real-business.ly',
  ]) {
    assert.equal(json.includes(secret), false, `تسرب سر في JSON: ${secret}`);
    assert.equal(markdown.includes(secret), false, `تسرب سر في Markdown: ${secret}`);
  }
});

test('[LOCAL SIMULATION] 3. مفتاح Supabase غير صالح (401) -> FAIL (Authentication Failed)', async () => {
  const { report } = await runLiveDiagnostics({
    rootDir: process.cwd(),
    env: MOCK_ENV_FULL,
    fetchImpl: async (url) => {
      if (String(url).includes('generativelanguage')) return mkResp(200, { candidates: [{ content: { parts: [{ text: 'جاهز' }] } }] });
      return mkResp(401, '{"message":"Invalid API key"}');
    },
    writeReports: false,
    runAppSelfCheck: false,
  });
  const conn = findCheck(report, 'supabase_connection');
  assert.equal(conn.status, 'FAIL');
  assert.equal(conn.category, 'Authentication Failed');
  assert.equal(report.summary.hasP0Blockers, true);
});

test('[LOCAL SIMULATION] 4. جدول غير موجود (404 / PGRST205) -> FAIL (Table Missing)', async () => {
  const { report } = await runLiveDiagnostics({
    rootDir: process.cwd(),
    env: MOCK_ENV_FULL,
    fetchImpl: async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('generativelanguage')) return mkResp(200, { candidates: [{ content: { parts: [{ text: 'جاهز' }] } }] });
      if (u.endsWith('/rest/v1/')) return mkResp(200, String(opts.headers?.apikey || '').includes('SIM_ANON') ? '{"paths":{}}' : OPENAPI_ALL_RPCS);
      if (u.includes('/rest/v1/saas_plans')) return mkResp(404, '{"code":"PGRST205","message":"Could not find the table saas_plans"}');
      return mkResp(200, '[]');
    },
    writeReports: false,
    runAppSelfCheck: false,
  });
  const tbl = findCheck(report, 'supabase_saas_tables');
  assert.equal(tbl.status, 'FAIL');
  assert.equal(tbl.category, 'Table Missing');
  assert.match(tbl.reason, /saas_plans/);
});

test('[LOCAL SIMULATION] 5. دالة RPC مفقودة (save_complete_system_state_atomic) -> FAIL (Migration Missing)', async () => {
  const openApiMissingSaasRpc = JSON.stringify({
    paths: {
      '/rpc/save_system_state_atomic': {},
      '/rpc/save_tenant_snapshot_atomic': {},
      '/rpc/save_tenant_phase11_12_atomic': {},
    },
  });
  const { report } = await runLiveDiagnostics({
    rootDir: process.cwd(),
    env: MOCK_ENV_FULL,
    fetchImpl: async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('generativelanguage')) return mkResp(200, { candidates: [{ content: { parts: [{ text: 'جاهز' }] } }] });
      if (u.endsWith('/rest/v1/')) return mkResp(200, String(opts.headers?.apikey || '').includes('SIM_ANON') ? '{"paths":{}}' : openApiMissingSaasRpc);
      return mkResp(200, '[]');
    },
    writeReports: false,
    runAppSelfCheck: false,
  });
  const rpc = findCheck(report, 'supabase_rpc_check');
  assert.equal(rpc.status, 'FAIL');
  assert.equal(rpc.category, 'Migration Missing');
  assert.match(rpc.reason, /save_complete_system_state_atomic/);
});

test('[LOCAL SIMULATION] 6. صلاحيات غير كافية (403) -> FAIL (Permission Denied)', async () => {
  const { report } = await runLiveDiagnostics({
    rootDir: process.cwd(),
    env: MOCK_ENV_FULL,
    fetchImpl: async (url) => {
      if (String(url).includes('generativelanguage')) return mkResp(200, { candidates: [{ content: { parts: [{ text: 'جاهز' }] } }] });
      return mkResp(403, '{"code":"42501","message":"permission denied"}');
    },
    writeReports: false,
    runAppSelfCheck: false,
  });
  assert.equal(findCheck(report, 'supabase_connection').status, 'FAIL');
  assert.equal(findCheck(report, 'supabase_connection').category, 'Permission Denied');
});

test('[LOCAL SIMULATION] 7. انتهاء المهلة الزمنية (Timeout) + فشل اتصال Gemini -> FAIL (Connection Failed)', async () => {
  const abortErr = Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
  const { report } = await runLiveDiagnostics({
    rootDir: process.cwd(),
    env: MOCK_ENV_FULL,
    fetchImpl: async () => { throw abortErr; },
    writeReports: false,
    runAppSelfCheck: false,
  });
  assert.equal(findCheck(report, 'supabase_connection').status, 'FAIL');
  assert.equal(findCheck(report, 'supabase_connection').category, 'Connection Failed');
  assert.equal(findCheck(report, 'gemini_live_check').status, 'FAIL');
  assert.match(findCheck(report, 'gemini_live_check').category, /Connection Failed/);
});

test('[LOCAL SIMULATION] 8. أخطاء إعدادات البيئة (تهيئة Supabase جزئية) + تنقيح redactSecrets', async () => {
  const { report } = await runLiveDiagnostics({
    rootDir: process.cwd(),
    env: {
      SUPABASE_URL: 'https://partial-proj.supabase.co',
      // SUPABASE_ANON_KEY و SUPABASE_SERVICE_ROLE_KEY مفقودان
    },
    writeReports: false,
    runAppSelfCheck: false,
  });
  const envChk = findCheck(report, 'local_env_config');
  assert.equal(envChk.status, 'FAIL');
  assert.equal(envChk.severity, 'P0');
  assert.equal(findCheck(report, 'supabase_connection').status, 'NOT TESTED');

  const redacted = redactSecrets(
    'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJhIjoxfQ.abcdef1234 AIzaSyTestKey1234567890123456 user@domain.ly',
    ['my_secret_pwd']
  );
  assert.equal(redacted.includes('eyJhbGci'), false);
  assert.equal(redacted.includes('AIzaSyTestKey'), false);
  assert.equal(redacted.includes('user@domain.ly'), false);
});

test('[LOCAL SIMULATION] 9. [STEP 60.7.3] فحوص RLS: جدول فارغ -> NOT VERIFIABLE، جدول ممتلئ ومكشوف لـ anon -> FAIL (P0)، جدول ممتلئ ومحجوب عن anon -> PASS مع بقاء العزل NOT TESTED', async () => {
  // 9a. جميع الجداول فارغة (service_role=[] و anon=[]) -> MUST NOT PASS
  const emptyRes = await runLiveDiagnostics({
    rootDir: process.cwd(),
    env: MOCK_ENV_FULL,
    fetchImpl: async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('generativelanguage')) return mkResp(200, { candidates: [{ content: { parts: [{ text: 'جاهز' }] } }] });
      if (u.endsWith('/rest/v1/')) return mkResp(200, String(opts.headers?.apikey || '').includes('SIM_ANON') ? '{"paths":{}}' : OPENAPI_ALL_RPCS);
      return mkResp(200, '[]');
    },
    writeReports: false,
    runAppSelfCheck: false,
  });
  assert.equal(findCheck(emptyRes.report, 'supabase_rls_anon').status, 'NOT VERIFIABLE');
  assert.equal(findCheck(emptyRes.report, 'supabase_rls_tenant_isolation').status, 'NOT TESTED');

  // 9b. جداول ممتلئة (service_role يعيد صفاً) وanon يتسرب إليه صف -> FAIL (P0 RLS Exposure)
  const leakedRes = await runLiveDiagnostics({
    rootDir: process.cwd(),
    env: MOCK_ENV_FULL,
    fetchImpl: async (url, opts = {}) => {
      const u = String(url);
      const isAnon = String(opts.headers?.apikey || '').includes('SIM_ANON');
      if (u.includes('generativelanguage')) return mkResp(200, { candidates: [{ content: { parts: [{ text: 'جاهز' }] } }] });
      if (u.endsWith('/rest/v1/')) return mkResp(200, isAnon ? '{"paths":{}}' : OPENAPI_ALL_RPCS);
      if (u.includes('select=id&limit=1') && u.includes('/projects')) return mkResp(200, [{ id: '11111111-1111-4111-8111-111111111111' }]);
      return mkResp(200, '[]');
    },
    writeReports: false,
    runAppSelfCheck: false,
  });
  assert.equal(findCheck(leakedRes.report, 'supabase_rls_anon').status, 'FAIL');
  assert.equal(findCheck(leakedRes.report, 'supabase_rls_anon').severity, 'P0');
  assert.equal(findCheck(leakedRes.report, 'supabase_rls_anon').category, 'RLS Exposure');

  // 9c. جداول ممتلئة (service_role يعيد صفاً لكل جدول حساس) وanon يعيد [] -> supabase_rls_anon=PASS بينما العزل السلوكي=NOT TESTED
  const blockedPopulatedRes = await runLiveDiagnostics({
    rootDir: process.cwd(),
    env: MOCK_ENV_FULL,
    fetchImpl: async (url, opts = {}) => {
      const u = String(url);
      const isAnon = String(opts.headers?.apikey || '').includes('SIM_ANON');
      if (u.includes('generativelanguage')) return mkResp(200, { candidates: [{ content: { parts: [{ text: 'جاهز' }] } }] });
      if (u.endsWith('/rest/v1/')) return mkResp(200, isAnon ? '{"paths":{}}' : OPENAPI_ALL_RPCS);
      if (!isAnon && u.includes('select=id&limit=1')) return mkResp(200, [{ id: '11111111-1111-4111-8111-111111111111' }]);
      return mkResp(200, '[]');
    },
    writeReports: false,
    runAppSelfCheck: false,
  });
  assert.equal(findCheck(blockedPopulatedRes.report, 'supabase_rls_anon').status, 'PASS');
  assert.equal(findCheck(blockedPopulatedRes.report, 'supabase_rls_tenant_isolation').status, 'NOT TESTED');
  assert.equal(findCheck(blockedPopulatedRes.report, 'supabase_rls_cross_tenant_protection').status, 'NOT TESTED');
});

test('[LOCAL SIMULATION] 10. [STEP 60.7.4] التحقق الدقيق من Migrations (001–015): اكتمال + نقص + فجوة + تكرار رغم تساوي العدد + اختلاف اسم + إصدار غير معروف + عدم كشف السجل', async () => {
  // 10a. جميع الترحيلات 001–015 موجودة بأسمائها الصحيحة -> PASS + عرض 001 PASS ... 015 PASS في التقرير
  const all15Rows = EXPECTED_MIGRATIONS.map((m) => ({ version: m.version, name: m.fileName }));
  const okRes = await runLiveDiagnostics({
    rootDir: process.cwd(),
    env: MOCK_ENV_FULL,
    fetchImpl: async (url, opts = {}) => {
      const u = String(url);
      const isAnon = String(opts.headers?.apikey || '').includes('SIM_ANON');
      if (u.includes('generativelanguage')) return mkResp(200, { candidates: [{ content: { parts: [{ text: 'جاهز' }] } }] });
      if (u.endsWith('/rest/v1/')) return mkResp(200, isAnon ? '{"paths":{}}' : OPENAPI_ALL_RPCS);
      if (u.includes('schema_migrations')) return mkResp(200, all15Rows);
      return mkResp(200, '[]');
    },
    writeReports: false,
    runAppSelfCheck: false,
  });
  assert.equal(findCheck(okRes.report, 'supabase_migrations').status, 'PASS');
  assert.match(okRes.markdown, /001 PASS/);
  assert.match(okRes.markdown, /015 PASS/);

  // 10b. غياب آخر Migration -> FAIL
  const lastVer = EXPECTED_MIGRATIONS[EXPECTED_MIGRATIONS.length - 1].version;
  const prevVer = EXPECTED_MIGRATIONS[EXPECTED_MIGRATIONS.length - 2].version;
  const missingLast = verifyMigrationsRegistry({ appliedRows: all15Rows.slice(0, -1) });
  assert.equal(missingLast.status, 'FAIL');
  assert.deepEqual(missingLast.missing, [lastVer]);

  // 10c. تكرار ما قبل الأخير مع غياب الأخير (إجمالي السجلات مطابق للعدد المتوقع!) -> MUST FAIL (يثبت إلغاء الاعتماد على العدّ)
  const dupRows = [...all15Rows.slice(0, -1), all15Rows[all15Rows.length - 2]];
  assert.equal(dupRows.length, EXPECTED_MIGRATIONS.length);
  const dupRes = verifyMigrationsRegistry({ appliedRows: dupRows });
  assert.equal(dupRes.status, 'FAIL');
  assert.deepEqual(dupRes.duplicates, [prevVer]);
  assert.deepEqual(dupRes.missing, [lastVer]);

  // 10d. وجود فجوة في أرقام الترحيلات (011 مفقود بينما 012–015 مطبقة) -> FAIL + gaps=['011']
  const gapRows = all15Rows.filter((r) => r.version !== '011');
  const gapRes = verifyMigrationsRegistry({ appliedRows: gapRows });
  assert.equal(gapRes.status, 'FAIL');
  assert.deepEqual(gapRes.gaps, ['011']);

  // 10e. اختلاف اسم إصدار -> FAIL
  const mismatchRows = all15Rows.map((r) => (r.version === '014' ? { version: '014', name: '014_wrong_migration_name.sql' } : r));
  const mismatchRes = verifyMigrationsRegistry({ appliedRows: mismatchRows });
  assert.equal(mismatchRes.status, 'FAIL');
  assert.equal(mismatchRes.nameMismatches.length, 1);

  // 10f. إصدار مطبق غير معروف للمشروع -> FAIL
  const unknownRes = verifyMigrationsRegistry({ appliedRows: [...all15Rows, { version: '099', name: '099_rogue.sql' }] });
  assert.equal(unknownRes.status, 'FAIL');
  assert.equal(unknownRes.unknownApplied.length, 1);
});

test('[LOCAL SIMULATION] 11. [STEP 81B / CONF-01] توحيد مدى الترحيلات في release-gate.js ديناميكياً عبر resolveMigrationRange وEXPECTED_MIGRATIONS', async () => {
  const { resolveMigrationRange, evaluateReleaseGate } = await import('../scripts/release-gate.js');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');

  // 11a. صفر تكرار للنص الثابت 001–015 في scripts/release-gate.js
  const rgSrc = fs.readFileSync(path.join(process.cwd(), 'scripts', 'release-gate.js'), 'utf8');
  assert.equal(/001[–-]015/.test(rgSrc), false, 'يجب عدم بقاء أي نص ثابت 001–015 في release-gate.js');

  // 11b. المدى الديناميكي يطابق EXPECTED_MIGRATIONS وملفات supabase/migrations الفعلية
  const resolved = resolveMigrationRange({ rootDir: process.cwd() });
  const expectedRange = `${EXPECTED_MIGRATIONS[0].version}–${EXPECTED_MIGRATIONS[EXPECTED_MIGRATIONS.length - 1].version}`;
  assert.equal(resolved.ok, true);
  assert.equal(resolved.errorCode, null);
  assert.equal(resolved.range, expectedRange);
  assert.equal(resolved.actualCount, EXPECTED_MIGRATIONS.length);

  // 11c. كشف MIGRATION_COUNT_MISMATCH عند نقص أو زيادة الملفات عن EXPECTED_MIGRATIONS
  const missingOne = resolveMigrationRange({
    localFiles: EXPECTED_MIGRATIONS.slice(0, -1).map((m) => m.fileName),
  });
  assert.equal(missingOne.ok, false);
  assert.equal(missingOne.errorCode, 'MIGRATION_COUNT_MISMATCH');
  assert.equal(missingOne.missing.length, 1);

  const extraOne = resolveMigrationRange({
    localFiles: [...EXPECTED_MIGRATIONS.map((m) => m.fileName), '099_unexpected.sql'],
  });
  assert.equal(extraOne.ok, false);
  assert.equal(extraOne.errorCode, 'MIGRATION_COUNT_MISMATCH');
  assert.equal(extraOne.extra.length, 1);

  // 11d. عنوانا الفحص المحلي والحي في evaluateReleaseGate يعرضان المدى الموحّد دون تعديل تقارير المستودع
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmb-step81b-'));
  try {
    const tmpMigDir = path.join(tmpDir, 'supabase', 'migrations');
    fs.mkdirSync(tmpMigDir, { recursive: true });
    for (const m of EXPECTED_MIGRATIONS) {
      fs.writeFileSync(path.join(tmpMigDir, m.fileName), '-- stub\n', 'utf8');
    }
    const gateRes = evaluateReleaseGate({ rootDir: tmpDir, skipSubcommands: true });
    const localMigCheck = gateRes.localChecks.find((c) => c.id === 'migrations_present');
    const liveMigCheck = gateRes.liveChecks.find((c) => c.id === 'live_migrations_verification');
    assert.ok(localMigCheck.title.includes(expectedRange));
    assert.ok(liveMigCheck.title.includes(expectedRange));
    assert.equal(liveMigCheck.title.includes('001–015'), false);
    const reportMd = fs.readFileSync(path.join(tmpDir, 'RELEASE_GATE_REPORT.md'), 'utf8');
    assert.ok(reportMd.includes(expectedRange));
    assert.equal(reportMd.includes('001–015'), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('[LOCAL SIMULATION] 12. [STEP 78 / Migration 019] عقد Migration 019 + LEGACY-QTY-MIGRATION-01 + Storage', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { stripSnapshotQuantities, stripVariantQuantities, SupabasePersistenceAdapter } = await import('../server/storage.js');

  // 12a. EXPECTED_MIGRATIONS يمتد حتى 019 وملف 019 موجود
  assert.ok(EXPECTED_MIGRATIONS.some((m) => m.version === '019' && m.fileName === '019_granular_rbac_permissions.sql'));
  const mig019Path = path.join(process.cwd(), 'supabase', 'migrations', '019_granular_rbac_permissions.sql');
  assert.equal(fs.existsSync(mig019Path), true);
  const sql = fs.readFileSync(mig019Path, 'utf8');

  // 12b. عمود permissions_json والقيود المركّبة الـ 7 ودوال RBAC + REVOKE FROM PUBLIC
  assert.match(sql, /ADD COLUMN IF NOT EXISTS permissions_json JSONB/i);
  assert.match(sql, /chk_project_members_permissions_obj/);
  for (const uq of [
    'uq_suppliers_project_id_id',
    'uq_purchase_invoices_project_id_id',
    'uq_purchase_invoices_proj_sup_id',
    'uq_inventory_items_project_id_id',
    'uq_product_variants_project_id_id',
    'uq_customers_project_id_id',
    'uq_products_project_id_id',
  ]) {
    assert.ok(sql.includes(uq), `يجب وجود القيد المركّب ${uq} في Migration 019`);
  }
  for (const fn of [
    'default_permissions_for_role(TEXT)',
    '_has_project_permission_for_user(UUID, TEXT, UUID)',
    'has_project_permission(UUID, TEXT)',
    'update_member_permissions_atomic(UUID, UUID, UUID, JSONB)',
    'save_tenant_snapshot_atomic(UUID, JSONB)',
    'save_tenant_variants_atomic(UUID, JSONB)',
    'apply_inventory_movement_atomic(UUID, UUID, TEXT, NUMERIC, NUMERIC, TEXT, UUID, TEXT, TEXT)',
    'apply_variant_movement_atomic(UUID, UUID, TEXT, NUMERIC, NUMERIC, TEXT, UUID, TEXT, TEXT)',
    'guard_legacy_same_project_refs()',
  ]) {
    assert.ok(sql.includes(`REVOKE ALL ON FUNCTION public.${fn} FROM PUBLIC`), `يجب وجود REVOKE ALL FROM PUBLIC للدالة ${fn}`);
  }

  // 12c. إسقاط جميع السياسات الـ 32 القديمة وصفر سياسات FOR ALL جديدة
  const dropPolicies = sql.match(/^DROP POLICY IF EXISTS\s+\w+\s+ON\s+public\.\w+;/gm) || [];
  assert.equal(dropPolicies.length, 32, 'يجب إسقاط جميع السياسات الـ 32 الواسعة القديمة صراحةً');
  assert.equal(/CREATE POLICY[^\n;]+FOR ALL/i.test(sql), false, 'ممنوع إنشاء أي سياسة FOR ALL في Migration 019');

  // 12d. LEGACY-QTY-MIGRATION-01: دالتا اللقطة كاملتان بلا كتابة qty أو stock_qty + ACL عمودي بلا GUC
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.save_tenant_snapshot_atomic/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.save_tenant_variants_atomic/);
  const invUpsertMatch = sql.match(/INSERT INTO public\.inventory_items[\s\S]*?WHERE public\.inventory_items\.project_id = p_project_id;/);
  assert.ok(invUpsertMatch, 'يجب وجود كتلة upsert الخاصة بـ inventory_items في save_tenant_snapshot_atomic');
  assert.equal(/\bqty\s*=\s*EXCLUDED\.qty/i.test(invUpsertMatch[0]), false, 'ممنوع كتابة qty = EXCLUDED.qty على inventory_items في save_tenant_snapshot_atomic');
  assert.equal(/x->>'qty'/.test(invUpsertMatch[0]), false, 'ممنوع قراءة x->>qty على inventory_items في save_tenant_snapshot_atomic');

  const varUpsertMatch = sql.match(/INSERT INTO public\.product_variants[\s\S]*?WHERE public\.product_variants\.project_id = p_project_id;/);
  assert.ok(varUpsertMatch, 'يجب وجود كتلة upsert الخاصة بـ product_variants في save_tenant_variants_atomic');
  assert.equal(/\bstock_qty\s*=\s*EXCLUDED\.stock_qty/i.test(varUpsertMatch[0]), false, 'ممنوع كتابة stock_qty = EXCLUDED.stock_qty على product_variants في save_tenant_variants_atomic');
  assert.equal(/v_var->>'stock'/.test(varUpsertMatch[0]), false, 'ممنوع قراءة v_var->>stock على product_variants في save_tenant_variants_atomic');
  assert.equal(/request\.jwt\.claim\.role/i.test(sql), false, 'ممنوع الاعتماد على GUC request.jwt.claim.role');
  assert.match(sql, /REVOKE UPDATE ON public\.inventory_items FROM PUBLIC, anon, authenticated, service_role;/);
  assert.match(sql, /REVOKE UPDATE ON public\.product_variants FROM PUBLIC, anon, authenticated, service_role;/);

  // 12e. اختبارات Storage المحلية: stripSnapshotQuantities / stripVariantQuantities / descriptiveOnly
  const rawSnap = {
    storeName: 'متجر تجربة',
    inventory: [{ id: '11111111-1111-4111-8111-111111111111', name: 'قماش', qty: 99, min: 5 }],
    inventoryMovements: [{ id: '22222222-2222-4222-8222-222222222222', qtyDelta: 99 }],
  };
  const stripped = stripSnapshotQuantities(rawSnap);
  assert.equal('qty' in stripped.inventory[0], false);
  assert.equal('inventoryMovements' in stripped, false);
  assert.equal(rawSnap.inventory[0].qty, 99, 'لا يجوز تعديل الكائن الأصلي');

  const strippedVars = stripVariantQuantities([{ id: '33333333-3333-4333-8333-333333333333', sku: 'A-1', stock: 45, stock_qty: 45 }]);
  assert.equal('stock' in strippedVars[0], false);
  assert.equal('stock_qty' in strippedVars[0], false);
  assert.equal(strippedVars[0].sku, 'A-1');

  // 12f. التحقق من updateMemberPermissions في SupabasePersistenceAdapter (رفض JSON غير صالح قبل الاستدعاء)
  const fakeAdapter = new SupabasePersistenceAdapter({ url: 'https://example.supabase.co', serviceRoleKey: 'service-role-key-placeholder-12345' });
  await assert.rejects(
    () => fakeAdapter.updateMemberPermissions('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333', null),
    /INVALID_PERMISSIONS_JSON/
  );
});

test('[LOCAL SIMULATION] 13. [Phase 2.1] توحيد سجل الترحيلات وبصمات SHA-256 في live-diagnostics.js عبر المدى الكامل (001–023)', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { getMigrationRangeLabel, collectLocalMigrations } = await import('../scripts/live-diagnostics.js');

  const diagSrc = fs.readFileSync(path.join(process.cwd(), 'scripts', 'live-diagnostics.js'), 'utf8');
  assert.equal(/001[–-]015/.test(diagSrc), false, 'يجب عدم بقاء أي نص ثابت 001–015 في live-diagnostics.js');

  const expectedRange = getMigrationRangeLabel(EXPECTED_MIGRATIONS);
  assert.equal(expectedRange, `${EXPECTED_MIGRATIONS[0].version}–${EXPECTED_MIGRATIONS[EXPECTED_MIGRATIONS.length - 1].version}`);

  const collected = collectLocalMigrations(process.cwd(), EXPECTED_MIGRATIONS);
  assert.equal(collected.items.length, EXPECTED_MIGRATIONS.length);
  for (const item of collected.items) {
    assert.match(item.sha256, /^[0-9a-f]{64}$/);
    assert.ok(item.bytes > 0);
  }

  const unconfigured = await runLiveDiagnostics({
    rootDir: process.cwd(),
    env: {},
    writeReports: false,
    runAppSelfCheck: false,
  });
  assert.equal(unconfigured.report.migrationRange, expectedRange);
  assert.equal(unconfigured.report.migrations.length, EXPECTED_MIGRATIONS.length);
  assert.ok(unconfigured.report.migrations.every((m) => /^[0-9a-f]{64}$/.test(m.sha256 || '')));
  assert.ok(unconfigured.markdown.includes(expectedRange));
  assert.equal(/001[–-]015/.test(unconfigured.markdown), false);
  assert.ok(findCheck(unconfigured.report, 'supabase_extended_tables_016_023'));
  assert.ok(findCheck(unconfigured.report, 'supabase_extended_rpcs_016_023'));
  assert.ok(findCheck(unconfigured.report, 'supabase_storage_buckets'));
});

test('F13: نوع التخزين من محوّل الخادم الفعلي لا من وجود المفاتيح، وبلا شبكة', async () => {
  const off = async () => { throw new Error('offline'); };
  const mode = async (env) => {
    const { report } = await runLiveDiagnostics({ rootDir: process.cwd(), env, fetchImpl: off, writeReports: false, runAppSelfCheck: false });
    const c = findCheck(report, 'storage_mode_status');
    return [c.status, /Active Mode: (\S+)/.exec(c.evidence)[1]];
  };
  assert.deepEqual(await mode(MOCK_ENV_FULL), ['PASS', 'supabase-postgres']);
  assert.deepEqual(await mode({ ...MOCK_ENV_FULL, STORAGE_MODE: 'local' }), ['WARNING', 'local-disk']); // مفاتيح موجودة والمحوّل محلي
  assert.deepEqual(await mode({}), ['WARNING', 'local-disk']);
  // إعداد يرفضه الخادم نفسه: لا نوع يُعلن
  assert.deepEqual(await mode({ ...MOCK_ENV_FULL, STORAGE_MODE: 'local', NODE_ENV: 'production' }), ['FAIL', 'none']);
  assert.deepEqual(await mode({ SUPABASE_URL: MOCK_ENV_FULL.SUPABASE_URL }), ['FAIL', 'none']);
  assert.deepEqual(await mode({ REQUIRE_SUPABASE: 'true' }), ['FAIL', 'none']);
});
