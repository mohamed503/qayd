// المحجوز والحجوزات (R4-03 §5: V1–V10؛ R2-02 §12: 1، 3، 4، 5، 18، 19، 30).
import assert from 'node:assert/strict';
import test from 'node:test';
import { connect, ID, ROLE, token, uid } from './harness.mjs';
import { must, startApp } from './app.mjs';
import { person, SABOTAGE, v7 } from './ops-kit.mjs';

const C1 = ID.company(1);
const P = (n = 1) => `/companies/${ID.company(n)}`;
const B1 = ID.branch(1);
const B2 = ID.branch(1, 2);
const W1 = ID.warehouse(1);
const W2 = ID.warehouse(1, 2);
const W3 = ID.warehouse(1, 3);
const HOUR = 3600e3;

async function shop() {
  const app = await startApp();
  const boss = await person(app, 'owner', { mfa: true });
  const make = async (name = 'صنف', { activity = ID.activity(1), stock = 0, w = W1, cost = 10 } = {}) => {
    const id = must(await boss.run('catalog.create_product', { kind: 'goods', name, unit: 'قطعة', activity, price: 25, options: [], variants: [{ values: [] }] }), 200).body.result.id;
    const v = (await app.su.query('SELECT id FROM app.product_variants WHERE product_id = $1', [id])).rows[0].id;
    if (stock) must(await boss.run('stock.open', { warehouse: w, lines: [{ variant: v, qty: stock, cost }] }), 200);
    return v;
  };
  let k = 0;
  const customer = async ({ verified = false, branch = B1, who = boss } = {}) => {
    k += 1;
    const id = must(await who.run('customers.create', { name: `زبون ${k}`, phone: `091${String(k).padStart(7, '0')}`, branch }), 200).body.result.id;
    if (verified) must(await who.run('customers.update', { customer: id, name: `زبون ${k}`, phone: `091${String(k).padStart(7, '0')}`, verified: true }, { expected: 1 }), 200);
    return id;
  };
  const reserve = (body, { who = boss, ...opts } = {}) => who.run('reservations.reserve', { branch: B1, warehouse: W1, source: 'whatsapp', ...body }, opts);
  const bal = async (v, w = W1) => (await app.su.query('SELECT on_hand::float8 AS q, reserved::float8 AS r, held_at IS NOT NULL AS held FROM app.stock_balances WHERE warehouse_id = $1 AND variant_id = $2', [w, v])).rows[0];
  const status = async (id) => (await app.su.query('SELECT hold_status AS s FROM app.reservations WHERE id = $1', [id])).rows[0].s;
  const consistent = async () => (await app.su.query(`SELECT count(*)::int AS n FROM app.stock_balances b
    WHERE b.reserved <> coalesce((SELECT sum(s.open) FROM app.stock_claims s WHERE s.warehouse_id = b.warehouse_id AND s.variant_id = b.variant_id), 0)`)).rows[0].n;
  /** سلة المتجر: الدالة الداخلية في سياق مالك الشركة (لا باب HTTP بعد). */
  const cart = async (id, lines, w = W1) => {
    const c = await connect(app.name);
    await c.query('BEGIN');
    try {
      await c.query('SELECT * FROM app.begin_context($1, $2)', [token('u1'), C1]);
      const ok = (await c.query('SELECT app_private.cart_hold($1, $2, $3) AS ok', [id, w, JSON.stringify(lines)])).rows[0].ok;
      await c.query('COMMIT');
      return ok;
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      await c.end();
    }
  };
  const drain = async (kind) => {
    await app.su.query("UPDATE app.jobs SET available_at = now() - interval '1 second' WHERE kind = $1", [kind]);
    await app.worker.drain();
  };
  return { app, boss, make, customer, reserve, bal, status, consistent, cart, drain };
}
const no500 = (app) => assert.equal(app.logs.filter((l) => l.status === 500).length, 0);
const id = (r) => must(r, 200).body.result.id;

test('V1 حجز ثم تأكيد ثم تحرير: المحجوز والمتاح، والتلف تحت المحجوز، والرقم والأحداث والتدقيق والإعادة', async () => {
  const { app, boss, make, reserve, bal } = await shop();
  const a = await make('قميص', { stock: 5 });
  const cu = id(await boss.run('customers.create', { name: 'سالم', phone: '٠٩١-٢٣٤ ٥٦٧٨', branch: B1 }));
  const found = must(await boss.get(`${P()}/customer-lookup?phone=0912345678`), 200).body;
  assert.deepEqual([found.id, found.phone, found.verified, found.open_reservations], [cu, '+218912345678', false, 0]);
  const op = v7();
  const body = { customer: cu, lines: [{ variant: a, qty: 2 }] };
  const r = id(await reserve(body, { op }));
  const again = must(await reserve(body, { op }), 200).body;
  assert.deepEqual([again.replayed, again.result.id], [true, r]);
  assert.deepEqual(await bal(a), { q: 5, r: 2, held: false });
  let x = must(await boss.get(`${P()}/reservations/${r}`), 200).body;
  assert.deepEqual([x.hold_status, x.no, x.warehouse_id, x.lines[0].held, x.lines[0].unitPrice], ['held', '1', W1, 2, 25]);
  const left = Date.parse(x.confirm_by) - Date.now();
  assert.ok(left > 23.9 * HOUR && left <= 24 * HOUR, `confirm_by in ${left}ms`);
  const row = must(await boss.get(`${P()}/warehouses/${W1}/stock`), 200).body.items.find((i) => i.id === a);
  assert.deepEqual([Number(row.on_hand), Number(row.reserved), Number(row.available)], [5, 2, 3]);
  // تأكيد بلا مهلة؛ والتلف لا ينزل تحت المحجوز
  must(await boss.run('reservations.confirm', { reservation: r }), 200);
  x = must(await boss.get(`${P()}/reservations/${r}`), 200).body;
  assert.deepEqual([x.hold_status, x.confirm_by], ['confirmed', null]);
  assert.equal(must(await boss.run('stock.dispose', { warehouse: W1, kind: 'damage', lines: [{ variant: a, qty: 4 }], reason: 'كسر' }), 409).body.error, 'STATE_CONFLICT');
  must(await boss.run('stock.adjust', { warehouse: W1, lines: [{ variant: a, qty: -4 }], reason: 'عجز' }), 409);
  must(await boss.run('stock.dispose', { warehouse: W1, kind: 'damage', lines: [{ variant: a, qty: 3 }], reason: 'كسر' }), 200);
  assert.deepEqual(await bal(a), { q: 2, r: 2, held: false });
  // تحرير بسبب إلزامي، ثم لا تأكيد بعده
  must(await boss.run('reservations.release', { reservation: r }), 422);
  must(await boss.run('reservations.release', { reservation: r, reason: 'ألغى الزبون' }), 200);
  assert.deepEqual(await bal(a), { q: 2, r: 0, held: false });
  must(await boss.run('reservations.confirm', { reservation: r }), 409);
  must(await boss.run('reservations.release', { reservation: r, reason: 'مرة ثانية' }), 409);
  x = must(await boss.get(`${P()}/reservations/${r}`), 200).body;
  assert.deepEqual([x.hold_status, x.closed_at !== null, x.events.map((e) => e.type), x.events[2].reason], ['released', true, ['reserved', 'confirmed', 'released'], 'ألغى الزبون']);
  const e = (await app.su.query("SELECT action, entity_type FROM app.audit_events WHERE entity_type IN ('reservation', 'customer') ORDER BY id")).rows;
  assert.deepEqual(e.map((y) => `${y.entity_type}:${y.action}`), ['customer:customer_created', 'reservation:reservation_created', 'reservation:reservation_confirmed', 'reservation:reservation_released']);
  assert.equal(must(await boss.get(`${P()}/reservations`), 200).body.items[0].customer_name, 'سالم');
  no500(app);
});

test('V2 خمسون طلباً لآخر قطعة من الحجز والسلة والتلف معاً ⇒ واحد ينجح', async () => {
  const { app, boss, make, customer, reserve, bal, consistent, cart } = await shop();
  const a = await make('آخر قطعة', { stock: 1 });
  const cu = await customer({ verified: true });
  const jobs = [];
  for (let i = 0; i < 50; i++) {
    if (i % 3 === 0) jobs.push(reserve({ customer: cu, lines: [{ variant: a, qty: 1 }] }).then((r) => (r.status === 200 ? 'reserve' : r.status === 409 ? null : `bad ${r.status}`)));
    else if (i % 3 === 1) jobs.push(cart(uid(990000 + i), [{ variant: a, qty: 1 }]).then((ok) => (ok ? 'cart' : null)));
    else jobs.push(boss.run('stock.dispose', { warehouse: W1, kind: 'loss', lines: [{ variant: a, qty: 1 }], reason: 'فقد' }).then((r) => (r.status === 200 ? 'dispose' : r.status === 409 ? null : `bad ${r.status}`)));
  }
  const won = (await Promise.all(jobs)).filter(Boolean);
  assert.equal(won.length, 1, JSON.stringify(won));
  const b = await bal(a);
  assert.deepEqual([b.q, b.r], won[0] === 'dispose' ? [0, 0] : [1, 1]);
  assert.equal(await consistent(), 0);
  no500(app);
});

test('V3 حجوزات بسطور معكوسة متزامنة ⇒ صفر deadlock، والمحجوز = مجموع المفتوح', async () => {
  const { app, make, customer, reserve, bal, consistent } = await shop();
  const [x, y] = [await make('س', { stock: 100 }), await make('ص', { stock: 100 })];
  const cu = await customer({ verified: true });
  const res = await Promise.all(Array.from({ length: 40 }, (_, i) => reserve({ customer: cu, lines: i % 2 ? [{ variant: x, qty: 1 }, { variant: y, qty: 1 }] : [{ variant: y, qty: 1 }, { variant: x, qty: 1 }] })));
  assert.deepEqual([...new Set(res.map((r) => r.status))], [200]);
  assert.deepEqual([(await bal(x)).r, (await bal(y)).r], [40, 40]);
  assert.equal(await consistent(), 0);
  no500(app);
});

test('V4 سلة منتهية لا تمنع البيع ولا الحجز، والسارية تمنع، والعامل يحرر المنتهية', async () => {
  const { app, make, customer, reserve, bal, consistent, cart, drain } = await shop();
  const [a, b, d] = [await make('أ', { stock: 1 }), await make('ب', { stock: 1 }), await make('د', { stock: 2 })];
  const cu = await customer({ verified: true });
  assert.equal(await cart(uid(991001), [{ variant: a, qty: 1 }]), true);
  assert.equal(await cart(uid(991002), [{ variant: b, qty: 1 }]), true);
  assert.equal(await cart(uid(991003), [{ variant: a, qty: 1 }]), false); // لا متاح، وبلا أثر
  assert.deepEqual([(await bal(a)).r, (await bal(b)).r], [1, 1]);
  must(await reserve({ customer: cu, lines: [{ variant: b, qty: 1 }] }), 409);
  // انتهت سلة أ (لم تُنظف بعد): الحجز يحررها تحت القفل ثم يحجز
  await app.su.query('BEGIN');
  await app.su.query('SET LOCAL session_replication_role = replica');
  await app.su.query("UPDATE app.stock_claims SET expires_at = now() - interval '1 minute' WHERE cart_id = $1", [uid(991001)]);
  await app.su.query('COMMIT');
  const r = must(await reserve({ customer: cu, lines: [{ variant: a, qty: 1 }] }), 200).body.result.id;
  assert.equal((await app.su.query('SELECT sum(open)::float8 AS o FROM app.stock_claims WHERE reservation_id = $1', [r])).rows[0].o, 1);
  assert.equal((await app.su.query('SELECT open::float8 AS o FROM app.stock_claims WHERE cart_id = $1', [uid(991001)])).rows[0].o, 0);
  // سلة د تنتهي ولا أحد يطلبه: العامل يحررها
  assert.equal(await cart(uid(991004), [{ variant: d, qty: 2 }]), true);
  await app.su.query('BEGIN');
  await app.su.query('SET LOCAL session_replication_role = replica');
  await app.su.query("UPDATE app.stock_claims SET expires_at = now() - interval '1 minute' WHERE cart_id = $1", [uid(991004)]);
  await app.su.query('COMMIT');
  await drain('reservations.expire');
  assert.deepEqual([(await bal(d)).r, (await bal(b)).r], [0, 1]);
  assert.equal(await consistent(), 0);
  no500(app);
});

test('V5 تأكيد × انتهاء × تحرير متزامنة: حالة نهائية واحدة صحيحة، والمحجوز متسق', async () => {
  const { app, boss, make, customer, reserve, status, consistent, drain } = await shop();
  must(await boss.run('reservations.set_policy', { holdHours: 1, autoRelease: true, unverifiedOpenMax: 2, cartMinutes: 15 }), 200);
  const a = await make('أ', { stock: 50 });
  const cu = await customer({ verified: true });
  const ends = [];
  for (let i = 0; i < 6; i++) {
    const r = must(await reserve({ customer: cu, lines: [{ variant: a, qty: 1 }] }), 200).body.result.id;
    await app.su.query("UPDATE app.reservations SET confirm_by = now() - interval '1 minute' WHERE id = $1", [r]);
    const racers = [boss.run('reservations.confirm', { reservation: r }).then((x) => x.status), drain('reservations.expire').then(() => 'job')];
    if (i % 2) racers.push(boss.run('reservations.release', { reservation: r, reason: 'سباق' }).then((x) => x.status));
    const out = await Promise.all(racers);
    assert.ok(out.every((s) => [200, 409, 'job'].includes(s)), JSON.stringify(out));
    const s = await status(r);
    const ev = (await app.su.query('SELECT type FROM app.reservation_events WHERE reservation_id = $1 ORDER BY id', [r])).rows.map((e) => e.type);
    ends.push(s);
    // انتهى أو تأكد، لا الاثنان؛ والتحرير بعد التأكيد فقط
    assert.ok(!(ev.includes('expired') && (ev.includes('confirmed') || ev.includes('released'))), ev.join());
    assert.equal(ev.filter((t) => ['expired', 'released'].includes(t)).length <= 1, true);
    if (s === 'confirmed') assert.equal(out[0], 200);
    const open = (await app.su.query('SELECT coalesce(sum(open), 0)::float8 AS o FROM app.stock_claims WHERE reservation_id = $1', [r])).rows[0].o;
    assert.equal(open, s === 'confirmed' ? 1 : 0, `${s} ${ev.join()}`);
  }
  assert.equal(await consistent(), 0);
  assert.ok(ends.length === 6);
  no500(app);
});

test('V6 الهاتف: تطبيع وتفرد، وغير الموثق فوق سقفه ينتظر اتصالاً بلا حجز، والانتظار باختيار صريح', async () => {
  const { app, boss, make, reserve, bal } = await shop();
  const a = await make('أ', { stock: 10 });
  const cu = id(await boss.run('customers.create', { name: 'ليلى', phone: '00218 91 555 0001', branch: B1 }));
  assert.equal(must(await boss.get(`${P()}/customer-lookup?phone=${encodeURIComponent('+218915550001')}`), 200).body.id, cu);
  assert.deepEqual(must(await boss.run('customers.create', { name: 'أخرى', phone: '+218-915-550-001', branch: B1 }), 200).body.warnings, ['phone_duplicate']); // R6-1: التكرار تحذير
  must(await boss.run('customers.create', { name: 'قصير', phone: '12-34-5', branch: B1 }), 422);
  must(await boss.run('customers.create', { name: 'حروف', phone: 'abc', branch: B1 }), 422);
  // سقف غير الموثق (2 افتراضياً): الثالث ينتظر بلا claim
  const r1 = id(await reserve({ customer: cu, lines: [{ variant: a, qty: 1 }] }));
  id(await reserve({ customer: cu, lines: [{ variant: a, qty: 1 }] }));
  const r3 = id(await reserve({ customer: cu, lines: [{ variant: a, qty: 1 }] }));
  let x = must(await boss.get(`${P()}/reservations/${r3}`), 200).body;
  assert.deepEqual([x.hold_status, x.confirm_by, x.lines[0].held, x.events[0].type, x.events[0].reason], ['waitlisted', null, 0, 'waitlisted', 'unverified_cap']);
  assert.equal((await bal(a)).r, 2);
  // بعد الاتصال: التأكيد يحجز
  must(await boss.run('reservations.confirm', { reservation: r3 }), 200);
  assert.equal((await bal(a)).r, 3);
  // التوثيق يرفع السقف؛ وتغيير الهاتف يسقطه؛ والنسخة
  must(await boss.run('customers.update', { customer: cu, name: 'ليلى', phone: '+218915550001', verified: true }, { expected: 1 }), 200);
  id(await reserve({ customer: cu, lines: [{ variant: a, qty: 1 }] }));
  assert.equal((await bal(a)).r, 4);
  must(await boss.run('customers.update', { customer: cu, name: 'ليلى', phone: '+218915550001', verified: true }, { expected: 1 }), 409);
  must(await boss.run('customers.update', { customer: cu, name: 'ليلى', phone: '0915550009', verified: false }, { expected: 2 }), 200);
  assert.equal(must(await boss.get(`${P()}/customer-lookup?phone=0915550009`), 200).body.verified, false);
  // نقص: 409 بلا أثر، أو انتظار باختيار صريح
  const cu2 = id(await boss.run('customers.create', { name: 'موثق', phone: '0920000001', branch: B1 }));
  must(await boss.run('customers.update', { customer: cu2, name: 'موثق', phone: '0920000001', verified: true }, { expected: 1 }), 200);
  must(await reserve({ customer: cu2, lines: [{ variant: a, qty: 7 }] }), 409);
  const w = id(await reserve({ customer: cu2, lines: [{ variant: a, qty: 7 }], waitlist: true }));
  assert.equal(await (async () => (await app.su.query('SELECT hold_status AS s FROM app.reservations WHERE id = $1', [w])).rows[0].s)(), 'waitlisted');
  must(await boss.run('reservations.confirm', { reservation: w }), 409);
  assert.equal((await bal(a)).r, 4);
  must(await boss.run('reservations.release', { reservation: r1, reason: 'ألغت' }), 200);
  // مدخلات: متغير مكرر، خدمة، مخزن ليس للفرع، زبون مجهول
  must(await reserve({ customer: cu2, lines: [{ variant: a, qty: 1 }, { variant: a, qty: 1 }] }), 422);
  must(await reserve({ customer: cu2, warehouse: W2, lines: [{ variant: a, qty: 1 }] }), 404);
  must(await reserve({ customer: uid(77), lines: [{ variant: a, qty: 1 }] }), 404);
  must(await reserve({ customer: cu2, lines: [] }), 422);
  no500(app);
});

test('V7 السياسة بإصدار لا تمس القائم؛ المهلة تنبّه مرة، والتحرير التلقائي باختيار المتجر، والتمديد يعيدها', async () => {
  const { app, boss, make, customer, reserve, bal, status, drain } = await shop();
  const a = await make('أ', { stock: 10 });
  const cu = await customer({ verified: true });
  const r0 = id(await reserve({ customer: cu, lines: [{ variant: a, qty: 1 }] })); // بلا سياسة: الافتراضي
  must(await boss.run('reservations.set_policy', { holdHours: 48, autoRelease: false, unverifiedOpenMax: 2, cartMinutes: 15 }), 200);
  const rA = id(await reserve({ customer: cu, lines: [{ variant: a, qty: 1 }] }));
  const p2 = must(await boss.run('reservations.set_policy', { holdHours: 2, autoRelease: true, unverifiedOpenMax: 1, cartMinutes: 5 }), 200).body.result;
  assert.equal(p2.version, 2);
  const rB = id(await reserve({ customer: cu, lines: [{ variant: a, qty: 1 }] }));
  const row = async (r) => (await app.su.query('SELECT p.version AS v, extract(epoch FROM r.confirm_by - r.created_at)::int AS s FROM app.reservations r LEFT JOIN app.reservation_policies p ON p.id = r.policy_id WHERE r.id = $1', [r])).rows[0];
  assert.deepEqual([await row(r0), await row(rA), await row(rB)], [{ v: null, s: 24 * 3600 }, { v: 1, s: 48 * 3600 }, { v: 2, s: 2 * 3600 }]);
  // كلها متأخرة: الافتراضي وv1 ⇒ تنبيه مرة ويبقى المحجوز؛ v2 ⇒ تحرير
  await app.su.query("UPDATE app.reservations SET confirm_by = now() - interval '1 minute' WHERE id = ANY ($1)", [[r0, rA, rB]]);
  await drain('reservations.expire');
  await drain('reservations.expire');
  assert.deepEqual([await status(r0), await status(rA), await status(rB)], ['held', 'held', 'expired']);
  const ev = async (r) => (await app.su.query('SELECT type FROM app.reservation_events WHERE reservation_id = $1 ORDER BY id', [r])).rows.map((e) => e.type);
  assert.deepEqual([await ev(rA), await ev(rB)], [['reserved', 'overdue'], ['reserved', 'expired']]);
  assert.equal((await bal(a)).r, 2);
  assert.equal(must(await boss.get(`${P()}/reservations`), 200).body.items.filter((x) => x.overdue).length, 2);
  // التمديد يعيد المهلة ويرفع التنبيه
  const until = new Date(Date.now() + 6 * HOUR).toISOString();
  must(await boss.run('reservations.extend', { reservation: rA, until, reason: 'طلب الزبون مهلة' }), 200);
  const x = must(await boss.get(`${P()}/reservations/${rA}`), 200).body;
  assert.deepEqual([x.overdue, Date.parse(x.confirm_by)], [false, Date.parse(until)]);
  must(await boss.run('reservations.extend', { reservation: rA, until: new Date(Date.now() - HOUR).toISOString() }), 422);
  must(await boss.run('reservations.extend', { reservation: rB, until }), 409);
  no500(app);
});

test('V8 الفحص يكشف محجوزاً فاسداً ويوقف الرصيد، والحارس يمنع claim يرجع', async () => {
  const { app, make, customer, reserve, bal, drain } = await shop();
  const [a, b] = [await make('أ', { stock: 5 }), await make('ب', { stock: 5 })];
  const cu = await customer({ verified: true });
  const r = id(await reserve({ customer: cu, lines: [{ variant: a, qty: 2 }, { variant: b, qty: 1 }] }));
  await drain('stock.check');
  assert.equal((await app.su.query('SELECT count(*)::int AS n FROM app.stock_issues')).rows[0].n, 0);
  await app.su.query('BEGIN');
  await app.su.query('SET LOCAL session_replication_role = replica');
  await app.su.query('UPDATE app.stock_balances SET reserved = reserved + 1 WHERE variant_id = $1', [a]);
  await app.su.query('COMMIT');
  await drain('stock.check');
  assert.deepEqual([(await bal(a)).held, (await bal(b)).held], [true, false]);
  await app.su.query('UPDATE app.stock_claims SET released = 1 WHERE reservation_id = $1 AND variant_id = $2', [r, b]);
  await assert.rejects(app.su.query('UPDATE app.stock_claims SET released = 0 WHERE reservation_id = $1 AND variant_id = $2', [r, b]), (e) => e.code === '23514');
  await assert.rejects(app.su.query('UPDATE app.stock_claims SET qty = 9 WHERE reservation_id = $1', [r]), (e) => e.code === '23514' || /identity|changed/i.test(e.message));
  await assert.rejects(app.su.query('DELETE FROM app.stock_claims'), (e) => e.code === '23001');
  await assert.rejects(app.su.query('UPDATE app.reservation_events SET reason = $1', ['تعديل']), (e) => e.code === '23001');
});

test('V9 النطاق: الفرع ونشاط المنتج، حد التمديد، السياسة للإدارة، وعزل الشركات', async () => {
  const { app, boss, make, customer, reserve } = await shop();
  const a = await make('أ', { stock: 10 });
  const b = await make('ب', { stock: 10, activity: ID.activity(1, 2) });
  const a2 = await make('أ2', { stock: 10, w: W2 });
  const cu = await customer({ verified: true });
  const cu2 = await customer({ verified: true, branch: B2 });
  const rB2 = id(await reserve({ customer: cu2, branch: B2, warehouse: W2, lines: [{ variant: a2, qty: 1 }] }));
  // موظف حجوزات فرع 1
  const officer = await person(app, 'reservations_officer', { scope: { branch: B1 } });
  const r = id(await reserve({ customer: cu, lines: [{ variant: a, qty: 1 }] }, { who: officer }));
  must(await reserve({ customer: cu2, branch: B2, warehouse: W2, lines: [{ variant: a2, qty: 1 }] }, { who: officer }), 403);
  assert.deepEqual(must(await officer.get(`${P()}/reservations`), 200).body.items.map((x) => x.id), [r]);
  must(await officer.get(`${P()}/reservations/${rB2}`), 404);
  must(await officer.run('reservations.confirm', { reservation: rB2 }), 404);
  // زبون فرع 2 لا يُرى ولا يُحجز له من فرع 1
  assert.deepEqual(must(await officer.get(`${P()}/customers`), 200).body.items.map((x) => x.id), [cu]);
  must(await reserve({ customer: cu2, lines: [{ variant: a, qty: 1 }] }, { who: officer }), 404);
  must(await officer.run('reservations.set_policy', { holdHours: 1, autoRelease: true, unverifiedOpenMax: 0, cartMinutes: 1 }), 403);
  // حد التمديد بالأيام من الدور
  const role = must(await boss.run('roles.create', { key: 'ext2', name: 'تمديد يومين', permissions: ['reservations.extend', 'reservations.view'], limits: [{ limit_key: 'reservations.extend_max_days', value: 2 }] }), 200).body.result.id;
  const ext = await person(app, null);
  await app.grant(ext.id, 1, role, { branch: B1 });
  must(await ext.run('reservations.extend', { reservation: r, until: new Date(Date.now() + 30 * HOUR).toISOString() }), 200);
  must(await ext.run('reservations.extend', { reservation: r, until: new Date(Date.now() + 5 * 24 * HOUR).toISOString() }), 403);
  // الكاشير لا يحجز؛ ومنح بنشاط 1 لا يمس صنف نشاط 2
  const cashier = await person(app, 'cashier', { scope: { branch: B1 } });
  must(await reserve({ customer: cu, lines: [{ variant: a, qty: 1 }] }, { who: cashier }), 403);
  const ra = must(await boss.run('roles.create', { key: 'res_a', name: 'حجز نشاط', permissions: ['reservations.create', 'reservations.view', 'customers.view'], limits: [] }), 200).body.result.id;
  const lead = await person(app, null);
  await app.grant(lead.id, 1, ra, { activity: ID.activity(1) });
  await app.grant(lead.id, 1, ROLE.cashier, { branch: B1 }); // customers.view ليس بالنشاط
  id(await reserve({ customer: cu, lines: [{ variant: a, qty: 1 }] }, { who: lead }));
  must(await reserve({ customer: cu, lines: [{ variant: b, qty: 1 }] }, { who: lead }), 403);
  must(await reserve({ customer: cu, lines: [{ variant: a, qty: 1 }, { variant: b, qty: 1 }] }, { who: lead }), 403);
  // شركة أخرى
  const other = await person(app, 'owner', { n: 2, mfa: true });
  must(await other.get(`${P(2)}/reservations/${r}`), 404);
  must(await other.get(`${P()}/reservations/${r}`), 403);
  must(await other.run('reservations.release', { reservation: r, reason: 'غريب' }, { company: ID.company(2) }), 404);
  must(await other.get(`${P(2)}/customer-lookup?phone=0910000001`), 404);
  no500(app);
});

test('V10 إعادة التخصيص ذرية بين مخزني الفرع، وفشل بعد كل قفل بلا أثر', async () => {
  const { app, boss, make, customer, reserve, bal, consistent } = await shop();
  await app.su.query('INSERT INTO app.branch_warehouses (company_id, branch_id, warehouse_id) VALUES ($1, $2, $3)', [C1, B1, W3]);
  const a = await make('أ', { stock: 2 });
  must(await boss.run('stock.open', { warehouse: W3, lines: [{ variant: a, qty: 3, cost: 10 }] }), 200);
  const cu = await customer({ verified: true });
  const r = id(await reserve({ customer: cu, lines: [{ variant: a, qty: 2 }] }));
  must(await boss.run('reservations.reallocate', { reservation: r, warehouse: W3, reason: 'أقرب للزبون' }), 200);
  assert.deepEqual([(await bal(a)).r, (await bal(a, W3)).r], [0, 2]);
  assert.equal((await app.su.query('SELECT warehouse_id FROM app.reservations WHERE id = $1', [r])).rows[0].warehouse_id, W3);
  must(await boss.run('reservations.reallocate', { reservation: r, warehouse: W3 }), 422);
  must(await boss.run('reservations.reallocate', { reservation: r, warehouse: W2 }), 404);
  must(await boss.run('stock.dispose', { warehouse: W1, kind: 'damage', lines: [{ variant: a, qty: 1 }], reason: 'كسر' }), 200);
  must(await boss.run('reservations.reallocate', { reservation: r, warehouse: W1 }), 409); // لا يكفي: لا أثر
  assert.deepEqual([(await bal(a)).r, (await bal(a, W3)).r], [0, 2]);
  // حقن فشل
  const snap = async () => {
    const out = {};
    for (const t of ['stock_balances', 'stock_claims', 'reservations', 'reservation_lines', 'reservation_events', 'customer_branches', 'document_counters', 'operations', 'audit_events']) {
      out[t] = (await app.su.query(`SELECT md5(coalesce(string_agg(x::text, ',' ORDER BY x::text), '')) AS h FROM app.${t} x`)).rows[0].h;
    }
    return out;
  };
  await app.su.query(SABOTAGE);
  const steps = [['app.reservation_lines', 'AFTER INSERT'], ['app.stock_balances', 'BEFORE UPDATE'], ['app.stock_claims', 'AFTER INSERT'], ['app.reservations', 'AFTER INSERT'],
    ['app.document_counters', 'AFTER UPDATE'], ['app.reservation_events', 'AFTER INSERT'], ['app.audit_events', 'AFTER INSERT'], ['app.operations', 'AFTER UPDATE']];
  for (const [t, when] of steps) {
    const op = v7();
    const before = await snap();
    await app.su.query(`CREATE TRIGGER zz_sab ${when} ON ${t} FOR EACH ROW EXECUTE FUNCTION public.boom()`);
    const body = { branch: B1, warehouse: W3, customer: cu, source: 'phone', lines: [{ variant: a, qty: 1 }] };
    assert.equal(must(await boss.run('reservations.reserve', body, { op }), 500).body.error, 'INTERNAL', `${t} ${when}`);
    await app.su.query(`DROP TRIGGER zz_sab ON ${t}`);
    assert.deepEqual(await snap(), before, `${t} ${when}`);
    id(await boss.run('reservations.reserve', body, { op }));
    must(await boss.run('reservations.release', { reservation: (await app.su.query('SELECT id FROM app.reservations ORDER BY id DESC LIMIT 1')).rows[0].id, reason: 'تنظيف' }), 200);
  }
  assert.equal(await consistent(), 0);
});
