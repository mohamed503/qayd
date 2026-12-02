-- الأجهزة وPIN الموظف (R2-06 §4–5، R2-01 §4، R3-05 §2 و§4).
-- الأبواب هنا لجهاز بلا جلسة مستخدم (دوال qayd_auth)؛ أوامر المدير في 0023 من run_command وحده.
SET LOCAL ROLE qayd_owner;

-- عدّادا الجهاز: أخطاء PIN على الجهاز، ومحاولات التسجيل بالرمز لكل عنوان.
ALTER TABLE app.auth_throttle DROP CONSTRAINT auth_throttle_kind_check;
ALTER TABLE app.auth_throttle ADD CONSTRAINT auth_throttle_kind_check
  CHECK (kind IN ('account', 'device', 'ip', 'mfa', 'reauth', 'mail_to', 'mail_ip', 'pin_device', 'enroll_ip'));

-- رمز مرة واحدة 15 دقيقة، والاسم يضعه المدير لا الجهاز.
CREATE TABLE app.device_enrollments (
  id         uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  label      text NOT NULL CHECK (label = btrim(label) AND char_length(label) BETWEEN 1 AND 80),
  issued_by  uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at    timestamptz,
  UNIQUE (company_id, id),
  CHECK (expires_at <= created_at + interval '15 minutes')
);
CREATE INDEX device_enrollments_company_idx ON app.device_enrollments (company_id, created_at);

-- offline_until وdevice_seq مع R9 (لا عمود بلا مستعمل).
CREATE TABLE app.devices (
  id            uuid PRIMARY KEY,
  company_id    uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  enrollment_id uuid NOT NULL,
  label         text NOT NULL CHECK (label = btrim(label) AND char_length(label) BETWEEN 1 AND 80),
  -- SPKI DER لمفتاح P-256 غير مضغوط: 91 بايتاً دائماً.
  public_key    bytea NOT NULL CHECK (octet_length(public_key) = 91),
  key_hash      bytea NOT NULL CHECK (octet_length(key_hash) = 32),
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'suspended', 'revoked')),
  approved_by   uuid,
  approved_at   timestamptz,
  version       integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, enrollment_id),
  UNIQUE (company_id, key_hash),
  FOREIGN KEY (company_id, enrollment_id) REFERENCES app.device_enrollments (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK (key_hash = sha256(public_key)),
  CHECK ((approved_at IS NULL) = (approved_by IS NULL)),
  CHECK (status = 'pending' OR approved_at IS NOT NULL OR status = 'revoked')
);
CREATE INDEX devices_list_idx ON app.devices (company_id, status, id);

-- مفتوح واحد لكل جهاز ولكل نقطة بيع؛ epoch يزيد لكل جهاز ولا يعود.
CREATE TABLE app.device_assignments (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL,
  device_id   uuid NOT NULL,
  register_id uuid NOT NULL,
  epoch       integer NOT NULL CHECK (epoch > 0),
  started_at  timestamptz NOT NULL DEFAULT now(),
  started_by  uuid NOT NULL,
  ended_at    timestamptz,
  ended_by    uuid,
  FOREIGN KEY (company_id, device_id) REFERENCES app.devices (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, register_id) REFERENCES app.pos_registers (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  UNIQUE (device_id, epoch),
  CHECK ((ended_at IS NULL) = (ended_by IS NULL)),
  CHECK (ended_at IS NULL OR ended_at >= started_at)
);
CREATE UNIQUE INDEX device_assignments_open_device ON app.device_assignments (device_id) WHERE ended_at IS NULL;
CREATE UNIQUE INDEX device_assignments_open_register ON app.device_assignments (register_id) WHERE ended_at IS NULL;
CREATE INDEX device_assignments_device_idx ON app.device_assignments (company_id, device_id, epoch);
CREATE INDEX device_assignments_register_idx ON app.device_assignments (company_id, register_id);

-- جلسة حية واحدة لكل جهاز؛ تُجدَّد بتوقيع المفتاح، فهي قصيرة.
CREATE TABLE app.device_sessions (
  id           uuid PRIMARY KEY,
  company_id   uuid NOT NULL,
  device_id    uuid NOT NULL,
  token_hash   bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  revoked_at   timestamptz,
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, device_id) REFERENCES app.devices (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK (expires_at <= created_at + interval '24 hours')
);
CREATE UNIQUE INDEX device_sessions_live ON app.device_sessions (device_id) WHERE revoked_at IS NULL;
CREATE INDEX device_sessions_device_idx ON app.device_sessions (company_id, device_id);

-- تحدٍّ دقيقتين يُستهلك مرة. يضيع مع انهيار القاعدة، وهذا مقبول.
CREATE UNLOGGED TABLE app.device_challenges (
  nonce      bytea PRIMARY KEY CHECK (octet_length(nonce) = 32),
  company_id uuid NOT NULL,
  device_id  uuid NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX device_challenges_device_idx ON app.device_challenges (device_id, expires_at);

-- بمعاملات كلمة المرور نفسها. attempts: محاولات محجوزة منذ آخر نجاح؛ pending: لم يُجب عنها بعد.
CREATE TABLE app.member_pins (
  company_id    uuid NOT NULL,
  membership_id uuid NOT NULL,
  salt          bytea NOT NULL CHECK (octet_length(salt) = 16),
  memory_kib    integer NOT NULL CHECK (memory_kib BETWEEN 64 AND 1048576),
  passes        smallint NOT NULL CHECK (passes BETWEEN 1 AND 20),
  parallelism   smallint NOT NULL CHECK (parallelism BETWEEN 1 AND 16),
  pepper_kid    smallint NOT NULL CHECK (pepper_kid > 0),
  verifier      bytea NOT NULL CHECK (octet_length(verifier) = 32),
  attempts      smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  pending       smallint NOT NULL DEFAULT 0 CHECK (pending BETWEEN 0 AND attempts),
  locked_at     timestamptz,
  set_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, membership_id),
  FOREIGN KEY (company_id, membership_id) REFERENCES app.company_memberships (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK (locked_at IS NULL OR attempts = 5)
);

-- الكاشير على الجهاز: واحد حي لكل جهاز، خمول قصير.
CREATE TABLE app.operator_sessions (
  id                uuid PRIMARY KEY,
  company_id        uuid NOT NULL,
  device_session_id uuid NOT NULL,
  device_id         uuid NOT NULL,
  register_id       uuid NOT NULL,
  membership_id     uuid NOT NULL,
  user_id           uuid NOT NULL,
  token_hash        bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  created_at        timestamptz NOT NULL DEFAULT now(),
  last_seen_at      timestamptz NOT NULL DEFAULT now(),
  expires_at        timestamptz NOT NULL,
  ended_at          timestamptz,
  end_reason        text CHECK (end_reason IN ('logout', 'switched', 'device', 'reassigned', 'membership', 'pin', 'restore')),
  FOREIGN KEY (company_id, device_session_id) REFERENCES app.device_sessions (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, membership_id) REFERENCES app.company_memberships (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK ((ended_at IS NULL) = (end_reason IS NULL)),
  CHECK (expires_at <= created_at + interval '12 hours')
);
CREATE UNIQUE INDEX operator_sessions_live ON app.operator_sessions (device_id) WHERE ended_at IS NULL;
CREATE INDEX operator_sessions_device_session_idx ON app.operator_sessions (company_id, device_session_id);
CREATE INDEX operator_sessions_membership_idx ON app.operator_sessions (company_id, membership_id);

-- انتقالات الحالة: الملغى نهائي، والمعلّق لا يُوقف.
CREATE FUNCTION app_private.guard_device_status() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'pending' AND NEW.status IN ('active', 'revoked'))
    OR (OLD.status = 'active' AND NEW.status IN ('suspended', 'revoked'))
    OR (OLD.status = 'suspended' AND NEW.status IN ('active', 'revoked'))) THEN
    RAISE EXCEPTION 'device status % -> %', OLD.status, NEW.status USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.devices FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.devices FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('id', 'company_id', 'enrollment_id', 'public_key', 'key_hash', 'created_at');
CREATE TRIGGER t30_status BEFORE UPDATE OF status ON app.devices FOR EACH ROW EXECUTE FUNCTION app_private.guard_device_status();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.device_assignments FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('id', 'company_id', 'device_id', 'register_id', 'epoch', 'started_at', 'started_by');
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.operator_sessions FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('id', 'company_id', 'device_session_id', 'device_id', 'register_id', 'membership_id', 'user_id', 'token_hash', 'created_at');

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['device_enrollments','devices','device_assignments','device_sessions','device_challenges','member_pins','operator_sessions'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY auth_access ON app.%I FOR ALL TO qayd_auth USING (true) WITH CHECK (true)', t);
  END LOOP;
  -- التحدي للجهاز وحده؛ والباقي تكتبه أوامر المدير في سياق شركته.
  FOREACH t IN ARRAY ARRAY['device_enrollments','devices','device_assignments','device_sessions','member_pins','operator_sessions'] LOOP
    EXECUTE format('CREATE POLICY tenant ON app.%I FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()))', t);
  END LOOP;
END $$;
GRANT SELECT, UPDATE ON app.device_enrollments TO qayd_auth;
GRANT SELECT, INSERT, UPDATE ON app.devices, app.device_sessions, app.operator_sessions, app.member_pins TO qayd_auth;
GRANT DELETE ON app.member_pins TO qayd_auth;
GRANT SELECT ON app.device_assignments TO qayd_auth;
GRANT SELECT, INSERT, DELETE ON app.device_challenges TO qayd_auth;
GRANT DELETE ON app.device_enrollments, app.device_sessions, app.operator_sessions TO qayd_auth;

-- القرار نفسه (بلا MFA: pos.sell عادي الخطورة) لمن يدخل بالـPIN.
SET LOCAL ROLE qayd_authz;
GRANT EXECUTE ON FUNCTION app_private.decide(uuid, uuid, uuid, text, uuid, uuid, uuid, uuid[], boolean) TO qayd_auth;

SET LOCAL ROLE qayd_auth;

-- الجهاز الحي من رمز جلسته: معتمد، وشركته فعالة، ونقطة بيعه إن رُبط.
CREATE FUNCTION app_private.live_device(p_token bytea, OUT session_id uuid, OUT device_id uuid, OUT company_id uuid, OUT register_id uuid, OUT label text)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  SELECT s.id, d.id, d.company_id, a.register_id, d.label INTO session_id, device_id, company_id, register_id, label
  FROM app.device_sessions s
  JOIN app.devices d ON d.company_id = s.company_id AND d.id = s.device_id AND d.status = 'active'
  JOIN app.companies c ON c.id = d.company_id AND c.status = 'active'
  LEFT JOIN app.device_assignments a ON a.company_id = d.company_id AND a.device_id = d.id AND a.ended_at IS NULL
  WHERE octet_length(p_token) = 32 AND s.token_hash = sha256(p_token)
    AND s.revoked_at IS NULL AND s.expires_at > now() AND s.last_seen_at > now() - interval '12 hours';
END $$;

-- عضو يصلح مشغّلاً هنا الآن: عضوية فعالة ومستخدم فعال وpos.sell على نقطة بيع الجهاز نفسها.
CREATE FUNCTION app_private.operator_allowed(p_company uuid, p_register uuid, p_membership uuid) RETURNS uuid
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v_user uuid;
BEGIN
  SELECT m.user_id INTO v_user FROM app.company_memberships m JOIN app.users u ON u.id = m.user_id AND u.status = 'active'
  WHERE m.company_id = p_company AND m.id = p_membership AND m.status = 'active';
  IF v_user IS NULL OR p_register IS NULL
     OR app_private.decide(p_company, v_user, NULL, 'pos.sell', NULL, NULL, p_register, NULL, false) <> 'ok' THEN
    RETURN NULL;
  END IF;
  RETURN v_user;
END $$;

CREATE FUNCTION app_private.end_operators(p_company uuid, p_device uuid, p_membership uuid, p_reason text) RETURNS integer
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE n integer;
BEGIN
  UPDATE app.operator_sessions o SET ended_at = now(), end_reason = p_reason
  WHERE o.company_id = p_company AND o.ended_at IS NULL
    AND (p_device IS NULL OR o.device_id = p_device) AND (p_membership IS NULL OR o.membership_id = p_membership);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- التسجيل بالرمز: الجهاز ينتظر الاعتماد. رمز خاطئ أو مستعمل أو منتهٍ = جواب واحد.
CREATE FUNCTION app.device_enroll(p_code_hash bytea, p_public_key bytea, p_ip_key bytea, OUT device_id uuid, OUT company_id uuid, OUT wait_s integer, OUT duplicate boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE e app.device_enrollments;
BEGIN
  wait_s := app_private.window_hit('enroll_ip', p_ip_key, 10, interval '15 minutes');
  IF wait_s > 0 THEN
    RETURN;
  END IF;
  SELECT x.* INTO e FROM app.device_enrollments x JOIN app.companies c ON c.id = x.company_id AND c.status = 'active'
  WHERE octet_length(p_code_hash) = 32 AND x.token_hash = p_code_hash AND x.used_at IS NULL AND x.expires_at > now()
  FOR UPDATE OF x;
  IF e.id IS NULL THEN
    RETURN;
  END IF;
  -- المفتاح نفسه مسجل: الجهاز موجود فعلاً؛ الرمز يبقى لجهاز آخر.
  duplicate := EXISTS (SELECT 1 FROM app.devices d WHERE d.company_id = e.company_id AND d.key_hash = sha256(p_public_key));
  IF duplicate THEN
    RETURN;
  END IF;
  UPDATE app.device_enrollments SET used_at = now() WHERE id = e.id;
  device_id := app_private.new_id();
  company_id := e.company_id;
  INSERT INTO app.devices (id, company_id, enrollment_id, label, public_key, key_hash)
  VALUES (device_id, e.company_id, e.id, e.label, p_public_key, sha256(p_public_key));
  -- الفاعل: من أصدر الرمز (الجهاز لا هوية له قبل الاعتماد).
  PERFORM app_private.record_company_event(e.company_id, e.issued_by, 'device_enrolled', device_id);
END $$;

-- تحدٍّ لجهاز معتمد فقط، بسقف 10 حية لكل جهاز (لا يُغرق ولا يُطفئ تحدي الجهاز الحقيقي).
CREATE FUNCTION app.device_challenge(p_company uuid, p_device uuid, p_nonce bytea) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF octet_length(p_nonce) <> 32 OR NOT EXISTS (SELECT 1 FROM app.devices d JOIN app.companies c ON c.id = d.company_id AND c.status = 'active'
       WHERE d.company_id = p_company AND d.id = p_device AND d.status = 'active') THEN
    RETURN false;
  END IF;
  DELETE FROM app.device_challenges x WHERE x.device_id = p_device AND x.expires_at <= now();
  IF (SELECT count(*) FROM app.device_challenges x WHERE x.device_id = p_device) >= 10 THEN
    RETURN false;
  END IF;
  INSERT INTO app.device_challenges (nonce, company_id, device_id, expires_at) VALUES (p_nonce, p_company, p_device, now() + interval '2 minutes');
  RETURN true;
END $$;

-- المفتاح العام لتحدٍّ حي: الخادم يتحقق من التوقيع ثم يفتح الجلسة بالتحدي نفسه.
CREATE FUNCTION app.device_key(p_company uuid, p_device uuid, p_nonce bytea) RETURNS bytea
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT d.public_key FROM app.device_challenges x
  JOIN app.devices d ON d.company_id = x.company_id AND d.id = x.device_id AND d.status = 'active'
  WHERE x.nonce = p_nonce AND x.company_id = p_company AND x.device_id = p_device AND x.expires_at > now()
$$;

CREATE FUNCTION app.device_open_session(p_company uuid, p_device uuid, p_nonce bytea, p_token_hash bytea) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v uuid := app_private.new_id();
  v_old uuid;
BEGIN
  -- الاستهلاك أولاً: التحدي نفسه لا يفتح جلستين ولو تزامنا.
  DELETE FROM app.device_challenges x WHERE x.nonce = p_nonce AND x.company_id = p_company AND x.device_id = p_device AND x.expires_at > now();
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  -- قفل الجهاز: الإيقاف المتزامن إما قبل الفتح (فلا جلسة) أو بعده (فيُبطلها).
  PERFORM 1 FROM app.devices d JOIN app.companies c ON c.id = d.company_id AND c.status = 'active'
  WHERE d.company_id = p_company AND d.id = p_device AND d.status = 'active' FOR UPDATE OF d;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  FOR v_old IN UPDATE app.device_sessions s SET revoked_at = now() WHERE s.device_id = p_device AND s.revoked_at IS NULL RETURNING s.id LOOP
    UPDATE app.operator_sessions o SET ended_at = now(), end_reason = 'device' WHERE o.device_session_id = v_old AND o.ended_at IS NULL;
  END LOOP;
  INSERT INTO app.device_sessions (id, company_id, device_id, token_hash, expires_at) VALUES (v, p_company, p_device, p_token_hash, now() + interval '24 hours');
  RETURN v;
END $$;

CREATE FUNCTION app.device_logout(p_token bytea) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE d record;
BEGIN
  SELECT * INTO d FROM app_private.live_device(p_token);
  IF d.session_id IS NULL THEN
    RETURN false;
  END IF;
  UPDATE app.operator_sessions o SET ended_at = now(), end_reason = 'device' WHERE o.device_session_id = d.session_id AND o.ended_at IS NULL;
  UPDATE app.device_sessions SET revoked_at = now() WHERE id = d.session_id;
  RETURN true;
END $$;

-- من يظهر على شاشة الجهاز ليختار اسمه.
CREATE FUNCTION app.device_operators(p_token bytea) RETURNS TABLE (membership_id uuid, display_name text, locked boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE d record;
BEGIN
  SELECT * INTO d FROM app_private.live_device(p_token);
  IF d.session_id IS NULL OR d.register_id IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT p.membership_id, u.display_name, p.attempts >= 5
  FROM app.member_pins p
  JOIN app.company_memberships m ON m.company_id = p.company_id AND m.id = p.membership_id
  JOIN app.users u ON u.id = m.user_id
  WHERE p.company_id = d.company_id AND app_private.operator_allowed(d.company_id, d.register_id, p.membership_id) IS NOT NULL
  ORDER BY u.display_name, p.membership_id LIMIT 100;
END $$;

-- المحاولة تُحجز قبل الحساب: لا تتجاوز 5 بين نجاحين ولو تزامنت. state: ok | device | member | no_pin | locked | wait
CREATE FUNCTION app.pin_challenge(p_token bytea, p_membership uuid, OUT state text, OUT wait_s integer,
  OUT salt bytea, OUT p_memory integer, OUT p_passes integer, OUT p_parallelism integer, OUT p_kid integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  d record;
  p app.member_pins;
  f integer;
BEGIN
  SELECT * INTO d FROM app_private.live_device(p_token);
  IF d.session_id IS NULL OR d.register_id IS NULL THEN
    state := 'device';
    RETURN;
  END IF;
  IF app_private.operator_allowed(d.company_id, d.register_id, p_membership) IS NULL THEN
    state := 'member';
    RETURN;
  END IF;
  SELECT x.wait_s, x.failures INTO wait_s, f FROM app_private.backoff_hit('pin_device', sha256(uuid_send(d.device_id))) x;
  IF wait_s > 0 THEN
    state := 'wait';
    RETURN;
  END IF;
  SELECT * INTO p FROM app.member_pins x WHERE x.company_id = d.company_id AND x.membership_id = p_membership FOR UPDATE;
  IF p.membership_id IS NULL THEN
    state := 'no_pin';
    RETURN;
  END IF;
  IF p.locked_at IS NOT NULL OR p.attempts >= 5 THEN
    state := 'locked';
    RETURN;
  END IF;
  UPDATE app.member_pins x SET attempts = p.attempts + 1, pending = p.pending + 1 WHERE x.company_id = p.company_id AND x.membership_id = p.membership_id;
  state := 'ok';
  salt := p.salt;
  p_memory := p.memory_kib;
  p_passes := p.passes;
  p_parallelism := p.parallelism;
  p_kid := p.pepper_kid;
END $$;

-- الجواب يستهلك حجزاً؛ بلا حجز لا مقارنة أصلاً.
CREATE FUNCTION app.pin_complete(p_token bytea, p_membership uuid, p_derived bytea, p_operator_hash bytea, OUT ok boolean, OUT locked boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  d record;
  p app.member_pins;
  v_user uuid;
  v uuid := app_private.new_id();
BEGIN
  ok := false;
  locked := false;
  SELECT * INTO d FROM app_private.live_device(p_token);
  IF d.session_id IS NULL OR d.register_id IS NULL THEN
    RETURN;
  END IF;
  -- ترتيب الأقفال كما في pin_challenge: عدّاد الجهاز ثم PIN العضو.
  PERFORM 1 FROM app.auth_throttle t WHERE t.kind = 'pin_device' AND t.key_hash = sha256(uuid_send(d.device_id)) FOR UPDATE;
  SELECT * INTO p FROM app.member_pins x WHERE x.company_id = d.company_id AND x.membership_id = p_membership FOR UPDATE;
  IF p.membership_id IS NULL OR p.pending = 0 THEN
    RETURN;
  END IF;
  v_user := app_private.operator_allowed(d.company_id, d.register_id, p_membership);
  IF v_user IS NOT NULL AND p.locked_at IS NULL AND octet_length(p_derived) = 32 AND sha256(p_derived) = p.verifier THEN
    UPDATE app.member_pins x SET attempts = 0, pending = 0 WHERE x.company_id = p.company_id AND x.membership_id = p.membership_id;
    DELETE FROM app.auth_throttle t WHERE t.kind = 'pin_device' AND t.key_hash = sha256(uuid_send(d.device_id));
    PERFORM app_private.end_operators(d.company_id, d.device_id, NULL, 'switched');
    INSERT INTO app.operator_sessions (id, company_id, device_session_id, device_id, register_id, membership_id, user_id, token_hash, expires_at)
    VALUES (v, d.company_id, d.session_id, d.device_id, d.register_id, p_membership, v_user, p_operator_hash, now() + interval '12 hours');
    PERFORM app_private.record_company_event(d.company_id, v_user, 'operator_signed_in', v);
    ok := true;
    RETURN;
  END IF;
  UPDATE app.member_pins x SET pending = p.pending - 1,
    locked_at = CASE WHEN p.attempts >= 5 AND p.pending = 1 THEN now() ELSE x.locked_at END
  WHERE x.company_id = p.company_id AND x.membership_id = p.membership_id
  RETURNING x.locked_at IS NOT NULL INTO locked;
  IF locked AND p.locked_at IS NULL THEN
    PERFORM app_private.record_company_event(d.company_id, (SELECT m.user_id FROM app.company_memberships m WHERE m.company_id = d.company_id AND m.id = p_membership), 'pin_locked', p_membership);
  END IF;
END $$;

-- المشغّل الحي: جلسة الجهاز نفسها، خمول 15 دقيقة، والعضو ما زال يصلح هنا (السحب يسري في الطلب التالي).
CREATE FUNCTION app_private.live_operator(p_device_session uuid, p_company uuid, p_register uuid, p_token bytea,
  OUT session_id uuid, OUT membership_id uuid, OUT user_id uuid)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  SELECT o.id, o.membership_id, o.user_id INTO session_id, membership_id, user_id FROM app.operator_sessions o
  WHERE octet_length(p_token) = 32 AND o.token_hash = sha256(p_token) AND o.device_session_id = p_device_session AND o.register_id = p_register
    AND o.ended_at IS NULL AND o.expires_at > now() AND o.last_seen_at > now() - interval '15 minutes';
  IF session_id IS NOT NULL AND app_private.operator_allowed(p_company, p_register, membership_id) IS DISTINCT FROM user_id THEN
    session_id := NULL;
    membership_id := NULL;
    user_id := NULL;
  END IF;
END $$;

CREATE FUNCTION app.device_me(p_token bytea, p_operator bytea,
  OUT device_id uuid, OUT company_id uuid, OUT register_id uuid, OUT label text, OUT operator_membership uuid, OUT operator_name text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  d record;
  o record;
BEGIN
  SELECT * INTO d FROM app_private.live_device(p_token);
  IF d.session_id IS NULL THEN
    RETURN;
  END IF;
  UPDATE app.device_sessions s SET last_seen_at = now() WHERE s.id = d.session_id AND s.last_seen_at < now() - interval '5 minutes';
  device_id := d.device_id;
  company_id := d.company_id;
  register_id := d.register_id;
  label := d.label;
  IF p_operator IS NULL OR d.register_id IS NULL THEN
    RETURN;
  END IF;
  SELECT * INTO o FROM app_private.live_operator(d.session_id, d.company_id, d.register_id, p_operator);
  IF o.session_id IS NOT NULL THEN
    UPDATE app.operator_sessions x SET last_seen_at = now() WHERE x.id = o.session_id;
    operator_membership := o.membership_id;
    operator_name := (SELECT u.display_name FROM app.users u WHERE u.id = o.user_id);
  END IF;
END $$;

CREATE FUNCTION app.pin_logout(p_token bytea, p_operator bytea) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  d record;
  v uuid;
  v_user uuid;
BEGIN
  SELECT * INTO d FROM app_private.live_device(p_token);
  UPDATE app.operator_sessions o SET ended_at = now(), end_reason = 'logout'
  WHERE d.session_id IS NOT NULL AND octet_length(p_operator) = 32 AND o.token_hash = sha256(p_operator) AND o.device_session_id = d.session_id AND o.ended_at IS NULL
  RETURNING o.id, o.user_id INTO v, v_user;
  IF v IS NULL THEN
    RETURN false;
  END IF;
  PERFORM app_private.record_company_event(d.company_id, v_user, 'operator_signed_out', v);
  RETURN true;
END $$;

-- إيقاف موظف أو إنهاؤه (R2-06 §10): PIN يُمسح وجلساته على الأجهزة تنتهي، من أي باب جاء التغيير.
CREATE FUNCTION app_private.membership_left() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  DELETE FROM app.member_pins p WHERE p.company_id = NEW.company_id AND p.membership_id = NEW.id;
  PERFORM app_private.end_operators(NEW.company_id, NULL, NEW.id, 'membership');
  RETURN NULL;
END $$;
GRANT EXECUTE ON FUNCTION app_private.membership_left() TO qayd_owner;
GRANT EXECUTE ON FUNCTION app_private.end_operators(uuid, uuid, uuid, text) TO qayd_owner;

-- بعد الاستعادة لا يبقى جهاز داخلاً ولا رمز تسجيل صالحاً.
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
  UPDATE app.operator_sessions SET ended_at = now(), end_reason = 'restore' WHERE ended_at IS NULL;
  UPDATE app.device_sessions SET revoked_at = now() WHERE revoked_at IS NULL;
  DELETE FROM app.device_challenges;
  UPDATE app.device_enrollments SET used_at = now() WHERE used_at IS NULL;
  PERFORM app_private.ops_post_restore();
END $$;

CREATE OR REPLACE FUNCTION app_private.purge_auth() RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  DELETE FROM app.auth_throttle WHERE window_start < now() - interval '24 hours';
  DELETE FROM app.email_tokens WHERE expires_at < now() - interval '7 days';
  DELETE FROM app.login_devices WHERE expires_at < now();
  DELETE FROM app.device_challenges WHERE expires_at < now();
  -- الجلسات المنتهية بعد 30 يوماً: التدقيق يحمل دخول المشغّل وخروجه.
  DELETE FROM app.operator_sessions WHERE coalesce(ended_at, expires_at) < now() - interval '30 days';
  DELETE FROM app.device_sessions s WHERE coalesce(s.revoked_at, s.expires_at) < now() - interval '30 days'
    AND NOT EXISTS (SELECT 1 FROM app.operator_sessions o WHERE o.company_id = s.company_id AND o.device_session_id = s.id);
END $$;

GRANT EXECUTE ON FUNCTION app.device_enroll(bytea, bytea, bytea), app.device_challenge(uuid, uuid, bytea), app.device_key(uuid, uuid, bytea),
  app.device_open_session(uuid, uuid, bytea, bytea), app.device_logout(bytea), app.device_operators(bytea),
  app.pin_challenge(bytea, uuid), app.pin_complete(bytea, uuid, bytea, bytea), app.device_me(bytea, bytea), app.pin_logout(bytea, bytea) TO qayd_app;

SET LOCAL ROLE qayd_owner;
CREATE TRIGGER t60_pins AFTER UPDATE OF status ON app.company_memberships FOR EACH ROW
  WHEN (NEW.status <> 'active' AND OLD.status = 'active') EXECUTE FUNCTION app_private.membership_left();
