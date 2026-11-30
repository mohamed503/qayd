/**
 * خادم API الكامل والمترابط لمنصة «مشروعي من بيتي v4»
 * - تخزين دائم فعلي عبر StorageAdapter (Supabase/PostgreSQL الكامل عند ضبط .env، أو حفظ ذري على القرص محلياً)
 * - مصادقة فعلية: SupabaseAuthAdapter (GoTrue REST + RBAC) في وضع Supabase، وAuthService الدائم على القرص في الوضع المحلي
 * - استعادة كلمة المرور عبر خدمة بريد SMTP حقيقية (server/mailer.js) مع رموز SHA-256 محدودة الصلاحية ومنع إعادة الاستخدام وعدم كشف البريد
 * - صلاحيات المالك (owner) والموظف (staff) ومدير المنصة (admin) وعزل كامل بين المشاريع
 * - قفل تزامن حقيقي لكل طلبية (Per-Order Concurrency Lock) + Cache-Control + سقف لذاكرة المستأجرين (Speed Engineer Tier S)
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { URL, fileURLToPath } from 'node:url';

import { AuthService, ROLES } from '../src/core/auth.js';
import { assertPermission, validatePermissionsJson, PLATFORM_ADMIN_ROLES } from '../src/core/rbac.js';
import { SupabaseAuthAdapter } from '../src/core/supabase-auth.js';
import { SubscriptionService } from '../src/core/subscriptions.js';
import { createPersistenceAdapter } from './storage.js';
import { createMailer } from './mailer.js';
import { AIProviderAdapter, getTenantAIQuotaStatus } from './ai-provider.js';
import { PaymentGatewayAdapter } from './payment-gateway.js';
import { createEmptyProjectState, exportFullBackup, importFullBackup } from '../src/core/migration.js';
import { upsertProduct, deleteProduct, recordStockMovement, recordPurchase, performStockAudit, getInventoryAnalytics, buildOperationsIntelligence, recordActualWaste, upsertCategory, deleteCategory, listCategoriesTree, generateVariantCombinations, adjustVariantStock, restoreVariantLineItem, computeVariantReservations, reserveVariantStock, releaseVariantReservation, setVariantStatus, getItemMovementCard, getStagnantItems } from '../src/core/inventory.js';
import { normalizeAppointmentSettings, updateAppointmentSettings, listAppointments, computeAvailableSlots, createAppointment, updateAppointment, rescheduleAppointment, transitionAppointmentStatus, buildAppointmentWhatsAppReminder } from '../src/core/appointments.js';
import { listRepairTickets, createRepairTicket, updateRepairTicket, transitionRepairStatus, checkWarrantyStatus, buildRepairWhatsAppMessage } from '../src/core/repairs.js';
import { createOrder, updateOrder, completeOrderDelivery, cancelOrder, returnOrder } from '../src/core/orders.js';
import { issueInvoice, recordPayment, recordExpense, recordDebtOrBalanceItem, computeFinancialSummary, exportFinancialCSV } from '../src/core/finance.js';
import { seedDefaultChartOfAccounts, upsertCoaAccount, setAccountMapping, postBalancedJournalBatch, reverseJournalBatch, buildTrialBalance } from '../src/core/coa.js';
import { ensureDefaultBranchAndWarehouse, upsertBranch, upsertWarehouse, createStockTransfer, approveStockTransfer, computeBalanceSheetInventoryValuation } from '../src/core/warehouses.js';
import { createAuditSession, createAuditSnapshot, recordCountLine, flagLineForRecount, reconcileDeltasSinceSnapshot, prepareReviewSummary, getAuditSessionView, finalizeAuditReview, approveAuditSession, postAuditFinancialValuation, cancelAuditSession, updateAuditSessionMeta } from '../src/core/stock-audit.js';
import { buildFinancialIntelligence, simulateRawMaterialPriceChange } from '../src/core/financial-intelligence.js';
import { buildCommandCenterData, askProjectAdvisor } from '../src/core/intelligence.js';
import { evaluateBusinessDecisions, updateDecisionStatus } from '../src/core/decision-engine.js';
import { buildCustomerDirectory, buildCustomerRetentionAnalytics, upsertLead, setMarketingConsent, prepareRetentionCampaign, buildCustomerStatement, computeCustomerAging, findSimilarCustomers } from '../src/core/crm.js';
import { generateSmartLibyanAd, recordCampaign, buildMarketingCoachBundle, updateRecommendationDecision } from '../src/core/marketing.js';
import { BUSINESS_SECTORS } from '../src/core/sectors.js';
import { PAYMENT_ACCOUNTS, computeAccountBalances, recordInternalTransfer, addLogisticsPartner, computeCourierSettlementSummary, settleCourierBalance, buildCourierStatement, computeCourierPerformance, computeCustomerReturnRisk, recordSplitPayment, listPaymentChannels, addPaymentChannel, updatePaymentChannel, deletePaymentChannel } from '../src/core/treasury.js';
import { upsertSupplier, recordPurchaseInvoice, paySupplierBalance, getSuppliersSummary, analyzeSuppliersAndPriceTrends, buildSupplierStatement, recordSupplierReturn, recordSupplierAdvance, computePayablesAging } from '../src/core/procurement.js';
import { upsertEmployee, recordEmployeeAdvance, payEmployeeSalary, getPayrollSummary } from '../src/core/payroll.js';
import { buildDecisionReportsBundle, exportDecisionReport, upsertCoupon, applyCouponCode } from '../src/core/reports.js';
import { computeFeasibilityStudy, extractPricingCalculatorDefaults, normalizeFeasibilityInput } from '../src/core/feasibility.js';
import { FX_CURRENCIES, roundLYD, clampNonNegative, generateUUID, listCurrencies, upsertCurrency, deleteCurrency, setBaseCurrency } from '../src/core/money.js';
import { generateCode128Svg, generateQrSvg, validateEan13, buildInvoiceCodesBundle, buildEntityQrBundle } from '../src/core/barcode.js';
import { openPosShift, recordShiftCashIO, closePosShift, reopenPosShift, holdPosCart, listHeldPosCarts, resumePosCart, deleteHeldPosCart, posCheckout, posExchange, posReturn } from '../src/core/pos.js';
import { issueProSalesVoucher, updateProductUnitPricing, getVoucherContext, saveInvoiceUiPrefs } from '../src/core/vouchers.js';
import { TenantSearchEngine, buildNotificationsFromState } from '../src/core/search-index.js';
import { ADVISOR_QUESTION_MAP, listAdvisorQuestions, runAdvisorQuery } from '../src/core/advisor-queries.js';
import {
  getAccountingSettings,
  updateAccountingSettings,
  createReceiptVoucher,
  createPaymentVoucher,
  createOpeningBalancesEntry,
  createManualJournalEntry,
  reverseAccountingJournal,
  queryJournalBook,
  computeMultiCurrencyBalances,
  buildCoaTreeWithBalances,
  createStockAdjustmentVoucher,
  upsertExtendedPartner,
  listPartnersByKind,
  computeRepCommissions,
} from '../src/core/accounting-vouchers.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const FRONTEND_HTML_PATH = path.resolve(__dirname, '../frontend/index.html');

// قارئ خفيف لملف .env بدون تبعيات خارجية (لا يستبدل متغيرات البيئة المضبوطة مسبقاً — STEP 33)
function loadDotEnvIfPresent(envPath = path.join(PROJECT_ROOT, '.env')) {
  try {
    if (!fs.existsSync(envPath)) return;
    const raw = fs.readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      if (!key || Object.prototype.hasOwnProperty.call(process.env, key)) continue;
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      process.env[key] = val;
    }
  } catch {
    // تجاهل صامت إذا تعذرت قراءة .env
  }
}
loadDotEnvIfPresent();

function buildSecurityHeaders(req, { isHtml = false } = {}) {
  const headers = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
  };
  const proto = String(req?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  if (process.env.NODE_ENV === 'production' || proto === 'https') {
    headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
  }
  if (isHtml) {
    headers['Content-Security-Policy'] = [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' https://unpkg.com https://cdn.jsdelivr.net",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com data:",
      "img-src 'self' data: https:",
      "connect-src 'self' https:",
      "frame-ancestors 'none'",
      "base-uri 'self'",
    ].join('; ');
  }
  return headers;
}

function getClientIp(req, trustProxy = false) {
  if (trustProxy || process.env.TRUST_PROXY === 'true' || process.env.NODE_ENV === 'production') {
    const xff = String(req?.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
    if (xff) return xff;
  }
  return req?.socket?.remoteAddress || 'unknown';
}
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_DISCARD_BYTES = 64 * 1024 * 1024;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQ = 240;
const MAX_CACHED_TENANTS = 200;
const MAX_IDEMPOTENCY_ENTRIES = 1000;
const IDEMPOTENCY_TTL_MS = 10 * 60_000;
const MAX_RATE_BUCKETS = 2000;
const GZIP_MIN_BYTES = 2048;
const MAX_PRODUCT_IMG_BYTES = Math.min(2 * 1024 * 1024, Math.max(32 * 1024, (parseInt(process.env.MAX_PRODUCT_IMAGE_KB || '200', 10) || 200) * 1024));

function validateProductImagePayload(img) {
  if (img == null || img === '') return;
  if (typeof img !== 'string') {
    throw new Error('صيغة رابط الصورة غير صالحة');
  }
  const trimmed = img.trim();
  if (!trimmed) return;
  if (/^https:\/\/[^\s"'<>]+$/i.test(trimmed)) {
    if (trimmed.length > 2048) throw new Error('رابط الصورة طويل جداً (الحد الأقصى 2048 حرفاً)');
    return;
  }
  const m = trimmed.match(/^data:image\/(webp|png|jpeg|jpg|gif);base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!m) {
    throw new Error('صيغة الصورة غير مدعومة — يُسمح فقط بصور WebP/PNG/JPEG/GIF أو رابط HTTPS صالح');
  }
  const b64 = m[2].replace(/\s+/g, '');
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  const approxBytes = Math.floor((b64.length * 3) / 4) - padding;
  if (approxBytes > MAX_PRODUCT_IMG_BYTES) {
    const maxKb = Math.round(MAX_PRODUCT_IMG_BYTES / 1024);
    throw new Error(`حجم صورة المنتج يتجاوز الحد الأقصى المسموح في الخادم (${maxKb} KB)`);
  }
}

export function createAppServer({ dataDir = null, initialAdmin = null, storageAdapter = null, authAdapter = null, mailer = null, aiProvider = null, resetRateLimitMax = 5, resetRateWindowMs = 15 * 60_000, authRateLimitMax = 20, authRateWindowMs = 15 * 60_000, publicOrderRateLimitMax = 15, publicOrderRateWindowMs = 15 * 60_000 } = {}) {
  const storage = storageAdapter || createPersistenceAdapter({ dataDir });
  const mailService = mailer || createMailer();
  const aiAdapter = aiProvider || new AIProviderAdapter();
  const paymentGateway = new PaymentGatewayAdapter();

  const auth = authAdapter || (storage.mode === 'supabase-postgres'
    ? new SupabaseAuthAdapter({
        url: storage.url,
        anonKey: process.env.SUPABASE_ANON_KEY || storage.serviceRoleKey,
        serviceRoleKey: storage.serviceRoleKey,
      })
    : new AuthService());

  const subs = new SubscriptionService(auth);

  // تهيئة حالة النظام من المخزن الدائم
  let sysReadyPromise = (async () => {
    const persistedSys = await storage.loadSystemState();
    if (persistedSys?.auth && typeof auth.hydrate === 'function') auth.hydrate(persistedSys.auth);
    if (persistedSys?.subscriptions) subs.hydrate(persistedSys.subscriptions);
    const adminCfg = initialAdmin || (process.env.INITIAL_ADMIN_EMAIL && process.env.INITIAL_ADMIN_PASSWORD
      ? { email: process.env.INITIAL_ADMIN_EMAIL, password: process.env.INITIAL_ADMIN_PASSWORD }
      : null);
    if (adminCfg) {
      await auth.bootstrapAdmin(adminCfg);
      await persistSystem();
    }
  })();

  const tenantStates = new Map();
  const tenantSearchIndexes = new Map();
  function getTenantSearchEngine(tid, state) {
    let engine = tenantSearchIndexes.get(tid);
    if (!engine) {
      engine = new TenantSearchEngine().buildFromState(state);
      tenantSearchIndexes.set(tid, engine);
      if (tenantSearchIndexes.size > 200) {
        const oldestKey = tenantSearchIndexes.keys().next().value;
        tenantSearchIndexes.delete(oldestKey);
      }
    }
    return engine;
  }
  function invalidateTenantSearchIndex(tid) {
    tenantSearchIndexes.delete(tid);
  }
  const idempotencyCache = new Map();
  const rateBuckets = new Map();
  const resetRateBuckets = new Map();
  const authRateBuckets = new Map();
  const publicOrderRateBuckets = new Map();
  const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

  function requireOwner(session) {
    if (session && PLATFORM_ADMIN_ROLES.has(String(session.role || '').trim().toLowerCase())) {
      throw Object.assign(new Error('مدير المنصة معزول تماماً عن بيانات وعمليات المشاريع'), {
        code: 'ERR_PLATFORM_ADMIN_TENANT_DENIED',
        statusCode: 403,
      });
    }
    if (!session || session.role !== 'owner') {
      throw Object.assign(new Error('FORBIDDEN: هذه العملية محصورة بمالك المشروع فقط'), {
        code: 'ERR_FORBIDDEN_PERMISSION',
        statusCode: 403,
      });
    }
  }

  function requireAdmin(session) {
    if (!session || session.role !== 'admin') {
      throw Object.assign(new Error('FORBIDDEN: لوحة الإدارة محمية ومحصورة بمديري المنصة فقط'), { statusCode: 403 });
    }
  }

  function requirePermission(session, perm) {
    return assertPermission(session, perm);
  }
  const orderLocks = new Map();
  const tenantLocks = new Map();
  let systemLock = Promise.resolve();

  function countCurrentMonthOps(state) {
    const ym = new Date().toISOString().slice(0, 7);
    const ords = (state?.bookings || []).filter((b) => String(b.createdAt || b.date || '').startsWith(ym)).length;
    const standaloneInvs = (state?.invoices || []).filter((i) => !i.orderId && String(i.createdAt || i.date || '').startsWith(ym)).length;
    return ords + standaloneInvs;
  }
  function calcStateStorageMB(state, extraPayload = null) {
    const baseBytes = Buffer.byteLength(JSON.stringify(state || {}), 'utf8');
    const extraBytes = extraPayload ? Buffer.byteLength(JSON.stringify(extraPayload), 'utf8') : 0;
    return (baseBytes + extraBytes) / (1024 * 1024);
  }
  function setTenantCache(tenantId, state) {
    if (tenantStates.has(tenantId)) tenantStates.delete(tenantId);
    tenantStates.set(tenantId, state);
    if (tenantStates.size > MAX_CACHED_TENANTS) {
      const oldestKey = tenantStates.keys().next().value;
      if (oldestKey) tenantStates.delete(oldestKey);
    }
  }

  async function withSystemLock(taskFn) {
    const prev = systemLock;
    let release;
    const gate = new Promise((r) => { release = r; });
    systemLock = prev.then(() => gate);
    await prev;
    try {
      return await taskFn();
    } finally {
      release();
    }
  }

  async function persistSystem() {
    return withSystemLock(async () => {
      await storage.saveSystemState({
        auth: typeof auth.serialize === 'function' ? auth.serialize() : null,
        subscriptions: subs.serialize(),
      });
    });
  }

  async function mutateSystem(mutateFn) {
    return withSystemLock(async () => {
      const prevSubsSnapshot = JSON.parse(JSON.stringify(subs.serialize()));
      try {
        const result = await mutateFn();
        await storage.saveSystemState({
          auth: typeof auth.serialize === 'function' ? auth.serialize() : null,
          subscriptions: subs.serialize(),
        });
        return result;
      } catch (err) {
        subs.hydrate(prevSubsSnapshot);
        throw err;
      }
    });
  }

  async function _getOrCreateTenantStateUnlocked(tenantId, projectName = 'مشروعي', ownerId = null) {
    if (!tenantStates.has(tenantId)) {
      const loaded = await storage.loadTenantState(tenantId);
      const st = loaded || createEmptyProjectState({ tenantId, ownerId, projectName });
      if (!loaded) {
        await storage.saveTenantState(tenantId, st);
      }
      setTenantCache(tenantId, st);
    }
    return tenantStates.get(tenantId);
  }

  async function withTenantLock(tenantId, taskFn) {
    const prev = tenantLocks.get(tenantId) || Promise.resolve();
    let release;
    const gate = new Promise((r) => { release = r; });
    const tail = prev.then(() => gate);
    tenantLocks.set(tenantId, tail);
    await prev;
    try {
      return await taskFn();
    } finally {
      release();
      if (tenantLocks.get(tenantId) === tail) tenantLocks.delete(tenantId);
    }
  }

  async function getOrCreateTenantState(tenantId, projectName = 'مشروعي', ownerId = null) {
    return withTenantLock(tenantId, () => _getOrCreateTenantStateUnlocked(tenantId, projectName, ownerId));
  }

  async function saveTenant(tenantId, state) {
    return withTenantLock(tenantId, async () => {
      try {
        await storage.saveTenantState(tenantId, state);
        setTenantCache(tenantId, state);
      } catch (err) {
        tenantStates.delete(tenantId);
        throw err;
      }
    });
  }

  async function withTenantMutation(tenantId, projectName, ownerId, mutateFn, { enforceStorageLimit = true } = {}) {
    return withTenantLock(tenantId, async () => {
      const state = await _getOrCreateTenantStateUnlocked(tenantId, projectName, ownerId);
      try {
        const result = await mutateFn(state);
        if (enforceStorageLimit) {
          subs.assertPlanLimit(tenantId, 'maxStorageMB', calcStateStorageMB(state), { increment: 0 });
        }
        await storage.saveTenantState(tenantId, state);
        setTenantCache(tenantId, state);
        return result;
      } catch (err) {
        tenantStates.delete(tenantId);
        throw err;
      }
    });
  }

  async function withOrderLock(orderId, taskFn) {
    const prev = orderLocks.get(orderId) || Promise.resolve();
    let release;
    const gate = new Promise((r) => { release = r; });
    const tail = prev.then(() => gate);
    orderLocks.set(orderId, tail);
    await prev;
    try {
      return await taskFn();
    } finally {
      release();
      if (orderLocks.get(orderId) === tail) orderLocks.delete(orderId);
    }
  }

  function paginate(list, query) {
    const arr = Array.isArray(list) ? list : [];
    const page = Math.max(1, parseInt(query.get('page') || '1', 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(query.get('limit') || '25', 10) || 25));
    const start = (page - 1) * limit;
    return {
      items: arr.slice(start, start + limit),
      pagination: { page, limit, total: arr.length, totalPages: Math.max(1, Math.ceil(arr.length / limit)) },
    };
  }

  let frontendHtmlCache = null;

  let cachedLanding = null;
function getCachedLandingHtml() {
  const filePath = path.resolve(process.cwd(), 'frontend', 'landing.html');
  if (!fs.existsSync(filePath)) return null;
  const stat = fs.statSync(filePath);
  if (cachedLanding && cachedLanding.mtimeMs === stat.mtimeMs) return cachedLanding;
  const raw = fs.readFileSync(filePath);
  const gz = zlib.gzipSync(raw);
  const etag = `"${crypto.createHash('sha1').update(raw).digest('hex').slice(0, 16)}"`;
  cachedLanding = { mtimeMs: stat.mtimeMs, raw, gzip: gz, etag };
  return cachedLanding;
}

function getCachedFrontendHtml() {
    let stat;
    try {
      stat = fs.statSync(FRONTEND_HTML_PATH);
    } catch {
      return null;
    }
    if (frontendHtmlCache && frontendHtmlCache.mtimeMs === stat.mtimeMs && frontendHtmlCache.size === stat.size) {
      return frontendHtmlCache;
    }
    const raw = fs.readFileSync(FRONTEND_HTML_PATH);
    const gzip = zlib.gzipSync(raw, { level: 6 });
    const etag = `"${crypto.createHash('sha1').update(raw).digest('hex').slice(0, 16)}"`;
    frontendHtmlCache = { mtimeMs: stat.mtimeMs, size: stat.size, raw, gzip, etag };
    return frontendHtmlCache;
  }

  function pruneExpiredBuckets(map, maxSize, now) {
    if (map.size < maxSize) return;
    for (const [k, v] of map) {
      if (now > v.resetAt) map.delete(k);
    }
    while (map.size >= maxSize) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }

  function getIdempotency(key) {
    if (!key) return undefined;
    const entry = idempotencyCache.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      idempotencyCache.delete(key);
      return undefined;
    }
    return entry.value;
  }

  function setIdempotency(key, value) {
    if (!key) return;
    const now = Date.now();
    if (idempotencyCache.has(key)) idempotencyCache.delete(key);
    if (idempotencyCache.size >= MAX_IDEMPOTENCY_ENTRIES) {
      for (const [k, v] of idempotencyCache) {
        if (now > v.expiresAt) idempotencyCache.delete(k);
      }
      while (idempotencyCache.size >= MAX_IDEMPOTENCY_ENTRIES) {
        const oldest = idempotencyCache.keys().next().value;
        if (oldest === undefined) break;
        idempotencyCache.delete(oldest);
      }
    }
    idempotencyCache.set(key, { value, expiresAt: now + IDEMPOTENCY_TTL_MS });
  }

  function checkRateLimit(ip) {
    const now = Date.now();
    const bucket = rateBuckets.get(ip);
    if (!bucket || now > bucket.resetAt) {
      pruneExpiredBuckets(rateBuckets, MAX_RATE_BUCKETS, now);
      rateBuckets.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
      return true;
    }
    bucket.count += 1;
    return bucket.count <= RATE_LIMIT_MAX_REQ;
  }

  function checkResetRateLimit(key, maxAllowed = resetRateLimitMax) {
    const now = Date.now();
    const bucket = resetRateBuckets.get(key);
    if (!bucket || now > bucket.resetAt) {
      pruneExpiredBuckets(resetRateBuckets, MAX_RATE_BUCKETS, now);
      resetRateBuckets.set(key, { count: 1, resetAt: now + resetRateWindowMs });
      return true;
    }
    bucket.count += 1;
    return bucket.count <= maxAllowed;
  }

  function checkAuthRateLimit(key) {
    const now = Date.now();
    const bucket = authRateBuckets.get(key);
    if (!bucket || now > bucket.resetAt) {
      pruneExpiredBuckets(authRateBuckets, MAX_RATE_BUCKETS, now);
      authRateBuckets.set(key, { count: 1, resetAt: now + authRateWindowMs });
      return true;
    }
    bucket.count += 1;
    return bucket.count <= authRateLimitMax;
  }

  function checkPublicOrderRateLimit(key) {
    const now = Date.now();
    const bucket = publicOrderRateBuckets.get(key);
    if (!bucket || now > bucket.resetAt) {
      pruneExpiredBuckets(publicOrderRateBuckets, MAX_RATE_BUCKETS, now);
      publicOrderRateBuckets.set(key, { count: 1, resetAt: now + publicOrderRateWindowMs });
      return true;
    }
    bucket.count += 1;
    return bucket.count <= publicOrderRateLimitMax;
  }

  function sanitizeStoreSlug(rawSlug) {
    return String(rawSlug || '').trim().toLowerCase().replace(/[^a-z0-9-_]/g, '').slice(0, 64);
  }

  async function findTenantIdBySlugCached(cleanSlug) {
    if (!cleanSlug) return null;
    for (const [cachedTid, cachedState] of tenantStates.entries()) {
      if (sanitizeStoreSlug(cachedState?.storeSlug) === cleanSlug) {
        return cachedTid;
      }
    }
    if (typeof storage.findTenantIdBySlug === 'function') {
      return await storage.findTenantIdBySlug(cleanSlug);
    }
    return null;
  }

  async function resolvePublicStoreBySlug(rawSlug) {
    const cleanSlug = sanitizeStoreSlug(rawSlug);
    if (!cleanSlug) return { ok: false, statusCode: 400, error: 'رابط المتجر غير صالح' };
    const tid = await findTenantIdBySlugCached(cleanSlug);
    if (!tid) return { ok: false, statusCode: 404, error: 'المتجر غير موجود' };
    const state = await getOrCreateTenantState(tid);
    if (!state || sanitizeStoreSlug(state.storeSlug) !== cleanSlug) {
      return { ok: false, statusCode: 404, error: 'المتجر غير موجود' };
    }
    const access = subs.verifySubscription(tid);
    if (!access || access.valid === false || access.allowed === false) {
      return { ok: false, statusCode: 403, error: 'هذا المتجر غير متاح حالياً' };
    }
    try {
      subs.assertFeatureEnabled(tid, 'storefront');
    } catch {
      return { ok: false, statusCode: 403, error: 'واجهة المتجر العام غير مفعّلة لهذه الباقة' };
    }
    return { ok: true, tid, state };
  }

  function buildPublicStorePayload(state) {
    const activeProducts = (state.menuItems || [])
      .filter((p) => p && p.isActive !== false && p.available !== false)
      .map((p) => ({
        id: p.id,
        name: String(p.name || '').trim(),
        categoryId: p.categoryId || null,
        category: String(p.category || 'عام').trim(),
        desc: String(p.desc || '').trim(),
        img: String(p.img || '').trim(),
        price: roundLYD(Number(p.price) || 0, 3),
        attributes: Array.isArray(p.attributes) ? p.attributes.map((a) => ({ id: a.id, name: a.name, values: a.values || [] })) : [],
        variants: Array.isArray(p.variants)
          ? p.variants
              .filter((v) => v && v.isActive !== false)
              .map((v) => ({
                id: v.id,
                sku: String(v.sku || ''),
                label: String(v.label || ''),
                attributes: v.attributes || {},
                price: roundLYD(Number(v.price) || 0, 3),
                stock: roundLYD(Number(v.stock) || 0, 3),
                inStock: Number(v.stock || 0) > 0,
                img: String(v.img || ''),
              }))
          : [],
      }));
    const catTree = listCategoriesTree({
      categories: (state.categories || []).filter((c) => c && c.isActive !== false),
    });
    return {
      storeName: String(state.storeName || 'متجر إلكتروني').trim(),
      storeSlug: sanitizeStoreSlug(state.storeSlug),
      storeDescription: String(state.storeDescription || '').trim(),
      storePhone: String(state.storePhone || '').trim(),
      businessSector: String(state.businessSector || 'food'),
      deliveryFee: roundLYD(Math.max(0, Number(state.storeDeliveryFee) || 0), 3),
      returnPolicy: String(state.returnPolicy || '').trim(),
      paymentMethods: Array.isArray(state.paymentMethods) ? state.paymentMethods : [],
      uiTheme: String(state.uiTheme || 'emerald'),
      categories: catTree.tree,
      products: activeProducts,
    };
  }

  function sendJson(res, statusCode, payload) {
    const raw = Buffer.from(JSON.stringify(payload), 'utf8');
    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'private, no-store, max-age=0',
      ...buildSecurityHeaders(res._req),
      'Vary': 'Accept-Encoding',
    };
    if (res._acceptsGzip && raw.length >= GZIP_MIN_BYTES) {
      const gz = zlib.gzipSync(raw, { level: 6 });
      headers['Content-Encoding'] = 'gzip';
      headers['Content-Length'] = gz.length;
      res.writeHead(statusCode, headers);
      return res.end(gz);
    }
    headers['Content-Length'] = raw.length;
    res.writeHead(statusCode, headers);
    return res.end(raw);
  }

  function readJsonBody(req) {
    return new Promise((resolve, reject) => {
      let size = 0;
      let tooLarge = null;
      const chunks = [];
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) {
          // نهمل الباقي دون تخزينه ونرد 413 بعد انتهاء الإرسال (الرد المبكر يقطع الاتصال قبل وصوله)، وبسقف ثابت
          chunks.length = 0;
          tooLarge = Object.assign(new Error('حجم الطلب يتجاوز الحد المسموح (2MB)'), { statusCode: 413 });
          if (size > MAX_DISCARD_BYTES) { reject(tooLarge); req.destroy(); }
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (tooLarge) return reject(tooLarge);
        if (!chunks.length) return resolve({});
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch { reject(Object.assign(new Error('صيغة JSON غير صالحة في جسم الطلب'), { statusCode: 400 })); }
      });
      req.on('error', reject);
    });
  }

  function extractToken(req) {
    const h = req.headers['authorization'] || '';
    return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  }

  async function handleRequest(req, res) {
    res._req = req;
    res._acceptsGzip = /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''));
    const ip = getClientIp(req);
    const url = new URL(req.url || '/', 'http://localhost');
    const pathname = url.pathname;
    const method = req.method || 'GET';

    // مسارات المتصفح والزواحف قبل فحص المصادقة وRate Limit
    if (method === 'GET' && pathname === '/robots.txt') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600', ...buildSecurityHeaders(req) });
      return res.end('User-agent: *\nDisallow: /api/\n');
    }
    if (method === 'GET' && pathname === '/favicon.ico') {
      res.writeHead(204, { 'Cache-Control': 'public, max-age=86400', ...buildSecurityHeaders(req) });
      return res.end();
    }

    if (!checkRateLimit(ip)) {
      return sendJson(res, 429, { error: 'تجاوزت الحد المسموح من الطلبات، يرجى المحاولة بعد دقيقة' });
    }

    try {
      try {
        await sysReadyPromise;
      } catch (initErr) {
        console.error('[Startup] sysReadyPromise failed:', initErr);
        return sendJson(res, 503, { error: 'الخدمة قيد التهيئة أو غير متاحة مؤقتاً' });
      }

      // تقديم الواجهة الأمامية من الكاش مع ضغط gzip وترويسة ETag / 304 + ترويسات الأمان (STEP 33)
      // بوابة الإدارة المستقلة المعزولة تماماً عن واجهة التاجر (STEP 45)
      if (method === 'GET' && (pathname === '/admin' || pathname === '/admin/')) {
        const adminHtmlPath = path.resolve(process.cwd(), 'frontend', 'admin.html');
        if (!fs.existsSync(adminHtmlPath)) {
          return sendJson(res, 404, { error: 'بوابة الإدارة غير متوفرة' });
        }
        const adminHtml = fs.readFileSync(adminHtmlPath, 'utf8');
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          ...buildSecurityHeaders(req),
        });
        res.end(adminHtml);
        return;
      }
      if (method === 'GET' && pathname === '/api/public/plans') {
        const rawPlans = subs.listPlans();
        const plans = (Array.isArray(rawPlans) ? rawPlans : []).map((p) => ({
          id: p.id,
          name: p.name || p.id,
          nameAr: p.nameAr || p.name || p.id,
          descriptionAr: p.descriptionAr || '',
          priceLYD: p.configuredPriceLYD ?? p.priceLYD ?? null,
          pricingStatus: p.pricingStatus || 'draft',
          durationDays: p.durationDays || 30,
          storefrontEnabled: p.features?.storefront !== false,
        }));
        return sendJson(res, 200, { plans });
      }
      if (method === 'GET' && pathname === '/') {
        const cached = getCachedLandingHtml() || getCachedFrontendHtml();
        if (cached) {
          const baseHeaders = {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'public, max-age=60',
            'ETag': cached.etag,
            'Vary': 'Accept-Encoding',
            ...buildSecurityHeaders(req, { isHtml: true }),
          };
          if (req.headers['if-none-match'] === cached.etag) {
            res.writeHead(304, baseHeaders);
            return res.end();
          }
          if (res._acceptsGzip) {
            res.writeHead(200, { ...baseHeaders, 'Content-Encoding': 'gzip', 'Content-Length': cached.gzip.length });
            return res.end(cached.gzip);
          }
          res.writeHead(200, { ...baseHeaders, 'Content-Length': cached.raw.length });
          return res.end(cached.raw);
        }
      }
      if (method === 'GET' && (pathname === '/app' || pathname === '/index.html')) {
        const cached = getCachedFrontendHtml();
        if (cached) {
          const baseHeaders = {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'public, max-age=60',
            'ETag': cached.etag,
            'Vary': 'Accept-Encoding',
            ...buildSecurityHeaders(req, { isHtml: true }),
          };
          if (req.headers['if-none-match'] === cached.etag) {
            res.writeHead(304, baseHeaders);
            return res.end();
          }
          if (res._acceptsGzip) {
            res.writeHead(200, {
              ...baseHeaders,
              'Content-Encoding': 'gzip',
              'Content-Length': cached.gzip.length,
            });
            return res.end(cached.gzip);
          }
          res.writeHead(200, {
            ...baseHeaders,
            'Content-Length': cached.raw.length,
          });
          return res.end(cached.raw);
        }
        return sendJson(res, 404, { error: 'ملف الواجهة غير موجود' });
      }

      // المسار العام الحقيقي للمتجر المستقل (STEP 62: GET /store/:slug + Public Storefront API + Public Order)
      if (method === 'GET' && (pathname.startsWith('/store/') && pathname.length > 7)) {
        const rawSlug = decodeURIComponent(pathname.slice('/store/'.length).replace(/\/+$/, ''));
        const resolved = await resolvePublicStoreBySlug(rawSlug);
        if (!resolved.ok) {
          res.writeHead(resolved.statusCode, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
            ...buildSecurityHeaders(req, { isHtml: true }),
          });
          return res.end(`<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="UTF-8"><title>${resolved.statusCode} — المتجر غير متاح</title></head><body style="font-family:sans-serif;text-align:center;padding:48px;background:#EFF8F5;color:#07291F;"><h1>${resolved.error}</h1><p>تحقق من صحة رابط المتجر أو تواصل مع صاحب المتجر.</p></body></html>`);
        }
        const storefrontPath = path.resolve(process.cwd(), 'frontend', 'storefront.html');
        if (!fs.existsSync(storefrontPath)) {
          return sendJson(res, 404, { error: 'واجهة المتجر العام غير متوفرة' });
        }
        const storeHtml = fs.readFileSync(storefrontPath, 'utf8');
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          ...buildSecurityHeaders(req, { isHtml: true }),
        });
        return res.end(storeHtml);
      }
      if (method === 'GET' && pathname.startsWith('/api/public/store/') && pathname.endsWith('/slots')) {
        const rawSlug = decodeURIComponent(pathname.slice('/api/public/store/'.length, -'/slots'.length).replace(/\/+$/, ''));
        const resolved = await resolvePublicStoreBySlug(rawSlug);
        if (!resolved.ok) return sendJson(res, resolved.statusCode, { error: resolved.error });
        const cfg = normalizeAppointmentSettings(resolved.state.appointmentSettings || {});
        if (!cfg.enabled || !cfg.publicBookingEnabled) {
          return sendJson(res, 403, { error: 'الحجز الإلكتروني للمواعيد غير مفعّل حالياً في هذا المتجر' });
        }
        const date = url.searchParams.get('date') || undefined;
        const serviceId = url.searchParams.get('serviceId') || null;
        const staffId = url.searchParams.get('staffId') || null;
        const service = serviceId ? (resolved.state.menuItems || []).find((m) => m.id === serviceId) : null;
        const durationMinutes = Number(url.searchParams.get('durationMinutes')) || service?.durationMinutes || cfg.defaultDurationMinutes;
        const result = computeAvailableSlots(resolved.state, { date, durationMinutes, staffId });
        return sendJson(res, 200, result);
      }
      if (method === 'POST' && pathname.startsWith('/api/public/store/') && pathname.endsWith('/appointment')) {
        if (!checkPublicOrderRateLimit(ip)) {
          return sendJson(res, 429, { error: 'تم تجاوز الحد المسموح من طلبات الحجز، يرجى المحاولة لاحقاً' });
        }
        const rawSlug = decodeURIComponent(pathname.slice('/api/public/store/'.length, -'/appointment'.length).replace(/\/+$/, ''));
        const resolved = await resolvePublicStoreBySlug(rawSlug);
        if (!resolved.ok) return sendJson(res, resolved.statusCode, { error: resolved.error });
        const cfg = normalizeAppointmentSettings(resolved.state.appointmentSettings || {});
        if (!cfg.enabled || !cfg.publicBookingEnabled) {
          return sendJson(res, 403, { error: 'الحجز الإلكتروني للمواعيد غير مفعّل حالياً في هذا المتجر' });
        }
        const body = await readJsonBody(req);
        const idemKey = String(req.headers['idempotency-key'] || '').trim().slice(0, 100);
        const scopedIdemKey = idemKey ? `pub_apt:${resolved.tid}:${idemKey}` : '';
        if (scopedIdemKey) {
          const cached = getIdempotency(scopedIdemKey);
          if (cached) return sendJson(res, cached.statusCode || 201, cached.body);
        }
        const created = await withTenantMutation(resolved.tid, resolved.state.storeName, resolved.state.ownerId, (s) => {
          subs.assertFeatureEnabled(resolved.tid, 'storefront');
          return createAppointment(s, {
            customerName: body.customerName || body.customer,
            customerPhone: body.customerPhone || body.phone,
            serviceId: body.serviceId || null,
            serviceName: body.serviceName || undefined,
            staffId: body.staffId || null,
            startAt: body.startAt,
            durationMinutes: body.durationMinutes || undefined,
            notes: body.notes || '',
            source: 'storefront',
            allowOutsideHours: false,
          });
        });
        const respBody = {
          ok: true,
          appointmentNo: created.appointmentNo,
          status: created.status,
          startAt: created.startAt,
          endAt: created.endAt,
          serviceName: created.serviceName,
          price: created.price,
        };
        if (scopedIdemKey) setIdempotency(scopedIdemKey, { statusCode: 201, body: respBody });
        return sendJson(res, 201, respBody);
      }
      if (method === 'GET' && pathname.startsWith('/api/public/store/') && !pathname.endsWith('/order') && !pathname.endsWith('/slots') && !pathname.endsWith('/appointment')) {
        const rawSlug = decodeURIComponent(pathname.slice('/api/public/store/'.length).replace(/\/+$/, ''));
        const resolved = await resolvePublicStoreBySlug(rawSlug);
        if (!resolved.ok) {
          return sendJson(res, resolved.statusCode, { error: resolved.error });
        }
        return sendJson(res, 200, buildPublicStorePayload(resolved.state));
      }
      if (method === 'POST' && pathname.startsWith('/api/public/store/') && pathname.endsWith('/order')) {
        if (!checkPublicOrderRateLimit(ip)) {
          return sendJson(res, 429, { error: 'تم تجاوز الحد المسموح من طلبات المتجر، يرجى المحاولة لاحقاً' });
        }
        const rawSlug = decodeURIComponent(pathname.slice('/api/public/store/'.length, -'/order'.length).replace(/\/+$/, ''));
        const resolved = await resolvePublicStoreBySlug(rawSlug);
        if (!resolved.ok) {
          return sendJson(res, resolved.statusCode, { error: resolved.error });
        }
        const body = await readJsonBody(req);
        const customer = String(body.customer || '').trim();
        const phone = String(body.phone || '').trim();
        const address = String(body.address || '').trim().slice(0, 240);
        const notes = String(body.notes || '').trim().slice(0, 300);
        const couponCode = String(body.couponCode || '').trim();
        const reqItems = Array.isArray(body.items) ? body.items : [];
        if (customer.length < 2 || customer.length > 100) {
          return sendJson(res, 400, { error: 'يرجى إدخال اسم صحيح (حرفان على الأقل)' });
        }
        if (phone.replace(/\D/g, '').length < 7 || phone.length > 25) {
          return sendJson(res, 400, { error: 'يرجى إدخال رقم هاتف / واتساب صحيح' });
        }
        if (!reqItems.length || reqItems.length > 50) {
          return sendJson(res, 400, { error: 'السلة فارغة أو تتجاوز الحد المسموح' });
        }
        const idemHeader = String(req.headers['idempotency-key'] || '').trim().slice(0, 100);
        const scopedIdem = idemHeader ? `public_order:${resolved.tid}:${idemHeader}` : '';
        if (scopedIdem) {
          const prev = getIdempotency(scopedIdem);
          if (prev) return sendJson(res, 200, { ...prev, duplicated: true });
        }
        const out = await withTenantMutation(resolved.tid, resolved.state.storeName, resolved.state.ownerId, (s) => {
          subs.assertFeatureEnabled(resolved.tid, 'storefront');
          subs.assertPlanLimit(resolved.tid, 'maxMonthlyOperations', countCurrentMonthOps(s));
          const prodMap = new Map((s.menuItems || []).filter((p) => p && p.isActive !== false && p.available !== false).map((p) => [p.id, p]));
          const lineItems = [];
          for (const ri of reqItems) {
            const p = prodMap.get(ri?.productId);
            if (!p) {
              const err = new Error('أحد المنتجات المختارة غير متاح حالياً');
              err.statusCode = 400;
              throw err;
            }
            const qty = Math.floor(Number(ri.qty) || 0);
            if (!Number.isFinite(qty) || qty < 1 || qty > 999) {
              const err = new Error('الكمية المطلوبة غير صالحة');
              err.statusCode = 400;
              throw err;
            }
            const activeVars = (p.variants || []).filter((v) => v && v.isActive !== false);
            if (ri.variantId || activeVars.length > 0) {
              const chosenVar = activeVars.find((v) => v.id === ri.variantId);
              if (!chosenVar) {
                const err = new Error(`يرجى اختيار مقاس/لون متاح للمنتج (${p.name})`);
                err.statusCode = 400;
                throw err;
              }
              if (Number(chosenVar.stock || 0) < qty) {
                const err = new Error(`الكمية غير متوفرة حالياً لـ ${p.name} (${chosenVar.label})`);
                err.code = 'INSUFFICIENT_VARIANT_STOCK';
                err.statusCode = 409;
                throw err;
              }
              lineItems.push({
                productId: p.id,
                variantId: chosenVar.id,
                variantSku: chosenVar.sku || '',
                variantLabel: chosenVar.label || '',
                variantAttributes: chosenVar.attributes || {},
                name: `${p.name} (${chosenVar.label})`,
                qty,
                unitPrice: roundLYD(Number(chosenVar.price) || 0, 3),
                unitCost: roundLYD(Number(chosenVar.cost || p.unitCost) || 0, 3),
              });
            } else {
              lineItems.push({
                productId: p.id,
                name: p.name,
                qty,
                unitPrice: roundLYD(Number(p.price) || 0, 3),
                unitCost: roundLYD(Number(p.unitCost) || 0, 3),
              });
            }
          }
          const rawSubtotal = lineItems.reduce((sum, li) => sum + (li.unitPrice * li.qty), 0);
          let discount = 0;
          let appliedCouponNote = '';
          if (couponCode) {
            const cRes = applyCouponCode(s, { code: couponCode, orderTotal: rawSubtotal });
            discount = roundLYD(Number(cRes?.discount) || 0, 3);
            if (discount > 0) appliedCouponNote = ` [كوبون: ${couponCode} -${discount.toFixed(3)} د.ل]`;
          }
          if (discount > 0 && rawSubtotal > 0) {
            const ratio = Math.max(0, (rawSubtotal - discount) / rawSubtotal);
            for (const li of lineItems) {
              li.unitPrice = roundLYD(li.unitPrice * ratio, 3);
            }
          }
          const deliveryFee = roundLYD(Math.max(0, Number(s.storeDeliveryFee) || 0), 3);
          const created = createOrder(s, {
            customer,
            phone,
            address,
            lineItems,
            deliveryFee,
            status: 'pending',
            payMethod: 'cod',
            notes: (`طلب من المتجر العام${appliedCouponNote}` + (notes ? ` — ${notes}` : '')).trim(),
          });
          const grandTotal = roundLYD(created.total + created.deliveryFee, 3);
          const cleanWa = String(s.storePhone || '').replace(/\D/g, '');
          const waText = `مرحباً ${s.storeName || ''}\nرقم الطلب: ${created.orderNo}\nالاسم: ${customer}\nالمنتجات: ${created.items}\nالإجمالي: ${grandTotal.toFixed(3)} د.ل` + (address ? `\nالعنوان: ${address}` : '');
          return {
            ok: true,
            orderNo: created.orderNo,
            status: created.status,
            subtotal: created.total,
            discount,
            deliveryFee: created.deliveryFee,
            grandTotal,
            storePhone: String(s.storePhone || ''),
            whatsappUrl: cleanWa ? `https://wa.me/${cleanWa}?text=${encodeURIComponent(waText)}` : '',
          };
        });
        if (scopedIdem) setIdempotency(scopedIdem, out);
        return sendJson(res, 201, out);
      }

      if (method === 'GET' && pathname === '/api/sectors') {
        return sendJson(res, 200, { sectors: BUSINESS_SECTORS, currencies: FX_CURRENCIES });
      }
      if (method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, {
          status: 'ok',
          service: 'mashroui-min-beiti-api',
          version: '5.0.0',
          storageMode: storage.mode,
          authMode: auth.mode || 'local-disk-scrypt',
          smtpConfigured: mailService.isConfigured(),
          aiCloudConnected: aiAdapter.getConnectionStatus().connected === true,
          aiConnectionState: aiAdapter.getConnectionStatus().status,
          aiProvider: aiAdapter.getConnectionStatus().provider,
        });
      }

      // 1. المصادقة الكاملة (Register / Login / Logout / Forgot via SMTP / Reset / Me)
      if (method === 'POST' && pathname === '/api/auth/register') {
        const body = await readJsonBody(req);
        const normEmail = String(body.email || '').trim().toLowerCase();
        if (!checkAuthRateLimit(`register:ip:${ip}`) || (normEmail && !checkAuthRateLimit(`register:acct:${ip}:${normEmail}`))) {
          return sendJson(res, 429, { error: 'تجاوزت الحد المسموح لمحاولات التسجيل، يرجى الانتظار والمحاولة لاحقاً' });
        }
        const result = await withSystemLock(async () => {
          const reg = await auth.register({
            name: body.name,
            email: body.email,
            password: body.password,
            projectName: body.projectName,
          });
          try {
            const st = await getOrCreateTenantState(reg.user.tenantId, reg.user.projectName, reg.user.id);
            st.ownerId = reg.user.id;
            await saveTenant(reg.user.tenantId, st);
            subs.createSubscription({
              tenantId: reg.user.tenantId,
              projectName: reg.user.projectName,
              plan: 'trial',
              isSelfTrial: true,
            });
            await storage.saveSystemState({
              auth: typeof auth.serialize === 'function' ? auth.serialize() : null,
              subscriptions: subs.serialize(),
            });
            return reg;
          } catch (regErr) {
            // تعويض وتنظيف كامل مع حفظ الحالة النظيفة إذا فشلت تهيئة المشروع أو الاشتراك
            tenantStates.delete(reg.user.tenantId);
            subs.subscriptions.delete(reg.user.tenantId);
            if (typeof auth.rollbackUserRegistration === 'function') {
              await auth.rollbackUserRegistration(reg.user.id, reg.user.tenantId);
            }
            await storage.saveSystemState({
              auth: typeof auth.serialize === 'function' ? auth.serialize() : null,
              subscriptions: subs.serialize(),
            }).catch(() => {});
            throw regErr;
          }
        });
        return sendJson(res, 201, result);
      }

      if (method === 'POST' && pathname === '/api/auth/login') {
        const body = await readJsonBody(req);
        const normEmail = String(body.email || '').trim().toLowerCase();
        if (!checkAuthRateLimit(`login:ip:${ip}`) || (normEmail && !checkAuthRateLimit(`login:acct:${ip}:${normEmail}`))) {
          return sendJson(res, 429, { error: 'تجاوزت الحد المسموح لمحاولات تسجيل الدخول، يرجى الانتظار والمحاولة لاحقاً' });
        }
        const result = await auth.login({ email: body.email, password: body.password });
        await persistSystem();
        return sendJson(res, 200, result);
      }

      if (method === 'POST' && pathname === '/api/auth/forgot-password') {
        const body = await readJsonBody(req);
        const rlKey = `forgot:${ip}:${String(body.email || '').trim().toLowerCase()}`;
        const ipForgotLimit = Math.max(15, resetRateLimitMax * 3);
        if (!checkResetRateLimit(`forgot-ip:${ip}`, ipForgotLimit) || !checkResetRateLimit(rlKey)) {
          return sendJson(res, 429, { error: 'تجاوزت الحد المسموح لمحاولات استعادة كلمة المرور، يرجى الانتظار والمحاولة لاحقاً' });
        }
        const resReset = await auth.requestPasswordReset(body.email);
        if (resReset && resReset.found) {
          await persistSystem();
          if (mailService.isConfigured()) {
            await mailService.sendPasswordResetEmail({
              to: resReset.email,
              name: resReset.name,
              resetToken: resReset.resetToken,
              ttlMinutes: resReset.ttlMinutes || 15,
            });
          } else if (process.env.NODE_ENV === 'production') {
            console.error('[SMTP] SMTP_HOST is not configured; password reset email could not be delivered.');
          }
        }
        // استجابة موحّدة دائماً لا تكشف أبداً ما إذا كان البريد مسجلاً ولا تُسرّب الرمز
        return sendJson(res, 200, {
          ok: true,
          message: 'إذا كان البريد الإلكتروني مسجلاً لدينا، فسيتم إرسال رمز استعادة كلمة المرور.',
        });
      }

      if (method === 'POST' && pathname === '/api/auth/reset-password') {
        const body = await readJsonBody(req);
        const rlKey = `reset:${ip}:${String(body.email || '').trim().toLowerCase()}`;
        if (!checkResetRateLimit(rlKey)) {
          return sendJson(res, 429, { error: 'تجاوزت الحد المسموح لمحاولات إعادة التعيين، يرجى الانتظار والمحاولة لاحقاً' });
        }
        const out = await auth.resetPassword({
          email: body.email,
          resetToken: body.resetToken,
          newPassword: body.newPassword,
        });
        await persistSystem();
        return sendJson(res, 200, out);
      }

      const token = extractToken(req);
      const session = await auth.verifySession(token);
      if (!session) {
        return sendJson(res, 401, { error: 'يجب تسجيل الدخول للوصول لهذه الخدمة' });
      }

      if (method === 'POST' && pathname === '/api/auth/logout') {
        await auth.logout(token);
        await persistSystem();
        return sendJson(res, 200, { ok: true });
      }

      if (method === 'GET' && pathname === '/api/auth/me') {
        return sendJson(res, 200, {
          user: { id: session.userId, tenantId: session.tenantId, email: session.email, name: session.name, role: session.role },
          subscription: subs.verifySubscription(session.tenantId),
        });
      }

      if (method === 'PATCH' && pathname === '/api/auth/profile') {
        const body = await readJsonBody(req);
        const updated = await auth.updateProfile(token, body);
        await persistSystem();
        return sendJson(res, 200, { user: updated });
      }

      // إدارة أعضاء/موظفي المشروع (محصورة بصلاحية rbac.manage — Owner-Only)
      if (method === 'GET' && pathname === '/api/project/members') {
        requirePermission(session, 'rbac.manage');
        const members = await auth.listProjectMembers(token);
        return sendJson(res, 200, { members });
      }
      if (method === 'POST' && pathname === '/api/project/members') {
        requirePermission(session, 'rbac.manage');
        const body = await readJsonBody(req);
        const requestedRole = [ROLES.MANAGER, ROLES.ACCOUNTANT, ROLES.STAFF].includes(String(body.role || '').toLowerCase())
          ? String(body.role).toLowerCase()
          : ROLES.STAFF;
        const member = await withTenantLock(session.tenantId, async () => {
          const existingMembers = await auth.listProjectMembers(token);
          const staffCount = (existingMembers || []).filter((m) => m.role !== ROLES.OWNER).length;
          subs.assertPlanLimit(session.tenantId, 'maxStaff', staffCount);
          subs.assertPlanLimit(session.tenantId, 'maxUsers', (existingMembers || []).length);
          const created = await auth.addProjectMember({
            ownerToken: token,
            name: body.name,
            email: body.email,
            password: body.password,
            role: requestedRole,
          });
          await persistSystem();
          return created;
        });
        return sendJson(res, 201, { member });
      }
      if (method === 'PUT' && (
        (pathname.startsWith('/api/members/') && pathname.endsWith('/permissions') && pathname.split('/').length === 5)
        || (pathname.startsWith('/api/project/members/') && pathname.endsWith('/permissions') && pathname.split('/').length === 6)
      )) {
        requirePermission(session, 'rbac.manage');
        const parts = pathname.split('/');
        const targetUserId = decodeURIComponent(parts[parts.length - 2] || '');
        const body = await readJsonBody(req);
        const rawPerms = body?.permissionsJson ?? body?.permissions_json ?? body?.permissions;
        const cleanPerms = validatePermissionsJson(rawPerms);
        const updated = await withTenantLock(session.tenantId, async () => {
          if (typeof auth.updateMemberPermissions === 'function') {
            const r = await auth.updateMemberPermissions({
              ownerToken: token,
              targetUserId,
              permissionsJson: cleanPerms,
            });
            await persistSystem();
            return r;
          }
          if (typeof storage.updateMemberPermissions === 'function') {
            return storage.updateMemberPermissions(session.tenantId, session.userId, targetUserId, cleanPerms);
          }
          const err = new Error('UNSUPPORTED_OPERATION');
          err.statusCode = 501;
          throw err;
        });
        return sendJson(res, 200, updated);
      }

      // 2. مسارات لوحة الإدارة (محمية بدور admin حصراً — بدون تكرار verifySession)
      if (pathname.startsWith('/api/admin/')) {
        requireAdmin(session);
        if (method === 'GET' && pathname === '/api/admin/dashboard') {
          const dash = subs.getAdminDashboard(token, undefined, { skipAuthCheck: true });
          const subPage = paginate(dash.subscriptions || [], url.searchParams);
          const payPage = paginate(dash.payments || [], url.searchParams);
          const audPage = paginate(dash.auditLogs || [], url.searchParams);
          return sendJson(res, 200, {
            ...dash,
            subscriptions: subPage.items,
            payments: payPage.items,
            auditLogs: audPage.items,
            pagination: { page: subPage.page, limit: subPage.limit, totalSubscriptions: subPage.total, hasMore: subPage.hasMore },
          });
        }
        if (method === 'POST' && pathname === '/api/admin/subscriptions') {
          const body = await readJsonBody(req);
          const created = subs.createSubscription({
            adminToken: token,
            tenantId: body.tenantId || generateUUID(),
            projectName: body.projectName,
            phone: body.phone || '',
            plan: body.plan || 'full',
            days: body.days || 30,
            paymentMethod: body.paymentMethod || 'موبي كاش',
            skipAuthCheck: true,
          });
          await persistSystem();
          return sendJson(res, 201, { subscription: created });
        }
        if (method === 'POST' && pathname === '/api/admin/subscriptions/renew') {
          const body = await readJsonBody(req);
          const updated = await mutateSystem(() => subs.renewSubscription(token, body.tenantId, {
            days: body.days || 30,
            paymentMethod: body.paymentMethod || 'موبي كاش',
            amount: body.amount,
            idempotencyKey: body.idempotencyKey || req.headers['idempotency-key'] || '',
            skipAuthCheck: true,
          }));
          return sendJson(res, 200, { subscription: updated });
        }
        if (method === 'PATCH' && pathname.startsWith('/api/admin/subscriptions/') && pathname.endsWith('/status')) {
          const tenantId = pathname.split('/')[4];
          const body = await readJsonBody(req);
          const updated = subs.setSubscriptionStatus(token, tenantId, body.status, { skipAuthCheck: true });
          await persistSystem();
          return sendJson(res, 200, { subscription: updated });
        }
        if (method === 'PATCH' && pathname.startsWith('/api/admin/subscriptions/') && pathname.endsWith('/plan')) {
          const tenantId = pathname.split('/')[4];
          const body = await readJsonBody(req);
          const updated = subs.changePlan(token, tenantId, body.plan, { skipAuthCheck: true });
          await persistSystem();
          return sendJson(res, 200, { subscription: updated });
        }
        if (method === 'GET' && pathname === '/api/admin/vouchers') {
          const statusFilter = url.searchParams.get('status');
          const list = statusFilter ? subs.vouchers.filter((v) => v.status === statusFilter) : subs.vouchers;
          const page = paginate(list, url.searchParams);
          return sendJson(res, 200, { vouchers: page.items, total: page.total, page: page.page, hasMore: page.hasMore });
        }
        if (method === 'POST' && pathname === '/api/admin/vouchers') {
          const body = await readJsonBody(req);
          const created = subs.generateVouchers(token, {
            plan: body.plan || 'full',
            days: body.days || 30,
            count: body.count || 1,
            price: body.price,
            note: body.note || '',
            skipAuthCheck: true,
          });
          await persistSystem();
          return sendJson(res, 201, { vouchers: created });
        }
        if (method === 'DELETE' && pathname.startsWith('/api/admin/vouchers/')) {
          const code = decodeURIComponent(pathname.slice('/api/admin/vouchers/'.length));
          const revoked = subs.revokeVoucher(token, code, { skipAuthCheck: true });
          await persistSystem();
          return sendJson(res, 200, { voucher: revoked });
        }
        if (method === 'GET' && pathname === '/api/admin/announcements') {
          return sendJson(res, 200, { announcements: subs.announcements });
        }
        if (method === 'POST' && pathname === '/api/admin/announcements') {
          const body = await readJsonBody(req);
          const ann = subs.createAnnouncement(token, {
            title: body.title,
            body: body.body || '',
            tone: body.tone || 'info',
            active: body.active !== false,
            skipAuthCheck: true,
          });
          await persistSystem();
          return sendJson(res, 201, { announcement: ann });
        }
        if (method === 'PATCH' && pathname.startsWith('/api/admin/announcements/')) {
          const id = pathname.split('/')[4];
          const body = await readJsonBody(req);
          const ann = subs.toggleAnnouncement(token, id, body.active, { skipAuthCheck: true });
          await persistSystem();
          return sendJson(res, 200, { announcement: ann });
        }
        if (method === 'GET' && pathname === '/api/admin/plans') {
          return sendJson(res, 200, { plans: subs.listPlans(), paymentGateway: paymentGateway.getStatus() });
        }
        if (method === 'PUT' && pathname.startsWith('/api/admin/plans/')) {
          const planId = decodeURIComponent(pathname.slice('/api/admin/plans/'.length));
          const body = await readJsonBody(req);
          const plan = await mutateSystem(() => subs.upsertPlanConfig(token, planId, body || {}, { skipAuthCheck: true }));
          return sendJson(res, 200, { plan });
        }
        if (method === 'GET' && pathname === '/api/admin/payment-requests') {
          const statusFilter = url.searchParams.get('status') || '';
          const list = statusFilter ? subs.manualPaymentRequests.filter((r) => r.status === statusFilter) : subs.manualPaymentRequests;
          return sendJson(res, 200, { requests: list, paymentGateway: paymentGateway.getStatus() });
        }
        if (method === 'POST' && pathname.startsWith('/api/admin/payment-requests/') && pathname.endsWith('/verify')) {
          const reqId = pathname.split('/')[4];
          const body = await readJsonBody(req);
          const result = await mutateSystem(() => subs.verifyManualPaymentRequest(token, reqId, {
            decision: body.decision || 'approve',
            adminNote: body.adminNote || '',
            skipAuthCheck: true,
          }));
          return sendJson(res, 200, result);
        }
        if (method === 'GET' && pathname === '/api/admin/saas-metrics') {
          const snapshots = [];
          for (const sub of subs.subscriptions.values()) {
            const st = tenantStates.get(sub.tenantId) || (await storage.loadTenantState(sub.tenantId).catch(() => null));
            snapshots.push({ tenantId: sub.tenantId, projectName: sub.projectName, state: st || {} });
          }
          const metricsBundle = await mutateSystem(() => subs.computeSaaSMetrics(snapshots));
          return sendJson(res, 200, {
            ...metricsBundle,
            paymentGateway: paymentGateway.getStatus(),
          });
        }
        return sendJson(res, 404, { error: 'مسار الإدارة غير موجود' });
      }

      // 3. التحقق من الاشتراك على الخادم + تفعيل كود اشتراك + إعلانات المنصة
      if (method === 'POST' && pathname === '/api/subscription/redeem') {
        const body = await readJsonBody(req);
        const result = await mutateSystem(() => subs.redeemVoucher(session.tenantId, body.code, { projectName: session.projectName || '' }));
        return sendJson(res, 200, result);
      }
      if (method === 'GET' && pathname === '/api/announcements/active') {
        return sendJson(res, 200, { announcements: subs.getActiveAnnouncements() });
      }
      const subCheck = subs.verifySubscription(session.tenantId);
      if (method === 'GET' && pathname === '/api/subscription/status') {
        return sendJson(res, 200, { ...subCheck, paymentGateway: paymentGateway.getStatus() });
      }
      if (method === 'GET' && pathname === '/api/subscription/payments') {
        return sendJson(res, 200, subs.getTenantPayments(session.tenantId));
      }
      if (method === 'POST' && pathname === '/api/subscription/payment-requests') {
        requireOwner(session);
        const body = await readJsonBody(req);
        const result = await mutateSystem(() => subs.submitManualPaymentRequest(session.tenantId, {
          ...body,
          idempotencyKey: body.idempotencyKey || req.headers['idempotency-key'] || '',
        }));
        return sendJson(res, 201, result);
      }
      if (method === 'POST' && pathname === '/api/subscription/cancel') {
        requireOwner(session);
        const body = await readJsonBody(req);
        const result = await mutateSystem(() => subs.requestCancellation(session.tenantId, body || {}));
        return sendJson(res, 200, result);
      }
      if (method === 'GET' && pathname === '/api/backup/export') {
        requireOwner(session);
        const state = await getOrCreateTenantState(session.tenantId, session.projectName || 'مشروعي', session.userId);
        const backup = exportFullBackup(state);
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="mashroui-backup-${session.tenantId}.json"`,
        });
        return res.end(backup);
      }
      if (PLATFORM_ADMIN_ROLES.has(String(session.role || '').trim().toLowerCase())) {
        const err = new Error('مدير المنصة معزول تماماً عن بيانات وعمليات المشاريع');
        err.code = 'ERR_PLATFORM_ADMIN_TENANT_DENIED';
        err.statusCode = 403;
        throw err;
      }
      if (!subCheck.valid) {
        return sendJson(res, 402, {
          error: subCheck.reason,
          subscriptionStatus: subCheck.status,
          dataPreserved: true,
          exportAllowed: true,
        });
      }

      // فحص مفتاح منع التكرار (Idempotency-Key)
      const idemKey = req.headers['idempotency-key'];
      const scopedIdemKey = idemKey ? `${session.tenantId}:${method}:${pathname}:${idemKey}` : null;
      const cachedIdem = getIdempotency(scopedIdemKey);
      if (cachedIdem !== undefined) {
        return sendJson(res, 200, cachedIdem);
      }

      const tid = session.tenantId;
      const pName = session.projectName || 'مشروعي';
      const uid = session.userId;
      const mutateTenant = async (fn, opts) => {
        const out = await withTenantMutation(tid, pName, uid, fn, opts);
        invalidateTenantSearchIndex(tid);
        return out;
      };

      // 4. لقطة المشروع + مركز القيادة + مستشار مشروعي
      if (method === 'GET' && pathname === '/api/project/state') {
        const state = await getOrCreateTenantState(tid, pName, uid);
        return sendJson(res, 200, { state });
      }
      if (method === 'PUT' && pathname === '/api/project/settings') {
        requireOwner(session);
        const body = await readJsonBody(req);
        const state = await mutateTenant(async (s) => {
          if (typeof body.storeName === 'string') s.storeName = body.storeName.trim() || s.storeName;
          if (typeof body.storePhone === 'string') s.storePhone = body.storePhone.trim();
          if (typeof body.advancedMode === 'boolean') s.advancedMode = body.advancedMode;
          if (typeof body.onboardingCompleted === 'boolean') s.onboardingCompleted = body.onboardingCompleted;
          if (typeof body.storeSlug === 'string' && body.storeSlug.trim()) {
            subs.assertFeatureEnabled(tid, 'storefront');
            const nextSlug = sanitizeStoreSlug(body.storeSlug);
            if (!nextSlug) {
              const err = new Error('رابط المتجر غير صالح (استخدم أحرفاً إنجليزية وأرقاماً وشرطة فقط)');
              err.statusCode = 400;
              throw err;
            }
            if (nextSlug !== 'my-home-store' && nextSlug !== sanitizeStoreSlug(s.storeSlug)) {
              const ownerTid = await findTenantIdBySlugCached(nextSlug);
              if (ownerTid && ownerTid !== tid) {
                const err = new Error('رابط المتجر مستخدم بالفعل لمشروع آخر، يرجى اختيار رابط مختلف');
                err.statusCode = 409;
                throw err;
              }
            }
            s.storeSlug = nextSlug;
          } else if (typeof body.storeSlug === 'string') {
            s.storeSlug = '';
          }
          if (body.storeEnabled === true) subs.assertFeatureEnabled(tid, 'storefront');
          if (Array.isArray(body.branches)) {
            if (body.branches.length > 0) {
              subs.assertPlanLimit(tid, 'maxBranches', 0, { increment: body.branches.length });
            }
            s.branches = body.branches;
          }
          if (typeof body.storeDescription === 'string') s.storeDescription = body.storeDescription.trim();
          if (typeof body.stage === 'string') { s.selectedTrack = body.stage; s.stage = body.stage; }
          if (typeof body.category === 'string') s.selectedCategory = body.category;
          if (typeof body.darkMode === 'boolean') s.darkMode = body.darkMode;
          if (['emerald', 'violet', 'cloud'].includes(body.uiTheme)) s.uiTheme = body.uiTheme;
          if (typeof body.doctorCase === 'string') s.doctorCase = body.doctorCase;
          if (typeof body.tplFilter === 'string') s.tplFilter = body.tplFilter;
          if (typeof body.tplBrand === 'string') s.tplBrand = body.tplBrand;
          if (typeof body.tplProduct === 'string') s.tplProduct = body.tplProduct;
          if (body.activeChallengeLevel != null) s.activeChallengeLevel = Number(body.activeChallengeLevel) || 1;
          if (typeof body.demoUnlockAll === 'boolean') s.demoUnlockAll = body.demoUnlockAll;
          if (typeof body.refundDeliveryOnReturn === 'boolean') s.refundDeliveryOnReturn = body.refundDeliveryOnReturn;
          if (['food', 'fashion', 'preorder', 'gifts', 'services', 'repairs', 'custom'].includes(body.businessSector)) s.businessSector = body.businessSector;
          if (body.fxRates && typeof body.fxRates === 'object') {
            const curFx = s.fxRates || { USD: 5.5, EUR: 5.95, TRY: 0.16 };
            s.fxRates = {
              USD: Number(body.fxRates.USD) > 0 ? roundLYD(Number(body.fxRates.USD), 3) : curFx.USD,
              EUR: Number(body.fxRates.EUR) > 0 ? roundLYD(Number(body.fxRates.EUR), 3) : curFx.EUR,
              TRY: Number(body.fxRates.TRY) > 0 ? roundLYD(Number(body.fxRates.TRY), 3) : curFx.TRY,
            };
          }
          if (body.storeDeliveryFee != null && Number.isFinite(Number(body.storeDeliveryFee))) s.storeDeliveryFee = roundLYD(clampNonNegative(body.storeDeliveryFee), 3);
          if (typeof body.storeReturnPolicy === 'string') s.storeReturnPolicy = body.storeReturnPolicy.trim().slice(0, 400);
          if (Array.isArray(body.storePaymentMethods)) s.storePaymentMethods = body.storePaymentMethods.map((m) => String(m).trim()).filter(Boolean).slice(0, 10);
          if (body.academy && typeof body.academy === 'object') s.academy = body.academy;
          if (body.trainer && typeof body.trainer === 'object') s.trainer = body.trainer;
          if (body.completedLevelTasks && typeof body.completedLevelTasks === 'object') s.completedLevelTasks = body.completedLevelTasks;
          if (body.calc && typeof body.calc === 'object') s.calc = body.calc;
          return s;
        });
        return sendJson(res, 200, { ok: true, state });
      }
      if (method === 'GET' && pathname === '/api/command-center') {
        const state = await getOrCreateTenantState(tid, pName, uid);
        return sendJson(res, 200, buildCommandCenterData(state));
      }
      if (method === 'GET' && pathname === '/api/decisions') {
        const result = await mutateTenant((s) => evaluateBusinessDecisions(s, { syncState: true }));
        return sendJson(res, 200, result);
      }
      if (method === 'POST' && pathname === '/api/decisions/action') {
        const body = await readJsonBody(req);
        const decision = await mutateTenant((s) => updateDecisionStatus(s, body));
        return sendJson(res, 200, { decision });
      }
      // STEP 108: الاستشارات المحاسبية والمخزنية الحتمية الموثّقة بالأدلة (الأسئلة الـ 6)
      if (method === 'GET' && pathname === '/api/advisor/questions') {
        const questions = listAdvisorQuestions({ permissions: session.permissions || null, role: session.role });
        return sendJson(res, 200, { questions });
      }
      if (method === 'POST' && pathname === '/api/advisor/query') {
        const body = await readJsonBody(req);
        const key = String(body?.questionKey || '').trim();
        const def = ADVISOR_QUESTION_MAP.get(key);
        if (!def) {
          return sendJson(res, 400, { code: 'UNKNOWN_QUESTION_KEY', error: `مفتاح السؤال الاستشاري غير معروف: ${key || '(فارغ)'}` });
        }
        requirePermission(session, def.requiredPermission);
        const state = await getOrCreateTenantState(tid, pName, uid);
        const result = runAdvisorQuery(state, {
          questionKey: key,
          from: body?.from || null,
          to: body?.to || null,
          branchId: body?.branchId || null,
        });
        return sendJson(res, 200, result);
      }
      if (method === 'GET' && pathname === '/api/advisor/status') {
        const state = await getOrCreateTenantState(tid, pName, uid);
        const planId = subCheck.subscription?.plan || 'trial';
        return sendJson(res, 200, {
          connectionStatus: aiAdapter.getConnectionStatus(),
          quota: getTenantAIQuotaStatus(state, planId, undefined, subs.getPlan(planId)),
        });
      }
      if (method === 'POST' && pathname === '/api/advisor/ask') {
        const body = await readJsonBody(req);
        const planId = subCheck.subscription?.plan || 'trial';
        try {
          const result = await withTenantLock(tid, async () => {
            const state = await _getOrCreateTenantStateUnlocked(tid, pName, uid);
            const ans = await aiAdapter.askWithGrounding({ state, planId, planConfig: subs.getPlan(planId), question: body.question });
            if (ans.usage) {
              await storage.saveTenantState(tid, state);
              setTenantCache(tid, state);
            }
            return ans;
          });
          return sendJson(res, 200, result);
        } catch (aiErr) {
          if (aiErr && aiErr.code === 'AI_QUOTA_EXCEEDED') {
            return sendJson(res, 429, {
              error: aiErr.message,
              code: 'AI_QUOTA_EXCEEDED',
              quota: aiErr.quota,
              fallbackLocal: aiErr.fallbackLocal,
            });
          }
          throw aiErr;
        }
      }

      // 5. المنتجات والوصفات (CRUD + Pagination)
      // التصنيفات الهرمية (حتى 3 طبقات) + محرك المتغيرات Pro (STEP 65)
      if (method === 'GET' && pathname === '/api/categories') {
        const state = await getOrCreateTenantState(tid, pName, uid);
        return sendJson(res, 200, listCategoriesTree(state));
      }
      if (method === 'POST' && pathname === '/api/categories') {
        requireOwner(session);
        const body = await readJsonBody(req);
        const category = await mutateTenant((s) => upsertCategory(s, body));
        return sendJson(res, body?.id ? 200 : 201, { category });
      }
      if (method === 'DELETE' && pathname.startsWith('/api/categories/')) {
        requireOwner(session);
        const catId = decodeURIComponent(pathname.slice('/api/categories/'.length));
        const result = await mutateTenant((s) => deleteCategory(s, catId));
        return sendJson(res, 200, result);
      }
      if (method === 'POST' && pathname === '/api/products/variants/generate') {
        const body = await readJsonBody(req);
        const variants = generateVariantCombinations(body?.attributes || [], {
          basePrice: body?.basePrice || 0,
          baseCost: body?.baseCost || 0,
          existingVariants: Array.isArray(body?.existingVariants) ? body.existingVariants : [],
        });
        return sendJson(res, 200, { variants });
      }
      if (method === 'POST' && pathname.startsWith('/api/products/') && pathname.includes('/variants/') && pathname.endsWith('/adjust-stock')) {
        requirePermission(session, 'inventory.adjust');
        const parts = pathname.split('/');
        const productId = decodeURIComponent(parts[3] || '');
        const variantId = decodeURIComponent(parts[5] || '');
        const body = await readJsonBody(req);
        const result = await mutateTenant((s) => adjustVariantStock(s, { productId, variantId, newQty: body?.newQty, note: body?.note || 'جرد متغير' }));
        return sendJson(res, 200, result);
      }
      if (method === 'GET' && pathname === '/api/variants/movements') {
        requirePermission(session, 'inventory.view');
        const state = await getOrCreateTenantState(tid, pName, uid);
        return sendJson(res, 200, paginate(state.variantMovements || [], url.searchParams));
      }
      // ======================== STEP 97A: بطاقة المتغير ودورة الحجز الـ 6 والراكد/اليتيم ========================
      if (method === 'PATCH' && pathname.startsWith('/api/variants/') && pathname.endsWith('/status') && pathname.split('/').length === 5) {
        requirePermission(session, 'inventory.adjust');
        const variantId = decodeURIComponent(pathname.split('/')[3] || '');
        const body = await readJsonBody(req);
        const result = await mutateTenant((s) => setVariantStatus(s, {
          variantId,
          productId: body?.productId || null,
          isActive: Boolean(body?.isActive),
        }));
        return sendJson(res, 200, result);
      }
      if (method === 'POST' && pathname === '/api/variants/reserve') {
        requirePermission(session, 'inventory.adjust');
        const body = await readJsonBody(req);
        const idemKey = String(body?.idempotencyKey || req.headers['idempotency-key'] || '').trim();
        const result = await mutateTenant((s) => reserveVariantStock(s, {
          variantId: body?.variantId,
          productId: body?.productId || null,
          qty: body?.qty,
          orderId: body?.orderId || null,
          idempotencyKey: idemKey,
          note: body?.note || '',
        }));
        return sendJson(res, 201, result);
      }
      if (method === 'POST' && pathname === '/api/variants/release') {
        requirePermission(session, 'inventory.adjust');
        const body = await readJsonBody(req);
        const idemKey = String(body?.idempotencyKey || req.headers['idempotency-key'] || '').trim();
        const result = await mutateTenant((s) => releaseVariantReservation(s, {
          reservationId: body?.reservationId || null,
          variantId: body?.variantId || null,
          orderId: body?.orderId || null,
          consume: Boolean(body?.consume),
          idempotencyKey: idemKey,
          note: body?.note || '',
        }));
        return sendJson(res, 200, result);
      }
      if (method === 'GET' && (pathname === '/api/variants/health' || pathname === '/api/inventory/stagnant')) {
        requirePermission(session, 'inventory.view');
        const state = await getOrCreateTenantState(tid, pName, uid);
        const stagnantDays = Number(url.searchParams.get('stagnantDays') || 45);
        const orphanThresholdQty = Number(url.searchParams.get('orphanThresholdQty') || 2);
        return sendJson(res, 200, getStagnantItems(state, { stagnantDays, orphanThresholdQty }));
      }
      // ======================== STEP 104: نظام نقاط البيع الاحترافي (/api/pos/*) ========================
      if (pathname.startsWith('/api/pos/')) {
        const posActor = { ...session, userId: uid };
        const headerIdem = String(req.headers['idempotency-key'] || '').trim();

        if (method === 'GET' && pathname === '/api/pos/shifts') {
          requirePermission(session, 'pos.sell');
          const state = await getOrCreateTenantState(tid, pName, uid);
          ensureDefaultBranchAndWarehouse(state);
          const statusFilter = url.searchParams.get('status') || '';
          const branchFilter = url.searchParams.get('branchId') || '';
          let shifts = Array.isArray(state.posShifts) ? state.posShifts : [];
          if (statusFilter) shifts = shifts.filter((s) => s.status === statusFilter);
          if (branchFilter) shifts = shifts.filter((s) => s.branchId === branchFilter);
          const activeShift = (state.posShifts || []).find((s) => s.status === 'open' && s.openedBy === uid) || null;
          return sendJson(res, 200, { shifts, activeShift });
        }
        if (method === 'POST' && pathname === '/api/pos/shifts/open') {
          requirePermission(session, 'pos.shift.open');
          const body = await readJsonBody(req);
          const out = await mutateTenant((s) => openPosShift(s, body || {}, posActor));
          return sendJson(res, 201, out);
        }
        if (method === 'POST' && pathname.startsWith('/api/pos/shifts/') && pathname.endsWith('/cash-event') && pathname.split('/').length === 6) {
          requirePermission(session, 'pos.sell');
          const shiftId = decodeURIComponent(pathname.split('/')[4]);
          const body = await readJsonBody(req);
          const out = await mutateTenant((s) => recordShiftCashIO(s, shiftId, {
            ...(body || {}),
            idempotencyKey: body?.idempotencyKey || headerIdem,
          }, posActor));
          return sendJson(res, 201, out);
        }
        if (method === 'POST' && pathname.startsWith('/api/pos/shifts/') && pathname.endsWith('/close') && pathname.split('/').length === 6) {
          requirePermission(session, 'pos.sell');
          const shiftId = decodeURIComponent(pathname.split('/')[4]);
          const body = await readJsonBody(req);
          const out = await mutateTenant((s) => closePosShift(s, shiftId, body || {}, posActor));
          return sendJson(res, 200, out);
        }
        if (method === 'POST' && pathname.startsWith('/api/pos/shifts/') && pathname.endsWith('/reopen') && pathname.split('/').length === 6) {
          requirePermission(session, 'pos.shift.close_any');
          const shiftId = decodeURIComponent(pathname.split('/')[4]);
          const body = await readJsonBody(req);
          const out = await mutateTenant((s) => reopenPosShift(s, shiftId, body || {}, posActor));
          return sendJson(res, 200, out);
        }
        if (method === 'GET' && (pathname === '/api/pos/held-carts' || pathname === '/api/pos/hold')) {
          requirePermission(session, 'pos.sell');
          const state = await getOrCreateTenantState(tid, pName, uid);
          const heldCarts = listHeldPosCarts(state, { branchId: url.searchParams.get('branchId') || null }, posActor);
          return sendJson(res, 200, { heldCarts });
        }
        if (method === 'POST' && (pathname === '/api/pos/held-carts' || pathname === '/api/pos/hold')) {
          requirePermission(session, 'pos.sell');
          const body = await readJsonBody(req);
          const out = await mutateTenant((s) => holdPosCart(s, body || {}, posActor));
          return sendJson(res, 201, out);
        }
        if (method === 'POST' && (pathname.startsWith('/api/pos/held-carts/') || pathname.startsWith('/api/pos/hold/')) && pathname.endsWith('/resume') && pathname.split('/').length === 6) {
          requirePermission(session, 'pos.sell');
          const cartId = decodeURIComponent(pathname.split('/')[4]);
          const body = await readJsonBody(req).catch(() => ({}));
          const out = await mutateTenant((s) => resumePosCart(s, cartId, posActor, { keep: Boolean(body?.keep) }));
          return sendJson(res, 200, out);
        }
        if (method === 'DELETE' && (pathname.startsWith('/api/pos/held-carts/') || pathname.startsWith('/api/pos/hold/')) && pathname.split('/').length === 5) {
          requirePermission(session, 'pos.sell');
          const cartId = decodeURIComponent(pathname.split('/')[4]);
          const out = await mutateTenant((s) => deleteHeldPosCart(s, cartId, posActor));
          return sendJson(res, 200, out);
        }
        if (method === 'POST' && pathname === '/api/pos/checkout') {
          requirePermission(session, 'pos.sell');
          const body = await readJsonBody(req);
          const out = await mutateTenant((s) => posCheckout(s, {
            ...(body || {}),
            idempotencyKey: body?.idempotencyKey || headerIdem,
          }, posActor));
          return sendJson(res, 200, out);
        }
        if (method === 'POST' && pathname === '/api/pos/exchange') {
          requirePermission(session, 'pos.exchange');
          const body = await readJsonBody(req);
          const out = await mutateTenant((s) => posExchange(s, {
            ...(body || {}),
            idempotencyKey: body?.idempotencyKey || headerIdem,
          }, posActor));
          return sendJson(res, 200, out);
        }
        if (method === 'POST' && pathname === '/api/pos/return') {
          requirePermission(session, 'pos.sell');
          const body = await readJsonBody(req);
          const out = await mutateTenant((s) => posReturn(s, {
            ...(body || {}),
            idempotencyKey: body?.idempotencyKey || headerIdem,
          }, posActor));
          return sendJson(res, 200, out);
        }
        if (method === 'GET' && pathname.startsWith('/api/pos/shifts/') && pathname.endsWith('/invoices') && pathname.split('/').length === 6) {
          requirePermission(session, 'pos.sell');
          const shiftId = decodeURIComponent(pathname.split('/')[4]);
          const state = await getOrCreateTenantState(tid, pName, uid);
          const invoices = (state.invoices || []).filter((inv) => inv.shiftId === shiftId);
          return sendJson(res, 200, { shiftId, invoices });
        }
      }

      // ======================== STEP 98: الباركود Code128 والـ QR الموحّد (/api/barcodes/*, /api/invoices/:id/codes, /api/qr/entity) ========================
      if (method === 'POST' && pathname === '/api/barcodes/generate') {
        requirePermission(session, 'inventory.edit_catalog');
        const body = await readJsonBody(req);
        const result = await mutateTenant((s) => {
          const invId = body?.inventoryItemId ? String(body.inventoryItemId).trim() : null;
          const varId = body?.variantId ? String(body.variantId).trim() : null;
          let code = String(body?.code || '').trim();
          if (!code) {
            const prefix = String(body?.prefix || 'MMB').replace(/[^A-Za-z0-9]/g, '').slice(0, 6) || 'MMB';
            code = `${prefix}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
          }
          // التحقق من التفرد داخل المشروع (409 BARCODE_ALREADY_EXISTS)
          const dupInv = (s.inventory || []).find((i) => i.id !== invId && (String(i.barcode || '').trim().toLowerCase() === code.toLowerCase()));
          let dupVar = null;
          for (const prod of s.menuItems || []) {
            for (const v of prod.variants || []) {
              if (v.id !== varId && String(v.barcode || '').trim().toLowerCase() === code.toLowerCase()) {
                dupVar = v;
                break;
              }
            }
          }
          if (dupInv || dupVar) {
            const err = new Error(`الباركود "${code}" مستخدم مسبقاً لصنف أو متغير آخر`);
            err.code = 'BARCODE_ALREADY_EXISTS';
            err.statusCode = 409;
            throw err;
          }
          const svg = generateCode128Svg(code);
          const qrSvg = generateQrSvg(`SKU:${code}`, { moduleSize: 3, quietZone: 4, ariaLabel: `QR ${code}` });
          let target = null;
          if (invId) {
            const item = (s.inventory || []).find((i) => i.id === invId);
            if (!item) {
              const err = new Error('الصنف المخزني غير موجود');
              err.code = 'INVENTORY_ITEM_NOT_FOUND';
              err.statusCode = 404;
              throw err;
            }
            item.barcode = code;
            target = { type: 'inventory_item', id: item.id, name: item.name, barcode: code };
          } else if (varId) {
            for (const prod of s.menuItems || []) {
              const v = (prod.variants || []).find((x) => x.id === varId);
              if (v) {
                v.barcode = code;
                target = { type: 'variant', id: v.id, productId: prod.id, name: `${prod.name} (${v.label || v.sku || v.id})`, barcode: code };
                break;
              }
            }
            if (!target) {
              const err = new Error('المتغير غير موجود');
              err.code = 'VARIANT_NOT_FOUND';
              err.statusCode = 404;
              throw err;
            }
          }
          return { code, svg, qrSvg, target, ean13: validateEan13(code) };
        });
        return sendJson(res, 201, result);
      }
      if (method === 'GET' && pathname === '/api/barcodes/lookup') {
        requirePermission(session, 'inventory.view');
        const code = String(url.searchParams.get('code') || '').trim();
        if (!code) {
          const err = new Error('معامل code مطلوب للبحث بالباركود');
          err.code = 'INVALID_BARCODE_CHARS';
          err.statusCode = 400;
          throw err;
        }
        const needle = code.toLowerCase();
        const state = await getOrCreateTenantState(tid, pName, uid);

        // 1) صنف مخزني
        const inv = (state.inventory || []).find((i) => [i.barcode, i.sku, i.id].some((x) => String(x || '').trim().toLowerCase() === needle));
        if (inv) {
          return sendJson(res, 200, {
            code: inv.barcode || inv.sku || code,
            targetType: 'inventory_item',
            target: { id: inv.id, name: inv.name, sku: inv.sku || '', barcode: inv.barcode || '', qty: inv.qty, unit: inv.unit },
            svg: generateCode128Svg(inv.barcode || inv.sku || code),
          });
        }
        // 2) متغير منتج
        for (const prod of state.menuItems || []) {
          const v = (prod.variants || []).find((x) => [x.barcode, x.sku, x.id].some((k) => String(k || '').trim().toLowerCase() === needle));
          if (v) {
            return sendJson(res, 200, {
              code: v.barcode || v.sku || code,
              targetType: 'variant',
              target: { id: v.id, productId: prod.id, productName: prod.name, label: v.label || '', sku: v.sku || '', barcode: v.barcode || '', stock: v.stock, price: v.price ?? prod.price },
              svg: generateCode128Svg(v.barcode || v.sku || code),
            });
          }
        }
        // 3) فاتورة
        const invoice = (state.invoices || []).find((f) => [f.invoiceNo, f.id].some((k) => String(k || '').trim().toLowerCase() === needle));
        if (invoice) {
          const codes = buildInvoiceCodesBundle(invoice, {
            storeName: state.settings?.storeName || pName,
            storeSlug: state.settings?.storeSlug || '',
            currency: state.settings?.baseCurrency || 'LYD',
          });
          return sendJson(res, 200, {
            code: codes.invoiceNo,
            targetType: 'invoice',
            target: { id: invoice.id, invoiceNo: invoice.invoiceNo, customerName: invoice.customerName || '', total: invoice.total, status: invoice.status, date: invoice.date },
            svg: codes.barcodeSvg,
            qrSvg: codes.qrSvg,
          });
        }
        // 4) طلبية
        const ord = (state.orders || []).find((o) => [o.orderNo, o.id].some((k) => String(k || '').trim().toLowerCase() === needle));
        if (ord) {
          const bundle = buildEntityQrBundle('order', { orderNo: ord.orderNo || ord.id });
          return sendJson(res, 200, {
            code: bundle.code,
            targetType: 'order',
            target: { id: ord.id, orderNo: ord.orderNo, customerName: ord.customerName || '', total: ord.total, status: ord.status },
            svg: bundle.barcodeSvg,
            qrSvg: bundle.qrSvg,
          });
        }
        // 5) تذكرة صيانة / ضمان
        const rep = (state.repairTickets || []).find((t) => [t.ticketNo, t.serial, t.imei, t.id].some((k) => String(k || '').trim().toLowerCase() === needle));
        if (rep) {
          const bundle = buildEntityQrBundle('repair', { ticketNo: rep.ticketNo || rep.id, serial: rep.serial || rep.imei || '' });
          return sendJson(res, 200, {
            code: bundle.code,
            targetType: 'repair',
            target: { id: rep.id, ticketNo: rep.ticketNo, customerName: rep.customerName || '', deviceModel: rep.deviceModel || '', status: rep.status },
            svg: bundle.barcodeSvg,
            qrSvg: bundle.qrSvg,
          });
        }

        const err = new Error(`لم يُعثر على صنف أو متغير أو فاتورة بالباركود "${code}"`);
        err.code = 'BARCODE_NOT_FOUND';
        err.statusCode = 404;
        throw err;
      }
      if (method === 'GET' && pathname.startsWith('/api/invoices/') && pathname.endsWith('/codes') && pathname.split('/').length === 5) {
        requirePermission(session, 'orders.view');
        const invId = decodeURIComponent(pathname.split('/')[3] || '');
        const state = await getOrCreateTenantState(tid, pName, uid);
        const invoice = (state.invoices || []).find((f) => f.id === invId || f.invoiceNo === invId);
        if (!invoice) {
          const err = new Error('الفاتورة غير موجودة');
          err.code = 'INVOICE_NOT_FOUND';
          err.statusCode = 404;
          throw err;
        }
        const codes = buildInvoiceCodesBundle(invoice, {
          storeName: state.settings?.storeName || pName,
          storeSlug: state.settings?.storeSlug || '',
          currency: state.settings?.baseCurrency || 'LYD',
        });
        return sendJson(res, 200, codes);
      }
      if (method === 'GET' && pathname === '/api/qr/entity') {
        requirePermission(session, 'inventory.view');
        const kind = String(url.searchParams.get('type') || '').trim().toLowerCase();
        const entityId = String(url.searchParams.get('id') || '').trim();
        const state = await getOrCreateTenantState(tid, pName, uid);
        const storeName = state.settings?.storeName || pName || 'المتجر';
        const storeSlug = state.settings?.storeSlug || '';
        const baseUrl = String(url.searchParams.get('baseUrl') || '').trim();

        let bundle;
        if (kind === 'store' || kind === 'booking') {
          bundle = buildEntityQrBundle(kind, { storeName, storeSlug: storeSlug || tid, baseUrl });
        } else if (kind === 'whatsapp') {
          const phone = String(url.searchParams.get('phone') || state.settings?.whatsapp || state.settings?.phone || '').trim();
          bundle = buildEntityQrBundle('whatsapp', { phone, storeName, message: `مرحباً ${storeName}` });
        } else if (kind === 'invoice') {
          const inv = (state.invoices || []).find((f) => f.id === entityId || f.invoiceNo === entityId);
          if (!inv) { const e = new Error('الفاتورة غير موجودة'); e.code = 'INVOICE_NOT_FOUND'; e.statusCode = 404; throw e; }
          bundle = buildEntityQrBundle('invoice', { invoice: inv, storeName, storeSlug, baseUrl, currency: state.settings?.baseCurrency || 'LYD' });
        } else if (kind === 'order') {
          const ord = (state.orders || []).find((o) => o.id === entityId || o.orderNo === entityId);
          if (!ord) { const e = new Error('الطلبية غير موجودة'); e.code = 'ORDER_NOT_FOUND'; e.statusCode = 404; throw e; }
          bundle = buildEntityQrBundle('order', { orderNo: ord.orderNo || ord.id });
        } else if (kind === 'repair') {
          const rep = (state.repairTickets || []).find((t) => t.id === entityId || t.ticketNo === entityId);
          if (!rep) { const e = new Error('تذكرة الصيانة غير موجودة'); e.code = 'REPAIR_NOT_FOUND'; e.statusCode = 404; throw e; }
          bundle = buildEntityQrBundle('repair', { ticketNo: rep.ticketNo || rep.id, serial: rep.serial || rep.imei || '' });
        } else if (kind === 'product') {
          bundle = buildEntityQrBundle('product', { sku: entityId, barcode: entityId, storeSlug, baseUrl, name: entityId });
        } else {
          bundle = buildEntityQrBundle(kind, { id: entityId });
        }
        return sendJson(res, 200, bundle);
      }
      if (method === 'GET' && pathname === '/api/inventory/card') {
        requirePermission(session, 'inventory.view');
        const state = await getOrCreateTenantState(tid, pName, uid);
        const card = getItemMovementCard(state, {
          inventoryItemId: url.searchParams.get('inventoryItemId') || null,
          variantId: url.searchParams.get('variantId') || null,
          productId: url.searchParams.get('productId') || null,
          warehouseId: url.searchParams.get('warehouseId') || null,
          limit: Number(url.searchParams.get('limit') || 50),
          offset: Number(url.searchParams.get('offset') || 0),
        });
        return sendJson(res, 200, card);
      }

      // محرك المواعيد والخدمات الاحترافي Pro (STEP 69)
      if (method === 'GET' && pathname === '/api/appointments/settings') {
        const state = await getOrCreateTenantState(tid, pName, uid);
        return sendJson(res, 200, { settings: normalizeAppointmentSettings(state.appointmentSettings || {}) });
      }
      if (method === 'PUT' && pathname === '/api/appointments/settings') {
        requireOwner(session);
        const body = await readJsonBody(req);
        const settings = await mutateTenant((s) => updateAppointmentSettings(s, body));
        return sendJson(res, 200, { settings });
      }
      if (method === 'GET' && pathname === '/api/appointments/slots') {
        const state = await getOrCreateTenantState(tid, pName, uid);
        const result = computeAvailableSlots(state, {
          date: url.searchParams.get('date') || undefined,
          durationMinutes: Number(url.searchParams.get('durationMinutes')) || null,
          staffId: url.searchParams.get('staffId') || null,
        });
        return sendJson(res, 200, result);
      }
      if (method === 'GET' && pathname === '/api/appointments') {
        const state = await getOrCreateTenantState(tid, pName, uid);
        const items = listAppointments(state, {
          from: url.searchParams.get('from') || null,
          to: url.searchParams.get('to') || null,
          staffId: url.searchParams.get('staffId') || null,
          status: url.searchParams.get('status') || null,
        });
        return sendJson(res, 200, { items, total: items.length, settings: normalizeAppointmentSettings(state.appointmentSettings || {}) });
      }
      if (method === 'POST' && pathname === '/api/appointments') {
        const body = await readJsonBody(req);
        const appointment = await mutateTenant((s) => createAppointment(s, { ...body, source: 'merchant' }));
        return sendJson(res, 201, { appointment });
      }
      if (method === 'PATCH' && pathname.startsWith('/api/appointments/') && pathname.split('/').length === 4) {
        const aptId = decodeURIComponent(pathname.slice('/api/appointments/'.length));
        const body = await readJsonBody(req);
        const appointment = await mutateTenant((s) => updateAppointment(s, aptId, body));
        return sendJson(res, 200, { appointment });
      }
      if (method === 'POST' && pathname.startsWith('/api/appointments/') && pathname.endsWith('/reschedule')) {
        const aptId = decodeURIComponent(pathname.slice('/api/appointments/'.length, -'/reschedule'.length));
        const body = await readJsonBody(req);
        const appointment = await mutateTenant((s) => rescheduleAppointment(s, aptId, body));
        return sendJson(res, 200, { appointment });
      }
      if (method === 'POST' && pathname.startsWith('/api/appointments/') && pathname.endsWith('/status')) {
        const aptId = decodeURIComponent(pathname.slice('/api/appointments/'.length, -'/status'.length));
        const body = await readJsonBody(req);
        const result = await mutateTenant((s) => transitionAppointmentStatus(s, aptId, body));
        return sendJson(res, 200, result);
      }
      if (method === 'POST' && pathname.startsWith('/api/appointments/') && pathname.endsWith('/reminder')) {
        const aptId = decodeURIComponent(pathname.slice('/api/appointments/'.length, -'/reminder'.length));
        const body = await readJsonBody(req);
        const result = await mutateTenant((s) => buildAppointmentWhatsAppReminder(s, aptId, { storeName: body?.storeName || s.projectName, markSent: body?.markSent !== false }));
        return sendJson(res, 200, result);
      }

      // محرك الصيانة والضمان الاحترافي Pro (STEP 72)
      if (method === 'GET' && pathname === '/api/repairs/warranty-check') {
        const state = await getOrCreateTenantState(tid, pName, uid);
        const result = checkWarrantyStatus(state, url.searchParams.get('query') || '');
        return sendJson(res, 200, result);
      }
      if (method === 'GET' && pathname === '/api/repairs') {
        const state = await getOrCreateTenantState(tid, pName, uid);
        const items = listRepairTickets(state, {
          status: url.searchParams.get('status') || null,
          q: url.searchParams.get('q') || '',
        });
        return sendJson(res, 200, { items, total: items.length });
      }
      if (method === 'POST' && pathname === '/api/repairs') {
        const body = await readJsonBody(req);
        const ticket = await mutateTenant((s) => createRepairTicket(s, body));
        return sendJson(res, 201, { ticket });
      }
      if (method === 'PATCH' && pathname.startsWith('/api/repairs/') && pathname.split('/').length === 4) {
        const ticketId = decodeURIComponent(pathname.slice('/api/repairs/'.length));
        const body = await readJsonBody(req);
        const ticket = await mutateTenant((s) => updateRepairTicket(s, ticketId, body));
        return sendJson(res, 200, { ticket });
      }
      if (method === 'POST' && pathname.startsWith('/api/repairs/') && pathname.endsWith('/status')) {
        const ticketId = decodeURIComponent(pathname.slice('/api/repairs/'.length, -'/status'.length));
        const body = await readJsonBody(req);
        const result = await mutateTenant((s) => transitionRepairStatus(s, ticketId, body));
        return sendJson(res, 200, result);
      }
      if (method === 'POST' && pathname.startsWith('/api/repairs/') && pathname.endsWith('/whatsapp')) {
        const ticketId = decodeURIComponent(pathname.slice('/api/repairs/'.length, -'/whatsapp'.length));
        const body = await readJsonBody(req);
        const state = await getOrCreateTenantState(tid, pName, uid);
        const result = buildRepairWhatsAppMessage(state, ticketId, { kind: body?.kind || 'ready', storeName: body?.storeName || state.projectName });
        return sendJson(res, 200, result);
      }

      if (method === 'GET' && pathname === '/api/products') {
        const state = await getOrCreateTenantState(tid, pName, uid);
        return sendJson(res, 200, paginate(state.menuItems, url.searchParams));
      }
      if (method === 'POST' && pathname === '/api/products') {
        const body = await readJsonBody(req);
        const rawImg = body?.img ?? body?.imageUrl;
        validateProductImagePayload(rawImg);
        let finalBody = body;
        if (typeof rawImg === 'string' && rawImg.startsWith('data:image/') && typeof storage.uploadProductImage === 'function') {
          try {
            const publicUrl = await storage.uploadProductImage(tid, rawImg);
            finalBody = { ...body, img: publicUrl, imageUrl: publicUrl };
          } catch (upErr) {
            console.warn('[Storage] Product image upload fallback to inline:', upErr.message);
          }
        }
        const product = await mutateTenant((s) => {
          const isExisting = Boolean(finalBody.id && (s.menuItems || []).some((p) => p.id === finalBody.id));
          if (!isExisting) subs.assertPlanLimit(tid, 'maxProducts', (s.menuItems || []).length);
          subs.assertPlanLimit(tid, 'maxStorageMB', calcStateStorageMB(s, finalBody), { increment: 0 });
          return upsertProduct(s, finalBody);
        });
        if (scopedIdemKey) setIdempotency(scopedIdemKey, { product });
        return sendJson(res, 201, { product });
      }
      if (method === 'PUT' && pathname.startsWith('/api/products/')) {
        const id = pathname.split('/').pop();
        const body = await readJsonBody(req);
        const rawImg = body?.img ?? body?.imageUrl;
        validateProductImagePayload(rawImg);
        let finalBody = { ...body, id };
        if (typeof rawImg === 'string' && rawImg.startsWith('data:image/') && typeof storage.uploadProductImage === 'function') {
          try {
            const publicUrl = await storage.uploadProductImage(tid, rawImg);
            finalBody = { ...body, id, img: publicUrl, imageUrl: publicUrl };
          } catch (upErr) {
            console.warn('[Storage] Product image upload fallback to inline:', upErr.message);
          }
        }
        const product = await mutateTenant((s) => {
          const isExisting = (s.menuItems || []).some((p) => p.id === id);
          if (!isExisting) subs.assertPlanLimit(tid, 'maxProducts', (s.menuItems || []).length);
          return upsertProduct(s, finalBody);
        });
        return sendJson(res, 200, { product });
      }
      if (method === 'DELETE' && pathname.startsWith('/api/products/')) {
        requireOwner(session);
        const id = pathname.split('/').pop();
        const deleted = await mutateTenant((s) => deleteProduct(s, id), { enforceStorageLimit: false });
        return sendJson(res, 200, { deleted });
      }

      // 6. المخزون، الموردون، المشتريات، الجرد، والحركات
      if (method === 'GET' && pathname === '/api/suppliers') {
        requirePermission(session, 'procurement.view');
        const state = await getOrCreateTenantState(tid, pName, uid);
        return sendJson(res, 200, paginate(state.suppliers, url.searchParams));
      }
      if (method === 'POST' && pathname === '/api/suppliers') {
        requirePermission(session, 'procurement.manage_suppliers');
        const body = await readJsonBody(req);
        const name = String(body.name || '').trim();
        if (!name) throw new Error('اسم المورد مطلوب');
        const supplier = await mutateTenant((s) => {
          const rec = {
            id: generateUUID(),
            name,
            phone: String(body.phone || '').trim(),
            city: String(body.city || '').trim(),
            notes: String(body.notes || '').trim(),
            balance: roundLYD(Number(body.balance) || 0, 3),
          };
          s.suppliers = [rec, ...(s.suppliers || [])];
          return rec;
        });
        return sendJson(res, 201, { supplier });
      }
      // STEP 84B: الفروع والمخازن المتعددة والتحويلات المخزنية (Maker-Checker)
      if (method === 'GET' && pathname === '/api/branches') {
        requirePermission(session, 'inventory.view');
        const state = await getOrCreateTenantState(tid, pName, uid);
        ensureDefaultBranchAndWarehouse(state);
        return sendJson(res, 200, { branches: state.branches });
      }
      if (method === 'POST' && pathname === '/api/branches') {
        requirePermission(session, 'branches.manage');
        const body = await readJsonBody(req);
        const branch = await mutateTenant((s) => upsertBranch(s, body || {}));
        return sendJson(res, 201, { branch });
      }
      if (method === 'GET' && pathname === '/api/warehouses') {
        requirePermission(session, 'inventory.view');
        const state = await getOrCreateTenantState(tid, pName, uid);
        ensureDefaultBranchAndWarehouse(state);
        return sendJson(res, 200, { warehouses: state.warehouses, valuation: computeBalanceSheetInventoryValuation(state) });
      }
      if (method === 'POST' && pathname === '/api/warehouses') {
        requirePermission(session, 'branches.manage');
        const body = await readJsonBody(req);
        const warehouse = await mutateTenant((s) => upsertWarehouse(s, body || {}));
        return sendJson(res, 201, { warehouse });
      }
      if (method === 'GET' && pathname.startsWith('/api/warehouses/') && pathname.endsWith('/balances') && pathname.split('/').length === 5) {
        requirePermission(session, 'inventory.view');
        const whId = decodeURIComponent(pathname.split('/')[3] || '');
        const state = await getOrCreateTenantState(tid, pName, uid);
        ensureDefaultBranchAndWarehouse(state);
        const balances = (state.warehouseStockBalances || []).filter((b) => b.warehouseId === whId);
        return sendJson(res, 200, { warehouseId: whId, balances });
      }
      if (method === 'GET' && pathname === '/api/transfers') {
        requirePermission(session, 'inventory.view');
        const state = await getOrCreateTenantState(tid, pName, uid);
        ensureDefaultBranchAndWarehouse(state);
        return sendJson(res, 200, { transfers: state.stockTransfers || [] });
      }
      if (method === 'POST' && pathname === '/api/transfers') {
        requirePermission(session, 'transfers.create');
        const body = await readJsonBody(req);
        const idemKey = String(body?.idempotencyKey || req.headers['idempotency-key'] || '').trim() || null;
        const transfer = await mutateTenant((s) => createStockTransfer(s, { ...body, createdBy: uid, idempotencyKey: idemKey }));
        return sendJson(res, 201, { transfer });
      }
      if (method === 'POST' && pathname.startsWith('/api/transfers/') && pathname.endsWith('/approve') && pathname.split('/').length === 5) {
        requirePermission(session, 'transfers.approve');
        const transferId = decodeURIComponent(pathname.split('/')[3] || '');
        const body = await readJsonBody(req);
        const result = await mutateTenant((s) => approveStockTransfer(s, {
          transferId,
          actorUserId: uid,
          receivedQuantities: body?.receivedQuantities || null,
        }));
        return sendJson(res, 200, result);
      }
      if (method === 'GET' && pathname === '/api/inventory') {
        requirePermission(session, 'inventory.view');
        const state = await getOrCreateTenantState(tid, pName, uid);
        const paged = paginate(state.inventory, url.searchParams);
        return sendJson(res, 200, { ...paged, analytics: getInventoryAnalytics(state) });
      }
      if (method === 'POST' && pathname === '/api/inventory') {
        requirePermission(session, 'inventory.edit_catalog');
        const body = await readJsonBody(req);
        const name = String(body.name || '').trim();
        if (!name) throw new Error('اسم الصنف مطلوب');
        const item = await mutateTenant((s) => {
          const rec = {
            id: generateUUID(),
            supplierId: body.supplierId || null,
            name,
            unit: String(body.unit || 'قطعة'),
            qty: roundLYD(clampNonNegative(body.qty), 4),
            min: roundLYD(clampNonNegative(body.min ?? 5), 4),
            unitCost: roundLYD(clampNonNegative(body.unitCost), 3),
          };
          s.inventory.unshift(rec);
          return rec;
        });
        return sendJson(res, 201, { item });
      }
      if (method === 'POST' && pathname === '/api/inventory/purchases') {
        requirePermission(session, 'inventory.receive');
        const body = await readJsonBody(req);
        const po = await mutateTenant((s) => {
          const rec = recordPurchase(s, body);
          if (rec.totalCost > 0) {
            recordExpense(s, { title: `مشتريات مخزون: ${rec.itemName}`, amount: rec.totalCost, category: 'مواد خام', isInventoryPurchase: true, date: rec.date });
          }
          return rec;
        });
        return sendJson(res, 201, { purchase: po });
      }
      if (method === 'POST' && pathname === '/api/inventory/audit') {
        requirePermission(session, 'audit.count');
        const body = await readJsonBody(req);
        const resAudit = await mutateTenant((s) => performStockAudit(s, body.inventoryItemId, body.countedQty, body.note));
        return sendJson(res, 200, resAudit);
      }
      // ======================== STEP 95: جلسات الجرد المخزني الاحترافي (/api/stock-audits*) ========================
      if (method === 'GET' && pathname === '/api/stock-audits') {
        requirePermission(session, 'inventory.view');
        const state = await getOrCreateTenantState(tid, pName, uid);
        ensureDefaultBranchAndWarehouse(state);
        const whFilter = url.searchParams.get('warehouseId') || '';
        const statusFilter = url.searchParams.get('status') || '';
        let sessions = Array.isArray(state.stockAuditSessions) ? state.stockAuditSessions : [];
        if (whFilter) sessions = sessions.filter((s) => s.warehouseId === whFilter);
        if (statusFilter) sessions = sessions.filter((s) => s.status === statusFilter);
        return sendJson(res, 200, { sessions });
      }
      if (method === 'POST' && pathname === '/api/stock-audits') {
        requirePermission(session, 'audit.count');
        const body = await readJsonBody(req);
        const created = await mutateTenant((s) => {
          const auditSession = createAuditSession(s, {
            warehouseId: body?.warehouseId || null,
            scopeType: body?.scopeType || 'full',
            categoryFilter: body?.categoryFilter || null,
            targetItemIds: body?.targetItemIds || [],
            targetVariantIds: body?.targetVariantIds || [],
            blindCount: Boolean(body?.blindCount),
            movementPolicy: body?.movementPolicy || null,
            note: body?.note || '',
            actorUserId: uid,
            projectId: tid,
          });
          if (body?.startImmediately === true) {
            const snap = createAuditSnapshot(s, auditSession.id, {
              movementPolicy: body?.movementPolicy || null,
              actorUserId: uid,
            });
            return { session: snap.session, lines: snap.lines, snapshotStockRevision: snap.snapshotStockRevision };
          }
          return { session: auditSession };
        });
        return sendJson(res, 201, created);
      }
      if (method === 'GET' && pathname.startsWith('/api/stock-audits/') && pathname.split('/').length === 4) {
        requirePermission(session, 'inventory.view');
        const auditId = decodeURIComponent(pathname.split('/')[3] || '');
        const state = await getOrCreateTenantState(tid, pName, uid);
        let canViewSystemQty = false;
        try {
          requirePermission(session, 'audit.approve');
          canViewSystemQty = true;
        } catch {
          canViewSystemQty = false;
        }
        const auditSession = (state.stockAuditSessions || []).find((s) => s.id === auditId);
        if (!auditSession) {
          const err = new Error('جلسة الجرد غير موجودة');
          err.code = 'AUDIT_SESSION_NOT_FOUND';
          err.statusCode = 404;
          throw err;
        }
        const summary = getAuditSessionView(state, auditId, { canViewSystemQty });
        return sendJson(res, 200, { session: auditSession, summary });
      }
      if (method === 'PATCH' && pathname.startsWith('/api/stock-audits/') && pathname.split('/').length === 4) {
        requirePermission(session, 'audit.count');
        const auditId = decodeURIComponent(pathname.split('/')[3] || '');
        const body = await readJsonBody(req);
        const updated = await mutateTenant((s) => updateAuditSessionMeta(s, auditId, body || {}));
        return sendJson(res, 200, { session: updated });
      }
      if (method === 'POST' && pathname.startsWith('/api/stock-audits/') && pathname.endsWith('/start') && pathname.split('/').length === 5) {
        requirePermission(session, 'audit.count');
        const auditId = decodeURIComponent(pathname.split('/')[3] || '');
        const body = await readJsonBody(req);
        const snap = await mutateTenant((s) => createAuditSnapshot(s, auditId, {
          movementPolicy: body?.movementPolicy || null,
          actorUserId: uid,
        }));
        return sendJson(res, 200, snap);
      }
      if (method === 'PUT' && pathname.startsWith('/api/stock-audits/') && pathname.includes('/lines/') && pathname.split('/').length === 6) {
        requirePermission(session, 'audit.count');
        const parts = pathname.split('/');
        const auditId = decodeURIComponent(parts[3] || '');
        const lineId = decodeURIComponent(parts[5] || '');
        const body = await readJsonBody(req);
        const idemKey = String(body?.idempotencyKey || req.headers['idempotency-key'] || '').trim() || null;
        const result = await mutateTenant((s) => {
          s._auditCountIdemKeys = Array.isArray(s._auditCountIdemKeys) ? s._auditCountIdemKeys : [];
          if (idemKey && s._auditCountIdemKeys.includes(`${auditId}:${idemKey}`)) {
            const existingLine = (s.stockAuditLines || []).find((l) => l.sessionId === auditId && l.id === lineId);
            return { skipped: true, line: existingLine || null };
          }
          let line;
          if (body?.recountRequested === true) {
            line = flagLineForRecount(s, auditId, lineId, { reason: body?.reason || body?.note || '', actorUserId: uid });
          } else {
            line = recordCountLine(s, auditId, {
              lineId,
              countedQty: body?.countedQty,
              mode: body?.mode || 'set',
              note: body?.note || '',
              actorUserId: uid,
            });
          }
          if (idemKey) {
            s._auditCountIdemKeys.push(`${auditId}:${idemKey}`);
            if (s._auditCountIdemKeys.length > 500) s._auditCountIdemKeys = s._auditCountIdemKeys.slice(-500);
          }
          return { skipped: false, line };
        });
        return sendJson(res, 200, result);
      }
      if (method === 'POST' && pathname.startsWith('/api/stock-audits/') && pathname.endsWith('/count') && pathname.split('/').length === 5) {
        requirePermission(session, 'audit.count');
        const auditId = decodeURIComponent(pathname.split('/')[3] || '');
        const body = await readJsonBody(req);
        const idemKey = String(body?.idempotencyKey || req.headers['idempotency-key'] || '').trim() || null;
        const result = await mutateTenant((s) => {
          s._auditCountIdemKeys = Array.isArray(s._auditCountIdemKeys) ? s._auditCountIdemKeys : [];
          if (idemKey && s._auditCountIdemKeys.includes(`${auditId}:${idemKey}`)) {
            return { skipped: true };
          }
          const line = recordCountLine(s, auditId, {
            lineId: body?.lineId || null,
            inventoryItemId: body?.inventoryItemId || null,
            variantId: body?.variantId || null,
            barcode: body?.barcode || null,
            sku: body?.sku || null,
            countedQty: body?.countedQty,
            mode: body?.mode || 'set',
            note: body?.note || '',
            actorUserId: uid,
          });
          if (idemKey) {
            s._auditCountIdemKeys.push(`${auditId}:${idemKey}`);
            if (s._auditCountIdemKeys.length > 500) s._auditCountIdemKeys = s._auditCountIdemKeys.slice(-500);
          }
          return { skipped: false, line };
        });
        return sendJson(res, 200, result);
      }
      if (method === 'POST' && pathname.startsWith('/api/stock-audits/') && (pathname.endsWith('/submit-review') || pathname.endsWith('/review')) && pathname.split('/').length === 5) {
        requirePermission(session, 'audit.count');
        const auditId = decodeURIComponent(pathname.split('/')[3] || '');
        const summary = await mutateTenant((s) => finalizeAuditReview(s, auditId, { actorUserId: uid }));
        return sendJson(res, 200, { summary });
      }
      if (method === 'POST' && pathname.startsWith('/api/stock-audits/') && pathname.endsWith('/refresh-snapshot') && pathname.split('/').length === 5) {
        requirePermission(session, 'audit.count');
        const auditId = decodeURIComponent(pathname.split('/')[3] || '');
        const refreshed = await mutateTenant((s) => {
          const r = reconcileDeltasSinceSnapshot(s, auditId, { actorUserId: uid });
          return { ...r, summary: prepareReviewSummary(s, auditId) };
        });
        return sendJson(res, 200, refreshed);
      }
      if (method === 'POST' && pathname.startsWith('/api/stock-audits/') && pathname.endsWith('/approve') && pathname.split('/').length === 5) {
        requirePermission(session, 'audit.approve');
        const auditId = decodeURIComponent(pathname.split('/')[3] || '');
        const body = await readJsonBody(req);
        const result = await mutateTenant((s) => approveAuditSession(s, auditId, {
          expectedReviewVersion: body?.expectedReviewVersion,
          approverUserId: uid,
          approverRole: session.role,
          quantitiesOnly: Boolean(body?.quantitiesOnly),
          entryDate: body?.entryDate,
        }));
        return sendJson(res, 200, result);
      }
      if (method === 'POST' && pathname.startsWith('/api/stock-audits/') && pathname.endsWith('/post-valuation') && pathname.split('/').length === 5) {
        requirePermission(session, 'audit.approve');
        const auditId = decodeURIComponent(pathname.split('/')[3] || '');
        const body = await readJsonBody(req);
        const result = await mutateTenant((s) => postAuditFinancialValuation(s, auditId, {
          actorUserId: uid,
          entryDate: body?.entryDate,
        }));
        return sendJson(res, 200, result);
      }
      if (method === 'POST' && pathname.startsWith('/api/stock-audits/') && pathname.endsWith('/cancel') && pathname.split('/').length === 5) {
        requirePermission(session, 'audit.count');
        const auditId = decodeURIComponent(pathname.split('/')[3] || '');
        const body = await readJsonBody(req);
        const cancelled = await mutateTenant((s) => cancelAuditSession(s, auditId, {
          reason: body?.reason || '',
          actorUserId: uid,
        }));
        return sendJson(res, 200, { session: cancelled });
      }
      if (method === 'POST' && pathname.startsWith('/api/inventory/') && pathname.endsWith('/adjust') && pathname.split('/').length === 5) {
        requirePermission(session, 'inventory.adjust');
        const itemId = decodeURIComponent(pathname.split('/')[3] || '');
        const body = await readJsonBody(req);
        const qtyDelta = Number(body?.qtyDelta);
        if (!Number.isFinite(qtyDelta) || qtyDelta === 0) {
          const err = new Error('qtyDelta مطلوب ويجب أن يكون رقماً غير صفري');
          err.statusCode = 400;
          throw err;
        }
        const reason = String(body?.reason || body?.note || 'تسوية مخزنية يدوية').trim().slice(0, 160);
        const idemKey = String(body?.idempotencyKey || req.headers['idempotency-key'] || '').trim() || null;
        const resAdj = await mutateTenant((s) => {
          const found = s.inventory.find((i) => i.id === itemId);
          if (!found) {
            const err = new Error('صنف المخزون غير موجود');
            err.statusCode = 404;
            throw err;
          }
          if (idemKey && (s.inventoryMovements || []).some((m) => m.idempotencyKey === idemKey)) {
            const err = new Error('DUPLICATE_IDEMPOTENCY_KEY: مفتاح منع التكرار مستخدم مسبقاً');
            err.code = 'DUPLICATE_IDEMPOTENCY_KEY';
            err.statusCode = 409;
            throw err;
          }
          return recordStockMovement(s, {
            inventoryItemId: itemId,
            type: 'adjustment',
            qtyDelta,
            unitCost: found.unitCost,
            referenceType: 'manual_adjust',
            referenceId: generateUUID(),
            idempotencyKey: idemKey || undefined,
            note: reason,
            strictStockPolicy: true,
          });
        });
        return sendJson(res, 201, { item: resAdj.item, movement: resAdj.movement });
      }
      if (method === 'POST' && pathname.startsWith('/api/inventory/') && pathname.endsWith('/dispose') && pathname.split('/').length === 5) {
        requirePermission(session, 'inventory.dispose');
        const itemId = decodeURIComponent(pathname.split('/')[3] || '');
        const body = await readJsonBody(req);
        const qty = roundLYD(Number(body?.qty), 4);
        if (!Number.isFinite(qty) || qty <= 0) {
          const err = new Error('كمية الإتلاف يجب أن تكون أكبر من صفر');
          err.statusCode = 400;
          throw err;
        }
        const reason = String(body?.reason || body?.note || 'إتلاف مخزون').trim().slice(0, 160);
        const idemKey = String(body?.idempotencyKey || req.headers['idempotency-key'] || '').trim() || null;
        const resDisp = await mutateTenant((s) => {
          const found = s.inventory.find((i) => i.id === itemId);
          if (!found) {
            const err = new Error('صنف المخزون غير موجود');
            err.statusCode = 404;
            throw err;
          }
          if (idemKey && (s.inventoryMovements || []).some((m) => m.idempotencyKey === idemKey)) {
            const err = new Error('DUPLICATE_IDEMPOTENCY_KEY: مفتاح منع التكرار مستخدم مسبقاً');
            err.code = 'DUPLICATE_IDEMPOTENCY_KEY';
            err.statusCode = 409;
            throw err;
          }
          return recordStockMovement(s, {
            inventoryItemId: itemId,
            type: 'dispose_out',
            qtyDelta: -qty,
            unitCost: found.unitCost,
            referenceType: 'dispose',
            referenceId: generateUUID(),
            idempotencyKey: idemKey || undefined,
            note: reason,
            strictStockPolicy: true,
          });
        });
        return sendJson(res, 201, { item: resDisp.item, movement: resDisp.movement });
      }
      if (method === 'PATCH' && pathname.startsWith('/api/inventory/') && pathname.split('/').length === 4) {
        requirePermission(session, 'inventory.edit_catalog');
        const itemId = pathname.split('/')[3];
        const body = await readJsonBody(req);
        if (body && (body.qty !== undefined || body.delta !== undefined)) {
          const err = new Error('DIRECT_QTY_MUTATION_FORBIDDEN: ممنوع تعديل الكمية مباشرة عبر PATCH؛ استخدم /adjust أو /dispose');
          err.code = 'DIRECT_QTY_MUTATION_FORBIDDEN';
          err.statusCode = 400;
          throw err;
        }
        const item = await mutateTenant((s) => {
          const found = s.inventory.find((i) => i.id === itemId);
          if (!found) {
            const err = new Error('صنف المخزون غير موجود');
            err.statusCode = 404;
            throw err;
          }
          if (body.name != null && String(body.name).trim()) found.name = String(body.name).trim();
          if (body.unit != null && String(body.unit).trim()) found.unit = String(body.unit).trim();
          if (body.min != null) found.min = roundLYD(clampNonNegative(body.min), 4);
          if (body.supplierId !== undefined) found.supplierId = body.supplierId || null;
          if (body.unitCost != null) found.unitCost = roundLYD(clampNonNegative(body.unitCost), 3);
          return found;
        });
        return sendJson(res, 200, { item });
      }
      if (method === 'DELETE' && pathname.startsWith('/api/inventory/') && pathname.split('/').length === 4) {
        requirePermission(session, 'inventory.dispose');
        const itemId = pathname.split('/')[3];
        const deleted = await mutateTenant((s) => {
          const before = s.inventory.length;
          s.inventory = s.inventory.filter((i) => i.id !== itemId);
          for (const p of s.menuItems || []) {
            if (Array.isArray(p.recipe)) {
              p.recipe = p.recipe.filter((r) => r.inventoryItemId !== itemId);
            }
          }
          return s.inventory.length < before;
        });
        return sendJson(res, 200, { deleted });
      }
      if (method === 'GET' && pathname === '/api/inventory/movements') {
        requirePermission(session, 'inventory.view');
        const state = await getOrCreateTenantState(tid, pName, uid);
        return sendJson(res, 200, paginate(state.inventoryMovements, url.searchParams));
      }

      // 7. الطلبات (CRUD + تسليم/إلغاء/مرتجع محمية بقفل المشروع الكامل)
      if (method === 'GET' && pathname === '/api/orders') {
        requirePermission(session, 'orders.view');
        const state = await getOrCreateTenantState(tid, pName, uid);
        return sendJson(res, 200, paginate(state.bookings, url.searchParams));
      }
      if (method === 'POST' && pathname === '/api/orders') {
        requirePermission(session, 'orders.create');
        const body = await readJsonBody(req);
        const order = await mutateTenant((s) => {
          subs.assertPlanLimit(tid, 'maxMonthlyOperations', countCurrentMonthOps(s));
          const created = createOrder(s, body);
          if (created && !created.createdAt) created.createdAt = new Date().toISOString();
          return created;
        });
        if (scopedIdemKey) setIdempotency(scopedIdemKey, { order });
        return sendJson(res, 201, { order });
      }
      if (method === 'PATCH' && pathname.startsWith('/api/orders/') && pathname.split('/').length === 4) {
        requirePermission(session, 'orders.manage');
        const orderId = pathname.split('/')[3];
        const body = await readJsonBody(req);
        const order = await mutateTenant((s) => updateOrder(s, orderId, body));
        return sendJson(res, 200, { order });
      }
      if (method === 'DELETE' && pathname.startsWith('/api/orders/') && pathname.split('/').length === 4) {
        requireOwner(session);
        const orderId = pathname.split('/')[3];
        const deleted = await mutateTenant((s) => {
          const target = (s.bookings || []).find((b) => b.id === orderId);
          if (!target) return false;
          if (target.invoiced || target.stockDeducted || (Number(target.paid) || 0) > 0) {
            throw new Error('لا يمكن حذف طلبية مفوترة أو مدفوعة أو مخصومة من المخزون — استخدم الإلغاء أو المرتجع');
          }
          s.bookings = s.bookings.filter((b) => b.id !== orderId);
          s.auditLog = [{ id: generateUUID(), action: 'ORDER_DELETED', entityType: 'order', entityId: orderId, details: `حذف الطلبية ${target.orderNo || orderId}`, actor: session.role, createdAt: new Date().toISOString() }, ...(s.auditLog || [])];
          return true;
        });
        return sendJson(res, 200, { deleted });
      }
      if (method === 'POST' && pathname.startsWith('/api/orders/') && pathname.split('/').length === 5 && pathname.endsWith('/deliver')) {
        requirePermission(session, 'orders.create');
        const orderId = pathname.split('/')[3];
        const body = await readJsonBody(req);
        const result = await mutateTenant((s) => completeOrderDelivery(s, orderId, body));
        if (scopedIdemKey) setIdempotency(scopedIdemKey, result);
        return sendJson(res, 200, result);
      }
      if (method === 'POST' && pathname.startsWith('/api/orders/') && pathname.split('/').length === 5 && pathname.endsWith('/cancel')) {
        requirePermission(session, 'orders.manage');
        const orderId = pathname.split('/')[3];
        const body = await readJsonBody(req);
        const result = await mutateTenant((s) => cancelOrder(s, orderId, body));
        return sendJson(res, 200, result);
      }
      if (method === 'POST' && pathname.startsWith('/api/orders/') && pathname.split('/').length === 5 && pathname.endsWith('/return')) {
        requirePermission(session, 'orders.refund');
        const orderId = pathname.split('/')[3];
        const body = await readJsonBody(req);
        const result = await mutateTenant((s) => returnOrder(s, orderId, body));
        return sendJson(res, 200, result);
      }

      // 8. المالية والمحاسبة (ملخص + فواتير + دفعات + مصاريف + ديون/أصول + تدقيق + CSV)
      if (method === 'GET' && pathname === '/api/operations/intelligence') {
        subs.assertFeatureEnabled(tid, 'advancedReports');
        const state = await getOrCreateTenantState(tid, pName, uid);
        const capParam = url.searchParams.get('dailyCapacity');
        const dailyCapacityUnits = capParam != null && Number(capParam) > 0 ? Number(capParam) : null;
        return sendJson(res, 200, buildOperationsIntelligence(state, { dailyCapacityUnits }));
      }
      if (method === 'POST' && pathname === '/api/inventory/waste') {
        requirePermission(session, 'inventory.dispose');
        const body = await readJsonBody(req);
        const result = await mutateTenant((s) => recordActualWaste(s, body || {}));
        return sendJson(res, 201, { waste: result.movement, item: result.item });
      }
      if (method === 'GET' && pathname === '/api/finance/summary') {
        requirePermission(session, 'reports.finance');
        const state = await getOrCreateTenantState(tid, pName, uid);
        return sendJson(res, 200, computeFinancialSummary(state));
      }
      if (method === 'GET' && pathname === '/api/finance/intelligence') {
        requirePermission(session, 'reports.finance');
        subs.assertFeatureEnabled(tid, 'advancedReports');
        const state = await getOrCreateTenantState(tid, pName, uid);
        const shockParam = url.searchParams.get('shockPct');
        const rawMaterialShockPct = shockParam != null && Number.isFinite(Number(shockParam)) ? Number(shockParam) : 15;
        return sendJson(res, 200, buildFinancialIntelligence(state, { rawMaterialShockPct }));
      }
      if (method === 'POST' && pathname === '/api/finance/simulate-raw-materials') {
        requirePermission(session, 'reports.finance');
        subs.assertFeatureEnabled(tid, 'advancedReports');
        const body = await readJsonBody(req);
        const state = await getOrCreateTenantState(tid, pName, uid);
        return sendJson(res, 200, simulateRawMaterialPriceChange(state, body || {}));
      }
      if (method === 'GET' && pathname === '/api/treasury/summary') {
        requirePermission(session, 'reports.finance');
        const state = await getOrCreateTenantState(tid, pName, uid);
        return sendJson(res, 200, {
          ...computeAccountBalances(state),
          logistics: computeCourierSettlementSummary(state),
          logisticsPartners: state.logisticsPartners || [],
          fxRates: state.fxRates || { USD: 5.5, EUR: 5.95, TRY: 0.16 },
        });
      }
      if (method === 'POST' && pathname === '/api/treasury/transfer') {
        requirePermission(session, 'journal.post');
        const body = await readJsonBody(req);
        const result = await mutateTenant((s) => recordInternalTransfer(s, body));
        return sendJson(res, 201, result);
      }
      if (method === 'GET' && pathname === '/api/treasury/channels') {
        requirePermission(session, 'reports.finance');
        const state = await getOrCreateTenantState(tid, pName, uid);
        return sendJson(res, 200, listPaymentChannels(state));
      }
      if (method === 'POST' && pathname === '/api/treasury/channels') {
        requirePermission(session, 'coa.manage');
        const body = await readJsonBody(req);
        const result = await mutateTenant((s) => addPaymentChannel(s, body || {}));
        return sendJson(res, 201, result);
      }
      if (method === 'PATCH' && pathname.startsWith('/api/treasury/channels/') && pathname.split('/').length === 5) {
        requirePermission(session, 'coa.manage');
        const channelId = decodeURIComponent(pathname.split('/')[4] || '');
        const body = await readJsonBody(req);
        const result = await mutateTenant((s) => updatePaymentChannel(s, channelId, body || {}));
        return sendJson(res, 200, result);
      }
      if (method === 'DELETE' && pathname.startsWith('/api/treasury/channels/') && pathname.split('/').length === 5) {
        requirePermission(session, 'coa.manage');
        const channelId = decodeURIComponent(pathname.split('/')[4] || '');
        const result = await mutateTenant((s) => deletePaymentChannel(s, channelId));
        return sendJson(res, 200, result);
      }
      if (method === 'GET' && pathname === '/api/settings/currencies') {
        requirePermission(session, 'reports.finance');
        const state = await getOrCreateTenantState(tid, pName, uid);
        return sendJson(res, 200, listCurrencies(state));
      }
      if (method === 'POST' && pathname === '/api/settings/currencies') {
        requirePermission(session, 'coa.manage');
        const body = await readJsonBody(req);
        const result = await mutateTenant((s) => upsertCurrency(s, body || {}));
        return sendJson(res, 201, result);
      }
      if (method === 'DELETE' && pathname.startsWith('/api/settings/currencies/') && pathname.split('/').length === 5) {
        requirePermission(session, 'coa.manage');
        const curCode = decodeURIComponent(pathname.split('/')[4] || '');
        const result = await mutateTenant((s) => deleteCurrency(s, curCode));
        return sendJson(res, 200, result);
      }
      if (method === 'PATCH' && pathname === '/api/settings/base-currency') {
        requirePermission(session, 'coa.manage');
        const body = await readJsonBody(req);
        const result = await mutateTenant((s) => setBaseCurrency(s, body?.baseCurrency || body?.code));
        return sendJson(res, 200, result);
      }
      if (method === 'POST' && pathname === '/api/logistics/partners') {
        requirePermission(session, 'logistics.manage_partners');
        const body = await readJsonBody(req);
        const result = await mutateTenant((s) => addLogisticsPartner(s, body));
        return sendJson(res, 201, result);
      }
      if (method === 'GET' && pathname === '/api/logistics/statement') {
        requirePermission(session, 'logistics.view');
        const state = await getOrCreateTenantState(tid, pName, uid);
        const stmt = buildCourierStatement(state, {
          partnerId: url.searchParams.get('partnerId') || null,
          courierName: url.searchParams.get('courierName') || '',
          fromDate: url.searchParams.get('from') || null,
          toDate: url.searchParams.get('to') || null,
        });
        return sendJson(res, 200, stmt);
      }
      if (method === 'GET' && pathname === '/api/logistics/performance') {
        requirePermission(session, 'logistics.view');
        const state = await getOrCreateTenantState(tid, pName, uid);
        return sendJson(res, 200, computeCourierPerformance(state));
      }
      if (method === 'GET' && pathname.startsWith('/api/logistics/partners/') && pathname.endsWith('/statement') && pathname.split('/').length === 6) {
        requirePermission(session, 'logistics.view');
        const partnerId = decodeURIComponent(pathname.split('/')[4] || '');
        const state = await getOrCreateTenantState(tid, pName, uid);
        const stmt = buildCourierStatement(state, {
          partnerId,
          fromDate: url.searchParams.get('from') || null,
          toDate: url.searchParams.get('to') || null,
        });
        return sendJson(res, 200, stmt);
      }
      if (method === 'GET' && pathname.startsWith('/api/logistics/partners/') && pathname.endsWith('/balance') && pathname.split('/').length === 6) {
        requirePermission(session, 'logistics.view');
        const partnerId = decodeURIComponent(pathname.split('/')[4] || '');
        const state = await getOrCreateTenantState(tid, pName, uid);
        const stmt = buildCourierStatement(state, { partnerId });
        return sendJson(res, 200, {
          partnerId: stmt.partnerId,
          courierName: stmt.courierName,
          signedBalanceLYD: stmt.signedBalanceLYD,
          balanceDirection: stmt.balanceDirection,
        });
      }
      if (method === 'POST' && (pathname === '/api/logistics/settle' || pathname === '/api/logistics/settlements')) {
        requirePermission(session, 'logistics.settle');
        const body = await readJsonBody(req);
        const idemKey = String(body?.idempotencyKey || req.headers['idempotency-key'] || '').trim() || null;
        const result = await mutateTenant((s) => settleCourierBalance(s, { ...(body || {}), idempotencyKey: idemKey }));
        return sendJson(res, 201, result);
      }
      if (method === 'GET' && pathname === '/api/crm/return-risk') {
        const state = await getOrCreateTenantState(tid, pName, uid);
        const q = url.searchParams.get('q') || '';
        return sendJson(res, 200, computeCustomerReturnRisk(state, q));
      }
      if (method === 'POST' && pathname === '/api/finance/split-payment') {
        requirePermission(session, 'payments.collect');
        const body = await readJsonBody(req);
        const result = await mutateTenant((s) => recordSplitPayment(s, body));
        return sendJson(res, 201, result);
      }
      if (method === 'GET' && pathname === '/api/procurement/summary') {
        requirePermission(session, 'procurement.view');
        const state = await getOrCreateTenantState(tid, pName, uid);
        return sendJson(res, 200, getSuppliersSummary(state));
      }
      if (method === 'POST' && pathname === '/api/procurement/suppliers') {
        requirePermission(session, 'procurement.manage_suppliers');
        const body = await readJsonBody(req);
        const result = await mutateTenant((s) => upsertSupplier(s, body));
        return sendJson(res, 201, result);
      }
      if (method === 'POST' && pathname === '/api/procurement/invoices') {
        requirePermission(session, 'inventory.receive');
        const body = await readJsonBody(req);
        const normBody = { ...(body || {}) };
        if (!normBody.idempotencyKey && req.headers['idempotency-key']) {
          normBody.idempotencyKey = String(req.headers['idempotency-key']).trim();
        }
        if (Array.isArray(normBody.expenses) && normBody.expenses.length > 0 && normBody.extraExpensesLYD === undefined) {
          normBody.extraExpensesLYD = roundLYD(normBody.expenses.reduce((acc, e) => acc + Math.max(0, Number(e?.amountLYD ?? e?.amount ?? 0)), 0), 3);
        }
        if (normBody.paidAmount === undefined && normBody.paidNow !== undefined) {
          normBody.paidAmount = normBody.paidNow;
        }
        if ((!normBody.totalAmount || Number(normBody.totalAmount) <= 0) && Array.isArray(normBody.items) && normBody.items.length > 0) {
          normBody.totalAmount = roundLYD(normBody.items.reduce((acc, it) => acc + (Number(it?.qty || 0) * Number(it?.unitCost || 0)), 0), 3);
        }
        const result = await mutateTenant((s) => recordPurchaseInvoice(s, normBody));
        return sendJson(res, 201, result);
      }
      if (method === 'POST' && pathname === '/api/procurement/pay') {
        requirePermission(session, 'journal.post');
        const body = await readJsonBody(req);
        const result = await mutateTenant((s) => paySupplierBalance(s, body));
        return sendJson(res, 201, result);
      }
      if (method === 'GET' && pathname === '/api/procurement/statement') {
        requirePermission(session, 'procurement.view');
        const state = await getOrCreateTenantState(tid, pName, uid);
        const stmt = buildSupplierStatement(state, {
          supplierId: url.searchParams.get('supplierId') || null,
          supplierName: url.searchParams.get('supplierName') || '',
          fromDate: url.searchParams.get('from') || null,
          toDate: url.searchParams.get('to') || null,
        });
        return sendJson(res, 200, stmt);
      }
      if (method === 'GET' && pathname.startsWith('/api/suppliers/') && pathname.endsWith('/statement') && pathname.split('/').length === 5) {
        requirePermission(session, 'procurement.view');
        const supplierId = decodeURIComponent(pathname.split('/')[3] || '');
        const state = await getOrCreateTenantState(tid, pName, uid);
        const stmt = buildSupplierStatement(state, {
          supplierId,
          fromDate: url.searchParams.get('from') || null,
          toDate: url.searchParams.get('to') || null,
        });
        return sendJson(res, 200, stmt);
      }
      if (method === 'GET' && pathname === '/api/procurement/price-trends') {
        requirePermission(session, 'procurement.view');
        const state = await getOrCreateTenantState(tid, pName, uid);
        return sendJson(res, 200, analyzeSuppliersAndPriceTrends(state));
      }
      if (method === 'GET' && (pathname === '/api/reports/ap-aging' || pathname === '/api/procurement/ap-aging')) {
        requirePermission(session, 'procurement.view');
        const state = await getOrCreateTenantState(tid, pName, uid);
        return sendJson(res, 200, computePayablesAging(state, { asOfDate: url.searchParams.get('asOf') || undefined }));
      }
      if (method === 'POST' && (pathname === '/api/procurement/returns' || (pathname.startsWith('/api/suppliers/') && pathname.endsWith('/returns') && pathname.split('/').length === 5))) {
        requirePermission(session, 'procurement.return');
        const body = await readJsonBody(req);
        const urlSupplierId = pathname.startsWith('/api/suppliers/') ? decodeURIComponent(pathname.split('/')[3] || '') : null;
        const idemKey = String(body?.idempotencyKey || req.headers['idempotency-key'] || '').trim() || null;
        const result = await mutateTenant((s) => recordSupplierReturn(s, {
          ...(body || {}),
          supplierId: urlSupplierId || body?.supplierId || null,
          idempotencyKey: idemKey,
        }));
        return sendJson(res, 201, result);
      }
      if (method === 'POST' && (pathname === '/api/procurement/advances' || (pathname.startsWith('/api/suppliers/') && pathname.endsWith('/advances') && pathname.split('/').length === 5))) {
        requirePermission(session, 'journal.post');
        const body = await readJsonBody(req);
        const urlSupplierId = pathname.startsWith('/api/suppliers/') ? decodeURIComponent(pathname.split('/')[3] || '') : null;
        const idemKey = String(body?.idempotencyKey || req.headers['idempotency-key'] || '').trim() || null;
        const result = await mutateTenant((s) => recordSupplierAdvance(s, {
          ...(body || {}),
          supplierId: urlSupplierId || body?.supplierId || null,
          idempotencyKey: idemKey,
        }));
        return sendJson(res, 201, result);
      }
      if (method === 'GET' && pathname === '/api/payroll/summary') {
        requirePermission(session, 'payroll.view');
        const state = await getOrCreateTenantState(tid, pName, uid);
        return sendJson(res, 200, getPayrollSummary(state));
      }
      if (method === 'POST' && pathname === '/api/payroll/employees') {
        requirePermission(session, 'payroll.manage');
        const body = await readJsonBody(req);
        const result = await mutateTenant((s) => upsertEmployee(s, body));
        return sendJson(res, 201, result);
      }
      if (method === 'POST' && pathname === '/api/payroll/advances') {
        requirePermission(session, 'payroll.manage');
        const body = await readJsonBody(req);
        const result = await mutateTenant((s) => recordEmployeeAdvance(s, body));
        return sendJson(res, 201, result);
      }
      if (method === 'POST' && pathname === '/api/payroll/salaries') {
        requirePermission(session, 'payroll.manage');
        const body = await readJsonBody(req);
        const result = await mutateTenant((s) => payEmployeeSalary(s, body));
        return sendJson(res, 201, result);
      }
      if (method === 'GET' && (pathname === '/api/reports/bundle' || pathname === '/api/reports/decision-bundle')) {
        requirePermission(session, 'reports.finance');
        if (pathname === '/api/reports/bundle') {
          subs.assertFeatureEnabled(tid, 'advancedReports');
        }
        const state = await getOrCreateTenantState(tid, pName, uid);
        const bundle = buildDecisionReportsBundle(state, {
          fromDate: url.searchParams.get('from') || url.searchParams.get('fromDate') || null,
          toDate: url.searchParams.get('to') || url.searchParams.get('toDate') || null,
          branchId: url.searchParams.get('branchId') || null,
          warehouseId: url.searchParams.get('warehouseId') || null,
          comparePrev: ['1', 'true', 'yes'].includes(String(url.searchParams.get('comparePrev') || '').toLowerCase()),
        });
        return sendJson(res, 200, bundle);
      }
      if (method === 'GET' && pathname === '/api/reports/export') {
        requirePermission(session, 'reports.finance');
        const state = await getOrCreateTenantState(tid, pName, uid);
        const exported = exportDecisionReport(state, {
          key: url.searchParams.get('key') || 'pnl',
          format: url.searchParams.get('format') || 'csv',
          fromDate: url.searchParams.get('from') || url.searchParams.get('fromDate') || null,
          toDate: url.searchParams.get('to') || url.searchParams.get('toDate') || null,
          branchId: url.searchParams.get('branchId') || null,
          warehouseId: url.searchParams.get('warehouseId') || null,
          maxRows: url.searchParams.get('maxRows') ? Number(url.searchParams.get('maxRows')) : 5000,
        });
        if (exported.format === 'csv') {
          res.writeHead(200, {
            'Content-Type': exported.contentType,
            'Content-Disposition': `attachment; filename="${exported.filename}"`,
          });
          res.end(exported.content);
          return;
        }
        return sendJson(res, 200, exported);
      }
      if (method === 'GET' && pathname === '/api/feasibility') {
        subs.assertFeatureEnabled(tid, 'feasibility');
        const state = await getOrCreateTenantState(tid, pName, uid);
        const input = normalizeFeasibilityInput(state.feasibility, state.storeName || pName);
        const calcDefaults = extractPricingCalculatorDefaults(state);
        return sendJson(res, 200, { input, calcDefaults, study: computeFeasibilityStudy(input, state.storeName || pName) });
      }
      if (method === 'POST' && pathname === '/api/feasibility/calculate') {
        subs.assertFeatureEnabled(tid, 'feasibility');
        const body = await readJsonBody(req);
        const shouldSave = body && body.save !== false;
        if (shouldSave) {
          const out = await mutateTenant((s) => {
            const normalized = normalizeFeasibilityInput(body, s.storeName || pName);
            s.feasibility = normalized;
            return { input: normalized, study: computeFeasibilityStudy(normalized, s.storeName || pName) };
          });
          return sendJson(res, 200, out);
        }
        const state = await getOrCreateTenantState(tid, pName, uid);
        const normalized = normalizeFeasibilityInput(body, state.storeName || pName);
        return sendJson(res, 200, { input: normalized, study: computeFeasibilityStudy(normalized, state.storeName || pName) });
      }
      if (method === 'GET' && pathname === '/api/coupons') {
        const state = await getOrCreateTenantState(tid, pName, uid);
        return sendJson(res, 200, { coupons: state.coupons || [] });
      }
      if (method === 'POST' && pathname === '/api/coupons') {
        subs.assertFeatureEnabled(tid, 'storefront');
        const body = await readJsonBody(req);
        const result = await mutateTenant((s) => upsertCoupon(s, body));
        return sendJson(res, 201, result);
      }
      if (method === 'POST' && pathname === '/api/coupons/apply') {
        subs.assertFeatureEnabled(tid, 'storefront');
        const body = await readJsonBody(req);
        const result = await mutateTenant((s) => applyCouponCode(s, body));
        return sendJson(res, 200, result);
      }
      if (method === 'GET' && pathname === '/api/finance/invoices') {
        requirePermission(session, 'orders.view');
        const state = await getOrCreateTenantState(tid, pName, uid);
        return sendJson(res, 200, paginate(state.invoices, url.searchParams));
      }
      // STEP 107: محرك البحث المفهرس الموحّد (HashMap + Arabic Trie + Trigram) ومركز الإشعارات (FIFO Queue)
      if (method === 'GET' && pathname === '/api/search') {
        const q = String(url.searchParams.get('q') || '').trim();
        const limit = Math.max(1, Math.min(50, Number(url.searchParams.get('limit') || 20)));
        const rawTypes = String(url.searchParams.get('types') || '').trim();
        const types = rawTypes ? rawTypes.split(',').map((t) => t.trim()).filter(Boolean) : null;
        const state = await getOrCreateTenantState(tid, pName, uid);
        const engine = getTenantSearchEngine(tid, state);
        const isStaff = String(session.role || '').toLowerCase() === 'staff';
        const allowedTypes = isStaff
          ? new Set(['product', 'variant', 'inventory', 'order', 'customer', 'repair'])
          : new Set(['product', 'variant', 'inventory', 'invoice', 'order', 'supplier', 'customer', 'repair']);
        const t0 = performance.now();
        const hits = engine.search(q, { types, allowedTypes, limit });
        const elapsedMs = Number((performance.now() - t0).toFixed(3));
        return sendJson(res, 200, {
          query: q,
          hits,
          totalIndexed: engine.docs.length,
          elapsedMs,
          structures: ['HashMap', 'ArabicTrie', 'TrigramGIN'],
        });
      }
      if (method === 'GET' && pathname === '/api/notifications') {
        const state = await getOrCreateTenantState(tid, pName, uid);
        const isStaff = String(session.role || '').toLowerCase() === 'staff';
        const notifBundle = buildNotificationsFromState(state, { isStaff });
        return sendJson(res, 200, notifBundle);
      }
      if (method === 'GET' && pathname === '/api/invoices/voucher-context') {
        requirePermission(session, 'invoices.create');
        const state = await getOrCreateTenantState(tid, pName, uid);
        const ctx = getVoucherContext(state, {
          docType: url.searchParams.get('docType') || 'sales',
          customerId: url.searchParams.get('customerId') || null,
          supplierId: url.searchParams.get('supplierId') || null,
          warehouseId: url.searchParams.get('warehouseId') || null,
        });
        return sendJson(res, 200, ctx);
      }
      if (method === 'PATCH' && pathname.startsWith('/api/products/') && pathname.endsWith('/pricing') && pathname.split('/').length === 5) {
        requirePermission(session, 'inventory.adjust');
        const productId = decodeURIComponent(pathname.split('/')[3] || '');
        const body = await readJsonBody(req);
        const updated = await mutateTenant((s) => updateProductUnitPricing(s, productId, body || {}));
        return sendJson(res, 200, updated);
      }
      if (method === 'PUT' && pathname === '/api/project/invoice-prefs') {
        requirePermission(session, 'invoices.create');
        const body = await readJsonBody(req);
        const invoiceUiPrefs = await mutateTenant((s) => saveInvoiceUiPrefs(s, body || {}));
        return sendJson(res, 200, { invoiceUiPrefs });
      }
      if (method === 'POST' && (pathname === '/api/finance/invoices' || pathname === '/api/invoices')) {
        requirePermission(session, 'invoices.create');
        const body = await readJsonBody(req);
        const isProVoucher = Array.isArray(body?.items) && body.items.length > 0;
        const resInv = await mutateTenant((s) => {
          subs.assertPlanLimit(tid, 'maxMonthlyOperations', countCurrentMonthOps(s));
          if (isProVoucher) {
            return issueProSalesVoucher(
              s,
              { ...body, idempotencyKey: body?.idempotencyKey || req.headers['idempotency-key'] || null },
              { id: uid, role: session.role }
            );
          }
          const created = issueInvoice(s, body);
          if (created?.invoice && !created.invoice.createdAt) created.invoice.createdAt = new Date().toISOString();
          return created;
        });
        return sendJson(res, 201, resInv);
      }
      if (method === 'POST' && (pathname === '/api/finance/payments' || pathname === '/api/payments')) {
        requirePermission(session, 'payments.collect');
        const body = await readJsonBody(req);
        const payment = await mutateTenant((s) => recordPayment(s, body));
        return sendJson(res, 201, { payment });
      }
      if (method === 'GET' && pathname === '/api/finance/expenses') {
        requirePermission(session, 'reports.finance');
        const state = await getOrCreateTenantState(tid, pName, uid);
        return sendJson(res, 200, paginate(state.expenses, url.searchParams));
      }
      if (method === 'POST' && pathname === '/api/finance/expenses') {
        requirePermission(session, 'expenses.create');
        const body = await readJsonBody(req);
        const expense = await mutateTenant((s) => recordExpense(s, body));
        return sendJson(res, 201, { expense });
      }
      if (method === 'DELETE' && pathname.startsWith('/api/finance/expenses/') && pathname.split('/').length === 5) {
        requireOwner(session);
        const expId = pathname.split('/')[4];
        const deleted = await mutateTenant((s) => {
          const target = (s.expenses || []).find((e) => e.id === expId);
          if (!target) return false;
          s.expenses = s.expenses.filter((e) => e.id !== expId);
          s.ledger = (s.ledger || []).filter((l) => !(l.referenceType === 'expense' && l.referenceId === expId));
          s.auditLog = [{ id: generateUUID(), action: 'EXPENSE_DELETED', entityType: 'expense', entityId: expId, details: `حذف المصروف ${target.title || expId} (${target.amount})`, actor: session.role, createdAt: new Date().toISOString() }, ...(s.auditLog || [])];
          return true;
        });
        return sendJson(res, 200, { deleted });
      }
      if (method === 'POST' && pathname === '/api/finance/balance-items') {
        requirePermission(session, 'journal.post');
        const body = await readJsonBody(req);
        const item = await mutateTenant((s) => recordDebtOrBalanceItem(s, body));
        return sendJson(res, 201, { item });
      }
      if (method === 'GET' && pathname === '/api/finance/audit-log') {
        requirePermission(session, 'reports.finance');
        const state = await getOrCreateTenantState(tid, pName, uid);
        return sendJson(res, 200, paginate(state.auditLog, url.searchParams));
      }
      // STEP 83C: ميزان المراجعة + دفتر الأستاذ التفصيلي + دليل الحسابات + القيد العكسي + فاتورة أول المدة
      if (method === 'GET' && pathname === '/api/finance/trial-balance') {
        requirePermission(session, 'reports.finance');
        const state = await getOrCreateTenantState(tid, pName, uid);
        const fromDate = url.searchParams.get('from') || null;
        const toDate = url.searchParams.get('to') || null;
        const tb = buildTrialBalance(state, { fromDate, toDate });
        return sendJson(res, 200, { accounts: tb.rows, ...tb });
      }
      if (method === 'GET' && pathname.startsWith('/api/finance/gl/') && pathname.split('/').length === 5) {
        requirePermission(session, 'reports.finance');
        const accountCode = decodeURIComponent(pathname.split('/')[4] || '');
        const state = await getOrCreateTenantState(tid, pName, uid);
        seedDefaultChartOfAccounts(state);
        const account = (state.chartOfAccounts || []).find((a) => a.code === accountCode);
        if (!account) return sendJson(res, 404, { error: 'الحساب غير موجود في الدليل' });
        const entries = (state.ledger || []).filter((e) => e.journalBatchId && e.accountCode === accountCode);
        const totalDebit = roundLYD(entries.reduce((s, e) => s + (Number(e.debitLYD) || 0), 0), 3);
        const totalCredit = roundLYD(entries.reduce((s, e) => s + (Number(e.creditLYD) || 0), 0), 3);
        return sendJson(res, 200, { account, entries, totalDebit, totalCredit, netBalanceLYD: roundLYD(totalDebit - totalCredit, 3) });
      }
      if (method === 'GET' && pathname === '/api/finance/coa') {
        requirePermission(session, 'reports.finance');
        const state = await getOrCreateTenantState(tid, pName, uid);
        seedDefaultChartOfAccounts(state);
        return sendJson(res, 200, { accounts: state.chartOfAccounts, mappings: state.accountMappings || {} });
      }
      if (method === 'POST' && pathname === '/api/finance/coa') {
        requirePermission(session, 'coa.manage');
        const body = await readJsonBody(req);
        const account = await mutateTenant((s) => upsertCoaAccount(s, body || {}));
        return sendJson(res, 201, { account });
      }
      if (method === 'PUT' && pathname === '/api/finance/coa/mappings') {
        requirePermission(session, 'coa.manage');
        const body = await readJsonBody(req);
        const mapping = await mutateTenant((s) => setAccountMapping(s, body?.operationKey, body?.accountCode));
        return sendJson(res, 200, mapping);
      }
      if (method === 'POST' && pathname.startsWith('/api/finance/journals/') && pathname.endsWith('/reverse') && pathname.split('/').length === 6) {
        requirePermission(session, 'journal.reverse');
        const batchId = decodeURIComponent(pathname.split('/')[4] || '');
        const body = await readJsonBody(req);
        const rev = await mutateTenant((s) => reverseJournalBatch(s, { batchId, reason: body?.reason, actorUserId: uid }));
        return sendJson(res, 201, rev);
      }
      // STEP 112: محرك المحاسبة المتكامل (قفل الفترة + FSM + SHA-256 + سندات قبض/صرف FIFO + شجرة الدليل + الجرد + المناديب)
      if (method === 'GET' && pathname === '/api/accounting/settings') {
        requirePermission(session, 'reports.finance');
        const state = await getOrCreateTenantState(tid, pName, uid);
        return sendJson(res, 200, getAccountingSettings(state));
      }
      if (method === 'PUT' && pathname === '/api/accounting/settings') {
        requirePermission(session, 'coa.manage');
        const body = await readJsonBody(req);
        const settings = await mutateTenant((s) => updateAccountingSettings(s, { ...(body || {}), actorUserId: uid }));
        return sendJson(res, 200, settings);
      }
      if (method === 'GET' && pathname === '/api/accounting/coa-tree') {
        requirePermission(session, 'reports.finance');
        const state = await getOrCreateTenantState(tid, pName, uid);
        const fromDate = url.searchParams.get('from') || null;
        const toDate = url.searchParams.get('to') || null;
        const costCenterId = url.searchParams.get('costCenterId') || null;
        return sendJson(res, 200, buildCoaTreeWithBalances(state, { fromDate, toDate, costCenterId }));
      }
      if (method === 'GET' && pathname === '/api/accounting/balances') {
        requirePermission(session, 'reports.finance');
        const state = await getOrCreateTenantState(tid, pName, uid);
        const mode = url.searchParams.get('mode') === 'split' ? 'split' : 'unified';
        const fromDate = url.searchParams.get('from') || null;
        const toDate = url.searchParams.get('to') || null;
        const costCenterId = url.searchParams.get('costCenterId') || null;
        return sendJson(res, 200, computeMultiCurrencyBalances(state, { mode, fromDate, toDate, costCenterId }));
      }
      if (method === 'GET' && pathname === '/api/accounting/journal') {
        requirePermission(session, 'reports.finance');
        const state = await getOrCreateTenantState(tid, pName, uid);
        return sendJson(res, 200, queryJournalBook(state, {
          fromDate: url.searchParams.get('from') || null,
          toDate: url.searchParams.get('to') || null,
          accountCode: url.searchParams.get('accountCode') || null,
          currency: url.searchParams.get('currency') || null,
          costCenterId: url.searchParams.get('costCenterId') || null,
          sourceType: url.searchParams.get('sourceType') || null,
          status: url.searchParams.get('status') || null,
          search: url.searchParams.get('q') || '',
        }));
      }
      if (method === 'POST' && pathname === '/api/accounting/vouchers/receipt') {
        requirePermission(session, 'journal.post');
        const body = await readJsonBody(req);
        const result = await mutateTenant((s) => createReceiptVoucher(s, { ...(body || {}), actorUserId: uid }));
        return sendJson(res, 201, result);
      }
      if (method === 'POST' && pathname === '/api/accounting/vouchers/payment') {
        requirePermission(session, 'journal.post');
        const body = await readJsonBody(req);
        const result = await mutateTenant((s) => createPaymentVoucher(s, { ...(body || {}), actorUserId: uid }));
        return sendJson(res, 201, result);
      }
      if (method === 'POST' && pathname === '/api/accounting/journal/opening') {
        requirePermission(session, 'journal.post');
        const body = await readJsonBody(req);
        const result = await mutateTenant((s) => createOpeningBalancesEntry(s, { ...(body || {}), actorUserId: uid }));
        return sendJson(res, 201, result);
      }
      if (method === 'POST' && pathname === '/api/accounting/journal/manual') {
        requirePermission(session, 'journal.post');
        const body = await readJsonBody(req);
        const result = await mutateTenant((s) => createManualJournalEntry(s, { ...(body || {}), actorUserId: uid }));
        return sendJson(res, 201, result);
      }
      if (method === 'POST' && pathname.startsWith('/api/accounting/journal/') && pathname.endsWith('/reverse') && pathname.split('/').length === 6) {
        requirePermission(session, 'journal.reverse');
        const batchId = decodeURIComponent(pathname.split('/')[4] || '');
        const body = await readJsonBody(req);
        const result = await mutateTenant((s) => reverseAccountingJournal(s, { batchId, reason: body?.reason, reversalDate: body?.reversalDate, actorUserId: uid }));
        return sendJson(res, 201, result);
      }
      if (method === 'POST' && pathname === '/api/inventory/stock-adjustment') {
        requirePermission(session, 'journal.post');
        requirePermission(session, 'inventory.adjust');
        const body = await readJsonBody(req);
        const result = await mutateTenant((s) => createStockAdjustmentVoucher(s, { ...(body || {}), actorUserId: uid }));
        return sendJson(res, 201, result);
      }
      if (method === 'GET' && pathname === '/api/partners/by-kind') {
        requirePermission(session, 'customers.view');
        const state = await getOrCreateTenantState(tid, pName, uid);
        const kind = url.searchParams.get('kind') || null;
        return sendJson(res, 200, { partners: listPartnersByKind(state, kind) });
      }
      if (method === 'POST' && pathname === '/api/partners/extended') {
        requirePermission(session, 'customers.manage');
        const body = await readJsonBody(req);
        const partner = await mutateTenant((s) => upsertExtendedPartner(s, body || {}));
        return sendJson(res, 201, { partner });
      }
      if (method === 'GET' && pathname === '/api/reps/commissions') {
        requirePermission(session, 'reports.finance');
        const state = await getOrCreateTenantState(tid, pName, uid);
        const repId = url.searchParams.get('repId') || null;
        const fromDate = url.searchParams.get('from') || null;
        const toDate = url.searchParams.get('to') || null;
        return sendJson(res, 200, { commissions: computeRepCommissions(state, { repId, fromDate, toDate }) });
      }
      if (method === 'POST' && pathname === '/api/inventory/opening-invoice') {
        requirePermission(session, 'journal.post');
        requirePermission(session, 'inventory.adjust');
        const body = await readJsonBody(req);
        const items = Array.isArray(body?.items) ? body.items : [];
        if (!items.length) {
          const err = new Error('يجب تمرير بند واحد على الأقل في فاتورة أول المدة');
          err.statusCode = 400;
          throw err;
        }
        const idemKey = String(body?.idempotencyKey || req.headers['idempotency-key'] || '').trim() || `open-inv-${Date.now()}`;
        const allowZeroQty = Boolean(body?.allowZeroQty);
        const result = await mutateTenant((s) => {
          let totalOpeningValue = 0;
          const movements = [];
          for (let idx = 0; idx < items.length; idx += 1) {
            const line = items[idx];
            const invId = line?.inventoryItemId || line?.invId;
            const qty = roundLYD(Number(line?.qty), 4);
            const unitFactor = Math.max(1, Number(line?.unitFactor || 1));
            const unitCost = roundLYD(Number(line?.unitCost), 3);
            if (!invId || !Number.isFinite(qty) || qty < 0 || (!allowZeroQty && qty <= 0) || !Number.isFinite(unitCost) || unitCost < 0) {
              const err = new Error(`INVALID_OPENING_LINE: بيانات بند غير صالحة في السطر ${idx + 1}`);
              err.statusCode = 422;
              throw err;
            }
            if (qty === 0 && allowZeroQty) {
              continue;
            }
            const baseQty = roundLYD(qty * unitFactor, 4);
            const baseUnitCost = roundLYD(unitCost / unitFactor, 4);
            const mov = recordStockMovement(s, {
              inventoryItemId: invId,
              type: 'adjustment',
              qtyDelta: baseQty,
              unitCost: baseUnitCost,
              referenceType: 'opening_inventory',
              referenceId: generateUUID(),
              idempotencyKey: `${idemKey}:line:${idx}`,
              note: String(body?.note || 'فاتورة/سند بضاعة أول المدة').trim(),
              strictStockPolicy: false,
            });
            if (mov?.item && baseUnitCost > 0) mov.item.unitCost = baseUnitCost;
            if (mov?.movement) movements.push(mov.movement);
            totalOpeningValue = roundLYD(totalOpeningValue + roundLYD(qty * unitCost, 3), 3);
          }
          const jb = totalOpeningValue > 0
            ? postBalancedJournalBatch(s, {
              entryDate: body?.date || new Date().toISOString().slice(0, 10),
              sourceType: 'opening_inventory',
              description: String(body?.note || 'فاتورة/سند بضاعة أول المدة').trim(),
              idempotencyKey: `jb:${idemKey}`,
              createdBy: uid,
              lines: [
                { accountCode: '1200', debitLYD: totalOpeningValue, title: 'إثبات بضاعة أول المدة' },
                { accountCode: '3190', creditLYD: totalOpeningValue, title: 'الأرصدة الافتتاحية (بضاعة أول المدة)' },
              ],
            })
            : null;
          return { ok: true, totalOpeningValue, totalOpeningValueLYD: totalOpeningValue, movements, journalBatchId: jb?.batch?.id || null };
        });
        return sendJson(res, 201, result);
      }
      if (method === 'GET' && pathname === '/api/finance/export.csv') {
        requirePermission(session, 'reports.finance');
        const state = await getOrCreateTenantState(tid, pName, uid);
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Cache-Control': 'private, no-store',
          ...buildSecurityHeaders(req),
        });
        return res.end(exportFinancialCSV(state));
      }

      // 9. العملاء والتسويق والنسخ الاحتياطي
      if (method === 'PUT' && pathname.startsWith('/api/customers/') && pathname.endsWith('/notes')) {
        const key = decodeURIComponent(pathname.split('/')[3] || '').trim();
        if (!key || FORBIDDEN_KEYS.has(key) || key.length > 180) {
          return sendJson(res, 400, { error: 'معرّف العميل غير صالح' });
        }
        const body = await readJsonBody(req);
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          return sendJson(res, 400, { error: 'بيانات الملاحظة يجب أن تكون كائناً صالحاً' });
        }
        const safePatch = {};
        for (const [k, v] of Object.entries(body)) {
          if (FORBIDDEN_KEYS.has(k)) continue;
          if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || v === null) {
            safePatch[k] = typeof v === 'string' ? v.slice(0, 1000) : v;
          }
        }
        const notes = await mutateTenant((s) => {
          s.crm = s.crm || { notes: {}, done: {}, loyaltyPoints: {}, optIn: {} };
          const cur = Object.prototype.hasOwnProperty.call(s.crm.notes, key) ? s.crm.notes[key] : {};
          s.crm.notes[key] = Object.assign({}, cur, safePatch);
          return s.crm.notes[key];
        });
        return sendJson(res, 200, { ok: true, notes });
      }
      if (method === 'GET' && pathname === '/api/crm/analytics') {
        subs.assertFeatureEnabled(tid, 'advancedReports');
        const state = await getOrCreateTenantState(tid, pName, uid);
        return sendJson(res, 200, buildCustomerRetentionAnalytics(state));
      }
      if (method === 'POST' && pathname === '/api/crm/leads') {
        const body = await readJsonBody(req);
        const lead = await mutateTenant((s) => upsertLead(s, body || {}));
        return sendJson(res, 201, { lead });
      }
      if (method === 'PUT' && pathname === '/api/crm/consent') {
        const body = await readJsonBody(req);
        const consent = await mutateTenant((s) => setMarketingConsent(s, body || {}));
        return sendJson(res, 200, { consent });
      }
      if (method === 'POST' && pathname === '/api/crm/campaigns/prepare') {
        const body = await readJsonBody(req);
        const state = await getOrCreateTenantState(tid, pName, uid);
        return sendJson(res, 200, prepareRetentionCampaign(state, { ...(body || {}), storeName: state.settings?.storeName || pName }));
      }
      if (method === 'GET' && pathname === '/api/customers') {
        const state = await getOrCreateTenantState(tid, pName, uid);
        return sendJson(res, 200, paginate(buildCustomerDirectory(state), url.searchParams));
      }
      if (method === 'GET' && (pathname === '/api/customers/duplicates' || pathname === '/api/crm/duplicates')) {
        requirePermission(session, 'customers.view');
        const state = await getOrCreateTenantState(tid, pName, uid);
        const result = findSimilarCustomers(state, {
          phone: url.searchParams.get('phone') || '',
          name: url.searchParams.get('name') || '',
          excludeKey: url.searchParams.get('excludeKey') || null,
        });
        return sendJson(res, 200, result);
      }
      if (method === 'GET' && (pathname === '/api/reports/ar-aging' || pathname === '/api/crm/ar-aging')) {
        requirePermission(session, 'reports.finance');
        const state = await getOrCreateTenantState(tid, pName, uid);
        const aging = computeCustomerAging(state, {
          refDate: url.searchParams.get('refDate') || undefined,
          customerKey: url.searchParams.get('customerKey') || null,
        });
        return sendJson(res, 200, aging);
      }
      if (method === 'GET' && (pathname === '/api/crm/statement' || (pathname.startsWith('/api/customers/') && pathname.endsWith('/statement') && pathname.split('/').length === 5))) {
        requirePermission(session, 'customers.view');
        const state = await getOrCreateTenantState(tid, pName, uid);
        const pathId = pathname.startsWith('/api/customers/') ? decodeURIComponent(pathname.split('/')[3] || '') : null;
        const stmt = buildCustomerStatement(state, {
          customerId: pathId || url.searchParams.get('customerId') || url.searchParams.get('key') || null,
          customerName: url.searchParams.get('name') || '',
          customerPhone: url.searchParams.get('phone') || '',
          fromDate: url.searchParams.get('from') || null,
          toDate: url.searchParams.get('to') || null,
          refDate: url.searchParams.get('refDate') || undefined,
        });
        return sendJson(res, 200, stmt);
      }
      if (method === 'POST' && pathname === '/api/marketing/generate-ad') {
        const body = await readJsonBody(req);
        const state = await getOrCreateTenantState(tid, pName, uid);
        return sendJson(res, 200, { adText: generateSmartLibyanAd({ brandName: state.storeName, ...body }) });
      }
      if (method === 'GET' && pathname === '/api/marketing/campaigns') {
        const state = await getOrCreateTenantState(tid, pName, uid);
        return sendJson(res, 200, paginate(state.campaigns, url.searchParams));
      }
      if (method === 'POST' && pathname === '/api/marketing/campaigns') {
        const body = await readJsonBody(req);
        const campaign = await mutateTenant((s) => recordCampaign(s, body));
        return sendJson(res, 201, { campaign });
      }
      if (method === 'GET' && pathname === '/api/marketing/coach') {
        const budgetParam = url.searchParams.get('budget');
        const cityParam = url.searchParams.get('city');
        const seasonParam = url.searchParams.get('season') || 'general';
        const budgetVal = budgetParam != null && budgetParam !== '' && Number.isFinite(Number(budgetParam)) ? Number(budgetParam) : null;
        const bundle = await mutateTenant((s) => buildMarketingCoachBundle(s, {
          budgetLYD: budgetVal,
          city: cityParam || null,
          season: seasonParam,
          syncState: true,
        }));
        return sendJson(res, 200, bundle);
      }
      if (method === 'POST' && pathname === '/api/marketing/coach/recommendations/decision') {
        const body = await readJsonBody(req);
        const recommendation = await mutateTenant((s) => updateRecommendationDecision(s, body));
        return sendJson(res, 200, { recommendation });
      }
      if (method === 'GET' && pathname === '/api/backup/export') {
        requireOwner(session);
        const state = await getOrCreateTenantState(tid, pName, uid);
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'private, no-store',
          ...buildSecurityHeaders(req),
        });
        return res.end(exportFullBackup(state));
      }
      if (method === 'POST' && pathname === '/api/backup/import') {
        requireOwner(session);
        const body = await readJsonBody(req);
        subs.assertPlanLimit(tid, 'maxStorageMB', calcStateStorageMB(null, body), { increment: 0 });
        const importReport = [];
        const migrated = await withTenantLock(tid, async () => {
          const cur = await _getOrCreateTenantStateUnlocked(tid, pName, uid);
          const next = importFullBackup(typeof body === 'string' ? body : JSON.stringify(body), tid, uid, { report: importReport });
          if (Number.isFinite(cur?.stateVersion)) next.stateVersion = cur.stateVersion;
          try {
            await storage.saveTenantState(tid, next);
            setTenantCache(tid, next);
          } catch (err) {
            tenantStates.delete(tid);
            throw err;
          }
          return next;
        });
        return sendJson(res, 200, { ok: true, schemaVersion: migrated.schemaVersion, importReport: importReport.slice(0, 500), importReportTotal: importReport.length });
      }

      return sendJson(res, 404, { error: 'المسار غير موجود' });
    } catch (err) {
      const code = err.statusCode || (err.code === 'CONCURRENCY_CONFLICT' ? 409 : String(err.message).startsWith('FORBIDDEN') ? 403 : String(err.message).startsWith('UNAUTHORIZED') ? 401 : 400);
      if (code >= 500) {
        console.error('[ServerError]', err);
        const safeMsg = process.env.NODE_ENV === 'production' ? 'حدث خطأ داخلي في الخادم، يرجى المحاولة لاحقاً' : (err.message || 'حدث خطأ غير متوقع في الخادم');
        return sendJson(res, code, { error: safeMsg });
      }
      return sendJson(res, code, { error: err.message || 'حدث خطأ غير متوقع في الخادم' , ...(err?.code ? { code: err.code } : {}), ...(err?.feature ? { feature: err.feature } : {}), ...(err?.resource ? { resource: err.resource, limit: err.limit, current: err.current } : {}), ...(err?.details?.recoverable ? { recoverable: true, invoiceId: err.details.invoiceId, invoiceNo: err.details.invoiceNo, invoice: err.details.invoice, codes: err.details.codes, details: err.details } : {}) });
    }
  }

  async function waitForPendingLocks() {
    await Promise.allSettled([systemLock, ...tenantLocks.values(), ...orderLocks.values()]);
  }

  const server = http.createServer(handleRequest);
  return { server, auth, subs, storage, mailer: mailService, tenantStates, getOrCreateTenantState, withTenantLock, orderLocks, waitForPendingLocks };
}

const isDirectEntry = Boolean(process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url));
if (isDirectEntry) {
  const port = parseInt(process.env.PORT || '3001', 10);
  const host = process.env.HOST || (process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1');
  if (process.env.NODE_ENV === 'production' && (!process.env.APP_URL || /localhost|127\.0\.0\.1/i.test(process.env.APP_URL))) {
    console.warn('[ConfigWarning] APP_URL is missing or points to localhost in production.');
  }
  const { server, storage, auth, waitForPendingLocks } = createAppServer({ dataDir: process.env.DATA_DIR || null });
  server.listen(port, host, () => {
    console.log(`Mashroui Min Beiti API + UI running on http://${host}:${port} [storage=${storage.mode}, auth=${auth.mode}]`);
  });

  let shuttingDown = false;
  const gracefulShutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[Shutdown] Received ${signal}, draining requests and locks...`);
    const timer = setTimeout(() => process.exit(1), 10_000);
    timer.unref();
    await new Promise((r) => server.close(r));
    await waitForPendingLocks();
    process.exit(0);
  };
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
  process.on('unhandledRejection', (reason) => console.error('[UnhandledRejection]', reason));
  process.on('uncaughtException', (err) => {
    console.error('[UncaughtException]', err);
    gracefulShutdown('uncaughtException');
  });
}
