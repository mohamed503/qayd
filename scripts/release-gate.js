/**
 * بوابة الإطلاق الدقيقة لمنصة «مشروعي من بيتي» V5 (STEP 60.5 — Production Release Gate)
 * الأمر: npm run release:gate
 *
 * المبادئ الإلزامية:
 * 1. الفصل الصريح بين الفحص المحلي (Local Verification) والاختبار الحي على جهاز المالك (User-Executed Live Verification).
 * 2. وجود المفاتيح في .env لا يعني نجاح الاتصال، ووجود الترحيلات محلياً لا يعني تطبيقها على Supabase.
 * 3. التمييز الدقيق بين: PASS | FAIL | NOT TESTED | NOT VERIFIABLE | WARNING.
 * 4. فشل تشغيل اختبار لا يُخفى كـ NOT TESTED دون بيان السبب؛ وأي فشل اختبار حقيقي يُسجّل FAIL.
 * 5. لا يُصدر قرار GO إلا بعد اجتياز جميع متطلبات Local و Live الإلزامية؛ وإلا يُصدر NO-GO أو PENDING LIVE VERIFICATION.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isUsableApiKey } from '../server/ai-provider.js';
import { EXPECTED_MIGRATIONS } from './live-diagnostics.js';

const ROOT = process.cwd();
const PLACEHOLDER_RE = /YOUR_PROJECT_REF|REPLACE_WITH|YOUR_|DUMMY|EXAMPLE|CHANGEME/i;

function loadDotEnvIfPresent(rootDir = ROOT) {
  const envPath = path.join(rootDir, '.env');
  if (!fs.existsSync(envPath)) return false;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = val;
  }
  return true;
}

function isRealEnvValue(val) {
  const s = String(val || '').trim();
  return s.length >= 6 && !PLACEHOLDER_RE.test(s);
}

function runCommand(cmd, args, extraEnv = {}, rootDir = ROOT) {
  const start = Date.now();
  const res = spawnSync(cmd, args, {
    cwd: rootDir,
    env: { ...process.env, ...extraEnv },
    encoding: 'utf8',
    shell: process.platform === 'win32',
    timeout: 180_000,
  });
  const combined = String((res.stdout || '') + '\n' + (res.stderr || '')).trim();
  return {
    status: res.status,
    ok: res.status === 0,
    durationMs: Date.now() - start,
    error: res.error ? res.error.message : null,
    output: combined,
    tail: combined.split(/\r?\n/).slice(-10).join('\n'),
  };
}

function readLiveDiagnosticsReport(rootDir = ROOT) {
  const p = path.join(rootDir, 'LIVE_DIAGNOSTICS_REPORT.json');
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}

export function resolveMigrationRange({ expectedMigrations = EXPECTED_MIGRATIONS, localFiles = null, rootDir = ROOT } = {}) {
  const expectedList = Array.isArray(expectedMigrations) ? expectedMigrations : [];
  const firstVersion = expectedList[0]?.version || '001';
  const lastVersion = expectedList[expectedList.length - 1]?.version || firstVersion;
  const range = `${firstVersion}–${lastVersion}`;
  const migDir = path.join(rootDir, 'supabase', 'migrations');
  const actualFiles = Array.isArray(localFiles)
    ? [...localFiles].filter((f) => String(f).endsWith('.sql')).sort()
    : (fs.existsSync(migDir) ? fs.readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort() : []);
  const expectedFileNames = expectedList.map((m) => m.fileName);
  const actualSet = new Set(actualFiles);
  const expectedSet = new Set(expectedFileNames);
  const missing = expectedFileNames.filter((f) => !actualSet.has(f));
  const extra = actualFiles.filter((f) => !expectedSet.has(f));
  const countMismatch = actualFiles.length !== expectedList.length || missing.length > 0 || extra.length > 0;
  return {
    ok: !countMismatch && expectedList.length > 0,
    errorCode: countMismatch ? 'MIGRATION_COUNT_MISMATCH' : null,
    range,
    firstVersion,
    lastVersion,
    expectedCount: expectedList.length,
    actualCount: actualFiles.length,
    latestFile: actualFiles[actualFiles.length - 1] || 'لا يوجد',
    missing,
    extra,
  };
}

export function computeGateDecision(localChecks, liveChecks) {
  const all = [...localChecks, ...liveChecks];
  if (all.some((c) => c.status === 'FAIL')) {
    return 'NO-GO';
  }
  if (liveChecks.some((c) => c.status === 'NOT TESTED' || c.status === 'NOT VERIFIABLE')) {
    return 'PENDING LIVE VERIFICATION';
  }
  if (all.every((c) => c.status === 'PASS' || c.status === 'WARNING')) {
    return 'GO';
  }
  return 'NO-GO';
}

export function evaluateReleaseGate({ dryRun = false, rootDir = ROOT, skipSubcommands = false } = {}) {
  const envLoaded = loadDotEnvIfPresent(rootDir);
  const localChecks = [];
  const liveChecks = [];

  // =========================================================================
  // القسم الأول: Local Verification (الفحص المحلي فقط)
  // =========================================================================
  const frontPath = path.join(rootDir, 'frontend', 'index.html');
  const distPath = path.join(rootDir, 'dist', 'mashroui-min-beiti-v2.html');
  const frontBuf = fs.existsSync(frontPath) ? fs.readFileSync(frontPath) : null;
  const distBuf = fs.existsSync(distPath) ? fs.readFileSync(distPath) : null;
  const parityOk = Boolean(frontBuf && distBuf && frontBuf.equals(distBuf));
  const sha = frontBuf ? crypto.createHash('sha256').update(frontBuf).digest('hex') : null;
  localChecks.push({
    id: 'standalone_parity',
    title: 'تطابق النسخة المستقلة (frontend/index.html === dist/mashroui-min-beiti-v2.html)',
    status: parityOk ? 'PASS' : 'FAIL',
    detail: parityOk ? `متطابق بايت-لبايت (${frontBuf.length} bytes · SHA-256: ${sha.slice(0, 16)}...)` : 'يوجد اختلاف — شغّل npm run build:standalone',
  });

  const migRange = resolveMigrationRange({ rootDir });
  localChecks.push({
    id: 'migrations_present',
    title: `سلامة ملفات الترحيل SQL المحلية (${migRange.range}) — لا تثبت تطبيقها سحابياً`,
    status: migRange.ok ? 'PASS' : 'FAIL',
    detail: migRange.ok
      ? `عدد الملفات المحلية: ${migRange.actualCount} (آخر ملف: ${migRange.latestFile})`
      : `${migRange.errorCode}: الفعلي ${migRange.actualCount} مقابل المتوقع ${migRange.expectedCount} (مفقود: ${migRange.missing.length} | زائد: ${migRange.extra.length})`,
  });

  const proFiles = [
    ['frontend/landing.html', fs.existsSync(path.join(rootDir, 'frontend', 'landing.html'))],
    ['frontend/storefront.html', fs.existsSync(path.join(rootDir, 'frontend', 'storefront.html'))],
    ['frontend/admin.html', fs.existsSync(path.join(rootDir, 'frontend', 'admin.html'))],
    ['tests/pro_variants.test.js', fs.existsSync(path.join(rootDir, 'tests', 'pro_variants.test.js'))],
    ['tests/pro_appointments.test.js', fs.existsSync(path.join(rootDir, 'tests', 'pro_appointments.test.js'))],
    ['tests/pro_repairs.test.js', fs.existsSync(path.join(rootDir, 'tests', 'pro_repairs.test.js'))],
  ];
  const allProPresent = proFiles.every(([, ok]) => ok);
  localChecks.push({
    id: 'local_pro_platform_artifacts',
    title: 'اكتمال ملفات المنصة الاحترافية (صفحة الهبوط + المتجر العام + الإدارة + اختبارات القطاعات الـ 7)',
    status: allProPresent ? 'PASS' : 'FAIL',
    detail: proFiles.map(([name, ok]) => `${name}: ${ok ? 'موجود' : 'مفقود'}`).join(' | '),
  });

  const hasAtomicTests = fs.existsSync(path.join(rootDir, 'tests', 'atomic_persistence.test.js'));
  const hasRlsLiveTests = fs.existsSync(path.join(rootDir, 'tests', 'live_rls_tenant_isolation.test.js'));
  const hasReqsTxt = fs.existsSync(path.join(rootDir, 'requirements.txt'));
  localChecks.push({
    id: 'local_step60_7_artifacts',
    title: 'توفر اختبارات الذرية واختبار RLS السلوكي وملف requirements.txt الموحّد',
    status: hasAtomicTests && hasRlsLiveTests && hasReqsTxt ? 'PASS' : 'FAIL',
    detail: `atomic_persistence.test.js: ${hasAtomicTests ? 'موجود' : 'مفقود'} | live_rls_tenant_isolation.test.js: ${hasRlsLiveTests ? 'موجود' : 'مفقود'} | requirements.txt: ${hasReqsTxt ? 'موجود' : 'مفقود'}`,
  });

  const supaUrlOk = isRealEnvValue(process.env.SUPABASE_URL);
  const supaAnonOk = isRealEnvValue(process.env.SUPABASE_ANON_KEY);
  const supaSvcOk = isRealEnvValue(process.env.SUPABASE_SERVICE_ROLE_KEY);
  const supaReady = supaUrlOk && supaAnonOk && supaSvcOk;
  const supaPartial = (supaUrlOk || supaAnonOk || supaSvcOk) && !supaReady;
  const geminiReady = isUsableApiKey(process.env.GEMINI_API_KEY);
  const smtpReady = isRealEnvValue(process.env.SMTP_HOST) && isRealEnvValue(process.env.SMTP_USER) && isRealEnvValue(process.env.SMTP_PASS);
  const envExampleOk = fs.existsSync(path.join(rootDir, '.env.example'));

  localChecks.push({
    id: 'local_config_files',
    title: 'سلامة ملفات الإعداد المحلية (.env.example و .env دون اعتبار وجود المفاتيح نجاح اتصال)',
    status: !envExampleOk || supaPartial ? 'FAIL' : supaReady ? 'PASS' : 'WARNING',
    detail: `.env.example: ${envExampleOk ? 'موجود' : 'مفقود'} | .env: ${envLoaded ? 'موجود' : 'غير موجود'} | مفاتيح Supabase: ${supaReady ? 'مهيأة (تحتاج اتصالاً حياً لإثباتها)' : supaPartial ? 'ناقصة/جزئية!' : 'غير مهيأة'} | Gemini: ${geminiReady ? 'مهيأ' : 'غير مهيأ'} | SMTP: ${smtpReady ? 'مهيأ' : 'اختياري/ناقص'}`,
  });

  if (dryRun) {
    return { decision: 'DRY_RUN', localChecks, liveChecks, checks: [...localChecks, ...liveChecks] };
  }

  // اختبارات Node الأساسية والأمان والمحاكاة المحلية
  if (!skipSubcommands) {
    const coreRun = runCommand('npm', ['test'], {}, rootDir);
    localChecks.push({
      id: 'local_node_and_security_tests',
      title: 'اختبارات Node والأمان المحلية (عزل المستأجرين + حدود الباقات الـ 10 + التزامن + محاكاة التشخيص)',
      status: coreRun.ok ? 'PASS' : 'FAIL',
      detail: coreRun.ok ? `نجحت بالكامل خلال ${(coreRun.durationMs / 1000).toFixed(1)}s` : `فشلت (exit=${coreRun.status}): ${coreRun.error || coreRun.tail.slice(0, 200)}`,
    });
  } else {
    localChecks.push({
      id: 'local_node_and_security_tests',
      title: 'اختبارات Node والأمان المحلية',
      status: 'NOT TESTED',
      detail: 'تم تخطي تشغيل الأوامر الفرعية (skipSubcommands=true)',
    });
  }

  // =========================================================================
  // القسم الثاني: User-Executed Live Verification (الاختبارات الحية)
  // =========================================================================
  const diag = readLiveDiagnosticsReport(rootDir);
  const findDiag = (id) => diag?.checks?.find((c) => c.id === id) || null;

  // 1. اتصال Supabase الحقيقي
  const diagConn = findDiag('supabase_connection');
  liveChecks.push({
    id: 'live_supabase_connection',
    title: 'اتصال Supabase الحقيقي (Supabase Connection)',
    status: diagConn ? diagConn.status : 'NOT TESTED',
    detail: diagConn
      ? `${diagConn.category}${diagConn.reason ? `: ${diagConn.reason}` : ''} (${diagConn.evidence || ''})`
      : 'شغّل npm run diagnose:live على جهازك المتصل بـ Supabase',
  });

  // 2. التحقق الدقيق من تطبيق الترحيلات على القاعدة الحية (مولّد ديناميكياً من EXPECTED_MIGRATIONS)
  const diagMig = findDiag('supabase_migrations');
  const diagTbl = findDiag('supabase_saas_tables');
  liveChecks.push({
    id: 'live_migrations_verification',
    title: `التحقق الدقيق من تطبيق الترحيلات (${migRange.range}) بالاسم والإصدار والجداول على Supabase الحي`,
    status: (diagTbl?.status === 'FAIL' || diagMig?.status === 'FAIL')
      ? 'FAIL'
      : diagMig?.status === 'PASS' && diagTbl?.status === 'PASS'
        ? 'PASS'
        : diagMig?.status === 'NOT VERIFIABLE'
          ? 'NOT VERIFIABLE'
          : 'NOT TESTED',
    detail: diagTbl?.status === 'FAIL'
      ? `فشل فحص الجداول/الأعمدة: ${diagTbl.reason}`
      : diagMig
        ? `${diagMig.status}: ${diagMig.reason || diagMig.evidence}`
        : 'لم يُنفذ التشخيص الحي بعد — وجود الملفات محلياً لا يثبت تطبيقها',
  });

  // 3. RPC (save_complete_system_state_atomic) + SaaS Persistence
  const diagRpc = findDiag('supabase_rpc_check');
  liveChecks.push({
    id: 'live_rpc_and_saas_persistence',
    title: 'دالة save_complete_system_state_atomic واستمرارية بيانات SaaS على Supabase الحي',
    status: diagRpc ? diagRpc.status : 'NOT TESTED',
    detail: diagRpc
      ? `${diagRpc.category}${diagRpc.reason ? `: ${diagRpc.reason}` : ''} (${diagRpc.evidence || ''})`
      : 'شغّل npm run diagnose:live للتحقق القرائي و test:supabase-live على قاعدة اختبار مخصصة',
  });

  // 3b. حالة فحوص RLS التشخيصية (من LIVE_DIAGNOSTICS_REPORT.json — لا PASS لجدول فارغ)
  const diagRlsAnon = findDiag('supabase_rls_anon');
  const diagRlsRoles = findDiag('supabase_rls_role_privileges');
  const rlsDiagStatus = (diagRlsAnon?.status === 'FAIL' || diagRlsRoles?.status === 'FAIL')
    ? 'FAIL'
    : diagRlsAnon?.status === 'PASS'
      ? 'PASS'
      : diagRlsAnon?.status === 'NOT VERIFIABLE'
        ? 'NOT VERIFIABLE'
        : 'NOT TESTED';
  liveChecks.push({
    id: 'live_rls_diagnostics',
    title: 'فحوص RLS التشخيصية وحماية الأدوار (Read-Only)',
    status: rlsDiagStatus,
    detail: diagRlsAnon
      ? `anon=${diagRlsAnon.status} (${diagRlsAnon.reason || diagRlsAnon.evidence}) | roles=${diagRlsRoles?.status || 'NOT TESTED'}`
      : 'شغّل npm run diagnose:live للتحقق من RLS (ممنوع إصدار PASS لجداول فارغة)',
  });

  // 4. RLS Behavior & Tenant Isolation (اختبار الكتابة الحي على قاعدة اختبار مخصصة)
  const canRunLiveSupaWrite = !skipSubcommands
    && supaReady
    && process.env.RUN_LIVE_SUPABASE_TESTS === '1'
    && process.env.CONFIRM_TEST_DATABASE === 'YES_ISOLATED_TEST_DB'
    && String(process.env.NODE_ENV || '').toLowerCase() !== 'production';

  if (canRunLiveSupaWrite) {
    const supaRun = runCommand('npm', ['run', 'test:supabase-live'], {}, rootDir);
    liveChecks.push({
      id: 'live_rls_and_tenant_isolation',
      title: 'سلوك RLS وعزل المستأجرين واختبار الكتابة الحي (test:supabase-live)',
      status: supaRun.ok ? 'PASS' : 'FAIL',
      detail: supaRun.ok ? `نجح على قاعدة اختبار Supabase خلال ${(supaRun.durationMs / 1000).toFixed(1)}s` : `فشل (exit=${supaRun.status}): ${supaRun.error || supaRun.tail.slice(0, 220)}`,
    });
  } else {
    liveChecks.push({
      id: 'live_rls_and_tenant_isolation',
      title: 'سلوك RLS وعزل المستأجرين واختبار الكتابة الحي (test:supabase-live)',
      status: 'NOT TESTED',
      detail: 'يتطلب تشغيلاً صريحاً على قاعدة اختبار مخصصة: RUN_LIVE_SUPABASE_TESTS=1 و CONFIRM_TEST_DATABASE=YES_ISOLATED_TEST_DB',
    });
  }

  // 5. اتصال Gemini الحي
  if (!skipSubcommands && geminiReady) {
    const aiRun = runCommand('npm', ['run', 'test:ai-live'], { RUN_LIVE_AI_TESTS: '1' }, rootDir);
    liveChecks.push({
      id: 'live_gemini_connection',
      title: 'اختبار الاتصال الحي بمزود Gemini API (test:ai-live)',
      status: aiRun.ok ? 'PASS' : 'FAIL',
      detail: aiRun.ok ? `نجح الاستدعاء الحي خلال ${(aiRun.durationMs / 1000).toFixed(1)}s` : `فشل (exit=${aiRun.status}): ${aiRun.error || aiRun.tail.slice(0, 220)}`,
    });
  } else {
    const diagGem = findDiag('gemini_live_check');
    liveChecks.push({
      id: 'live_gemini_connection',
      title: 'اختبار الاتصال الحي بمزود Gemini API',
      status: diagGem ? diagGem.status : 'NOT TESTED',
      detail: diagGem
        ? `${diagGem.category}${diagGem.reason ? `: ${diagGem.reason}` : ''}`
        : 'بانتظار ضبط GEMINI_API_KEY حقيقي في .env وتشغيل npm run diagnose:live / test:ai-live',
    });
  }

  // 6. اختبار المتصفح الحقيقي الموحّد (Selenium E2E) — يميّز بين FAIL و NOT TESTED
  if (!skipSubcommands) {
    const e2eRun = runCommand('npm', ['run', 'test:e2e'], {}, rootDir);
    const isEnvNotAvailable = e2eRun.status === 2
      || /E2E_DEPENDENCY_MISSING|E2E_BROWSER_ENV_BLOCKED/i.test(e2eRun.output);
    liveChecks.push({
      id: 'live_browser_e2e',
      title: 'اختبار المتصفح الحقيقي الموحّد (Selenium E2E — 11 سيناريو)',
      status: e2eRun.ok ? 'PASS' : isEnvNotAvailable ? 'NOT TESTED' : 'FAIL',
      detail: e2eRun.ok
        ? `نجحت جميع السيناريوهات الـ 11 خلال ${(e2eRun.durationMs / 1000).toFixed(1)}s`
        : isEnvNotAvailable
          ? `لم يتم التنفيذ بسبب بيئة التشغيل (exit=${e2eRun.status}): ${e2eRun.tail.slice(0, 200)}`
          : `فشل الاختبار بعد البدء (exit=${e2eRun.status}): ${e2eRun.error || e2eRun.tail.slice(0, 220)}`,
    });
  } else {
    liveChecks.push({
      id: 'live_browser_e2e',
      title: 'اختبار المتصفح الحقيقي الموحّد (Selenium E2E — 11 سيناريو)',
      status: 'NOT TESTED',
      detail: 'تم تخطي التشغيل الفرعي',
    });
  }

  const decision = computeGateDecision(localChecks, liveChecks);
  const allChecks = [...localChecks, ...liveChecks];

  const decisionNote = decision === 'GO'
    ? 'جميع الفحوص المحلية والحية الإلزامية ناجحة.'
    : decision === 'PENDING LIVE VERIFICATION'
      ? 'الفحوص المحلية سليمة، لكن الإطلاق معلّق حتى تنفيذ الاختبارات الحية على جهاز مالك المشروع.'
      : 'يوجد فشل مؤكد (FAIL) يمنع الإطلاق التجاري قبل الإصلاح وإعادة التحقق.';

  const reportLines = [
    '# RELEASE_GATE_REPORT.md — تقرير بوابة الإطلاق (مشروعي من بيتي V5)',
    '',
    `- **التاريخ:** ${new Date().toISOString()}`,
    `- **القرار النهائي:** **${decision}** — ${decisionNote}`,
    '',
    '## 1. Local Verification (التحقق المحلي)',
    '',
    '| البند | الحالة | التفاصيل |',
    '| :--- | :---: | :--- |',
    ...localChecks.map((c) => `| ${c.title} | **${c.status}** | ${String(c.detail).replace(/\|/g, '/').replace(/\n/g, ' ')} |`),
    '',
    '## 2. User-Executed Live Verification (التحقق الحي على جهاز المالك)',
    '',
    '| البند | الحالة | التفاصيل |',
    '| :--- | :---: | :--- |',
    ...liveChecks.map((c) => `| ${c.title} | **${c.status}** | ${String(c.detail).replace(/\|/g, '/').replace(/\n/g, ' ')} |`),
    '',
  ];
  fs.writeFileSync(path.join(rootDir, 'RELEASE_GATE_REPORT.md'), reportLines.join('\n'), 'utf8');
  return { decision, localChecks, liveChecks, checks: allChecks };
}

const isMain = Boolean(process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url));
if (isMain) {
  const res = evaluateReleaseGate();
  console.log('\n==============================================================');
  console.log(`  MASHROUI MIN BEITI V5 — RELEASE GATE: ${res.decision}`);
  console.log('==============================================================');
  console.log('\n--- Local Verification ---');
  for (const c of res.localChecks) {
    console.log(`[${c.status}] ${c.title} -> ${c.detail}`);
  }
  console.log('\n--- User-Executed Live Verification ---');
  for (const c of res.liveChecks) {
    console.log(`[${c.status}] ${c.title} -> ${c.detail}`);
  }
  console.log('\nتم حفظ التقرير الكامل في: RELEASE_GATE_REPORT.md\n');
  process.exit(res.decision === 'GO' ? 0 : 1);
}
