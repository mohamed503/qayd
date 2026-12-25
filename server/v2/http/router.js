
// مسارات v2 المعلنة. مسار بلا صف لا يعمل (R3-02 §10).
import crypto from 'node:crypto';
import { AuthService } from '../auth/service.js';
import { decodeToken, normalizeEmail } from '../auth/tokens.js';
import { COMPANY_READS, readSql } from '../authz/registry.js';
import { approvalHash, COMMANDS, commandBody, commandPath, posCart } from '../commands/registry.js';
import { runCommand } from '../commands/run.js';
import { ContextDeniedError, withCompanyContext, withOperatorContext } from '../db/context.js';
import { DeviceService } from '../devices/service.js';
import { classify, ERRORS } from '../errors.js';
import { bad, UUID } from './fields.js';
import { checkCsrf, clientIp, deviceCookie, HttpError, operatorCookie, posCookie, readCookies, readJson, sessionCookie } from './security.js';
import { handleStatic } from './static.js';
import { handleProductMedia, saveProductImage } from './media.js';
import { askAssistant } from '../ai/runner.js';
import { cancelDraftProposal, confirmDraftProposal } from '../ai/drafts.js';
import { decryptApiKey, encryptApiKey } from '../ai/crypto.js';
import { checkAiRateLimit } from '../ai/rate-limit.js';
import { testProviderConnection } from '../ai/providers.js';
function newOpId() {
  const b = crypto.randomBytes(16);
  const t = BigInt(Date.now());
  for (let i = 5; i >= 0; i--) b[i] = Number((t >> BigInt((5 - i) * 8)) & 0xffn);
  b[6] = (b[6] & 0x0f) | 0x70;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;
}


const F = {
  email: (v, f) => normalizeEmail(v) ?? bad(f),
  // الدخول لا يكشف سياسة: أي نص محدود
  anyPassword: (v, f) => (typeof v === 'string' && v.length >= 1 && v.length <= 512 ? v : bad(f)),
  token: (v, f) => decodeToken(v) ?? bad(f),
  name: (v, f) => {
    const s = typeof v === 'string' ? v.normalize('NFC').trim() : '';
    return [...s].length >= 1 && [...s].length <= 120 && !/[\p{Cc}\p{Cs}]/u.test(s) ? s : bad(f);
  },
  code: (v, f) => (v === undefined ? undefined : typeof v === 'string' && /^[0-9]{6}$/.test(v) ? v : bad(f)),
  recovery: (v, f) => (v === undefined ? undefined : typeof v === 'string' && /^[A-Za-z2-7 -]{16,24}$/.test(v) ? v : bad(f)),
  uuid: (v, f) => (typeof v === 'string' && UUID.test(v) ? v.toLowerCase() : bad(f)),
  short: (v, f) => (typeof v === 'string' && v.length >= 1 && v.length <= 200 ? v : bad(f)),
  // أي مفتاح يُقرأ ثم يُرفض باسمه (DEVICE_KEY_INVALID)؛ الحد للجسم فقط
  key: (v, f) => (typeof v === 'string' && v.length >= 1 && v.length <= 1000 ? v : bad(f)),
  nonce: (v, f) => (typeof v === 'string' && /^[A-Za-z0-9_-]{43}$/.test(v) ? Buffer.from(v, 'base64url') : bad(f)),
  signature: (v, f) => (typeof v === 'string' && /^[A-Za-z0-9_-]{86}$/.test(v) ? Buffer.from(v, 'base64url') : bad(f)),
  pin: (v, f) => (typeof v === 'string' && /^[0-9]{6}$/.test(v) ? v : bad(f)),
};

const label = (req) => String(req.headers['user-agent'] || '').replace(/[^\x20-\x7e]/g, '').slice(0, 80) || null;

// قراءة شركة واحدة: دالة تفحص وتحصر، ثم ترقيم وETag على المحتوى (سحب الصلاحية رفض، فلا 304 لمن فقدها).
const companyRead = (r) => async (s, x) => {
  const after = x.query.get('after');
  if (after !== null && !UUID.test(after)) bad('after');
  // معامل الاستعلام نص حر تطبّعه الدالة؛ الطويل لا يطابق شيئاً (لا خطأ قبل فحص السياق)
  const q = r.query ? x.query.get(r.query) : null;
  const fvals = (r.filters ?? []).map((f) => {
    const v = x.query.get(f.name);
    if (v === null || v === '') return null;
    if (f.match && !f.match.test(v)) bad(f.name); // R6-2B: صيغة الفلتر
    if (f.type === 'uuid') { if (!UUID.test(v)) bad(f.name); return v.toLowerCase(); }
    if (f.type === 'integer') { if (!/^\d{1,4}$/.test(v)) bad(f.name); return Number(v); }
    if (f.type === 'date') { if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v + 'T00:00:00Z')) || new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) !== v) bad(f.name); return v; }
    return v.length <= 64 ? v : null;
  });
  const values = [
    ...(r.param ? [x.params[r.param]] : []),
    ...(r.query ? [q && q.length <= 64 ? q : null] : []),
    ...fvals,
    ...(r.page > 1 ? [after] : []),
  ];
  const { rows, fields } = await withCompanyContext(s.pool, { token: x.session, companyId: x.params.id, readOnly: true }, (c) => c.query(readSql(r), values));
  if (!rows.length && (r.page === 1 || (r.notFoundOnEmpty && after === null))) throw new HttpError(404, 'NOT_FOUND');
  if (r.page === 1) return { body: fields.length === 1 ? { permissions: rows[0].item } : rows[0], etag: true };
  if (r.page === 0) return { body: { items: rows, next: null }, etag: true }; // R6-5: القائمة كلها
  const items = rows.slice(0, r.page);
  return { body: { items, next: rows.length > r.page ? items.at(-1).id : null }, etag: true };
};


// R6-5: قراءات جهاز البيع بسياق المشغّل (رمز الجهاز + الـPIN). نقطة البيع من الجهاز، فلا معامل register من الطلب.
const operatorOf = (x) => {
  if (!x.pos.operator_membership || !x.operatorToken) throw new HttpError(401, 'PIN_REQUIRED');
  return { pos: x.posToken, operator: x.operatorToken };
};
const posQuery = (x, name, check) => {
  const v = x.query.get(name);
  if (v === null || v === '') return null;
  return check(v, name);
};
const qUuid = (v, f) => (UUID.test(v) ? v.toLowerCase() : bad(f));
const qText = (v, f) => (v.length <= 64 ? v : bad(f));
const posRead = (sql, args = () => [], { one = false } = {}) => async (s, x) => {
  const rows = await withOperatorContext(s.pool, { ...operatorOf(x), readOnly: true }, async (c) => (await c.query(sql, args(x))).rows);
  if (one) {
    if (!rows.length) throw new HttpError(404, 'NOT_FOUND');
    return { body: rows[0] };
  }
  return { body: { items: rows, next: null } };
};
const POS_ROUTES = [
  ['GET', '/api/v2/pos/drawer', 'device', null, posRead('SELECT * FROM app.pos_drawer_status(NULL)', () => [], { one: true })],
  ['GET', '/api/v2/pos/settings', 'device', null, posRead('SELECT * FROM app.read_pos_settings()', () => [], { one: true })],
  ['GET', '/api/v2/pos/policies', 'device', null, posRead('SELECT * FROM app.read_my_pos_policies(NULL)', () => [], { one: true })],
  ['GET', '/api/v2/pos/floats', 'device', null, posRead('SELECT * FROM app.list_pos_incoming_floats(NULL)')],
  ['GET', '/api/v2/pos/shifts/{shift}', 'device', null, posRead('SELECT * FROM app.read_pos_shift($1)', (x) => [x.params.shift], { one: true })],
  ['GET', '/api/v2/pos/catalog', 'device', null, posRead('SELECT * FROM app.pos_catalog($1, NULL, 200)', (x) => [posQuery(x, 'q', qText)])],
  ['GET', '/api/v2/pos/lookup', 'device', null, posRead('SELECT * FROM app.pos_lookup_code($1, $2, NULL)',
    (x) => [posQuery(x, 'code', qText) ?? bad('code'), posQuery(x, 'customer', qUuid)], { one: true })],
  ['GET', '/api/v2/pos/price', 'device', null, posRead('SELECT * FROM app.pos_price_check($1, $2, NULL)',
    (x) => [posQuery(x, 'variant', qUuid) ?? bad('variant'), posQuery(x, 'customer', qUuid)], { one: true })],
  ['GET', '/api/v2/pos/customers', 'device', null, posRead('SELECT * FROM app.pos_find_customers($1, NULL)', (x) => [posQuery(x, 'q', qText)])],
  ['GET', '/api/v2/pos/receipts/{invoice}', 'device', null, posRead('SELECT receipt FROM app.pos_receipt($1, NULL)', (x) => [x.params.invoice], { one: true })],
  // R6-7: الفاتورة للمرتجع (برقمها أو بمسح باركود الإيصال)، وإيصال المرتجع، ورصيد الزبون الدائن
  ['GET', '/api/v2/pos/return-invoice', 'device', null, posRead('SELECT * FROM app.pos_return_invoice($1, NULL)', (x) => [posQuery(x, 'q', qText) ?? bad('q')], { one: true })],
  ['GET', '/api/v2/pos/return-receipts/{return}', 'device', null, posRead('SELECT receipt FROM app.pos_return_receipt($1, NULL)', (x) => [x.params.return], { one: true })],
  ['GET', '/api/v2/pos/customers/{party}/credit', 'device', null, posRead('SELECT * FROM app.pos_customer_credit($1, NULL)', (x) => [x.params.party], { one: true })],
  // R6-8: «سند عربون» يجد الطلب برقمه المطبوع
  ['GET', '/api/v2/pos/order', 'device', null, posRead('SELECT * FROM app.pos_find_order($1, NULL)', (x) => [posQuery(x, 'q', qText) ?? bad('q')], { one: true })],
  // التسعير كله من الخادم: السلة تُسعَّر هنا وبصمتها هي ما يُطلب عليه الإذن.
  ['POST', '/api/v2/pos/quote', 'device', { cart: posCart }, posRead('SELECT * FROM app.pos_quote_cart($1, NULL)', (x) => [JSON.stringify(x.body.cart)], { one: true })],
  // موافقة المشرف بالـPIN على جهاز الكاشير نفسه: يُعاد الرمز للجهاز ليرفقه بالأمر المحمي.
  ['POST', '/api/v2/pos/approvals/pin', 'device', { request: F.uuid, membershipId: F.uuid, pin: F.pin }, async (s, x) => {
    const op = operatorOf(x);
    return { body: await s.devices.pinApprove({ ...op, ...x.body, hash: approvalHash }) };
  }],
];

const signedIn = (r, body = {}) => ({ body: { ok: true, ...body }, session: r.session, device: r.device });

// auth: none | session (كاملة) | any (كاملة أو معلّقة)
export const ROUTES = [
  ['POST', '/api/v2/auth/register', 'none', { email: F.email }, async (s, x) => { await s.register({ email: x.body.email, ip: x.ip }); return { status: 202 }; }],
  ['POST', '/api/v2/auth/verify-email', 'none', { token: F.token, displayName: F.name, password: F.anyPassword },
    async (s, x) => signedIn(await s.verifyEmail({ token: x.body.token, name: x.body.displayName, password: x.body.password, label: x.label }))],
  ['POST', '/api/v2/auth/login', 'none', { email: F.email, password: F.anyPassword }, async (s, x) => {
    const r = await s.login({ ...x.body, ip: x.ip, device: x.device, label: x.label });
    return signedIn(r, { mfaRequired: r.mfaRequired });
  }],
  ['POST', '/api/v2/auth/login/mfa', 'any', { code: F.code, recoveryCode: F.recovery }, async (s, x) => {
    if (!x.me.pending || (x.body.code === undefined) === (x.body.recoveryCode === undefined)) throw new HttpError(422, 'FIELD_INVALID');
    return signedIn(await s.loginMfa({ session: x.session, ...x.body }));
  }],
  ['POST', '/api/v2/auth/logout', 'any', {}, async (s, x) => { await s.logout(x.session, false); return { clear: true }; }],
  ['POST', '/api/v2/auth/logout-all', 'session', {}, async (s, x) => { await s.logout(x.session, true); return { clear: true }; }],
  ['POST', '/api/v2/auth/reauth', 'session', { password: F.anyPassword, code: F.code }, async (s, x) => signedIn(await s.reauth({ session: x.session, me: x.me, ...x.body }))],
  ['POST', '/api/v2/auth/password/forgot', 'none', { email: F.email }, async (s, x) => { await s.forgot({ email: x.body.email, ip: x.ip }); return { status: 202 }; }],
  ['POST', '/api/v2/auth/password/reset', 'none', { token: F.token, password: F.anyPassword }, async (s, x) => { await s.reset(x.body); return { clear: true }; }],
  ['POST', '/api/v2/auth/password/change', 'session', { password: F.anyPassword }, async (s, x) => signedIn(await s.changePassword({ session: x.session, me: x.me, ...x.body }))],
  ['GET', '/api/v2/auth/sessions', 'session', null, async (s, x) => ({ body: { items: await s.sessions(x.session) } })],
  ['POST', '/api/v2/auth/sessions/{id}/revoke', 'session', {}, async (s, x) => { await s.revokeSession(x.session, x.params.id); return {}; }],
  ['POST', '/api/v2/auth/mfa/enroll', 'session', {}, async (s, x) => ({ body: await s.mfaEnroll({ session: x.session, me: x.me }) })],
  ['POST', '/api/v2/auth/mfa/confirm', 'session', { code: F.code }, async (s, x) => {
    const r = await s.mfaConfirm({ session: x.session, me: x.me, ...x.body });
    return signedIn(r, { recoveryCodes: r.codes });
  }],
  ['POST', '/api/v2/auth/mfa/codes', 'session', {}, async (s, x) => ({ body: { recoveryCodes: (await s.mfaCodes({ session: x.session, me: x.me })).codes } })],
  ['POST', '/api/v2/auth/mfa/disable', 'session', {}, async (s, x) => { await s.mfaDisable({ session: x.session, me: x.me }); return {}; }],
  ['POST', '/api/v2/auth/mfa/reset-request', 'any', {}, async (s, x) => { await s.mfaResetRequest({ session: x.session }); return { status: 202 }; }],
  ['POST', '/api/v2/auth/mfa/reset-confirm', 'none', { token: F.token }, async (s, x) => { await s.mfaResetConfirm(x.body); return {}; }],
  ['POST', '/api/v2/auth/mfa/reset-cancel', 'none', { token: F.token }, async (s, x) => { await s.mfaResetCancel(x.body); return {}; }],
  ['GET', '/api/v2/auth/me', 'any', null, async (s, x) => ({ body: {
    id: x.me.user_id, displayName: x.me.display_name, email: x.me.email, mfa: x.me.mfa, pending: x.me.pending,
    companies: x.me.pending ? [] : await s.companies(x.session, UUID.test(x.query.get('after') || '') ? x.query.get('after') : null) } })],
  ['POST', '/api/v2/auth/invitations/accept', 'session', { token: F.token }, async (s, x) => ({ body: { companyId: await s.acceptInvitation(x.session, x.body.token) } })],
  ['POST', '/api/v2/auth/invitations/register', 'none', { token: F.token, displayName: F.name, password: F.anyPassword },
    async (s, x) => signedIn(await s.registerInvited({ token: x.body.token, name: x.body.displayName, password: x.body.password, label: x.label }))],
  // المساعد الذكي (AI-1 + AI-3): قراءة وشرح وتحضير مسودات + صوت + قراءة صور الفواتير
  ['POST', '/api/v2/companies/{id}/items/{product}/image', 'session', {
    image: (v) => (v === null ? null : v),
  }, async (s, x) => ({
    body: await saveProductImage({
      pool: s.pool,
      mediaDir: x.config.mediaDir,
      token: x.session,
      companyId: x.params.id,
      productId: x.params.product,
      image: x.body.image,
    }),
  })],
  ['POST', '/api/v2/companies/{id}/ai/ask', 'session', {
    question: (v) => (v === undefined || v === null ? '' : String(v).trim().slice(0, 1200)),
    input_mode: (v) => (v === 'voice' || v === 'image' ? v : 'text'),
    image: (v, f) => {
      if (v === undefined || v === null) return undefined;
      if (typeof v !== 'object' || Array.isArray(v)) return bad(f);
      return {
        mimeType: String(v.mimeType || '').trim().slice(0, 40),
        data: typeof v.data === 'string' ? v.data : '',
      };
    },
  }, async (s, x) => {
    const rl = checkAiRateLimit(`ask:${x.params.id}`, 20, 60_000);
    if (!rl.ok) return { status: 429, retryAfter: rl.retryAfter, body: { ok: false, error: 'AI_RATE_LIMITED', message: 'تم تجاوز الحد المؤقت لطلبات المساعد. حاول بعد قليل.' } };
    const result = await askAssistant({
      pool: s.pool,
      config: x.config,
      token: x.session,
      companyId: x.params.id,
      question: x.body.question,
      inputMode: x.body.input_mode,
      image: x.body.image || null,
      signal: x.signal,
    });
    if (result?.httpStatus) {
      const { httpStatus, ...body } = result;
      return { status: httpStatus, body };
    }
    return { body: result };
  }],
  // المساعد الذكي (AI-2): تأكيد أو إلغاء مقترح مسودة بعد المعاينة البشرية فقط (يمر عبر app.run_command)
  ['POST', '/api/v2/companies/{id}/ai/drafts/{proposal}/confirm', 'session', {
    operationId: (v) => (v === undefined || v === null || v === '' ? undefined : String(v).trim()),
  }, async (s, x) => {
    if (!UUID.test(x.params.proposal || '')) {
      return { status: 422, body: { ok: false, error: 'INVALID_PROPOSAL_ID', message: 'معرّف المقترح غير صالح.' } };
    }
    return confirmDraftProposal({
      pool: s.pool,
      log: x.log,
      token: x.session,
      companyId: x.params.id,
      proposalId: x.params.proposal.toLowerCase(),
      operationId: x.body.operationId,
      requestId: x.requestId,
    });
  }],
  ['POST', '/api/v2/companies/{id}/ai/drafts/{proposal}/cancel', 'session', {}, async (s, x) => {
    if (!UUID.test(x.params.proposal || '')) {
      return { status: 422, body: { ok: false, error: 'INVALID_PROPOSAL_ID', message: 'معرّف المقترح غير صالح.' } };
    }
    return cancelDraftProposal({
      pool: s.pool,
      token: x.session,
      companyId: x.params.id,
      proposalId: x.params.proposal.toLowerCase(),
    });
  }],
  ['POST', '/api/v2/companies/{id}/ai/settings', 'session', {
    provider: F.short,
    plan_tier: (v) => (v === 'paid' ? 'paid' : 'free'),
    model: F.short,
    base_url: (v) => (v === undefined || v === null || v === '' ? undefined : String(v).trim().slice(0, 300)),
    api_key: (v) => (v === undefined || v === null || v === '' ? undefined : String(v).trim().slice(0, 500)),
    clear_key: (v) => v === true,
    daily_token_limit: (v) => (Number.isInteger(Number(v)) ? Number(v) : 50000),
    enabled: (v) => v === true,
    routing_mode: (v) => (v === 'fallback' || v === 'smart' ? v : 'single'),
    voice_enabled: (v) => (v === undefined ? true : v === true),
    fallback_provider: (v) => (v === undefined || v === null || v === '' ? undefined : String(v).trim().slice(0, 40)),
    fallback_plan_tier: (v) => (v === 'free' ? 'free' : 'paid'),
    fallback_model: (v) => (v === undefined || v === null || v === '' ? undefined : String(v).trim().slice(0, 120)),
    fallback_base_url: (v) => (v === undefined || v === null || v === '' ? undefined : String(v).trim().slice(0, 300)),
    fallback_api_key: (v) => (v === undefined || v === null || v === '' ? undefined : String(v).trim().slice(0, 500)),
    clear_fallback_key: (v) => v === true,
    operationId: (v) => (typeof v === 'string' && UUID.test(v) ? v : undefined),
  }, async (s, x) => {
    const b = x.body;
    const aiKeyring = x.config.aiKeys || x.config.mfaKeys;
    const api_key_enc = b.api_key ? encryptApiKey(aiKeyring, b.api_key) : undefined;
    const fallback_api_key_enc = b.fallback_api_key ? encryptApiKey(aiKeyring, b.fallback_api_key) : undefined;
    const payload = {
      provider: b.provider,
      plan_tier: b.plan_tier,
      model: b.model,
      ...(b.base_url ? { base_url: b.base_url } : {}),
      ...(api_key_enc ? { api_key_enc } : {}),
      ...(b.clear_key ? { clear_key: true } : {}),
      daily_token_limit: b.daily_token_limit,
      enabled: b.enabled,
      routing_mode: b.routing_mode,
      voice_enabled: b.voice_enabled,
      ...(b.fallback_provider ? { fallback_provider: b.fallback_provider } : {}),
      fallback_plan_tier: b.fallback_plan_tier,
      ...(b.fallback_model ? { fallback_model: b.fallback_model } : {}),
      ...(b.fallback_base_url ? { fallback_base_url: b.fallback_base_url } : {}),
      ...(fallback_api_key_enc ? { fallback_api_key_enc } : {}),
      ...(b.clear_fallback_key ? { clear_fallback_key: true } : {}),
    };
    const op = b.operationId || newOpId();
    const result = await runCommand({ pool: s.pool, log: x.log }, { type: 'ai.save_settings', command: COMMANDS['ai.save_settings'], token: x.session, companyId: x.params.id, body: { operationId: op, version: 1, payload }, requestId: x.requestId });
    return { body: result };
  }],
  ['POST', '/api/v2/companies/{id}/ai/test-connection', 'session', {
    provider: F.short,
    model: F.short,
    base_url: (v) => (v === undefined || v === null || v === '' ? undefined : String(v).trim().slice(0, 300)),
    api_key: (v) => (v === undefined || v === null || v === '' ? undefined : String(v).trim().slice(0, 500)),
    target: (v) => (v === 'fallback' ? 'fallback' : 'primary'),
  }, async (s, x) => {
    const b = x.body;
    const rl = checkAiRateLimit(`test:${x.params.id}`, 10, 60_000);
    if (!rl.ok) return { status: 429, retryAfter: rl.retryAfter, body: { ok: false, error: 'AI_RATE_LIMITED', message: 'تم تجاوز الحد المؤقت لاختبار الاتصال. حاول بعد قليل.' } };
    // معاملة واحدة ذرية تفرض ai.settings.manage وتجلب الإعدادات المشفرة (إغلاق TOCTOU)
    const { rows } = await withCompanyContext(s.pool, { token: x.session, companyId: x.params.id, readOnly: true }, (c) =>
      c.query('SELECT * FROM app.ai_test_config()'));

    let apiKey = b.api_key || '';
    if (!apiKey) {
      const saved = rows[0];
      const savedEnc = b.target === 'fallback' ? saved?.fallback_api_key_enc : saved?.api_key_enc;
      const savedProvider = b.target === 'fallback' ? saved?.fallback_provider : saved?.provider;
      const savedBaseUrl = b.target === 'fallback' ? saved?.fallback_base_url : saved?.base_url;
      // لا يُعاد استخدام المفتاح المحفوظ أبداً ضد مزوّد أو رابط مختلف
      if (savedEnc) {
        if (b.provider !== savedProvider || String(b.base_url || '') !== String(savedBaseUrl || '')) {
          return { status: 422, body: { ok: false, error: 'KEY_TARGET_MISMATCH', message: 'لأمان مفتاحك، أدخل المفتاح يدوياً عند تغيير المزوّد أو رابط الخادم.' } };
        }
        apiKey = decryptApiKey(x.config.aiKeys || x.config.mfaKeys, savedEnc);
      }
    }
    try {
      const r = await testProviderConnection({ provider: b.provider, model: b.model, baseUrl: b.base_url, apiKey, signal: x.signal });
      return { body: r };
    } catch (e) {
      const code = e?.code || 'AI_PROVIDER_ERROR';
      const msgs = {
        AI_AUTH_FAILED: 'تعذّر التحقق من المفتاح — تأكد أنه صحيح ومفعّل عند المزوّد.',
        AI_RATE_LIMIT: 'تم بلوغ حد الطلبات المؤقت عند المزوّد. حاول بعد قليل.',
        AI_TIMEOUT: 'انتهت مهلة الاتصال بالمزوّد. حاول مجدداً.',
        AI_BASE_URL_BLOCKED: 'رابط الخادم غير مسموح به لأسباب أمنية.',
        AI_BASE_URL_INVALID: 'رابط الخادم غير صحيح.',
        AI_BASE_URL_REQUIRED: 'أدخل رابط الخادم المتوافق أولاً.',
      };
      return { status: 422, body: { ok: false, error: code, message: msgs[code] || 'تعذّر الاتصال بالمزوّد.' } };
    }
  }],
  ...Object.entries(COMPANY_READS).map(([path, r]) => ['GET', path, 'session', null, companyRead(r)]),
  // مسار لكل أمر معلن: نوع بلا صف لا مسار له
  // جهاز البيع: auth = device (رمز الجهاز وحده؛ لا جلسة مستخدم).
  ['POST', '/api/v2/devices/enroll', 'none', { code: F.short, publicKey: F.key }, async (s, x) => ({ status: 201, body: await s.devices.enroll({ ...x.body, ip: x.ip }) })],
  ['POST', '/api/v2/devices/challenge', 'none', { companyId: F.uuid, deviceId: F.uuid }, async (s, x) => ({ body: await s.devices.challenge(x.body) })],
  ['POST', '/api/v2/devices/session', 'none', { companyId: F.uuid, deviceId: F.uuid, nonce: F.nonce, signature: F.signature },
    async (s, x) => ({ pos: (await s.devices.openSession(x.body)).token, clearOperator: true })],
  ['GET', '/api/v2/devices/me', 'device', null, async (s, x) => ({ body: { deviceId: x.pos.device_id, companyId: x.pos.company_id, registerId: x.pos.register_id, label: x.pos.label,
    operator: x.pos.operator_membership ? { membershipId: x.pos.operator_membership, displayName: x.pos.operator_name } : null } })],
  ['GET', '/api/v2/devices/operators', 'device', null, async (s, x) => ({ body: { items: await s.devices.operators(x.posToken) } })],
  ['POST', '/api/v2/devices/pin', 'device', { membershipId: F.uuid, pin: F.pin },
    async (s, x) => ({ operator: (await s.devices.pinLogin({ token: x.posToken, ...x.body })).operator })],
  ['POST', '/api/v2/devices/pin/logout', 'device', {}, async (s, x) => { await s.devices.pinLogout(x.posToken, x.operatorToken); return { clearOperator: true }; }],
  ['POST', '/api/v2/devices/logout', 'device', {}, async (s, x) => { await s.devices.logout(x.posToken); return { clearPos: true, clearOperator: true }; }],
  ...POS_ROUTES,
  // R6-5: كل أمر شركة له باب من جهاز البيع أيضاً؛ القاعدة ترفض غير المعلَّم operator_ok بـOPERATOR_SCOPE (لا قائمة هنا تُنسى).
  ...Object.entries(COMMANDS).filter(([, c]) => c.scope === 'company').map(([type, c]) => ['POST', `/api/v2/pos/commands/${type}`, 'device', commandBody(c), async (s, x) => {
    const operator = operatorOf(x);
    const ctx = { config: s.config, hasher: s.hasher, companyId: x.pos.company_id, operationId: x.body.operationId };
    const body = c.prepare ? { ...x.body, payload: await c.prepare(x.body.payload, ctx) } : x.body;
    const out = await runCommand({ pool: s.pool, log: x.log }, { type, command: c, operator, companyId: x.pos.company_id, body, requestId: x.requestId });
    return { body: c.reveal ? { ...out, ...c.reveal(ctx) } : out };
  }]),
  ...Object.entries(COMMANDS).map(([type, c]) => ['POST', commandPath(type, c), 'session', commandBody(c), async (s, x) => {
    const ctx = { config: s.config, hasher: s.hasher, companyId: x.params.id, operationId: x.body.operationId };
    const body = c.prepare ? { ...x.body, payload: await c.prepare(x.body.payload, ctx) } : x.body;
    const out = await runCommand({ pool: s.pool, log: x.log }, { type, command: c, token: x.session, companyId: x.params.id, body, requestId: x.requestId });
    return { body: c.reveal ? { ...out, ...c.reveal(ctx) } : out };
  }]),
].map(([method, path, auth, schema, run]) => ({
  // R6-5: قراءات الجهاز تُصنَّف كالأوامر (سبب الرفض المسمّى مثل CODE_UNKNOWN يصل للشاشة).
  method, path, auth, schema, run, command: path.includes('/commands/') || path.startsWith('/api/v2/pos/'),
  // جسم أكبر من الحد العام لأمر بعينه (الاستيراد)، ولا يُقرأ إلا بعد التحقق من الجلسة.
  maxBody: path.endsWith('/ai/ask') ? 6 * 1024 * 1024 : (path.endsWith('/image') ? 1024 * 1024 : (path.includes('/commands/') ? COMMANDS[path.slice(path.lastIndexOf('/') + 1)]?.maxBody : undefined)),
  pattern: new RegExp(`^${path.replaceAll('.', '\\.').replace(/\{(\w+)\}/g, '(?<$1>[0-9A-Za-z-]{1,64})')}$`),
}));

function parse(schema, body) {
  if (typeof schema === 'function') return schema(body, 'body');
  for (const k of Object.keys(body)) if (!Object.hasOwn(schema, k)) bad(String(k).slice(0, 40));
  return Object.fromEntries(Object.entries(schema).map(([k, f]) => [k, f(body[k], k)]));
}

export function createHandler({ pool, config, log = () => {} }) {
  const service = new AuthService({ pool, config, onError: (err) => log({ level: 'error', event: 'background_failed', code: String(err.code || err.name) }) });
  service.devices = new DeviceService({ pool, config, hasher: service.hasher });

  async function handle(req, url, started) {
    const route = ROUTES.find((r) => r.method === req.method && r.pattern.test(url.pathname));
    if (!route) throw new HttpError(404, 'NOT_FOUND');
    if (req.method !== 'GET') checkCsrf(req, config.origin);
    const x = { ...readCookies(req), ip: clientIp(req, config.trustedProxies), label: label(req), query: url.searchParams, params: route.pattern.exec(url.pathname).groups || {} };
    started.route = route.path;
    started.command = route.command;
    x.log = log;
    x.config = config;
    x.requestId = started.id;
    x.signal = started.signal;
    if (route.schema && !route.maxBody) x.body = parse(route.schema, await readJson(req));
    if (route.auth === 'device') {
      x.posToken = x.pos;
      x.operatorToken = x.operator;
      x.pos = x.pos ? await service.devices.me(x.pos, x.operator) : null;
      if (!x.pos) throw new HttpError(401, 'SIGN_IN_REQUIRED');
    } else if (route.auth !== 'none') {
      x.me = await service.me(x.session);
      if (!x.me || (route.auth === 'session' && x.me.pending)) throw new HttpError(401, 'SIGN_IN_REQUIRED');
      await service.touch(x.session);
    }
    if (route.schema && route.maxBody) x.body = parse(route.schema, await readJson(req, route.maxBody));
    if (x.params.id !== undefined && !UUID.test(x.params.id)) throw route.path.includes('/companies/') ? new ContextDeniedError() : new HttpError(404, 'NOT_FOUND');
    for (const [k, v] of Object.entries(x.params)) if (k !== 'id' && !UUID.test(v)) throw new HttpError(404, 'NOT_FOUND');
    return route.run(service, x);
  }

  async function listener(req, res) {
    const url = new URL(req.url, 'http://x');
    // الواجهة الجديدة: GET/HEAD خارج /api/ يخرج هنا قبل أي بحث في ROUTES، ولا يلمس رؤوس /api ولا منطقها.
    if ((req.method === 'GET' || req.method === 'HEAD') && !url.pathname.startsWith('/api/')) {
      handleStatic(req, res, url.pathname, crypto.randomUUID(), { https: config.origin.startsWith('https://') });
      return;
    }
    if ((req.method === 'GET' || req.method === 'HEAD') && url.pathname.startsWith('/api/v2/media/products/')) {
      await handleProductMedia(req, res, url.pathname, crypto.randomUUID(), { pool, service, config });
      return;
    }
    const started = { id: crypto.randomUUID(), at: process.hrtime.bigint(), route: null };
    const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY', ...(config.origin.startsWith('https://') ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'", 'Referrer-Policy': 'no-referrer', 'X-Request-Id': started.id };
    let status = 200;
    let body = { ok: true };
    let serialized = null;
    let code = null;
    try {
      const reqAbort = new AbortController();
      const onClose = () => { if (!res.writableEnded) reqAbort.abort(); };
      res.on('close', onClose);
      let out;
      try {
        started.signal = reqAbort.signal;
        out = await handle(req, url, started);
      } finally {
        res.off('close', onClose);
      }
      status = out.status ?? 200;
      if (out.retryAfter) headers['Retry-After'] = String(out.retryAfter);
      body = out.body ?? body;
      const cookies = [];
      if (out.session) cookies.push(sessionCookie(out.session));
      if (out.device) cookies.push(deviceCookie(out.device));
      if (out.clear) cookies.push(sessionCookie(null));
      if (out.pos) cookies.push(posCookie(out.pos));
      if (out.clearPos) cookies.push(posCookie(null));
      if (out.operator) cookies.push(operatorCookie(out.operator));
      else if (out.clearOperator) cookies.push(operatorCookie(null));
      if (cookies.length) headers['Set-Cookie'] = cookies;
      if (out.etag) {
        serialized = JSON.stringify(body);
        headers.ETag = `"${crypto.createHash('sha256').update(serialized).digest('base64url')}"`;
        headers['Cache-Control'] = 'private, no-cache';
        if (req.headers['if-none-match'] === headers.ETag) status = 304;
      }
    } catch (err) {
      serialized = null;
      const c = classify(err, { command: started.command === true });
      code = c.code;
      status = ERRORS[code].status;
      if (err.retryAfter) headers['Retry-After'] = String(err.retryAfter);
      else if (ERRORS[code].retry === 'auto' && status !== 500) headers['Retry-After'] = '2';
      if (status === 413) headers.Connection = 'close';
      body = { error: code, message: ERRORS[code].ar, requestId: started.id, ...(c.field ? { field: c.field } : {}), ...(c.details ? { details: c.details } : {}) };
      // رمز الخطأ واسمه فقط: الرسالة والمكدس قد يحملان قيماً
      if (status === 500) log({ level: 'error', event: 'internal', request_id: started.id, code: String(err.code || err.name) });
    }
    const text = status === 304 ? '' : (serialized ?? JSON.stringify(body));
    if (status !== 304) headers['Content-Length'] = Buffer.byteLength(text);
    res.writeHead(status, headers);
    res.end(text);
    log({ level: 'info', event: 'request', request_id: started.id, method: req.method, route: started.route, status, code,
      latency_ms: Number((process.hrtime.bigint() - started.at) / 1000n) / 1000 });
  }
  return { listener, service };
}
