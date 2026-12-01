// كلفة الغلاف (R2-03 §13): p95 ≤ 10ms في القاعدة، ≤ 4 صفوف و≈1KB لكل أمر. أمر فارغ بتدقيق وoutbox على حجم كبير.
import crypto from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { BULK, connect, database, ID, uid } from './harness.mjs';
import { v7 } from './ops-kit.mjs';

const p = (a, q) => a.sort((x, y) => x - y)[Math.min(a.length - 1, Math.ceil(a.length * q) - 1)];
const ms = (t) => Number(process.hrtime.bigint() - t) / 1e6;

test('perf: envelope', { timeout: 900000 }, async () => {
  const { name, su } = await database();
  await su.query(BULK);
  await su.query(`INSERT INTO app.companies (id, group_id, name, base_currency, timezone) SELECT md5('c' || i)::uuid, '${uid(1)}', 'c' || i, 'LYD', 'Africa/Tripoli' FROM generate_series(1, 10000) i;
    INSERT INTO app.operations (company_id, operation_id, type, payload_version, request_hash, actor_id, session_id, result_type, result_id, result_version)
      SELECT CASE WHEN i % 5 = 0 THEN '${ID.company(1)}'::uuid ELSE md5('c' || (i % 10000 + 1))::uuid END, app_private.new_id(), 'x.y', 1, sha256(i::text::bytea), '${ID.user(1)}', '${uid(950001)}', 'doc', gen_random_uuid(), 1 FROM generate_series(1, 1000000) i;
    INSERT INTO app.audit_events (company_id, id, actor_id, action, entity_type, entity_id, epoch)
      SELECT CASE WHEN i % 5 = 0 THEN '${ID.company(1)}'::uuid ELSE md5('c' || (i % 10000 + 1))::uuid END, app_private.new_id(), '${ID.user(1)}', 'act', 'doc', gen_random_uuid(), 1 FROM generate_series(1, 1000000) i;
    INSERT INTO app.outbox (id, company_id, topic, aggregate_key, entity_id, status, closed_at) SELECT app_private.new_id(), '${ID.company(1)}', 'mail.verify', 'k:' || i, gen_random_uuid(), 'sent', now() FROM generate_series(1, 200000) i`);
  await su.query(`INSERT INTO app.outbox_topics VALUES ('test.perf', 'retry_once', 8);
    INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, payload_keys) VALUES ('test.noop', 1, 'company', 'do_test_noop', 'pos.sell', 'payload', 'normal', '{branch}');
    SET ROLE qayd_owner;
    CREATE FUNCTION app_private.do_test_noop(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
    DECLARE v uuid := app_private.new_id();
    BEGIN
      PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'test_noop', v);
      PERFORM app_private.enqueue(app.company_id(), 'test.perf', 'doc:' || v, v, p_op);
      RETURN app_private.res('doc', v, 1);
    END $$; RESET ROLE`);
  await su.query('VACUUM ANALYZE app.operations, app.audit_events, app.outbox, app.companies');
  const size = async () => Object.fromEntries((await su.query("SELECT t, pg_total_relation_size('app.' || t) AS n FROM unnest(ARRAY['operations','audit_events','outbox']) t")).rows.map((r) => [r.t, Number(r.n)]));
  const tok = crypto.createHash('sha256').update('seed-token:u1').digest();
  const sql = "SELECT * FROM app.run_command($1, $2, $3, 'test.noop', 1, $4, NULL, NULL, NULL)";
  const payload = JSON.stringify({ branch: ID.branch(1) });
  const run = async (c, n, split) => {
    const out = [];
    const commits = [];
    for (let i = 0; i < n; i += 1) {
      if (split) await c.query('BEGIN');
      const t = process.hrtime.bigint();
      await c.query(sql, [tok, ID.company(1), v7(), payload]);
      out.push(ms(t));
      if (split) { const t2 = process.hrtime.bigint(); await c.query('COMMIT'); commits.push(ms(t2)); }
    }
    return { out, commits };
  };
  const c = await connect(name, 'qayd_app');
  await run(c, 200, true);
  const one = await run(c, 2000, true);
  const bare = [];
  for (let i = 0; i < 500; i += 1) { const t = process.hrtime.bigint(); await c.query('SELECT 1'); bare.push(ms(t)); }
  const clients = await Promise.all(Array.from({ length: 8 }, () => connect(name, 'qayd_app')));
  await Promise.all(clients.map((x) => run(x, 30, false)));
  const t = process.hrtime.bigint();
  const many = (await Promise.all(clients.map((x) => run(x, 300, false)))).flatMap((r) => r.out);
  const rate = 2400 / (ms(t) / 1000);
  // الإعادة: قراءة فقط
  const op = v7();
  await c.query(sql, [tok, ID.company(1), op, payload]);
  const again = [];
  for (let i = 0; i < 500; i += 1) { const s = process.hrtime.bigint(); await c.query(sql, [tok, ID.company(1), op, payload]); again.push(ms(s)); }
  // الحجم لكل أمر، بعد تفريغ أثر التحديث
  await su.query('VACUUM app.operations, app.audit_events, app.outbox');
  const before = await size();
  await run(c, 5000, true);
  const after = await size();
  const bytes = Object.fromEntries(Object.keys(after).map((k) => [k, Math.round((after[k] - before[k]) / 5000)]));
  const hot = (await su.query("SELECT n_tup_hot_upd::float / greatest(n_tup_upd, 1) AS r FROM pg_stat_user_tables WHERE relid = 'app.operations'::regclass")).rows[0].r;
  // الختم على مليون حدث ثم دوري
  const s1 = process.hrtime.bigint();
  await su.query('SET ROLE qayd_ops; SELECT app_private.seal_audit(); RESET ROLE');
  const sealAll = ms(s1);
  await run(c, 200, false);
  const s2 = process.hrtime.bigint();
  await su.query('SET ROLE qayd_ops; SELECT app_private.seal_audit(); RESET ROLE');
  const sealNext = ms(s2);
  const r2 = (x) => Math.round(x * 100) / 100;
  const res = { envelope_p50: r2(p(one.out, 0.5)), envelope_p95: r2(p(one.out, 0.95)), envelope_p99: r2(p(one.out, 0.99)), roundtrip_p50: r2(p(bare, 0.5)), commit_p95: r2(p(one.commits, 0.95)),
    with_commit_8_clients_p95: r2(p(many, 0.95)), commands_per_s_8_clients: Math.round(rate), replay_p95: r2(p(again, 0.95)), bytes_per_command: bytes, rows_per_command: 3, operations_hot: r2(hot), seal_1M_ms: Math.round(sealAll), seal_next_ms: Math.round(sealNext) };
  console.log(JSON.stringify(res));
  assert.ok(res.envelope_p95 <= 10, `p95 ${res.envelope_p95}`);
  // الباقي طويلاً (عملية 13 شهراً وتدقيق 24) ≤ 1KB؛ وoutbox يُحذف بعد 30 يوماً
  assert.ok(bytes.operations + bytes.audit_events <= 1024, JSON.stringify(bytes));
});
