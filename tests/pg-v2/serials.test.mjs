// السيريال وIMEI والتكلفة المحددة وGS1 (R4-05B §7: N1–N8؛ R2-02 §12: 23، 24، 31).
import assert from 'node:assert/strict';
import test from 'node:test';
import { connect, ID, token } from './harness.mjs';
import { must, startApp } from './app.mjs';
import { person, v7 } from './ops-kit.mjs';

const C1 = ID.company(1);
const P = (n = 1) => `/companies/${ID.company(n)}`;
const B1 = ID.branch(1);
const W1 = ID.warehouse(1);
const W2 = ID.warehouse(1, 2);

// IMEI-15 صالحة بـ Luhn (حاسبة بسيطة)
function validImei(prefix14) {
  let s = 0;
  for (let i = 0; i < 14; i += 1) {
    let d = Number(prefix14[i]);
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    s += d;
  }
  return prefix14 + String((10 - (s % 10)) % 10);
}

async function shop() {
  const app = await startApp();
  const boss = await person(app, 'owner', { mfa: true });
  const make = async (name = 'هاتف', { valuation = 'wac', condition = 'new', track_lot = false, track_expiry = false } = {}) => {
    const prod = must(await boss.run('catalog.create_product', {
      kind: 'goods', name, unit: 'جهاز', activity: ID.activity(1), price: 1000, options: [], variants: [{ values: [] }],
      tracking: { track_serial: true, track_lot, track_expiry, valuation, condition },
    }), 200).body.result.id;
    const v = (await app.su.query('SELECT id FROM app.product_variants WHERE product_id = $1', [prod])).rows[0].id;
    return { prod, v };
  };
  const apply = async (type, lines) => {
    const c = await connect(app.name);
    await c.query('BEGIN');
    try {
      await c.query('SELECT * FROM app.begin_context($1, $2)', [token('u1'), C1]);
      const d = v7();
      const res = (await c.query('SELECT app_private.stock_apply($1, $2, false, $3) AS r', [d, type, JSON.stringify(lines)])).rows[0].r;
      await c.query('SELECT app_private.stock_document($1, $2, $3, $4, NULL)', [d, type, B1, v7()]);
      await c.query('COMMIT');
      return res;
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      await c.end();
    }
  };
  const bal = async (v, w = W1) => (await app.su.query('SELECT on_hand::float8 AS q, value::float8 AS v, held_at IS NOT NULL AS held FROM app.stock_balances WHERE warehouse_id = $1 AND variant_id = $2', [w, v])).rows[0];
  return { app, boss, make, apply, bal };
}
const no500 = (app) => assert.equal(app.logs.filter((l) => l.status === 500).length, 0);

test('N1 IMEI بـLuhn خاطئ ⇒ 422، والتجاوز بصلاحية وسبب، وIMEI مزدوج بقيمتين فريدتين', async () => {
  const { app, boss, make } = await shop();
  const { v } = await make('آيفون');
  const im1 = validImei('35693803564380');
  const im2 = validImei('35693803564381');
  const badImei = im1.slice(0, 14) + String((Number(im1[14]) + 1) % 10);
  // Luhn خاطئ ⇒ 422
  must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: v, qty: 1, cost: 500, serials: [{ imei1: badImei }] }] }), 422);
  // التجاوز بلا صلاحية stock.lot_override (موظف يملك inventory.adjust فقط) ⇒ 403
  const adjOnly = await person(app, await (async () => {
    const r = must(await boss.run('roles.create', { key: 'adj_only', name: 'تسوية', permissions: ['inventory.adjust'], limits: [] }), 200).body.result.id;
    return r;
  })(), { mfa: true });
  must(await adjOnly.run('stock.open', { warehouse: W1, lines: [{ variant: v, qty: 1, cost: 500, serials: [{ imei1: badImei, imei_override: true, reason: 'رقم مطبوع خاطئ' }] }] }), 403);
  // التجاوز بصلاحية وسبب (المالك) ينجح
  must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: v, qty: 1, cost: 500, serials: [{ imei1: badImei, imei_override: true, reason: 'رقم مطبوع خاطئ' }] }] }), 200);
  // هاتف بـIMEI مزدوج: القيمتان فريدتان وتُبحثان بـ serial-lookup
  must(await boss.run('stock.adjust', { warehouse: W1, lines: [{ variant: v, qty: 1, cost: 500, serials: [{ imei1: im1, imei2: im2 }] }], reason: 'وارد' }), 200);
  const f1 = must(await boss.get(`${P()}/serial-lookup?value=${im1}`), 200).body;
  const f2 = must(await boss.get(`${P()}/serial-lookup?value=${im2}`), 200).body;
  assert.equal(f1.id, f2.id);
  assert.equal(f1.identifiers.length, 2);
  // تكرار im2 لهاتف آخر ⇒ 409
  must(await boss.run('stock.adjust', { warehouse: W1, lines: [{ variant: v, qty: 1, cost: 500, serials: [{ imei1: im2 }] }], reason: 'مكرر' }), 409);
  // نفس القيمة في imei1 وimei2 للهاتف نفسه ⇒ 409 (قيد UNIQUE)
  const im3 = validImei('35693803564382');
  must(await boss.run('stock.adjust', { warehouse: W1, lines: [{ variant: v, qty: 1, cost: 500, serials: [{ imei1: im3, imei2: im3 }] }], reason: 'مكرر ذاتي' }), 409);
  no500(app);
});

test('N2 IMEI واحد من كاشيرين متزامنين ⇒ واحد ينجح والآخر 409، واستلامه مرتين ⇒ 409', async () => {
  const { app, boss, make, apply } = await shop();
  const { v } = await make('سامسونج');
  const im = validImei('49015420323751');
  must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: v, qty: 1, cost: 700, serials: [{ imei1: im }] }] }), 200);
  // استلامه مرتين وهو في المخزن ⇒ 409 SERIAL_IN_STOCK
  must(await boss.run('stock.adjust', { warehouse: W1, lines: [{ variant: v, qty: 1, cost: 700, serials: [{ imei1: im }] }], reason: 'مكرر' }), 409);
  // إثبات قفل serial_units في الصادر + بيع متزامن من كاشيرين ⇒ واحد ينجح والآخر 409
  const [s1, s2] = await Promise.allSettled([
    apply('sale', [{ warehouse: W1, variant: v, qty: -1, serials: [im] }]),
    apply('sale', [{ warehouse: W1, variant: v, qty: -1, serials: [im] }]),
  ]);
  assert.equal([s1, s2].filter((x) => x.status === 'fulfilled').length, 1);
  assert.equal([s1, s2].filter((x) => x.status === 'rejected').length, 1);
  no500(app);
});

test('N3 بيع ← رجوع ← إعادة بيع لنفس القطعة: سجل واحد وhistory يُظهر الحركات الثلاث', async () => {
  const { app, boss, make, apply } = await shop();
  const { v } = await make('شاومي');
  const sn = 'SN-CYCLE-001';
  must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: v, qty: 1, cost: 400, serials: [{ sn }] }] }), 200);
  const unit = must(await boss.get(`${P()}/serial-lookup?value=${sn}`), 200).body;
  // بيع
  await apply('sale', [{ warehouse: W1, variant: v, qty: -1, serials: [sn] }]);
  assert.equal(must(await boss.get(`${P()}/serial-lookup?value=${sn}`), 200).body.disposition, 'sold');
  // رجوع (sale_return)
  await apply('sale_return', [{ warehouse: W1, variant: v, qty: 1, value: 400, serials: [{ sn }] }]);
  assert.equal(must(await boss.get(`${P()}/serial-lookup?value=${sn}`), 200).body.disposition, 'stock');
  // إعادة بيع
  await apply('sale', [{ warehouse: W1, variant: v, qty: -1, serials: [sn] }]);
  // سجل واحد فقط في serial_units و4 حركات في history (افتتاحي + بيع + رجوع + إعادة بيع)
  assert.equal((await app.su.query('SELECT count(*)::int AS n FROM app.serial_units WHERE variant_id = $1', [v])).rows[0].n, 1);
  const hist = must(await boss.get(`${P()}/serials/${unit.id}/history`), 200).body;
  assert.deepEqual(hist.history.map((h) => h.type), ['opening', 'sale', 'sale_return', 'sale']);
  no500(app);
});

test('N4 هاتفان مستعملان specific بـ800 و1200: صادر الأول قيمته -800 بالضبط والرصيد الباقي 1200', async () => {
  const { app, boss, make, apply, bal } = await shop();
  const { v } = await make('آيفون مستعمل', { valuation: 'specific', condition: 'used' });
  must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: v, qty: 2, cost: 1000, serials: [
    { sn: 'USED-800', unit_cost: 800 },
    { sn: 'USED-1200', unit_cost: 1200 },
  ] }] }), 200);
  assert.deepEqual(await bal(v), { q: 2, v: 2000, held: false });
  // بيع الأول (800): قيمة الصادر = -800 بالضبط (لا -1000 بالمتوسط)، والباقي = 1200
  const out = await apply('sale', [{ warehouse: W1, variant: v, qty: -1, serials: ['USED-800'] }]);
  assert.equal(out[0].value, -800);
  assert.deepEqual(await bal(v), { q: 1, v: 1200, held: false });
  no500(app);
});

test('N5 WAC بسيريال: القيمة بالمتوسط والسيريال تفصيل فقط', async () => {
  const { app, boss, make, apply, bal } = await shop();
  const { v } = await make('راوتر', { valuation: 'wac' });
  must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: v, qty: 1, cost: 100, serials: [{ sn: 'R-1' }] }] }), 200);
  must(await boss.run('stock.adjust', { warehouse: W1, lines: [{ variant: v, qty: 1, cost: 200, serials: [{ sn: 'R-2' }] }], reason: 'وارد' }), 200);
  const out = await apply('sale', [{ warehouse: W1, variant: v, qty: -1, serials: ['R-1'] }]);
  assert.equal(out[0].value, -150); // المتوسط (300/2)
  assert.deepEqual(await bal(v), { q: 1, v: 150, held: false });
  assert.equal(must(await boss.get(`${P()}/serials?warehouse=${W1}&variant=${v}`), 200).body.items.length, 1);
  no500(app);
});

test('N6 صادر بلا serials ⇒ 422، قطعة من مخزن آخر ⇒ 409، وقطعة في claim مفتوح لا تدخل ثانياً', async () => {
  const { app, boss, make } = await shop();
  const { v } = await make('سماعة');
  must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: v, qty: 1, cost: 50, serials: [{ sn: 'W1-SN' }] }] }), 200);
  must(await boss.run('stock.open', { warehouse: W2, lines: [{ variant: v, qty: 1, cost: 50, serials: [{ sn: 'W2-SN' }] }] }), 200);
  // صادر بلا serials ⇒ 422
  must(await boss.run('stock.dispose', { warehouse: W1, kind: 'loss', lines: [{ variant: v, qty: 1 }], reason: 'فقد' }), 422);
  // قطعة من مخزن آخر ⇒ 409
  must(await boss.run('stock.dispose', { warehouse: W1, kind: 'loss', lines: [{ variant: v, qty: 1, serials: ['W2-SN'] }], reason: 'فقد' }), 409);
  // قطعة في claim مفتوح لا تدخل claim ثانياً (فهرس فريد جزئي claim_serials_one_open)
  const unitId = (await app.su.query("SELECT unit_id FROM app.serial_identifiers WHERE value = 'W1SN'")).rows[0].unit_id;
  const c1 = v7();
  const c2 = v7();
  const cart1 = v7();
  await app.su.query('INSERT INTO app.carts (company_id, id, warehouse_id, expires_at) VALUES ($1, $2, $3, now() + interval \'1 hour\')', [C1, cart1, W1]);
  await app.su.query("INSERT INTO app.stock_claims (company_id, id, warehouse_id, variant_id, kind, qty, cart_id, expires_at) VALUES ($1, $2, $3, $4, 'cart', 1, $5, now() + interval '1 hour'), ($1, $6, $3, $4, 'cart', 1, $5, now() + interval '1 hour')", [C1, c1, W1, v, cart1, c2]);
  await app.su.query('INSERT INTO app.claim_serials (company_id, claim_id, unit_id) VALUES ($1, $2, $3)', [C1, c1, unitId]);
  await assert.rejects(() => app.su.query('INSERT INTO app.claim_serials (company_id, claim_id, unit_id) VALUES ($1, $2, $3)', [C1, c2, unitId]), (e) => e.code === '23505');
  no500(app);
});

test('N7 GS1 بأقواس وبفاصل GS يملأ الرقم والصلاحية والسيريال، ومخالفة GTIN ⇒ 422', async () => {
  const { app, boss, make } = await shop();
  const { v } = await make('جهاز طبي', { track_lot: true, track_expiry: true });
  must(await boss.run('catalog.add_barcode', { variant: v, barcode: '01234567890128' }), 200);
  // GS1 بأقواس
  must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: v, qty: 1, cost: 200, gs1: '(01)01234567890128(10)GLOT1(17)280615(21)GSN001' }] }), 200);
  // GS1 بفاصل GS (\x1d)
  must(await boss.run('stock.adjust', { warehouse: W1, lines: [{ variant: v, qty: 1, cost: 200, gs1: '01012345678901281728072010GLOT2\x1d21GSN002' }], reason: 'مسح GS1' }), 200);
  const f = must(await boss.get(`${P()}/serial-lookup?value=GSN002`), 200).body;
  assert.equal(f.disposition, 'stock');
  const lt = (await app.su.query("SELECT expiry_date::text AS e FROM app.lots WHERE variant_id = $1 AND lot_no = 'GLOT2'", [v])).rows[0];
  assert.equal(lt.e, '2028-07-20');
  // GTIN لا يطابق باركود المتغير ⇒ 422
  must(await boss.run('stock.adjust', { warehouse: W1, lines: [{ variant: v, qty: 1, cost: 200, gs1: '(01)99999999999999(10)GLOT3(17)280801(21)GSN003' }], reason: 'خطأ' }), 422);
  no500(app);
});

test('N8 فحص الثوابت يكشف عدد قطع لا يساوي الرصيد، والـtrigger المؤجل يمنع التلاعب المباشر', async () => {
  const { app, boss, make, bal } = await shop();
  const { v } = await make('تابلت');
  must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: v, qty: 1, cost: 300, serials: [{ sn: 'TAB-1' }] }] }), 200);
  // التلاعب المباشر يكشفه الـ constraint trigger عند COMMIT
  const c = await connect(app.name);
  await c.query('BEGIN');
  await c.query('SELECT * FROM app.begin_context($1, $2)', [token('u1'), C1]);
  await c.query("UPDATE app.serial_units SET disposition = 'lost', warehouse_id = NULL WHERE variant_id = $1", [v]);
  await assert.rejects(() => c.query('COMMIT'), (e) => e.code === '23514');
  await c.end();
  // إفساد بـ replica ⇒ worker_check_stock يكشفه ويوقف الرصيد
  await app.su.query('BEGIN');
  await app.su.query('SET LOCAL session_replication_role = replica');
  await app.su.query("UPDATE app.serial_units SET disposition = 'lost', warehouse_id = NULL WHERE variant_id = $1", [v]);
  await app.su.query('COMMIT');
  await app.su.query("UPDATE app.jobs SET available_at = now() - interval '1 second' WHERE kind = 'stock.check'");
  await app.worker.drain();
  assert.equal((await bal(v)).held, true);
  no500(app);
});
