// تحويل v1 ← v2 (R2-01 §11، R3-05 §5): دالة نقية بلا قاعدة ولا وقت ولا عشوائية؛ المدخل نفسه = الناتج نفسه.
// القواعد: الشركة بمعرّف المشروع، مجموعة لكل شركة، المالك من owner_id ويطابق role='owner' وإلا الشركة موقوفة،
// القالب لمن لم يُعدَّل، ودور مخصص بمجموعته تماماً لمن عُدِّل، ولا اختيار صامت لفرع افتراضي.
import crypto from 'node:crypto';
import { CANONICAL_PERMISSIONS, DEFAULT_DISCOUNT_MAX_PCT, DEFAULT_ROLE_PERMISSIONS, DISCOUNT_MAX_PCT_KEY, getEffectivePermissions, OWNER_ONLY_PERMISSIONS } from '../../../src/core/rbac.js';

export const TEMPLATE = { owner: '00000000-0000-7000-9000-000000000001', manager: '00000000-0000-7000-9000-000000000002', accountant: '00000000-0000-7000-9000-000000000004', staff: '00000000-0000-7000-9000-000000000005' };
export const TEMPLATE_KEY = { owner: 'owner', manager: 'company_manager', accountant: 'accountant', staff: 'cashier' };
// مفتاح v1 ← مفاتيح v2 (R2-01 §7: rbac.manage يتوزع ثم يُلغى). الباقي بالاسم نفسه.
export const KEY_MAP = Object.fromEntries(CANONICAL_PERMISSIONS.map((k) => [k, k === 'rbac.manage' ? ['members.invite', 'members.suspend', 'roles.manage'] : [k]]));
// الزيادة الوحيدة المقبولة على قوائم rbac.js: ما بعد «|» في 0010 (قراءات ناقصة، حجوزات، طلب صنف).
export const ADDITIONS = {
  company_manager: 'branches.view invoices.view pos.view reservations.view reservations.create reservations.extend reservations.release reservations.handover reservations.record_collection stock.availability_others stock_requests.create stock_requests.respond'
    // R6-4C (0085، 0088): مفاتيح المشتريات الوظيفية وتغذية الأسعار
    + ' fx.feed_settings procurement.invoice procurement.landed_cost procurement.order procurement.receive procurement.return_draft'
    // R6-5 (0093): مفاتيح نقطة البيع الإدارية وقوائم الأسعار
    + ' pos.approve pos.policies.manage pos.settings.manage prices.manage prices.view'
    // R6-6 (0098): البيع والمندوب
    + ' sales.view sales.create sales.post sales.set_rep sales.credit_override parties.assign_rep'
    // R6-7 (0102): المرتجع والفحص وسياسة المرتجع
    + ' sales.return returns.inspect returns.settings'
    // R6-8 (0106): العربون والتجهيز والتسليم والفقد وملف المندوب ودمج الزبائن
    + ' reservations.take_deposit reservations.forfeit_deposit shipments.pack shipments.dispatch shipments.deliver shipments.receive_return shipments.report_loss courier.manage customers.merge'
    // R6-9 (0113) + AI (0117، 0118)
    + ' courier.events.record courier.remittance.record courier.remittance.settle courier.remittance.resolve courier.short.writeoff courier.over.income ai.ask ai.draft',
  accountant: 'branches.view invoices.view reservations.view'
    + ' fx.feed_settings procurement.invoice procurement.landed_cost procurement.return_draft' // R6-4C
    + ' sales.view sales.post' // R6-6 (0098)
    + ' sales.return' // R6-7 (0102)
    + ' courier.manage customers.merge' // R6-8 (0106)
    + ' courier.remittance.record courier.remittance.settle courier.remittance.resolve courier.short.writeoff courier.over.income ai.ask ai.draft', // R6-9 + AI
  cashier: 'branches.view invoices.view pos.view stock.availability_others stock_requests.create'
    + ' reservations.take_deposit' // R6-8 (0106): عربون الطلب من الكاشير
    + ' ai.ask ai.draft', // AI-1 + AI-2
};
export const DEFAULTS = { currency: 'LYD', timezone: 'Africa/Tripoli' };

/** UUID حتمي (الإصدار 8، RFC 9562) من مصدره: الإعادة تعطي المعرّفات نفسها. */
export function uuidFrom(...parts) {
  const h = crypto.createHash('sha256').update(parts.join('\0')).digest();
  h[6] = (h[6] & 0x0f) | 0x80;
  h[8] = (h[8] & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

const clean = (s, max) => {
  const v = typeof s === 'string' ? s.normalize('NFC').replace(/\s+/g, ' ').trim() : '';
  return [...v].length >= 1 && [...v].length <= max && !/[\p{Cc}\p{Cs}]/u.test(v) ? v : null;
};
const emailOf = (s) => {
  const e = typeof s === 'string' ? s.normalize('NFKC').trim().toLowerCase() : '';
  return e.length >= 3 && e.length <= 254 && /^[^@\s]+@[^@\s]+$/.test(e) ? e : null;
};
const sorted = (a) => [...new Set(a)].sort();

/** مفاتيح v2 لعضو v1، والسقف. */
export function memberAccess(role, permissionsJson) {
  const eff = getEffectivePermissions(role, permissionsJson);
  const v1 = CANONICAL_PERMISSIONS.filter((k) => eff[k] === true);
  return { v1, keys: sorted(v1.flatMap((k) => KEY_MAP[k])), discount: eff[DISCOUNT_MAX_PCT_KEY] };
}

const defaultKeys = (role) => sorted(CANONICAL_PERMISSIONS.filter((k) => DEFAULT_ROLE_PERMISSIONS[role][k]).flatMap((k) => KEY_MAP[k]));

/**
 * @param {{ projects, members, profiles, authUsers, branches, warehouses, admins, localUsers }} v1 مصفوفات صفوف v1 كما هي
 * @param {{ catalog: string[] }} v2 مفاتيح الصلاحيات المزروعة في v2
 */
export function planTransfer(v1, { catalog }) {
  const known = new Set(catalog);
  for (const k of Object.values(KEY_MAP).flat()) if (!known.has(k)) throw new Error(`KEY_UNKNOWN_IN_V2: ${k}`);
  const report = { blocked: [], excludedUsers: [], noAccess: [], needsReset: [], customRoles: [], createdDefaults: [], ignoredKeys: [], notMigratedAdmins: [] };
  const byId = (rows, key = 'id') => new Map(rows.map((r) => [r[key], r]));

  // المستخدمون: بريد من الملف ثم من auth.users؛ تعارض البريد بعد التطبيع يُخرج الطرفين (لا اختيار صامت).
  const profiles = byId(v1.profiles);
  const auth = byId(v1.authUsers);
  const local = new Map(v1.localUsers.map((u) => [emailOf(u.email), u]));
  const referenced = sorted([...v1.members.map((m) => m.user_id), ...v1.projects.map((p) => p.owner_id), ...v1.profiles.map((p) => p.id), ...v1.admins.map((a) => a.user_id)]);
  const candidates = [];
  for (const id of referenced) {
    const p = profiles.get(id);
    const a = auth.get(id);
    const email = emailOf(p?.email ?? a?.email);
    if (!email) {
      report.excludedUsers.push({ user: id, reason: 'no_email' });
      continue;
    }
    const name = clean(p?.name ?? a?.raw_user_meta_data?.name, 120) ?? 'مستخدم';
    candidates.push({ id, email, name });
  }
  const perEmail = new Map();
  for (const c of candidates) perEmail.set(c.email, [...(perEmail.get(c.email) ?? []), c]);
  const users = [];
  for (const [email, list] of [...perEmail].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (list.length > 1) {
      for (const c of list) report.excludedUsers.push({ user: c.id, reason: 'email_collision' });
      continue;
    }
    const u = list[0];
    const legacy = local.get(email)?.passwordHash;
    const credential = typeof legacy === 'string' && /^scrypt\$[0-9a-f]+\$[0-9a-f]{128}$/.test(legacy) ? legacy : null;
    if (!credential) report.needsReset.push(u.id);
    users.push({ id: u.id, email, name: u.name, identity: uuidFrom('identity', u.id), legacyHash: credential });
  }
  const userIds = new Set(users.map((u) => u.id));
  report.excludedUsers.sort((a, b) => (a.user < b.user ? -1 : a.user > b.user ? 1 : 0));

  // مديرو المنصة: الدعم بلا مقابل في v2 (منح دعم من المالك)، فلا يُرحَّل صلاحية منصة كاملة.
  const admins = [];
  for (const a of [...v1.admins].sort((x, y) => (x.user_id < y.user_id ? -1 : 1))) {
    if (a.role === 'support' || !userIds.has(a.user_id)) report.notMigratedAdmins.push({ user: a.user_id, reason: a.role === 'support' ? 'support_role' : 'user_excluded' });
    else admins.push(a.user_id);
  }

  const membersOf = new Map();
  for (const m of v1.members) membersOf.set(m.project_id, [...(membersOf.get(m.project_id) ?? []), m]);
  const branchesOf = new Map();
  for (const b of v1.branches) branchesOf.set(b.project_id, [...(branchesOf.get(b.project_id) ?? []), b]);
  const warehousesOf = new Map();
  for (const w of v1.warehouses) warehousesOf.set(w.project_id, [...(warehousesOf.get(w.project_id) ?? []), w]);

  const companies = [];
  for (const p of [...v1.projects].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const block = (reason) => report.blocked.push({ company: p.id, reason });
    const members = [...(membersOf.get(p.id) ?? [])].sort((a, b) => (a.user_id < b.user_id ? -1 : 1));
    const owners = members.filter((m) => m.role === 'owner').map((m) => m.user_id);
    if (owners.length !== 1 || owners[0] !== p.owner_id) { block('owner_mismatch'); continue; }
    if (!userIds.has(p.owner_id)) { block('owner_excluded'); continue; }
    const name = clean(p.name, 120);
    if (!name) { block('name_invalid'); continue; }

    const sector = /^[a-z][a-z0-9_]{1,39}$/.test(p.category ?? '') ? p.category : 'general';
    const activity = { id: uuidFrom('activity', p.id), code: 'A1', name: clean(p.category, 120) ?? 'النشاط', sector };
    let branches = [...(branchesOf.get(p.id) ?? [])].sort((a, b) => (a.id < b.id ? -1 : 1)).map((b) => ({
      id: b.id, code: clean(b.code, 32), name: clean(b.name, 120), status: b.is_active ? 'active' : 'inactive', isDefault: b.is_default === true }));
    let warehouses = [...(warehousesOf.get(p.id) ?? [])].sort((a, b) => (a.id < b.id ? -1 : 1)).map((w) => ({
      id: w.id, home: w.branch_id, code: clean(w.code, 32), name: clean(w.name, 120), status: w.is_active ? 'active' : 'inactive' }));
    if (branches.some((b) => !b.code || !b.name) || warehouses.some((w) => !w.code || !w.name)) { block('place_invalid'); continue; }
    if (branches.length === 0) {
      const b = { id: uuidFrom('branch', p.id), code: 'MAIN', name: 'الفرع الرئيسي', status: 'active', isDefault: true };
      branches = [b];
      warehouses = [{ id: uuidFrom('warehouse', p.id), home: b.id, code: 'MAIN', name: 'المخزن الرئيسي', status: 'active' }];
      report.createdDefaults.push(p.id);
    }
    const defaults = branches.filter((b) => b.isDefault);
    if (defaults.length !== 1) { block('no_default_branch'); continue; }
    if (defaults[0].status !== 'active') { block('default_branch_inactive'); continue; }

    // الأدوار: قالب لمن لم يُعدَّل، ودور مخصص لكل مجموعة مختلفة (مفاتيح + سقف)
    const roles = new Map();
    const memberships = [];
    for (const m of members) {
      if (!userIds.has(m.user_id)) continue; // في excludedUsers
      const json = m.permissions_json && typeof m.permissions_json === 'object' && !Array.isArray(m.permissions_json) ? m.permissions_json : {};
      // ما يتجاهله rbac.js اليوم يُعلن ولا يُمنح: مفتاح مجهول، ومفتاح مالك لغير المالك.
      const unknown = Object.keys(json).filter((k) => (!KEY_MAP[k] && k !== DISCOUNT_MAX_PCT_KEY) || (m.role !== 'owner' && OWNER_ONLY_PERMISSIONS.has(k) && json[k] === true));
      if (unknown.length) report.ignoredKeys.push({ company: p.id, user: m.user_id, keys: unknown.sort() });
      const access = memberAccess(m.role, json);
      let role;
      if (m.role === 'owner' || (access.keys.join() === defaultKeys(m.role).join() && access.discount === DEFAULT_DISCOUNT_MAX_PCT[m.role])) {
        role = TEMPLATE[m.role];
      } else {
        const sig = `${access.keys.join(',')}|${access.discount}`;
        if (!roles.has(sig)) {
          const r = { id: uuidFrom('role', p.id, sig), key: `v1_${m.role}_${crypto.createHash('sha256').update(sig).digest('hex').slice(0, 8)}`,
            name: `${{ manager: 'مدير', accountant: 'محاسب', staff: 'موظف' }[m.role]} (منقول ${roles.size + 1})`, keys: access.keys,
            limits: access.keys.includes('pos.discount') ? [{ key: DISCOUNT_MAX_PCT_KEY, value: access.discount }] : [] };
          roles.set(sig, r);
          report.customRoles.push({ company: p.id, role: r.id, from: m.role, keys: r.keys.length });
        }
        role = roles.get(sig).id;
      }
      const membership = uuidFrom('membership', p.id, m.user_id);
      memberships.push({ id: membership, user: m.user_id, role: m.role, v1Keys: access.v1, keys: access.keys, discount: access.discount, grant: { id: uuidFrom('grant', p.id, m.user_id), role } });
    }
    companies.push({ id: p.id, group: { id: uuidFrom('group', p.id), name }, name, ...DEFAULTS, owner: p.owner_id, activity, branches, warehouses, roles: [...roles.values()], memberships });
  }

  // ملف بشركة افتراضية بلا عضوية فيها: لا وصول (لا يُختلق).
  for (const p of [...v1.profiles].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    if (p.default_project_id && !v1.members.some((m) => m.project_id === p.default_project_id && m.user_id === p.id)) {
      report.noAccess.push({ user: p.id, company: p.default_project_id });
    }
  }
  const plan = { users, admins, companies };
  return { plan, report, digest: crypto.createHash('sha256').update(JSON.stringify(plan)).digest('hex') };
}

/** القوائم المتوقعة لكل قالب كما يجب أن تكون في 0010: rbac.js + الزيادات المعلنة. */
export function templateExpectation(role) {
  return sorted([...defaultKeys(role), ...(ADDITIONS[TEMPLATE_KEY[role]] ?? '').split(/\s+/).filter(Boolean)]);
}
