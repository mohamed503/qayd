-- أوامر العملات والتخصيص بعملة البند وفرق العملة المحقق وإعادة التقييم (R5-05 §4–§5).
-- كل قيد عبر ledger_post وحده. سياق الدفاتر المساعدة يحمل عملة الخزينة الرئيسية.
SET LOCAL ROLE qayd_owner;

ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('fx.set_policy', 1, 'company', 'do_fx_set_policy', 'accounting.rules.manage', 'company', 'high', false, false, false, 1, '{currency,rate_type,max_age_hours,max_deviation_pct}', true, NULL, NULL, '{}'),
  ('fx.enter', 1, 'company', 'do_fx_enter', 'fx.enter', 'company', 'high', false, false, false, 1, '{currency,rate_type,rate,effective_at}', true, NULL, NULL, '{}'),
  ('fx.approve', 1, 'company', 'do_fx_approve', 'fx.approve', 'company', 'high', false, false, false, 1, '{rate,decision,reason}', true, NULL, NULL, '{}'),
  ('fx.revalue', 1, 'company', 'do_fx_revalue', 'accounting.rules.manage', 'company', 'high', false, false, false, 1, '{as_of}', true, NULL, NULL, '{}');
UPDATE app.command_types SET payload_keys = '{kind,name,branch,register,account,currency}' WHERE type = 'treasuries.create';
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
    ELSE 'membership' END
$$;


CREATE OR REPLACE FUNCTION app_private.subledger_context(p_main uuid, p_other uuid, p_party uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT jsonb_build_object(
    'currency', (SELECT t.currency FROM app.treasuries t WHERE t.company_id = app.company_id() AND t.id = p_main),
    'treasuries', coalesce((SELECT jsonb_object_agg(r.key, CASE WHEN r.account_from_treasury THEN p_main ELSE coalesce(p_other, p_main) END)
                            FROM app.posting_roles r WHERE r.control_kind = 'treasury' AND p_main IS NOT NULL), '{}'::jsonb),
    'parties', coalesce((SELECT jsonb_object_agg(r.key, p_party)
                         FROM app.posting_roles r WHERE r.control_kind = ANY ('{receivable,payable,custody}'::text[]) AND p_party IS NOT NULL), '{}'::jsonb))
$$;

CREATE OR REPLACE FUNCTION app_private.do_treasuries_create(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v uuid := app_private.new_id();
  v_branch uuid := (p ->> 'branch')::uuid;
  v_reg uuid := (p ->> 'register')::uuid;
  v_acc uuid := (p ->> 'account')::uuid;
  v_kind text := p ->> 'kind';
  v_cur text;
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
  SELECT coalesce(p ->> 'currency', x.base_currency) INTO v_cur FROM app.companies x WHERE x.id = c;
  IF v_cur !~ '^[A-Z]{3}$' OR EXISTS (SELECT 1 FROM app.accounts a WHERE a.company_id = c AND a.id = v_acc AND a.currency IS NOT NULL AND a.currency <> v_cur) THEN
    PERFORM app_private.invalid('currency');
  END IF;
  IF v_reg IS NOT NULL AND EXISTS (SELECT 1 FROM app.treasuries t WHERE t.company_id = c AND t.register_id = v_reg) THEN
    RAISE EXCEPTION 'register already has a drawer' USING ERRCODE = 'QDSTA', DETAIL = 'DRAWER_EXISTS';
  END IF;
  INSERT INTO app.treasuries (company_id, id, kind, name, branch_id, register_id, account_id, currency)
  VALUES (c, v, v_kind, btrim(p ->> 'name'), v_branch, v_reg, v_acc, v_cur);
  IF v_kind IN ('drawer', 'safe') THEN
    INSERT INTO app.treasury_balances (company_id, treasury_id) VALUES (c, v);
  END IF;
  PERFORM app_private.record_company_event(c, app.user_id(), 'treasury_created', v);
  RETURN app_private.res('treasury', v, 1);
END $$;

DROP FUNCTION app_private.allocate_items(uuid, uuid, uuid, numeric, text, uuid, text);
-- تخصيص بند مدين لبند دائن (البندان مقفلان سلفاً): نفس الطرف والحساب والعملة، والمبلغ بعملة البند ≤ المفتوح في الاثنين.
-- الأساس المنقوص من كل بند = round(المبلغ × سعر البند، 3)، إلا إذا أُغلق البند فينقص باقي أساسه كله.
-- fx_diff = أساس الدائن − أساس المدين ≠ 0 ⇒ قيد فرق عملة محقق، سطر الطرف = +fx_diff (بلا بند مفتوح).
CREATE FUNCTION app_private.allocate_items(p_op uuid, p_debit uuid, p_credit uuid, p_amount numeric, p_kind text, p_entry uuid, p_field text, p_branch uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d app.open_items;
  k app.open_items;
  v_id uuid := app_private.new_id();
  v_bd numeric(18,3);
  v_bk numeric(18,3);
  v_fx numeric(18,3);
  v_ctl text;
  v_entry uuid := p_entry;
BEGIN
  SELECT * INTO d FROM app.open_items x WHERE x.company_id = c AND x.id = p_debit;
  SELECT * INTO k FROM app.open_items x WHERE x.company_id = c AND x.id = p_credit;
  IF d.id IS NULL OR k.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF d.side <> 'debit' OR k.side <> 'credit' OR d.party_id <> k.party_id OR d.account_id <> k.account_id OR d.currency <> k.currency THEN
    PERFORM app_private.invalid(p_field);
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount > d.open_tx OR p_amount > k.open_tx THEN
    PERFORM app_private.invalid('amount');
  END IF;
  v_bd := CASE WHEN p_amount = d.open_tx THEN d.open ELSE least(round(p_amount * d.rate, 3), d.open) END;
  v_bk := CASE WHEN p_amount = k.open_tx THEN k.open ELSE least(round(p_amount * k.rate, 3), k.open) END;
  UPDATE app.open_items x SET open_tx = x.open_tx - p_amount, open = x.open - v_bd WHERE x.company_id = c AND x.id = p_debit;
  UPDATE app.open_items x SET open_tx = x.open_tx - p_amount, open = x.open - v_bk WHERE x.company_id = c AND x.id = p_credit;
  v_fx := v_bk - v_bd;
  IF v_fx <> 0 THEN
    SELECT a.control_kind INTO v_ctl FROM app.accounts a WHERE a.company_id = c AND a.id = d.account_id;
    IF v_ctl IS NULL OR v_ctl NOT IN ('receivable', 'payable') THEN
      PERFORM app_private.invalid('currency');
    END IF;
    v_entry := app_private.ledger_post(p_op, CASE v_ctl WHEN 'receivable' THEN 'fx_realized_receivable' ELSE 'fx_realized_payable' END,
      'allocation', v_id, app_private.op_date(p_op), p_branch, jsonb_build_object('amount', abs(v_fx)),
      jsonb_build_object('direction', CASE WHEN v_fx > 0 THEN 'gain' ELSE 'loss' END),
      app_private.subledger_context(NULL, NULL, d.party_id) || '{"open_items": false}'::jsonb);
  END IF;
  INSERT INTO app.allocations (company_id, id, debit_item_id, credit_item_id, amount, amount_tx, fx_diff, kind, entry_id, actor_id, operation_id)
  VALUES (c, v_id, p_debit, p_credit, greatest(v_bd, v_bk, 0.001), p_amount, v_fx, p_kind, v_entry, app.user_id(), p_op);
  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION app_private.payment(p_op uuid, p jsonb, p_dir text) RETURNS jsonb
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
    IF t.branch_id <> v_branch OR t.currency <> coalesce(v_cur, t.currency) THEN
      PERFORM app_private.invalid('splits');
    END IF;
    v_cur := t.currency;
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
      app_private.subledger_context((s ->> 'treasury')::uuid, NULL, v_party) || '{"monetary": false}'::jsonb);
    INSERT INTO app.payment_splits (company_id, payment_id, line_no, treasury_id, amount, channel, reference, entry_id)
    VALUES (c, v, i, (s ->> 'treasury')::uuid, v_amt, s ->> 'channel', nullif(btrim(coalesce(s ->> 'reference', '')), ''), v_entry);
  END LOOP;

  -- التخصيص: كل بند مستهدف من الجهة المقابلة، يُغطى من بنود السند بترتيبها
  FOR a IN SELECT jsonb_array_elements(v_allocs) LOOP
    SELECT * INTO tgt FROM app.open_items x WHERE x.company_id = c AND x.id = (a ->> 'item')::uuid;
    IF tgt.id IS NULL OR tgt.party_id <> v_party OR tgt.side <> (CASE p_dir WHEN 'receive' THEN 'debit' ELSE 'credit' END) THEN
      PERFORM app_private.invalid('allocations');
    END IF;
    v_left := CASE WHEN a ? 'amount' THEN app_private.parse_amount(a -> 'amount', 'allocations') ELSE least(tgt.open_tx, (
      SELECT coalesce(sum(o.open_tx), 0) FROM app.open_items o JOIN app.payment_splits ps ON ps.company_id = o.company_id AND ps.entry_id = o.entry_id
      WHERE ps.company_id = c AND ps.payment_id = v AND o.account_id = tgt.account_id)) END;
    IF v_left <= 0 OR v_left > tgt.open_tx THEN
      PERFORM app_private.invalid('allocations');
    END IF;
    FOR src IN
      SELECT o.id, o.open_tx FROM app.open_items o JOIN app.payment_splits ps ON ps.company_id = o.company_id AND ps.entry_id = o.entry_id
      WHERE ps.company_id = c AND ps.payment_id = v AND o.open_tx > 0 AND o.account_id = tgt.account_id
      ORDER BY ps.line_no, o.line_no, o.installment_no NULLS FIRST
    LOOP
      EXIT WHEN v_left = 0;
      v_take := least(v_left, src.open_tx);
      PERFORM app_private.allocate_items(p_op,
        CASE p_dir WHEN 'receive' THEN tgt.id ELSE src.id END, CASE p_dir WHEN 'receive' THEN src.id ELSE tgt.id END,
        v_take, 'payment', NULL, 'allocations', v_branch);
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

CREATE OR REPLACE FUNCTION app_private.do_payments_allocate(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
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
  v_id := app_private.allocate_items(p_op, v_d, v_k, app_private.parse_amount_tx(p -> 'amount', 'amount'), 'payment', NULL, 'credit_item', v_br);
  PERFORM app_private.record_company_event(c, app.user_id(), 'allocation_recorded', v_id);
  RETURN app_private.res('allocation', v_id, 1);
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
  IF v_amt > it.open_tx THEN
    PERFORM app_private.invalid('amount');
  END IF;
  SELECT e.branch_id INTO v_branch FROM app.journal_entries e WHERE e.company_id = c AND e.id = it.entry_id;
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

CREATE OR REPLACE FUNCTION app.list_treasuries(p_after uuid)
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
    (SELECT coalesce(sum(l.amount_tx), 0)::numeric(18,3) FROM app.journal_lines l
     WHERE l.company_id = c AND l.treasury_id = t.id AND l.account_id = t.account_id AND l.currency = t.currency AND l.book = 'main'),
    t.version
  FROM app.treasuries t
  WHERE t.company_id = c AND (s.is_all OR t.branch_id = ANY (s.branches)) AND (p_after IS NULL OR t.id > p_after)
  ORDER BY t.id
  LIMIT 101;
END $$;


-- السياسة ------------------------------------------------------------------
CREATE FUNCTION app_private.do_fx_set_policy(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_cur text := p ->> 'currency';
  v_id uuid;
  v_ver integer;
  v_age numeric;
  v_dev numeric;
BEGIN
  IF v_cur IS NULL OR v_cur !~ '^[A-Z]{3}$' OR v_cur = (SELECT x.base_currency FROM app.companies x WHERE x.id = c) THEN
    PERFORM app_private.invalid('currency');
  END IF;
  IF p ->> 'rate_type' IS NULL OR p ->> 'rate_type' NOT IN ('official', 'market') THEN
    PERFORM app_private.invalid('rate_type');
  END IF;
  IF p ? 'max_age_hours' AND p -> 'max_age_hours' <> 'null'::jsonb THEN
    IF jsonb_typeof(p -> 'max_age_hours') <> 'number' THEN
      PERFORM app_private.invalid('max_age_hours');
    END IF;
    v_age := (p ->> 'max_age_hours')::numeric;
    IF v_age <> trunc(v_age) OR v_age NOT BETWEEN 1 AND 720 THEN
      PERFORM app_private.invalid('max_age_hours');
    END IF;
  END IF;
  IF jsonb_typeof(p -> 'max_deviation_pct') IS DISTINCT FROM 'number' THEN
    PERFORM app_private.invalid('max_deviation_pct');
  END IF;
  v_dev := (p ->> 'max_deviation_pct')::numeric;
  IF v_dev NOT BETWEEN 0.1 AND 100 OR v_dev <> round(v_dev, 3) THEN
    PERFORM app_private.invalid('max_deviation_pct');
  END IF;
  INSERT INTO app.fx_rate_policies (company_id, id, currency, rate_type, max_age_hours, max_deviation_pct)
  VALUES (c, app_private.new_id(), v_cur, p ->> 'rate_type', coalesce(v_age, 24)::smallint, v_dev)
  ON CONFLICT (company_id, currency) DO UPDATE
    SET rate_type = EXCLUDED.rate_type, max_age_hours = coalesce(v_age::smallint, app.fx_rate_policies.max_age_hours), max_deviation_pct = EXCLUDED.max_deviation_pct
  RETURNING id, version INTO v_id, v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'fx_policy_set', v_id);
  RETURN app_private.res('fx_rate_policy', v_id, v_ver);
END $$;

-- إدخال سعر: بانتظار الاعتماد؛ الانحراف عن آخر معتمد للنوع نفسه فوق نسبة السياسة ⇒ اعتماد ثانٍ
CREATE FUNCTION app_private.do_fx_enter(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v uuid := app_private.new_id();
  v_cur text := p ->> 'currency';
  v_type text := p ->> 'rate_type';
  pol app.fx_rate_policies;
  v_rate numeric(20,10);
  v_at timestamptz;
  v_last numeric;
  v_second boolean := false;
BEGIN
  IF v_cur IS NULL OR v_cur !~ '^[A-Z]{3}$' OR v_cur = (SELECT x.base_currency FROM app.companies x WHERE x.id = c) THEN
    PERFORM app_private.invalid('currency');
  END IF;
  IF v_type IS NULL OR v_type NOT IN ('official', 'market') THEN
    PERFORM app_private.invalid('rate_type');
  END IF;
  IF jsonb_typeof(p -> 'rate') IS DISTINCT FROM 'number' AND jsonb_typeof(p -> 'rate') IS DISTINCT FROM 'string'
     OR (p ->> 'rate') !~ '^[0-9]{1,10}(\.[0-9]{1,10})?$' OR (p ->> 'rate')::numeric <= 0 THEN
    PERFORM app_private.invalid('rate');
  END IF;
  v_rate := (p ->> 'rate')::numeric(20,10);
  BEGIN
    v_at := (p ->> 'effective_at')::timestamptz;
  EXCEPTION WHEN OTHERS THEN
    PERFORM app_private.invalid('effective_at');
  END;
  IF v_at IS NULL OR v_at > now() + interval '24 hours' OR v_at < now() - interval '30 days' THEN
    PERFORM app_private.invalid('effective_at');
  END IF;
  SELECT * INTO pol FROM app.fx_rate_policies x WHERE x.company_id = c AND x.currency = v_cur;
  IF pol.id IS NULL THEN
    RAISE EXCEPTION 'no fx policy for %', v_cur USING ERRCODE = 'QDSTA', DETAIL = 'FX_POLICY_MISSING';
  END IF;
  SELECT x.rate INTO v_last FROM app.fx_rates x
  WHERE x.company_id = c AND x.currency = v_cur AND x.rate_type = v_type AND x.status = 'approved'
  ORDER BY x.effective_at DESC, x.approved_at DESC LIMIT 1;
  IF v_last IS NOT NULL AND abs(v_rate - v_last) * 100 > pol.max_deviation_pct * v_last THEN
    v_second := true;
  END IF;
  INSERT INTO app.fx_rates (company_id, id, currency, rate_type, rate, effective_at, entered_by, second_required)
  VALUES (c, v, v_cur, v_type, v_rate, v_at, app.user_id(), v_second);
  PERFORM app_private.record_company_event(c, app.user_id(), 'fx_rate_entered', v);
  RETURN app_private.res('fx_rate', v, 1);
END $$;

-- الاعتماد: فصل المهام fx.enter × fx.approve بحسب sod_mode؛ والسعر البعيد يبقى معلقاً حتى معتمد ثانٍ (ثالث في enforced)
CREATE FUNCTION app_private.do_fx_approve(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  r app.fx_rates;
  v_reason text := nullif(btrim(coalesce(p ->> 'reason', '')), '');
  v_self boolean;
  v_action text;
  v_ver integer;
BEGIN
  IF p ->> 'decision' IS NULL OR p ->> 'decision' NOT IN ('approve', 'reject') THEN
    PERFORM app_private.invalid('decision');
  END IF;
  IF v_reason IS NOT NULL AND char_length(v_reason) NOT BETWEEN 3 AND 300 THEN
    PERFORM app_private.invalid('reason');
  END IF;
  SELECT * INTO r FROM app.fx_rates x WHERE x.company_id = c AND x.id = (p ->> 'rate')::uuid FOR UPDATE;
  IF r.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF r.status <> 'pending' THEN
    RAISE EXCEPTION 'rate already decided' USING ERRCODE = 'QDSTA', DETAIL = 'RATE_DECIDED';
  END IF;
  IF p ->> 'decision' = 'reject' THEN
    UPDATE app.fx_rates x SET status = 'rejected', reason = coalesce(v_reason, x.reason) WHERE x.company_id = c AND x.id = r.id RETURNING x.version INTO v_ver;
    v_action := 'fx_rate_rejected';
  ELSIF r.approved_by IS NULL THEN
    v_self := app_private.sod_check_document('fx.approve', 'fx.enter', r.entered_by, v_reason);
    UPDATE app.fx_rates x SET approved_by = app.user_id(), approved_at = now(), reason = coalesce(v_reason, x.reason),
      status = CASE WHEN x.second_required THEN 'pending' ELSE 'approved' END
    WHERE x.company_id = c AND x.id = r.id RETURNING x.version INTO v_ver;
    v_action := CASE WHEN v_self THEN 'fx_rate_self_approved' ELSE 'fx_rate_approved' END;
  ELSE
    IF app.user_id() IN (r.entered_by, r.approved_by)
       AND ((SELECT x.sod_mode FROM app.companies x WHERE x.id = c) <> 'self_approval_logged' OR v_reason IS NULL) THEN
      RAISE EXCEPTION 'separation of duties: second fx approval' USING ERRCODE = 'QDSOD';
    END IF;
    UPDATE app.fx_rates x SET second_approved_by = app.user_id(), status = 'approved', reason = coalesce(v_reason, x.reason)
    WHERE x.company_id = c AND x.id = r.id RETURNING x.version INTO v_ver;
    v_action := 'fx_rate_second_approved';
  END IF;
  PERFORM app_private.record_company_event(c, app.user_id(), v_action, r.id);
  RETURN app_private.res('fx_rate', r.id, v_ver);
END $$;

-- إعادة التقييم بتاريخ: البنود النقدية المفتوحة بعملة أجنبية (لكل طرف وحساب وعملة) والخزائن الأجنبية، بسعر نهاية اليوم.
-- قيد الفرق بتاريخ as_of وعكسه بتاريخ as_of + 1؛ لا يعدّل البنود. البنود غير النقدية (الدفعات المقدمة) لا يُعاد تقييمها (A-1).
CREATE FUNCTION app_private.do_fx_revalue(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v uuid := app_private.new_id();
  v_as_of date := app_private.date_arg(p ->> 'as_of', 'as_of');
  v_base text;
  v_tz text;
  v_at timestamptz;
  v_branch uuid;
  g record;
  v_rate numeric;
  v_diff numeric(18,3);
  v_entry uuid;
BEGIN
  SELECT x.base_currency, x.timezone INTO v_base, v_tz FROM app.companies x WHERE x.id = c;
  v_at := ((v_as_of + 1)::timestamp AT TIME ZONE v_tz) - interval '1 microsecond';
  IF v_at > now() THEN
    PERFORM app_private.invalid('as_of');
  END IF;
  INSERT INTO app.fx_revaluations (company_id, id, as_of, actor_id, operation_id) VALUES (c, v, v_as_of, app.user_id(), p_op)
  ON CONFLICT (company_id, as_of) DO NOTHING;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'already revalued for %', v_as_of USING ERRCODE = 'QDSTA', DETAIL = 'ALREADY_REVALUED';
  END IF;
  SELECT b.id INTO v_branch FROM app.branches b WHERE b.company_id = c AND b.is_default;
  FOR g IN
    SELECT o.party_id, o.account_id, o.currency, a.control_kind,
      sum(CASE o.side WHEN 'debit' THEN o.open_tx ELSE -o.open_tx END) AS tx,
      sum(CASE o.side WHEN 'debit' THEN o.open ELSE -o.open END) AS book
    FROM app.open_items o JOIN app.accounts a ON a.company_id = o.company_id AND a.id = o.account_id
    WHERE o.company_id = c AND o.monetary AND o.open_tx > 0 AND o.currency <> v_base AND a.control_kind = ANY ('{receivable,payable}'::text[])
      AND EXISTS (SELECT 1 FROM app.journal_entries e WHERE e.company_id = o.company_id AND e.id = o.entry_id AND e.entry_date <= v_as_of)
    GROUP BY 1, 2, 3, 4
    ORDER BY 1, 2, 3
  LOOP
    v_rate := (app_private.fx_rate(c, g.currency, v_at)).rate;
    v_diff := round(g.tx * v_rate, 3) - g.book;
    CONTINUE WHEN v_diff = 0;
    v_entry := app_private.ledger_post(p_op, CASE g.control_kind WHEN 'receivable' THEN 'fx_unrealized_receivable' ELSE 'fx_unrealized_payable' END,
      'fx_revaluation', v, v_as_of, v_branch, jsonb_build_object('amount', abs(v_diff)),
      jsonb_build_object('direction', CASE WHEN v_diff > 0 THEN 'gain' ELSE 'loss' END),
      app_private.subledger_context(NULL, NULL, g.party_id) || '{"revaluation": true, "open_items": false}'::jsonb);
    PERFORM app_private.ledger_reverse(p_op, v_entry, v_as_of + 1, 'عكس إعادة تقييم العملة', 'fx_revaluation', v);
  END LOOP;
  FOR g IN
    SELECT t.id, t.currency, t.branch_id,
      coalesce((SELECT sum(l.amount_tx) FROM app.journal_lines l WHERE l.company_id = c AND l.treasury_id = t.id AND l.account_id = t.account_id
                AND l.currency = t.currency AND l.book = 'main' AND l.entry_date <= v_as_of), 0) AS tx,
      coalesce((SELECT sum(l.amount) FROM app.journal_lines l WHERE l.company_id = c AND l.treasury_id = t.id AND l.account_id = t.account_id
                AND l.book = 'main' AND l.entry_date <= v_as_of), 0) AS book
    FROM app.treasuries t WHERE t.company_id = c AND t.currency <> v_base
    ORDER BY t.id
  LOOP
    CONTINUE WHEN g.tx = 0 AND g.book = 0;
    v_rate := (app_private.fx_rate(c, g.currency, v_at)).rate;
    v_diff := round(g.tx * v_rate, 3) - g.book;
    CONTINUE WHEN v_diff = 0;
    v_entry := app_private.ledger_post(p_op, 'fx_unrealized_treasury', 'fx_revaluation', v, v_as_of, g.branch_id, jsonb_build_object('amount', abs(v_diff)),
      jsonb_build_object('direction', CASE WHEN v_diff > 0 THEN 'gain' ELSE 'loss' END),
      app_private.subledger_context(g.id, NULL, NULL) || jsonb_build_object('currency', v_base, 'revaluation', true));
    PERFORM app_private.ledger_reverse(p_op, v_entry, v_as_of + 1, 'عكس إعادة تقييم العملة', 'fx_revaluation', v);
  END LOOP;
  PERFORM app_private.record_company_event(c, app.user_id(), 'fx_revalued', v);
  RETURN app_private.res('fx_revaluation', v, 1);
END $$;

-- قراءة الأسعار (المعلقة أولاً للمعتمد): fx.enter أو fx.approve أو reports.finance
CREATE FUNCTION app.list_fx_rates(p_status text, p_after uuid)
RETURNS TABLE (id uuid, currency text, rate_type text, rate numeric(20,10), effective_at timestamptz, status text, entered_by uuid,
  approved_by uuid, second_required boolean, second_approved_by uuid, reason text, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_member();
  IF NOT app_private.can('fx.approve') AND NOT app_private.can('fx.enter') THEN
    PERFORM app_private.require_any('reports.finance');
  END IF;
  IF p_status IS NOT NULL AND p_status NOT IN ('pending', 'approved', 'rejected') THEN
    PERFORM app_private.invalid('status');
  END IF;
  RETURN QUERY
  SELECT r.id, r.currency, r.rate_type, r.rate, r.effective_at, r.status, r.entered_by, r.approved_by, r.second_required, r.second_approved_by, r.reason, r.version
  FROM app.fx_rates r
  WHERE r.company_id = c AND (p_status IS NULL OR r.status = p_status) AND (p_after IS NULL OR r.id > p_after)
  ORDER BY r.id
  LIMIT 101;
END $$;

GRANT EXECUTE ON FUNCTION app.list_fx_rates(text, uuid) TO qayd_app;
