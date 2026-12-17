// جهاز نقطة البيع (R6-5، P10 وP20): مفتاح ECDSA P-256 يُولَّد في المتصفح غير قابل للتصدير ويُحفظ في IndexedDB،
// فلا يخرج المفتاح الخاص أبداً. التسجيل برمز من «الإدارة ← الأجهزة» (صالح 15 دقيقة)، ثم الدخول بتحدٍّ يوقّعه الجهاز،
// والخادم يضع جلسة الجهاز في كعكة HttpOnly. الكاشير بعدها يدخل باسمه ورمزه السري (6 أرقام) لنقطة البيع وحدها.
import { post } from './api.js';

const DB = 'qayd-pos';
const STORE = 'device';
const KEY = 'self';

function openDb() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.addEventListener('upgradeneeded', () => r.result.createObjectStore(STORE));
    r.addEventListener('success', () => resolve(r.result));
    r.addEventListener('error', () => reject(r.error));
  });
}

async function tx(mode, fn) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const req = fn(t.objectStore(STORE));
      t.addEventListener('complete', () => resolve(req?.result));
      t.addEventListener('error', () => reject(t.error));
      t.addEventListener('abort', () => reject(t.error));
    });
  } finally {
    db.close();
  }
}

/** السجل المحفوظ: { deviceId, companyId, fingerprint, keys: CryptoKeyPair } أو null. */
export async function savedDevice() {
  try {
    return (await tx('readonly', (s) => s.get(KEY))) || null;
  } catch {
    return null;
  }
}

export async function forgetDevice() {
  try { await tx('readwrite', (s) => s.delete(KEY)); } catch { /* لا شيء محفوظ */ }
}

const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const b64url = (buf) => b64(buf).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** يسجّل هذا المتصفح جهازاً بالرمز الصادر من الإدارة. يعيد السجل المحفوظ. */
export async function enrollDevice(code) {
  const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const spki = await crypto.subtle.exportKey('spki', keys.publicKey);
  const r = await post('/api/v2/devices/enroll', { code: String(code).trim(), publicKey: b64(spki) });
  const rec = { deviceId: r.body.deviceId, companyId: r.body.companyId, fingerprint: r.body.fingerprint, keys };
  await tx('readwrite', (s) => s.put(rec, KEY));
  return rec;
}

/** يفتح جلسة الجهاز: تحدٍّ من الخادم يوقّعه المفتاح الخاص المحفوظ (P1363، 64 بايتاً). */
export async function signInDevice(rec) {
  const { companyId, deviceId } = rec;
  const { nonce } = (await post('/api/v2/devices/challenge', { companyId, deviceId })).body;
  const msg = new TextEncoder().encode(`qayd-device-v1|${companyId}|${deviceId}|${nonce}`);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, rec.keys.privateKey, msg);
  await post('/api/v2/devices/session', { companyId, deviceId, nonce, signature: b64url(sig) });
}

/** حالة الجهاز من الخادم ({deviceId, companyId, registerId, label, operator}) أو null بلا جلسة جهاز. */
export async function deviceMe() {
  // fetch مباشرة لا get(): بلا جلسة جهاز يرد الخادم SIGN_IN_REQUIRED، وget() يحوّلها إلى شاشة دخول المستخدم.
  try {
    const res = await fetch('/api/v2/devices/me', { credentials: 'same-origin', headers: { accept: 'application/json' } });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

/**
 * جهاز جاهز: جلسة قائمة، أو دخول جديد بالمفتاح المحفوظ. يعيد { me, rec } أو { rec, error } أو null إن لم يُسجَّل هذا المتصفح.
 * error.code: DEVICE_NOT_ACTIVE (موقوف أو ملغى أو ينتظر الاعتماد) أو AUTH_FAILED أو غيرهما.
 */
export async function readyDevice() {
  const rec = await savedDevice();
  if (!rec) return null; // متصفح غير مسجَّل: لا طلب أصلاً
  let me = await deviceMe();
  if (me) return { me, rec };
  try {
    await signInDevice(rec);
  } catch (error) {
    return { rec, error };
  }
  me = await deviceMe();
  return me ? { me, rec } : { rec, error: { code: 'AUTH_FAILED' } };
}

/** مسارات الجهاز: قراءات وأوامر بسياق الكاشير (لا جلسة مستخدم). */
export const POS = '/api/v2/pos';
export const posCommandPath = (type) => `${POS}/commands/${type}`;
