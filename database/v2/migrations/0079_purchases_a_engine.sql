-- R6-4 الجزء أ (المحرك): نوع السعر على الذمة والسعر المجمَّد في القيد (D12–D15)، وإعادة التقييم بنوع كل ذمة، و E7 (D18).
SET LOCAL ROLE qayd_owner;

-- 1. نوع السعر على البند المفتوح: NULL = نوع سياسة العملة (كل ما قبل R6-4)، وإلا رسمي أو موازٍ كما رُحِّل المستند.
ALTER TABLE app.open_items NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.open_items ADD COLUMN rate_type text CHECK (rate_type IN ('official', 'market'));
DROP TRIGGER t20_identity ON app.open_items;
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.open_items FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'party_id', 'account_id',
  'currency', 'side', 'original', 'due_date', 'installment_no', 'entry_id', 'line_no', 'source_type', 'source_id', 'created_at', 'original_tx', 'rate', 'monetary', 'rate_type');
ALTER TABLE app.open_items FORCE ROW LEVEL SECURITY;

-- 2. السعر المعتمد بنوع محدد (NULL = نوع السياسة). حد العمر من سياسة العملة نفسها للنوعين.
CREATE FUNCTION app_private.fx_rate_of(p_company uuid, p_currency text, p_at timestamptz, p_type text) RETURNS app.fx_rates
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  pol app.fx_rate_policies;
  r app.fx_rates;
  v_type text;
BEGIN
  IF p_currency = (SELECT x.base_currency FROM app.companies x WHERE x.id = p_company) THEN
    r.currency := p_currency;
    r.rate := 1;
    RETURN r;
  END IF;
  SELECT * INTO pol FROM app.fx_rate_policies x WHERE x.company_id = p_company AND x.currency = p_currency;
  IF pol.id IS NULL THEN
    RAISE EXCEPTION 'no fx policy for %', p_currency USING ERRCODE = 'QDSTA', DETAIL = 'FX_POLICY_MISSING';
  END IF;
  v_type := coalesce(p_type, pol.rate_type);
  SELECT * INTO r FROM app.fx_rates x
  WHERE x.company_id = p_company AND x.currency = p_currency AND x.rate_type = v_type AND x.status = 'approved' AND x.effective_at <= p_at
  ORDER BY x.effective_at DESC, x.approved_at DESC
  LIMIT 1;
  IF r.id IS NULL THEN
    RAISE EXCEPTION 'no approved % rate for %', v_type, p_currency USING ERRCODE = 'QDSTA', DETAIL = 'FX_RATE_MISSING';
  END IF;
  IF p_at - r.effective_at > make_interval(hours => pol.max_age_hours) THEN
    RAISE EXCEPTION 'stale % rate for %', v_type, p_currency USING ERRCODE = 'QDSTA', DETAIL = 'FX_RATE_STALE';
  END IF;
  RETURN r;
END $$;

-- 3. الكاتب الوحيد للأستاذ: نسخة 0074 كاملة + سياق rate (مجمَّد على المستند، لا بحث) و rate_type (للبحث وللذمة) --------------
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
  v_accs jsonb := coalesce(v_ctx -> 'accounts', '{}'::jsonb);
  v_inst jsonb := v_ctx -> 'installments';
  v_due date;
  v_override boolean := false;
  v_has_party boolean;
  v_has_tr boolean;
  v_cur_tx text;
  v_rate numeric(20,10) := 1;
  v_rate_at timestamptz;
  v_rate_type text;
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
  -- R6-3B: حساب صريح لدور بلا مراقبة (سند على حساب عام، نوع المصروف من الدليل): الحساب من الشركة، حركة، فعّال، بلا نوع رقابي، ونوعه من أنواع الدور
  IF jsonb_typeof(v_accs) <> 'object' OR EXISTS (
       SELECT 1 FROM jsonb_each(v_accs) o LEFT JOIN app.posting_roles src ON src.key = o.key AND src.status = 'active'
       WHERE jsonb_typeof(o.value) <> 'string' OR src.key IS NULL OR src.control_kind IS NOT NULL OR src.account_from_treasury OR src.rounding) THEN
    PERFORM app_private.invalid('accounts');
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
     OR (v_ctx ? 'rate_at' AND jsonb_typeof(v_ctx -> 'rate_at') <> 'string')
     OR (v_ctx ? 'rate' AND (jsonb_typeof(v_ctx -> 'rate') <> 'number' OR (v_ctx ->> 'rate')::numeric <= 0))
     OR (v_ctx ? 'rate_type' AND coalesce(v_ctx ->> 'rate_type', '') NOT IN ('official', 'market')) THEN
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
  -- R6-4: نوع السعر (رسمي/موازٍ) للبحث وللذمة، والسعر المجمَّد على المستند يغني عن البحث
  v_rate_type := v_ctx ->> 'rate_type';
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
    IF v_ctx ? 'rate' THEN
      v_rate := round((v_ctx ->> 'rate')::numeric, 10);
    ELSE
      v_rate := (app_private.fx_rate_of(c, v_cur_tx, coalesce(v_rate_at, now()), v_rate_type)).rate;
    END IF;
  ELSE
    v_rate_type := NULL;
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
    IF v_accs ? v_role THEN
      v_acc := app_private.override_account(v_accs ->> v_role, v_role);
    ELSE
      v_acc := app_private.resolve_account(c, v_role, p_date, p_branch, v_act, v_cat, v_wk);
    END IF;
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
      entry_id, line_no, source_type, source_id, original_tx, open_tx, rate, monetary, rate_type)
    SELECT c, app_private.new_id(), l.party_id, l.account_id, l.currency, CASE WHEN l.amount > 0 THEN 'debit' ELSE 'credit' END,
      coalesce((i.x ->> 'amount')::numeric, abs(l.amount)), coalesce((i.x ->> 'amount')::numeric, abs(l.amount)),
      coalesce((i.x ->> 'due_date')::date, v_due), i.o::smallint, v_entry, l.line_no, p_source_type, p_source_id,
      coalesce((i.x ->> 'amount')::numeric, abs(l.amount_tx)), coalesce((i.x ->> 'amount')::numeric, abs(l.amount_tx)), l.rate, v_monetary, v_rate_type
    FROM app.journal_lines l
    LEFT JOIN LATERAL jsonb_array_elements(v_inst) WITH ORDINALITY AS i (x, o) ON true
    WHERE l.company_id = c AND l.entry_id = v_entry AND l.party_id IS NOT NULL
    ORDER BY l.line_no, i.o;
  END IF;

  RETURN v_entry;
END $$;

-- 4. إعادة التقييم: نسخة 0047 + تجميع ذمم الأطراف بنوع سعر كل ذمة (الرسمي بالرسمي والموازي بالموازي: D15)
CREATE OR REPLACE FUNCTION app_private.do_fx_revalue(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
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
    SELECT o.party_id, o.account_id, o.currency, a.control_kind, coalesce(o.rate_type, p.rate_type) AS rate_type,
      sum(CASE o.side WHEN 'debit' THEN o.open_tx ELSE -o.open_tx END) AS tx,
      sum(CASE o.side WHEN 'debit' THEN o.open ELSE -o.open END) AS book
    FROM app.open_items o JOIN app.accounts a ON a.company_id = o.company_id AND a.id = o.account_id
    LEFT JOIN app.fx_rate_policies p ON p.company_id = o.company_id AND p.currency = o.currency
    WHERE o.company_id = c AND o.monetary AND o.open_tx > 0 AND o.currency <> v_base AND a.control_kind = ANY ('{receivable,payable}'::text[])
      AND EXISTS (SELECT 1 FROM app.journal_entries e WHERE e.company_id = o.company_id AND e.id = o.entry_id AND e.entry_date <= v_as_of)
    GROUP BY 1, 2, 3, 4, 5
    ORDER BY 1, 2, 3, 5
  LOOP
    v_rate := (app_private.fx_rate_of(c, g.currency, v_at, g.rate_type)).rate;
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

-- 5. E7 (D18): من يرحّل حركة المخزون محاسبياً. trigger = مُشغّل المستند بقاعدته (ولا يُقبل نوع بلا قاعدة)،
-- owner_document = المستند المالك يرحّل قيده بنفسه (الاستلام والفاتورة ومرتجع المورد)، deferred = لا مستند يستعمله بعد (البيع…).
ALTER TABLE app.stock_movement_types NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.stock_movement_types ADD COLUMN posted_by text NOT NULL DEFAULT 'deferred' CHECK (posted_by IN ('trigger', 'owner_document', 'deferred'));
UPDATE app.stock_movement_types SET posted_by = 'trigger' WHERE key IN (SELECT DISTINCT r.stock_type FROM app.stock_posting_rules r);
UPDATE app.stock_movement_types SET posted_by = 'owner_document' WHERE key IN ('purchase_receipt', 'purchase_return');
ALTER TABLE app.stock_movement_types ALTER COLUMN posted_by DROP DEFAULT;
ALTER TABLE app.stock_movement_types FORCE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION app_private.post_stock_document(d app.stock_documents) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_date date;
  v_rule app.stock_posting_rules;
  v_inv jsonb;
  e record;
  w record;
  v_from jsonb := '[]';
  v_to jsonb := '[]';
  i integer := 0;
  j integer := 0;
  v_fv numeric;
  v_tv numeric;
  v_amt numeric;
BEGIN
  SELECT (d.occurred_at AT TIME ZONE c.timezone)::date INTO v_date FROM app.companies c WHERE c.id = d.company_id;

  -- 1. مستند عكس: كل قيد حدث مصدره المستند الأصلي يُعكس بتاريخ مستند العكس
  IF d.reverses_id IS NOT NULL THEN
    FOR e IN SELECT x.id FROM app.journal_entries x
             WHERE x.company_id = d.company_id AND x.source_type = 'stock_document' AND x.source_id = d.reverses_id AND x.kind = 'event'
             ORDER BY x.entry_seq, x.id LOOP
      PERFORM app_private.ledger_reverse(d.operation_id, e.id, v_date, d.reason, 'stock_document', d.id);
    END LOOP;
    RETURN;
  END IF;

  -- 2. E7: المستند المالك يرحّل قيده، والمؤجَّل لا قيد له بعد؛ ونوع المُشغّل بلا قاعدة خطأ لا صمت
  IF (SELECT t.posted_by FROM app.stock_movement_types t WHERE t.key = d.type) <> 'trigger' THEN
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.stock_posting_rules r WHERE r.stock_type = d.type) THEN
    RAISE EXCEPTION 'no stock posting rule for %', d.type USING ERRCODE = 'QDSTA', DETAIL = 'NO_POSTING_RULE';
  END IF;

  -- 3–4. زيادة ونقص لكل مخزن. دور المخزن: كل دور مراقبة مخزون (القاعدة تأخذ ما في سطورها، والحساب بنوع المخزن)
  IF NOT EXISTS (SELECT 1 FROM app.stock_posting_rules r WHERE r.stock_type = d.type AND r.direction = 'move') THEN
    FOR w IN SELECT m.warehouse_id, sum(m.value_delta) FILTER (WHERE m.value_delta > 0) AS gain,
                    -sum(m.value_delta) FILTER (WHERE m.value_delta < 0) AS loss
             FROM app.stock_movements m WHERE m.company_id = d.company_id AND m.document_id = d.id
             GROUP BY m.warehouse_id ORDER BY m.warehouse_id LOOP
      SELECT jsonb_object_agg(r.key, w.warehouse_id) INTO v_inv FROM app.posting_roles r WHERE r.control_kind = 'inventory';
      IF coalesce(w.gain, 0) > 0 THEN
        SELECT * INTO v_rule FROM app.stock_posting_rules r WHERE r.stock_type = d.type AND r.direction = 'gain';
        IF v_rule.stock_type IS NULL THEN
          RAISE EXCEPTION 'no stock posting rule for % gain', d.type USING ERRCODE = 'QDSTA', DETAIL = 'NO_POSTING_RULE';
        END IF;
        PERFORM app_private.ledger_post(d.operation_id, v_rule.event_key, 'stock_document', d.id, v_date, d.branch_id,
          jsonb_build_object('amount', w.gain), '{}', jsonb_build_object('warehouses', v_inv));
      END IF;
      IF coalesce(w.loss, 0) > 0 THEN
        v_rule := NULL;
        SELECT * INTO v_rule FROM app.stock_posting_rules r WHERE r.stock_type = d.type AND r.direction = 'loss';
        IF v_rule.stock_type IS NULL THEN
          RAISE EXCEPTION 'no stock posting rule for % loss', d.type USING ERRCODE = 'QDSTA', DETAIL = 'NO_POSTING_RULE';
        END IF;
        PERFORM app_private.ledger_post(d.operation_id, v_rule.event_key, 'stock_document', d.id, v_date, d.branch_id,
          jsonb_build_object('amount', w.loss), '{}', jsonb_build_object('warehouses', v_inv));
      END IF;
    END LOOP;
    RETURN;
  END IF;

  -- 5. move: صافي كل مخزن؛ الناقص من، والزائد إلى، والمجموعان متساويان بالضبط
  SELECT * INTO v_rule FROM app.stock_posting_rules r WHERE r.stock_type = d.type AND r.direction = 'move';
  FOR w IN SELECT m.warehouse_id, sum(m.value_delta) AS net
           FROM app.stock_movements m WHERE m.company_id = d.company_id AND m.document_id = d.id
           GROUP BY m.warehouse_id HAVING sum(m.value_delta) <> 0 ORDER BY m.warehouse_id LOOP
    IF w.net < 0 THEN
      v_from := v_from || jsonb_build_array(jsonb_build_object('w', w.warehouse_id, 'v', -w.net));
    ELSE
      v_to := v_to || jsonb_build_array(jsonb_build_object('w', w.warehouse_id, 'v', w.net));
    END IF;
  END LOOP;
  IF (SELECT coalesce(sum((x ->> 'v')::numeric), 0) FROM jsonb_array_elements(v_from) x)
     <> (SELECT coalesce(sum((x ->> 'v')::numeric), 0) FROM jsonb_array_elements(v_to) x) THEN
    RAISE EXCEPTION 'stock document % moves unequal values', d.id USING ERRCODE = 'QDSTA', DETAIL = 'STOCK_VALUE_MISMATCH';
  END IF;
  WHILE i < jsonb_array_length(v_from) AND j < jsonb_array_length(v_to) LOOP
    v_fv := coalesce(v_fv, (v_from -> i ->> 'v')::numeric);
    v_tv := coalesce(v_tv, (v_to -> j ->> 'v')::numeric);
    v_amt := least(v_fv, v_tv);
    PERFORM app_private.ledger_post(d.operation_id, v_rule.event_key, 'stock_document', d.id, v_date, d.branch_id,
      jsonb_build_object('amount', v_amt), '{}',
      jsonb_build_object('warehouses', jsonb_build_object(v_rule.from_role, v_from -> i ->> 'w', v_rule.to_role, v_to -> j ->> 'w')));
    v_fv := v_fv - v_amt;
    v_tv := v_tv - v_amt;
    IF v_fv = 0 THEN i := i + 1; v_fv := NULL; END IF;
    IF v_tv = 0 THEN j := j + 1; v_tv := NULL; END IF;
  END LOOP;
END $$;

-- ثابت E7: كل نوع يرحّله المُشغّل له قاعدة، وكل نوع له قاعدة يرحّله المُشغّل
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.stock_movement_types t WHERE t.posted_by = 'trigger'
             AND NOT EXISTS (SELECT 1 FROM app.stock_posting_rules r WHERE r.stock_type = t.key))
     OR EXISTS (SELECT 1 FROM app.stock_posting_rules r JOIN app.stock_movement_types t ON t.key = r.stock_type WHERE t.posted_by <> 'trigger') THEN
    RAISE EXCEPTION 'E7: stock posting ownership broken';
  END IF;
END $$;
