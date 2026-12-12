// R6-1: الترقيم التلقائي (R6-01-PLAN §4.1، T1). نقطة واحدة (next_code) بعدّاد صف مقفول: بلا فجوة ولا تكرار ولا قفز.
import assert from 'node:assert/strict';
import test from 'node:test';
import { connect, database, fails, ID } from './harness.mjs';

const ZERO = '00000000-0000-0000-0000-000000000000';
const next = (c, company, entity, scope = ZERO, parent = null, level = 1) =>
  c.query('SELECT app_private.next_code($1, $2, $3, $4, $5::smallint) AS v', [company, entity, scope, parent, level]).then((r) => r.rows[0].v);
const last = async (su, company, entity, scope = ZERO) =>
  (await su.query('SELECT last_no::int AS n FROM app.code_counters WHERE company_id = $1 AND entity = $2 AND scope_id = $3', [company, entity, scope])).rows[0]?.n;

test('N1 مئة طلب متزامن من عشرين اتصالاً للنطاق نفسه ⇒ 1..100 بلا فجوة ولا تكرار', async () => {
  const { name, su } = await database();
  const conns = await Promise.all(Array.from({ length: 20 }, () => connect(name)));
  const got = (await Promise.all(conns.map(async (c) => {
    const out = [];
    for (let i = 0; i < 5; i += 1) {
      await c.query('BEGIN');
      out.push(await next(c, ID.company(1), 'party'));
      await new Promise((r) => setTimeout(r, Math.random() * 5)); // القفل يُمسك إلى نهاية المعاملة
      await c.query('COMMIT');
    }
    return out;
  }))).flat();
  assert.deepEqual(got.map(Number).sort((a, b) => a - b), Array.from({ length: 100 }, (_, i) => i + 1));
  assert.ok(got.every((v) => /^[0-9]{6}$/.test(v)));
  assert.equal(await last(su, ID.company(1), 'party'), 100);
});

test('N2 معاملة تأخذ رقماً ثم تفشل أو تتراجع ⇒ الرقم التالي هو نفسه', async () => {
  const { name, su } = await database();
  const c = await connect(name);
  assert.equal(await next(c, ID.company(1), 'product'), '000001');
  await c.query('BEGIN');
  assert.equal(await next(c, ID.company(1), 'product'), '000002');
  await c.query('ROLLBACK');
  await c.query('BEGIN');
  assert.equal(await next(c, ID.company(1), 'product'), '000002');
  await fails(c.query('SELECT 1 / 0'));
  await c.query('ROLLBACK');
  assert.equal(await next(c, ID.company(1), 'product'), '000002');
  assert.equal(await last(su, ID.company(1), 'product'), 2);
  // الإدراج نفسه يفشل (اسم مكرر تحت الأب نفسه) ⇒ لا رقم مستهلك
  await su.query(`INSERT INTO app.categories (company_id, id, name, depth) VALUES ('${ID.company(1)}', gen_random_uuid(), 'ملابس', 1)`);
  await fails(su.query(`INSERT INTO app.categories (company_id, id, name, depth) VALUES ('${ID.company(1)}', gen_random_uuid(), 'ملابس', 1)`), '23505');
  await su.query(`INSERT INTO app.categories (company_id, id, name, depth) VALUES ('${ID.company(1)}', gen_random_uuid(), 'أحذية', 1)`);
  assert.deepEqual((await su.query(`SELECT code FROM app.categories WHERE company_id = '${ID.company(1)}' ORDER BY code`)).rows.map((r) => r.code), ['001', '002']);
});

test('N3 امتلاء المستوى (العرض 2 بعد 99) ⇒ QDFUL، والعدّاد لم يتحرك', async () => {
  const { name, su } = await database();
  const c = await connect(name);
  for (let i = 1; i <= 99; i += 1) assert.equal(await next(c, ID.company(1), 'branch'), String(i).padStart(2, '0'));
  const err = await fails(next(c, ID.company(1), 'branch'), 'QDFUL');
  assert.equal(err.detail, 'branch');
  assert.equal(await last(su, ID.company(1), 'branch'), 99);
  // مستوى بلا عرض (أعمق من المسموح) ⇒ رفض على parent
  assert.equal((await fails(next(c, ID.company(1), 'account', ZERO, '1101001', 5), 'QDVAL')).detail, 'parent');
});

test('N4 العدّاد لا يقفز ولا يرجع ولا يُحذف ولا يبدأ من غير الصفر (حتى للمالك)، والشركتان مستقلتان', async () => {
  const { name, su } = await database();
  const c = await connect(name);
  await next(c, ID.company(1), 'warehouse');
  await next(c, ID.company(1), 'warehouse');
  for (const sql of ['UPDATE app.code_counters SET last_no = last_no + 2', 'UPDATE app.code_counters SET last_no = last_no - 1',
    'DELETE FROM app.code_counters', "UPDATE app.code_counters SET entity = 'register'",
    `INSERT INTO app.code_counters VALUES ('${ID.company(1)}', 'register', '${ZERO}', 7)`]) {
    await assert.rejects(su.query(sql), undefined, sql);
  }
  assert.equal(await last(su, ID.company(1), 'warehouse'), 2);
  assert.equal(await next(c, ID.company(2), 'warehouse'), '001');
  assert.equal(await next(c, ID.company(1), 'warehouse'), '003');
  // كل شركة نسخت العروض الافتراضية عند إنشائها
  const n = (await su.query('SELECT count(*)::int AS n FROM app.numbering_defaults')).rows[0].n;
  assert.deepEqual((await su.query('SELECT count(*)::int AS n FROM app.numbering_schemes GROUP BY company_id')).rows.map((r) => r.n), [n, n, n]);
});

test('N5 الإدراج بلا رقم يأخذ رقمه من العدّاد: شجرة الفئات وقيم الأطراف، والرقم ثابت بعدها', async () => {
  const { su } = await database();
  const c1 = ID.company(1);
  const ids = (await su.query(`INSERT INTO app.categories (company_id, id, name, depth) VALUES ('${c1}', gen_random_uuid(), 'رجالي', 1), ('${c1}', gen_random_uuid(), 'نسائي', 1) RETURNING id, code`)).rows;
  assert.deepEqual(ids.map((r) => r.code), ['001', '002']);
  const sub = (await su.query(`INSERT INTO app.categories (company_id, id, parent_id, name, depth) VALUES ('${c1}', gen_random_uuid(), $1, 'قمصان', 2), ('${c1}', gen_random_uuid(), $1, 'سراويل', 2) RETURNING code`, [ids[1].id])).rows;
  assert.deepEqual(sub.map((r) => r.code), ['002001', '002002']);
  const party = (await su.query(`INSERT INTO app.parties (company_id, id, kind, name) VALUES ('${c1}', gen_random_uuid(), 'person', 'علي') RETURNING code`)).rows[0];
  assert.equal(party.code, '000001');
  assert.equal((await fails(su.query(`UPDATE app.categories SET code = '09' WHERE company_id = '${c1}' AND id = $1`, [ids[0].id]), 'QDVAL')).detail, 'code');
  assert.equal(await last(su, c1, 'category', ids[1].id), 2);
});

test('N6 (T3) الرقم الصريح: الرقمي يُقبل إن كان التالي نفسه وإلا QDVAL، والرمز المنقول غير الرقمي (B9) يبقى ولا يمس العدّاد', async () => {
  const { su } = await database();
  const ins = (id, code) => su.query(`INSERT INTO app.branches (id, company_id, code, name, is_default) VALUES ($1, $2, $3, $4, false) RETURNING code`,
    [id, ID.company(1), code, `فرع ${id.slice(-3)}`]).then((r) => r.rows[0].code);
  const err = await fails(ins('00000000-0000-7000-8000-000000990001', '05'), 'QDVAL');
  assert.equal(err.detail, 'code');
  assert.equal(await ins('00000000-0000-7000-8000-000000990002', 'B9'), 'B9');
  assert.equal(await ins('00000000-0000-7000-8000-000000990003', '01'), '01');
  assert.equal(await ins('00000000-0000-7000-8000-000000990004', null), '02');
});
