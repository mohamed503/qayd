/**
 * حزمة الاختبارات الأمنية السلوكية الفعلية — الإصدار الخامس (v5 Security & Hardening Suite)
 *
 * تغطي جميع السيناريوهات الأمنية الـ 11 المطلوبة:
 * 1. استدعاء RPC بدون صلاحيات (401/403)
 * 2. استدعاء RPC بمفتاح anon (403)
 * 3. استدعاء RPC بمستخدم مسجل عادي authenticated (403)
 * 4. محاولة تعديل بيانات مشروع مستخدم آخر (403) + نجاح الحفظ بمفتاح service_role للمشروع المملوك
 * 5. محاولة ترقية دور المستخدم العادي إلى admin عبر user_profiles أو API (403 + تجاهل profile.role إذا غاب platform_admins)
 * 6. محاولة تغيير default_project_id أو email من مسار الملف الشخصي (403)
 * 7. محاولة إضافة عضوية غير مصرح بها لمشروع آخر أو تغيير ملكية مشروع (403)
 * 8. استهلاك رمز استعادة كلمة المرور مرتين بالتزامن (Promise.all) -> ينجح طلب واحد فقط + تعويض عند فشل GoTrue + Rate Limit 429
 * 9. فشل إنشاء الحساب في منتصف العملية (register / addProjectMember) -> تنظيف وتعويض كامل بدون حسابات نصف منشأة
 * 10. عزل بيانات مستخدمين مختلفين
 * 11. التحقق السلوكي من عدم تسرب Service Role Key في ملفات الواجهة أو البناء أو أي استجابة API
 *
 * ملاحظة صريحة: هذه اختبارات سلوكية محلية ضد خادم عقد يطبّق سياسات RLS وREVOKE/GRANT لـ Migration 006،
 * وليست بديلاً عن تشغيل `npm run test:supabase-live` على مشروع Supabase سحابي حيّ.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { createAppServer } from '../server/index.js';
import { SupabasePersistenceAdapter } from '../server/storage.js';
import { SupabaseAuthAdapter } from '../src/core/supabase-auth.js';
import { SmtpMailer } from '../server/mailer.js';
import { generateUUID } from '../src/core/money.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

const SECRET_SERVICE_ROLE_KEY = 'sb_secret_service_role_DO_NOT_LEAK_9f8e7d6c5b4a';
const ANON_KEY = 'sb_anon_public_key_v5_test';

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
    sock.write('220 localhost ESMTP\r\n');
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      if (inData) {
        if (buf.includes('\r\n.\r\n')) {
          current.raw = buf.split('\r\n.\r\n')[0];
          received.push({ ...current });
          inData = false;
          buf = '';
          sock.write('250 OK\r\n');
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
        else if (up === 'DATA') { inData = true; sock.write('354 End data\r\n'); }
        else if (up === 'QUIT') { sock.write('221 Bye\r\n'); sock.end(); }
        else sock.write('250 OK\r\n');
      }
    });
  });
  return { server, received };
}

/**
 * خادم عقد Supabase يطبّق فعلياً قواعد Migration 006:
 * - REVOKE EXECUTE من PUBLIC / anon / authenticated على RPCs الحساسة
 * - RLS + Column Guard Trigger على user_profiles وplatform_admins وproject_members وprojects
 * - استهلاك ذري لرموز الاستعادة + محاكاة أعطال محددة لاختبار التعويض
 */
function createHardenedSupabaseContractServer() {
  const authUsers = new Map(); // email -> { id, email, password, user_metadata }
  const authTokens = new Map(); // jwt -> userId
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

  let failNextTableInsert = null;
  let failNextGoTruePasswordUpdate = false;

  function resolveCallerRole(req) {
    const authHdr = String(req.headers.authorization || '');
    const apiKey = String(req.headers.apikey || '');
    const bearer = authHdr.startsWith('Bearer ') ? authHdr.slice(7).trim() : '';

    if (bearer === SECRET_SERVICE_ROLE_KEY && apiKey === SECRET_SERVICE_ROLE_KEY) {
      return { role: 'service_role', userId: null };
    }
    if (bearer && authTokens.has(bearer)) {
      return { role: 'authenticated', userId: authTokens.get(bearer) };
    }
    if (apiKey === ANON_KEY && (!bearer || bearer === ANON_KEY)) {
      return { role: 'anon', userId: null };
    }
    return { role: 'public', userId: null };
  }

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const body = raw ? JSON.parse(raw) : {};
      const url = new URL(req.url, 'http://127.0.0.1');
      const caller = resolveCallerRole(req);

      // --- GoTrue Auth ---
      if (req.method === 'POST' && url.pathname === '/auth/v1/admin/users') {
        if (caller.role !== 'service_role') {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'service_role required' }));
        }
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

      if (req.method === 'DELETE' && url.pathname.startsWith('/auth/v1/admin/users/')) {
        if (caller.role !== 'service_role') { res.writeHead(403); return res.end(); }
        const uid = decodeURIComponent(url.pathname.split('/').pop());
        for (const [em, u] of authUsers.entries()) {
          if (u.id === uid) authUsers.delete(em);
        }
        for (const [tok, ownerUid] of authTokens.entries()) {
          if (ownerUid === uid) authTokens.delete(tok);
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ deleted: true }));
      }

      if (req.method === 'PUT' && url.pathname.startsWith('/auth/v1/admin/users/')) {
        if (caller.role !== 'service_role') { res.writeHead(403); return res.end(); }
        if (failNextGoTruePasswordUpdate) {
          failNextGoTruePasswordUpdate = false;
          res.writeHead(502, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'simulated_gotrue_transient_error' }));
        }
        const uid = decodeURIComponent(url.pathname.split('/').pop());
        const u = [...authUsers.values()].find((x) => x.id === uid);
        if (!u) { res.writeHead(404); return res.end(); }
        if (body.password) {
          u.password = body.password;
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
          refresh_token: `sb_ref_${crypto.randomBytes(12).toString('hex')}`,
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          user: { id: u.id, email: u.email, user_metadata: u.user_metadata },
        }));
      }

      if (req.method === 'GET' && url.pathname === '/auth/v1/user') {
        if (caller.role !== 'authenticated') { res.writeHead(401); return res.end(JSON.stringify({ error: 'invalid_jwt' })); }
        const u = [...authUsers.values()].find((x) => x.id === caller.userId);
        if (!u) { res.writeHead(401); return res.end(); }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ id: u.id, email: u.email, user_metadata: u.user_metadata }));
      }

      if (req.method === 'POST' && url.pathname === '/auth/v1/logout') {
        const tok = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
        authTokens.delete(tok);
        res.writeHead(204); return res.end();
      }

      // --- RPCs (P0: محصورة بـ service_role فقط — رفض PUBLIC وanon وauthenticated) ---
      if (req.method === 'POST' && url.pathname.startsWith('/rest/v1/rpc/')) {
        const fn = url.pathname.replace('/rest/v1/rpc/', '');
        if (caller.role !== 'service_role') {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({
            code: '42501',
            message: `permission denied for function ${fn} (role=${caller.role})`,
          }));
        }

        if (fn === 'save_saas_system_state_atomic' || fn === 'save_tenant_phase11_12_atomic') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: true }));
        }
        if (fn === 'save_tenant_snapshot_atomic') {
          const pid = body.p_project_id;
          const snap = body.p_snapshot || {};
          const existing = db.projects.find((p) => p.id === pid);
          // P0: منع تعديل مشروع مستخدم آخر (التحقق الدفاعي داخل الدالة)
          if (existing && snap.ownerId && existing.owner_id !== snap.ownerId) {
            const isMember = db.project_members.some((m) => m.project_id === pid && m.user_id === snap.ownerId);
            const isAdmin = db.platform_admins.some((a) => a.user_id === snap.ownerId);
            if (!isMember && !isAdmin) {
              res.writeHead(403, { 'Content-Type': 'application/json' });
              return res.end(JSON.stringify({ message: `FORBIDDEN: caller is not owner or member of target project ${pid}` }));
            }
          }
          // Migration 007 (STEP 04): فحص استباقي لعزل المشاريع (TENANT_ISOLATION_VIOLATION)
          for (const pr of snap.menuItems || []) {
            const cross = db.products.find((x) => x.id === pr.id && x.project_id !== pid);
            if (cross) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              return res.end(JSON.stringify({ message: `TENANT_ISOLATION_VIOLATION: cross-tenant entity id ${pr.id} rejected for project ${pid}` }));
            }
          }
          db.projects = db.projects.filter((x) => x.id !== pid);
          db.projects.push({
            id: pid, owner_id: existing ? existing.owner_id : (snap.ownerId || pid),
            slug: snap.storeSlug || pid, name: snap.storeName || 'مشروعي',
            category: snap.selectedCategory || 'sweets', stage: snap.selectedTrack || 'start',
          });
          db.products = db.products.filter((x) => x.project_id !== pid);
          for (const pr of snap.menuItems || []) {
            db.products.push({ id: pr.id, project_id: pid, name: pr.name, price_lyd: pr.price, unit_cost_lyd: pr.unitCost || 0, is_active: true });
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: true, project_id: pid }));
        }

        if (fn === 'consume_password_reset_token_atomic') {
          const email = String(body.p_email || '').trim().toLowerCase();
          const hash = body.p_token_hash;
          const rec = db.password_reset_tokens.find((t) => t.email === email && t.token_hash === hash && !t.used_at && new Date(t.expires_at).getTime() > Date.now());
          if (!rec) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify([]));
          }
          // تحديث ذري مشروط بـ used_at IS NULL
          rec.used_at = new Date().toISOString();
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify([{ id: rec.id, user_id: rec.user_id }]));
        }

        if (fn === 'release_password_reset_token_atomic') {
          const rec = db.password_reset_tokens.find((t) => t.id === body.p_token_id);
          if (rec) rec.used_at = null;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify(Boolean(rec)));
        }

        if (fn === 'save_system_state_atomic' || fn === 'save_complete_system_state_atomic') {
          for (const r of body.p_subscriptions || []) { db.subscriptions = db.subscriptions.filter((x) => x.id !== r.id); db.subscriptions.push(r); }
          for (const r of body.p_payments || []) { db.subscription_payments = db.subscription_payments.filter((x) => x.id !== r.id); db.subscription_payments.push(r); }
          for (const r of body.p_admin_audits || []) { if (!db.audit_logs.some((x) => x.id === r.id)) db.audit_logs.push(r); }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: true }));
        }
      }

      // --- REST Tables with Migration 006 RLS & Column Guards ---
      if (url.pathname.startsWith('/rest/v1/')) {
        const tbl = url.pathname.replace('/rest/v1/', '');
        db[tbl] = db[tbl] || [];

        if (req.method === 'POST') {
          if (failNextTableInsert === tbl) {
            failNextTableInsert = null;
            res.writeHead(500, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ error: `simulated_insert_failure_on_${tbl}` }));
          }
          // P0: منع العميل العادي من الإدراج في platform_admins أو user_profiles أو project_members لمشروع لا يملكه
          if (caller.role !== 'service_role') {
            if (tbl === 'platform_admins' || tbl === 'user_profiles') {
              res.writeHead(403, { 'Content-Type': 'application/json' });
              return res.end(JSON.stringify({ code: '42501', message: `new row violates row-level security policy for table "${tbl}"` }));
            }
            if (tbl === 'project_members') {
              const targetProj = db.projects.find((p) => p.id === body.project_id);
              if (!targetProj || targetProj.owner_id !== caller.userId || !['manager', 'staff', 'accountant'].includes(body.role)) {
                res.writeHead(403, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ code: '42501', message: 'new row violates row-level security policy for table "project_members"' }));
              }
            }
          }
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
          if (caller.role !== 'service_role') {
            if (tbl === 'user_profiles') {
              // Migration 006: Trigger + Column Privileges + RLS تمنع role وdefault_project_id وemail
              if (body.role !== undefined || body.default_project_id !== undefined || body.email !== undefined) {
                res.writeHead(403, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ code: '42501', message: 'FORBIDDEN: users cannot modify role, default_project_id, or email' }));
              }
            }
            if (tbl === 'projects' && body.owner_id !== undefined) {
              res.writeHead(403, { 'Content-Type': 'application/json' });
              return res.end(JSON.stringify({ code: '42501', message: 'FORBIDDEN: project owner_id cannot be changed by client' }));
            }
            if (tbl === 'platform_admins') {
              res.writeHead(403, { 'Content-Type': 'application/json' });
              return res.end(JSON.stringify({ code: '42501', message: 'FORBIDDEN: platform_admins is immutable for clients' }));
            }
          }
          for (const row of db[tbl]) {
            let match = true;
            for (const [k, v] of url.searchParams.entries()) {
              if (v.startsWith('eq.') && String(row[k]) !== v.slice(3)) match = false;
            }
            if (match && (caller.role === 'service_role' || row.id === caller.userId || row.owner_id === caller.userId)) {
              Object.assign(row, body);
            }
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: true }));
        }

        if (req.method === 'DELETE') {
          db[tbl] = db[tbl].filter((row) => {
            for (const [k, v] of url.searchParams.entries()) {
              if (v.startsWith('eq.') && String(row[k]) !== v.slice(3)) return true;
            }
            return false;
          });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: true }));
        }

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
      }

      res.writeHead(404); res.end();
    });
  });

  return {
    server,
    db,
    authUsers,
    authTokens,
    failNextInsertOn: (tbl) => { failNextTableInsert = tbl; },
    failNextPasswordUpdate: () => { failNextGoTruePasswordUpdate = true; },
  };
}

test('[v5 Security Behavioral Suite] جميع اختبارات الأمان الـ 11: RPC RBAC + منع ترقية الصلاحيات + التزامن الذري للاستعادة + تعويض التسجيل + عدم تسرب Service Role Key', async () => {
  const sb = createHardenedSupabaseContractServer();
  const smtp = createLocalSmtpServer();
  await Promise.all([
    new Promise((r) => sb.server.listen(0, '127.0.0.1', r)),
    new Promise((r) => smtp.server.listen(0, '127.0.0.1', r)),
  ]);
  const sbUrl = `http://127.0.0.1:${sb.server.address().port}`;
  const mailer = new SmtpMailer({ host: '127.0.0.1', port: smtp.server.address().port, secure: false, from: 'no-reply@mashroui.ly' });

  const storage = new SupabasePersistenceAdapter({ url: sbUrl, serviceRoleKey: SECRET_SERVICE_ROLE_KEY });
  const auth = new SupabaseAuthAdapter({ url: sbUrl, anonKey: ANON_KEY, serviceRoleKey: SECRET_SERVICE_ROLE_KEY });
  const app = createAppServer({
    storageAdapter: storage,
    authAdapter: auth,
    mailer,
    resetRateLimitMax: 3,
    initialAdmin: { email: 'root@mashroui.ly', password: 'SuperAdminPassword!5' },
  });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  try {
    // تسجيل مستخدمين منفصلين A و B
    const regA = await reqJson(port, { method: 'POST', urlPath: '/api/auth/register', body: { name: 'سارة', email: 'sara@sec.ly', password: 'Password!1', projectName: 'مشروع سارة' } });
    const regB = await reqJson(port, { method: 'POST', urlPath: '/api/auth/register', body: { name: 'ليلى', email: 'laila@sec.ly', password: 'Password!2', projectName: 'مشروع ليلى' } });
    assert.equal(regA.status, 201);
    assert.equal(regB.status, 201);
    const tokA = regA.json.token;
    const tokB = regB.json.token;
    const projA = regA.json.user.tenantId;
    const projB = regB.json.user.tenantId;
    const userA = regA.json.user.id;
    const userB = regB.json.user.id;

    // 1. استدعاء RPC بدون صلاحيات (PUBLIC) -> يجب أن يفشل 403
    const rpcNoAuth = await fetch(`${sbUrl}/rest/v1/rpc/save_tenant_snapshot_atomic`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_project_id: projA, p_snapshot: { storeName: 'Hacked' } }),
    });
    assert.equal(rpcNoAuth.status, 403, 'استدعاء RPC بدون صلاحيات يجب أن يُرفض');

    // 2. استدعاء RPC بمفتاح anon -> يجب أن يفشل 403
    const rpcAnon = await fetch(`${sbUrl}/rest/v1/rpc/save_tenant_snapshot_atomic`, {
      method: 'POST',
      headers: { apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_project_id: projA, p_snapshot: { storeName: 'HackedByAnon' } }),
    });
    assert.equal(rpcAnon.status, 403, 'استدعاء RPC بمفتاح anon يجب أن يُرفض');

    // 3. استدعاء RPC بمستخدم مسجل عادي (authenticated) -> يجب أن يفشل 403
    const rpcUser = await fetch(`${sbUrl}/rest/v1/rpc/save_tenant_snapshot_atomic`, {
      method: 'POST',
      headers: { apikey: ANON_KEY, Authorization: `Bearer ${tokA}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_project_id: projA, p_snapshot: { storeName: 'HackedByUser' } }),
    });
    assert.equal(rpcUser.status, 403, 'استدعاء RPC بمستخدم عادي authenticated يجب أن يُرفض');

    // 4. محاولة تعديل مشروع مستخدم آخر عبر RPC حتى بـ service_role مع ownerId مختلف -> يجب أن تفشل 403
    const rpcCrossTenant = await fetch(`${sbUrl}/rest/v1/rpc/save_tenant_snapshot_atomic`, {
      method: 'POST',
      headers: { apikey: SECRET_SERVICE_ROLE_KEY, Authorization: `Bearer ${SECRET_SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_project_id: projB, p_snapshot: { ownerId: userA, storeName: 'HijackedB' } }),
    });
    assert.equal(rpcCrossTenant.status, 403, 'تعديل مشروع مستخدم آخر يجب أن يُرفض');

    // نجاح الحفظ بـ service_role للمشروع المملوك فعلياً
    const rpcValid = await fetch(`${sbUrl}/rest/v1/rpc/save_tenant_snapshot_atomic`, {
      method: 'POST',
      headers: { apikey: SECRET_SERVICE_ROLE_KEY, Authorization: `Bearer ${SECRET_SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_project_id: projA, p_snapshot: { ownerId: userA, storeName: 'مشروع سارة المحدث' } }),
    });
    assert.equal(rpcValid.status, 200, 'الحفظ بمفتاح service_role لمشروع صالح يجب أن ينجح');

    // 5. محاولة ترقية دور المستخدم العادي إلى admin عبر REST مباشرة وعبر API الملف الشخصي
    const escalateDirect = await fetch(`${sbUrl}/rest/v1/user_profiles?id=eq.${userA}`, {
      method: 'PATCH',
      headers: { apikey: ANON_KEY, Authorization: `Bearer ${tokA}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'admin' }),
    });
    assert.equal(escalateDirect.status, 403, 'تعديل role في user_profiles من المستخدم العادي يجب أن يُرفض');

    const escalateApi = await reqJson(port, { method: 'PATCH', urlPath: '/api/auth/profile', token: tokA, body: { role: 'admin' } });
    assert.equal(escalateApi.status, 403);

    // حتى لو تم العبث بعمود user_profiles.role إلى admin بدون سجل platform_admins -> يظل مرفوضاً من لوحة الإدارة!
    const profA = sb.db.user_profiles.find((p) => p.id === userA);
    profA.role = 'admin';
    const adminDenied = await reqJson(port, { urlPath: '/api/admin/dashboard', token: tokA });
    assert.equal(adminDenied.status, 403, 'يجب عدم منح صلاحية admin بالاعتماد على user_profiles.role وحده');
    profA.role = 'owner';

    // 6. محاولة تغيير default_project_id أو email من مسار الملف الشخصي -> 403؛ تعديل الاسم فقط -> 200
    const chgProj = await reqJson(port, { method: 'PATCH', urlPath: '/api/auth/profile', token: tokA, body: { default_project_id: projB } });
    assert.equal(chgProj.status, 403);
    const chgEmail = await reqJson(port, { method: 'PATCH', urlPath: '/api/auth/profile', token: tokA, body: { email: 'hacker@sec.ly' } });
    assert.equal(chgEmail.status, 403);
    const chgName = await reqJson(port, { method: 'PATCH', urlPath: '/api/auth/profile', token: tokA, body: { name: 'سارة المحدثة' } });
    assert.equal(chgName.status, 200);
    assert.equal(chgName.json.user.name, 'سارة المحدثة');

    // 7. محاولة إضافة عضوية غير مصرح بها لمشروع آخر أو تغيير ملكية مشروع -> 403
    const fakeMember = await fetch(`${sbUrl}/rest/v1/project_members`, {
      method: 'POST',
      headers: { apikey: ANON_KEY, Authorization: `Bearer ${tokA}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ project_id: projB, user_id: userA, role: 'staff' }),
    });
    assert.equal(fakeMember.status, 403, 'لا يجوز للمستخدم إضافة نفسه لمشروع آخر');

    const fakeOwnerChange = await fetch(`${sbUrl}/rest/v1/projects?id=eq.${projA}`, {
      method: 'PATCH',
      headers: { apikey: ANON_KEY, Authorization: `Bearer ${tokA}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ owner_id: userB }),
    });
    assert.equal(fakeOwnerChange.status, 403, 'لا يجوز تغيير owner_id للمشروع من العميل');

    const fakePlatformAdmin = await fetch(`${sbUrl}/rest/v1/platform_admins`, {
      method: 'POST',
      headers: { apikey: ANON_KEY, Authorization: `Bearer ${tokA}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: userA, role: 'super_admin' }),
    });
    assert.equal(fakePlatformAdmin.status, 403, 'لا يجوز إدراج سجل في platform_admins من العميل');

    // تحقق من أن مدير المنصة الحقيقي (في platform_admins) يملك الصلاحية
    const adminLogin = await reqJson(port, { method: 'POST', urlPath: '/api/auth/login', body: { email: 'root@mashroui.ly', password: 'SuperAdminPassword!5' } });
    assert.equal(adminLogin.status, 200);
    assert.equal(adminLogin.json.user.role, 'admin');
    assert.equal((await reqJson(port, { urlPath: '/api/admin/dashboard', token: adminLogin.json.token })).status, 200);

    // 8. استهلاك رمز استعادة كلمة المرور مرتين بالتزامن (Promise.all) + تعويض عند فشل GoTrue + Rate Limiting
    await reqJson(port, { method: 'POST', urlPath: '/api/auth/forgot-password', body: { email: 'sara@sec.ly' } });
    assert.equal(smtp.received.length, 1);
    const decoded = (smtp.received[0].raw.match(/[A-Za-z0-9+/=]{40,}/g) || []).map((b) => Buffer.from(b, 'base64').toString('utf8')).join('\n');
    const resetTok = decoded.match(/[0-9a-f]{64}/)[0];

    // 8a. فشل GoTrue المؤقت يجب أن يحرر الرمز فلا يضيع على المستخدم
    sb.failNextPasswordUpdate();
    const transientFail = await reqJson(port, { method: 'POST', urlPath: '/api/auth/reset-password', body: { email: 'sara@sec.ly', resetToken: resetTok, newPassword: 'NewPassword!7' } });
    assert.equal(transientFail.status, 400);

    // 8b. إرسال طلبين متزامنين بنفس الرمز -> يجب أن ينجح طلب واحد فقط ويفشل الثاني!
    const [r1, r2] = await Promise.all([
      reqJson(port, { method: 'POST', urlPath: '/api/auth/reset-password', body: { email: 'sara@sec.ly', resetToken: resetTok, newPassword: 'NewPassword!7' } }),
      reqJson(port, { method: 'POST', urlPath: '/api/auth/reset-password', body: { email: 'sara@sec.ly', resetToken: resetTok, newPassword: 'NewPassword!8' } }),
    ]);
    const statuses = [r1.status, r2.status].sort();
    assert.deepEqual(statuses, [200, 400], `يجب أن ينجح طلب استعادة واحد فقط عند التزامن، النتائج: ${statuses}`);

    // 8c. تحديد معدل المحاولات (resetRateLimitMax = 3) -> المحاولة الرابعة تُرجع 429
    const rRateLimited = await reqJson(port, { method: 'POST', urlPath: '/api/auth/reset-password', body: { email: 'sara@sec.ly', resetToken: 'invalid', newPassword: 'NewPassword!9' } });
    assert.equal(rRateLimited.status, 429, 'يجب تفعيل Rate Limiting على استعادة كلمة المرور');

    // 9. فشل إنشاء الحساب في منتصف العملية (فشل إدراج project_members) -> تعويض كامل بدون حساب يتيم
    const usersBeforeFail = sb.authUsers.size;
    const projectsBeforeFail = sb.db.projects.length;
    const profilesBeforeFail = sb.db.user_profiles.length;
    sb.failNextInsertOn('project_members');
    const halfReg = await reqJson(port, {
      method: 'POST', urlPath: '/api/auth/register',
      body: { name: 'حساب فاشل', email: 'half@sec.ly', password: 'Password!9', projectName: 'مشروع فاشل' },
    });
    assert.equal(halfReg.status, 400);
    assert.equal(sb.authUsers.size, usersBeforeFail, 'يجب حذف مستخدم Auth عند فشل إنشاء العضوية');
    assert.equal(sb.db.projects.length, projectsBeforeFail, 'يجب حذف المشروع اليتيم عند فشل التسجيل');
    assert.equal(sb.db.user_profiles.length, profilesBeforeFail, 'يجب حذف ملف المستخدم اليتيم عند فشل التسجيل');

    // 10. عزل بيانات مستخدمين مختلفين
    const loginA2 = await reqJson(port, { method: 'POST', urlPath: '/api/auth/login', body: { email: 'sara@sec.ly', password: 'NewPassword!7' } });
    assert.equal(loginA2.status, 200);
    await reqJson(port, { method: 'POST', urlPath: '/api/products', token: loginA2.json.token, body: { name: 'منتج سري لسارة', price: 50 } });
    const prodsB = await reqJson(port, { urlPath: '/api/products', token: tokB });
    assert.equal(prodsB.json.items.length, 0, 'المستخدم B يجب ألا يرى منتجات المستخدم A');

    // 11. التحقق السلوكي من عدم وجود أو تسرب Service Role Key في الواجهة أو البناء أو أي استجابة API
    const frontendHtml = fs.readFileSync(path.join(ROOT_DIR, 'frontend/index.html'), 'utf8');
    const distHtml = fs.readFileSync(path.join(ROOT_DIR, 'dist/mashroui-min-beiti-v2.html'), 'utf8');
    for (const [label, content] of [
      ['frontend/index.html', frontendHtml],
      ['dist/mashroui-min-beiti-v2.html', distHtml],
      ['GET /api/health', (await reqJson(port, { urlPath: '/api/health' })).text],
      ['GET /api/auth/me', (await reqJson(port, { urlPath: '/api/auth/me', token: loginA2.json.token })).text],
      ['GET /api/project/state', (await reqJson(port, { urlPath: '/api/project/state', token: loginA2.json.token })).text],
    ]) {
      assert.ok(!content.includes(SECRET_SERVICE_ROLE_KEY), `تسرّب مفتاح Service Role في ${label}`);
      assert.ok(!content.includes('SUPABASE_SERVICE_ROLE_KEY'), `ظهور اسم SUPABASE_SERVICE_ROLE_KEY في ${label}`);
    }
  } finally {
    await new Promise((r) => app.server.close(r));
    await new Promise((r) => sb.server.close(r));
    await new Promise((r) => smtp.server.close(r));
  }
});

test('[STEP 05] عزل المشاريع بعد الإصلاح: HTTP Backup Export/Import + رفض TENANT_ISOLATION_VIOLATION في RPC', async () => {
  const sb = createHardenedSupabaseContractServer();
  const smtp = createLocalSmtpServer();
  await new Promise((r) => sb.server.listen(0, '127.0.0.1', r));
  await new Promise((r) => smtp.server.listen(0, '127.0.0.1', r));
  const sbPort = sb.server.address().port;
  const smtpPort = smtp.server.address().port;
  const sbUrl = `http://127.0.0.1:${sbPort}`;

  const storage = new SupabasePersistenceAdapter({ url: sbUrl, serviceRoleKey: SECRET_SERVICE_ROLE_KEY });
  const auth = new SupabaseAuthAdapter({ url: sbUrl, anonKey: ANON_KEY, serviceRoleKey: SECRET_SERVICE_ROLE_KEY });
  const mailer = new SmtpMailer({ host: '127.0.0.1', port: smtpPort, secure: false, from: 'noreply@mashroui.ly' });
  const app = createAppServer({ storageAdapter: storage, authAdapter: auth, mailer });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  try {
    const regA = await reqJson(port, {
      method: 'POST', urlPath: '/api/auth/register',
      body: { name: 'مالكة أ', email: 'tenant_a@sec.ly', password: 'Password!1', projectName: 'مشروع أ' },
    });
    const regB = await reqJson(port, {
      method: 'POST', urlPath: '/api/auth/register',
      body: { name: 'مالكة ب', email: 'tenant_b@sec.ly', password: 'Password!2', projectName: 'مشروع ب' },
    });
    assert.equal(regA.status, 201);
    assert.equal(regB.status, 201);
    const tokA = regA.json.token;
    const tokB = regB.json.token;
    const tenantA = regA.json.user.tenantId;
    const tenantB = regB.json.user.tenantId;

    // 1. المشروع A ينشئ منتجاً ويصدر نسخة احتياطية كاملة عبر HTTP
    const prodA = await reqJson(port, {
      method: 'POST', urlPath: '/api/products', token: tokA,
      body: { name: 'تورتة فستق أصلية', price: 85, unitCost: 30 },
    });
    assert.equal(prodA.status, 201);
    const prodAId = prodA.json.product.id;

    const exportedA = await reqJson(port, { urlPath: '/api/backup/export', token: tokA });
    assert.equal(exportedA.status, 200);
    assert.equal(exportedA.json.data.menuItems[0].id, prodAId);

    // 2. المشروع B يستورد نسخة المشروع A (مع تزوير tenantId داخل النسخة ليكون tenantB)
    const spoofedPayload = JSON.parse(exportedA.text);
    spoofedPayload.data.tenantId = tenantB;
    const importB = await reqJson(port, {
      method: 'POST', urlPath: '/api/backup/import', token: tokB, body: spoofedPayload,
    });
    assert.equal(importB.status, 200);

    // 3. التحقق من أن B حصل على نسخة بمعرّف UUID جديد ومختلف كلياً، وأن بيانات A لم تُمس
    const prodsB = await reqJson(port, { urlPath: '/api/products', token: tokB });
    assert.equal(prodsB.status, 200);
    assert.equal(prodsB.json.items.length, 1);
    assert.notEqual(prodsB.json.items[0].id, prodAId, 'يجب إعادة اشتقاق UUID بنطاق المشروع B');

    const stateA = await reqJson(port, { urlPath: '/api/project/state', token: tokA });
    assert.equal(stateA.status, 200);
    assert.equal(stateA.json.state.menuItems.length, 1);
    assert.equal(stateA.json.state.menuItems[0].id, prodAId);
    assert.equal(stateA.json.state.menuItems[0].name, 'تورتة فستق أصلية');
    assert.equal(stateA.json.state.menuItems[0].price, 85);

    // 4. التحقق من خط الدفاع الثاني (Migration 007): رفض RPC عند تمرير معرّف تابع للمشروع A نحو المشروع B
    const crossTenantRpc = await fetch(`${sbUrl}/rest/v1/rpc/save_tenant_snapshot_atomic`, {
      method: 'POST',
      headers: {
        apikey: SECRET_SERVICE_ROLE_KEY,
        Authorization: `Bearer ${SECRET_SERVICE_ROLE_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        p_project_id: tenantB,
        p_snapshot: {
          ownerId: regB.json.user.id,
          storeName: 'محاولة تصادم',
          menuItems: [{ id: prodAId, name: 'منتج مسروق', price: 1 }],
        },
      }),
    });
    assert.equal(crossTenantRpc.status, 400);
    const rpcErr = await crossTenantRpc.json();
    assert.match(rpcErr.message, /TENANT_ISOLATION_VIOLATION/);

    // تأكيد بقاء صف المشروع A في جدول products سليماً بعد الرفض
    const dbProdA = sb.db.products.find((p) => p.id === prodAId);
    assert.ok(dbProdA);
    assert.equal(dbProdA.project_id, tenantA);
    assert.equal(dbProdA.name, 'تورتة فستق أصلية');
  } finally {
    await new Promise((r) => app.server.close(r));
    await new Promise((r) => sb.server.close(r));
    await new Promise((r) => smtp.server.close(r));
  }
});
