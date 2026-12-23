// أوامر العضوية والأدوار والشركة والمجموعة عبر HTTP (H15).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { assertCommands, COMMANDS } from '../../server/v2/commands/registry.js';
import { ID, pool as makePool, ROLE, token, uid } from './harness.mjs';
import { must, PW, startApp } from './app.mjs';
import { person, snapshot, v7 } from './ops-kit.mjs';
import { enroll } from './device-kit.mjs';

const START = async () => {
  const app = await startApp();
  await app.su.query('CREATE SCHEMA test_domain');
  return app;
};
// R6-2B: أمر يكتب حدثين في معاملة واحدة (opening_stock.post) يُختار منهما المطلوب؛ المعرّف v7 لا يرتب حدثين في الملّي ثانية نفسها
const last = async (app, action = null) => (await app.su.query('SELECT * FROM app.audit_events ORDER BY tx DESC, (action = $1) DESC NULLS LAST, id DESC LIMIT 1', [action])).rows[0];
const version = async (app, t, id) => (await app.su.query(`SELECT version FROM app.${t} WHERE id = $1`, [id])).rows[0].version;

test('C1 كل أمر معلن (22 + 7 للأجهزة وPIN + 13 للكتالوج + 4 للمخزون + 2 للتخفيض + 8 للحجوزات + 9 للتحويل والجرد + 8 للدفعات والبدائل + 7 لطلبات الفروع + 12 لمحرك القيود + 12 للقبض والصرف + 4 للعملات + 9 للموافقات والمصروفات والرواتب + 5 للفترات + 1 للافتتاح + 3 للفروع والمخازن ونقاط البيع + 3 لمسودات أول المدة + 2 للبراند + 7 للقطع ومسودات المناقلة والطلب + 6 لمسودات القيد والافتتاح + 1 لإلغاء البُعد الإلزامي + 12 للجزء ب من المحاسبة + 11 لتسوية المصرف + 7 لفاتورة الشراء + 12 للكتالوج الاحترافي + 16 لنقطة البيع وقوائم الأسعار + 11 للبيع + 9 للمرتجع) عبر HTTP: أثر واحد، نتيجة بمرجعها، إعادة بلا أثر، وسطر تدقيق أو سجل أمني', async () => {
  const app = await START();
  const boss = await person(app, 'owner', { mfa: true });
  const done = new Set();
  /** ينفذ ثم يعيد بالمعرّف نفسه. */
  const run = async (who, type, payload, { action, entity, expected, company, replayable = true, audited = true } = {}) => {
    const op = v7();
    const r = must(await who.run(type, payload, { op, expected, company }), 200).body;
    assert.deepEqual([r.operationId, r.status, r.replayed, r.warnings], [op, 'committed', false, []], type);
    assert.match(r.result.id, /^[0-9a-f-]{36}$/);
    if (action) {
      const e = await last(app, action);
      assert.deepEqual([e.action, e.operation_id, e.actor_id, e.entity_type], [action, op, who.id, entity], type);
      assert.ok(e.session_id);
    } else if (audited) {
      assert.equal((await app.su.query('SELECT kind FROM app.security_events WHERE user_id = $1 ORDER BY id DESC LIMIT 1', [who.id])).rows[0].kind, type.replace('.', '_'));
    }
    if (replayable) {
      const before = await snapshot(app.su);
      const again = must(await who.run(type, payload, { op, expected, company }), 200).body;
      assert.deepEqual([again.replayed, again.result, again.code], [true, r.result, r.code], type);
      assert.deepEqual(await snapshot(app.su), before, type);
    }
    done.add(type);
    return r.code ? { ...r.result, code: r.code } : r.result;
  };
  // الدعوة: رسالة، قبول فعلي، عضوية
  const inv = await run(boss, 'members.invite', { email: 'New.Staff@x.test', grants: [{ role: ROLE.cashier, branch: ID.branch(1) }] }, { action: 'member_invited', entity: 'invitation' });
  const staff = app.client();
  must(await staff.post('/auth/invitations/register', { token: await app.link('new.staff@x.test', 'invitation'), displayName: 'كاشير', password: PW }), 200);
  staff.id = (await staff.get('/auth/me')).body.id;
  assert.equal((await last(app)).action, 'invitation_accepted');
  assert.equal((await last(app)).operation_id, null);
  must(await staff.get(`/companies/${ID.company(1)}/registers`), 200);
  assert.equal((await app.su.query('SELECT used_by FROM app.invitations WHERE id = $1', [inv.id])).rows[0].used_by, staff.id);
  const inv2 = await run(boss, 'members.invite', { email: 'gone@x.test', grants: [] }, { action: 'member_invited', entity: 'invitation' });
  const goneLink = await app.link('gone@x.test', 'invitation');
  await run(boss, 'members.revoke_invitation', { invitation: inv2.id }, { action: 'invitation_revoked', entity: 'invitation' });
  must(await app.client().post('/auth/invitations/register', { token: goneLink, displayName: 'x', password: PW }), 400);

  const role = await run(boss, 'roles.create', { key: 'sales', name: 'مبيعات', permissions: ['orders.view', 'pos.sell'], limits: [] }, { action: 'role_created', entity: 'role' });
  const role2 = await run(boss, 'roles.update', { role: role.id, name: 'مبيعات 2', status: 'active', permissions: ['orders.view', 'pos.discount'], limits: [{ limit_key: 'pos.discount_max_pct', value: 5 }] }, { action: 'role_updated', entity: 'role', expected: 1 });
  assert.equal(role2.version, 2);
  const changes = (await app.su.query('SELECT c.field, c.old_value AS o, c.new_value AS n FROM app.audit_changes c JOIN app.audit_events e ON e.id = c.event_id WHERE e.entity_id = $1 ORDER BY 1', [role.id])).rows;
  assert.deepEqual(changes, [{ field: 'limits', o: null, n: [['pos.discount_max_pct', 5, null]] }, { field: 'name', o: 'مبيعات', n: 'مبيعات 2' }, { field: 'permissions', o: ['orders.view', 'pos.sell'], n: ['orders.view', 'pos.discount'] }]);

  const sm = (await app.su.query('SELECT id FROM app.company_memberships WHERE user_id = $1', [staff.id])).rows[0].id;
  const g = await run(boss, 'roles.grant', { membership: sm, role: role.id, branch: null, expires: new Date(Date.now() + 1e8).toISOString(), reason: 'مؤقت للموسم' }, { action: 'role_granted', entity: 'role_grant' });
  assert.equal((await last(app)).reason, 'مؤقت للموسم');
  await run(boss, 'roles.revoke', { grant: g.id, reason: 'انتهى الموسم' }, { action: 'role_revoked', entity: 'role_grant', expected: g.version });
  const x = await run(boss, 'roles.set_exception', { membership: sm, permission: 'pos.sell', effect: 'deny', branch: ID.branch(1) }, { action: 'exception_deny', entity: 'permission_exception' });
  await run(boss, 'roles.revoke_exception', { exception: x.id }, { action: 'exception_revoked', entity: 'permission_exception', expected: x.version });
  await run(boss, 'members.set_status', { membership: sm, status: 'suspended' }, { action: 'member_suspended', entity: 'membership', expected: await version(app, 'company_memberships', sm) });
  assert.deepEqual((await app.su.query("SELECT field, old_value AS o, new_value AS n FROM app.audit_changes c JOIN app.audit_events e ON e.id = c.event_id WHERE e.action = 'member_suspended'")).rows, [{ field: 'status', o: 'active', n: 'suspended' }]);
  await run(boss, 'members.set_status', { membership: sm, status: 'active' }, { action: 'member_active', entity: 'membership', expected: await version(app, 'company_memberships', sm) });

  // الملكية
  const heir = await person(app, 'cashier', { mfa: true });
  const o1 = await run(boss, 'org.offer_ownership', { membership: heir.membership }, { action: 'ownership_offered', entity: 'ownership_offer' });
  await run(boss, 'org.cancel_ownership', { offer: o1.id }, { action: 'ownership_cancelled', entity: 'ownership_offer' });
  const o2 = await run(boss, 'org.offer_ownership', { membership: heir.membership }, { action: 'ownership_offered', entity: 'ownership_offer' });
  await run(heir, 'org.accept_ownership', { offer: o2.id }, { action: 'ownership_accepted', entity: 'ownership_offer' });
  await run(boss, 'org.set_sod_mode', { mode: 'self_approval_logged' }, { action: 'sod_self_approval_logged', entity: 'company' });

  // شركة جديدة ومجموعة ونقل
  const founder = await person(app, null, { n: 0, mfa: true });
  const spec = { name: 'متجر جديد', currency: 'LYD', timezone: 'Africa/Tripoli', activity: { name: 'ملابس', sector: 'clothing' }, branch: { name: 'الرئيسي' }, warehouse: { name: 'المحل' } }; // R6-1
  const made = await run(founder, 'org.create_company', spec, { action: 'company_created', entity: 'company' });
  assert.equal(await (async () => (await app.su.query('SELECT count(*)::int AS n FROM app.companies WHERE created_by = $1', [founder.id])).rows[0].n)(), 1);
  const burst = v7();
  const many = await Promise.all(Array.from({ length: 10 }, () => founder.run('org.create_company', spec, { op: burst })));
  assert.deepEqual([...new Set(many.map((r) => must(r, 200).body.result.id))].length, 1);
  const group = (await app.su.query('SELECT group_id AS g FROM app.companies WHERE id = $1', [made.id])).rows[0].g;
  const peer = await person(app, null, { n: 0 });
  const gm = await run(founder, 'org.group_add_member', { group, user: peer.id });
  await run(founder, 'org.group_set_permission', { membership: gm.id, permission: 'group.companies.create', on: true });
  const rep = await run(founder, 'org.grant_reports', { groupMembership: gm.id }, { action: 'group_granted', entity: 'group_grant', company: made.id });
  await run(founder, 'org.revoke_reports', { grant: rep.id }, { action: 'group_revoked', entity: 'group_grant', company: made.id });
  await run(founder, 'org.group_set_status', { membership: gm.id, status: 'suspended' });
  const other = await person(app, null, { n: 0, mfa: true });
  const target = (await run(other, 'org.create_company', { ...spec, name: 'شركة الآخر' }, { action: 'company_created', entity: 'company' })).id;
  const toGroup = (await app.su.query('SELECT group_id AS g FROM app.companies WHERE id = $1', [target])).rows[0].g;
  const t1 = await run(founder, 'org.request_transfer', { toGroup }, { action: 'transfer_requested', entity: 'company_transfer', company: made.id });
  await run(founder, 'org.cancel_transfer', { transfer: t1.id }, { action: 'transfer_cancelled', entity: 'company_transfer', company: made.id });
  const t2 = await run(founder, 'org.request_transfer', { toGroup }, { action: 'transfer_requested', entity: 'company_transfer', company: made.id });
  await run(other, 'org.accept_transfer', { transfer: t2.id }, { action: 'transfer_accepted', entity: 'company_transfer' });
  assert.equal((await app.su.query('SELECT group_id AS g FROM app.companies WHERE id = $1', [made.id])).rows[0].g, toGroup);
  // الأجهزة وPIN (R3-5): الرمز يعود بالإعادة نفسها ولا يُخزَّن
  const issued = await run(boss, 'devices.issue_code', { label: 'كاشير 1' }, { action: 'device_code_issued', entity: 'device_enrollment' });
  assert.match(issued.code, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  const dev = await enroll(app, issued.code);
  await run(boss, 'devices.approve', { device: dev.id, register: ID.register(1) }, { action: 'device_approved', entity: 'device', expected: 1 });
  await run(boss, 'devices.assign', { device: dev.id, register: ID.register(1, 2), reason: 'نقل للفرع الثاني' }, { action: 'device_assigned', entity: 'device', expected: 2 });
  await run(boss, 'devices.unassign', { device: dev.id }, { action: 'device_unassigned', entity: 'device', expected: 3 });
  await run(boss, 'devices.set_status', { device: dev.id, status: 'suspended', reason: 'جهاز مفقود' }, { action: 'device_suspended', entity: 'device', expected: 4 });
  await run(boss, 'pins.set', { pin: '480917' }, { action: 'pin_set', entity: 'membership' });
  await run(boss, 'pins.clear', { membership: boss.membership, reason: 'نسي الرمز' }, { action: 'pin_cleared', entity: 'membership' });
  // الكتالوج (R4-1)
  const attr = await run(boss, 'catalog.define_attribute', { key: 'size', name: 'المقاس', values: ['S'] }, { action: 'attribute_defined', entity: 'attribute_definition' });
  await run(boss, 'catalog.add_attribute_values', { definition: attr.id, values: ['M'] }, { action: 'attribute_values_added', entity: 'attribute_definition' });
  const cat = await run(boss, 'catalog.create_category', { name: 'ملابس' }, { action: 'category_created', entity: 'category' });
  const brand = await run(boss, 'catalog.create_brand', { name: 'براند' }, { action: 'brand_created', entity: 'brand' }); // R6-2B
  await run(boss, 'catalog.update_brand', { brand: brand.id, name: 'براند أ', status: 'active' }, { action: 'brand_updated', entity: 'brand', expected: 1 });
  const vals = (await app.su.query('SELECT id FROM app.attribute_values WHERE definition_id = $1 ORDER BY position, id', [attr.id])).rows.map((x) => x.id);
  const prod = await run(boss, 'catalog.create_product', { kind: 'goods', name: 'قميص', category: cat.id, unit: 'قطعة', price: 10, options: [attr.id], variants: [{ values: [vals[0]] }] }, { action: 'product_created', entity: 'product' });
  await run(boss, 'catalog.update_product', { product: prod.id, name: 'قميص', category: cat.id, price: 12, status: 'active' }, { action: 'product_updated', entity: 'product', expected: 1 });
  await run(boss, 'catalog.add_variants', { product: prod.id, variants: [{ values: [vals[1]] }] }, { action: 'product_variants_added', entity: 'product' });
  const [v1, v2] = await Promise.all(vals.map(async (x) => (await app.su.query('SELECT id FROM app.product_variants WHERE combo_key = $1', [x])).rows[0].id));
  await run(boss, 'catalog.update_variant', { variant: v1, price: 11, status: 'active' }, { action: 'variant_updated', entity: 'product_variant', expected: 1 });
  const unit = await run(boss, 'catalog.add_unit', { variant: v1, unit: 'كرتونة', factor: 12 }, { action: 'unit_added', entity: 'product_variant' });
  await run(boss, 'catalog.add_barcode', { variant: v1, barcode: 'C1-1', unit: unit.id }, { action: 'barcode_added', entity: 'product_variant' });
  await run(boss, 'catalog.remove_barcode', { barcode: 'C1-1' }, { action: 'barcode_removed', entity: 'product_variant' });
  await run(boss, 'catalog.set_reference_cost', { variant: v1, cost: 4, source: 'فاتورة' }, { action: 'reference_cost_set', entity: 'product_variant' });
  await run(boss, 'catalog.set_recipe', { variant: v1, components: [{ variant: v2, qty: 2 }] }, { action: 'recipe_set', entity: 'product_variant' });
  await run(boss, 'templates.apply', { template: 'clothing', activity: ID.activity(1) }, { action: 'template_applied', entity: 'template_application' });
  // R6-4 الكتالوج الاحترافي (0089–0092): القاموس، التعبئة بالسلسلة، الوحدة الأساسية، فروق القيم، الحقول، والاستيراد
  await run(boss, 'catalog.add_unit_name', { name: 'لفة', kind: 'count' }, { action: 'unit_name_added', entity: 'unit_name' });
  const un = (await app.su.query("SELECT id, version FROM app.unit_names WHERE company_id = $1 AND name = 'لفة'", [ID.company(1)])).rows[0];
  await run(boss, 'catalog.set_unit_name_status', { unit_name: un.id, status: 'inactive' }, { action: 'unit_name_updated', entity: 'unit_name', expected: un.version });
  await run(boss, 'catalog.set_packaging', { product: prod.id, levels: [{ unit: 'علبة', contains: 6, can_buy: true, buy_default: true }] }, { action: 'product_packaging_set', entity: 'product' });
  await run(boss, 'catalog.set_value_extras', { product: prod.id, extras: [{ value: vals[1], extra: 1.5 }] }, { action: 'product_value_extras_set', entity: 'product' });
  const plain = await run(boss, 'catalog.create_product', { kind: 'goods', name: 'زيت C1', unit: 'قطعة', price: 3, options: [], variants: [{ values: [] }] }, { action: 'product_created', entity: 'product' });
  await run(boss, 'catalog.change_base_unit', { product: plain.id, unit: 'لتر' }, { action: 'product_base_unit_changed', entity: 'product', expected: await version(app, 'products', plain.id) });
  const fld = await run(boss, 'catalog.define_field', { key: 'origin', name: 'بلد المنشأ', type: 'list', options: ['ليبيا', 'تركيا'], invoice_column: true }, { action: 'item_field_defined', entity: 'item_field' });
  await run(boss, 'catalog.update_field', { field: fld.id, print: true }, { action: 'item_field_updated', entity: 'item_field', expected: await version(app, 'item_field_definitions', fld.id) });
  await run(boss, 'catalog.set_field_values', { product: plain.id, values: [{ field: fld.id, value: 'ليبيا' }] }, { action: 'product_fields_set', entity: 'product' });
  const imp = { rows: [{ row: 2, name: 'صنف مستورد C1', unit: 'قطعة', price: 4, packs: [{ unit: 'كرتونة', contains: 24 }] }], new_fields: [] };
  { // المعاينة لا تكتب شيئاً: لا حدث تدقيق ولا سجل أمني، والإعادة بالمعرّف نفسه ترد النتيجة نفسها
    const products = async () => (await app.su.query('SELECT count(*)::int AS n FROM app.products')).rows[0].n;
    const n0 = await products();
    const op = v7();
    const r = must(await boss.run('catalog.import_preview', imp, { op }), 200).body;
    assert.deepEqual([r.status, r.replayed, r.result.preview.counts.products, r.result.preview.counts.packs, r.result.preview.errors], ['committed', false, 1, 1, []]);
    assert.equal(await products(), n0);
    // الإعادة ترد المرجع وحده (نوع ومعرّف) كسائر الأوامر، بلا أثر؛ والعدّادات للتنفيذ الأول
    const replay = async (type, body, o, ref) => {
      const before = await snapshot(app.su);
      const again = must(await boss.run(type, body, { op: o }), 200).body;
      assert.deepEqual([again.replayed, again.result], [true, ref], type);
      assert.deepEqual(await snapshot(app.su), before, type);
    };
    await replay('catalog.import_preview', imp, op, { type: 'catalog_import_preview', id: op, version: null });
    const body = { ...imp, fingerprint: r.result.preview.fingerprint };
    const opI = v7();
    const ri = must(await boss.run('catalog.import', body, { op: opI }), 200).body;
    assert.deepEqual([ri.status, ri.replayed, ri.result.imported], ['committed', false, { products: 1, variants: 1, packs: 1, exists: 0 }]);
    const e = await last(app, 'product_import_done');
    assert.deepEqual([e.action, e.operation_id, e.actor_id, e.entity_type], ['product_import_done', opI, boss.id, 'product']);
    await replay('catalog.import', body, opI, { type: 'catalog_import', id: opI, version: null });
    done.add('catalog.import_preview');
    done.add('catalog.import');
  }
  // R4-2: دفتر المخزون
  const W = ID.warehouse(1);
  await run(boss, 'stock.open', { warehouse: W, lines: [{ variant: v2, qty: 5, cost: 2 }] }, { action: 'stock_opened', entity: 'stock_document' });
  // R6-2: مسودات أول المدة (حفظ، تعديل، ترحيل، حذف)
  const W2 = ID.warehouse(1, 2);
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Tripoli' });
  const od = await run(boss, 'opening_stock.save', { warehouse: W2, date: today, lines: [{ variant: v2, qty: 3, cost: 2 }] }, { action: 'stock_draft_saved', entity: 'stock_draft' });
  await run(boss, 'opening_stock.save', { draft: od.id, version: 1, warehouse: W2, date: today, lines: [{ variant: v2, qty: 4, cost: 2 }] }, { action: 'stock_draft_saved', entity: 'stock_draft' });
  await run(boss, 'opening_stock.post', { draft: od.id, version: 2, reason: 'جرد البداية' }, { action: 'stock_draft_posted', entity: 'stock_draft' });
  const od2 = await run(boss, 'opening_stock.save', { warehouse: W2, date: today, lines: [] }, { action: 'stock_draft_saved', entity: 'stock_draft' });
  await run(boss, 'opening_stock.delete', { draft: od2.id, version: 1 }, { action: 'stock_draft_deleted', entity: 'stock_draft' });
  await run(boss, 'stock.adjust', { warehouse: W, lines: [{ variant: v2, qty: 1 }], reason: 'عدّ الرف' }, { action: 'stock_adjusted', entity: 'stock_document' });
  const sd = await run(boss, 'stock.dispose', { warehouse: W, kind: 'damage', lines: [{ variant: v2, qty: 1 }], reason: 'تلف' }, { action: 'stock_disposed', entity: 'stock_document' });
  await run(boss, 'stock.reverse', { document: sd.id, reason: 'سُجّل خطأ' }, { action: 'stock_reversed', entity: 'stock_document' });
  // R5-3: التخفيض إلى صافي القيمة وعكسه
  await run(boss, 'stock.writedown', { warehouse: W, variant: v2, amount: 1, reason: 'هبوط السعر' }, { action: 'stock_writedown_recorded', entity: 'stock_writedown' });
  // R6-4A: ملف المورد، وفاتورة الشراء (حفظ، ترحيل، عكس بالرمز، حذف مسودة)، وتفضيلات الأعمدة وإعدادات الفاتورة
  const supX = await run(boss, 'parties.create', { kind: 'organization', name: 'مورد C1', roles: ['supplier'] }, { action: 'party_created', entity: 'party' });
  await run(boss, 'suppliers.set_profile', { party: supX.id, payment_terms_days: 30 }, { action: 'supplier_profile_set', entity: 'supplier_profile' });
  const piX = await run(boss, 'purchases.save', { branch: ID.branch(1), warehouse: W, supplier: supX.id, date: today, supplier_no: 'C1-PI', lines: [{ variant: v2, qty: 2, price: 3 }] },
    { action: 'purchase_draft_saved', entity: 'purchase_invoice' });
  await run(boss, 'purchases.post', { invoice: piX.id, version: 1 }, { action: 'purchase_invoice_posted', entity: 'purchase_invoice' });
  await run(boss, 'purchases.reverse', { invoice: piX.id, version: 2, reason: 'فاتورة مكررة' }, { action: 'purchase_invoice_reversed', entity: 'purchase_invoice' });
  const pi2X = await run(boss, 'purchases.save', { branch: ID.branch(1), warehouse: W, date: today, lines: [] }, { action: 'purchase_draft_saved', entity: 'purchase_invoice' });
  await run(boss, 'purchases.delete', { invoice: pi2X.id, version: 1 }, { action: 'purchase_draft_deleted', entity: 'purchase_invoice' });
  await run(boss, 'ui.set_prefs', { screen: 'purchase_invoice', prefs: { columns: ['item', 'qty', 'price'], density: 'compact' } }, { action: 'ui_prefs_saved', entity: 'user_ui_prefs' });
  await run(boss, 'invoice_settings.set', { kind: 'purchase_invoice', settings: { required_columns: ['item', 'qty', 'price'], require_supplier_no: true } },
    { action: 'invoice_settings_set', entity: 'document_ui_settings' });
  // R6-4B: أبعاد المتغير، أمر الشراء، إذن الاستلام، التكاليف الإضافية، ومرتجع المشتريات (17 أمراً)
  await run(boss, 'catalog.set_variant_measures', { variant: v2, weight_kg: 1.5, volume_m3: 0.02 }, { action: 'variant_measures_set', entity: 'product_variant' });
  const po1 = await run(boss, 'po.save', { branch: ID.branch(1), warehouse: W, supplier: supX.id, date: today, lines: [{ variant: v2, qty: 4, price: 3 }] }, { action: 'purchase_order_saved', entity: 'purchase_order' });
  await run(boss, 'po.approve', { order: po1.id, version: 1 }, { action: 'purchase_order_approved', entity: 'purchase_order' });
  const poDel = await run(boss, 'po.save', { branch: ID.branch(1), warehouse: W, date: today, lines: [] }, { action: 'purchase_order_saved', entity: 'purchase_order' });
  await run(boss, 'po.delete', { order: poDel.id, version: 1 }, { action: 'purchase_order_deleted', entity: 'purchase_order' });
  const gr1 = await run(boss, 'gr.save', { branch: ID.branch(1), warehouse: W, supplier: supX.id, order: po1.id, date: today, lines: [{ variant: v2, qty: 2, price: 3, order_line: 1 }] }, { action: 'purchase_receipt_saved', entity: 'purchase_receipt' });
  await run(boss, 'gr.post', { receipt: gr1.id, version: 1 }, { action: 'purchase_receipt_posted', entity: 'purchase_receipt' });
  await run(boss, 'gr.reverse', { receipt: gr1.id, version: 2, reason: 'عكس استلام C1' }, { action: 'purchase_receipt_reversed', entity: 'purchase_receipt' });
  const grDel = await run(boss, 'gr.save', { branch: ID.branch(1), warehouse: W, date: today, lines: [] }, { action: 'purchase_receipt_saved', entity: 'purchase_receipt' });
  await run(boss, 'gr.delete', { receipt: grDel.id, version: 1 }, { action: 'purchase_receipt_deleted', entity: 'purchase_receipt' });
  await run(boss, 'po.close', { order: po1.id, version: 2, reason: 'إغلاق متبقي C1' }, { action: 'purchase_order_closed', entity: 'purchase_order' });
  const piB = await run(boss, 'purchases.save', { branch: ID.branch(1), warehouse: W, supplier: supX.id, date: today, supplier_no: 'C1-PIB', lines: [{ variant: v2, qty: 4, price: 5 }] }, { action: 'purchase_draft_saved', entity: 'purchase_invoice' });
  await run(boss, 'purchases.post', { invoice: piB.id, version: 1 }, { action: 'purchase_invoice_posted', entity: 'purchase_invoice' });
  const lc1 = await run(boss, 'lc.save', { branch: ID.branch(1), date: today, invoices: [piB.id], lines: [{ cost_type: 'freight', party: supX.id, settlement: 'credit', currency: 'LYD', amount: 4, method: 'value' }] }, { action: 'landed_cost_saved', entity: 'landed_cost' });
  await run(boss, 'lc.post', { landed_cost: lc1.id, version: 1 }, { action: 'landed_cost_posted', entity: 'landed_cost' });
  await run(boss, 'lc.reverse', { landed_cost: lc1.id, version: 2, reason: 'عكس تكلفة C1' }, { action: 'landed_cost_reversed', entity: 'landed_cost' });
  const lcDel = await run(boss, 'lc.save', { branch: ID.branch(1), date: today, invoices: [], lines: [] }, { action: 'landed_cost_saved', entity: 'landed_cost' });
  await run(boss, 'lc.delete', { landed_cost: lcDel.id, version: 1 }, { action: 'landed_cost_deleted', entity: 'landed_cost' });
  const pr1 = await run(boss, 'purchase_returns.save', { invoice: piB.id, warehouse: W, date: today, reason: 'تالف C1', lines: [{ invoice_line_no: 1, qty: 1 }] }, { action: 'purchase_return_saved', entity: 'purchase_return' });
  await run(boss, 'purchase_returns.post', { return: pr1.id, version: 1 }, { action: 'purchase_return_posted', entity: 'purchase_return' });
  await run(boss, 'purchase_returns.reverse', { return: pr1.id, version: 2, reason: 'عكس مرتجع C1' }, { action: 'purchase_return_reversed', entity: 'purchase_return' });
  const prDel = await run(boss, 'purchase_returns.save', { invoice: piB.id, warehouse: W, date: today, lines: [] }, { action: 'purchase_return_saved', entity: 'purchase_return' });
  await run(boss, 'purchase_returns.delete', { return: prDel.id, version: 1 }, { action: 'purchase_return_deleted', entity: 'purchase_return' });
  await run(boss, 'stock.writedown_reverse', { warehouse: W, variant: v2, amount: 1, reason: 'تعافى السعر' }, { action: 'stock_writedown_reversed', entity: 'stock_writedown' });
  // R4-3: الزبائن والحجوزات
  const cus = await run(boss, 'customers.create', { name: 'زبون', phone: '0911111111', branch: ID.branch(1) }, { action: 'customer_created', entity: 'customer' });
  // R6-1: فرع ومخزن ونقطة بيع بأرقام تلقائية
  const brX = await run(boss, 'org.create_branch', { name: 'فرع C1', prefix: 'CMX' }, { action: 'branch_created', entity: 'branch' });
  const whX = await run(boss, 'org.create_warehouse', { branch: brX.id, name: 'مخزن C1', kind: 'sales' }, { action: 'warehouse_created', entity: 'warehouse' });
  await run(boss, 'org.create_register', { branch: brX.id, warehouse: whX.id, name: 'كاشير C1' }, { action: 'register_created', entity: 'register' });
  await run(boss, 'customers.update', { customer: cus.id, name: 'زبون', phone: '0911111111', verified: true }, { action: 'customer_updated', entity: 'customer', expected: 1 });
  await run(boss, 'reservations.set_policy', { holdHours: 24, autoRelease: false, unverifiedOpenMax: 2, cartMinutes: 15 }, { action: 'reservation_policy_set', entity: 'reservation_policy' });
  const rv = await run(boss, 'reservations.reserve', { branch: ID.branch(1), warehouse: W, customer: cus.id, source: 'phone', lines: [{ variant: v2, qty: 1 }] }, { action: 'reservation_created', entity: 'reservation' });
  await run(boss, 'reservations.extend', { reservation: rv.id, until: new Date(Date.now() + 3600e3).toISOString() }, { action: 'reservation_extended', entity: 'reservation' });
  await app.su.query('INSERT INTO app.branch_warehouses (company_id, branch_id, warehouse_id) VALUES ($1, $2, $3)', [ID.company(1), ID.branch(1), ID.warehouse(1, 3)]);
  must(await boss.run('stock.open', { warehouse: ID.warehouse(1, 3), lines: [{ variant: v2, qty: 2, cost: 2 }] }), 200);
  await run(boss, 'reservations.reallocate', { reservation: rv.id, warehouse: ID.warehouse(1, 3) }, { action: 'reservation_reallocated', entity: 'reservation' });
  await run(boss, 'reservations.confirm', { reservation: rv.id }, { action: 'reservation_confirmed', entity: 'reservation' });
  await run(boss, 'reservations.release', { reservation: rv.id, reason: 'ألغى' }, { action: 'reservation_released', entity: 'reservation' });
  // R4-4: التحويل والجرد
  const TR = uid(4499);
  await app.su.query("INSERT INTO app.warehouses (id, company_id, home_branch_id, code, name, kind) VALUES ($1, $2, $3, 'TR-C1', 'عبور', 'transit')", [TR, ID.company(1), ID.branch(1)]);
  const tr = await run(boss, 'transfers.create', { from: W, to: ID.warehouse(1, 2), lines: [{ variant: v2, qty: 1 }] }, { action: 'stock_transfer_created', entity: 'transfer' });
  await run(boss, 'transfers.approve', { transfer: tr.id, reason: 'اعتماد اختبار' }, { action: 'stock_transfer_approved', entity: 'transfer' });
  await run(boss, 'transfers.dispatch', { transfer: tr.id }, { action: 'stock_transfer_dispatched', entity: 'transfer' });
  await run(boss, 'transfers.receive', { transfer: tr.id, lines: [{ line: 1, qty: 1 }] }, { action: 'stock_transfer_received', entity: 'transfer' });
  const tr2 = await run(boss, 'transfers.create', { from: W, to: ID.warehouse(1, 2), lines: [{ variant: v2, qty: 1 }] }, { action: 'stock_transfer_created', entity: 'transfer' });
  await run(boss, 'transfers.cancel', { transfer: tr2.id, reason: 'إلغاء اختبار' }, { action: 'stock_transfer_cancelled', entity: 'transfer' });
  // R6-2B: قطع التحويل، ومسودات فاتورة المناقلة والطلب من فرع
  const pSer = await run(boss, 'catalog.create_product', { kind: 'goods', name: 'هاتف C1', unit: 'قطعة', activity: ID.activity(1), options: [], variants: [{ values: [] }], tracking: { track_serial: true } }, { action: 'product_created', entity: 'product' });
  const vSer = (await app.su.query('SELECT id FROM app.product_variants WHERE product_id = $1', [pSer.id])).rows[0].id;
  must(await boss.run('stock.open', { warehouse: W, lines: [{ variant: vSer, qty: 1, cost: 100, serials: [{ sn: 'C1SN1' }] }] }), 200);
  const tr3 = await run(boss, 'transfers.create', { from: W, to: ID.warehouse(1, 2), lines: [{ variant: vSer, qty: 1 }] }, { action: 'stock_transfer_created', entity: 'transfer' });
  await run(boss, 'transfers.pick', { transfer: tr3.id, line: 1, units: ['C1SN1'] }, { action: 'stock_transfer_units_picked', entity: 'transfer' });
  const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Tripoli' });
  const td = await run(boss, 'transfer_drafts.save', { from: W, to: ID.warehouse(1, 2), date: day, lines: [{ variant: v2, qty: 1 }] }, { action: 'stock_draft_saved', entity: 'stock_draft' });
  await run(boss, 'transfer_drafts.submit', { draft: td.id, version: 1 }, { action: 'stock_transfer_created', entity: 'transfer' });
  const td2 = await run(boss, 'transfer_drafts.save', { from: W, to: ID.warehouse(1, 2), date: day, lines: [] }, { action: 'stock_draft_saved', entity: 'stock_draft' });
  await run(boss, 'transfer_drafts.delete', { draft: td2.id, version: 1 }, { action: 'stock_draft_deleted', entity: 'stock_draft' });
  const rd = await run(boss, 'request_drafts.save', { branch: ID.branch(1), supplier_branch: ID.branch(1, 2), kind: 'ship_here', date: day, lines: [{ variant: v2, qty: 1 }] }, { action: 'stock_draft_saved', entity: 'stock_draft' });
  await run(boss, 'request_drafts.submit', { draft: rd.id, version: 1 }, { action: 'stock_request_created', entity: 'stock_request' });
  const rd2 = await run(boss, 'request_drafts.save', { branch: ID.branch(1), supplier_branch: ID.branch(1, 2), kind: 'ship_here', date: day, lines: [] }, { action: 'stock_draft_saved', entity: 'stock_draft' });
  await run(boss, 'request_drafts.delete', { draft: rd2.id, version: 1 }, { action: 'stock_draft_deleted', entity: 'stock_draft' });
  const cnt = await run(boss, 'counts.start', { warehouse: W, policy: 'live', scope: 'warehouse' }, { action: 'count_started', entity: 'count' });
  await run(boss, 'counts.record', { session: cnt.id, lines: [{ variant: v2, qty: 4 }] }, { action: 'count_recorded', entity: 'count' });
  await run(boss, 'counts.approve', { session: cnt.id, reason: 'اعتماد جرد' }, { action: 'count_approved', entity: 'count' });
  const cnt2 = await run(boss, 'counts.start', { warehouse: W, policy: 'freeze', scope: 'warehouse' }, { action: 'count_started', entity: 'count' });
  await run(boss, 'counts.cancel', { session: cnt2.id, reason: 'إلغاء جرد' }, { action: 'count_cancelled', entity: 'count' });
  // R4-5A: الدفعات وتفعيل التتبع والبدائل
  const pLot = await run(boss, 'catalog.create_product', { kind: 'goods', name: 'دواء C1', unit: 'علبة', activity: ID.activity(1), options: [], variants: [{ values: [] }], tracking: { track_lot: true, track_expiry: true } }, { action: 'product_created', entity: 'product' });
  const vLot = (await app.su.query('SELECT id FROM app.product_variants WHERE product_id = $1', [pLot.id])).rows[0].id;
  must(await boss.run('stock.open', { warehouse: W, lines: [{ variant: vLot, qty: 4, cost: 3, lots: [{ lot_no: 'C1L1', expiry: '2028-01-01', qty: 2 }, { lot_no: 'C1L2', expiry: '2028-06-01', qty: 2 }] }] }), 200);
  const lotsC1 = (await app.su.query('SELECT id FROM app.lots WHERE variant_id = $1 ORDER BY expiry_date', [vLot])).rows.map((x) => x.id);
  const rvLot = await run(boss, 'reservations.reserve', { branch: ID.branch(1), warehouse: W, customer: cus.id, source: 'phone', lines: [{ variant: vLot, qty: 1 }] }, { action: 'reservation_created', entity: 'reservation' });
  await run(boss, 'reservations.swap_lot', { reservation: rvLot.id, line: 1, lot: lotsC1[1] }, { action: 'reservation_lot_swapped', entity: 'reservation' });
  await run(boss, 'lots.correct_expiry', { lot: lotsC1[0], expiry: '2028-02-01', reason: 'تصحيح' }, { action: 'lot_expiry_corrected', entity: 'lot' });
  await run(boss, 'lots.block', { lot: lotsC1[0], reason: 'حظر' }, { action: 'lot_blocked', entity: 'lot' });
  await run(boss, 'lots.recall', { lot: lotsC1[0], reason: 'سحب' }, { action: 'lot_recalled', entity: 'lot' });
  const pTrk = await run(boss, 'catalog.create_product', { kind: 'goods', name: 'تتبع C1', unit: 'قطعة', activity: ID.activity(1), options: [], variants: [{ values: [] }] }, { action: 'product_created', entity: 'product' });
  await run(boss, 'catalog.enable_tracking', { product: pTrk.id, track_lot: true, warehouses: [] }, { action: 'product_tracking_enabled', entity: 'product' });
  const sg = await run(boss, 'substitutions.create_group', { name: 'بدائل C1' }, { action: 'substitution_group_created', entity: 'substitution_group' });
  await run(boss, 'substitutions.add', { group: sg.id, product: pLot.id }, { action: 'substitution_member_added', entity: 'substitution_group' });
  await run(boss, 'substitutions.remove', { group: sg.id, product: pLot.id }, { action: 'substitution_member_removed', entity: 'substitution_group' });
  // R4-6: التوفر وطلبات الفروع
  const TRB2 = uid(4699);
  await app.su.query("INSERT INTO app.warehouses (id, company_id, home_branch_id, code, name, kind) VALUES ($1, $2, $3, 'TR-C1B2', 'عبور ب2', 'transit')", [TRB2, ID.company(1), ID.branch(1, 2)]);
  must(await boss.run('stock.adjust', { warehouse: ID.warehouse(1, 2), lines: [{ variant: v2, qty: 4, cost: 2 }], reason: 'رصيد اختبار' }), 200);
  await run(boss, 'stock_requests.set_settings', { branch: ID.branch(1, 2), shares: true, low_max: 2 }, { action: 'stock_request_settings_set', entity: 'stock_request' });
  const rq1 = await run(boss, 'stock_requests.create', { register: ID.register(1), supplier_branch: ID.branch(1, 2), kind: 'ship_here', lines: [{ variant: v2, qty: 1 }] }, { action: 'stock_request_created', entity: 'stock_request' });
  await run(boss, 'stock_requests.accept', { request: rq1.id, reason: 'قبول اختبار' }, { action: 'stock_request_accepted', entity: 'stock_request' });
  await run(boss, 'stock_requests.ship', { request: rq1.id, transit: TRB2 }, { action: 'stock_request_shipped', entity: 'stock_request' });
  const rq2 = await run(boss, 'stock_requests.create', { register: ID.register(1), supplier_branch: ID.branch(1, 2), kind: 'pickup_there', lines: [{ variant: v2, qty: 1 }] }, { action: 'stock_request_created', entity: 'stock_request' });
  await run(boss, 'stock_requests.accept', { request: rq2.id, reason: 'قبول اختبار 2' }, { action: 'stock_request_accepted', entity: 'stock_request' });
  await run(boss, 'stock_requests.release', { request: rq2.id, reason: 'تحرير اختبار' }, { action: 'stock_request_released', entity: 'stock_request' });
  const rq3 = await run(boss, 'stock_requests.create', { register: ID.register(1), supplier_branch: ID.branch(1, 2), kind: 'pickup_there', lines: [{ variant: v2, qty: 1 }] }, { action: 'stock_request_created', entity: 'stock_request' });
  await run(boss, 'stock_requests.reject', { request: rq3.id, reason_code: 'sold', note: 'مباع' }, { action: 'stock_request_rejected', entity: 'stock_request' });
  const rq4 = await run(boss, 'stock_requests.create', { register: ID.register(1), supplier_branch: ID.branch(1, 2), kind: 'pickup_there', lines: [{ variant: v2, qty: 1 }] }, { action: 'stock_request_created', entity: 'stock_request' });
  await run(boss, 'stock_requests.cancel', { request: rq4.id, reason: 'إلغاء اختبار' }, { action: 'stock_request_cancelled', entity: 'stock_request' });
  // R5-1: محرك القيود
  const accX = await run(boss, 'accounts.create', { name: 'ضيافة', parent: (await app.su.query("SELECT id FROM app.accounts WHERE company_id = $1 AND code = '5202'", [ID.company(1)])).rows[0].id, posting: true }, // R6-1: بلا رقم ولا نوع
    { action: 'account_created', entity: 'account' });
  await run(boss, 'accounts.update', { account: accX.id, name: 'ضيافة 2' }, { action: 'account_updated', entity: 'account', expected: 1 });
  await run(boss, 'accounts.set_status', { account: accX.id, status: 'inactive' }, { action: 'account_status_set', entity: 'account', expected: 2 });
  await run(boss, 'cost_centers.create', { name: 'الإدارة' }, { action: 'cost_center_created', entity: 'cost_center' });
  const dimX = await run(boss, 'dimensions.define', { key: 'truck', name: 'الشاحنة', values: [{ name: 'شاحنة 1' }] }, { action: 'dimension_defined', entity: 'dimension_definition' });
  await run(boss, 'dimensions.add_value', { dimension: dimX.id, name: 'شاحنة 2' }, { action: 'dimension_value_added', entity: 'dimension_definition' });
  await run(boss, 'accounting.set_profile', { rounding_cap: 0.005 }, { action: 'accounting_profile_set', entity: 'accounting_profile', expected: 1 });
  const cogsX = (await app.su.query("SELECT id FROM app.accounts WHERE company_id = $1 AND code = '5101001'", [ID.company(1)])).rows[0].id;
  await run(boss, 'accounting.map_role', { role: 'cogs', account: cogsX, branch: ID.branch(1), valid_from: '2026-01-01' }, { action: 'determination_set', entity: 'account_determination' });
  const dayX = (await app.su.query("SELECT (now() AT TIME ZONE 'Africa/Tripoli')::date::text AS d")).rows[0].d;
  const expX = [['debit', 'net', 'expense_general'], ['debit', 'tax', 'tax_recoverable'], ['credit', 'total', 'treasury']].flatMap(([side, amount, role], i) =>
    [{ line: i + 1, group: 1, side, amount, role }, { line: i + 4, group: 2, side, amount, role: role === 'treasury' ? 'payables' : role }]);
  const rsX = await run(boss, 'rules.draft', { event: 'expense', valid_from: dayX, lines: expX, conditions: [{ group: 1, attribute: 'settlement', operator: 'eq', values: ['cash'] }, { group: 2, attribute: 'settlement', operator: 'eq', values: ['credit'] }] }, { action: 'rule_set_drafted', entity: 'posting_rule_set' });
  await run(boss, 'rules.validate', { rule_set: rsX.id }, { action: 'rule_set_validated', entity: 'posting_rule_set' });
  await run(boss, 'rules.activate', { rule_set: rsX.id, reason: 'تفعيل اختبار' }, { action: 'rule_set_activated', entity: 'posting_rule_set' });
  // R5-4: الأطراف والخزائن والقبض والصرف والتخصيص والمخصص
  const a1101 = (await app.su.query("SELECT id FROM app.accounts WHERE company_id = $1 AND code = '1101001'", [ID.company(1)])).rows[0].id;
  const pX = await run(boss, 'parties.create', { kind: 'organization', name: 'طرف C1', roles: ['customer', 'supplier'] }, { action: 'party_created', entity: 'party' });
  await run(boss, 'parties.add_role', { party: pX.id, role: 'courier' }, { action: 'party_role_added', entity: 'party' });
  await run(boss, 'credit.set_limit', { party: pX.id, limit: 1000 }, { action: 'party_credit_limit_set', entity: 'party' });
  const tX = await run(boss, 'treasuries.create', { kind: 'safe', name: 'خزنة C1', branch: ID.branch(1), account: a1101 }, { action: 'treasury_created', entity: 'treasury' });
  const tY = await run(boss, 'treasuries.create', { kind: 'safe', name: 'خزنة C1 ب', branch: ID.branch(1, 2), account: a1101 }, { action: 'treasury_created', entity: 'treasury' });
  // بيع آجل مباشر عبر المحرك (لا أمر بيع في هذه المرحلة) ⇒ بند مدين للطرف
  await app.su.query('BEGIN');
  await app.su.query('SELECT * FROM app.begin_context($1, $2)', [token('u1'), ID.company(1)]);
  const saleX = (await app.su.query(`SELECT app_private.ledger_post($1, 'sale', 'sale', $2, $3::date, $4, '{"revenue":100,"discount":0,"tax":0,"total":100,"cost":0}', '{"settlement":"credit"}', $5::jsonb) AS id`,
    [v7(), v7(), dayX, ID.branch(1), JSON.stringify({ parties: { receivables: pX.id } })])).rows[0].id;
  await app.su.query('COMMIT');
  const dX = (await app.su.query("SELECT id FROM app.open_items WHERE entry_id = $1 AND side = 'debit'", [saleX])).rows[0].id;
  const payX = await run(boss, 'payments.receive', { party: pX.id, branch: ID.branch(1), date: dayX, splits: [{ treasury: tX.id, amount: 60, channel: 'cash' }] }, { action: 'payment_received', entity: 'payment' });
  const kX = (await app.su.query("SELECT o.id FROM app.open_items o JOIN app.payment_splits s ON s.company_id = o.company_id AND s.entry_id = o.entry_id WHERE s.payment_id = $1 AND o.side = 'credit'", [payX.id])).rows[0].id;
  await run(boss, 'payments.allocate', { debit_item: dX, credit_item: kX, amount: 20 }, { action: 'allocation_recorded', entity: 'allocation' });
  await run(boss, 'payments.disburse', { party: pX.id, branch: ID.branch(1), date: dayX, splits: [{ treasury: tX.id, amount: 10, channel: 'cash' }], reason: 'سداد C1' }, { action: 'payment_disbursed', entity: 'payment' });
  await run(boss, 'receivables.set_allowance', { target: 5, reason: 'تقدير C1' }, { action: 'credit_allowance_set', entity: 'credit_allowance' });
  // R5-6: السياسات الافتراضية (Q15) تحوّل الشطب والقيد اليدوي والعكس إلى طلبات؛ تُتقاعد هنا ليُختبر أثر الأمر المباشر
  await app.su.query("UPDATE app.approval_policies SET status = 'retired' WHERE company_id = $1 AND status = 'active'", [ID.company(1)]);
  await run(boss, 'receivables.write_off', { open_item: dX, amount: 10, reason: 'شطب C1' }, { action: 'receivable_written_off', entity: 'open_item' });
  const trX = await run(boss, 'treasury.transfer', { from: tX.id, to: tY.id, amount: 5 }, { action: 'treasury_transfer_sent', entity: 'treasury_transfer' });
  const keeperX = await person(app, 'owner', { mfa: true });
  await run(keeperX, 'treasury.receive_transfer', { transfer: trX.id, counted: 5 }, { action: 'treasury_transfer_received', entity: 'treasury_transfer' });
  await run(boss, 'treasury.count', { treasury: tX.id, counted: 44, reason: 'عد C1' }, { action: 'treasury_counted', entity: 'treasury' });
  // R6-3B: سند على حساب عام وعكسه، وإلغاء التحويل ورفضه
  const avX = await run(boss, 'payments.account_voucher', { direction: 'receive', branch: ID.branch(1), date: dayX, treasury: tX.id, account: (await app.su.query("SELECT id FROM app.accounts WHERE company_id = $1 AND code = '3101001'", [ID.company(1)])).rows[0].id, amount: 7, description: 'زيادة رأس المال C1' }, { action: 'account_voucher_received', entity: 'account_voucher' });
  await run(boss, 'payments.reverse', { document: avX.id, reason: 'عكس C1' }, { action: 'account_voucher_reversed', entity: 'account_voucher' });
  // R6-3B: سند مسودةً (يُحفظ ناقصاً، ويُرحّل بمعالج أمره)، ومسودة تُحذف
  const fdX = await run(boss, 'finance.save_draft', { kind: 'account_receipt', branch: ID.branch(1), date: dayX, body: { treasury: tX.id, amount: '3' } }, { action: 'finance_draft_saved', entity: 'finance_draft' });
  await run(boss, 'finance.save_draft', { draft: fdX.id, version: 1, kind: 'account_receipt', branch: ID.branch(1), date: dayX, body: { treasury: tX.id, account: avX.account ?? (await app.su.query("SELECT id FROM app.accounts WHERE company_id = $1 AND code = '3101001'", [ID.company(1)])).rows[0].id, amount: '3', description: 'مسودة C1' } }, { action: 'finance_draft_saved', entity: 'finance_draft' });
  await run(boss, 'finance.post_draft', { draft: fdX.id, version: 2 }, { action: 'finance_draft_posted', entity: 'finance_draft' });
  const fd2X = await run(boss, 'finance.save_draft', { kind: 'expense', branch: ID.branch(1), date: dayX }, { action: 'finance_draft_saved', entity: 'finance_draft' });
  await run(boss, 'finance.delete_draft', { draft: fd2X.id, version: 1 }, { action: 'finance_draft_deleted', entity: 'finance_draft' });
  // R6-3C: تسوية مصرف كاملة بأوامرها الأحد عشر: مسودة تُحذف، ثم كشف بسطرين، مطابقة آلية فيدوية، إنهاء وإعادة فتح
  const bkX = await run(boss, 'treasuries.create', { kind: 'bank', name: 'مصرف C1', branch: ID.branch(1) }, { action: 'treasury_created', entity: 'treasury' });
  const a3101X = (await app.su.query("SELECT id FROM app.accounts WHERE company_id = $1 AND code = '3101001'", [ID.company(1)])).rows[0].id;
  must(await boss.run('payments.account_voucher', { direction: 'receive', branch: ID.branch(1), date: dayX, treasury: bkX.id, account: a3101X, amount: 5, description: 'إيداع C1' }), 200);
  const brV = async (id) => (await app.su.query('SELECT version FROM app.bank_reconciliations WHERE company_id = $1 AND id = $2', [ID.company(1), id])).rows[0].version;
  const bnk0 = await run(boss, 'bank.start', { treasury: bkX.id, statement_from: dayX, statement_to: dayX }, { action: 'bank_rec_started', entity: 'bank_reconciliation' });
  await run(boss, 'bank.delete', { reconciliation: bnk0.id, version: await brV(bnk0.id) }, { action: 'bank_rec_deleted', entity: 'bank_reconciliation' });
  const bnkX = await run(boss, 'bank.start', { treasury: bkX.id, statement_from: dayX, statement_to: dayX, opening_balance: 0 }, { action: 'bank_rec_started', entity: 'bank_reconciliation' });
  await run(boss, 'bank.update', { reconciliation: bnkX.id, version: await brV(bnkX.id), closing_balance: 5 }, { action: 'bank_rec_updated', entity: 'bank_reconciliation' });
  await run(boss, 'bank.add_lines', { reconciliation: bnkX.id, version: await brV(bnkX.id), source: 'import', lines: [{ date: dayX, amount: 5, reference: 'C1-B1' }, { date: dayX, amount: -1, reference: 'C1-B2', description: 'عمولة' }] }, { action: 'bank_rec_lines_added', entity: 'bank_reconciliation' });
  const [blX, bl2X] = (await app.su.query('SELECT id FROM app.bank_statement_lines WHERE company_id = $1 AND reconciliation_id = $2 ORDER BY amount DESC', [ID.company(1), bnkX.id])).rows.map((x) => x.id);
  await run(boss, 'bank.set_line', { reconciliation: bnkX.id, version: await brV(bnkX.id), line: bl2X, included: false }, { action: 'bank_rec_line_set', entity: 'bank_reconciliation' });
  await run(boss, 'bank.delete_line', { reconciliation: bnkX.id, version: await brV(bnkX.id), line: bl2X }, { action: 'bank_rec_line_deleted', entity: 'bank_reconciliation' });
  await run(boss, 'bank.auto_match', { reconciliation: bnkX.id, version: await brV(bnkX.id) }, { action: 'bank_rec_auto_matched', entity: 'bank_reconciliation' });
  const bmX = (await app.su.query('SELECT id FROM app.bank_matches WHERE company_id = $1 AND reconciliation_id = $2', [ID.company(1), bnkX.id])).rows[0].id;
  await run(boss, 'bank.unmatch', { reconciliation: bnkX.id, version: await brV(bnkX.id), match: bmX }, { action: 'bank_rec_unmatched', entity: 'bank_reconciliation' });
  const bookX = must(await boss.get(`/companies/${ID.company(1)}/bank-reconciliations/${bnkX.id}`), 200).body.book_lines.map((x) => x.id);
  await run(boss, 'bank.match', { reconciliation: bnkX.id, version: await brV(bnkX.id), statement_lines: [blX], book_lines: bookX }, { action: 'bank_rec_matched', entity: 'bank_reconciliation' });
  await run(boss, 'bank.finish', { reconciliation: bnkX.id, version: await brV(bnkX.id) }, { action: 'bank_rec_finished', entity: 'bank_reconciliation' });
  await run(boss, 'bank.reopen', { reconciliation: bnkX.id, version: await brV(bnkX.id), reason: 'مراجعة C1' }, { action: 'bank_rec_reopened', entity: 'bank_reconciliation' });
  const trX2 = must(await boss.run('treasury.transfer', { from: tX.id, to: tY.id, amount: 1, reference: 'C1-2' }), 200).body.result;
  await run(boss, 'treasury.cancel_transfer', { transfer: trX2.id, reason: 'خزينة خاطئة' }, { action: 'treasury_transfer_cancelled', entity: 'treasury_transfer' });
  const trX3 = must(await boss.run('treasury.transfer', { from: tX.id, to: tY.id, amount: 1 }), 200).body.result;
  await run(keeperX, 'treasury.reject_transfer', { transfer: trX3.id, reason: 'مبلغ خاطئ' }, { action: 'treasury_transfer_rejected', entity: 'treasury_transfer' });
  // R5-5: العملات
  await run(boss, 'fx.set_policy', { currency: 'USD', rate_type: 'market', max_deviation_pct: 10 }, { action: 'fx_policy_set', entity: 'fx_rate_policy' });
  const fxX = await run(boss, 'fx.enter', { currency: 'USD', rate_type: 'market', rate: '5', effective_at: new Date(Date.now() - 1000).toISOString() }, { action: 'fx_rate_entered', entity: 'fx_rate' });
  await run(boss, 'fx.approve', { rate: fxX.id, decision: 'approve', reason: 'اعتماد C1' }, { action: 'fx_rate_self_approved', entity: 'fx_rate' });
  const yX = (await app.su.query("SELECT ((now() AT TIME ZONE 'Africa/Tripoli')::date - 1)::text AS d")).rows[0].d;
  await run(boss, 'fx.revalue', { as_of: yX }, { action: 'fx_revalued', entity: 'fx_revaluation' });
  await run(boss, 'fx.feed_settings', { enabled: false, currencies: ['USD'] }, { action: 'fx_feed_settings_set', entity: 'fx_feed_settings' }); // R6-4C (C3)
  // R6-3B: خزينة بالدولار بحساب يُنشأ تلقائياً، وصرف عملة إليها
  const tUsdX = must(await boss.run('treasuries.create', { kind: 'bank', name: 'مصرف C1 دولار', branch: ID.branch(1), currency: 'USD' }), 200).body.result;
  await run(boss, 'treasury.exchange', { from: tX.id, to: tUsdX.id, amount_from: 10, amount_to: 2, reference: 'FX-C1' }, { action: 'treasury_exchange_posted', entity: 'treasury_exchange' });
  // R6-5: نقطة البيع (الإعدادات، الميزان، المجموعات، السياسة، الوردية بفرق افتتاح يراجعه مالك آخر، الموافقة، الإيداع والعهدة، والإغلاق) وقوائم الأسعار
  const regP = must(await boss.run('org.create_register', { branch: ID.branch(1), warehouse: W, name: 'كاشير POS C1' }), 200).body.result;
  const drawerP = must(await boss.run('treasuries.create', { kind: 'drawer', name: 'درج POS C1', branch: ID.branch(1), register: regP.id }), 200).body.result;
  must(await boss.run('opening.post', { event: 'opening_treasury', branch: ID.branch(1), date: dayX, amount: 50, treasury_id: drawerP.id }), 200);
  await run(boss, 'pos.set_settings', { cash_difference_max: 5, scan_sound: true }, { action: 'pos_settings_set', entity: 'pos_settings' });
  await run(boss, 'pos.set_scale_plu', { variant: v2, plu: '00777' }, { action: 'scale_plu_set', entity: 'product_variant' });
  await run(boss, 'pos.set_quick_groups', { groups: [{ name: 'سريعة C1', color: 'emerald', products: [plain.id] }] }, { action: 'pos_quick_groups_set', entity: 'pos_quick_group' });
  await run(boss, 'pos.set_policy', { role: ROLE.cashier, action: 'cash_move', mode: 'cap', cap: 100 }, { action: 'pos_policy_set', entity: 'pos_action_policy' });
  const shP = await run(boss, 'pos.open_shift', { register: regP.id, openingCount: 49 }, { action: 'pos_shift_opened', entity: 'pos_shift' });
  await run(keeperX, 'pos.review_opening_difference', { shift: shP.id }, { action: 'pos_opening_reviewed', entity: 'pos_shift' });
  const apP = await run(boss, 'pos.request_approval', { action: 'cash_move', shift: shP.id, kind: 'drop', amount: 10 }, { action: 'pos_approval_requested', entity: 'pos_approval_token' });
  await run(keeperX, 'pos.issue_approval', { request: apP.id }, { action: 'pos_approval_issued', entity: 'pos_approval_token' });
  await run(boss, 'pos.cash_drop', { shift: shP.id, amount: 10, reason: 'إيداع C1' }, { action: 'pos_cash_dropped', entity: 'pos_shift' });
  // الإيداع في الطريق إلى الخزنة حتى تستلمه (وإلا منع إقفال الفترة)
  const dropP = (await app.su.query("SELECT id FROM app.treasury_transfers WHERE from_treasury_id = $1 AND status = 'sent'", [drawerP.id])).rows[0].id;
  must(await keeperX.run('treasury.receive_transfer', { transfer: dropP, counted: 10 }), 200);
  const flP = must(await keeperX.run('treasury.transfer', { from: tX.id, to: drawerP.id, amount: 5 }), 200).body.result;
  await run(boss, 'pos.receive_float', { shift: shP.id, transfer: flP.id }, { action: 'pos_float_received', entity: 'pos_shift' });
  await run(boss, 'pos.close_shift', { shift: shP.id, count: 44 }, { action: 'pos_shift_closed', entity: 'pos_shift' });
  const plP = await run(boss, 'prices.create_list', { name: 'قائمة C1' }, { action: 'price_list_created', entity: 'price_list' });
  await run(boss, 'prices.update_list', { list: plP.id, name: 'قائمة C1 ب' }, { action: 'price_list_updated', entity: 'price_list', expected: 1 });
  await run(boss, 'prices.set_items', { list: plP.id, items: [{ variant: v2, unit: 'قطعة', price: 9 }] }, { action: 'price_list_items_set', entity: 'price_list' });
  const asP = await run(boss, 'prices.assign', { list: plP.id, scope: 'branch', branch: ID.branch(1) }, { action: 'price_list_assigned', entity: 'price_list_assignment' });
  await run(boss, 'prices.unassign', { assignment: asP.id }, { action: 'price_list_unassigned', entity: 'price_list_assignment' });
  // R5-6: الموافقات والمصروفات والسلف والرواتب
  await run(boss, 'approvals.set_policy', { operation: 'expenses.create', steps: [{ permission: 'approvals.manage', approvers: 1 }] }, { action: 'approval_policy_set', entity: 'approval_policy' });
  const reqX = await run(boss, 'expenses.create', { branch: ID.branch(1), date: dayX, net: 5, settlement: 'cash', treasury: tX.id, description: 'مصروف C1' }, { action: 'approval_requested', entity: 'approval_request' });
  const expDocX = (await app.su.query('SELECT document_id FROM app.approval_requests WHERE id = $1', [reqX.id])).rows[0].document_id;
  const req2X = await run(boss, 'expenses.update', { expense: expDocX, net: 6 }, { action: 'approval_requested', entity: 'approval_request' });
  await run(keeperX, 'approvals.decide', { request: req2X.id, decision: 'approve' }, { action: 'approval_executed', entity: 'approval_request' });
  await run(boss, 'expenses.reverse', { expense: expDocX, reason: 'مصروف مكرر' }, { action: 'expense_reversed', entity: 'expense' });
  const req3X = must(await boss.run('expenses.create', { branch: ID.branch(1), date: dayX, net: 3, settlement: 'cash', treasury: tX.id, description: 'مصروف C1 ب' }), 200).body.result;
  await run(boss, 'approvals.cancel', { request: req3X.id }, { action: 'approval_cancelled', entity: 'approval_request' });
  const empX = await run(boss, 'parties.create', { kind: 'person', name: 'موظف C1', roles: ['employee'] }, { action: 'party_created', entity: 'party' });
  await run(boss, 'advances.grant', { employee: empX.id, amount: 5, treasury: tX.id, date: dayX }, { action: 'advance_granted', entity: 'employee_advance' });
  const runX = await run(boss, 'payroll.prepare', { branch: ID.branch(1), month: `${dayX.slice(0, 8)}01`, lines: [{ employee: empX.id, base: 10, advance_deduction: 5 }] }, { action: 'payroll_prepared', entity: 'payroll_run' });
  await run(keeperX, 'payroll.approve', { run: runX.id }, { action: 'payroll_approved', entity: 'payroll_run' });
  await run(keeperX, 'payroll.pay', { run: runX.id, treasury: tX.id, date: dayX }, { action: 'payroll_paid', entity: 'payroll_run' });
  // R6-3B: سداد السلفة نقداً، وإلغاء اعتماد المسير ثم إلغاء مسودته
  must(await boss.run('advances.grant', { employee: empX.id, amount: 4, treasury: tX.id, date: dayX }), 200);
  await run(boss, 'advances.repay', { employee: empX.id, amount: 4, treasury: tX.id, date: dayX }, { action: 'advance_repaid', entity: 'advance_repayment' });
  const emp2X = must(await boss.run('parties.create', { kind: 'person', name: 'موظف C1 ب', roles: ['employee'] }), 200).body.result;
  const run2X = must(await boss.run('payroll.prepare', { branch: ID.branch(1), month: `${dayX.slice(0, 8)}01`, lines: [{ employee: emp2X.id, base: 8 }] }), 200).body.result;
  must(await keeperX.run('payroll.approve', { run: run2X.id }), 200);
  await run(keeperX, 'payroll.unapprove', { run: run2X.id, reason: 'خطأ في الراتب' }, { action: 'payroll_unapproved', entity: 'payroll_run' });
  await run(boss, 'payroll.cancel', { run: run2X.id, reason: 'يُعاد إعداده' }, { action: 'payroll_cancelled', entity: 'payroll_run' });
  // R6-6: البيع — طرفية البطاقات، والمندوب ومدة السداد، وفاتورة المكتب (حفظ وترحيل وحذف)، وتسليم الحجز، والكاشير بجهاز معتمد يشغّله المالك
  const pS = must(await boss.run('catalog.create_product', { kind: 'goods', name: 'صنف بيع C1', unit: 'قطعة', price: 10, options: [], variants: [{ values: [] }] }), 200).body.result;
  const vS = (await app.su.query('SELECT id FROM app.product_variants WHERE product_id = $1', [pS.id])).rows[0].id;
  must(await boss.run('stock.open', { warehouse: W, lines: [{ variant: vS, qty: 10, cost: 2 }] }), 200);
  const regS = must(await boss.run('org.create_register', { branch: ID.branch(1), warehouse: W, name: 'كاشير بيع C1' }), 200).body.result;
  must(await boss.run('treasuries.create', { kind: 'drawer', name: 'درج بيع C1', branch: ID.branch(1), register: regS.id }), 200);
  const termS = must(await boss.run('treasuries.create', { kind: 'terminal', name: 'بطاقات C1', branch: ID.branch(1) }), 200).body.result;
  await run(boss, 'org.set_register_terminal', { register: regS.id, treasury: termS.id }, { action: 'register_terminal_set', entity: 'register' });
  await run(boss, 'parties.assign_rep', { customer: pX.id, rep: empX.id, from: dayX }, { action: 'rep_assigned', entity: 'party_rep_assignment' });
  await run(boss, 'credit.set_terms', { party: pX.id, days: 15 }, { action: 'customer_terms_set', entity: 'party' });
  const siX = await run(boss, 'sales.save', { branch: ID.branch(1), warehouse: W, customer: pX.id, date: dayX, lines: [{ variant: vS, qty: 1 }], pay: { cash: 10, cash_treasury: tX.id } }, { action: 'sales_invoice_saved', entity: 'sales_invoice' });
  await run(boss, 'sales.post', { invoice: siX.id, version: 1 }, { action: 'sales_invoice_posted', entity: 'sales_invoice' });
  const si2X = must(await boss.run('sales.save', { branch: ID.branch(1), warehouse: W, date: dayX, lines: [] }), 200).body.result;
  await run(boss, 'sales.delete', { invoice: si2X.id, version: 1 }, { action: 'sales_invoice_deleted', entity: 'sales_invoice' });
  const rvS = must(await boss.run('reservations.reserve', { branch: ID.branch(1), warehouse: W, customer: cus.id, source: 'phone', lines: [{ variant: vS, qty: 1 }] }), 200).body.result;
  must(await boss.run('reservations.confirm', { reservation: rvS.id }), 200);
  await run(boss, 'sales.pickup', { reservation: rvS.id, pay: { cash: 10, cash_treasury: tX.id } }, { action: 'sales_invoice_posted', entity: 'sales_invoice' });
  const codeS = must(await boss.run('devices.issue_code', { label: 'كاشير بيع C1' }), 200).body.code;
  const devS = await enroll(app, codeS);
  must(await boss.run('devices.approve', { device: devS.id, register: regS.id }, { expected: 1 }), 200);
  await devS.signIn();
  must(await boss.run('pins.set', { pin: '361942' }), 200);
  must(await devS.pin(boss.membership, '361942'), 200);
  const tillS = { id: boss.id, run: (type, payload, { op = v7() } = {}) => devS.post(`/pos/commands/${type}`, { operationId: op, version: 1, payload }) };
  const shS = must(await tillS.run('pos.open_shift', { openingCount: 0 }), 200).body.result;
  const cartS = { lines: [{ variant: vS, qty: 1 }] };
  const qS = must(await devS.post('/pos/quote', { cart: cartS }), 200).body;
  const soldS = await run(tillS, 'pos.checkout', { shift: shS.id, cart: cartS, fingerprint: qS.fingerprint, pay: { cash: 10 } }, { action: 'sales_invoice_posted', entity: 'sales_invoice' });
  await run(tillS, 'pos.reprint', { shift: shS.id, invoice: soldS.id }, { action: 'pos_receipt_reprinted', entity: 'pos_event' });
  await run(tillS, 'pos.open_drawer', { shift: shS.id, reason: 'فكّة C1' }, { action: 'pos_drawer_opened', entity: 'pos_event' });
  await run(tillS, 'pos.quick_customer', { name: 'زبون سريع C1', phone: '0927000123' }, { action: 'party_created', entity: 'party' });
  // R6-7: المرتجع — السياسة وقابلية الإرجاع، ومرتجع المكتب (حفظ وترحيل وحذف)، والفحص، ومرتجع الكاشير واستبداله وطلب موافقته
  await run(boss, 'returns.set_policy', { return_days: 30, exchange_days: null }, { action: 'return_policy_set', entity: 'return_policy' });
  await run(boss, 'returns.set_returnable', { product: pS.id, returnable: true }, { action: 'returnable_set', entity: 'returnable' });
  const srX = await run(boss, 'sales.return_save', { branch: ID.branch(1), warehouse: W, invoice: siX.id, date: dayX, lines: [{ line: 1, qty: 1 }], refund: 'cash', cash_treasury: tX.id },
    { action: 'sales_return_saved', entity: 'sales_return' });
  await run(boss, 'sales.return_post', { return: srX.id, version: 1 }, { action: 'sales_return_posted', entity: 'sales_return' });
  const sr2X = must(await boss.run('sales.return_save', { branch: ID.branch(1), warehouse: W, invoice: siX.id, date: dayX, lines: [] }), 200).body.result;
  await run(boss, 'sales.return_delete', { return: sr2X.id, version: 1 }, { action: 'sales_return_deleted', entity: 'sales_return' });
  await run(boss, 'returns.inspect', { return: srX.id, line: 1, qty: 1, decision: 'sound' }, { action: 'return_inspected', entity: 'return_inspection' });
  await run(tillS, 'pos.request_return_approval', { shift: shS.id, action: 'return_without_invoice', return: { customer: pX.id, lines: [{ variant: vS, qty: 1 }], refund: 'store_credit' } },
    { action: 'pos_approval_requested', entity: 'pos_approval_token' });
  const qS2 = must(await devS.post('/pos/quote', { cart: cartS }), 200).body;
  await run(tillS, 'pos.exchange', { shift: shS.id, return: { invoice: soldS.id, lines: [{ line: 1, qty: 1 }] }, cart: cartS, fingerprint: qS2.fingerprint, pay: {} },
    { action: 'sales_exchanged', entity: 'sales_return' });
  const sold2S = must(await tillS.run('pos.checkout', { shift: shS.id, cart: cartS, fingerprint: qS2.fingerprint, pay: { cash: 10 } }), 200).body.result;
  await run(tillS, 'pos.return', { shift: shS.id, invoice: sold2S.id, lines: [{ line: 1, qty: 1 }] }, { action: 'sales_return_posted', entity: 'sales_return' });
  // R6-8: الطلبات والعربون والتوصيل — السياسة، وملف المندوب، والطلب وتعديله، والعربون من المكتب والكاشير ورده ومصادرته، والشحنة بإلغائها وتجهيزها وفكّه،
  // والكشف، والمحاولة، والتسليم، والراجع واستلامه وفحصه، والفقد، وإغلاق الطلب، ودمج زبون مكرر
  await run(boss, 'orders.set_policy', { return_days: 5, attempts: 3 }, { action: 'order_policy_set', entity: 'order_policy' });
  const kC = await run(boss, 'courier.set_profile', { name: 'مندوب C1', phone: '0915550001', kind: 'private', principal: 'store', fee: 5, refusal_fee: 2, liable: true, branch: ID.branch(1) },
    { action: 'courier_profile_set', entity: 'courier_profile' });
  const bcS = (await app.su.query('SELECT barcode FROM app.variant_barcodes WHERE variant_id = $1 LIMIT 1', [vS])).rows[0].barcode;
  const order = (phone, extra = {}) => ({ branch: ID.branch(1), warehouse: W, phone, name: 'زبونة C1', source: 'phone', lines: [{ variant: vS, qty: 1 }], fulfillment: 'courier',
    city: 1, area: 'حي الأندلس', street: 'شارع الجرابة', fee: 5, fee_payer: 'customer', courier: kC.id, ...extra });
  const oA = await run(boss, 'orders.create', order('0915550002'), { action: 'reservation_created', entity: 'reservation' });
  const vA = (await app.su.query('SELECT version AS v FROM app.reservations WHERE id = $1', [oA.id])).rows[0].v;
  await run(boss, 'orders.update', { reservation: oA.id, landmark: 'قرب المسجد', allow_open: true }, { action: 'reservation_order_updated', entity: 'reservation', expected: vA });
  await run(boss, 'orders.take_deposit', { reservation: oA.id, amount: 3, method: 'cash', treasury: tX.id }, { action: 'order_deposit_received', entity: 'order_deposit' });
  const s1X = must(await boss.run('shipments.create', { reservation: oA.id, courier: kC.id }), 200).body.result;
  await run(boss, 'shipments.cancel', { shipment: s1X.id }, { action: 'shipment_cancelled', entity: 'shipment' });
  const sA = await run(boss, 'shipments.create', { reservation: oA.id, courier: kC.id }, { action: 'shipment_created', entity: 'shipment' });
  await run(boss, 'shipments.pack', { shipment: sA.id, scans: [bcS] }, { action: 'shipment_packed', entity: 'shipment' });
  await run(boss, 'shipments.unpack', { shipment: sA.id }, { action: 'shipment_unpacked', entity: 'shipment' });
  must(await boss.run('shipments.pack', { shipment: sA.id, scans: [bcS] }), 200);
  await run(boss, 'shipments.handover', { courier: kC.id, shipments: [sA.id] }, { action: 'courier_manifest_issued', entity: 'courier_manifest' });
  await run(boss, 'shipments.record_attempt', { shipment: sA.id, result: 'no_answer', note: 'لم يرد C1' }, { action: 'shipment_attempt_recorded', entity: 'shipment' });
  await run(boss, 'shipments.deliver', { shipment: sA.id }, { action: 'shipment_delivered', entity: 'shipment' });
  // راجع برفض الزبون: عربون يُصادر جزؤه ويُرد جزؤه، والباقي رصيد للزبون بإغلاق الطلب
  const oB = must(await boss.run('orders.create', order('0915550003')), 200).body.result;
  must(await boss.run('orders.take_deposit', { reservation: oB.id, amount: 4, method: 'cash', treasury: tX.id }), 200);
  const sB = must(await boss.run('shipments.create', { reservation: oB.id, courier: kC.id }), 200).body.result;
  must(await boss.run('shipments.pack', { shipment: sB.id, scans: [bcS] }), 200);
  must(await boss.run('shipments.handover', { courier: kC.id, shipments: [sB.id] }), 200);
  await run(boss, 'shipments.mark_returning', { shipment: sB.id, reason: 'رفض الاستلام C1' }, { action: 'shipment_returning', entity: 'shipment' });
  await run(boss, 'shipments.receive_return', { shipment: sB.id }, { action: 'shipment_return_received', entity: 'shipment' });
  await run(boss, 'shipments.inspect', { shipment: sB.id, line: 1, qty: 1, decision: 'sound' }, { action: 'return_inspected', entity: 'return_inspection' });
  await run(boss, 'orders.refund_deposit', { reservation: oB.id, amount: 1, method: 'cash', treasury: tX.id, reason: 'رد جزء C1' }, { action: 'order_deposit_refunded', entity: 'order_deposit' });
  // المصادرة الجزئية تسوّي العربون كله: الباقي يُرد من الخزينة في القيد نفسه
  await run(boss, 'orders.forfeit_deposit', { reservation: oB.id, amount: 2, method: 'cash', treasury: tX.id, reason: 'رفض بعد الشحن C1' }, { action: 'order_deposit_forfeited', entity: 'order_deposit' });
  await run(boss, 'orders.close', { reservation: oB.id, deposit: 'credit', reason: 'أُغلق بعد الرفض C1' }, { action: 'reservation_closed', entity: 'reservation' });
  // فقد مع مندوب ملزم بالتعويض
  const oD = must(await boss.run('orders.create', order('0915550004')), 200).body.result;
  must(await boss.run('reservations.confirm', { reservation: oD.id }), 200);
  const sD = must(await boss.run('shipments.create', { reservation: oD.id, courier: kC.id }), 200).body.result;
  must(await boss.run('shipments.pack', { shipment: sD.id, scans: [bcS] }), 200);
  must(await boss.run('shipments.handover', { courier: kC.id, shipments: [sD.id] }), 200);
  await run(boss, 'shipments.report_loss', { shipment: sD.id, reason: 'ضاعت الشحنة C1' }, { action: 'shipment_loss_reported', entity: 'shipment' });
  // R6-8B: صرف شحنة 3PL من مخزن الشركة مباشرة
  const k3pl = must(await boss.run('courier.set_profile', { name: 'شركة 3PL C1', phone: '0925550099', kind: 'company', principal: 'courier', mode: '3pl', fee: 15, branch: ID.branch(1) }), 200).body.result;
  const w3pl = (await app.su.query('SELECT storage_warehouse_id FROM app.courier_profiles WHERE company_id = $1 AND party_id = $2', [ID.company(1), k3pl.id])).rows[0].storage_warehouse_id;
  must(await boss.run('stock.open', { warehouse: w3pl, lines: [{ variant: vS, qty: 2, cost: 3 }] }), 200);
  const o3pl = must(await boss.run('orders.create', order('0925550006', { warehouse: w3pl, courier: k3pl.id })), 200).body.result;
  must(await boss.run('reservations.confirm', { reservation: o3pl.id }), 200);
  const s3pl = must(await boss.run('shipments.create', { reservation: o3pl.id, courier: k3pl.id }), 200).body.result;
  await run(boss, 'shipments.dispatch_tpl', { shipment: s3pl.id, waybill: 'WB-C1' }, { action: 'shipment_dispatched_tpl', entity: 'shipment' });
  // R6-9: أحداث التوصيل وكشوف التوريد والاستثناءات وشطب العجز وتحصيل التعويض
  await run(boss, 'courier.record_event', { courier: k3pl.id, event_id: 'EV-C1-1', shipment: s3pl.id, event_type: 'dispatched' }, { action: 'courier_event_recorded', entity: 'courier_event' });
  const codA = Number((await app.su.query('SELECT cod_amount FROM app.shipments WHERE company_id = $1 AND id = $2', [ID.company(1), sA.id])).rows[0].cod_amount);
  const rmDraft = await run(boss, 'courier.record_remittance', { courier: kC.id, treasury: tX.id, lines: [{ shipment: sA.id, reported_amount: codA }] }, { action: 'courier_remittance_recorded', entity: 'courier_remittance' });
  await run(boss, 'courier.cancel_remittance', { remittance: rmDraft.id, reason: 'إلغاء مسودة C1' }, { action: 'courier_remittance_cancelled', entity: 'courier_remittance' });
  const rmLive = must(await boss.run('courier.record_remittance', { courier: kC.id, treasury: tX.id, lines: [{ shipment: sA.id, reported_amount: codA - 1 }, { shipment: sA.id, reported_amount: 0 }] }), 200).body.result;
  await run(boss, 'courier.settle_remittance', { remittance: rmLive.id }, { action: 'courier_remittance_settled', entity: 'courier_remittance' });
  const exRows = (await app.su.query('SELECT id, kind FROM app.remittance_exceptions WHERE company_id = $1 AND remittance_id = $2', [ID.company(1), rmLive.id])).rows;
  const exShort = exRows.find((x) => x.kind === 'short');
  const exUnk = exRows.find((x) => x.kind === 'duplicate');
  await run(boss, 'courier.resolve_exception', { exception: exUnk.id, action: 'close', reason: 'إغلاق بوليصة C1' }, { action: 'remittance_exception_resolved', entity: 'remittance_exception' });
  await run(boss, 'courier.write_off_short', { exception: exShort.id, reason: 'شطب عجز C1' }, { action: 'remittance_exception_written_off', entity: 'remittance_exception' });
  const claimsBal = Number((await app.su.query(`SELECT coalesce(sum(b.balance), 0) AS bal FROM app.party_balances b WHERE b.company_id = $1 AND b.party_id = $2 AND b.account_id IN (SELECT app_private.event_side_accounts($1, 'courier_loss_claim', 'debit'))`, [ID.company(1), kC.id])).rows[0].bal);
  if (claimsBal > 0) {
    await run(boss, 'courier.collect_claim', { courier: kC.id, treasury: tX.id, amount: claimsBal, note: 'تحصيل تعويض C1' }, { action: 'courier_claim_collected', entity: 'courier_profile' });
  }
  // عربون من الكاشير على طلب استلام من المحل
  const oE = must(await boss.run('orders.create', order('0915550005', { fulfillment: 'pickup', city: null, fee: 0, courier: null })), 200).body.result;
  await run(tillS, 'pos.take_deposit', { shift: shS.id, reservation: oE.id, amount: 2, method: 'cash' }, { action: 'order_deposit_received', entity: 'order_deposit' });
  const dupX = must(await boss.run('parties.create', { kind: 'person', name: 'زبون مكرر C1', roles: ['customer'] }), 200).body.result;
  await run(boss, 'customers.merge', { from: dupX.id, into: pX.id }, { action: 'customer_merged', entity: 'customer' });
  must(await tillS.run('pos.close_shift', { shift: shS.id, count: 12 }), 200); // وردية مفتوحة تمنع إقفال الفترة؛ R6-8: + عربون الكاشير 2
  // R5-8: بند افتتاح (عربون حجز: بلا طرف ولا خزينة)
  await run(boss, 'opening.post', { event: 'opening_customer_deposit', branch: ID.branch(1), date: dayX, amount: 5, description: 'عربون افتتاحي C1' }, { action: 'journal_opening_posted', entity: 'journal_entry' });
  // R6-3: مستند الافتتاح بمسودة (كله أو لا شيء)
  const odX = await run(boss, 'opening.save_draft', { branch: ID.branch(1), date: dayX, lines: [{ event: 'opening_customer_deposit', amount: 3 }] }, { action: 'opening_draft_saved', entity: 'opening_draft' });
  await run(boss, 'opening.post_draft', { draft: odX.id, version: 1 }, { action: 'opening_draft_posted', entity: 'opening_draft' });
  const od2X = await run(boss, 'opening.save_draft', { branch: ID.branch(1), date: dayX, lines: [] }, { action: 'opening_draft_saved', entity: 'opening_draft' });
  await run(boss, 'opening.delete_draft', { draft: od2X.id, version: 1 }, { action: 'opening_draft_deleted', entity: 'opening_draft' });
  await app.su.query(`INSERT INTO app.accounting_templates (key, version, name, review_kind, reviewed_at) VALUES ('general', 3, 'عام 3', 'claude_professional', now());
    INSERT INTO app.template_accounts SELECT template_key, 3, code, name, type, parent_code, is_posting, control_kind, term FROM app.template_accounts WHERE template_key = 'general' AND version = 2;
    INSERT INTO app.template_role_accounts SELECT template_key, 3, role, code FROM app.template_role_accounts WHERE template_key = 'general' AND version = 2;`); // R6-1: v2 هو الافتراضي
  await run(boss, 'accounting.apply_template', { template: 'general' }, { action: 'accounting_template_applied', entity: 'accounting_profile' });
  // R5-2: الأستاذ العام والفترات
  const a5130 = (await app.su.query("SELECT id FROM app.accounts WHERE company_id = $1 AND code = '5202001'", [ID.company(1)])).rows[0].id;
  const a3101 = (await app.su.query("SELECT id FROM app.accounts WHERE company_id = $1 AND code = '3101001'", [ID.company(1)])).rows[0].id;
  const jeX = await run(boss, 'journal.post', { branch: ID.branch(1), date: dayX, description: 'قيد C1', reason: 'إثبات C1', lines: [{ account: a5130, debit: '10.000', branch: ID.branch(1) }, { account: a3101, credit: '10.000', branch: ID.branch(1) }] }, { action: 'journal_posted', entity: 'journal_entry' });
  await run(boss, 'journal.reverse', { entry: jeX.id, date: dayX, reason: 'عكس C1' }, { action: 'journal_reversed', entity: 'journal_entry' });
  // R6-3: القيد مسودةً (تُحفظ غير متوازنة، ثم تُرحّل بالرمز عبر journal.post)
  const jdX = await run(boss, 'journal.save_draft', { branch: ID.branch(1), date: dayX, lines: [{ account: a5130, debit: '7.000' }] }, { action: 'journal_draft_saved', entity: 'journal_draft' });
  await run(boss, 'journal.save_draft', { draft: jdX.id, version: 1, branch: ID.branch(1), date: dayX, reason: 'مسودة C1', lines: [{ account: a5130, debit: '7.000' }, { account: a3101, credit: '7.000' }] }, { action: 'journal_draft_saved', entity: 'journal_draft' });
  await run(boss, 'journal.post_draft', { draft: jdX.id, version: 2 }, { action: 'journal_draft_posted', entity: 'journal_draft' });
  const jd2X = await run(boss, 'journal.save_draft', { branch: ID.branch(1), date: dayX, lines: [] }, { action: 'journal_draft_saved', entity: 'journal_draft' });
  await run(boss, 'journal.delete_draft', { draft: jd2X.id, version: 1 }, { action: 'journal_draft_deleted', entity: 'journal_draft' });
  const yrX = await run(boss, 'periods.open_year', {}, { action: 'fiscal_year_opened', entity: 'fiscal_year' });
  const yestX = (await app.su.query("SELECT ((now() AT TIME ZONE 'Africa/Tripoli')::date - 1)::text AS d")).rows[0].d;
  await run(boss, 'periods.lock_branch', { branch: ID.branch(1), through: yestX }, { action: 'branch_locked', entity: 'branch_lock' });
  await run(boss, 'accounts.require_dimension', { account: a5130, dimension: 'truck' }, { action: 'account_dimension_required', entity: 'account' });
  // R6-3: إلغاء البُعد الإلزامي بسبب (ثم يُعاد ليبقى ما بعده كما كان)
  await run(boss, 'accounts.release_dimension', { account: a5130, dimension: 'truck', reason: 'أُضيف بالخطأ' }, { action: 'account_dimension_released', entity: 'account' });
  await run(boss, 'accounts.require_dimension', { account: a5130, dimension: 'truck' }, { action: 'account_dimension_required', entity: 'account' });
  // R5-7: الفحص والإقفال الناعم والإقفال وإعادة الفتح على الفترة 1 من السنة الجارية، وإقفال السنة التالية الفارغة
  const perX = (await app.su.query(`SELECT p.id FROM app.periods p JOIN app.fiscal_years y ON y.company_id = p.company_id AND y.id = p.fiscal_year_id
    WHERE p.company_id = $1 AND p.no = 1 AND y.start_date <= (now() AT TIME ZONE 'Africa/Tripoli')::date AND y.end_date >= (now() AT TIME ZONE 'Africa/Tripoli')::date`, [ID.company(1)])).rows[0].id;
  await run(boss, 'periods.check', { period: perX }, { action: 'period_checked', entity: 'period' });
  await run(boss, 'periods.soft_close', { period: perX }, { action: 'period_soft_closed', entity: 'period' });
  await run(boss, 'periods.close', { period: perX }, { action: 'period_closed', entity: 'period' });
  await run(boss, 'periods.reopen', { period: perX, reason: 'تصحيح C1' }, { action: 'period_reopened', entity: 'period' });
  // ما قبل الفترة 12 من السنة التالية مقفل (الإقفال بالترتيب)، والفترة 12 مقفلة ناعماً
  await app.su.query(`UPDATE app.periods SET status = CASE WHEN fiscal_year_id = $2 AND no = 12 THEN 'soft_closed' ELSE 'closed' END
    WHERE company_id = $1 AND start_date <= (SELECT start_date FROM app.periods WHERE company_id = $1 AND fiscal_year_id = $2 AND no = 12)`, [ID.company(1), yrX.id]);
  // R6-3B: خزينة الدولار تطلب إعادة تقييم بنهاية السنة؛ يكفي سجلها هنا (أمر التقييم مختبر في fx)
  await app.su.query('INSERT INTO app.fx_revaluations (company_id, id, as_of, actor_id, operation_id) SELECT $1, $2, end_date, $3, $4 FROM app.fiscal_years WHERE company_id = $1 AND id = $5', [ID.company(1), v7(), boss.id, v7(), yrX.id]);
  await run(boss, 'periods.close_year', { year: yrX.id }, { action: 'fiscal_year_closed', entity: 'fiscal_year' });
  // المساعد الذكي (AI-1..AI-3 + 0120): حفظ الإعدادات وتسجيل التدقيق ودورة حياة مقترحات المسودات عبر run_command
  await run(boss, 'ai.save_settings', { provider: 'gemini', plan_tier: 'free', model: 'gemini-2.5-flash', api_key_enc: 'enc:0123456789abcdef0123456789abcdef', daily_token_limit: 50000, enabled: true, routing_mode: 'smart' }, { audited: false });
  await run(boss, 'ai.record_audit', { question_masked: 'اختبار C1', tools_used: [], status: 'ok', input_mode: 'text', routed_via: 'primary' }, { audited: false });
  const prop1 = await run(boss, 'ai.create_draft_proposal', { command_type: 'parties.create', payload: { kind: 'person', name: 'مورد C1', roles: ['supplier'] }, preview: { title: 'معاينة' }, expires_minutes: 30 }, { audited: false, replayable: false });
  await run(boss, 'ai.claim_draft_proposal', { proposal: prop1.id }, { audited: false, replayable: false });
  await run(boss, 'ai.finish_draft_proposal', { proposal: prop1.id, status: 'confirmed', operation_id: v7(), entity_type: 'party', entity_id: v7(), entity_version: 1 }, { audited: false, replayable: false });
  const prop2 = await run(boss, 'ai.create_draft_proposal', { command_type: 'parties.create', payload: { kind: 'person', name: 'مورد C1 ملغى', roles: ['supplier'] }, preview: { title: 'معاينة' }, expires_minutes: 30 }, { audited: false, replayable: false });
  await run(boss, 'ai.cancel_draft_proposal', { proposal: prop2.id }, { audited: false, replayable: false });
  // مالك يخرج نفسه: الأمر تم، وإعادته بلا صلاحية رفض بلا أثر
  const og = (await app.su.query('SELECT id, version FROM app.role_grants WHERE membership_id = $1 AND role_id = $2 AND revoked_at IS NULL', [boss.membership, ROLE.owner])).rows[0];
  await run(boss, 'roles.revoke', { grant: og.id }, { action: 'role_revoked', entity: 'role_grant', expected: og.version, replayable: false });
  assert.deepEqual([...done].sort(), Object.keys(COMMANDS).sort());
  assert.equal(app.logs.filter((l) => l.status === 500).length, 0);
});

test('C2 مخطط صارم: حقل مجهول أو ناقص أو من نوع خاطئ ⇒ 422 بلا أثر، لكل حقل في كل أمر', async () => {
  const app = await START();
  const boss = await person(app, 'owner', { mfa: true });
  const id = crypto.randomUUID();
  const sample = { email: 'a@b.test', grants: [], invitation: id, membership: id, status: 'active', key: 'kk', name: 'اسم', permissions: ['orders.view'], limits: [], role: id, branch: id, warehouse: id, register: id, activity: id,
    expires: new Date(Date.now() + 1e7).toISOString(), reason: 'سبب كاف', grant: id, permission: 'orders.view', effect: 'deny', offer: id, mode: 'enforced', groupMembership: id, toGroup: id, transfer: id, group: id, currency: 'LYD', timezone: 'UTC', user: id, on: true,
    device: id, label: 'جهاز', pin: '480917',
    kind: 'goods', category: id, activity: id, unit: 'قطعة', price: 10, options: [], variants: [{ values: [] }], product: id, variant: id, sku: 'SKU1', barcode: '123',
    factor: 12, cost: 5, source: 'فاتورة مورد', components: [], template: 'clothing', definition: id, values: ['أ'], parent: id,
    code: 'X1', type: 'expense', posting: true, control: 'inventory', account: id, dimension: id, rule_set: id, event: 'expense', valid_from: '2030-01-01',
    lines: [{ line: 1, group: 1, side: 'debit', amount: 'net', role: 'cogs' }, { line: 2, group: 1, side: 'credit', amount: 'net', role: 'cogs' }], conditions: [],
    fiscal_start_month: 1, rounding_cap: 0.01, warehouse_kind: 'sales', date: '2026-01-15', through: '2026-01-15', entry: id, description: 'وصف', amount: 5,
    roles: ['customer'], party: id, splits: [{ treasury: id, amount: 5, channel: 'cash' }], allocations: [], recovery: false, debit_item: id, credit_item: id,
    from: id, to: id, counted: 5, treasury: id, limit: 5, target: 5, open_item: id,
    // R5-6: خطوة بصلاحية قراءة كي لا يُحفظ شيء ولو مرّ المخطط
    operation: 'journal.post', min_amount: 5, steps: [{ permission: 'orders.view', approvers: 1 }], request: id, decision: 'approve', expense: id, net: 5, tax: 0, settlement: 'cash',
    employee: id, month: '2026-01-01', run: id,
    period: id, year: id, tax_regime: 'none', // R5-7
    due_date: '2026-02-15', direction: 'debit', advance: false, treasury_id: id, // R5-8
    enabled: false, currencies: ['XAU'], // R6-4C: المعدن ليس عملة ⇒ لا يُحفظ شيء ولو مرّ المخطط
    provider: 'gemini', plan_tier: 'free', model: 'gemini-2.5-flash', base_url: 'https://api.example.test/v1', api_key_enc: 'enc:0123456789abcdef0123456789abcdef', daily_token_limit: 50000,
    fallback_provider: 'openai', fallback_plan_tier: 'paid', fallback_model: 'gpt-4o-mini', fallback_base_url: 'https://api.example.test/v1', fallback_api_key_enc: 'enc:0123456789abcdef0123456789abcdef', clear_key: false, clear_fallback_key: false, voice_enabled: false, routing_mode: 'smart',
    id, question_masked: 'سؤال', tools_used: [], guardrail_ms: 0, tool_ms: 0, llm_ms: 0, tokens_in: 0, tokens_out: 0, error_code: null, input_mode: 'text', routed_via: 'primary',
    command_type: 'parties.create', payload: {}, preview: {}, expires_minutes: 30, proposal: id, operation_id: id, entity_type: 'party', entity_id: id, entity_version: 1 };
  const place = { activity: { name: 'x', sector: 'shop' }, branch: { name: 'x' }, warehouse: { name: 'x' } }; // R6-1
  const good = (type) => ({ ...Object.fromEntries(COMMANDS[type].payload.keys.map((k) => [k, sample[k]])), ...(type === 'org.create_company' ? place : {}), ...(type === 'org.group_set_permission' ? { permission: 'group.members.manage' } : {}), ...(type === 'journal.post' ? { lines: [{ account: id, debit: '10.000', branch: id }, { account: id, credit: '10.000', branch: id }] } : {}), ...(type === 'accounts.require_dimension' ? { dimension: 'truck' } : {}), ...(type === 'parties.create' ? { kind: 'person' } : {}), ...(type === 'treasuries.create' ? { kind: 'safe' } : {}) });
  const evil = ["'; DROP TABLE app.roles; --", '\u0000', '\ud800', 'A'.repeat(700), 0, -1, 1e308, true, [], {}, [[1]], { $ne: null }, '<script>'];
  const before = await snapshot(app.su);
  let n = 0;
  for (const [type, c] of Object.entries(COMMANDS)) {
    const send = (payload, extra = {}) => boss.run(type, payload, { expected: c.needsVersion ? 1 : undefined, ...extra });
    must(await send({ ...good(type), extra: 1 }), 422);
    must(await boss.run(type, good(type), { expected: c.needsVersion ? 1 : undefined, sneaky: 1 }), 422);
    must(await boss.run(type, good(type), { expected: c.needsVersion ? undefined : 1 }), 422);
    for (const op of ['x', crypto.randomUUID(), 5, null]) must(await boss.run(type, good(type), { op, expected: c.needsVersion ? 1 : undefined }), 422);
    for (const version of [2, '1', null]) must(await boss.run(type, good(type), { expected: c.needsVersion ? 1 : undefined, version }), 422);
    for (const k of c.payload.keys) {
      for (const v of evil) {
        if (['name', 'reason', 'label', 'unit', 'source', 'description'].includes(k) && typeof v === 'string' && v.length < 100 && !/[\p{Cc}\p{Cs}]/u.test(v)) continue; // نص حر سليم
        if (Array.isArray(v) && v.length === 0 && ['grants', 'permissions', 'limits', 'values', 'options', 'components', 'currencies', 'groups'].includes(k)) continue; // قائمة فارغة سليمة (R6-4C: + currencies، R6-5: + groups تمسح المجموعات)
        if (type === 'receivables.set_allowance' && k === 'target' && v === 0) continue; // مخصص صفري هدف سليم
        if (type === 'returns.set_policy' && v === 0) continue; // R6-7: مهلة صفرية (لا مرتجع ولا استبدال بعد يوم البيع) قيمة سليمة
        if (type === 'pos.set_settings' && (v === 0 || v === true)) continue; // R6-5: حد صفري (لا خصم ولا فرق) وعلَم مفعَّل قيمتان سليمتان
        if (type === 'pos.set_settings' && k === 'receipt_footer' && typeof v === 'string' && v.length < 100 && !/[\p{Cc}\p{Cs}]/u.test(v)) continue; // R6-6: تذييل الإيصال نص حر يُطبع كما كتبه المدير
        if (type.startsWith('ai.') && ((typeof v === 'string' && !/[\p{Cc}\p{Cs}]/u.test(v) && ((v.length < 100 && ['model', 'fallback_model', 'base_url', 'fallback_base_url', 'provider', 'error_code', 'entity_type'].includes(k)) || ['api_key_enc', 'fallback_api_key_enc', 'question_masked'].includes(k))) || (v === true && ['enabled', 'clear_key', 'clear_fallback_key', 'voice_enabled'].includes(k)) || (v === 0 && ['guardrail_ms', 'tool_ms', 'llm_ms', 'tokens_in', 'tokens_out'].includes(k)) || (Array.isArray(v) && v.length === 0 && k === 'tools_used') || (v && typeof v === 'object' && !Array.isArray(v) && ['payload', 'preview'].includes(k)))) continue;
        const r = await send({ ...good(type), [k]: v });
        assert.ok([403, 404, 409, 422].includes(r.status), `${type} ${k} ${JSON.stringify(v)}: ${r.status} ${r.text}`);
        assert.doesNotMatch(r.text, /syntax|relation|PL\/pgSQL|node_modules|invalid input|constraint/i);
        n += 1;
      }
    }
  }
  assert.ok(n > 600, `${n}`);
  // أنواع لا مسار لها
  for (const t of ['members.hack', 'test.sale', 'constructor', '__proto__', 'membersXinvite']) must(await boss.post(`/companies/${ID.company(1)}/commands/${t}`, { operationId: v7(), version: 1, payload: {} }), 404);
  const after = await snapshot(app.su);
  // «إنشاء شركة» قد يقبل نصاً غريباً كاسم؛ ما عداه بلا أثر
  for (const t of ['app.roles', 'app.role_permissions', 'app.invitations', 'app.company_memberships', 'app.outbox', 'app.audit_changes']) if (t !== 'app.company_memberships') assert.equal(after[t], before[t], t);
  assert.equal(app.logs.filter((l) => l.status === 500).length, 0);
  // القاعدة نفسها ترفض المجهول ولو تجاوز أحدهم Node
  const raw = (payload, type = 'roles.create') => app.pool.query('SELECT * FROM app.run_command($1, $2, $3, $4, 1, $5, NULL, NULL, NULL)', [boss.session, ID.company(1), v7(), type, JSON.stringify(payload)]);
  for (const [p, t] of [[{ key: 'kk', name: 'x', permissions: [], limits: [], extra: 1 }], [[]], [null], [{}, 'no.such'], [{ key: 'kk', name: 'x', permissions: Array(201).fill('orders.view') }]]) await assert.rejects(raw(p, t), (e) => e.code === 'QDVAL');
});

test('C3 الخادم لا يقلع بأمر يخالف القاعدة', async () => {
  const app = await START();
  const p = makePool(app.name);
  await assertCommands(p);
  const one = COMMANDS['members.invite'];
  await assert.rejects(assertCommands(p, { ...COMMANDS, 'members.invite': { ...one, payload: { keys: ['email'] } } }), /COMMAND_MISMATCH: members.invite/);
  await assert.rejects(assertCommands(p, { ...COMMANDS, 'members.invite': { ...one, version: 2 } }), /COMMAND_MISMATCH/);
  await assert.rejects(assertCommands(p, { ...COMMANDS, 'members.invite': { ...one, needsVersion: true } }), /COMMAND_MISMATCH/);
  await assert.rejects(assertCommands(p, { ...COMMANDS, 'members.new': one }), /COMMAND_UNDECLARED: members.new/);
  const { 'members.invite': gone, ...rest } = COMMANDS;
  await assert.rejects(assertCommands(p, rest), /COMMAND_MISMATCH: members.invite/);
  // الكتالوج بترحيل فقط
  await app.su.query('SET ROLE qayd_owner');
  await assert.rejects(app.su.query("INSERT INTO app.command_types (type, version, scope, handler, scope_source, risk, payload_keys) VALUES ('x.yy', 1, 'company', 'do_xxx', 'company', 'normal', '{}')"));
  await app.su.query('RESET ROLE');
});

test('C4 بلا صلاحية أو بصلاحية ناقصة: كل أمر يُرفض بلا صف واحد، ولو بمعرّفات صحيحة', async () => {
  const app = await START();
  const boss = await person(app, 'owner', { mfa: true });
  const cashier = await person(app, 'cashier', { scope: { branch: ID.branch(1) }, mfa: true });
  const none = await person(app, null, {});
  const out = await person(app, 'owner', { n: 2, mfa: true });
  const role = (await boss.run('roles.create', { key: 'rr', name: 'x', permissions: ['orders.view'], limits: [] }, { status: 200 })).body.result.id;
  const inv = (await boss.run('members.invite', { email: 'i@x.test', grants: [] }, { status: 200 })).body.result.id;
  const exc = (await boss.run('roles.set_exception', { membership: cashier.membership, permission: 'pos.view', effect: 'deny' }, { status: 200 })).body.result.id;
  const offer = (await boss.run('org.offer_ownership', { membership: cashier.membership }, { status: 200 })).body.result.id;
  const tries = [['members.invite', { email: 'z@x.test', grants: [] }], ['members.invite', { email: 'z@x.test', grants: [{ role: ROLE.cashier, branch: ID.branch(1) }] }], ['members.revoke_invitation', { invitation: inv }],
    ['members.set_status', { membership: boss.membership, status: 'suspended' }, 1], ['roles.create', { key: 'no', name: 'x', permissions: [], limits: [] }],
    ['roles.update', { role, name: 'x', status: 'active', permissions: [], limits: [] }, 1], ['roles.grant', { membership: cashier.membership, role: ROLE.owner }], ['roles.grant', { membership: cashier.membership, role }],
    ['roles.revoke', { grant: boss.grantId }, 1], ['roles.set_exception', { membership: boss.membership, permission: 'pos.view', effect: 'deny' }], ['roles.revoke_exception', { exception: exc }, 1],
    ['org.offer_ownership', { membership: cashier.membership }], ['org.cancel_ownership', { offer }], ['org.set_sod_mode', { mode: 'enforced' }], ['org.grant_reports', { groupMembership: uid(1) }],
    ['org.revoke_reports', { grant: uid(1) }], ['org.request_transfer', { toGroup: uid(2) }], ['org.cancel_transfer', { transfer: uid(1) }]];
  const before = await snapshot(app.su);
  for (const u of [cashier, none, out]) {
    for (const [type, payload, expected] of tries) {
      const r = await u.run(type, payload, { expected, company: ID.company(1) });
      assert.equal(r.status, 403, `${type} ${r.text}`);
    }
  }
  for (const u of [none, out]) must(await u.run('org.accept_ownership', { offer }, { company: ID.company(1) }), u === out ? 403 : 404);
  for (const [type, payload] of [['org.group_add_member', { group: uid(1), user: none.id }], ['org.group_set_status', { membership: uid(1), status: 'ended' }], ['org.group_set_permission', { membership: uid(1), permission: 'group.members.manage', on: true }]]) must(await none.run(type, payload), 403);
  must(await none.run('org.accept_transfer', { transfer: uid(1) }), 404);
  must(await none.run('org.create_company', { group: uid(1), name: 'x', currency: 'LYD', timezone: 'UTC', activity: { name: 'x', sector: 'shop' }, branch: { name: 'x' }, warehouse: { name: 'x' } }), 403);
  assert.deepEqual(await snapshot(app.su), before);
  // بلا دخول
  must(await app.client().post(`/companies/${ID.company(1)}/commands/roles.create`, { operationId: v7(), version: 1, payload: { key: 'q', name: 'x', permissions: [], limits: [] } }), 422);
  must(await app.client().post(`/companies/${ID.company(1)}/commands/roles.create`, { operationId: v7(), version: 1, payload: { key: 'qq', name: 'x', permissions: [], limits: [] } }), 401);
});

test('C5 الأسباب لمن يملكها: 404 لغير الموجود وخارج النطاق بلا فرق، 409 بالنسخة والتصعيد وآخر مالك والحالة، MFA وإعادة المصادقة', async () => {
  const app = await START();
  const boss = await person(app, 'owner', { mfa: true });
  const a = await person(app, 'cashier', { scope: { branch: ID.branch(1) } });
  const b = await person(app, 'cashier', { scope: { branch: ID.branch(1, 2) } });
  // مدير فرع 1 بصلاحية أدوار على فرعه
  const lead = (await boss.run('roles.create', { key: 'lead', name: 'x', permissions: ['roles.manage', 'pos.sell', 'orders.view'], limits: [] }, { status: 200 })).body.result.id;
  const manager = await person(app, null, { mfa: true });
  await app.grant(manager.id, 1, lead, { branch: ID.branch(1) });
  const same = async (r1, r2) => { const [x, y] = [must(await r1, 404).body, must(await r2, 404).body]; assert.deepEqual([x.error, x.message, Object.keys(x)], [y.error, y.message, Object.keys(y)]); };
  await same(manager.run('roles.revoke', { grant: b.grantId }, { expected: 1 }), manager.run('roles.revoke', { grant: crypto.randomUUID() }, { expected: 1 }));
  await same(manager.run('roles.revoke', { grant: b.grantId }, { expected: 9 }), manager.run('roles.revoke', { grant: (await person(app, 'owner', { n: 2 })).grantId }, { expected: 1 }));
  assert.deepEqual(must(await manager.run('roles.revoke', { grant: a.grantId }, { expected: 7 }), 409).body.details, { currentVersion: 1 });
  // تصعيد: يُسمّى
  const v = must(await manager.run('roles.grant', { membership: a.membership, role: ROLE.branch_manager, branch: ID.branch(1) }), 409).body;
  assert.equal(v.error, 'GRANT_REFUSED');
  assert.equal(v.details.reason, 'NOT_HELD');
  assert.ok(v.details.keys.includes('inventory.view'));
  assert.equal(must(await boss.run('roles.grant', { membership: boss.membership, role: ROLE.cashier }), 409).body.details.reason, 'SELF');
  // مدخلات يرفضها العمل لا القاعدة
  for (const [type, payload] of [['roles.create', { key: 'k1', name: 'x', permissions: ['no.such_key'], limits: [] }], ['roles.create', { key: 'k2', name: 'x', permissions: ['coa.manage'], limits: [] }],
    ['roles.create', { key: 'k3', name: 'x', permissions: ['orders.view'], limits: [{ limit_key: 'pos.discount_max_pct', value: 5 }] }], ['roles.grant', { membership: a.membership, role: ROLE.cashier, expires: '2020-01-01T00:00:00Z' }],
    ['roles.set_exception', { membership: a.membership, permission: 'orders.view', effect: 'allow', reason: 'سبب كاف' }], ['roles.set_exception', { membership: a.membership, permission: 'orders.view', effect: 'allow', expires: new Date(Date.now() + 1e7).toISOString() }],
    ['roles.set_exception', { membership: a.membership, permission: 'no.such', effect: 'deny' }], ['org.request_transfer', { toGroup: uid(1) }], ['org.request_transfer', { toGroup: crypto.randomUUID() }]]) {
    assert.equal(must(await boss.run(type, payload), 422).body.error, 'VALIDATION', type);
  }
  must(await boss.run('roles.create', { key: 'lead', name: 'x', permissions: [], limits: [] }), 409);
  assert.equal(must(await boss.run('members.invite', { email: (await app.su.query('SELECT subject AS s FROM app.user_identities WHERE user_id = $1', [a.id])).rows[0].s, grants: [] }), 409).body.error, 'CONFLICT');
  // حالة العضوية
  assert.equal(must(await boss.run('members.set_status', { membership: a.membership, status: 'active' }, { expected: 1 }), 409).body.error, 'STATE_CONFLICT');
  await boss.run('members.set_status', { membership: a.membership, status: 'ended' }, { expected: 1, status: 200 });
  assert.equal(must(await boss.run('members.set_status', { membership: a.membership, status: 'active' }, { expected: 2 }), 409).body.error, 'STATE_CONFLICT');
  // آخر مالك: الفحص عند COMMIT نفسه
  const seed = (await app.su.query('SELECT id, version FROM app.role_grants WHERE membership_id = $1', [uid(1051)])).rows[0];
  await boss.run('roles.revoke', { grant: seed.id }, { expected: seed.version, status: 200 });
  const mine = (await app.su.query('SELECT version AS v FROM app.role_grants WHERE id = $1', [boss.grantId])).rows[0].v;
  const before = await snapshot(app.su);
  assert.equal(must(await boss.run('roles.revoke', { grant: boss.grantId }, { expected: mine }), 409).body.error, 'LAST_OWNER');
  assert.deepEqual(await snapshot(app.su), before);
  // إعادة المصادقة ثم MFA
  await app.su.query('UPDATE app.sessions SET reauth_at = NULL WHERE user_id = $1', [boss.id]);
  assert.equal(must(await boss.run('org.offer_ownership', { membership: b.membership }), 403).body.error, 'REAUTH_REQUIRED');
  await app.su.query("UPDATE app.sessions SET mfa_at = NULL WHERE user_id = $1", [boss.id]);
  await app.su.query("ALTER TABLE app.users DISABLE TRIGGER t30_grace; UPDATE app.users SET mfa_grace_started_at = now() - interval '15 days'; ALTER TABLE app.users ENABLE TRIGGER t30_grace");
  assert.equal(must(await boss.run('roles.create', { key: 'mfa', name: 'x', permissions: [], limits: [] }), 403).body.error, 'MFA_REQUIRED');
  // فصل المهام: يُسمّى الزوج
  await app.su.query('UPDATE app.sessions SET mfa_at = now(), reauth_at = now() WHERE user_id = $1', [boss.id]);
  const s = must(await boss.run('roles.create', { key: 'sod', name: 'x', permissions: ['reservations.record_collection', 'reservations.settle'], limits: [] }), 200).body.result.id;
  const sod = must(await boss.run('roles.grant', { membership: b.membership, role: s }), 409).body;
  assert.deepEqual([sod.error, sod.details.pairs], ['SOD_CONFLICT', ['reservations.record_collection x reservations.settle']]);
  assert.equal(app.logs.filter((l) => l.status === 500).length, 0);
});

test('C6 ‏20 أمراً مختلفاً متزامناً على شركة واحدة: لا deadlock ولا خطأ داخلي', async () => {
  const app = await START();
  const boss = await person(app, 'owner', { mfa: true });
  const staff = await person(app, 'cashier', { scope: { branch: ID.branch(1) } });
  const role = (await boss.run('roles.create', { key: 'base', name: 'x', permissions: ['orders.view'], limits: [] }, { status: 200 })).body.result.id;
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) => [
    () => boss.run('roles.create', { key: `c${i}x`, name: 'x', permissions: ['orders.view'], limits: [] }),
    () => boss.run('members.invite', { email: `c${i}@x.test`, grants: [{ role: ROLE.cashier, branch: ID.branch(1) }] }),
    () => boss.run('roles.grant', { membership: staff.membership, role, branch: i % 2 ? ID.branch(1) : ID.branch(1, 2) }),
    () => boss.run('roles.update', { role, name: `n${i}`, status: 'active', permissions: ['orders.view'], limits: [] }, { expected: 1 }),
  ][i % 4]()));
  assert.ok(results.every((r) => [200, 409].includes(r.status)), results.map((r) => r.status).join());
  assert.ok(results.filter((r) => r.status === 409).every((r) => ['CONFLICT', 'VERSION_CONFLICT', 'LOCK_TIMEOUT'].includes(r.body.error)));
  assert.equal(app.logs.filter((l) => l.event === 'command' && l.code === 'INTERNAL').length, 0);
});
