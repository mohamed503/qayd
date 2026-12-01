-- المنح والاستثناءات ومسودات منح الدعوة (R2-01 §4، R3-03 §5).
SET LOCAL ROLE qayd_owner;

CREATE TABLE app.role_grants (
  id            uuid PRIMARY KEY,
  company_id    uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  membership_id uuid NOT NULL,
  role_id       uuid NOT NULL REFERENCES app.roles (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  branch_id     uuid,
  warehouse_id  uuid,
  register_id   uuid,
  activity_id   uuid,
  granted_by    uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  sod_reason    text CHECK (sod_reason = btrim(sod_reason) AND char_length(sod_reason) BETWEEN 3 AND 300),
  expires_at    timestamptz,
  revoked_at    timestamptz,
  revoked_by    uuid REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  version       integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, membership_id) REFERENCES app.company_memberships (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, branch_id)     REFERENCES app.branches (company_id, id)            ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, warehouse_id)  REFERENCES app.warehouses (company_id, id)          ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, register_id)   REFERENCES app.pos_registers (company_id, id)       ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, activity_id)   REFERENCES app.activities (company_id, id)          ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK (num_nonnulls(branch_id, warehouse_id, register_id) <= 1),
  CHECK (expires_at > created_at),
  CHECK (revoked_by IS NULL OR revoked_at IS NOT NULL),
  CONSTRAINT role_grants_owner_whole CHECK (role_id <> '00000000-0000-7000-9000-000000000001'
    OR (num_nonnulls(branch_id, warehouse_id, register_id, activity_id) = 0 AND expires_at IS NULL))
);
CREATE UNIQUE INDEX role_grants_live ON app.role_grants (company_id, membership_id, role_id, branch_id, warehouse_id, register_id, activity_id)
  NULLS NOT DISTINCT WHERE revoked_at IS NULL;
CREATE INDEX role_grants_member_idx ON app.role_grants (company_id, membership_id) WHERE revoked_at IS NULL;
CREATE INDEX role_grants_role_idx ON app.role_grants (company_id, role_id) WHERE revoked_at IS NULL;
CREATE INDEX role_grants_fk_member_idx ON app.role_grants (company_id, membership_id, id);
CREATE INDEX role_grants_fk_role_idx ON app.role_grants (role_id);
CREATE INDEX role_grants_branch_idx ON app.role_grants (company_id, branch_id) WHERE branch_id IS NOT NULL;
CREATE INDEX role_grants_warehouse_idx ON app.role_grants (company_id, warehouse_id) WHERE warehouse_id IS NOT NULL;
CREATE INDEX role_grants_register_idx ON app.role_grants (company_id, register_id) WHERE register_id IS NOT NULL;
CREATE INDEX role_grants_activity_idx ON app.role_grants (company_id, activity_id) WHERE activity_id IS NOT NULL;
CREATE INDEX role_grants_granted_by_idx ON app.role_grants (granted_by);
CREATE INDEX role_grants_revoked_by_idx ON app.role_grants (revoked_by) WHERE revoked_by IS NOT NULL;

CREATE TABLE app.permission_exceptions (
  id             uuid PRIMARY KEY,
  company_id     uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  membership_id  uuid NOT NULL,
  permission_key text NOT NULL REFERENCES app.permissions (key) ON DELETE RESTRICT ON UPDATE RESTRICT,
  effect         text NOT NULL CHECK (effect IN ('allow', 'deny')),
  reason         text CHECK (reason = btrim(reason) AND char_length(reason) BETWEEN 3 AND 300),
  branch_id      uuid,
  warehouse_id   uuid,
  register_id    uuid,
  activity_id    uuid,
  granted_by     uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  expires_at     timestamptz,
  revoked_at     timestamptz,
  revoked_by     uuid REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  version        integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, membership_id) REFERENCES app.company_memberships (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, branch_id)     REFERENCES app.branches (company_id, id)            ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, warehouse_id)  REFERENCES app.warehouses (company_id, id)          ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, register_id)   REFERENCES app.pos_registers (company_id, id)       ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, activity_id)   REFERENCES app.activities (company_id, id)          ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK (num_nonnulls(branch_id, warehouse_id, register_id) <= 1),
  CHECK (expires_at > created_at),
  CHECK (revoked_by IS NULL OR revoked_at IS NOT NULL),
  CHECK (effect = 'deny' OR (reason IS NOT NULL AND expires_at IS NOT NULL))
);
CREATE UNIQUE INDEX permission_exceptions_live ON app.permission_exceptions
  (company_id, membership_id, permission_key, effect, branch_id, warehouse_id, register_id, activity_id) NULLS NOT DISTINCT WHERE revoked_at IS NULL;
CREATE INDEX permission_exceptions_member_idx ON app.permission_exceptions (company_id, membership_id) WHERE revoked_at IS NULL;
CREATE INDEX permission_exceptions_fk_member_idx ON app.permission_exceptions (company_id, membership_id, id);
CREATE INDEX permission_exceptions_key_idx ON app.permission_exceptions (permission_key);
CREATE INDEX permission_exceptions_branch_idx ON app.permission_exceptions (company_id, branch_id) WHERE branch_id IS NOT NULL;
CREATE INDEX permission_exceptions_warehouse_idx ON app.permission_exceptions (company_id, warehouse_id) WHERE warehouse_id IS NOT NULL;
CREATE INDEX permission_exceptions_register_idx ON app.permission_exceptions (company_id, register_id) WHERE register_id IS NOT NULL;
CREATE INDEX permission_exceptions_activity_idx ON app.permission_exceptions (company_id, activity_id) WHERE activity_id IS NOT NULL;
CREATE INDEX permission_exceptions_granted_by_idx ON app.permission_exceptions (granted_by);
CREATE INDEX permission_exceptions_revoked_by_idx ON app.permission_exceptions (revoked_by) WHERE revoked_by IS NOT NULL;

ALTER TABLE app.invitations ADD UNIQUE (company_id, id);
CREATE TABLE app.invitation_grants (
  id            uuid PRIMARY KEY,
  company_id    uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  invitation_id uuid NOT NULL,
  role_id       uuid NOT NULL REFERENCES app.roles (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  branch_id     uuid,
  warehouse_id  uuid,
  register_id   uuid,
  activity_id   uuid,
  sod_reason    text CHECK (sod_reason = btrim(sod_reason) AND char_length(sod_reason) BETWEEN 3 AND 300),
  FOREIGN KEY (company_id, invitation_id) REFERENCES app.invitations (company_id, id)   ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, branch_id)     REFERENCES app.branches (company_id, id)      ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, warehouse_id)  REFERENCES app.warehouses (company_id, id)    ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, register_id)   REFERENCES app.pos_registers (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, activity_id)   REFERENCES app.activities (company_id, id)    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK (num_nonnulls(branch_id, warehouse_id, register_id) <= 1),
  CHECK (role_id <> '00000000-0000-7000-9000-000000000001'),
  UNIQUE NULLS NOT DISTINCT (company_id, invitation_id, role_id, branch_id, warehouse_id, register_id, activity_id)
);
CREATE INDEX invitation_grants_role_idx ON app.invitation_grants (role_id);
CREATE INDEX invitation_grants_branch_idx ON app.invitation_grants (company_id, branch_id) WHERE branch_id IS NOT NULL;
CREATE INDEX invitation_grants_warehouse_idx ON app.invitation_grants (company_id, warehouse_id) WHERE warehouse_id IS NOT NULL;
CREATE INDEX invitation_grants_register_idx ON app.invitation_grants (company_id, register_id) WHERE register_id IS NOT NULL;
CREATE INDEX invitation_grants_activity_idx ON app.invitation_grants (company_id, activity_id) WHERE activity_id IS NOT NULL;

CREATE FUNCTION app_private.owner_role() RETURNS uuid
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog, app, pg_temp AS $$ SELECT '00000000-0000-7000-9000-000000000001'::uuid $$;
GRANT EXECUTE ON FUNCTION app_private.owner_role() TO qayd_auth, qayd_authz;

-- الدور قالب أو من الشركة نفسها. كل منادٍ يحجبه RLS غير المالك، فالفحص لـ qayd_authz.
SET LOCAL ROLE qayd_authz;
CREATE FUNCTION app_private.guard_role_company() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.roles r WHERE r.id = NEW.role_id AND r.company_id <> NEW.company_id) THEN -- غير الموجود يرفضه المفتاح الأجنبي
    RAISE EXCEPTION 'role of another company' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END $$;
CREATE FUNCTION app_private.guard_exception() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF NEW.effect = 'allow' AND EXISTS (SELECT 1 FROM app.permissions p WHERE p.key = NEW.permission_key
       AND (p.owner_only OR p.risk = 'high' OR starts_with(p.key, 'group.'))) THEN
    RAISE EXCEPTION 'permission % cannot be allowed by exception', NEW.permission_key USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
GRANT EXECUTE ON FUNCTION app_private.guard_role_company(), app_private.guard_exception() TO qayd_owner;

SET LOCAL ROLE qayd_owner;
-- سقف 50 منحاً حياً، بقفل العضوية: منحان متزامنان لا يتجاوزانه.
CREATE FUNCTION app_private.guard_grant_count() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM 1 FROM app.company_memberships m WHERE m.company_id = NEW.company_id AND m.id = NEW.membership_id FOR NO KEY UPDATE;
  IF (SELECT count(*) FROM app.role_grants g WHERE g.company_id = NEW.company_id AND g.membership_id = NEW.membership_id
        AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now())) >= 50 THEN
    RAISE EXCEPTION 'too many grants' USING ERRCODE = '54000';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION app_private.guard_revoked() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF OLD.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'revoked row is final' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

-- منتهي العضوية يعود بدعوة جديدة؛ منحه القديمة لا تعود معه.
CREATE FUNCTION app_private.end_membership_grants() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  UPDATE app.role_grants SET revoked_at = now() WHERE company_id = NEW.company_id AND membership_id = NEW.id AND revoked_at IS NULL;
  UPDATE app.permission_exceptions SET revoked_at = now() WHERE company_id = NEW.company_id AND membership_id = NEW.id AND revoked_at IS NULL;
  RETURN NULL;
END $$;
CREATE TRIGGER t50_end_grants AFTER UPDATE OF status ON app.company_memberships FOR EACH ROW
  WHEN (OLD.status <> 'ended' AND NEW.status = 'ended') EXECUTE FUNCTION app_private.end_membership_grants();

CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.role_grants FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.role_grants FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity(
  'id', 'company_id', 'membership_id', 'role_id', 'branch_id', 'warehouse_id', 'register_id', 'activity_id', 'granted_by', 'sod_reason', 'expires_at', 'created_at');
CREATE TRIGGER t25_final BEFORE UPDATE ON app.role_grants FOR EACH ROW EXECUTE FUNCTION app_private.guard_revoked();
CREATE TRIGGER t30_role BEFORE INSERT ON app.role_grants FOR EACH ROW EXECUTE FUNCTION app_private.guard_role_company();
CREATE TRIGGER t35_count BEFORE INSERT ON app.role_grants FOR EACH ROW EXECUTE FUNCTION app_private.guard_grant_count();
CREATE TRIGGER t40_keep BEFORE DELETE ON app.role_grants FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.permission_exceptions FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.permission_exceptions FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity(
  'id', 'company_id', 'membership_id', 'permission_key', 'effect', 'reason', 'branch_id', 'warehouse_id', 'register_id', 'activity_id', 'granted_by', 'expires_at', 'created_at');
CREATE TRIGGER t25_final BEFORE UPDATE ON app.permission_exceptions FOR EACH ROW EXECUTE FUNCTION app_private.guard_revoked();
CREATE TRIGGER t30_allow BEFORE INSERT ON app.permission_exceptions FOR EACH ROW EXECUTE FUNCTION app_private.guard_exception();
CREATE TRIGGER t40_keep BEFORE DELETE ON app.permission_exceptions FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

CREATE TRIGGER t20_identity BEFORE UPDATE ON app.invitation_grants FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity(
  'id', 'company_id', 'invitation_id', 'role_id', 'branch_id', 'warehouse_id', 'register_id', 'activity_id', 'sod_reason');
CREATE TRIGGER t30_role BEFORE INSERT ON app.invitation_grants FOR EACH ROW EXECUTE FUNCTION app_private.guard_role_company();
CREATE TRIGGER t40_keep BEFORE DELETE ON app.invitation_grants FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['role_grants','permission_exceptions','invitation_grants'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON app.%I FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()))', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['role_grants','permission_exceptions'] LOOP
    EXECUTE format('CREATE POLICY authz_read ON app.%I FOR SELECT TO qayd_authz USING (true)', t);
    EXECUTE format('GRANT SELECT ON app.%I TO qayd_authz', t);
  END LOOP;
END $$;
-- قبول الدعوة بلا سياق: يدرج المنح ويقرأ المسودات.
CREATE POLICY auth_access ON app.role_grants FOR ALL TO qayd_auth USING (true) WITH CHECK (true);
CREATE POLICY auth_read ON app.invitation_grants FOR SELECT TO qayd_auth USING (true);
GRANT SELECT, INSERT ON app.role_grants TO qayd_auth;
GRANT SELECT ON app.invitation_grants TO qayd_auth;

-- قراءات القرار: أعمدة محددة (K1).
GRANT SELECT (id, status, sod_mode, base_currency) ON app.companies TO qayd_authz;
GRANT SELECT (id, company_id, user_id, status) ON app.company_memberships TO qayd_authz;
GRANT SELECT (id, company_id, status, is_default) ON app.branches TO qayd_authz;
GRANT SELECT (id, company_id, home_branch_id) ON app.warehouses TO qayd_authz;
GRANT SELECT (company_id, branch_id, warehouse_id) ON app.branch_warehouses TO qayd_authz;
GRANT SELECT (id, company_id, branch_id) ON app.pos_registers TO qayd_authz;
GRANT SELECT (id, company_id) ON app.activities TO qayd_authz;
GRANT SELECT (id, status) ON app.users TO qayd_authz;
GRANT SELECT (id, user_id, mfa_at, reauth_at) ON app.sessions TO qayd_authz;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['companies','company_memberships','branches','warehouses','branch_warehouses','pos_registers','activities','users','sessions'] LOOP
    EXECUTE format('CREATE POLICY authz_read ON app.%I FOR SELECT TO qayd_authz USING (true)', t);
  END LOOP;
END $$;
