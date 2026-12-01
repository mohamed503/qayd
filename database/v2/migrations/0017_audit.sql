-- التدقيق والختم (R2-03 §8، R3-04). يغلق F44: إدراج فقط، RESTRICT، وخارج الاستيراد.
SET LOCAL ROLE qayd_owner;

-- tx: المعاملة العليا كرقم؛ الختم يقف قبل أقدم معاملة جارية. epoch يزيد بعد كل استعادة (L7).
CREATE TABLE app.audit_events (
  company_id   uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id           uuid NOT NULL,
  operation_id uuid,
  actor_id     uuid NOT NULL,
  session_id   uuid,
  action       text NOT NULL CHECK (action ~ '^[a-z][a-z_]{2,49}$'),
  entity_type  text NOT NULL CHECK (entity_type ~ '^[a-z_]{3,40}$'),
  entity_id    uuid NOT NULL,
  branch_id    uuid,
  reason       text CHECK (char_length(reason) <= 300),
  at           timestamptz NOT NULL DEFAULT now(),
  epoch        integer NOT NULL,
  tx           bigint NOT NULL DEFAULT pg_current_xact_id()::text::bigint,
  PRIMARY KEY (company_id, id)
);
CREATE INDEX audit_events_entity_idx ON app.audit_events (company_id, entity_type, entity_id, id);
CREATE INDEX audit_events_tx_idx ON app.audit_events USING brin (tx) WITH (pages_per_range = 16);

CREATE TABLE app.audit_changes (
  company_id uuid NOT NULL,
  event_id   uuid NOT NULL,
  field      text NOT NULL CHECK (field ~ '^[a-z_]{2,40}$'),
  old_value  jsonb,
  new_value  jsonb,
  masked     boolean NOT NULL DEFAULT false,
  PRIMARY KEY (company_id, event_id, field),
  FOREIGN KEY (company_id, event_id) REFERENCES app.audit_events (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK (NOT masked OR (old_value IS NULL AND new_value IS NULL))
);

CREATE TABLE app.audit_seals (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  seq        integer NOT NULL CHECK (seq > 0),
  epoch      integer NOT NULL,
  from_tx    bigint NOT NULL,
  upto_tx    bigint NOT NULL,
  events     integer NOT NULL CHECK (events > 0),
  prev_hash  bytea NOT NULL CHECK (octet_length(prev_hash) = 32),
  hash       bytea NOT NULL CHECK (octet_length(hash) = 32),
  at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, seq),
  CHECK (from_tx < upto_tx)
);

CREATE TABLE app.audit_state (
  singleton   boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  epoch       integer NOT NULL DEFAULT 1 CHECK (epoch > 0),
  sealed_upto bigint NOT NULL DEFAULT 0,
  seals       bigint NOT NULL DEFAULT 0
);
INSERT INTO app.audit_state DEFAULT VALUES;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['audit_events','audit_changes','audit_seals'] LOOP
    EXECUTE format('CREATE TRIGGER t40_keep BEFORE UPDATE OR DELETE ON app.%I FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete()', t);
    EXECUTE format('CREATE TRIGGER t41_keep BEFORE TRUNCATE ON app.%I FOR EACH STATEMENT EXECUTE FUNCTION app_private.forbid_delete()', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['audit_events','audit_changes','audit_seals','audit_state'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY ops_access ON app.%I FOR ALL TO qayd_ops USING (true) WITH CHECK (true)', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['audit_events','audit_changes'] LOOP
    EXECUTE format('CREATE POLICY tenant ON app.%I FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()))', t);
  END LOOP;
END $$;
-- قبول الدعوة والنقل بلا سياق؛ وقراءة epoch.
CREATE POLICY auth_insert ON app.audit_events FOR INSERT TO qayd_auth WITH CHECK (true);
CREATE POLICY catalog_read ON app.audit_state FOR SELECT TO qayd_owner, qayd_auth USING (true);
GRANT INSERT ON app.audit_events TO qayd_auth;
GRANT SELECT ON app.audit_state TO qayd_auth;
GRANT SELECT ON app.audit_events, app.audit_changes TO qayd_ops;
GRANT SELECT, INSERT ON app.audit_seals TO qayd_ops;
GRANT SELECT ON app.audit_state TO qayd_ops;
GRANT UPDATE (epoch, sealed_upto, seals) ON app.audit_state TO qayd_ops;

CREATE FUNCTION app_private.entity_of(p_action text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT CASE
    WHEN p_action IN ('member_invited', 'invitation_revoked') THEN 'invitation'
    WHEN p_action IN ('role_granted', 'role_revoked') THEN 'role_grant'
    WHEN p_action LIKE 'role\_%' THEN 'role'
    WHEN p_action LIKE 'exception\_%' THEN 'permission_exception'
    WHEN p_action LIKE 'ownership\_%' THEN 'ownership_offer'
    WHEN p_action LIKE 'group\_%' THEN 'group_grant'
    WHEN p_action LIKE 'transfer\_%' THEN 'company_transfer'
    WHEN p_action LIKE 'sod\_%' OR p_action = 'company_created' THEN 'company'
    ELSE 'membership' END
$$;
GRANT EXECUTE ON FUNCTION app_private.entity_of(text) TO qayd_auth;

-- العملية الجارية: الإعداد وحده لا يُصدَّق (أي اتصال يضبطه)؛ صفها في هذه المعاملة وللفاعل نفسه هو الدليل.
CREATE FUNCTION app_private.current_operation(p_company uuid, p_user uuid, OUT operation uuid, OUT session uuid)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v text := current_setting('app.op', true);
BEGIN
  IF v IS NULL OR v !~ '^[0-9a-f-]{36}$' THEN
    RETURN;
  END IF;
  IF current_user = 'qayd_auth' THEN
    SELECT o.operation_id, o.session_id INTO operation, session FROM app.account_operations o
    WHERE o.user_id = p_user AND o.operation_id = v::uuid AND o.committed_at = now() AND o.result_id IS NULL;
  ELSE
    SELECT o.operation_id, o.session_id INTO operation, session FROM app.operations o
    WHERE o.company_id = p_company AND o.operation_id = v::uuid AND o.actor_id = p_user AND o.committed_at = now() AND o.result_id IS NULL;
  END IF;
END $$;
GRANT EXECUTE ON FUNCTION app_private.current_operation(uuid, uuid) TO qayd_auth;

-- العقد الذي تركته R3-2.
CREATE OR REPLACE FUNCTION app_private.record_company_event(p_company uuid, p_user uuid, p_action text, p_entity uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  o record;
  v_id uuid := app_private.new_id();
BEGIN
  SELECT * INTO o FROM app_private.current_operation(p_company, p_user);
  INSERT INTO app.audit_events (company_id, id, operation_id, actor_id, session_id, action, entity_type, entity_id, reason, epoch)
  VALUES (p_company, v_id, o.operation, p_user, o.session, p_action, app_private.entity_of(p_action), p_entity,
    CASE WHEN o.operation IS NOT NULL THEN nullif(left(btrim(current_setting('app.op_reason', true)), 300), '') END,
    (SELECT s.epoch FROM app.audit_state s));
  PERFORM set_config('app.op_event', v_id::text, true);
END $$;

SET LOCAL ROLE qayd_ops;
-- نص الصف بأعمدة معلنة: عمود لاحق لا يغيّر بصمة قديمة.
CREATE FUNCTION app_private.audit_digest(e app.audit_events) RETURNS bytea
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp SET timezone = 'UTC' AS $$
  SELECT sha256(convert_to(jsonb_build_array(e.company_id, e.id, e.operation_id, e.actor_id, e.session_id, e.action, e.entity_type, e.entity_id,
    e.branch_id, e.reason, extract(epoch FROM e.at), e.epoch, e.tx,
    (SELECT jsonb_agg(jsonb_build_array(c.field, c.old_value, c.new_value, c.masked) ORDER BY c.field) FROM app.audit_changes c
      WHERE c.company_id = e.company_id AND c.event_id = e.id))::text, 'UTF8'))
$$;

CREATE FUNCTION app_private.seal_hash(p_prev bytea, p_company uuid, p_seq integer, p_epoch integer, p_from bigint, p_upto bigint, OUT events integer, OUT hash bytea)
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT count(*)::integer, sha256(p_prev || convert_to(concat_ws('|', p_company, p_seq, p_epoch, p_from, p_upto, count(*)), 'UTF8')
    || coalesce(string_agg(app_private.audit_digest(e), ''::bytea ORDER BY e.tx, e.id), ''::bytea))
  FROM app.audit_events e WHERE e.company_id = p_company AND e.epoch = p_epoch AND e.tx >= p_from AND e.tx < p_upto
$$;

CREATE FUNCTION app_private.seal_range(p_epoch integer, p_from bigint, p_upto bigint) RETURNS integer
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_company uuid;
  v_last app.audit_seals;
  h record;
  n integer := 0;
BEGIN
  FOR v_company IN SELECT DISTINCT e.company_id FROM app.audit_events e WHERE e.tx >= p_from AND e.tx < p_upto AND e.epoch = p_epoch ORDER BY 1 LOOP
    SELECT * INTO v_last FROM app.audit_seals s WHERE s.company_id = v_company ORDER BY s.seq DESC LIMIT 1;
    v_last.seq := coalesce(v_last.seq, 0) + 1;
    v_last.hash := coalesce(v_last.hash, sha256(uuid_send(v_company)));
    SELECT * INTO h FROM app_private.seal_hash(v_last.hash, v_company, v_last.seq, p_epoch, p_from, p_upto);
    INSERT INTO app.audit_seals (company_id, seq, epoch, from_tx, upto_tx, events, prev_hash, hash)
    VALUES (v_company, v_last.seq, p_epoch, p_from, p_upto, h.events, v_last.hash, h.hash);
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;

-- كل ما تحت أقدم معاملة جارية استقر: لا صف متأخر يدخل نطاقاً خُتم. دوري لا مع كل أمر، وبخطوات محدودة: تراكم مليون حدث لا يتجاوز مهلة العامل.
CREATE FUNCTION app_private.seal_step(p_max bigint, OUT sealed integer, OUT more boolean)
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  s app.audit_state;
  v_horizon bigint;
  v_first bigint;
BEGIN
  sealed := 0;
  more := false;
  SELECT * INTO s FROM app.audit_state FOR UPDATE;
  v_horizon := pg_snapshot_xmin(pg_current_snapshot())::text::bigint;
  IF v_horizon <= s.sealed_upto THEN
    RETURN;
  END IF;
  SELECT min(e.tx) INTO v_first FROM app.audit_events e WHERE e.epoch = s.epoch AND e.tx >= s.sealed_upto AND e.tx < v_horizon;
  IF v_first + p_max < v_horizon THEN
    v_horizon := v_first + p_max;
    more := true;
  END IF;
  sealed := app_private.seal_range(s.epoch, s.sealed_upto, v_horizon);
  UPDATE app.audit_state SET sealed_upto = v_horizon, seals = seals + sealed;
END $$;
CREATE FUNCTION app_private.seal_audit() RETURNS integer
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  r record;
  n integer := 0;
BEGIN
  LOOP
    SELECT * INTO r FROM app_private.seal_step(20000);
    n := n + r.sealed;
    EXIT WHEN NOT r.more;
  END LOOP;
  RETURN n;
END $$;

-- إعادة حساب كل سلسلة. يعيد المخالف وخلاصة تُحفظ خارج القاعدة: من يعيد كتابة السلسلة كلها تكشفه الخلاصة المحفوظة.
CREATE FUNCTION app_private.verify_audit() RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  s app.audit_seals;
  h record;
  v_company uuid;
  v_prev bytea;
  v_seq integer;
  v_heads bytea := ''::bytea;
  v_bad jsonb := '[]';
  n bigint := 0;
  st app.audit_state;
BEGIN
  SELECT * INTO st FROM app.audit_state;
  FOR s IN SELECT * FROM app.audit_seals x ORDER BY x.company_id, x.seq LOOP
    IF v_company IS DISTINCT FROM s.company_id THEN
      v_heads := v_heads || coalesce(v_prev, ''::bytea);
      v_company := s.company_id;
      v_prev := sha256(uuid_send(v_company));
      v_seq := 0;
    END IF;
    v_seq := v_seq + 1;
    SELECT * INTO h FROM app_private.seal_hash(v_prev, v_company, v_seq, s.epoch, s.from_tx, s.upto_tx);
    IF s.seq <> v_seq OR s.prev_hash <> v_prev OR s.hash <> h.hash OR s.events <> h.events THEN
      v_bad := v_bad || jsonb_build_array(jsonb_build_object('company', v_company, 'seq', s.seq));
    END IF;
    v_prev := s.hash;
    n := n + 1;
  END LOOP;
  v_heads := v_heads || coalesce(v_prev, ''::bytea);
  IF n <> st.seals THEN
    v_bad := v_bad || jsonb_build_array(jsonb_build_object('seals', n, 'expected', st.seals));
  END IF;
  -- حدث في نطاق مختوم بلا ختم يحويه
  IF EXISTS (SELECT 1 FROM app.audit_events e WHERE (e.epoch < st.epoch OR e.tx < st.sealed_upto) AND NOT EXISTS (
       SELECT 1 FROM app.audit_seals x WHERE x.company_id = e.company_id AND x.epoch = e.epoch AND e.tx >= x.from_tx AND e.tx < x.upto_tx)) THEN
    v_bad := v_bad || jsonb_build_array(jsonb_build_object('unsealed', true));
  END IF;
  RETURN jsonb_build_object('ok', jsonb_array_length(v_bad) = 0, 'seals', n, 'bad', v_bad, 'head', encode(sha256(v_heads), 'hex'));
END $$;

-- بعد استعادة منطقية: يُختم الباقي كله ثم يبدأ epoch جديد بعدّاد معاملات هذا العنقود.
CREATE FUNCTION app_private.audit_new_epoch() RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  s app.audit_state;
  v_max bigint;
  n integer := 0;
BEGIN
  SELECT * INTO s FROM app.audit_state FOR UPDATE;
  SELECT max(e.tx) INTO v_max FROM app.audit_events e WHERE e.epoch = s.epoch AND e.tx >= s.sealed_upto;
  IF v_max IS NOT NULL THEN
    n := app_private.seal_range(s.epoch, s.sealed_upto, v_max + 1);
  END IF;
  UPDATE app.audit_state SET epoch = s.epoch + 1, sealed_upto = 0, seals = s.seals + n;
END $$;
