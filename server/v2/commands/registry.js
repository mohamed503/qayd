// مخطط كل أمر (R2-03 §3). حقل مجهول = رفض. أمر بلا صف في command_types، أو بحقول تخالفه، يوقف الإقلاع.
import { normalizeEmail } from '../auth/tokens.js';
import { codeHash, enrollmentCode, formatCode } from '../devices/keys.js';
import { hashPin, pinProblem, pinSalt } from '../devices/pins.js';
import { bad, UUID } from '../http/fields.js';
import { HttpError } from '../http/security.js';

const uuid = (v, f) => (typeof v === 'string' && UUID.test(v) ? v.toLowerCase() : bad(f));
const oneOf = (...list) => (v, f) => (list.includes(v) ? v : bad(f));
const match = (re) => (v, f) => (typeof v === 'string' && re.test(v) ? v : bad(f));
const text = (min, max) => (v, f) => {
  const s = typeof v === 'string' ? v.normalize('NFC').trim() : '';
  return [...s].length >= min && [...s].length <= max && !/[\p{Cc}\p{Cs}]/u.test(s) ? s : bad(f);
};
const optional = (check) => Object.assign((v, f) => (v === undefined || v === null ? undefined : check(v, f)), { optional: true });
const list = (check, max) => (v, f) => (Array.isArray(v) && v.length <= max ? v.map((x) => check(x, f)) : bad(f));
export const object = (schema) => Object.assign((v, f) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) bad(f);
  for (const k of Object.keys(v)) if (!Object.hasOwn(schema, k)) bad(String(k).slice(0, 40));
  return Object.fromEntries(Object.entries(schema).map(([k, check]) => [k, check(v[k], k)]).filter(([, x]) => x !== undefined));
}, { keys: Object.keys(schema) });
const time = (v, f) => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/.test(v) || Number.isNaN(Date.parse(v))) bad(f);
  return new Date(v).toISOString();
};
const number = (v, f) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1e14 ? v : bad(f));
const flag = (v, f) => (typeof v === 'boolean' ? v : bad(f));

const email = (v, f) => normalizeEmail(v) ?? bad(f);
const name = text(1, 120);
const reason = optional(text(3, 300));
const permission = match(/^[a-z_]+(\.[a-z_]+)+$/);
const permissions = list(permission, 200);
const limits = list(object({ limit_key: permission, value: number, currency: optional(match(/^[A-Z]{3}$/)) }), 200);
const scope = { branch: optional(uuid), warehouse: optional(uuid), register: optional(uuid), activity: optional(uuid) };
const place = (extra = {}) => object({ code: text(1, 32), name, ...extra });

// prepare: سرٌّ يحوّله الخادم قبل القاعدة (بصمة، لا نص)، ومفاتيحه في القاعدة dbKeys. reveal: ما يُعاد لصاحب الأمر وحده ولا يُخزَّن.
const company = (payload, { needsVersion = false, prepare, dbKeys, reveal } = {}) => ({ scope: 'company', version: 1, payload: object(payload), needsVersion, prepare, dbKeys, reveal });
const required = text(3, 300);
const pinText = (v, f) => (typeof v === 'string' && /^[0-9]{6}$/.test(v) ? v : bad(f));
const codeOf = (x) => enrollmentCode(x.config.hmacKey, x.companyId, x.operationId);
const account = (payload) => ({ scope: 'account', version: 1, payload: object(payload), needsVersion: false });

export const COMMANDS = {
  'members.invite': company({ email, grants: list(object({ role: uuid, ...scope, reason }), 50) }),
  'members.revoke_invitation': company({ invitation: uuid }),
  'members.set_status': company({ membership: uuid, status: oneOf('active', 'suspended', 'ended'), reason }, { needsVersion: true }),
  'roles.create': company({ key: match(/^[a-z][a-z0-9_]{1,39}$/), name, permissions, limits }),
  'roles.update': company({ role: uuid, name, status: oneOf('active', 'inactive'), permissions, limits, reason }, { needsVersion: true }),
  'roles.grant': company({ membership: uuid, role: uuid, ...scope, expires: optional(time), reason }),
  'roles.revoke': company({ grant: uuid, reason }, { needsVersion: true }),
  'roles.set_exception': company({ membership: uuid, permission, effect: oneOf('allow', 'deny'), ...scope, expires: optional(time), reason }),
  'roles.revoke_exception': company({ exception: uuid, reason }, { needsVersion: true }),
  'org.offer_ownership': company({ membership: uuid }),
  'org.cancel_ownership': company({ offer: uuid }),
  'org.accept_ownership': company({ offer: uuid }),
  'org.set_sod_mode': company({ mode: oneOf('self_approval_logged', 'enforced') }),
  'org.grant_reports': company({ groupMembership: uuid }),
  'org.revoke_reports': company({ grant: uuid }),
  'org.request_transfer': company({ toGroup: uuid }),
  'org.cancel_transfer': company({ transfer: uuid }),
  'devices.issue_code': company({ label: text(1, 80) }, { dbKeys: ['label', 'codeHash'],
    prepare: (p, x) => ({ ...p, codeHash: codeHash(codeOf(x)).toString('hex') }), reveal: (x) => ({ code: formatCode(codeOf(x)) }) }),
  'devices.approve': company({ device: uuid, register: optional(uuid) }, { needsVersion: true }),
  'devices.assign': company({ device: uuid, register: uuid, reason }, { needsVersion: true }),
  'devices.unassign': company({ device: uuid, reason }, { needsVersion: true }),
  'devices.set_status': company({ device: uuid, status: oneOf('active', 'suspended', 'revoked'), reason: required }, { needsVersion: true }),
  'pins.set': company({ pin: pinText }, { dbKeys: ['pinHash'], prepare: async (p, x) => {
    const problem = pinProblem(p.pin);
    if (problem) throw Object.assign(new HttpError(422, problem), { field: 'pin' });
    return { pinHash: await hashPin(x.hasher, p.pin, pinSalt(x.config.hmacKey, x.companyId, x.operationId)) };
  } }),
  'pins.clear': company({ membership: uuid, reason: required }),
  'org.create_company': account({ group: optional(uuid), name, currency: match(/^[A-Z]{3}$/), timezone: match(/^[A-Za-z0-9_+/-]{3,60}$/),
    activity: place({ sector: match(/^[a-z][a-z0-9_]{1,39}$/) }), branch: place(), warehouse: place() }),
  'org.group_add_member': account({ group: uuid, user: uuid }),
  'org.group_set_status': account({ membership: uuid, status: oneOf('active', 'suspended', 'ended') }),
  'org.group_set_permission': account({ membership: uuid, permission: oneOf('group.companies.create', 'group.members.manage'), on: flag }),
  'org.accept_transfer': account({ transfer: uuid }),
};

/** جسم الأمر: مخطط الغلاف وحمولته معاً. */
export const commandBody = (c) => object({
  operationId: uuid,
  version: oneOf(c.version),
  payload: c.payload,
  ...(c.scope === 'company' ? { occurredAt: optional(time) } : {}),
  ...(c.needsVersion ? { expectedVersion: (v, f) => (Number.isInteger(v) && v > 0 && v < 2 ** 31 ? v : bad(f)) } : {}),
});

export const commandPath = (type, c) => (c.scope === 'company' ? `/api/v2/companies/{id}/commands/${type}` : `/api/v2/account/commands/${type}`);

/** يُستدعى قبل الاستماع. */
export async function assertCommands(pool, commands = COMMANDS) {
  const { rows } = await pool.query('SELECT * FROM app.command_catalog()');
  const seen = new Set();
  for (const r of rows) {
    const c = Object.hasOwn(commands, r.type) ? commands[r.type] : null;
    const same = c && c.version === r.version && c.scope === r.scope && c.needsVersion === r.needs_version
      && [...(c.dbKeys ?? c.payload.keys)].sort().join() === [...r.payload_keys].sort().join();
    if (!same) throw new Error(`COMMAND_MISMATCH: ${r.type}`);
    seen.add(r.type);
  }
  for (const type of Object.keys(commands)) if (!seen.has(type)) throw new Error(`COMMAND_UNDECLARED: ${type}`);
}
