import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CANONICAL_PERMISSIONS,
  OWNER_ONLY_PERMISSIONS,
  DISCOUNT_MAX_PCT_KEY,
  DEFAULT_OWNER_PERMISSIONS,
  DEFAULT_MANAGER_PERMISSIONS,
  DEFAULT_ACCOUNTANT_PERMISSIONS,
  DEFAULT_STAFF_PERMISSIONS,
  validatePermissionsJson,
  getEffectivePermissions,
  resolvePermissions,
  evaluatePermission,
  hasPermission,
  assertPermission,
  checkDiscountLimit,
  assertMakerChecker,
} from '../src/core/rbac.js';

test('STEP 79 [1/6] — السجل المرجعي يحتوي بالضبط 43 صلاحية بوليانية بدون تكرار + 4 صلاحيات Owner-Only', () => {
  assert.equal(CANONICAL_PERMISSIONS.length, 43);
  assert.equal(new Set(CANONICAL_PERMISSIONS).size, 43);
  assert.equal(CANONICAL_PERMISSIONS.includes(DISCOUNT_MAX_PCT_KEY), false);
  assert.deepEqual(
    [...OWNER_ONLY_PERMISSIONS].sort(),
    ['branches.manage', 'coa.manage', 'payroll.manage', 'rbac.manage']
  );

  // التحقق من عدد الصلاحيات الافتراضية لكل دور مطابق لـ Migration 019
  const countTrue = (m) => CANONICAL_PERMISSIONS.filter((k) => m[k] === true).length;
  assert.equal(countTrue(DEFAULT_OWNER_PERMISSIONS), 43);
  assert.equal(countTrue(DEFAULT_MANAGER_PERMISSIONS), 31);
  assert.equal(countTrue(DEFAULT_ACCOUNTANT_PERMISSIONS), 17);
  assert.equal(countTrue(DEFAULT_STAFF_PERMISSIONS), 9);
});

test('STEP 79 [2/6] — تغطية مستقلة لجميع الصلاحيات الـ 43 لكل دور (owner / manager / accountant / staff)', () => {
  const owner = { role: 'owner', permissionsJson: {} };
  const manager = { role: 'manager', permissionsJson: {} };
  const accountant = { role: 'accountant', permissionsJson: {} };
  const staff = { role: 'staff', permissionsJson: {} };

  for (const perm of CANONICAL_PERMISSIONS) {
    const oEval = evaluatePermission(owner, perm);
    assert.equal(oEval.allowed, true, `owner must have ${perm}`);
    assert.equal(oEval.source, 'owner');

    assert.equal(hasPermission(manager, perm), DEFAULT_MANAGER_PERMISSIONS[perm], `manager mismatch on ${perm}`);
    assert.equal(hasPermission(accountant, perm), DEFAULT_ACCOUNTANT_PERMISSIONS[perm], `accountant mismatch on ${perm}`);
    assert.equal(hasPermission(staff, perm), DEFAULT_STAFF_PERMISSIONS[perm], `staff mismatch on ${perm}`);
  }
});

test('STEP 79 [3/6] — عزل platform_admin / admin تماماً عن بيانات المشاريع + رفض الأدوار غير المعروفة', () => {
  for (const adminRole of ['admin', 'platform_admin', 'super_admin', 'support']) {
    for (const perm of CANONICAL_PERMISSIONS) {
      assert.equal(hasPermission({ role: adminRole, permissionsJson: { [perm]: true } }, perm), false);
    }
    assert.throws(
      () => getEffectivePermissions(adminRole),
      (err) => err.code === 'ERR_PLATFORM_ADMIN_TENANT_DENIED' && err.statusCode === 403
    );
    assert.throws(
      () => assertPermission({ role: adminRole }, 'catalog.view'),
      (err) => err.code === 'ERR_PLATFORM_ADMIN_TENANT_DENIED' && err.statusCode === 403
    );
  }

  assert.throws(
    () => getEffectivePermissions('guest'),
    (err) => err.code === 'ERR_UNKNOWN_ROLE' && err.statusCode === 400
  );
  assert.throws(
    () => assertPermission({ role: 'hacker' }, 'catalog.view'),
    (err) => err.code === 'ERR_UNKNOWN_ROLE' && err.statusCode === 400
  );
  assert.equal(hasPermission(null, 'catalog.view'), false);
  assert.equal(hasPermission({ role: 'staff' }, 'nonexistent.perm'), false);
});

test('STEP 79 [4/6] — سلوك التخصيص (overrides) ومنع الترقية الصامتة لصلاحيات Owner-Only والتحقق بـ 400', () => {
  // ترقية صامتة محظورة لصلاحيات Owner-Only حتى لو حُقنت في permissions_json
  for (const ownerPerm of OWNER_ONLY_PERMISSIONS) {
    const member = { role: 'manager', permissionsJson: { [ownerPerm]: true } };
    assert.equal(hasPermission(member, ownerPerm), false, `manager must never get ${ownerPerm} via override`);
    const eff = resolvePermissions('manager', { [ownerPerm]: true });
    assert.equal(eff[ownerPerm], false);
    assert.throws(
      () => validatePermissionsJson({ [ownerPerm]: true }),
      (err) => err.code === 'INVALID_PERMISSIONS_JSON' && err.statusCode === 400
    );
  }

  // منح/سحب صلاحية عادية عبر overrides
  const staffWithRefund = { role: 'staff', permissionsJson: { 'orders.refund': true, 'customers.manage': false } };
  assert.deepEqual(evaluatePermission(staffWithRefund, 'orders.refund'), { allowed: true, source: 'override' });
  assert.deepEqual(evaluatePermission(staffWithRefund, 'customers.manage'), { allowed: false, source: 'denied' });
  assert.deepEqual(evaluatePermission(staffWithRefund, 'orders.create'), { allowed: true, source: 'role_default' });

  // رفض القيم غير الصالحة بـ 400
  assert.throws(() => validatePermissionsJson('bad'), (e) => e.statusCode === 400);
  assert.throws(() => validatePermissionsJson(['catalog.view']), (e) => e.statusCode === 400);
  assert.throws(() => validatePermissionsJson({ 'unknown.key': true }), (e) => e.statusCode === 400);
  assert.throws(() => validatePermissionsJson({ 'orders.view': 'yes' }), (e) => e.statusCode === 400);
  assert.throws(() => validatePermissionsJson({ [DISCOUNT_MAX_PCT_KEY]: 150 }), (e) => e.statusCode === 400);
  assert.throws(() => validatePermissionsJson({ [DISCOUNT_MAX_PCT_KEY]: -5 }), (e) => e.statusCode === 400);
  assert.deepEqual(
    validatePermissionsJson({ 'pos.discount': true, [DISCOUNT_MAX_PCT_KEY]: 10 }),
    { 'pos.discount': true, [DISCOUNT_MAX_PCT_KEY]: 10 }
  );
});

test('STEP 79 [5/6] — سقف الخصم pos.discount_max_pct وفصل pos.discount عن الحد الرقمي', () => {
  assert.equal(checkDiscountLimit({ role: 'owner' }, 100).allowed, true);
  assert.equal(checkDiscountLimit({ role: 'manager' }, 15).allowed, true);
  assert.equal(checkDiscountLimit({ role: 'manager' }, 16).allowed, false);
  assert.equal(checkDiscountLimit({ role: 'manager' }, 16).reason, 'ERR_DISCOUNT_LIMIT_EXCEEDED');

  // staff بلا pos.discount يُرفض حتى لو وُضع حد رقمي
  const staffNoDiscount = { role: 'staff', permissionsJson: { [DISCOUNT_MAX_PCT_KEY]: 20 } };
  assert.equal(checkDiscountLimit(staffNoDiscount, 5).allowed, false);
  assert.equal(checkDiscountLimit(staffNoDiscount, 5).reason, 'ERR_FORBIDDEN_PERMISSION');

  // staff مع pos.discount + حد 10%
  const staffWithDiscount = { role: 'staff', permissionsJson: { 'pos.discount': true, [DISCOUNT_MAX_PCT_KEY]: 10 } };
  assert.equal(checkDiscountLimit(staffWithDiscount, 10).allowed, true);
  assert.equal(checkDiscountLimit(staffWithDiscount, 10.5).allowed, false);
});

test('STEP 79 [6/6] — assertPermission و assertMakerChecker', () => {
  assert.deepEqual(assertPermission({ role: 'accountant' }, 'reports.finance'), {
    allowed: true,
    source: 'role_default',
  });
  assert.throws(
    () => assertPermission({ role: 'manager' }, 'reports.finance'),
    (err) => err.code === 'ERR_FORBIDDEN_PERMISSION' && err.statusCode === 403
  );

  assert.equal(assertMakerChecker('user-a', 'user-b', 'جلسة الجرد'), true);
  assert.throws(
    () => assertMakerChecker('user-a', 'user-a', 'جلسة الجرد'),
    (err) => err.code === 'ERR_MAKER_CHECKER_VIOLATION' && err.statusCode === 403
  );
  assert.throws(
    () => assertMakerChecker('', 'user-b', 'التحويل'),
    (err) => err.code === 'ERR_MAKER_CHECKER_VIOLATION' && err.statusCode === 403
  );
});
