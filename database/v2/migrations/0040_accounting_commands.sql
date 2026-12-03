-- أوامر المحرك وقراءاته (R5-01): الدليل والأبعاد بـcoa.manage، والقواعد والاشتقاق والملف بـaccounting.rules.manage،
-- وتطبيق القالب بـtemplates.apply. الشركة الجديدة تُنشأ بدفترها (G3).
SET LOCAL ROLE qayd_owner;

ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('accounts.create', 1, 'company', 'do_accounts_create', 'coa.manage', 'company', 'high', false, false, false, 1, '{code,name,type,parent,posting,control,currency}', true, NULL, NULL, '{}'),
  ('accounts.update', 1, 'company', 'do_accounts_update', 'coa.manage', 'company', 'high', false, true, false, 1, '{account,name,reason}', true, NULL, NULL, '{}'),
  ('accounts.set_status', 1, 'company', 'do_accounts_set_status', 'coa.manage', 'company', 'high', false, true, false, 1, '{account,status,reason}', true, NULL, NULL, '{}'),
  ('cost_centers.create', 1, 'company', 'do_cost_centers_create', 'coa.manage', 'company', 'high', false, false, false, 1, '{code,name,parent}', true, NULL, NULL, '{}'),
  ('dimensions.define', 1, 'company', 'do_dimensions_define', 'coa.manage', 'company', 'high', false, false, false, 200, '{key,name,values}', true, NULL, NULL, '{}'),
  ('dimensions.add_value', 1, 'company', 'do_dimensions_add_value', 'coa.manage', 'company', 'high', false, false, false, 1, '{dimension,code,name}', true, NULL, NULL, '{}'),
  ('accounting.set_profile', 1, 'company', 'do_accounting_set_profile', 'accounting.rules.manage', 'company', 'high', false, true, false, 1, '{fiscal_start_month,rounding_cap,reason}', true, NULL, NULL, '{}'),
  ('accounting.map_role', 1, 'company', 'do_accounting_map_role', 'accounting.rules.manage', 'company', 'high', false, false, false, 1, '{role,account,branch,activity,category,warehouse_kind,valid_from}', true, NULL, NULL, '{}'),
  ('rules.draft', 1, 'company', 'do_rules_draft', 'accounting.rules.manage', 'company', 'high', false, false, false, 100, '{event,valid_from,lines,conditions}', true, NULL, NULL, '{}'),
  ('rules.validate', 1, 'company', 'do_rules_validate', 'accounting.rules.manage', 'company', 'high', false, false, false, 1, '{rule_set}', true, NULL, NULL, '{}'),
  ('rules.activate', 1, 'company', 'do_rules_activate', 'accounting.rules.manage', 'company', 'high', true, false, false, 1, '{rule_set,reason}', true, NULL, NULL, '{}'),
  ('accounting.apply_template', 1, 'company', 'do_accounting_apply_template', 'templates.apply', 'company', 'high', false, false, true, 1, '{template}', true, NULL, NULL, '{}');
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION app_private.entity_of(p_action text) RETURNS text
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
    WHEN p_action = 'device_code_issued' THEN 'device_enrollment'
    WHEN p_action LIKE 'device\_%' THEN 'device'
    WHEN p_action LIKE 'operator\_%' THEN 'operator_session'
    WHEN p_action LIKE 'attribute\_%' THEN 'attribute_definition'
    WHEN p_action LIKE 'category\_%' THEN 'category'
    WHEN p_action LIKE 'product\_%' THEN 'product'
    WHEN p_action IN ('variant_updated', 'barcode_added', 'barcode_removed', 'unit_added', 'reference_cost_set', 'recipe_set') THEN 'product_variant'
    WHEN p_action = 'template_applied' THEN 'template_application'
    WHEN p_action LIKE 'stock\_request\_%' THEN 'stock_request'
    WHEN p_action LIKE 'stock\_transfer\_%' THEN 'transfer'
    WHEN p_action LIKE 'stock\_%' THEN 'stock_document'
    WHEN p_action LIKE 'count\_%' THEN 'count'
    WHEN p_action LIKE 'lot\_%' THEN 'lot'
    WHEN p_action LIKE 'substitution\_%' THEN 'substitution_group'
    WHEN p_action LIKE 'customer\_%' THEN 'customer'
    WHEN p_action = 'reservation_policy_set' THEN 'reservation_policy'
    WHEN p_action LIKE 'reservation\_%' THEN 'reservation'
    WHEN p_action LIKE 'account\_%' THEN 'account'
    WHEN p_action LIKE 'cost\_center\_%' THEN 'cost_center'
    WHEN p_action LIKE 'dimension\_%' THEN 'dimension_definition'
    WHEN p_action LIKE 'accounting\_%' THEN 'accounting_profile'
    WHEN p_action = 'determination_set' THEN 'account_determination'
    WHEN p_action LIKE 'rule\_set\_%' THEN 'posting_rule_set'
    ELSE 'membership' END
$$;

-- المحرك ------------------------------------------------------------------
-- القاعدة الفعالة لحدث بتاريخ: مجموعة الشركة الفعالة الأحدث سرياناً، وإلا قاعدة قالب الشركة بإصداره. لا قاعدة ⇒ لا صف.
CREATE FUNCTION app_private.effective_rules(p_company uuid, p_event text, p_date date,
  OUT source text, OUT rule_set_id uuid, OUT version integer, OUT template_key text, OUT template_version smallint)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  SELECT 'company', s.id, s.version INTO source, rule_set_id, version FROM app.posting_rule_sets s
  WHERE s.company_id = p_company AND s.event_key = p_event AND s.status = 'active' AND s.valid_from <= p_date
  ORDER BY s.valid_from DESC, s.version DESC LIMIT 1;
  IF source IS NULL THEN
    SELECT 'template', p.template_key, p.template_version INTO source, template_key, template_version
    FROM app.accounting_profiles p JOIN app.template_rule_sets t ON t.template_key = p.template_key AND t.version = p.template_version AND t.event_key = p_event
    WHERE p.company_id = p_company;
  END IF;
END $$;

-- حساب الدور لسياق: الأحدث سرياناً لكل مفتاح، ثم الأخص بالأوزان (فرع 8، نشاط 4، تصنيف 2، نوع مخزن 1). لا حساب ⇒ NULL.
CREATE FUNCTION app_private.resolve_account(p_company uuid, p_role text, p_date date, p_branch uuid DEFAULT NULL, p_activity uuid DEFAULT NULL,
  p_category uuid DEFAULT NULL, p_warehouse_kind text DEFAULT NULL) RETURNS uuid
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT d.account_id FROM (
    SELECT DISTINCT ON (x.branch_id, x.activity_id, x.category_id, x.warehouse_kind) x.account_id, x.branch_id, x.activity_id, x.category_id, x.warehouse_kind
    FROM app.account_determination x
    WHERE x.company_id = p_company AND x.role = p_role AND x.valid_from <= p_date
      AND (x.branch_id IS NULL OR x.branch_id = p_branch) AND (x.activity_id IS NULL OR x.activity_id = p_activity)
      AND (x.category_id IS NULL OR x.category_id = p_category) AND (x.warehouse_kind IS NULL OR x.warehouse_kind = p_warehouse_kind)
    ORDER BY x.branch_id, x.activity_id, x.category_id, x.warehouse_kind, x.valid_from DESC) d
  WHERE d.account_id IS NOT NULL
  ORDER BY (CASE WHEN d.branch_id IS NULL THEN 0 ELSE 8 END + CASE WHEN d.activity_id IS NULL THEN 0 ELSE 4 END
          + CASE WHEN d.category_id IS NULL THEN 0 ELSE 2 END + CASE WHEN d.warehouse_kind IS NULL THEN 0 ELSE 1 END) DESC
  LIMIT 1
$$;

-- تطبيق قالب: الحسابات بترتيب الشجرة، ثم حساب افتراضي لكل دور بلا اشتقاق، ثم الملف. ذري (معاملة الأمر)، ولا يمس
-- p_template فارغ ⇒ القالب الافتراضي. بيانات موجودة: حساب بالكود نفسه يُستعمل إن طابق، وإلا تعارض. القالب نفسه أو أحدث منه مطبق ⇒ 409.
CREATE FUNCTION app_private.apply_accounting_template(p_company uuid, p_template text, p_user uuid) RETURNS smallint
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  t app.accounting_templates;
  pr app.accounting_profiles;
  a record;
  ex record;
BEGIN
  SELECT * INTO t FROM app.accounting_templates x WHERE x.key = coalesce(p_template, (SELECT d.key FROM app.accounting_templates d WHERE d.is_default))
    AND x.status = 'active' ORDER BY x.version DESC LIMIT 1;
  IF t.key IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO pr FROM app.accounting_profiles x WHERE x.company_id = p_company FOR UPDATE;
  IF pr.company_id IS NOT NULL AND pr.template_key <> t.key THEN
    RAISE EXCEPTION 'company uses template %', pr.template_key USING ERRCODE = 'QDSTA', DETAIL = 'TEMPLATE_CONFLICT';
  ELSIF pr.company_id IS NOT NULL AND pr.template_version >= t.version THEN
    RAISE EXCEPTION 'template applied' USING ERRCODE = 'QDSTA', DETAIL = 'TEMPLATE_APPLIED';
  END IF;
  FOR a IN WITH RECURSIVE tree AS (
      SELECT x.code, x.name, x.type, x.parent_code, x.is_posting, x.control_kind, 1 AS depth FROM app.template_accounts x
      WHERE x.template_key = t.key AND x.version = t.version AND x.parent_code IS NULL
      UNION ALL
      SELECT x.code, x.name, x.type, x.parent_code, x.is_posting, x.control_kind, tree.depth + 1 FROM app.template_accounts x
      JOIN tree ON x.parent_code = tree.code WHERE x.template_key = t.key AND x.version = t.version)
    SELECT * FROM tree ORDER BY tree.depth, tree.code LOOP
    SELECT x.id, x.type, x.is_posting, x.control_kind INTO ex FROM app.accounts x WHERE x.company_id = p_company AND upper(x.code) = upper(a.code);
    IF ex.id IS NULL THEN
      INSERT INTO app.accounts (company_id, id, code, name, type, parent_id, is_posting, control_kind)
      VALUES (p_company, app_private.new_id(), a.code, a.name, a.type,
        (SELECT x.id FROM app.accounts x WHERE x.company_id = p_company AND upper(x.code) = upper(a.parent_code)), a.is_posting, a.control_kind);
    ELSIF ex.type <> a.type OR ex.is_posting <> a.is_posting OR ex.control_kind IS DISTINCT FROM a.control_kind THEN
      RAISE EXCEPTION 'account % conflicts with the template', a.code USING ERRCODE = 'QDSTA', DETAIL = 'TEMPLATE_CONFLICT';
    END IF;
  END LOOP;
  INSERT INTO app.account_determination (company_id, id, role, account_id, valid_from, created_by)
  SELECT p_company, app_private.new_id(), r.role, x.id, DATE '2000-01-01', p_user
  FROM app.template_role_accounts r JOIN app.accounts x ON x.company_id = p_company AND upper(x.code) = upper(r.code)
  WHERE r.template_key = t.key AND r.version = t.version
    AND NOT EXISTS (SELECT 1 FROM app.account_determination d WHERE d.company_id = p_company AND d.role = r.role
      AND num_nonnulls(d.branch_id, d.activity_id, d.category_id, d.warehouse_kind) = 0)
  ORDER BY r.role;
  IF pr.company_id IS NULL THEN
    INSERT INTO app.accounting_profiles (company_id, template_key, template_version) VALUES (p_company, t.key, t.version);
  ELSE
    UPDATE app.accounting_profiles x SET template_version = t.version WHERE x.company_id = p_company;
  END IF;
  RETURN t.version;
END $$;

-- الشركة الجديدة بدفتر كامل: الإنشاء نفسه (بالسياق الموقّع) يطبّق القالب العام.
CREATE OR REPLACE FUNCTION app_private.create_company_rows(p_group uuid, p_name text, p_currency text, p_timezone text, p_activity jsonb, p_branch jsonb, p_warehouse jsonb) RETURNS void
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
  PERFORM app_private.apply_accounting_template(v_company, NULL, v_user);
END $$;

-- حارس الحساب: غير موجود 404 · نسخة أخرى 409. يقفل الصف.
CREATE FUNCTION app_private.guard_account(p_account uuid, p_expected integer) RETURNS app.accounts
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE r app.accounts;
BEGIN
  PERFORM app_private.require('coa.manage');
  SELECT * INTO r FROM app.accounts x WHERE x.company_id = app.company_id() AND x.id = p_account FOR UPDATE;
  IF r.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF p_expected IS NOT NULL AND r.version <> p_expected THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = r.version::text;
  END IF;
  RETURN r;
END $$;

CREATE FUNCTION app_private.date_arg(p text, p_field text) RETURNS date
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF p IS NULL OR p !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' OR to_char(to_date(p, 'YYYY-MM-DD'), 'YYYY-MM-DD') <> p THEN
    PERFORM app_private.invalid(p_field);
  END IF;
  RETURN p::date;
END $$;

-- الأوامر -------------------------------------------------------------------
CREATE FUNCTION app_private.do_accounts_create(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v uuid := app_private.new_id();
BEGIN
  PERFORM app_private.require('coa.manage');
  IF NOT (p ->> 'posting')::boolean AND (p ? 'control' OR p ? 'currency') THEN
    PERFORM app_private.invalid(CASE WHEN p ? 'control' THEN 'control' ELSE 'currency' END);
  END IF;
  INSERT INTO app.accounts (company_id, id, code, name, type, parent_id, is_posting, control_kind, currency)
  VALUES (app.company_id(), v, p ->> 'code', p ->> 'name', p ->> 'type', (p ->> 'parent')::uuid, (p ->> 'posting')::boolean, p ->> 'control', p ->> 'currency');
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'account_created', v);
  RETURN app_private.res('account', v, 1);
END $$;

CREATE FUNCTION app_private.do_accounts_update(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE r app.accounts := app_private.guard_account((p ->> 'account')::uuid, p_expected);
BEGIN
  UPDATE app.accounts x SET name = p ->> 'name' WHERE x.company_id = r.company_id AND x.id = r.id;
  PERFORM app_private.record_company_event(r.company_id, app.user_id(), 'account_updated', r.id);
  RETURN app_private.res('account', r.id, r.version + 1);
END $$;

-- التعطيل: لا لحساب يشتق إليه دورٌ اليوم أو لاحقاً، ولا لأب له ابن نشط.
CREATE FUNCTION app_private.do_accounts_set_status(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE r app.accounts := app_private.guard_account((p ->> 'account')::uuid, p_expected);
BEGIN
  IF p ->> 'status' = 'inactive' AND r.status = 'active' AND (
       EXISTS (SELECT 1 FROM (SELECT DISTINCT ON (d.role, d.branch_id, d.activity_id, d.category_id, d.warehouse_kind) d.account_id
               FROM app.account_determination d WHERE d.company_id = r.company_id
               ORDER BY d.role, d.branch_id, d.activity_id, d.category_id, d.warehouse_kind, d.valid_from DESC) k WHERE k.account_id = r.id)
       OR EXISTS (SELECT 1 FROM app.accounts c WHERE c.company_id = r.company_id AND c.parent_id = r.id AND c.status = 'active')) THEN
    RAISE EXCEPTION 'account in use' USING ERRCODE = 'QDSTA', DETAIL = 'ACCOUNT_IN_USE';
  END IF;
  UPDATE app.accounts x SET status = p ->> 'status' WHERE x.company_id = r.company_id AND x.id = r.id;
  PERFORM app_private.record_company_event(r.company_id, app.user_id(), 'account_status_set', r.id);
  RETURN app_private.res('account', r.id, r.version + 1);
END $$;

CREATE FUNCTION app_private.do_cost_centers_create(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v uuid := app_private.new_id();
BEGIN
  PERFORM app_private.require('coa.manage');
  INSERT INTO app.cost_centers (company_id, id, code, name, parent_id) VALUES (app.company_id(), v, p ->> 'code', p ->> 'name', (p ->> 'parent')::uuid);
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'cost_center_created', v);
  RETURN app_private.res('cost_center', v, 1);
END $$;

CREATE FUNCTION app_private.add_dimension_value(p_definition uuid, p jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR (p - '{code,name}'::text[]) <> '{}'::jsonb THEN
    PERFORM app_private.invalid('values');
  END IF;
  INSERT INTO app.dimension_values (company_id, id, definition_id, code, name) VALUES (app.company_id(), app_private.new_id(), p_definition, p ->> 'code', p ->> 'name');
END $$;

CREATE FUNCTION app_private.do_dimensions_define(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v uuid := app_private.new_id();
  x jsonb;
BEGIN
  PERFORM app_private.require('coa.manage');
  IF jsonb_typeof(coalesce(p -> 'values', '[]')) <> 'array' THEN
    PERFORM app_private.invalid('values');
  END IF;
  INSERT INTO app.dimension_definitions (company_id, id, key, name) VALUES (app.company_id(), v, p ->> 'key', p ->> 'name');
  FOR x IN SELECT jsonb_array_elements(coalesce(p -> 'values', '[]')) LOOP
    PERFORM app_private.add_dimension_value(v, x);
  END LOOP;
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'dimension_defined', v);
  RETURN app_private.res('dimension_definition', v, 1);
END $$;

CREATE FUNCTION app_private.do_dimensions_add_value(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v uuid := (p ->> 'dimension')::uuid;
BEGIN
  PERFORM app_private.require('coa.manage');
  PERFORM 1 FROM app.dimension_definitions d WHERE d.company_id = app.company_id() AND d.id = v FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.add_dimension_value(v, jsonb_build_object('code', p ->> 'code', 'name', p ->> 'name'));
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'dimension_value_added', v);
  RETURN app_private.res('dimension_definition', v);
END $$;

CREATE FUNCTION app_private.do_accounting_set_profile(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  ver integer;
BEGIN
  PERFORM app_private.require('accounting.rules.manage');
  SELECT x.version INTO ver FROM app.accounting_profiles x WHERE x.company_id = c FOR UPDATE;
  IF ver IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF ver <> p_expected THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = ver::text;
  END IF;
  IF p ? 'rounding_cap' AND (jsonb_typeof(p -> 'rounding_cap') <> 'number' OR (p ->> 'rounding_cap')::numeric NOT BETWEEN 0.001 AND 1) THEN
    PERFORM app_private.invalid('rounding_cap');
  END IF;
  UPDATE app.accounting_profiles x SET
    fiscal_start_month = coalesce((p ->> 'fiscal_start_month')::smallint, x.fiscal_start_month),
    rounding_cap = coalesce(app_private.money_arg(p -> 'rounding_cap', 'rounding_cap'), x.rounding_cap)
  WHERE x.company_id = c;
  PERFORM app_private.record_company_event(c, app.user_id(), 'accounting_profile_set', c);
  RETURN app_private.res('accounting_profile', c, ver + 1);
END $$;

-- اشتقاق: صف جديد بتاريخ سريان؛ نفس المفتاح والتاريخ = تعادل ⇒ 409 من الفهرس الفريد. الحساب يطابق الدور (trigger).
CREATE FUNCTION app_private.do_accounting_map_role(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v uuid := app_private.new_id();
  c uuid := app.company_id();
BEGIN
  PERFORM app_private.require('accounting.rules.manage');
  IF NOT EXISTS (SELECT 1 FROM app.posting_roles r WHERE r.key = p ->> 'role' AND r.status = 'active') THEN
    PERFORM app_private.invalid('role');
  END IF;
  IF p ->> 'account' IS NULL AND p ->> 'branch' IS NULL AND p ->> 'activity' IS NULL AND p ->> 'category' IS NULL AND p ->> 'warehouse_kind' IS NULL THEN
    PERFORM app_private.invalid('account');
  END IF;
  INSERT INTO app.account_determination (company_id, id, role, account_id, branch_id, activity_id, category_id, warehouse_kind, valid_from, created_by)
  VALUES (c, v, p ->> 'role', (p ->> 'account')::uuid, (p ->> 'branch')::uuid, (p ->> 'activity')::uuid, (p ->> 'category')::uuid,
    p ->> 'warehouse_kind', app_private.date_arg(p ->> 'valid_from', 'valid_from'), app.user_id());
  PERFORM app_private.record_company_event(c, app.user_id(), 'determination_set', v);
  RETURN app_private.res('account_determination', v, 1);
END $$;

-- قاعدة الشركة كلها لحدث. السطر المحمي في القالب يجب أن يبقى بجانبه ومبلغه ودوره (B3).
CREATE FUNCTION app_private.do_rules_draft(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  ev text := p ->> 'event';
  pr app.accounting_profiles;
  bad text;
  v uuid := app_private.new_id();
  ver integer;
BEGIN
  PERFORM app_private.require('accounting.rules.manage');
  SELECT * INTO pr FROM app.accounting_profiles x WHERE x.company_id = c FOR UPDATE; -- إصدارات الشركة متسلسلة
  IF pr.company_id IS NULL THEN
    RAISE EXCEPTION 'no accounting profile' USING ERRCODE = 'QDSTA', DETAIL = 'NO_ACCOUNTING_PROFILE';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.accounting_event_types e WHERE e.key = ev AND e.status = 'active') THEN
    PERFORM app_private.invalid('event');
  END IF;
  bad := app_private.rule_problem(ev, p -> 'lines', coalesce(p -> 'conditions', '[]'));
  IF bad IS NOT NULL THEN
    PERFORM app_private.invalid(bad);
  END IF;
  IF EXISTS (SELECT 1 FROM app.template_rule_lines t
             WHERE t.template_key = pr.template_key AND t.version = pr.template_version AND t.event_key = ev AND t.locked
               AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p -> 'lines') e
                 WHERE e ->> 'side' = t.side AND e ->> 'amount' = t.amount_source AND e ->> 'role' = t.role)) THEN
    RAISE EXCEPTION 'locked rule line removed' USING ERRCODE = 'QDSTA', DETAIL = 'LOCKED_LINE_REMOVED';
  END IF;
  SELECT coalesce(max(s.version), 0) + 1 INTO ver FROM app.posting_rule_sets s WHERE s.company_id = c AND s.event_key = ev;
  INSERT INTO app.posting_rule_sets (company_id, id, event_key, version, valid_from, drafted_by)
  VALUES (c, v, ev, ver, app_private.date_arg(p ->> 'valid_from', 'valid_from'), app.user_id());
  INSERT INTO app.posting_rule_lines (company_id, rule_set_id, event_key, line_no, group_no, side, amount_source, role, locked)
  SELECT c, v, ev, (e ->> 'line')::smallint, (e ->> 'group')::smallint, e ->> 'side', e ->> 'amount', e ->> 'role', r.control_kind IS NOT NULL
  FROM jsonb_array_elements(p -> 'lines') e JOIN app.posting_roles r ON r.key = e ->> 'role';
  INSERT INTO app.posting_conditions (company_id, rule_set_id, event_key, group_no, attribute, operator, "values")
  SELECT c, v, ev, (e ->> 'group')::smallint, e ->> 'attribute', e ->> 'operator', ARRAY(SELECT jsonb_array_elements_text(e -> 'values'))
  FROM jsonb_array_elements(coalesce(p -> 'conditions', '[]')) e;
  PERFORM app_private.record_company_event(c, app.user_id(), 'rule_set_drafted', v);
  RETURN app_private.res('posting_rule_set', v, ver);
END $$;

-- سطور مجموعة شركة بصيغة المحرك.
CREATE FUNCTION app_private.rule_set_lines(p_company uuid, p_rule_set uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('line', l.line_no, 'group', l.group_no, 'side', l.side, 'amount', l.amount_source, 'role', l.role)
    ORDER BY l.line_no), '[]')
  FROM app.posting_rule_lines l WHERE l.company_id = p_company AND l.rule_set_id = p_rule_set
$$;

-- البرهان قبل التفعيل: توازن رمزي لكل مجموعة، ولكل دور حساب افتراضي في تاريخ السريان.
CREATE FUNCTION app_private.prove_rule_set(p_company uuid, s app.posting_rule_sets) RETURNS void
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF app_private.rule_unbalanced(s.event_key, app_private.rule_set_lines(p_company, s.id)) THEN
    RAISE EXCEPTION 'rule set is unbalanced' USING ERRCODE = 'QDSTA', DETAIL = 'RULE_UNBALANCED';
  END IF;
  IF EXISTS (SELECT 1 FROM app.posting_rule_lines l WHERE l.company_id = p_company AND l.rule_set_id = s.id
             AND app_private.resolve_account(p_company, l.role, s.valid_from) IS NULL) THEN
    RAISE EXCEPTION 'role without account' USING ERRCODE = 'QDSTA', DETAIL = 'NO_ACCOUNT_FOR_ROLE';
  END IF;
END $$;

CREATE FUNCTION app_private.guard_rule_set(p_rule_set uuid, p_status text) RETURNS app.posting_rule_sets
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE s app.posting_rule_sets;
BEGIN
  PERFORM app_private.require('accounting.rules.manage');
  SELECT * INTO s FROM app.posting_rule_sets x WHERE x.company_id = app.company_id() AND x.id = p_rule_set FOR UPDATE;
  IF s.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF s.status <> p_status THEN
    RAISE EXCEPTION 'rule set is %', s.status USING ERRCODE = 'QDSTA', DETAIL = 'RULE_SET_STATE';
  END IF;
  RETURN s;
END $$;

CREATE FUNCTION app_private.do_rules_validate(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE s app.posting_rule_sets := app_private.guard_rule_set((p ->> 'rule_set')::uuid, 'draft');
BEGIN
  PERFORM app_private.prove_rule_set(s.company_id, s);
  UPDATE app.posting_rule_sets x SET status = 'validated', validated_by = app.user_id(), validated_at = now()
  WHERE x.company_id = s.company_id AND x.id = s.id;
  PERFORM app_private.record_company_event(s.company_id, app.user_id(), 'rule_set_validated', s.id);
  RETURN app_private.res('posting_rule_set', s.id, s.version);
END $$;

-- التفعيل للأمام فقط: السريان من اليوم (بتوقيت الشركة) فصاعداً وبعد آخر مجموعة فعالة للحدث؛ والبرهان يُعاد.
CREATE FUNCTION app_private.do_rules_activate(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE s app.posting_rule_sets := app_private.guard_rule_set((p ->> 'rule_set')::uuid, 'validated');
BEGIN
  IF s.valid_from < (SELECT (now() AT TIME ZONE x.timezone)::date FROM app.companies x WHERE x.id = s.company_id)
     OR EXISTS (SELECT 1 FROM app.posting_rule_sets x WHERE x.company_id = s.company_id AND x.event_key = s.event_key
                AND x.status = 'active' AND x.valid_from >= s.valid_from) THEN
    RAISE EXCEPTION 'rules activate forward only' USING ERRCODE = 'QDSTA', DETAIL = 'RULE_BACKDATED';
  END IF;
  PERFORM app_private.prove_rule_set(s.company_id, s);
  UPDATE app.posting_rule_sets x SET status = 'active', activated_by = app.user_id(), activated_at = now(), reviewed_at = now()
  WHERE x.company_id = s.company_id AND x.id = s.id;
  PERFORM app_private.record_company_event(s.company_id, app.user_id(), 'rule_set_activated', s.id);
  RETURN app_private.res('posting_rule_set', s.id, s.version);
END $$;

CREATE FUNCTION app_private.do_accounting_apply_template(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  ver smallint;
BEGIN
  PERFORM app_private.require('templates.apply');
  ver := app_private.apply_accounting_template(c, p ->> 'template', app.user_id());
  PERFORM app_private.record_company_event(c, app.user_id(), 'accounting_template_applied', c);
  RETURN app_private.res('accounting_profile', c, ver);
END $$;

-- القراءات: الدليل والأبعاد والقواعد بيانات شركة؛ يفتحها صاحب الدليل أو القواعد أو التقارير المالية بأي نطاق.
CREATE FUNCTION app.list_accounts(p_after uuid)
RETURNS TABLE (id uuid, code text, name text, type text, parent_id uuid, is_posting boolean, control_kind text, currency text, status text, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF NOT (app_private.can('coa.manage') OR app_private.can('accounting.rules.manage')) THEN
    PERFORM app_private.require_any('reports.finance');
  END IF;
  RETURN QUERY SELECT x.id, x.code, x.name, x.type, x.parent_id, x.is_posting, x.control_kind, x.currency, x.status, x.version FROM app.accounts x
  WHERE x.company_id = app.company_id() AND (p_after IS NULL OR x.id > p_after) ORDER BY x.id LIMIT 101;
END $$;

CREATE FUNCTION app.list_cost_centers(p_after uuid) RETURNS TABLE (id uuid, code text, name text, parent_id uuid, status text, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF NOT (app_private.can('coa.manage') OR app_private.can('accounting.rules.manage')) THEN
    PERFORM app_private.require_any('reports.finance');
  END IF;
  RETURN QUERY SELECT x.id, x.code, x.name, x.parent_id, x.status, x.version FROM app.cost_centers x
  WHERE x.company_id = app.company_id() AND (p_after IS NULL OR x.id > p_after) ORDER BY x.id LIMIT 101;
END $$;

CREATE FUNCTION app.list_dimensions(p_after uuid) RETURNS TABLE (id uuid, key text, name text, status text, "values" jsonb, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  IF NOT (app_private.can('coa.manage') OR app_private.can('accounting.rules.manage')) THEN
    PERFORM app_private.require_any('reports.finance');
  END IF;
  RETURN QUERY SELECT d.id, d.key, d.name, d.status,
    (SELECT coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'code', v.code, 'name', v.name, 'status', v.status) ORDER BY v.code), '[]')
     FROM app.dimension_values v WHERE v.company_id = c AND v.definition_id = d.id), d.version
  FROM app.dimension_definitions d WHERE d.company_id = c AND (p_after IS NULL OR d.id > p_after) ORDER BY d.id LIMIT 101;
END $$;

CREATE FUNCTION app.list_rule_sets(p_event text, p_after uuid)
RETURNS TABLE (id uuid, event_key text, version integer, valid_from date, status text, review_kind text, lines jsonb, conditions jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  IF NOT (app_private.can('coa.manage') OR app_private.can('accounting.rules.manage')) THEN
    PERFORM app_private.require_any('reports.finance');
  END IF;
  RETURN QUERY SELECT s.id, s.event_key, s.version, s.valid_from, s.status, s.review_kind, app_private.rule_set_lines(c, s.id),
    (SELECT coalesce(jsonb_agg(jsonb_build_object('group', k.group_no, 'attribute', k.attribute, 'operator', k.operator, 'values', to_jsonb(k."values"))
       ORDER BY k.group_no, k.attribute), '[]') FROM app.posting_conditions k WHERE k.company_id = c AND k.rule_set_id = s.id)
  FROM app.posting_rule_sets s
  WHERE s.company_id = c AND (p_event IS NULL OR s.event_key = p_event) AND (p_after IS NULL OR s.id > p_after) ORDER BY s.id LIMIT 101;
END $$;

GRANT EXECUTE ON FUNCTION app.list_accounts(uuid), app.list_cost_centers(uuid), app.list_dimensions(uuid), app.list_rule_sets(text, uuid) TO qayd_app;
