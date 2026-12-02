// قياس دفتر المخزون (R4-PLAN §7): جزء المخزون في 10 بنود ≤ 40ms (p95)، والأمر كاملاً، و8 عملاء على مخزن واحد.
// الحجم: 20 ألف متغير × 4 مخازن ونحو مليون حركة خلفية؛ والمقيس 1000 متغير بأرصدة حقيقية.
import crypto from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { connect, database, ID } from './harness.mjs';
import { v7 } from './ops-kit.mjs';

const p = (a, q) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.ceil(a.length * q) - 1)];
const ms = (t) => Number(process.hrtime.bigint() - t) / 1e6;
const C1 = ID.company(1);
const W1 = ID.warehouse(1);

test('perf: stock', { timeout: 900000 }, async () => {
  const { name, su } = await database();
  const tok = crypto.createHash('sha256').update('seed-token:u1').digest();
  await su.query(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO app.products (company_id, id, kind, name, base_unit) SELECT '${C1}', md5('p' || i)::uuid, 'goods', 'p' || i, 'قطعة' FROM generate_series(1, 20000) i;
    INSERT INTO app.product_variants (company_id, id, product_id, combo_key) SELECT '${C1}', md5('v' || i)::uuid, md5('p' || i)::uuid, '' FROM generate_series(1, 20000) i;
    INSERT INTO app.stock_balances (company_id, warehouse_id, variant_id, on_hand, value, seq)
      SELECT '${C1}', w.id, md5('v' || i)::uuid, 12, 12, 12 FROM app.warehouses w, generate_series(1001, 20000) i WHERE w.company_id = '${C1}';
    INSERT INTO app.stock_movements (company_id, warehouse_id, variant_id, seq, document_id, line_no, qty_delta, value_delta, on_hand_after, value_after)
      SELECT b.company_id, b.warehouse_id, b.variant_id, g, gen_random_uuid(), 1, 1, 1, g, g FROM app.stock_balances b, generate_series(1, 12) g;
    COMMIT`);
  // المقيس: افتتاحي حقيقي بالدالة نفسها
  await su.query('BEGIN');
  await su.query('SELECT * FROM app.begin_context($1, $2)', [tok, C1]);
  await su.query(`DO $$
  DECLARE d uuid;
  BEGIN
    FOR k IN 0 .. 9 LOOP
      d := app_private.new_id();
      PERFORM app_private.stock_apply(d, 'opening', false, (SELECT jsonb_agg(jsonb_build_object('warehouse', '${W1}', 'variant', md5('v' || i)::uuid, 'qty', 100000, 'value', 150000))
        FROM generate_series(k * 100 + 1, k * 100 + 100) i));
      INSERT INTO app.stock_documents (company_id, id, type, branch_id, year, no, occurred_at, actor_id, operation_id)
      VALUES (app.company_id(), d, 'opening', '${ID.branch(1)}', 2000, k + 1, now(), app.user_id(), app_private.new_id());
    END LOOP;
  END $$`);
  await su.query('COMMIT');
  await su.query('VACUUM ANALYZE app.stock_balances, app.stock_movements, app.stock_documents, app.products, app.product_variants');
  const size = (await su.query("SELECT count(*)::int AS m, pg_total_relation_size('app.stock_movements') AS b FROM app.stock_movements")).rows[0];

  const lines = (k) => Array.from({ length: 10 }, (_, j) => ({ variant: crypto.createHash('md5').update(`v${(k * 10 + j) % 1000 + 1}`).digest('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5'), qty: 1 }));
  // 1) جزء المخزون وحده: stock_apply بعشرة بنود داخل معاملة بسياق
  const c = await connect(name);
  const inner = [];
  for (let i = 0; i < 600; i += 1) {
    await c.query('BEGIN');
    await c.query('SELECT * FROM app.begin_context($1, $2)', [tok, C1]);
    const t = process.hrtime.bigint();
    await c.query("SELECT app_private.stock_apply(gen_random_uuid(), 'damage', false, $1)", [JSON.stringify(lines(i).map((x) => ({ warehouse: W1, variant: x.variant, qty: -1 })))]);
    if (i >= 100) inner.push(ms(t));
    await c.query('ROLLBACK');
  }
  // 2) الأمر كاملاً (غلاف + صلاحية + مستند + تدقيق) كـ qayd_app
  const sql = "SELECT * FROM app.run_command($1, $2, $3, 'stock.dispose', 1, $4, NULL, NULL, NULL)";
  const app = await connect(name, 'qayd_app');
  const whole = [];
  for (let i = 0; i < 400; i += 1) {
    const t = process.hrtime.bigint();
    await app.query(sql, [tok, C1, v7(), JSON.stringify({ warehouse: W1, kind: 'damage', lines: lines(i), reason: 'قياس' })]);
    if (i >= 50) whole.push(ms(t));
  }
  // 3) ثمانية عملاء على المخزن نفسه بأصناف مختلفة: لا تسلسل
  const clients = await Promise.all(Array.from({ length: 8 }, () => connect(name, 'qayd_app')));
  const t8 = process.hrtime.bigint();
  const many = (await Promise.all(clients.map(async (x, n) => {
    const out = [];
    for (let i = 0; i < 100; i += 1) {
      const t = process.hrtime.bigint();
      await x.query(sql, [tok, C1, v7(), JSON.stringify({ warehouse: W1, kind: 'damage', lines: lines(n * 12 + (i % 12)).slice(0, 1).map((l) => ({ ...l })), reason: 'قياس' })]);
      out.push(ms(t));
    }
    return out;
  }))).flat();
  const rate = 800 / (ms(t8) / 1000);
  // 4) الحجز (R4-3): سطر واحد لزبون موثق، p95 ≤ 100ms (SPEC §8)
  await su.query(`INSERT INTO app.parties (company_id, id, kind, name) VALUES ('${C1}', md5('cu')::uuid, 'person', 'قياس');
    INSERT INTO app.customers (company_id, party_id, phone, phone_verified_at) VALUES ('${C1}', md5('cu')::uuid, '0919999999', now());`);
  const rsql = "SELECT * FROM app.run_command($1, $2, $3, 'reservations.reserve', 1, $4, NULL, NULL, NULL)";
  const reserve = [];
  for (let i = 0; i < 400; i += 1) {
    const t = process.hrtime.bigint();
    await app.query(rsql, [tok, C1, v7(), JSON.stringify({ branch: ID.branch(1), warehouse: W1, customer: crypto.createHash('md5').update('cu').digest('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5'),
      source: 'phone', lines: lines(i).slice(0, 1) })]);
    if (i >= 50) reserve.push(ms(t));
  }
  // 5) إرسال تحويل بـ10 سطور (R4-4): p95 ≤ 60ms
  const TR1 = '00000000-0000-7000-8000-000000004499';
  await su.query(`INSERT INTO app.warehouses (id, company_id, home_branch_id, code, name, kind) VALUES ('${TR1}', '${C1}', '${ID.branch(1)}', 'TR-PERF', 'عبور قياس', 'transit')`);
  const tCreate = "SELECT * FROM app.run_command($1, $2, $3, 'transfers.create', 1, $4, NULL, NULL, NULL)";
  const tApprove = "SELECT * FROM app.run_command($1, $2, $3, 'transfers.approve', 1, $4, NULL, NULL, NULL)";
  const tDispatch = "SELECT * FROM app.run_command($1, $2, $3, 'transfers.dispatch', 1, $4, NULL, NULL, NULL)";
  const dispatch = [];
  for (let i = 0; i < 150; i += 1) {
    const tr = (await app.query(tCreate, [tok, C1, v7(), JSON.stringify({ from: W1, to: ID.warehouse(1, 2), transit: TR1, lines: lines(i) })])).rows[0].result.id;
    await app.query(tApprove, [tok, C1, v7(), JSON.stringify({ transfer: tr, reason: 'قياس أداء' })]);
    const t = process.hrtime.bigint();
    await app.query(tDispatch, [tok, C1, v7(), JSON.stringify({ transfer: tr })]);
    if (i >= 30) dispatch.push(ms(t));
  }
  // 6) التوفر في 50 فرعاً (R4-6): p95 ≤ 30ms
  for (let b = 10; b < 58; b += 1) {
    const bid = `00000000-0000-7000-8000-0000000060${String(b).padStart(2, '0')}`;
    const wid = `00000000-0000-7000-8000-0000000061${String(b).padStart(2, '0')}`;
    await su.query('INSERT INTO app.branches (id, company_id, code, name) VALUES ($1, $2, $3, $4)', [bid, C1, `PB${b}`, `فرع ${b}`]);
    await su.query("INSERT INTO app.warehouses (id, company_id, home_branch_id, code, name, kind) VALUES ($1, $2, $3, $4, $5, 'sales')", [wid, C1, bid, `PW${b}`, `مخزن ${b}`]);
    await su.query('INSERT INTO app.branch_warehouses (company_id, branch_id, warehouse_id) VALUES ($1, $2, $3)', [C1, bid, wid]);
  }
  const vAvail = crypto.createHash('md5').update('v1').digest('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
  const reg1 = ID.register(1);
  const avail = [];
  for (let i = 0; i < 200; i += 1) {
    await app.query('BEGIN');
    await app.query('SELECT * FROM app.begin_context($1, $2)', [tok, C1]);
    const t = process.hrtime.bigint();
    await app.query('SELECT * FROM app.list_availability($1, $2, NULL)', [vAvail, reg1]);
    if (i >= 30) avail.push(ms(t));
    await app.query('COMMIT');
  }
  const r = {
    movements: size.m, movements_mb: Math.round(Number(size.b) / 1048576),
    stock_part_10_lines_p50: p(inner, 0.5).toFixed(2), stock_part_10_lines_p95: p(inner, 0.95).toFixed(2),
    command_10_lines_p50: p(whole, 0.5).toFixed(2), command_10_lines_p95: p(whole, 0.95).toFixed(2),
    clients8_p95: p(many, 0.95).toFixed(2), clients8_per_sec: Math.round(rate),
    reserve_p50: p(reserve, 0.5).toFixed(2), reserve_p95: p(reserve, 0.95).toFixed(2),
    transfer_dispatch_10_p50: p(dispatch, 0.5).toFixed(2), transfer_dispatch_10_p95: p(dispatch, 0.95).toFixed(2),
    availability_50br_p50: p(avail, 0.5).toFixed(2), availability_50br_p95: p(avail, 0.95).toFixed(2),
  };
  console.log(JSON.stringify(r));
  assert.ok(p(inner, 0.95) <= 40, `stock part p95 ${r.stock_part_10_lines_p95}ms > 40`);
  assert.ok(p(reserve, 0.95) <= 100, `reserve p95 ${r.reserve_p95}ms > 100`);
  assert.ok(p(dispatch, 0.95) <= 60, `transfer dispatch p95 ${r.transfer_dispatch_10_p95}ms > 60`);
  assert.ok(p(avail, 0.95) <= 30, `availability p95 ${r.availability_50br_p95}ms > 30`);
});
