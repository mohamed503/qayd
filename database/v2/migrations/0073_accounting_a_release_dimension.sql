-- R6-3 الجزء أ (4): إلغاء البُعد الإلزامي عن حساب (accounts.release_dimension) بسبب وتدقيق، حتى لا يعلق المحاسب
-- على بُعد أُضيف بالخطأ. القاعدة كانت لا تُحذف أبداً (t40_keep في 0041)؛ صار الحذف مسموحاً من هذا الأمر وحده
-- (علم المعاملة app.releasing_dimension، كنمط app.enabling_tracking في 0032)، والتعديل ممنوع كما كان.
-- الأثر في سجل التدقيق: account_dimension_released بالحساب والسبب. إعادة الإلزام بعدها بالأمر القديم نفسه.
SET LOCAL ROLE qayd_owner;

CREATE FUNCTION app_private.guard_dimension_rule_keep() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('app.releasing_dimension', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'rows of % are never deleted', TG_TABLE_NAME USING ERRCODE = '23001';
END $$;

DROP TRIGGER t40_keep ON app.account_dimension_rules;
CREATE TRIGGER t40_keep BEFORE UPDATE OR DELETE ON app.account_dimension_rules FOR EACH ROW EXECUTE FUNCTION app_private.guard_dimension_rule_keep();

ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('accounts.release_dimension', 1, 'company', 'do_accounts_release_dimension', 'coa.manage', 'company', 'high', true, false, false, 1, '{account,dimension,reason}', true, NULL, NULL, '{}');
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;

CREATE FUNCTION app_private.do_accounts_release_dimension(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_acc uuid := (p ->> 'account')::uuid;
  v_def uuid;
BEGIN
  PERFORM app_private.require('coa.manage');
  IF NOT EXISTS (SELECT 1 FROM app.accounts a WHERE a.company_id = c AND a.id = v_acc) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT d.id INTO v_def FROM app.dimension_definitions d WHERE d.company_id = c AND d.key = p ->> 'dimension';
  IF v_def IS NULL THEN
    PERFORM app_private.invalid('dimension');
  END IF;
  PERFORM set_config('app.releasing_dimension', 'on', true);
  DELETE FROM app.account_dimension_rules r WHERE r.company_id = c AND r.account_id = v_acc AND r.definition_id = v_def;
  IF NOT FOUND THEN
    PERFORM set_config('app.releasing_dimension', '', true);
    PERFORM app_private.invalid_why('dimension', 'DIMENSION_NOT_REQUIRED', NULL);
  END IF;
  PERFORM set_config('app.releasing_dimension', '', true);
  PERFORM app_private.record_company_event(c, app.user_id(), 'account_dimension_released', v_acc);
  RETURN app_private.res('account', v_acc);
END $$;
