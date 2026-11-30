import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { createAppServer } from '../server/index.js';

import { createEmptyProjectState } from '../src/core/migration.js';
import { ensureDefaultBranchAndWarehouse, applyWarehouseStockDelta, getWarehouseBalance } from '../src/core/warehouses.js';
import {
  createAuditSession,
  createAuditSnapshot,
  recordCountLine,
  flagLineForRecount,
  reconcileDeltasSinceSnapshot,
  prepareReviewSummary,
  getAuditSessionView,
  finalizeAuditReview,
  approveAuditQuantities,
  postAuditFinancialValuation,
  approveAuditSession,
  cancelAuditSession,
  updateAuditSessionMeta,
  isWarehouseFrozenByAudit,
  assertNotFrozenByStockAudit,
} from '../src/core/stock-audit.js';

function buildSeededState() {
  const state = createEmptyProjectState();
  state.projectId = 'proj-audit-1';
  ensureDefaultBranchAndWarehouse(state);
  const wh = state.warehouses[0];

  // صنف مخزني عادي (مادة خام / بضاعة)
  state.inventory.push({
    id: 'inv-flour',
    name: 'دقيق فاخر',
    sku: 'SKU-FLOUR',
    barcode: '629100000001',
    category: 'مواد خام',
    unit: 'كغ',
    qty: 20,
    unitCost: 5.5,
    min: 5,
  });

  // منتج بمتغيرات (ملابس: مقاس ولون) + متغير معطّل برصيد > 0 (DEC-09)
  state.menuItems.push({
    id: 'prod-jacket',
    name: 'جاكيت شتوي',
    category: 'ملابس',
    unitCost: 80,
    variants: [
      {
        id: 'var-jkt-m-blk',
        label: 'M / أسود',
        sku: 'JKT-M-BLK',
        barcode: '629200000010',
        stock: 10,
        cost: 85,
        minStock: 2,
        isActive: true,
      },
      {
        id: 'var-jkt-xl-red',
        label: 'XL / أحمر (قديم)',
        sku: 'JKT-XL-RED',
        barcode: '629200000011',
        stock: 3,
        cost: 70,
        minStock: 0,
        isActive: false, // معطّل لكن برصيد > 0 يجب شموله (DEC-09)
      },
    ],
  });

  // تهيئة أرصدة المخزن الافتراضي في warehouseStockBalances
  applyWarehouseStockDelta(state, {
    warehouseId: wh.id,
    inventoryItemId: 'inv-flour',
    qtyDelta: 20,
    unitCostLYD: 5.5,
  });
  applyWarehouseStockDelta(state, {
    warehouseId: wh.id,
    variantId: 'var-jkt-m-blk',
    qtyDelta: 10,
    unitCostLYD: 85,
  });
  applyWarehouseStockDelta(state, {
    warehouseId: wh.id,
    variantId: 'var-jkt-xl-red',
    qtyDelta: 3,
    unitCostLYD: 70,
  });

  return { state, wh };
}

test('STEP 94 — DEC-05 per_session_choice: رفض البدء بدون سياسة حركات + قفل المفاتيح + freeze_scope', () => {
  const { state, wh } = buildSeededState();

  const draft = createAuditSession(state, {
    warehouseId: wh.id,
    scopeType: 'full',
    actorUserId: 'user-maker',
  });
  assert.equal(draft.status, 'draft');
  assert.equal(draft.movementPolicy, null, 'لا قيمة افتراضية صامتة لسياسة الحركات');

  // رفض البدء قبل اختيار السياسة صراحةً
  assert.throws(
    () => createAuditSnapshot(state, draft.id, { actorUserId: 'user-maker' }),
    (err) => err.code === 'MOVEMENT_POLICY_REQUIRED' && err.statusCode === 400
  );

  // بدء العد بسياسة freeze_scope
  const snap = createAuditSnapshot(state, draft.id, {
    movementPolicy: 'freeze_scope',
    actorUserId: 'user-maker',
  });
  assert.equal(snap.session.status, 'counting');
  assert.equal(snap.session.movementPolicy, 'freeze_scope');
  assert.equal(snap.lines.length, 3, 'يشمل الصنف المخزني + المتغير النشط + المتغير المعطّل ذي الرصيد > 0');

  // فحص تجميد المخزن أثناء freeze_scope
  assert.equal(isWarehouseFrozenByAudit(state, wh.id).frozen, true);
  assert.throws(
    () => assertNotFrozenByStockAudit(state, wh.id, { inventoryItemId: 'inv-flour' }),
    (err) => err.code === 'WAREHOUSE_FROZEN_BY_AUDIT' && err.statusCode === 409
  );

  // منع تغيير movementPolicy أو warehouseId بعد البدء
  assert.throws(
    () => updateAuditSessionMeta(state, draft.id, { movementPolicy: 'allow_with_delta' }),
    (err) => err.code === 'AUDIT_SESSION_KEYS_IMMUTABLE' && err.statusCode === 409
  );

  // منع تغيير الحالة مباشرة إلى approved خارج RPC
  assert.throws(
    () => updateAuditSessionMeta(state, draft.id, { status: 'approved' }),
    (err) => err.code === 'AUDIT_APPROVAL_MUST_USE_RPC' && err.statusCode === 403
  );

  // الإلغاء الآمن يفك التجميد بلا أثر مخزني أو مالي
  cancelAuditSession(state, draft.id, { reason: 'إلغاء تجريبي', actorUserId: 'user-maker' });
  assert.equal(isWarehouseFrozenByAudit(state, wh.id).frozen, false);
  assert.equal(state.journalBatches.length, 0);
});

test('STEP 94 — العد الأعمى (blindCount) + تكرار مسح الباركود (increment) + رفض العدد السالب', () => {
  const { state, wh } = buildSeededState();

  const session = createAuditSession(state, {
    warehouseId: wh.id,
    scopeType: 'full',
    blindCount: true,
    movementPolicy: 'allow_with_delta',
    actorUserId: 'user-creator',
  });
  createAuditSnapshot(state, session.id, { actorUserId: 'user-creator' });

  // في وضع العد الأعمى يجب إخفاء الرصيد الدفتري والفروقات عن العادّ
  const blindView = getAuditSessionView(state, session.id, { canViewSystemQty: false });
  assert.equal(blindView.totalLossLYD, null);
  assert.equal(blindView.lines[0].systemQtySnapshot, null);
  assert.equal(blindView.lines[0].varianceQty, null);

  // للمشرف المخوّل تظهر الأرصدة
  const managerView = getAuditSessionView(state, session.id, { canViewSystemQty: true });
  assert.notEqual(managerView.lines[0].systemQtySnapshot, null);

  // رفض الكمية السالبة
  assert.throws(
    () =>
      recordCountLine(state, session.id, {
        barcode: '629100000001',
        countedQty: -2,
        actorUserId: 'user-counter',
      }),
    (err) => err.code === 'ERR_NEGATIVE_COUNT' && err.statusCode === 422
  );

  // مسح نفس الباركود عدة مرات بوضع increment يراكم الكمية دون تكرار السطر
  recordCountLine(state, session.id, {
    barcode: '629100000001',
    countedQty: 1,
    mode: 'increment',
    actorUserId: 'user-counter',
  });
  recordCountLine(state, session.id, {
    barcode: '629100000001',
    countedQty: 1,
    mode: 'increment',
    actorUserId: 'user-counter',
  });
  const lineAfterScans = recordCountLine(state, session.id, {
    barcode: '629100000001',
    countedQty: 16,
    mode: 'increment',
    actorUserId: 'user-counter',
  });
  assert.equal(lineAfterScans.countedQty, 18);
  assert.equal(lineAfterScans.scanCount, 3);
  assert.equal(
    state.stockAuditLines.filter((l) => l.sessionId === session.id && l.inventoryItemId === 'inv-flour').length,
    1,
    'لا يجوز تكرار سطر الصنف عند تكرار مسح الباركود'
  );
});

test('STEP 94 — دورة الجرد الكاملة: حركة أثناء المراجعة -> 409 STALE_AUDIT_SNAPSHOT -> تحديث اللقطة -> فصل الكميات عن الترحيل المالي المتوازن', () => {
  const { state, wh } = buildSeededState();

  const session = createAuditSession(state, {
    warehouseId: wh.id,
    scopeType: 'full',
    movementPolicy: 'allow_with_delta',
    actorUserId: 'user-creator',
  });
  const { lines } = createAuditSnapshot(state, session.id, { actorUserId: 'user-creator' });

  // رفض الإرسال للمراجعة مع وجود أسطر غير معدودة
  assert.throws(
    () => finalizeAuditReview(state, session.id, { actorUserId: 'user-counter' }),
    (err) => err.code === 'AUDIT_INCOMPLETE_UNCOUNTED_LINES' && err.statusCode === 422
  );

  // عدّ الأصناف الثلاثة:
  // inv-flour: دفتري 20 -> معدود 18 (عجز -2 × 5.5 = خسارة 11.000 د.ل)
  // var-jkt-m-blk: دفتري 10 -> معدود 12 (فائض +2 × 85 = ربح 170.000 د.ل)
  // var-jkt-xl-red: دفتري 3 -> معدود 3 (مطابق 0)
  recordCountLine(state, session.id, { inventoryItemId: 'inv-flour', countedQty: 18, actorUserId: 'user-counter' });
  recordCountLine(state, session.id, { variantId: 'var-jkt-m-blk', countedQty: 12, actorUserId: 'user-counter' });
  recordCountLine(state, session.id, { variantId: 'var-jkt-xl-red', countedQty: 3, actorUserId: 'user-counter' });

  // وسم سطر لإعادة العد -> يمنع الإرسال للمراجعة
  const flourLine = lines.find((l) => l.inventoryItemId === 'inv-flour');
  flagLineForRecount(state, session.id, flourLine.id, { reason: 'تحقق من الميزان', actorUserId: 'user-reviewer' });
  assert.throws(
    () => finalizeAuditReview(state, session.id, { actorUserId: 'user-counter' }),
    (err) => err.code === 'AUDIT_PENDING_RECOUNT' && err.statusCode === 409
  );

  // إعادة العدّ وإزالة الوسم ثم الإرسال للمراجعة
  recordCountLine(state, session.id, { lineId: flourLine.id, countedQty: 18, actorUserId: 'user-counter' });
  const reviewSummary = finalizeAuditReview(state, session.id, { actorUserId: 'user-counter' });
  assert.equal(reviewSummary.status, 'in_review');
  assert.equal(reviewSummary.uncountedCount, 0);
  assert.equal(reviewSummary.recountCount, 0);
  assert.equal(reviewSummary.totalLossLYD, 11);
  assert.equal(reviewSummary.totalGainLYD, 170);

  // 1) فحص حظر صلاحية audit.approve / دور admin
  assert.throws(
    () =>
      approveAuditQuantities(state, session.id, {
        expectedReviewVersion: reviewSummary.reviewVersion,
        approverUserId: 'user-approver',
        approverRole: 'admin',
      }),
    (err) => err.code === 'FORBIDDEN_AUDIT_APPROVE' && err.statusCode === 403
  );

  // 2) فحص Maker-Checker (منشئ أو عادّ لا يمكنه الاعتماد)
  assert.throws(
    () =>
      approveAuditQuantities(state, session.id, {
        expectedReviewVersion: reviewSummary.reviewVersion,
        approverUserId: 'user-counter',
        approverPermissions: ['audit.approve'],
      }),
    (err) => err.code === 'MAKER_CHECKER_VIOLATION' && err.statusCode === 403
  );

  // 3) حركة بيع/صرف على المخزن بعد الإرسال للمراجعة -> ترفع stockRevision وتُفشل الاعتماد بـ 409 STALE_AUDIT_SNAPSHOT
  applyWarehouseStockDelta(state, {
    warehouseId: wh.id,
    inventoryItemId: 'inv-flour',
    qtyDelta: -1,
    unitCostLYD: 5.5,
  });
  assert.throws(
    () =>
      approveAuditQuantities(state, session.id, {
        expectedReviewVersion: reviewSummary.reviewVersion,
        approverUserId: 'user-approver',
        approverPermissions: ['audit.approve'],
      }),
    (err) => err.code === 'STALE_AUDIT_SNAPSHOT' && err.statusCode === 409
  );

  // 4) تحديث لقطة المراجعة (reconcileDeltasSinceSnapshot) يحتسب delta_since_snapshot = -1
  // ليصبح الرصيد الدفتري الفعال لـ inv-flour = 20 + (-1) = 19 والمعدود 18 -> عجز -1 فقط (5.500 د.ل)
  const refreshed = reconcileDeltasSinceSnapshot(state, session.id, { actorUserId: 'user-approver' });
  const updatedSummary = prepareReviewSummary(state, session.id);
  assert.equal(updatedSummary.isStale, false);
  assert.equal(updatedSummary.totalLossLYD, 5.5);
  assert.equal(updatedSummary.totalGainLYD, 170);

  // 5) المرحلة 1: اعتماد الكميات فقط (journalBatchId === null, financialPostingStatus === 'pending_valuation')
  const qtyApproval = approveAuditQuantities(state, session.id, {
    expectedReviewVersion: refreshed.reviewVersion,
    approverUserId: 'user-approver',
    approverPermissions: ['audit.approve'],
  });
  assert.equal(qtyApproval.ok, true);
  assert.equal(qtyApproval.adjustedLines, 2);
  assert.equal(qtyApproval.journalBatchId, null);
  assert.equal(qtyApproval.financialPostingStatus, 'pending_valuation');

  // التحقق من تحديث أرصدة المخزن بدقة
  assert.equal(getWarehouseBalance(state, { warehouseId: wh.id, inventoryItemId: 'inv-flour' }).qty, 18);
  assert.equal(getWarehouseBalance(state, { warehouseId: wh.id, variantId: 'var-jkt-m-blk' }).qty, 12);

  // منع إعادة الاعتماد أو التعديل على جلسة مقفلة
  assert.throws(
    () =>
      approveAuditQuantities(state, session.id, {
        expectedReviewVersion: refreshed.reviewVersion,
        approverUserId: 'user-approver',
        approverPermissions: ['audit.approve'],
      }),
    (err) => err.code === 'ERR_LOCKED_SESSION' && err.statusCode === 409
  );

  // 6) المرحلة 2: التقييم والترحيل المالي المتوازن (1200 مقابل 4210 / 5120)
  const finPost = postAuditFinancialValuation(state, session.id, { actorUserId: 'user-approver' });
  assert.equal(finPost.ok, true);
  assert.equal(finPost.posted, true);
  assert.ok(finPost.journalBatchId);
  assert.equal(finPost.totalGainLYD, 170);
  assert.equal(finPost.totalLossLYD, 5.5);

  const ledgerLines = state.ledger.filter((l) => l.journalBatchId === finPost.journalBatchId);
  const sumDr = ledgerLines.reduce((s, l) => s + Number(l.debitLYD || 0), 0);
  const sumCr = ledgerLines.reduce((s, l) => s + Number(l.creditLYD || 0), 0);
  assert.equal(Number(sumDr.toFixed(3)), Number(sumCr.toFixed(3)), 'القيد المحاسبي يجب أن يكون متوازناً تماماً');
  assert.equal(Number(sumDr.toFixed(3)), 175.5);

  // Idempotency: استدعاء الترحيل المالي مرة ثانية لا يكرر القيد
  const finPostAgain = postAuditFinancialValuation(state, session.id, { actorUserId: 'user-approver' });
  assert.equal(finPostAgain.alreadyPosted, true);
  assert.equal(state.journalBatches.length, 1);
});

test('STEP 94 — منع الرصيد السالب (NEGATIVE_STOCK_ON_AUDIT) ومنسّق approveAuditSession الموحّد', () => {
  const { state, wh } = buildSeededState();

  const session = createAuditSession(state, {
    warehouseId: wh.id,
    scopeType: 'spot',
    targetItemIds: ['inv-flour'],
    movementPolicy: 'allow_with_delta',
    actorUserId: 'user-a',
  });
  createAuditSnapshot(state, session.id, { actorUserId: 'user-a' });
  recordCountLine(state, session.id, { inventoryItemId: 'inv-flour', countedQty: 2, actorUserId: 'user-a' });
  const rev = finalizeAuditReview(state, session.id, { actorUserId: 'user-a' });

  // افتراض انخفاض الرصيد الفعلي إلى 5 مع بقاء diff المحسوب -18 بعد تزوير محلي للمراجعة -> يرفض بـ NEGATIVE_STOCK_ON_AUDIT
  const bal = getWarehouseBalance(state, { warehouseId: wh.id, inventoryItemId: 'inv-flour' });
  bal.qty = 5;
  assert.throws(
    () =>
      approveAuditSession(state, session.id, {
        expectedReviewVersion: rev.reviewVersion,
        approverUserId: 'user-b',
        approverPermissions: ['audit.approve'],
      }),
    (err) => err.code === 'NEGATIVE_STOCK_ON_AUDIT' && err.statusCode === 422
  );

  // تحديث اللقطة ثم الاعتماد الكامل عبر approveAuditSession ينجح ويُرحّل القيد
  const refreshed = reconcileDeltasSinceSnapshot(state, session.id, { actorUserId: 'user-b' });
  const full = approveAuditSession(state, session.id, {
    expectedReviewVersion: refreshed.reviewVersion,
    approverUserId: 'user-b',
    approverPermissions: ['audit.approve'],
  });
  assert.equal(full.ok, true);
  assert.equal(full.adjustedLines, 1);
  assert.equal(full.financialPostingStatus, 'posted');
  assert.equal(full.totalLossLYD, 16.5); // (2 - 5) * 5.5 = -16.5
});

function reqJson(port, { method = 'GET', path: reqPath = '/', token = null, body = null, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(raw); } catch { json = { raw }; }
          resolve({ status: res.statusCode, json });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('STEP 95 [HTTP 1/3] — مسارات /api/stock-audits* + RBAC (staff يعد 200 ويُرفض 403 في الاعتماد، admin=403) + Maker-Checker + freeze_scope (409)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmb-step95-1-'));
  const app = createAppServer({ dataDir: tmpDir });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  try {
    const reg = await reqJson(port, {
      method: 'POST',
      path: '/api/auth/register',
      body: { name: 'المالك', email: 'own95@example.com', password: 'password123', projectName: 'متجر الجرد' },
    });
    const ownerTok = reg.json.token;
    for (const sub of app.subs.subscriptions.values()) { sub.plan = 'full'; sub.status = 'active'; }

    // إضافة موظف (staff) ومدير (manager) + رمز admin
    const stfAdd = await reqJson(port, { method: 'POST', path: '/api/project/members', token: ownerTok, body: { name: 'موظف جرد', email: 'stf95@example.com', password: 'password123', role: 'staff' } });
    await reqJson(port, { method: 'PUT', path: `/api/members/${stfAdd.json.member.id}/permissions`, token: ownerTok, body: { permissions: { 'audit.count': true } } });
    await reqJson(port, { method: 'POST', path: '/api/project/members', token: ownerTok, body: { name: 'مدير مخزن', email: 'mgr95@example.com', password: 'password123', role: 'manager' } });
    const stfTok = (await reqJson(port, { method: 'POST', path: '/api/auth/login', body: { email: 'stf95@example.com', password: 'password123' } })).json.token;
    const mgrTok = (await reqJson(port, { method: 'POST', path: '/api/auth/login', body: { email: 'mgr95@example.com', password: 'password123' } })).json.token;

    // إنشاء حساب admin للمنصة للتأكد من عزله التام (403)
    const adminReg = await reqJson(port, { method: 'POST', path: '/api/auth/register', body: { name: 'مدير المنصة', email: 'adm95@example.com', password: 'password123', projectName: 'إدارة' } });
    const admUser = Array.from(app.auth.users.values()).find((u) => u.email === 'adm95@example.com');
    admUser.role = 'admin';
    const admTok = (await reqJson(port, { method: 'POST', path: '/api/auth/login', body: { email: 'adm95@example.com', password: 'password123' } })).json.token;

    assert.equal((await reqJson(port, { method: 'GET', path: '/api/stock-audits', token: admTok })).status, 403);
    assert.equal((await reqJson(port, { method: 'POST', path: '/api/stock-audits', token: admTok, body: { scopeType: 'full' } })).status, 403);

    // إضافة صنف مخزني
    const invCreate = await reqJson(port, {
      method: 'POST',
      path: '/api/inventory',
      token: ownerTok,
      body: { name: 'قهوة عربية', unit: 'كغ', qty: 15, unitCost: 20, min: 3, category: 'مشروبات' },
    });
    assert.equal(invCreate.status, 201);
    const itemId = invCreate.json.item.id;

    // اختبار DEC-05 freeze_scope: تجميد الحركات على المخزن أثناء الجرد (409) وفك التجميد بالإلغاء
    const frozenDraft = await reqJson(port, {
      method: 'POST',
      path: '/api/stock-audits',
      token: ownerTok,
      body: { scopeType: 'full', movementPolicy: 'freeze_scope', startImmediately: true },
    });
    assert.equal(frozenDraft.status, 201);
    const frozenAdj = await reqJson(port, {
      method: 'POST',
      path: `/api/inventory/${itemId}/adjust`,
      token: ownerTok,
      body: { qtyDelta: -1, reason: 'اختبار التجميد' },
    });
    assert.equal(frozenAdj.status, 409);
    assert.equal(frozenAdj.json.code, 'WAREHOUSE_FROZEN_BY_AUDIT');

    const cancelFrozen = await reqJson(port, {
      method: 'POST',
      path: `/api/stock-audits/${frozenDraft.json.session.id}/cancel`,
      token: ownerTok,
      body: { reason: 'انتهاء اختبار التجميد' },
    });
    assert.equal(cancelFrozen.status, 200);

    // دورة كاملة: staff ينشئ ويبدأ ويعدّ ويرسل للمراجعة، ويُرفض في الاعتماد (403)
    const created = await reqJson(port, {
      method: 'POST',
      path: '/api/stock-audits',
      token: stfTok,
      body: { scopeType: 'full', blindCount: true },
    });
    assert.equal(created.status, 201);
    const auditId = created.json.session.id;

    // رفض البدء دون movementPolicy
    const badStart = await reqJson(port, { method: 'POST', path: `/api/stock-audits/${auditId}/start`, token: stfTok, body: {} });
    assert.equal(badStart.status, 400);

    const started = await reqJson(port, {
      method: 'POST',
      path: `/api/stock-audits/${auditId}/start`,
      token: stfTok,
      body: { movementPolicy: 'allow_with_delta' },
    });
    assert.equal(started.status, 200);
    const lineId = started.json.lines[0].id;

    // العد الأعمى: staff لا يرى الرصيد الدفتري، بينما owner يراه
    const stfView = await reqJson(port, { method: 'GET', path: `/api/stock-audits/${auditId}`, token: stfTok });
    assert.equal(stfView.json.summary.lines[0].systemQtySnapshot, null);
    const ownView = await reqJson(port, { method: 'GET', path: `/api/stock-audits/${auditId}`, token: ownerTok });
    assert.equal(ownView.json.summary.lines[0].systemQtySnapshot, 15);

    // تسجيل العد مع idempotencyKey
    const cnt1 = await reqJson(port, {
      method: 'PUT',
      path: `/api/stock-audits/${auditId}/lines/${lineId}`,
      token: stfTok,
      body: { countedQty: 13, idempotencyKey: 'cnt-idem-1' },
    });
    assert.equal(cnt1.status, 200);
    assert.equal(cnt1.json.skipped, false);
    const cntRetry = await reqJson(port, {
      method: 'PUT',
      path: `/api/stock-audits/${auditId}/lines/${lineId}`,
      token: stfTok,
      body: { countedQty: 99, idempotencyKey: 'cnt-idem-1' },
    });
    assert.equal(cntRetry.status, 200);
    assert.equal(cntRetry.json.skipped, true);

    const revRes = await reqJson(port, { method: 'POST', path: `/api/stock-audits/${auditId}/submit-review`, token: stfTok, body: {} });
    assert.equal(revRes.status, 200);
    const revVer = revRes.json.summary.reviewVersion;

    // staff لا يملك audit.approve -> 403
    const stfApprove = await reqJson(port, {
      method: 'POST',
      path: `/api/stock-audits/${auditId}/approve`,
      token: stfTok,
      body: { expectedReviewVersion: revVer },
    });
    assert.equal(stfApprove.status, 403);

    // المالك يعتمد جلسة الموظف (Maker-Checker سليم)
    const ownApprove = await reqJson(port, {
      method: 'POST',
      path: `/api/stock-audits/${auditId}/approve`,
      token: ownerTok,
      body: { expectedReviewVersion: revVer },
    });
    assert.equal(ownApprove.status, 200);
    assert.equal(ownApprove.json.ok, true);
    assert.equal(ownApprove.json.adjustedLines, 1);
    assert.equal(ownApprove.json.totalLossLYD, 40); // (15 - 13) * 20

    // Maker-Checker عبر HTTP: المالك (الذي يملك audit.approve) ينشئ ويعدّ ثم يحاول الاعتماد بنفسه -> 403 MAKER_CHECKER_VIOLATION
    const ownAud = await reqJson(port, {
      method: 'POST',
      path: '/api/stock-audits',
      token: ownerTok,
      body: { scopeType: 'full', movementPolicy: 'allow_with_delta', startImmediately: true },
    });
    const ownLineId = ownAud.json.lines[0].id;
    await reqJson(port, { method: 'PUT', path: `/api/stock-audits/${ownAud.json.session.id}/lines/${ownLineId}`, token: ownerTok, body: { countedQty: 13 } });
    const ownRev = await reqJson(port, { method: 'POST', path: `/api/stock-audits/${ownAud.json.session.id}/submit-review`, token: ownerTok, body: {} });
    const selfApprove = await reqJson(port, {
      method: 'POST',
      path: `/api/stock-audits/${ownAud.json.session.id}/approve`,
      token: ownerTok,
      body: { expectedReviewVersion: ownRev.json.summary.reviewVersion },
    });
    assert.equal(selfApprove.status, 403);
    assert.equal(selfApprove.json.code, 'MAKER_CHECKER_VIOLATION');
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 95 [HTTP 2/3] — التزامن عبر HTTP: حركة مخزنية بعد المراجعة -> 409 STALE_AUDIT_SNAPSHOT + تحديث اللقطة + اعتماد مزدوج متزامن (حركة واحدة فقط)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmb-step95-2-'));
  const app = createAppServer({ dataDir: tmpDir });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  try {
    const reg = await reqJson(port, {
      method: 'POST',
      path: '/api/auth/register',
      body: { name: 'المالك', email: 'own95c@example.com', password: 'password123', projectName: 'مخزن التزامن' },
    });
    const ownerTok = reg.json.token;
    for (const sub of app.subs.subscriptions.values()) { sub.plan = 'full'; sub.status = 'active'; }

    const stfAdd2 = await reqJson(port, { method: 'POST', path: '/api/project/members', token: ownerTok, body: { name: 'موظف', email: 'stf95c@example.com', password: 'password123', role: 'staff' } });
    await reqJson(port, { method: 'PUT', path: `/api/members/${stfAdd2.json.member.id}/permissions`, token: ownerTok, body: { permissions: { 'audit.count': true } } });
    const stfTok = (await reqJson(port, { method: 'POST', path: '/api/auth/login', body: { email: 'stf95c@example.com', password: 'password123' } })).json.token;

    const inv = await reqJson(port, {
      method: 'POST',
      path: '/api/inventory',
      token: ownerTok,
      body: { name: 'سكر أبيض', unit: 'كغ', qty: 30, unitCost: 4, min: 5 },
    });
    const itemId = inv.json.item.id;

    const aud = await reqJson(port, {
      method: 'POST',
      path: '/api/stock-audits',
      token: stfTok,
      body: { scopeType: 'full', movementPolicy: 'allow_with_delta', startImmediately: true },
    });
    const auditId = aud.json.session.id;
    const lineId = aud.json.lines[0].id;

    await reqJson(port, { method: 'PUT', path: `/api/stock-audits/${auditId}/lines/${lineId}`, token: stfTok, body: { countedQty: 27 } });
    const rev = await reqJson(port, { method: 'POST', path: `/api/stock-audits/${auditId}/submit-review`, token: stfTok, body: {} });
    const revVer1 = rev.json.summary.reviewVersion;

    // حركة تعديل/شراء متزامنة عبر HTTP بعد المراجعة -> ترفع stockRevision
    const concAdj = await reqJson(port, {
      method: 'POST',
      path: `/api/inventory/${itemId}/adjust`,
      token: ownerTok,
      body: { qtyDelta: -2, reason: 'صرف متزامن بعد المراجعة' },
    });
    assert.ok(concAdj.status === 200 || concAdj.status === 201);

    // الاعتماد بالنسخة القديمة يُرفض بـ 409 STALE_AUDIT_SNAPSHOT
    const staleApp = await reqJson(port, {
      method: 'POST',
      path: `/api/stock-audits/${auditId}/approve`,
      token: ownerTok,
      body: { expectedReviewVersion: revVer1 },
    });
    assert.equal(staleApp.status, 409);
    assert.equal(staleApp.json.code, 'STALE_AUDIT_SNAPSHOT');

    // تحديث اللقطة
    const refreshed = await reqJson(port, {
      method: 'POST',
      path: `/api/stock-audits/${auditId}/refresh-snapshot`,
      token: ownerTok,
      body: {},
    });
    assert.equal(refreshed.status, 200);
    const revVer2 = refreshed.json.reviewVersion;
    assert.ok(revVer2 > revVer1);

    // اعتماد مزدوج متزامن (Promise.all): واحد فقط ينجح (200) والآخر يُرفض (409 ERR_LOCKED_SESSION)
    const [r1, r2] = await Promise.all([
      reqJson(port, { method: 'POST', path: `/api/stock-audits/${auditId}/approve`, token: ownerTok, body: { expectedReviewVersion: revVer2 } }),
      reqJson(port, { method: 'POST', path: `/api/stock-audits/${auditId}/approve`, token: ownerTok, body: { expectedReviewVersion: revVer2 } }),
    ]);
    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 409], 'طلب اعتماد واحد فقط ينجح والآخر يُرفض بـ 409');

    // التحقق من وجود حركة تسوية واحدة فقط (صفر تسوية مكررة)
    const movRes = await reqJson(port, { method: 'GET', path: '/api/inventory/movements', token: ownerTok });
    const auditMovs = (movRes.json.items || movRes.json.movements || []).filter((m) => m.referenceType === 'audit' && m.referenceId === auditId);
    assert.equal(auditMovs.length, 1, 'حركة تسوية جرد واحدة فقط بدون أي تكرار');
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 95 [HTTP 3/3] — عزل المستأجرين التام (Tenant A / Tenant B = 100% عزل في مسارات /api/stock-audits*)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmb-step95-3-'));
  const app = createAppServer({ dataDir: tmpDir });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  try {
    const regA = await reqJson(port, { method: 'POST', path: '/api/auth/register', body: { name: 'أ', email: 'ta95@example.com', password: 'password123', projectName: 'مشروع أ' } });
    const regB = await reqJson(port, { method: 'POST', path: '/api/auth/register', body: { name: 'ب', email: 'tb95@example.com', password: 'password123', projectName: 'مشروع ب' } });
    for (const sub of app.subs.subscriptions.values()) { sub.plan = 'full'; sub.status = 'active'; }

    const tokA = regA.json.token;
    const tokB = regB.json.token;

    const audA = await reqJson(port, {
      method: 'POST',
      path: '/api/stock-audits',
      token: tokA,
      body: { scopeType: 'full', movementPolicy: 'allow_with_delta', startImmediately: true },
    });
    assert.equal(audA.status, 201);
    const idA = audA.json.session.id;

    // المشروع ب لا يرى جلسة المشروع أ ولا يستطيع تعديلها أو اعتمادها أو إلغاءها
    const listB = await reqJson(port, { method: 'GET', path: '/api/stock-audits', token: tokB });
    assert.equal(listB.json.sessions.length, 0);
    assert.equal((await reqJson(port, { method: 'GET', path: `/api/stock-audits/${idA}`, token: tokB })).status, 404);
    assert.equal((await reqJson(port, { method: 'POST', path: `/api/stock-audits/${idA}/submit-review`, token: tokB, body: {} })).status, 404);
    assert.equal((await reqJson(port, { method: 'POST', path: `/api/stock-audits/${idA}/approve`, token: tokB, body: { expectedReviewVersion: 1 } })).status, 404);
    assert.equal((await reqJson(port, { method: 'POST', path: `/api/stock-audits/${idA}/cancel`, token: tokB, body: {} })).status, 404);
  } finally {
    await new Promise((r) => app.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('STEP 96 [UI 1/2] — شاشة الجرد المخزني (#stockAuditModal) بخيارات DEC-05 والباركود والعد الأعمى وتنبيه 409 وتطابق dist بايت-لبايت', () => {
  const srcPath = path.resolve(process.cwd(), 'frontend/index.html');
  const distPath = path.resolve(process.cwd(), 'dist/mashroui-min-beiti-v2.html');
  const html = fs.readFileSync(srcPath, 'utf8');
  const dist = fs.readFileSync(distPath, 'utf8');

  // تطابق بايت-لبايت بين النسخة الأمامية والنسخة المستقلة
  const h1 = crypto.createHash('sha256').update(html).digest('hex');
  const h2 = crypto.createHash('sha256').update(dist).digest('hex');
  assert.equal(h1, h2, 'يجب تطابق frontend/index.html مع dist/mashroui-min-beiti-v2.html بايت-لبايت');

  // عناصر شاشة الجرد الأساسية
  for (const token of [
    'id="btnOpenStockAudit"',
    'id="stockAuditModal"',
    'id="audWarehouseSelect"',
    'id="audScopeSelect"',
    'id="audPolicySelect"',
    'value="allow_with_delta"',
    'value="freeze_scope"',
    'id="audBlindCheck"',
    'id="audBarcodeInput"',
    'id="audScanModeSelect"',
    'id="audStaleBanner"',
    'id="btnRefreshAuditSnapshot"',
    'id="btnSubmitAuditReview"',
    'id="btnApproveStockAudit"',
    'id="btnPrintStockAudit"',
    '/api/stock-audits',
    'STALE_AUDIT_SNAPSHOT',
  ]) {
    assert.ok(html.includes(token), `يجب وجود العنصر ${token} في واجهة الجرد`);
  }
});

test('STEP 96 [UI 2/2] — ضوابط أمان الواجهة: فصل زر الاعتماد (audit.approve) عن شاشة العد (audit.count) وتسجيل stockAuditModal في MODAL_IDS', () => {
  const html = fs.readFileSync(path.resolve(process.cwd(), 'frontend/index.html'), 'utf8');
  assert.ok(html.includes('function canCountAudit()'), 'وجود دالة التحقق canCountAudit()');
  assert.ok(html.includes('function canApproveAudit()'), 'وجود دالة التحقق canApproveAudit()');
  assert.ok(html.includes("permissionsJson['audit.approve']"), 'ربط canApproveAudit بصلاحية audit.approve');
  assert.ok(html.includes("permissionsJson['audit.count']"), 'ربط canCountAudit بصلاحية audit.count');
  assert.ok(html.includes("'stockAuditModal'"), 'تسجيل stockAuditModal داخل MODAL_IDS');
  assert.ok(
    html.includes("const showApproveBtn = Boolean(s.status === 'in_review' && canApproveAudit());"),
    'فصل زر الاعتماد بحيث لا يظهر إلا في in_review ولحاملي audit.approve فقط'
  );
});
