// بيانات v1 وهمية حتمية (R3-05 §5): 200 مشروع بكل شذوذ تعلنه R2-01 §11. لا بيانات حقيقية.
import crypto from 'node:crypto';
import { CANONICAL_PERMISSIONS, OWNER_ONLY_PERMISSIONS } from '../../../src/core/rbac.js';

/** PRNG حتمي (mulberry32). */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NAMES = ['سالم', 'فاطمة', 'علي', 'مريم', 'خالد', 'نور', 'يوسف', 'هدى', 'أحمد', 'سارة', 'عمر', 'ليلى'];
const CATEGORIES = ['sweets', 'clothing', 'pharmacy', 'grocery', 'electronics', 'cafe'];
// الشذوذ المعلن (فهارس المشاريع). لا يتقاطع مع i % 20 === 0 (بلا فرع ⇒ افتراضيان).
export const ANOMALY = { ownerMismatch: [3, 33, 63], ownerMissing: [93], noDefault: [7], defaultInactive: [13], collisionStaff: 50, collisionOwner: 51, orphan: 70 };
export const LEGACY_PASSWORD = 'كلمة قديمة من النظام الحالي';

export function fakeV1({ projects: count = 200, seed = 20261202 } = {}) {
  const r = rng(seed);
  const pick = (a) => a[Math.floor(r() * a.length)];
  let n = 0;
  const id = () => {
    const h = crypto.createHash('sha256').update(`fake:${seed}:${n += 1}`).digest('hex');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${'89ab'[parseInt(h[16], 16) % 4]}${h.slice(17, 20)}-${h.slice(20, 32)}`;
  };
  const authUsers = [];
  const profiles = [];
  const user = ({ email, name = `${pick(NAMES)} ${authUsers.length + 1}`, profile = true, defaultProject = null } = {}) => {
    const u = { id: id(), email: email ?? `user${authUsers.length + 1}@fake.test`, name };
    authUsers.push({ id: u.id, email: u.email, raw_user_meta_data: { name: u.name } });
    if (profile) profiles.push({ id: u.id, email: u.email, name: u.name, role: 'owner', default_project_id: defaultProject });
    return u;
  };

  const out = { projects: [], members: [], branches: [], warehouses: [], admins: [] };
  const owners = Array.from({ length: count - 10 }, () => user());
  const shared = Array.from({ length: 15 }, () => user());
  const dupStaff = user({ email: 'Dup@fake.test' });
  const dupOwner = user({ email: 'dup@fake.test' });
  const orphanId = id();
  const nonCanonical = CANONICAL_PERMISSIONS.filter((k) => !OWNER_ONLY_PERMISSIONS.has(k));

  for (let i = 0; i < count; i += 1) {
    // عشرة ملاك يملكون مشروعين
    const owner = i === ANOMALY.collisionOwner ? dupOwner : i < count - 10 ? owners[i] : owners[i - (count - 10)];
    const p = { id: id(), owner_id: owner.id, slug: `p-${i}`, name: `متجر ${i}`, category: pick(CATEGORIES) };
    out.projects.push(p);
    if (profiles.find((x) => x.id === owner.id && !x.default_project_id)) profiles.find((x) => x.id === owner.id).default_project_id = p.id;
    if (!ANOMALY.ownerMissing.includes(i)) out.members.push({ project_id: p.id, user_id: owner.id, role: 'owner', permissions_json: {} });
    if (ANOMALY.ownerMismatch.includes(i)) out.members.push({ project_id: p.id, user_id: user().id, role: 'owner', permissions_json: {} });
    const staffCount = Math.floor(r() * 6);
    const seen = new Set([owner.id]);
    for (let s = 0; s < staffCount; s += 1) {
      const role = pick(['staff', 'staff', 'staff', 'manager', 'accountant']);
      const who = r() < 0.2 ? pick(shared) : user({ profile: r() < 0.8 });
      if (seen.has(who.id)) continue;
      seen.add(who.id);
      const json = {};
      if (r() < 0.12) for (let k = 0; k < 1 + Math.floor(r() * 3); k += 1) json[pick(nonCanonical)] = r() < 0.5;
      if (r() < 0.05) json['pos.discount_max_pct'] = pick([5, 7, 25]);
      out.members.push({ project_id: p.id, user_id: who.id, role, permissions_json: json });
    }
    if (i === ANOMALY.collisionStaff) out.members.push({ project_id: p.id, user_id: dupStaff.id, role: 'staff', permissions_json: {} });
    if (i === ANOMALY.orphan) out.members.push({ project_id: p.id, user_id: orphanId, role: 'staff', permissions_json: {} });
    // مفتاح قديم مجهول، ومفتاح مالك ممنوح لموظف: كلاهما يتجاهله rbac.js اليوم
    if (i === 5) out.members.push({ project_id: p.id, user_id: user().id, role: 'staff', permissions_json: { 'legacy.export': true, 'rbac.manage': true } });

    if (i % 20 === 0) continue; // بلا فرع ⇒ افتراضيان
    const branches = 1 + Math.floor(r() * 3) + (ANOMALY.noDefault.includes(i) ? 1 : 0);
    for (let b = 0; b < branches; b += 1) {
      const branch = { id: id(), project_id: p.id, code: `B${b + 1}`, name: `فرع ${b + 1}`, is_default: b === 0 && !ANOMALY.noDefault.includes(i),
        is_active: !(b === 0 && ANOMALY.defaultInactive.includes(i)) && !(b > 0 && r() < 0.1) };
      out.branches.push(branch);
      for (let w = 0; w < 1 + Math.floor(r() * 2); w += 1) {
        out.warehouses.push({ id: id(), project_id: p.id, branch_id: branch.id, code: `W${b + 1}${w + 1}`, name: `مخزن ${b + 1}-${w + 1}`, is_default: b === 0 && w === 0 && branch.is_default, is_active: r() > 0.05 });
      }
    }
  }
  // تركوا الشركة: ملف بشركة افتراضية بلا عضوية
  for (let k = 0; k < 4; k += 1) user({ defaultProject: out.projects[100 + k].id });
  out.admins.push({ user_id: owners[0].id, role: 'super_admin' }, { user_id: owners[1].id, role: 'support' });

  // الوضع المحلي: بعض المستخدمين ببصمة scrypt الحالية (src/core/auth.js)
  const localUsers = [];
  const legacy = (email, password) => {
    const salt = crypto.createHash('sha256').update(`salt:${email}`).digest('hex').slice(0, 32);
    return { email, passwordHash: `scrypt$${salt}$${crypto.scryptSync(password, salt, 64).toString('hex')}` };
  };
  for (const u of authUsers.slice(0, 30)) localUsers.push(legacy(u.email, `${LEGACY_PASSWORD} ${u.email}`));
  return { ...out, authUsers, profiles, localUsers };
}

/** تحميل البيانات في قاعدة v1 (مخطط supabase/migrations). */
export async function insertV1(c, d) {
  const put = async (table, cols, rows, types) => {
    if (!rows.length) return;
    await c.query(`INSERT INTO ${table} (${cols.join(', ')}) SELECT ${cols.join(', ')} FROM json_to_recordset($1) AS x(${cols.map((k, i) => `${k} ${types[i]}`).join(', ')})`, [JSON.stringify(rows)]);
  };
  await put('auth.users', ['id', 'email', 'raw_user_meta_data'], d.authUsers, ['uuid', 'text', 'jsonb']);
  await put('public.projects', ['id', 'owner_id', 'slug', 'name', 'category'], d.projects, ['uuid', 'uuid', 'text', 'text', 'text']);
  await put('public.user_profiles', ['id', 'email', 'name', 'role', 'default_project_id'], d.profiles, ['uuid', 'text', 'text', 'text', 'uuid']);
  await put('public.project_members', ['project_id', 'user_id', 'role', 'permissions_json'], d.members, ['uuid', 'uuid', 'text', 'jsonb']);
  await put('public.branches', ['id', 'project_id', 'code', 'name', 'is_default', 'is_active'], d.branches, ['uuid', 'uuid', 'text', 'text', 'boolean', 'boolean']);
  await put('public.warehouses', ['id', 'project_id', 'branch_id', 'code', 'name', 'is_default', 'is_active'], d.warehouses, ['uuid', 'uuid', 'uuid', 'text', 'text', 'boolean', 'boolean']);
  await put('public.platform_admins', ['user_id', 'role'], d.admins, ['uuid', 'text']);
}
