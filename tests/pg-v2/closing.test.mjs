// الإقفال وقائمته والختم والضريبة المعطّلة (R5-07 §3 و§5: K1، K2، K3، K7، K8، K10، والإقفال × الترحيل، وإعادة الفتح تحذف اللقطة).
// الشركة C1 بمالك البذرة u1؛ السنة المالية الجارية مفتوحة من القالب، والفترات 1–12 بشهورها.
import assert from 'node:assert/strict';
import test from 'node:test';
import { connect, fails, ID, token, uid } from './harness.mjs';
import { must, startApp } from './app.mjs';
import { person, v7 } from './ops-kit.mjs';

const C1 = ID.company(1);
const B1 = ID.branch(1);
const W1 = ID.warehouse(1);
const R1 = ID.register(1);
const P = () => `/companies/${C1}`;
const rid = (r) => must(r, 200).body.result.id;
const n3 = (x) => (x === null || x === undefined ? null : Number(x));
const no500 = (app) => assert.equal(app.logs.filter((l) => l.status === 500).length, 0);
const acc = async (su, code) => (await su.query('SELECT id FROM app.accounts WHERE company_id = $1 AND code = $2', [C1, code])).rows[0]?.id;
const today = async (su) => (await su.query("SELECT (now() AT TIME ZONE 'Africa/Tripoli')::date::text AS d")).rows[0].d;

/** في معاملة بسياق u1: fn(su) ثم COMMIT (أو ROLLBACK عند الخطأ). */
async function ctx(su, fn, tok = 'u1') {
  await su.query('BEGIN');
  try {
    await su.query('SELECT * FROM app.begin_context($1, $2)', [token(tok), C1]);
    const op = v7();
    await su.query("SELECT set_config('app.op', $1, true)", [op]);
    const r = await fn(op);
    await su.query('COMMIT');
    return r;
  } catch (err) {
    await su.query('ROLLBACK');
    throw err;
  }
}
const direct = (su, handler, payload) => ctx(su, async (op) => (await su.query(`SELECT app_private.${handler}($1, $2::jsonb, NULL) AS r`, [op, JSON.stringify(payload)])).rows[0].r);
const post = (su, { event = 'sale', amounts, attrs = {}, context = {}, date, branch = B1 }) => ctx(su, async (op) => (await su.query(
  'SELECT app_private.ledger_post($1, $2, $3, $4, $5::date, $6, $7::jsonb, $8::jsonb, $9::jsonb) AS id',
  [op, event, 'sale', v7(), date, branch, JSON.stringify(amounts), JSON.stringify(attrs), JSON.stringify(context)])).rows[0].id);
const checklist = async (su, period) => Object.fromEntries((await su.query('SELECT * FROM app_private.close_checklist($1, $2)', [C1, period])).rows.map((r) => [r.check_item, r.check_status]));
const blocked = async (su, period) => Object.entries(await checklist(su, period)).filter(([, s]) => s === 'blocked').map(([k]) => k).sort();

async function setup({ keepReopen = true } = {}) {
  const app = await startApp();
  const su = app.su;
  // السياسات الافتراضية تحوّل القيد والعكس إلى طلبات؛ تبقى سياسة إعادة الفتح (K2) ما لم يُطلب غير ذلك
  await su.query(`UPDATE app.approval_policies SET status = 'retired' WHERE company_id = $1 AND status = 'active' ${keepReopen ? "AND operation <> 'periods.reopen'" : ''}`, [C1]);
  const boss = await person(app, 'owner', { mfa: true });
  const periods = (await su.query(`SELECT p.id, p.no, p.start_date::text AS s, p.end_date::text AS e FROM app.periods p
    JOIN app.fiscal_years y ON y.company_id = p.company_id AND y.id = p.fiscal_year_id
    WHERE p.company_id = $1 AND y.start_date <= (now() AT TIME ZONE 'Africa/Tripoli')::date AND y.end_date >= (now() AT TIME ZONE 'Africa/Tripoli')::date ORDER BY p.no`, [C1])).rows;
  const status = async (id) => (await su.query('SELECT status FROM app.periods WHERE id = $1', [id])).rows[0].status;
  const close = (id, who = boss) => who.run('periods.close', { period: id });
  const closeUpTo = async (n) => { for (const p of periods.slice(0, n)) if (await status(p.id) !== 'closed') must(await close(p.id), 200); };
  const a5130 = await acc(su, '5202001');
  const a3101 = await acc(su, '3101001');
  const manual = (date, amount = 10) => ({ branch: B1, date, reason: 'تسوية اختبار', lines: [{ account: a5130, debit: amount.toFixed(3), branch: B1 }, { account: a3101, credit: amount.toFixed(3), branch: B1 }] });
  const safe = rid(await boss.run('treasuries.create', { kind: 'safe', name: `خزنة ${v7().slice(-6)}`, branch: B1, account: await acc(su, '1101001') }));
  return { app, su, boss, periods, status, close, closeUpTo, a5130, a3101, manual, safe };
}

test('K3 الإقفال: طلب معلق ⇒ 409 ونتيجة محفوظة بالفحص؛ بعد إزالته ينجح؛ قبل سابقتها ⇒ 409؛ إعادة فتح الأقدم وبعدها مقفلة ⇒ 409', async () => {
  const { app, su, boss, periods, status, close, manual, safe } = await setup();
  const [p1, p2, p3] = periods;
  // طلب موافقة معلق بتاريخ في الفترة 1 (سياسة قيد يدوي مؤقتة)
  must(await boss.run('approvals.set_policy', { operation: 'journal.post', steps: [{ permission: 'approvals.manage', approvers: 1 }] }), 200);
  const req = must(await boss.run('journal.post', manual(p1.s)), 200).body.result;
  assert.equal(req.type, 'approval_request');
  must(await boss.run('approvals.set_policy', { operation: 'journal.post', steps: [] }), 200);
  assert.deepEqual(await blocked(su, p1.id), ['pending_approval']);
  // الإقفال يُرفض بـCLOSE_BLOCKED ولا يتغير شيء
  const err = await fails(direct(su, 'do_periods_close', { period: p1.id }), 'QDSTA');
  assert.equal(err.detail, 'CLOSE_BLOCKED');
  assert.match(err.message, /pending_approval/);
  assert.equal(must(await close(p1.id), 409).body.error, 'STATE_CONFLICT');
  assert.equal(await status(p1.id), 'open');
  // الفحص يحفظ النتيجة المانعة، والقراءة تعرض آخر تشغيل
  const run = rid(await boss.run('periods.check', { period: p1.id }));
  const items = must(await boss.get(`${P()}/periods/${p1.id}/checklist`), 200).body.items;
  assert.equal(items.length, 16); // R6-9: + مسودات التوريد وفروق التوريد المفتوحة؛ R6-8: + العربون والعهدة ومخزن طريق المندوب
  assert.ok(items.every((x) => x.run_id === run));
  assert.deepEqual(items.filter((x) => x.status === 'blocked').map((x) => x.item), ['pending_approval']);
  assert.deepEqual(items.find((x) => x.item === 'pending_approval').detail.requests, [req.id]);
  // إزالة السبب ⇒ الإقفال ينجح، والنتيجة السليمة محفوظة
  must(await boss.run('approvals.cancel', { request: req.id }), 200);
  // قبل سابقتها ⇒ PREVIOUS_OPEN
  assert.equal((await fails(direct(su, 'do_periods_close', { period: p2.id }), 'QDSTA')).detail, 'PREVIOUS_OPEN');
  must(await close(p1.id), 200);
  assert.equal(await status(p1.id), 'closed');
  assert.ok(must(await boss.get(`${P()}/periods/${p1.id}/checklist`), 200).body.items.every((x) => x.status === 'ok'));
  assert.equal((await fails(direct(su, 'do_periods_close', { period: p1.id }), 'QDSTA')).detail, 'PERIOD_CLOSED');
  must(await close(p2.id), 200);
  // إعادة فتح الأقدم وبعدها مقفلة ⇒ LATER_CLOSED (قبل البوابة: لا طلب)
  const before = (await su.query("SELECT count(*)::int AS n FROM app.approval_requests WHERE operation = 'periods.reopen'")).rows[0].n;
  assert.equal((await fails(direct(su, 'do_periods_reopen', { period: p1.id, reason: 'تصحيح' }), 'QDSTA')).detail, 'LATER_CLOSED');
  assert.equal(must(await boss.run('periods.reopen', { period: p1.id, reason: 'تصحيح' }), 409).body.error, 'STATE_CONFLICT');
  assert.equal((await fails(direct(su, 'do_periods_reopen', { period: p3.id, reason: 'تصحيح' }), 'QDSTA')).detail, 'PERIOD_NOT_CLOSED');
  assert.equal((await su.query("SELECT count(*)::int AS n FROM app.approval_requests WHERE operation = 'periods.reopen'")).rows[0].n, before);
  // الإقفال الناعم: open فقط؛ ثم القيد اليدوي يُقبل والحدث يُرفض
  must(await boss.run('periods.soft_close', { period: p3.id }), 200);
  assert.equal(await status(p3.id), 'soft_closed');
  assert.equal((await fails(direct(su, 'do_periods_soft_close', { period: p3.id }), 'QDSTA')).detail, 'PERIOD_NOT_OPEN');
  must(await boss.run('journal.post', manual(p3.s)), 200);
  assert.equal((await fails(post(su, { amounts: { revenue: 5, discount: 0, tax: 0, total: 5, cost: 0 }, attrs: { settlement: 'cash' }, context: { treasuries: { treasury: safe } }, date: p3.s }), 'QDSTA')).detail, 'PERIOD_CLOSED');
  // الكاشير بلا periods.close
  const cashier = await person(app, 'cashier', { mfa: true });
  must(await cashier.run('periods.close', { period: p3.id }), 403);
  must(await cashier.run('periods.check', { period: p3.id }), 403);
  must(await cashier.get(`${P()}/periods/${p1.id}/checklist`), 403);
  must(await boss.run('periods.close', { period: v7() }), 404);
  no500(app);
});

test('K2 (9) إعادة الفتح بلا موافقة ⇒ طلب ولا تتغير الحالة حتى الاعتماد؛ الاعتماد يحذف اللقطة ويعيد open', async () => {
  const { app, su, boss, periods, status, close, manual } = await setup();
  const other = await person(app, 'owner', { mfa: true });
  const [p1] = periods;
  must(await boss.run('journal.post', manual(p1.s)), 200);
  must(await close(p1.id), 200);
  await post(su, { amounts: { revenue: 1, discount: 0, tax: 0, total: 1, cost: 0 }, attrs: { settlement: 'credit' }, date: periods[1].s }).catch(() => {});
  const res = must(await boss.run('periods.reopen', { period: p1.id, reason: 'تصحيح خطأ' }), 200).body.result;
  assert.equal(res.type, 'approval_request');
  assert.equal(await status(p1.id), 'closed', 'لا تتغير الحالة قبل الاعتماد');
  const r0 = (await su.query('SELECT status, operation, document_id FROM app.approval_requests WHERE id = $1', [res.id])).rows[0];
  assert.deepEqual([r0.status, r0.operation, r0.document_id], ['pending', 'periods.reopen', p1.id]);
  // «موافقاتي» للمعتمد الآخر
  const mine = must(await other.get(`${P()}/approvals/mine`), 200).body.items.map((x) => x.id);
  assert.ok(mine.includes(res.id));
  must(await other.run('approvals.decide', { request: res.id, decision: 'approve' }), 200);
  assert.equal(await status(p1.id), 'open');
  assert.equal((await su.query('SELECT count(*)::int AS n FROM app.period_balances WHERE period_id = $1', [p1.id])).rows[0].n, 0);
  assert.equal((await su.query('SELECT status FROM app.approval_requests WHERE id = $1', [res.id])).rows[0].status, 'approved');
  assert.ok(!must(await other.get(`${P()}/approvals/mine`), 200).body.items.some((x) => x.id === res.id));
  // اللقطة لا تُحذف من خارج إعادة الفتح، ولا تُعدَّل
  must(await close(p1.id), 200);
  await fails(su.query('DELETE FROM app.period_balances WHERE period_id = $1', [p1.id]), '23001');
  await fails(su.query('UPDATE app.period_balances SET debit = debit WHERE period_id = $1', [p1.id]), '23001');
  no500(app);
});

test('إعادة الفتح تحذف اللقطة: قيد جديد في الفترة المعاد فتحها يظهر في الميزان، وإعادة الإقفال تأخذ لقطة جديدة', async () => {
  const { app, su, boss, periods, close } = await setup({ keepReopen: false });
  const [p1] = periods;
  const tb = async () => Object.fromEntries(must(await boss.get(`${P()}/reports/trial-balance?from=${p1.s}&to=${p1.e}`), 200).body.items.map((x) => [x.code, n3(x.closing)]));
  await post(su, { amounts: { revenue: 100, discount: 0, tax: 0, total: 100, cost: 0 }, attrs: { settlement: 'credit' }, context: {}, date: p1.s }).catch(async () => {
    // بيع آجل يحتاج طرفاً: قيد يدوي بديل
    must(await boss.run('journal.post', { branch: B1, date: p1.s, reason: 'بديل', lines: [{ account: await acc(su, '5202001'), debit: '100.000', branch: B1 }, { account: await acc(su, '3101001'), credit: '100.000', branch: B1 }] }), 200);
  });
  must(await close(p1.id), 200);
  const snap = (await su.query('SELECT count(*)::int AS n, sum(debit)::numeric AS d FROM app.period_balances WHERE period_id = $1', [p1.id])).rows[0];
  assert.ok(snap.n >= 2);
  const t1 = await tb();
  must(await boss.run('periods.reopen', { period: p1.id, reason: 'تصحيح' }), 200);
  must(await boss.run('journal.post', { branch: B1, date: p1.e, reason: 'تصحيح بعد إعادة الفتح', lines: [{ account: await acc(su, '5202001'), debit: '7.000', branch: B1 }, { account: await acc(su, '3101001'), credit: '7.000', branch: B1 }] }), 200);
  const t2 = await tb();
  assert.equal(t2['5202001'], (t1['5202001'] ?? 0) + 7);
  must(await close(p1.id), 200);
  const t3 = await tb();
  assert.deepEqual(t3, t2, 'الميزان من اللقطة الجديدة = من السطور');
  const snap2 = (await su.query('SELECT sum(debit)::numeric AS d FROM app.period_balances WHERE period_id = $1', [p1.id])).rows[0];
  assert.equal(Number(snap2.d), Number(snap.d) + 7);
  no500(app);
});

test('الإقفال × الترحيل (L14 بالأمر الحقيقي): الإقفال ينتظر الترحيل الجاري، واللقطة = سطور الفترة', async () => {
  const { app, su, boss, periods, a5130, a3101 } = await setup();
  const [p1] = periods;
  const c = await connect(app.name);
  await c.query('BEGIN');
  await c.query('SELECT * FROM app.begin_context($1, $2)', [token('u1'), C1]);
  await c.query("SELECT app_private.ledger_manual($1, $2, $3::date, $4::jsonb, NULL, 'سباق')", [v7(), B1, p1.e,
    JSON.stringify([{ account: a5130, debit: '9.000', branch: B1 }, { account: a3101, credit: '9.000', branch: B1 }])]);
  // الإقفال يبدأ والترحيل لم يُثبَّت بعد
  let done = false;
  const closing = boss.run('periods.close', { period: p1.id }).then((r) => { done = true; return r; });
  await new Promise((r) => { setTimeout(r, 700); });
  assert.equal(done, false, 'الإقفال ينتظر القفل الحصري');
  await c.query('COMMIT');
  must(await closing, 200);
  const lines = (await su.query('SELECT coalesce(sum(greatest(amount, 0)), 0)::numeric AS d FROM app.journal_lines WHERE company_id = $1 AND entry_date >= $2 AND entry_date <= $3', [C1, p1.s, p1.e])).rows[0].d;
  const snap = (await su.query('SELECT coalesce(sum(debit), 0)::numeric AS d FROM app.period_balances WHERE company_id = $1 AND period_id = $2', [C1, p1.id])).rows[0].d;
  assert.equal(Number(snap), Number(lines));
  assert.equal(Number(snap), 9);
  no500(app);
});

test('K10 قيد في فترة مقفلة عبر أي مسار (حدث، يدوي، عكس، مخزون، قبض) ⇒ 409 ولا أثر', async () => {
  const { app, su, boss, periods, closeUpTo, manual } = await setup();
  const d = await today(su);
  const cur = periods.find((p) => p.s <= d && p.e >= d);
  const safe = rid(await boss.run('treasuries.create', { kind: 'safe', name: 'خزنة K10', branch: B1, account: await acc(su, '1101001') }));
  const cust = rid(await boss.run('parties.create', { kind: 'person', name: 'عميل K10', roles: ['customer'] }));
  const product = rid(await boss.run('catalog.create_product', { kind: 'goods', name: 'صنف K10', unit: 'قطعة', activity: ID.activity(1), price: 25, options: [], variants: [{ values: [] }] }));
  const variant = (await su.query('SELECT id FROM app.product_variants WHERE product_id = $1', [product])).rows[0].id;
  must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant, qty: 5, cost: 10 }] }), 200);
  const m = rid(await boss.run('journal.post', manual(d)));
  await closeUpTo(cur.no);
  const count = async () => (await su.query('SELECT count(*)::int AS n FROM app.journal_entries WHERE company_id = $1', [C1])).rows[0].n;
  const n0 = await count();
  assert.equal((await fails(post(su, { amounts: { revenue: 5, discount: 0, tax: 0, total: 5, cost: 0 }, attrs: { settlement: 'cash' }, context: { treasuries: { treasury: safe } }, date: d }), 'QDSTA')).detail, 'PERIOD_CLOSED');
  assert.equal(must(await boss.run('journal.post', manual(d)), 409).body.error, 'STATE_CONFLICT');
  assert.equal(must(await boss.run('journal.reverse', { entry: m, date: d, reason: 'عكس' }), 409).body.error, 'STATE_CONFLICT');
  assert.equal(must(await boss.run('stock.adjust', { warehouse: W1, lines: [{ variant, qty: 1, cost: 10 }], reason: 'تسوية' }), 409).body.error, 'STATE_CONFLICT');
  assert.equal(must(await boss.run('payments.receive', { party: cust, branch: B1, date: d, splits: [{ treasury: safe, amount: 5, channel: 'cash' }] }), 409).body.error, 'STATE_CONFLICT');
  assert.equal(await count(), n0, 'لا أثر');
  assert.equal((await su.query('SELECT count(*)::int AS n FROM app.stock_documents WHERE company_id = $1', [C1])).rows[0].n, 1);
  no500(app);
});

test('K7 (A9) الختم: تعديل قيد مختوم يُكشف في ledger.seal التالي، وكذلك إعادة كتابة ختم بلا سلسلة', async () => {
  const { app, su, boss, manual } = await setup();
  const d = await today(su);
  const run = (sql) => app.worker.pool.query(sql);
  for (let i = 0; i < 3; i += 1) {
    rid(await boss.run('journal.post', manual(d, 10 + i)));
    await run('SELECT app.worker_ledger_seal()');
  }
  const seals = (await su.query('SELECT seq, digest, hash, entries FROM app.ledger_seals WHERE company_id = $1 ORDER BY seq', [C1])).rows;
  assert.ok(seals.length >= 3);
  assert.equal((await su.query('SELECT app_private.verify_ledger_seals($1) AS b', [C1])).rows[0].b, null);
  // سلسلة: كل ختم = md5(السابق || بصمته)
  let prev = '';
  for (const s of seals) {
    assert.equal((await su.query('SELECT md5($1 || $2) AS h', [prev, s.digest])).rows[0].h, s.hash);
    prev = s.hash;
  }
  const alerts = async () => (await su.query("SELECT count(*)::int AS n FROM app.close_checks WHERE company_id = $1 AND item = 'seal' AND status = 'blocked'", [C1])).rows[0].n;
  // 1) تعديل سطر مختوم بتعطيل القادح ⇒ الختم التالي يكشف الكسر، ولا يختم فوقه، وينبّه
  const line = (await su.query(`SELECT l.entry_id, l.line_no, l.amount FROM app.journal_lines l JOIN app.journal_entries e ON e.company_id = l.company_id AND e.id = l.entry_id
    WHERE l.company_id = $1 AND e.posted_txid >= (SELECT from_txid FROM app.ledger_seals WHERE company_id = $1 AND seq = 1) AND e.posted_txid < (SELECT to_txid FROM app.ledger_seals WHERE company_id = $1 AND seq = 1)
    ORDER BY l.entry_id, l.line_no LIMIT 1`, [C1])).rows[0];
  const tamper = (amount) => su.query(`ALTER TABLE app.journal_lines DISABLE TRIGGER t40_no_update; UPDATE app.journal_lines SET amount = ${amount}, amount_tx = ${amount}
    WHERE entry_id = '${line.entry_id}' AND line_no = ${line.line_no}; ALTER TABLE app.journal_lines ENABLE TRIGGER t40_no_update;`);
  await tamper(Number(line.amount) + 1);
  rid(await boss.run('journal.post', manual(d, 99)));
  const n1 = (await su.query('SELECT count(*)::int AS n FROM app.ledger_seals WHERE company_id = $1', [C1])).rows[0].n;
  await run('SELECT app.worker_ledger_seal()');
  assert.equal(await alerts(), 1);
  assert.equal((await su.query('SELECT app_private.verify_ledger_seals($1) AS b', [C1])).rows[0].b, 1);
  assert.equal((await su.query('SELECT count(*)::int AS n FROM app.ledger_seals WHERE company_id = $1', [C1])).rows[0].n, n1, 'لا ختم فوق الكسر');
  assert.ok((await su.query("SELECT count(*)::int AS n FROM app.outbox WHERE company_id = $1 AND topic = 'ledger.alert'", [C1])).rows[0].n >= 1);
  // 2) إعادة كتابة الختم الأول ببصمته الجديدة كأنه بلا سلسلة ⇒ السلسلة تنقطع عند الثاني
  const digest = (await su.query('SELECT (app_private.seal_digest($1, from_txid, to_txid)).digest AS d FROM app.ledger_seals WHERE company_id = $1 AND seq = 1', [C1])).rows[0].d;
  await su.query(`ALTER TABLE app.ledger_seals DISABLE TRIGGER t40_no_update; UPDATE app.ledger_seals SET digest = '${digest}', hash = md5('${digest}')
    WHERE company_id = '${C1}' AND seq = 1; ALTER TABLE app.ledger_seals ENABLE TRIGGER t40_no_update;`);
  assert.equal((await su.query('SELECT app_private.verify_ledger_seals($1) AS b', [C1])).rows[0].b, 2);
  await run('SELECT app.worker_ledger_seal()');
  assert.equal(await alerts(), 2);
  // العامل يسلّم التنبيه
  await app.worker.drain();
  assert.ok(app.logs.some((l) => l.event === 'ledger_alert'));
  // الختم إدراج فقط
  await fails(su.query('DELETE FROM app.ledger_seals WHERE company_id = $1', [C1]), '23001');
  no500(app);
});

test('K8 (Q16) الضريبة معطّلة: set_profile بغير none ⇒ 422؛ إدراج document_taxes لشركة none ⇒ رفض', async () => {
  const { app, su, boss } = await setup();
  const ver = (await su.query('SELECT version FROM app.accounting_profiles WHERE company_id = $1', [C1])).rows[0].version;
  const r = must(await boss.run('accounting.set_profile', { tax_regime: 'vat' }, { expected: ver }), 422);
  assert.equal(r.body.field, 'tax_regime');
  // في SQL: QDVAL بحقل tax_regime (لا 23514 من قيد CHECK)
  const e1 = await fails(ctx(su, (op) => su.query('SELECT app_private.do_accounting_set_profile($1, $2::jsonb, $3)', [op, JSON.stringify({ tax_regime: 'vat' }), ver])), 'QDVAL');
  assert.match(`${e1.detail} ${e1.message}`, /tax_regime/);
  must(await boss.run('accounting.set_profile', { tax_regime: 'none' }, { expected: ver }), 200);
  assert.equal((await su.query('SELECT tax_regime FROM app.accounting_profiles WHERE company_id = $1', [C1])).rows[0].tax_regime, 'none');
  await su.query(`INSERT INTO app.tax_codes (company_id, id, code, name, kind) VALUES ('${C1}', '${uid(880001)}', 'VAT', 'قيمة مضافة', 'rate')`);
  const err = await fails(su.query(`INSERT INTO app.document_taxes (company_id, id, document_type, document_id, tax_code_id, base, amount)
    VALUES ('${C1}', '${uid(880002)}', 'sale', '${uid(880003)}', '${uid(880001)}', 100, 10)`), 'QDSTA');
  assert.equal(err.detail, 'TAX_DISABLED');
  // القيد نفسه: tax_regime لا يقبل إلا none
  await fails(su.query("UPDATE app.accounting_profiles SET tax_regime = 'vat' WHERE company_id = $1", [C1]), '23514');
  // لا أوامر للضريبة
  assert.equal((await su.query("SELECT count(*)::int AS n FROM app.command_types WHERE type LIKE 'tax%'")).rows[0].n, 0);
  no500(app);
});

test('K1 (5) ثوابت §6 بعد 10,000 عملية عشوائية متزامنة (بيع، قبض، صرف، مخزون، تحويل خزائن، رواتب، عكس): قائمة الإقفال كلها ok، والكسر المتعمد يُكشف', { timeout: 900000 }, async () => {
  const { app, su, boss, periods, a5130, a3101 } = await setup();
  const other = await person(app, 'owner', { mfa: true });
  const d = await today(su);
  const cur = periods.find((p) => p.s <= d && p.e >= d);
  const a1101 = await acc(su, '1101001');
  const safe = rid(await boss.run('treasuries.create', { kind: 'safe', name: 'خزنة K1', branch: B1, account: a1101 }));
  const safe2 = rid(await boss.run('treasuries.create', { kind: 'safe', name: 'خزنة K1 ب', branch: B1, account: a1101 }));
  const drawer = rid(await boss.run('treasuries.create', { kind: 'drawer', name: 'درج K1', branch: B1, account: a1101, register: R1 }));
  const custs = [];
  for (let i = 0; i < 5; i += 1) custs.push(rid(await boss.run('parties.create', { kind: 'person', name: `عميل ${i}`, roles: ['customer'] })));
  const supp = rid(await boss.run('parties.create', { kind: 'organization', name: 'مورد K1', roles: ['supplier'] }));
  const variants = [];
  for (let i = 0; i < 4; i += 1) {
    const product = rid(await boss.run('catalog.create_product', { kind: 'goods', name: `صنف K1 ${i}`, unit: 'قطعة', activity: ID.activity(1), price: 25, options: [], variants: [{ values: [] }] }));
    const v = (await su.query('SELECT id FROM app.product_variants WHERE product_id = $1', [product])).rows[0].id;
    must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: v, qty: 100000, cost: 3 }] }), 200);
    variants.push(v);
  }
  await post(su, { amounts: { revenue: 1000000, discount: 0, tax: 0, total: 1000000, cost: 0 }, attrs: { settlement: 'cash' }, context: { treasuries: { treasury: safe } }, date: d });
  // الرواتب: ثلاثة موظفين بمسيرات (إعداد ثم اعتماد من مالك آخر ثم صرف)
  for (let i = 0; i < 3; i += 1) {
    const e = rid(await boss.run('parties.create', { kind: 'person', name: `موظف ${i}`, roles: ['employee'] }));
    const run = rid(await boss.run('payroll.prepare', { branch: B1, month: `${d.slice(0, 7)}-01`, lines: [{ employee: e, base: 500 + i }] }));
    must(await other.run('payroll.approve', { run }), 200);
    must(await other.run('payroll.pay', { run, treasury: safe, date: d }), 200);
  }
  // 10,000 عملية على 4 اتصالات متزامنة، كل عملية معاملة بسياق u1
  const TOTAL = 10000;
  let next = 0;
  const done = { ok: 0, failed: 0 };
  const kinds = {};
  const pending = [];
  const conns = await Promise.all([0, 1, 2, 3].map(() => connect(app.name)));
  const one = async (c, i) => {
    const r = (i * 7919) % 100;
    const amt = 1 + ((i * 31) % 50);
    const call = async (handler, payload) => (await c.query(`SELECT app_private.${handler}($1, $2::jsonb, NULL) AS r`, [v7(), JSON.stringify(payload)])).rows[0].r;
    let kind;
    let transfer;
    if (r < 30) {
      kind = 'cash_sale';
      await c.query('SELECT app_private.ledger_post($1, $2, $3, $4, $5::date, $6, $7::jsonb, $8::jsonb, $9::jsonb)', [v7(), 'sale', 'sale', v7(), d, B1,
        JSON.stringify({ revenue: amt + 2, discount: 2, tax: 0, total: amt, cost: 0 }), '{"settlement":"cash"}', JSON.stringify({ treasuries: { treasury: i % 2 ? safe : drawer } })]);
    } else if (r < 50) {
      kind = 'credit_sale';
      await c.query('SELECT app_private.ledger_post($1, $2, $3, $4, $5::date, $6, $7::jsonb, $8::jsonb, $9::jsonb)', [v7(), 'sale', 'sale', v7(), d, B1,
        JSON.stringify({ revenue: amt, discount: 0, tax: 0, total: amt, cost: 0 }), '{"settlement":"credit"}', JSON.stringify({ parties: { receivables: custs[i % custs.length] } })]);
    } else if (r < 62) {
      kind = 'receipt';
      await call('do_payments_receive', { party: custs[i % custs.length], branch: B1, date: d, splits: [{ treasury: safe, amount: 1, channel: 'cash' }] });
    } else if (r < 70) {
      kind = 'disburse';
      await call('do_payments_disburse', { party: supp, branch: B1, date: d, splits: [{ treasury: safe, amount: 1, channel: 'cash' }], reason: 'دفعة مقدمة' });
    } else if (r < 82) {
      kind = 'stock';
      await call('do_stock_adjust', { warehouse: W1, lines: [{ variant: variants[i % variants.length], ...(i % 2 ? { qty: -1 } : { qty: 1, cost: 3 }) }], reason: 'تسوية عشوائية' });
    } else if (r < 90) {
      kind = 'treasury_transfer';
      // الاستلام بمستخدم آخر (فصل المهام: المرسل لا يستلم) بعد الحلقة
      transfer = (await call('do_treasury_transfer', { from: safe, to: safe2, amount: 1 })).id;
    } else {
      kind = 'reversal';
      const m = await call('do_journal_post', { branch: B1, date: d, reason: 'قيد للعكس', lines: [{ account: a5130, debit: '1.000', branch: B1 }, { account: a3101, credit: '1.000', branch: B1 }] });
      await call('do_journal_reverse', { entry: m.id, date: d, reason: 'عكس عشوائي' });
    }
    kinds[kind] = (kinds[kind] ?? 0) + 1;
    return transfer;
  };
  await Promise.all(conns.map(async (c) => {
    for (;;) {
      const i = next;
      next += 1;
      if (i >= TOTAL) return;
      await c.query('BEGIN');
      try {
        await c.query('SELECT * FROM app.begin_context($1, $2)', [token('u1'), C1]);
        const t = await one(c, i);
        await c.query('COMMIT');
        if (t) pending.push(t);
        done.ok += 1;
      } catch (err) {
        await c.query('ROLLBACK');
        if (!['40P01', '40001', '55P03'].includes(err.code)) throw new Error(`op ${i}: ${err.code} ${err.detail ?? ''} ${err.message}`);
        done.failed += 1;
      }
    }
  }));
  assert.ok(done.ok >= TOTAL * 0.99, JSON.stringify(done));
  for (const t of pending) must(await other.run('treasury.receive_transfer', { transfer: t, counted: 1 }), 200);
  for (const k of ['cash_sale', 'credit_sale', 'receipt', 'disburse', 'stock', 'treasury_transfer', 'reversal']) assert.ok(kinds[k] > 100, `${k}: ${kinds[k]}`);
  // كل بنود القائمة ok للفترة الجارية
  const all = await checklist(su, cur.id);
  assert.equal(Object.keys(all).length, 16); // R6-9: + مسودات التوريد وفروق التوريد المفتوحة
  assert.deepEqual(await blocked(su, cur.id), [], JSON.stringify(all));
  // كسر متعمد لكل بند ثابت ⇒ يُكشف (ثم يُعاد)
  const breakRow = async (sql, undo, item) => {
    await su.query(sql);
    assert.ok((await blocked(su, cur.id)).includes(item), item);
    await su.query(undo);
  };
  const sb = (await su.query('SELECT warehouse_id, variant_id FROM app.stock_balances WHERE company_id = $1 AND warehouse_id = $2 LIMIT 1', [C1, W1])).rows[0];
  await breakRow(`ALTER TABLE app.stock_balances DISABLE TRIGGER USER; UPDATE app.stock_balances SET value = value + 1 WHERE warehouse_id = '${sb.warehouse_id}' AND variant_id = '${sb.variant_id}'`,
    `UPDATE app.stock_balances SET value = value - 1 WHERE warehouse_id = '${sb.warehouse_id}' AND variant_id = '${sb.variant_id}'; ALTER TABLE app.stock_balances ENABLE TRIGGER USER`, 'inventory');
  await breakRow(`ALTER TABLE app.treasury_balances DISABLE TRIGGER USER; UPDATE app.treasury_balances SET balance = balance + 1 WHERE treasury_id = '${safe}'`,
    `UPDATE app.treasury_balances SET balance = balance - 1 WHERE treasury_id = '${safe}'; ALTER TABLE app.treasury_balances ENABLE TRIGGER USER`, 'treasury');
  await breakRow(`ALTER TABLE app.party_balances DISABLE TRIGGER USER; UPDATE app.party_balances SET balance = balance + 1 WHERE party_id = '${custs[0]}'`,
    `UPDATE app.party_balances SET balance = balance - 1 WHERE party_id = '${custs[0]}'; ALTER TABLE app.party_balances ENABLE TRIGGER USER`, 'party');
  // تحويل مرسل لم يُستلم ⇒ treasury_transit
  must(await boss.run('treasury.transfer', { from: safe, to: safe2, amount: 1 }), 200);
  assert.deepEqual(await blocked(su, cur.id), ['treasury_transit']);
  console.log('K1', JSON.stringify({ ...done, kinds }));
  no500(app);
});

test('G11 لا كود حساب ولا اسم قطاع ولا قالب ولا دور حرفي في دوال الإقفال والتقارير', async () => {
  const { su } = await setup();
  const fns = (await su.query(`SELECT p.proname, p.prosrc FROM pg_proc p WHERE (p.pronamespace = 'app_private'::regnamespace
      AND p.proname IN ('close_checklist', 'save_close_checks', 'close_period', 'ledger_year_close', 'ledger_movement', 'ledger_seal', 'seal_digest',
        'verify_ledger_seals', 'safe_date', 'guard_period_balances', 'check_document_tax', 'do_periods_soft_close', 'do_periods_check', 'do_periods_close',
        'do_periods_reopen', 'do_periods_close_year'))
    OR (p.pronamespace = 'app'::regnamespace AND p.proname IN ('report_trial_balance', 'report_profit_loss', 'report_balance_sheet', 'report_treasury',
        'list_my_approvals', 'read_close_checklist', 'worker_ledger_daily_totals', 'worker_ledger_rebuild', 'worker_ledger_seal', 'worker_ledger_check'))`)).rows;
  assert.equal(fns.length, 26);
  const sectors = (await su.query('SELECT key FROM app.sector_templates')).rows.map((r) => r.key);
  const templates = (await su.query('SELECT DISTINCT key FROM app.accounting_templates')).rows.map((r) => r.key);
  const roles = (await su.query('SELECT key FROM app.posting_roles')).rows.map((r) => r.key);
  for (const f of fns) {
    assert.doesNotMatch(f.prosrc.replace(/'0'::xid8/g, ''), /'[0-9]{1,6}'/, `${f.proname}: كود حساب حرفي`);
    for (const s of [...sectors, ...templates]) assert.ok(!new RegExp(`'${s}'`).test(f.prosrc), `${f.proname}: ${s}`);
    // أسماء بنود القائمة نص عرض (check_item := '...')، ونوع المراقبة ليس دوراً
    const clean = f.prosrc.replace(/check_item := '[a-z_]+'/g, '').replace(/control_kind = '(inventory|treasury)'/g, '');
    for (const r of roles) assert.ok(!new RegExp(`'${r}'`).test(clean), `${f.proname}: دور ${r} حرفي`);
  }
});
