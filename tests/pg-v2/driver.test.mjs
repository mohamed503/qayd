import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { ContextDeniedError, withCompanyContext } from '../../server/v2/db/context.js';
import { connect, count, database, fails, pool, token, uid, ID } from './harness.mjs';

const ids = async (c) => (await c.query('SELECT DISTINCT company_id AS c FROM app.branches')).rows.map((r) => r.c);

test('T13 شركتان متشابكتان بلا تسرب، ولا سياق بعد خطأ أو انقطاع', async () => {
  const { name, su } = await database({ direct: true });
  for (const max of [1, 4]) {
    const p = pool(name, { max });
    const jobs = Array.from({ length: 200 }, (_, i) => {
      const companyId = ID.company((i % 2) + 1);
      const boom = i % 7 === 0;
      return withCompanyContext(p, { token: token('u1'), companyId, readOnly: i % 3 === 0 }, async (c, ctx) => {
        assert.equal(ctx.userId, ID.user(1));
        assert.deepEqual(await ids(c), [companyId]);
        if (boom) throw new Error('boom');
        return i;
      }).then((v) => v, (e) => { assert.equal(e.message, 'boom'); return 'boom'; });
    });
    const out = await Promise.all(jobs);
    assert.equal(out.filter((x) => x === 'boom').length, 29);
    const raw = await p.query("SELECT count(*)::int AS n, current_setting('app.ctx', true) AS c FROM app.branches");
    assert.equal(raw.rows[0].n, 0);
    assert.ok(!raw.rows[0].c);
    // خطأ SQL ابتلعه العمل: لا نجاح كاذب
    await assert.rejects(withCompanyContext(p, { token: token('u1'), companyId: ID.company(1) }, async (c) => { await c.query('SELECT 1/0').catch(() => {}); }), /TRANSACTION_ABORTED/);
    // قطع الاتصال في منتصف المعاملة
    await assert.rejects(withCompanyContext(p, { token: token('u1'), companyId: ID.company(1) }, async (c) => {
      const { rows } = await c.query('SELECT pg_backend_pid() AS pid');
      await su.query('SELECT pg_terminate_backend($1)', [rows[0].pid]);
      await c.query('SELECT 1');
    }));
    assert.deepEqual(await withCompanyContext(p, { token: token('u1'), companyId: ID.company(2) }, ids), [ID.company(2)]);
    for (const bad of [{ token: 'x', companyId: ID.company(1) }, { token: token('u1'), companyId: "x' OR 1=1" }, { token: token('u2'), companyId: ID.company(2) }, { token: token('u1') }]) {
      await assert.rejects(withCompanyContext(p, bad, () => assert.fail('must not run')), ContextDeniedError);
    }
    assert.equal(p.totalCount - p.idleCount, 0, 'no leaked clients');
  }
});

test('T18 الرمز لا يظهر في سجل القاعدة، والكاشف نفسه يعمل', async () => {
  const { name, su } = await database({ direct: true });
  const t = token('u1');
  const forms = (b) => [b.toString('hex'), b.toString('base64'), b.toString('latin1')];
  const seen = (b) => { const log = fs.readFileSync(process.env.PGV2_LOG, 'latin1'); return forms(b).some((f) => log.includes(f)); };
  await su.query(`ALTER ROLE qayd_app IN DATABASE ${name} SET log_min_duration_statement = 0`);
  const app = await connect(name, 'qayd_app');
  await app.query('SELECT * FROM app.begin_context($1, $2)', [t, ID.company(1)]);
  await fails(app.query('SELECT * FROM app.begin_context($1, $2)', [t, uid(5)]), '28000');
  await app.query("SELECT 'log-marker-t18'");
  await new Promise((r) => setTimeout(r, 200));
  const log = fs.readFileSync(process.env.PGV2_LOG, 'utf8');
  assert.match(log, /log-marker-t18/);
  assert.match(log, /app\.begin_context\(\$1, \$2\)/);
  assert.ok(!seen(t), 'token leaked');
  // ضابط: بلا إعداد الدور يتسرب فعلاً، فالكاشف صالح
  await su.query(`ALTER ROLE qayd_app IN DATABASE ${name} SET log_parameter_max_length = -1`);
  const leaky = await connect(name, 'qayd_app');
  const other = token('u2');
  await leaky.query('SELECT * FROM app.begin_context($1, $2)', [other, ID.company(1)]);
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(seen(other), 'detector must see a leak when logging is on');
});

test('T19 نصوص الحقن بيانات لا أوامر', async () => {
  const { name, su } = await database({ direct: true });
  const evil = ["'; DROP TABLE app.branches; --", "' OR '1'='1", '$1; SELECT 1', '\\x00', '"quoted"', "Robert'); DELETE FROM app.companies;--", '|v1|1|', '${7*7}'];
  let i = 0;
  for (const text of evil) {
    i += 1;
    for (const [t, extra] of [['branches', ''], ['activities', ', sector_key']]) {
      await su.query(`INSERT INTO app.${t} (id, company_id, code, name${extra}) VALUES ($1, $2, $3, $4${extra ? ", 'shop'" : ''})`,
        [uid(400000 + i * 10 + (extra ? 1 : 0)), ID.company(1), text.slice(0, 32).trim(), text]);
    }
  }
  const p = pool(name);
  const got = await withCompanyContext(p, { token: token('u1'), companyId: ID.company(1) }, async (c) => {
    const out = [];
    for (const text of evil) out.push((await c.query('SELECT name FROM app.branches WHERE name = $1', [text])).rows[0]?.name);
    return out;
  });
  assert.deepEqual(got, evil);
  assert.equal(await count(su, 'companies'), 3);
  for (const text of evil) {
    await assert.rejects(withCompanyContext(p, { token: token('u1'), companyId: text }, () => {}), ContextDeniedError);
    await assert.rejects(withCompanyContext(p, { token: Buffer.from(text.padEnd(32).slice(0, 32), 'latin1'), companyId: ID.company(1) }, () => {}), ContextDeniedError);
  }
});

test('T27 الخادم الحالي لا يصل إلى v2 ولا pg', () => {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const seen = new Set();
  const walk = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    const src = fs.readFileSync(file, 'utf8');
    for (const [, spec] of src.matchAll(/(?:from\s+|import\s*\(\s*|import\s+|require\s*\(\s*)['"]([^'"]+)['"]/g)) {
      assert.ok(spec !== 'pg' && !spec.startsWith('pg/'), `${file} -> ${spec}`);
      if (!spec.startsWith('.')) continue;
      const target = path.resolve(path.dirname(file), spec);
      assert.ok(!target.startsWith(path.join(root, 'server', 'v2')) && !target.startsWith(path.join(root, 'database')), `${file} -> ${spec}`);
      if (fs.existsSync(target) && fs.statSync(target).isFile()) walk(target);
    }
  };
  walk(path.join(root, 'server', 'index.js'));
  assert.ok(seen.size > 5, `${seen.size} files walked`);
});
