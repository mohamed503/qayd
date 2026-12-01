-- TOTP ورموز الاحتياط (R3-02 §8). السر مشفر بمفتاح خارج القاعدة.
SET LOCAL ROLE qayd_owner;

CREATE TABLE app.mfa_totp (
  user_id      uuid PRIMARY KEY REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  secret_enc   bytea NOT NULL CHECK (octet_length(secret_enc) BETWEEN 40 AND 128),
  key_kid      smallint NOT NULL CHECK (key_kid > 0),
  confirmed_at timestamptz,
  last_step    bigint NOT NULL DEFAULT 0
);

CREATE TABLE app.mfa_recovery_codes (
  user_id   uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  code_hash bytea NOT NULL CHECK (octet_length(code_hash) = 32),
  used_at   timestamptz,
  PRIMARY KEY (user_id, code_hash)
);

-- ضياع الهاتف والرموز: كلمة المرور + رابط البريد + 48 ساعة + رابط إلغاء (H7).
CREATE TABLE app.mfa_reset_requests (
  id           uuid PRIMARY KEY,
  user_id      uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  confirm_hash bytea NOT NULL UNIQUE CHECK (octet_length(confirm_hash) = 32),
  cancel_hash  bytea NOT NULL UNIQUE CHECK (octet_length(cancel_hash) = 32),
  requested_at timestamptz NOT NULL DEFAULT now(),
  effective_at timestamptz,
  closed_at    timestamptz,
  outcome      text CHECK (outcome IN ('done', 'cancelled', 'replaced')),
  CHECK ((closed_at IS NULL) = (outcome IS NULL))
);
CREATE UNIQUE INDEX mfa_reset_one_open ON app.mfa_reset_requests (user_id) WHERE closed_at IS NULL;
CREATE INDEX mfa_reset_user_idx ON app.mfa_reset_requests (user_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['mfa_totp','mfa_recovery_codes','mfa_reset_requests'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY auth_only ON app.%I FOR ALL TO qayd_auth USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.mfa_totp, app.mfa_recovery_codes TO qayd_auth;
GRANT SELECT, INSERT, UPDATE ON app.mfa_reset_requests TO qayd_auth;

SET LOCAL ROLE qayd_auth;

-- طلب إعادة نافذ يُنفَّذ عند أول دخول بكلمة صحيحة بعد المهلة.
CREATE FUNCTION app_private.apply_mfa_reset(p_user uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  UPDATE app.mfa_reset_requests SET closed_at = now(), outcome = 'done'
  WHERE user_id = p_user AND closed_at IS NULL AND effective_at <= now();
  IF FOUND THEN
    DELETE FROM app.mfa_recovery_codes WHERE user_id = p_user;
    DELETE FROM app.mfa_totp WHERE user_id = p_user;
    PERFORM app_private.log_security(p_user, NULL, 'mfa_reset_done');
  END IF;
END $$;

CREATE FUNCTION app_private.mfa_enrolled(p_user uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  RETURN EXISTS (SELECT 1 FROM app.mfa_totp WHERE user_id = p_user AND confirmed_at IS NOT NULL);
END $$;

-- last_step يمنع إعادة الرمز؛ رمزان متزامنان ينجح أحدهما.
CREATE FUNCTION app_private.consume_totp(p_user uuid, p_step bigint) RETURNS boolean
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v_now_step bigint := floor(extract(epoch FROM clock_timestamp()) / 30);
BEGIN
  UPDATE app.mfa_totp SET last_step = p_step
  WHERE user_id = p_user AND confirmed_at IS NOT NULL AND p_step > last_step AND p_step BETWEEN v_now_step - 2 AND v_now_step + 2;
  RETURN FOUND;
END $$;

CREATE FUNCTION app.mfa_secret(p_token bytea, OUT user_id uuid, OUT secret_enc bytea, OUT key_kid integer, OUT confirmed boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  SELECT m.user_id, m.secret_enc, m.key_kid, m.confirmed_at IS NOT NULL INTO user_id, secret_enc, key_kid, confirmed
  FROM app_private.live_session(p_token, true) l JOIN app.mfa_totp m ON m.user_id = l.user_id;
END $$;

-- حجز محاولة: 5 للجلسة المعلّقة، وانتظار متصاعد للمستخدم لا يعيده نجاح كلمة المرور.
CREATE FUNCTION app.mfa_attempt(p_token bytea) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  l record;
  v_wait integer;
BEGIN
  SELECT * INTO l FROM app_private.live_session(p_token, true);
  IF l.user_id IS NULL THEN
    RETURN NULL;
  END IF;
  v_wait := (SELECT b.wait_s FROM app_private.backoff_hit('mfa', sha256(uuid_send(l.user_id))) b);
  IF v_wait > 0 OR NOT l.pending THEN
    RETURN v_wait;
  END IF;
  UPDATE app.sessions SET mfa_attempts = mfa_attempts + 1 WHERE id = l.session_id AND revoked_at IS NULL AND mfa_attempts < 5;
  IF NOT FOUND THEN
    UPDATE app.sessions SET revoked_at = now(), revoke_reason = 'mfa_attempts' WHERE id = l.session_id AND revoked_at IS NULL;
    RETURN NULL;
  END IF;
  RETURN 0;
END $$;

CREATE FUNCTION app_private.finish_mfa_login(p_token bytea, p_user uuid, p_session uuid, p_new_hash bytea, p_device_hash bytea, p_kind text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  -- العدّاد قبل الجلسة كما في mfa_attempt.
  PERFORM 1 FROM app.auth_throttle WHERE kind = 'mfa' AND key_hash = sha256(uuid_send(p_user)) FOR UPDATE;
  IF NOT app_private.rotate_session(p_token, p_new_hash) THEN
    RETURN false;
  END IF;
  UPDATE app.sessions SET pending_mfa = false, mfa_at = now(), reauth_at = now(), last_seen_at = now(), expires_at = created_at + interval '7 days'
  WHERE id = p_session AND pending_mfa AND revoked_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'session changed' USING ERRCODE = '40001';
  END IF;
  DELETE FROM app.auth_throttle WHERE kind = 'mfa' AND key_hash = sha256(uuid_send(p_user));
  PERFORM app_private.remember_device(p_user, p_device_hash);
  PERFORM app_private.log_security(p_user, p_session, p_kind);
  RETURN true;
END $$;

CREATE FUNCTION app.mfa_login(p_token bytea, p_step bigint, p_new_hash bytea, p_device_hash bytea) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE l record;
BEGIN
  SELECT * INTO l FROM app_private.live_session(p_token, true);
  IF NOT coalesce(l.pending, false) OR NOT app_private.consume_totp(l.user_id, p_step) THEN
    RETURN false;
  END IF;
  RETURN app_private.finish_mfa_login(p_token, l.user_id, l.session_id, p_new_hash, p_device_hash, 'login_mfa');
END $$;

CREATE FUNCTION app.mfa_login_recovery(p_token bytea, p_code bytea, p_new_hash bytea, p_device_hash bytea) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE l record;
BEGIN
  SELECT * INTO l FROM app_private.live_session(p_token, true);
  IF NOT coalesce(l.pending, false) THEN
    RETURN false;
  END IF;
  UPDATE app.mfa_recovery_codes SET used_at = now() WHERE user_id = l.user_id AND code_hash = sha256(p_code) AND used_at IS NULL;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  RETURN app_private.finish_mfa_login(p_token, l.user_id, l.session_id, p_new_hash, p_device_hash, 'login_recovery_code');
END $$;

CREATE FUNCTION app.mfa_begin(p_token bytea, p_secret_enc bytea, p_kid integer) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE l record;
BEGIN
  SELECT * INTO l FROM app_private.live_session(p_token, false);
  IF l.user_id IS NULL OR NOT l.fresh THEN
    RETURN false;
  END IF;
  INSERT INTO app.mfa_totp AS m (user_id, secret_enc, key_kid) VALUES (l.user_id, p_secret_enc, p_kid)
  ON CONFLICT (user_id) DO UPDATE SET secret_enc = excluded.secret_enc, key_kid = excluded.key_kid, last_step = 0 WHERE m.confirmed_at IS NULL;
  RETURN FOUND;
END $$;

CREATE FUNCTION app_private.store_codes(p_user uuid, p_hashes bytea[]) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF cardinality(p_hashes) <> 10 THEN
    RAISE EXCEPTION 'bad codes' USING ERRCODE = '22023';
  END IF;
  DELETE FROM app.mfa_recovery_codes WHERE user_id = p_user;
  INSERT INTO app.mfa_recovery_codes (user_id, code_hash) SELECT p_user, h FROM unnest(p_hashes) h;
END $$;

CREATE FUNCTION app.mfa_confirm(p_token bytea, p_step bigint, p_code_hashes bytea[], p_new_hash bytea) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE l record;
BEGIN
  SELECT * INTO l FROM app_private.live_session(p_token, false);
  IF l.user_id IS NULL OR NOT l.fresh THEN
    RETURN false;
  END IF;
  PERFORM 1 FROM app.auth_throttle WHERE kind = 'mfa' AND key_hash = sha256(uuid_send(l.user_id)) FOR UPDATE;
  UPDATE app.mfa_totp SET confirmed_at = now(), last_step = p_step WHERE user_id = l.user_id AND confirmed_at IS NULL;
  IF NOT FOUND OR NOT app_private.rotate_session(p_token, p_new_hash) THEN
    RETURN false;
  END IF;
  PERFORM app_private.store_codes(l.user_id, p_code_hashes);
  UPDATE app.sessions SET mfa_at = now() WHERE id = l.session_id;
  PERFORM app_private.revoke_sessions(l.user_id, l.session_id, 'mfa_enabled');
  DELETE FROM app.auth_throttle WHERE kind = 'mfa' AND key_hash = sha256(uuid_send(l.user_id));
  PERFORM app_private.log_security(l.user_id, l.session_id, 'mfa_enabled');
  RETURN true;
END $$;

CREATE FUNCTION app.mfa_new_codes(p_token bytea, p_code_hashes bytea[]) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE l record;
BEGIN
  SELECT * INTO l FROM app_private.live_session(p_token, false);
  IF l.user_id IS NULL OR NOT l.fresh OR NOT app_private.mfa_enrolled(l.user_id) THEN
    RETURN false;
  END IF;
  PERFORM app_private.store_codes(l.user_id, p_code_hashes);
  PERFORM app_private.log_security(l.user_id, l.session_id, 'mfa_codes_renewed');
  RETURN true;
END $$;

CREATE FUNCTION app.mfa_disable(p_token bytea) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE l record;
BEGIN
  SELECT * INTO l FROM app_private.live_session(p_token, false);
  IF l.user_id IS NULL OR NOT l.fresh OR NOT app_private.mfa_enrolled(l.user_id) THEN
    RETURN false;
  END IF;
  DELETE FROM app.mfa_recovery_codes WHERE user_id = l.user_id;
  DELETE FROM app.mfa_totp WHERE user_id = l.user_id;
  PERFORM app_private.log_security(l.user_id, l.session_id, 'mfa_disabled');
  RETURN true;
END $$;

-- تدوير مفتاح التشفير عند الاستعمال.
CREATE FUNCTION app.mfa_reencrypt(p_token bytea, p_old bytea, p_new bytea, p_kid integer) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE l record;
BEGIN
  SELECT * INTO l FROM app_private.live_session(p_token, false);
  UPDATE app.mfa_totp SET secret_enc = p_new, key_kid = p_kid WHERE user_id = l.user_id AND secret_enc = p_old;
  RETURN FOUND;
END $$;

-- من جلسة معلّقة: كلمة المرور صحيحة فعلاً.
CREATE FUNCTION app.mfa_reset_request(p_token bytea, p_confirm_hash bytea, p_cancel_hash bytea) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE l record;
BEGIN
  SELECT * INTO l FROM app_private.live_session(p_token, true);
  IF NOT coalesce(l.pending, false) OR app_private.window_hit('mail_to', sha256(uuid_send(l.user_id)), 3, interval '1 hour') > 0 THEN
    RETURN NULL;
  END IF;
  -- طلب مؤكَّد لا يُستبدل: وإلا أجّله المهاجم أو ألغى رابط إلغائه.
  UPDATE app.mfa_reset_requests SET closed_at = now(), outcome = 'replaced' WHERE user_id = l.user_id AND closed_at IS NULL AND effective_at IS NULL;
  INSERT INTO app.mfa_reset_requests (id, user_id, confirm_hash, cancel_hash)
  VALUES (app_private.new_id(), l.user_id, p_confirm_hash, p_cancel_hash) ON CONFLICT (user_id) WHERE closed_at IS NULL DO NOTHING;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  PERFORM app_private.log_security(l.user_id, l.session_id, 'mfa_reset_requested');
  RETURN (SELECT subject FROM app.user_identities WHERE user_id = l.user_id AND provider = 'email');
END $$;

CREATE FUNCTION app.mfa_reset_confirm(p_token bytea) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v_user uuid;
BEGIN
  UPDATE app.mfa_reset_requests SET effective_at = now() + interval '48 hours'
  WHERE confirm_hash = sha256(p_token) AND closed_at IS NULL AND effective_at IS NULL AND requested_at > now() - interval '24 hours'
  RETURNING user_id INTO v_user;
  IF v_user IS NULL THEN
    RETURN NULL;
  END IF;
  PERFORM app_private.log_security(v_user, NULL, 'mfa_reset_confirmed');
  RETURN (SELECT subject FROM app.user_identities WHERE user_id = v_user AND provider = 'email');
END $$;

CREATE FUNCTION app.mfa_reset_cancel(p_token bytea) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v_user uuid;
BEGIN
  UPDATE app.mfa_reset_requests SET closed_at = now(), outcome = 'cancelled'
  WHERE cancel_hash = sha256(p_token) AND closed_at IS NULL RETURNING user_id INTO v_user;
  IF v_user IS NULL THEN
    RETURN false;
  END IF;
  PERFORM app_private.log_security(v_user, NULL, 'mfa_reset_cancelled');
  RETURN true;
END $$;

-- يطبّق طلب الإعادة النافذ قبل سؤاله عن MFA.
CREATE FUNCTION app.auth_complete(p_email text, p_derived bytea, p_account_key bytea, p_ip_key bytea, p_device bytea,
  p_session_hash bytea, p_device_hash bytea, p_label text,
  OUT ok boolean, OUT mfa_required boolean, OUT user_id uuid, OUT session_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_user uuid := app_private.identity_user(p_email);
  v_status text;
  v_verifier bytea;
BEGIN
  SELECT u.status, c.verifier INTO v_status, v_verifier
  FROM app.users u JOIN app.password_credentials c ON c.user_id = u.id WHERE u.id = v_user;
  ok := coalesce(v_status = 'active' AND octet_length(p_derived) = 32 AND sha256(p_derived) = v_verifier, false);
  -- لا كتابة هنا عند الفشل: كتابة للموجود دون غيره فرق زمن يكشفه (auth_note_failure بعد الرد).
  IF NOT ok THEN
    RETURN;
  END IF;
  -- العنوان قبل الحساب دائماً كما في auth_reserve: ترتيب معاكس = deadlock.
  UPDATE app.auth_throttle SET failures = greatest(0, failures - 1) WHERE kind = 'ip' AND key_hash = p_ip_key;
  -- يُعاد العدّاد المستعمل وحده: دخول صاحب المتصفح المعروف لا يمحو عدّاد من يهاجم حسابه.
  IF app_private.device_user(p_device) = v_user THEN
    DELETE FROM app.auth_throttle WHERE kind = 'device' AND key_hash = sha256(p_device);
  ELSE
    DELETE FROM app.auth_throttle WHERE kind = 'account' AND key_hash = p_account_key;
  END IF;
  PERFORM app_private.apply_mfa_reset(v_user);
  user_id := v_user;
  mfa_required := app_private.mfa_enrolled(v_user);
  session_id := app_private.open_session(v_user, p_session_hash, p_label, mfa_required);
  IF mfa_required THEN
    PERFORM app_private.log_security(v_user, session_id, 'login_password_ok');
  ELSE
    IF app_private.device_user(p_device) IS DISTINCT FROM v_user THEN
      PERFORM app_private.remember_device(v_user, p_device_hash);
    END IF;
    PERFORM app_private.log_security(v_user, session_id, 'login');
  END IF;
END $$;

GRANT EXECUTE ON FUNCTION app.mfa_secret(bytea), app.mfa_attempt(bytea), app.mfa_login(bytea, bigint, bytea, bytea),
  app.mfa_login_recovery(bytea, bytea, bytea, bytea), app.mfa_begin(bytea, bytea, integer), app.mfa_confirm(bytea, bigint, bytea[], bytea),
  app.mfa_new_codes(bytea, bytea[]), app.mfa_disable(bytea), app.mfa_reencrypt(bytea, bytea, bytea, integer),
  app.mfa_reset_request(bytea, bytea, bytea), app.mfa_reset_confirm(bytea), app.mfa_reset_cancel(bytea) TO qayd_app;
GRANT EXECUTE ON FUNCTION app.auth_complete(text, bytea, bytea, bytea, bytea, bytea, bytea, text) TO qayd_app;
