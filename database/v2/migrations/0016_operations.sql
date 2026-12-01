-- سجل الأوامر والعمليات ومنع التكرار (R2-03 §3–5، R3-04).
SET LOCAL ROLE qayd_ops;
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

SET LOCAL ROLE qayd_owner;
GRANT USAGE, CREATE ON SCHEMA app, app_private TO qayd_ops;
GRANT USAGE ON SCHEMA app TO qayd_worker;

CREATE TABLE app.command_types (
  type            text NOT NULL CHECK (type ~ '^[a-z]+\.[a-z_]{2,40}$'),
  version         smallint NOT NULL CHECK (version > 0),
  scope           text NOT NULL CHECK (scope IN ('company', 'account')),
  handler         text NOT NULL CHECK (handler ~ '^do_[a-z_]{3,50}$'),
  -- فارغ = تكفي العضوية (والأمر يفحص صاحبه)؛ والفحص الدقيق بالنطاق داخل الأمر.
  permission      text REFERENCES app.permissions (key) ON DELETE RESTRICT ON UPDATE RESTRICT,
  scope_source    text NOT NULL CHECK (scope_source IN ('company', 'payload', 'entity', 'account')),
  risk            text NOT NULL CHECK (risk IN ('normal', 'high')),
  offline         text NOT NULL DEFAULT 'never' CHECK (offline IN ('never', 'quota', 'draft')),
  requires_reason boolean NOT NULL DEFAULT false,
  needs_version   boolean NOT NULL DEFAULT false,
  locks_company   boolean NOT NULL DEFAULT false,
  max_lines       smallint NOT NULL DEFAULT 1 CHECK (max_lines BETWEEN 1 AND 500),
  payload_keys    text[] NOT NULL,
  audited         boolean NOT NULL DEFAULT true,
  -- ما يُقارن قبل الأمر وبعده؛ «!» قبل الحقل = يُسجل تغيّره بلا قيمته.
  audit_kind      text CHECK (audit_kind IN ('company', 'membership', 'role')),
  audit_key       text,
  audit_fields    text[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (type, version),
  CHECK (cardinality(audit_fields) = 0 OR audit_kind IS NOT NULL),
  CHECK (NOT requires_reason OR 'reason' = ANY (payload_keys)),
  CHECK (audit_key IS NULL OR audit_key = ANY (payload_keys))
);
CREATE INDEX command_types_permission_idx ON app.command_types (permission) WHERE permission IS NOT NULL;

-- fillfactor: تثبيت النتيجة تحديث في الصفحة نفسها.
CREATE TABLE app.operations (
  company_id      uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  operation_id    uuid NOT NULL,
  type            text NOT NULL,
  payload_version smallint NOT NULL,
  request_hash    bytea NOT NULL CHECK (octet_length(request_hash) = 32),
  actor_id        uuid NOT NULL,
  session_id      uuid NOT NULL,
  request_id      uuid,
  occurred_at     timestamptz,
  result_type     text,
  result_id       uuid,
  result_version  integer,
  committed_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, operation_id)
) WITH (fillfactor = 85);

CREATE TABLE app.account_operations (
  user_id         uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  operation_id    uuid NOT NULL,
  type            text NOT NULL,
  payload_version smallint NOT NULL,
  request_hash    bytea NOT NULL CHECK (octet_length(request_hash) = 32),
  session_id      uuid NOT NULL,
  request_id      uuid,
  result_type     text,
  result_id       uuid,
  result_version  integer,
  committed_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, operation_id)
) WITH (fillfactor = 85);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['command_types','operations','account_operations'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;
CREATE POLICY catalog_read ON app.command_types FOR SELECT TO qayd_owner, qayd_auth USING (true);
CREATE POLICY tenant ON app.operations FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));
CREATE POLICY ops_access ON app.operations FOR ALL TO qayd_ops USING (true) WITH CHECK (true);
CREATE POLICY auth_access ON app.account_operations FOR ALL TO qayd_auth USING (true) WITH CHECK (true);
CREATE POLICY ops_access ON app.account_operations FOR ALL TO qayd_ops USING (true) WITH CHECK (true);
GRANT SELECT ON app.command_types TO qayd_auth;
GRANT SELECT, INSERT ON app.account_operations TO qayd_auth;
GRANT UPDATE (result_type, result_id, result_version) ON app.account_operations TO qayd_auth;
GRANT SELECT, DELETE ON app.operations, app.account_operations TO qayd_ops;
CREATE POLICY ops_read ON app.companies FOR SELECT TO qayd_ops USING (true);
GRANT SELECT (id) ON app.companies TO qayd_ops;
CREATE POLICY ops_read ON app.users FOR SELECT TO qayd_ops USING (true);
GRANT SELECT (id) ON app.users TO qayd_ops;

-- بصمة العملية: jsonb يرتب المفاتيح، فالمحتوى نفسه بصمة واحدة (L3).
CREATE FUNCTION app_private.request_hash(p_type text, p_version integer, p_payload jsonb, p_expected integer) RETURNS bytea
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT sha256(convert_to(jsonb_build_array(p_type, p_version, p_payload, p_expected)::text, 'UTF8'))
$$;

CREATE FUNCTION app_private.operation_retention() RETURNS interval
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$ SELECT interval '13 months' $$;

CREATE FUNCTION app_private.uuid_time(p uuid) RETURNS timestamptz
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT to_timestamp((('x' || lpad(left(replace(p::text, '-', ''), 12), 16, '0'))::bit(64)::bigint)::double precision / 1000)
$$;
-- أصغر UUID لوقت: حد الحذف بالمفتاح نفسه.
CREATE FUNCTION app_private.uuid_floor(p timestamptz) RETURNS uuid
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT (lpad(to_hex(floor(extract(epoch FROM p) * 1000)::bigint), 12, '0') || repeat('0', 20))::uuid
$$;

CREATE FUNCTION app_private.invalid(p_field text) RETURNS void
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'invalid %', p_field USING ERRCODE = 'QDVAL', DETAIL = p_field;
END $$;

-- قبل الإدراج: معرّف خارج الاحتفاظ لا يُنفذ من جديد أبداً.
CREATE FUNCTION app_private.check_operation_time(p uuid) RETURNS void
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF p IS NULL OR substr(p::text, 15, 1) <> '7' OR substr(p::text, 20, 1) !~ '[89ab]' THEN
    PERFORM app_private.invalid('operationId');
  END IF;
  IF app_private.uuid_time(p) > clock_timestamp() + interval '10 minutes'
     OR app_private.uuid_time(p) < clock_timestamp() - app_private.operation_retention() THEN
    RAISE EXCEPTION 'operation time' USING ERRCODE = 'QDTIM', DETAIL = floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint::text;
  END IF;
END $$;

-- نوع معلن، حقول معلنة فقط، قوائم بحدها، نسخة وسبب حيث يلزمان.
CREATE FUNCTION app_private.check_command(p_scope text, p_type text, p_version integer, p_payload jsonb, p_expected integer) RETURNS app.command_types
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE ct app.command_types;
BEGIN
  SELECT * INTO ct FROM app.command_types x WHERE x.type = p_type AND x.version = p_version AND x.scope = p_scope;
  IF ct.type IS NULL THEN
    PERFORM app_private.invalid('type');
  END IF;
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' OR (p_payload - ct.payload_keys) <> '{}'::jsonb THEN
    PERFORM app_private.invalid('payload');
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_each(p_payload) e WHERE CASE jsonb_typeof(e.value) WHEN 'array' THEN jsonb_array_length(e.value) > ct.max_lines ELSE false END) THEN
    PERFORM app_private.invalid('lines');
  END IF;
  IF ct.needs_version IS DISTINCT FROM (p_expected IS NOT NULL) THEN
    PERFORM app_private.invalid('expectedVersion');
  END IF;
  IF ct.requires_reason AND char_length(btrim(coalesce(p_payload ->> 'reason', ''))) < 3 THEN
    PERFORM app_private.invalid('reason');
  END IF;
  RETURN ct;
END $$;

GRANT EXECUTE ON FUNCTION app_private.request_hash(text, integer, jsonb, integer), app_private.check_operation_time(uuid), app_private.invalid(text),
  app_private.operation_retention(), app_private.uuid_time(uuid), app_private.check_command(text, text, integer, jsonb, integer) TO qayd_auth;
GRANT EXECUTE ON FUNCTION app_private.operation_retention(), app_private.uuid_floor(timestamptz), app_private.new_id() TO qayd_ops;
-- سياقه للشركة نفسها فقط: RLS يحكم ما تراه دوال المالك.
SET LOCAL ROLE qayd_context;
GRANT EXECUTE ON FUNCTION app.begin_context(bytea, uuid) TO qayd_owner;

SET LOCAL ROLE qayd_ops;
-- يُحذف ما صار معرّفه مرفوضاً بيوم كامل على الأقل. بالمفتاح لكل شركة، فلا مسح للجدول.
CREATE FUNCTION app_private.purge_operations(p_batch integer) RETURNS integer
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_floor uuid := app_private.uuid_floor(clock_timestamp() - app_private.operation_retention() - interval '1 day');
  v_id uuid;
  v_done integer := 0;
  n integer;
BEGIN
  FOR v_id IN SELECT c.id FROM app.companies c ORDER BY c.id LOOP
    EXIT WHEN v_done >= p_batch;
    DELETE FROM app.operations o WHERE o.company_id = v_id AND o.operation_id IN (
      SELECT x.operation_id FROM app.operations x WHERE x.company_id = v_id AND x.operation_id < v_floor ORDER BY x.operation_id LIMIT p_batch - v_done);
    GET DIAGNOSTICS n = ROW_COUNT;
    v_done := v_done + n;
  END LOOP;
  DELETE FROM app.account_operations o WHERE o.operation_id < v_floor;
  RETURN v_done;
END $$;
