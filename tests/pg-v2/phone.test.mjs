// R6-1 T5: الهاتف بصيغة E.164 (R6-01-PLAN §4.5، A5): كل صيغة ليبية شائعة تصير +218…، والدولي الصحيح يُقبل،
// والتكرار تحذير لا منع (قرار المالك).
import assert from 'node:assert/strict';
import test from 'node:test';
import { database, ID } from './harness.mjs';
import { must, startApp } from './app.mjs';
import { person } from './ops-kit.mjs';

const B1 = ID.branch(1);
const P = (n = 1) => `/companies/${ID.company(n)}`;

test('PH1 e164: الصيغ الليبية الشائعة واحدة، وغير الصالح NULL', async () => {
  const { su } = await database();
  const e = async (x) => (await su.query('SELECT app_private.e164($1) AS v', [x])).rows[0].v;
  for (const x of ['091 234 5678', '٠٩١٢٣٤٥٦٧٨', '00218912345678', '+218 91-234-5678', '912345678', '218912345678', '(091) 234.5678', '۰۹۱۲۳۴۵۶۷۸']) {
    assert.equal(await e(x), '+218912345678', x);
  }
  assert.equal(await e('021 444 5566'), '+218214445566'); // أرضي طرابلس 9 خانات
  assert.equal(await e('061 2223344'), '+218612223344');
  assert.equal(await e('+44 20 7946 0958'), '+442079460958'); // دولي صحيح
  for (const x of ['12345', '0812345', '+0912345678', '0902345678', '0972345678', '+218 0912345678', 'abc', '', '+1234567']) assert.equal(await e(x), null, x);
});

test('PH2 الزبون والطرف: صيغة واحدة، 422 للخطأ، والتكرار تحذير، والبحث بأي صيغة', async () => {
  const app = await startApp();
  const boss = await person(app, 'owner', { mfa: true });
  const a = must(await boss.run('customers.create', { name: 'سالم', phone: '091 234 5678', branch: B1 }), 200).body;
  assert.deepEqual(a.warnings, []);
  assert.equal(Object.keys(a.result).sort().join(), 'id,type,version');
  const b = must(await boss.run('customers.create', { name: 'سالم آخر', phone: '+218-91-234-5678', branch: B1 }), 200).body;
  assert.deepEqual(b.warnings, ['phone_duplicate']);
  const rows = (await app.su.query('SELECT pa.phone AS p, cu.phone AS c FROM app.parties pa JOIN app.customers cu ON cu.company_id = pa.company_id AND cu.party_id = pa.id WHERE pa.id = ANY ($1)', [[a.result.id, b.result.id]])).rows;
  assert.deepEqual(rows.map((r) => [r.p, r.c]), [['+218912345678', '+218912345678'], ['+218912345678', '+218912345678']]);
  assert.equal(must(await boss.run('customers.create', { name: 'خطأ', phone: '0812345', branch: B1 }), 422).body.field, 'phone');
  assert.equal(must(await boss.run('customers.create', { name: 'خطأ', phone: '+0912345678', branch: B1 }), 422).body.field, 'phone');
  for (const q of ['0912345678', '+218912345678', '٠٩١٢٣٤٥٦٧٨']) {
    assert.ok([a.result.id, b.result.id].includes(must(await boss.get(`${P()}/customer-lookup?phone=${encodeURIComponent(q)}`), 200).body.id), q);
  }
  // الطرف: الهاتف اختياري، ويحذّر إن سبقه زبون بالرقم
  const s = must(await boss.run('parties.create', { kind: 'organization', name: 'مورد', roles: ['supplier'], phone: '0912345678' }), 200).body;
  assert.deepEqual(s.warnings, ['phone_duplicate']);
  assert.deepEqual(must(await boss.run('parties.create', { kind: 'organization', name: 'مورد 2', roles: ['supplier'] }), 200).body.warnings, []);
  assert.equal(must(await boss.run('parties.create', { kind: 'person', name: 'x', roles: ['supplier'], phone: '0812345' }), 422).body.field, 'phone');
  // التعديل إلى رقم مستعمل: ينجح ويحذّر
  const c = must(await boss.run('customers.create', { name: 'ثالث', phone: '0921112222', branch: B1 }), 200).body;
  assert.deepEqual(c.warnings, []);
  assert.deepEqual(must(await boss.run('customers.update', { customer: c.result.id, name: 'ثالث', phone: '0912345678', verified: false }, { expected: 1 }), 200).body.warnings, ['phone_duplicate']);
  // الرقم نفسه في شركة أخرى: لا تحذير
  const other = await person(app, 'owner', { n: 2, mfa: true });
  assert.deepEqual(must(await other.run('customers.create', { name: 'سالم', phone: '0912345678', branch: ID.branch(2) }), 200).body.warnings, []);
});
