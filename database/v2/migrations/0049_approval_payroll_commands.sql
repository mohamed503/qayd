-- أوامر الموافقات والمصروفات والرواتب والسلف وقراءة «موافقاتي» (R5-06 §2–§4).
-- البوابة approval_gate تُنادى بعد فحص صلاحية المقدم وقبل أي أثر مالي: سياسة فعالة ⇒ طلب pending بالحمولة وبصمتها، بلا أثر.
-- آخر موافقة تنفّذ المعالج الأصلي في معاملة القرار نفسها بالحمولة المحفوظة، ويعيد كل فحوصه. صلاحيته تُفحص لمقدم الطلب
-- (approval_requester)، والطلب يُعلَّم executing_op = عملية القرار، فلا يصلح ضبط app.approval_request من خارج القرار.
SET LOCAL ROLE qayd_owner;

ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('approvals.set_policy', 1, 'company', 'do_approvals_set_policy', 'approvals.manage', 'company', 'high', false, false, true, 5, '{operation,branch,min_amount,steps}', true, NULL, NULL, '{}'),
  ('approvals.decide', 1, 'company', 'do_approvals_decide', NULL, 'entity', 'high', false, false, false, 1, '{request,decision,reason}', true, NULL, NULL, '{}'),
  ('approvals.cancel', 1, 'company', 'do_approvals_cancel', NULL, 'entity', 'normal', false, false, false, 1, '{request}', true, NULL, NULL, '{}'),
  ('expenses.create', 1, 'company', 'do_expenses_create', 'expenses.create', 'payload', 'normal', false, false, false, 1, '{branch,date,role,net,tax,settlement,treasury,party,description}', true, NULL, NULL, '{}'),
  ('expenses.update', 1, 'company', 'do_expenses_update', 'expenses.create', 'entity', 'normal', false, false, false, 1, '{expense,date,role,net,tax,settlement,treasury,party,description}', true, NULL, NULL, '{}'),
  ('advances.grant', 1, 'company', 'do_advances_grant', 'payroll.manage', 'company', 'high', false, false, false, 1, '{employee,amount,treasury,date}', true, NULL, NULL, '{}'),
  ('payroll.prepare', 1, 'company', 'do_payroll_prepare', 'payroll.manage', 'company', 'high', false, false, false, 500, '{branch,month,lines}', true, NULL, NULL, '{}'),
  ('payroll.approve', 1, 'company', 'do_payroll_approve', 'payroll.approve', 'entity', 'high', false, false, false, 1, '{run,reason}', true, NULL, NULL, '{}'),
  ('payroll.pay', 1, 'company', 'do_payroll_pay', NULL, 'entity', 'high', false, false, false, 1, '{run,treasury,date}', true, NULL, NULL, '{}');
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
    WHEN p_action = 'fiscal_year_opened' THEN 'fiscal_year'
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
    ELSE 'membership' END
$$;

-- المحرك --------------------------------------------------------------------
-- مقدم الطلب الذي يُنفَّذ الآن في هذه العملية (أو NULL): الطلب pending ومعلَّم بعملية القرار الجارية.
CREATE FUNCTION app_private.approval_requester() RETURNS uuid
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT r.requested_by FROM app.approval_requests r
  WHERE r.company_id = app.company_id() AND r.id = nullif(current_setting('app.approval_request', true), '')::uuid
    AND r.status = 'pending' AND r.executing_op = nullif(current_setting('app.op', true), '')::uuid
$$;

-- الفاعل: المقدم عند التنفيذ، وإلا المستخدم الحالي
CREATE FUNCTION app_private.acting_user() RETURNS uuid
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT coalesce(app_private.approval_requester(), app.user_id())
$$;

-- require للفاعل: عند التنفيذ تُفحص صلاحية المقدم الآن (بلا MFA: اجتازه وقت الطلب)، وإلا require العادي
CREATE FUNCTION app_private.require_actor(p_permission text, p_branch uuid DEFAULT NULL) RETURNS void
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v_req uuid := app_private.approval_requester();
BEGIN
  IF v_req IS NULL THEN
    PERFORM app_private.require(p_permission, p_branch);
  ELSIF app_private.decide(app.company_id(), v_req, NULL, p_permission, p_branch, NULL, NULL, NULL, false) IS DISTINCT FROM 'ok' THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
END $$;

-- السياسة الفعالة: الأخص بالفرع ثم الأحدث سرياناً؛ حدها الأدنى للمبلغ وإلا لا موافقة
CREATE FUNCTION app_private.approval_policy(p_company uuid, p_operation text, p_branch uuid, p_amount numeric) RETURNS app.approval_policies
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE pol app.approval_policies;
BEGIN
  SELECT * INTO pol FROM app.approval_policies x
  WHERE x.company_id = p_company AND x.operation = p_operation AND x.status = 'active' AND x.valid_from <= now()
    AND (x.branch_id IS NULL OR x.branch_id = p_branch)
  ORDER BY (x.branch_id IS NOT NULL) DESC, x.valid_from DESC
  LIMIT 1;
  IF pol.id IS NOT NULL AND pol.min_amount IS NOT NULL AND coalesce(p_amount, 0) < pol.min_amount THEN
    pol := NULL;
  END IF;
  RETURN pol;
END $$;

-- البوابة: عند التنفيذ تتحقق أن الطلب هو المعلَّم وأن البصمة تطابق ⇒ NULL؛ بلا سياسة ⇒ NULL؛ وإلا طلب pending
CREATE FUNCTION app_private.approval_gate(p_op uuid, p_operation text, p jsonb, p_amount numeric, p_branch uuid, p_document uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_req uuid := nullif(current_setting('app.approval_request', true), '')::uuid;
  r app.approval_requests;
  pol app.approval_policies;
  v uuid;
BEGIN
  IF v_req IS NOT NULL THEN
    SELECT * INTO r FROM app.approval_requests x WHERE x.company_id = c AND x.id = v_req;
    IF r.id IS NULL OR r.status <> 'pending' OR r.operation <> p_operation OR r.executing_op IS DISTINCT FROM p_op THEN
      RAISE EXCEPTION 'approval does not match' USING ERRCODE = 'QDSTA', DETAIL = 'APPROVAL_MISMATCH';
    END IF;
    IF r.content_hash <> md5(p::text) THEN
      RAISE EXCEPTION 'approved content changed' USING ERRCODE = 'QDSTA', DETAIL = 'CONTENT_CHANGED';
    END IF;
    RETURN NULL;
  END IF;
  pol := app_private.approval_policy(c, p_operation, p_branch, p_amount);
  IF pol.id IS NULL THEN
    RETURN NULL;
  END IF;
  v := app_private.new_id();
  INSERT INTO app.approval_requests (company_id, id, operation, payload, content_hash, amount, branch_id, document_id, policy_id, requested_by, deadline)
  VALUES (c, v, p_operation, p, md5(p::text), p_amount, p_branch, p_document, pol.id, app.user_id(), now() + interval '72 hours');
  PERFORM app_private.record_company_event(c, app.user_id(), 'approval_requested', v);
  RETURN app_private.res('approval_request', v, 1);
END $$;

-- عدد الأعضاء النشطين القادرين على الصلاحية بنطاق يغطي الفرع (أو الشركة كلها لسياسة بلا فرع)
-- حالة المستخدم يفحصها decide (principal)، فلا ربط بـapp.users الذي لا يقرؤه qayd_owner
CREATE FUNCTION app_private.capable_approvers(p_company uuid, p_permission text, p_branch uuid) RETURNS integer
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT count(*)::integer FROM app.company_memberships m
  WHERE m.company_id = p_company AND m.status = 'active'
    AND app_private.decide(p_company, m.user_id, NULL, p_permission, p_branch, NULL, NULL, NULL, false) = 'ok'
$$;

-- السياسة: إصدار جديد ويُتقاعد السابق للعملية والفرع؛ steps فارغة = تقاعد بلا بديل (تعطيل الموافقة).
-- حد بلا معتمد قادر ⇒ رفض: لكل خطوة القادرون ≥ المطلوب، وفي enforced ≥ المطلوب + 1 (مقدم محتمل لا يُحتسب).
CREATE FUNCTION app_private.do_approvals_set_policy(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_operation text := p ->> 'operation';
  v_branch uuid := (p ->> 'branch')::uuid;
  v_min numeric(18,3);
  v_steps jsonb := p -> 'steps';
  v_extra integer;
  old app.approval_policies;
  s jsonb;
  i integer := 0;
  v_req integer;
  v uuid;
  v_ver integer;
BEGIN
  PERFORM app_private.require('approvals.manage', v_branch);
  IF v_operation IS NULL OR v_operation NOT IN ('journal.post', 'journal.reverse', 'receivables.write_off', 'periods.reopen', 'payroll.approve', 'expenses.create') THEN
    PERFORM app_private.invalid('operation');
  END IF;
  IF v_branch IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.branches b WHERE b.company_id = c AND b.id = v_branch AND b.status = 'active') THEN
    PERFORM app_private.invalid('branch');
  END IF;
  IF p ? 'min_amount' AND p -> 'min_amount' <> 'null'::jsonb THEN
    v_min := app_private.parse_amount(p -> 'min_amount', 'min_amount');
  END IF;
  IF jsonb_typeof(v_steps) IS DISTINCT FROM 'array' OR jsonb_array_length(v_steps) > 5 THEN
    PERFORM app_private.invalid('steps');
  END IF;
  SELECT CASE WHEN x.sod_mode = 'enforced' THEN 1 ELSE 0 END INTO v_extra FROM app.companies x WHERE x.id = c;
  FOR s IN SELECT jsonb_array_elements(v_steps) LOOP
    IF jsonb_typeof(s) <> 'object' OR (s - '{permission,approvers}'::text[]) <> '{}'::jsonb
       OR NOT EXISTS (SELECT 1 FROM app.permissions x WHERE x.key = s ->> 'permission' AND x.kind = 'write' AND NOT starts_with(x.key, 'group.'))
       OR jsonb_typeof(s -> 'approvers') IS DISTINCT FROM 'number' OR (s ->> 'approvers') !~ '^[1-3]$' THEN
      PERFORM app_private.invalid('steps');
    END IF;
    v_req := (s ->> 'approvers')::integer;
    IF app_private.capable_approvers(c, s ->> 'permission', v_branch) < v_req + v_extra THEN
      RAISE EXCEPTION 'no capable approver for %', s ->> 'permission' USING ERRCODE = 'QDSTA', DETAIL = 'NO_CAPABLE_APPROVER';
    END IF;
  END LOOP;
  SELECT * INTO old FROM app.approval_policies x
  WHERE x.company_id = c AND x.operation = v_operation AND x.branch_id IS NOT DISTINCT FROM v_branch AND x.status = 'active' FOR UPDATE;
  IF jsonb_array_length(v_steps) = 0 THEN
    IF old.id IS NULL THEN
      PERFORM app_private.invalid('steps');
    END IF;
    UPDATE app.approval_policies x SET status = 'retired' WHERE x.company_id = c AND x.id = old.id;
    PERFORM app_private.record_company_event(c, app.user_id(), 'approval_policy_retired', old.id);
    RETURN app_private.res('approval_policy', old.id, old.version);
  END IF;
  IF old.id IS NOT NULL THEN
    UPDATE app.approval_policies x SET status = 'retired' WHERE x.company_id = c AND x.id = old.id;
  END IF;
  SELECT coalesce(max(x.version), 0) + 1 INTO v_ver FROM app.approval_policies x
  WHERE x.company_id = c AND x.operation = v_operation AND x.branch_id IS NOT DISTINCT FROM v_branch;
  v := app_private.new_id();
  INSERT INTO app.approval_policies (company_id, id, operation, version, branch_id, min_amount, created_by)
  VALUES (c, v, v_operation, v_ver, v_branch, v_min, app.user_id());
  FOR s IN SELECT jsonb_array_elements(v_steps) LOOP
    i := i + 1;
    INSERT INTO app.approval_steps (company_id, policy_id, step_no, permission_key, approvers_required)
    VALUES (c, v, i, s ->> 'permission', (s ->> 'approvers')::smallint);
  END LOOP;
  PERFORM app_private.record_company_event(c, app.user_id(), 'approval_policy_set', v);
  RETURN app_private.res('approval_policy', v, v_ver);
END $$;

-- القرار: قفل الطلب أولاً. الخطوات من السياسة المحفوظة. آخر موافقة في آخر خطوة ⇒ تنفيذ المعالج الأصلي بالحمولة المحفوظة.
CREATE FUNCTION app_private.do_approvals_decide(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  me uuid := app.user_id();
  r app.approval_requests;
  st app.approval_steps;
  v_reason text := nullif(btrim(coalesce(p ->> 'reason', '')), '');
  v_decision text := p ->> 'decision';
  v_self boolean := false;
  v_count integer;
  v_handler text;
  v_res jsonb;
  v_ver integer;
BEGIN
  PERFORM app_private.require_member();
  IF v_decision IS NULL OR v_decision NOT IN ('approve', 'reject') THEN
    PERFORM app_private.invalid('decision');
  END IF;
  IF v_reason IS NOT NULL AND char_length(v_reason) NOT BETWEEN 3 AND 300 THEN
    PERFORM app_private.invalid('reason');
  END IF;
  SELECT * INTO r FROM app.approval_requests x WHERE x.company_id = c AND x.id = (p ->> 'request')::uuid FOR UPDATE;
  IF r.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF r.status <> 'pending' THEN
    RAISE EXCEPTION 'request closed' USING ERRCODE = 'QDSTA', DETAIL = 'REQUEST_CLOSED';
  END IF;
  SELECT * INTO st FROM app.approval_steps x WHERE x.company_id = c AND x.policy_id = r.policy_id AND x.step_no = r.current_step;
  PERFORM app_private.require(st.permission_key, r.branch_id);
  -- معتمد واحد لا يقرر في خطوتين من الطلب نفسه
  IF EXISTS (SELECT 1 FROM app.approval_decisions d WHERE d.company_id = c AND d.request_id = r.id AND d.actor_id = me) THEN
    RAISE EXCEPTION 'already decided' USING ERRCODE = 'QDSTA', DETAIL = 'ALREADY_DECIDED';
  END IF;
  -- فصل المهام: المقدم لا يعتمد في enforced؛ في self_approval_logged يجوز بسبب إلزامي
  IF me = r.requested_by AND v_decision = 'approve' THEN
    IF (SELECT x.sod_mode FROM app.companies x WHERE x.id = c) IS DISTINCT FROM 'self_approval_logged' THEN
      RAISE EXCEPTION 'requester cannot approve' USING ERRCODE = 'QDSTA', DETAIL = 'SELF_APPROVAL';
    END IF;
    IF v_reason IS NULL THEN
      PERFORM app_private.invalid('reason');
    END IF;
    v_self := true;
  END IF;
  INSERT INTO app.approval_decisions (company_id, request_id, step_no, actor_id, decision, reason, self_approved)
  VALUES (c, r.id, r.current_step, me, v_decision, v_reason, v_self);
  IF v_decision = 'reject' THEN
    UPDATE app.approval_requests x SET status = 'rejected', closed_at = now() WHERE x.company_id = c AND x.id = r.id RETURNING x.version INTO v_ver;
    PERFORM app_private.record_company_event(c, me, 'approval_rejected', r.id);
    RETURN app_private.res('approval_request', r.id, v_ver);
  END IF;
  SELECT count(*) INTO v_count FROM app.approval_decisions d
  WHERE d.company_id = c AND d.request_id = r.id AND d.step_no = r.current_step AND d.decision = 'approve';
  IF v_count < st.approvers_required THEN
    UPDATE app.approval_requests x SET current_step = x.current_step WHERE x.company_id = c AND x.id = r.id RETURNING x.version INTO v_ver;
    PERFORM app_private.record_company_event(c, me, CASE WHEN v_self THEN 'approval_self_approved' ELSE 'approval_approved' END, r.id);
    RETURN app_private.res('approval_request', r.id, v_ver);
  END IF;
  IF EXISTS (SELECT 1 FROM app.approval_steps x WHERE x.company_id = c AND x.policy_id = r.policy_id AND x.step_no = r.current_step + 1) THEN
    UPDATE app.approval_requests x SET current_step = x.current_step + 1 WHERE x.company_id = c AND x.id = r.id RETURNING x.version INTO v_ver;
    PERFORM app_private.record_company_event(c, me, CASE WHEN v_self THEN 'approval_self_approved' ELSE 'approval_approved' END, r.id);
    RETURN app_private.res('approval_request', r.id, v_ver);
  END IF;
  -- التنفيذ في المعاملة نفسها: الفشل يُفشل القرار كله ويبقى الطلب pending
  SELECT ct.handler INTO v_handler FROM app.command_types ct WHERE ct.type = r.operation AND ct.scope = 'company';
  IF v_handler IS NULL THEN
    RAISE EXCEPTION 'operation % has no handler', r.operation USING ERRCODE = 'QDSTA', DETAIL = 'NO_HANDLER';
  END IF;
  UPDATE app.approval_requests x SET executing_op = p_op WHERE x.company_id = c AND x.id = r.id;
  PERFORM set_config('app.approval_request', r.id::text, true);
  EXECUTE format('SELECT app_private.%I($1, $2, $3)', v_handler) INTO v_res USING p_op, r.payload, NULL::integer;
  PERFORM set_config('app.approval_request', '', true);
  IF v_res IS NULL OR v_res ->> 'type' = 'approval_request' THEN
    RAISE EXCEPTION 'approved operation did not execute' USING ERRCODE = 'QDSTA', DETAIL = 'NOT_EXECUTED';
  END IF;
  UPDATE app.approval_requests x SET status = 'approved', closed_at = now(), executing_op = NULL, result = v_res
  WHERE x.company_id = c AND x.id = r.id RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, me, CASE WHEN v_self THEN 'approval_self_approved' ELSE 'approval_executed' END, r.id);
  RETURN app_private.res('approval_request', r.id, v_ver);
END $$;

CREATE FUNCTION app_private.do_approvals_cancel(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  r app.approval_requests;
  v_ver integer;
BEGIN
  PERFORM app_private.require_member();
  SELECT * INTO r FROM app.approval_requests x WHERE x.company_id = c AND x.id = (p ->> 'request')::uuid FOR UPDATE;
  IF r.id IS NULL OR r.requested_by <> app.user_id() THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF r.status <> 'pending' THEN
    RAISE EXCEPTION 'request closed' USING ERRCODE = 'QDSTA', DETAIL = 'REQUEST_CLOSED';
  END IF;
  UPDATE app.approval_requests x SET status = 'cancelled', closed_at = now() WHERE x.company_id = c AND x.id = r.id RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'approval_cancelled', r.id);
  RETURN app_private.res('approval_request', r.id, v_ver);
END $$;

-- إبطال طلبات مستند معلقة (المقفلة سلفاً)
CREATE FUNCTION app_private.invalidate_requests(p_document uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v uuid;
BEGIN
  FOR v IN UPDATE app.approval_requests x SET status = 'invalidated', closed_at = now()
           WHERE x.company_id = c AND x.document_id = p_document AND x.status = 'pending' RETURNING x.id LOOP
    PERFORM app_private.record_company_event(c, app.user_id(), 'approval_invalidated', v);
  END LOOP;
END $$;

-- المعالجات القائمة: البوابة بعد فحص صلاحية المقدم وقبل الأثر (نسخ 0042 و0047 كاملة) ------------------
CREATE OR REPLACE FUNCTION app_private.do_journal_post(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_branch uuid := (p ->> 'branch')::uuid;
  v_elem jsonb;
  v_lbr uuid;
  v_id uuid;
  v_amt numeric;
  v_gate jsonb;
BEGIN
  PERFORM app_private.require_actor('journal.post', v_branch);
  IF jsonb_typeof(p -> 'lines') = 'array' THEN
    FOR v_elem IN SELECT jsonb_array_elements(p -> 'lines') LOOP
      IF jsonb_typeof(v_elem) = 'object' AND v_elem ? 'branch' THEN
        BEGIN
          v_lbr := (v_elem ->> 'branch')::uuid;
        EXCEPTION WHEN invalid_text_representation THEN
          PERFORM app_private.invalid('lines');
        END;
        IF v_lbr IS NOT NULL THEN
          PERFORM app_private.require_actor('journal.post', v_lbr);
        END IF;
      END IF;
    END LOOP;
  END IF;
  BEGIN
    SELECT sum((x ->> 'debit')::numeric) INTO v_amt FROM jsonb_array_elements(p -> 'lines') x WHERE x ? 'debit';
  EXCEPTION WHEN OTHERS THEN
    v_amt := NULL;
  END;
  v_gate := app_private.approval_gate(p_op, 'journal.post', p, v_amt, v_branch);
  IF v_gate IS NOT NULL THEN
    RETURN v_gate;
  END IF;
  v_id := app_private.ledger_manual(p_op, v_branch, app_private.date_arg(p ->> 'date', 'date'), p -> 'lines', p ->> 'description', p ->> 'reason');
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'journal_posted', v_id);
  RETURN app_private.res('journal_entry', v_id, 1);
END $$;

CREATE OR REPLACE FUNCTION app_private.do_journal_reverse(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  orig app.journal_entries;
  v_date date;
  v_id uuid;
  v_gate jsonb;
BEGIN
  IF app_private.approval_requester() IS NULL THEN
    PERFORM app_private.require_any('journal.reverse');
  END IF;
  SELECT * INTO orig FROM app.journal_entries e WHERE e.company_id = c AND e.id = (p ->> 'entry')::uuid;
  IF orig.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.require_actor('journal.reverse', orig.branch_id);
  IF orig.kind = 'event' THEN
    RAISE EXCEPTION 'event entry reverses via source document' USING ERRCODE = 'QDSTA', DETAIL = 'SOURCE_DOCUMENT';
  END IF;
  IF p ? 'date' AND p ->> 'date' IS NOT NULL THEN
    v_date := app_private.date_arg(p ->> 'date', 'date');
  ELSE
    SELECT (now() AT TIME ZONE x.timezone)::date INTO v_date FROM app.companies x WHERE x.id = c;
  END IF;
  v_gate := app_private.approval_gate(p_op, 'journal.reverse', p,
    (SELECT sum(l.amount) FROM app.journal_lines l WHERE l.company_id = c AND l.entry_id = orig.id AND l.amount > 0), orig.branch_id);
  IF v_gate IS NOT NULL THEN
    RETURN v_gate;
  END IF;
  v_id := app_private.ledger_reverse(p_op, orig.id, v_date, p ->> 'reason');
  PERFORM app_private.record_company_event(c, app.user_id(), 'journal_reversed', v_id);
  RETURN app_private.res('journal_entry', v_id, 1);
END $$;

CREATE OR REPLACE FUNCTION app_private.do_receivables_write_off(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_item uuid := (p ->> 'open_item')::uuid;
  it app.open_items;
  v_amt numeric(18,3);
  v_date date := app_private.op_date(p_op);
  v_branch uuid;
  al record;
  v_from numeric(18,3);
  v_entry uuid;
  v_credit uuid;
  v_rate numeric;
  v_gate jsonb;
BEGIN
  PERFORM app_private.require_actor('writeoff.approve');
  v_amt := app_private.parse_amount(p -> 'amount', 'amount');
  IF v_amt <= 0 THEN
    PERFORM app_private.invalid('amount');
  END IF;
  PERFORM 1 FROM app.accounting_profiles x WHERE x.company_id = c FOR UPDATE;
  PERFORM app_private.lock_period_shared(c);
  SELECT * INTO it FROM app.open_items x WHERE x.company_id = c AND x.id = v_item FOR UPDATE;
  IF it.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF it.side <> 'debit' OR NOT EXISTS (SELECT 1 FROM app.accounts a WHERE a.company_id = c AND a.id = it.account_id AND a.control_kind = 'receivable') THEN
    PERFORM app_private.invalid('open_item');
  END IF;
  IF v_amt > it.open_tx THEN
    PERFORM app_private.invalid('amount');
  END IF;
  SELECT e.branch_id INTO v_branch FROM app.journal_entries e WHERE e.company_id = c AND e.id = it.entry_id;
  v_gate := app_private.approval_gate(p_op, 'receivables.write_off', p, v_amt, v_branch, it.id);
  IF v_gate IS NOT NULL THEN
    RETURN v_gate;
  END IF;
  SELECT * INTO al FROM app_private.credit_allowance(v_date);
  v_rate := (app_private.fx_rate(c, it.currency, now())).rate;
  v_from := least(v_amt, trunc(greatest(al.balance, 0) / v_rate, 3));
  v_entry := app_private.ledger_post(p_op, 'receivable_write_off', 'open_item', it.id, v_date, v_branch,
    jsonb_build_object('total', v_amt, 'from_allowance', v_from, 'to_expense', v_amt - v_from), '{}',
    app_private.subledger_context(NULL, NULL, it.party_id) || jsonb_build_object('currency', it.currency));
  SELECT o.id INTO v_credit FROM app.open_items o WHERE o.company_id = c AND o.entry_id = v_entry AND o.side = 'credit' AND o.account_id = it.account_id;
  IF v_credit IS NULL THEN
    PERFORM app_private.invalid('open_item');
  END IF;
  PERFORM app_private.allocate_items(p_op, it.id, v_credit, v_amt, 'write_off', v_entry, 'open_item', v_branch);
  PERFORM app_private.record_company_event(c, app.user_id(), 'receivable_written_off', it.id);
  RETURN app_private.res('open_item', it.id, it.version + 1);
END $$;

-- المصروفات ------------------------------------------------------------------
-- دور سطر الحدث لمصدر مبلغ في القاعدة الفعالة (بلا اسم دور)
CREATE FUNCTION app_private.event_role(p_event text, p_amount_source text, p_date date) RETURNS text
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_rule record;
  v_role text;
BEGIN
  SELECT * INTO v_rule FROM app_private.effective_rules(c, p_event, p_date);
  IF v_rule.source = 'company' THEN
    SELECT l.role INTO v_role FROM app.posting_rule_lines l WHERE l.company_id = c AND l.rule_set_id = v_rule.rule_set_id AND l.amount_source = p_amount_source
    ORDER BY l.line_no LIMIT 1;
  ELSIF v_rule.source = 'template' THEN
    SELECT l.role INTO v_role FROM app.template_rule_lines l
    WHERE l.template_key = v_rule.template_key AND l.version = v_rule.template_version AND l.event_key = p_event AND l.amount_source = p_amount_source
    ORDER BY l.line_no LIMIT 1;
  END IF;
  IF v_role IS NULL THEN
    RAISE EXCEPTION 'no posting rule for %', p_event USING ERRCODE = 'QDSTA', DETAIL = 'NO_POSTING_RULE';
  END IF;
  RETURN v_role;
END $$;

-- حقول المصروف من الحمولة بعد فحصها (الرقم والحالة يضعهما المعالج)
CREATE FUNCTION app_private.expense_values(p jsonb) RETURNS app.expenses
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  e app.expenses;
  t app.treasuries;
BEGIN
  BEGIN
    e.branch_id := (p ->> 'branch')::uuid;
    e.party_id := (p ->> 'party')::uuid;
    e.treasury_id := (p ->> 'treasury')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('payload');
  END;
  IF NOT EXISTS (SELECT 1 FROM app.branches b WHERE b.company_id = c AND b.id = e.branch_id AND b.status = 'active') THEN
    PERFORM app_private.invalid('branch');
  END IF;
  e.expense_date := app_private.date_arg(p ->> 'date', 'date');
  e.role := coalesce(p ->> 'role', app_private.event_role('expense', 'net', e.expense_date));
  IF NOT EXISTS (SELECT 1 FROM app.posting_roles r WHERE r.key = e.role AND r.status = 'active') THEN
    PERFORM app_private.invalid('role');
  END IF;
  e.net := app_private.parse_amount(p -> 'net', 'net');
  IF e.net <= 0 THEN
    PERFORM app_private.invalid('net');
  END IF;
  e.tax := CASE WHEN p ? 'tax' AND p -> 'tax' <> 'null'::jsonb THEN app_private.parse_amount(p -> 'tax', 'tax') ELSE 0 END;
  e.total := e.net + e.tax;
  e.settlement := p ->> 'settlement';
  IF e.settlement IS NULL OR e.settlement NOT IN ('cash', 'credit') THEN
    PERFORM app_private.invalid('settlement');
  END IF;
  IF e.settlement = 'cash' THEN
    IF e.party_id IS NOT NULL THEN
      PERFORM app_private.invalid('party');
    END IF;
    t := app_private.treasury_of(e.treasury_id, 'treasury');
    IF t.branch_id <> e.branch_id OR t.currency <> (SELECT x.base_currency FROM app.companies x WHERE x.id = c) THEN
      PERFORM app_private.invalid('treasury');
    END IF;
  ELSE
    IF e.treasury_id IS NOT NULL THEN
      PERFORM app_private.invalid('treasury');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM app.party_roles x WHERE x.company_id = c AND x.party_id = e.party_id AND x.role = 'supplier' AND x.status = 'active') THEN
      PERFORM app_private.invalid('party');
    END IF;
  END IF;
  e.description := btrim(coalesce(p ->> 'description', ''));
  IF char_length(e.description) NOT BETWEEN 1 AND 300 THEN
    PERFORM app_private.invalid('description');
  END IF;
  RETURN e;
END $$;

-- حمولة الطلب القانونية للمصروف (البصمة تُحسب منها عند الطلب وعند التنفيذ)
CREATE FUNCTION app_private.expense_payload(e app.expenses) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT jsonb_build_object('expense', e.id, 'branch', e.branch_id, 'date', e.expense_date, 'role', e.role, 'net', e.net, 'tax', e.tax,
    'settlement', e.settlement, 'treasury', e.treasury_id, 'party', e.party_id, 'description', e.description)
$$;

-- قيد المصروف: حدث expense بمجموعته؛ دور غير دور القاعدة ⇒ role_overrides
CREATE FUNCTION app_private.expense_post(p_op uuid, p_expense uuid) RETURNS integer
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  e app.expenses;
  v_default text;
  v_ctx jsonb;
  v_entry uuid;
  v_ver integer;
BEGIN
  SELECT * INTO e FROM app.expenses x WHERE x.company_id = c AND x.id = p_expense;
  v_default := app_private.event_role('expense', 'net', e.expense_date);
  v_ctx := app_private.subledger_context(e.treasury_id, NULL, e.party_id) || jsonb_build_object('description', e.description);
  IF e.role <> v_default THEN
    v_ctx := v_ctx || jsonb_build_object('role_overrides', jsonb_build_object(v_default, e.role));
  END IF;
  v_entry := app_private.ledger_post(p_op, 'expense', 'expense', e.id, e.expense_date, e.branch_id,
    jsonb_build_object('net', e.net, 'tax', e.tax, 'total', e.total), jsonb_build_object('settlement', e.settlement), v_ctx);
  UPDATE app.expenses x SET status = 'posted', entry_id = v_entry WHERE x.company_id = c AND x.id = e.id RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'expense_posted', e.id);
  RETURN v_ver;
END $$;

-- الإنشاء: المصروف pending_approval ثم البوابة؛ بلا سياسة ⇒ يُرحَّل فوراً. وعند التنفيذ (الحمولة فيها expense): ترحيل المعلق.
CREATE FUNCTION app_private.do_expenses_create(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  e app.expenses;
  v uuid;
  v_gate jsonb;
BEGIN
  IF p ? 'expense' THEN
    IF app_private.approval_requester() IS NULL THEN
      PERFORM app_private.invalid('expense');
    END IF;
    SELECT * INTO e FROM app.expenses x WHERE x.company_id = c AND x.id = (p ->> 'expense')::uuid FOR UPDATE;
    IF e.id IS NULL THEN
      RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
    END IF;
    PERFORM app_private.require_actor('expenses.create', e.branch_id);
    IF e.status <> 'pending_approval' THEN
      RAISE EXCEPTION 'expense posted' USING ERRCODE = 'QDSTA', DETAIL = 'EXPENSE_POSTED';
    END IF;
    PERFORM app_private.approval_gate(p_op, 'expenses.create', app_private.expense_payload(e), e.total, e.branch_id, e.id);
    RETURN app_private.res('expense', e.id, app_private.expense_post(p_op, e.id));
  END IF;
  PERFORM app_private.require('expenses.create', (p ->> 'branch')::uuid);
  e := app_private.expense_values(p);
  v := app_private.new_id();
  INSERT INTO app.expenses (company_id, id, branch_id, expense_date, role, net, tax, total, settlement, party_id, treasury_id, description, year, no, created_by)
  VALUES (c, v, e.branch_id, e.expense_date, e.role, e.net, e.tax, e.total, e.settlement, e.party_id, e.treasury_id, e.description,
    extract(year FROM e.expense_date)::smallint, app_private.next_document_no(e.branch_id, 'expense', extract(year FROM e.expense_date)::int), app.user_id());
  PERFORM app_private.record_company_event(c, app.user_id(), 'expense_created', v);
  SELECT * INTO e FROM app.expenses x WHERE x.company_id = c AND x.id = v;
  v_gate := app_private.approval_gate(p_op, 'expenses.create', app_private.expense_payload(e), e.total, e.branch_id, e.id);
  IF v_gate IS NOT NULL THEN
    RETURN v_gate;
  END IF;
  RETURN app_private.res('expense', v, app_private.expense_post(p_op, v));
END $$;

-- التعديل: منشئه، والمعلق فقط؛ يُبطل الطلب المعلق ويبدأ طلب جديد بالبصمة الجديدة (أو يُرحَّل إن لم تبقَ سياسة).
-- القفل: طلبات المستند ثم المصروف (ترتيب القرار نفسه: الطلب ثم المستند).
CREATE FUNCTION app_private.do_expenses_update(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v uuid := (p ->> 'expense')::uuid;
  e app.expenses;
  n app.expenses;
  v_merged jsonb;
  v_gate jsonb;
BEGIN
  PERFORM 1 FROM app.approval_requests x WHERE x.company_id = c AND x.document_id = v AND x.status = 'pending' ORDER BY x.id FOR UPDATE;
  SELECT * INTO e FROM app.expenses x WHERE x.company_id = c AND x.id = v FOR UPDATE;
  IF e.id IS NULL THEN
    PERFORM app_private.require_any('expenses.create');
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.require('expenses.create', e.branch_id);
  IF e.created_by <> app.user_id() THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF e.status <> 'pending_approval' THEN
    RAISE EXCEPTION 'expense posted' USING ERRCODE = 'QDSTA', DETAIL = 'EXPENSE_POSTED';
  END IF;
  v_merged := (app_private.expense_payload(e) - 'expense') || (p - 'expense');
  IF v_merged ->> 'settlement' = 'credit' AND NOT (p ? 'treasury') THEN
    v_merged := v_merged - 'treasury';
  ELSIF v_merged ->> 'settlement' = 'cash' AND NOT (p ? 'party') THEN
    v_merged := v_merged - 'party';
  END IF;
  n := app_private.expense_values(jsonb_strip_nulls(v_merged));
  UPDATE app.expenses x SET expense_date = n.expense_date, role = n.role, net = n.net, tax = n.tax, total = n.total, settlement = n.settlement,
    party_id = n.party_id, treasury_id = n.treasury_id, description = n.description
  WHERE x.company_id = c AND x.id = v;
  PERFORM app_private.record_company_event(c, app.user_id(), 'expense_updated', v);
  PERFORM app_private.invalidate_requests(v);
  SELECT * INTO e FROM app.expenses x WHERE x.company_id = c AND x.id = v;
  v_gate := app_private.approval_gate(p_op, 'expenses.create', app_private.expense_payload(e), e.total, e.branch_id, e.id);
  IF v_gate IS NOT NULL THEN
    RETURN v_gate;
  END IF;
  RETURN app_private.res('expense', v, app_private.expense_post(p_op, v));
END $$;

-- الرواتب والسلف -----------------------------------------------------------------
-- طرف بدور موظف نشط
CREATE FUNCTION app_private.is_employee(p_party uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM app.party_roles x WHERE x.company_id = app.company_id() AND x.party_id = p_party AND x.role = 'employee' AND x.status = 'active')
$$;

-- خزينة نشطة بالعملة الأساسية في الفرع (إن طُلب)
CREATE FUNCTION app_private.base_treasury(p_id text, p_branch uuid) RETURNS app.treasuries
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE t app.treasuries;
BEGIN
  BEGIN
    t := app_private.treasury_of(p_id::uuid, 'treasury');
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('treasury');
  END;
  IF t.currency <> (SELECT x.base_currency FROM app.companies x WHERE x.id = app.company_id()) OR (p_branch IS NOT NULL AND t.branch_id <> p_branch) THEN
    PERFORM app_private.invalid('treasury');
  END IF;
  RETURN t;
END $$;

-- المتبقي من سلف الموظف ناقص المحجوز للخصم في مسيرات لم تُصرف
CREATE FUNCTION app_private.advance_available(p_employee uuid) RETURNS numeric
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT coalesce((SELECT sum(a.amount - a.recovered) FROM app.employee_advances a WHERE a.company_id = app.company_id() AND a.employee_id = p_employee), 0)
    - coalesce((SELECT sum(l.advance_deduction) FROM app.payroll_lines l JOIN app.payroll_runs r ON r.company_id = l.company_id AND r.id = l.run_id
                WHERE l.company_id = app.company_id() AND l.employee_id = p_employee AND r.status <> 'paid'), 0)
$$;

CREATE FUNCTION app_private.do_advances_grant(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v uuid := app_private.new_id();
  v_emp uuid;
  v_amt numeric(18,3);
  v_date date;
  t app.treasuries;
  v_entry uuid;
BEGIN
  PERFORM app_private.require('payroll.manage');
  BEGIN
    v_emp := (p ->> 'employee')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('employee');
  END;
  IF NOT app_private.is_employee(v_emp) THEN
    PERFORM app_private.invalid('employee');
  END IF;
  v_amt := app_private.parse_amount(p -> 'amount', 'amount');
  IF v_amt <= 0 THEN
    PERFORM app_private.invalid('amount');
  END IF;
  t := app_private.base_treasury(p ->> 'treasury', NULL);
  v_date := app_private.date_arg(p ->> 'date', 'date');
  v_entry := app_private.ledger_post(p_op, 'advance_granted', 'employee_advance', v, v_date, t.branch_id, jsonb_build_object('amount', v_amt), '{}',
    app_private.subledger_context(t.id, NULL, NULL));
  INSERT INTO app.employee_advances (company_id, id, employee_id, amount, granted_at, treasury_id, entry_id)
  VALUES (c, v, v_emp, v_amt, v_date, t.id, v_entry);
  PERFORM app_private.record_company_event(c, app.user_id(), 'advance_granted', v);
  RETURN app_private.res('employee_advance', v, 1);
END $$;

-- الإعداد: بلا قيد. راتب الشهر مرة للموظف (التفرد في الجدول، ورفضه QDSTA). خصم السلفة ≤ المتاح.
CREATE FUNCTION app_private.do_payroll_prepare(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v uuid := app_private.new_id();
  v_branch uuid;
  v_month date;
  v_lines jsonb := p -> 'lines';
  v_rows jsonb := '[]'::jsonb;
  v_gross numeric(18,3) := 0;
  x jsonb;
  v_emp uuid;
  v_base numeric(18,3);
  v_allow numeric(18,3);
  v_ded numeric(18,3);
  v_adv numeric(18,3);
  v_pay numeric(18,3);
BEGIN
  PERFORM app_private.require('payroll.manage');
  BEGIN
    v_branch := (p ->> 'branch')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('branch');
  END;
  IF NOT EXISTS (SELECT 1 FROM app.branches b WHERE b.company_id = c AND b.id = v_branch AND b.status = 'active') THEN
    PERFORM app_private.invalid('branch');
  END IF;
  v_month := app_private.date_arg(p ->> 'month', 'month');
  IF extract(day FROM v_month) <> 1 THEN
    PERFORM app_private.invalid('month');
  END IF;
  IF jsonb_typeof(v_lines) IS DISTINCT FROM 'array' OR jsonb_array_length(v_lines) < 1 OR jsonb_array_length(v_lines) > 500 THEN
    PERFORM app_private.invalid('lines');
  END IF;
  FOR x IN SELECT jsonb_array_elements(v_lines) LOOP
    IF jsonb_typeof(x) <> 'object' OR (x - '{employee,base,allowances,deductions,advance_deduction}'::text[]) <> '{}'::jsonb THEN
      PERFORM app_private.invalid('lines');
    END IF;
    BEGIN
      v_emp := (x ->> 'employee')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      PERFORM app_private.invalid('lines');
    END;
    IF v_emp IS NULL OR NOT app_private.is_employee(v_emp) OR v_rows @> jsonb_build_array(jsonb_build_object('employee', v_emp)) THEN
      PERFORM app_private.invalid('lines');
    END IF;
    v_base := app_private.parse_amount(x -> 'base', 'lines');
    v_allow := CASE WHEN x ? 'allowances' THEN app_private.parse_amount(x -> 'allowances', 'lines') ELSE 0 END;
    v_ded := CASE WHEN x ? 'deductions' THEN app_private.parse_amount(x -> 'deductions', 'lines') ELSE 0 END;
    v_adv := CASE WHEN x ? 'advance_deduction' THEN app_private.parse_amount(x -> 'advance_deduction', 'advance_deduction') ELSE 0 END;
    v_pay := v_base + v_allow - v_ded;
    IF v_pay < 0 THEN
      PERFORM app_private.invalid('lines');
    END IF;
    IF v_adv > v_pay THEN
      PERFORM app_private.invalid('advance_deduction');
    END IF;
    v_rows := v_rows || jsonb_build_array(jsonb_build_object('employee', v_emp, 'base', v_base, 'allowances', v_allow, 'deductions', v_ded,
      'advance_deduction', v_adv, 'payable', v_pay));
    v_gross := v_gross + v_pay;
  END LOOP;
  -- السلف: أقفال صفوف الموظفين بالمعرّف، ثم الحد
  PERFORM 1 FROM app.employee_advances a WHERE a.company_id = c
    AND a.employee_id IN (SELECT (r ->> 'employee')::uuid FROM jsonb_array_elements(v_rows) r WHERE (r ->> 'advance_deduction')::numeric > 0)
  ORDER BY a.id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_rows) r
             WHERE (r ->> 'advance_deduction')::numeric > 0 AND (r ->> 'advance_deduction')::numeric > app_private.advance_available((r ->> 'employee')::uuid)) THEN
    PERFORM app_private.invalid('advance_deduction');
  END IF;
  INSERT INTO app.payroll_runs (company_id, id, branch_id, month, gross_total, prepared_by) VALUES (c, v, v_branch, v_month, v_gross, app.user_id());
  BEGIN
    INSERT INTO app.payroll_lines (company_id, run_id, employee_id, month, base, allowances, deductions, advance_deduction, payable, net)
    SELECT c, v, (r ->> 'employee')::uuid, v_month, (r ->> 'base')::numeric, (r ->> 'allowances')::numeric, (r ->> 'deductions')::numeric,
      (r ->> 'advance_deduction')::numeric, (r ->> 'payable')::numeric, (r ->> 'payable')::numeric - (r ->> 'advance_deduction')::numeric
    FROM jsonb_array_elements(v_rows) r;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'employee already paid for this month' USING ERRCODE = 'QDSTA', DETAIL = 'PAYROLL_DUPLICATE';
  END;
  PERFORM app_private.record_company_event(c, app.user_id(), 'payroll_prepared', v);
  RETURN app_private.res('payroll_run', v, 1);
END $$;

-- الاعتماد: فصل المهام payroll.manage × payroll.approve للفاعل، ثم البوابة، ثم قيد الاستحقاق بمبلغ Σ payable
CREATE FUNCTION app_private.do_payroll_approve(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  run app.payroll_runs;
  v_actor uuid := app_private.acting_user();
  v_reason text := nullif(btrim(coalesce(p ->> 'reason', '')), '');
  v_self boolean := false;
  v_gate jsonb;
  v_entry uuid;
  v_date date;
  v_ver integer;
BEGIN
  PERFORM app_private.require_actor('payroll.approve');
  IF v_reason IS NOT NULL AND char_length(v_reason) NOT BETWEEN 3 AND 300 THEN
    PERFORM app_private.invalid('reason');
  END IF;
  SELECT * INTO run FROM app.payroll_runs x WHERE x.company_id = c AND x.id = (p ->> 'run')::uuid FOR UPDATE;
  IF run.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF run.status <> 'draft' THEN
    RAISE EXCEPTION 'payroll run is %', run.status USING ERRCODE = 'QDSTA', DETAIL = 'RUN_NOT_DRAFT';
  END IF;
  IF v_actor = run.prepared_by AND EXISTS (SELECT 1 FROM app.sod_rules s WHERE s.permission_a = 'payroll.approve' AND s.permission_b = 'payroll.manage'
                                           AND s.level IN ('same_document', 'both')) THEN
    IF (SELECT x.sod_mode FROM app.companies x WHERE x.id = c) IS DISTINCT FROM 'self_approval_logged' OR v_reason IS NULL THEN
      RAISE EXCEPTION 'separation of duties: payroll.manage x payroll.approve' USING ERRCODE = 'QDSOD';
    END IF;
    v_self := true;
  END IF;
  v_gate := app_private.approval_gate(p_op, 'payroll.approve', p, run.gross_total, run.branch_id, run.id);
  IF v_gate IS NOT NULL THEN
    RETURN v_gate;
  END IF;
  v_date := least((run.month + interval '1 month' - interval '1 day')::date, app_private.op_date(p_op));
  v_entry := app_private.ledger_post(p_op, 'payroll_accrued', 'payroll_run', run.id, v_date, run.branch_id,
    jsonb_build_object('amount', run.gross_total), '{}', '{}');
  UPDATE app.payroll_runs x SET status = 'approved', approved_by = v_actor, accrual_entry_id = v_entry
  WHERE x.company_id = c AND x.id = run.id RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), CASE WHEN v_self THEN 'payroll_self_approved' ELSE 'payroll_approved' END, run.id);
  RETURN app_private.res('payroll_run', run.id, v_ver);
END $$;

-- الصرف: المعتمد فقط ومرة. القفل: رأس المسير ← السلف (بالموظف ثم الأقدم) ← القيد (L6، الخزينة، L7).
-- قيد payroll_paid: payable = Σ payable، net = Σ net، advances = Σ advance_deduction؛ والاسترداد بالأقدم أولاً.
CREATE FUNCTION app_private.do_payroll_pay(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  run app.payroll_runs;
  t app.treasuries;
  v_date date;
  v_payable numeric(18,3);
  v_net numeric(18,3);
  v_adv numeric(18,3);
  l record;
  a record;
  v_left numeric(18,3);
  v_take numeric(18,3);
  v_entry uuid;
  v_ver integer;
BEGIN
  SELECT * INTO run FROM app.payroll_runs x WHERE x.company_id = c AND x.id = (p ->> 'run')::uuid FOR UPDATE;
  IF run.id IS NULL THEN
    PERFORM app_private.require_member();
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT (app_private.can('payroll.approve') OR app_private.can('payments.disburse', run.branch_id)) THEN
    PERFORM app_private.require('payroll.approve');
  END IF;
  IF run.status <> 'approved' THEN
    RAISE EXCEPTION 'payroll run is %', run.status USING ERRCODE = 'QDSTA', DETAIL = CASE run.status WHEN 'paid' THEN 'RUN_PAID' ELSE 'RUN_NOT_APPROVED' END;
  END IF;
  t := app_private.base_treasury(p ->> 'treasury', run.branch_id);
  v_date := app_private.date_arg(p ->> 'date', 'date');
  SELECT sum(x.payable), sum(x.net), sum(x.advance_deduction) INTO v_payable, v_net, v_adv
  FROM app.payroll_lines x WHERE x.company_id = c AND x.run_id = run.id;
  FOR l IN SELECT x.employee_id, x.advance_deduction FROM app.payroll_lines x
           WHERE x.company_id = c AND x.run_id = run.id AND x.advance_deduction > 0 ORDER BY x.employee_id LOOP
    v_left := l.advance_deduction;
    FOR a IN SELECT x.id, x.amount - x.recovered AS open FROM app.employee_advances x
             WHERE x.company_id = c AND x.employee_id = l.employee_id AND x.recovered < x.amount
             ORDER BY x.granted_at, x.id FOR UPDATE LOOP
      EXIT WHEN v_left = 0;
      v_take := least(v_left, a.open);
      UPDATE app.employee_advances x SET recovered = x.recovered + v_take WHERE x.company_id = c AND x.id = a.id;
      v_left := v_left - v_take;
    END LOOP;
    IF v_left > 0 THEN
      PERFORM app_private.invalid('advance_deduction');
    END IF;
  END LOOP;
  v_entry := app_private.ledger_post(p_op, 'payroll_paid', 'payroll_run', run.id, v_date, run.branch_id,
    jsonb_build_object('payable', v_payable, 'net', v_net, 'advances', v_adv), '{}', app_private.subledger_context(t.id, NULL, NULL));
  UPDATE app.payroll_runs x SET status = 'paid', paid_by = app.user_id(), treasury_id = t.id, payment_entry_id = v_entry
  WHERE x.company_id = c AND x.id = run.id RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'payroll_paid', run.id);
  RETURN app_private.res('payroll_run', run.id, v_ver);
END $$;

-- «موافقاتي»: المعتمدون والمالية؛ المتأخر ظاهر (لا اعتماد تلقائي)، وcan_decide للمستخدم الحالي
CREATE FUNCTION app.list_approval_requests(p_status text, p_after uuid)
RETURNS TABLE (id uuid, operation text, amount numeric(18,3), branch_id uuid, document_id uuid, requested_by uuid, status text,
  current_step smallint, steps integer, deadline timestamptz, overdue boolean, can_decide boolean, created_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  me uuid := app.user_id();
  v_mode text;
BEGIN
  PERFORM app_private.require_member();
  IF NOT (app_private.can('approvals.manage') OR app_private.can('writeoff.approve') OR app_private.can('payroll.approve')) THEN
    PERFORM app_private.require_any('reports.finance');
  END IF;
  -- حالة مجهولة ⇒ قائمة فارغة (مسار القراءة لا يعلن QDVAL: يصير 500)
  SELECT x.sod_mode INTO v_mode FROM app.companies x WHERE x.id = c;
  RETURN QUERY
  SELECT r.id, r.operation, r.amount, r.branch_id, r.document_id, r.requested_by, r.status, r.current_step,
    (SELECT count(*)::integer FROM app.approval_steps s WHERE s.company_id = c AND s.policy_id = r.policy_id),
    r.deadline, r.status = 'pending' AND r.deadline < now(),
    r.status = 'pending' AND (r.requested_by <> me OR v_mode = 'self_approval_logged')
      AND app_private.can((SELECT s.permission_key FROM app.approval_steps s WHERE s.company_id = c AND s.policy_id = r.policy_id AND s.step_no = r.current_step), r.branch_id)
      AND NOT EXISTS (SELECT 1 FROM app.approval_decisions d WHERE d.company_id = c AND d.request_id = r.id AND d.actor_id = me),
    r.created_at, r.version
  FROM app.approval_requests r
  WHERE r.company_id = c AND (p_status IS NULL OR r.status = p_status) AND (p_after IS NULL OR r.id > p_after)
  ORDER BY r.id
  LIMIT 101;
END $$;

GRANT EXECUTE ON FUNCTION app.list_approval_requests(text, uuid) TO qayd_app;
