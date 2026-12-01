-- إنشاء الشركة، المجموعات، نقل شركة، مدير المنصة (R3-03 §5–7). الأوامر بلا EXECUTE حتى R3-4.
SET LOCAL ROLE qayd_owner;
ALTER TABLE app.companies ADD UNIQUE (group_id, id);
ALTER TABLE app.companies ADD COLUMN created_by uuid REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT; -- حد الشركات (K8)
CREATE INDEX companies_created_by_idx ON app.companies (created_by) WHERE created_by IS NOT NULL;

CREATE TABLE app.platform_settings (
  singleton              boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  max_companies_per_user integer NOT NULL CHECK (max_companies_per_user BETWEEN 0 AND 10000)
);
INSERT INTO app.platform_settings (max_companies_per_user) VALUES (5);

CREATE TABLE app.platform_admins (
  user_id    uuid PRIMARY KEY REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  granted_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app.group_memberships (
  id         uuid PRIMARY KEY,
  group_id   uuid NOT NULL REFERENCES app.company_groups (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  user_id    uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'ended')),
  version    integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (group_id, user_id),
  UNIQUE (group_id, id)
);
CREATE INDEX group_memberships_user_idx ON app.group_memberships (user_id);

CREATE TABLE app.group_member_permissions (
  group_membership_id uuid NOT NULL REFERENCES app.group_memberships (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  permission_key      text NOT NULL REFERENCES app.permissions (key) ON DELETE RESTRICT ON UPDATE RESTRICT
    CHECK (permission_key IN ('group.companies.create', 'group.members.manage')),
  PRIMARY KEY (group_membership_id, permission_key)
);
CREATE INDEX group_member_permissions_key_idx ON app.group_member_permissions (permission_key);

-- live_group_id فارغ بعد السحب: التاريخ يبقى، والمفتاح الأجنبي يخص الحي فقط، فلا تُنقل شركة ولها منح حي.
CREATE TABLE app.group_grants (
  id                  uuid PRIMARY KEY,
  group_id            uuid NOT NULL,
  group_membership_id uuid NOT NULL,
  company_id          uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  permission_key      text NOT NULL REFERENCES app.permissions (key) ON DELETE RESTRICT ON UPDATE RESTRICT CHECK (permission_key = 'group.reports.view'),
  granted_by          uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  created_at          timestamptz NOT NULL DEFAULT now(),
  revoked_at          timestamptz,
  live_group_id       uuid GENERATED ALWAYS AS (CASE WHEN revoked_at IS NULL THEN group_id END) STORED,
  FOREIGN KEY (group_id, group_membership_id) REFERENCES app.group_memberships (group_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (live_group_id, company_id) REFERENCES app.companies (group_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX group_grants_live ON app.group_grants (group_membership_id, company_id, permission_key) WHERE revoked_at IS NULL;
CREATE INDEX group_grants_member_idx ON app.group_grants (group_id, group_membership_id);
CREATE INDEX group_grants_company_idx ON app.group_grants (company_id);
CREATE INDEX group_grants_live_fk_idx ON app.group_grants (live_group_id, company_id) WHERE live_group_id IS NOT NULL;
CREATE INDEX group_grants_key_idx ON app.group_grants (permission_key);
CREATE INDEX group_grants_by_idx ON app.group_grants (granted_by);

CREATE TABLE app.company_transfers (
  id            uuid PRIMARY KEY,
  company_id    uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  from_group_id uuid NOT NULL REFERENCES app.company_groups (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  to_group_id   uuid NOT NULL REFERENCES app.company_groups (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'cancelled')),
  requested_by  uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  requested_at  timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  accepted_by   uuid REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  closed_at     timestamptz,
  CHECK (from_group_id <> to_group_id),
  CHECK ((status = 'pending') = (closed_at IS NULL)),
  CHECK ((status = 'accepted') = (accepted_by IS NOT NULL))
);
CREATE UNIQUE INDEX company_transfers_one_open ON app.company_transfers (company_id) WHERE status = 'pending';
CREATE INDEX company_transfers_company_idx ON app.company_transfers (company_id);
CREATE INDEX company_transfers_from_idx ON app.company_transfers (from_group_id);
CREATE INDEX company_transfers_to_idx ON app.company_transfers (to_group_id);
CREATE INDEX company_transfers_requested_idx ON app.company_transfers (requested_by);
CREATE INDEX company_transfers_accepted_idx ON app.company_transfers (accepted_by) WHERE accepted_by IS NOT NULL;

CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.group_memberships FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.group_memberships FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('id', 'group_id', 'user_id', 'created_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.group_memberships FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.group_grants FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity(
  'id', 'group_id', 'group_membership_id', 'company_id', 'permission_key', 'granted_by', 'created_at');
CREATE TRIGGER t25_final BEFORE UPDATE ON app.group_grants FOR EACH ROW EXECUTE FUNCTION app_private.guard_revoked();
CREATE TRIGGER t40_keep BEFORE DELETE ON app.group_grants FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.company_transfers FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity(
  'id', 'company_id', 'from_group_id', 'to_group_id', 'requested_by', 'requested_at', 'expires_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.company_transfers FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['platform_settings','platform_admins','group_memberships','group_member_permissions','group_grants','company_transfers'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY auth_access ON app.%I FOR ALL TO qayd_auth USING (true) WITH CHECK (true)', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['group_grants','company_transfers'] LOOP
    EXECUTE format('CREATE POLICY tenant ON app.%I FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()))', t);
  END LOOP;
END $$;
CREATE POLICY auth_access ON app.company_groups FOR ALL TO qayd_auth USING (true) WITH CHECK (true);
GRANT SELECT, INSERT ON app.company_groups TO qayd_auth;
GRANT UPDATE (status) ON app.company_groups TO qayd_auth; -- لقفل الصف
GRANT SELECT ON app.platform_settings, app.platform_admins, app.group_grants, app.company_transfers TO qayd_auth;
GRANT SELECT, INSERT, UPDATE (status) ON app.group_memberships TO qayd_auth;
GRANT SELECT, INSERT, DELETE ON app.group_member_permissions TO qayd_auth;
GRANT UPDATE (revoked_at) ON app.group_grants TO qayd_auth;
GRANT UPDATE (status, accepted_by, closed_at) ON app.company_transfers TO qayd_auth;
GRANT SELECT (group_id, created_by) ON app.companies TO qayd_auth;
-- post_restore: عرض أُلغي بعد النسخة يعود مفتوحاً.
CREATE POLICY auth_access ON app.ownership_offers FOR ALL TO qayd_auth USING (true) WITH CHECK (true);
GRANT SELECT (accepted_at, cancelled_at), UPDATE (cancelled_at) ON app.ownership_offers TO qayd_auth;

-- التوقيع الداخلي (G7): qayd_auth وحده، ومنه cmd_create_company وحده.
SET LOCAL ROLE qayd_context;
ALTER FUNCTION app_private.sign_context(uuid, uuid, uuid) SECURITY DEFINER;
GRANT EXECUTE ON FUNCTION app_private.sign_context(uuid, uuid, uuid) TO qayd_auth;
GRANT EXECUTE ON FUNCTION app.company_id(), app.user_id() TO qayd_auth;

SET LOCAL ROLE qayd_owner;
-- صفوف الشركة داخل سياقها هي، فيسري RLS على كل إدراج.
CREATE FUNCTION app_private.create_company_rows(p_group uuid, p_name text, p_currency text, p_timezone text, p_activity jsonb, p_branch jsonb, p_warehouse jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_company uuid := app.company_id();
  v_user uuid := app.user_id();
  v_activity uuid := app_private.new_id();
  v_branch uuid := app_private.new_id();
  v_warehouse uuid := app_private.new_id();
  v_member uuid := app_private.new_id();
BEGIN
  INSERT INTO app.companies (id, group_id, name, base_currency, timezone, created_by) VALUES (v_company, p_group, p_name, p_currency, p_timezone, v_user);
  INSERT INTO app.activities (id, company_id, code, name, sector_key) VALUES (v_activity, v_company, p_activity ->> 'code', p_activity ->> 'name', p_activity ->> 'sector');
  INSERT INTO app.branches (id, company_id, code, name, is_default) VALUES (v_branch, v_company, p_branch ->> 'code', p_branch ->> 'name', true);
  INSERT INTO app.branch_activities (company_id, branch_id, activity_id) VALUES (v_company, v_branch, v_activity);
  INSERT INTO app.warehouses (id, company_id, home_branch_id, code, name, kind) VALUES (v_warehouse, v_company, v_branch, p_warehouse ->> 'code', p_warehouse ->> 'name', 'sales');
  INSERT INTO app.branch_warehouses (company_id, branch_id, warehouse_id) VALUES (v_company, v_branch, v_warehouse);
  INSERT INTO app.company_memberships (id, company_id, user_id) VALUES (v_member, v_company, v_user);
  INSERT INTO app.role_grants (id, company_id, membership_id, role_id, granted_by) VALUES (app_private.new_id(), v_company, v_member, app_private.owner_role(), v_user);
END $$;
GRANT EXECUTE ON FUNCTION app_private.create_company_rows(uuid, text, text, text, jsonb, jsonb, jsonb) TO qayd_auth;

SET LOCAL ROLE qayd_auth;
CREATE FUNCTION app_private.group_allows(p_group uuid, p_user uuid, p_permission text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM app.group_memberships m
    JOIN app.company_groups g ON g.id = m.group_id AND g.status = 'active'
    JOIN app.users u ON u.id = m.user_id AND u.status = 'active'
    JOIN app.group_member_permissions p ON p.group_membership_id = m.id AND p.permission_key = p_permission
    WHERE m.group_id = p_group AND m.user_id = p_user AND m.status = 'active')
$$;

-- قرار تقارير المجموعة: عضوية مجموعة حية + منح حي لهذه الشركة بعينها، والشركة ما زالت في المجموعة.
CREATE FUNCTION app_private.group_can(p_user uuid, p_company uuid, p_permission text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM app.group_grants x
    JOIN app.group_memberships m ON m.id = x.group_membership_id AND m.status = 'active' AND m.user_id = p_user
    JOIN app.users u ON u.id = m.user_id AND u.status = 'active'
    JOIN app.company_groups g ON g.id = x.group_id AND g.status = 'active'
    JOIN app.companies c ON c.id = x.company_id AND c.group_id = x.group_id AND c.status IN ('active', 'read_only')
    WHERE x.company_id = p_company AND x.permission_key = p_permission AND x.revoked_at IS NULL)
$$;

-- مدير المنصة: MFA بلا مهلة. لا يفتح أي بيانات شركة؛ لا دالة تستعمله لذلك.
CREATE FUNCTION app_private.is_platform_admin(p_token bytea) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM app_private.live_session(p_token, false) l
    JOIN app.sessions s ON s.id = l.session_id AND s.mfa_at IS NOT NULL
    JOIN app.platform_admins a ON a.user_id = l.user_id AND a.status = 'active')
$$;

-- جلسة كاملة بلا سياق؛ أي خطأ = لا شيء.
CREATE FUNCTION app_private.cmd_create_company(p_token bytea, p_group uuid, p_name text, p_currency text, p_timezone text,
  p_activity jsonb, p_branch jsonb, p_warehouse jsonb) RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  l record;
  v_company uuid := app_private.new_id();
  v_group uuid := p_group;
  v_member uuid;
BEGIN
  SELECT * INTO l FROM app_private.live_session(p_token, false);
  IF l.user_id IS NULL OR app.company_id() IS NOT NULL THEN
    RAISE EXCEPTION 'context denied' USING ERRCODE = '28000';
  END IF;
  PERFORM 1 FROM app.users u WHERE u.id = l.user_id AND u.status = 'active' FOR UPDATE; -- الحد بلا سباق
  IF (SELECT count(*) FROM app.companies c WHERE c.created_by = l.user_id) >= (SELECT s.max_companies_per_user FROM app.platform_settings s) THEN
    RAISE EXCEPTION 'too many companies' USING ERRCODE = '54000';
  END IF;
  IF v_group IS NULL THEN
    v_group := app_private.new_id();
    v_member := app_private.new_id();
    INSERT INTO app.company_groups (id, name) VALUES (v_group, p_name);
    INSERT INTO app.group_memberships (id, group_id, user_id) VALUES (v_member, v_group, l.user_id);
    INSERT INTO app.group_member_permissions (group_membership_id, permission_key)
    VALUES (v_member, 'group.companies.create'), (v_member, 'group.members.manage');
  ELSIF NOT app_private.group_allows(v_group, l.user_id, 'group.companies.create') THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  PERFORM app_private.sign_context(v_company, l.user_id, l.session_id);
  PERFORM app_private.create_company_rows(v_group, p_name, p_currency, p_timezone, p_activity, p_branch, p_warehouse);
  PERFORM app_private.record_company_event(v_company, l.user_id, 'company_created', v_company);
  RETURN v_company;
END $$;

-- إدارة المجموعة بجلسة بلا سياق شركة. قفل المجموعة يسلسلها، ولا يبقى مجموعة بلا مدير أعضاء.
CREATE FUNCTION app_private.group_admin(p_token bytea, p_group uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE l record;
BEGIN
  SELECT * INTO l FROM app_private.live_session(p_token, false);
  IF l.user_id IS NULL THEN
    RAISE EXCEPTION 'context denied' USING ERRCODE = '28000';
  END IF;
  PERFORM 1 FROM app.company_groups g WHERE g.id = p_group FOR NO KEY UPDATE;
  IF NOT app_private.group_allows(p_group, l.user_id, 'group.members.manage') THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN l.user_id;
END $$;
CREATE FUNCTION app_private.group_keeps_manager(p_group uuid) RETURNS void
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.group_memberships m JOIN app.users u ON u.id = m.user_id AND u.status = 'active'
      JOIN app.group_member_permissions p ON p.group_membership_id = m.id AND p.permission_key = 'group.members.manage'
      WHERE m.group_id = p_group AND m.status = 'active') THEN
    RAISE EXCEPTION 'group without a manager' USING ERRCODE = '23514';
  END IF;
END $$;

CREATE FUNCTION app_private.cmd_group_add_member(p_token bytea, p_id uuid, p_group uuid, p_user uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.group_admin(p_token, p_group);
  INSERT INTO app.group_memberships (id, group_id, user_id) VALUES (p_id, p_group, p_user);
END $$;
CREATE FUNCTION app_private.cmd_group_set_status(p_token bytea, p_membership uuid, p_status text) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v_group uuid := (SELECT m.group_id FROM app.group_memberships m WHERE m.id = p_membership);
BEGIN
  PERFORM app_private.group_admin(p_token, v_group);
  UPDATE app.group_memberships SET status = p_status WHERE id = p_membership;
  PERFORM app_private.group_keeps_manager(v_group);
END $$;
-- لا يعطي ما لا يملك، ولا يرفع نفسه.
CREATE FUNCTION app_private.cmd_group_set_permission(p_token bytea, p_membership uuid, p_permission text, p_on boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_group uuid := (SELECT m.group_id FROM app.group_memberships m WHERE m.id = p_membership);
  v_user uuid := app_private.group_admin(p_token, v_group);
BEGIN
  IF p_on AND ((SELECT m.user_id FROM app.group_memberships m WHERE m.id = p_membership) = v_user
      OR NOT app_private.group_allows(v_group, v_user, p_permission)) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF p_on THEN
    INSERT INTO app.group_member_permissions (group_membership_id, permission_key) VALUES (p_membership, p_permission) ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM app.group_member_permissions WHERE group_membership_id = p_membership AND permission_key = p_permission;
    PERFORM app_private.group_keeps_manager(v_group);
  END IF;
END $$;

-- عضو مجموعة فعال؟ (المالك لا يقرأ جداول المجموعة)
CREATE FUNCTION app_private.group_member_active(p_group uuid, p_membership uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM app.group_memberships m WHERE m.group_id = p_group AND m.id = p_membership AND m.status = 'active')
$$;
GRANT EXECUTE ON FUNCTION app_private.group_member_active(uuid, uuid) TO qayd_owner;

-- المالك وحده يفتح تقارير شركته لعضو المجموعة.
SET LOCAL ROLE qayd_owner;
CREATE FUNCTION app_private.require_owner() RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v_actor uuid := app_private.admin_lock(NULL);
BEGIN
  IF NOT app_private.is_owner_member(app.company_id(), v_actor) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  PERFORM app_private.require('company.manage');
  PERFORM app_private.require_fresh();
  RETURN v_actor;
END $$;
CREATE FUNCTION app_private.cmd_group_grant(p_id uuid, p_group_membership uuid, p_permission text) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v_group uuid;
BEGIN
  PERFORM app_private.require_owner();
  SELECT c.group_id INTO v_group FROM app.companies c WHERE c.id = app.company_id();
  IF NOT app_private.group_member_active(v_group, p_group_membership) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  INSERT INTO app.group_grants (id, group_id, group_membership_id, company_id, permission_key, granted_by)
  VALUES (p_id, v_group, p_group_membership, app.company_id(), p_permission, app.user_id());
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'group_granted', p_id);
END $$;
CREATE FUNCTION app_private.cmd_group_revoke(p_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.require_owner();
  UPDATE app.group_grants SET revoked_at = now() WHERE company_id = app.company_id() AND id = p_id AND revoked_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'group_revoked', p_id);
END $$;

CREATE FUNCTION app_private.cmd_request_transfer(p_id uuid, p_to_group uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.require_owner();
  UPDATE app.company_transfers SET status = 'cancelled', closed_at = now() WHERE company_id = app.company_id() AND status = 'pending';
  INSERT INTO app.company_transfers (id, company_id, from_group_id, to_group_id, requested_by, expires_at)
  SELECT p_id, c.id, c.group_id, p_to_group, app.user_id(), now() + interval '72 hours' FROM app.companies c WHERE c.id = app.company_id();
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'transfer_requested', p_id);
END $$;
CREATE FUNCTION app_private.cmd_cancel_transfer(p_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.require_owner();
  UPDATE app.company_transfers SET status = 'cancelled', closed_at = now() WHERE company_id = app.company_id() AND id = p_id AND status = 'pending';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'transfer_cancelled', p_id);
END $$;

SET LOCAL ROLE qayd_auth;
-- القابل قد لا يكون عضواً في الشركة، فلا سياق. الشركة ثم المجموعة؛ والطالب ما زال مالكاً.
CREATE FUNCTION app_private.cmd_accept_transfer(p_token bytea, p_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  l record;
  t app.company_transfers;
BEGIN
  SELECT * INTO l FROM app_private.live_session(p_token, false);
  IF l.user_id IS NULL THEN
    RAISE EXCEPTION 'context denied' USING ERRCODE = '28000';
  END IF;
  SELECT * INTO t FROM app.company_transfers x WHERE x.id = p_id;
  PERFORM app_private.lock_company(t.company_id);
  PERFORM 1 FROM app.company_groups g WHERE g.id = t.to_group_id FOR NO KEY UPDATE;
  SELECT * INTO t FROM app.company_transfers x WHERE x.id = p_id FOR UPDATE;
  IF t.id IS NULL OR NOT app_private.group_allows(t.to_group_id, l.user_id, 'group.members.manage') THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF t.status <> 'pending' OR t.expires_at <= now()
     OR NOT EXISTS (SELECT 1 FROM app.companies c WHERE c.id = t.company_id AND c.group_id = t.from_group_id AND c.status IN ('active', 'read_only'))
     OR NOT EXISTS (SELECT 1 FROM app.company_memberships m JOIN app.users u ON u.id = m.user_id AND u.status = 'active'
        WHERE m.company_id = t.company_id AND m.user_id = t.requested_by AND m.status = 'active' AND app_private.is_owner_member(m.company_id, m.id)) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT l.fresh THEN
    RAISE EXCEPTION 'reauthentication required' USING ERRCODE = 'QDRAU';
  END IF;
  UPDATE app.group_grants SET revoked_at = now() WHERE company_id = t.company_id AND revoked_at IS NULL;
  UPDATE app.companies SET group_id = t.to_group_id WHERE id = t.company_id;
  UPDATE app.company_transfers SET status = 'accepted', accepted_by = l.user_id, closed_at = now() WHERE id = p_id;
  PERFORM app_private.record_company_event(t.company_id, l.user_id, 'transfer_accepted', p_id);
END $$;

CREATE OR REPLACE FUNCTION app_private.post_restore() RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  UPDATE app.sessions SET revoked_at = now(), revoke_reason = 'restore' WHERE revoked_at IS NULL;
  DELETE FROM app.login_devices;
  UPDATE app.email_tokens SET used_at = now() WHERE used_at IS NULL;
  DELETE FROM app.mfa_recovery_codes;
  UPDATE app.mfa_reset_requests SET closed_at = now(), outcome = 'cancelled' WHERE closed_at IS NULL;
  UPDATE app.invitations SET revoked_at = now() WHERE used_at IS NULL AND revoked_at IS NULL;
  UPDATE app.ownership_offers SET cancelled_at = now() WHERE accepted_at IS NULL AND cancelled_at IS NULL;
  UPDATE app.company_transfers SET status = 'cancelled', closed_at = now() WHERE status = 'pending';
END $$;
