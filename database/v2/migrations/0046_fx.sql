-- العملات: الأسعار والاعتماد وفرق العملة والتقريب (R5-05؛ R5-PLAN R5-5 وG11 و§6 A-1؛ R2-04 A7 و§7 وQ14). يغلق F49.
-- المبلغ بعملة المعاملة في amount_tx، والأساس amount = round(amount_tx × rate, 3) لكل سطر، وفرق التقريب على دور rounding.
-- رصيد الخزينة النقدي بعملتها (Σ amount_tx لسطورها بعملتها)، ورصيد الطرف وبنوده المفتوحة بالأساس، والبند يحمل مبلغه بعملته.
-- لا كود حساب ولا اسم دور في المنطق: دور التقريب بعمود posting_roles.rounding.
SET LOCAL ROLE qayd_owner;

-- المنصة: دور فرق التقريب
ALTER TABLE app.posting_roles ADD COLUMN rounding boolean NOT NULL DEFAULT false;
ALTER TABLE app.posting_roles NO FORCE ROW LEVEL SECURITY;
DO $$
DECLARE n integer;
BEGIN
  UPDATE app.posting_roles SET rounding = true WHERE key = 'rounding';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'rounding role not marked (% rows)', n; END IF;
END $$;
CREATE UNIQUE INDEX posting_roles_rounding_key ON app.posting_roles (rounding) WHERE rounding;
ALTER TABLE app.posting_roles FORCE ROW LEVEL SECURITY;

-- سياسة العملة: إلزامية قبل استعمالها، بلا نسبة انحراف افتراضية (يحددها المحاسب)
CREATE TABLE app.fx_rate_policies (
  company_id        uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id                uuid NOT NULL,
  currency          text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  rate_type         text NOT NULL CHECK (rate_type IN ('official', 'market')),
  max_age_hours     smallint NOT NULL DEFAULT 24 CHECK (max_age_hours BETWEEN 1 AND 720),
  max_deviation_pct numeric(6,3) NOT NULL CHECK (max_deviation_pct BETWEEN 0.1 AND 100),
  version           integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, currency)
);

-- الأسعار: إدراج ثم تغيير الحالة فقط
CREATE TABLE app.fx_rates (
  company_id         uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id                 uuid NOT NULL,
  currency           text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  rate_type          text NOT NULL CHECK (rate_type IN ('official', 'market')),
  rate               numeric(20,10) NOT NULL CHECK (rate > 0),
  effective_at       timestamptz NOT NULL,
  entered_by         uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  status             text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  approved_by        uuid REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  approved_at        timestamptz,
  second_required    boolean NOT NULL DEFAULT false,
  second_approved_by uuid REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  reason             text CHECK (reason IS NULL OR char_length(reason) BETWEEN 3 AND 300),
  version            integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  CHECK (status <> 'approved' OR (approved_by IS NOT NULL AND approved_at IS NOT NULL AND (NOT second_required OR second_approved_by IS NOT NULL))),
  CHECK ((approved_by IS NULL) = (approved_at IS NULL))
);
CREATE INDEX fx_rates_lookup_idx ON app.fx_rates (company_id, currency, rate_type, effective_at DESC) WHERE status = 'approved';
CREATE INDEX fx_rates_entered_by_idx ON app.fx_rates (entered_by);
CREATE INDEX fx_rates_approved_by_idx ON app.fx_rates (approved_by) WHERE approved_by IS NOT NULL;
CREATE INDEX fx_rates_second_idx ON app.fx_rates (second_approved_by) WHERE second_approved_by IS NOT NULL;

-- إعادة التقييم: مرة واحدة لكل تاريخ (جدول زائد عن الخطة: يحتاجه ALREADY_REVALUED)
CREATE TABLE app.fx_revaluations (
  company_id   uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id           uuid NOT NULL,
  as_of        date NOT NULL,
  actor_id     uuid NOT NULL,
  operation_id uuid NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, as_of)
);

CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.fx_rate_policies FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.fx_rate_policies FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'currency', 'created_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.fx_rate_policies FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.fx_rates FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.fx_rates FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'currency', 'rate_type',
  'rate', 'effective_at', 'entered_by', 'second_required', 'created_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.fx_rates FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
CREATE TRIGGER t40_no_update BEFORE UPDATE ON app.fx_revaluations FOR EACH ROW EXECUTE FUNCTION app_private.forbid_update();
CREATE TRIGGER t40_no_delete BEFORE DELETE ON app.fx_revaluations FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['fx_rate_policies', 'fx_rates', 'fx_revaluations'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON app.%I FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()))', t);
  END LOOP;
END $$;

-- البند المفتوح بعملته: المبلغ بعملة المعاملة وسعره، ونقدي أم لا (الدفعة المقدمة غير نقدية: A-1)
ALTER TABLE app.open_items NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.allocations NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.open_items
  ADD COLUMN original_tx numeric(18,6),
  ADD COLUMN open_tx numeric(18,6),
  ADD COLUMN rate numeric(20,10),
  ADD COLUMN monetary boolean NOT NULL DEFAULT true;
ALTER TABLE app.open_items DISABLE TRIGGER t10_touch;
UPDATE app.open_items SET original_tx = original, open_tx = open, rate = 1, monetary = coalesce(source_type, '') <> 'payment';
ALTER TABLE app.open_items ENABLE TRIGGER t10_touch;
ALTER TABLE app.open_items
  ALTER COLUMN original_tx SET NOT NULL, ALTER COLUMN open_tx SET NOT NULL, ALTER COLUMN rate SET NOT NULL,
  ADD CONSTRAINT open_items_tx_check CHECK (original_tx > 0 AND open_tx >= 0 AND open_tx <= original_tx AND rate > 0 AND (open_tx > 0 OR open = 0));
DROP TRIGGER t20_identity ON app.open_items;
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.open_items FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'party_id', 'account_id',
  'currency', 'side', 'original', 'due_date', 'installment_no', 'entry_id', 'line_no', 'source_type', 'source_id', 'created_at', 'original_tx', 'rate', 'monetary');
CREATE INDEX open_items_fx_idx ON app.open_items (company_id, currency) WHERE open_tx > 0 AND monetary;

-- التخصيص بعملة البندين، وفرق العملة المحقق بالأساس
ALTER TABLE app.allocations ADD COLUMN amount_tx numeric(18,6), ADD COLUMN fx_diff numeric(18,3) NOT NULL DEFAULT 0;
ALTER TABLE app.allocations DISABLE TRIGGER t40_no_update;
UPDATE app.allocations SET amount_tx = amount;
ALTER TABLE app.allocations ENABLE TRIGGER t40_no_update;
ALTER TABLE app.allocations ALTER COLUMN amount_tx SET NOT NULL, ADD CONSTRAINT allocations_amount_tx_check CHECK (amount_tx > 0);
ALTER TABLE app.allocations FORCE ROW LEVEL SECURITY;
ALTER TABLE app.open_items FORCE ROW LEVEL SECURITY;

-- الخزينة بعملة أجنبية مسموحة الآن؛ والحساب إن كانت له عملة فهي عملة الخزينة
CREATE OR REPLACE FUNCTION app_private.check_treasury() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE a record;
BEGIN
  SELECT x.is_posting, x.status, x.control_kind, x.currency INTO a FROM app.accounts x WHERE x.company_id = NEW.company_id AND x.id = NEW.account_id;
  IF FOUND AND (NOT a.is_posting OR a.status <> 'active' OR a.control_kind IS DISTINCT FROM 'treasury') THEN
    RAISE EXCEPTION 'treasury account must be an active treasury control account' USING ERRCODE = 'check_violation';
  END IF;
  IF FOUND AND a.currency IS NOT NULL AND a.currency <> NEW.currency THEN
    RAISE EXCEPTION 'treasury currency must match its account currency' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.companies c WHERE c.id = NEW.company_id) THEN
    RAISE EXCEPTION 'treasury company missing' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.register_id IS NOT NULL AND EXISTS (SELECT 1 FROM app.pos_registers r
     WHERE r.company_id = NEW.company_id AND r.id = NEW.register_id AND r.branch_id <> NEW.branch_id) THEN
    RAISE EXCEPTION 'drawer register is in another branch' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- مبلغ بعملة المعاملة: رقم أو نص، ≥ 0، حتى 6 منازل
CREATE FUNCTION app_private.parse_amount_tx(p jsonb, p_field text) RETURNS numeric(18,6)
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE s text;
BEGIN
  IF p IS NULL OR jsonb_typeof(p) NOT IN ('number', 'string') THEN
    PERFORM app_private.invalid(p_field);
  END IF;
  s := p #>> '{}';
  IF s !~ '^[0-9]{1,12}(\.[0-9]{1,6})?$' THEN
    PERFORM app_private.invalid(p_field);
  END IF;
  RETURN s::numeric(18,6);
END $$;

-- السعر الفعال: آخر معتمد لنوع السياسة عند p_at، وإلا FX_RATE_MISSING؛ أقدم من عمر السياسة ⇒ FX_RATE_STALE؛ العملة الأساسية ⇒ 1.
CREATE FUNCTION app_private.fx_rate(p_company uuid, p_currency text, p_at timestamptz) RETURNS app.fx_rates
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  pol app.fx_rate_policies;
  r app.fx_rates;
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
  SELECT * INTO r FROM app.fx_rates x
  WHERE x.company_id = p_company AND x.currency = p_currency AND x.rate_type = pol.rate_type AND x.status = 'approved' AND x.effective_at <= p_at
  ORDER BY x.effective_at DESC, x.approved_at DESC
  LIMIT 1;
  IF r.id IS NULL THEN
    RAISE EXCEPTION 'no approved % rate for %', pol.rate_type, p_currency USING ERRCODE = 'QDSTA', DETAIL = 'FX_RATE_MISSING';
  END IF;
  IF p_at - r.effective_at > make_interval(hours => pol.max_age_hours) THEN
    RAISE EXCEPTION 'stale % rate for %', pol.rate_type, p_currency USING ERRCODE = 'QDSTA', DETAIL = 'FX_RATE_STALE';
  END IF;
  RETURN r;
END $$;

-- أحداث فرق العملة وقواعد القالب العام v1 (لا تعديل للموجود: B5) ---------------
ALTER TABLE app.accounting_event_types NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.accounting_event_sources NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_sets NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_lines NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_conditions NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.accounting_event_types (key, name) VALUES
  ('fx_realized_receivable', 'فرق عملة محقق على ذمة مدينة'), ('fx_realized_payable', 'فرق عملة محقق على ذمة دائنة'),
  ('fx_unrealized_receivable', 'فرق عملة غير محقق على ذمة مدينة'), ('fx_unrealized_payable', 'فرق عملة غير محقق على ذمة دائنة'),
  ('fx_unrealized_treasury', 'فرق عملة غير محقق على خزينة');
INSERT INTO app.accounting_event_sources (event_key, key, kind, "values")
SELECT e, k, kind, v::text[] FROM unnest(ARRAY['fx_realized_receivable', 'fx_realized_payable', 'fx_unrealized_receivable', 'fx_unrealized_payable', 'fx_unrealized_treasury']) AS e,
  (VALUES ('amount', 'amount', '{}'), ('direction', 'attribute', '{gain,loss}')) AS s (k, kind, v);
INSERT INTO app.template_rule_sets (template_key, version, event_key)
SELECT 'general', 1, e FROM unnest(ARRAY['fx_realized_receivable', 'fx_realized_payable', 'fx_unrealized_receivable', 'fx_unrealized_payable', 'fx_unrealized_treasury']) AS e;
-- gain: م الطرف/الخزينة · د الفرق؛ loss: م الفرق · د الطرف/الخزينة. «gain» للدائنة = نقص ما علينا (فالسطر مدين).
INSERT INTO app.template_rule_lines (template_key, version, event_key, line_no, group_no, side, amount_source, role, locked)
SELECT 'general', 1, x.event, x.line, x.grp, x.side, 'amount', x.role, r.control_kind IS NOT NULL
FROM (VALUES
  ('fx_realized_receivable', 1, 1, 'debit', 'receivables'), ('fx_realized_receivable', 2, 1, 'credit', 'fx_realized'),
  ('fx_realized_receivable', 3, 2, 'debit', 'fx_realized'), ('fx_realized_receivable', 4, 2, 'credit', 'receivables'),
  ('fx_realized_payable', 1, 1, 'debit', 'payables'), ('fx_realized_payable', 2, 1, 'credit', 'fx_realized'),
  ('fx_realized_payable', 3, 2, 'debit', 'fx_realized'), ('fx_realized_payable', 4, 2, 'credit', 'payables'),
  ('fx_unrealized_receivable', 1, 1, 'debit', 'receivables'), ('fx_unrealized_receivable', 2, 1, 'credit', 'fx_unrealized'),
  ('fx_unrealized_receivable', 3, 2, 'debit', 'fx_unrealized'), ('fx_unrealized_receivable', 4, 2, 'credit', 'receivables'),
  ('fx_unrealized_payable', 1, 1, 'debit', 'payables'), ('fx_unrealized_payable', 2, 1, 'credit', 'fx_unrealized'),
  ('fx_unrealized_payable', 3, 2, 'debit', 'fx_unrealized'), ('fx_unrealized_payable', 4, 2, 'credit', 'payables'),
  ('fx_unrealized_treasury', 1, 1, 'debit', 'treasury'), ('fx_unrealized_treasury', 2, 1, 'credit', 'fx_unrealized'),
  ('fx_unrealized_treasury', 3, 2, 'debit', 'fx_unrealized'), ('fx_unrealized_treasury', 4, 2, 'credit', 'treasury')
) AS x (event, line, grp, side, role)
JOIN app.posting_roles r ON r.key = x.role;
INSERT INTO app.template_rule_conditions (template_key, version, event_key, group_no, attribute, operator, "values")
SELECT 'general', 1, e, g, 'direction', 'eq', CASE g WHEN 1 THEN '{gain}'::text[] ELSE '{loss}'::text[] END
FROM unnest(ARRAY['fx_realized_receivable', 'fx_realized_payable', 'fx_unrealized_receivable', 'fx_unrealized_payable', 'fx_unrealized_treasury']) AS e, generate_series(1, 2) AS g;
ALTER TABLE app.accounting_event_types FORCE ROW LEVEL SECURITY;
ALTER TABLE app.accounting_event_sources FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_sets FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_lines FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_conditions FORCE ROW LEVEL SECURITY;

-- برهان البذور
DO $$
DECLARE
  t record;
  bad text;
BEGIN
  FOR t IN SELECT s.template_key, s.version, s.event_key FROM app.template_rule_sets s WHERE s.event_key LIKE 'fx\_%' LOOP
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

-- الكاتب الوحيد للأستاذ: امتداد العملة (R5-05 §4) ---------------------------------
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
  v_inst jsonb := v_ctx -> 'installments';
  v_due date;
  v_override boolean := false;
  v_has_party boolean;
  v_has_tr boolean;
  v_cur_tx text;
  v_rate numeric(20,10) := 1;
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
     OR (v_ctx ? 'monetary' AND jsonb_typeof(v_ctx -> 'monetary') <> 'boolean') THEN
    PERFORM app_private.invalid('context');
  END IF;
  v_reval := coalesce((v_ctx ->> 'revaluation')::boolean, false);
  v_open_items := coalesce((v_ctx ->> 'open_items')::boolean, true);
  v_monetary := coalesce((v_ctx ->> 'monetary')::boolean, true);
  IF v_cur_tx <> v_cur THEN
    IF v_inst IS NOT NULL THEN
      PERFORM app_private.invalid('installments');
    END IF;
    v_rate := (app_private.fx_rate(c, v_cur_tx, now())).rate;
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
    v_acc := app_private.resolve_account(c, r.role, p_date, p_branch, v_act, v_cat, v_wk);
    IF v_acc IS NULL THEN
      RAISE EXCEPTION 'no account for role %', r.role USING ERRCODE = 'QDSTA', DETAIL = 'NO_ACCOUNT_FOR_ROLE';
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

CREATE OR REPLACE FUNCTION app_private.lock_subledgers(c uuid, p_cur text, p_lines jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT DISTINCT (x ->> 'party_id')::uuid AS party_id, (x ->> 'account_id')::uuid AS account_id
    FROM jsonb_array_elements(p_lines) x WHERE x ->> 'party_id' IS NOT NULL ORDER BY 1, 2
  LOOP
    INSERT INTO app.party_balances (company_id, party_id, account_id, currency) VALUES (c, r.party_id, r.account_id, p_cur)
    ON CONFLICT (company_id, party_id, account_id, currency) DO NOTHING;
    PERFORM 1 FROM app.party_balances b
    WHERE b.company_id = c AND b.party_id = r.party_id AND b.account_id = r.account_id AND b.currency = p_cur FOR UPDATE;
  END LOOP;
  FOR r IN
    SELECT tb.treasury_id, tb.balance, s.delta
    FROM (SELECT (x ->> 'treasury_id')::uuid AS treasury_id, sum((x ->> 'amount_tx')::numeric) AS delta
          FROM jsonb_array_elements(p_lines) x
          JOIN app.treasuries t ON t.company_id = c AND t.id = (x ->> 'treasury_id')::uuid AND t.account_id = (x ->> 'account_id')::uuid
            AND t.currency = x ->> 'currency'
          GROUP BY 1) s
    JOIN app.treasury_balances tb ON tb.company_id = c AND tb.treasury_id = s.treasury_id
    ORDER BY tb.treasury_id
    FOR UPDATE OF tb
  LOOP
    IF r.balance + r.delta < 0 THEN
      RAISE EXCEPTION 'insufficient cash in treasury' USING ERRCODE = 'QDSTA', DETAIL = 'INSUFFICIENT_CASH';
    END IF;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION app_private.apply_subledgers(c uuid, p_entry uuid, p_cur text, p_party boolean DEFAULT true, p_tr boolean DEFAULT true) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF p_party THEN
  UPDATE app.party_balances b SET balance = b.balance + s.delta
  FROM (SELECT l.party_id, l.account_id, sum(l.amount) AS delta FROM app.journal_lines l
        WHERE l.company_id = c AND l.entry_id = p_entry AND l.party_id IS NOT NULL GROUP BY 1, 2) s
  WHERE b.company_id = c AND b.party_id = s.party_id AND b.account_id = s.account_id AND b.currency = p_cur;
  END IF;
  IF NOT p_tr THEN
    RETURN;
  END IF;
  UPDATE app.treasury_balances b SET balance = b.balance + s.delta
  FROM (SELECT l.treasury_id, sum(l.amount_tx) AS delta FROM app.journal_lines l
        JOIN app.treasuries t ON t.company_id = l.company_id AND t.id = l.treasury_id AND t.account_id = l.account_id AND t.currency = l.currency
        WHERE l.company_id = c AND l.entry_id = p_entry GROUP BY 1) s
  WHERE b.company_id = c AND b.treasury_id = s.treasury_id;
END $$;

CREATE OR REPLACE FUNCTION app_private.ledger_reverse(
  p_op uuid, p_entry uuid, p_date date, p_reason text, p_source_type text DEFAULT NULL, p_source_id uuid DEFAULT NULL)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  orig app.journal_entries;
  v_branches uuid[];
  v_period uuid;
  v_no bigint;
  v_seq smallint;
  v_cur text;
  v_lines jsonb;
  v_id uuid := app_private.new_id();
  it record;
  v_new uuid;
BEGIN
  SELECT * INTO orig FROM app.journal_entries e WHERE e.company_id = c AND e.id = p_entry;
  IF orig.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF orig.kind = 'reversal' THEN
    RAISE EXCEPTION 'cannot reverse a reversal' USING ERRCODE = 'QDSTA', DETAIL = 'REVERSAL_OF_REVERSAL';
  END IF;
  IF EXISTS (SELECT 1 FROM app.journal_entries e WHERE e.company_id = c AND e.reverses_id = p_entry) THEN
    RAISE EXCEPTION 'already reversed' USING ERRCODE = 'QDSTA', DETAIL = 'ALREADY_REVERSED';
  END IF;
  SELECT ARRAY(
    SELECT DISTINCT b FROM (
      SELECT orig.branch_id AS b
      UNION ALL
      SELECT l.branch_id FROM app.journal_lines l WHERE l.company_id = c AND l.entry_id = p_entry
    ) s
  ) INTO v_branches;

  PERFORM app_private.lock_period_shared(c);
  v_period := app_private.check_posting_date(c, p_date, 'reversal', v_branches);
  SELECT x.base_currency INTO v_cur FROM app.companies x WHERE x.id = c;

  -- البنود الأصلية أولاً بترتيب المعرّف، ثم أرصدة الأطراف والخزائن للسطور المعكوسة
  PERFORM 1 FROM app.open_items i WHERE i.company_id = c AND i.entry_id = p_entry ORDER BY i.id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM app.open_items i WHERE i.company_id = c AND i.entry_id = p_entry AND i.open <> i.original) THEN
    RAISE EXCEPTION 'open item already allocated' USING ERRCODE = 'QDSTA', DETAIL = 'OPEN_ITEM_ALLOCATED';
  END IF;
  IF orig.book = 'main' THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('account_id', l.account_id, 'amount', -l.amount, 'amount_tx', -l.amount_tx, 'currency', l.currency,
      'treasury_id', l.treasury_id, 'party_id', l.party_id)), '[]'::jsonb)
    INTO v_lines FROM app.journal_lines l WHERE l.company_id = c AND l.entry_id = p_entry;
    PERFORM app_private.lock_subledgers(c, v_cur, v_lines);
  END IF;

  v_no := app_private.next_document_no(orig.branch_id, CASE WHEN orig.book = 'tax' THEN 'journal_tax' ELSE 'journal' END, extract(year FROM p_date)::int);
  SELECT coalesce(max(e.entry_seq), 0)::smallint + 1 INTO v_seq
  FROM app.journal_entries e WHERE e.company_id = c AND e.operation_id = p_op;

  INSERT INTO app.journal_entries (
    company_id, id, book, kind, branch_id, year, no, entry_date, period_id, actor_id, operation_id, entry_seq,
    event_key, source_type, source_id, rule_source, rule_set_id, template_key, template_version, reverses_id, description, reason)
  VALUES (
    c, v_id, orig.book, 'reversal', orig.branch_id, extract(year FROM p_date)::smallint, v_no, p_date, v_period, app.user_id(), p_op, v_seq,
    orig.event_key, coalesce(p_source_type, orig.source_type), coalesce(p_source_id, orig.source_id),
    orig.rule_source, orig.rule_set_id, orig.template_key, orig.template_version, orig.id, orig.description, p_reason);

  INSERT INTO app.journal_lines (
    company_id, entry_id, line_no, book, entry_date, account_id, amount, currency, amount_tx, rate,
    branch_id, activity_id, cost_center_id, dimension_set_id, warehouse_id, treasury_id, party_id, rule_set_version, rule_line, memo)
  SELECT
    c, v_id, l.line_no, orig.book, p_date, l.account_id, -l.amount, l.currency, -l.amount_tx, l.rate,
    l.branch_id, l.activity_id, l.cost_center_id, l.dimension_set_id, l.warehouse_id, l.treasury_id, l.party_id, l.rule_set_version, l.rule_line, l.memo
  FROM app.journal_lines l
  WHERE l.company_id = c AND l.entry_id = p_entry
  ORDER BY l.line_no;

  IF orig.book = 'main' THEN
    PERFORM app_private.apply_subledgers(c, v_id, v_cur);
    FOR it IN SELECT * FROM app.open_items i WHERE i.company_id = c AND i.entry_id = p_entry ORDER BY i.id LOOP
      v_new := app_private.new_id();
      INSERT INTO app.open_items (company_id, id, party_id, account_id, currency, side, original, open, due_date, installment_no,
        entry_id, line_no, source_type, source_id, original_tx, open_tx, rate, monetary)
      VALUES (c, v_new, it.party_id, it.account_id, it.currency, CASE it.side WHEN 'debit' THEN 'credit' ELSE 'debit' END,
        it.original, 0, it.due_date, it.installment_no, v_id, it.line_no, coalesce(p_source_type, it.source_type), coalesce(p_source_id, it.source_id),
        it.original_tx, 0, it.rate, it.monetary);
      UPDATE app.open_items i SET open = 0, open_tx = 0 WHERE i.company_id = c AND i.id = it.id;
      INSERT INTO app.allocations (company_id, id, debit_item_id, credit_item_id, amount, amount_tx, kind, entry_id, actor_id, operation_id)
      VALUES (c, app_private.new_id(), CASE it.side WHEN 'debit' THEN it.id ELSE v_new END, CASE it.side WHEN 'debit' THEN v_new ELSE it.id END,
        it.original, it.original_tx, 'reversal', v_id, app.user_id(), p_op);
    END LOOP;
  END IF;

  RETURN v_id;
END $$;

