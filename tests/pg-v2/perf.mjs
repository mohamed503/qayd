// npm run perf:pg2 — كلفة السياق الموقّع مقابل SET LOCAL غير موقّع على 10 آلاف شركة (R3-01 §10).
import { performance } from 'node:perf_hooks';
import os from 'node:os';
import { BULK, connect, database, pool, token, uid, ID } from './harness.mjs';

const { name, su } = await database({ direct: true });
await su.query(BULK);
await su.query(`
  INSERT INTO app.companies (id, group_id, name, base_currency, timezone) SELECT md5('c' || i)::uuid, '${uid(1)}', 'c' || i, 'LYD', 'Africa/Tripoli' FROM generate_series(1, 10000) i;
  INSERT INTO app.branches (id, company_id, code, name) SELECT md5('b' || i || '-' || j)::uuid, md5('c' || i)::uuid, 'B' || j, 'x' FROM generate_series(1, 10000) i, generate_series(1, 5) j;
  INSERT INTO app.branches (id, company_id, code, name) SELECT md5('p' || j)::uuid, '${ID.company(1)}', 'P' || j, 'x' FROM generate_series(1, 200) j;
  INSERT INTO app.users (id, display_name) SELECT md5('u' || i)::uuid, 'u' FROM generate_series(1, 30000) i;
  INSERT INTO app.company_memberships (id, company_id, user_id) SELECT md5('m' || i)::uuid, md5('c' || (i % 10000 + 1))::uuid, md5('u' || i)::uuid FROM generate_series(1, 30000) i;
  INSERT INTO app.sessions (id, user_id, token_hash, pending_mfa, expires_at) SELECT md5('s' || i)::uuid, md5('u' || (i % 30000 + 1))::uuid, sha256(('s' || i)::bytea), false, now() + interval '7 days' FROM generate_series(1, 100000) i;
  CREATE TABLE app.bench_branches AS SELECT * FROM app.branches;
  CREATE INDEX ON app.bench_branches (company_id, lower(code));
  CREATE FUNCTION app.bench_company() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.cid', true), '')::uuid $$;
  ALTER TABLE app.bench_branches ENABLE ROW LEVEL SECURITY;
  CREATE POLICY p ON app.bench_branches TO qayd_app USING (company_id = (SELECT app.bench_company()));
  GRANT SELECT ON app.bench_branches TO qayd_app`);
await su.query('VACUUM ANALYZE');

const page = (t) => ({ name: `page_${t}`, text: `SELECT id, code, name, status FROM app.${t} WHERE lower(code) > $1 ORDER BY company_id, lower(code) LIMIT 100`, values: [''] });
const variants = {
  signed: async (c) => {
    await c.query('BEGIN');
    await c.query({ name: 'ctx', text: 'SELECT * FROM app.begin_context($1, $2)', values: [token('u1'), ID.company(1)] });
    const r = await c.query(page('branches'));
    await c.query('COMMIT');
    return r.rowCount;
  },
  setLocal: async (c) => {
    await c.query('BEGIN');
    await c.query({ name: 'plain', text: "SELECT set_config('app.cid', $1, true)", values: [ID.company(1)] });
    const r = await c.query(page('bench_branches'));
    await c.query('COMMIT');
    return r.rowCount;
  },
};
const pct = (a, q) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * q))];

async function measure(fn, clients, total) {
  const p = pool(name, { max: clients });
  const times = [];
  let left = total;
  await Promise.all(Array.from({ length: clients }, async () => {
    const c = await p.connect();
    for (let i = 0; i < 50; i += 1) await fn(c);
    while (left-- > 0) {
      const t = performance.now();
      if (await fn(c) !== 100) throw new Error('wrong page');
      times.push(performance.now() - t);
    }
    c.release();
  }));
  await p.end();
  return { p50: +pct(times, 0.5).toFixed(3), p95: +pct(times, 0.95).toFixed(3) };
}

const out = { pg: (await su.query('SHOW server_version')).rows[0].server_version, cpus: os.cpus().length, page: {} };
for (const clients of [1, 16]) {
  for (let round = 1; round <= 2; round += 1) {
    for (const [k, fn] of Object.entries(variants)) out.page[`${k}_c${clients}_r${round}`] = await measure(fn, clients, 4000);
  }
}

// زمن begin_context داخل القاعدة (وقت التنفيذ لا الرحلة)
const app = await connect(name, 'qayd_app');
const inDb = [];
for (let i = 0; i < 2050; i += 1) {
  await app.query('BEGIN');
  const { rows } = await app.query(`EXPLAIN (ANALYZE, FORMAT JSON) SELECT * FROM app.begin_context('\\x${token('u1').toString('hex')}', '${ID.company(1)}')`);
  if (i >= 50) inDb.push(rows[0]['QUERY PLAN'][0]['Execution Time']);
  await app.query('ROLLBACK');
}
out.beginContextInDbMs = { p50: pct(inDb, 0.5), p95: pct(inDb, 0.95), n: inDb.length };
const extra = [1, 2].map((r) => +(out.page[`signed_c1_r${r}`].p50 - out.page[`setLocal_c1_r${r}`].p50).toFixed(3));
out.pageExtraMs_c1_p50 = extra;
out.targets = { beginContextP95le2ms: out.beginContextInDbMs.p95 <= 2, pageExtraLe0_6ms: extra.every((x) => x <= 0.6) };
console.log(JSON.stringify(out, null, 2));
process.exit(Object.values(out.targets).every(Boolean) ? 0 : 1);
