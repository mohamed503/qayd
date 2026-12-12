-- إنشاء فرع ومخزن ونقطة بيع بأرقام تلقائية (R6-01 §4.6، E19): الرقم من العدّاد (0053) لا من الواجهة،
-- والفرع يأخذ اختصار مستنداته (0056) صريحاً أو افتراضياً.
SET LOCAL ROLE qayd_owner;

ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('org.create_branch', 1, 'company', 'do_org_create_branch', 'branches.manage', 'company', 'high', false, false, false, 1, '{name,prefix}', true, NULL, NULL, '{}'),
  ('org.create_warehouse', 1, 'company', 'do_org_create_warehouse', 'warehouses.manage', 'payload', 'high', false, false, false, 1, '{branch,name,kind}', true, NULL, NULL, '{}'),
  ('org.create_register', 1, 'company', 'do_org_create_register', 'registers.manage', 'payload', 'high', false, false, false, 1, '{branch,warehouse,name}', true, NULL, NULL, '{}');
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;

CREATE FUNCTION app_private.valid_name(p jsonb) RETURNS text
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF char_length(btrim(coalesce(p ->> 'name', ''))) NOT BETWEEN 1 AND 120 THEN
    PERFORM app_private.invalid('name');
  END IF;
  RETURN btrim(p ->> 'name');
END $$;

-- فرع: على مستوى الشركة، ويخدم أنشطتها الفعالة. الاختصار المكرر ⇒ 409.
CREATE FUNCTION app_private.do_org_create_branch(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v uuid := app_private.new_id();
  n text := app_private.valid_name(p);
BEGIN
  PERFORM app_private.require('branches.manage');
  IF p ? 'prefix' AND coalesce(p ->> 'prefix', '') !~ '^[A-Z][A-Z0-9]{1,4}$' THEN
    PERFORM app_private.invalid('prefix');
  END IF;
  INSERT INTO app.branches (id, company_id, name, doc_prefix) VALUES (v, c, n, p ->> 'prefix');
  INSERT INTO app.branch_activities (company_id, branch_id, activity_id)
    SELECT c, v, a.id FROM app.activities a WHERE a.company_id = c AND a.status = 'active';
  PERFORM app_private.record_company_event(c, app.user_id(), 'branch_created', v);
  RETURN app_private.res('branch', v, 1);
END $$;

-- الفرع الفعال في الشركة وإلا 422 على branch (لا تمييز بين غير الموجود وغير الفعال)
CREATE FUNCTION app_private.active_branch(p jsonb) RETURNS uuid
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE b uuid;
BEGIN
  SELECT x.id INTO b FROM app.branches x WHERE x.company_id = app.company_id() AND x.id = (p ->> 'branch')::uuid AND x.status = 'active';
  IF b IS NULL THEN
    PERFORM app_private.invalid('branch');
  END IF;
  RETURN b;
END $$;

-- مخزن: في نطاق الفرع، والبيعي (sales، central) يُربط بالفرع للبيع.
CREATE FUNCTION app_private.do_org_create_warehouse(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v uuid := app_private.new_id();
  b uuid;
  n text := app_private.valid_name(p);
BEGIN
  PERFORM app_private.require('warehouses.manage', (p ->> 'branch')::uuid);
  b := app_private.active_branch(p);
  IF coalesce(p ->> 'kind', '') NOT IN ('sales', 'central', 'transit', 'quarantine', 'damaged') THEN
    PERFORM app_private.invalid('kind');
  END IF;
  INSERT INTO app.warehouses (id, company_id, home_branch_id, name, kind) VALUES (v, c, b, n, p ->> 'kind');
  IF p ->> 'kind' IN ('sales', 'central') THEN
    INSERT INTO app.branch_warehouses (company_id, branch_id, warehouse_id) VALUES (c, b, v);
  END IF;
  PERFORM app_private.record_company_event(c, app.user_id(), 'warehouse_created', v);
  RETURN app_private.res('warehouse', v, 1);
END $$;

-- نقطة بيع: في نطاق الفرع، على مخزن بيعي مربوط بالفرع.
CREATE FUNCTION app_private.do_org_create_register(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v uuid := app_private.new_id();
  b uuid;
  n text := app_private.valid_name(p);
BEGIN
  PERFORM app_private.require('registers.manage', (p ->> 'branch')::uuid);
  b := app_private.active_branch(p);
  IF NOT EXISTS (SELECT 1 FROM app.branch_warehouses x JOIN app.warehouses w ON w.company_id = x.company_id AND w.id = x.warehouse_id
      WHERE x.company_id = c AND x.branch_id = b AND x.warehouse_id = (p ->> 'warehouse')::uuid AND w.status = 'active' AND w.is_sellable) THEN
    PERFORM app_private.invalid('warehouse');
  END IF;
  INSERT INTO app.pos_registers (id, company_id, branch_id, default_warehouse_id, name) VALUES (v, c, b, (p ->> 'warehouse')::uuid, n);
  PERFORM app_private.record_company_event(c, app.user_id(), 'register_created', v);
  RETURN app_private.res('register', v, 1);
END $$;

-- /registers يقبل registers.manage أيضاً (شاشة الإدارة)، بنطاق فروعه
CREATE OR REPLACE FUNCTION app.list_registers(p_after uuid) RETURNS TABLE (id uuid, code text, name text, branch_id uuid, status text, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  x record;
  v_company uuid := app.company_id();
  v_view text;
  v_manage text;
  v_regs uuid[] := '{}';
  v_branches uuid[] := '{}';
BEGIN
  SELECT * INTO x FROM app_private.current_ctx();
  SELECT s.reason INTO v_view FROM app_private.scope_of(x.company, x.usr, x.session, 'pos.view', NULL) s;
  SELECT s.reason INTO v_manage FROM app_private.scope_of(x.company, x.usr, x.session, 'registers.manage', NULL) s;
  IF v_manage IS NOT NULL OR x.company IS NULL THEN
    PERFORM app_private.require_any('pos.view');
  END IF;
  IF (v_view IS NULL AND app_private.scope_is_all('pos.view')) OR (v_manage IS NULL AND app_private.scope_is_all('registers.manage')) THEN
    RETURN QUERY SELECT r.id, r.code, r.name, r.branch_id, r.status, r.version FROM app.pos_registers r
    WHERE r.company_id = v_company AND (p_after IS NULL OR r.id > p_after) ORDER BY r.id LIMIT 101;
  ELSE
    IF v_view IS NULL THEN v_regs := app_private.scope_registers('pos.view'); END IF;
    IF v_manage IS NULL THEN v_branches := app_private.scope_branches('registers.manage'); END IF;
    RETURN QUERY SELECT r.id, r.code, r.name, r.branch_id, r.status, r.version FROM app.pos_registers r
    WHERE r.company_id = v_company AND (r.id = ANY (v_regs) OR r.branch_id = ANY (v_branches)) AND (p_after IS NULL OR r.id > p_after) ORDER BY r.id LIMIT 101;
  END IF;
END $$;

-- نوع الكيان في التدقيق للأحداث الثلاثة (نسخة 0051 مع سطر R6-1)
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
    WHEN p_action IN ('branch_created', 'warehouse_created', 'register_created') THEN left(p_action, -8) -- R6-1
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
    WHEN p_action LIKE 'stock\_writedown\_%' THEN 'stock_writedown'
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
    WHEN p_action LIKE 'journal\_%' THEN 'journal_entry'
    WHEN p_action LIKE 'fiscal\_year\_%' THEN 'fiscal_year'
    WHEN p_action = 'branch_locked' THEN 'branch_lock'
    WHEN p_action LIKE 'party\_%' THEN 'party'
    WHEN p_action LIKE 'treasury\_transfer\_%' THEN 'treasury_transfer'
    WHEN p_action LIKE 'treasury\_%' THEN 'treasury'
    WHEN p_action LIKE 'payment\_%' THEN 'payment'
    WHEN p_action = 'allocation_recorded' THEN 'allocation'
    WHEN p_action = 'receivable_written_off' THEN 'open_item'
    WHEN p_action = 'credit_allowance_set' THEN 'credit_allowance'
    WHEN p_action = 'fx_policy_set' THEN 'fx_rate_policy'
    WHEN p_action = 'fx_revalued' THEN 'fx_revaluation'
    WHEN p_action LIKE 'fx\_rate\_%' THEN 'fx_rate'
    WHEN p_action LIKE 'approval\_policy\_%' THEN 'approval_policy'
    WHEN p_action LIKE 'approval\_%' THEN 'approval_request'
    WHEN p_action LIKE 'expense\_%' THEN 'expense'
    WHEN p_action LIKE 'payroll\_%' THEN 'payroll_run'
    WHEN p_action = 'advance_granted' THEN 'employee_advance'
    WHEN p_action LIKE 'period\_%' THEN 'period'
    ELSE 'membership' END
$$;
