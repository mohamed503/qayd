// R6-5 أساس نقطة البيع: الوردية والدرج (1–4، 10، 13)، نطاق المشغّل (5)، الموافقات والسياسات (6، 7، 11، 12)، الأسعار والتقريب والميزان (8، 9، 14).
// كل اختبار من شركة جديدة فارغة عبر HTTP: المالك من الإدارة، والكاشير من جهاز بيع معتمد بالـPIN.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { must, startApp } from './app.mjs';
import { enroll } from './device-kit.mjs';
import { person, v7 } from './ops-kit.mjs';
import { approvalCode, approvalHash } from '../../server/v2/commands/registry.js';

const rid = (r) => must(r, 200).body.result.id;
const SPEC = { currency: 'LYD', timezone: 'Africa/Tripoli', activity: { name: 'عام', sector: 'general' }, branch: { name: 'الرئيسي' }, warehouse: { name: 'المحل' } };
const num = (x) => (x === null || x === undefined ? null : Number(x));
const ROLE_ID = { owner: 1, company_manager: 2, branch_manager: 3, accountant: 4, cashier: 5, warehouse_keeper: 6 };
const roleId = (k) => (ROLE_ID[k] ? `00000000-0000-7000-9000-00000000000${ROLE_ID[k]}` : k);
const PIN = { cashier: '480917', cashier2: '519306', supervisor: '736204', manager: '902614' };
/** الرفض برمزه، ويعيد السبب المسمّى. */
const why = (r, status, code) => {
  must(r, status);
  assert.equal(r.body.error, code, JSON.stringify(r.body));
  return r.body.details?.reason ?? r.body.field;
};
const no500 = (app) => assert.deepEqual(app.logs.filter((l) => l.status === 500), []);

async function fresh(name) {
  const app = await startApp();
  const su = app.su;
  const owner = await person(app, null, { n: 0, mfa: true });
  const company = rid(await owner.run('org.create_company', { name, ...SPEC }));
  await su.query("UPDATE app.approval_policies SET status = 'retired' WHERE company_id = $1 AND status = 'active'", [company]);
  const run = (type, payload, extra = {}) => owner.run(type, payload, { company, ...extra });
  const get = (path) => owner.get(`/companies/${company}${path}`);
  const one = async (sql, params = []) => (await su.query(sql, [company, ...params])).rows[0];
  const branch = (await one('SELECT id FROM app.branches WHERE company_id = $1')).id;
  const wh = (await one('SELECT id FROM app.warehouses WHERE company_id = $1')).id;
  const activity = (await one('SELECT id FROM app.activities WHERE company_id = $1')).id;
  const today = (await su.query("SELECT (now() AT TIME ZONE 'Africa/Tripoli')::date::text AS d")).rows[0].d;
  const safe = rid(await run('treasuries.create', { kind: 'safe', name: 'الخزنة', branch }));
  must(await run('opening.post', { event: 'opening_treasury', branch, date: today, amount: 5000, treasury_id: safe }), 200);

  /** نقطة بيع بدرجها. */
  const register = async (rname = 'كاشير 1') => {
    const reg = rid(await run('org.create_register', { branch, warehouse: wh, name: rname }));
    const drawer = rid(await run('treasuries.create', { kind: 'drawer', name: `درج ${rname}`, branch, register: reg }));
    return { id: reg, drawer };
  };
  /** جهاز معتمد على نقطة البيع، داخل بمفتاحه. op: أمر من الجهاز بسياق المشغّل. */
  const device = async (reg) => {
    const code = must(await run('devices.issue_code', { label: `جهاز ${crypto.randomUUID().slice(0, 6)}` }), 200).body.code;
    const dev = await enroll(app, code);
    must(await run('devices.approve', { device: dev.id, register: reg }, { expected: 1 }), 200);
    await dev.signIn();
    dev.op = (type, payload, extra = {}) => dev.post(`/pos/commands/${type}`, { operationId: v7(), version: 1, payload, ...extra });
    dev.read = (path) => dev.get(`/pos${path}`);
    return dev;
  };
  /** مستخدم بدور في الشركة (نطاق الفرع افتراضياً) وPIN، ويدخل على الجهاز إن أُعطي. */
  const staff = async (role, { pin, scope = { branch } } = {}) => {
    const c = await app.user(`s${crypto.randomUUID().slice(0, 8)}@x.test`);
    await su.query("INSERT INTO app.company_memberships (id, company_id, user_id, status) VALUES (gen_random_uuid(), $1, $2, 'active')", [company, c.id]);
    await su.query(`INSERT INTO app.role_grants (id, company_id, membership_id, role_id, branch_id, warehouse_id, granted_by)
      SELECT gen_random_uuid(), m.company_id, m.id, $3, $4, $5, $6 FROM app.company_memberships m WHERE m.company_id = $1 AND m.user_id = $2`,
    [company, c.id, roleId(role), scope.branch ?? null, scope.warehouse ?? null, owner.id]);
    await su.query('UPDATE app.sessions SET reauth_at = now(), mfa_at = now() WHERE user_id = $1', [c.id]);
    c.membership = (await one('SELECT id FROM app.company_memberships WHERE company_id = $1 AND user_id = $2', [c.id])).id;
    c.run = (type, payload, extra = {}) => c.post(`/companies/${company}/commands/${type}`, { operationId: v7(), version: 1, payload, ...extra });
    c.read = (path) => c.get(`/companies/${company}${path}`);
    if (pin) { must(await c.run('pins.set', { pin }), 200); c.pin = pin; }
    return c;
  };
  const signOn = async (dev, who) => must(await dev.pin(who.membership, who.pin), 200);
  /** صافي حساب الدور في الأستاذ. */
  const netRole = async (role) => {
    const acc = (await one('SELECT account_id FROM app.account_determination WHERE company_id = $1 AND role = $2 AND account_id IS NOT NULL ORDER BY valid_from DESC LIMIT 1', [role])).account_id;
    return num((await one('SELECT coalesce(sum(amount), 0) AS b FROM app.journal_lines WHERE company_id = $1 AND account_id = $2', [acc])).b);
  };
  const book = async (treasury) => num((await one(`SELECT coalesce(sum(l.amount), 0) AS b FROM app.journal_lines l
    JOIN app.treasuries t ON t.company_id = l.company_id AND t.account_id = l.account_id WHERE l.company_id = $1 AND t.id = $2`, [treasury])).b);
  /** رصيد دفتري افتتاحي للدرج (لاختبار الفروق والإيداع). */
  const fund = async (drawer, amount) => must(await run('opening.post', { event: 'opening_treasury', branch, date: today, amount, treasury_id: drawer }), 200);
  const product = async (pname, price = 10, extra = {}) => {
    const p = rid(await run('catalog.create_product', { kind: 'goods', name: pname, unit: 'قطعة', activity, price, options: [], variants: [{ values: [], ...extra }] }));
    return { product: p, variant: (await one('SELECT id FROM app.product_variants WHERE company_id = $1 AND product_id = $2', [p])).id };
  };
  return { app, su, owner, company, run, get, one, branch, wh, activity, today, safe, register, device, staff, signOn, netRole, book, fund, product };
}

test('POS1 درج واحد = وردية واحدة: فتحان متزامنان ينجح أحدهما فقط، والكاشير لا يفتح ورديتين، ولا أحد يفتح فوق وردية مفتوحة', async () => {
  const f = await fresh('نقطة بيع 1');
  const r1 = await f.register('كاشير 1');
  const r2 = await f.register('كاشير 2');
  const a = await f.staff('cashier', { pin: PIN.cashier });
  const b = await f.staff('cashier', { pin: PIN.cashier2 });
  const d1 = await f.device(r1.id);
  await f.signOn(d1, a);

  const both = await Promise.all([d1.op('pos.open_shift', { openingCount: 0 }), d1.op('pos.open_shift', { openingCount: 0 })]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  assert.equal(both.find((r) => r.status === 409).body.details.reason, 'SHIFT_ALREADY_OPEN');
  assert.equal(Number((await f.one("SELECT count(*) AS n FROM app.pos_shifts WHERE company_id = $1 AND status <> 'closed'")).n), 1);
  // كاشير آخر على الجهاز نفسه، والمالك من الإدارة: الدرج مشغول
  await f.signOn(d1, b);
  assert.equal(why(await d1.op('pos.open_shift', { openingCount: 0 }), 409, 'STATE_CONFLICT'), 'SHIFT_ALREADY_OPEN');
  assert.equal(why(await f.run('pos.open_shift', { register: r1.id, openingCount: 0 }), 409, 'STATE_CONFLICT'), 'SHIFT_ALREADY_OPEN');
  // صاحب الوردية لا يفتح أخرى على نقطة ثانية
  assert.equal(why(await a.run('pos.open_shift', { register: r2.id, openingCount: 0 }), 409, 'STATE_CONFLICT'), 'CASHIER_HAS_SHIFT');
  must(await b.run('pos.open_shift', { register: r2.id, openingCount: 0 }), 200);
  // رقم الوردية من عدّاد المستندات، والحالة تظهر لصاحبها
  await f.signOn(d1, a);
  const drawer = must(await d1.read('/drawer'), 200).body;
  assert.match(drawer.shift.number, /^[A-Z]{2,}-.*SH|SH-/);
  assert.equal(drawer.shift.mine, true);
  no500(f.app);
});

test('POS2+3 إغلاق أعمى: الكاشير لا يرى المتوقع والمشرف يراه؛ عجز 3.000 ضمن السقف يُقفل ويُرحّل، وفرق فوق السقف معلّق ثم يُعتمد', async () => {
  const f = await fresh('نقطة بيع 2');
  const r = await f.register();
  await f.fund(r.drawer, 100);
  const cashier = await f.staff('cashier', { pin: PIN.cashier });
  const dev = await f.device(r.id);
  await f.signOn(dev, cashier);

  const sid = rid(await dev.op('pos.open_shift', { openingCount: 100, denominations: [{ value: 50, quantity: 1 }, { value: 10, quantity: 5 }] }));
  const blind = must(await dev.read('/drawer'), 200).body;
  assert.equal(blind.supervisor, false);
  assert.equal(blind.shift.expected, null, 'الكاشير لا يرى المتوقع');
  assert.equal(blind.drawer.book, null);
  const sup = must(await f.get(`/pos-drawer?register=${r.id}`), 200).body;
  assert.equal(sup.supervisor, true);
  assert.equal(num(sup.shift.expected), 100);
  // تقرير الوردية للكاشير بلا متوقع أيضاً
  assert.equal(must(await dev.read(`/shifts/${sid}`), 200).body.shift.expected, null);

  const before = await f.netRole('cash_over_short');
  // الفئات لا تساوي المعدود ⇒ رفض مسمّى
  assert.equal(why(await dev.op('pos.close_shift', { shift: sid, count: 97, denominations: [{ value: 50, quantity: 2 }] }), 422, 'VALIDATION'), 'SUM_MISMATCH');
  must(await dev.op('pos.close_shift', { shift: sid, count: 97, denominations: [{ value: 50, quantity: 1 }, { value: 10, quantity: 4 }, { value: 7, quantity: 1 }] }), 200);
  const closed = await f.one('SELECT status, expected, close_difference FROM app.pos_shifts WHERE company_id = $1 AND id = $2', [sid]);
  assert.deepEqual([closed.status, num(closed.expected), num(closed.close_difference)], ['closed', 100, -3]);
  assert.equal(await f.netRole('cash_over_short') - before, 3, 'العجز مدين في حساب فروق العد');
  assert.equal(await f.book(r.drawer), 97);
  const z = must(await dev.read(`/shifts/${sid}`), 200).body;
  assert.equal(num(z.shift.expected), 100, 'بعد الإغلاق يظهر المتوقع في تقرير Z');
  assert.equal(z.counts.filter((x) => x.phase === 'close').length, 3);

  // وردية ثانية: زيادة 20 فوق سقف الكاشير (5) ⇒ معلّقة بلا قيد
  const s2 = rid(await dev.op('pos.open_shift', { openingCount: 97 }));
  const entries = Number((await f.one('SELECT count(*) AS n FROM app.journal_entries WHERE company_id = $1')).n);
  must(await dev.op('pos.close_shift', { shift: s2, count: 117 }), 200);
  assert.equal((await f.one('SELECT status FROM app.pos_shifts WHERE company_id = $1 AND id = $2', [s2])).status, 'pending');
  assert.equal(Number((await f.one('SELECT count(*) AS n FROM app.journal_entries WHERE company_id = $1')).n), entries, 'لا قيد قبل الاعتماد');
  assert.equal(why(await dev.op('pos.close_shift', { shift: s2, count: 117 }), 409, 'STATE_CONFLICT'), 'APPROVAL_REQUIRED');
  assert.equal(why(await dev.op('pos.close_shift', { shift: s2, count: 118 }), 409, 'STATE_CONFLICT'), 'COUNT_MISMATCH');
  // لا وردية جديدة والدرج معلّق
  assert.equal(why(await dev.op('pos.open_shift', { openingCount: 117 }), 409, 'STATE_CONFLICT'), 'SHIFT_ALREADY_OPEN');
  // المشرف بجلسته: بلا إعادة عدّ
  must(await f.run('pos.close_shift', { shift: s2, count: 117 }), 200);
  const s2row = await f.one('SELECT status, approved_by FROM app.pos_shifts WHERE company_id = $1 AND id = $2', [s2]);
  assert.deepEqual([s2row.status, s2row.approved_by], ['closed', f.owner.id]);
  assert.equal(await f.book(r.drawer), 117);
  assert.equal(why(await f.run('pos.close_shift', { shift: s2, count: 117 }), 409, 'STATE_CONFLICT'), 'SHIFT_CLOSED');
  no500(f.app);
});

test('POS4 الإقفال: وردية مفتوحة تمنع إقفال الفترة (OPEN_SHIFTS) وتظهر في قائمة الفحص، وبعد إغلاقها يمر', async () => {
  const f = await fresh('نقطة بيع 4');
  const r = await f.register();
  const cashier = await f.staff('cashier', { pin: PIN.cashier });
  const dev = await f.device(r.id);
  await f.signOn(dev, cashier);
  const sid = rid(await dev.op('pos.open_shift', { openingCount: 0 }));
  const periods = (await f.app.su.query(`SELECT p.id FROM app.periods p WHERE p.company_id = $1 AND p.start_date <= $2::date ORDER BY p.start_date`, [f.company, f.today])).rows;
  const period = periods.pop();
  assert.ok(period, 'فترة اليوم');
  for (const p of periods) must(await f.run('periods.close', { period: p.id }), 200); // الفترات السابقة فارغة
  must(await f.run('periods.check', { period: period.id }), 200);
  const items = must(await f.get(`/periods/${period.id}/checklist`), 200).body.items;
  const item = items.find((x) => x.item === 'open_shift');
  assert.equal(item?.status, 'blocked', JSON.stringify(items));
  assert.deepEqual(item.detail.shifts.map((x) => x.id ?? x), [sid]);
  assert.equal(why(await f.run('periods.close', { period: period.id }), 409, 'STATE_CONFLICT'), 'OPEN_SHIFTS');
  must(await dev.op('pos.close_shift', { shift: sid, count: 0 }), 200);
  const again = await f.run('periods.close', { period: period.id });
  assert.notEqual(again.body?.details?.reason, 'OPEN_SHIFTS', JSON.stringify(again.body));
  no500(f.app);
});

test('POS5 نطاق المشغّل: الكاشير من الجهاز لا ينفّذ إلا أوامر pos.* المعلّمة (OPERATOR_SCOPE)، ولا نقطة بيع غير جهازه، وبلا PIN لا شيء', async () => {
  const f = await fresh('نقطة بيع 5');
  const r = await f.register();
  const r2 = await f.register('كاشير 2');
  const manager = await f.staff('company_manager', { pin: PIN.manager, scope: {} });
  const dev = await f.device(r.id);
  assert.equal(why(await dev.op('pos.open_shift', { openingCount: 0 }), 401, 'PIN_REQUIRED'), undefined);
  await f.signOn(dev, manager);
  const { variant } = await f.product('ماء');
  // المدير يملك المخزون والقيود في الإدارة، لكن ليس من جهاز البيع
  assert.equal((await dev.op('stock.adjust', { warehouse: f.wh, lines: [{ variant, qty: 5 }], reason: 'تجربة نطاق' })).body.error, 'OPERATOR_SCOPE');
  const acc = crypto.randomUUID();
  assert.equal((await dev.op('journal.post', { branch: f.branch, date: f.today, reason: 'تجربة نطاق',
    lines: [{ account: acc, debit: '1', branch: f.branch }, { account: acc, credit: '1', branch: f.branch }] })).body.error, 'OPERATOR_SCOPE');
  assert.equal((await dev.op('pos.set_settings', { scan_sound: true })).body.error, 'OPERATOR_SCOPE');
  assert.equal((await dev.op('pos.review_opening_difference', { shift: crypto.randomUUID() })).body.error, 'OPERATOR_SCOPE');
  assert.equal(why(await dev.op('pos.open_shift', { register: r2.id, openingCount: 0 }), 403, 'OPERATOR_SCOPE'), undefined);
  const sid = rid(await dev.op('pos.open_shift', { openingCount: 0 }));
  assert.equal(Number((await f.one('SELECT count(*) AS n FROM app.pos_shifts WHERE company_id = $1 AND id = $2 AND register_id = $3', [sid, r.id])).n), 1);
  // قراءات الجهاز محصورة بنقطته
  const status = must(await dev.read('/drawer'), 200).body;
  assert.equal(status.register.id, r.id);
  // بعد خروج المشغّل لا أمر ولا قراءة
  must(await dev.post('/devices/pin/logout', {}), 200);
  assert.equal((await dev.read('/drawer')).body.error, 'PIN_REQUIRED');
  no500(f.app);
});

test('POS6+11+12 رمز الموافقة: مرة واحدة، 120 ثانية، مربوط بالبصمة ونقطة البيع، لا يعتمد الطالب نفسه، وسقف المعتمد', async () => {
  const f = await fresh('نقطة بيع 6');
  const r = await f.register();
  const r2 = await f.register('كاشير 2');
  await f.fund(r.drawer, 500);
  const cashier = await f.staff('cashier', { pin: PIN.cashier });
  const supervisor = await f.staff('branch_manager', { pin: PIN.supervisor });
  const dev = await f.device(r.id);
  await f.signOn(dev, cashier);
  const sid = rid(await dev.op('pos.open_shift', { openingCount: 500 }));
  // الكاشير: نقل نقد حتى 500 بلا موافقة (سياسة cap)؛ نجعلها «موافقة» لهذا الاختبار
  must(await f.run('pos.set_policy', { role: roleId('cashier'), action: 'cash_move', mode: 'approval' }), 200);
  assert.equal(why(await dev.op('pos.cash_drop', { shift: sid, amount: 40 }), 409, 'STATE_CONFLICT'), 'APPROVAL_REQUIRED');

  const ask = async (amount) => rid(await dev.op('pos.request_approval', { action: 'cash_move', shift: sid, kind: 'drop', amount }));
  // الرمز بجلسة المشرف (إدارة): الرمز يُعاد له ولا يُخزَّن
  const req = await ask(40);
  const issued = must(await supervisor.run('pos.issue_approval', { request: req }), 200).body;
  assert.match(issued.code, /^[0-9]{6}$/);
  const stored = await f.one('SELECT code_hash, approved_by, via, expires_at - issued_at AS ttl FROM app.pos_approval_tokens WHERE company_id = $1 AND id = $2', [req]);
  assert.equal(stored.code_hash.toString('hex'), approvalHash(req, issued.code));
  assert.deepEqual([stored.approved_by, stored.via, stored.ttl.seconds ?? stored.ttl.minutes * 60], [supervisor.id, 'code', 120]);
  assert.equal(why(await supervisor.run('pos.issue_approval', { request: req }), 409, 'STATE_CONFLICT'), 'APPROVAL_ISSUED');
  // رمز خاطئ، ثم بصمة مختلفة (مبلغ آخر)، ثم الصحيح، ثم إعادة استعماله
  assert.equal(why(await dev.op('pos.cash_drop', { shift: sid, amount: 40, approval: { request: req, code: issued.code === '000000' ? '111111' : '000000' } }), 409, 'STATE_CONFLICT'), 'APPROVAL_INVALID');
  assert.equal(why(await dev.op('pos.cash_drop', { shift: sid, amount: 30, approval: { request: req, code: issued.code } }), 409, 'STATE_CONFLICT'), 'APPROVAL_CART_CHANGED');
  must(await dev.op('pos.cash_drop', { shift: sid, amount: 40, approval: { request: req, code: issued.code } }), 200);
  assert.equal(why(await dev.op('pos.cash_drop', { shift: sid, amount: 40, approval: { request: req, code: issued.code } }), 409, 'STATE_CONFLICT'), 'APPROVAL_USED');

  // انتهاء الصلاحية بعد 120 ثانية
  const late = await ask(25);
  const lateCode = must(await supervisor.run('pos.issue_approval', { request: late }), 200).body.code;
  await f.su.query(`SET session_replication_role = replica; UPDATE app.pos_approval_tokens SET issued_at = issued_at - interval '121 seconds', expires_at = expires_at - interval '121 seconds'
    WHERE company_id = $1 AND id = $2; SET session_replication_role = origin`.replace('$1', `'${f.company}'`).replace('$2', `'${late}'`));
  assert.equal(why(await dev.op('pos.cash_drop', { shift: sid, amount: 25, approval: { request: late, code: lateCode } }), 409, 'STATE_CONFLICT'), 'APPROVAL_EXPIRED');

  // لا يعتمد الطالب نفسه، وسقف المعتمد للخصم (مدير الفرع 30٪)
  const cart = { lines: [], discount: 10 };
  const own = rid(await f.run('pos.request_approval', { action: 'invoice_discount', register: r.id, value: 10, cart }));
  assert.equal(why(await f.run('pos.issue_approval', { request: own }), 409, 'STATE_CONFLICT'), 'APPROVAL_SELF');
  const big = rid(await f.run('pos.request_approval', { action: 'invoice_discount', register: r.id, value: 40, cart }));
  assert.equal(why(await supervisor.run('pos.issue_approval', { request: big }), 409, 'STATE_CONFLICT'), 'APPROVAL_OVER_CAP');
  // الكاشير لا يعتمد أصلاً
  must(await dev.op('pos.issue_approval', { request: big }), 403);

  // (12) رمز صادر على نقطة بيع لا يصلح لأخرى ولو للطالب نفسه
  const moved = await ask(20);
  const movedCode = must(await supervisor.run('pos.issue_approval', { request: moved }), 200).body.code;
  must(await dev.op('pos.close_shift', { shift: sid, count: 460 }), 200);
  await f.fund(r2.drawer, 50);
  const dev2 = await f.device(r2.id);
  await f.signOn(dev2, cashier);
  const sid2 = rid(await dev2.op('pos.open_shift', { openingCount: 50 }));
  assert.equal(why(await dev2.op('pos.cash_drop', { shift: sid2, amount: 20, approval: { request: moved, code: movedCode } }), 409, 'STATE_CONFLICT'), 'APPROVAL_CART_CHANGED');

  // (11) سقف المشرف للفروق: زيادة 80 فوق سقف مدير الفرع (50) ⇒ يرفض، والمالك يعتمد
  must(await dev2.op('pos.close_shift', { shift: sid2, count: 130 }), 200);
  assert.equal(why(await supervisor.run('pos.close_shift', { shift: sid2, count: 130 }), 409, 'STATE_CONFLICT'), 'APPROVAL_OVER_CAP');
  assert.equal((await f.one('SELECT status FROM app.pos_shifts WHERE company_id = $1 AND id = $2', [sid2])).status, 'pending');
  must(await f.run('pos.close_shift', { shift: sid2, count: 130 }), 200);
  no500(f.app);
});

test('POS7 السياسات حسب الدور (سماح/منع/سقف/موافقة)، وسقف الخصم = الأصغر من حد الدور وحد المتجر', async () => {
  const f = await fresh('نقطة بيع 7');
  const r = await f.register();
  const r2 = await f.register('كاشير 2');
  await f.fund(r.drawer, 1000);
  const cashier = await f.staff('cashier', { pin: PIN.cashier });
  const dev = await f.device(r.id);
  await f.signOn(dev, cashier);
  const sid = rid(await dev.op('pos.open_shift', { openingCount: 1000 }));
  const mine = must(await dev.read('/policies'), 200).body;
  assert.equal(mine.policies.void_cart.mode, 'allow');
  assert.equal(mine.policies.line_discount.mode, 'approval');
  assert.deepEqual([mine.policies.cash_move.mode, num(mine.policies.cash_move.cap)], ['cap', 500]);
  // السقف: ضمنه يمر، وفوقه موافقة؛ والمنع يرفض بلا طلب موافقة
  must(await dev.op('pos.cash_drop', { shift: sid, amount: 100 }), 200);
  assert.equal(why(await dev.op('pos.cash_drop', { shift: sid, amount: 600 }), 409, 'STATE_CONFLICT'), 'APPROVAL_REQUIRED');
  must(await f.run('pos.set_policy', { role: roleId('cashier'), action: 'cash_move', mode: 'deny' }), 200);
  assert.equal(must(await dev.read('/policies'), 200).body.policies.cash_move.mode, 'deny');
  assert.equal(why(await dev.op('pos.cash_drop', { shift: sid, amount: 10 }), 409, 'STATE_CONFLICT'), 'POLICY_DENIED');
  must(await f.run('pos.set_policy', { role: roleId('cashier'), action: 'cash_move', mode: 'allow' }), 200);
  must(await dev.op('pos.cash_drop', { shift: sid, amount: 600 }), 200);
  // سياسة السقف تحتاج مبلغاً
  assert.equal(why(await f.run('pos.set_policy', { role: roleId('cashier'), action: 'reprint', mode: 'cap' }), 422, 'VALIDATION'), 'cap');

  // دور مخصص بحد خصم 15٪: متجر 100 ⇒ 15، ومتجر 10 ⇒ 10
  const senior = rid(await f.run('roles.create', { key: 'senior_cashier', name: 'كاشير أول', permissions: ['pos.sell', 'pos.discount', 'pos.shift.open', 'pos.shift.close_own'],
    limits: [{ limit_key: 'pos.discount_max_pct', value: 15 }] }));
  const s2 = await f.staff(senior, { pin: PIN.cashier2 });
  const dev2 = await f.device(r2.id);
  await f.signOn(dev2, s2);
  assert.equal(num(must(await dev2.read('/policies'), 200).body.discount_cap), 15);
  must(await f.run('pos.set_settings', { discount_max_pct: 10 }), 200);
  assert.equal(num(must(await dev2.read('/policies'), 200).body.discount_cap), 10);
  must(await f.run('pos.set_settings', { discount_max_pct: 20 }), 200);
  const p = await f.product('صابون', 10);
  const q = must(await dev2.post('/pos/quote', { cart: { lines: [{ variant: p.variant, qty: 1, discount: 12 }, { variant: p.variant, qty: 1, discount: 16 }] } }), 200).body;
  assert.deepEqual(q.lines.map((x) => x.overCap), [false, true]);
  assert.equal(num(q.discount_cap), 15);
  no500(f.app);
});

test('POS8 الأسعار: قائمة الزبون ثم الفرع ثم الشركة، صنف الكرتونة قبل المشتق، وسعر البطاقة آخراً، والمنتهية لا تُطبّق', async () => {
  const f = await fresh('نقطة بيع 8');
  const r = await f.register();
  const cashier = await f.staff('cashier', { pin: PIN.cashier });
  const dev = await f.device(r.id);
  await f.signOn(dev, cashier);
  const a = await f.product('مياه', 10);
  must(await f.run('catalog.add_unit', { variant: a.variant, unit: 'كرتونة', factor: 24 }), 200);
  const b = await f.product('عصير', 7);
  const cust = rid(await f.run('parties.create', { kind: 'person', name: 'زبون القائمة', roles: ['customer'] }));
  const units = async (customer) => {
    const x = must(await dev.read(`/price?variant=${a.variant}${customer ? `&customer=${customer}` : ''}`), 200).body;
    return Object.fromEntries(x.units.map((u) => [u.unit, [num(u.price), u.source, u.derived]]));
  };
  // بلا قوائم: البطاقة، والكرتونة مشتقة ×24
  assert.deepEqual(await units(), { قطعة: [10, 'card', false], كرتونة: [240, 'card', true] });

  const list = async (name, items, assign) => {
    const id = rid(await f.run('prices.create_list', { name }));
    must(await f.run('prices.set_items', { list: id, items }), 200);
    must(await f.run('prices.assign', { list: id, ...assign }), 200);
    return id;
  };
  await list('الجملة', [{ variant: a.variant, unit: 'قطعة', price: 9 }], { scope: 'company' });
  assert.deepEqual(await units(), { قطعة: [9, 'list', false], كرتونة: [216, 'list', true] }, 'الكرتونة مشتقة من سعر القائمة');
  const l2 = await list('الفرع', [{ variant: a.variant, unit: 'قطعة', price: 8.5 }, { variant: a.variant, unit: 'كرتونة', price: 190 }], { scope: 'branch', branch: f.branch });
  assert.deepEqual(await units(), { قطعة: [8.5, 'list', false], كرتونة: [190, 'list', false] }, 'صنف الكرتونة الصريح قبل المشتق');
  await list('زبون', [{ product: a.product, unit: 'قطعة', price: 8 }], { scope: 'customer', customer: cust });
  assert.deepEqual((await units(cust)).قطعة, [8, 'list', false]);
  assert.deepEqual((await units(cust)).كرتونة, [192, 'list', true], 'المستوى أولاً: قائمة الزبون (مشتقة ×24) تغلب صنف كرتونة الفرع');
  // قائمة منتهية لا تُطبّق، وقائمة معطلة لا تُطبّق
  const [y] = (await f.su.query("SELECT ($1::date - 1)::text AS y", [f.today])).rows;
  await list('قديمة', [{ variant: b.variant, unit: 'قطعة', price: 1 }], { scope: 'company', startsOn: '2026-01-01', endsOn: y.y });
  assert.equal(num(must(await dev.read(`/price?variant=${b.variant}`), 200).body.units[0].price), 7);
  must(await f.run('prices.update_list', { list: l2, status: 'inactive' }, { expected: 2 }), 200);
  assert.deepEqual((await units()).قطعة, [9, 'list', false]);
  // معاينة الإدارة = تسعير الكاشير، والفائز أولاً
  const pv = must(await f.get(`/price-preview?variant=${a.variant}&unit=${encodeURIComponent('قطعة')}&customer=${cust}&branch=${f.branch}`), 200).body.items;
  assert.equal(pv[0].winner, true);
  assert.deepEqual([num(pv[0].price), pv[0].level], [8, 1]);
  assert.equal(pv.at(-1).source, 'card');
  no500(f.app);
});

test('POS9 التقريب النقدي: مطفأ افتراضياً؛ 47.380 بخطوة 0.250 = 47.500 (الأقرب) و47.250 (لصالح الزبون)', async () => {
  const f = await fresh('نقطة بيع 9');
  const r = await f.register();
  const cashier = await f.staff('cashier', { pin: PIN.cashier });
  const dev = await f.device(r.id);
  await f.signOn(dev, cashier);
  const p = await f.product('جبن', 47.38);
  const quote = async () => must(await dev.post('/pos/quote', { cart: { lines: [{ variant: p.variant, qty: 1 }] } }), 200).body;
  const off = await quote();
  assert.deepEqual([num(off.total), num(off.cash_total)], [47.38, 47.38]);
  assert.equal(must(await dev.read('/settings'), 200).body.settings.rounding_step, null);
  must(await f.run('pos.set_settings', { rounding_step: 0.25, rounding_mode: 'nearest' }), 200);
  assert.deepEqual([num((await quote()).total), num((await quote()).cash_total)], [47.38, 47.5]);
  must(await f.run('pos.set_settings', { rounding_mode: 'customer' }), 200);
  assert.equal(num((await quote()).cash_total), 47.25);
  // خطوة غير مسموحة تُرفض، والإطفاء يعيد الإجمالي كما هو
  must(await f.run('pos.set_settings', { rounding_step: 0.3 }), 422);
  must(await f.run('pos.set_settings', { rounding_step: null }), 200);
  assert.equal(num((await quote()).cash_total), 47.38);
  // الكاشير لا يغيّر الإعدادات
  must(await dev.op('pos.set_settings', { rounding_step: 1 }), 403);
  no500(f.app);
});

test('POS10 فرق الافتتاح: يحمل الوردية السابقة ولا يُحمَّل على الفاتح؛ ضمن السقف يفتح وينتظر المراجعة، وفوقه موافقة ثم يفتح', async () => {
  const f = await fresh('نقطة بيع 10');
  const r = await f.register();
  await f.fund(r.drawer, 100);
  const c1 = await f.staff('cashier', { pin: PIN.cashier });
  const c2 = await f.staff('cashier', { pin: PIN.cashier2 });
  const supervisor = await f.staff('branch_manager', { pin: PIN.supervisor });
  const dev = await f.device(r.id);
  await f.signOn(dev, c1);
  const s1 = rid(await dev.op('pos.open_shift', { openingCount: 100 }));
  must(await dev.op('pos.close_shift', { shift: s1, count: 100 }), 200);

  // الفاتح الثاني يعدّ 98: فرق 2- ضمن سقف 5 ⇒ يفتح، ويحمل الوردية السابقة، وينتظر مراجعة
  await f.signOn(dev, c2);
  const before = await f.netRole('cash_over_short');
  const s2 = rid(await dev.op('pos.open_shift', { openingCount: 98 }));
  const row = await f.one(`SELECT previous_shift_id, opening_difference, opening_book, opening_reviewed_by, close_difference FROM app.pos_shifts
    WHERE company_id = $1 AND id = $2`, [s2]);
  assert.deepEqual([row.previous_shift_id, num(row.opening_difference), num(row.opening_book), row.opening_reviewed_by, row.close_difference], [s1, -2, 100, null, null]);
  assert.equal(await f.netRole('cash_over_short') - before, 2, 'العجز يُرحَّل لفروق الصندوق لا على الفاتح');
  const sup = must(await f.get(`/pos-drawer?register=${r.id}`), 200).body;
  assert.equal(num(sup.shift.expected), 98, 'المتوقع يبدأ من المعدود');
  // المراجعة: الكاشير لا يراجع، والمشرف يراجع مرة واحدة
  must(await dev.op('pos.review_opening_difference', { shift: s2 }), 403);
  must(await supervisor.run('pos.review_opening_difference', { shift: s2 }), 200);
  assert.equal((await f.one('SELECT opening_reviewed_by FROM app.pos_shifts WHERE company_id = $1 AND id = $2', [s2])).opening_reviewed_by, supervisor.id);
  must(await dev.op('pos.close_shift', { shift: s2, count: 98 }), 200);

  // فوق السقف (زيادة 22) ⇒ موافقة؛ الطلب بالعدّ، والرمز من المشرف، ثم يفتح ومراجَع
  await f.signOn(dev, c1);
  assert.equal(why(await dev.op('pos.open_shift', { openingCount: 120 }), 409, 'STATE_CONFLICT'), 'APPROVAL_REQUIRED');
  const req = rid(await dev.op('pos.request_approval', { action: 'opening_difference', count: 120 }));
  const code = must(await supervisor.run('pos.issue_approval', { request: req }), 200).body.code;
  // عدّ مختلف عن المطلوب ⇒ البصمة تغيّرت
  assert.equal(why(await dev.op('pos.open_shift', { openingCount: 121, approval: { request: req, code } }), 409, 'STATE_CONFLICT'), 'APPROVAL_CART_CHANGED');
  const s3 = rid(await dev.op('pos.open_shift', { openingCount: 120, approval: { request: req, code } }));
  const r3 = await f.one('SELECT previous_shift_id, opening_difference, opening_approval_id, opening_reviewed_by FROM app.pos_shifts WHERE company_id = $1 AND id = $2', [s3]);
  assert.deepEqual([r3.previous_shift_id, num(r3.opening_difference), r3.opening_approval_id, r3.opening_reviewed_by], [s2, 22, req, supervisor.id]);
  no500(f.app);
});

test('POS13 الإيداع والعهدة: إيداع 300 يُنقص المتوقع 300، واستلام عهدة 100 يزيده 100، والإيداع فوق سقف الكاشير يحتاج موافقة', async () => {
  const f = await fresh('نقطة بيع 13');
  const r = await f.register();
  await f.fund(r.drawer, 1000);
  const cashier = await f.staff('cashier', { pin: PIN.cashier });
  const dev = await f.device(r.id);
  await f.signOn(dev, cashier);
  const sid = rid(await dev.op('pos.open_shift', { openingCount: 1000 }));
  const expected = async () => num(must(await f.get(`/pos-drawer?register=${r.id}`), 200).body.shift.expected);
  const safeBefore = await f.book(f.safe);
  must(await dev.op('pos.cash_drop', { shift: sid, amount: 300, reason: 'إيداع منتصف اليوم' }), 200);
  assert.equal(await expected(), 700);
  assert.equal(await f.book(r.drawer), 700);
  assert.equal(await f.book(f.safe), safeBefore, 'في الطريق حتى تستلمه الخزنة');
  // لا يُودَع أكثر مما في الدرج، والإيداع فوق سقف 500 بلا موافقة يُرفض
  assert.equal(why(await dev.op('pos.cash_drop', { shift: sid, amount: 900 }), 422, 'VALIDATION'), 'EXCEEDS_DRAWER');
  assert.equal(why(await dev.op('pos.cash_drop', { shift: sid, amount: 600 }), 409, 'STATE_CONFLICT'), 'APPROVAL_REQUIRED');

  // عهدة من الخزنة: يرسلها المالك، ويراها الكاشير واردة، ويستلمها
  const tr = rid(await f.run('treasury.transfer', { from: f.safe, to: r.drawer, amount: 100 }));
  const floats = must(await dev.read('/floats'), 200).body.items;
  assert.deepEqual(floats.map((x) => [x.transfer_id, num(x.amount)]), [[tr, 100]]);
  must(await dev.op('pos.receive_float', { shift: sid, transfer: tr }), 200);
  assert.equal(await expected(), 800);
  assert.equal(must(await dev.read('/floats'), 200).body.items.length, 0);
  assert.equal(why(await dev.op('pos.receive_float', { shift: sid, transfer: tr }), 409, 'STATE_CONFLICT'), 'TRANSFER_RECEIVED');
  const z = must(await dev.read(`/shifts/${sid}`), 200).body;
  assert.deepEqual(z.moves.map((m) => [m.kind, num(m.amount)]).sort(), [['drop', 300], ['float', 100]]);
  must(await dev.op('pos.close_shift', { shift: sid, count: 800 }), 200);
  assert.equal((await f.one('SELECT status, close_difference FROM app.pos_shifts WHERE company_id = $1 AND id = $2', [sid])).status, 'closed');
  no500(f.app);
});

/** EAN-13 برقم تحقق صحيح. */
const ean13 = (d12) => d12 + ((10 - ([...d12].reduce((s, ch, i) => s + Number(ch) * (i % 2 ? 3 : 1), 0) % 10)) % 10);

test('POS14 الرمز والميزان والسلة: باركود المتغير والكرتونة، ملصق الوزن والسعر، PLU مجهول، رمز مجهول، تسعير السلة = تسعير الصنف، والمجموعات للإدارة فقط', async () => {
  const f = await fresh('نقطة بيع 14');
  const r = await f.register();
  const cashier = await f.staff('cashier', { pin: PIN.cashier });
  const dev = await f.device(r.id);
  await f.signOn(dev, cashier);
  const a = await f.product('حليب', 2.5);
  const unit = rid(await f.run('catalog.add_unit', { variant: a.variant, unit: 'كرتونة', factor: 12 }));
  must(await f.run('catalog.add_barcode', { variant: a.variant, barcode: '6211000000017' }), 200);
  must(await f.run('catalog.add_barcode', { variant: a.variant, barcode: '6211000000024', unit }), 200);
  const lookup = async (code) => dev.read(`/lookup?code=${code}`);
  const one = must(await lookup('6211000000017'), 200).body;
  assert.deepEqual([one.kind, one.variant_id, num(one.quantity), num(one.price), one.unit], ['barcode', a.variant, 1, 2.5, 'قطعة']);
  const ctn = must(await lookup('6211000000024'), 200).body;
  assert.deepEqual([ctn.kind, ctn.unit, num(ctn.factor), num(ctn.price), ctn.by_factor], ['unit_barcode', 'كرتونة', 12, 30, true]);
  assert.equal(why(await lookup('NOPE-1'), 409, 'STATE_CONFLICT'), 'CODE_UNKNOWN');

  // الميزان: مطفأ ⇒ الملصق رمز مجهول؛ مفعّل ⇒ وزن/سعر من الملصق
  const b = await f.product('جبنة بالوزن', 8);
  must(await f.run('pos.set_scale_plu', { variant: b.variant, plu: '00123' }), 200);
  const weight = ean13('210012301250');
  assert.equal(weight, '2100123012503');
  assert.equal(why(await lookup(weight), 409, 'STATE_CONFLICT'), 'CODE_UNKNOWN');
  must(await f.run('pos.set_settings', { scale_enabled: true }), 200);
  const w = must(await lookup(weight), 200).body;
  assert.deepEqual([w.kind, w.variant_id, num(w.quantity), num(w.price), w.weighed], ['scale_weight', b.variant, 1.25, 8, true]);
  const pr = must(await lookup(ean13('220012304000')), 200).body;
  assert.deepEqual([pr.kind, num(pr.quantity)], ['scale_price', 0.5]);
  assert.equal(why(await lookup(ean13('210099901000')), 409, 'STATE_CONFLICT'), 'SCALE_PLU_UNKNOWN');
  assert.equal(why(await lookup('2100123012507'), 409, 'STATE_CONFLICT'), 'CODE_UNKNOWN', 'رقم تحقق خاطئ ليس ملصق ميزان');
  // PLU مأخوذ لا يتكرر
  assert.equal(why(await f.run('pos.set_scale_plu', { variant: a.variant, plu: '00123' }), 422, 'VALIDATION'), 'PLU_TAKEN');

  // تسعير السلة من الخادم = فحص السعر لكل سطر
  await f.run('prices.create_list', { name: 'عامة' }).then(async (x) => {
    const list = rid(x);
    must(await f.run('prices.set_items', { list, items: [{ variant: a.variant, unit: 'قطعة', price: 2.25 }] }), 200);
    must(await f.run('prices.assign', { list, scope: 'company' }), 200);
  });
  const check = must(await dev.read(`/price?variant=${a.variant}`), 200).body.units;
  const q = must(await dev.post('/pos/quote', { cart: { lines: [{ variant: a.variant, qty: 2 }, { variant: a.variant, unit: 'كرتونة', qty: 1 }, { variant: b.variant, qty: 1.25 }] } }), 200).body;
  assert.deepEqual(q.lines.slice(0, 2).map((x) => num(x.price)), check.map((u) => num(u.price)));
  assert.deepEqual(q.lines.map((x) => num(x.net)), [4.5, 27, 10]);
  assert.equal(num(q.total), 41.5);
  assert.match(q.fingerprint, /^[0-9a-f]{64}$/);
  // سعر يدوي مختلف يُعلَّم manual
  const m = must(await dev.post('/pos/quote', { cart: { lines: [{ variant: a.variant, qty: 1, price: 2 }] } }), 200).body;
  assert.equal(m.lines[0].source, 'manual');

  // المجموعات السريعة: من الإدارة فقط، وتظهر في كتالوج الكاشير
  assert.equal(must(await dev.op('pos.set_quick_groups', { groups: [] }), 403).body.error, 'OPERATOR_SCOPE');
  must(await f.run('pos.set_quick_groups', { groups: [{ name: 'ألبان', color: 'sky', products: [a.product] }] }), 200);
  const groups = must(await dev.read('/settings'), 200).body.quick_groups;
  assert.deepEqual(groups.map((g) => [g.name, g.color]), [['ألبان', 'sky']]);
  const cat = must(await dev.read(`/catalog?q=${encodeURIComponent('حليب')}`), 200).body.items;
  assert.deepEqual(cat.map((x) => [x.variant_id, x.groups.length, x.plu]), [[a.variant, 1, null]]);
  no500(f.app);
});

test('POS15 شاشة «الرمز السري»: حالة كل عضو (معيَّن، غير معيَّن، مقفل بعد 5)، والمسح يعيده غير معيَّن، ولا ملح ولا متحقق في الرد، والكاشير ممنوع', async () => {
  const f = await fresh('نقطة بيع 15');
  const r = await f.register();
  const a = await f.staff('cashier', { pin: PIN.cashier });
  const b = await f.staff('cashier', { pin: PIN.cashier2 });
  const c = await f.staff('cashier');
  const dev = await f.device(r.id);
  for (let i = 0; i < 5; i += 1) must(await dev.pin(b.membership, '000000'), i < 4 ? 401 : 403);
  const state = async () => Object.fromEntries(must(await f.get('/member-pins'), 200).body.items.map((x) => [x.id, x.pin]));
  const s = await state();
  assert.deepEqual([s[a.membership], s[b.membership], s[c.membership]], ['set', 'locked', 'none']);
  const raw = JSON.stringify(must(await f.get('/member-pins'), 200).body);
  assert.doesNotMatch(raw, /salt|verifier|attempts/);
  must(await f.run('pins.clear', { membership: b.membership, reason: 'أُقفل بعد محاولات خاطئة' }), 200);
  assert.equal((await state())[b.membership], 'none');
  must(await a.read('/member-pins'), 403);
  no500(f.app);
});
