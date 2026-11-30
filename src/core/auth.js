/**
 * نظام المصادقة الآمن لوضع التشغيل المحلي (Disk-Persisted scrypt Auth)، الصلاحيات (RBAC)، وعزل المستأجرين
 * (في وضع Supabase السحابي يتم استخدام SupabaseAuthAdapter الفعلي من src/core/supabase-auth.js)
 * - يستخدم Node.js Crypto المعياري: scryptSync + randomBytes(16) + timingSafeEqual + UUID قياسي
 * - يمنع تماماً إنشاء مدير منصة (admin) من التسجيل العام
 * - يدعم صلاحيات المالك (owner) والموظف (staff) ومدير المنصة (admin)
 * - استعادة كلمة المرور برموز SHA-256 محدودة الصلاحية (15 دقيقة افتراضياً) للاستخدام الواحد فقط
 */

import crypto from 'node:crypto';
import { generateUUID } from './money.js';
import { validatePermissionsJson } from './rbac.js';

export const ROLES = {
  OWNER: 'owner',
  MANAGER: 'manager',
  ACCOUNTANT: 'accountant',
  STAFF: 'staff',
  ADMIN: 'admin',
};

const SCRYPT_KEYLEN = 64;
const SESSION_TTL_MS = Math.max(1, parseInt(process.env.SESSION_TTL_HOURS || '168', 10) || 168) * 60 * 60 * 1000;
const RESET_TTL_MINUTES = Math.max(5, parseInt(process.env.RESET_TOKEN_TTL_MINUTES || '15', 10) || 15);

export function hashPassword(password) {
  const pwd = String(password || '');
  if (pwd.length < 6) {
    throw new Error('كلمة المرور يجب أن تكون 6 أحرف على الأقل');
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(pwd, salt, SCRYPT_KEYLEN).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  const expected = Buffer.from(keyHex, 'hex');
  if (expected.length === 0) return false;
  const actual = crypto.scryptSync(String(password || ''), salt, expected.length);
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

export function generateSecureToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('hex');
}

export class AuthService {
  constructor(initialData = null) {
    this.mode = 'local-disk-scrypt';
    this.users = new Map(); // email -> user
    this.sessions = new Map(); // token -> session
    this.auditLogs = [];
    if (initialData) this.hydrate(initialData);
  }

  serialize() {
    const now = Date.now();
    return {
      users: [...this.users.values()],
      sessions: [...this.sessions.values()].filter((s) => s.expiresAt > now),
      auditLogs: this.auditLogs.slice(0, 500),
    };
  }

  hydrate(data) {
    if (!data || typeof data !== 'object') return;
    this.users.clear();
    this.sessions.clear();
    for (const u of data.users || []) {
      if (u && u.email) this.users.set(u.email, u);
    }
    const now = Date.now();
    for (const s of data.sessions || []) {
      if (s && s.token && s.expiresAt > now) this.sessions.set(s.token, s);
    }
    this.auditLogs = Array.isArray(data.auditLogs) ? data.auditLogs : [];
  }

  /**
   * التسجيل العام — يُنشئ دور OWNER حصراً ومعرّفات UUID قياسية
   */
  register({ name, email, password, projectName }) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      throw new Error('البريد الإلكتروني غير صالح');
    }
    if (this.users.has(cleanEmail)) {
      throw new Error('هذا البريد الإلكتروني مسجل مسبقاً');
    }
    const userId = generateUUID();
    const tenantId = generateUUID();
    const user = {
      id: userId,
      tenantId,
      name: String(name || 'صاحب مشروع').trim(),
      email: cleanEmail,
      projectName: String(projectName || 'مشروعي').trim(),
      role: ROLES.OWNER,
      passwordHash: hashPassword(password),
      createdAt: new Date().toISOString(),
    };
    this.users.set(cleanEmail, user);
    this._log(tenantId, userId, user.role, 'USER_REGISTERED', 'user', userId);
    const session = this._createSession(user);
    return { user: this._publicUser(user), token: session.token, expiresAt: session.expiresAt };
  }

  /**
   * إضافة موظف (staff) للمشروع — محصور بمالك المشروع فقط
   */
  addProjectMember({ ownerToken, name, email, password, role = ROLES.STAFF }) {
    const ownerSess = this.assertOwnerAccess(ownerToken);
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      throw new Error('البريد الإلكتروني غير صالح');
    }
    if (this.users.has(cleanEmail)) {
      throw new Error('هذا البريد الإلكتروني مسجل مسبقاً');
    }
    const safeRole = (role === ROLES.MANAGER || role === ROLES.ACCOUNTANT || role === ROLES.STAFF) ? role : ROLES.STAFF;
    const userId = generateUUID();
    const member = {
      id: userId,
      tenantId: ownerSess.tenantId,
      name: String(name || 'موظف').trim(),
      email: cleanEmail,
      projectName: ownerSess.projectName || 'مشروعي',
      role: safeRole,
      permissionsJson: {},
      passwordHash: hashPassword(password),
      createdAt: new Date().toISOString(),
    };
    this.users.set(cleanEmail, member);
    this._log(ownerSess.tenantId, ownerSess.userId, ownerSess.role, 'STAFF_ADDED', 'user', userId);
    return this._publicUser(member);
  }

  listProjectMembers(token) {
    const sess = this.verifySession(token);
    if (!sess) throw new Error('UNAUTHORIZED: يجب تسجيل الدخول أولاً');
    return [...this.users.values()]
      .filter((u) => u.tenantId === sess.tenantId)
      .map((u) => this._publicUser(u));
  }

  updateMemberPermissions({ ownerToken, targetUserId, permissionsJson }) {
    const ownerSess = this.verifySession(ownerToken);
    if (!ownerSess) {
      const err = new Error('UNAUTHORIZED: يجب تسجيل الدخول أولاً');
      err.statusCode = 401;
      throw err;
    }
    if (ownerSess.role !== ROLES.OWNER) {
      const err = new Error('FORBIDDEN_OWNER_ONLY: تعديل صلاحيات الأعضاء محصور بمالك المشروع فقط');
      err.code = 'FORBIDDEN_OWNER_ONLY';
      err.statusCode = 403;
      throw err;
    }
    const cleanPerms = validatePermissionsJson(permissionsJson);
    const target = [...this.users.values()].find((u) => u.id === targetUserId && u.tenantId === ownerSess.tenantId);
    if (!target || target.role === ROLES.OWNER) {
      const err = new Error('MEMBER_NOT_FOUND_OR_OWNER_PROTECTED');
      err.code = 'MEMBER_NOT_FOUND_OR_OWNER_PROTECTED';
      err.statusCode = 404;
      throw err;
    }
    target.permissionsJson = cleanPerms;
    for (const sess of this.sessions.values()) {
      if (sess.userId === target.id && sess.tenantId === ownerSess.tenantId) {
        sess.permissionsJson = { ...cleanPerms };
      }
    }
    this._log(ownerSess.tenantId, ownerSess.userId, ownerSess.role, 'MEMBER_PERMISSIONS_UPDATED', 'user', target.id);
    return {
      ok: true,
      target_user_id: target.id,
      permissionsJson: { ...cleanPerms },
      permissions_json: { ...cleanPerms },
    };
  }

  /**
   * تهيئة حساب مدير المنصة من متغيرات البيئة على الخادم فقط
   */
  bootstrapAdmin({ email, password, name = 'مدير المنصة' }) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !password) return null;
    if (this.users.has(cleanEmail)) {
      const existing = this.users.get(cleanEmail);
      existing.role = ROLES.ADMIN;
      return this._publicUser(existing);
    }
    const user = {
      id: generateUUID(),
      tenantId: generateUUID(),
      name,
      email: cleanEmail,
      projectName: 'إدارة المنصة',
      role: ROLES.ADMIN,
      passwordHash: hashPassword(password),
      createdAt: new Date().toISOString(),
    };
    this.users.set(cleanEmail, user);
    this._log(user.tenantId, user.id, ROLES.ADMIN, 'ADMIN_BOOTSTRAPPED', 'user', user.id);
    return this._publicUser(user);
  }

  login({ email, password }) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const user = this.users.get(cleanEmail);
    if (!user || !verifyPassword(password, user.passwordHash)) {
      throw new Error('البريد الإلكتروني أو كلمة المرور غير صحيحة');
    }
    const session = this._createSession(user);
    this._log(user.tenantId, user.id, user.role, 'USER_LOGIN', 'session', session.token.slice(0, 8));
    return { user: this._publicUser(user), token: session.token, expiresAt: session.expiresAt };
  }

  logout(token) {
    const sess = this.sessions.get(token);
    if (sess) {
      this.sessions.delete(token);
      this._log(sess.tenantId, sess.userId, sess.role, 'USER_LOGOUT', 'session', token.slice(0, 8));
      return { ok: true };
    }
    return { ok: false };
  }

  /**
   * توليد رمز استعادة آمن (32 بايت) وتخزين بصمته SHA-256 فقط بصلاحية محدودة واستخدام واحد
   */
  requestPasswordReset(email) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const user = this.users.get(cleanEmail);
    if (!user) return { ok: true, found: false, message: 'إذا كان البريد مسجلاً فسيتم إرسال رمز الاستعادة' };
    const resetToken = generateSecureToken(32);
    const resetTokenHash = crypto.createHash('sha256').update(resetToken).digest('hex');
    user.resetTokenHash = resetTokenHash;
    user.resetExpiresAt = Date.now() + RESET_TTL_MINUTES * 60 * 1000;
    user.resetUsed = false;
    this._log(user.tenantId, user.id, user.role, 'PASSWORD_RESET_REQUESTED', 'user', user.id);
    return { ok: true, found: true, email: cleanEmail, name: user.name, resetToken, ttlMinutes: RESET_TTL_MINUTES };
  }

  resetPassword({ email, resetToken, newPassword }) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const user = this.users.get(cleanEmail);
    if (!user || !resetToken || !user.resetTokenHash || user.resetUsed || Date.now() > (user.resetExpiresAt || 0)) {
      throw new Error('رمز استعادة كلمة المرور غير صالح أو منتهي الصلاحية');
    }
    const providedHash = Buffer.from(crypto.createHash('sha256').update(String(resetToken)).digest('hex'), 'hex');
    const storedHash = Buffer.from(user.resetTokenHash, 'hex');
    if (providedHash.length !== storedHash.length || !crypto.timingSafeEqual(providedHash, storedHash)) {
      throw new Error('رمز استعادة كلمة المرور غير صالح أو منتهي الصلاحية');
    }
    // وسم الرمز كمستخدم ذرياً قبل تغيير كلمة المرور مع التراجع عند فشل التحقق من كلمة المرور الجديدة
    user.resetUsed = true;
    try {
      user.passwordHash = hashPassword(newPassword);
    } catch (err) {
      user.resetUsed = false;
      throw err;
    }
    delete user.resetTokenHash;
    delete user.resetExpiresAt;
    // إبطال جميع الجلسات القديمة للمستخدم بعد تغيير كلمة المرور
    for (const [tok, sess] of this.sessions.entries()) {
      if (sess.userId === user.id) this.sessions.delete(tok);
    }
    this._log(user.tenantId, user.id, user.role, 'PASSWORD_RESET_COMPLETED', 'user', user.id);
    return { ok: true };
  }

  updateProfile(token, updates = {}) {
    const sess = this.verifySession(token);
    if (!sess) throw new Error('UNAUTHORIZED: يجب تسجيل الدخول أولاً');
    if (updates.role !== undefined || updates.default_project_id !== undefined || updates.defaultProjectId !== undefined || updates.email !== undefined) {
      throw new Error('FORBIDDEN: لا يُسمح بتعديل الدور أو المشروع الافتراضي أو البريد الإلكتروني من مسار الملف الشخصي');
    }
    const cleanName = String(updates.name || '').trim();
    if (!cleanName) throw new Error('الاسم مطلوب');
    const user = this.users.get(sess.email);
    if (!user) throw new Error('المستخدم غير موجود');
    user.name = cleanName;
    sess.name = cleanName;
    this._log(user.tenantId, user.id, user.role, 'PROFILE_UPDATED', 'user', user.id);
    return this._publicUser(user);
  }

  rollbackUserRegistration(userId) {
    for (const [email, u] of this.users.entries()) {
      if (u.id === userId) this.users.delete(email);
    }
    for (const [tok, s] of this.sessions.entries()) {
      if (s.userId === userId) this.sessions.delete(tok);
    }
  }

  verifySession(token) {
    if (!token) return null;
    const sess = this.sessions.get(token);
    if (!sess) return null;
    if (Date.now() > sess.expiresAt) {
      this.sessions.delete(token);
      return null;
    }
    const liveUser = this.users.get(sess.email);
    if (liveUser) {
      sess.permissionsJson = liveUser.permissionsJson ? { ...liveUser.permissionsJson } : {};
    } else if (!sess.permissionsJson) {
      sess.permissionsJson = {};
    }
    return sess;
  }

  assertTenantAccess(token, targetTenantId) {
    const sess = this.verifySession(token);
    if (!sess) throw new Error('UNAUTHORIZED: يجب تسجيل الدخول أولاً');
    if (sess.tenantId !== targetTenantId && sess.role !== ROLES.ADMIN) {
      this._log(sess.tenantId, sess.userId, sess.role, 'UNAUTHORIZED_TENANT_ACCESS_BLOCKED', 'project', targetTenantId);
      throw new Error('FORBIDDEN: لا تملك صلاحية الوصول لبيانات مشروع آخر');
    }
    return sess;
  }

  assertOwnerAccess(token) {
    const sess = this.verifySession(token);
    if (!sess) throw new Error('UNAUTHORIZED: يجب تسجيل الدخول أولاً');
    if (sess.role !== ROLES.OWNER && sess.role !== ROLES.ADMIN) {
      this._log(sess.tenantId, sess.userId, sess.role, 'UNAUTHORIZED_OWNER_ACCESS_BLOCKED', 'project', sess.tenantId);
      throw new Error('FORBIDDEN: هذه العملية محصورة بمالك المشروع فقط');
    }
    return sess;
  }

  assertAdminAccess(token) {
    const sess = this.verifySession(token);
    if (!sess) throw new Error('UNAUTHORIZED: يجب تسجيل الدخول أولاً');
    if (sess.role !== ROLES.ADMIN) {
      this._log(sess.tenantId, sess.userId, sess.role, 'UNAUTHORIZED_ADMIN_ACCESS_BLOCKED', 'admin_panel', 'admin');
      throw new Error('FORBIDDEN: لوحة الإدارة محمية ومحصورة بمديري المنصة فقط');
    }
    return sess;
  }

  _publicUser(u) {
    return { id: u.id, tenantId: u.tenantId, name: u.name, email: u.email, role: u.role, projectName: u.projectName, permissionsJson: u.permissionsJson ? { ...u.permissionsJson } : {} };
  }

  _createSession(user) {
    const token = generateSecureToken(32);
    const sess = {
      token,
      userId: user.id,
      tenantId: user.tenantId,
      email: user.email,
      name: user.name,
      projectName: user.projectName,
      role: user.role,
      expiresAt: Date.now() + SESSION_TTL_MS,
    };
    this.sessions.set(token, sess);
    return sess;
  }

  _log(tenantId, actorId, actorRole, action, entityType, entityId) {
    this.auditLogs.unshift({
      id: generateUUID(),
      tenantId,
      actorId,
      actorRole,
      action,
      entityType,
      entityId,
      createdAt: new Date().toISOString(),
    });
  }
}
