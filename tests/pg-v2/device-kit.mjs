// جهاز بيع اختباري: مفتاح P-256 كما يولده WebCrypto، وتسجيل ودخول عبر HTTP (R3-05).
import crypto from 'node:crypto';
import { must } from './app.mjs';
import { ID } from './harness.mjs';

export function deviceKey(curve = 'P-256') {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: curve });
  return {
    spki: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    sign: (msg) => crypto.sign('sha256', msg, { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url'),
  };
}

export const message = (company, device, nonce) => Buffer.from(`qayd-device-v1|${company}|${device}|${nonce}`, 'utf8');

/** جهاز سجّل بالرمز (ينتظر الاعتماد). */
export async function enroll(app, code, key = deviceKey()) {
  const dev = app.client();
  const r = must(await dev.post('/devices/enroll', { code, publicKey: key.spki }), 201).body;
  Object.assign(dev, { key, id: r.deviceId, company: r.companyId, fingerprint: r.fingerprint });
  dev.challenge = () => dev.post('/devices/challenge', { companyId: dev.company, deviceId: dev.id });
  dev.open = (nonce, signature = key.sign(message(dev.company, dev.id, nonce))) => dev.post('/devices/session', { companyId: dev.company, deviceId: dev.id, nonce, signature });
  dev.signIn = async (status = 200) => {
    const c = await dev.challenge();
    if (c.status !== 200) return must(c, status);
    return must(await dev.open(c.body.nonce), status);
  };
  dev.pin = (membershipId, pin) => dev.post('/devices/pin', { membershipId, pin });
  dev.me = () => dev.get('/devices/me');
  return dev;
}

export const issue = async (boss, { label = 'جهاز', n = 1 } = {}) => must(await boss.run('devices.issue_code', { label }, { company: ID.company(n) }), 200).body.code;

/** رمز ← تسجيل ← اعتماد (بربط اختياري) ← دخول الجهاز. */
export async function readyDevice(app, boss, { register = ID.register(1), label = 'جهاز', n = 1 } = {}) {
  const dev = await enroll(app, await issue(boss, { label, n }));
  must(await boss.run('devices.approve', { device: dev.id, ...(register ? { register } : {}) }, { expected: 1, company: ID.company(n) }), 200);
  await dev.signIn();
  return dev;
}

export const deviceVersion = async (app, id) => (await app.su.query('SELECT version FROM app.devices WHERE id = $1', [id])).rows[0].version;

/** بصمة كل جدول تمسه أوامر الأجهزة وأبوابها. */
export async function deviceSnapshot(su) {
  const out = {};
  for (const t of ['devices', 'device_enrollments', 'device_assignments', 'device_sessions', 'member_pins', 'operator_sessions', 'operations', 'audit_events', 'audit_changes', 'outbox']) {
    out[t] = (await su.query(`SELECT md5(coalesce(string_agg(x::text, ',' ORDER BY x::text), '')) AS h FROM app.${t} x`)).rows[0].h;
  }
  return out;
}
