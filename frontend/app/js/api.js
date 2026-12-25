// عميل API واحد (R6-0 T3). طلبات عادية + أوامر بمعرّف عملية واحد لكل نية + قراءات مرقّمة بـETag.
// operationId يجب أن يكون UUIDv7 الشكل (app_private.check_operation_time في القاعدة)؛
// crypto.randomUUID() المتصفحي ينتج v4 فيُرفض دوماً بـVALIDATION/operationId (قرار مسجَّل في R6-00-PLAN سجل القرارات).

/** UUIDv7 بوقت الآن: نيبل الإصدار '7' ونيبل التنوع 8-b، كما في scripts/v2-stack.mjs وtests/pg-v2/ops-kit.mjs. */
export function newOperationId(at = Date.now()) {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let t = BigInt(Math.trunc(at));
  for (let i = 5; i >= 0; i -= 1) {
    bytes[i] = Number(t & 0xffn);
    t >>= 8n;
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function hashPayload(payload) {
  const data = new TextEncoder().encode(JSON.stringify(payload));
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** خطأ من الخادم: code وmessage (عربي جاهز للعرض) وfield (إن وُجد) وstatus. */
export class ApiError extends Error {
  constructor(body, status, retryAfter) {
    super((body && body.message) || 'حدث خطأ غير متوقع.');
    this.code = (body && body.error) || 'INTERNAL';
    this.field = body && body.field;
    this.details = body && body.details;
    this.requestId = body && body.requestId;
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

let signInHandler = null;
/** يُستدعى بدل التوجيه المباشر: الصفحة تقرر كيف تعرض شاشة الدخول وتعود بعدها. */
export function setSignInHandler(fn) {
  signInHandler = fn;
}

const MAX_ETAG_CACHE = 150;
const etagCache = new Map();

/** يفرّغ كاش ETag عند تسجيل الخروج أو تبديل الشركة أو انتهاء الجلسة لمنع بقاء بيانات سابقة في الذاكرة. */
export function clearEtagCache() {
  etagCache.clear();
}

function setEtagEntry(url, entry) {
  if (etagCache.has(url)) etagCache.delete(url);
  else if (etagCache.size >= MAX_ETAG_CACHE) {
    etagCache.delete(etagCache.keys().next().value);
  }
  etagCache.set(url, entry);
}

async function rawRequest(method, path, body, signal) {
  const headers = {};
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    headers['x-qayd-request'] = '1';
  }
  let res;
  try {
    res = await fetch(path, { method, credentials: 'same-origin', headers, body: body !== undefined ? JSON.stringify(body) : undefined, signal });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw Object.assign(new Error('تعذّر الاتصال بالخادم. تحقق من الشبكة.'), { code: 'NETWORK', cause: err });
  }
  return res;
}

function retryAfterOf(res) {
  const v = Number(res.headers.get('retry-after'));
  return Number.isFinite(v) && v > 0 ? v : 2;
}

async function parseBody(res) {
  if (res.status === 304) return null;
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function throwOnError(res, parsed, path) {
  if (res.ok || res.status === 304) return;
  const err = new ApiError(parsed, res.status, retryAfterOf(res));
  if (err.code === 'SIGN_IN_REQUIRED') {
    clearEtagCache();
    if (signInHandler) signInHandler(path);
  }
  throw err;
}

/** GET بسيط، بلا كاش ETag (استعمل list للقراءات المرقّمة أو المفردة ذات ETag). signal اختياري للإلغاء (بحث مؤجَّل). */
export async function get(path, { signal } = {}) {
  const res = await rawRequest('GET', path, undefined, signal);
  const body = await parseBody(res);
  throwOnError(res, body, path);
  return { status: res.status, body };
}

/** POST بسيط لمسار غير أمر (تسجيل، دخول، دعوات...). بلا operationId. */
export async function post(path, body = {}) {
  if (path === '/api/v2/auth/logout' || path === '/api/v2/auth/logout-all') clearEtagCache();
  const res = await rawRequest('POST', path, body);
  const parsed = await parseBody(res);
  throwOnError(res, parsed, path);
  return { status: res.status, body: parsed };
}

/**
 * قراءة مرقّمة أو مفردة بـETag: 304 يعيد النسخة المخزَّنة لنفس path. after اختياري لصفحة لاحقة.
 */
export async function list(path, { after, signal } = {}) {
  const url = after ? `${path}${path.includes('?') ? '&' : '?'}after=${encodeURIComponent(after)}` : path;
  const cached = etagCache.get(url);
  const headers = cached ? { 'if-none-match': cached.etag } : {};
  let res;
  try {
    res = await fetch(url, { method: 'GET', credentials: 'same-origin', headers, signal });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw Object.assign(new Error('تعذّر الاتصال بالخادم. تحقق من الشبكة.'), { code: 'NETWORK', cause: err });
  }
  if (res.status === 304 && cached) {
    setEtagEntry(url, cached);
    return cached.body;
  }
  const body = await parseBody(res);
  throwOnError(res, body, url);
  const etag = res.headers.get('etag');
  if (etag) setEtagEntry(url, { etag, body });
  return body;
}

const RETRYABLE = new Set(['BUSY', 'LOCK_TIMEOUT', 'TOO_MANY']);
const MAX_ATTEMPTS = 3;
// intent -> { operationId, hash }. عمر الذاكرة: تبويب واحد؛ يُنسى عند النجاح أو تغيّر الحمولة.
const pending = new Map();
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * ينفّذ أمراً على path (مثال: /api/v2/companies/{id}/commands/journal.post أو
 * /api/v2/account/commands/org.create_company). معرّف عملية واحد ثابت لكل intent
 * حتى النجاح أو تغيّر الحمولة (فلا OPERATION_ID_REUSED عند إعادة الإرسال بنفس البيانات).
 * النتيجة: { ok:true, result } أو، عند انقطاع الشبكة أو OUTCOME_UNKNOWN، { ok:false, unknown:true, retry() }
 * — لا إعادة آلية لهذه الحالة، بل زر «تحقّق» يستدعي retry() بالمعرّف نفسه.
 */
export async function command(path, payload, { intent, expectedVersion, occurredAt } = {}) {
  const key = intent || path;
  const hash = await hashPayload(payload);
  let entry = pending.get(key);
  if (!entry || entry.hash !== hash) {
    entry = { operationId: newOperationId(), hash };
    pending.set(key, entry);
  }
  const body = { operationId: entry.operationId, version: 1, payload, ...(expectedVersion ? { expectedVersion } : {}), ...(occurredAt ? { occurredAt } : {}) };

  const attempt = async (n) => {
    let res;
    try {
      res = await rawRequest('POST', path, body);
    } catch {
      return { ok: false, unknown: true, operationId: entry.operationId, retry: () => attempt(1) };
    }
    const parsed = await parseBody(res);
    if (res.ok) {
      pending.delete(key);
      return { ok: true, result: parsed };
    }
    const err = new ApiError(parsed, res.status, retryAfterOf(res));
    if (err.code === 'OUTCOME_UNKNOWN') {
      return { ok: false, unknown: true, operationId: entry.operationId, retry: () => attempt(1) };
    }
    if (RETRYABLE.has(err.code) && n < MAX_ATTEMPTS) {
      await sleep(err.retryAfter * 1000);
      return attempt(n + 1);
    }
    if (err.code === 'SIGN_IN_REQUIRED') {
    clearEtagCache();
    if (signInHandler) signInHandler(path);
  }
    return { ok: false, unknown: false, error: err };
  };
  return attempt(1);
}

/** يفرغ عملية معلّقة (مثلاً بعد إلغاء المستخدم النموذج) بلا انتظار نجاح أو فشل. */
export function forgetIntent(intent) {
  pending.delete(intent);
}
