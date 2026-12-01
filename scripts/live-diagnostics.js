/**
 * أداة التشخيص الحي الآمنة (Read-Only) — منصة «مشروعي من بيتي V5» (STEP 60.4)
 * الأمر: npm run diagnose:live
 *
 * الضمانات الأمنية:
 * - وضع القراءة فقط (Read-Only): لا تحذف، لا تعدّل، لا تنشئ بيانات، لا تشغّل أي Migration، ولا تغيّر RLS.
 * - لا تطبع أو تحفظ أي مفاتيح API أو Service Role Key أو كلمات مرور أو JWT أو Authorization Headers أو .env أو بيانات عملاء.
 * - تُصدر تقريرين منقّحين بالكامل: LIVE_DIAGNOSTICS_REPORT.md و LIVE_DIAGNOSTICS_REPORT.json.
 * - تستخدم حصراً الحالات: PASS | FAIL | WARNING | NOT TESTED | NOT VERIFIABLE | SKIPPED.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isUsableApiKey } from '../server/ai-provider.js';
import { createAppServer } from '../server/index.js';
import { createPersistenceAdapter, DiskPersistenceAdapter } from '../server/storage.js';

export const ALLOWED_STATUSES = ['PASS', 'FAIL', 'WARNING', 'NOT TESTED', 'NOT VERIFIABLE', 'SKIPPED'];

export const EXPECTED_MIGRATIONS = [
  { version: '001', fileName: '001_initial_schema.sql', slug: 'initial_schema' },
  { version: '002', fileName: '002_rls_and_functions.sql', slug: 'rls_and_functions' },
  { version: '003', fileName: '003_indexes_and_atomic_rpc.sql', slug: 'indexes_and_atomic_rpc' },
  { version: '004', fileName: '004_transactional_snapshot_rpc.sql', slug: 'transactional_snapshot_rpc' },
  { version: '005', fileName: '005_complete_schema_and_atomic_sync.sql', slug: 'complete_schema_and_atomic_sync' },
  { version: '006', fileName: '006_security_hardening_rpc_rls_atomic_reset.sql', slug: 'security_hardening_rpc_rls_atomic_reset' },
  { version: '007', fileName: '007_tenant_isolation_upsert_hardening.sql', slug: 'tenant_isolation_upsert_hardening' },
  { version: '008', fileName: '008_speed_tier_s_indexes.sql', slug: 'speed_tier_s_indexes' },
  { version: '009', fileName: '009_phase7_query_indexes.sql', slug: 'phase7_query_indexes' },
  { version: '010', fileName: '010_audit_hardening_and_perf.sql', slug: 'audit_hardening_and_perf' },
  { version: '011', fileName: '011_phase10_12_persistence_and_rls.sql', slug: 'phase10_12_persistence_and_rls' },
  { version: '012', fileName: '012_saas_plans_metering_and_manual_payments.sql', slug: 'saas_plans_metering_and_manual_payments' },
  { version: '013', fileName: '013_step58a_saas_persistence_and_scoped_idempotency.sql', slug: 'step58a_saas_persistence_and_scoped_idempotency' },
  { version: '014', fileName: '014_step60_fix_saas_rpc_and_diagnostics.sql', slug: 'step60_fix_saas_rpc_and_diagnostics' },
  { version: '015', fileName: '015_step60_7_atomic_complete_system_state.sql', slug: 'step60_7_atomic_complete_system_state' },
  { version: '016', fileName: '016_pro_variants_and_categories_engine.sql', slug: 'pro_variants_and_categories_engine' },
  { version: '017', fileName: '017_pro_appointments_engine.sql', slug: 'pro_appointments_engine' },
  { version: '018', fileName: '018_pro_repairs_warranty_engine.sql', slug: 'pro_repairs_warranty_engine' },
  { version: '019', fileName: '019_granular_rbac_permissions.sql', slug: 'granular_rbac_permissions' },
  { version: '020', fileName: '020_coa_journal_batches_and_statements.sql', slug: 'coa_journal_batches_and_statements' },
  { version: '021', fileName: '021_multi_branch_warehouse_and_transfers.sql', slug: 'multi_branch_warehouse_and_transfers' },
  { version: '022', fileName: '022_stock_audit_sessions.sql', slug: 'stock_audit_sessions' },
  { version: '023', fileName: '023_pos_shifts_and_held_carts.sql', slug: 'pos_shifts_and_held_carts' },
];

export function getMigrationRangeLabel(expectedMigrations = EXPECTED_MIGRATIONS) {
  const list = Array.isArray(expectedMigrations) ? expectedMigrations : [];
  if (list.length === 0) return '000–000';
  return `${list[0].version}–${list[list.length - 1].version}`;
}

export function collectLocalMigrations(rootDir = process.cwd(), expectedMigrations = EXPECTED_MIGRATIONS) {
  const migDir = path.join(rootDir, 'supabase', 'migrations');
  const files = fs.existsSync(migDir)
    ? fs.readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort()
    : [];
  const expectedByFile = new Map((expectedMigrations || []).map((m) => [m.fileName, m]));
  const items = files.map((fileName) => {
    const fullPath = path.join(migDir, fileName);
    const buf = fs.readFileSync(fullPath);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    const exp = expectedByFile.get(fileName);
    return {
      version: exp?.version || normalizeMigrationVersion(fileName, fileName),
      fileName,
      slug: exp?.slug || normalizeMigrationName(fileName),
      bytes: buf.length,
      sha256,
    };
  });
  return { files, items };
}

function normalizeMigrationVersion(rawVersion, rawName = '') {
  const v = String(rawVersion || '').trim();
  const m = v.match(/^(\d{1,4})/);
  if (m) return m[1].padStart(3, '0');
  const nm = String(rawName || '').trim().match(/^(\d{1,4})_/);
  if (nm) return nm[1].padStart(3, '0');
  return v;
}

function normalizeMigrationName(name) {
  return String(name || '')
    .trim()
    .replace(/\.sql$/i, '')
    .replace(/^\d{1,4}_/, '')
    .toLowerCase();
}

export function verifyMigrationsRegistry({ expectedMigrations = EXPECTED_MIGRATIONS, appliedRows = [], localFiles = [] } = {}) {
  const expectedByVersion = new Map(expectedMigrations.map((m) => [m.version, m]));
  const seenCounts = new Map();
  const appliedByVersion = new Map();
  const unknownApplied = [];

  for (const row of appliedRows || []) {
    const rawVersion = typeof row === 'string' ? row : row?.version;
    const rawName = typeof row === 'string' ? '' : (row?.name || '');
    const ver = normalizeMigrationVersion(rawVersion, rawName);
    if (!ver) continue;
    seenCounts.set(ver, (seenCounts.get(ver) || 0) + 1);
    if (!appliedByVersion.has(ver)) appliedByVersion.set(ver, []);
    appliedByVersion.get(ver).push({ version: String(rawVersion || ver), name: String(rawName || '') });
    if (!expectedByVersion.has(ver)) {
      unknownApplied.push(rawName ? `${ver} (${rawName})` : ver);
    }
  }

  const missing = [];
  const duplicates = [];
  const nameMismatches = [];
  const perMigration = [];

  for (const exp of expectedMigrations) {
    const count = seenCounts.get(exp.version) || 0;
    const entries = appliedByVersion.get(exp.version) || [];
    if (count === 0) {
      missing.push(exp.version);
      perMigration.push({ version: exp.version, fileName: exp.fileName, status: 'MISSING', detail: 'غير مطبق في السجل' });
    } else if (count > 1) {
      duplicates.push(exp.version);
      perMigration.push({ version: exp.version, fileName: exp.fileName, status: 'DUPLICATE', detail: `مكرر (${count} مرات)` });
    } else {
      const appliedName = entries[0]?.name || '';
      if (appliedName && normalizeMigrationName(appliedName) !== normalizeMigrationName(exp.slug)) {
        nameMismatches.push(`${exp.version}: متوقع ${exp.slug} والمطبق ${appliedName}`);
        perMigration.push({ version: exp.version, fileName: exp.fileName, status: 'NAME_MISMATCH', detail: `اسم مختلف: ${appliedName}` });
      } else {
        perMigration.push({ version: exp.version, fileName: exp.fileName, status: 'PASS', detail: appliedName || exp.fileName });
      }
    }
  }

  // كشف الفجوات: إصدار مفقود يقع قبل أعلى إصدار مطبق من القائمة المتوقعة
  const appliedExpectedNums = expectedMigrations
    .filter((m) => (seenCounts.get(m.version) || 0) > 0)
    .map((m) => Number(m.version));
  const maxAppliedNum = appliedExpectedNums.length > 0 ? Math.max(...appliedExpectedNums) : 0;
  const gaps = expectedMigrations
    .filter((m) => Number(m.version) < maxAppliedNum && (seenCounts.get(m.version) || 0) === 0)
    .map((m) => m.version);

  // كشف الإصدارات المحلية غير المطبقة
  const unappliedLocal = [];
  for (const f of localFiles || []) {
    const ver = normalizeMigrationVersion(f, f);
    if (ver && (seenCounts.get(ver) || 0) === 0) {
      unappliedLocal.push(ver);
    }
  }

  const ok = missing.length === 0
    && duplicates.length === 0
    && gaps.length === 0
    && nameMismatches.length === 0
    && unappliedLocal.length === 0
    && unknownApplied.length === 0;

  return {
    ok,
    status: ok ? 'PASS' : 'FAIL',
    expectedCount: expectedMigrations.length,
    appliedCount: (appliedRows || []).length,
    missing,
    duplicates,
    gaps,
    nameMismatches,
    unappliedLocal,
    unknownApplied,
    perMigration,
  };
}

const PLACEHOLDER_RE = /YOUR_PROJECT_REF|REPLACE_WITH|YOUR_|DUMMY|EXAMPLE|CHANGEME|TEST_KEY|FAKE_KEY/i;

const REQUIRED_SAAS_TABLES = [
  {
    table: 'saas_plans',
    migration: '012',
    columns: 'id,name,pricing_status,configured_price_lyd,default_days,trial_days,limits_json,active,updated_at',
  },
  {
    table: 'manual_payment_requests',
    migration: '012',
    columns: 'id,project_id,plan_id,days,amount_lyd,payment_method,reference_no,note,status,idempotency_key,admin_note,verified_at,created_at',
  },
  {
    table: 'tenant_usage_metrics',
    migration: '012',
    columns: 'id,project_id,month_key,storage_bytes,operations_count,ai_tokens,ai_cost_usd,support_minutes,estimated_cost_lyd,updated_at',
  },
  {
    table: 'subscriptions',
    migration: '001+012',
    columns: 'id,project_id,plan,status,activation_code,starts_at,expires_at,price_lyd,payment_method,cancel_at_period_end,auto_renew,cancelled_at,created_at',
  },
  {
    table: 'subscription_payments',
    migration: '001+012',
    columns: 'id,subscription_id,project_id,amount_lyd,payment_method,idempotency_key,paid_at',
  },
  {
    table: 'audit_logs',
    migration: '001',
    columns: 'id,project_id,actor_role,action,entity_id,details,created_at',
  },
  {
    table: 'activation_vouchers',
    migration: '011',
    columns: 'id,code,plan,days,price_lyd,note,status,used_by_project_id,used_at,revoked_at,created_at',
  },
  {
    table: 'platform_announcements',
    migration: '011',
    columns: 'id,title,body,tone,active,created_at',
  },
];

const CORE_TABLES = [
  'projects', 'project_settings', 'products', 'orders', 'invoices',
  'user_profiles', 'project_members', 'platform_admins',
];

const REQUIRED_RPCS = [
  'save_complete_system_state_atomic',
  'save_tenant_snapshot_atomic',
  'save_tenant_phase11_12_atomic',
];

const EXTENDED_TABLES_016_023 = [
  'product_categories', 'product_attributes', 'product_variants', 'variant_stock_movements',
  'appointment_settings', 'appointments',
  'repair_tickets', 'repair_ticket_parts',
  'chart_of_accounts', 'journal_batches', 'supplier_returns', 'supplier_advances',
  'branches', 'warehouses', 'warehouse_stock_balances', 'stock_transfers', 'stock_transfer_items',
  'inventory_audit_sessions', 'inventory_audit_lines',
  'pos_shifts', 'pos_shift_cash_events', 'pos_held_carts',
];

const EXTENDED_RPCS_016_023 = [
  'save_tenant_variants_atomic',
  'save_tenant_appointments_atomic',
  'save_tenant_repairs_atomic',
  'update_member_permissions_atomic',
  'apply_inventory_movement_atomic',
  'apply_variant_movement_atomic',
  'seed_default_coa_for_project',
  'post_journal_batch_atomic',
  'reverse_journal_batch_atomic',
  'start_inventory_audit_counting_atomic',
  'submit_inventory_audit_review_atomic',
  'approve_stock_audit_quantities_atomic',
];

const SENSITIVE_ENV_KEYS = [
  'SUPABASE_ANON_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
  'GEMINI_API_KEY',
  'OPENAI_API_KEY',
  'SMTP_PASS',
  'SMTP_USER',
  'INITIAL_ADMIN_PASSWORD',
  'INITIAL_ADMIN_EMAIL',
  'PAYMENT_GATEWAY_API_KEY',
  'PAYMENT_GATEWAY_WEBHOOK_SECRET',
];

export function isConfiguredValue(val) {
  const s = String(val || '').trim();
  return s.length >= 6 && !PLACEHOLDER_RE.test(s);
}

export function isValidHttpsOrLocalUrl(val) {
  try {
    const u = new URL(String(val || '').trim());
    return u.protocol === 'https:' || (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost'));
  } catch {
    return false;
  }
}

export function maskUrlHost(val) {
  try {
    const u = new URL(String(val || '').trim());
    const parts = u.hostname.split('.');
    if (parts.length >= 3) {
      return `${u.protocol}//***redacted***.${parts.slice(1).join('.')}`;
    }
    return `${u.protocol}//${u.hostname}`;
  } catch {
    return '[INVALID_URL]';
  }
}

export function redactSecrets(input, secretValues = []) {
  let out = String(input ?? '');
  for (const s of secretValues) {
    const clean = String(s || '').trim();
    if (clean.length >= 4) {
      out = out.split(clean).join('[REDACTED_SECRET]');
    }
  }
  // JWTs
  out = out.replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g, '[REDACTED_JWT]');
  // Bearer / Authorization tokens
  out = out.replace(/(Bearer\s+|Authorization[:=]\s*)[A-Za-z0-9._\-+/=]{8,}/gi, '$1[REDACTED_TOKEN]');
  // Google / OpenAI / Supabase keys
  out = out.replace(/AIza[0-9A-Za-z\-_]{16,}/g, '[REDACTED_GEMINI_KEY]');
  out = out.replace(/sk-[0-9A-Za-z\-_]{12,}/g, '[REDACTED_API_KEY]');
  out = out.replace(/sbp_[0-9A-Za-z\-_]{12,}/g, '[REDACTED_SUPABASE_TOKEN]');
  out = out.replace(/sb_(publishable|secret)_[0-9A-Za-z\-_]{12,}/g, '[REDACTED_SUPABASE_KEY]');
  // Emails (prevent leaking real personal emails in reports)
  out = out.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[REDACTED_EMAIL]');
  return out;
}

export function sanitizeDeep(value, secretValues = []) {
  if (typeof value === 'string') return redactSecrets(value, secretValues);
  if (Array.isArray(value)) return value.map((item) => sanitizeDeep(item, secretValues));
  if (value && typeof value === 'object') {
    const clean = {};
    for (const [k, v] of Object.entries(value)) {
      clean[k] = sanitizeDeep(v, secretValues);
    }
    return clean;
  }
  return value;
}

function loadDotEnvFromDisk(rootDir, baseEnv) {
  const env = { ...baseEnv };
  const envPath = path.join(rootDir, '.env');
  const exists = fs.existsSync(envPath);
  if (!exists) return { env, dotEnvExists: false };
  try {
    const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      if (!key || Object.prototype.hasOwnProperty.call(env, key)) continue;
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      env[key] = val;
    }
  } catch {
    // ignore read error; reported in checks
  }
  return { env, dotEnvExists: true };
}

async function fetchWithTimeout(fetchImpl, url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const start = Date.now();
  try {
    const res = await fetchImpl(url, { ...options, signal: controller.signal });
    const text = await res.text().catch(() => '');
    return { ok: res.ok, status: res.status, text, headers: res.headers, durationMs: Date.now() - start, networkError: null };
  } catch (err) {
    const isTimeout = err?.name === 'AbortError' || /timeout|abort/i.test(String(err?.message || ''));
    return {
      ok: false,
      status: 0,
      text: '',
      headers: null,
      durationMs: Date.now() - start,
      networkError: isTimeout ? 'TIMEOUT' : (err?.code || err?.message || 'NETWORK_ERROR'),
    };
  } finally {
    clearTimeout(timer);
  }
}

export function classifyRestResponse(resp, resourceType = 'table') {
  if (resp.networkError) {
    return { category: 'Connection Failed', status: 'FAIL', detail: `فشل الاتصال (${resp.networkError})` };
  }
  if (resp.ok) {
    return { category: 'PASS', status: 'PASS', detail: `استجابة ناجحة (HTTP ${resp.status})` };
  }
  if (resp.status === 401) {
    return { category: 'Authentication Failed', status: 'FAIL', detail: 'رفض المصادقة (HTTP 401) — تحقق من صحة المفتاح' };
  }
  if (resp.status === 403 || /\b42501\b|permission denied|row-level security/i.test(resp.text)) {
    return { category: 'Permission Denied', status: 'FAIL', detail: `صلاحية غير كافية (HTTP ${resp.status})` };
  }
  if (/\b42703\b|column .* does not exist/i.test(resp.text)) {
    return { category: 'Migration Missing', status: 'FAIL', detail: `عمود مفقود (HTTP ${resp.status}) — الترحيل لم يُطبّق بالكامل` };
  }
  if (resourceType === 'rpc' && (resp.status === 404 || /PGRST202|42883|Could not find the function/i.test(resp.text))) {
    return { category: 'Migration Missing', status: 'FAIL', detail: `دالة RPC غير موجودة (HTTP ${resp.status})` };
  }
  if (resp.status === 404 || /PGRST205|42P01|Could not find the table|relation .* does not exist/i.test(resp.text)) {
    return { category: 'Table Missing', status: 'FAIL', detail: `الجدول غير موجود (HTTP ${resp.status})` };
  }
  if (resp.status >= 500) {
    return { category: 'Query Failed', status: 'FAIL', detail: `خطأ خادم Supabase (HTTP ${resp.status})` };
  }
  return { category: 'Query Failed', status: 'FAIL', detail: `فشل الاستعلام (HTTP ${resp.status})` };
}

function getNpmVersion() {
  try {
    const r = spawnSync('npm', ['-v'], { encoding: 'utf8', shell: process.platform === 'win32', timeout: 5000 });
    return r.status === 0 ? String(r.stdout || '').trim() : 'unknown';
  } catch {
    return 'unknown';
  }
}

export async function runLiveDiagnostics({
  rootDir = process.cwd(),
  env: injectedEnv = null,
  fetchImpl = globalThis.fetch,
  timeoutMs = 8000,
  writeReports = true,
  runAppSelfCheck = true,
} = {}) {
  const startedAt = new Date();
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const { env, dotEnvExists } = injectedEnv
    ? { env: { ...injectedEnv }, dotEnvExists: false }
    : loadDotEnvFromDisk(rootDir, process.env);

  const secretsToRedact = SENSITIVE_ENV_KEYS
    .map((k) => String(env[k] || '').trim())
    .filter((v) => v.length >= 4);

  let appVersion = '5.0.0';
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
    if (pkg?.version) appVersion = pkg.version;
  } catch {}

  const checks = [];
  const manualActions = [];
  const addCheck = ({
    id,
    section,
    title,
    status,
    severity = null,
    category = null,
    reason = '',
    evidence = '',
    durationMs = 0,
    manualAction = null,
  }) => {
    if (!ALLOWED_STATUSES.includes(status)) {
      throw new Error(`Invalid diagnostic status: ${status}`);
    }
    checks.push({
      id,
      section,
      title,
      status,
      severity: status === 'FAIL' ? (severity || 'P1') : status === 'WARNING' ? (severity || 'P2') : null,
      category: category || status,
      reason,
      evidence,
      durationMs: Math.max(0, Math.round(durationMs)),
    });
    if (manualAction) manualActions.push({ checkId: id, title, action: manualAction });
  };

  // =========================================================================
  // 1. فحص الإعدادات المحلية (دون طباعة أي قيمة سرية)
  // =========================================================================
  const tEnv = Date.now();
  const hasSupaUrl = isConfiguredValue(env.SUPABASE_URL) && isValidHttpsOrLocalUrl(env.SUPABASE_URL);
  const hasSupaAnon = isConfiguredValue(env.SUPABASE_ANON_KEY);
  const hasSupaSvc = isConfiguredValue(env.SUPABASE_SERVICE_ROLE_KEY);
  const hasGemini = isUsableApiKey(env.GEMINI_API_KEY);
  const hasSmtp = isConfiguredValue(env.SMTP_HOST) && isConfiguredValue(env.SMTP_USER) && isConfiguredValue(env.SMTP_PASS);
  const supaPartial = (hasSupaUrl || hasSupaAnon || hasSupaSvc) && !(hasSupaUrl && hasSupaAnon && hasSupaSvc);

  const migRange = getMigrationRangeLabel(EXPECTED_MIGRATIONS);
  const { files: localMigFiles, items: localMigChecksums } = collectLocalMigrations(rootDir, EXPECTED_MIGRATIONS);
  const localMigByVersion = new Map(localMigChecksums.map((m) => [m.version, m]));
  const localMigCheck = verifyMigrationsRegistry({
    expectedMigrations: EXPECTED_MIGRATIONS,
    appliedRows: localMigFiles.map((f) => ({ version: f.slice(0, 3), name: f })),
    localFiles: localMigFiles,
  });
  const hasAllLocalMigs = localMigCheck.ok;
  let migrationReport = EXPECTED_MIGRATIONS.map((m) => {
    const localMeta = localMigByVersion.get(m.version);
    return {
      version: m.version,
      fileName: m.fileName,
      bytes: localMeta?.bytes ?? null,
      sha256: localMeta?.sha256 ?? null,
      status: 'NOT TESTED',
      detail: 'لم يُنفّذ فحص سجل Supabase بعد',
    };
  });

  const envEvidence = [
    `SUPABASE_URL: ${hasSupaUrl ? `مهيأ (${maskUrlHost(env.SUPABASE_URL)})` : 'غير مهيأ/غير صالح'}`,
    `SUPABASE_ANON_KEY: ${hasSupaAnon ? 'مهيأ [مخفي]' : 'غير مهيأ'}`,
    `SUPABASE_SERVICE_ROLE_KEY: ${hasSupaSvc ? 'مهيأ [مخفي]' : 'غير مهيأ'}`,
    `GEMINI_API_KEY: ${hasGemini ? 'مهيأ [مخفي]' : 'غير مهيأ'}`,
    `SMTP: ${hasSmtp ? 'مهيأ [مخفي]' : 'غير مهيأ (اختياري للاستعادة)'}`,
    `NODE_ENV: ${env.NODE_ENV || 'development'} | STORAGE_MODE: ${env.STORAGE_MODE || 'auto'}`,
  ].join(' | ');

  if (supaPartial) {
    addCheck({
      id: 'local_env_config',
      section: '1. الإعدادات المحلية',
      title: 'اكتمال متغيرات البيئة المحلية (دون كشف القيم)',
      status: 'FAIL',
      severity: 'P0',
      category: 'Config Incomplete',
      reason: 'تهيئة Supabase جزئية (بعض المفاتيح موجودة وبعضها ناقص أو غير صالح)',
      evidence: envEvidence,
      durationMs: Date.now() - tEnv,
      manualAction: 'أكمل ضبط SUPABASE_URL وSUPABASE_ANON_KEY وSUPABASE_SERVICE_ROLE_KEY في ملف .env المحلي (دون مشاركة الملف).',
    });
  } else if (hasSupaUrl && hasSupaAnon && hasSupaSvc) {
    addCheck({
      id: 'local_env_config',
      section: '1. الإعدادات المحلية',
      title: 'اكتمال متغيرات البيئة المحلية (دون كشف القيم)',
      status: hasSmtp ? 'PASS' : 'WARNING',
      severity: hasSmtp ? null : 'P2',
      category: hasSmtp ? 'PASS' : 'SMTP Optional Missing',
      reason: hasSmtp ? '' : 'إعدادات SMTP غير مهيأة (تُستخدم لاستعادة كلمة المرور عبر البريد)',
      evidence: envEvidence,
      durationMs: Date.now() - tEnv,
    });
  } else {
    addCheck({
      id: 'local_env_config',
      section: '1. الإعدادات المحلية',
      title: 'اكتمال متغيرات البيئة المحلية (دون كشف القيم)',
      status: 'WARNING',
      severity: 'P1',
      category: 'Supabase Unconfigured',
      reason: 'متغيرات Supabase غير مهيأة محلياً — لن تُنفّذ الفحوص الحية على Supabase',
      evidence: envEvidence,
      durationMs: Date.now() - tEnv,
      manualAction: 'أنشئ ملف .env من .env.example وضع مفاتيح مشروع Supabase ثم أعد تشغيل npm run diagnose:live.',
    });
  }

  addCheck({
    id: 'local_migrations_files',
    section: '1. الإعدادات المحلية',
    title: `سلامة ملفات الترحيل المحلية (${migRange}) — لا تثبت التطبيق على السحابة`,
    status: hasAllLocalMigs ? 'PASS' : 'FAIL',
    severity: 'P1',
    reason: hasAllLocalMigs ? '' : [
      localMigCheck.missing.length ? `ناقصة: ${localMigCheck.missing.join('، ')}` : '',
      localMigCheck.duplicates.length ? `مكررة: ${localMigCheck.duplicates.join('، ')}` : '',
      localMigCheck.unknownApplied.length ? `غير معروفة: ${localMigCheck.unknownApplied.join('، ')}` : '',
    ].filter(Boolean).join(' | '),
    evidence: `عدد الملفات المحلية: ${localMigFiles.length}/${EXPECTED_MIGRATIONS.length} | آخر ملف: ${localMigFiles[localMigFiles.length - 1] || 'لا يوجد'}`,
    durationMs: 1,
  });

  // =========================================================================
  // 2–6. فحوص Supabase الحية الآمنة (Read-Only)
  // =========================================================================
  const supaReady = hasSupaUrl && hasSupaAnon && hasSupaSvc;
  const supaBase = supaReady ? String(env.SUPABASE_URL).trim().replace(/\/$/, '') : '';
  const svcHeaders = supaReady
    ? { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, Accept: 'application/json' }
    : {};
  const anonHeaders = supaReady
    ? { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${env.SUPABASE_ANON_KEY}`, Accept: 'application/json' }
    : {};

  let openApiDoc = null;
  let anonOpenApiDoc = null;

  if (!supaReady) {
    for (const [id, sec, title] of [
      ['supabase_connection', '2. اتصال Supabase', 'الوصول إلى Supabase REST API والتحقق من بيانات الاعتماد'],
      ['supabase_migrations', `3. الترحيلات (${migRange})`, `التحقق الدقيق من تطبيق كل ترحيل بالاسم والإصدار (${migRange}) في Supabase`],
      ['supabase_saas_tables', '4. الجداول والبنية', 'التحقق من جداول وأعمدة SaaS الثمانية والجداول الأساسية (Read-Only)'],
      ['supabase_extended_tables_016_023', '4. الجداول والبنية', 'التحقق من جداول المراحل الاحترافية (016–023) بالاسم (Read-Only)'],
      ['supabase_rpc_check', '5. دوال RPC', 'التحقق الآمن من وجود وصلاحيات save_complete_system_state_atomic'],
      ['supabase_extended_rpcs_016_023', '5. دوال RPC', 'التحقق الآمن من دوال RPC الإضافية (016–022) وعدم انكشافها لـ anon'],
      ['supabase_storage_buckets', '5b. حاويات التخزين (Storage)', 'التحقق القرائي من وجود حاوية صور المنتجات (product-images)'],
      ['supabase_rls_enabled', '6. RLS وعزل المستأجرين', '6.1 التحقق من تفعيل RLS على الجداول الحساسة'],
      ['supabase_rls_policies', '6. RLS وعزل المستأجرين', '6.2 التحقق من وجود سياسات RLS المطلوبة'],
      ['supabase_rls_role_privileges', '6. RLS وعزل المستأجرين', '6.3 التحقق من صلاحيات الأدوار (anon / authenticated / service_role)'],
      ['supabase_rls_anon', '6. RLS وعزل المستأجرين', '6.4 اختبار سلوك الوصول غير المصادق عليه (anon) مع التحقق من وجود بيانات فعلية'],
      ['supabase_rls_tenant_isolation', '6. RLS وعزل المستأجرين', '6.5 اختبار عزل المستأجرين السلوكي (Tenant A vs Tenant B)'],
      ['supabase_rls_cross_tenant_protection', '6. RLS وعزل المستأجرين', '6.6 اختبار منع الوصول/التعديل غير المصرح به لبيانات المشاريع الأخرى (SELECT/INSERT/UPDATE/DELETE/RPC)'],
    ]) {
      addCheck({
        id,
        section: sec,
        title,
        status: 'NOT TESTED',
        category: 'NOT TESTED',
        reason: 'متغيرات Supabase الحقيقية غير مهيأة في البيئة الحالية',
        evidence: 'لم يُرسل أي طلب خارجي',
        durationMs: 0,
      });
    }
  } else {
    // 2. اتصال REST API + OpenAPI Schema بـ service_role
    const restResp = await fetchWithTimeout(fetchImpl, `${supaBase}/rest/v1/`, {
      method: 'GET',
      headers: { ...svcHeaders, Accept: 'application/openapi+json' },
    }, timeoutMs);
    const restClass = classifyRestResponse(restResp, 'rest');
    if (restResp.ok) {
      try { openApiDoc = JSON.parse(restResp.text); } catch {}
    }
    addCheck({
      id: 'supabase_connection',
      section: '2. اتصال Supabase',
      title: 'الوصول إلى Supabase REST API والتحقق من بيانات الاعتماد (service_role)',
      status: restClass.status,
      severity: 'P0',
      category: restClass.category,
      reason: restClass.status === 'PASS' ? '' : restClass.detail,
      evidence: `Host: ${maskUrlHost(supaBase)} | HTTP: ${restResp.status || 'NETWORK_ERR'} | OpenAPI: ${openApiDoc ? 'متاح' : 'غير متاح'}`,
      durationMs: restResp.durationMs,
      manualAction: restClass.status === 'PASS' ? null : 'تحقق من SUPABASE_URL وSUPABASE_SERVICE_ROLE_KEY واتصال الإنترنت/الجدار الناري.',
    });

    // 3. التحقق الدقيق من سجل الترحيلات بالاسم والإصدار — لا يُكتفى بعدّ السجلات ولا يُستنتج من الملفات المحلية!
    const migStart = Date.now();
    const migResp = await fetchWithTimeout(fetchImpl, `${supaBase}/rest/v1/schema_migrations?select=version,name&limit=100`, {
      method: 'GET',
      headers: { ...svcHeaders, 'Accept-Profile': 'supabase_migrations' },
    }, timeoutMs);
    if (migResp.ok) {
      let rows = [];
      try {
        const parsed = JSON.parse(migResp.text);
        if (Array.isArray(parsed)) rows = parsed;
      } catch {}
      const migResult = verifyMigrationsRegistry({
        expectedMigrations: EXPECTED_MIGRATIONS,
        appliedRows: rows,
        localFiles: localMigFiles,
      });
      migrationReport = migResult.perMigration.map((item) => {
        const localMeta = localMigByVersion.get(item.version);
        return {
          ...item,
          bytes: localMeta?.bytes ?? null,
          sha256: localMeta?.sha256 ?? null,
        };
      });
      const migReasons = [
        migResult.missing.length ? `إصدارات مفقودة: ${migResult.missing.join('، ')}` : '',
        migResult.gaps.length ? `فجوات في التسلسل: ${migResult.gaps.join('، ')}` : '',
        migResult.duplicates.length ? `إصدارات مكررة: ${migResult.duplicates.join('، ')}` : '',
        migResult.nameMismatches.length ? `اختلاف أسماء: ${migResult.nameMismatches.join(' | ')}` : '',
        migResult.unknownApplied.length ? `إصدارات غير معروفة للمشروع: ${migResult.unknownApplied.join('، ')}` : '',
      ].filter(Boolean);

      addCheck({
        id: 'supabase_migrations',
        section: `3. الترحيلات (${migRange})`,
        title: `التحقق الدقيق من سجل الترحيلات في Supabase بالاسم والإصدار (${migRange})`,
        status: migResult.ok ? 'PASS' : 'FAIL',
        severity: migResult.ok ? null : 'P1',
        category: migResult.ok ? 'PASS' : 'Migrations Mismatch',
        reason: migResult.ok ? '' : migReasons.join(' — '),
        evidence: `متطابق=${migResult.perMigration.filter((x) => x.status === 'PASS').length}/${migResult.expectedCount} | مفقود=${migResult.missing.length} | مكرر=${migResult.duplicates.length} | فجوات=${migResult.gaps.length} | غير معروف=${migResult.unknownApplied.length}`,
        durationMs: Date.now() - migStart,
        manualAction: migResult.ok ? null : 'راجع جدول الترحيلات التفصيلي أدناه وطبّق أي ترحيل ناقص يدوياً بعد مراجعته في Supabase SQL Editor (لا يُطبّق أي ترحيل تلقائياً).',
      });
    } else {
      migrationReport = EXPECTED_MIGRATIONS.map((m) => {
        const localMeta = localMigByVersion.get(m.version);
        return {
          version: m.version,
          fileName: m.fileName,
          bytes: localMeta?.bytes ?? null,
          sha256: localMeta?.sha256 ?? null,
          status: 'NOT VERIFIABLE',
          detail: 'تعذر الوصول إلى supabase_migrations.schema_migrations عبر PostgREST',
        };
      });
      addCheck({
        id: 'supabase_migrations',
        section: `3. الترحيلات (${migRange})`,
        title: `التحقق الدقيق من سجل الترحيلات في Supabase بالاسم والإصدار (${migRange})`,
        status: 'NOT VERIFIABLE',
        category: 'NOT VERIFIABLE',
        reason: 'PostgREST لا يعرض مخطط supabase_migrations افتراضياً — لا يمكن استنتاج التطبيق من وجود ملفات SQL المحلية',
        evidence: `HTTP ${migResp.status || migResp.networkError} عند محاولة قراءة supabase_migrations.schema_migrations`,
        durationMs: Date.now() - migStart,
        manualAction: 'افتح Supabase SQL Editor ونفّذ استعلام التحقق من supabase_migrations.schema_migrations المرفق في نهاية التقرير.',
      });
    }

    // 4. فحص الجداول الثمانية للـ SaaS وأعمدتها المطلوبة (limit=0 -> صفر بيانات عملاء)
    const tblStart = Date.now();
    const missingTables = [];
    const missingColumns = [];
    const authOrNetErrors = [];
    const passedTables = [];

    for (const spec of REQUIRED_SAAS_TABLES) {
      const r = await fetchWithTimeout(
        fetchImpl,
        `${supaBase}/rest/v1/${spec.table}?select=${encodeURIComponent(spec.columns)}&limit=0`,
        { method: 'GET', headers: svcHeaders },
        timeoutMs
      );
      const cls = classifyRestResponse(r, 'table');
      if (cls.status === 'PASS') {
        passedTables.push(spec.table);
      } else if (cls.category === 'Table Missing') {
        missingTables.push(`${spec.table} (Migration ${spec.migration})`);
      } else if (cls.category === 'Migration Missing') {
        missingColumns.push(`${spec.table} (Migration ${spec.migration})`);
      } else {
        authOrNetErrors.push(`${spec.table}: ${cls.category} (${r.status || r.networkError})`);
      }
    }

    for (const coreTbl of CORE_TABLES) {
      const r = await fetchWithTimeout(
        fetchImpl,
        `${supaBase}/rest/v1/${coreTbl}?select=*&limit=0`,
        { method: 'HEAD', headers: svcHeaders },
        timeoutMs
      );
      const cls = classifyRestResponse(r, 'table');
      if (cls.status === 'PASS') {
        passedTables.push(coreTbl);
      } else if (cls.category === 'Table Missing') {
        missingTables.push(`${coreTbl} (Core)`);
      } else {
        authOrNetErrors.push(`${coreTbl}: ${cls.category} (${r.status || r.networkError})`);
      }
    }

    const tblOk = missingTables.length === 0 && missingColumns.length === 0 && authOrNetErrors.length === 0;
    const tblCategory = missingTables.length > 0
      ? 'Table Missing'
      : missingColumns.length > 0
        ? 'Migration Missing'
        : authOrNetErrors.length > 0
          ? 'Query Failed'
          : 'PASS';

    addCheck({
      id: 'supabase_saas_tables',
      section: '4. الجداول والبنية',
      title: 'وجود جداول SaaS الثمانية وأعمدتها (شاملة الإلغاء وidempotency) + الجداول الأساسية (limit=0)',
      status: tblOk ? 'PASS' : 'FAIL',
      severity: 'P0',
      category: tblCategory,
      reason: tblOk
        ? ''
        : [
            missingTables.length ? `جداول مفقودة: ${missingTables.join('، ')}` : '',
            missingColumns.length ? `أعمدة مفقودة (Migration ناقصة): ${missingColumns.join('، ')}` : '',
            authOrNetErrors.length ? `أخطاء أخرى: ${authOrNetErrors.slice(0, 4).join(' | ')}` : '',
          ].filter(Boolean).join(' — '),
      evidence: `تم التحقق بنجاح (صفر صفوف مقروءة): ${passedTables.length}/${REQUIRED_SAAS_TABLES.length + CORE_TABLES.length} جدول`,
      durationMs: Date.now() - tblStart,
      manualAction: tblOk ? null : `طبّق الترحيلات الناقصة بالترتيب (${migRange}) في Supabase SQL Editor ثم أعد تشغيل npm run diagnose:live.`,
    });

    // 4b. فحص جداول المراحل الاحترافية (016–023) بصفر صفوف (Read-Only)
    const extTblStart = Date.now();
    const extMissing = [];
    const extErrors = [];
    const extPassed = [];
    for (const extTbl of EXTENDED_TABLES_016_023) {
      const r = await fetchWithTimeout(
        fetchImpl,
        `${supaBase}/rest/v1/${extTbl}?limit=0`,
        { method: 'HEAD', headers: svcHeaders },
        timeoutMs
      );
      const cls = classifyRestResponse(r, 'table');
      if (cls.status === 'PASS') extPassed.push(extTbl);
      else if (cls.category === 'Table Missing') extMissing.push(extTbl);
      else extErrors.push(`${extTbl}: ${cls.category} (${r.status || r.networkError})`);
    }
    const extTblOk = extMissing.length === 0 && extErrors.length === 0;
    addCheck({
      id: 'supabase_extended_tables_016_023',
      section: '4. الجداول والبنية',
      title: 'وجود جداول المراحل الاحترافية (016–023) بالاسم (limit=0)',
      status: extTblOk ? 'PASS' : 'FAIL',
      severity: 'P1',
      category: extMissing.length ? 'Table Missing' : extErrors.length ? 'Query Failed' : 'PASS',
      reason: extTblOk ? '' : [
        extMissing.length ? `جداول مفقودة (${extMissing.length}): ${extMissing.join('، ')}` : '',
        extErrors.length ? `أخطاء أخرى: ${extErrors.slice(0, 4).join(' | ')}` : '',
      ].filter(Boolean).join(' — '),
      evidence: `موجودة=${extPassed.length}/${EXTENDED_TABLES_016_023.length}`,
      durationMs: Date.now() - extTblStart,
      manualAction: extTblOk ? null : 'طبّق الترحيلات 016 إلى 023 بالترتيب في Supabase SQL Editor ثم أعد الفحص.',
    });

    // 5. فحص وجود دوال RPC الإلزامية (خاصة save_complete_system_state_atomic) عبر OpenAPI بدون أي كتابة!
    const rpcStart = Date.now();
    const anonSchemaResp = await fetchWithTimeout(fetchImpl, `${supaBase}/rest/v1/`, {
      method: 'GET',
      headers: { ...anonHeaders, Accept: 'application/openapi+json' },
    }, timeoutMs);
    if (anonSchemaResp.ok) {
      try { anonOpenApiDoc = JSON.parse(anonSchemaResp.text); } catch {}
    }

    if (openApiDoc && openApiDoc.paths && typeof openApiDoc.paths === 'object') {
      const missingRpcs = REQUIRED_RPCS.filter((fn) => !openApiDoc.paths[`/rpc/${fn}`]);
      const exposedToAnon = anonOpenApiDoc?.paths
        ? REQUIRED_RPCS.filter((fn) => Boolean(anonOpenApiDoc.paths[`/rpc/${fn}`]))
        : [];
      const rpcOk = missingRpcs.length === 0 && exposedToAnon.length === 0;
      addCheck({
        id: 'supabase_rpc_check',
        section: '5. دوال RPC',
        title: 'وجود save_complete_system_state_atomic ودوال RPC الذرية وعدم انكشافها لـ anon (Read-Only OpenAPI)',
        status: rpcOk ? 'PASS' : 'FAIL',
        severity: 'P0',
        category: missingRpcs.length ? 'Migration Missing' : exposedToAnon.length ? 'Permission Denied' : 'PASS',
        reason: rpcOk
          ? ''
          : [
              missingRpcs.length ? `دوال RPC غير موجودة في Schema Cache: ${missingRpcs.join('، ')}` : '',
              exposedToAnon.length ? `تحذير أمان: دوال RPC مكشوفة لدور anon: ${exposedToAnon.join('، ')}` : '',
            ].filter(Boolean).join(' — '),
        evidence: `فحص OpenAPI (بدون تنفيذ كتابي): موجودة=${REQUIRED_RPCS.length - missingRpcs.length}/${REQUIRED_RPCS.length} | مكشوفة لـ anon=${exposedToAnon.length}`,
        durationMs: Date.now() - rpcStart,
        manualAction: rpcOk ? null : 'تأكد من مراجعة وتطبيق Migration 015 (save_complete_system_state_atomic) في Supabase SQL Editor ومن سحب EXECUTE عن anon/authenticated.',
      });

      const extMissingRpcs = EXTENDED_RPCS_016_023.filter((fn) => !openApiDoc.paths[`/rpc/${fn}`]);
      const extExposedAnon = anonOpenApiDoc?.paths
        ? EXTENDED_RPCS_016_023.filter((fn) => Boolean(anonOpenApiDoc.paths[`/rpc/${fn}`]))
        : [];
      const extRpcOk = extMissingRpcs.length === 0 && extExposedAnon.length === 0;
      addCheck({
        id: 'supabase_extended_rpcs_016_023',
        section: '5. دوال RPC',
        title: 'وجود دوال RPC للمراحل (016–022) وعدم انكشافها لـ anon (Read-Only OpenAPI)',
        status: extRpcOk ? 'PASS' : 'FAIL',
        severity: 'P1',
        category: extMissingRpcs.length ? 'Migration Missing' : extExposedAnon.length ? 'Permission Denied' : 'PASS',
        reason: extRpcOk ? '' : [
          extMissingRpcs.length ? `دوال مفقودة (${extMissingRpcs.length}): ${extMissingRpcs.join('، ')}` : '',
          extExposedAnon.length ? `مكشوفة لـ anon: ${extExposedAnon.join('، ')}` : '',
        ].filter(Boolean).join(' — '),
        evidence: `موجودة=${EXTENDED_RPCS_016_023.length - extMissingRpcs.length}/${EXTENDED_RPCS_016_023.length} | مكشوفة لـ anon=${extExposedAnon.length}`,
        durationMs: 1,
        manualAction: extRpcOk ? null : 'تأكد من تطبيق الترحيلات 016–022 على Staging.',
      });
    } else {
      addCheck({
        id: 'supabase_rpc_check',
        section: '5. دوال RPC',
        title: 'وجود وصلاحيات save_complete_system_state_atomic (Read-Only)',
        status: 'NOT VERIFIABLE',
        category: 'NOT VERIFIABLE',
        reason: 'تعذر قراءة مستند OpenAPI من PostgREST — لم يتم تنفيذ أي استدعاء كتابي حفاظاً على الإنتاج',
        evidence: `HTTP ${restResp.status || restResp.networkError}`,
        durationMs: Date.now() - rpcStart,
        manualAction: 'استخدم استعلام التحقق من الدوال وصلاحياتها في Supabase SQL Editor المرفق أدناه.',
      });
      addCheck({
        id: 'supabase_extended_rpcs_016_023',
        section: '5. دوال RPC',
        title: 'وجود دوال RPC للمراحل (016–022)',
        status: 'NOT VERIFIABLE',
        category: 'NOT VERIFIABLE',
        reason: 'تعذر قراءة مستند OpenAPI من PostgREST',
        evidence: `HTTP ${restResp.status || restResp.networkError}`,
        durationMs: 0,
      });
    }

    // 5b. التحقق القرائي من حاوية التخزين (Storage Bucket)
    const bucketName = String(env.STORAGE_BUCKET_PRODUCTS || 'product-images').trim() || 'product-images';
    const bStart = Date.now();
    const bResp = await fetchWithTimeout(fetchImpl, `${supaBase}/storage/v1/bucket/${encodeURIComponent(bucketName)}`, {
      method: 'GET',
      headers: svcHeaders,
    }, timeoutMs);
    addCheck({
      id: 'supabase_storage_buckets',
      section: '5b. حاويات التخزين (Storage)',
      title: `التحقق القرائي من حاوية صور المنتجات (${bucketName})`,
      status: bResp.ok ? 'PASS' : 'WARNING',
      severity: 'P2',
      category: bResp.ok ? 'PASS' : 'Storage Bucket Missing',
      reason: bResp.ok ? '' : `الحاوية '${bucketName}' غير موجودة أو تعذر الوصول إليها (HTTP ${bResp.status || bResp.networkError})`,
      evidence: `Bucket: ${bucketName} | HTTP: ${bResp.status || bResp.networkError}`,
      durationMs: Date.now() - bStart,
      manualAction: bResp.ok ? null : `أنشئ حاوية التخزين '${bucketName}' في Supabase Storage أو اضبط صلاحياتها.`,
    });

    // 6. فحوص RLS المفصولة بدقة (STEP 60.7.3 — لا PASS على جداول فارغة أو بدون أدلة كافية)
    const rlsStart = Date.now();
    const sensitiveRlsTables = ['projects', 'subscriptions', 'manual_payment_requests', 'audit_logs', 'tenant_usage_metrics'];

    // 6.1 التحقق من تفعيل RLS على مستوى pg_tables (لا يعرضه PostgREST افتراضياً)
    addCheck({
      id: 'supabase_rls_enabled',
      section: '6. RLS وعزل المستأجرين',
      title: '6.1 التحقق من تفعيل RLS على الجداول الحساسة (pg_tables.rowsecurity)',
      status: 'NOT VERIFIABLE',
      category: 'NOT VERIFIABLE',
      reason: 'PostgREST لا يكشف كتالوج pg_tables عبر REST API — لا يمكن إثبات تفعيل RLS دون استعلام SQL مباشر',
      evidence: 'يتطلب التحقق عبر Supabase SQL Editor (استعلام pg_tables المرفق في نهاية التقرير)',
      durationMs: 0,
      manualAction: 'نفّذ استعلام التحقق من rowsecurity في Supabase SQL Editor وتأكد أن جميع الجداول الحساسة تعيد rowsecurity = true.',
    });

    // 6.2 التحقق من وجود السياسات المطلوبة (pg_policies)
    addCheck({
      id: 'supabase_rls_policies',
      section: '6. RLS وعزل المستأجرين',
      title: '6.2 التحقق من وجود سياسات RLS المطلوبة على الجداول الحساسة (pg_policies)',
      status: 'NOT VERIFIABLE',
      category: 'NOT VERIFIABLE',
      reason: 'PostgREST لا يكشف كتالوج pg_policies عبر REST API — لا يمكن استنتاج وجود السياسات من استجابة فارغة',
      evidence: 'يتطلب التحقق عبر Supabase SQL Editor (استعلام pg_policies المرفق في نهاية التقرير)',
      durationMs: 0,
      manualAction: 'نفّذ استعلام pg_policies في Supabase SQL Editor للتحقق من وجود سياسات SELECT/INSERT/UPDATE/DELETE المعزولة بالمستأجر.',
    });

    // 6.3 التحقق من صلاحيات الأدوار (عدم انكشاف RPCs الحساسة لـ anon + تذكير بفحص authenticated)
    const privilegedRpcs = [
      'save_complete_system_state_atomic',
      'save_system_state_atomic',
      'save_complete_system_state_atomic',
      'save_tenant_snapshot_atomic',
      'save_tenant_phase11_12_atomic',
      'consume_password_reset_token_atomic',
      'release_password_reset_token_atomic',
    ];
    if (anonOpenApiDoc && anonOpenApiDoc.paths && typeof anonOpenApiDoc.paths === 'object') {
      const exposedToAnon = privilegedRpcs.filter((fn) => Boolean(anonOpenApiDoc.paths[`/rpc/${fn}`]));
      if (exposedToAnon.length > 0) {
        addCheck({
          id: 'supabase_rls_role_privileges',
          section: '6. RLS وعزل المستأجرين',
          title: '6.3 التحقق من صلاحيات الأدوار (anon / authenticated / service_role)',
          status: 'FAIL',
          severity: 'P0',
          category: 'Permission Denied',
          reason: `دوال RPC حساسة مكشوفة لدور anon في OpenAPI: ${exposedToAnon.join('، ')}`,
          evidence: `دوال مكشوفة لـ anon: ${exposedToAnon.length}`,
          durationMs: 1,
          manualAction: 'نفّذ REVOKE ALL ON FUNCTION ... FROM PUBLIC, anon, authenticated فوراً في Supabase SQL Editor.',
        });
      } else {
        addCheck({
          id: 'supabase_rls_role_privileges',
          section: '6. RLS وعزل المستأجرين',
          title: '6.3 التحقق من صلاحيات الأدوار (anon / authenticated / service_role)',
          status: 'WARNING',
          severity: 'P1',
          category: 'Partial Verification',
          reason: 'تم التحقق فقط من عدم انكشاف دوال RPC لدور anon عبر OpenAPI؛ لم يُختبر دور authenticated في وضع Read-Only',
          evidence: `anon OpenAPI خالٍ من ${privilegedRpcs.length} دالة حساسة | دور authenticated يحتاج اختباراً سلوكياً أو SQL`,
          durationMs: 1,
          manualAction: 'تحقق من صلاحيات authenticated عبر استعلام has_function_privilege في SQL Editor أو عبر npm run test:rls-live على بيئة الاختبار.',
        });
      }
    } else {
      addCheck({
        id: 'supabase_rls_role_privileges',
        section: '6. RLS وعزل المستأجرين',
        title: '6.3 التحقق من صلاحيات الأدوار (anon / authenticated / service_role)',
        status: 'NOT VERIFIABLE',
        category: 'NOT VERIFIABLE',
        reason: 'تعذر قراءة مستند OpenAPI بدور anon للتحقق من انكشاف الدوال والجداول',
        evidence: `HTTP ${anonSchemaResp.status || anonSchemaResp.networkError}`,
        durationMs: 0,
      });
    }

    // 6.4 اختبار سلوك الوصول غير المصادق عليه (anon) — لا يُصدر PASS إذا كانت الجداول فارغة!
    const anonExposed = [];
    const explicitlyDenied = [];
    const populatedAndBlocked = [];
    const emptyUnverifiable = [];
    let anonErrs = 0;

    for (const t of sensitiveRlsTables) {
      // فحص وجود صف واحد على الأقل بـ service_role (لا تُسجَّل أي بيانات عملاء، فقط هل الجدول فارغ أم لا)
      const svcProbe = await fetchWithTimeout(fetchImpl, `${supaBase}/rest/v1/${t}?select=id&limit=1`, {
        method: 'GET',
        headers: svcHeaders,
      }, timeoutMs);
      let hasData = null;
      if (svcProbe.ok) {
        try {
          const svcRows = JSON.parse(svcProbe.text);
          if (Array.isArray(svcRows)) hasData = svcRows.length > 0;
        } catch {}
      }

      const anonResp = await fetchWithTimeout(fetchImpl, `${supaBase}/rest/v1/${t}?select=id&limit=1`, {
        method: 'GET',
        headers: anonHeaders,
      }, timeoutMs);

      if (anonResp.networkError) {
        anonErrs++;
      } else if (anonResp.status === 401 || anonResp.status === 403) {
        explicitlyDenied.push(t);
      } else if (anonResp.ok) {
        let rows = [];
        try { rows = JSON.parse(anonResp.text); } catch {}
        if (Array.isArray(rows) && rows.length > 0) {
          anonExposed.push(t);
        } else if (hasData === true) {
          populatedAndBlocked.push(t);
        } else {
          emptyUnverifiable.push(t);
        }
      } else {
        emptyUnverifiable.push(t);
      }
    }

    if (anonExposed.length > 0) {
      addCheck({
        id: 'supabase_rls_anon',
        section: '6. RLS وعزل المستأجرين',
        title: '6.4 اختبار سلوك الوصول غير المصادق عليه (anon) مع التحقق من وجود بيانات فعلية',
        status: 'FAIL',
        severity: 'P0',
        category: 'RLS Exposure',
        reason: `المفتاح العام anon استرجع صفوفاً فعلية من جداول حساسة: ${anonExposed.join('، ')}`,
        evidence: `جداول مكشوفة لـ anon: ${anonExposed.length}`,
        durationMs: Date.now() - rlsStart,
        manualAction: 'فعّل RLS فوراً وراجع سياسات SELECT على الجداول المذكورة في Supabase.',
      });
    } else if (anonErrs === sensitiveRlsTables.length) {
      addCheck({
        id: 'supabase_rls_anon',
        section: '6. RLS وعزل المستأجرين',
        title: '6.4 اختبار سلوك الوصول غير المصادق عليه (anon) مع التحقق من وجود بيانات فعلية',
        status: 'FAIL',
        severity: 'P0',
        category: 'Connection Failed',
        reason: 'تعذر إتمام فحص anon بسبب خطأ اتصال بالشبكة',
        evidence: 'فشلت جميع طلبات فحص anon',
        durationMs: Date.now() - rlsStart,
      });
    } else if (explicitlyDenied.length + populatedAndBlocked.length === sensitiveRlsTables.length) {
      addCheck({
        id: 'supabase_rls_anon',
        section: '6. RLS وعزل المستأجرين',
        title: '6.4 اختبار سلوك الوصول غير المصادق عليه (anon) مع التحقق من وجود بيانات فعلية',
        status: 'PASS',
        category: 'PASS',
        reason: '',
        evidence: `تم إثبات حجب anon على ${sensitiveRlsTables.length}/${sensitiveRlsTables.length} جداول (رفض صريح 401/403=${explicitlyDenied.length}، جداول بها بيانات وحُجبت عن anon=${populatedAndBlocked.length})`,
        durationMs: Date.now() - rlsStart,
      });
    } else if (explicitlyDenied.length + populatedAndBlocked.length > 0) {
      addCheck({
        id: 'supabase_rls_anon',
        section: '6. RLS وعزل المستأجرين',
        title: '6.4 اختبار سلوك الوصول غير المصادق عليه (anon) مع التحقق من وجود بيانات فعلية',
        status: 'WARNING',
        severity: 'P1',
        category: 'Insufficient Test Data',
        reason: `بعض الجداول فارغة ولا يمكن إثبات حجب RLS عليها عبر anon وحده: ${emptyUnverifiable.join('، ')}`,
        evidence: `مثبت=${explicitlyDenied.length + populatedAndBlocked.length} | فارغ/غير قابل للتحقق=${emptyUnverifiable.length}`,
        durationMs: Date.now() - rlsStart,
        manualAction: 'شغّل اختبار العزل السلوكي npm run test:rls-live على بيئة اختبار تحتوي بيانات فعلية للتحقق من الجداول الفارغة.',
      });
    } else {
      addCheck({
        id: 'supabase_rls_anon',
        section: '6. RLS وعزل المستأجرين',
        title: '6.4 اختبار سلوك الوصول غير المصادق عليه (anon) مع التحقق من وجود بيانات فعلية',
        status: 'NOT VERIFIABLE',
        category: 'Insufficient Test Data',
        reason: `جميع الجداول المفحوصة (${emptyUnverifiable.join('، ')}) فارغة (0 صفوف) — إرجاع [] لدور anon لا يُثبت سلامة RLS ولا يُصدر PASS`,
        evidence: `جداول فارغة/غير قابلة للتحقق: ${emptyUnverifiable.length}/${sensitiveRlsTables.length}`,
        durationMs: Date.now() - rlsStart,
        manualAction: 'استخدم بيئة اختبار مخصصة تحوي بيانات لمستأجرين (Tenant A وTenant B) وشغّل npm run test:rls-live.',
      });
    }

    // 6.5 اختبار عزل المستأجرين السلوكي (Tenant A vs Tenant B — خارج Read-Only)
    addCheck({
      id: 'supabase_rls_tenant_isolation',
      section: '6. RLS وعزل المستأجرين',
      title: '6.5 اختبار عزل المستأجرين السلوكي (Tenant A vs Tenant B)',
      status: 'NOT TESTED',
      category: 'NOT TESTED',
      reason: 'أداة التشخيص تعمل بوضع Read-Only افتراضياً ولا تنشئ حسابات اختبار على الإنتاج — يلزم تشغيل الاختبار السلوكي على بيئة اختبار مخصصة',
      evidence: 'الأمر المخصص (على بيئة الاختبار فقط): RUN_LIVE_RLS_ISOLATION_TESTS=1 ALLOW_STAGING_WRITE_TESTS=YES_NON_PRODUCTION npm run test:rls-live',
      durationMs: 0,
      manualAction: 'شغّل اختبار عزل المستأجرين السلوكي على مشروع Supabase تجريبي مخصص بعد الموافقة الصريحة، ولا تشغله على الإنتاج.',
    });

    // 6.6 اختبار منع الوصول/التعديل غير المصرح به لبيانات المشاريع الأخرى (SELECT/INSERT/UPDATE/DELETE/RPC)
    addCheck({
      id: 'supabase_rls_cross_tenant_protection',
      section: '6. RLS وعزل المستأجرين',
      title: '6.6 اختبار منع الوصول والتعديل غير المصرح به لبيانات المشاريع الأخرى (SELECT/INSERT/UPDATE/DELETE/RPC)',
      status: 'NOT TESTED',
      category: 'NOT TESTED',
      reason: 'يتطلب مستخدمَين مصادق عليهما (Tenant A وTenant B) وعمليات قراءة وكتابة وحذف — لا يُنفّذ في وضع Read-Only',
      evidence: 'يُختبر عبر tests/live_rls_tenant_isolation.test.js على بيئة اختبار مخصصة فقط',
      durationMs: 0,
      manualAction: 'نفّذ npm run test:rls-live على بيئة الاختبار لإثبات حجب SELECT/INSERT/UPDATE/DELETE/RPC بين المشاريع.',
    });
  }

  // =========================================================================
  // 7. فحص Gemini الحي (غير حساس وصغير)
  // =========================================================================
  if (!hasGemini) {
    addCheck({
      id: 'gemini_live_check',
      section: '7. مزود الذكاء الاصطناعي (Gemini)',
      title: 'اختبار اتصال حي صغير بمزود Gemini API',
      status: 'NOT TESTED',
      category: 'NOT TESTED',
      reason: 'GEMINI_API_KEY غير مهيأ أو قيمة افتراضية — المحرك التحليلي المحلي يعمل كبديل تلقائي',
      evidence: `Provider: ${env.AI_PROVIDER || 'gemini'} | Model: ${env.AI_MODEL || 'gemini-2.5-flash'} | Local Fallback: متاح`,
      durationMs: 0,
    });
  } else {
    const model = String(env.AI_MODEL || 'gemini-2.5-flash').trim();
    const gemUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`;
    const gemResp = await fetchWithTimeout(fetchImpl, gemUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: 'أجب بكلمة واحدة فقط: جاهز' }] }],
        generationConfig: { temperature: 0, maxOutputTokens: 16 },
      }),
    }, timeoutMs);

    if (gemResp.ok) {
      let hasText = false;
      try {
        const j = JSON.parse(gemResp.text);
        hasText = Boolean(j?.candidates?.[0]?.content?.parts?.[0]?.text);
      } catch {}
      addCheck({
        id: 'gemini_live_check',
        section: '7. مزود الذكاء الاصطناعي (Gemini)',
        title: 'اختبار اتصال حي صغير بمزود Gemini API',
        status: hasText ? 'PASS' : 'WARNING',
        severity: hasText ? null : 'P2',
        category: hasText ? 'PASS' : 'Empty Response',
        reason: hasText ? '' : 'استجاب Gemini بـ 200 لكن دون نص مرشّح',
        evidence: `Provider: gemini | Model: ${model} | Latency: ${gemResp.durationMs}ms | Local Fallback: متاح`,
        durationMs: gemResp.durationMs,
      });
    } else {
      const errType = gemResp.networkError
        ? `Connection Failed (${gemResp.networkError})`
        : gemResp.status === 400 || gemResp.status === 401 || gemResp.status === 403
          ? `Authentication / Key Error (HTTP ${gemResp.status})`
          : gemResp.status === 429
            ? 'Quota / Rate Limit (HTTP 429)'
            : `Provider Error (HTTP ${gemResp.status})`;
      addCheck({
        id: 'gemini_live_check',
        section: '7. مزود الذكاء الاصطناعي (Gemini)',
        title: 'اختبار اتصال حي صغير بمزود Gemini API',
        status: 'FAIL',
        severity: 'P2',
        category: errType,
        reason: `فشل الاتصال بـ Gemini (${errType}) — المحرك المحلي يعمل كبديل`,
        evidence: `Provider: gemini | Model: ${model} | Latency: ${gemResp.durationMs}ms | Local Fallback: متاح`,
        durationMs: gemResp.durationMs,
        manualAction: 'تحقق من صلاحية GEMINI_API_KEY وحصة الاستخدام في Google AI Studio.',
      });
    }
  }

  // =========================================================================
  // 8. فحص التطبيق نفسه (/api/health وعدم تسريب الأسرار)
  // =========================================================================
  if (runAppSelfCheck) {
    const appStart = Date.now();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmb-diag-selfcheck-'));
    let srv = null;
    try {
      const disk = new DiskPersistenceAdapter(tmpDir);
      const app = createAppServer({ storageAdapter: disk });
      srv = app.server;
      await new Promise((r) => srv.listen(0, '127.0.0.1', r));
      const { port } = srv.address();

      const health = await new Promise((resolve, reject) => {
        const req = http.get({ hostname: '127.0.0.1', port, path: '/api/health', timeout: 5000 }, (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            let json = null;
            try { json = JSON.parse(text); } catch {}
            resolve({ status: res.statusCode, text, json });
          });
        });
        req.on('error', reject);
        req.on('timeout', () => { req.destroy(); reject(new Error('HEALTH_TIMEOUT')); });
      });

      const leakedSecret = secretsToRedact.some((s) => s.length >= 8 && health.text.includes(s))
        || /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/.test(health.text)
        || /AIza[0-9A-Za-z\-_]{20,}/.test(health.text);
      const falseConnectedClaim = health.json?.aiCloudConnected === true;
      const healthOk = health.status === 200 && health.json?.status === 'ok' && !leakedSecret && !falseConnectedClaim;

      addCheck({
        id: 'app_self_check_health',
        section: '8. فحص التطبيق والخادم',
        title: 'بدء الخادم وفحص /api/health وعدم تسريب أسرار أو ادعاء اتصال غير متحقق',
        status: healthOk ? 'PASS' : 'FAIL',
        severity: 'P0',
        reason: healthOk
          ? ''
          : leakedSecret
            ? 'تسرب سر محتمل في استجابة /api/health!'
            : falseConnectedClaim
              ? 'الخادم يدّعي aiCloudConnected=true دون استدعاء حي ناجح'
              : `استجابة /api/health غير صالحة (HTTP ${health.status})`,
        evidence: `HTTP ${health.status} | version=${health.json?.version || '?'} | aiState=${health.json?.aiConnectionState || '?'} | aiCloudConnected=${Boolean(health.json?.aiCloudConnected)} | secretsLeaked=${leakedSecret}`,
        durationMs: Date.now() - appStart,
      });
    } catch (err) {
      addCheck({
        id: 'app_self_check_health',
        section: '8. فحص التطبيق والخادم',
        title: 'بدء الخادم وفحص /api/health وعدم تسريب أسرار',
        status: 'FAIL',
        severity: 'P0',
        reason: `فشل بدء الخادم المحلي للفحص الذاتي: ${err?.message || 'unknown'}`,
        evidence: 'تعذر تشغيل createAppServer في وضع العزل المؤقت',
        durationMs: Date.now() - appStart,
      });
    } finally {
      if (srv) await new Promise((r) => srv.close(r));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  } else {
    addCheck({
      id: 'app_self_check_health',
      section: '8. فحص التطبيق والخادم',
      title: 'بدء الخادم وفحص /api/health',
      status: 'SKIPPED',
      reason: 'تم تخطي الفحص الذاتي للخادم بناءً على خيار الاستدعاء',
      evidence: 'runAppSelfCheck=false',
      durationMs: 0,
    });
  }

  // =========================================================================
  // تجميع الملخص وترتيب المشاكل حسب P0 / P1 / P2 / P3 وتنقيح الأسرار بالكامل
  // =========================================================================
  // =========================================================================
  // 9. حالة التخزين (Storage Mode & Local Data Readiness)
  // =========================================================================
  // F13: النوع من دالة الخادم نفسها بالبيئة المفحوصة (بلا شبكة)، لا استنتاجاً من وجود المفاتيح.
  let storageMode = null;
  let storageRefusal = null;
  const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qayd-storage-probe-'));
  try {
    storageMode = createPersistenceAdapter({ dataDir: probeDir, env }).mode;
  } catch (err) {
    storageRefusal = err.code || 'STORAGE_ADAPTER_FAILED';
  } finally {
    fs.rmSync(probeDir, { recursive: true, force: true });
  }
  const storageOnSupabase = storageMode === 'supabase-postgres';
  const dataDirPath = path.join(rootDir, 'data');
  const dataDirExists = fs.existsSync(dataDirPath);
  addCheck({
    id: 'storage_mode_status',
    section: '9. حالة التخزين',
    title: 'حالة طبقة التخزين الفعّالة (Supabase / Local Disk)',
    status: storageRefusal ? 'FAIL' : storageOnSupabase ? 'PASS' : 'WARNING',
    severity: storageRefusal ? 'P0' : storageOnSupabase ? null : 'P2',
    category: storageRefusal ? 'Config Incomplete' : storageOnSupabase ? 'PASS' : 'Local Fallback Mode',
    reason: storageRefusal
      ? `سيرفض الخادم التشغيل بهذه الإعدادات (${storageRefusal}) لمنع التحويل الصامت إلى القرص المحلي`
      : storageOnSupabase
        ? ''
        : supaReady
          ? 'مفاتيح Supabase موجودة لكن الخادم سيعمل على القرص المحلي (STORAGE_MODE=local)'
          : 'يعمل الخادم محلياً على القرص (local-disk) لعدم ضبط متغيرات Supabase',
    evidence: `Active Mode: ${storageMode || 'none'} | Unified System RPC: save_complete_system_state_atomic | Local data/: ${dataDirExists ? 'موجود' : 'يُنشأ عند التشغيل'}`,
    durationMs: 1,
  });

  // =========================================================================
  // 10. حالة اختبارات المتصفح (Selenium E2E — لا تُنفّذ تلقائياً داخل Read-Only)
  // =========================================================================
  const hasBrowserTest = fs.existsSync(path.join(rootDir, 'tests', 'browser_e2e.py'));
  const hasReqsTxt = fs.existsSync(path.join(rootDir, 'requirements.txt'));
  addCheck({
    id: 'browser_e2e_status',
    section: '10. اختبارات المتصفح (Selenium)',
    title: 'جاهزية وحالة اختبار المتصفح الموحّد (Selenium 4+ — 11 سيناريو)',
    status: hasBrowserTest && hasReqsTxt ? 'NOT TESTED' : 'FAIL',
    severity: hasBrowserTest && hasReqsTxt ? null : 'P2',
    category: hasBrowserTest && hasReqsTxt ? 'NOT TESTED' : 'Missing Test Files',
    reason: hasBrowserTest && hasReqsTxt
      ? 'أداة التشخيص تعمل بوضع Read-Only السريع ولا تُطلق متصفحاً — نفّذ npm run test:e2e على جهازك'
      : 'ملف tests/browser_e2e.py أو requirements.txt غير موجود',
    evidence: `browser_e2e.py: ${hasBrowserTest ? 'موجود' : 'مفقود'} | requirements.txt: ${hasReqsTxt ? 'موجود' : 'مفقود'} | الأداة الموحدة: Selenium 4+`,
    durationMs: 1,
    manualAction: 'ثبّت المتطلبات عبر pip install -r requirements.txt ثم شغّل npm run test:e2e على جهازك.',
  });

  const counts = Object.fromEntries(ALLOWED_STATUSES.map((s) => [s, 0]));
  for (const c of checks) counts[c.status]++;

  const issuesByPriority = { P0: [], P1: [], P2: [], P3: [] };
  for (const c of checks) {
    if ((c.status === 'FAIL' || c.status === 'WARNING') && c.severity && issuesByPriority[c.severity]) {
      issuesByPriority[c.severity].push({
        id: c.id,
        title: c.title,
        status: c.status,
        category: c.category,
        reason: c.reason,
      });
    }
  }

  const untestedItems = checks
    .filter((c) => c.status === 'NOT TESTED' || c.status === 'NOT VERIFIABLE' || c.status === 'SKIPPED')
    .map((c) => ({ id: c.id, title: c.title, status: c.status, reason: c.reason }));

  const sqlEditorReadOnlyQueries = [
    `-- 0) فحص سجل الترحيلات الحقيقي بالاسم والإصدار (${migRange})\nSELECT version, name FROM supabase_migrations.schema_migrations ORDER BY version;`,
    "-- 1) فحص وجود الجداول الإلزامية (قراءة فقط — آمن تماماً)\nSELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('saas_plans','manual_payment_requests','tenant_usage_metrics','subscriptions','subscription_payments','audit_logs','activation_vouchers','platform_announcements') ORDER BY table_name;",
    "-- 2) فحص أعمدة الإلغاء وidempotency في subscriptions و subscription_payments\nSELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = 'public' AND ((table_name = 'subscriptions' AND column_name IN ('cancel_at_period_end','auto_renew','cancelled_at')) OR (table_name = 'subscription_payments' AND column_name = 'idempotency_key')) ORDER BY table_name, column_name;",
    "-- 3) فحص وجود الدالة الذرية الموحدة save_complete_system_state_atomic (Migration 015) وحماية service_role\nSELECT proname, pg_get_functiondef(oid) LIKE '%assert_service_role_caller(''save_complete_system_state_atomic'')%' AS migration_015_guarded, pg_get_functiondef(oid) LIKE '%pg_advisory_xact_lock%' AS has_advisory_lock FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'save_complete_system_state_atomic';",
    "-- 4) فحص تفعيل RLS على جداول SaaS وعدد السياسات\nSELECT c.relname AS table_name, c.relrowsecurity AS rls_enabled, (SELECT count(*) FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname) AS policies_count FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname IN ('saas_plans','manual_payment_requests','tenant_usage_metrics','subscriptions','subscription_payments','projects') ORDER BY c.relname;",
  ];

  const rawReport = {
    meta: {
      tool: 'mashroui-live-diagnostics',
      mode: 'read-only',
      executedAt: startedAt.toISOString(),
      timezone,
      appVersion,
      runtime: {
        nodeVersion: process.version,
        npmVersion: getNpmVersion(),
        platform: process.platform,
        arch: process.arch,
        dotEnvDetected: dotEnvExists,
      },
      totalDurationMs: Date.now() - startedAt.getTime(),
    },
    summary: {
      counts,
      hasP0Blockers: issuesByPriority.P0.length > 0,
      hasFailures: counts.FAIL > 0,
      issuesByPriority,
    },
    migrationRange: migRange,
    migrations: migrationReport,
    checks,
    manualActions,
    untestedItems,
    sqlEditorReadOnlyQueries,
  };

  // تنقيح شامل لجميع النصوص لمنع أي تسرب أسرار
  const cleanReport = sanitizeDeep(rawReport, secretsToRedact);
  const md = redactSecrets(renderMarkdownReport(cleanReport), secretsToRedact);
  const jsonStr = JSON.stringify(cleanReport, null, 2);

  if (writeReports) {
    fs.writeFileSync(path.join(rootDir, 'LIVE_DIAGNOSTICS_REPORT.json'), jsonStr, 'utf8');
    fs.writeFileSync(path.join(rootDir, 'LIVE_DIAGNOSTICS_REPORT.md'), md, 'utf8');
  }

  return { report: cleanReport, markdown: md, json: jsonStr };
}

function renderMarkdownReport(r) {
  const lines = [
    '# LIVE_DIAGNOSTICS_REPORT.md — تقرير التشخيص الحي الآمن (Read-Only)',
    '',
    `- **تاريخ التنفيذ:** ${r.meta.executedAt} (${r.meta.timezone})`,
    `- **إصدار التطبيق:** ${r.meta.appVersion}`,
    `- **بيئة التشغيل:** Node ${r.meta.runtime.nodeVersion} | npm ${r.meta.runtime.npmVersion} | ${r.meta.runtime.platform}/${r.meta.runtime.arch}`,
    `- **وضع الأداة:** \`read-only\` (لا تعدّل ولا تحذف أي بيانات في قاعدة البيانات)`,
    `- **المدة الإجمالية:** ${r.meta.totalDurationMs} ms`,
    '',
    '## ملخص الحالات',
    '',
    `| PASS | FAIL | WARNING | NOT TESTED | NOT VERIFIABLE | SKIPPED |`,
    `| :---: | :---: | :---: | :---: | :---: | :---: |`,
    `| **${r.summary.counts.PASS}** | **${r.summary.counts.FAIL}** | **${r.summary.counts.WARNING}** | **${r.summary.counts['NOT TESTED']}** | **${r.summary.counts['NOT VERIFIABLE']}** | **${r.summary.counts.SKIPPED}** |`,
    '',
    '## نتائج الفحوص التفصيلية',
    '',
    '| المعرّف | القسم | الفحص | الحالة | التصنيف | الزمن (ms) | السبب / الدليل المختصر |',
    '| :--- | :--- | :--- | :---: | :--- | :---: | :--- |',
    ...r.checks.map((c) => {
      const detail = [c.reason, c.evidence].filter(Boolean).join(' — ').replace(/\|/g, '/').replace(/\n/g, ' ');
      return `| \`${c.id}\` | ${c.section} | ${c.title} | **${c.status}** | ${c.category} | ${c.durationMs} | ${detail} |`;
    }),
    '',
    `## حالة الترحيلات التفصيلية (${r.migrationRange || getMigrationRangeLabel(EXPECTED_MIGRATIONS)})`,
    '',
    ...(Array.isArray(r.migrations) ? r.migrations.map((m) => `- **${m.version} ${m.status}** — \`${m.fileName}\`${m.sha256 ? ` · \`${m.sha256.slice(0, 12)}...\`` : ''}${m.detail ? ` (${m.detail})` : ''}`) : ['- لا توجد بيانات ترحيلات.']),
    '',
    '## ملخص المشاكل حسب الأولوية (P0 / P1 / P2 / P3)',
    '',
  ];

  let anyIssue = false;
  for (const prio of ['P0', 'P1', 'P2', 'P3']) {
    const list = r.summary.issuesByPriority[prio] || [];
    if (list.length === 0) continue;
    anyIssue = true;
    lines.push(`### ${prio}`);
    for (const item of list) {
      lines.push(`- **[${item.status}] ${item.title}** (\`${item.category}\`): ${item.reason}`);
    }
    lines.push('');
  }
  if (!anyIssue) {
    lines.push('- لا توجد مشاكل مسجلة (FAIL أو WARNING) ضمن الفحوص المنفذة.');
    lines.push('');
  }

  lines.push('## ما لم يتم اختباره أو التحقق منه');
  lines.push('');
  if (r.untestedItems.length === 0) {
    lines.push('- جميع البنود تم اختبارها.');
  } else {
    for (const u of r.untestedItems) {
      lines.push(`- **[${u.status}] ${u.title}:** ${u.reason}`);
    }
  }
  lines.push('');

  lines.push('## ما يحتاج إلى إجراء يدوي');
  lines.push('');
  if (r.manualActions.length === 0) {
    lines.push('- لا توجد إجراءات يدوية مطلوبة حالياً.');
  } else {
    for (const m of r.manualActions) {
      lines.push(`- **${m.title}:** ${m.action}`);
    }
  }
  lines.push('');

  lines.push('## استعلامات التحقق القرائية الآمنة في Supabase SQL Editor (Read-Only)');
  lines.push('');
  lines.push('```sql');
  lines.push(r.sqlEditorReadOnlyQueries.join('\n\n'));
  lines.push('```');
  lines.push('');
  lines.push('> تنبيه أمان: هذا التقرير خالٍ تلقائياً من كلمات المرور ومفاتيح API وJWT وبيانات العملاء. لا تُرسل ملف `.env` أبداً.');
  lines.push('');
  return lines.join('\n');
}

const isDirectEntry = Boolean(process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url));
if (isDirectEntry) {
  runLiveDiagnostics()
    .then(({ report }) => {
      console.log('\n==============================================================');
      console.log('  MASHROUI MIN BEITI V5 — LIVE DIAGNOSTICS (READ-ONLY)');
      console.log('==============================================================');
      for (const c of report.checks) {
        console.log(`[${c.status}] ${c.title} (${c.durationMs}ms)${c.reason ? ` -> ${c.reason}` : ''}`);
      }
      console.log('\nتم حفظ التقريرين الآمنين في:');
      console.log('  - LIVE_DIAGNOSTICS_REPORT.md');
      console.log('  - LIVE_DIAGNOSTICS_REPORT.json\n');
      process.exit(report.summary.hasP0Blockers ? 1 : 0);
    })
    .catch((err) => {
      console.error('[LiveDiagnosticsError]', err?.message || err);
      process.exit(1);
    });
}
