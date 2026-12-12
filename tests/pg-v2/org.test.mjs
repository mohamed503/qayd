// R6-1 T6: إنشاء فرع ومخزن ونقطة بيع (R6-01-PLAN §4.6): الرقم من العدّاد، والاختصار صريح أو افتراضي،
// والبيعي يُربط بفرعه، ونقطة البيع على مخزن بيعي مربوط بفرعها، والصلاحية بالنطاق، والإعادة أثر واحد.
import assert from 'node:assert/strict';
import test from 'node:test';
import { ID } from './harness.mjs';
import { must, startApp } from './app.mjs';
import { person, v7 } from './ops-kit.mjs';

const C1 = ID.company(1);
const rid = (r) => must(r, 200).body.result.id;

async function newCompany() {
  const app = await startApp();
  const founder = await person(app, null, { n: 0, mfa: true });
  const spec = { name: 'متجر فروع', currency: 'LYD', timezone: 'Africa/Tripoli', activity: { name: 'عام', sector: 'general' }, branch: { name: 'الرئيسي' }, warehouse: { name: 'المحل' } };
  const company = rid(await founder.run('org.create_company', spec));
  const run = (type, payload, opts = {}) => founder.run(type, payload, { company, ...opts });
  const row = async (table, id) => (await app.su.query(`SELECT * FROM app.${table} WHERE company_id = $1 AND id = $2`, [company, id])).rows[0];
  return { app, founder, company, run, row };
}

test('O1 فرع ⇒ 02 وB02، والاختصار المختار يُحفظ ومكرره 409، ويخدم أنشطة الشركة', async () => {
  const { app, company, run, row } = await newCompany();
  const first = (await app.su.query('SELECT code, doc_prefix FROM app.branches WHERE company_id = $1', [company])).rows;
  assert.deepEqual(first.map((b) => [b.code, b.doc_prefix]), [['01', 'B01']]);
  const b2 = await row('branches', rid(await run('org.create_branch', { name: 'بنغازي' })));
  assert.deepEqual([b2.code, b2.doc_prefix], ['02', 'B02']);
  const b3 = await row('branches', rid(await run('org.create_branch', { name: 'طرابلس', prefix: 'TRP' })));
  assert.deepEqual([b3.code, b3.doc_prefix], ['03', 'TRP']);
  must(await run('org.create_branch', { name: 'مكرر', prefix: 'TRP' }), 409);
  assert.equal(must(await run('org.create_branch', { name: 'صغير', prefix: 'trp' }), 422).body.field, 'prefix');
  assert.equal(must(await run('org.create_branch', { name: '' }), 422).body.field, 'name');
  const acts = (await app.su.query('SELECT count(*)::int AS n FROM app.branch_activities WHERE company_id = $1 AND branch_id = $2', [company, b3.id])).rows[0].n;
  assert.equal(acts, 1);
  // الفشل لا يستهلك رقماً: الفرع التالي 04
  assert.equal((await row('branches', rid(await run('org.create_branch', { name: 'مصراتة' })))).code, '04');
});

test('O2 مخزن ⇒ 002، والبيعي مربوط بفرعه، ونقطة البيع على مخزن بيعي مربوط بفرعها وحده', async () => {
  const { app, company, run, row } = await newCompany();
  const b1 = (await app.su.query('SELECT id FROM app.branches WHERE company_id = $1', [company])).rows[0].id;
  const b2 = rid(await run('org.create_branch', { name: 'الثاني' }));
  const sales = await row('warehouses', rid(await run('org.create_warehouse', { branch: b1, name: 'محل 2', kind: 'sales' })));
  const transit = await row('warehouses', rid(await run('org.create_warehouse', { branch: b1, name: 'عبور', kind: 'transit' })));
  assert.deepEqual([sales.code, transit.code, sales.home_branch_id], ['002', '003', b1]);
  const linked = async (b, w) => (await app.su.query('SELECT 1 FROM app.branch_warehouses WHERE company_id = $1 AND branch_id = $2 AND warehouse_id = $3', [company, b, w])).rowCount;
  assert.deepEqual([await linked(b1, sales.id), await linked(b1, transit.id)], [1, 0]);
  assert.equal(must(await run('org.create_warehouse', { branch: b1, name: 'x', kind: 'shop' }), 422).body.field, 'kind');
  must(await run('org.create_warehouse', { branch: v7(), name: 'x', kind: 'sales' }), 403); // فرع مجهول: الصلاحية تُفحص أولاً ولا تكشف وجوده
  // نقطة البيع
  const reg = await row('pos_registers', rid(await run('org.create_register', { branch: b1, warehouse: sales.id, name: 'كاشير 1' })));
  assert.deepEqual([reg.code, reg.branch_id, reg.default_warehouse_id], ['001', b1, sales.id]);
  assert.equal(must(await run('org.create_register', { branch: b1, warehouse: transit.id, name: 'x' }), 422).body.field, 'warehouse');
  assert.equal(must(await run('org.create_register', { branch: b2, warehouse: sales.id, name: 'x' }), 422).body.field, 'warehouse');
  assert.equal((await row('pos_registers', rid(await run('org.create_register', { branch: b1, warehouse: sales.id, name: 'كاشير 2' })))).code, '002');
});

test('O3 الصلاحية: الكاشير 403، ومدير مخازن فرع آخر 403، وقائمة نقاط البيع لمدير نقاط البيع', async () => {
  const app = await startApp();
  const boss = await person(app, 'owner', { mfa: true });
  const [B1, B2] = [ID.branch(1), ID.branch(1, 2)];
  const W1 = ID.warehouse(1);
  const cashier = await person(app, 'cashier', { mfa: true, scope: { branch: B1 } });
  must(await cashier.run('org.create_branch', { name: 'x' }), 403);
  must(await cashier.run('org.create_warehouse', { branch: B1, name: 'x', kind: 'sales' }), 403);
  const role = rid(await boss.run('roles.create', { key: 'sites', name: 'مواقع', permissions: ['warehouses.manage', 'registers.manage'], limits: [] }));
  const keeper = await person(app, role, { mfa: true, scope: { branch: B2 } });
  must(await keeper.run('org.create_warehouse', { branch: B1, name: 'x', kind: 'sales' }), 403);
  must(await keeper.run('org.create_branch', { name: 'x' }), 403);
  const w = rid(await keeper.run('org.create_warehouse', { branch: B2, name: 'مخزن الفرع 2', kind: 'sales' }));
  const r = rid(await keeper.run('org.create_register', { branch: B2, warehouse: w, name: 'كاشير الفرع 2' }));
  must(await keeper.run('org.create_register', { branch: B1, warehouse: W1, name: 'x' }), 403);
  // القائمة: نقاط بيع فرعه فقط (بلا pos.view)
  const list = must(await keeper.get(`/companies/${C1}/registers`), 200).body.items.map((x) => x.branch_id);
  assert.ok(list.includes(B2) && !list.includes(B1));
  assert.ok(list.length >= 1 && (await app.su.query('SELECT 1 FROM app.pos_registers WHERE id = $1', [r])).rowCount === 1);
});

test('O4 الإعادة بالمعرّف نفسه أثر واحد، ولكل أمر حدث تدقيق', async () => {
  const { app, company, run } = await newCompany();
  const op = v7();
  const a = must(await run('org.create_branch', { name: 'مرة' }, { op }), 200).body;
  const b = must(await run('org.create_branch', { name: 'مرة' }, { op }), 200).body;
  assert.equal(b.replayed, true);
  assert.equal(a.result.id, b.result.id);
  assert.equal((await app.su.query("SELECT count(*)::int AS n FROM app.branches WHERE company_id = $1 AND name = 'مرة'", [company])).rows[0].n, 1);
  const w = rid(await run('org.create_warehouse', { branch: a.result.id, name: 'م', kind: 'sales' }));
  const r = rid(await run('org.create_register', { branch: a.result.id, warehouse: w, name: 'ك' }));
  const ev = (await app.su.query('SELECT action, entity_id FROM app.audit_events WHERE company_id = $1 AND entity_id = ANY ($2) ORDER BY action', [company, [a.result.id, w, r]])).rows;
  assert.deepEqual(ev.map((e) => [e.action, e.entity_id]), [['branch_created', a.result.id], ['register_created', r], ['warehouse_created', w]]);
});
