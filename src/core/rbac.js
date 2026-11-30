/**
 * محرك الصلاحيات الدقيق (RBAC — STEP 79 / v2.9.1.1)
 * - 43 صلاحية بوليانية ثابتة (Canonical Permission Registry) + القيد الرقمي pos.discount_max_pct (0..100)
 * - 4 أدوار فعلية للمشروع: owner | manager | accountant | staff
 * - عزل كامل لمدير المنصة (admin / platform_admin / super_admin / support) عن بيانات المشاريع (ERR_PLATFORM_ADMIN_TENANT_DENIED)
 * - سلوك Fail-Closed للنسخ القديمة و {} وأي صلاحية غير معروفة
 */

export const DISCOUNT_MAX_PCT_KEY = 'pos.discount_max_pct';

export const CANONICAL_PERMISSIONS = Object.freeze([
  'rbac.manage',
  'settings.manage',
  'branches.manage',
  'catalog.view',
  'catalog.manage',
  'customers.view',
  'customers.manage',
  'orders.view',
  'orders.create',
  'orders.manage',
  'orders.refund',
  'invoices.create',
  'payments.collect',
  'inventory.view',
  'inventory.edit_catalog',
  'inventory.receive',
  'inventory.adjust',
  'inventory.dispose',
  'transfers.create',
  'transfers.approve',
  'audit.count',
  'audit.approve',
  'procurement.view',
  'procurement.manage_suppliers',
  'procurement.return',
  'logistics.view',
  'logistics.manage_partners',
  'logistics.settle',
  'reports.finance',
  'expenses.create',
  'journal.post',
  'journal.reverse',
  'coa.manage',
  'payroll.view',
  'payroll.manage',
  'marketing.view',
  'marketing.manage',
  'pos.sell',
  'pos.shift.open',
  'pos.shift.close_own',
  'pos.shift.close_any',
  'pos.discount',
  'pos.exchange',
]);

export const CANONICAL_PERMISSION_SET = new Set(CANONICAL_PERMISSIONS);

export const OWNER_ONLY_PERMISSIONS = Object.freeze(new Set([
  'rbac.manage',
  'branches.manage',
  'coa.manage',
  'payroll.manage',
]));

export const PROJECT_ROLES = Object.freeze(['owner', 'manager', 'accountant', 'staff']);
export const PROJECT_ROLE_SET = new Set(PROJECT_ROLES);
export const PLATFORM_ADMIN_ROLES = Object.freeze(new Set(['admin', 'platform_admin', 'super_admin', 'support']));

function buildRoleMap(grantedKeys = []) {
  const granted = new Set(grantedKeys);
  const map = {};
  for (const key of CANONICAL_PERMISSIONS) {
    map[key] = granted.has(key);
  }
  return Object.freeze(map);
}

export const DEFAULT_MANAGER_PERMISSIONS = buildRoleMap([
  'catalog.view', 'catalog.manage',
  'customers.view', 'customers.manage',
  'orders.view', 'orders.create', 'orders.manage', 'orders.refund',
  'invoices.create', 'payments.collect',
  'inventory.view', 'inventory.edit_catalog', 'inventory.receive', 'inventory.adjust',
  'transfers.create', 'transfers.approve',
  'audit.count',
  'procurement.view', 'procurement.manage_suppliers', 'procurement.return',
  'logistics.view', 'logistics.manage_partners',
  'expenses.create',
  'marketing.view', 'marketing.manage',
  'pos.sell', 'pos.shift.open', 'pos.shift.close_own', 'pos.shift.close_any',
  'pos.discount', 'pos.exchange',
]);

export const DEFAULT_ACCOUNTANT_PERMISSIONS = buildRoleMap([
  'catalog.view',
  'customers.view',
  'orders.view', 'orders.refund',
  'invoices.create', 'payments.collect',
  'inventory.view',
  'audit.approve',
  'procurement.view', 'procurement.return',
  'logistics.view', 'logistics.settle',
  'reports.finance', 'expenses.create',
  'journal.post', 'journal.reverse',
  'payroll.view',
]);

export const DEFAULT_STAFF_PERMISSIONS = buildRoleMap([
  'catalog.view',
  'customers.view', 'customers.manage',
  'orders.view', 'orders.create',
  'inventory.view',
  'pos.sell', 'pos.shift.open', 'pos.shift.close_own',
]);

export const DEFAULT_OWNER_PERMISSIONS = buildRoleMap(CANONICAL_PERMISSIONS);

export const DEFAULT_ROLE_PERMISSIONS = Object.freeze({
  owner: DEFAULT_OWNER_PERMISSIONS,
  manager: DEFAULT_MANAGER_PERMISSIONS,
  accountant: DEFAULT_ACCOUNTANT_PERMISSIONS,
  staff: DEFAULT_STAFF_PERMISSIONS,
});

export const DEFAULT_DISCOUNT_MAX_PCT = Object.freeze({
  owner: 100,
  manager: 15,
  accountant: 0,
  staff: 0,
});

function createRbacError(code, message, statusCode = 403) {
  const err = new Error(message || code);
  err.code = code;
  err.statusCode = statusCode;
  return err;
}

export function validatePermissionsJson(overrides) {
  if (overrides === null || overrides === undefined) {
    return {};
  }
  if (typeof overrides !== 'object' || Array.isArray(overrides)) {
    throw createRbacError('INVALID_PERMISSIONS_JSON', 'صلاحيات العضو يجب أن تكون كائن JSON صالحاً', 400);
  }
  const clean = {};
  for (const [key, val] of Object.entries(overrides)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      throw createRbacError('INVALID_PERMISSIONS_JSON', `مفتاح صلاحية غير مسموح به: ${key}`, 400);
    }
    if (key === DISCOUNT_MAX_PCT_KEY) {
      if (typeof val !== 'number' || !Number.isFinite(val) || val < 0 || val > 100) {
        throw createRbacError('INVALID_PERMISSIONS_JSON', 'قيمة pos.discount_max_pct يجب أن تكون رقماً بين 0 و 100', 400);
      }
      clean[key] = val;
      continue;
    }
    if (!CANONICAL_PERMISSION_SET.has(key)) {
      throw createRbacError('INVALID_PERMISSIONS_JSON', `صلاحية غير معروفة: ${key}`, 400);
    }
    if (typeof val !== 'boolean') {
      throw createRbacError('INVALID_PERMISSIONS_JSON', `قيمة الصلاحية ${key} يجب أن تكون منطقية (true/false)`, 400);
    }
    if (OWNER_ONLY_PERMISSIONS.has(key) && val === true) {
      throw createRbacError('INVALID_PERMISSIONS_JSON', `الصلاحية ${key} محصورة بمالك المشروع فقط ولا يمكن تفويضها`, 400);
    }
    clean[key] = val;
  }
  return clean;
}

export function getEffectivePermissions(role, overrides = {}) {
  const normalizedRole = String(role || '').trim().toLowerCase();
  if (PLATFORM_ADMIN_ROLES.has(normalizedRole)) {
    throw createRbacError(
      'ERR_PLATFORM_ADMIN_TENANT_DENIED',
      'مدير المنصة معزول تماماً عن بيانات وعمليات المشاريع',
      403
    );
  }
  if (!PROJECT_ROLE_SET.has(normalizedRole)) {
    throw createRbacError('ERR_UNKNOWN_ROLE', `دور غير معروف: ${role}`, 400);
  }
  if (normalizedRole === 'owner') {
    return {
      ...DEFAULT_OWNER_PERMISSIONS,
      [DISCOUNT_MAX_PCT_KEY]: 100,
    };
  }

  const base = { ...DEFAULT_ROLE_PERMISSIONS[normalizedRole] };
  const safeOverrides = (overrides && typeof overrides === 'object' && !Array.isArray(overrides))
    ? overrides
    : {};

  for (const key of CANONICAL_PERMISSIONS) {
    if (OWNER_ONLY_PERMISSIONS.has(key)) {
      base[key] = false;
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(safeOverrides, key) && typeof safeOverrides[key] === 'boolean') {
      base[key] = safeOverrides[key];
    }
  }

  const rawMaxPct = safeOverrides[DISCOUNT_MAX_PCT_KEY];
  const discountMaxPct = (typeof rawMaxPct === 'number' && Number.isFinite(rawMaxPct) && rawMaxPct >= 0 && rawMaxPct <= 100)
    ? rawMaxPct
    : DEFAULT_DISCOUNT_MAX_PCT[normalizedRole];

  return {
    ...base,
    [DISCOUNT_MAX_PCT_KEY]: discountMaxPct,
  };
}

export const resolvePermissions = getEffectivePermissions;

export function evaluatePermission(memberOrSession, perm) {
  if (!memberOrSession || typeof memberOrSession !== 'object' || typeof perm !== 'string' || !CANONICAL_PERMISSION_SET.has(perm)) {
    return { allowed: false, source: 'denied' };
  }
  const role = String(memberOrSession.role || '').trim().toLowerCase();
  if (PLATFORM_ADMIN_ROLES.has(role) || !PROJECT_ROLE_SET.has(role)) {
    return { allowed: false, source: 'denied' };
  }
  if (role === 'owner') {
    return { allowed: true, source: 'owner' };
  }
  if (OWNER_ONLY_PERMISSIONS.has(perm)) {
    return { allowed: false, source: 'denied' };
  }
  const overrides = memberOrSession.permissionsJson ?? memberOrSession.permissions_json ?? {};
  if (overrides && typeof overrides === 'object' && !Array.isArray(overrides)
    && Object.prototype.hasOwnProperty.call(overrides, perm)
    && typeof overrides[perm] === 'boolean') {
    return {
      allowed: overrides[perm],
      source: overrides[perm] ? 'override' : 'denied',
    };
  }
  const roleAllowed = Boolean(DEFAULT_ROLE_PERMISSIONS[role]?.[perm]);
  return {
    allowed: roleAllowed,
    source: roleAllowed ? 'role_default' : 'denied',
  };
}

export function hasPermission(memberOrSession, perm) {
  return evaluatePermission(memberOrSession, perm).allowed;
}

export function assertPermission(session, perm) {
  if (!session || typeof session !== 'object') {
    throw createRbacError('ERR_UNKNOWN_ROLE', 'الجلسة غير صالحة أو مفقودة', 400);
  }
  const role = String(session.role || '').trim().toLowerCase();
  if (PLATFORM_ADMIN_ROLES.has(role)) {
    throw createRbacError(
      'ERR_PLATFORM_ADMIN_TENANT_DENIED',
      'مدير المنصة معزول تماماً عن بيانات وعمليات المشاريع',
      403
    );
  }
  if (!PROJECT_ROLE_SET.has(role)) {
    throw createRbacError('ERR_UNKNOWN_ROLE', `دور غير معروف: ${session.role}`, 400);
  }
  const result = evaluatePermission(session, perm);
  if (!result.allowed) {
    throw createRbacError(
      'ERR_FORBIDDEN_PERMISSION',
      `غير مصرح لك بتنفيذ هذه العملية (الصلاحية المطلوبة: ${perm})`,
      403
    );
  }
  return result;
}

export function checkDiscountLimit(memberOrSession, requestedPct) {
  const pct = Number(requestedPct);
  if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
    return { allowed: false, maxPct: 0, requestedPct: pct, reason: 'INVALID_DISCOUNT_PCT' };
  }
  if (pct === 0) {
    return { allowed: true, maxPct: 0, requestedPct: 0, reason: null };
  }
  if (!hasPermission(memberOrSession, 'pos.discount')) {
    return { allowed: false, maxPct: 0, requestedPct: pct, reason: 'ERR_FORBIDDEN_PERMISSION' };
  }
  const role = String(memberOrSession?.role || '').trim().toLowerCase();
  const overrides = memberOrSession?.permissionsJson ?? memberOrSession?.permissions_json ?? {};
  const effective = getEffectivePermissions(role, overrides);
  const maxPct = Number(effective[DISCOUNT_MAX_PCT_KEY] ?? 0);
  if (pct > maxPct) {
    return { allowed: false, maxPct, requestedPct: pct, reason: 'ERR_DISCOUNT_LIMIT_EXCEEDED' };
  }
  return { allowed: true, maxPct, requestedPct: pct, reason: null };
}

export function assertMakerChecker(actorUserId, creatorUserId, actionLabel = 'العملية') {
  const actor = String(actorUserId || '').trim();
  const creator = String(creatorUserId || '').trim();
  if (!actor || !creator || actor === creator) {
    throw createRbacError(
      'ERR_MAKER_CHECKER_VIOLATION',
      `لا يمكن لنفس المستخدم إنشاء واعتماد ${actionLabel} (قاعدة Maker-Checker)`,
      403
    );
  }
  return true;
}
