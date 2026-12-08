-- أوامر وقراءات الأطراف والخزائن والقبض والصرف (R5-04 §5–§6). كل أمر مال يكتب قيده عبر ledger_post وحده.
-- سياق الدفاتر المساعدة يُبنى من posting_roles بنوع المراقبة (لا اسم دور حرفي، G11).
SET LOCAL ROLE qayd_owner;

ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('parties.create', 1, 'company', 'do_parties_create', NULL, 'company', 'normal', false, false, false, 4, '{kind,name,roles}', true, NULL, NULL, '{}'),
  ('parties.add_role', 1, 'company', 'do_parties_add_role', NULL, 'entity', 'normal', false, false, false, 1, '{party,role}', true, NULL, NULL, '{}'),
  ('treasuries.create', 1, 'company', 'do_treasuries_create', 'settings.manage', 'payload', 'high', false, false, false, 1, '{kind,name,branch,register,account}', true, NULL, NULL, '{}'),
  ('payments.receive', 1, 'company', 'do_payments_receive', 'payments.collect', 'payload', 'high', false, false, false, 50, '{party,branch,date,splits,allocations,recovery}', true, NULL, NULL, '{}'),
  ('payments.disburse', 1, 'company', 'do_payments_disburse', 'payments.disburse', 'payload', 'high', false, false, false, 50, '{party,branch,date,splits,allocations,reason}', true, NULL, NULL, '{}'),
  ('payments.allocate', 1, 'company', 'do_payments_allocate', NULL, 'entity', 'high', false, false, false, 1, '{debit_item,credit_item,amount}', true, NULL, NULL, '{}'),
  ('treasury.transfer', 1, 'company', 'do_treasury_transfer', 'treasury.transfer', 'payload', 'high', false, false, false, 1, '{from,to,amount}', true, NULL, NULL, '{}'),
  ('treasury.receive_transfer', 1, 'company', 'do_treasury_receive_transfer', 'treasury.count', 'entity', 'high', false, false, false, 1, '{transfer,counted}', true, NULL, NULL, '{}'),
  ('treasury.count', 1, 'company', 'do_treasury_count', 'treasury.count', 'payload', 'high', false, false, false, 1, '{treasury,counted,reason}', true, NULL, NULL, '{}'),
  ('credit.set_limit', 1, 'company', 'do_credit_set_limit', 'credit.override', 'entity', 'high', false, false, false, 1, '{party,limit}', true, NULL, NULL, '{}'),
  ('receivables.set_allowance', 1, 'company', 'do_receivables_set_allowance', 'writeoff.approve', 'company', 'high', true, false, false, 1, '{target,reason}', true, NULL, NULL, '{}'),
  ('receivables.write_off', 1, 'company', 'do_receivables_write_off', 'writeoff.approve', 'company', 'high', true, false, false, 1, '{open_item,amount,reason}', true, NULL, NULL, '{}');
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
    ELSE 'membership' END
$$;

-- مساعدات --------------------------------------------------------------------
-- سياق الدفاتر المساعدة بلا اسم دور: كل دور مراقبة خزينة ⇒ خزينة (التابع لحساب الخزينة ⇒ p_main، وغيره كالطريق ⇒ p_other)،
-- وكل دور مراقبة ذمم أو عهدة ⇒ الطرف.
CREATE FUNCTION app_private.subledger_context(p_main uuid, p_other uuid, p_party uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT jsonb_build_object(
    'treasuries', coalesce((SELECT jsonb_object_agg(r.key, CASE WHEN r.account_from_treasury THEN p_main ELSE coalesce(p_other, p_main) END)
                            FROM app.posting_roles r WHERE r.control_kind = 'treasury' AND p_main IS NOT NULL), '{}'::jsonb),
    'parties', coalesce((SELECT jsonb_object_agg(r.key, p_party)
                         FROM app.posting_roles r WHERE r.control_kind = ANY ('{receivable,payable,custody}'::text[]) AND p_party IS NOT NULL), '{}'::jsonb))
$$;

-- تاريخ العملية بتوقيت الشركة
CREATE FUNCTION app_private.op_date(p_op uuid) RETURNS date
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT (coalesce((SELECT o.occurred_at FROM app.operations o WHERE o.company_id = x.id AND o.operation_id = p_op), now()) AT TIME ZONE x.timezone)::date
  FROM app.companies x WHERE x.id = app.company_id()
$$;

-- صلاحية إدارة الطرف بدوره
CREATE FUNCTION app_private.party_role_permission(p_role text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT CASE p_role WHEN 'customer' THEN 'customers.manage' WHEN 'supplier' THEN 'procurement.manage_suppliers'
    WHEN 'employee' THEN 'payroll.manage' WHEN 'courier' THEN 'logistics.manage_partners' END
$$;

-- رصيد مخصص الخسائر الائتمانية (دائن موجب): حسابه دور الجانب الدائن في قاعدة حدث التكوين الفعالة، بلا اسم دور.
CREATE FUNCTION app_private.credit_allowance(p_date date, OUT account_id uuid, OUT balance numeric)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_rule record;
  v_role text;
BEGIN
  SELECT * INTO v_rule FROM app_private.effective_rules(c, 'credit_loss_provision', p_date);
  IF v_rule.source = 'company' THEN
    SELECT l.role INTO v_role FROM app.posting_rule_lines l WHERE l.company_id = c AND l.rule_set_id = v_rule.rule_set_id AND l.side = 'credit' ORDER BY l.line_no LIMIT 1;
  ELSIF v_rule.source = 'template' THEN
    SELECT l.role INTO v_role FROM app.template_rule_lines l
    WHERE l.template_key = v_rule.template_key AND l.version = v_rule.template_version AND l.event_key = 'credit_loss_provision' AND l.side = 'credit'
    ORDER BY l.line_no LIMIT 1;
  END IF;
  IF v_role IS NULL THEN
    RAISE EXCEPTION 'no posting rule for credit_loss_provision' USING ERRCODE = 'QDSTA', DETAIL = 'NO_POSTING_RULE';
  END IF;
  account_id := app_private.resolve_account(c, v_role, p_date);
  IF account_id IS NULL THEN
    RAISE EXCEPTION 'no account for allowance' USING ERRCODE = 'QDSTA', DETAIL = 'NO_ACCOUNT_FOR_ROLE';
  END IF;
  SELECT -coalesce(sum(l.amount), 0) INTO balance FROM app.journal_lines l
  WHERE l.company_id = c AND l.account_id = credit_allowance.account_id AND l.book = 'main';
END $$;

-- خزينة نشطة للشركة، وإلا invalid(field)
CREATE FUNCTION app_private.treasury_of(p_id uuid, p_field text) RETURNS app.treasuries
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE t app.treasuries;
BEGIN
  SELECT * INTO t FROM app.treasuries x WHERE x.company_id = app.company_id() AND x.id = p_id AND x.status = 'active';
  IF t.id IS NULL THEN
    PERFORM app_private.invalid(p_field);
  END IF;
  RETURN t;
END $$;

-- تخصيص بند مدين لبند دائن (البندان مقفلان سلفاً): نفس الطرف والحساب والعملة، والمبلغ ≤ المفتوح في الاثنين.
CREATE FUNCTION app_private.allocate_items(p_op uuid, p_debit uuid, p_credit uuid, p_amount numeric, p_kind text, p_entry uuid, p_field text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d app.open_items;
  k app.open_items;
  v_id uuid := app_private.new_id();
BEGIN
  SELECT * INTO d FROM app.open_items x WHERE x.company_id = c AND x.id = p_debit;
  SELECT * INTO k FROM app.open_items x WHERE x.company_id = c AND x.id = p_credit;
  IF d.id IS NULL OR k.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF d.side <> 'debit' OR k.side <> 'credit' OR d.party_id <> k.party_id OR d.account_id <> k.account_id OR d.currency <> k.currency THEN
    PERFORM app_private.invalid(p_field);
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount > d.open OR p_amount > k.open THEN
    PERFORM app_private.invalid('amount');
  END IF;
  UPDATE app.open_items x SET open = x.open - p_amount WHERE x.company_id = c AND x.id IN (p_debit, p_credit);
  INSERT INTO app.allocations (company_id, id, debit_item_id, credit_item_id, amount, kind, entry_id, actor_id, operation_id)
  VALUES (c, v_id, p_debit, p_credit, p_amount, p_kind, p_entry, app.user_id(), p_op);
  RETURN v_id;
END $$;

-- الأطراف --------------------------------------------------------------------
CREATE FUNCTION app_private.do_parties_create(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v uuid := app_private.new_id();
  v_roles text[];
  v_role text;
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
  INSERT INTO app.parties (company_id, id, kind, name) VALUES (c, v, p ->> 'kind', btrim(p ->> 'name'));
  INSERT INTO app.party_roles (company_id, party_id, role, created_by) SELECT c, v, x, app.user_id() FROM unnest(v_roles) x;
  PERFORM app_private.record_company_event(c, app.user_id(), 'party_created', v);
  RETURN app_private.res('party', v, 1);
END $$;

CREATE FUNCTION app_private.do_parties_add_role(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v uuid := (p ->> 'party')::uuid;
  v_perm text := app_private.party_role_permission(p ->> 'role');
  v_ver integer;
BEGIN
  IF v_perm IS NULL THEN
    PERFORM app_private.invalid('role');
  END IF;
  PERFORM app_private.require_any(v_perm);
  SELECT x.version INTO v_ver FROM app.parties x WHERE x.company_id = c AND x.id = v FOR UPDATE;
  IF v_ver IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF EXISTS (SELECT 1 FROM app.party_roles x WHERE x.company_id = c AND x.party_id = v AND x.role = p ->> 'role') THEN
    RAISE EXCEPTION 'party already has role' USING ERRCODE = 'QDSTA', DETAIL = 'ROLE_EXISTS';
  END IF;
  INSERT INTO app.party_roles (company_id, party_id, role, created_by) VALUES (c, v, p ->> 'role', app.user_id());
  PERFORM app_private.record_company_event(c, app.user_id(), 'party_role_added', v);
  RETURN app_private.res('party', v, v_ver);
END $$;

-- الخزائن --------------------------------------------------------------------
CREATE FUNCTION app_private.do_treasuries_create(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v uuid := app_private.new_id();
  v_branch uuid := (p ->> 'branch')::uuid;
  v_reg uuid := (p ->> 'register')::uuid;
  v_acc uuid := (p ->> 'account')::uuid;
  v_kind text := p ->> 'kind';
BEGIN
  PERFORM app_private.require('settings.manage', v_branch);
  IF NOT EXISTS (SELECT 1 FROM app.branches b WHERE b.company_id = c AND b.id = v_branch AND b.status = 'active') THEN
    PERFORM app_private.invalid('branch');
  END IF;
  IF v_kind IS NULL OR v_kind NOT IN ('drawer', 'safe', 'bank', 'wallet', 'terminal') THEN
    PERFORM app_private.invalid('kind');
  END IF;
  IF char_length(btrim(coalesce(p ->> 'name', ''))) NOT BETWEEN 1 AND 120 THEN
    PERFORM app_private.invalid('name');
  END IF;
  IF (v_kind = 'drawer') <> (v_reg IS NOT NULL)
     OR (v_reg IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.pos_registers r WHERE r.company_id = c AND r.id = v_reg AND r.branch_id = v_branch AND r.status = 'active')) THEN
    PERFORM app_private.invalid('register');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.accounts a WHERE a.company_id = c AND a.id = v_acc AND a.is_posting AND a.status = 'active' AND a.control_kind = 'treasury') THEN
    PERFORM app_private.invalid('account');
  END IF;
  IF v_reg IS NOT NULL AND EXISTS (SELECT 1 FROM app.treasuries t WHERE t.company_id = c AND t.register_id = v_reg) THEN
    RAISE EXCEPTION 'register already has a drawer' USING ERRCODE = 'QDSTA', DETAIL = 'DRAWER_EXISTS';
  END IF;
  INSERT INTO app.treasuries (company_id, id, kind, name, branch_id, register_id, account_id, currency)
  SELECT c, v, v_kind, btrim(p ->> 'name'), v_branch, v_reg, v_acc, x.base_currency FROM app.companies x WHERE x.id = c;
  IF v_kind IN ('drawer', 'safe') THEN
    INSERT INTO app.treasury_balances (company_id, treasury_id) VALUES (c, v);
  END IF;
  PERFORM app_private.record_company_event(c, app.user_id(), 'treasury_created', v);
  RETURN app_private.res('treasury', v, 1);
END $$;

-- القبض والصرف ----------------------------------------------------------------
-- ترتيب الأقفال: عدّاد السند ← L6 ← البنود المستهدفة بترتيب المعرّف ← (ledger_post: أرصدة الأطراف ← الخزائن ← عدّاد القيد).
CREATE FUNCTION app_private.payment(p_op uuid, p jsonb, p_dir text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v uuid := app_private.new_id();
  v_party uuid := (p ->> 'party')::uuid;
  v_branch uuid := (p ->> 'branch')::uuid;
  v_perm text := CASE p_dir WHEN 'receive' THEN 'payments.collect' ELSE 'payments.disburse' END;
  v_role text := CASE p_dir WHEN 'receive' THEN 'customer' ELSE 'supplier' END;
  v_date date;
  v_recovery boolean := false;
  v_event text;
  v_splits jsonb := p -> 'splits';
  v_allocs jsonb := coalesce(p -> 'allocations', '[]'::jsonb);
  v_total numeric(18,3) := 0;
  v_cur text;
  v_no bigint;
  v_prior uuid;
  s jsonb;
  t app.treasuries;
  v_amt numeric(18,3);
  v_entry uuid;
  i integer := 0;
  a jsonb;
  tgt app.open_items;
  v_left numeric(18,3);
  v_take numeric(18,3);
  src record;
BEGIN
  PERFORM app_private.require(v_perm, v_branch);
  IF NOT EXISTS (SELECT 1 FROM app.branches b WHERE b.company_id = c AND b.id = v_branch AND b.status = 'active') THEN
    PERFORM app_private.invalid('branch');
  END IF;
  v_date := app_private.date_arg(p ->> 'date', 'date');
  IF NOT EXISTS (SELECT 1 FROM app.parties x WHERE x.company_id = c AND x.id = v_party) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT x.created_by INTO v_prior FROM app.party_roles x WHERE x.company_id = c AND x.party_id = v_party AND x.role = v_role AND x.status = 'active';
  IF NOT FOUND THEN
    PERFORM app_private.invalid('party');
  END IF;
  IF p ? 'recovery' THEN
    IF jsonb_typeof(p -> 'recovery') <> 'boolean' OR p_dir <> 'receive' THEN
      PERFORM app_private.invalid('recovery');
    END IF;
    v_recovery := (p ->> 'recovery')::boolean;
  END IF;
  IF v_recovery AND NOT EXISTS (SELECT 1 FROM app.allocations al JOIN app.open_items oi ON oi.company_id = al.company_id AND oi.id = al.debit_item_id
                                WHERE al.company_id = c AND al.kind = 'write_off' AND oi.party_id = v_party) THEN
    PERFORM app_private.invalid('recovery');
  END IF;
  IF jsonb_typeof(v_splits) <> 'array' OR jsonb_array_length(v_splits) < 1 OR jsonb_array_length(v_splits) > 10 THEN
    PERFORM app_private.invalid('splits');
  END IF;
  IF jsonb_typeof(v_allocs) <> 'array' OR (v_recovery AND jsonb_array_length(v_allocs) > 0) THEN
    PERFORM app_private.invalid('allocations');
  END IF;
  FOR s IN SELECT jsonb_array_elements(v_splits) LOOP
    IF jsonb_typeof(s) <> 'object' OR (s - '{treasury,amount,channel,reference}'::text[]) <> '{}'::jsonb
       OR coalesce(s ->> 'channel', '') NOT IN ('cash', 'card', 'transfer', 'wallet')
       OR (s ? 'reference' AND char_length(btrim(coalesce(s ->> 'reference', ''))) NOT BETWEEN 1 AND 80) THEN
      PERFORM app_private.invalid('splits');
    END IF;
    BEGIN
      t := app_private.treasury_of((s ->> 'treasury')::uuid, 'splits');
    EXCEPTION WHEN invalid_text_representation THEN
      PERFORM app_private.invalid('splits');
    END;
    IF t.branch_id <> v_branch THEN
      PERFORM app_private.invalid('splits');
    END IF;
    v_amt := app_private.parse_amount(s -> 'amount', 'splits');
    IF v_amt <= 0 THEN
      PERFORM app_private.invalid('splits');
    END IF;
    v_total := v_total + v_amt;
  END LOOP;
  FOR a IN SELECT jsonb_array_elements(v_allocs) LOOP
    IF jsonb_typeof(a) <> 'object' OR (a - '{item,amount}'::text[]) <> '{}'::jsonb OR NOT (a ? 'item') THEN
      PERFORM app_private.invalid('allocations');
    END IF;
  END LOOP;
  IF p_dir = 'disburse' AND v_prior IS NOT NULL THEN
    PERFORM app_private.sod_check_document('payments.disburse', 'procurement.manage_suppliers', v_prior, p ->> 'reason');
  END IF;
  v_event := CASE WHEN p_dir = 'disburse' THEN 'supplier_payment' WHEN v_recovery THEN 'credit_loss_recovery' ELSE 'customer_receipt' END;

  -- الرقم (عدّاد المستند قبل L6)، ثم L6، ثم البنود المستهدفة
  SELECT x.base_currency INTO v_cur FROM app.companies x WHERE x.id = c;
  v_no := app_private.next_document_no(v_branch, CASE p_dir WHEN 'receive' THEN 'receipt' ELSE 'disbursement' END, extract(year FROM v_date)::int);
  PERFORM app_private.lock_period_shared(c);
  BEGIN
    PERFORM 1 FROM app.open_items x WHERE x.company_id = c
      AND x.id IN (SELECT (e ->> 'item')::uuid FROM jsonb_array_elements(v_allocs) e) ORDER BY x.id FOR UPDATE;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('allocations');
  END;
  INSERT INTO app.payments (company_id, id, direction, party_id, branch_id, payment_date, amount, currency, year, no, reason, actor_id, operation_id)
  VALUES (c, v, p_dir, v_party, v_branch, v_date, v_total, v_cur, extract(year FROM v_date)::smallint, v_no,
    nullif(btrim(coalesce(p ->> 'reason', '')), ''), app.user_id(), p_op);
  FOR s IN SELECT jsonb_array_elements(v_splits) LOOP
    i := i + 1;
    v_amt := app_private.parse_amount(s -> 'amount', 'splits');
    v_entry := app_private.ledger_post(p_op, v_event, 'payment', v, v_date, v_branch, jsonb_build_object('amount', v_amt), '{}',
      app_private.subledger_context((s ->> 'treasury')::uuid, NULL, v_party));
    INSERT INTO app.payment_splits (company_id, payment_id, line_no, treasury_id, amount, channel, reference, entry_id)
    VALUES (c, v, i, (s ->> 'treasury')::uuid, v_amt, s ->> 'channel', nullif(btrim(coalesce(s ->> 'reference', '')), ''), v_entry);
  END LOOP;

  -- التخصيص: كل بند مستهدف من الجهة المقابلة، يُغطى من بنود السند بترتيبها
  FOR a IN SELECT jsonb_array_elements(v_allocs) LOOP
    SELECT * INTO tgt FROM app.open_items x WHERE x.company_id = c AND x.id = (a ->> 'item')::uuid;
    IF tgt.id IS NULL OR tgt.party_id <> v_party OR tgt.side <> (CASE p_dir WHEN 'receive' THEN 'debit' ELSE 'credit' END) THEN
      PERFORM app_private.invalid('allocations');
    END IF;
    v_left := CASE WHEN a ? 'amount' THEN app_private.parse_amount(a -> 'amount', 'allocations') ELSE least(tgt.open, (
      SELECT coalesce(sum(o.open), 0) FROM app.open_items o JOIN app.payment_splits ps ON ps.company_id = o.company_id AND ps.entry_id = o.entry_id
      WHERE ps.company_id = c AND ps.payment_id = v AND o.account_id = tgt.account_id)) END;
    IF v_left <= 0 OR v_left > tgt.open THEN
      PERFORM app_private.invalid('allocations');
    END IF;
    FOR src IN
      SELECT o.id, o.open FROM app.open_items o JOIN app.payment_splits ps ON ps.company_id = o.company_id AND ps.entry_id = o.entry_id
      WHERE ps.company_id = c AND ps.payment_id = v AND o.open > 0 AND o.account_id = tgt.account_id
      ORDER BY ps.line_no, o.line_no, o.installment_no NULLS FIRST
    LOOP
      EXIT WHEN v_left = 0;
      v_take := least(v_left, src.open);
      PERFORM app_private.allocate_items(p_op,
        CASE p_dir WHEN 'receive' THEN tgt.id ELSE src.id END, CASE p_dir WHEN 'receive' THEN src.id ELSE tgt.id END,
        v_take, 'payment', NULL, 'allocations');
      v_left := v_left - v_take;
      SELECT * INTO tgt FROM app.open_items x WHERE x.company_id = c AND x.id = tgt.id;
    END LOOP;
    IF v_left > 0 THEN
      PERFORM app_private.invalid('allocations');
    END IF;
  END LOOP;
  PERFORM app_private.record_company_event(c, app.user_id(), CASE p_dir WHEN 'receive' THEN 'payment_received' ELSE 'payment_disbursed' END, v);
  RETURN app_private.res('payment', v, 1);
END $$;

CREATE FUNCTION app_private.do_payments_receive(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE sql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT app_private.payment(p_op, p, 'receive')
$$;

CREATE FUNCTION app_private.do_payments_disburse(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE sql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT app_private.payment(p_op, p, 'disburse')
$$;

-- التخصيص: البندان مقفلان بترتيب المعرّف، والصلاحية على فرع قيد البند المدين.
CREATE FUNCTION app_private.do_payments_allocate(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_d uuid := (p ->> 'debit_item')::uuid;
  v_k uuid := (p ->> 'credit_item')::uuid;
  v_br uuid;
  v_id uuid;
BEGIN
  PERFORM 1 FROM app.open_items x WHERE x.company_id = c AND x.id IN (v_d, v_k) ORDER BY x.id FOR UPDATE;
  SELECT e.branch_id INTO v_br FROM app.open_items x JOIN app.journal_entries e ON e.company_id = x.company_id AND e.id = x.entry_id
  WHERE x.company_id = c AND x.id = v_d;
  IF v_br IS NULL THEN
    PERFORM app_private.read_scope('{payments.collect,payments.disburse}');
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT (app_private.can('payments.collect', v_br) OR app_private.can('payments.disburse', v_br)) THEN
    PERFORM app_private.require('payments.collect', v_br);
  END IF;
  v_id := app_private.allocate_items(p_op, v_d, v_k, app_private.parse_amount(p -> 'amount', 'amount'), 'payment', NULL, 'credit_item');
  PERFORM app_private.record_company_event(c, app.user_id(), 'allocation_recorded', v_id);
  RETURN app_private.res('allocation', v_id, 1);
END $$;

-- تحويل الخزائن والعد ------------------------------------------------------------
CREATE FUNCTION app_private.do_treasury_transfer(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v uuid := app_private.new_id();
  f app.treasuries;
  t app.treasuries;
  v_amt numeric(18,3);
  v_entry uuid;
BEGIN
  f := app_private.treasury_of((p ->> 'from')::uuid, 'from');
  PERFORM app_private.require('treasury.transfer', f.branch_id);
  t := app_private.treasury_of((p ->> 'to')::uuid, 'to');
  IF t.id = f.id THEN
    PERFORM app_private.invalid('to');
  END IF;
  v_amt := app_private.parse_amount(p -> 'amount', 'amount');
  IF v_amt <= 0 THEN
    PERFORM app_private.invalid('amount');
  END IF;
  v_entry := app_private.ledger_post(p_op, 'treasury_transfer_out', 'treasury_transfer', v, app_private.op_date(p_op), f.branch_id,
    jsonb_build_object('amount', v_amt), '{}', app_private.subledger_context(f.id, t.id, NULL));
  INSERT INTO app.treasury_transfers (company_id, id, from_treasury_id, to_treasury_id, amount, sent_by, sent_entry_id)
  VALUES (c, v, f.id, t.id, v_amt, app.user_id(), v_entry);
  PERFORM app_private.record_company_event(c, app.user_id(), 'treasury_transfer_sent', v);
  RETURN app_private.res('treasury_transfer', v, 1);
END $$;

-- الاستلام بالمعدود، والفرق عجز على فروق الصندوق. فصل المهام: المستلم غير المرسل.
CREATE FUNCTION app_private.do_treasury_receive_transfer(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  tr app.treasury_transfers;
  t app.treasuries;
  v_counted numeric(18,3);
  v_date date;
  v_in uuid;
  v_short uuid;
BEGIN
  SELECT * INTO tr FROM app.treasury_transfers x WHERE x.company_id = c AND x.id = (p ->> 'transfer')::uuid FOR UPDATE;
  IF tr.id IS NULL THEN
    PERFORM app_private.require_any('treasury.count');
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO t FROM app.treasuries x WHERE x.company_id = c AND x.id = tr.to_treasury_id;
  PERFORM app_private.require('treasury.count', t.branch_id);
  IF tr.status <> 'sent' THEN
    RAISE EXCEPTION 'transfer already received' USING ERRCODE = 'QDSTA', DETAIL = 'TRANSFER_RECEIVED';
  END IF;
  IF tr.sent_by = app.user_id() THEN
    RAISE EXCEPTION 'separation of duties: treasury.transfer x treasury.count' USING ERRCODE = 'QDSOD';
  END IF;
  v_counted := app_private.parse_amount(p -> 'counted', 'counted');
  IF v_counted > tr.amount THEN
    PERFORM app_private.invalid('counted');
  END IF;
  v_date := app_private.op_date(p_op);
  v_in := app_private.ledger_post(p_op, 'treasury_transfer_in', 'treasury_transfer', tr.id, v_date, t.branch_id,
    jsonb_build_object('amount', v_counted), '{}', app_private.subledger_context(t.id, t.id, NULL));
  v_short := app_private.ledger_post(p_op, 'treasury_transfer_short', 'treasury_transfer', tr.id, v_date, t.branch_id,
    jsonb_build_object('amount', tr.amount - v_counted), '{}', app_private.subledger_context(t.id, t.id, NULL));
  UPDATE app.treasury_transfers x SET status = 'received', received_amount = v_counted, received_by = app.user_id(),
    received_entry_id = coalesce(v_in, v_short)
  WHERE x.company_id = c AND x.id = tr.id;
  PERFORM app_private.record_company_event(c, app.user_id(), 'treasury_transfer_received', tr.id);
  RETURN app_private.res('treasury_transfer', tr.id, tr.version + 1);
END $$;

-- عد الدرج أو الخزنة: الفرق عن الرصيد قيد فرق عد (عجز أو زيادة)؛ صفر ⇒ بلا قيد.
CREATE FUNCTION app_private.do_treasury_count(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  t app.treasuries;
  v_bal numeric(18,3);
  v_counted numeric(18,3);
  v_diff numeric(18,3);
BEGIN
  t := app_private.treasury_of((p ->> 'treasury')::uuid, 'treasury');
  PERFORM app_private.require('treasury.count', t.branch_id);
  v_counted := app_private.parse_amount(p -> 'counted', 'counted');
  IF p ? 'reason' AND char_length(btrim(coalesce(p ->> 'reason', ''))) NOT BETWEEN 3 AND 300 THEN
    PERFORM app_private.invalid('reason');
  END IF;
  PERFORM app_private.lock_period_shared(c);
  SELECT b.balance INTO v_bal FROM app.treasury_balances b WHERE b.company_id = c AND b.treasury_id = t.id FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM app_private.invalid('treasury');
  END IF;
  v_diff := v_counted - v_bal;
  IF v_diff <> 0 THEN
    PERFORM app_private.ledger_post(p_op, 'cash_count_difference', 'treasury_count', t.id, app_private.op_date(p_op), t.branch_id,
      jsonb_build_object('amount', abs(v_diff)), jsonb_build_object('direction', CASE WHEN v_diff < 0 THEN 'short' ELSE 'over' END),
      app_private.subledger_context(t.id, NULL, NULL));
  END IF;
  PERFORM app_private.record_company_event(c, app.user_id(), 'treasury_counted', t.id);
  RETURN app_private.res('treasury', t.id, t.version);
END $$;

-- الائتمان والمخصص والشطب -------------------------------------------------------
CREATE FUNCTION app_private.do_credit_set_limit(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v uuid := (p ->> 'party')::uuid;
  v_limit numeric(18,3);
  v_ver integer;
BEGIN
  PERFORM app_private.require_any('credit.override');
  IF p ? 'limit' AND p -> 'limit' <> 'null'::jsonb THEN
    v_limit := app_private.parse_amount(p -> 'limit', 'limit');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.parties x WHERE x.company_id = c AND x.id = v) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  UPDATE app.party_roles x SET credit_limit = v_limit
  WHERE x.company_id = c AND x.party_id = v AND x.role = 'customer' RETURNING x.version INTO v_ver;
  IF v_ver IS NULL THEN
    PERFORM app_private.invalid('party');
  END IF;
  PERFORM app_private.record_company_event(c, app.user_id(), 'party_credit_limit_set', v);
  RETURN app_private.res('party', v, v_ver);
END $$;

-- المخصص بالرقم المطلوب (A-2: لا نسب مبذورة)؛ الفرق تكوين أو رد. يتسلسل على صف الملف المحاسبي.
CREATE FUNCTION app_private.do_receivables_set_allowance(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_target numeric(18,3);
  v_date date := app_private.op_date(p_op);
  v_branch uuid;
  al record;
  v_diff numeric(18,3);
BEGIN
  PERFORM app_private.require('writeoff.approve');
  v_target := app_private.parse_amount(p -> 'target', 'target');
  PERFORM 1 FROM app.accounting_profiles x WHERE x.company_id = c FOR UPDATE;
  SELECT b.id INTO v_branch FROM app.branches b WHERE b.company_id = c AND b.is_default;
  SELECT * INTO al FROM app_private.credit_allowance(v_date);
  v_diff := v_target - al.balance;
  IF v_diff <> 0 THEN
    PERFORM app_private.ledger_post(p_op, CASE WHEN v_diff > 0 THEN 'credit_loss_provision' ELSE 'credit_loss_release' END,
      'credit_allowance', c, v_date, v_branch, jsonb_build_object('amount', abs(v_diff)), '{}', '{}');
  END IF;
  PERFORM app_private.record_company_event(c, app.user_id(), 'credit_allowance_set', c);
  RETURN app_private.res('credit_allowance', c);
END $$;

-- الشطب: من المخصص حتى رصيده، والباقي مصروف؛ بنده الدائن يُخصص للبند المشطوب فوراً.
CREATE FUNCTION app_private.do_receivables_write_off(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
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
BEGIN
  PERFORM app_private.require('writeoff.approve');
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
  IF v_amt > it.open THEN
    PERFORM app_private.invalid('amount');
  END IF;
  SELECT e.branch_id INTO v_branch FROM app.journal_entries e WHERE e.company_id = c AND e.id = it.entry_id;
  SELECT * INTO al FROM app_private.credit_allowance(v_date);
  v_from := least(v_amt, greatest(al.balance, 0));
  v_entry := app_private.ledger_post(p_op, 'receivable_write_off', 'open_item', it.id, v_date, v_branch,
    jsonb_build_object('total', v_amt, 'from_allowance', v_from, 'to_expense', v_amt - v_from), '{}',
    app_private.subledger_context(NULL, NULL, it.party_id));
  SELECT o.id INTO v_credit FROM app.open_items o WHERE o.company_id = c AND o.entry_id = v_entry AND o.side = 'credit' AND o.account_id = it.account_id;
  IF v_credit IS NULL THEN
    PERFORM app_private.invalid('open_item');
  END IF;
  PERFORM app_private.allocate_items(p_op, it.id, v_credit, v_amt, 'write_off', v_entry, 'open_item');
  PERFORM app_private.record_company_event(c, app.user_id(), 'receivable_written_off', it.id);
  RETURN app_private.res('open_item', it.id, it.version + 1);
END $$;

-- القراءات --------------------------------------------------------------------
-- نطاق قراءة بأحد مفتاحين أو أكثر: الكل، أو اتحاد فروع كل مفتاح يملكه.
CREATE FUNCTION app_private.read_scope(p_keys text[], OUT is_all boolean, OUT branches uuid[])
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  k text;
  v_b uuid[];
BEGIN
  is_all := false;
  branches := '{}';
  FOREACH k IN ARRAY p_keys LOOP
    IF app_private.scope_is_all(k) THEN
      is_all := true;
    ELSE
      v_b := coalesce(app_private.scope_branches(k), '{}');
      branches := branches || v_b;
    END IF;
  END LOOP;
  IF NOT is_all AND cardinality(branches) = 0 THEN
    PERFORM app_private.require_any(p_keys[1]);
  END IF;
END $$;

CREATE FUNCTION app.list_parties(p_role text, p_after uuid)
RETURNS TABLE (id uuid, kind text, name text, roles jsonb, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_member();
  PERFORM app_private.read_scope('{customers.view,procurement.view,reports.finance}');
  RETURN QUERY
  SELECT x.id, x.kind, x.name,
    (SELECT coalesce(jsonb_agg(jsonb_build_object('role', r.role, 'status', r.status, 'credit_limit', r.credit_limit) ORDER BY r.role), '[]'::jsonb)
     FROM app.party_roles r WHERE r.company_id = x.company_id AND r.party_id = x.id),
    x.version
  FROM app.parties x
  WHERE x.company_id = c AND (p_after IS NULL OR x.id > p_after)
    AND (p_role IS NULL OR EXISTS (SELECT 1 FROM app.party_roles r WHERE r.company_id = c AND r.party_id = x.id AND r.role = p_role))
  ORDER BY x.id
  LIMIT 101;
END $$;

-- كشف الطرف: الرصيد قبل الفترة، والسطور فيها، والرصيد بعدها (بنطاق الفروع)
CREATE FUNCTION app.read_party_statement(p_party uuid, p_from date, p_to date)
RETURNS TABLE (party_id uuid, name text, opening numeric(18,3), closing numeric(18,3), lines jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s record;
BEGIN
  PERFORM app_private.require_member();
  SELECT * INTO s FROM app_private.read_scope('{reports.finance,customers.view}');
  RETURN QUERY
  WITH l AS (
    SELECT jl.* FROM app.journal_lines jl
    WHERE jl.company_id = c AND jl.party_id = p_party AND jl.book = 'main' AND (s.is_all OR jl.branch_id = ANY (s.branches))
  )
  SELECT x.id, x.name,
    (SELECT coalesce(sum(l.amount), 0)::numeric(18,3) FROM l WHERE p_from IS NOT NULL AND l.entry_date < p_from),
    (SELECT coalesce(sum(l.amount), 0)::numeric(18,3) FROM l WHERE p_to IS NULL OR l.entry_date <= p_to),
    (SELECT coalesce(jsonb_agg(jsonb_build_object('entry_id', l.entry_id, 'line_no', l.line_no, 'entry_date', l.entry_date,
       'account_id', l.account_id, 'amount', l.amount, 'branch_id', l.branch_id) ORDER BY l.entry_date, l.entry_id, l.line_no), '[]'::jsonb)
     FROM l WHERE (p_from IS NULL OR l.entry_date >= p_from) AND (p_to IS NULL OR l.entry_date <= p_to))
  FROM app.parties x WHERE x.company_id = c AND x.id = p_party;
END $$;

CREATE FUNCTION app.list_open_items(p_party uuid, p_account uuid, p_after uuid)
RETURNS TABLE (id uuid, party_id uuid, account_id uuid, currency text, side text, original numeric(18,3), open numeric(18,3),
  due_date date, installment_no smallint, entry_id uuid, line_no smallint, source_type text, source_id uuid, branch_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s record;
BEGIN
  PERFORM app_private.require_member();
  SELECT * INTO s FROM app_private.read_scope('{reports.finance,payments.collect}');
  RETURN QUERY
  SELECT o.id, o.party_id, o.account_id, o.currency, o.side, o.original, o.open, o.due_date, o.installment_no,
         o.entry_id, o.line_no, o.source_type, o.source_id, e.branch_id
  FROM app.open_items o JOIN app.journal_entries e ON e.company_id = o.company_id AND e.id = o.entry_id
  WHERE o.company_id = c AND o.open > 0 AND (p_party IS NULL OR o.party_id = p_party) AND (p_account IS NULL OR o.account_id = p_account)
    AND (s.is_all OR e.branch_id = ANY (s.branches)) AND (p_after IS NULL OR o.id > p_after)
  ORDER BY o.id
  LIMIT 101;
END $$;

-- أعمار الذمم لكل طرف بحسب الاستحقاق (بلا استحقاق ⇒ تاريخ القيد): المدين موجب والدائن سالب.
CREATE FUNCTION app.list_aging(p_account uuid, p_as_of date, p_after uuid)
RETURNS TABLE (party_id uuid, name text, d0_30 numeric(18,3), d31_60 numeric(18,3), d61_90 numeric(18,3), d90_plus numeric(18,3), total numeric(18,3))
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_as_of date;
BEGIN
  PERFORM app_private.require_any('reports.finance');
  IF p_as_of IS NOT NULL THEN
    v_as_of := p_as_of;
  ELSE
    SELECT (now() AT TIME ZONE x.timezone)::date INTO v_as_of FROM app.companies x WHERE x.id = c;
  END IF;
  RETURN QUERY
  SELECT o.party_id, max(pa.name),
    coalesce(sum(o.v) FILTER (WHERE o.age <= 30), 0)::numeric(18,3),
    coalesce(sum(o.v) FILTER (WHERE o.age BETWEEN 31 AND 60), 0)::numeric(18,3),
    coalesce(sum(o.v) FILTER (WHERE o.age BETWEEN 61 AND 90), 0)::numeric(18,3),
    coalesce(sum(o.v) FILTER (WHERE o.age > 90), 0)::numeric(18,3),
    sum(o.v)::numeric(18,3)
  FROM (SELECT x.party_id, CASE x.side WHEN 'debit' THEN x.open ELSE -x.open END AS v, v_as_of - coalesce(x.due_date, x.created_at::date) AS age
        FROM app.open_items x WHERE x.company_id = c AND x.open > 0 AND (p_account IS NULL OR x.account_id = p_account)) o
  JOIN app.parties pa ON pa.company_id = c AND pa.id = o.party_id
  WHERE p_after IS NULL OR o.party_id > p_after
  GROUP BY o.party_id
  ORDER BY o.party_id
  LIMIT 101;
END $$;

-- الخزائن برصيدها من الأستاذ (= الرصيد المتزامن للنقدية)، بنطاق الفروع
CREATE FUNCTION app.list_treasuries(p_after uuid)
RETURNS TABLE (id uuid, kind text, name text, branch_id uuid, register_id uuid, account_id uuid, currency text, status text, balance numeric(18,3), version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s record;
BEGIN
  PERFORM app_private.require_member();
  SELECT * INTO s FROM app_private.read_scope('{reports.finance,treasury.count}');
  RETURN QUERY
  SELECT t.id, t.kind, t.name, t.branch_id, t.register_id, t.account_id, t.currency, t.status,
    (SELECT coalesce(sum(l.amount), 0)::numeric(18,3) FROM app.journal_lines l
     WHERE l.company_id = c AND l.treasury_id = t.id AND l.account_id = t.account_id AND l.book = 'main'),
    t.version
  FROM app.treasuries t
  WHERE t.company_id = c AND (s.is_all OR t.branch_id = ANY (s.branches)) AND (p_after IS NULL OR t.id > p_after)
  ORDER BY t.id
  LIMIT 101;
END $$;

CREATE FUNCTION app.read_payment(p_payment uuid)
RETURNS TABLE (id uuid, direction text, party_id uuid, branch_id uuid, payment_date date, amount numeric(18,3), currency text,
  year smallint, no bigint, reason text, created_at timestamptz, splits jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s record;
BEGIN
  PERFORM app_private.require_member();
  SELECT * INTO s FROM app_private.read_scope('{payments.collect,payments.disburse,reports.finance}');
  RETURN QUERY
  SELECT x.id, x.direction, x.party_id, x.branch_id, x.payment_date, x.amount, x.currency, x.year, x.no, x.reason, x.created_at,
    (SELECT coalesce(jsonb_agg(jsonb_build_object('line_no', ps.line_no, 'treasury_id', ps.treasury_id, 'amount', ps.amount,
       'channel', ps.channel, 'reference', ps.reference, 'entry_id', ps.entry_id) ORDER BY ps.line_no), '[]'::jsonb)
     FROM app.payment_splits ps WHERE ps.company_id = c AND ps.payment_id = x.id)
  FROM app.payments x
  WHERE x.company_id = c AND x.id = p_payment AND (s.is_all OR x.branch_id = ANY (s.branches));
END $$;

GRANT EXECUTE ON FUNCTION
  app.list_parties(text, uuid),
  app.read_party_statement(uuid, date, date),
  app.list_open_items(uuid, uuid, uuid),
  app.list_aging(uuid, date, uuid),
  app.list_treasuries(uuid),
  app.read_payment(uuid)
TO qayd_app;
