-- طبقة القراءة (R3-03 §8): qayd_app بلا SELECT؛ كل شاشة دالة تفحص القرار وتُدخل النطاق في استعلامها.
SET LOCAL ROLE qayd_owner;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['companies','activities','branches','branch_activities','warehouses','branch_warehouses','pos_registers'] LOOP
    EXECUTE format('REVOKE SELECT ON app.%I FROM qayd_app', t);
  END LOOP;
END $$;

-- الموقوفة صارت سياقاً (تصدير المالك)؛ كل دالة أخرى ترفضها.
SET LOCAL ROLE qayd_context;
CREATE OR REPLACE FUNCTION app.begin_context(p_token bytea, p_company uuid,
  OUT user_id uuid, OUT session_id uuid, OUT company_status text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_user uuid;
  v_session uuid;
  v_status text;
  v_member boolean;
  v_current text[] := app_private.read_context();
BEGIN
  IF octet_length(p_token) = 32 THEN
    SELECT s.user_id, s.session_id INTO v_user, v_session FROM app_private.resolve_session(p_token) s;
  END IF;
  v_member := app_private.membership_active(p_company, v_user);
  SELECT c.status INTO v_status FROM app.companies c WHERE c.id = p_company;

  IF v_user IS NULL OR v_session IS NULL
     OR v_member IS NOT TRUE
     OR v_status IS NULL OR v_status NOT IN ('active', 'read_only', 'suspended')
     OR (v_current IS NOT NULL AND v_current[1:2] IS DISTINCT FROM ARRAY[p_company::text, v_user::text])
     OR NOT EXISTS (SELECT 1 FROM app_secret.context_keys WHERE active)
  THEN
    RAISE EXCEPTION 'context denied' USING ERRCODE = '28000';
  END IF;

  PERFORM app_private.sign_context(p_company, v_user, v_session);
  user_id := v_user;
  session_id := v_session;
  company_status := v_status;
END $$;

SET LOCAL ROLE qayd_authz;
-- ما تكفيه العضوية: شركة مفتوحة وعضوية فعالة.
CREATE FUNCTION app_private.require_member() RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c record;
  v uuid;
BEGIN
  SELECT * INTO c FROM app_private.current_ctx();
  SELECT m.id INTO v FROM app.company_memberships m JOIN app.companies x ON x.id = m.company_id AND x.status IN ('active', 'read_only')
  WHERE m.company_id = c.company AND m.user_id = c.usr AND m.status = 'active';
  IF v IS NULL THEN
    RAISE EXCEPTION 'context denied' USING ERRCODE = '28000'; -- كالشركة المجهولة (K16)
  END IF;
  RETURN v;
END $$;

CREATE FUNCTION app_private.catalog_keys() RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$ SELECT key FROM app.permissions ORDER BY key $$;
GRANT EXECUTE ON FUNCTION app_private.require_member(), app_private.catalog_keys() TO qayd_owner;

-- مفاتيح لكل نطاق، لإخفاء الأزرار. other = عملية أنشطتها معلنة وليست من أنشطة القواعد.
CREATE FUNCTION app_private.my_scopes(p_company uuid, p_user uuid, p_session uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_member uuid;
  k text;
  s record;
  a uuid;
  v_acts uuid[];
  one jsonb;
  byact jsonb;
  out jsonb := '{}';
BEGIN
  SELECT m.id INTO v_member FROM app.company_memberships m WHERE m.company_id = p_company AND m.user_id = p_user AND m.status = 'active';
  FOR k IN SELECT rp.permission_key FROM app.role_grants g JOIN app.roles r ON r.id = g.role_id AND r.status = 'active' JOIN app.role_permissions rp ON rp.role_id = g.role_id
           WHERE g.company_id = p_company AND g.membership_id = v_member AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now())
           UNION SELECT e.permission_key FROM app.permission_exceptions e
           WHERE e.company_id = p_company AND e.membership_id = v_member AND e.revoked_at IS NULL AND e.effect = 'allow' AND e.expires_at > now() LOOP
    SELECT * INTO s FROM app_private.scope_of(p_company, p_user, p_session, k, NULL);
    one := CASE WHEN s.reason IS NOT NULL THEN NULL WHEN s.is_all THEN '{"all": true}'::jsonb
      ELSE jsonb_build_object('company', s.company, 'branches', s.branches, 'warehouses', s.warehouses, 'registers', s.registers) END;
    -- النشاط لا يظهر إلا لمن له قاعدة به
    byact := '{}';
    IF EXISTS (SELECT 1 FROM app.role_grants g JOIN app.role_permissions rp ON rp.role_id = g.role_id AND rp.permission_key = k
          WHERE g.company_id = p_company AND g.membership_id = v_member AND g.revoked_at IS NULL AND g.activity_id IS NOT NULL)
       OR EXISTS (SELECT 1 FROM app.permission_exceptions e WHERE e.company_id = p_company AND e.membership_id = v_member
          AND e.revoked_at IS NULL AND e.permission_key = k AND e.activity_id IS NOT NULL) THEN
      FOR a IN SELECT x.id FROM app.activities x WHERE x.company_id = p_company ORDER BY x.id LIMIT 100 LOOP
        SELECT * INTO s FROM app_private.scope_of(p_company, p_user, p_session, k, ARRAY[a]);
        IF s.reason IS NULL THEN
          byact := byact || jsonb_build_object(a, CASE WHEN s.is_all THEN '{"all": true}'::jsonb
            ELSE jsonb_build_object('company', s.company, 'branches', s.branches, 'warehouses', s.warehouses, 'registers', s.registers) END);
        END IF;
      END LOOP;
      one := coalesce(one, '{"company": false, "branches": [], "warehouses": [], "registers": []}') || jsonb_build_object('activities', byact);
    END IF;
    IF one IS NOT NULL THEN
      out := out || jsonb_build_object(k, one);
    END IF;
  END LOOP;
  RETURN out;
END $$;
GRANT EXECUTE ON FUNCTION app_private.my_scopes(uuid, uuid, uuid) TO qayd_owner;

SET LOCAL ROLE qayd_owner;
CREATE FUNCTION app.permission_keys() RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$ SELECT app_private.catalog_keys() $$;

CREATE FUNCTION app.read_company() RETURNS TABLE (id uuid, name text, status text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.require_member();
  RETURN QUERY SELECT c.id, c.name, c.status FROM app.companies c WHERE c.id = (SELECT app.company_id());
END $$;

CREATE FUNCTION app.read_my_permissions() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.require_member();
  RETURN app_private.my_scopes(app.company_id(), app.user_id(), app.session_id());
END $$;

-- keyset 100 (وصف زائد يقول إن بعدها صفحة). مسار «الكل» ومسار القائمة منفصلان: شرط OR واحد يفقد الفهرس (§8).
CREATE FUNCTION app.list_branches(p_after uuid) RETURNS TABLE (id uuid, code text, name text, status text, is_default boolean, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_company uuid := app.company_id();
  v_scope uuid[];
BEGIN
  PERFORM app_private.require_any('branches.view');
  IF app_private.scope_is_all('branches.view') THEN
    RETURN QUERY SELECT b.id, b.code, b.name, b.status, b.is_default, b.version FROM app.branches b
    WHERE b.company_id = v_company AND (p_after IS NULL OR b.id > p_after) ORDER BY b.id LIMIT 101;
  ELSE
    v_scope := app_private.scope_branches('branches.view');
    RETURN QUERY SELECT b.id, b.code, b.name, b.status, b.is_default, b.version FROM app.branches b
    WHERE b.company_id = v_company AND b.id = ANY (v_scope) AND (p_after IS NULL OR b.id > p_after) ORDER BY b.id LIMIT 101;
  END IF;
END $$;

CREATE FUNCTION app.list_warehouses(p_after uuid) RETURNS TABLE (id uuid, code text, name text, kind text, home_branch_id uuid, status text, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_company uuid := app.company_id();
  v_scope uuid[];
BEGIN
  PERFORM app_private.require_any('inventory.view');
  IF app_private.scope_is_all('inventory.view') THEN
    RETURN QUERY SELECT w.id, w.code, w.name, w.kind, w.home_branch_id, w.status, w.version FROM app.warehouses w
    WHERE w.company_id = v_company AND (p_after IS NULL OR w.id > p_after) ORDER BY w.id LIMIT 101;
  ELSE
    v_scope := app_private.scope_warehouses('inventory.view');
    RETURN QUERY SELECT w.id, w.code, w.name, w.kind, w.home_branch_id, w.status, w.version FROM app.warehouses w
    WHERE w.company_id = v_company AND w.id = ANY (v_scope) AND (p_after IS NULL OR w.id > p_after) ORDER BY w.id LIMIT 101;
  END IF;
END $$;

CREATE FUNCTION app.list_registers(p_after uuid) RETURNS TABLE (id uuid, code text, name text, branch_id uuid, status text, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_company uuid := app.company_id();
  v_scope uuid[];
BEGIN
  PERFORM app_private.require_any('pos.view');
  IF app_private.scope_is_all('pos.view') THEN
    RETURN QUERY SELECT r.id, r.code, r.name, r.branch_id, r.status, r.version FROM app.pos_registers r
    WHERE r.company_id = v_company AND (p_after IS NULL OR r.id > p_after) ORDER BY r.id LIMIT 101;
  ELSE
    v_scope := app_private.scope_registers('pos.view');
    RETURN QUERY SELECT r.id, r.code, r.name, r.branch_id, r.status, r.version FROM app.pos_registers r
    WHERE r.company_id = v_company AND r.id = ANY (v_scope) AND (p_after IS NULL OR r.id > p_after) ORDER BY r.id LIMIT 101;
  END IF;
END $$;

-- الأنشطة بيانات شركة قصيرة غير حساسة: أي نطاق من catalog.view يفتحها (K10).
CREATE FUNCTION app.list_activities(p_after uuid) RETURNS TABLE (id uuid, code text, name text, sector_key text, status text, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v_company uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('catalog.view');
  RETURN QUERY SELECT a.id, a.code, a.name, a.sector_key, a.status, a.version FROM app.activities a
  WHERE a.company_id = v_company AND (p_after IS NULL OR a.id > p_after) ORDER BY a.id LIMIT 101;
END $$;

-- من يرى الأعضاء: صاحب members.suspend أو members.invite على الشركة يراهم كلهم؛ وبنطاق أضيق يرى من له منح حي داخل نطاقه ومنحه تلك فقط.
CREATE FUNCTION app_private.member_scope(OUT all_members boolean, OUT branches uuid[], OUT warehouses uuid[], OUT registers uuid[])
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE s record;
BEGIN
  all_members := app_private.can('members.suspend') OR app_private.can('members.invite');
  branches := '{}';
  warehouses := '{}';
  registers := '{}';
  IF all_members THEN
    RETURN;
  END IF;
  PERFORM app_private.require_any('members.invite');
  branches := app_private.scope_branches('members.invite');
  warehouses := app_private.scope_warehouses('members.invite');
  registers := app_private.scope_registers('members.invite');
END $$;

SET LOCAL ROLE qayd_auth;
-- الاسم وحده، ولأعضاء الشركة وحدهم (المالك لا يقرأ المستخدمين).
CREATE FUNCTION app_private.member_names(p_company uuid, p_members uuid[]) RETURNS TABLE (membership_id uuid, display_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT m.id, u.display_name FROM app.company_memberships m JOIN app.users u ON u.id = m.user_id WHERE m.company_id = p_company AND m.id = ANY (p_members)
$$;
GRANT EXECUTE ON FUNCTION app_private.member_names(uuid, uuid[]) TO qayd_owner;

SET LOCAL ROLE qayd_owner;
CREATE FUNCTION app.list_members(p_after uuid) RETURNS TABLE (id uuid, display_name text, status text, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_company uuid := app.company_id();
  s record;
  v_page uuid[];
BEGIN
  SELECT * INTO s FROM app_private.member_scope();
  IF s.all_members THEN
    v_page := ARRAY(SELECT m.id FROM app.company_memberships m WHERE m.company_id = v_company AND (p_after IS NULL OR m.id > p_after) ORDER BY m.id LIMIT 101);
  ELSE
    v_page := ARRAY(SELECT DISTINCT g.membership_id FROM app.role_grants g
      WHERE g.company_id = v_company AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now()) AND (p_after IS NULL OR g.membership_id > p_after)
        AND (g.branch_id = ANY (s.branches) OR g.warehouse_id = ANY (s.warehouses) OR g.register_id = ANY (s.registers))
      ORDER BY g.membership_id LIMIT 101);
  END IF;
  RETURN QUERY SELECT m.id, n.display_name, m.status, m.version
  FROM app.company_memberships m JOIN app_private.member_names(v_company, v_page) n ON n.membership_id = m.id
  WHERE m.company_id = v_company AND m.id = ANY (v_page) ORDER BY m.id;
END $$;

CREATE FUNCTION app.list_member_grants(p_membership uuid, p_after uuid)
RETURNS TABLE (id uuid, role_id uuid, role_name text, branch_id uuid, warehouse_id uuid, register_id uuid, activity_id uuid, expires_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_company uuid := app.company_id();
  s record;
BEGIN
  SELECT * INTO s FROM app_private.member_scope();
  IF NOT EXISTS (SELECT 1 FROM app.company_memberships m WHERE m.company_id = v_company AND m.id = p_membership)
     OR NOT (s.all_members OR EXISTS (SELECT 1 FROM app.role_grants g WHERE g.company_id = v_company AND g.membership_id = p_membership
       AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now())
       AND (g.branch_id = ANY (s.branches) OR g.warehouse_id = ANY (s.warehouses) OR g.register_id = ANY (s.registers)))) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  RETURN QUERY SELECT g.id, g.role_id, r.name, g.branch_id, g.warehouse_id, g.register_id, g.activity_id, g.expires_at, g.version
  FROM app.role_grants g JOIN app.roles r ON r.id = g.role_id
  WHERE g.company_id = v_company AND g.membership_id = p_membership AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now())
    AND (s.all_members OR g.branch_id = ANY (s.branches) OR g.warehouse_id = ANY (s.warehouses) OR g.register_id = ANY (s.registers))
    AND (p_after IS NULL OR g.id > p_after)
  ORDER BY g.id LIMIT 51;
END $$;

-- القوالب وأدوار الشركة ومحتواها: يحتاجها من يمنح ولو في فرعه.
CREATE FUNCTION app.list_roles(p_after uuid) RETURNS TABLE (id uuid, key text, name text, system boolean, status text, permissions text[], limits jsonb, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v_company uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('roles.manage');
  RETURN QUERY SELECT r.id, r.key, r.name, r.company_id IS NULL, r.status,
    ARRAY(SELECT rp.permission_key FROM app.role_permissions rp WHERE rp.role_id = r.id ORDER BY 1),
    coalesce((SELECT jsonb_object_agg(rl.limit_key, jsonb_build_object('value', rl.value, 'currency', rl.currency)) FROM app.role_limits rl WHERE rl.role_id = r.id), '{}'),
    r.version
  FROM app.roles r WHERE (r.company_id = v_company OR r.company_id IS NULL) AND (p_after IS NULL OR r.id > p_after) ORDER BY r.id LIMIT 101;
END $$;

CREATE FUNCTION app.list_role_holders(p_role uuid, p_after uuid)
RETURNS TABLE (id uuid, membership_id uuid, display_name text, branch_id uuid, warehouse_id uuid, register_id uuid, activity_id uuid, expires_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_company uuid := app.company_id();
  v_all boolean;
  vb uuid[] := '{}';
  vw uuid[] := '{}';
  vr uuid[] := '{}';
BEGIN
  PERFORM app_private.require_any('roles.manage');
  IF NOT EXISTS (SELECT 1 FROM app.roles r WHERE r.id = p_role AND (r.company_id = v_company OR r.company_id IS NULL)) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  v_all := app_private.can('roles.manage');
  IF NOT v_all THEN
    vb := app_private.scope_branches('roles.manage');
    vw := app_private.scope_warehouses('roles.manage');
    vr := app_private.scope_registers('roles.manage');
  END IF;
  RETURN QUERY WITH page AS MATERIALIZED (
    SELECT g.* FROM app.role_grants g
    WHERE g.company_id = v_company AND g.role_id = p_role AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now())
      AND (v_all OR g.branch_id = ANY (vb) OR g.warehouse_id = ANY (vw) OR g.register_id = ANY (vr))
      AND (p_after IS NULL OR g.id > p_after) ORDER BY g.id LIMIT 101)
  SELECT g.id, g.membership_id, n.display_name, g.branch_id, g.warehouse_id, g.register_id, g.activity_id, g.expires_at, g.version
  FROM page g JOIN app_private.member_names(v_company, ARRAY(SELECT p.membership_id FROM page p)) n ON n.membership_id = g.membership_id ORDER BY g.id;
END $$;

GRANT EXECUTE ON FUNCTION app.permission_keys(), app.read_company(), app.read_my_permissions(), app.list_branches(uuid), app.list_warehouses(uuid),
  app.list_registers(uuid), app.list_activities(uuid), app.list_members(uuid), app.list_member_grants(uuid, uuid), app.list_roles(uuid), app.list_role_holders(uuid, uuid) TO qayd_app;
