/**
 * محرك الحسابات المالية الدقيقة بالدينار الليبي (LYD — 1 د.ل = 1000 درهم)
 * يعتمد الحساب الصحيح بالدرهم (Integer Milliemes) لمنع أخطاء الفاصلة العائمة (0.1 + 0.2 !== 0.3)
 * ويحافظ على النقاط العشرية بدقة كاملة (حتى 3 خانات عشرية) في جميع القيود والفواتير والأسعار.
 * كما يوفر نظام معرّفات UUID قياسي متوافق 100% مع أعمدة UUID في PostgreSQL/Supabase.
 */

import crypto from 'node:crypto';

export const LYD_SCALE = 1000; // 1 دينار ليبي = 1000 درهم

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isValidUUID(value) {
  return typeof value === 'string' && UUID_REGEX.test(value.trim());
}

export function generateUUID() {
  return crypto.randomUUID();
}

/**
 * تحويل حتمي آمن لأي معرّف نصي قديم (مثل prj_xxx أو INV-1001 أو m1) إلى UUID v5 قياسي متوافق مع PostgreSQL
 * بحيث تبقى جميع العلاقات والمفاتيح الأجنبية متطابقة تماماً أثناء الترحيل أو استيراد النسخ الاحتياطية القديمة.
 */
export function deterministicUUID(legacyId, namespace = 'mashroui-min-beiti-v4') {
  const raw = String(legacyId || '').trim();
  if (isValidUUID(raw)) return raw.toLowerCase();
  const hash = crypto.createHash('sha256').update(`${namespace}:${raw}`).digest();
  const bytes = Buffer.from(hash.subarray(0, 16));
  bytes[6] = (bytes[6] & 0x0f) | 0x50; // Version 5
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC 4122 variant
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function assertValidUUID(value, label = 'id') {
  if (!isValidUUID(value)) {
    throw new Error(`معرّف غير متوافق مع UUID (${label}): ${String(value)}`);
  }
  return String(value).trim().toLowerCase();
}

export function toMilliemes(amount) {
  const num = Number(amount);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * LYD_SCALE);
}

export function fromMilliemes(milliemes) {
  const m = Math.round(Number(milliemes) || 0);
  return m / LYD_SCALE;
}

export function roundLYD(value, decimals = 3) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  const factor = Math.pow(10, decimals);
  return Math.round((num + Number.EPSILON) * factor) / factor;
}

export function addLYD(a, b) {
  return fromMilliemes(toMilliemes(a) + toMilliemes(b));
}

export function subLYD(a, b) {
  return fromMilliemes(toMilliemes(a) - toMilliemes(b));
}

export function sumLYD(values) {
  const totalM = (values || []).reduce((acc, v) => acc + toMilliemes(v), 0);
  return fromMilliemes(totalM);
}

export function mulLYD(amount, qty) {
  const q = Number(qty);
  if (!Number.isFinite(q)) return 0;
  return fromMilliemes(Math.round(toMilliemes(amount) * q));
}

export function divLYD(amount, divisor) {
  const d = Number(divisor);
  if (!Number.isFinite(d) || d === 0) return 0;
  return fromMilliemes(Math.round(toMilliemes(amount) / d));
}

export function pctLYD(part, whole, decimals = 2) {
  const w = Number(whole);
  const p = Number(part);
  if (!Number.isFinite(w) || !Number.isFinite(p) || w === 0) return 0;
  return roundLYD((p / w) * 100, decimals);
}

/**
 * تنسيق المبلغ بالدينار الليبي مع إظهار النقاط العشرية بوضوح (2 إلى 3 خانات عشرية)
 * مثال: 12.5 -> "12.50" | 12.755 -> "12.755" | 100 -> "100.00"
 */
export function formatLYD(value, minDecimals = 2, maxDecimals = 3) {
  const rounded = roundLYD(value, maxDecimals);
  const fixed3 = rounded.toFixed(maxDecimals);
  if (maxDecimals === 3 && minDecimals === 2 && fixed3.endsWith('0')) {
    return fixed3.slice(0, -1);
  }
  return fixed3;
}

export function clampNonNegative(value) {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? roundLYD(num, 3) : 0;
}

export function todayISO(date = new Date()) {
  const d = new Date(date);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function addDaysISO(baseDateStr, days) {
  let d;
  if (typeof baseDateStr === 'string' && /^\d{4}-\d{2}-\d{2}/.test(baseDateStr)) {
    const [y, m, day] = baseDateStr.slice(0, 10).split('-').map(Number);
    d = new Date(y, m - 1, day);
  } else {
    d = new Date();
  }
  if (Number.isNaN(d.getTime())) d = new Date();
  d.setDate(d.getDate() + Number(days || 0));
  return todayISO(d);
}

export function daysBetweenISO(fromISO, toISO = todayISO()) {
  if (!fromISO) return 999;
  const [y1, m1, d1] = String(fromISO).slice(0, 10).split('-').map(Number);
  const [y2, m2, d2] = String(toISO).slice(0, 10).split('-').map(Number);
  const dt1 = new Date(y1, m1 - 1, d1);
  const dt2 = new Date(y2, m2 - 1, d2);
  if (Number.isNaN(dt1.getTime()) || Number.isNaN(dt2.getTime())) return 999;
  return Math.round((dt2 - dt1) / 86400000);
}

export function sanitizeImageUrl(url, fallback = '') {
  if (typeof url !== 'string') return fallback;
  const trimmed = url.trim();
  if (/^data:image\/(webp|png|jpeg|jpg|gif);base64,[A-Za-z0-9+/=]+$/.test(trimmed)) return trimmed;
  if (/^https:\/\/[^\s"'<>]+$/.test(trimmed)) return trimmed;
  return fallback;
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * توليد معرّف UUID قياسي (v4) متوافق تماماً مع أعمدة UUID في PostgreSQL/Supabase
 */
export function generateId(_prefix = '') {
  return generateUUID();
}

// =============================================================================
// دقة العملات الأجنبية (خانتان عشريتان بالسنت للـ USD/EUR/TRY مقابل 3 خانات للـ LYD — STEP 46)
// =============================================================================
export const FX_CURRENCIES = {
  LYD: { code: 'LYD', name: 'دينار ليبي', symbol: 'د.ل', decimals: 3 },
  USD: { code: 'USD', name: 'دولار أمريكي', symbol: '$', decimals: 2 },
  EUR: { code: 'EUR', name: 'يورو', symbol: '€', decimals: 2 },
  GBP: { code: 'GBP', name: 'جنيه إسترليني', symbol: '£', decimals: 2 },
  TRY: { code: 'TRY', name: 'ليرة تركية', symbol: '₺', decimals: 2 },
  SAR: { code: 'SAR', name: 'ريال سعودي', symbol: 'ر.س', decimals: 2 },
  AED: { code: 'AED', name: 'درهم إماراتي', symbol: 'د.إ', decimals: 2 },
  EGP: { code: 'EGP', name: 'جنيه مصري', symbol: 'ج.م', decimals: 2 },
  TND: { code: 'TND', name: 'دينار تونسي', symbol: 'د.ت', decimals: 3 },
  KWD: { code: 'KWD', name: 'دينار كويتي', symbol: 'د.ك', decimals: 3 },
};

export function toCents(amount) {
  const n = Number(amount);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100);
}

export function fromCents(cents) {
  const n = Number(cents);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n) / 100;
}

export function getBaseCurrency(state) {
  const raw = state && typeof state === 'object'
    ? (state.settings?.baseCurrency || state.baseCurrency || 'LYD')
    : (typeof state === 'string' && state.trim() ? state : 'LYD');
  return String(raw || 'LYD').trim().toUpperCase();
}

export function ensureCurrenciesState(state) {
  if (!state || typeof state !== 'object') return [];
  if (!state.settings || typeof state.settings !== 'object') state.settings = {};
  const baseCode = getBaseCurrency(state);
  state.settings.baseCurrency = baseCode;
  if (!Array.isArray(state.currencies) || state.currencies.length === 0) {
    state.currencies = Object.values(FX_CURRENCIES).map((c) => ({
      code: c.code,
      name: c.name,
      symbol: c.symbol,
      decimals: c.decimals,
      rateToBase: c.code === baseCode ? 1 : 1,
      active: true,
    }));
  } else {
    // ضمان وجود العملة الأساسية ضمن القائمة وبسعر صرف 1
    const baseEntry = state.currencies.find((c) => String(c.code || '').toUpperCase() === baseCode);
    if (baseEntry) {
      baseEntry.rateToBase = 1;
      baseEntry.active = true;
    } else {
      const def = FX_CURRENCIES[baseCode] || { code: baseCode, name: baseCode, symbol: baseCode, decimals: 2 };
      state.currencies.unshift({ ...def, rateToBase: 1, active: true });
    }
  }
  return state.currencies;
}

export function getCurrencyDef(stateOrCode, codeOpt) {
  const isState = stateOrCode && typeof stateOrCode === 'object';
  const code = String(codeOpt || (isState ? getBaseCurrency(stateOrCode) : stateOrCode) || 'LYD').trim().toUpperCase();
  if (isState && Array.isArray(stateOrCode.currencies)) {
    const found = stateOrCode.currencies.find((c) => String(c.code || '').toUpperCase() === code);
    if (found) return found;
  }
  return FX_CURRENCIES[code] || { code, name: code, symbol: code, decimals: 2, rateToBase: 1 };
}

export function getCurrencyDecimals(stateOrCode, codeOpt) {
  const def = getCurrencyDef(stateOrCode, codeOpt);
  return Number(def?.decimals) === 3 ? 3 : 2;
}

export function roundFX(amount, currency = 'USD', state = null) {
  const dec = getCurrencyDecimals(state || currency, state ? currency : undefined);
  return roundLYD(amount, dec);
}

export function roundBase(amount, stateOrCode = 'LYD') {
  const dec = getCurrencyDecimals(stateOrCode);
  return roundLYD(amount, dec);
}

export function fmtFX(amount, currency = 'USD', state = null) {
  const def = getCurrencyDef(state || currency, state ? currency : undefined);
  const dec = Number(def.decimals) === 3 ? 3 : 2;
  const val = roundLYD(amount, dec);
  return `${val.toFixed(dec)} ${def.symbol}`;
}

export function formatBase(amount, stateOrCode = 'LYD') {
  const def = getCurrencyDef(stateOrCode);
  const dec = Number(def.decimals) === 3 ? 3 : 2;
  const val = roundLYD(amount, dec);
  return `${val.toFixed(dec)} ${def.symbol}`;
}

export function convertFXToBase(fxAmount, fxRate, baseCurrencyOrState = 'LYD') {
  const baseDec = getCurrencyDecimals(baseCurrencyOrState);
  const nAmt = Number(fxAmount);
  const nRate = Number(fxRate);
  if (!Number.isFinite(nAmt) || !Number.isFinite(nRate)) return 0;
  // حساب دقيق عبر المليمات (1000) لتفادي أخطاء الفاصلة العائمة ثم التقريب لدقة العملة الأساسية (2 أو 3 خانات)
  const amtM = Math.round((nAmt + Number.EPSILON) * 1000);
  const rateM = Math.round((nRate + Number.EPSILON) * 10000);
  const exact = (amtM * rateM) / 10000000;
  return roundLYD(exact, baseDec);
}

export function convertFXToLYD(fxAmount, fxRate) {
  return convertFXToBase(fxAmount, fxRate, 'LYD');
}

export function computeFXVarianceLYD(fxAmount, quotedRate, actualRate, baseCurrencyOrState = 'LYD') {
  const quotedBase = convertFXToBase(fxAmount, quotedRate, baseCurrencyOrState);
  const actualBase = convertFXToBase(fxAmount, actualRate, baseCurrencyOrState);
  // موجب إذا اشترينا بسعر صرف أقل من المسعّر (ربح صرف)، وسالب إذا ارتفع سعر الصرف (خسارة صرف)
  return roundBase(subLYD(quotedBase, actualBase), baseCurrencyOrState);
}

export function canChangeBaseCurrency(state) {
  const counts = {
    journalEntries: Array.isArray(state?.journalEntries) ? state.journalEntries.length : 0,
    invoices: Array.isArray(state?.invoices) ? state.invoices.length : 0,
    purchaseInvoices: Array.isArray(state?.purchaseInvoices) ? state.purchaseInvoices.length : 0,
    stockMovements: Array.isArray(state?.stockMovements) ? state.stockMovements.length : 0,
  };
  const totalTx = counts.journalEntries + counts.invoices + counts.purchaseInvoices + counts.stockMovements;
  if (totalTx > 0) {
    return {
      allowed: false,
      reason: 'لا يمكن تغيير العملة الأساسية بعد بدء الترحيل المحاسبي أو تسجيل فواتير أو حركات مخزون حفاظاً على سلامة دفتر الأستاذ.',
      counts,
    };
  }
  return { allowed: true, reason: null, counts };
}

export function listCurrencies(state) {
  const list = ensureCurrenciesState(state);
  const baseCurrency = getBaseCurrency(state);
  const lockInfo = canChangeBaseCurrency(state);
  return {
    baseCurrency,
    baseCurrencyDef: getCurrencyDef(state, baseCurrency),
    locked: !lockInfo.allowed,
    lockInfo,
    currencies: list.map((c) => ({ ...c, isBase: String(c.code).toUpperCase() === baseCurrency })),
  };
}

export function setBaseCurrency(state, newCode) {
  ensureCurrenciesState(state);
  const code = String(newCode || '').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) {
    const err = new Error('رمز العملة غير صالح (يجب أن يتكون من 3 أحرف إنجليزية مثل USD أو EUR أو GBP أو LYD).');
    err.status = 400; err.statusCode = 400;
    err.code = 'INVALID_CURRENCY_CODE';
    throw err;
  }
  const current = getBaseCurrency(state);
  if (code === current) {
    return { baseCurrency: current, currencyDef: getCurrencyDef(state, current), locked: !canChangeBaseCurrency(state).allowed };
  }
  const lockInfo = canChangeBaseCurrency(state);
  if (!lockInfo.allowed) {
    const err = new Error(lockInfo.reason);
    err.status = 409; err.statusCode = 409;
    err.code = 'BASE_CURRENCY_LOCKED';
    err.details = lockInfo.counts;
    throw err;
  }
  let entry = state.currencies.find((c) => String(c.code).toUpperCase() === code);
  if (!entry) {
    const known = FX_CURRENCIES[code];
    if (!known) {
      const err = new Error(`العملة (${code}) غير مسجلة في قائمة العملات. أضفها أولاً ثم اخترها كعملة أساسية.`);
      err.status = 404; err.statusCode = 404;
      err.code = 'CURRENCY_NOT_FOUND';
      throw err;
    }
    entry = { ...known, rateToBase: 1, active: true };
    state.currencies.push(entry);
  }
  state.settings.baseCurrency = code;
  entry.rateToBase = 1;
  entry.active = true;
  return { baseCurrency: code, currencyDef: { ...entry }, locked: false };
}

export function upsertCurrency(state, { code, name, symbol, decimals = 2, rateToBase = 1 } = {}) {
  ensureCurrenciesState(state);
  const normCode = String(code || '').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(normCode)) {
    const err = new Error('رمز العملة يجب أن يكون من 3 أحرف إنجليزية (مثال: GBP, SAR, CHF).');
    err.status = 400; err.statusCode = 400;
    err.code = 'INVALID_CURRENCY_CODE';
    throw err;
  }
  const cleanName = String(name || FX_CURRENCIES[normCode]?.name || normCode).trim();
  const cleanSymbol = String(symbol || FX_CURRENCIES[normCode]?.symbol || normCode).trim();
  const cleanDecimals = Number(decimals) === 3 ? 3 : 2;
  const baseCode = getBaseCurrency(state);
  const cleanRate = normCode === baseCode ? 1 : Number(rateToBase);
  if (!Number.isFinite(cleanRate) || cleanRate <= 0) {
    const err = new Error('سعر الصرف مقابل العملة الأساسية يجب أن يكون رقماً موجباً أكبر من الصفر.');
    err.status = 400; err.statusCode = 400;
    err.code = 'INVALID_FX_RATE';
    throw err;
  }
  const existing = state.currencies.find((c) => String(c.code).toUpperCase() === normCode);
  if (existing) {
    existing.name = cleanName;
    existing.symbol = cleanSymbol;
    existing.decimals = cleanDecimals;
    existing.rateToBase = normCode === baseCode ? 1 : roundLYD(cleanRate, 4);
    existing.active = true;
    return { ...existing, isBase: normCode === baseCode };
  }
  const created = {
    code: normCode,
    name: cleanName,
    symbol: cleanSymbol,
    decimals: cleanDecimals,
    rateToBase: normCode === baseCode ? 1 : roundLYD(cleanRate, 4),
    active: true,
  };
  state.currencies.push(created);
  return { ...created, isBase: normCode === baseCode };
}

export function deleteCurrency(state, code) {
  ensureCurrenciesState(state);
  const normCode = String(code || '').trim().toUpperCase();
  const baseCode = getBaseCurrency(state);
  if (normCode === baseCode) {
    const err = new Error('لا يمكن حذف العملة الأساسية النشطة للمشروع.');
    err.status = 409; err.statusCode = 409;
    err.code = 'CANNOT_DELETE_BASE_CURRENCY';
    throw err;
  }
  const idx = state.currencies.findIndex((c) => String(c.code).toUpperCase() === normCode);
  if (idx === -1) {
    const err = new Error(`العملة (${normCode}) غير موجودة.`);
    err.status = 404; err.statusCode = 404;
    err.code = 'CURRENCY_NOT_FOUND';
    throw err;
  }
  const usedInSales = (state.invoices || []).some((inv) => String(inv.fxCurrency || '').toUpperCase() === normCode);
  const usedInPurchases = (state.purchaseInvoices || []).some((inv) => String(inv.fxCurrency || '').toUpperCase() === normCode);
  if (usedInSales || usedInPurchases) {
    const err = new Error(`لا يمكن حذف العملة (${normCode}) لوجود فواتير مرتبطة بها.`);
    err.status = 409; err.statusCode = 409;
    err.code = 'CURRENCY_IN_USE';
    throw err;
  }
  const [removed] = state.currencies.splice(idx, 1);
  return { deleted: true, currency: removed };
}
