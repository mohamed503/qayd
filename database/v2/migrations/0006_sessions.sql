-- الجلسات والدخول والحدود (R3-02 §5–7).
SET LOCAL ROLE qayd_owner;

CREATE TABLE app.sessions (
  id           uuid PRIMARY KEY,
  user_id      uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  token_hash   bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  pending_mfa  boolean NOT NULL,
  mfa_attempts smallint NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  revoked_at   timestamptz,
  revoke_reason text,
  reauth_at    timestamptz,
  mfa_at       timestamptz,
  client_label text CHECK (char_length(client_label) <= 80),
  CHECK (expires_at <= created_at + interval '7 days'),
  CHECK ((revoked_at IS NULL) = (revoke_reason IS NULL)),
  CHECK (NOT (pending_mfa AND mfa_at IS NOT NULL))
);
CREATE INDEX sessions_user_live_idx ON app.sessions (user_id, created_at) WHERE revoked_at IS NULL;
CREATE INDEX sessions_user_idx ON app.sessions (user_id);

CREATE TABLE app.login_devices (
  id           uuid PRIMARY KEY,
  user_id      uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  token_hash   bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL
);
CREATE INDEX login_devices_user_idx ON app.login_devices (user_id);

-- عدادات مؤقتة: تضيع عند انهيار القاعدة، وهذا مقبول.
CREATE UNLOGGED TABLE app.auth_throttle (
  kind            text NOT NULL CHECK (kind IN ('account', 'device', 'ip', 'mfa', 'reauth', 'mail_to', 'mail_ip')),
  key_hash        bytea NOT NULL CHECK (octet_length(key_hash) = 32),
  failures        integer NOT NULL,
  window_start    timestamptz NOT NULL,
  next_allowed_at timestamptz NOT NULL,
  alerted_at      timestamptz,
  PRIMARY KEY (kind, key_hash)
);
CREATE INDEX auth_throttle_window_idx ON app.auth_throttle (window_start);

CREATE TABLE app.security_events (
  id         uuid PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  session_id uuid REFERENCES app.sessions (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  kind       text NOT NULL CHECK (kind ~ '^[a-z_]{3,40}$'),
  at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX security_events_user_idx ON app.security_events (user_id, at, id);
CREATE INDEX security_events_session_idx ON app.security_events (session_id) WHERE session_id IS NOT NULL;

-- تعريف «حية» الوحيد: يستعمله عقد السياق ودوال الدخول.
CREATE FUNCTION app_private.session_live(p_revoked timestamptz, p_expires timestamptz, p_seen timestamptz) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT p_revoked IS NULL AND p_expires > now() AND p_seen > now() - interval '12 hours'
$$;
GRANT EXECUTE ON FUNCTION app_private.session_live(timestamptz, timestamptz, timestamptz) TO qayd_auth, qayd_context;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['users','user_identities','password_credentials','email_tokens','sessions','login_devices','auth_throttle','security_events'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY auth_only ON app.%I FOR ALL TO qayd_auth USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON app.users, app.user_identities, app.password_credentials, app.sessions, app.email_tokens TO qayd_auth;
GRANT DELETE ON app.sessions, app.email_tokens TO qayd_auth;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.login_devices, app.auth_throttle TO qayd_auth;
GRANT SELECT, INSERT ON app.security_events TO qayd_auth;

SET LOCAL ROLE qayd_auth;

CREATE FUNCTION app_private.log_security(p_user uuid, p_session uuid, p_kind text) RETURNS void
LANGUAGE sql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
  INSERT INTO app.security_events (id, user_id, session_id, kind) VALUES (app_private.new_id(), p_user, p_session, p_kind)
$$;

-- عدّ قبل العمل (لا بعده): 100 طلب متزامن لا تمر قبل أول عدّ. يعيد ثواني الانتظار، 0 = مسموح.
CREATE FUNCTION app_private.backoff_hit(p_kind text, p_key bytea, OUT wait_s integer, OUT failures integer)
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  r app.auth_throttle;
  v_now timestamptz := clock_timestamp();
BEGIN
  -- نجاح متزامن قد يحذف الصف بين الخطوتين: بلا إعادة تمر المحاولة بلا عدّ.
  LOOP
    INSERT INTO app.auth_throttle (kind, key_hash, failures, window_start, next_allowed_at)
    VALUES (p_kind, p_key, 0, v_now, v_now) ON CONFLICT DO NOTHING;
    SELECT * INTO r FROM app.auth_throttle t WHERE t.kind = p_kind AND t.key_hash = p_key FOR UPDATE;
    EXIT WHEN FOUND;
  END LOOP;
  v_now := clock_timestamp();
  IF r.window_start < v_now - interval '24 hours' THEN
    r.failures := 0;
    r.window_start := v_now;
    r.next_allowed_at := v_now;
  END IF;
  IF r.next_allowed_at > v_now THEN
    wait_s := ceil(extract(epoch FROM r.next_allowed_at - v_now));
    failures := r.failures;
    RETURN;
  END IF;
  failures := r.failures + 1;
  UPDATE app.auth_throttle t SET failures = r.failures + 1, window_start = r.window_start,
    next_allowed_at = CASE WHEN r.failures + 1 < 5 THEN v_now
      ELSE v_now + make_interval(secs => least(60, 2 ^ least(r.failures + 1 - 5, 10))) END
  WHERE t.kind = p_kind AND t.key_hash = p_key;
  wait_s := 0;
END $$;

-- نافذة ثابتة بسقف.
CREATE FUNCTION app_private.window_hit(p_kind text, p_key bytea, p_limit integer, p_window interval) RETURNS integer
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  r app.auth_throttle;
  v_now timestamptz := clock_timestamp();
BEGIN
  -- نجاح متزامن قد يحذف الصف بين الخطوتين: بلا إعادة تمر المحاولة بلا عدّ.
  LOOP
    INSERT INTO app.auth_throttle (kind, key_hash, failures, window_start, next_allowed_at)
    VALUES (p_kind, p_key, 0, v_now, v_now) ON CONFLICT DO NOTHING;
    SELECT * INTO r FROM app.auth_throttle t WHERE t.kind = p_kind AND t.key_hash = p_key FOR UPDATE;
    EXIT WHEN FOUND;
  END LOOP;
  v_now := clock_timestamp();
  IF r.window_start < v_now - p_window THEN
    UPDATE app.auth_throttle t SET failures = 1, window_start = v_now WHERE t.kind = p_kind AND t.key_hash = p_key;
    RETURN 0;
  END IF;
  IF r.failures >= p_limit THEN
    RETURN greatest(1, ceil(extract(epoch FROM r.window_start + p_window - v_now)));
  END IF;
  UPDATE app.auth_throttle t SET failures = r.failures + 1 WHERE t.kind = p_kind AND t.key_hash = p_key;
  RETURN 0;
END $$;

CREATE FUNCTION app_private.device_user(p_device bytea) RETURNS uuid
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT d.user_id FROM app.login_devices d WHERE octet_length(p_device) = 32 AND d.token_hash = sha256(p_device) AND d.expires_at > now()
$$;

CREATE FUNCTION app_private.identity_user(p_email text) RETURNS uuid
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT i.user_id FROM app.user_identities i WHERE i.provider = 'email' AND i.subject = p_email
$$;

-- حجز محاولة للعنوان ثم للحساب (أو للمتصفح المعروف بعدّاده الخاص).
CREATE FUNCTION app.auth_reserve(p_email text, p_account_key bytea, p_ip_key bytea, p_device bytea,
  OUT wait_s integer, OUT alert boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_user uuid := app_private.identity_user(p_email);
  v_known boolean := app_private.device_user(p_device) = v_user;
  v_failures integer;
BEGIN
  alert := false;
  wait_s := app_private.window_hit('ip', p_ip_key, 100, interval '10 minutes');
  IF wait_s > 0 THEN
    RETURN;
  END IF;
  IF v_known THEN
    SELECT b.wait_s, b.failures INTO wait_s, v_failures FROM app_private.backoff_hit('device', sha256(p_device)) b;
    RETURN;
  END IF;
  SELECT b.wait_s, b.failures INTO wait_s, v_failures FROM app_private.backoff_hit('account', p_account_key) b;
  IF wait_s = 0 AND v_failures >= 20 AND v_user IS NOT NULL THEN
    UPDATE app.auth_throttle SET alerted_at = clock_timestamp()
    WHERE kind = 'account' AND key_hash = p_account_key
      AND (alerted_at IS NULL OR alerted_at < clock_timestamp() - interval '24 hours');
    alert := FOUND;
    IF alert THEN
      PERFORM app_private.log_security(v_user, NULL, 'login_attack_alert');
    END IF;
  END IF;
END $$;

-- البريد المجهول يعيد الملح الوهمي بالشكل نفسه. لا verifier هنا.
CREATE FUNCTION app.auth_challenge(p_email text, p_fake_salt bytea, p_fake_legacy text,
  INOUT p_memory integer, INOUT p_passes integer, INOUT p_parallelism integer, INOUT p_kid integer,
  OUT scheme text, OUT salt bytea, OUT legacy_salt text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE r app.password_credentials;
BEGIN
  SELECT c.* INTO r FROM app.password_credentials c WHERE c.user_id = app_private.identity_user(p_email);
  IF r.user_id IS NULL THEN
    scheme := 'argon2id';
    salt := p_fake_salt;
  ELSE
    scheme := r.scheme;
    salt := r.salt;
    p_memory := r.memory_kib;
    p_passes := r.passes;
    p_parallelism := r.parallelism;
    p_kid := r.pepper_kid;
  END IF;
  -- ما دام حساب قديم موجوداً تُحسب الخطوتان للجميع.
  IF EXISTS (SELECT 1 FROM app.password_credentials c WHERE c.scheme = 'scrypt_argon2id') THEN
    legacy_salt := coalesce(r.legacy_salt, p_fake_legacy);
  END IF;
END $$;

-- mfa_enrolled وconsume_totp وauth_complete في 0007 مع جداولها.
CREATE FUNCTION app_private.revoke_sessions(p_user uuid, p_except uuid, p_reason text) RETURNS integer
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE n integer;
BEGIN
  UPDATE app.sessions SET revoked_at = now(), revoke_reason = p_reason
  WHERE user_id = p_user AND revoked_at IS NULL AND id IS DISTINCT FROM p_except;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

CREATE FUNCTION app_private.open_session(p_user uuid, p_token_hash bytea, p_label text, p_pending boolean) RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v_id uuid := app_private.new_id();
BEGIN
  PERFORM 1 FROM app.users WHERE id = p_user FOR UPDATE; -- سقف 20 بلا سباق
  INSERT INTO app.sessions (id, user_id, token_hash, pending_mfa, expires_at, client_label, reauth_at)
  VALUES (v_id, p_user, p_token_hash, p_pending, now() + CASE WHEN p_pending THEN interval '5 minutes' ELSE interval '7 days' END,
          left(p_label, 80), CASE WHEN p_pending THEN NULL ELSE now() END);
  UPDATE app.sessions SET revoked_at = now(), revoke_reason = 'session_limit'
  WHERE id IN (SELECT s.id FROM app.sessions s WHERE s.user_id = p_user AND s.revoked_at IS NULL AND s.id <> v_id
               ORDER BY s.created_at DESC, s.id DESC OFFSET 19);
  RETURN v_id;
END $$;

CREATE FUNCTION app_private.remember_device(p_user uuid, p_device_hash bytea) RETURNS void
LANGUAGE sql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
  INSERT INTO app.login_devices (id, user_id, token_hash, expires_at)
  SELECT app_private.new_id(), p_user, p_device_hash, now() + interval '180 days' WHERE p_device_hash IS NOT NULL
$$;

-- ترقية المعاملات أو النمط القديم أو pepper: تُثبت القديم ثانية، فلا تُستعمل لاستبدال كلمة بلا معرفتها.
CREATE FUNCTION app.auth_rehash(p_email text, p_old bytea, p_salt bytea, p_memory integer, p_passes integer, p_parallelism integer, p_kid integer, p_new bytea)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF octet_length(p_new) IS DISTINCT FROM 32 THEN
    RETURN false;
  END IF;
  UPDATE app.password_credentials SET scheme = 'argon2id', salt = p_salt, legacy_salt = NULL, memory_kib = p_memory,
    passes = p_passes, parallelism = p_parallelism, pepper_kid = p_kid, verifier = sha256(p_new)
  WHERE user_id = app_private.identity_user(p_email) AND verifier = sha256(p_old);
  RETURN FOUND;
END $$;

CREATE FUNCTION app_private.live_session(p_token bytea, p_allow_pending boolean, OUT session_id uuid, OUT user_id uuid, OUT pending boolean, OUT fresh boolean)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  SELECT s.id, s.user_id, s.pending_mfa, coalesce(s.reauth_at > now() - interval '10 minutes', false)
  INTO session_id, user_id, pending, fresh
  FROM app.sessions s JOIN app.users u ON u.id = s.user_id AND u.status = 'active'
  WHERE octet_length(p_token) = 32 AND s.token_hash = sha256(p_token)
    AND app_private.session_live(s.revoked_at, s.expires_at, s.last_seen_at)
    AND (p_allow_pending OR NOT s.pending_mfa);
END $$;

CREATE FUNCTION app.auth_me(p_token bytea, OUT user_id uuid, OUT session_id uuid, OUT display_name text, OUT email text,
  OUT pending boolean, OUT fresh boolean, OUT mfa boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  SELECT l.user_id, l.session_id, l.pending, l.fresh, u.display_name, i.subject, app_private.mfa_enrolled(l.user_id)
  INTO user_id, session_id, pending, fresh, display_name, email, mfa
  FROM app_private.live_session(p_token, true) l
  JOIN app.users u ON u.id = l.user_id
  JOIN app.user_identities i ON i.user_id = u.id AND i.provider = 'email';
END $$;

CREATE FUNCTION app.auth_touch(p_token bytea) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  UPDATE app.sessions s SET last_seen_at = now()
  WHERE s.token_hash = sha256(p_token) AND s.last_seen_at < now() - interval '5 minutes'
    AND app_private.session_live(s.revoked_at, s.expires_at, s.last_seen_at);
  RETURN FOUND;
END $$;

CREATE FUNCTION app.auth_logout(p_token bytea, p_all boolean) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE l record;
BEGIN
  SELECT * INTO l FROM app_private.live_session(p_token, true);
  IF l.session_id IS NULL OR (p_all AND l.pending) THEN
    RETURN false;
  END IF;
  IF p_all THEN
    PERFORM app_private.revoke_sessions(l.user_id, NULL, 'logout_all');
    DELETE FROM app.login_devices WHERE user_id = l.user_id;
    PERFORM app_private.log_security(l.user_id, l.session_id, 'logout_all');
  ELSE
    UPDATE app.sessions SET revoked_at = now(), revoke_reason = 'logout' WHERE id = l.session_id;
    PERFORM app_private.log_security(l.user_id, l.session_id, 'logout');
  END IF;
  RETURN true;
END $$;

CREATE FUNCTION app.auth_sessions(p_token bytea)
RETURNS TABLE (session_id uuid, created_at timestamptz, last_seen_at timestamptz, client_label text, current boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  RETURN QUERY SELECT s.id, s.created_at, s.last_seen_at, s.client_label, s.id = l.session_id
  FROM app_private.live_session(p_token, false) l
  JOIN app.sessions s ON s.user_id = l.user_id AND s.revoked_at IS NULL AND NOT s.pending_mfa
   AND app_private.session_live(s.revoked_at, s.expires_at, s.last_seen_at)
  ORDER BY s.created_at DESC, s.id DESC LIMIT 20;
END $$;

CREATE FUNCTION app.auth_revoke_session(p_token bytea, p_session uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE l record;
BEGIN
  SELECT * INTO l FROM app_private.live_session(p_token, false);
  UPDATE app.sessions SET revoked_at = now(), revoke_reason = 'user'
  WHERE id = p_session AND user_id = l.user_id AND revoked_at IS NULL;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  PERFORM app_private.log_security(l.user_id, p_session, 'session_revoked');
  RETURN true;
END $$;

-- التدوير: الصف نفسه برمز جديد؛ القديم يموت، وتدويران متزامنان ينجح أحدهما.
CREATE FUNCTION app_private.rotate_session(p_token bytea, p_new_hash bytea) RETURNS boolean
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  UPDATE app.sessions SET token_hash = p_new_hash WHERE token_hash = sha256(p_token) AND revoked_at IS NULL;
  RETURN FOUND;
END $$;

-- إعادة المصادقة: p_step خطوة TOTP تحقق منها التطبيق (لمن فعّل MFA).
CREATE FUNCTION app.auth_reauth_reserve(p_token bytea) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  l record;
BEGIN
  SELECT * INTO l FROM app_private.live_session(p_token, false);
  IF l.user_id IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN (SELECT b.wait_s FROM app_private.backoff_hit('reauth', sha256(uuid_send(l.user_id))) b);
END $$;

CREATE FUNCTION app.auth_reauth(p_token bytea, p_derived bytea, p_step bigint, p_new_hash bytea) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE l record;
BEGIN
  SELECT * INTO l FROM app_private.live_session(p_token, false);
  IF l.user_id IS NULL
     OR NOT EXISTS (SELECT 1 FROM app.password_credentials c WHERE c.user_id = l.user_id AND c.verifier = sha256(p_derived))
     OR (app_private.mfa_enrolled(l.user_id) AND NOT app_private.consume_totp(l.user_id, p_step))
     OR NOT app_private.rotate_session(p_token, p_new_hash) THEN
    RETURN false;
  END IF;
  UPDATE app.sessions SET reauth_at = now() WHERE id = l.session_id;
  DELETE FROM app.auth_throttle WHERE kind = 'reauth' AND key_hash = sha256(uuid_send(l.user_id));
  PERFORM app_private.log_security(l.user_id, l.session_id, 'reauth');
  RETURN true;
END $$;

CREATE FUNCTION app_private.store_password(p_user uuid, p_salt bytea, p_memory integer, p_passes integer, p_parallelism integer, p_kid integer, p_derived bytea) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF octet_length(p_derived) IS DISTINCT FROM 32 THEN
    RAISE EXCEPTION 'bad credential' USING ERRCODE = '22023';
  END IF;
  INSERT INTO app.password_credentials AS c (user_id, scheme, salt, memory_kib, passes, parallelism, pepper_kid, verifier)
  VALUES (p_user, 'argon2id', p_salt, p_memory, p_passes, p_parallelism, p_kid, sha256(p_derived))
  ON CONFLICT (user_id) DO UPDATE SET scheme = 'argon2id', salt = excluded.salt, legacy_salt = NULL, memory_kib = excluded.memory_kib,
    passes = excluded.passes, parallelism = excluded.parallelism, pepper_kid = excluded.pepper_kid, verifier = excluded.verifier, changed_at = now();
END $$;

CREATE FUNCTION app.auth_set_password(p_token bytea, p_salt bytea, p_memory integer, p_passes integer, p_parallelism integer, p_kid integer, p_derived bytea, p_new_hash bytea) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE l record;
BEGIN
  SELECT * INTO l FROM app_private.live_session(p_token, false);
  IF l.user_id IS NULL OR NOT l.fresh OR NOT app_private.rotate_session(p_token, p_new_hash) THEN
    RETURN false;
  END IF;
  PERFORM app_private.store_password(l.user_id, p_salt, p_memory, p_passes, p_parallelism, p_kid, p_derived);
  PERFORM app_private.revoke_sessions(l.user_id, l.session_id, 'password_changed');
  DELETE FROM app.login_devices WHERE user_id = l.user_id;
  PERFORM app_private.log_security(l.user_id, l.session_id, 'password_changed');
  RETURN true;
END $$;

-- التسجيل والاستعادة: send ∈ verify, exists, reset, none (للتطبيق وحده؛ الرد الخارجي واحد).
-- الحد المعلن وحده قبل الرد؛ وكل ما يختلف بوجود الحساب يعمل بعده.
CREATE FUNCTION app.auth_mail_gate(p_ip_key bytea) RETURNS integer
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT app_private.window_hit('mail_ip', p_ip_key, 30, interval '1 hour')
$$;

CREATE FUNCTION app.auth_note_failure(p_email text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v_user uuid := app_private.identity_user(p_email);
BEGIN
  IF v_user IS NOT NULL THEN
    PERFORM app_private.log_security(v_user, NULL, 'login_failed');
  END IF;
END $$;

CREATE FUNCTION app.auth_request_email(p_purpose text, p_email text, p_token_hash bytea, p_to_key bytea) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_user uuid := app_private.identity_user(p_email);
  v_active boolean := coalesce((SELECT status = 'active' FROM app.users WHERE id = v_user), false);
  send text;
BEGIN
  -- سقف العنوان البريدي صامت: رد مختلف يكشف أنه مطلوب سابقاً.
  IF app_private.window_hit('mail_to', p_to_key, 5, interval '1 hour') > 0 THEN
    RETURN 'none';
  END IF;
  send := CASE WHEN p_purpose = 'verify' AND v_user IS NULL THEN 'verify'
               WHEN p_purpose = 'verify' AND v_active THEN 'exists'
               WHEN p_purpose = 'reset' AND v_active THEN 'reset'
               ELSE 'none' END;
  IF send NOT IN ('verify', 'reset') THEN
    RETURN send;
  END IF;
  INSERT INTO app.email_tokens AS t (id, token_hash, purpose, user_id, contact, expires_at)
  VALUES (app_private.new_id(), p_token_hash, p_purpose, CASE WHEN send = 'reset' THEN v_user END, p_email,
          now() + CASE WHEN send = 'reset' THEN interval '15 minutes' ELSE interval '24 hours' END)
  ON CONFLICT (purpose, contact) WHERE used_at IS NULL
  DO UPDATE SET token_hash = excluded.token_hash, user_id = excluded.user_id, created_at = now(), expires_at = excluded.expires_at;
  RETURN send;
END $$;

CREATE FUNCTION app.auth_peek_email(p_purpose text, p_token bytea) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT t.contact FROM app.email_tokens t
  WHERE octet_length(p_token) = 32 AND t.token_hash = sha256(p_token) AND t.purpose = p_purpose AND t.used_at IS NULL AND t.expires_at > now()
$$;

CREATE FUNCTION app_private.redeem_email(p_purpose text, p_token bytea, OUT contact text, OUT user_id uuid)
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  UPDATE app.email_tokens t SET used_at = now()
  WHERE octet_length(p_token) = 32 AND t.token_hash = sha256(p_token) AND t.purpose = p_purpose AND t.used_at IS NULL AND t.expires_at > now()
  RETURNING t.contact, t.user_id INTO contact, user_id;
END $$;

CREATE FUNCTION app_private.create_user(p_email text, p_name text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v_user uuid := app_private.new_id();
BEGIN
  INSERT INTO app.users (id, display_name) VALUES (v_user, p_name);
  INSERT INTO app.user_identities (id, user_id, provider, subject, verified_at) VALUES (app_private.new_id(), v_user, 'email', p_email, now());
  RETURN v_user;
END $$;

-- لا مستخدم قبل إثبات البريد. تسجيلان متزامنان: UNIQUE يُفشل أحدهما (23505).
CREATE FUNCTION app.auth_signup(p_token bytea, p_name text, p_salt bytea, p_memory integer, p_passes integer, p_parallelism integer, p_kid integer, p_derived bytea,
  p_session_hash bytea, p_device_hash bytea, p_label text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  e record;
  v_user uuid;
BEGIN
  SELECT * INTO e FROM app_private.redeem_email('verify', p_token);
  IF e.contact IS NULL THEN
    RETURN NULL;
  END IF;
  v_user := app_private.create_user(e.contact, p_name);
  PERFORM app_private.store_password(v_user, p_salt, p_memory, p_passes, p_parallelism, p_kid, p_derived);
  PERFORM app_private.remember_device(v_user, p_device_hash);
  PERFORM app_private.log_security(v_user, app_private.open_session(v_user, p_session_hash, p_label, false), 'signup');
  RETURN v_user;
END $$;

-- الاستعادة تُبطل كل الجلسات والأجهزة وترفع انتظار الحساب، ولا تمس MFA.
CREATE FUNCTION app.auth_reset(p_token bytea, p_salt bytea, p_memory integer, p_passes integer, p_parallelism integer, p_kid integer, p_derived bytea, p_account_key bytea) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE e record;
BEGIN
  SELECT * INTO e FROM app_private.redeem_email('reset', p_token);
  IF e.user_id IS NULL OR NOT EXISTS (SELECT 1 FROM app.users WHERE id = e.user_id AND status = 'active') THEN
    RETURN NULL;
  END IF;
  PERFORM app_private.store_password(e.user_id, p_salt, p_memory, p_passes, p_parallelism, p_kid, p_derived);
  PERFORM app_private.revoke_sessions(e.user_id, NULL, 'password_reset');
  DELETE FROM app.login_devices WHERE user_id = e.user_id;
  DELETE FROM app.auth_throttle WHERE kind = 'account' AND key_hash = p_account_key;
  PERFORM app_private.log_security(e.user_id, NULL, 'password_reset');
  RETURN e.contact;
END $$;

CREATE FUNCTION app_private.purge_auth() RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  DELETE FROM app.auth_throttle WHERE window_start < now() - interval '24 hours';
  DELETE FROM app.email_tokens WHERE expires_at < now() - interval '7 days';
  DELETE FROM app.login_devices WHERE expires_at < now();
END $$;

GRANT EXECUTE ON FUNCTION
  app.auth_reserve(text, bytea, bytea, bytea),
  app.auth_challenge(text, bytea, text, integer, integer, integer, integer),
  app.auth_rehash(text, bytea, bytea, integer, integer, integer, integer, bytea),
  app.auth_me(bytea), app.auth_touch(bytea), app.auth_logout(bytea, boolean), app.auth_sessions(bytea), app.auth_revoke_session(bytea, uuid),
  app.auth_reauth_reserve(bytea), app.auth_reauth(bytea, bytea, bigint, bytea),
  app.auth_set_password(bytea, bytea, integer, integer, integer, integer, bytea, bytea),
  app.auth_mail_gate(bytea), app.auth_note_failure(text), app.auth_request_email(text, text, bytea, bytea), app.auth_peek_email(text, bytea),
  app.auth_signup(bytea, text, bytea, integer, integer, integer, integer, bytea, bytea, bytea, text),
  app.auth_reset(bytea, bytea, integer, integer, integer, integer, bytea, bytea)
TO qayd_app;
