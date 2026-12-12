-- الهاتف بصيغة E.164 (R6-01 §4.5، E18، A5، A6): صيغة واحدة لكل رقم ليبي أو دولي، والتكرار تحذير لا منع
-- (قرار المالك: «الهاتف تحذير»). الأمر ينجح ويعيد warnings: ["phone_duplicate"] إن سبقه طرف بالرقم نفسه.
SET LOCAL ROLE qayd_owner;

-- أرقام عربية وفارسية ← لاتينية؛ بلا مسافات و().-؛ 00 ← +؛ 218… ← +218…؛ 0… ← +218…؛ 9 خانات تبدأ بـ9 ← +218.
-- ليبيا: الجوال 9 خانات 91–96، والأرضي 8–9 خانات لا تبدأ بـ0 أو 9. غيرها: + ثم 8–15 رقماً لا يبدأ بـ0. والباقي NULL.
CREATE FUNCTION app_private.e164(p text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT CASE
    WHEN v ~ '^\+218' THEN CASE WHEN substr(v, 5) ~ '^(9[1-6][0-9]{7}|[1-8][0-9]{7,8})$' THEN v END
    WHEN v ~ '^\+[1-9][0-9]{7,14}$' THEN v
  END
  FROM (SELECT CASE
      WHEN s ~ '^00' THEN '+' || substr(s, 3)
      WHEN s ~ '^\+' THEN s
      WHEN s ~ '^218' THEN '+' || s
      WHEN s ~ '^0' THEN '+218' || substr(s, 2)
      WHEN s ~ '^9[0-9]{8}$' THEN '+218' || s
    END AS v
    FROM (SELECT regexp_replace(translate(btrim(p), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), '[\s().-]', '', 'g') AS s) x) y
$$;

-- النسخة القديمة تستدعي الجديدة: قيد customers.phone والبحث بالهاتف على الصيغة نفسها.
CREATE OR REPLACE FUNCTION app_private.norm_phone(p text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, app, pg_temp AS $$ SELECT app_private.e164(p) $$;

-- التكرار مسموح: الفهرس الفريد يصبح عادياً، والبيانات القائمة تتحوّل حيث أمكن (ما لا يتحوّل يبقى ويُصحَّح عند تعديله)
DROP INDEX app.customers_phone_key;
CREATE INDEX customers_phone_idx ON app.customers (company_id, phone);
ALTER TABLE app.customers NO FORCE ROW LEVEL SECURITY;
UPDATE app.customers SET phone = app_private.e164(phone) WHERE app_private.e164(phone) IS DISTINCT FROM phone AND app_private.e164(phone) IS NOT NULL;
ALTER TABLE app.customers FORCE ROW LEVEL SECURITY;

-- هاتف الطرف (A6): يُكتب مع customers.phone للزبون، واختياري لغيره
ALTER TABLE app.parties ADD COLUMN phone text CHECK (phone = app_private.norm_phone(phone));
CREATE INDEX parties_phone_idx ON app.parties (company_id, phone) WHERE phone IS NOT NULL;
ALTER TABLE app.parties NO FORCE ROW LEVEL SECURITY;
UPDATE app.parties pa SET phone = cu.phone FROM app.customers cu
  WHERE cu.company_id = pa.company_id AND cu.party_id = pa.id AND cu.phone = app_private.norm_phone(cu.phone);
ALTER TABLE app.parties FORCE ROW LEVEL SECURITY;

-- تحذير لا منع: طرف آخر في الشركة بالرقم نفسه
CREATE FUNCTION app_private.phone_warnings(p_phone text, p_self uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT CASE WHEN p_phone IS NOT NULL AND EXISTS (SELECT 1 FROM app.parties x WHERE x.company_id = app.company_id() AND x.phone = p_phone AND x.id <> p_self)
    THEN '{"warnings": ["phone_duplicate"]}'::jsonb ELSE '{}'::jsonb END
$$;

ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
UPDATE app.command_types SET payload_keys = '{kind,name,roles,phone}' WHERE type = 'parties.create' AND version = 1;
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION app_private.do_customers_create(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  b uuid := (p ->> 'branch')::uuid;
  v uuid := app_private.new_id();
  ph text := app_private.norm_phone(p ->> 'phone');
BEGIN
  PERFORM app_private.require('customers.manage', b);
  IF ph IS NULL THEN
    PERFORM app_private.invalid('phone');
  END IF;
  INSERT INTO app.parties (company_id, id, kind, name, phone) VALUES (c, v, 'person', btrim(p ->> 'name'), ph);
  INSERT INTO app.customers (company_id, party_id, phone) VALUES (c, v, ph);
  INSERT INTO app.customer_branches (company_id, customer_id, branch_id) VALUES (c, v, b);
  PERFORM app_private.record_company_event(c, app.user_id(), 'customer_created', v);
  RETURN app_private.res('customer', v, 1) || app_private.phone_warnings(ph, v);
END $$;

CREATE OR REPLACE FUNCTION app_private.do_customers_update(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v uuid := (p ->> 'customer')::uuid;
  g record;
  ph text := app_private.norm_phone(p ->> 'phone');
BEGIN
  SELECT * INTO g FROM app_private.guard_customer(v, 'customers.manage');
  IF g.version <> p_expected THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = g.version::text;
  END IF;
  IF ph IS NULL THEN
    PERFORM app_private.invalid('phone');
  END IF;
  UPDATE app.parties x SET name = btrim(p ->> 'name'), phone = ph WHERE x.company_id = c AND x.id = v;
  UPDATE app.customers x SET phone = ph, version = x.version + 1,
    phone_verified_at = CASE WHEN (p ->> 'verified')::boolean THEN CASE WHEN g.phone = ph AND g.verified IS NOT NULL THEN g.verified ELSE now() END END
  WHERE x.company_id = c AND x.party_id = v;
  PERFORM app_private.record_company_event(c, app.user_id(), 'customer_updated', v);
  RETURN app_private.res('customer', v, p_expected + 1) || app_private.phone_warnings(ph, v);
END $$;

CREATE OR REPLACE FUNCTION app_private.do_parties_create(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v uuid := app_private.new_id();
  v_roles text[];
  v_role text;
  ph text := app_private.norm_phone(p ->> 'phone');
BEGIN
  IF jsonb_typeof(p -> 'roles') <> 'array' OR jsonb_array_length(p -> 'roles') < 1
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(p -> 'roles') x WHERE jsonb_typeof(x) <> 'string' OR app_private.party_role_permission(x #>> '{}') IS NULL) THEN
    PERFORM app_private.invalid('roles');
  END IF;
  SELECT array_agg(DISTINCT x #>> '{}' ORDER BY x #>> '{}') INTO v_roles FROM jsonb_array_elements(p -> 'roles') x;
  IF cardinality(v_roles) <> jsonb_array_length(p -> 'roles') THEN
    PERFORM app_private.invalid('roles');
  END IF;
  FOREACH v_role IN ARRAY v_roles LOOP
    PERFORM app_private.require_any(app_private.party_role_permission(v_role));
  END LOOP;
  IF p ->> 'kind' IS NULL OR p ->> 'kind' NOT IN ('person', 'organization') THEN
    PERFORM app_private.invalid('kind');
  END IF;
  IF char_length(btrim(coalesce(p ->> 'name', ''))) NOT BETWEEN 1 AND 120 THEN
    PERFORM app_private.invalid('name');
  END IF;
  IF p ? 'phone' AND ph IS NULL THEN
    PERFORM app_private.invalid('phone');
  END IF;
  INSERT INTO app.parties (company_id, id, kind, name, phone) VALUES (c, v, p ->> 'kind', btrim(p ->> 'name'), ph);
  INSERT INTO app.party_roles (company_id, party_id, role, created_by) SELECT c, v, x, app.user_id() FROM unnest(v_roles) x;
  PERFORM app_private.record_company_event(c, app.user_id(), 'party_created', v);
  RETURN app_private.res('party', v, 1) || app_private.phone_warnings(ph, v);
END $$;
