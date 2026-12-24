import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { readMigrations, splitSqlStatements, MIGRATIONS_DIR } from '../../database/v2/migrate-files.mjs';
import { COMPANY_READS, readArgs } from '../../server/v2/authz/registry.js';

test('Migrate: يقرأ جميع الترحيلات 0001..0122 بتسلسل سليم دون أخطاء معاملة', () => {
  const list = readMigrations(MIGRATIONS_DIR);
  assert.ok(list.length >= 122, `expected >= 122 migrations, got ${list.length}`);
  const m122 = list.find((m) => m.version === 122);
  assert.ok(m122, 'migration 0122 must exist');
  assert.equal(m122.file, '0122_perf_scale.sql');
  assert.equal(m122.noTransaction, false);
  assert.match(m122.sha256, /^[a-f0-9]{64}$/);
});

test('Migrate: يكتشف التوجيه -- no-transaction ويرفض BEGIN/COMMIT الصريحة', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qayd-mig-'));
  try {
    fs.writeFileSync(
      path.join(tmp, '0001_concurrent_idx.sql'),
      '-- no-transaction\nCREATE INDEX CONCURRENTLY IF NOT EXISTS idx_a ON app.demo (id);\n',
      'utf8',
    );
    const list = readMigrations(tmp);
    assert.equal(list.length, 1);
    assert.equal(list[0].noTransaction, true);

    fs.writeFileSync(
      path.join(tmp, '0002_bad_tx.sql'),
      'BEGIN;\nSELECT 1;\nCOMMIT;\n',
      'utf8',
    );
    assert.throws(() => readMigrations(tmp), /MIGRATION_TRANSACTION_CONTROL/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Migrate: splitSqlStatements يقسّم جمل SQL بأمان مع تجاهل التعليقات وعلامات الاقتباس والدولار', () => {
  const sql = [
    '-- no-transaction',
    '/* تعليق متعدد الأسطر; لا يقسم */',
    "CREATE INDEX CONCURRENTLY idx_one ON app.t (col) WHERE note <> 'a;b';",
    'CREATE FUNCTION app.f() RETURNS text AS $$ BEGIN RETURN \'x;y\'; END $$ LANGUAGE plpgsql;',
    'DROP INDEX CONCURRENTLY IF EXISTS app.idx_old;',
  ].join('\n');
  const stmts = splitSqlStatements(sql);
  assert.equal(stmts.length, 3);
  assert.match(stmts[0], /^CREATE INDEX CONCURRENTLY idx_one/);
  assert.match(stmts[1], /^CREATE FUNCTION app\.f\(\)/);
  assert.match(stmts[2], /^DROP INDEX CONCURRENTLY IF EXISTS app\.idx_old$/);
});

test('Registry: تفعيل التصفح بالمؤشر (page: 100) على pos-shifts وunsettled-shipments', () => {
  const posShifts = COMPANY_READS['/api/v2/companies/{id}/pos-shifts'];
  assert.equal(posShifts.page, 100);
  assert.deepEqual(readArgs(posShifts), ['text', 'uuid', 'uuid']);

  const unsettled = COMPANY_READS['/api/v2/companies/{id}/unsettled-shipments'];
  assert.equal(unsettled.page, 100);
  assert.deepEqual(readArgs(unsettled), ['uuid', 'uuid']);
});

test('Router: يحسب JSON.stringify مرة واحدة فقط عند توليد ETag ويعيد استخدامه في الاستجابة', () => {
  const src = fs.readFileSync(new URL('../../server/v2/http/router.js', import.meta.url), 'utf8');
  assert.match(src, /let serialized = null;/);
  assert.match(src, /serialized = JSON\.stringify\(body\);/);
  assert.match(src, /createHash\('sha256'\)\.update\(serialized\)/);
  assert.match(src, /status === 304 \? '' : \(serialized \?\? JSON\.stringify\(body\)\)/);
  assert.doesNotMatch(src, /createHash\('sha256'\)\.update\(JSON\.stringify\(body\)\)/);
});

test('Migration 0122: تحقق بنيوي من تحسين كشف الحساب والفهرس المغطي والتصفح بالمؤشر والصلاحيات', () => {
  const sql = fs.readFileSync(new URL('../../database/v2/migrations/0122_perf_scale.sql', import.meta.url), 'utf8');
  assert.match(sql, /^SET LOCAL ROLE qayd_owner;/m);
  assert.match(sql, /CREATE OR REPLACE FUNCTION app\.report_account_statement\(/);
  assert.match(sql, /v_base numeric\(18,3\);/);
  assert.match(sql, /WITH page_lines AS \(/);
  assert.match(sql, /LIMIT 201/);
  assert.match(sql, /CREATE INDEX ai_audit_log_day_idx\s+ON app\.ai_audit_log \(company_id, created_at\)\s+INCLUDE \(tokens_in, tokens_out\);/);
  assert.match(sql, /CREATE FUNCTION app\.list_pos_shifts\(p_status text DEFAULT NULL, p_register uuid DEFAULT NULL, p_after uuid DEFAULT NULL\)/);
  assert.match(sql, /RETURNS TABLE \(id uuid, shift jsonb, branch_id uuid, register_name text\)/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION app\.list_pos_shifts\(text, uuid, uuid\) TO qayd_app;/);
  assert.match(sql, /CREATE FUNCTION app\.list_unsettled_shipments\(p_courier uuid, p_after uuid DEFAULT NULL\)/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION app\.list_unsettled_shipments\(uuid, uuid\) TO qayd_app;/);
  // جميع الدوال في 0122 محمية بـ SECURITY DEFINER و search_path مقفل
  const definerCount = (sql.match(/SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp/g) || []).length;
  assert.equal(definerCount, 3);
});
