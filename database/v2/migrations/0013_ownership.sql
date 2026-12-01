-- الملكية، آخر مالك، الفرع الافتراضي، وأوامر الأدوار والمنح (R3-03 §6–7). الأوامر بلا EXECUTE حتى R3-4.
SET LOCAL ROLE qayd_owner;

CREATE TABLE app.ownership_offers (
  id                 uuid PRIMARY KEY,
  company_id         uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  from_membership_id uuid NOT NULL,
  to_membership_id   uuid NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  expires_at         timestamptz NOT NULL,
  accepted_at        timestamptz,
  cancelled_at       timestamptz,
  FOREIGN KEY (company_id, from_membership_id) REFERENCES app.company_memberships (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, to_membership_id)   REFERENCES app.company_memberships (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK (from_membership_id <> to_membership_id),
  CHECK (expires_at <= created_at + interval '72 hours'),
  CHECK (accepted_at IS NULL OR cancelled_at IS NULL)
);
CREATE UNIQUE INDEX ownership_offers_one_open ON app.ownership_offers (company_id, to_membership_id) WHERE accepted_at IS NULL AND cancelled_at IS NULL;
CREATE INDEX ownership_offers_to_idx ON app.ownership_offers (company_id, to_membership_id);
CREATE INDEX ownership_offers_from_idx ON app.ownership_offers (company_id, from_membership_id);
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.ownership_offers FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity(
  'id', 'company_id', 'from_membership_id', 'to_membership_id', 'created_at', 'expires_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.ownership_offers FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
ALTER TABLE app.ownership_offers ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.ownership_offers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.ownership_offers FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

-- قفل صف الشركة: كل أمر إداري يبدأ به. NO KEY: لا يوقف إدراجات الأعمال التي تشير للشركة.
CREATE POLICY auth_update ON app.companies FOR UPDATE TO qayd_auth USING (true) WITH CHECK (true);
GRANT UPDATE (group_id) ON app.companies TO qayd_auth;

SET LOCAL ROLE qayd_auth;
CREATE FUNCTION app_private.lock_company(p_company uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  -- لقطة المعاملة الثابتة لا ترى ما ثبّته الآخر بعد انتظار القفل، فيمر خروجان.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read committed required' USING ERRCODE = '25001';
  END IF;
  PERFORM 1 FROM app.companies c WHERE c.id = p_company FOR NO KEY UPDATE;
END $$;

-- كل كتابة قد تنقص مالكاً تقفل الشركة ولو جاءت من غير أمر.
CREATE FUNCTION app_private.lock_owner_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid;
BEGIN
  IF TG_TABLE_NAME = 'users' THEN
    FOR c IN SELECT g.company_id FROM app.role_grants g JOIN app.company_memberships m ON m.company_id = g.company_id AND m.id = g.membership_id
             WHERE m.user_id = OLD.id AND g.role_id = app_private.owner_role() AND g.revoked_at IS NULL ORDER BY g.company_id LOOP
      PERFORM app_private.lock_company(c);
    END LOOP;
  ELSE
    PERFORM app_private.lock_company(OLD.company_id);
  END IF;
  RETURN NEW;
END $$;
GRANT EXECUTE ON FUNCTION app_private.lock_company(uuid), app_private.lock_owner_change() TO qayd_owner;

-- المؤجل ينفَّذ بهوية صاحب COMMIT، فالفحص DEFINER.
SET LOCAL ROLE qayd_authz;
CREATE FUNCTION app_private.check_owner() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v_missing uuid;
BEGIN
  SELECT c.id INTO v_missing FROM app.companies c
  WHERE c.id IN (
      SELECT (to_jsonb(OLD) ->> 'company_id')::uuid WHERE TG_TABLE_NAME IN ('role_grants', 'company_memberships')
      UNION SELECT (to_jsonb(NEW) ->> 'id')::uuid WHERE TG_TABLE_NAME = 'companies'
      UNION SELECT m.company_id FROM app.company_memberships m WHERE TG_TABLE_NAME = 'users' AND m.user_id = (to_jsonb(OLD) ->> 'id')::uuid
        AND app_private.is_owner_member(m.company_id, m.id))
    AND c.status <> 'archived'
    -- K15: تعطيل مستخدم لا يمنعه مالك شركة معلّقة؛ وتفعيلها لاحقاً يمر من فحص الشركة.
    AND NOT (TG_TABLE_NAME = 'users' AND c.status = 'suspended')
    AND NOT EXISTS (SELECT 1 FROM app.role_grants g
      JOIN app.company_memberships m ON m.company_id = g.company_id AND m.id = g.membership_id AND m.status = 'active'
      JOIN app.users u ON u.id = m.user_id AND u.status = 'active'
      WHERE g.company_id = c.id AND g.role_id = app_private.owner_role() AND g.revoked_at IS NULL)
  LIMIT 1;
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'company without an active owner' USING ERRCODE = '23514', CONSTRAINT = 'company_has_owner';
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION app_private.check_default_branch() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v uuid := coalesce(to_jsonb(OLD) ->> 'company_id', to_jsonb(NEW) ->> 'id')::uuid;
BEGIN
  -- واحد على الأكثر يضمنه الفهرس؛ وهنا واحد على الأقل.
  IF EXISTS (SELECT 1 FROM app.companies c WHERE c.id = v)
     AND NOT EXISTS (SELECT 1 FROM app.branches b WHERE b.company_id = v AND b.is_default AND b.status = 'active') THEN
    RAISE EXCEPTION 'company without a default branch' USING ERRCODE = '23514', CONSTRAINT = 'company_has_default_branch';
  END IF;
  RETURN NULL;
END $$;
GRANT EXECUTE ON FUNCTION app_private.check_owner(), app_private.check_default_branch() TO qayd_owner;

SET LOCAL ROLE qayd_owner;
CREATE TRIGGER t05_owner_lock BEFORE UPDATE ON app.role_grants FOR EACH ROW
  WHEN (OLD.role_id = '00000000-0000-7000-9000-000000000001') EXECUTE FUNCTION app_private.lock_owner_change();
CREATE TRIGGER t05_owner_lock BEFORE UPDATE OF status ON app.company_memberships FOR EACH ROW
  WHEN (OLD.status = 'active' AND NEW.status <> 'active') EXECUTE FUNCTION app_private.lock_owner_change();
CREATE TRIGGER t05_owner_lock BEFORE UPDATE OF status ON app.users FOR EACH ROW
  WHEN (OLD.status = 'active' AND NEW.status <> 'active') EXECUTE FUNCTION app_private.lock_owner_change();

CREATE CONSTRAINT TRIGGER t90_owner AFTER UPDATE ON app.role_grants DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (OLD.role_id = '00000000-0000-7000-9000-000000000001') EXECUTE FUNCTION app_private.check_owner();
CREATE CONSTRAINT TRIGGER t90_owner AFTER UPDATE ON app.company_memberships DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (OLD.status = 'active' AND NEW.status <> 'active') EXECUTE FUNCTION app_private.check_owner();
CREATE CONSTRAINT TRIGGER t90_owner AFTER UPDATE ON app.users DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (OLD.status = 'active' AND NEW.status <> 'active') EXECUTE FUNCTION app_private.check_owner();
CREATE CONSTRAINT TRIGGER t90_owner_new AFTER INSERT ON app.companies DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_private.check_owner();
CREATE CONSTRAINT TRIGGER t90_owner AFTER UPDATE ON app.companies DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (OLD.status <> NEW.status) EXECUTE FUNCTION app_private.check_owner();
CREATE CONSTRAINT TRIGGER t91_default_new AFTER INSERT ON app.companies DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_private.check_default_branch();
CREATE CONSTRAINT TRIGGER t91_default AFTER UPDATE ON app.branches DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (OLD.is_default) EXECUTE FUNCTION app_private.check_default_branch();
CREATE CONSTRAINT TRIGGER t91_default_gone AFTER DELETE ON app.branches DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (OLD.is_default) EXECUTE FUNCTION app_private.check_default_branch();

-- الأوامر ---------------------------------------------------------------
CREATE FUNCTION app_private.admin_lock(p_target uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v_actor uuid;
BEGIN
  IF app.company_id() IS NULL THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  PERFORM app_private.lock_company(app.company_id());
  PERFORM 1 FROM app.company_memberships m WHERE m.company_id = app.company_id() AND m.id = p_target FOR NO KEY UPDATE;
  SELECT m.id INTO v_actor FROM app.company_memberships m WHERE m.company_id = app.company_id() AND m.user_id = app.user_id() AND m.status = 'active' FOR SHARE;
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN v_actor;
END $$;

CREATE FUNCTION app_private.require_fresh() RETURNS void
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF NOT app_private.session_fresh(app.session_id()) THEN
    RAISE EXCEPTION 'reauthentication required' USING ERRCODE = 'QDRAU';
  END IF;
END $$;

-- لصاحب roles.manage: يُسمّى السبب والمفاتيح.
CREATE FUNCTION app_private.reject_violation(p text) RETURNS void
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF p IS NOT NULL THEN
    RAISE EXCEPTION 'grant refused: %', p USING ERRCODE = 'QDVIO', DETAIL = p;
  END IF;
END $$;

CREATE FUNCTION app_private.live_member(p_membership uuid) RETURNS void
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.company_memberships m WHERE m.company_id = app.company_id() AND m.id = p_membership AND m.status <> 'ended') THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
END $$;

-- محتوى الدور يُستبدل كله.
CREATE FUNCTION app_private.write_role_content(p_role uuid, p_permissions text[], p_limits jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  DELETE FROM app.role_permissions WHERE role_id = p_role AND permission_key <> ALL (p_permissions);
  INSERT INTO app.role_permissions (role_id, permission_key) SELECT DISTINCT p_role, k FROM unnest(p_permissions) k ON CONFLICT DO NOTHING;
  DELETE FROM app.role_limits WHERE role_id = p_role;
  INSERT INTO app.role_limits (role_id, limit_key, value, currency)
  SELECT p_role, x.limit_key, x.value, x.currency FROM jsonb_to_recordset(coalesce(p_limits, '[]')) AS x (limit_key text, value numeric, currency text);
  IF EXISTS (SELECT 1 FROM app.role_limits rl JOIN app.permission_limits l ON l.key = rl.limit_key
      WHERE rl.role_id = p_role AND l.permission_key <> ALL (p_permissions)) THEN
    RAISE EXCEPTION 'limit without its permission' USING ERRCODE = '23514';
  END IF;
END $$;

CREATE FUNCTION app_private.cmd_create_role(p_id uuid, p_key text, p_name text, p_permissions text[], p_limits jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.admin_lock(NULL);
  PERFORM app_private.require('roles.manage');
  INSERT INTO app.roles (id, company_id, key, name) VALUES (p_id, app.company_id(), p_key, p_name);
  PERFORM app_private.write_role_content(p_id, p_permissions, p_limits);
  PERFORM app_private.reject_violation(app_private.grant_violation(app.company_id(), app.user_id(), NULL, p_id, NULL, NULL, NULL, NULL, NULL));
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'role_created', p_id);
END $$;

-- التعديل يعيد كل الفحوص على كل منح حي. من يحمل الدور لا يعدّله (رفع نفسه).
CREATE FUNCTION app_private.cmd_update_role(p_id uuid, p_version integer, p_name text, p_status text, p_permissions text[], p_limits jsonb, p_sod_reason text) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE g app.role_grants;
BEGIN
  PERFORM app_private.admin_lock(NULL);
  PERFORM app_private.require('roles.manage');
  -- الحاملون يُقفلون قبل الدور: أمر أعمال جارٍ لأحدهم ينهي أو ينتظر.
  PERFORM 1 FROM app.company_memberships m WHERE m.company_id = app.company_id()
    AND m.id IN (SELECT x.membership_id FROM app.role_grants x WHERE x.company_id = app.company_id() AND x.role_id = p_id AND x.revoked_at IS NULL)
    ORDER BY m.id FOR NO KEY UPDATE;
  PERFORM 1 FROM app.roles r WHERE r.id = p_id AND r.company_id = app.company_id() FOR UPDATE;
  UPDATE app.roles SET name = p_name, status = p_status WHERE id = p_id AND company_id = app.company_id() AND version = p_version;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found or changed' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.write_role_content(p_id, p_permissions, p_limits);
  PERFORM app_private.reject_violation(app_private.grant_violation(app.company_id(), app.user_id(), NULL, p_id, NULL, NULL, NULL, NULL, NULL));
  FOR g IN SELECT * FROM app.role_grants x WHERE x.company_id = app.company_id() AND x.role_id = p_id AND x.revoked_at IS NULL
           AND (x.expires_at IS NULL OR x.expires_at > now()) ORDER BY x.id LOOP
    PERFORM app_private.reject_violation(app_private.grant_violation(app.company_id(), app.user_id(), g.membership_id, p_id,
      g.branch_id, g.warehouse_id, g.register_id, g.activity_id, g.expires_at));
    PERFORM app_private.sod_check_user(app.company_id(), g.membership_id, p_permissions, coalesce(p_sod_reason, g.sod_reason));
  END LOOP;
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'role_updated', p_id);
END $$;

CREATE FUNCTION app_private.activity_list(p uuid) RETURNS uuid[]
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$ SELECT CASE WHEN p IS NULL THEN NULL ELSE ARRAY[p] END $$;
GRANT EXECUTE ON FUNCTION app_private.activity_list(uuid) TO qayd_auth;

CREATE FUNCTION app_private.cmd_grant_role(p_id uuid, p_membership uuid, p_role uuid, p_branch uuid, p_warehouse uuid, p_register uuid, p_activity uuid,
  p_expires timestamptz, p_sod_reason text) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.admin_lock(p_membership);
  PERFORM app_private.require('roles.manage', p_branch, p_warehouse, p_register, app_private.activity_list(p_activity));
  PERFORM app_private.live_member(p_membership);
  PERFORM app_private.reject_violation(app_private.grant_violation(app.company_id(), app.user_id(), p_membership, p_role, p_branch, p_warehouse, p_register, p_activity, p_expires));
  PERFORM app_private.sod_check_user(app.company_id(), p_membership, app_private.role_keys(p_role), p_sod_reason);
  -- منتهٍ بالنطاق نفسه يُسحب ليحل الجديد محله
  UPDATE app.role_grants SET revoked_at = now(), revoked_by = app.user_id()
  WHERE company_id = app.company_id() AND membership_id = p_membership AND role_id = p_role AND revoked_at IS NULL AND expires_at <= now();
  INSERT INTO app.role_grants (id, company_id, membership_id, role_id, branch_id, warehouse_id, register_id, activity_id, granted_by, expires_at, sod_reason)
  VALUES (p_id, app.company_id(), p_membership, p_role, p_branch, p_warehouse, p_register, p_activity, app.user_id(), p_expires, nullif(btrim(p_sod_reason), ''));
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'role_granted', p_id);
END $$;

-- سحب ملكية (مالك يخرج أو يُخرج شريكه): مالك بإعادة مصادقة. وغيرها: لا يمس المرء منحه هو.
CREATE FUNCTION app_private.cmd_revoke_grant(p_id uuid, p_version integer) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_actor uuid;
  g app.role_grants;
BEGIN
  SELECT * INTO g FROM app.role_grants x WHERE x.company_id = app.company_id() AND x.id = p_id;
  v_actor := app_private.admin_lock(g.membership_id);
  SELECT * INTO g FROM app.role_grants x WHERE x.company_id = app.company_id() AND x.id = p_id AND x.version = p_version AND x.revoked_at IS NULL;
  IF g.id IS NULL THEN
    RAISE EXCEPTION 'not found or changed' USING ERRCODE = 'P0002';
  END IF;
  IF g.role_id = app_private.owner_role() THEN
    IF NOT app_private.is_owner_member(app.company_id(), v_actor) THEN
      RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
    END IF;
    PERFORM app_private.require('roles.manage');
    PERFORM app_private.require_fresh();
  ELSE
    PERFORM app_private.require('roles.manage', g.branch_id, g.warehouse_id, g.register_id, app_private.activity_list(g.activity_id));
    IF g.membership_id = v_actor THEN
      PERFORM app_private.reject_violation('SELF');
    END IF;
  END IF;
  UPDATE app.role_grants SET revoked_at = now(), revoked_by = app.user_id() WHERE id = p_id AND company_id = app.company_id();
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'role_revoked', p_id);
END $$;

CREATE FUNCTION app_private.cmd_set_exception(p_id uuid, p_membership uuid, p_permission text, p_effect text, p_reason text,
  p_branch uuid, p_warehouse uuid, p_register uuid, p_activity uuid, p_expires timestamptz) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.admin_lock(p_membership);
  PERFORM app_private.require('roles.manage', p_branch, p_warehouse, p_register, app_private.activity_list(p_activity));
  PERFORM app_private.live_member(p_membership);
  PERFORM app_private.reject_violation(app_private.exception_violation(app.company_id(), app.user_id(), p_membership, p_permission, p_effect = 'allow',
    p_branch, p_warehouse, p_register, p_activity, p_expires));
  IF p_effect = 'allow' THEN
    PERFORM app_private.sod_check_user(app.company_id(), p_membership, ARRAY[p_permission], p_reason);
  END IF;
  UPDATE app.permission_exceptions SET revoked_at = now(), revoked_by = app.user_id()
  WHERE company_id = app.company_id() AND membership_id = p_membership AND permission_key = p_permission AND revoked_at IS NULL AND expires_at <= now();
  INSERT INTO app.permission_exceptions (id, company_id, membership_id, permission_key, effect, reason, branch_id, warehouse_id, register_id, activity_id, granted_by, expires_at)
  VALUES (p_id, app.company_id(), p_membership, p_permission, p_effect, nullif(btrim(p_reason), ''), p_branch, p_warehouse, p_register, p_activity, app.user_id(), p_expires);
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'exception_' || p_effect, p_id);
END $$;

CREATE FUNCTION app_private.cmd_revoke_exception(p_id uuid, p_version integer) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE e app.permission_exceptions;
BEGIN
  SELECT * INTO e FROM app.permission_exceptions x WHERE x.company_id = app.company_id() AND x.id = p_id;
  PERFORM app_private.admin_lock(e.membership_id);
  SELECT * INTO e FROM app.permission_exceptions x WHERE x.company_id = app.company_id() AND x.id = p_id AND x.version = p_version AND x.revoked_at IS NULL;
  IF e.id IS NULL THEN
    RAISE EXCEPTION 'not found or changed' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.require('roles.manage', e.branch_id, e.warehouse_id, e.register_id, app_private.activity_list(e.activity_id));
  -- رفع المنع يعطي، فيُفحص كالمنح
  PERFORM app_private.reject_violation(app_private.exception_violation(app.company_id(), app.user_id(), e.membership_id, e.permission_key, e.effect = 'deny',
    e.branch_id, e.warehouse_id, e.register_id, e.activity_id, NULL));
  UPDATE app.permission_exceptions SET revoked_at = now(), revoked_by = app.user_id() WHERE id = p_id AND company_id = app.company_id();
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'exception_revoked', p_id);
END $$;

CREATE FUNCTION app_private.cmd_offer_ownership(p_id uuid, p_membership uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v_actor uuid := app_private.admin_lock(p_membership);
BEGIN
  IF NOT app_private.is_owner_member(app.company_id(), v_actor) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  PERFORM app_private.require('roles.manage');
  PERFORM app_private.require_fresh();
  IF v_actor = p_membership OR app_private.is_owner_member(app.company_id(), p_membership)
     OR NOT EXISTS (SELECT 1 FROM app.company_memberships m WHERE m.company_id = app.company_id() AND m.id = p_membership AND m.status = 'active') THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  UPDATE app.ownership_offers SET cancelled_at = now() WHERE company_id = app.company_id() AND to_membership_id = p_membership AND accepted_at IS NULL AND cancelled_at IS NULL;
  INSERT INTO app.ownership_offers (id, company_id, from_membership_id, to_membership_id, expires_at)
  VALUES (p_id, app.company_id(), v_actor, p_membership, now() + interval '72 hours');
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'ownership_offered', p_id);
END $$;

CREATE FUNCTION app_private.cmd_cancel_ownership(p_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v_actor uuid := app_private.admin_lock(NULL);
BEGIN
  IF NOT app_private.is_owner_member(app.company_id(), v_actor) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  UPDATE app.ownership_offers SET cancelled_at = now() WHERE company_id = app.company_id() AND id = p_id AND accepted_at IS NULL AND cancelled_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'ownership_cancelled', p_id);
END $$;

-- القبول لصاحبه، والعارض ما زال مالكاً فعالاً لحظة القبول.
CREATE FUNCTION app_private.cmd_accept_ownership(p_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_actor uuid := app_private.admin_lock(NULL);
  o app.ownership_offers;
BEGIN
  SELECT * INTO o FROM app.ownership_offers x WHERE x.company_id = app.company_id() AND x.id = p_id FOR UPDATE;
  IF o.id IS NULL OR o.to_membership_id <> v_actor OR o.accepted_at IS NOT NULL OR o.cancelled_at IS NOT NULL OR o.expires_at <= now()
     OR NOT app_private.is_owner_member(app.company_id(), o.from_membership_id)
     OR NOT app_private.member_live(app.company_id(), o.from_membership_id)
     OR NOT EXISTS (SELECT 1 FROM app.companies c WHERE c.id = app.company_id() AND c.status IN ('active', 'read_only')) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.require_fresh();
  UPDATE app.ownership_offers SET accepted_at = now() WHERE id = p_id;
  INSERT INTO app.role_grants (id, company_id, membership_id, role_id, granted_by)
  SELECT app_private.new_id(), app.company_id(), v_actor, app_private.owner_role(), m.user_id
  FROM app.company_memberships m WHERE m.company_id = app.company_id() AND m.id = o.from_membership_id;
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'ownership_accepted', p_id);
END $$;

CREATE FUNCTION app_private.cmd_set_sod_mode(p_mode text) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v text;
BEGIN
  PERFORM app_private.admin_lock(NULL);
  PERFORM app_private.require('company.manage');
  PERFORM app_private.require_fresh();
  IF p_mode = 'enforced' THEN
    v := app_private.sod_enforce_blockers(app.company_id());
    IF v IS NOT NULL THEN
      RAISE EXCEPTION 'separation of duties: %', v USING ERRCODE = 'QDSOD';
    END IF;
  END IF;
  UPDATE app.companies SET sod_mode = p_mode WHERE id = app.company_id();
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'sod_' || p_mode, app.company_id());
END $$;

SET LOCAL ROLE qayd_authz;
CREATE FUNCTION app_private.member_live(p_company uuid, p_membership uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM app.company_memberships m JOIN app.users u ON u.id = m.user_id AND u.status = 'active'
    WHERE m.company_id = p_company AND m.id = p_membership AND m.status = 'active')
$$;
GRANT EXECUTE ON FUNCTION app_private.member_live(uuid, uuid) TO qayd_owner;

SET LOCAL ROLE qayd_owner;
-- الدعوة بمنحها: تُفحص هنا وعند القبول. دعوة بلا منح تحتاج الصلاحية على الشركة كلها.
DROP FUNCTION app_private.cmd_invite(uuid, text, bytea);
CREATE FUNCTION app_private.cmd_invite(p_id uuid, p_contact text, p_token_hash bytea, p_grants jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_member uuid := app_private.admin_lock(NULL);
  g record;
  v_keys text[] := '{}';
BEGIN
  IF p_grants IS NULL OR jsonb_typeof(p_grants) <> 'array' OR jsonb_array_length(p_grants) > 50 THEN
    RAISE EXCEPTION 'bad grants' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_grants) = 0 THEN
    PERFORM app_private.require('members.invite');
  END IF;
  IF app_private.contact_is_member(app.company_id(), p_contact) THEN
    RAISE EXCEPTION 'already a member' USING ERRCODE = '23505';
  END IF;
  UPDATE app.invitations SET revoked_at = now() WHERE company_id = app.company_id() AND contact = p_contact AND used_at IS NULL AND revoked_at IS NULL;
  INSERT INTO app.invitations (id, company_id, contact, token_hash, invited_by_membership_id, expires_at)
  VALUES (p_id, app.company_id(), p_contact, p_token_hash, v_member, now() + interval '72 hours');
  FOR g IN SELECT * FROM jsonb_to_recordset(p_grants) AS x (role uuid, branch uuid, warehouse uuid, register uuid, activity uuid, reason text) LOOP
    PERFORM app_private.require('members.invite', g.branch, g.warehouse, g.register, app_private.activity_list(g.activity));
    PERFORM app_private.require('roles.manage', g.branch, g.warehouse, g.register, app_private.activity_list(g.activity));
    PERFORM app_private.reject_violation(app_private.grant_violation(app.company_id(), app.user_id(), NULL, g.role, g.branch, g.warehouse, g.register, g.activity, NULL));
    v_keys := v_keys || app_private.role_keys(g.role);
    PERFORM app_private.sod_check_user(app.company_id(), NULL, v_keys, g.reason);
    INSERT INTO app.invitation_grants (id, company_id, invitation_id, role_id, branch_id, warehouse_id, register_id, activity_id, sod_reason)
    VALUES (app_private.new_id(), app.company_id(), p_id, g.role, g.branch, g.warehouse, g.register, g.activity, nullif(btrim(g.reason), ''));
  END LOOP;
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'member_invited', p_id);
END $$;

CREATE OR REPLACE FUNCTION app_private.cmd_revoke_invitation(p_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE g app.invitation_grants;
BEGIN
  PERFORM app_private.admin_lock(NULL);
  PERFORM app_private.require_any('members.invite');
  FOR g IN SELECT * FROM app.invitation_grants x WHERE x.company_id = app.company_id() AND x.invitation_id = p_id LOOP
    PERFORM app_private.require('members.invite', g.branch_id, g.warehouse_id, g.register_id, app_private.activity_list(g.activity_id));
  END LOOP;
  IF NOT FOUND THEN
    PERFORM app_private.require('members.invite');
  END IF;
  UPDATE app.invitations SET revoked_at = now() WHERE company_id = app.company_id() AND id = p_id AND used_at IS NULL AND revoked_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'invitation_revoked', p_id);
END $$;

-- مالك لا يوقفه إلا مالك بإعادة مصادقة.
CREATE OR REPLACE FUNCTION app_private.cmd_set_membership_status(p_membership uuid, p_status text, p_version integer) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_actor uuid := app_private.admin_lock(p_membership);
  v_user uuid;
BEGIN
  PERFORM app_private.require('members.suspend');
  IF app_private.is_owner_member(app.company_id(), p_membership) THEN
    IF NOT app_private.is_owner_member(app.company_id(), v_actor) THEN
      RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
    END IF;
    PERFORM app_private.require_fresh();
  END IF;
  UPDATE app.company_memberships SET status = p_status, ended_at = CASE WHEN p_status = 'ended' THEN now() END
  WHERE company_id = app.company_id() AND id = p_membership AND version = p_version
  RETURNING user_id INTO v_user;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not found or changed' USING ERRCODE = 'P0002';
  END IF;
  IF p_status <> 'active' THEN
    PERFORM app_private.revoke_if_no_membership(v_user);
  END IF;
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'member_' || p_status, p_membership);
END $$;

SET LOCAL ROLE qayd_auth;
-- الشركة قبل الدعوة كما في cmd_invite. المنح تُدرج ثم تُفحص: الإدراج يقفل الدور فلا يتغير بين الفحص والتثبيت.
CREATE OR REPLACE FUNCTION app_private.redeem_invitation(p_user uuid, p_token bytea) RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v app.invitations;
  v_inviter uuid;
  v_member app.company_memberships;
  v_id uuid;
  g app.invitation_grants;
  v_any boolean := false;
BEGIN
  SELECT * INTO v FROM app.invitations WHERE octet_length(p_token) = 32 AND token_hash = sha256(p_token);
  IF v.id IS NULL THEN
    RETURN NULL;
  END IF;
  PERFORM app_private.lock_company(v.company_id);
  SELECT * INTO v FROM app.invitations WHERE id = v.id FOR UPDATE;
  IF v.used_at IS NOT NULL OR v.revoked_at IS NOT NULL OR v.expires_at <= now()
     OR NOT EXISTS (SELECT 1 FROM app.companies c WHERE c.id = v.company_id AND c.status = 'active')
     OR NOT EXISTS (SELECT 1 FROM app.user_identities i WHERE i.user_id = p_user AND i.provider = 'email' AND i.subject = v.contact AND i.verified_at IS NOT NULL)
  THEN
    RETURN NULL;
  END IF;
  SELECT m.user_id INTO v_inviter FROM app.company_memberships m
  WHERE m.company_id = v.company_id AND m.id = v.invited_by_membership_id AND m.status = 'active' FOR SHARE;
  IF v_inviter IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT * INTO v_member FROM app.company_memberships m WHERE m.company_id = v.company_id AND m.user_id = p_user FOR UPDATE;
  IF v_member.status IN ('active', 'suspended') THEN
    RETURN NULL; -- فعّال أصلاً، أو موقوف لا تتجاوزه دعوة
  END IF;
  BEGIN
    IF v_member.id IS NULL THEN
      v_id := app_private.new_id();
      INSERT INTO app.company_memberships (id, company_id, user_id) VALUES (v_id, v.company_id, p_user);
    ELSE
      v_id := v_member.id;
      UPDATE app.company_memberships SET status = 'active', ended_at = NULL WHERE id = v_id;
    END IF;
    FOR g IN SELECT * FROM app.invitation_grants x WHERE x.company_id = v.company_id AND x.invitation_id = v.id ORDER BY x.id LOOP
      v_any := true;
      INSERT INTO app.role_grants (id, company_id, membership_id, role_id, branch_id, warehouse_id, register_id, activity_id, granted_by, sod_reason)
      VALUES (app_private.new_id(), v.company_id, v_id, g.role_id, g.branch_id, g.warehouse_id, g.register_id, g.activity_id, v_inviter, g.sod_reason);
      IF app_private.decide(v.company_id, v_inviter, NULL, 'members.invite', g.branch_id, g.warehouse_id, g.register_id, app_private.activity_list(g.activity_id), false) <> 'ok'
         OR app_private.decide(v.company_id, v_inviter, NULL, 'roles.manage', g.branch_id, g.warehouse_id, g.register_id, app_private.activity_list(g.activity_id), false) <> 'ok'
         OR app_private.grant_violation(v.company_id, v_inviter, v_id, g.role_id, g.branch_id, g.warehouse_id, g.register_id, g.activity_id, NULL) IS NOT NULL THEN
        RAISE EXCEPTION 'invitation refused' USING ERRCODE = 'QDVIO';
      END IF;
      PERFORM app_private.sod_check_user(v.company_id, v_id, app_private.role_keys(g.role_id), g.sod_reason);
    END LOOP;
    IF NOT v_any AND app_private.authorize(v.company_id, v_inviter, 'members.invite') IS NOT TRUE THEN
      RAISE EXCEPTION 'invitation refused' USING ERRCODE = 'QDVIO';
    END IF;
  EXCEPTION WHEN SQLSTATE 'QDVIO' OR SQLSTATE 'QDSOD' THEN
    RETURN NULL;
  END;
  UPDATE app.invitations SET used_at = now(), used_by = p_user WHERE id = v.id;
  PERFORM app_private.record_company_event(v.company_id, p_user, 'invitation_accepted', v_id);
  RETURN v.company_id;
END $$;
