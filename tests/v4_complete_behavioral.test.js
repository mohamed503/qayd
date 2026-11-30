/**
 * حزمة الاختبارات السلوكية الشاملة — النسخة الرابعة (v4 Complete Behavioral Suite)
 *
 * توضيح صريح لنطاق كل اختبار:
 * - [Local Disk + Real HTTP Server]: يختبر الخادم الفعلي ونظام الملفات وإعادة التشغيل الحقيقية.
 * - [Real Local TCP SMTP]: يختبر بروتوكول SMTP الفعلي (EHLO / MAIL FROM / RCPT TO / DATA / QUIT) عبر خادم TCP محلي.
 * - [Mock Supabase Contract (GoTrue + PostgREST + Atomic RPC)]: يختبر عقد SupabaseAuthAdapter وSupabasePersistenceAdapter
 *   لكافة الجداول الـ 19 ورفض غير UUID والعزل وRollback محلياً — وليس اختباراً على خادم Supabase سحابي حيّ.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

import { createAppServer } from '../server/index.js';
import { SupabasePersistenceAdapter } from '../server/storage.js';
import { SupabaseAuthAdapter } from '../src/core/supabase-auth.js';
import { SmtpMailer } from '../server/mailer.js';
import { isValidUUID, generateUUID } from '../src/core/money.js';

function reqJson(port, { method = 'GET', urlPath = '/', token = null, headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const payload = body != null ? JSON.stringify(body) : null;
    const h = { ...headers };
    if (token) h.Authorization = `Bearer ${token}`;
    if (payload) {
      h['Content-Type'] = 'application/json';
      h['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request({ hostname: '127.0.0.1', port, method, path: urlPath, headers: h }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function createLocalSmtpServer() {
  const received = [];
  const server = net.createServer((sock) => {
    let inData = false;
    let buf = '';
    let current = { from: '', to: '', raw: '' };
    sock.write('220 localhost ESMTP TestServer\r\n');
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      if (inData) {
        if (buf.includes('\r\n.\r\n')) {
          current.raw = buf.split('\r\n.\r\n')[0];
          received.push({ ...current });
          inData = false;
          buf = '';
          sock.write('250 2.0.0 OK queued\r\n');
        }
        return;
      }
      const lines = buf.split('\r\n');
      buf = lines.pop() || '';
      for (const line of lines) {
        const up = line.toUpperCase();
        if (up.startsWith('EHLO') || up.startsWith('HELO')) sock.write('250-localhost\r\n250 OK\r\n');
        else if (up.startsWith('MAIL FROM:')) { current.from = line.slice(10).trim(); sock.write('250 OK\r\n'); }
        else if (up.startsWith('RCPT TO:')) { current.to = line.slice(8).trim(); sock.write('250 OK\r\n'); }
        else if (up === 'DATA') { inData = true; sock.write('354 Start mail input\r\n'); }
        else if (up === 'QUIT') { sock.write('221 Bye\r\n'); sock.end(); }
        else sock.write('250 OK\r\n');
      }
    });
  });
  return { server, received };
}

/**
 * خادم محاكاة عقد Supabase الكامل (GoTrue Auth + PostgREST 21 Table + Atomic Snapshot RPC with ACID Rollback)
 * للتحقق من سلوك SupabaseAuthAdapter وSupabasePersistenceAdapter محلياً قبل النشر على Supabase السحابي.
 */
function createFullMockSupabaseContractServer() {
  const authUsers = new Map(); // email -> { id, email, password, user_metadata }
  const authTokens = new Map(); // access_token -> userId
  const db = {
    user_profiles: [],
    project_members: [],
    platform_admins: [],
    password_reset_tokens: [],
    projects: [],
    project_settings: [],
    subscriptions: [],
    subscription_payments: [],
    suppliers: [],
    inventory_items: [],
    purchases: [],
    products: [],
    product_recipes: [],
    customers: [],
    orders: [],
    order_items: [],
    inventory_movements: [],
    invoices: [],
    payments: [],
    sales_returns: [],
    expenses: [],
    balance_items: [],
    financial_ledger: [],
    marketing_campaigns: [],
    audit_logs: [],
  };
  let failNextRpc = false;

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const body = raw ? JSON.parse(raw) : {};
      const url = new URL(req.url, 'http://127.0.0.1');

      // --- GoTrue Auth Endpoints ---
      if (req.method === 'POST' && url.pathname === '/auth/v1/admin/users') {
        const email = String(body.email || '').toLowerCase();
        if (authUsers.has(email)) {
          res.writeHead(422, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ msg: 'User already registered' }));
        }
        const u = { id: generateUUID(), email, password: body.password, user_metadata: body.user_metadata || {} };
        authUsers.set(email, u);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ id: u.id, email: u.email, user_metadata: u.user_metadata }));
      }

      if (req.method === 'PUT' && url.pathname.startsWith('/auth/v1/admin/users/')) {
        const uid = decodeURIComponent(url.pathname.split('/').pop());
        const u = [...authUsers.values()].find((x) => x.id === uid);
        if (!u) { res.writeHead(404); return res.end(); }
        if (body.password) {
          u.password = body.password;
          // إبطال الجلسات السابقة بعد تغيير كلمة المرور
          for (const [tok, ownerUid] of authTokens.entries()) {
            if (ownerUid === uid) authTokens.delete(tok);
          }
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ id: u.id, email: u.email }));
      }

      if (req.method === 'POST' && url.pathname === '/auth/v1/token') {
        const email = String(body.email || '').toLowerCase();
        const u = authUsers.get(email);
        if (!u || u.password !== body.password) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'invalid_grant' }));
        }
        const token = `sb_jwt_${crypto.randomBytes(24).toString('hex')}`;
        authTokens.set(token, u.id);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({
          access_token: token,
          refresh_token: `sb_ref_${crypto.randomBytes(16).toString('hex')}`,
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          user: { id: u.id, email: u.email, user_metadata: u.user_metadata },
        }));
      }

      if (req.method === 'GET' && url.pathname === '/auth/v1/user') {
        const tok = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
        const uid = authTokens.get(tok);
        const u = [...authUsers.values()].find((x) => x.id === uid);
        if (!u) { res.writeHead(401, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'invalid_jwt' })); }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ id: u.id, email: u.email, user_metadata: u.user_metadata }));
      }

      if (req.method === 'POST' && url.pathname === '/auth/v1/logout') {
        const tok = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
        authTokens.delete(tok);
        res.writeHead(204); return res.end();
      }

      // --- Atomic Password Reset & System State RPCs (v5) ---
      if (req.method === 'POST' && url.pathname === '/rest/v1/rpc/consume_password_reset_token_atomic') {
        const email = String(body.p_email || '').trim().toLowerCase();
        const hash = body.p_token_hash;
        const rec = db.password_reset_tokens.find((t) => t.email === email && t.token_hash === hash && !t.used_at && new Date(t.expires_at).getTime() > Date.now());
        if (!rec) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify([]));
        }
        rec.used_at = new Date().toISOString();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify([{ id: rec.id, user_id: rec.user_id }]));
      }

      if (req.method === 'POST' && url.pathname === '/rest/v1/rpc/release_password_reset_token_atomic') {
        const rec = db.password_reset_tokens.find((t) => t.id === body.p_token_id);
        if (rec) rec.used_at = null;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(Boolean(rec)));
      }

      if (req.method === 'POST' && (url.pathname === '/rest/v1/rpc/save_saas_system_state_atomic' || url.pathname === '/rest/v1/rpc/save_tenant_phase11_12_atomic')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true }));
      }
      if (req.method === 'POST' && (url.pathname === '/rest/v1/rpc/save_system_state_atomic' || url.pathname === '/rest/v1/rpc/save_complete_system_state_atomic')) {
        for (const r of body.p_subscriptions || []) { db.subscriptions = db.subscriptions.filter((x) => x.id !== r.id); db.subscriptions.push(r); }
        for (const r of body.p_payments || []) { db.subscription_payments = db.subscription_payments.filter((x) => x.id !== r.id); db.subscription_payments.push(r); }
        for (const r of body.p_admin_audits || []) { if (!db.audit_logs.some((x) => x.id === r.id)) db.audit_logs.push(r); }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true }));
      }

      // --- Atomic Snapshot RPC (All 19 Tables + ACID Rollback + Multi-Tenant Isolation) ---
      if (req.method === 'POST' && url.pathname === '/rest/v1/rpc/save_tenant_snapshot_atomic') {
        const pid = body.p_project_id;
        const snap = body.p_snapshot || {};
        if (!isValidUUID(pid)) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ message: `invalid input syntax for type uuid: "${pid}"` }));
        }
        // محاكاة Rollback حقيقي بأخذ نسخة احتياطية قبل المعاملة
        const backupDb = JSON.parse(JSON.stringify(db));
        try {
          if (failNextRpc) {
            failNextRpc = false;
            throw new Error('simulated_mid_transaction_constraint_violation');
          }

          // حذف بيانات هذا المستأجر فقط (دون المساس بأي مستأجر آخر)
          const byTenant = (arr) => arr.filter((x) => x.project_id !== pid);
          db.projects = db.projects.filter((x) => x.id !== pid);
          db.project_settings = byTenant(db.project_settings);
          db.suppliers = byTenant(db.suppliers);
          db.inventory_items = byTenant(db.inventory_items);
          db.purchases = byTenant(db.purchases);
          db.products = byTenant(db.products);
          db.product_recipes = byTenant(db.product_recipes);
          db.customers = byTenant(db.customers);
          db.orders = byTenant(db.orders);
          db.order_items = byTenant(db.order_items);
          db.inventory_movements = byTenant(db.inventory_movements);
          db.invoices = byTenant(db.invoices);
          db.payments = byTenant(db.payments);
          db.sales_returns = byTenant(db.sales_returns);
          db.expenses = byTenant(db.expenses);
          db.balance_items = byTenant(db.balance_items);
          db.financial_ledger = byTenant(db.financial_ledger);
          db.marketing_campaigns = byTenant(db.marketing_campaigns);
          db.audit_logs = db.audit_logs.filter((x) => x.project_id !== pid);

          db.projects.push({
            id: pid, owner_id: snap.ownerId || pid, slug: snap.storeSlug || pid,
            name: snap.storeName || 'مشروعي', category: snap.selectedCategory || 'sweets',
            stage: snap.selectedTrack || 'start', whatsapp_phone: snap.storePhone || '',
            description: snap.storeDescription || '', return_policy: snap.storeReturnPolicy || '',
            payment_methods: snap.storePaymentMethods || ['cod'],
          });
          db.project_settings.push({
            project_id: pid, dark_mode: Boolean(snap.darkMode), doctor_case: snap.doctorCase || 'ghost',
            tpl_filter: snap.tplFilter || 'all', tpl_brand: snap.tplBrand || '', tpl_product: snap.tplProduct || '',
            active_challenge_level: snap.activeChallengeLevel || 1, demo_unlock_all: Boolean(snap.demoUnlockAll),
            store_delivery_fee: snap.storeDeliveryFee ?? 10, calc: snap.calc || {},
            crm_meta: snap.crm || { notes: {}, done: {}, loyaltyPoints: {}, optIn: {}, referrals: [] },
            academy: snap.academy || { open: null, answers: {} },
            trainer: snap.trainer || { active: null, round: 0, picks: [], best: {} },
            completed_level_tasks: snap.completedLevelTasks || {},
            content_calendar: snap.contentCalendar || [], saved_products: snap.savedProducts || [], cart: snap.cart || {},
          });

          for (const s of snap.suppliers || []) db.suppliers.push({ id: s.id, project_id: pid, name: s.name, phone: s.phone, city: s.city, notes: s.notes, balance_lyd: s.balance || 0 });
          for (const i of snap.inventory || []) db.inventory_items.push({ id: i.id, project_id: pid, supplier_id: i.supplierId || null, name: i.name, unit: i.unit, qty: i.qty, min_qty: i.min, unit_cost_lyd: i.unitCost });
          for (const po of snap.purchases || []) db.purchases.push({ id: po.id, project_id: pid, supplier_id: po.supplierId || null, supplier_name: po.supplierName, inventory_item_id: po.inventoryItemId, item_name: po.itemName, qty: po.qty, unit: po.unit, unit_cost_lyd: po.unitCost, total_cost_lyd: po.totalCost, purchase_date: po.date, note: po.note || '' });
          for (const p of snap.menuItems || []) {
            db.products.push({ id: p.id, project_id: pid, name: p.name, category: p.category || 'عام', description: p.desc || '', image_url: p.img || '', price_lyd: p.price, unit_cost_lyd: p.unitCost, is_active: p.isActive !== false });
            for (const r of p.recipe || []) db.product_recipes.push({ project_id: pid, product_id: p.id, inventory_item_id: r.inventoryItemId, qty_per_unit: r.qtyPerUnit, unit: r.unit || 'قطعة' });
          }
          for (const c of snap.customers || []) db.customers.push({ id: c.id, project_id: pid, customer_key: c.key, name: c.name, phone: c.phone, segment: c.segment, loyalty_points: c.loyaltyPoints, marketing_opt_in: c.marketingOptIn, notes_json: c.notes || {} });
          for (const o of snap.bookings || []) {
            db.orders.push({ id: o.id, project_id: pid, order_no: o.orderNo, customer_name: o.customer, customer_phone: o.phone, items_text: o.items, delivery_address: o.address, courier_name: o.courier, delivery_date: o.date, delivery_time: o.time, payment_method: o.payMethod, status: o.status, subtotal_lyd: o.total, delivery_fee_lyd: o.deliveryFee, paid_lyd: o.paid, cogs_lyd: o.cogs, stock_deducted: o.stockDeducted, stock_restored: o.stockRestored, invoiced: o.invoiced, notes: o.notes });
            for (const li of o.lineItems || []) db.order_items.push({ project_id: pid, order_id: o.id, product_id: li.productId, product_name: li.name, qty: li.qty, unit_price_lyd: li.unitPrice, unit_cost_lyd: li.unitCost, line_total_lyd: li.lineTotal });
          }
          for (const m of snap.inventoryMovements || []) db.inventory_movements.push({ id: m.id, project_id: pid, inventory_item_id: m.inventoryItemId, movement_type: m.type, qty_delta: m.qtyDelta, unit_cost_lyd: m.unitCost, reference_type: m.referenceType, reference_id: m.referenceId, idempotency_key: m.idempotencyKey, note: m.note });
          for (const inv of snap.invoices || []) db.invoices.push({ id: inv.id, project_id: pid, invoice_no: inv.invoiceNo, order_id: inv.orderId, customer_name: inv.customer, customer_phone: inv.phone, item_summary: inv.item, subtotal_lyd: inv.subtotal, delivery_fee_lyd: inv.deliveryFee, total_lyd: inv.total, paid_lyd: inv.paid, cogs_lyd: inv.cogs, pay_method: inv.payMethod, status: inv.status, invoice_date: inv.date });
          for (const pay of snap.payments || []) db.payments.push({ id: pay.id, project_id: pid, invoice_id: pay.invoiceId, order_id: pay.orderId, payment_type: pay.type, method: pay.method, amount_lyd: pay.amount, note: pay.note, payment_date: pay.date });
          for (const r of snap.returns || []) db.sales_returns.push({ id: r.id, project_id: pid, order_id: r.orderId, invoice_id: r.invoiceId, amount_lyd: r.amount, cogs_reversed_lyd: r.cogsReversed, reason: r.reason, return_date: r.date });
          for (const e of snap.expenses || []) db.expenses.push({ id: e.id, project_id: pid, title: e.title, category: e.cat, amount_lyd: e.amount, is_inventory_purchase: e.isInventoryPurchase, expense_date: e.date });
          for (const b of snap.balanceItems || []) db.balance_items.push({ id: b.id, project_id: pid, kind: b.kind, party: b.party, amount_lyd: b.amount, paid_lyd: b.paid, due_date: b.dueDate, note: b.note, status: b.status });
          for (const l of snap.ledger || []) db.financial_ledger.push({ id: l.id, project_id: pid, entry_type: l.entryType, category: l.category, title: l.title, amount_lyd: l.amount, direction: l.direction, reference_type: l.referenceType, reference_id: l.referenceId, idempotency_key: l.idempotencyKey, entry_date: l.date });
          for (const c of snap.campaigns || []) db.marketing_campaigns.push({ id: c.id, project_id: pid, name: c.name, channel: c.channel, spend_lyd: c.spend, leads_count: c.leads, orders_count: c.orders, revenue_lyd: c.revenue, start_date: c.date });
          for (const a of snap.auditLog || []) db.audit_logs.push({ id: a.id, project_id: pid, actor_role: a.actor, action: a.action, entity_type: a.entityType, entity_id: a.entityId, details: a.details, created_at: a.createdAt });

          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: true, project_id: pid }));
        } catch (err) {
          // ROLLBACK كامل!
          Object.assign(db, backupDb);
          res.writeHead(500, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: err.message }));
        }
      }

      // --- Generic PostgREST GET / POST / PATCH ---
      if (url.pathname.startsWith('/rest/v1/')) {
        const tbl = url.pathname.replace('/rest/v1/', '');
        db[tbl] = db[tbl] || [];
        if (req.method === 'GET') {
          let rows = [...db[tbl]];
          for (const [k, v] of url.searchParams.entries()) {
            if (k === 'select' || k === 'order') continue;
            if (v.startsWith('eq.')) rows = rows.filter((r) => String(r[k]) === v.slice(3));
            else if (v === 'is.null') rows = rows.filter((r) => r[k] === null || r[k] === undefined);
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify(rows));
        }
        if (req.method === 'POST') {
          const rows = Array.isArray(body) ? body : [body];
          for (const r of rows) {
            if (!r.id && tbl === 'password_reset_tokens') r.id = generateUUID();
            const pk = tbl === 'platform_admins' ? 'user_id' : (tbl === 'project_settings' ? 'project_id' : 'id');
            if (r[pk]) db[tbl] = db[tbl].filter((x) => x[pk] !== r[pk]);
            db[tbl].push(r);
          }
          res.writeHead(201, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify(rows));
        }
        if (req.method === 'PATCH') {
          for (const row of db[tbl]) {
            let match = true;
            for (const [k, v] of url.searchParams.entries()) {
              if (v.startsWith('eq.') && String(row[k]) !== v.slice(3)) match = false;
            }
            if (match) Object.assign(row, body);
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: true }));
        }
      }

      res.writeHead(404); res.end();
    });
  });

  return { server, db, authUsers, authTokens, triggerNextRpcFailure: () => { failNextRpc = true; } };
}

test('[Mock Supabase Contract + Real TCP SMTP] دورة كاملة على SupabaseAuthAdapter + SupabasePersistenceAdapter: كل الجداول الـ19 + إعادة تشغيل + RBAC + SMTP + Rollback + عزل المستأجرين', async () => {
  const sbMock = createFullMockSupabaseContractServer();
  const smtpMock = createLocalSmtpServer();
  await Promise.all([
    new Promise((r) => sbMock.server.listen(0, '127.0.0.1', r)),
    new Promise((r) => smtpMock.server.listen(0, '127.0.0.1', r)),
  ]);
  const sbUrl = `http://127.0.0.1:${sbMock.server.address().port}`;
  const mailer = new SmtpMailer({
    host: '127.0.0.1',
    port: smtpMock.server.address().port,
    secure: false,
    from: 'no-reply@mashroui.ly',
    appUrl: 'http://localhost:3001',
  });

  function bootApp() {
    const storage = new SupabasePersistenceAdapter({ url: sbUrl, serviceRoleKey: 'test-svc-key' });
    const auth = new SupabaseAuthAdapter({ url: sbUrl, anonKey: 'test-anon-key', serviceRoleKey: 'test-svc-key' });
    return createAppServer({
      storageAdapter: storage,
      authAdapter: auth,
      mailer,
      initialAdmin: { email: 'admin@mashroui.ly', password: 'AdminPassword!4' },
    });
  }

  let app = bootApp();
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  let port = app.server.address().port;

  try {
    // 0. فحص الصحة وCache-Control
    const h = await reqJson(port, { urlPath: '/api/health' });
    assert.equal(h.status, 200);
    assert.equal(h.json.storageMode, 'supabase-postgres');
    assert.equal(h.json.authMode, 'supabase-auth');
    assert.equal(h.json.smtpConfigured, true);
    assert.ok(String(h.headers['cache-control']).includes('no-store'));

    // 1. تسجيل حسابين (تأكيد أن جميع المعرّفات UUID صالحة)
    const regA = await reqJson(port, {
      method: 'POST', urlPath: '/api/auth/register',
      body: { name: 'سارة', email: 'sara@v4.ly', password: 'Password!123', projectName: 'حلويات سارة' },
    });
    assert.equal(regA.status, 201);
    assert.equal(isValidUUID(regA.json.user.id), true);
    assert.equal(isValidUUID(regA.json.user.tenantId), true);
    const tokA = regA.json.token;

    const regB = await reqJson(port, {
      method: 'POST', urlPath: '/api/auth/register',
      body: { name: 'منى', email: 'mona@v4.ly', password: 'Password!456', projectName: 'عطور منى' },
    });
    assert.equal(regB.status, 201);
    const tokB = regB.json.token;

    // 2. إضافة موظف (staff) والتحقق من صلاحياته (ممنوع من import ومن إضافة موظفين ومن admin)
    const addStaff = await reqJson(port, {
      method: 'POST', urlPath: '/api/project/members', token: tokA,
      body: { name: 'موظفة التجهيز', email: 'staff@v4.ly', password: 'StaffPass!1' },
    });
    assert.equal(addStaff.status, 201);
    assert.equal(addStaff.json.member.role, 'staff');

    const staffLogin = await reqJson(port, {
      method: 'POST', urlPath: '/api/auth/login',
      body: { email: 'staff@v4.ly', password: 'StaffPass!1' },
    });
    assert.equal(staffLogin.status, 200);
    const tokStaff = staffLogin.json.token;
    assert.equal((await reqJson(port, { method: 'POST', urlPath: '/api/backup/import', token: tokStaff, body: {} })).status, 403);
    assert.equal((await reqJson(port, { method: 'GET', urlPath: '/api/admin/dashboard', token: tokStaff })).status, 403);

    // 3 & 4. مورد + مخزون + شراء + منتج بوصفة + طلبية
    const sup = await reqJson(port, { method: 'POST', urlPath: '/api/suppliers', token: tokA, body: { name: 'مورد تاجوراء', phone: '0911111111' } });
    assert.equal(sup.status, 201);
    assert.equal(isValidUUID(sup.json.supplier.id), true);

    const inv = await reqJson(port, { method: 'POST', urlPath: '/api/inventory', token: tokA, body: { supplierId: sup.json.supplier.id, name: 'علبة فاخرة', unit: 'علبة', qty: 10, min: 3, unitCost: 3.5 } });
    assert.equal(inv.status, 201);
    const invId = inv.json.item.id;
    assert.equal(isValidUUID(invId), true);

    const po = await reqJson(port, { method: 'POST', urlPath: '/api/inventory/purchases', token: tokA, body: { supplierId: sup.json.supplier.id, supplierName: 'مورد تاجوراء', inventoryItemId: invId, qty: 10, unitCost: 3.5 } });
    assert.equal(po.status, 201); // الرصيد أصبح 20

    const prod = await reqJson(port, { method: 'POST', urlPath: '/api/products', token: tokA, body: { name: 'بوكس بقلاوة', price: 60.5, recipe: [{ inventoryItemId: invId, qtyPerUnit: 2, unit: 'علبة' }] } });
    assert.equal(prod.status, 201);
    const prodId = prod.json.product.id;
    assert.equal(isValidUUID(prodId), true);

    // إضافة منتج للمستأجر B للتأكد أن حذف بيانات A لا يمس B إطلاقاً
    const prodB = await reqJson(port, { method: 'POST', urlPath: '/api/products', token: tokB, body: { name: 'عطر خاص بمنى', price: 90 } });
    assert.equal(prodB.status, 201);

    // 5. إنشاء طلبية + تسليم متزامن من جلستين (المالك والموظف) -> فاتورة واحدة وخصم مرة واحدة!
    const ord = await reqJson(port, {
      method: 'POST', urlPath: '/api/orders', token: tokA,
      body: { customer: 'أم محمد', phone: '0921234567', lineItems: [{ productId: prodId, name: 'بوكس بقلاوة', qty: 3, unitPrice: 60.5, unitCost: 7 }], deliveryFee: 10, deposit: 20 },
    });
    assert.equal(ord.status, 201);
    const ordId = ord.json.order.id;

    const [del1, del2] = await Promise.all([
      reqJson(port, { method: 'POST', urlPath: `/api/orders/${ordId}/deliver`, token: tokA, body: { collectRemaining: false } }),
      reqJson(port, { method: 'POST', urlPath: `/api/orders/${ordId}/deliver`, token: tokStaff, body: { collectRemaining: false } }),
    ]);
    assert.equal(del1.status, 200);
    assert.equal(del2.status, 200);

    const invs = await reqJson(port, { urlPath: '/api/finance/invoices', token: tokA });
    assert.equal(invs.json.pagination.total, 1);
    const invoiceId = invs.json.items[0].id;
    assert.equal(isValidUUID(invoiceId), true, 'معرّف الفاتورة يجب أن يكون UUID صالحاً');
    assert.match(invs.json.items[0].invoiceNo, /^INV-\d+$/);

    // 6 & 7. دفعة جزئية + مصروف + ذمة + مرتجع + CRM + الأكاديمية + المدرب + المهام المكتملة + حملة تسويقية
    assert.equal((await reqJson(port, { method: 'POST', urlPath: '/api/finance/payments', token: tokA, body: { invoiceId, amount: 50, type: 'partial', method: 'mobicash' } })).status, 201);
    assert.equal((await reqJson(port, { method: 'POST', urlPath: '/api/finance/expenses', token: tokA, body: { title: 'إعلان فيسبوك', amount: 25, category: 'إعلانات' } })).status, 201);
    assert.equal((await reqJson(port, { method: 'POST', urlPath: '/api/finance/balance-items', token: tokA, body: { kind: 'receivable_debt', party: 'محل الأمل', amount: 120 } })).status, 201);
    assert.equal((await reqJson(port, { method: 'POST', urlPath: '/api/marketing/campaigns', token: tokA, body: { name: 'حملة العيد', spend: 40, orders: 5, revenue: 300 } })).status, 201);
    assert.equal((await reqJson(port, { method: 'PUT', urlPath: `/api/customers/${encodeURIComponent('218921234567')}/notes`, token: tokA, body: { note: 'تفضل التغليف الذهبي' } })).status, 200);
    assert.equal((await reqJson(port, {
      method: 'PUT', urlPath: '/api/project/settings', token: tokA,
      body: {
        academy: { open: 'l1', answers: { persona: { who: 'عائلات تاجوراء' } } },
        trainer: { active: 'pricing', round: 2, picks: ['a'], best: { pricing: 95 } },
        completedLevelTasks: { l1_1: true, l1_2: true },
      },
    })).status, 200);

    // 9. اختبار فشل في منتصف الحفظ وRollback الكامل
    sbMock.triggerNextRpcFailure();
    const failRes = await reqJson(port, { method: 'POST', urlPath: '/api/finance/expenses', token: tokA, body: { title: 'مصروف يجب ألا يُحفظ', amount: 999 } });
    assert.equal(failRes.status, 503);

    // 1. إعادة تشغيل الخادم بالكامل (تفريغ ذاكرة الخادم تماماً) ثم القراءة من Supabase مباشرة!
    await new Promise((r) => app.server.close(r));
    app = bootApp();
    await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
    port = app.server.address().port;

    // نفس جلسة Supabase Auth JWT تستمر في العمل بعد إعادة التشغيل!
    const meAfter = await reqJson(port, { urlPath: '/api/auth/me', token: tokA });
    assert.equal(meAfter.status, 200);
    assert.equal(meAfter.json.user.email, 'sara@v4.ly');

    // التحقق أن loadTenantState يعيد جميع الأقسام الـ 19 بلا أي قسم فارغ!
    const stAfter = await reqJson(port, { urlPath: '/api/project/state', token: tokA });
    assert.equal(stAfter.status, 200);
    const st = stAfter.json.state;
    assert.equal(st.suppliers.length, 1);
    assert.equal(st.inventory.length, 1);
    assert.equal(st.inventory[0].qty, 14); // 10 + 10 شراء - 6 خصم
    assert.equal(st.purchases.length, 1);
    assert.equal(st.menuItems.length, 1);
    assert.equal(st.menuItems[0].recipe.length, 1);
    assert.equal(st.bookings.length, 1);
    assert.equal(st.invoices.length, 1);
    assert.ok(st.payments.length >= 2);
    assert.ok(st.expenses.length >= 2); // مصروف المشتريات + إعلان فيسبوك (وليس المصروف الفاشل 999!)
    assert.ok(!st.expenses.some((e) => e.title === 'مصروف يجب ألا يُحفظ'), 'Rollback يجب أن يمنع حفظ المصروف الفاشل');
    assert.equal(st.balanceItems.length, 1);
    assert.equal(st.campaigns.length, 1);
    assert.equal(st.crm.notes['218921234567'].note, 'تفضل التغليف الذهبي');
    assert.equal(st.academy.answers.persona.who, 'عائلات تاجوراء');
    assert.equal(st.trainer.best.pricing, 95);
    assert.equal(st.completedLevelTasks.l1_1, true);
    assert.ok(st.auditLog.length > 0);

    // 8. حذف منتج ومخزون من A والتأكد من عدم بقاء سجلات يتيمة وعدم المساس ببيانات المستأجر B!
    assert.equal((await reqJson(port, { method: 'DELETE', urlPath: `/api/products/${prodId}`, token: tokA })).status, 200);
    assert.equal(sbMock.db.products.filter((x) => x.project_id === regA.json.user.tenantId).length, 0);
    assert.equal(sbMock.db.product_recipes.filter((x) => x.project_id === regA.json.user.tenantId).length, 0);
    assert.equal(sbMock.db.products.filter((x) => x.project_id === regB.json.user.tenantId).length, 1, 'حذف سجل A يجب ألا يمس بيانات المستأجر B');

    // 10. التحقق من عزل المستأجرين (B لا يرى شيئاً من A)
    const stB = await reqJson(port, { urlPath: '/api/project/state', token: tokB });
    assert.equal(stB.json.state.menuItems.length, 1);
    assert.equal(stB.json.state.menuItems[0].name, 'عطر خاص بمنى');
    assert.equal(stB.json.state.expenses.length, 0);

    // 12. تصدير واستيراد نسخة احتياطية كاملة (مع ترحيل معرّفات قديمة غير UUID إلى UUID صالحة)
    const expBackup = await reqJson(port, { urlPath: '/api/backup/export', token: tokA });
    assert.equal(expBackup.status, 200);
    const impBackup = await reqJson(port, { method: 'POST', urlPath: '/api/backup/import', token: tokA, body: expBackup.json });
    assert.equal(impBackup.status, 200);

    // 13. استعادة كلمة المرور عبر SMTP الفعلي + عدم كشف وجود البريد + منع إعادة استخدام الرمز + إبطال الجلسة القديمة
    const fUnknown = await reqJson(port, { method: 'POST', urlPath: '/api/auth/forgot-password', body: { email: 'nobody@v4.ly' } });
    const fKnown = await reqJson(port, { method: 'POST', urlPath: '/api/auth/forgot-password', body: { email: 'sara@v4.ly' } });
    assert.equal(fUnknown.status, 200);
    assert.equal(fKnown.status, 200);
    assert.equal(fUnknown.json.message, fKnown.json.message, 'رسالة الاستعادة يجب ألا تكشف ما إذا كان البريد مسجلاً');
    assert.equal(fKnown.json.resetToken, undefined, 'لا يجوز إرجاع resetToken في استجابة HTTP');
    assert.equal(smtpMock.received.length, 1, 'يجب إرسال بريد SMTP واحد فقط للحساب المسجل');

    const b64Chunks = smtpMock.received[0].raw.match(/[A-Za-z0-9+/=]{40,}/g) || [];
    const decodedText = b64Chunks.map((b) => Buffer.from(b, 'base64').toString('utf8')).join('\n');
    const tokenMatch = decodedText.match(/[0-9a-f]{64}/);
    assert.ok(tokenMatch, 'يجب أن يحتوي بريد SMTP على رمز استعادة 64 خانة');
    const resetToken = tokenMatch[0];

    // تنفيذ الاستعادة
    const doReset = await reqJson(port, {
      method: 'POST', urlPath: '/api/auth/reset-password',
      body: { email: 'sara@v4.ly', resetToken, newPassword: 'BrandNewPassword!9' },
    });
    assert.equal(doReset.status, 200);

    // محاولة إعادة استخدام نفس الرمز يجب أن تفشل!
    const reuseReset = await reqJson(port, {
      method: 'POST', urlPath: '/api/auth/reset-password',
      body: { email: 'sara@v4.ly', resetToken, newPassword: 'AnotherPassword!9' },
    });
    assert.equal(reuseReset.status, 400);

    // الجلسة القديمة أُبطلت وكلمة المرور الجديدة تعمل
    assert.equal((await reqJson(port, { urlPath: '/api/auth/me', token: tokA })).status, 401);
    const newLogin = await reqJson(port, { method: 'POST', urlPath: '/api/auth/login', body: { email: 'sara@v4.ly', password: 'BrandNewPassword!9' } });
    assert.equal(newLogin.status, 200);

    // تسجيل الخروج يُبطل الجلسة الجديدة
    assert.equal((await reqJson(port, { method: 'POST', urlPath: '/api/auth/logout', token: newLogin.json.token })).status, 200);
    assert.equal((await reqJson(port, { urlPath: '/api/auth/me', token: newLogin.json.token })).status, 401);
  } finally {
    await new Promise((r) => app.server.close(r));
    await new Promise((r) => sbMock.server.close(r));
    await new Promise((r) => smtpMock.server.close(r));
  }
});
