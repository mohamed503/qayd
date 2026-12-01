import assert from 'node:assert/strict';
import test from 'node:test';
import { connect, database, fails, uid, ID } from './harness.mjs';

const FKS = `SELECT c.conname AS name, c.conrelid::regclass::text AS src, c.confrelid::regclass::text AS dst,
  c.confdeltype AS del, c.confupdtype AS upd,
  (SELECT array_agg(a.attname::text ORDER BY k.i) FROM unnest(c.conkey) WITH ORDINALITY k(n, i) JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.n) AS cols,
  (SELECT array_agg(a.attname::text ORDER BY k.i) FROM unnest(c.confkey) WITH ORDINALITY k(n, i) JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.n) AS refs
  FROM pg_constraint c WHERE c.contype = 'f' AND c.connamespace = 'app'::regnamespace ORDER BY 1`;

async function insertCopy(su, table, row) {
  const gen = await su.query('SELECT attname FROM pg_attribute WHERE attrelid = $1::regclass AND attgenerated <> $2', [table, '']);
  for (const g of gen.rows) delete row[g.attname];
  const keys = Object.keys(row);
  return su.query(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(',')})`, keys.map((k) => row[k]));
}

test('T7 كل مفتاح أجنبي يرفض صف شركة أخرى', async () => {
  const { su } = await database();
  const fks = (await su.query(FKS)).rows;
  assert.equal(fks.length, 11);
  const pick = async (t, n) => (await su.query(
    `SELECT * FROM ${t} WHERE ${t === 'app.companies' ? 'id' : t === 'app.company_groups' ? '$1::uuid IS NOT NULL OR id' : 'company_id'} = $1 ORDER BY 1, 2 LIMIT 1`, [ID.company(n)])).rows[0];
  let k = 0;
  let crossed = 0;
  for (const fk of fks) {
    k += 1;
    const row = await pick(fk.src, 1);
    const foreign = fk.dst === 'app.company_groups' ? null : await pick(fk.dst, 2);
    if ('id' in row) row.id = uid(700000 + k);
    if ('code' in row) row.code = `X${k}`;
    if ('is_default' in row) row.is_default = false;
    if (fk.cols.length === 1) {
      assert.ok(['app.companies', 'app.company_groups'].includes(fk.dst), fk.name);
      row[fk.cols[0]] = uid(799999);
    } else {
      assert.equal(fk.cols[0], 'company_id', fk.name);
      assert.equal(fk.refs[0], 'company_id', fk.name);
      fk.cols.forEach((c, i) => { if (i > 0 && c !== 'sellable') row[c] = foreign[fk.refs[i]]; });
      crossed += 1;
    }
    await fails(insertCopy(su, fk.src, row), '23503', fk.name);
  }
  assert.equal(crossed, 6);
  // ضابط: النسخة السليمة تُقبل
  const good = await pick('app.warehouses', 1);
  await insertCopy(su, 'app.warehouses', { ...good, id: uid(798000), code: 'OK' });
});

test('T21 لا حذف لمن له تابع، ولا CASCADE، ولكل FK فهرس', async () => {
  const { su } = await database();
  const fks = (await su.query(FKS)).rows;
  assert.ok(fks.every((f) => f.del === 'r' && f.upd === 'r'));
  for (const [t, id] of [['company_groups', uid(1)], ['companies', ID.company(1)], ['branches', ID.branch(1)], ['activities', ID.activity(1)], ['warehouses', ID.warehouse(1)]]) {
    const err = await fails(su.query(`DELETE FROM app.${t} WHERE id = $1`, [id]));
    assert.ok(['23503', '23001'].includes(err.code), err.code);
  }
  await fails(su.query('DELETE FROM app.branch_warehouses WHERE warehouse_id = $1', [ID.warehouse(1)]));
  await su.query('DELETE FROM app.activities WHERE id = $1', [ID.activity(1, 2)]); // بلا تابع: ضابط
  const idx = (await su.query(`SELECT i.indrelid::regclass::text AS t, (SELECT array_agg(a.attname::text ORDER BY k.i)
    FROM unnest(i.indkey::int2[]) WITH ORDINALITY k(n, i) LEFT JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.n) AS cols
    FROM pg_index i WHERE i.indpred IS NULL AND i.indrelid IN (SELECT oid FROM pg_class WHERE relnamespace = 'app'::regnamespace)`)).rows;
  for (const f of fks) {
    const lead = (cols) => [...cols.slice(0, f.cols.length)].sort().join() === [...f.cols].sort().join();
    assert.ok(idx.some((x) => x.t === f.src && lead(x.cols)), `index for ${f.name}`);
  }
});

test('T22 قيود كل جدول', async () => {
  const { su } = await database();
  const c1 = ID.company(1);
  const branch = (id, o = {}) => {
    const r = { company_id: c1, code: `Z${id}`, name: 'ف', status: 'active', is_default: false, ...o };
    return su.query('INSERT INTO app.branches (id, company_id, code, name, status, is_default) VALUES ($1,$2,$3,$4,$5,$6)', [uid(id), r.company_id, r.code, r.name, r.status, r.is_default]);
  };
  await fails(branch(600001, { is_default: true }), '23505', 'branches_one_default');
  await su.query('UPDATE app.branches SET is_default = false WHERE id = $1', [ID.branch(1)]);
  await fails(branch(600002, { is_default: true, status: 'inactive' }), '23514');
  await fails(branch(600003, { code: 'b1' }), '23505', 'branches_code_key');
  await branch(600004, { code: 'SAME' });
  await branch(600005, { code: 'SAME', company_id: ID.company(2) });
  await fails(branch(600006, { status: 'deleted' }), '23514');
  for (const name of ['', ' x', 'x '.repeat(1), 'ا'.repeat(121)]) await fails(branch(600007, { name }), '23514');
  await fails(branch(600008, { code: 'c'.repeat(33) }), '23514');
  await fails(su.query('INSERT INTO app.branches (company_id, code, name) VALUES ($1, $2, $3)', [c1, 'NOID', 'x']), '23502');

  const company = (o) => {
    const r = { status: 'active', cur: 'LYD', tz: 'Africa/Tripoli', ...o };
    return su.query('INSERT INTO app.companies (id, group_id, name, status, base_currency, timezone) VALUES ($1,$2,$3,$4,$5,$6)', [uid(610000), uid(1), 'ش', r.status, r.cur, r.tz]);
  };
  await fails(company({ status: 'trial' }), '23514');
  await fails(company({ cur: 'lyd' }), '23514');
  for (const tz of ['Africa/Nowhere', 'UTC+3', 'Foo/Bar+3', 'ABC3', '+03', 'Etc/GMT+99', 'Etc/GMT-15', '']) await fails(company({ tz }), '23514');
  await company({});
  for (const tz of ['UTC', 'America/Port-au-Prince', 'America/Argentina/Buenos_Aires', 'Etc/GMT+12', 'Etc/GMT-14']) await su.query('UPDATE app.companies SET timezone = $2 WHERE id = $1', [uid(610000), tz]);
  await fails(su.query("UPDATE app.companies SET timezone = 'x' WHERE id = $1", [uid(610000)]), '23514');

  await fails(su.query("UPDATE app.warehouses SET kind = 'shop' WHERE id = $1", [ID.warehouse(1, 4)]), '23514');
  await fails(su.query("UPDATE app.warehouses SET kind = 'damaged' WHERE id = $1", [ID.warehouse(1, 1)]));
  await fails(su.query('UPDATE app.warehouses SET is_sellable = true WHERE id = $1', [ID.warehouse(1, 4)]), '428C9');
  const serve = (w, sellable = true) => su.query('INSERT INTO app.branch_warehouses (company_id, branch_id, warehouse_id, sellable) VALUES ($1,$2,$3,$4)', [c1, ID.branch(1), w, sellable]);
  await fails(serve(ID.warehouse(1, 4)), '23503');
  await fails(serve(ID.warehouse(1, 4), false), '23514');
  await serve(ID.warehouse(1, 3));
  await fails(su.query('UPDATE app.branch_warehouses SET priority = 1001 WHERE company_id = $1', [c1]), '23514');
  await fails(su.query('UPDATE app.pos_registers SET default_warehouse_id = $2 WHERE id = $1', [ID.register(1), ID.warehouse(1, 2)]), '23503');
  await fails(su.query("UPDATE app.activities SET sector_key = 'Big Shop' WHERE id = $1", [ID.activity(1)]), '23514');

  for (const t of ['activities', 'branches', 'warehouses', 'pos_registers']) {
    await fails(su.query(`UPDATE app.${t} SET company_id = $1 WHERE company_id = $2`, [ID.company(2), c1]), '23514');
    await fails(su.query(`UPDATE app.${t} SET id = gen_random_uuid() WHERE company_id = $1`, [c1]), '23514');
  }
  await fails(su.query('UPDATE app.branch_activities SET activity_id = $1 WHERE company_id = $2', [ID.activity(1, 2), c1]), '23514');
  await fails(su.query("UPDATE app.companies SET created_at = now() - interval '1 year' WHERE id = $1", [c1]), '23514');
  await su.query("UPDATE app.branches SET name = 'جديد', version = 99, updated_at = '2000-01-01' WHERE id = $1", [ID.branch(1)]);
  const v = await su.query("SELECT version, updated_at > now() - interval '1 minute' AS fresh FROM app.branches WHERE id = $1", [ID.branch(1)]);
  assert.deepEqual(v.rows[0], { version: 3, fresh: true });
});

test('T23 سباقان: افتراضيان، وربط مخزن مع تحويل نوعه', async () => {
  const { name, su } = await database();
  const [a, b] = [await connect(name), await connect(name)];
  await su.query('UPDATE app.branches SET is_default = false WHERE company_id = $1', [ID.company(1)]);
  await Promise.all([a, b].map((c) => c.query('BEGIN')));
  const race = async (first, second, code) => {
    await first();
    const late = second().then(() => null, (e) => e);
    await new Promise((r) => setTimeout(r, 150));
    await a.query('COMMIT');
    const err = await late;
    assert.ok(err && code.includes(err.code), `${err?.code}`);
    await b.query('ROLLBACK');
  };
  await race(
    () => a.query('UPDATE app.branches SET is_default = true WHERE id = $1', [ID.branch(1, 1)]),
    () => b.query('UPDATE app.branches SET is_default = true WHERE id = $1', [ID.branch(1, 2)]), ['23505']);
  assert.equal((await su.query('SELECT count(*)::int AS n FROM app.branches WHERE is_default AND company_id = $1', [ID.company(1)])).rows[0].n, 1);

  await Promise.all([a, b].map((c) => c.query('BEGIN')));
  await race(
    () => a.query('INSERT INTO app.branch_warehouses (company_id, branch_id, warehouse_id) VALUES ($1,$2,$3)', [ID.company(1), ID.branch(1), ID.warehouse(1, 3)]),
    () => b.query("UPDATE app.warehouses SET kind = 'quarantine' WHERE id = $1", [ID.warehouse(1, 3)]), ['23503', '23001']);
  // الترتيب المعاكس: التحويل أولاً فيُرفض الربط
  await Promise.all([a, b].map((c) => c.query('BEGIN')));
  await race(
    () => a.query("UPDATE app.warehouses SET kind = 'quarantine' WHERE id = $1", [ID.warehouse(2, 3)]),
    () => b.query('INSERT INTO app.branch_warehouses (company_id, branch_id, warehouse_id) VALUES ($1,$2,$3)', [ID.company(2), ID.branch(2), ID.warehouse(2, 3)]), ['23503']);
});
