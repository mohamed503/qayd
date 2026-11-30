/**
 * طبقة التخزين الدائم الموحّدة (v4.0 — Supabase/PostgreSQL الكامل + Local Disk المستقل)
 *
 * 1. SupabasePersistenceAdapter:
 *    - لا يعتمد على القرص المحلي كمصدر قراءة أو كتابة إطلاقاً.
 *    - يتحقق بصرامة من أن جميع المعرّفات المتجهة لأعمدة UUID هي UUID قياسية صالحة (لا تمرير لمعرّفات نصية مثل prj_xxx).
 *    - يقرأ جميع جداول المشروع الـ 19 مباشرة من Supabase REST API بأعمدة محددة (بدون select=*) وترتيب مستقر وتصفح Range لمنع بتر PostgREST عند 1000 صف.
 *    - يحفظ اللقطة كاملةً في معاملة PostgreSQL ACID واحدة عبر RPC (`save_tenant_snapshot_atomic`) مع حذف آمن للقديم وحماية عزل المستأجرين.
 *
 * 2. DiskPersistenceAdapter:
 *    - خيار مستقل تماماً للتشغيل المحلي بدون إنترنت بحفظ ذري (`write-then-rename`) على القرص الصلب.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { assertValidUUID, isValidUUID, deterministicUUID } from '../src/core/money.js';
import { buildCustomerDirectory } from '../src/core/crm.js';

const PAGE_CHUNK_SIZE = 1000;

const MANDATORY_TABLES = new Set([
  'projects', 'project_settings', 'subscriptions', 'subscription_payments',
  'audit_logs', 'activation_vouchers', 'platform_announcements',
  'saas_plans', 'manual_payment_requests', 'tenant_usage_metrics',
  'logistics_partners', 'courier_settlements', 'purchase_invoices',
  'employees', 'employee_advances', 'salary_payments', 'coupons',
]);

const MANDATORY_RPCS = new Set([
  'save_complete_system_state_atomic',
  'save_tenant_snapshot_atomic',
  'save_tenant_phase11_12_atomic',
]);

const SYSTEM_PAYLOAD_WARN_BYTES = 4 * 1024 * 1024;

const PLACEHOLDER_ENV_RE = /YOUR_PROJECT_REF|REPLACE_WITH|YOUR_|DUMMY|EXAMPLE|CHANGEME/i;

function isConfiguredEnvValue(val) {
  const s = String(val || '').trim();
  return s.length >= 6 && !PLACEHOLDER_ENV_RE.test(s);
}

function sanitizeSupabaseErrorText(text, secrets = []) {
  let out = String(text || '').slice(0, 320);
  for (const s of secrets) {
    const clean = String(s || '').trim();
    if (clean.length >= 8) out = out.split(clean).join('[REDACTED]');
  }
  out = out.replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,}/g, '[REDACTED_JWT]');
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._-]{12,}/gi, '$1[REDACTED_TOKEN]');
  return out;
}

export function stripSnapshotQuantities(snapshot = {}) {
  if (!snapshot || typeof snapshot !== 'object') return {};
  const next = { ...snapshot };
  if (Array.isArray(snapshot.inventory)) {
    next.inventory = snapshot.inventory.map((item) => {
      if (!item || typeof item !== 'object') return item;
      const { qty, ...descriptive } = item;
      return descriptive;
    });
  }
  delete next.inventoryMovements;
  return next;
}

export function stripVariantQuantities(variants = []) {
  if (!Array.isArray(variants)) return [];
  return variants.map((v) => {
    if (!v || typeof v !== 'object') return v;
    const { stock, stock_qty, ...descriptive } = v;
    return descriptive;
  });
}

export function classifySupabaseError({ operation, resource, status = 0, bodyText = '', cause = null, secrets = [], requiredMigration = null }) {
  const safeBody = sanitizeSupabaseErrorText(bodyText || cause?.message || '', secrets);
  let code = 'SUPABASE_QUERY_FAILED';
  let category = 'Query Failed';
  let statusCode = 502;

  if (cause && !status) {
    code = 'SUPABASE_CONNECTION_FAILED';
    category = 'Connection Failed';
    statusCode = 503;
  } else if (status === 401) {
    code = 'SUPABASE_AUTH_FAILED';
    category = 'Authentication Failed';
    statusCode = 502;
  } else if (status === 403 || /\b42501\b|permission denied|row-level security/i.test(safeBody)) {
    code = 'SUPABASE_PERMISSION_DENIED';
    category = 'Permission Denied';
    statusCode = 502;
  } else if (
    (operation === 'RPC' && (status === 404 || /PGRST202|42883|Could not find the function|does not exist/i.test(safeBody))) ||
    /\b42703\b|column .* does not exist/i.test(safeBody)
  ) {
    code = 'SUPABASE_MIGRATION_MISSING';
    category = 'Migration Missing';
    statusCode = 503;
  } else if (status === 404 || /PGRST205|42P01|Could not find the table|relation .* does not exist/i.test(safeBody)) {
    code = 'SUPABASE_TABLE_MISSING';
    category = 'Table Missing';
    statusCode = 503;
  } else if (status === 400 || /\b(22P02|23505|23503|23514|23502)\b/i.test(safeBody)) {
    code = 'SUPABASE_SCHEMA_ERROR';
    category = 'Schema / Data Error';
    statusCode = 400;
  } else if (status >= 500) {
    code = 'SUPABASE_SERVER_ERROR';
    category = 'Server Error';
    statusCode = 503;
  }

  const migHint = requiredMigration ? ` (تحقق من تطبيق ${requiredMigration})` : '';
  const err = new Error(`Supabase ${operation} [${resource}] ${category}${status ? ` (${status})` : ''}${migHint}: ${safeBody}`);
  err.code = code;
  err.category = category;
  err.statusCode = statusCode;
  err.httpStatus = status || null;
  err.resource = resource;
  err.operation = operation;
  if (requiredMigration) err.requiredMigration = requiredMigration;
  return err;
}


export class DiskPersistenceAdapter {
  constructor(dataDir) {
    this.mode = 'local-disk';
    this.dataDir = dataDir || path.resolve(process.cwd(), 'data');
    this.tenantsDir = path.join(this.dataDir, 'tenants');
    fs.mkdirSync(this.tenantsDir, { recursive: true });
  }

  _tryParseJsonFile(filePath) {
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed === null || typeof parsed !== 'object') return { ok: false, error: new Error('Invalid JSON root type') };
      return { ok: true, data: parsed };
    } catch (err) {
      return { ok: false, error: err };
    }
  }

  _atomicWrite(filePath, obj) {
    // حفظ نسخة احتياطية سليمة واحدة (.bak) قبل استبدال الملف الحالي (STEP 15 / speed-engineer Tier S)
    if (fs.existsSync(filePath)) {
      const currentCheck = this._tryParseJsonFile(filePath);
      if (currentCheck.ok) {
        const bakTmp = `${filePath}.bak.${process.pid}.${Date.now()}.tmp`;
        fs.copyFileSync(filePath, bakTmp);
        fs.renameSync(bakTmp, `${filePath}.bak`);
      }
    }
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(obj, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
  }

  _safeRead(filePath, fallback = null) {
    const bakPath = `${filePath}.bak`;
    const hasMain = fs.existsSync(filePath);
    const hasBak = fs.existsSync(bakPath);

    if (!hasMain && !hasBak) {
      return fallback;
    }

    if (hasMain) {
      const mainRes = this._tryParseJsonFile(filePath);
      if (mainRes.ok) return mainRes.data;

      // عزل الملف التالف فوراً لمنع فقدانه أو الكتابة فوقه صامتاً
      const corruptPath = `${filePath}.corrupt.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`;
      try {
        fs.renameSync(filePath, corruptPath);
      } catch {
        fs.copyFileSync(filePath, corruptPath);
        fs.unlinkSync(filePath);
      }
      console.warn(`[DiskPersistence] تم عزل ملف JSON تالف: ${path.basename(filePath)} -> ${path.basename(corruptPath)}`);

      if (hasBak) {
        const bakRes = this._tryParseJsonFile(bakPath);
        if (bakRes.ok) {
          const restoreTmp = `${filePath}.restore.${process.pid}.${Date.now()}.tmp`;
          fs.copyFileSync(bakPath, restoreTmp);
          fs.renameSync(restoreTmp, filePath);
          console.warn(`[DiskPersistence] تمت استعادة ${path.basename(filePath)} تلقائياً من النسخة الاحتياطية .bak`);
          return bakRes.data;
        }
      }

      const err = new Error(`تلف ملف التخزين المحلي (${path.basename(filePath)}) ولا توجد نسخة احتياطية سليمة للاستعادة`);
      err.code = 'STORAGE_CORRUPTED';
      err.corruptPath = corruptPath;
      throw err;
    }

    // في حال فقدان الملف الرئيسي مع وجود .bak سليمة
    const bakOnlyRes = this._tryParseJsonFile(bakPath);
    if (bakOnlyRes.ok) {
      const restoreTmp = `${filePath}.restore.${process.pid}.${Date.now()}.tmp`;
      fs.copyFileSync(bakPath, restoreTmp);
      fs.renameSync(restoreTmp, filePath);
      console.warn(`[DiskPersistence] تمت استعادة ${path.basename(filePath)} من النسخة الاحتياطية .bak`);
      return bakOnlyRes.data;
    }

    const err = new Error(`ملف النسخة الاحتياطية (${path.basename(bakPath)}) تالف ولا يمكن الاستعادة`);
    err.code = 'STORAGE_CORRUPTED';
    throw err;
  }

  async loadSystemState() {
    return this._safeRead(path.join(this.dataDir, 'system.json'), { auth: null, subscriptions: null });
  }

  async saveSystemState(systemData) {
    this._atomicWrite(path.join(this.dataDir, 'system.json'), systemData);
  }

  async loadTenantState(tenantId) {
    const cleanId = String(tenantId || '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (!cleanId) throw new Error('معرّف المشروع (tenantId) غير صالح');
    return this._safeRead(path.join(this.tenantsDir, `${cleanId}.json`), null);
  }

  async updateMemberPermissions(projectId, actorUserId, targetUserId, permissionsJson) {
    if (!permissionsJson || typeof permissionsJson !== 'object' || Array.isArray(permissionsJson)) {
      const err = new Error('INVALID_PERMISSIONS_JSON');
      err.statusCode = 400;
      throw err;
    }
    const sys = await this.loadSystemState();
    const users = Array.isArray(sys?.users) ? sys.users : [];
    const actor = users.find((u) => u.id === actorUserId);
    const target = users.find((u) => u.id === targetUserId && u.tenantId === projectId);
    if (!actor || actor.tenantId !== projectId || actor.role !== 'owner') {
      const err = new Error('FORBIDDEN_OWNER_ONLY');
      err.statusCode = 403;
      throw err;
    }
    if (!target || target.role === 'owner') {
      const err = new Error('MEMBER_NOT_FOUND_OR_OWNER_PROTECTED');
      err.statusCode = 404;
      throw err;
    }
    target.permissionsJson = { ...permissionsJson };
    await this.saveSystemState(sys);
    return { ok: true, target_user_id: targetUserId, permissions_json: target.permissionsJson };
  }

  async saveTenantState(tenantId, state) {
    const cleanId = String(tenantId || '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (!cleanId) throw new Error('معرّف المشروع (tenantId) غير صالح');
    const filePath = path.join(this.tenantsDir, `${cleanId}.json`);
    // تحقق تفاؤلي خفيف (stateVersion) لمنع Lost Updates عبر العمليات/الكاش (STEP 18 / Tier S)
    if (Number.isFinite(state?.stateVersion) && fs.existsSync(filePath)) {
      const diskRes = this._tryParseJsonFile(filePath);
      if (diskRes.ok && Number.isFinite(diskRes.data?.stateVersion) && diskRes.data.stateVersion > state.stateVersion) {
        const err = new Error('تعارض تزامن: تم تحديث بيانات المشروع من طلب أحدث، يرجى إعادة المحاولة');
        err.code = 'CONCURRENCY_CONFLICT';
        err.statusCode = 409;
        throw err;
      }
    }
    if (state && typeof state === 'object') {
      state.stateVersion = (Number(state.stateVersion) || 0) + 1;
    }
    this._atomicWrite(filePath, state);
  }

  async findTenantIdBySlug(slug) {
    const cleanSlug = String(slug || '').trim().toLowerCase().replace(/[^a-z0-9-_]/g, '');
    if (!cleanSlug || !fs.existsSync(this.tenantsDir)) return null;
    const files = fs.readdirSync(this.tenantsDir).filter((f) => f.endsWith('.json') && !f.includes('.corrupt.') && !f.endsWith('.bak'));
    for (const file of files) {
      const parsed = this._tryParseJsonFile(path.join(this.tenantsDir, file));
      if (!parsed.ok || !parsed.data || typeof parsed.data !== 'object') continue;
      const cur = String(parsed.data.storeSlug || '').trim().toLowerCase();
      if (cur && cur === cleanSlug) {
        return parsed.data.tenantId || file.replace(/\.json$/, '');
      }
    }
    return null;
  }
}

export class SupabasePersistenceAdapter {
  constructor({ url, serviceRoleKey, strictSchema = true } = {}) {
    if (!url || !serviceRoleKey) {
      throw new Error('SupabasePersistenceAdapter requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY');
    }
    this.mode = 'supabase-postgres';
    this.url = String(url).replace(/\/$/, '');
    this.serviceRoleKey = serviceRoleKey;
    this.strictSchema = strictSchema !== false;
    this.tables = [
      'projects', 'project_settings', 'subscriptions', 'subscription_payments',
      'suppliers', 'inventory_items', 'purchases', 'products', 'product_recipes',
      'customers', 'orders', 'order_items', 'inventory_movements', 'invoices',
      'payments', 'sales_returns', 'expenses', 'balance_items',
      'financial_ledger', 'marketing_campaigns', 'audit_logs',
      'activation_vouchers', 'platform_announcements', 'saas_plans', 'manual_payment_requests', 'tenant_usage_metrics',
      'logistics_partners', 'courier_settlements', 'purchase_invoices',
      'employees', 'employee_advances', 'salary_payments', 'coupons',
    ];
  }

  _headers(extra = {}) {
    return {
      apikey: this.serviceRoleKey,
      Authorization: `Bearer ${this.serviceRoleKey}`,
      'Content-Type': 'application/json',
      ...extra,
    };
  }

  /**
   * جلب صفوف الجدول بأعمدة محددة وتصفح Range تدريجي يمنع البتر الصامت عند 1000 صف في PostgREST
   */
  async _getRows(table, query = '', { requiredMigration = null } = {}) {
    const all = [];
    let offset = 0;
    while (true) {
      let res;
      try {
        res = await fetch(`${this.url}/rest/v1/${table}${query ? `?${query}` : ''}`, {
          method: 'GET',
          headers: this._headers({
            'Range-Unit': 'items',
            Range: `${offset}-${offset + PAGE_CHUNK_SIZE - 1}`,
          }),
        });
      } catch (netErr) {
        throw classifySupabaseError({
          operation: 'GET',
          resource: table,
          cause: netErr,
          secrets: [this.serviceRoleKey],
          requiredMigration,
        });
      }
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        throw classifySupabaseError({
          operation: 'GET',
          resource: table,
          status: res.status,
          bodyText: txt,
          secrets: [this.serviceRoleKey],
          requiredMigration,
        });
      }
      const batch = await res.json();
      if (!Array.isArray(batch) || batch.length === 0) break;
      all.push(...batch);
      if (batch.length < PAGE_CHUNK_SIZE) break;
      offset += PAGE_CHUNK_SIZE;
    }
    return all;
  }

  async _upsertRows(table, rows, { requiredMigration = null } = {}) {
    if (!Array.isArray(rows) || rows.length === 0) return;
    let res;
    try {
      res = await fetch(`${this.url}/rest/v1/${table}`, {
        method: 'POST',
        headers: this._headers({ Prefer: 'resolution=merge-duplicates' }),
        body: JSON.stringify(rows),
      });
    } catch (netErr) {
      throw classifySupabaseError({
        operation: 'UPSERT',
        resource: table,
        cause: netErr,
        secrets: [this.serviceRoleKey],
        requiredMigration,
      });
    }
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw classifySupabaseError({
        operation: 'UPSERT',
        resource: table,
        status: res.status,
        bodyText: txt,
        secrets: [this.serviceRoleKey],
        requiredMigration,
      });
    }
  }

  async _getRowsOptional(table, query = '', { allowMissing = false, requiredMigration = null } = {}) {
    if (this.strictSchema && MANDATORY_TABLES.has(table) && !allowMissing) {
      return this._getRows(table, query, { requiredMigration });
    }
    try {
      return await this._getRows(table, query, { requiredMigration });
    } catch (err) {
      if (allowMissing && (err?.code === 'SUPABASE_TABLE_MISSING' || err?.httpStatus === 404)) {
        return [];
      }
      throw err;
    }
  }

  async _callRpc(fnName, params, { requiredMigration = null } = {}) {
    let res;
    try {
      res = await fetch(`${this.url}/rest/v1/rpc/${fnName}`, {
        method: 'POST',
        headers: this._headers(),
        body: JSON.stringify(params),
      });
    } catch (netErr) {
      throw classifySupabaseError({
        operation: 'RPC',
        resource: fnName,
        cause: netErr,
        secrets: [this.serviceRoleKey],
        requiredMigration,
      });
    }
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw classifySupabaseError({
        operation: 'RPC',
        resource: fnName,
        status: res.status,
        bodyText: txt,
        secrets: [this.serviceRoleKey],
        requiredMigration,
      });
    }
    return res.json();
  }

  async _callRpcOptional(fnName, params, { allowMissing = false, requiredMigration = null } = {}) {
    if (this.strictSchema && MANDATORY_RPCS.has(fnName) && !allowMissing) {
      return this._callRpc(fnName, params, { requiredMigration });
    }
    try {
      return await this._callRpc(fnName, params, { requiredMigration });
    } catch (err) {
      if (allowMissing && (err?.code === 'SUPABASE_MIGRATION_MISSING' || err?.httpStatus === 404)) {
        return { ok: false, skipped: true, reason: err.code };
      }
      throw err;
    }
  }

  /**
   * التحقق الصارم من جميع معرّفات UUID داخل اللقطة قبل إرسالها إلى PostgreSQL
   */
  _validateSnapshotUUIDs(tenantId, state) {
    assertValidUUID(tenantId, 'tenantId');
    if (state.ownerId) assertValidUUID(state.ownerId, 'ownerId');

    const collections = [
      ['suppliers', state.suppliers],
      ['inventory', state.inventory],
      ['menuItems', state.menuItems],
      ['bookings', state.bookings],
      ['purchases', state.purchases],
      ['inventoryMovements', state.inventoryMovements],
      ['invoices', state.invoices],
      ['payments', state.payments],
      ['returns', state.returns],
      ['expenses', state.expenses],
      ['balanceItems', state.balanceItems],
      ['ledger', state.ledger],
      ['campaigns', state.campaigns],
      ['auditLog', state.auditLog],
      ['logisticsPartners', state.logisticsPartners],
      ['courierSettlements', state.courierSettlements],
      ['purchaseInvoices', state.purchaseInvoices],
      ['employees', state.employees],
      ['employeeAdvances', state.employeeAdvances],
      ['salaryPayments', state.salaryPayments],
      ['coupons', state.coupons],
      ['marketingCoach.recommendations', state.marketingCoach?.recommendations],
    ];
    for (const [colName, arr] of collections) {
      for (const item of arr || []) {
        assertValidUUID(item?.id, `${colName}.id`);
      }
    }
    for (const p of state.menuItems || []) {
      for (const r of p.recipe || []) {
        assertValidUUID(r?.inventoryItemId, 'product_recipes.inventoryItemId');
      }
    }
    for (const o of state.bookings || []) {
      for (const li of o.lineItems || []) {
        if (li.productId) assertValidUUID(li.productId, 'order_items.productId');
      }
    }
    for (const inv of state.invoices || []) {
      if (inv.orderId) assertValidUUID(inv.orderId, 'invoices.orderId');
    }
    for (const pay of state.payments || []) {
      if (pay.invoiceId) assertValidUUID(pay.invoiceId, 'payments.invoiceId');
      if (pay.orderId) assertValidUUID(pay.orderId, 'payments.orderId');
    }
    for (const ret of state.returns || []) {
      if (ret.invoiceId) assertValidUUID(ret.invoiceId, 'sales_returns.invoiceId');
      if (ret.orderId) assertValidUUID(ret.orderId, 'sales_returns.orderId');
    }
  }

  /**
   * قراءة حالة الاشتراكات والمدفوعات وسجل تدقيق الإدارة مباشرة من Supabase
   */
  async loadSystemState() {
    const [subsRows, payRows, adminAuditRows, voucherRows, announcementRows, planRows, manualPayRows, usageRows] = await Promise.all([
      this._getRows('subscriptions', 'select=id,project_id,plan,status,activation_code,starts_at,expires_at,price_lyd,payment_method,cancel_at_period_end,auto_renew,cancelled_at,created_at&order=created_at.desc,id.desc', { requiredMigration: 'Migration 012' }),
      this._getRows('subscription_payments', 'select=id,subscription_id,project_id,amount_lyd,payment_method,idempotency_key,paid_at&order=paid_at.desc,id.desc', { requiredMigration: 'Migration 012' }),
      this._getRows('audit_logs', 'project_id=is.null&select=id,actor_role,action,entity_id,details,created_at&order=created_at.desc,id.desc', { requiredMigration: 'Migration 001' }),
      this._getRows('activation_vouchers', 'select=id,code,plan,days,price_lyd,note,status,used_by_project_id,used_at,revoked_at,created_at&order=created_at.desc,id.desc', { requiredMigration: 'Migration 011' }),
      this._getRows('platform_announcements', 'select=id,title,body,tone,active,created_at&order=created_at.desc,id.desc', { requiredMigration: 'Migration 011' }),
      this._getRows('saas_plans', 'select=id,name,pricing_status,configured_price_lyd,default_days,trial_days,limits_json,active,updated_at', { requiredMigration: 'Migration 012' }),
      this._getRows('manual_payment_requests', 'select=id,project_id,plan_id,days,amount_lyd,payment_method,reference_no,note,status,idempotency_key,admin_note,verified_at,created_at&order=created_at.desc,id.desc', { requiredMigration: 'Migration 012' }),
      this._getRows('tenant_usage_metrics', 'select=id,project_id,month_key,storage_bytes,operations_count,ai_tokens,ai_cost_usd,support_minutes,estimated_cost_lyd,updated_at&order=updated_at.desc', { requiredMigration: 'Migration 012' }),
    ]);
    const planCatalog = {};
    for (const pl of planRows || []) {
      if (!pl || !pl.id) continue;
      planCatalog[pl.id] = {
        id: pl.id,
        name: pl.name || pl.id,
        pricingStatus: pl.pricing_status || 'pending_market_study',
        configuredPriceLYD: pl.configured_price_lyd != null ? Number(pl.configured_price_lyd) : null,
        price: pl.configured_price_lyd != null ? Number(pl.configured_price_lyd) : 0,
        defaultDays: Number(pl.default_days) || 30,
        trialDays: Number(pl.trial_days) || 7,
        limits: pl.limits_json && typeof pl.limits_json === 'object' ? pl.limits_json : {},
        active: pl.active !== false,
        updatedAt: pl.updated_at || null,
      };
    }
    return {
      auth: null,
      subscriptions: {
        ...(Object.keys(planCatalog).length > 0 ? { planCatalog } : {}),
        subscriptions: (subsRows || []).map((s) => ({
          id: s.id,
          tenantId: s.project_id,
          plan: s.plan,
          status: s.status,
          code: s.activation_code,
          startsAt: s.starts_at,
          expiresAt: s.expires_at,
          price: Number(s.price_lyd) || 0,
          paymentMethod: s.payment_method || '',
          cancelAtPeriodEnd: Boolean(s.cancel_at_period_end),
          autoRenew: Boolean(s.auto_renew),
          cancelledAt: s.cancelled_at || null,
          createdAt: s.created_at,
        })),
        payments: (payRows || []).map((p) => ({
          id: p.id,
          subscriptionId: p.subscription_id,
          tenantId: p.project_id,
          amount: Number(p.amount_lyd) || 0,
          paymentMethod: p.payment_method || '',
          idempotencyKey: p.idempotency_key || null,
          date: p.paid_at,
        })),
        manualPaymentRequests: (manualPayRows || []).map((r) => ({
          id: r.id,
          tenantId: r.project_id,
          plan: r.plan_id || 'basic',
          days: Number(r.days) || 30,
          amountLYD: Number(r.amount_lyd) || 0,
          paymentMethod: r.payment_method || 'موبي كاش',
          referenceNo: r.reference_no || '',
          note: r.note || '',
          status: r.status || 'pending_verification',
          idempotencyKey: r.idempotency_key || null,
          adminNote: r.admin_note || '',
          verifiedAt: r.verified_at || null,
          createdAt: r.created_at,
        })),
        tenantUsageMetrics: (usageRows || []).map((u) => ({
          id: u.id,
          tenantId: u.project_id,
          monthKey: u.month_key,
          storageBytes: Number(u.storage_bytes) || 0,
          operationsCount: Number(u.operations_count) || 0,
          aiTokens: Number(u.ai_tokens) || 0,
          aiCostUSD: Number(u.ai_cost_usd) || 0,
          supportMinutes: Number(u.support_minutes) || 0,
          estimatedCostLYD: Number(u.estimated_cost_lyd) || 0,
          updatedAt: u.updated_at || null,
        })),
        adminAudit: (adminAuditRows || []).map((a) => ({
          id: a.id,
          actor: a.actor_role || 'admin',
          action: a.action,
          targetId: a.entity_id || '',
          details: a.details || '',
          createdAt: a.created_at,
        })),
        vouchers: (voucherRows || []).map((v) => ({
          id: v.id,
          code: v.code,
          plan: v.plan || 'full',
          days: Number(v.days) || 30,
          price: Number(v.price_lyd) || 0,
          note: v.note || '',
          status: v.status || 'unused',
          usedByTenantId: v.used_by_project_id || null,
          usedAt: v.used_at || null,
          revokedAt: v.revoked_at || null,
          createdAt: v.created_at,
        })),
        announcements: (announcementRows || []).map((a) => ({
          id: a.id,
          title: a.title || '',
          body: a.body || '',
          tone: a.tone || 'info',
          active: a.active !== false,
          createdAt: a.created_at,
        })),
      },
    };
  }

  async saveSystemState(systemData) {
    const subs = (systemData?.subscriptions?.subscriptions || []).map((s) => ({
      id: assertValidUUID(s.id, 'subscriptions.id'),
      project_id: assertValidUUID(s.tenantId, 'subscriptions.project_id'),
      plan: s.plan,
      status: s.status,
      activation_code: s.code,
      starts_at: s.startsAt,
      expires_at: s.expiresAt,
      price_lyd: s.price,
      payment_method: s.paymentMethod,
      cancel_at_period_end: Boolean(s.cancelAtPeriodEnd),
      auto_renew: Boolean(s.autoRenew),
      cancelled_at: s.cancelledAt || null,
    }));
    const subPays = (systemData?.subscriptions?.payments || []).map((p) => ({
      id: assertValidUUID(p.id, 'subscription_payments.id'),
      subscription_id: assertValidUUID(p.subscriptionId, 'subscription_payments.subscription_id'),
      project_id: assertValidUUID(p.tenantId, 'subscription_payments.project_id'),
      amount_lyd: p.amount,
      payment_method: p.paymentMethod || 'يدوي',
      idempotency_key: p.idempotencyKey ? String(p.idempotencyKey).trim() : null,
      paid_at: p.date,
    }));
    const adminAudits = (systemData?.subscriptions?.adminAudit || [])
      .filter((a) => isValidUUID(a?.id))
      .map((a) => ({
        id: a.id,
        project_id: null,
        actor_role: a.actor || 'admin',
        action: a.action,
        entity_type: 'subscription',
        entity_id: String(a.targetId || ''),
        details: String(a.details || ''),
      }));

    const vouchers = (systemData?.subscriptions?.vouchers || [])
      .filter((v) => isValidUUID(v?.id))
      .map((v) => ({
        id: v.id,
        code: v.code,
        plan: v.plan || 'full',
        days: Number(v.days) || 30,
        price_lyd: Number(v.price) || 0,
        note: v.note || '',
        status: v.status || 'unused',
        used_by_project_id: isValidUUID(v.usedByTenantId) ? v.usedByTenantId : null,
        used_at: v.usedAt || null,
        revoked_at: v.revokedAt || null,
        created_at: v.createdAt || new Date().toISOString(),
      }));
    const announcements = (systemData?.subscriptions?.announcements || [])
      .filter((a) => isValidUUID(a?.id))
      .map((a) => ({
        id: a.id,
        title: a.title || '',
        body: a.body || '',
        tone: a.tone || 'info',
        active: a.active !== false,
        created_at: a.createdAt || new Date().toISOString(),
      }));

    const plansPayload = Object.values(systemData?.subscriptions?.planCatalog || {}).map((pl) => ({
      id: pl.id,
      name: pl.name || pl.id,
      pricing_status: pl.pricingStatus || 'pending_market_study',
      configured_price_lyd: pl.configuredPriceLYD != null ? Number(pl.configuredPriceLYD) : null,
      default_days: Number(pl.defaultDays) || 30,
      trial_days: Number(pl.trialDays) || 7,
      limits_json: pl.limits || {},
      active: pl.active !== false,
    }));
    const manualReqsPayload = (systemData?.subscriptions?.manualPaymentRequests || [])
      .filter((r) => isValidUUID(r?.id) && isValidUUID(r?.tenantId))
      .map((r) => ({
        id: r.id,
        project_id: r.tenantId,
        plan_id: r.plan || 'basic',
        days: Number(r.days) || 30,
        amount_lyd: Number(r.amountLYD) || 0,
        payment_method: r.paymentMethod || 'موبي كاش',
        reference_no: r.referenceNo || '',
        note: r.note || '',
        status: r.status || 'pending_verification',
        idempotency_key: r.idempotencyKey ? String(r.idempotencyKey).trim() : null,
        admin_note: r.adminNote || '',
        verified_at: r.verifiedAt || null,
        created_at: r.createdAt || new Date().toISOString(),
      }));
    const usageMetricsPayload = (systemData?.subscriptions?.tenantUsageMetrics || [])
      .filter((u) => isValidUUID(u?.id) && isValidUUID(u?.tenantId))
      .map((u) => ({
        id: u.id,
        project_id: u.tenantId,
        month_key: u.monthKey,
        storage_bytes: Number(u.storageBytes) || 0,
        operations_count: Number(u.operationsCount) || 0,
        ai_tokens: Number(u.aiTokens) || 0,
        ai_cost_usd: Number(u.aiCostUSD) || 0,
        support_minutes: Number(u.supportMinutes) || 0,
        estimated_cost_lyd: Number(u.estimatedCostLYD) || 0,
      }));

    // حفظ ذري موحّد لجميع كيانات النظام وSaaS في معاملة PostgreSQL واحدة فقط (STEP 60.7 / Migration 015)
    const unifiedPayload = {
      p_subscriptions: subs,
      p_payments: subPays,
      p_admin_audits: adminAudits,
      p_vouchers: vouchers,
      p_announcements: announcements,
      p_plans: plansPayload,
      p_manual_payment_requests: manualReqsPayload,
      p_tenant_usage_metrics: usageMetricsPayload,
    };

    const payloadBytes = Buffer.byteLength(JSON.stringify(unifiedPayload), 'utf8');
    if (payloadBytes > SYSTEM_PAYLOAD_WARN_BYTES) {
      console.warn(`[SupabasePersistence] تحذير: حجم حمولة save_complete_system_state_atomic بلغ ${(payloadBytes / (1024 * 1024)).toFixed(2)} MB (العتبة الإرشادية 4 MB)`);
    }

    const res = await this._callRpc('save_complete_system_state_atomic', unifiedPayload, {
      requiredMigration: 'Migration 015',
    });
    if (!res || res.ok !== true) {
      const err = new Error('فشل الحفظ الذري الموحّد لحالة النظام وSaaS في PostgreSQL (save_complete_system_state_atomic)');
      err.code = 'SUPABASE_COMPLETE_SYSTEM_SAVE_FAILED';
      err.statusCode = 503;
      throw err;
    }
    return res;
  }

  /**
   * قراءة جميع بيانات المشروع مباشرة من جداول Supabase بأعمدة محددة وترتيب مستقر — صفر أقسام فارغة!
   */
  async loadTenantState(tenantId) {
    const validTid = assertValidUUID(tenantId, 'tenantId');
    const pid = encodeURIComponent(validTid);
    const projects = await this._getRows(
      'projects',
      `id=eq.${pid}&select=id,owner_id,slug,name,category,stage,whatsapp_phone,description,return_policy,payment_methods`
    );
    if (!Array.isArray(projects) || projects.length === 0) return null;
    const p = projects[0];

    const [
      settingsRows, suppliers, inventory, purchases, products, recipes,
      customers, orders, orderItems, movements, invoices, payments,
      salesReturns, expenses, balanceItems, ledger, campaigns, auditLogs,
      logisticsPartners, courierSettlements, purchaseInvoices,
      employees, employeeAdvances, salaryPayments, coupons,
    ] = await Promise.all([
      this._getRows('project_settings', `project_id=eq.${pid}&select=dark_mode,ui_theme,refund_delivery_on_return,business_sector,fx_rates,feasibility,marketing_coach,doctor_case,tpl_filter,tpl_brand,tpl_product,active_challenge_level,demo_unlock_all,store_delivery_fee,calc,crm_meta,academy,trainer,completed_level_tasks,content_calendar,saved_products,cart`),
      this._getRows('suppliers', `project_id=eq.${pid}&select=id,name,phone,city,notes,balance_lyd&order=created_at.desc,id.desc`),
      this._getRows('inventory_items', `project_id=eq.${pid}&select=id,supplier_id,name,unit,qty,min_qty,unit_cost_lyd&order=created_at.desc,id.desc`),
      this._getRows('purchases', `project_id=eq.${pid}&select=id,supplier_id,supplier_name,inventory_item_id,item_name,qty,unit,unit_cost_lyd,total_cost_lyd,purchase_date,note&order=purchase_date.desc,id.desc`),
      this._getRows('products', `project_id=eq.${pid}&select=id,name,category,description,image_url,price_lyd,unit_cost_lyd,is_active,variants_json&order=created_at.desc,id.desc`),
      this._getRows('product_recipes', `project_id=eq.${pid}&select=product_id,inventory_item_id,qty_per_unit,unit`),
      this._getRows('customers', `project_id=eq.${pid}&select=id,customer_key,name,phone,segment,loyalty_points,marketing_opt_in,notes_json`),
      this._getRows('orders', `project_id=eq.${pid}&select=id,order_no,customer_name,customer_phone,items_text,delivery_address,courier_name,delivery_date,delivery_time,payment_method,shipping_payer,variant_label,custom_note,pre_order_json,status,subtotal_lyd,delivery_fee_lyd,paid_lyd,cogs_lyd,stock_deducted,stock_restored,invoiced,notes&order=created_at.desc,id.desc`),
      this._getRows('order_items', `project_id=eq.${pid}&select=order_id,product_id,product_name,qty,unit_price_lyd,unit_cost_lyd,line_total_lyd`),
      this._getRows('inventory_movements', `project_id=eq.${pid}&select=id,inventory_item_id,movement_type,qty_delta,unit_cost_lyd,reference_type,reference_id,idempotency_key,note&order=created_at.desc,id.desc`),
      this._getRows('invoices', `project_id=eq.${pid}&select=id,invoice_no,order_id,customer_name,customer_phone,item_summary,subtotal_lyd,delivery_fee_lyd,total_lyd,paid_lyd,cogs_lyd,pay_method,status,invoice_date,issued_at&order=issued_at.desc,id.desc`),
      this._getRows('payments', `project_id=eq.${pid}&select=id,invoice_id,order_id,payment_type,method,amount_lyd,note,payment_date,paid_at&order=paid_at.desc,id.desc`),
      this._getRows('sales_returns', `project_id=eq.${pid}&select=id,order_id,invoice_id,amount_lyd,cogs_reversed_lyd,reason,return_date&order=return_date.desc,id.desc`),
      this._getRows('expenses', `project_id=eq.${pid}&select=id,title,category,amount_lyd,is_inventory_purchase,expense_date&order=expense_date.desc,id.desc`),
      this._getRows('balance_items', `project_id=eq.${pid}&select=id,kind,party,amount_lyd,paid_lyd,due_date,note,status&order=created_at.desc,id.desc`),
      this._getRows('financial_ledger', `project_id=eq.${pid}&select=id,entry_type,category,title,amount_lyd,direction,method,account_id,reference_type,reference_id,idempotency_key,entry_date&order=created_at.desc,id.desc`),
      this._getRows('marketing_campaigns', `project_id=eq.${pid}&select=id,name,channel,spend_lyd,leads_count,orders_count,revenue_lyd,start_date,meta_json&order=start_date.desc,id.desc`),
      this._getRows('audit_logs', `project_id=eq.${pid}&select=id,actor_role,action,entity_type,entity_id,details,created_at&order=created_at.desc,id.desc`),
      this._getRows('logistics_partners', `project_id=eq.${pid}&select=id,name,partner_type,phone,default_ship_fee_lyd,return_fee_lyd,storage_fee_per_order_lyd,warehouse_notes,created_at&order=created_at.desc,id.desc`, { requiredMigration: 'Migration 011' }),
      this._getRows('courier_settlements', `project_id=eq.${pid}&select=id,courier_name,amount_lyd,target_account,storage_fees_lyd,return_fees_lyd,note,settlement_date,created_at&order=settlement_date.desc,id.desc`, { requiredMigration: 'Migration 011' }),
      this._getRows('purchase_invoices', `project_id=eq.${pid}&select=id,invoice_no,supplier_id,supplier_name,items_json,total_amount_lyd,paid_amount_lyd,remaining_amount_lyd,status,payment_splits_json,invoice_date,note,created_at&order=invoice_date.desc,id.desc`, { requiredMigration: 'Migration 011' }),
      this._getRows('employees', `project_id=eq.${pid}&select=id,name,role_title,phone,base_salary_lyd,active,created_at&order=created_at.desc,id.desc`, { requiredMigration: 'Migration 011' }),
      this._getRows('employee_advances', `project_id=eq.${pid}&select=id,employee_id,employee_name,amount_lyd,settled_amount_lyd,payment_splits_json,advance_date,note,created_at&order=advance_date.desc,id.desc`, { requiredMigration: 'Migration 011' }),
      this._getRows('salary_payments', `project_id=eq.${pid}&select=id,employee_id,employee_name,salary_month,gross_salary_lyd,deducted_advance_lyd,net_paid_lyd,payment_splits_json,payment_date,note,created_at&order=payment_date.desc,id.desc`, { requiredMigration: 'Migration 011' }),
      this._getRows('coupons', `project_id=eq.${pid}&select=id,code,discount_type,value_lyd,min_order_lyd,max_uses,used_count,active,created_at&order=created_at.desc,id.desc`, { requiredMigration: 'Migration 011' }),
    ]);

    const cfg = (settingsRows && settingsRows[0]) || {};
    const crmMeta = (cfg.crm_meta && typeof cfg.crm_meta === 'object')
      ? { notes: {}, done: {}, loyaltyPoints: {}, optIn: {}, referrals: [], ...cfg.crm_meta }
      : { notes: {}, done: {}, loyaltyPoints: {}, optIn: {}, referrals: [] };

    for (const c of customers || []) {
      const k = c.customer_key;
      if (!k) continue;
      if (c.notes_json && Object.keys(c.notes_json).length > 0 && !crmMeta.notes[k]) {
        crmMeta.notes[k] = c.notes_json;
      }
      if (c.marketing_opt_in && crmMeta.optIn[k] === undefined) {
        crmMeta.optIn[k] = true;
      }
    }

    return {
      schemaVersion: 5,
      tenantId: validTid,
      ownerId: p.owner_id || null,
      storeName: p.name || 'مشروعي',
      storeSlug: p.slug || validTid,
      selectedCategory: p.category || 'sweets',
      selectedTrack: p.stage || 'start',
      stage: p.stage || 'start',
      storePhone: p.whatsapp_phone || '',
      storeDescription: p.description || '',
      storeDeliveryFee: Number(cfg.store_delivery_fee ?? 10),
      storeReturnPolicy: p.return_policy || 'يمكن الاستبدال خلال 24 ساعة في حال وجود خطأ في الطلب.',
      storePaymentMethods: Array.isArray(p.payment_methods) ? p.payment_methods : ['cod', 'mobicash', 'sadad'],
      darkMode: Boolean(cfg.dark_mode),
      doctorCase: cfg.doctor_case || 'ghost',
      tplFilter: cfg.tpl_filter || 'all',
      tplBrand: cfg.tpl_brand || p.name || '',
      tplProduct: cfg.tpl_product || 'المنتج الرئيسي',
      activeChallengeLevel: Number(cfg.active_challenge_level) || 1,
      demoUnlockAll: Boolean(cfg.demo_unlock_all),
      calc: (cfg.calc && typeof cfg.calc === 'object' && Object.keys(cfg.calc).length > 0) ? cfg.calc : {
        name: '', yieldQty: 1, waste: 5, packUnit: 0, batchOver: 0, hours: 0, hourlyRate: 0,
        fixedMonthly: 0, margin: 35, roundToQuarter: false, ingredients: [],
      },
      suppliers: (suppliers || []).map((s) => ({
        id: s.id, name: s.name, phone: s.phone || '', city: s.city || '', notes: s.notes || '', balance: Number(s.balance_lyd) || 0,
      })),
      inventory: (inventory || []).map((i) => ({
        id: i.id, supplierId: i.supplier_id || null, name: i.name, unit: i.unit,
        qty: Number(i.qty) || 0, min: Number(i.min_qty) || 5, unitCost: Number(i.unit_cost_lyd) || 0,
      })),
      purchases: (purchases || []).map((po) => ({
        id: po.id, supplierId: po.supplier_id || null, supplierName: po.supplier_name || 'مورد عام',
        inventoryItemId: po.inventory_item_id || null, itemName: po.item_name || '',
        qty: Number(po.qty) || 0, unit: po.unit || 'قطعة',
        unitCost: Number(po.unit_cost_lyd) || 0, totalCost: Number(po.total_cost_lyd) || 0,
        date: po.purchase_date, note: po.note || '',
      })),
      menuItems: (() => {
        const recByProd = new Map();
        for (const r of recipes || []) {
          if (!recByProd.has(r.product_id)) recByProd.set(r.product_id, []);
          recByProd.get(r.product_id).push({
            inventoryItemId: r.inventory_item_id, qtyPerUnit: Number(r.qty_per_unit) || 1, unit: r.unit || 'قطعة',
          });
        }
        return (products || []).map((pr) => ({
          id: pr.id, name: pr.name, category: pr.category || 'عام', desc: pr.description || '', img: pr.image_url || '',
          price: Number(pr.price_lyd) || 0, unitCost: Number(pr.unit_cost_lyd) || 0, isActive: pr.is_active !== false,
          ...(Array.isArray(pr.variants_json) && pr.variants_json.length > 0 ? { variants: pr.variants_json } : {}),
          recipe: recByProd.get(pr.id) || [],
        }));
      })(),
      bookings: (() => {
        const itemsByOrder = new Map();
        for (const li of orderItems || []) {
          if (!itemsByOrder.has(li.order_id)) itemsByOrder.set(li.order_id, []);
          itemsByOrder.get(li.order_id).push({
            productId: li.product_id, name: li.product_name, qty: Number(li.qty) || 1,
            unitPrice: Number(li.unit_price_lyd) || 0, unitCost: Number(li.unit_cost_lyd) || 0, lineTotal: Number(li.line_total_lyd) || 0,
          });
        }
        return (orders || []).map((o) => ({
          id: o.id, orderNo: o.order_no, customer: o.customer_name, phone: o.customer_phone || '',
          items: o.items_text || '',
          address: o.delivery_address || '', courier: o.courier_name || '', date: o.delivery_date, time: o.delivery_time || '16:00',
          payMethod: o.payment_method || 'cod', shippingPayer: o.shipping_payer === 'merchant' ? 'merchant' : 'customer',
          ...(o.variant_label ? { variantLabel: o.variant_label } : {}),
          ...(o.custom_note ? { customNote: o.custom_note } : {}),
          ...(o.pre_order_json && typeof o.pre_order_json === 'object' ? { preOrder: o.pre_order_json } : {}),
          status: o.status, total: Number(o.subtotal_lyd) || 0,
          deliveryFee: Number(o.delivery_fee_lyd) || 0, paid: Number(o.paid_lyd) || 0, deposit: Number(o.paid_lyd) || 0,
          cogs: Number(o.cogs_lyd) || 0, stockDeducted: Boolean(o.stock_deducted), stockRestored: Boolean(o.stock_restored), invoiced: Boolean(o.invoiced),
          notes: o.notes || '',
          lineItems: itemsByOrder.get(o.id) || [],
        }));
      })(),
      inventoryMovements: (movements || []).map((m) => ({
        id: m.id, inventoryItemId: m.inventory_item_id, type: m.movement_type, qtyDelta: Number(m.qty_delta) || 0,
        unitCost: Number(m.unit_cost_lyd) || 0, referenceType: m.reference_type || '', referenceId: m.reference_id || null,
        idempotencyKey: m.idempotency_key || '', note: m.note || '',
      })),
      invoices: (() => {
        const retByInv = new Map();
        for (const r of salesReturns || []) {
          if (r.invoice_id) retByInv.set(r.invoice_id, Number(((retByInv.get(r.invoice_id) || 0) + (Number(r.amount_lyd) || 0)).toFixed(3)));
        }
        return (invoices || []).map((inv) => {
          const total = Number(inv.total_lyd) || 0;
          const paid = Number(inv.paid_lyd) || 0;
          const returnedAmount = retByInv.get(inv.id) || 0;
          const remaining = inv.status === 'void' || inv.status === 'refunded'
            ? 0
            : Number(Math.max(0, total - paid - returnedAmount).toFixed(3));
          return {
            id: inv.id, invoiceNo: inv.invoice_no, orderId: inv.order_id || null, customer: inv.customer_name,
            phone: inv.customer_phone || '', item: inv.item_summary || '',
            subtotal: Number(inv.subtotal_lyd) || 0, deliveryFee: Number(inv.delivery_fee_lyd) || 0,
            amount: total, total, paid, returnedAmount, remaining,
            cogs: Number(inv.cogs_lyd) || 0, payMethod: inv.pay_method || 'cod', status: inv.status,
            date: inv.invoice_date || (inv.issued_at ? String(inv.issued_at).slice(0, 10) : ''),
          };
        });
      })(),
      payments: (payments || []).map((pay) => ({
        id: pay.id, invoiceId: pay.invoice_id || null, orderId: pay.order_id || null, type: pay.payment_type,
        method: pay.method, amount: Number(pay.amount_lyd) || 0, note: pay.note || '',
        date: pay.payment_date || (pay.paid_at ? String(pay.paid_at).slice(0, 10) : ''),
      })),
      returns: (salesReturns || []).map((r) => ({
        id: r.id, orderId: r.order_id || null, invoiceId: r.invoice_id || null,
        amount: Number(r.amount_lyd) || 0, cogsReversed: Number(r.cogs_reversed_lyd) || 0,
        reason: r.reason || '', date: r.return_date,
      })),
      expenses: (expenses || []).map((e) => ({
        id: e.id, title: e.title, cat: e.category || 'أخرى',
        amount: Number(e.amount_lyd) || 0, isInventoryPurchase: Boolean(e.is_inventory_purchase),
        date: e.expense_date,
      })),
      balanceItems: (balanceItems || []).map((b) => ({
        id: b.id, kind: b.kind, party: b.party, amount: Number(b.amount_lyd) || 0,
        paid: Number(b.paid_lyd) || 0, dueDate: b.due_date || '', note: b.note || '', status: b.status || 'open',
      })),
      ledger: (ledger || []).map((l) => ({
        id: l.id, entryType: l.entry_type, category: l.category, title: l.title,
        amount: Number(l.amount_lyd) || 0, direction: l.direction,
        ...(l.method ? { method: l.method } : {}),
        ...(l.account_id ? { accountId: l.account_id } : {}),
        referenceType: l.reference_type || '', referenceId: l.reference_id || null,
        idempotencyKey: l.idempotency_key || '', date: l.entry_date,
      })),
      campaigns: (campaigns || []).map((c) => ({
        id: c.id, name: c.name, channel: c.channel, spend: Number(c.spend_lyd) || 0,
        leads: Number(c.leads_count) || 0, orders: Number(c.orders_count) || 0,
        revenue: Number(c.revenue_lyd) || 0, date: c.start_date,
        ...(c.meta_json && typeof c.meta_json === 'object' ? c.meta_json : {}),
      })),
      auditLog: (auditLogs || []).map((a) => ({
        id: a.id, action: a.action, entityType: a.entity_type, entityId: a.entity_id || '',
        details: a.details || '', actor: a.actor_role || 'owner', createdAt: a.created_at,
      })),
      crm: crmMeta,
      academy: (cfg.academy && typeof cfg.academy === 'object') ? cfg.academy : { open: null, answers: {} },
      trainer: (cfg.trainer && typeof cfg.trainer === 'object') ? cfg.trainer : { active: null, round: 0, picks: [], best: {} },
      completedLevelTasks: (cfg.completed_level_tasks && typeof cfg.completed_level_tasks === 'object') ? cfg.completed_level_tasks : {},
      contentCalendar: Array.isArray(cfg.content_calendar) ? cfg.content_calendar : [],
      savedProducts: Array.isArray(cfg.saved_products) ? cfg.saved_products : [],
      cart: (cfg.cart && typeof cfg.cart === 'object') ? cfg.cart : {},
      uiTheme: ['emerald', 'violet', 'cloud'].includes(cfg.ui_theme) ? cfg.ui_theme : 'emerald',
      refundDeliveryOnReturn: Boolean(cfg.refund_delivery_on_return),
      businessSector: cfg.business_sector || 'food',
      fxRates: (cfg.fx_rates && typeof cfg.fx_rates === 'object' && Object.keys(cfg.fx_rates).length > 0) ? cfg.fx_rates : { USD: 5.5, EUR: 5.95, TRY: 0.16 },
      feasibility: (cfg.feasibility && typeof cfg.feasibility === 'object' && Object.keys(cfg.feasibility).length > 0) ? cfg.feasibility : undefined,
      marketingCoach: (cfg.marketing_coach && typeof cfg.marketing_coach === 'object') ? cfg.marketing_coach : { recommendations: [], budgetOverrideLYD: null, lastAnalyzedAt: null },
      logisticsPartners: (logisticsPartners || []).map((lp) => ({
        id: lp.id, name: lp.name, type: lp.partner_type === 'fulfillment' ? 'fulfillment' : 'courier',
        phone: lp.phone || '', defaultShipFee: Number(lp.default_ship_fee_lyd) || 0,
        returnFee: Number(lp.return_fee_lyd) || 0, storageFeePerOrder: Number(lp.storage_fee_per_order_lyd) || 0,
        warehouseNotes: lp.warehouse_notes || '', createdAt: lp.created_at,
      })),
      courierSettlements: (courierSettlements || []).map((cs) => ({
        id: cs.id, courierName: cs.courier_name, amount: Number(cs.amount_lyd) || 0,
        targetAccount: cs.target_account || 'cash', storageFees: Number(cs.storage_fees_lyd) || 0,
        returnFees: Number(cs.return_fees_lyd) || 0, note: cs.note || '', date: cs.settlement_date, createdAt: cs.created_at,
      })),
      purchaseInvoices: (purchaseInvoices || []).map((pi) => ({
        id: pi.id, invoiceNo: pi.invoice_no, supplierId: pi.supplier_id || null, supplierName: pi.supplier_name || '',
        items: Array.isArray(pi.items_json) ? pi.items_json : [], totalAmount: Number(pi.total_amount_lyd) || 0,
        paidAmount: Number(pi.paid_amount_lyd) || 0, remainingAmount: Number(pi.remaining_amount_lyd) || 0,
        status: pi.status || 'credit', paymentSplits: Array.isArray(pi.payment_splits_json) ? pi.payment_splits_json : [],
        date: pi.invoice_date, note: pi.note || '', createdAt: pi.created_at,
      })),
      employees: (employees || []).map((e) => ({
        id: e.id, name: e.name, role: e.role_title || 'موظف', phone: e.phone || '',
        baseSalary: Number(e.base_salary_lyd) || 0, active: e.active !== false, createdAt: e.created_at,
      })),
      employeeAdvances: (employeeAdvances || []).map((a) => ({
        id: a.id, employeeId: a.employee_id || null, employeeName: a.employee_name || '',
        amount: Number(a.amount_lyd) || 0, settledAmount: Number(a.settled_amount_lyd) || 0,
        paymentSplits: Array.isArray(a.payment_splits_json) ? a.payment_splits_json : [],
        date: a.advance_date, note: a.note || '', createdAt: a.created_at,
      })),
      salaryPayments: (salaryPayments || []).map((sp) => ({
        id: sp.id, employeeId: sp.employee_id || null, employeeName: sp.employee_name || '',
        month: sp.salary_month, grossSalary: Number(sp.gross_salary_lyd) || 0,
        deductedAdvance: Number(sp.deducted_advance_lyd) || 0, netPaid: Number(sp.net_paid_lyd) || 0,
        paymentSplits: Array.isArray(sp.payment_splits_json) ? sp.payment_splits_json : [],
        date: sp.payment_date, note: sp.note || '', createdAt: sp.created_at,
      })),
      coupons: (coupons || []).map((c) => ({
        id: c.id, code: c.code, type: c.discount_type === 'fixed' ? 'fixed' : 'percent',
        value: Number(c.value_lyd) || 0, minOrder: Number(c.min_order_lyd) || 0,
        maxUses: Number(c.max_uses) || 100, usedCount: Number(c.used_count) || 0,
        active: c.active !== false, createdAt: c.created_at,
      })),
    };
  }

  /**
   * حفظ ذري شامل في PostgreSQL عبر RPC `save_tenant_snapshot_atomic`
   */
  async uploadProductImage(tenantId, dataUrl) {
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) return dataUrl;
    const m = dataUrl.match(/^data:image\/(webp|png|jpeg|jpg|gif);base64,([A-Za-z0-9+/=\s]+)$/i);
    if (!m) return dataUrl;
    const ext = m[1].toLowerCase() === 'jpeg' ? 'jpg' : m[1].toLowerCase();
    const contentType = `image/${m[1].toLowerCase()}`;
    const buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
    const bucket = encodeURIComponent(process.env.STORAGE_BUCKET_PRODUCTS || 'product-images');
    const safeTenant = String(tenantId || 'shared').replace(/[^a-zA-Z0-9_-]/g, '');
    const fileName = `${safeTenant}/${crypto.randomUUID()}.${ext}`;
    const uploadUrl = `${this.url}/storage/v1/object/${bucket}/${fileName}`;
    const res = await fetch(uploadUrl, {
      method: 'POST',
      headers: {
        apikey: this.serviceRoleKey,
        Authorization: `Bearer ${this.serviceRoleKey}`,
        'Content-Type': contentType,
        'x-upsert': 'true',
      },
      body: buf,
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`Supabase Storage upload failed (${res.status}): ${txt}`);
    }
    return `${this.url}/storage/v1/object/public/${bucket}/${fileName}`;
  }

  async updateMemberPermissions(projectId, actorUserId, targetUserId, permissionsJson) {
    if (!permissionsJson || typeof permissionsJson !== 'object' || Array.isArray(permissionsJson)) {
      const err = new Error('INVALID_PERMISSIONS_JSON');
      err.statusCode = 400;
      throw err;
    }
    return this._callRpc('update_member_permissions_atomic', {
      p_project_id: projectId,
      p_actor_user_id: actorUserId,
      p_target_user_id: targetUserId,
      p_permissions_json: permissionsJson,
    }, { requiredMigration: 'Migration 019' });
  }

  async applyInventoryMovement(projectId, movement = {}) {
    return this._callRpc('apply_inventory_movement_atomic', {
      p_project_id: projectId,
      p_inventory_item_id: movement.inventoryItemId,
      p_movement_type: movement.type || 'adjustment',
      p_qty_delta: Number(movement.qtyDelta || 0),
      p_unit_cost_lyd: Number(movement.unitCost || 0),
      p_reference_type: movement.referenceType || '',
      p_reference_id: movement.referenceId || null,
      p_idempotency_key: movement.idempotencyKey || null,
      p_note: movement.note || '',
    }, { requiredMigration: 'Migration 019' });
  }

  async seedDefaultCoa(projectId) {
    return this._callRpc('seed_default_coa_for_project', {
      p_project_id: projectId,
    }, { requiredMigration: 'Migration 020' });
  }

  async postJournalBatch(projectId, batchId, actorUserId) {
    return this._callRpc('post_journal_batch_atomic', {
      p_project_id: projectId,
      p_batch_id: batchId,
      p_actor_user_id: actorUserId,
    }, { requiredMigration: 'Migration 020' });
  }

  async reverseJournalBatch(projectId, batchId, actorUserId, reason) {
    return this._callRpc('reverse_journal_batch_atomic', {
      p_project_id: projectId,
      p_batch_id: batchId,
      p_actor_user_id: actorUserId,
      p_reason: reason,
    }, { requiredMigration: 'Migration 020' });
  }

  async applyVariantMovement(projectId, movement = {}) {
    return this._callRpc('apply_variant_movement_atomic', {
      p_project_id: projectId,
      p_variant_id: movement.variantId,
      p_movement_type: movement.type || 'adjustment',
      p_qty_delta: Number(movement.qtyDelta || 0),
      p_unit_cost_lyd: Number(movement.unitCost || 0),
      p_reference_type: movement.referenceType || '',
      p_reference_id: movement.referenceId || null,
      p_idempotency_key: movement.idempotencyKey || null,
      p_note: movement.note || '',
    }, { requiredMigration: 'Migration 019' });
  }

  async saveTenantState(tenantId, state, options = {}) {
    this._validateSnapshotUUIDs(tenantId, state);
    const descriptiveOnly = Boolean(options?.descriptiveOnly) || process.env.ENFORCE_DESCRIPTIVE_SNAPSHOT === '1';

    const derivedCustomers = buildCustomerDirectory(state).map((c) => ({
      id: deterministicUUID(`${tenantId}:cust:${c.key}`),
      key: c.key,
      name: c.name,
      phone: c.phone || '',
      segment: c.segment || 'new',
      loyaltyPoints: Number(c.loyaltyPoints) || 0,
      marketingOptIn: Boolean(c.marketingOptIn),
      notes: c.notes || {},
    }));

    const basePayload = {
      ...state,
      tenantId,
      customers: derivedCustomers,
    };
    const snapshotPayload = descriptiveOnly ? stripSnapshotQuantities(basePayload) : basePayload;

    const result = await this._callRpc('save_tenant_snapshot_atomic', {
      p_project_id: tenantId,
      p_snapshot: snapshotPayload,
    });
    if (!result || result.ok !== true) {
      throw new Error('فشل حفظ لقطة المشروع في معاملة PostgreSQL');
    }
    const phaseRes = await this._callRpc('save_tenant_phase11_12_atomic', {
      p_project_id: tenantId,
      p_snapshot: snapshotPayload,
    }, { requiredMigration: 'Migration 011' });
    const hasProVariantsData = (Array.isArray(state?.categories) && state.categories.length > 0)
      || (Array.isArray(state?.variantMovements) && state.variantMovements.length > 0)
      || (state?.menuItems || []).some((p) => (p.variants?.length || 0) > 0 || (p.attributes?.length || 0) > 0);
    if (hasProVariantsData) {
      const productAttributes = [];
      const productVariants = [];
      for (const p of state?.menuItems || []) {
        for (const a of p.attributes || []) productAttributes.push({ ...a, productId: p.id });
        for (const v of p.variants || []) productVariants.push({ ...v, productId: p.id });
      }
      await this._callRpcOptional('save_tenant_variants_atomic', {
        p_project_id: tenantId,
        p_snapshot: descriptiveOnly
          ? {
            categories: state.categories || [],
            productAttributes,
            productVariants: stripVariantQuantities(productVariants),
          }
          : {
            categories: state.categories || [],
            productAttributes,
            productVariants,
            variantMovements: state.variantMovements || [],
          },
      }, { allowMissing: true, requiredMigration: 'Migration 016' });
    }
    const hasAppointmentsData = (state?.appointments?.length || 0) > 0 || Boolean(state?.appointmentSettings?.blockedDates?.length);
    if (hasAppointmentsData) {
      await this._callRpcOptional('save_tenant_appointments_atomic', {
        p_project_id: tenantId,
        p_settings: state.appointmentSettings || {},
        p_appointments: state.appointments || [],
      }, { allowMissing: true, requiredMigration: 'Migration 017' });
    }
    if ((state?.repairTickets?.length || 0) > 0) {
      await this._callRpcOptional('save_tenant_repairs_atomic', {
        p_project_id: tenantId,
        p_tickets: state.repairTickets || [],
      }, { allowMissing: true, requiredMigration: 'Migration 018' });
    }
    if (!phaseRes || phaseRes.ok !== true) {
      const err = new Error('فشل حفظ كيانات المراحل 11–12 في معاملة PostgreSQL');
      err.code = 'SUPABASE_PHASE11_SAVE_FAILED';
      err.statusCode = 503;
      throw err;
    }
    return result;
  }

  async findTenantIdBySlug(slug) {
    const cleanSlug = String(slug || '').trim().toLowerCase().replace(/[^a-z0-9-_]/g, '');
    if (!cleanSlug) return null;
    const rows = await this._getRows('projects', `slug=eq.${encodeURIComponent(cleanSlug)}&select=id&limit=1`);
    return Array.isArray(rows) && rows.length > 0 ? rows[0].id : null;
  }
}

export function createPersistenceAdapter({ dataDir = null } = {}) {
  const url = String(process.env.SUPABASE_URL || '').trim();
  const key = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const forceSupabase = String(process.env.STORAGE_MODE || '').trim().toLowerCase() === 'supabase'
    || process.env.REQUIRE_SUPABASE === 'true';
  const hasUrl = isConfiguredEnvValue(url);
  const hasKey = isConfiguredEnvValue(key);

  if (hasUrl && hasKey) {
    return new SupabasePersistenceAdapter({ url, serviceRoleKey: key, strictSchema: true });
  }
  if (forceSupabase || hasUrl !== hasKey) {
    const err = new Error('إعدادات Supabase غير مكتملة (يلزم ضبط SUPABASE_URL وSUPABASE_SERVICE_ROLE_KEY معاً) — لن يتم التحويل الصامت للتخزين المحلي');
    err.code = 'SUPABASE_CONFIG_INCOMPLETE';
    err.statusCode = 503;
    throw err;
  }
  return new DiskPersistenceAdapter(dataDir);
}
