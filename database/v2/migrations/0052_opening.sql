-- الأرصدة الافتتاحية (R5-08؛ R2-04 §12 وQ13 وF46): ثمانية أحداث افتتاح للمنصة وقواعدها في القالب العام v1 بالبرهان،
-- وأمر opening.post يرحّل بنداً واحداً من ورقة الافتتاح المعتمدة عبر ledger_post (الكاتب الوحيد للأستاذ).
-- المقابل دائماً دور opening_equity، ويُصفّى بعد الافتتاح بقيد يدوي (journal.post وموافقته) إلى حساب يختاره المالك.
-- البند الأجنبي بسعر يوم القطع المعتمد: ledger_post يقبل rate_at في السياق (علم داخلي من المعالج كـrevaluation وmonetary).
-- لا كود حساب ولا اسم دور ولا اسم حدث في المعالج: الحدث يُقبل بصفة capability = 'opening' (G11).
SET LOCAL ROLE qayd_owner;

-- المنصة: الأحداث ومصادرها وقواعد القالب العام v1 (لا تعديل للموجود: B5) -------------------
ALTER TABLE app.accounting_event_types NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.accounting_event_sources NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_sets NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_lines NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_conditions NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.accounting_event_types (key, name, capability) VALUES
  ('opening_treasury', 'افتتاح خزينة', 'opening'), ('opening_receivable', 'افتتاح ذمة زبون (فاتورة مفتوحة)', 'opening'),
  ('opening_customer_credit', 'افتتاح رصيد زبون دائن', 'opening'), ('opening_payable', 'افتتاح ذمة مورد', 'opening'),
  ('opening_supplier_advance', 'افتتاح دفعة مقدمة لمورد', 'opening'), ('opening_courier_custody', 'افتتاح عهدة مندوب', 'opening'),
  ('opening_customer_deposit', 'افتتاح عربون حجز', 'opening'), ('opening_employee_advance', 'افتتاح سلفة موظف', 'opening');
INSERT INTO app.accounting_event_sources (event_key, key, kind, "values")
SELECT e.key, 'amount', 'amount', '{}'::text[] FROM app.accounting_event_types e WHERE e.capability = 'opening'
UNION ALL
SELECT 'opening_courier_custody', 'direction', 'attribute', '{debit,credit}'::text[];
INSERT INTO app.template_rule_sets (template_key, version, event_key)
SELECT 'general', 1, e.key FROM app.accounting_event_types e WHERE e.capability = 'opening';
-- العهدة: debit = المندوب يحمل مالنا (أصل)، credit = لنا عليه التزام (رصيد عكسي)
INSERT INTO app.template_rule_lines (template_key, version, event_key, line_no, group_no, side, amount_source, role, locked)
SELECT 'general', 1, x.event, x.line, x.grp, x.side, 'amount', x.role, r.control_kind IS NOT NULL
FROM (VALUES
  ('opening_treasury', 1, 1, 'debit', 'treasury'), ('opening_treasury', 2, 1, 'credit', 'opening_equity'),
  ('opening_receivable', 1, 1, 'debit', 'receivables'), ('opening_receivable', 2, 1, 'credit', 'opening_equity'),
  ('opening_customer_credit', 1, 1, 'debit', 'opening_equity'), ('opening_customer_credit', 2, 1, 'credit', 'receivables'),
  ('opening_payable', 1, 1, 'debit', 'opening_equity'), ('opening_payable', 2, 1, 'credit', 'payables'),
  ('opening_supplier_advance', 1, 1, 'debit', 'payables'), ('opening_supplier_advance', 2, 1, 'credit', 'opening_equity'),
  ('opening_courier_custody', 1, 1, 'debit', 'courier_clearing'), ('opening_courier_custody', 2, 1, 'credit', 'opening_equity'),
  ('opening_courier_custody', 3, 2, 'debit', 'opening_equity'), ('opening_courier_custody', 4, 2, 'credit', 'courier_clearing'),
  ('opening_customer_deposit', 1, 1, 'debit', 'opening_equity'), ('opening_customer_deposit', 2, 1, 'credit', 'customer_deposits'),
  ('opening_employee_advance', 1, 1, 'debit', 'employee_advances'), ('opening_employee_advance', 2, 1, 'credit', 'opening_equity')
) AS x (event, line, grp, side, role)
JOIN app.posting_roles r ON r.key = x.role;
INSERT INTO app.template_rule_conditions (template_key, version, event_key, group_no, attribute, operator, "values")
SELECT 'general', 1, 'opening_courier_custody', g, 'direction', 'eq', CASE g WHEN 1 THEN '{debit}'::text[] ELSE '{credit}'::text[] END
FROM generate_series(1, 2) AS g;
ALTER TABLE app.accounting_event_types FORCE ROW LEVEL SECURITY;
ALTER TABLE app.accounting_event_sources FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_sets FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_lines FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_conditions FORCE ROW LEVEL SECURITY;

-- برهان البذور: كل قاعدة افتتاح سليمة ومتوازنة، وكل دور فيها له حساب في القالب
DO $$
DECLARE
  t record;
  bad text;
  n integer;
BEGIN
  SELECT count(*) INTO n FROM app.template_rule_sets s JOIN app.accounting_event_types e ON e.key = s.event_key WHERE e.capability = 'opening';
  IF n <> 8 THEN RAISE EXCEPTION 'opening rule sets: %', n; END IF;
  FOR t IN SELECT s.template_key, s.version, s.event_key FROM app.template_rule_sets s JOIN app.accounting_event_types e ON e.key = s.event_key
           WHERE e.capability = 'opening' LOOP
    bad := app_private.rule_problem(t.event_key, app_private.template_lines(t.template_key, t.version, t.event_key),
      (SELECT coalesce(jsonb_agg(jsonb_build_object('group', k.group_no, 'attribute', k.attribute, 'operator', k.operator, 'values', to_jsonb(k."values"))), '[]'::jsonb)
       FROM app.template_rule_conditions k WHERE k.template_key = t.template_key AND k.version = t.version AND k.event_key = t.event_key));
    IF bad IS NOT NULL OR app_private.rule_unbalanced(t.event_key, app_private.template_lines(t.template_key, t.version, t.event_key)) THEN
      RAISE EXCEPTION 'template rule % % is invalid (%)', t.template_key, t.event_key, coalesce(bad, 'unbalanced');
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM app.template_rule_lines l WHERE NOT EXISTS (SELECT 1 FROM app.template_role_accounts r
             WHERE r.template_key = l.template_key AND r.version = l.version AND r.role = l.role)) THEN
    RAISE EXCEPTION 'template role without account';
  END IF;
END $$;

-- سلفة الموظف الافتتاحية بلا خزينة (لم تُصرف في v2)، فيخصمها الراتب كغيرها
ALTER TABLE app.employee_advances ALTER COLUMN treasury_id DROP NOT NULL;

-- الأمر: بند واحد من ورقة الافتتاح لكل عملية (مفتاحها حتمي من الشركة وتاريخ القطع ورقم البند)
ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('opening.post', 1, 'company', 'do_opening_post', 'coa.manage', 'company', 'high', false, false, false, 1,
   '{event,branch,date,amount,currency,treasury_id,party,employee,due_date,direction,advance,description}', true, NULL, NULL, '{}');
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;

-- الكاتب الوحيد للأستاذ: سعر يوم محدد (R5-08 §6 O8). نسخة 0048 كاملة + rate_at --------------------
CREATE OR REPLACE FUNCTION app_private.ledger_post(
  p_op uuid, p_event text, p_source_type text, p_source_id uuid, p_date date, p_branch uuid,
  p_amounts jsonb, p_attrs jsonb DEFAULT '{}', p_context jsonb DEFAULT '{}', p_book text DEFAULT 'main')
RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_cur text;
  v_rule record;
  v_key text;
  v_val jsonb;
  v_amt numeric(18,6);
  v_base numeric(18,3);
  v_amts jsonb := '{}'::jsonb;
  v_attrs jsonb := coalesce(p_attrs, '{}'::jsonb);
  v_ctx jsonb := coalesce(p_context, '{}'::jsonb);
  v_whs jsonb := coalesce(v_ctx -> 'warehouses', '{}'::jsonb);
  v_trs jsonb := coalesce(v_ctx -> 'treasuries', '{}'::jsonb);
  v_pts jsonb := coalesce(v_ctx -> 'parties', '{}'::jsonb);
  v_ovr jsonb := coalesce(v_ctx -> 'role_overrides', '{}'::jsonb);
  v_inst jsonb := v_ctx -> 'installments';
  v_due date;
  v_override boolean := false;
  v_has_party boolean;
  v_has_tr boolean;
  v_cur_tx text;
  v_rate numeric(20,10) := 1;
  v_rate_at timestamptz;
  v_sum_tx numeric(18,6) := 0;
  v_reval boolean := false;
  v_open_items boolean := true;
  v_monetary boolean := true;
  v_tr_cur text;
  v_acc_cur text;
  v_cap numeric(18,3);
  v_round_role text;
  v_round_acc uuid;
  v_act uuid;
  v_cat uuid;
  v_cc uuid;
  v_desc text := nullif(btrim(v_ctx ->> 'description'), '');
  v_dim_set uuid;
  v_id_bad text;
  v_attr_bad text;
  v_rule_ver integer;
  v_lines jsonb := '[]'::jsonb;
  v_sum numeric(18,3) := 0;
  v_cnt integer := 0;
  v_role text;
  v_acc uuid;
  v_acc_ctl text;
  v_wh uuid;
  v_wk text;
  v_tr uuid;
  v_tr_acc uuid;
  v_pt uuid;
  v_period uuid;
  v_no bigint;
  v_seq smallint;
  v_entry uuid := app_private.new_id();
  r record;
  b record;
BEGIN
  IF p_book IS NULL OR p_book NOT IN ('main', 'tax') THEN
    PERFORM app_private.invalid('book');
  END IF;
  IF p_event IS NULL OR NOT EXISTS (SELECT 1 FROM app.accounting_event_types e WHERE e.key = p_event AND e.status = 'active') THEN
    PERFORM app_private.invalid('event');
  END IF;
  IF p_amounts IS NULL OR jsonb_typeof(p_amounts) <> 'object' THEN
    PERFORM app_private.invalid('amounts');
  END IF;
  IF jsonb_typeof(v_attrs) <> 'object' THEN
    PERFORM app_private.invalid('attrs');
  END IF;
  IF jsonb_typeof(v_ctx) <> 'object' OR (v_ctx ? 'warehouses' AND jsonb_typeof(v_whs) <> 'object') THEN
    PERFORM app_private.invalid('context');
  END IF;
  IF jsonb_typeof(v_trs) <> 'object' THEN
    PERFORM app_private.invalid('treasuries');
  END IF;
  IF jsonb_typeof(v_pts) <> 'object' THEN
    PERFORM app_private.invalid('parties');
  END IF;
  -- R5-6: تبديل الدور: كل زوج يُفحص قبل أي سطر
  IF jsonb_typeof(v_ovr) <> 'object' OR EXISTS (
       SELECT 1 FROM jsonb_each(v_ovr) o
       LEFT JOIN app.posting_roles src ON src.key = o.key AND src.status = 'active'
       LEFT JOIN app.posting_roles dst ON dst.key = (o.value #>> '{}') AND dst.status = 'active'
       WHERE jsonb_typeof(o.value) <> 'string' OR src.key IS NULL OR dst.key IS NULL
         OR src.control_kind IS NOT NULL OR dst.control_kind IS NOT NULL
         OR src.account_from_treasury OR dst.account_from_treasury OR src.rounding OR dst.rounding
         OR NOT (dst.account_types <@ src.account_types)) THEN
    PERFORM app_private.invalid('role_overrides');
  END IF;
  BEGIN
    v_act := (v_ctx ->> 'activity')::uuid;
    v_cat := (v_ctx ->> 'category')::uuid;
    v_cc := (v_ctx ->> 'cost_center')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('context');
  END;
  IF v_ctx ? 'credit_override' THEN
    IF jsonb_typeof(v_ctx -> 'credit_override') <> 'boolean' THEN
      PERFORM app_private.invalid('credit_override');
    END IF;
    v_override := (v_ctx ->> 'credit_override')::boolean;
  END IF;
  IF v_ctx ? 'due_date' AND v_ctx ->> 'due_date' IS NOT NULL THEN
    v_due := app_private.date_arg(v_ctx ->> 'due_date', 'due_date');
  END IF;
  IF v_inst IS NOT NULL AND v_inst <> 'null'::jsonb THEN
    IF jsonb_typeof(v_inst) <> 'array' OR jsonb_array_length(v_inst) < 1 OR jsonb_array_length(v_inst) > 120
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_inst) x WHERE jsonb_typeof(x) <> 'object'
                  OR (x - '{due_date,amount}'::text[]) <> '{}'::jsonb OR NOT (x ? 'due_date') OR NOT (x ? 'amount')) THEN
      PERFORM app_private.invalid('installments');
    END IF;
    SELECT jsonb_agg(jsonb_build_object('due_date', app_private.date_arg(x ->> 'due_date', 'installments'),
                                        'amount', app_private.parse_amount(x -> 'amount', 'installments')) ORDER BY o)
    INTO v_inst FROM jsonb_array_elements(v_inst) WITH ORDINALITY AS e (x, o);
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_inst) x WHERE (x ->> 'amount')::numeric <= 0) THEN
      PERFORM app_private.invalid('installments');
    END IF;
  ELSE
    v_inst := NULL;
  END IF;
  -- العملة (R5-05 §4): الافتراض العملة الأساسية؛ الأجنبية بسعر معتمد حديث، والمبالغ بعملة المعاملة حتى 6 منازل.
  -- أعلام داخلية من المعالجات: revaluation (سطر بالعملة الأساسية على خزينة أجنبية)، open_items، monetary.
  SELECT x.base_currency INTO v_cur FROM app.companies x WHERE x.id = c;
  v_cur_tx := coalesce(v_ctx ->> 'currency', v_cur);
  IF v_cur_tx !~ '^[A-Z]{3}$' THEN
    PERFORM app_private.invalid('currency');
  END IF;
  IF (v_ctx ? 'revaluation' AND jsonb_typeof(v_ctx -> 'revaluation') <> 'boolean')
     OR (v_ctx ? 'open_items' AND jsonb_typeof(v_ctx -> 'open_items') <> 'boolean')
     OR (v_ctx ? 'monetary' AND jsonb_typeof(v_ctx -> 'monetary') <> 'boolean')
     OR (v_ctx ? 'rate_at' AND jsonb_typeof(v_ctx -> 'rate_at') <> 'string') THEN
    PERFORM app_private.invalid('context');
  END IF;
  -- R5-8: سعر يوم محدد (الافتتاح بسعر يوم القطع المعتمد)، لا بعد الآن
  IF v_ctx ? 'rate_at' THEN
    BEGIN
      v_rate_at := (v_ctx ->> 'rate_at')::timestamptz;
    EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow OR invalid_text_representation THEN
      PERFORM app_private.invalid('context');
    END;
  END IF;
  v_reval := coalesce((v_ctx ->> 'revaluation')::boolean, false);
  v_open_items := coalesce((v_ctx ->> 'open_items')::boolean, true);
  v_monetary := coalesce((v_ctx ->> 'monetary')::boolean, true);
  IF v_cur_tx <> v_cur THEN
    IF v_inst IS NOT NULL THEN
      PERFORM app_private.invalid('installments');
    END IF;
    IF v_rate_at > now() THEN
      PERFORM app_private.invalid('context');
    END IF;
    v_rate := (app_private.fx_rate(c, v_cur_tx, coalesce(v_rate_at, now()))).rate;
  END IF;

  -- 2. المبالغ
  FOR v_key, v_val IN SELECT e.key, e.value FROM jsonb_each(p_amounts) e LOOP
    IF NOT EXISTS (SELECT 1 FROM app.accounting_event_sources s WHERE s.event_key = p_event AND s.key = v_key AND s.kind = 'amount') THEN
      PERFORM app_private.invalid('amounts');
    END IF;
    v_amt := CASE WHEN v_cur_tx = v_cur THEN app_private.parse_amount(v_val, 'amounts') ELSE app_private.parse_amount_tx(v_val, 'amounts') END;
    v_amts := v_amts || jsonb_build_object(v_key, v_amt);
  END LOOP;

  -- 3. المتطابقات
  SELECT i.amount_key INTO v_id_bad
  FROM app.accounting_event_identities i
  WHERE i.event_key = p_event
  GROUP BY i.amount_key
  HAVING coalesce((v_amts ->> i.amount_key)::numeric, 0)
      <> sum(i.coefficient * coalesce((v_amts ->> i.term_key)::numeric, 0))
  LIMIT 1;
  IF v_id_bad IS NOT NULL THEN
    PERFORM app_private.invalid(v_id_bad);
  END IF;

  -- 4. الصفات (الممررة يجب أن تكون من قائمة الحدث وقيمها)
  FOR v_key, v_val IN SELECT e.key, e.value FROM jsonb_each(v_attrs) e LOOP
    IF jsonb_typeof(v_val) <> 'string'
       OR NOT EXISTS (SELECT 1 FROM app.accounting_event_sources s
                      WHERE s.event_key = p_event AND s.key = v_key AND s.kind = 'attribute' AND (v_val #>> '{}') = ANY (s."values")) THEN
      PERFORM app_private.invalid(v_key);
    END IF;
  END LOOP;

  -- 5. القاعدة الفعالة
  SELECT * INTO v_rule FROM app_private.effective_rules(c, p_event, p_date);
  IF v_rule.source IS NULL THEN
    RAISE EXCEPTION 'no posting rule for % on %', p_event, p_date USING ERRCODE = 'QDSTA', DETAIL = 'NO_POSTING_RULE';
  END IF;

  IF v_rule.source = 'company' THEN
    SELECT k.attribute INTO v_attr_bad FROM app.posting_conditions k
    WHERE k.company_id = c AND k.rule_set_id = v_rule.rule_set_id AND NOT (v_attrs ? k.attribute) LIMIT 1;
    v_rule_ver := v_rule.version;
  ELSE
    SELECT k.attribute INTO v_attr_bad FROM app.template_rule_conditions k
    WHERE k.template_key = v_rule.template_key AND k.version = v_rule.template_version AND k.event_key = p_event
      AND NOT (v_attrs ? k.attribute) LIMIT 1;
    v_rule_ver := v_rule.template_version;
  END IF;
  IF v_attr_bad IS NOT NULL THEN
    PERFORM app_private.invalid(v_attr_bad);
  END IF;

  -- 6–7. السطور واشتقاق الحسابات ودفاترها المساعدة
  FOR r IN
    WITH src_lines AS (
      SELECT l.line_no, l.group_no, l.side, l.amount_source, l.role
      FROM app.posting_rule_lines l
      WHERE v_rule.source = 'company' AND l.company_id = c AND l.rule_set_id = v_rule.rule_set_id
      UNION ALL
      SELECT l.line_no, l.group_no, l.side, l.amount_source, l.role
      FROM app.template_rule_lines l
      WHERE v_rule.source = 'template' AND l.template_key = v_rule.template_key AND l.version = v_rule.template_version AND l.event_key = p_event
    ), src_conds AS (
      SELECT k.group_no, k.attribute, k.operator, k."values"
      FROM app.posting_conditions k
      WHERE v_rule.source = 'company' AND k.company_id = c AND k.rule_set_id = v_rule.rule_set_id
      UNION ALL
      SELECT k.group_no, k.attribute, k.operator, k."values"
      FROM app.template_rule_conditions k
      WHERE v_rule.source = 'template' AND k.template_key = v_rule.template_key AND k.version = v_rule.template_version AND k.event_key = p_event
    )
    SELECT l.line_no, l.side, l.amount_source, l.role, pr.account_from_treasury
    FROM src_lines l JOIN app.posting_roles pr ON pr.key = l.role
    WHERE NOT EXISTS (
      SELECT 1 FROM src_conds k
      WHERE k.group_no = l.group_no
        AND NOT CASE k.operator
          WHEN 'ne' THEN NOT ((v_attrs ->> k.attribute) = ANY (k."values"))
          ELSE (v_attrs ->> k.attribute) = ANY (k."values")
        END
    )
    ORDER BY l.line_no
  LOOP
    v_amt := coalesce((v_amts ->> r.amount_source)::numeric(18,6), 0);
    IF v_amt = 0 THEN
      CONTINUE;
    END IF;
    v_base := round(v_amt * v_rate, 3);
    IF v_base = 0 THEN
      PERFORM app_private.invalid('amounts');
    END IF;
    v_wh := NULL;
    v_wk := NULL;
    v_tr := NULL;
    v_pt := NULL;
    IF v_whs ? r.role AND v_whs ->> r.role IS NOT NULL THEN
      BEGIN
        v_wh := (v_whs ->> r.role)::uuid;
      EXCEPTION WHEN invalid_text_representation THEN
        PERFORM app_private.invalid('warehouses');
      END;
      SELECT w.kind INTO v_wk FROM app.warehouses w WHERE w.company_id = c AND w.id = v_wh;
      IF NOT FOUND THEN
        PERFORM app_private.invalid('warehouses');
      END IF;
    END IF;
    v_role := coalesce(v_ovr ->> r.role, r.role);
    v_acc := app_private.resolve_account(c, v_role, p_date, p_branch, v_act, v_cat, v_wk);
    IF v_acc IS NULL THEN
      RAISE EXCEPTION 'no account for role %', v_role USING ERRCODE = 'QDSTA', DETAIL = 'NO_ACCOUNT_FOR_ROLE';
    END IF;
    SELECT a.control_kind INTO v_acc_ctl FROM app.accounts a WHERE a.company_id = c AND a.id = v_acc;
    IF v_acc_ctl = 'inventory' AND v_wh IS NULL THEN
      PERFORM app_private.invalid('warehouses');
    END IF;
    IF v_acc_ctl IS DISTINCT FROM 'inventory' THEN
      v_wh := NULL;
    END IF;
    -- سطر مراقبة الخزينة: الخزينة من السياق؛ وحسابه حساب الخزينة إن كان دوره يتبعها (§2.2)
    IF v_acc_ctl = 'treasury' THEN
      BEGIN
        v_tr := (v_trs ->> r.role)::uuid;
      EXCEPTION WHEN invalid_text_representation THEN
        PERFORM app_private.invalid('treasuries');
      END;
      SELECT t.account_id, t.currency INTO v_tr_acc, v_tr_cur FROM app.treasuries t WHERE t.company_id = c AND t.id = v_tr AND t.status = 'active';
      IF v_tr IS NULL OR v_tr_acc IS NULL THEN
        PERFORM app_private.invalid('treasuries');
      END IF;
      IF v_tr_cur <> v_cur_tx AND NOT v_reval THEN
        PERFORM app_private.invalid('currency');
      END IF;
      IF r.account_from_treasury THEN
        v_acc := v_tr_acc;
      END IF;
    -- سطر مراقبة الذمم أو العهدة: الطرف من السياق
    ELSIF v_acc_ctl = ANY ('{receivable,payable,custody}'::text[]) THEN
      BEGIN
        v_pt := (v_pts ->> r.role)::uuid;
      EXCEPTION WHEN invalid_text_representation THEN
        PERFORM app_private.invalid('parties');
      END;
      IF v_pt IS NULL OR NOT EXISTS (SELECT 1 FROM app.parties x WHERE x.company_id = c AND x.id = v_pt) THEN
        PERFORM app_private.invalid('parties');
      END IF;
      IF v_inst IS NOT NULL AND (SELECT sum((x ->> 'amount')::numeric) FROM jsonb_array_elements(v_inst) x) <> v_amt THEN
        PERFORM app_private.invalid('installments');
      END IF;
    END IF;
    -- حساب بعملة محددة يقبل عملته وحدها
    SELECT a.currency INTO v_acc_cur FROM app.accounts a WHERE a.company_id = c AND a.id = v_acc;
    IF v_acc_cur IS NOT NULL AND v_acc_cur <> v_cur_tx AND NOT v_reval THEN
      PERFORM app_private.invalid('currency');
    END IF;
    IF r.side = 'credit' THEN
      v_amt := -v_amt;
      v_base := -v_base;
    END IF;
    v_cnt := v_cnt + 1;
    v_sum := v_sum + v_base;
    v_sum_tx := v_sum_tx + v_amt;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'line_no', v_cnt, 'account_id', v_acc, 'amount', v_base, 'amount_tx', v_amt, 'currency', v_cur_tx, 'rate', v_rate,
      'warehouse_id', v_wh, 'rule_line', r.line_no, 'treasury_id', v_tr, 'party_id', v_pt, 'ctl', v_acc_ctl));
  END LOOP;

  -- كل المبالغ صفر ⇒ لا قيد ولا قفل ولا رقم
  IF v_cnt = 0 THEN
    RETURN NULL;
  END IF;

  -- 7ب. التقريب (R5-05 §2.6): مجموع الأساس بعد التحويل ≠ 0 ⇒ سطر على دور التقريب بعكس الفرق إن كان ≤ سقف الملف، وإلا رفض
  IF v_cnt >= 2 AND v_sum_tx = 0 AND v_sum <> 0 THEN
    SELECT x.rounding_cap INTO v_cap FROM app.accounting_profiles x WHERE x.company_id = c;
    IF abs(v_sum) > coalesce(v_cap, 0) THEN
      PERFORM app_private.invalid('amounts');
    END IF;
    SELECT pr.key INTO v_round_role FROM app.posting_roles pr WHERE pr.rounding;
    v_round_acc := app_private.resolve_account(c, v_round_role, p_date, p_branch, v_act, v_cat, NULL);
    IF v_round_acc IS NULL THEN
      RAISE EXCEPTION 'no account for rounding' USING ERRCODE = 'QDSTA', DETAIL = 'NO_ACCOUNT_FOR_ROLE';
    END IF;
    v_cnt := v_cnt + 1;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'line_no', v_cnt, 'account_id', v_round_acc, 'amount', -v_sum, 'amount_tx', -v_sum, 'currency', v_cur, 'rate', 1,
      'warehouse_id', NULL, 'rule_line', NULL, 'treasury_id', NULL, 'party_id', NULL, 'ctl', NULL));
    v_sum := 0;
  END IF;

  -- 8. الأبعاد والبُعد الإلزامي
  v_dim_set := app_private.dimension_set(c, v_ctx -> 'dimensions');
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_lines) x
    JOIN app.account_dimension_rules adr ON adr.company_id = c AND adr.account_id = (x ->> 'account_id')::uuid
    WHERE v_dim_set IS NULL OR NOT EXISTS (
      SELECT 1 FROM app.dimension_set_items di
      WHERE di.company_id = c AND di.set_id = v_dim_set AND di.definition_id = adr.definition_id)
  ) THEN
    PERFORM app_private.invalid('dimensions');
  END IF;

  -- 9. التوازن
  IF v_cnt < 2 OR v_sum <> 0 OR v_sum_tx <> 0 THEN
    PERFORM app_private.invalid('amounts');
  END IF;

  -- 10. القفل L6 ثم فحص تاريخ الترحيل
  PERFORM app_private.lock_period_shared(c);
  v_period := app_private.check_posting_date(c, p_date, 'event', ARRAY[p_branch]);
  SELECT x.base_currency INTO v_cur FROM app.companies x WHERE x.id = c;

  -- 10ب. أرصدة الأطراف بترتيب المفتاح (تُنشأ إن غابت)، ثم أرصدة الخزائن، ثم الحدود (قيد بلا طرف ولا خزينة يتخطاها)
  SELECT p_book = 'main' AND bool_or(x ->> 'party_id' IS NOT NULL), p_book = 'main' AND bool_or(x ->> 'treasury_id' IS NOT NULL)
  INTO v_has_party, v_has_tr FROM jsonb_array_elements(v_lines) x;
  IF v_has_party OR v_has_tr THEN
    PERFORM app_private.lock_subledgers(c, v_cur, v_lines);
  END IF;
  FOR b IN
    SELECT (x ->> 'party_id')::uuid AS party_id, sum((x ->> 'amount')::numeric) AS delta
    FROM jsonb_array_elements(v_lines) x
    WHERE v_has_party AND x ->> 'ctl' = 'receivable' AND x ->> 'party_id' IS NOT NULL
    GROUP BY 1
    HAVING bool_or((x ->> 'amount')::numeric > 0)
    ORDER BY 1
  LOOP
    IF NOT v_override AND EXISTS (
      SELECT 1 FROM app.party_roles pr
      WHERE pr.company_id = c AND pr.party_id = b.party_id AND pr.role = 'customer' AND pr.status = 'active' AND pr.credit_limit IS NOT NULL
        AND pr.credit_limit < b.delta + coalesce((
          SELECT sum(pb.balance) FROM app.party_balances pb JOIN app.accounts a ON a.company_id = pb.company_id AND a.id = pb.account_id
          WHERE pb.company_id = c AND pb.party_id = b.party_id AND pb.currency = v_cur AND a.control_kind = 'receivable'), 0)) THEN
      RAISE EXCEPTION 'credit limit exceeded' USING ERRCODE = 'QDSTA', DETAIL = 'CREDIT_LIMIT';
    END IF;
  END LOOP;

  -- 11. L7 عدّاد القيد آخر قفل في المعاملة
  v_no := app_private.next_document_no(p_branch, CASE WHEN p_book = 'tax' THEN 'journal_tax' ELSE 'journal' END, extract(year FROM p_date)::int);
  SELECT coalesce(max(e.entry_seq), 0)::smallint + 1 INTO v_seq
  FROM app.journal_entries e WHERE e.company_id = c AND e.operation_id = p_op;

  -- 12. إدراج الرأس ثم السطور
  INSERT INTO app.journal_entries (
    company_id, id, book, kind, branch_id, year, no, entry_date, period_id, actor_id, operation_id, entry_seq,
    event_key, source_type, source_id, rule_source, rule_set_id, template_key, template_version, description)
  VALUES (
    c, v_entry, p_book, 'event', p_branch, extract(year FROM p_date)::smallint, v_no, p_date, v_period, app.user_id(), p_op, v_seq,
    p_event, p_source_type, p_source_id, v_rule.source, v_rule.rule_set_id, v_rule.template_key, v_rule.template_version, v_desc);

  INSERT INTO app.journal_lines (
    company_id, entry_id, line_no, book, entry_date, account_id, amount, currency, amount_tx, rate,
    branch_id, activity_id, cost_center_id, dimension_set_id, warehouse_id, treasury_id, party_id, rule_set_version, rule_line)
  SELECT
    c, v_entry, (x ->> 'line_no')::smallint, p_book, p_date, (x ->> 'account_id')::uuid, (x ->> 'amount')::numeric(18,3),
    x ->> 'currency', (x ->> 'amount_tx')::numeric(18,6), (x ->> 'rate')::numeric(20,10),
    p_branch, v_act, v_cc, v_dim_set, (x ->> 'warehouse_id')::uuid, (x ->> 'treasury_id')::uuid, (x ->> 'party_id')::uuid,
    CASE WHEN x ->> 'rule_line' IS NOT NULL THEN v_rule_ver END, (x ->> 'rule_line')::smallint
  FROM jsonb_array_elements(v_lines) x;

  -- 13. الأرصدة ثم البنود المفتوحة (بند لكل سطر طرف، أو لكل قسط)
  IF v_has_party OR v_has_tr THEN
    PERFORM app_private.apply_subledgers(c, v_entry, v_cur, v_has_party, v_has_tr);
  END IF;
  IF v_has_party AND v_open_items THEN
    INSERT INTO app.open_items (company_id, id, party_id, account_id, currency, side, original, open, due_date, installment_no,
      entry_id, line_no, source_type, source_id, original_tx, open_tx, rate, monetary)
    SELECT c, app_private.new_id(), l.party_id, l.account_id, l.currency, CASE WHEN l.amount > 0 THEN 'debit' ELSE 'credit' END,
      coalesce((i.x ->> 'amount')::numeric, abs(l.amount)), coalesce((i.x ->> 'amount')::numeric, abs(l.amount)),
      coalesce((i.x ->> 'due_date')::date, v_due), i.o::smallint, v_entry, l.line_no, p_source_type, p_source_id,
      coalesce((i.x ->> 'amount')::numeric, abs(l.amount_tx)), coalesce((i.x ->> 'amount')::numeric, abs(l.amount_tx)), l.rate, v_monetary
    FROM app.journal_lines l
    LEFT JOIN LATERAL jsonb_array_elements(v_inst) WITH ORDINALITY AS i (x, o) ON true
    WHERE l.company_id = c AND l.entry_id = v_entry AND l.party_id IS NOT NULL
    ORDER BY l.line_no, i.o;
  END IF;

  RETURN v_entry;
END $$;

-- بند افتتاح واحد: الحدث من أحداث الافتتاح، والطرف والخزينة للسطور المحمية، والعملة الأجنبية بسعر نهاية يوم القطع.
-- الخزينة بمفتاح treasury_id: اسم الدور حرفياً ممنوع في المعالج (G11).
-- advance: بند غير نقدي (دفعة مقدمة، A-1) لا يُعاد تقييمه. employee: سلفة تُسجَّل في employee_advances ليخصمها الراتب.
CREATE FUNCTION app_private.do_opening_post(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v uuid := app_private.new_id();
  v_event text := p ->> 'event';
  v_branch uuid;
  v_tr uuid;
  v_party uuid;
  v_emp uuid;
  v_date date;
  v_tz text;
  v_ctx jsonb;
  v_attrs jsonb := '{}'::jsonb;
  v_entry uuid;
  v_amt numeric(18,3);
BEGIN
  PERFORM app_private.require('coa.manage');
  IF v_event IS NULL OR NOT EXISTS (SELECT 1 FROM app.accounting_event_types e WHERE e.key = v_event AND e.capability = 'opening' AND e.status = 'active') THEN
    PERFORM app_private.invalid('event');
  END IF;
  BEGIN
    v_branch := (p ->> 'branch')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('branch');
  END;
  IF NOT EXISTS (SELECT 1 FROM app.branches b WHERE b.company_id = c AND b.id = v_branch AND b.status = 'active') THEN
    PERFORM app_private.invalid('branch');
  END IF;
  v_date := app_private.date_arg(p ->> 'date', 'date');
  BEGIN
    v_tr := (p ->> 'treasury_id')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('treasury_id');
  END;
  IF v_tr IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.treasuries t WHERE t.company_id = c AND t.id = v_tr AND t.status = 'active') THEN
    PERFORM app_private.invalid('treasury_id');
  END IF;
  BEGIN
    v_party := (p ->> 'party')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('party');
  END;
  IF v_party IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.parties x WHERE x.company_id = c AND x.id = v_party) THEN
    PERFORM app_private.invalid('party');
  END IF;
  BEGIN
    v_emp := (p ->> 'employee')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('employee');
  END;
  IF v_emp IS NOT NULL AND (NOT app_private.is_employee(v_emp) OR v_party IS NOT NULL OR v_tr IS NOT NULL) THEN
    PERFORM app_private.invalid('employee');
  END IF;
  IF p ? 'currency' AND (jsonb_typeof(p -> 'currency') <> 'string' OR p ->> 'currency' !~ '^[A-Z]{3}$') THEN
    PERFORM app_private.invalid('currency');
  END IF;
  IF p ? 'advance' AND jsonb_typeof(p -> 'advance') <> 'boolean' THEN
    PERFORM app_private.invalid('advance');
  END IF;
  IF p ? 'direction' THEN
    IF jsonb_typeof(p -> 'direction') <> 'string' THEN
      PERFORM app_private.invalid('direction');
    END IF;
    v_attrs := jsonb_build_object('direction', p ->> 'direction');
  END IF;
  IF p ? 'description' AND (jsonb_typeof(p -> 'description') <> 'string' OR char_length(btrim(p ->> 'description')) NOT BETWEEN 1 AND 300) THEN
    PERFORM app_private.invalid('description');
  END IF;
  SELECT x.timezone INTO v_tz FROM app.companies x WHERE x.id = c;
  v_ctx := app_private.subledger_context(v_tr, NULL, v_party)
    || jsonb_build_object('rate_at', (((v_date + 1)::timestamp AT TIME ZONE v_tz) - interval '1 microsecond')::text,
         'monetary', NOT coalesce((p ->> 'advance')::boolean, false));
  IF p ? 'currency' THEN
    v_ctx := v_ctx || jsonb_build_object('currency', p ->> 'currency');
  END IF;
  IF p ? 'due_date' THEN
    v_ctx := v_ctx || jsonb_build_object('due_date', app_private.date_arg(p ->> 'due_date', 'due_date'));
  END IF;
  IF p ? 'description' THEN
    v_ctx := v_ctx || jsonb_build_object('description', btrim(p ->> 'description'));
  END IF;
  v_entry := app_private.ledger_post(p_op, v_event, 'opening', v, v_date, v_branch, jsonb_build_object('amount', p -> 'amount'), v_attrs, v_ctx);
  IF v_entry IS NULL THEN
    PERFORM app_private.invalid('amount');
  END IF;
  IF v_emp IS NOT NULL THEN
    SELECT sum(l.amount) INTO v_amt FROM app.journal_lines l WHERE l.company_id = c AND l.entry_id = v_entry AND l.amount > 0;
    INSERT INTO app.employee_advances (company_id, id, employee_id, amount, granted_at, treasury_id, entry_id)
    VALUES (c, v, v_emp, v_amt, v_date, NULL, v_entry);
  END IF;
  PERFORM app_private.record_company_event(c, app.user_id(), 'journal_opening_posted', v_entry);
  RETURN app_private.res('journal_entry', v_entry, 1);
END $$;
