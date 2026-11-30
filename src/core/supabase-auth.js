/**
 * محوّل المصادقة الإنتاجي الفعلي عبر Supabase Auth (GoTrue REST API) + جداول الصلاحيات في PostgreSQL (v5 Hardened)
 * - دور admin لا يُمنح أبداً من user_profiles.role؛ يُمنح حصراً من جدول public.platform_admins المحمي
 * - استهلاك رمز استعادة كلمة المرور ذرياً عبر RPC `consume_password_reset_token_atomic` (منع الاستخدام المزدوج عند التزامن)
 *   مع تعويض آمن عبر `release_password_reset_token_atomic` إذا فشل تحديث كلمة المرور في GoTrue
 * - تعويض وتنظيف تلقائي عند فشل أي خطوة أثناء register() أو addProjectMember() أو bootstrapAdmin() لمنع الحسابات نصف المنشأة
 * - تعديل الملف الشخصي مقيد بالحقول المسموحة فقط (name) مع رفض تعديل role أو default_project_id أو email
 */

import crypto from 'node:crypto';
import { ROLES, generateSecureToken } from './auth.js';
import { generateUUID, isValidUUID } from './money.js';

const RESET_TTL_MINUTES = Math.max(5, parseInt(process.env.RESET_TOKEN_TTL_MINUTES || '15', 10) || 15);

export class SupabaseAuthAdapter {
  constructor({ url, anonKey, serviceRoleKey }) {
    if (!url || !serviceRoleKey) {
      throw new Error('SupabaseAuthAdapter requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY');
    }
    this.mode = 'supabase-auth';
    this.url = String(url).replace(/\/$/, '');
    this.anonKey = anonKey || serviceRoleKey;
    this.serviceRoleKey = serviceRoleKey;
  }

  _serviceHeaders(extra = {}) {
    return {
      apikey: this.serviceRoleKey,
      Authorization: `Bearer ${this.serviceRoleKey}`,
      'Content-Type': 'application/json',
      ...extra,
    };
  }

  _anonHeaders(extra = {}) {
    return {
      apikey: this.anonKey,
      'Content-Type': 'application/json',
      ...extra,
    };
  }

  async _rest(method, pathAndQuery, body = null, extraHeaders = {}) {
    const res = await fetch(`${this.url}/rest/v1/${pathAndQuery}`, {
      method,
      headers: this._serviceHeaders(extraHeaders),
      body: body != null ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`Supabase Auth DB [${method} ${pathAndQuery}] failed (${res.status}): ${txt}`);
    }
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  async _rpc(fnName, params) {
    const res = await fetch(`${this.url}/rest/v1/rpc/${fnName}`, {
      method: 'POST',
      headers: this._serviceHeaders(),
      body: JSON.stringify(params),
    });
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`Supabase Auth RPC [${fnName}] failed (${res.status}): ${txt}`);
    }
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  async _deleteAuthUserBestEffort(userId) {
    if (!userId) return;
    try {
      await fetch(`${this.url}/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
        method: 'DELETE',
        headers: this._serviceHeaders(),
      });
    } catch {}
  }

  async rollbackUserRegistration(userId, projectId = null) {
    if (projectId) {
      await this._rest('DELETE', `project_members?project_id=eq.${encodeURIComponent(projectId)}`).catch(() => {});
      await this._rest('DELETE', `projects?id=eq.${encodeURIComponent(projectId)}`).catch(() => {});
    }
    if (userId) {
      await this._rest('DELETE', `project_members?user_id=eq.${encodeURIComponent(userId)}`).catch(() => {});
      await this._rest('DELETE', `user_profiles?id=eq.${encodeURIComponent(userId)}`).catch(() => {});
      await this._rest('DELETE', `platform_admins?user_id=eq.${encodeURIComponent(userId)}`).catch(() => {});
      await this._deleteAuthUserBestEffort(userId);
    }
  }

  /**
   * استخلاص سياق وصلاحية المستخدم:
   * - دور ADMIN يُمنح حصراً عند وجود سجل في جدول public.platform_admins المحمي (لا يُعتد أبداً بـ profile.role وحده!)
   */
  async _resolveUserContext(userId, email, userMetadata = {}) {
    const uid = encodeURIComponent(userId);
    const [admins, profiles, memberships] = await Promise.all([
      this._rest('GET', `platform_admins?user_id=eq.${uid}&select=user_id,role`),
      this._rest('GET', `user_profiles?id=eq.${uid}&select=id,email,name,role,default_project_id`),
      this._rest('GET', `project_members?user_id=eq.${uid}&select=project_id,role`),
    ]);

    const profile = Array.isArray(profiles) && profiles[0] ? profiles[0] : null;
    const membership = Array.isArray(memberships) && memberships[0] ? memberships[0] : null;
    const isAdmin = Array.isArray(admins) && admins.length > 0;

    // P0: دور admin لا يُمنح إلا من platform_admins حصراً!
    let role;
    if (isAdmin) {
      role = ROLES.ADMIN;
    } else if (membership?.role === ROLES.STAFF || membership?.role === 'manager' || membership?.role === 'accountant') {
      role = ROLES.STAFF;
    } else if (membership?.role === ROLES.OWNER) {
      role = ROLES.OWNER;
    } else if (profile?.role === ROLES.STAFF) {
      role = ROLES.STAFF;
    } else {
      // حتى لو احتوى profile.role على 'admin' بشكل غير مشروع، يتم تجاهله تماماً
      role = ROLES.OWNER;
    }

    const tenantId = membership?.project_id || profile?.default_project_id || userMetadata?.tenantId || null;
    const name = profile?.name || userMetadata?.name || 'صاحب مشروع';
    const projectName = userMetadata?.projectName || 'مشروعي';

    return { id: userId, userId, tenantId, email, name, role, projectName };
  }

  /**
   * التسجيل العام مع تعويض آمن (Compensation) عند فشل أي خطوة لمنع أي حساب نصف منشأ أو عضوية يتيمة
   */
  async register({ name, email, password, projectName }) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      throw new Error('البريد الإلكتروني غير صالح');
    }
    const pwd = String(password || '');
    if (pwd.length < 6) {
      throw new Error('كلمة المرور يجب أن تكون 6 أحرف على الأقل');
    }

    const cleanName = String(name || 'صاحب مشروع').trim();
    const cleanProject = String(projectName || 'مشروعي').trim();
    const tenantId = generateUUID();
    let createdUserId = null;
    let createdProject = false;

    try {
      // 1. إنشاء المستخدم في Supabase Auth
      const createRes = await fetch(`${this.url}/auth/v1/admin/users`, {
        method: 'POST',
        headers: this._serviceHeaders(),
        body: JSON.stringify({
          email: cleanEmail,
          password: pwd,
          email_confirm: true,
          user_metadata: { name: cleanName, projectName: cleanProject, tenantId, role: ROLES.OWNER },
        }),
      });
      if (!createRes.ok) {
        const txt = await createRes.text();
        if (createRes.status === 422 || /already been registered|already exists/i.test(txt)) {
          throw new Error('هذا البريد الإلكتروني مسجل مسبقاً');
        }
        throw new Error(`فشل إنشاء الحساب في Supabase Auth (${createRes.status}): ${txt}`);
      }
      const createdUser = await createRes.json();
      createdUserId = createdUser.id;
      if (!isValidUUID(createdUserId)) {
        throw new Error('لم يُرجع Supabase Auth معرّف UUID صالحاً للمستخدم');
      }

      // 2. إنشاء المشروع
      await this._rest('POST', 'projects', {
        id: tenantId,
        owner_id: createdUserId,
        slug: `store-${tenantId.slice(0, 8)}`,
        name: cleanProject,
        category: 'sweets',
        stage: 'start',
      }, { Prefer: 'resolution=merge-duplicates' });
      createdProject = true;

      // 3. إنشاء ملف المستخدم وعضوية المشروع
      await this._rest('POST', 'user_profiles', {
        id: createdUserId,
        email: cleanEmail,
        name: cleanName,
        role: ROLES.OWNER,
        default_project_id: tenantId,
      }, { Prefer: 'resolution=merge-duplicates' });

      await this._rest('POST', 'project_members', {
        project_id: tenantId,
        user_id: createdUserId,
        role: ROLES.OWNER,
      }, { Prefer: 'resolution=merge-duplicates' });

      // 4. تسجيل الدخول للحصول على JWT
      return await this.login({ email: cleanEmail, password: pwd });
    } catch (err) {
      // تعويض وتنظيف كامل إذا فشلت أي خطوة بعد إنشاء المستخدم
      if (createdUserId) {
        await this.rollbackUserRegistration(createdUserId, createdProject ? tenantId : null);
      }
      throw err;
    }
  }

  /**
   * تهيئة حساب مدير المنصة من متغيرات البيئة على الخادم فقط مع تعويض آمن عند الفشل
   */
  async bootstrapAdmin({ email, password, name = 'مدير المنصة' }) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !password) return null;

    const existing = await this._rest('GET', `user_profiles?email=eq.${encodeURIComponent(cleanEmail)}&select=id,email,name,default_project_id`);
    let userId;
    let tenantId;
    let newlyCreatedUser = false;
    let newlyCreatedProject = false;

    try {
      if (Array.isArray(existing) && existing[0]) {
        userId = existing[0].id;
        tenantId = existing[0].default_project_id || generateUUID();
      } else {
        tenantId = generateUUID();
        const createRes = await fetch(`${this.url}/auth/v1/admin/users`, {
          method: 'POST',
          headers: this._serviceHeaders(),
          body: JSON.stringify({
            email: cleanEmail,
            password,
            email_confirm: true,
            user_metadata: { name, projectName: 'إدارة المنصة', tenantId, role: ROLES.ADMIN },
          }),
        });
        if (!createRes.ok) {
          const txt = await createRes.text();
          throw new Error(`فشل تهيئة مدير المنصة في Supabase Auth (${createRes.status}): ${txt}`);
        }
        const created = await createRes.json();
        userId = created.id;
        newlyCreatedUser = true;

        await this._rest('POST', 'projects', {
          id: tenantId,
          owner_id: userId,
          slug: `admin-${tenantId.slice(0, 8)}`,
          name: 'إدارة المنصة',
          category: 'services',
          stage: 'scale',
        }, { Prefer: 'resolution=merge-duplicates' });
        newlyCreatedProject = true;
      }

      await this._rest('POST', 'user_profiles', {
        id: userId,
        email: cleanEmail,
        name,
        role: ROLES.ADMIN,
        default_project_id: tenantId,
      }, { Prefer: 'resolution=merge-duplicates' });

      await this._rest('POST', 'platform_admins', {
        user_id: userId,
        role: 'super_admin',
      }, { Prefer: 'resolution=merge-duplicates' });

      return { id: userId, tenantId, name, email: cleanEmail, role: ROLES.ADMIN, projectName: 'إدارة المنصة' };
    } catch (err) {
      if (newlyCreatedUser && userId) {
        await this.rollbackUserRegistration(userId, newlyCreatedProject ? tenantId : null);
      }
      throw err;
    }
  }

  /**
   * إضافة موظف للمشروع (محصور بالمالك) مع تعويض آمن عند فشل إنشاء الملف أو العضوية
   */
  async addProjectMember({ ownerToken, name, email, password, role = ROLES.STAFF }) {
    const ownerSess = await this.assertOwnerAccess(ownerToken);
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      throw new Error('البريد الإلكتروني غير صالح');
    }
    const pwd = String(password || '');
    if (pwd.length < 6) throw new Error('كلمة المرور يجب أن تكون 6 أحرف على الأقل');
    // ممنوع تمرير admin أو owner من مسار إضافة الموظفين
    const safeRole = ROLES.STAFF;
    const cleanName = String(name || 'موظف').trim();
    let createdUserId = null;

    try {
      const createRes = await fetch(`${this.url}/auth/v1/admin/users`, {
        method: 'POST',
        headers: this._serviceHeaders(),
        body: JSON.stringify({
          email: cleanEmail,
          password: pwd,
          email_confirm: true,
          user_metadata: { name: cleanName, tenantId: ownerSess.tenantId, role: safeRole },
        }),
      });
      if (!createRes.ok) {
        const txt = await createRes.text();
        throw new Error(`فشل إضافة الموظف في Supabase Auth (${createRes.status}): ${txt}`);
      }
      const created = await createRes.json();
      createdUserId = created.id;

      await this._rest('POST', 'user_profiles', {
        id: createdUserId,
        email: cleanEmail,
        name: cleanName,
        role: safeRole,
        default_project_id: ownerSess.tenantId,
      }, { Prefer: 'resolution=merge-duplicates' });

      await this._rest('POST', 'project_members', {
        project_id: ownerSess.tenantId,
        user_id: createdUserId,
        role: safeRole,
      }, { Prefer: 'resolution=merge-duplicates' });

      return { id: createdUserId, tenantId: ownerSess.tenantId, name: cleanName, email: cleanEmail, role: safeRole };
    } catch (err) {
      if (createdUserId) {
        await this.rollbackUserRegistration(createdUserId, null);
      }
      throw err;
    }
  }

  async listProjectMembers(token) {
    const sess = await this.verifySession(token);
    if (!sess) throw new Error('UNAUTHORIZED: يجب تسجيل الدخول أولاً');
    const members = (await this._rest('GET', `project_members?project_id=eq.${encodeURIComponent(sess.tenantId)}&select=user_id,role,created_at`)) || [];
    if (!members.length) return [];
    const ids = members.map((m) => m.user_id).filter(Boolean);
    const profiles = ids.length
      ? ((await this._rest('GET', `user_profiles?id=in.(${ids.map(encodeURIComponent).join(',')})&select=id,name,email`)) || [])
      : [];
    const profMap = new Map(profiles.map((p) => [p.id, p]));
    return members.map((m) => {
      const p = profMap.get(m.user_id) || {};
      return {
        id: m.user_id,
        user_id: m.user_id,
        tenantId: sess.tenantId,
        name: p.name || '',
        email: p.email || '',
        role: m.role,
        projectName: sess.projectName || '',
        createdAt: m.created_at || null,
      };
    });
  }

  /**
   * تعديل الملف الشخصي للمستخدم (الاسم فقط — ممنوع تعديل role أو default_project_id أو email)
   */
  async updateProfile(token, updates = {}) {
    const sess = await this.verifySession(token);
    if (!sess) throw new Error('UNAUTHORIZED: يجب تسجيل الدخول أولاً');
    if (updates.role !== undefined || updates.default_project_id !== undefined || updates.defaultProjectId !== undefined || updates.email !== undefined) {
      throw new Error('FORBIDDEN: لا يُسمح بتعديل الدور أو المشروع الافتراضي أو البريد الإلكتروني من مسار الملف الشخصي');
    }
    const cleanName = String(updates.name || '').trim();
    if (!cleanName) throw new Error('الاسم مطلوب');
    await this._rest('PATCH', `user_profiles?id=eq.${encodeURIComponent(sess.userId)}`, {
      name: cleanName,
      updated_at: new Date().toISOString(),
    });
    return { id: sess.userId, name: cleanName, email: sess.email, role: sess.role, tenantId: sess.tenantId };
  }

  async login({ email, password }) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const res = await fetch(`${this.url}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: this._anonHeaders(),
      body: JSON.stringify({ email: cleanEmail, password: String(password || '') }),
    });
    if (!res.ok) {
      throw new Error('البريد الإلكتروني أو كلمة المرور غير صحيحة');
    }
    const data = await res.json();
    const userId = data?.user?.id;
    const token = data?.access_token;
    if (!userId || !token) {
      throw new Error('استجابة المصادقة من Supabase غير مكتملة');
    }

    const ctx = await this._resolveUserContext(userId, cleanEmail, data.user.user_metadata || {});
    return {
      user: {
        id: ctx.id,
        tenantId: ctx.tenantId,
        name: ctx.name,
        email: ctx.email,
        role: ctx.role,
        projectName: ctx.projectName,
      },
      token,
      refreshToken: data.refresh_token || null,
      expiresAt: data.expires_at ? data.expires_at * 1000 : Date.now() + 3600 * 1000,
    };
  }

  async verifySession(token) {
    if (!token || typeof token !== 'string') return null;
    const res = await fetch(`${this.url}/auth/v1/user`, {
      method: 'GET',
      headers: {
        apikey: this.anonKey,
        Authorization: `Bearer ${token}`,
      },
    });
    if (!res.ok) return null;
    const user = await res.json();
    if (!user?.id) return null;
    return this._resolveUserContext(user.id, user.email, user.user_metadata || {});
  }

  async logout(token) {
    if (!token) return { ok: false };
    const res = await fetch(`${this.url}/auth/v1/logout`, {
      method: 'POST',
      headers: {
        apikey: this.anonKey,
        Authorization: `Bearer ${token}`,
      },
    });
    return { ok: res.ok };
  }

  async requestPasswordReset(email) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const profiles = await this._rest('GET', `user_profiles?email=eq.${encodeURIComponent(cleanEmail)}&select=id,email,name`);
    const user = Array.isArray(profiles) && profiles[0] ? profiles[0] : null;
    if (!user) {
      return { found: false };
    }
    const resetToken = generateSecureToken(32);
    const tokenHash = crypto.createHash('sha256').update(resetToken).digest('hex');
    const expiresAt = new Date(Date.now() + RESET_TTL_MINUTES * 60 * 1000).toISOString();

    await this._rest('POST', 'password_reset_tokens', {
      user_id: user.id,
      email: cleanEmail,
      token_hash: tokenHash,
      expires_at: expiresAt,
    });

    return { found: true, email: cleanEmail, name: user.name, resetToken, ttlMinutes: RESET_TTL_MINUTES };
  }

  /**
   * استهلاك ذري لرمز الاستعادة عبر RPC `consume_password_reset_token_atomic` (UPDATE ... WHERE used_at IS NULL RETURNING)
   * يمنع استخدام الرمز مرتين حتى تحت طلبين متزامنين، ويعيد تحرير الرمز إذا فشل تحديث GoTrue.
   */
  async resetPassword({ email, resetToken, newPassword }) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const pwd = String(newPassword || '');
    if (pwd.length < 6) {
      throw new Error('كلمة المرور يجب أن تكون 6 أحرف على الأقل');
    }
    if (!cleanEmail || !resetToken) {
      throw new Error('رمز استعادة كلمة المرور غير صالح أو منتهي الصلاحية');
    }

    const tokenHash = crypto.createHash('sha256').update(String(resetToken)).digest('hex');
    const claimed = await this._rpc('consume_password_reset_token_atomic', {
      p_email: cleanEmail,
      p_token_hash: tokenHash,
    });

    const rec = Array.isArray(claimed) && claimed[0] ? claimed[0] : null;
    if (!rec || !rec.id || !rec.user_id) {
      throw new Error('رمز استعادة كلمة المرور غير صالح أو منتهي الصلاحية');
    }

    // تحديث كلمة المرور في Supabase Auth؛ عند الفشل نُعيد تحرير الرمز بأمان
    const updRes = await fetch(`${this.url}/auth/v1/admin/users/${encodeURIComponent(rec.user_id)}`, {
      method: 'PUT',
      headers: this._serviceHeaders(),
      body: JSON.stringify({ password: pwd }),
    });
    if (!updRes.ok) {
      await this._rpc('release_password_reset_token_atomic', { p_token_id: rec.id }).catch(() => {});
      const txt = await updRes.text();
      throw new Error(`فشل تحديث كلمة المرور في Supabase Auth (${updRes.status}): ${txt}`);
    }

    return { ok: true };
  }

  async assertTenantAccess(token, targetTenantId) {
    const sess = await this.verifySession(token);
    if (!sess) throw new Error('UNAUTHORIZED: يجب تسجيل الدخول أولاً');
    if (sess.tenantId !== targetTenantId && sess.role !== ROLES.ADMIN) {
      throw new Error('FORBIDDEN: لا تملك صلاحية الوصول لبيانات مشروع آخر');
    }
    return sess;
  }

  async assertOwnerAccess(token) {
    const sess = await this.verifySession(token);
    if (!sess) throw new Error('UNAUTHORIZED: يجب تسجيل الدخول أولاً');
    if (sess.role !== ROLES.OWNER && sess.role !== ROLES.ADMIN) {
      throw new Error('FORBIDDEN: هذه العملية محصورة بمالك المشروع فقط');
    }
    return sess;
  }

  async assertAdminAccess(token) {
    const sess = await this.verifySession(token);
    if (!sess) throw new Error('UNAUTHORIZED: يجب تسجيل الدخول أولاً');
    if (sess.role !== ROLES.ADMIN) {
      throw new Error('FORBIDDEN: لوحة الإدارة محمية ومحصورة بمديري المنصة فقط');
    }
    return sess;
  }
}
