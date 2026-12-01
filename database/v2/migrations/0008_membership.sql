-- العضوية والدعوة والإيقاف (R2-01 §4، R3-02 §9).
SET LOCAL ROLE qayd_owner;

CREATE TABLE app.company_memberships (
  id         uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  user_id    uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'ended')),
  ended_at   timestamptz,
  version    integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, user_id),
  UNIQUE (company_id, id),
  CHECK ((status = 'ended') = (ended_at IS NOT NULL))
);
CREATE INDEX company_memberships_mine_idx ON app.company_memberships (user_id, company_id) WHERE status = 'active';
CREATE INDEX company_memberships_user_idx ON app.company_memberships (user_id);
CREATE INDEX company_memberships_list_idx ON app.company_memberships (company_id, status, id);

CREATE TABLE app.invitations (
  id                       uuid PRIMARY KEY,
  company_id               uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  contact                  text NOT NULL CHECK (contact = lower(btrim(contact)) AND char_length(contact) BETWEEN 3 AND 254 AND contact ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  token_hash               bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  invited_by_membership_id uuid NOT NULL,
  created_at               timestamptz NOT NULL DEFAULT now(),
  expires_at               timestamptz NOT NULL,
  used_at                  timestamptz,
  used_by                  uuid REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  revoked_at               timestamptz,
  FOREIGN KEY (company_id, invited_by_membership_id) REFERENCES app.company_memberships (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK ((used_at IS NULL) = (used_by IS NULL)),
  CHECK (used_at IS NULL OR revoked_at IS NULL),
  CHECK (expires_at <= created_at + interval '72 hours')
);
CREATE UNIQUE INDEX invitations_one_open ON app.invitations (company_id, contact) WHERE used_at IS NULL AND revoked_at IS NULL;
CREATE INDEX invitations_list_idx ON app.invitations (company_id, created_at, id);
CREATE INDEX invitations_inviter_idx ON app.invitations (company_id, invited_by_membership_id);
CREATE INDEX invitations_used_by_idx ON app.invitations (used_by) WHERE used_by IS NOT NULL;

CREATE FUNCTION app_private.guard_membership_status() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF OLD.status = 'ended' AND NEW.status <> 'ended' AND NOT (NEW.status = 'active' AND current_user = 'qayd_auth') THEN
    RAISE EXCEPTION 'ended membership returns by invitation only' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE FUNCTION app_private.forbid_delete() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'rows of % are never deleted', TG_TABLE_NAME USING ERRCODE = '23001';
END $$;
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.company_memberships FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.company_memberships FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('id', 'company_id', 'user_id', 'created_at');
CREATE TRIGGER t30_status BEFORE UPDATE ON app.company_memberships FOR EACH ROW EXECUTE FUNCTION app_private.guard_membership_status();
CREATE TRIGGER t40_keep BEFORE DELETE ON app.company_memberships FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.invitations FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('id', 'company_id', 'contact', 'invited_by_membership_id', 'created_at', 'expires_at');
CREATE TRIGGER t40_keep BEFORE UPDATE OR DELETE ON app.security_events FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['company_memberships','invitations'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON app.%I FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()))', t);
    EXECUTE format('CREATE POLICY auth_access ON app.%I FOR ALL TO qayd_auth USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON app.company_memberships TO qayd_auth;
GRANT SELECT, UPDATE ON app.invitations TO qayd_auth;
CREATE POLICY auth_read ON app.companies FOR SELECT TO qayd_auth USING (true);
GRANT SELECT (id, name, status) ON app.companies TO qayd_auth;

-- عقود مغلقة: R3-3 يستبدل الأول، وR3-4 يستبدل الثاني، بالتوقيع نفسه.
CREATE FUNCTION app_private.authorize(p_company uuid, p_user uuid, p_permission text) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  RETURN false;
END $$;
CREATE FUNCTION app_private.record_company_event(p_company uuid, p_user uuid, p_action text, p_entity uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'company audit is not available' USING ERRCODE = '0A000';
END $$;
GRANT EXECUTE ON FUNCTION app_private.authorize(uuid, uuid, text), app_private.record_company_event(uuid, uuid, text, uuid) TO qayd_auth;

CREATE FUNCTION app_private.require_permission(p_permission text) RETURNS void
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF app.company_id() IS NULL OR app_private.authorize(app.company_id(), app.user_id(), p_permission) IS NOT TRUE THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
END $$;

SET LOCAL ROLE qayd_auth;
CREATE FUNCTION app_private.revoke_if_no_membership(p_user uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.company_memberships WHERE user_id = p_user AND status = 'active') THEN
    PERFORM app_private.revoke_sessions(p_user, NULL, 'no_membership');
  END IF;
END $$;
GRANT EXECUTE ON FUNCTION app_private.revoke_if_no_membership(uuid) TO qayd_owner;

-- هل البريد عضو فعّال أو موقوف؟ (المالك لا يقرأ الهويات)
CREATE FUNCTION app_private.contact_is_member(p_company uuid, p_contact text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM app.company_memberships m
    WHERE m.company_id = p_company AND m.user_id = app_private.identity_user(p_contact) AND m.status <> 'ended')
$$;
GRANT EXECUTE ON FUNCTION app_private.contact_is_member(uuid, text) TO qayd_owner;

-- أوامر داخلية: بلا EXECUTE لأحد حتى يلفها غلاف R3-4 (H15).
SET LOCAL ROLE qayd_owner;
CREATE FUNCTION app_private.cmd_invite(p_id uuid, p_contact text, p_token_hash bytea) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v_member uuid;
BEGIN
  PERFORM app_private.require_permission('members.invite');
  SELECT id INTO v_member FROM app.company_memberships WHERE company_id = app.company_id() AND user_id = app.user_id() AND status = 'active' FOR SHARE;
  IF v_member IS NULL THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF app_private.contact_is_member(app.company_id(), p_contact) THEN
    RAISE EXCEPTION 'already a member' USING ERRCODE = '23505';
  END IF;
  UPDATE app.invitations SET revoked_at = now() WHERE company_id = app.company_id() AND contact = p_contact AND used_at IS NULL AND revoked_at IS NULL;
  INSERT INTO app.invitations (id, company_id, contact, token_hash, invited_by_membership_id, expires_at)
  VALUES (p_id, app.company_id(), p_contact, p_token_hash, v_member, now() + interval '72 hours');
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'member_invited', p_id);
END $$;

CREATE FUNCTION app_private.cmd_revoke_invitation(p_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.require_permission('members.invite');
  UPDATE app.invitations SET revoked_at = now() WHERE company_id = app.company_id() AND id = p_id AND used_at IS NULL AND revoked_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'invitation_revoked', p_id);
END $$;

CREATE FUNCTION app_private.cmd_set_membership_status(p_membership uuid, p_status text, p_version integer) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v_user uuid;
BEGIN
  PERFORM app_private.require_permission('members.suspend');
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
-- كل الفحوص لحظة القبول. NULL لأي فشل.
CREATE FUNCTION app_private.redeem_invitation(p_user uuid, p_token bytea) RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v app.invitations;
  v_inviter uuid;
  v_member app.company_memberships;
  v_id uuid;
BEGIN
  SELECT * INTO v FROM app.invitations WHERE octet_length(p_token) = 32 AND token_hash = sha256(p_token) FOR UPDATE;
  IF v.id IS NULL OR v.used_at IS NOT NULL OR v.revoked_at IS NOT NULL OR v.expires_at <= now()
     OR NOT EXISTS (SELECT 1 FROM app.companies c WHERE c.id = v.company_id AND c.status = 'active')
     OR NOT EXISTS (SELECT 1 FROM app.user_identities i WHERE i.user_id = p_user AND i.provider = 'email' AND i.subject = v.contact AND i.verified_at IS NOT NULL)
  THEN
    RETURN NULL;
  END IF;
  SELECT m.user_id INTO v_inviter FROM app.company_memberships m
  WHERE m.company_id = v.company_id AND m.id = v.invited_by_membership_id AND m.status = 'active' FOR SHARE;
  IF v_inviter IS NULL OR app_private.authorize(v.company_id, v_inviter, 'members.invite') IS NOT TRUE THEN
    RETURN NULL;
  END IF;
  SELECT * INTO v_member FROM app.company_memberships m WHERE m.company_id = v.company_id AND m.user_id = p_user FOR UPDATE;
  IF v_member.id IS NULL THEN
    v_id := app_private.new_id();
    INSERT INTO app.company_memberships (id, company_id, user_id) VALUES (v_id, v.company_id, p_user);
  ELSIF v_member.status = 'ended' THEN
    v_id := v_member.id;
    UPDATE app.company_memberships SET status = 'active', ended_at = NULL WHERE id = v_id;
  ELSE
    RETURN NULL; -- فعّال أصلاً، أو موقوف لا تتجاوزه دعوة
  END IF;
  UPDATE app.invitations SET used_at = now(), used_by = p_user WHERE id = v.id;
  PERFORM app_private.record_company_event(v.company_id, p_user, 'invitation_accepted', v_id);
  RETURN v.company_id;
END $$;

CREATE FUNCTION app.accept_invitation(p_session bytea, p_token bytea) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE l record;
BEGIN
  SELECT * INTO l FROM app_private.live_session(p_session, false);
  IF l.user_id IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN app_private.redeem_invitation(l.user_id, p_token);
END $$;

CREATE FUNCTION app.peek_invitation(p_token bytea) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT i.contact FROM app.invitations i
  WHERE octet_length(p_token) = 32 AND i.token_hash = sha256(p_token) AND i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
$$;

-- حساب جديد من رابط الدعوة: الرابط يثبت البريد. الحساب والعضوية معاً أو لا شيء.
CREATE FUNCTION app.auth_signup_invited(p_token bytea, p_name text, p_salt bytea, p_memory integer, p_passes integer, p_parallelism integer, p_kid integer, p_derived bytea,
  p_session_hash bytea, p_device_hash bytea, p_label text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_contact text := app.peek_invitation(p_token);
  v_user uuid;
  v_company uuid;
BEGIN
  IF v_contact IS NULL OR app_private.identity_user(v_contact) IS NOT NULL THEN
    RETURN NULL;
  END IF;
  v_user := app_private.create_user(v_contact, p_name);
  v_company := app_private.redeem_invitation(v_user, p_token);
  IF v_company IS NULL THEN
    RAISE EXCEPTION 'invitation refused' USING ERRCODE = '28000';
  END IF;
  PERFORM app_private.store_password(v_user, p_salt, p_memory, p_passes, p_parallelism, p_kid, p_derived);
  PERFORM app_private.remember_device(v_user, p_device_hash);
  PERFORM app_private.log_security(v_user, app_private.open_session(v_user, p_session_hash, p_label, false), 'signup_invited');
  RETURN v_company;
END $$;

CREATE FUNCTION app.my_companies(p_token bytea, p_after uuid) RETURNS TABLE (company_id uuid, name text, status text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  RETURN QUERY SELECT c.id, c.name, c.status
  FROM app_private.live_session(p_token, false) l
  JOIN app.company_memberships m ON m.user_id = l.user_id AND m.status = 'active'
  JOIN app.companies c ON c.id = m.company_id
  WHERE p_after IS NULL OR m.company_id > p_after
  ORDER BY m.company_id LIMIT 50;
END $$;

-- بعد استعادة نسخة: ما أُلغي بعدها يعود حياً، فيُبطل الكل (H9).
CREATE FUNCTION app_private.post_restore() RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  UPDATE app.sessions SET revoked_at = now(), revoke_reason = 'restore' WHERE revoked_at IS NULL;
  DELETE FROM app.login_devices;
  UPDATE app.email_tokens SET used_at = now() WHERE used_at IS NULL;
  DELETE FROM app.mfa_recovery_codes;
  UPDATE app.mfa_reset_requests SET closed_at = now(), outcome = 'cancelled' WHERE closed_at IS NULL;
  UPDATE app.invitations SET revoked_at = now() WHERE used_at IS NULL AND revoked_at IS NULL;
END $$;

GRANT EXECUTE ON FUNCTION app.accept_invitation(bytea, bytea), app.peek_invitation(bytea), app.my_companies(bytea, uuid),
  app.auth_signup_invited(bytea, text, bytea, integer, integer, integer, integer, bytea, bytea, bytea, text) TO qayd_app;
