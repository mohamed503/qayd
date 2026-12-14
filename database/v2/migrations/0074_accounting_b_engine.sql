-- R6-3 الجزء ب: محرك القبض والصرف (R6-03-PLAN «إضافات المالك الثمانية» E1–E4 وE8 وB-4).
-- 1) ledger_post يقبل حساباً صريحاً لدور بلا رقابة (accounts): سند على حساب عام، ونوع المصروف من الدليل.
-- 2) أحداث منصة جديدة لقالبي general v1 وv2 بالبرهان: فروق التسوية في السند، السند على حساب عام، صرف العملة، سداد السلفة.
-- 3) السند بسعر تاريخه (أقرب سعر معتمد ≤ نهاية يوم المستند)، وسطر تسوية اختياري (عمولة/خصم/تقريب)، وتاريخ القيمة على كل دفعة.
-- 4) فك التخصيص (unreconcile) صفوفاً جديدة لا تعديلاً، وعكس السند المرحّل بسبب ورمز تحقق.
-- 5) سند على حساب عام (payments.account_voucher) يشارك سلسلة أرقام القبض والصرف.
-- لا كود حساب ولا اسم دور في المنطق خارج القواعد المبذورة.
SET LOCAL ROLE qayd_owner;

-- الأدوار: دور مقابل عام يقبل أي نوع (حسابه يُختار في السند دائماً؛ الافتراضي في القالب إيرادات أخرى) -----------------
ALTER TABLE app.posting_roles DROP CONSTRAINT posting_roles_account_types_check;
ALTER TABLE app.posting_roles ADD CONSTRAINT posting_roles_account_types_check CHECK (cardinality(account_types) >= 1 AND cardinality(account_types) <= 5
  AND account_types <@ ARRAY['asset', 'liability', 'equity', 'income', 'expense']);
ALTER TABLE app.posting_roles NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.posting_roles (key, name, account_types, control_kind) VALUES
  ('counter_account', 'الحساب المقابل في سند عام', '{asset,liability,equity,income,expense}', NULL);
ALTER TABLE app.posting_roles FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_role_accounts NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.template_role_accounts (template_key, version, role, code)
SELECT r.template_key, r.version, 'counter_account', r.code FROM app.template_role_accounts r
WHERE r.template_key = 'general' AND r.role = 'other_income' ORDER BY r.version;
ALTER TABLE app.template_role_accounts FORCE ROW LEVEL SECURITY;

-- الأحداث وقواعدها في القالبين ------------------------------------------------------------------
ALTER TABLE app.accounting_event_types NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.accounting_event_sources NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_sets NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_lines NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_conditions NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.accounting_event_types (key, name, capability) VALUES
  ('payment_adjustment_in', 'فرق تسوية في سند قبض', 'finance_b'), ('payment_adjustment_out', 'فرق تسوية في سند صرف', 'finance_b'),
  ('account_receipt', 'سند قبض على حساب عام', 'finance_b'), ('account_disbursement', 'سند صرف على حساب عام', 'finance_b'),
  ('treasury_exchange_out', 'صرف عملة: خروج', 'finance_b'), ('treasury_exchange_in', 'صرف عملة: دخول', 'finance_b'),
  ('treasury_exchange_diff', 'صرف عملة: فرق السعر', 'finance_b'), ('advance_repaid', 'سداد سلفة موظف نقداً', 'finance_b');
INSERT INTO app.accounting_event_sources (event_key, key, kind, "values")
SELECT e.key, 'amount', 'amount', '{}'::text[] FROM app.accounting_event_types e WHERE e.capability = 'finance_b'
UNION ALL SELECT 'payment_adjustment_in', 'kind', 'attribute', '{fee,discount,rounding}'::text[]
UNION ALL SELECT 'payment_adjustment_out', 'kind', 'attribute', '{discount,rounding}'::text[]
UNION ALL SELECT 'treasury_exchange_diff', 'direction', 'attribute', '{gain,loss}'::text[];
INSERT INTO app.template_rule_sets (template_key, version, event_key)
SELECT 'general', v, e.key FROM app.accounting_event_types e, generate_series(1, 2) AS v WHERE e.capability = 'finance_b' ORDER BY v, e.key;
INSERT INTO app.template_rule_lines (template_key, version, event_key, line_no, group_no, side, amount_source, role, locked)
SELECT 'general', v, x.event, x.line, x.grp, x.side, 'amount', x.role, r.control_kind IS NOT NULL
FROM (VALUES
  ('payment_adjustment_in', 1, 1, 'debit', 'channel_fees'), ('payment_adjustment_in', 2, 1, 'credit', 'receivables'),
  ('payment_adjustment_in', 3, 2, 'debit', 'sales_discount'), ('payment_adjustment_in', 4, 2, 'credit', 'receivables'),
  ('payment_adjustment_in', 5, 3, 'debit', 'rounding'), ('payment_adjustment_in', 6, 3, 'credit', 'receivables'),
  ('payment_adjustment_out', 1, 1, 'debit', 'payables'), ('payment_adjustment_out', 2, 1, 'credit', 'other_income'),
  ('payment_adjustment_out', 3, 2, 'debit', 'payables'), ('payment_adjustment_out', 4, 2, 'credit', 'rounding'),
  ('account_receipt', 1, 1, 'debit', 'treasury'), ('account_receipt', 2, 1, 'credit', 'counter_account'),
  ('account_disbursement', 1, 1, 'debit', 'counter_account'), ('account_disbursement', 2, 1, 'credit', 'treasury'),
  ('treasury_exchange_out', 1, 1, 'debit', 'treasury_transit'), ('treasury_exchange_out', 2, 1, 'credit', 'treasury'),
  ('treasury_exchange_in', 1, 1, 'debit', 'treasury'), ('treasury_exchange_in', 2, 1, 'credit', 'treasury_transit'),
  ('treasury_exchange_diff', 1, 1, 'debit', 'treasury_transit'), ('treasury_exchange_diff', 2, 1, 'credit', 'fx_realized'),
  ('treasury_exchange_diff', 3, 2, 'debit', 'fx_realized'), ('treasury_exchange_diff', 4, 2, 'credit', 'treasury_transit'),
  ('advance_repaid', 1, 1, 'debit', 'treasury'), ('advance_repaid', 2, 1, 'credit', 'employee_advances')
) AS x (event, line, grp, side, role)
JOIN app.posting_roles r ON r.key = x.role
CROSS JOIN generate_series(1, 2) AS v;
INSERT INTO app.template_rule_conditions (template_key, version, event_key, group_no, attribute, operator, "values")
SELECT 'general', v, x.event, x.grp, x.attr, 'eq', ARRAY[x.val]
FROM (VALUES
  ('payment_adjustment_in', 1, 'kind', 'fee'), ('payment_adjustment_in', 2, 'kind', 'discount'), ('payment_adjustment_in', 3, 'kind', 'rounding'),
  ('payment_adjustment_out', 1, 'kind', 'discount'), ('payment_adjustment_out', 2, 'kind', 'rounding'),
  ('treasury_exchange_diff', 1, 'direction', 'gain'), ('treasury_exchange_diff', 2, 'direction', 'loss')
) AS x (event, grp, attr, val)
CROSS JOIN generate_series(1, 2) AS v;
ALTER TABLE app.accounting_event_types FORCE ROW LEVEL SECURITY;
ALTER TABLE app.accounting_event_sources FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_sets FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_lines FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_conditions FORCE ROW LEVEL SECURITY;

-- برهان البذور: كل قاعدة جديدة سليمة ومتوازنة في القالبين، والقالبان متساويان، وكل دور له حساب
DO $$
DECLARE
  t record;
  bad text;
  n integer;
BEGIN
  SELECT count(*) INTO n FROM app.template_rule_sets s JOIN app.accounting_event_types e ON e.key = s.event_key WHERE e.capability = 'finance_b';
  IF n <> 16 THEN RAISE EXCEPTION 'finance_b rule sets: %', n; END IF;
  FOR t IN SELECT s.template_key, s.version, s.event_key FROM app.template_rule_sets s JOIN app.accounting_event_types e ON e.key = s.event_key
           WHERE e.capability = 'finance_b' LOOP
    bad := app_private.rule_problem(t.event_key, app_private.template_lines(t.template_key, t.version, t.event_key),
      (SELECT coalesce(jsonb_agg(jsonb_build_object('group', k.group_no, 'attribute', k.attribute, 'operator', k.operator, 'values', to_jsonb(k."values"))), '[]'::jsonb)
       FROM app.template_rule_conditions k WHERE k.template_key = t.template_key AND k.version = t.version AND k.event_key = t.event_key));
    IF bad IS NOT NULL OR app_private.rule_unbalanced(t.event_key, app_private.template_lines(t.template_key, t.version, t.event_key)) THEN
      RAISE EXCEPTION 'template rule % % % is invalid (%)', t.template_key, t.version, t.event_key, coalesce(bad, 'unbalanced');
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM app.template_rule_lines WHERE template_key = 'general' AND version = 2)
     <> (SELECT count(*) FROM app.template_rule_lines WHERE template_key = 'general' AND version = 1)
  OR (SELECT count(*) FROM app.template_role_accounts WHERE template_key = 'general' AND version = 2)
     <> (SELECT count(*) FROM app.template_role_accounts WHERE template_key = 'general' AND version = 1) THEN
    RAISE EXCEPTION 'templates v1 and v2 differ';
  END IF;
  IF EXISTS (SELECT 1 FROM app.template_rule_lines l WHERE NOT EXISTS (SELECT 1 FROM app.template_role_accounts r
             WHERE r.template_key = l.template_key AND r.version = l.version AND r.role = l.role)) THEN
    RAISE EXCEPTION 'template role without account';
  END IF;
END $$;

-- الشركات القائمة: حساب افتراضي للدور الجديد من قالبها (الشركة الجديدة تأخذه من apply_accounting_template)
ALTER TABLE app.account_determination NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.account_determination (company_id, id, role, account_id, valid_from, created_by)
SELECT p.company_id, app_private.new_id(), 'counter_account', a.id, DATE '2000-01-01', NULL
FROM app.accounting_profiles p
JOIN app.template_role_accounts r ON r.template_key = p.template_key AND r.version = p.template_version AND r.role = 'counter_account'
JOIN app.accounts a ON a.company_id = p.company_id AND upper(a.code) = upper(r.code)
ORDER BY p.company_id;
ALTER TABLE app.account_determination FORCE ROW LEVEL SECURITY;

-- أنواع المستندات الجديدة: تحويل خزائن، مسير، سلفة، صرف عملة
ALTER TABLE app.document_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.document_types (doc_type, prefix, name) VALUES
  ('treasury_transfer', 'TT', 'تحويل خزائن'), ('payroll', 'PY', 'مسير رواتب'), ('advance', 'AV', 'سلفة موظف'), ('exchange', 'FX', 'صرف عملة');
ALTER TABLE app.document_types FORCE ROW LEVEL SECURITY;

-- عمليات الموافقة: صرف السندات وصرف العملة
ALTER TABLE app.approval_policies DROP CONSTRAINT approval_policies_operation_check;
ALTER TABLE app.approval_policies ADD CONSTRAINT approval_policies_operation_check CHECK (operation IN ('journal.post', 'journal.reverse',
  'receivables.write_off', 'periods.reopen', 'payroll.approve', 'expenses.create', 'payments.disburse', 'treasury.exchange'));
ALTER TABLE app.approval_requests DROP CONSTRAINT approval_requests_operation_check;
ALTER TABLE app.approval_requests ADD CONSTRAINT approval_requests_operation_check CHECK (operation IN ('journal.post', 'journal.reverse',
  'receivables.write_off', 'periods.reopen', 'payroll.approve', 'expenses.create', 'payments.disburse', 'treasury.exchange'));

-- الجداول --------------------------------------------------------------------------------------------
-- السند: سطر تسوية اختياري (بعملة السند)، وتاريخ القيمة والمرجع لكل دفعة (تجهيز مطابقة المصرف في الجزء ج)
ALTER TABLE app.payments ADD COLUMN adjustment_kind text CHECK (adjustment_kind IN ('fee', 'discount', 'rounding')),
  ADD COLUMN adjustment_amount numeric(18,3) CHECK (adjustment_amount > 0),
  ADD COLUMN adjustment_entry_id uuid,
  ADD CONSTRAINT payments_adjustment_check CHECK ((adjustment_kind IS NULL) = (adjustment_amount IS NULL) AND (adjustment_kind IS NULL) = (adjustment_entry_id IS NULL)),
  ADD CONSTRAINT payments_adjustment_entry_fkey FOREIGN KEY (company_id, adjustment_entry_id) REFERENCES app.journal_entries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX payments_adjustment_entry_idx ON app.payments (company_id, adjustment_entry_id) WHERE adjustment_entry_id IS NOT NULL;
ALTER TABLE app.payment_splits ADD COLUMN value_date date;

-- عكس السند: صف واحد لكل سند (السند نفسه لا يُعدَّل)
CREATE TABLE app.payment_reversals (
  company_id   uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  payment_id   uuid NOT NULL,
  reversal_date date NOT NULL,
  reason       text NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 300),
  actor_id     uuid NOT NULL,
  operation_id uuid NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, payment_id),
  FOREIGN KEY (company_id, payment_id) REFERENCES app.payments (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE TRIGGER t40_no_update BEFORE UPDATE ON app.payment_reversals FOR EACH ROW EXECUTE FUNCTION app_private.forbid_update();
CREATE TRIGGER t40_no_delete BEFORE DELETE ON app.payment_reversals FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

-- فك التخصيص صف جديد يشير إلى الأصل (الأصل لا يُعدَّل ولا يُحذف)
ALTER TABLE app.allocations DROP CONSTRAINT allocations_kind_check;
ALTER TABLE app.allocations ADD CONSTRAINT allocations_kind_check CHECK (kind IN ('payment', 'reversal', 'write_off', 'unreconcile')),
  ADD COLUMN undoes_id uuid,
  ADD CONSTRAINT allocations_undoes_check CHECK ((kind = 'unreconcile') = (undoes_id IS NOT NULL)),
  ADD CONSTRAINT allocations_undoes_fkey FOREIGN KEY (company_id, undoes_id) REFERENCES app.allocations (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE UNIQUE INDEX allocations_undoes_key ON app.allocations (company_id, undoes_id) WHERE undoes_id IS NOT NULL;

-- السند على حساب عام (رأس المال، جاري المالك، القروض...)
CREATE TABLE app.account_vouchers (
  company_id     uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id             uuid NOT NULL,
  direction      text NOT NULL CHECK (direction IN ('receive', 'disburse')),
  branch_id      uuid NOT NULL,
  voucher_date   date NOT NULL,
  treasury_id    uuid NOT NULL,
  account_id     uuid NOT NULL,
  amount         numeric(18,3) NOT NULL CHECK (amount > 0),
  currency       text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  channel        text NOT NULL CHECK (channel IN ('cash', 'card', 'transfer', 'wallet')),
  reference      text CHECK (reference IS NULL OR char_length(reference) BETWEEN 1 AND 80),
  value_date     date,
  cost_center_id uuid,
  dimensions     jsonb,
  description    text NOT NULL CHECK (char_length(description) BETWEEN 1 AND 300),
  year           smallint NOT NULL CHECK (year BETWEEN 2000 AND 2199),
  no             bigint NOT NULL CHECK (no > 0),
  entry_id       uuid NOT NULL,
  status         text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'reversed')),
  reversed_by    uuid,
  reversed_at    timestamptz,
  reversal_reason text CHECK (reversal_reason IS NULL OR char_length(reversal_reason) BETWEEN 3 AND 300),
  reversal_entry_id uuid,
  created_by     uuid NOT NULL,
  operation_id   uuid NOT NULL,
  version        integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, branch_id, direction, year, no),
  CHECK ((status = 'reversed') = (reversed_by IS NOT NULL AND reversal_entry_id IS NOT NULL AND reversal_reason IS NOT NULL)),
  FOREIGN KEY (company_id, branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, treasury_id) REFERENCES app.treasuries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, account_id) REFERENCES app.accounts (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, cost_center_id) REFERENCES app.cost_centers (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, entry_id) REFERENCES app.journal_entries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, reversal_entry_id) REFERENCES app.journal_entries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX account_vouchers_date_idx ON app.account_vouchers (company_id, voucher_date, id);
CREATE INDEX account_vouchers_treasury_idx ON app.account_vouchers (company_id, treasury_id);
CREATE INDEX account_vouchers_account_idx ON app.account_vouchers (company_id, account_id);
CREATE INDEX account_vouchers_cc_idx ON app.account_vouchers (company_id, cost_center_id) WHERE cost_center_id IS NOT NULL;
CREATE INDEX account_vouchers_entry_idx ON app.account_vouchers (company_id, entry_id);
CREATE INDEX account_vouchers_rev_idx ON app.account_vouchers (company_id, reversal_entry_id) WHERE reversal_entry_id IS NOT NULL;
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.account_vouchers FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.account_vouchers FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'direction',
  'branch_id', 'voucher_date', 'treasury_id', 'account_id', 'amount', 'currency', 'channel', 'reference', 'value_date', 'cost_center_id', 'dimensions',
  'description', 'year', 'no', 'entry_id', 'created_by', 'operation_id', 'created_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.account_vouchers FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['payment_reversals', 'account_vouchers'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON app.%I FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()))', t);
  END LOOP;
END $$;

-- الدوال المساعدة ----------------------------------------------------------------------------------
-- حساب صريح لدور بلا رقابة: من الشركة، حركة، فعّال، بلا نوع رقابي، ونوعه من أنواع الدور. كل رفض يسمّي سببه (حقل account).
CREATE FUNCTION app_private.override_account(p_id text, p_role text) RETURNS uuid
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  a app.accounts;
  v_id uuid;
BEGIN
  BEGIN
    v_id := p_id::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid_why('account', 'ACCOUNT_MISSING', NULL);
  END;
  SELECT * INTO a FROM app.accounts x WHERE x.company_id = app.company_id() AND x.id = v_id;
  IF a.id IS NULL THEN
    PERFORM app_private.invalid_why('account', 'ACCOUNT_MISSING', NULL);
  ELSIF NOT a.is_posting THEN
    PERFORM app_private.invalid_why('account', 'GROUP_ACCOUNT', NULL);
  ELSIF a.status <> 'active' THEN
    PERFORM app_private.invalid_why('account', 'ACCOUNT_INACTIVE', NULL);
  ELSIF a.control_kind IS NOT NULL THEN
    PERFORM app_private.invalid_why('account', 'CONTROL_ACCOUNT', NULL);
  ELSIF NOT EXISTS (SELECT 1 FROM app.posting_roles r WHERE r.key = p_role AND a.type = ANY (r.account_types)) THEN
    PERFORM app_private.invalid_why('account', 'ACCOUNT_TYPE', NULL);
  END IF;
  RETURN a.id;
END $$;

-- سعر تاريخ المستند (E1): نهاية يوم المستند بتوقيت الشركة، ولا بعد الآن
CREATE FUNCTION app_private.doc_rate_at(p_date date) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT least(now(), ((p_date + 1)::timestamp AT TIME ZONE x.timezone) - interval '1 microsecond')::text
  FROM app.companies x WHERE x.id = app.company_id()
$$;

-- قيمة مبلغ بالعملة الأساسية بسعر تاريخ المستند (للموافقات وحدودها)
CREATE FUNCTION app_private.base_value(p_amount numeric, p_currency text, p_date date) RETURNS numeric
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT round(p_amount * (app_private.fx_rate(app.company_id(), p_currency, app_private.doc_rate_at(p_date)::timestamptz)).rate, 3)
$$;

-- الكاتب الوحيد للأستاذ: نسخة 0052 كاملة + accounts (حساب صريح لدور بلا رقابة) -------------------------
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

-- فك التخصيص (E2): كل تخصيص دفع نشط يمس البنود يُفك بصف unreconcile، فيعود المفتوح في الطرفين، ويُعكس قيد فرق العملة إن وُجد.
-- القفل: L6 ثم البنود بترتيب المعرّف (ترتيب payment نفسه).
CREATE FUNCTION app_private.unreconcile(p_op uuid, p_items uuid[], p_date date, p_reason text) RETURNS integer
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  a app.allocations;
  v_bd numeric(18,3);
  v_bk numeric(18,3);
  v_rev uuid;
  v_id uuid;
  n integer := 0;
BEGIN
  PERFORM app_private.lock_period_shared(c);
  PERFORM 1 FROM app.open_items x WHERE x.company_id = c AND x.id IN (
    SELECT unnest(ARRAY[al.debit_item_id, al.credit_item_id]) FROM app.allocations al
    WHERE al.company_id = c AND al.kind = 'payment' AND (al.debit_item_id = ANY (p_items) OR al.credit_item_id = ANY (p_items)))
  ORDER BY x.id FOR UPDATE;
  FOR a IN SELECT * FROM app.allocations al
           WHERE al.company_id = c AND al.kind = 'payment' AND (al.debit_item_id = ANY (p_items) OR al.credit_item_id = ANY (p_items))
             AND NOT EXISTS (SELECT 1 FROM app.allocations u WHERE u.company_id = c AND u.undoes_id = al.id)
           ORDER BY al.created_at, al.id LOOP
    IF a.fx_diff >= 0 THEN
      v_bk := a.amount;
      v_bd := a.amount - a.fx_diff;
    ELSE
      v_bd := a.amount;
      v_bk := a.amount + a.fx_diff;
    END IF;
    UPDATE app.open_items x SET open = least(x.original, x.open + v_bd), open_tx = least(x.original_tx, x.open_tx + a.amount_tx)
    WHERE x.company_id = c AND x.id = a.debit_item_id;
    UPDATE app.open_items x SET open = least(x.original, x.open + v_bk), open_tx = least(x.original_tx, x.open_tx + a.amount_tx)
    WHERE x.company_id = c AND x.id = a.credit_item_id;
    v_id := app_private.new_id();
    v_rev := NULL;
    IF a.entry_id IS NOT NULL THEN
      v_rev := app_private.ledger_reverse(p_op, a.entry_id, p_date, p_reason, 'allocation', v_id);
    END IF;
    INSERT INTO app.allocations (company_id, id, debit_item_id, credit_item_id, amount, amount_tx, fx_diff, kind, entry_id, undoes_id, actor_id, operation_id)
    VALUES (c, v_id, a.debit_item_id, a.credit_item_id, a.amount, a.amount_tx, -a.fx_diff, 'unreconcile', v_rev, a.id, app.user_id(), p_op);
    PERFORM app_private.record_company_event(c, app.user_id(), 'allocation_undone', v_id);
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;

-- السند (E1 وE4 وE8 وB-4): سعر تاريخ السند، وسطر تسوية اختياري يُغلق الفاتورة كاملة، وتاريخ القيمة لكل دفعة،
-- وبوابة موافقة الصرف بقيمته الأساسية. التخصيص يأخذ من بنود الدفعات ثم بند التسوية.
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
  v_adj jsonb := p -> 'adjustment';
  v_adj_kind text;
  v_adj_amt numeric(18,3);
  v_adj_entry uuid;
  v_total numeric(18,3) := 0;
  v_cur text;
  v_no bigint;
  v_prior uuid;
  v_rate_at text;
  v_gate jsonb;
  v_entries uuid[] := '{}';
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
  v_rate_at := app_private.doc_rate_at(v_date);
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
  IF jsonb_typeof(v_splits) IS DISTINCT FROM 'array' OR jsonb_array_length(v_splits) < 1 OR jsonb_array_length(v_splits) > 10 THEN
    PERFORM app_private.invalid('splits');
  END IF;
  IF jsonb_typeof(v_allocs) <> 'array' OR (v_recovery AND jsonb_array_length(v_allocs) > 0) THEN
    PERFORM app_private.invalid('allocations');
  END IF;
  FOR s IN SELECT jsonb_array_elements(v_splits) LOOP
    IF jsonb_typeof(s) <> 'object' OR (s - '{treasury,amount,channel,reference,value_date}'::text[]) <> '{}'::jsonb
       OR coalesce(s ->> 'channel', '') NOT IN ('cash', 'card', 'transfer', 'wallet')
       OR (s ? 'reference' AND char_length(btrim(coalesce(s ->> 'reference', ''))) NOT BETWEEN 1 AND 80) THEN
      PERFORM app_private.invalid('splits');
    END IF;
    IF s ? 'value_date' THEN
      PERFORM app_private.date_arg(s ->> 'value_date', 'splits');
    END IF;
    BEGIN
      t := app_private.treasury_of((s ->> 'treasury')::uuid, 'splits');
    EXCEPTION WHEN invalid_text_representation THEN
      PERFORM app_private.invalid('splits');
    END;
    IF t.branch_id <> v_branch THEN
      PERFORM app_private.invalid_why('splits', 'TREASURY_BRANCH', NULL);
    END IF;
    IF t.currency <> coalesce(v_cur, t.currency) THEN
      PERFORM app_private.invalid_why('splits', 'CURRENCY_MISMATCH', NULL);
    END IF;
    v_cur := t.currency;
    v_amt := app_private.parse_amount(s -> 'amount', 'splits');
    IF v_amt <= 0 THEN
      PERFORM app_private.invalid('splits');
    END IF;
    v_total := v_total + v_amt;
  END LOOP;
  IF v_adj IS NOT NULL AND v_adj <> 'null'::jsonb THEN
    IF jsonb_typeof(v_adj) <> 'object' OR (v_adj - '{kind,amount}'::text[]) <> '{}'::jsonb OR v_recovery
       OR coalesce(v_adj ->> 'kind', '') NOT IN (SELECT unnest(CASE p_dir WHEN 'receive' THEN '{fee,discount,rounding}'::text[] ELSE '{discount,rounding}'::text[] END)) THEN
      PERFORM app_private.invalid('adjustment');
    END IF;
    v_adj_kind := v_adj ->> 'kind';
    v_adj_amt := app_private.parse_amount(v_adj -> 'amount', 'adjustment');
    IF v_adj_amt <= 0 THEN
      PERFORM app_private.invalid('adjustment');
    END IF;
    IF jsonb_array_length(v_allocs) = 0 THEN
      PERFORM app_private.invalid_why('adjustment', 'ADJUSTMENT_NEEDS_INVOICE', NULL);
    END IF;
  END IF;
  FOR a IN SELECT jsonb_array_elements(v_allocs) LOOP
    IF jsonb_typeof(a) <> 'object' OR (a - '{item,amount}'::text[]) <> '{}'::jsonb OR NOT (a ? 'item') THEN
      PERFORM app_private.invalid('allocations');
    END IF;
  END LOOP;
  IF p_dir = 'disburse' AND v_prior IS NOT NULL THEN
    PERFORM app_private.sod_check_document('payments.disburse', 'procurement.manage_suppliers', v_prior, p ->> 'reason');
  END IF;
  IF p_dir = 'disburse' THEN
    v_gate := app_private.approval_gate(p_op, 'payments.disburse', p, app_private.base_value(v_total, v_cur, v_date), v_branch, NULL);
    IF v_gate IS NOT NULL THEN
      RETURN v_gate;
    END IF;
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
  IF v_adj_kind IS NOT NULL THEN
    v_adj_entry := app_private.ledger_post(p_op, CASE p_dir WHEN 'receive' THEN 'payment_adjustment_in' ELSE 'payment_adjustment_out' END, 'payment', v,
      v_date, v_branch, jsonb_build_object('amount', v_adj_amt), jsonb_build_object('kind', v_adj_kind),
      app_private.subledger_context(NULL, NULL, v_party) || jsonb_build_object('currency', v_cur, 'rate_at', v_rate_at, 'monetary', false));
    v_entries := v_entries || v_adj_entry;
  END IF;
  INSERT INTO app.payments (company_id, id, direction, party_id, branch_id, payment_date, amount, currency, year, no, reason, actor_id, operation_id,
    adjustment_kind, adjustment_amount, adjustment_entry_id)
  VALUES (c, v, p_dir, v_party, v_branch, v_date, v_total, v_cur, extract(year FROM v_date)::smallint, v_no,
    nullif(btrim(coalesce(p ->> 'reason', '')), ''), app.user_id(), p_op, v_adj_kind, v_adj_amt, v_adj_entry);
  FOR s IN SELECT jsonb_array_elements(v_splits) LOOP
    i := i + 1;
    v_amt := app_private.parse_amount(s -> 'amount', 'splits');
    v_entry := app_private.ledger_post(p_op, v_event, 'payment', v, v_date, v_branch, jsonb_build_object('amount', v_amt), '{}',
      app_private.subledger_context((s ->> 'treasury')::uuid, NULL, v_party) || jsonb_build_object('monetary', false, 'rate_at', v_rate_at));
    INSERT INTO app.payment_splits (company_id, payment_id, line_no, treasury_id, amount, channel, reference, entry_id, value_date)
    VALUES (c, v, i, (s ->> 'treasury')::uuid, v_amt, s ->> 'channel', nullif(btrim(coalesce(s ->> 'reference', '')), ''), v_entry,
      CASE WHEN s ? 'value_date' THEN (s ->> 'value_date')::date END);
    v_entries := v_entries || v_entry;
  END LOOP;

  -- التخصيص: كل بند مستهدف من الجهة المقابلة، يُغطى من بنود السند بترتيبها (الدفعات ثم التسوية)
  FOR a IN SELECT jsonb_array_elements(v_allocs) LOOP
    SELECT * INTO tgt FROM app.open_items x WHERE x.company_id = c AND x.id = (a ->> 'item')::uuid;
    IF tgt.id IS NULL OR tgt.party_id <> v_party OR tgt.side <> (CASE p_dir WHEN 'receive' THEN 'debit' ELSE 'credit' END) THEN
      PERFORM app_private.invalid('allocations');
    END IF;
    v_left := CASE WHEN a ? 'amount' THEN app_private.parse_amount(a -> 'amount', 'allocations') ELSE least(tgt.open_tx, (
      SELECT coalesce(sum(o.open_tx), 0) FROM app.open_items o WHERE o.company_id = c AND o.entry_id = ANY (v_entries) AND o.account_id = tgt.account_id)) END;
    IF v_left <= 0 OR v_left > tgt.open_tx THEN
      PERFORM app_private.invalid('allocations');
    END IF;
    FOR src IN
      SELECT o.id, o.open_tx FROM app.open_items o
      LEFT JOIN app.payment_splits ps ON ps.company_id = o.company_id AND ps.payment_id = v AND ps.entry_id = o.entry_id
      WHERE o.company_id = c AND o.entry_id = ANY (v_entries) AND o.open_tx > 0 AND o.account_id = tgt.account_id
      ORDER BY ps.line_no NULLS LAST, o.line_no, o.installment_no NULLS FIRST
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
  -- التسوية لا تُترك معلّقة: بندها يُستهلك كله في التخصيص
  IF v_adj_entry IS NOT NULL AND EXISTS (SELECT 1 FROM app.open_items o WHERE o.company_id = c AND o.entry_id = v_adj_entry AND o.open_tx > 0) THEN
    PERFORM app_private.invalid_why('adjustment', 'ADJUSTMENT_EXCEEDS', NULL);
  END IF;
  PERFORM app_private.record_company_event(c, app.user_id(), CASE p_dir WHEN 'receive' THEN 'payment_received' ELSE 'payment_disbursed' END, v);
  RETURN app_private.res('payment', v, 1);
END $$;

-- سند صرف بالرمز الثنائي (B-5)
CREATE FUNCTION app_private.do_payments_disburse_mfa(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.require_second_factor();
  RETURN app_private.do_payments_disburse(p_op, p, p_expected);
END $$;

-- السند على حساب عام: القبض بلا رمز، والصرف بالرمز وبوابة موافقة الصرف. الحساب المقابل يُفحص بسببه قبل الترحيل.
CREATE FUNCTION app_private.do_payments_account_voucher(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v uuid := app_private.new_id();
  v_dir text := p ->> 'direction';
  v_branch uuid;
  v_cc uuid;
  v_acc uuid;
  v_date date;
  v_value date;
  v_amt numeric(18,3);
  v_desc text := btrim(coalesce(p ->> 'description', ''));
  v_ref text := nullif(btrim(coalesce(p ->> 'reference', '')), '');
  v_channel text := coalesce(p ->> 'channel', 'cash');
  v_dims jsonb := p -> 'dimensions';
  v_ctx jsonb;
  v_gate jsonb;
  v_no bigint;
  v_entry uuid;
  t app.treasuries;
  acc app.accounts;
BEGIN
  IF v_dir IS NULL OR v_dir NOT IN ('receive', 'disburse') THEN
    PERFORM app_private.invalid('direction');
  END IF;
  BEGIN
    v_branch := (p ->> 'branch')::uuid;
    v_cc := (p ->> 'cost_center')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('payload');
  END;
  PERFORM app_private.require(CASE v_dir WHEN 'receive' THEN 'payments.collect' ELSE 'payments.disburse' END, v_branch);
  IF v_dir = 'disburse' THEN
    PERFORM app_private.require_second_factor();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.branches b WHERE b.company_id = c AND b.id = v_branch AND b.status = 'active') THEN
    PERFORM app_private.invalid('branch');
  END IF;
  v_date := app_private.date_arg(p ->> 'date', 'date');
  IF p ? 'value_date' THEN
    v_value := app_private.date_arg(p ->> 'value_date', 'value_date');
  END IF;
  BEGIN
    t := app_private.treasury_of((p ->> 'treasury')::uuid, 'treasury');
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('treasury');
  END;
  IF t.branch_id <> v_branch THEN
    PERFORM app_private.invalid_why('treasury', 'TREASURY_BRANCH', NULL);
  END IF;
  v_acc := app_private.override_account(p ->> 'account', 'counter_account');
  SELECT * INTO acc FROM app.accounts x WHERE x.company_id = c AND x.id = v_acc;
  IF acc.currency IS NOT NULL AND acc.currency <> t.currency THEN
    PERFORM app_private.invalid_why('account', 'CURRENCY_MISMATCH', NULL);
  END IF;
  v_amt := app_private.parse_amount(p -> 'amount', 'amount');
  IF v_amt <= 0 THEN
    PERFORM app_private.invalid('amount');
  END IF;
  IF v_channel NOT IN ('cash', 'card', 'transfer', 'wallet') THEN
    PERFORM app_private.invalid('channel');
  END IF;
  IF v_ref IS NOT NULL AND char_length(v_ref) > 80 THEN
    PERFORM app_private.invalid('reference');
  END IF;
  IF char_length(v_desc) NOT BETWEEN 1 AND 300 THEN
    PERFORM app_private.invalid('description');
  END IF;
  IF v_cc IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.cost_centers x WHERE x.company_id = c AND x.id = v_cc AND x.status = 'active') THEN
    PERFORM app_private.invalid('cost_center');
  END IF;
  IF v_dims IS NOT NULL AND v_dims <> 'null'::jsonb AND jsonb_typeof(v_dims) <> 'object' THEN
    PERFORM app_private.invalid('dimensions');
  END IF;
  IF v_dims = 'null'::jsonb OR v_dims = '{}'::jsonb THEN
    v_dims := NULL;
  END IF;
  IF v_dir = 'disburse' THEN
    v_gate := app_private.approval_gate(p_op, 'payments.disburse', p, app_private.base_value(v_amt, t.currency, v_date), v_branch, NULL);
    IF v_gate IS NOT NULL THEN
      RETURN v_gate;
    END IF;
  END IF;
  v_no := app_private.next_document_no(v_branch, CASE v_dir WHEN 'receive' THEN 'receipt' ELSE 'disbursement' END, extract(year FROM v_date)::int);
  v_ctx := app_private.subledger_context(t.id, NULL, NULL) || jsonb_build_object('accounts', jsonb_build_object('counter_account', v_acc),
    'rate_at', app_private.doc_rate_at(v_date), 'description', v_desc);
  IF v_cc IS NOT NULL THEN
    v_ctx := v_ctx || jsonb_build_object('cost_center', v_cc);
  END IF;
  IF v_dims IS NOT NULL THEN
    v_ctx := v_ctx || jsonb_build_object('dimensions', v_dims);
  END IF;
  v_entry := app_private.ledger_post(p_op, CASE v_dir WHEN 'receive' THEN 'account_receipt' ELSE 'account_disbursement' END, 'account_voucher', v,
    v_date, v_branch, jsonb_build_object('amount', v_amt), '{}', v_ctx);
  INSERT INTO app.account_vouchers (company_id, id, direction, branch_id, voucher_date, treasury_id, account_id, amount, currency, channel, reference,
    value_date, cost_center_id, dimensions, description, year, no, entry_id, created_by, operation_id)
  VALUES (c, v, v_dir, v_branch, v_date, t.id, v_acc, v_amt, t.currency, v_channel, v_ref, v_value, v_cc, v_dims, v_desc,
    extract(year FROM v_date)::smallint, v_no, v_entry, app.user_id(), p_op);
  PERFORM app_private.record_company_event(c, app.user_id(), CASE v_dir WHEN 'receive' THEN 'account_voucher_received' ELSE 'account_voucher_disbursed' END, v);
  RETURN app_private.res('account_voucher', v, 1);
END $$;

-- عكس السند المرحّل (E2): سند طرف أو سند على حساب عام. يُفك التخصيص أولاً فتعود الفواتير مفتوحة، ثم تُعكس القيود بتاريخ العكس.
-- بالرمز الثنائي وسبب إلزامي (غلاف _mfa).
CREATE FUNCTION app_private.do_payments_reverse(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_doc uuid;
  v_reason text := btrim(coalesce(p ->> 'reason', ''));
  v_date date;
  pm app.payments;
  av app.account_vouchers;
  v_items uuid[];
  e uuid;
  v_rev uuid;
  v_ver integer;
BEGIN
  BEGIN
    v_doc := (p ->> 'document')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('document');
  END;
  IF char_length(v_reason) NOT BETWEEN 3 AND 300 THEN
    PERFORM app_private.invalid('reason');
  END IF;
  v_date := CASE WHEN p ? 'date' THEN app_private.date_arg(p ->> 'date', 'date') ELSE app_private.op_date(p_op) END;
  SELECT * INTO pm FROM app.payments x WHERE x.company_id = c AND x.id = v_doc FOR UPDATE;
  IF pm.id IS NOT NULL THEN
    PERFORM app_private.require(CASE pm.direction WHEN 'receive' THEN 'payments.collect' ELSE 'payments.disburse' END, pm.branch_id);
    IF EXISTS (SELECT 1 FROM app.payment_reversals r WHERE r.company_id = c AND r.payment_id = pm.id) THEN
      RAISE EXCEPTION 'already reversed' USING ERRCODE = 'QDSTA', DETAIL = 'ALREADY_REVERSED';
    END IF;
    IF v_date < pm.payment_date THEN
      PERFORM app_private.invalid_why('date', 'BEFORE_DOCUMENT', NULL);
    END IF;
    SELECT array_agg(o.id) INTO v_items FROM app.open_items o
    WHERE o.company_id = c AND o.entry_id IN (SELECT s.entry_id FROM app.payment_splits s WHERE s.company_id = c AND s.payment_id = pm.id
                                             UNION ALL SELECT pm.adjustment_entry_id WHERE pm.adjustment_entry_id IS NOT NULL);
    PERFORM app_private.unreconcile(p_op, coalesce(v_items, '{}'), v_date, v_reason);
    FOR e IN SELECT s.entry_id FROM app.payment_splits s WHERE s.company_id = c AND s.payment_id = pm.id
             UNION ALL SELECT pm.adjustment_entry_id WHERE pm.adjustment_entry_id IS NOT NULL LOOP
      PERFORM app_private.ledger_reverse(p_op, e, v_date, v_reason, 'payment', pm.id);
    END LOOP;
    INSERT INTO app.payment_reversals (company_id, payment_id, reversal_date, reason, actor_id, operation_id)
    VALUES (c, pm.id, v_date, v_reason, app.user_id(), p_op);
    PERFORM app_private.record_company_event(c, app.user_id(), 'payment_reversed', pm.id);
    RETURN app_private.res('payment', pm.id, 2);
  END IF;
  SELECT * INTO av FROM app.account_vouchers x WHERE x.company_id = c AND x.id = v_doc FOR UPDATE;
  IF av.id IS NULL THEN
    PERFORM app_private.require_any('payments.collect');
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.require(CASE av.direction WHEN 'receive' THEN 'payments.collect' ELSE 'payments.disburse' END, av.branch_id);
  IF av.status <> 'posted' THEN
    RAISE EXCEPTION 'already reversed' USING ERRCODE = 'QDSTA', DETAIL = 'ALREADY_REVERSED';
  END IF;
  IF v_date < av.voucher_date THEN
    PERFORM app_private.invalid_why('date', 'BEFORE_DOCUMENT', NULL);
  END IF;
  v_rev := app_private.ledger_reverse(p_op, av.entry_id, v_date, v_reason, 'account_voucher', av.id);
  UPDATE app.account_vouchers x SET status = 'reversed', reversed_by = app.user_id(), reversed_at = now(), reversal_reason = v_reason, reversal_entry_id = v_rev
  WHERE x.company_id = c AND x.id = av.id RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'account_voucher_reversed', av.id);
  RETURN app_private.res('account_voucher', av.id, v_ver);
END $$;

CREATE FUNCTION app_private.do_payments_reverse_mfa(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.require_second_factor();
  RETURN app_private.do_payments_reverse(p_op, p, p_expected);
END $$;

-- أنواع الأوامر: السند بإصداره الأول ومفاتيحه الموسّعة (التسوية)، وصرف سند الطرف بالرمز، والعكس، والسند على حساب عام.
ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
UPDATE app.command_types SET payload_keys = '{party,branch,date,splits,allocations,recovery,adjustment}' WHERE type = 'payments.receive' AND version = 1;
UPDATE app.command_types SET payload_keys = '{party,branch,date,splits,allocations,reason,adjustment}', handler = 'do_payments_disburse_mfa'
WHERE type = 'payments.disburse' AND version = 1;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('payments.account_voucher', 1, 'company', 'do_payments_account_voucher', NULL, 'payload', 'high', false, false, false, 1,
   '{direction,branch,date,treasury,account,amount,channel,reference,value_date,cost_center,dimensions,description}', true, NULL, NULL, '{}'),
  ('payments.reverse', 1, 'company', 'do_payments_reverse_mfa', NULL, 'entity', 'high', true, false, false, 1, '{document,reason,date}', true, NULL, NULL, '{}');
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;

-- الكيان من اسم الحدث: فروع الجزء ب قبل الفروع العامة التي تبتلعها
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
    WHEN p_action IN ('branch_created', 'warehouse_created', 'register_created') THEN left(p_action, -8)
    WHEN p_action = 'device_code_issued' THEN 'device_enrollment'
    WHEN p_action LIKE 'device\_%' THEN 'device'
    WHEN p_action LIKE 'operator\_%' THEN 'operator_session'
    WHEN p_action LIKE 'attribute\_%' THEN 'attribute_definition'
    WHEN p_action LIKE 'category\_%' THEN 'category'
    WHEN p_action LIKE 'product\_%' THEN 'product'
    WHEN p_action LIKE 'brand\_%' THEN 'brand' -- R6-2B
    WHEN p_action IN ('variant_updated', 'barcode_added', 'barcode_removed', 'unit_added', 'reference_cost_set', 'recipe_set') THEN 'product_variant'
    WHEN p_action = 'template_applied' THEN 'template_application'
    WHEN p_action LIKE 'stock\_request\_%' THEN 'stock_request'
    WHEN p_action LIKE 'stock\_transfer\_%' THEN 'transfer'
    WHEN p_action LIKE 'stock\_writedown\_%' THEN 'stock_writedown'
    WHEN p_action LIKE 'stock\_draft\_%' THEN 'stock_draft' -- R6-2
    WHEN p_action LIKE 'stock\_%' THEN 'stock_document'
    WHEN p_action LIKE 'count\_%' THEN 'count'
    WHEN p_action LIKE 'lot\_%' THEN 'lot'
    WHEN p_action LIKE 'substitution\_%' THEN 'substitution_group'
    WHEN p_action LIKE 'customer\_%' THEN 'customer'
    WHEN p_action = 'reservation_policy_set' THEN 'reservation_policy'
    WHEN p_action LIKE 'reservation\_%' THEN 'reservation'
    WHEN p_action LIKE 'account\_voucher\_%' THEN 'account_voucher' -- R6-3B
    WHEN p_action LIKE 'account\_%' THEN 'account'
    WHEN p_action LIKE 'cost\_center\_%' THEN 'cost_center'
    WHEN p_action LIKE 'dimension\_%' THEN 'dimension_definition'
    WHEN p_action LIKE 'accounting\_%' THEN 'accounting_profile'
    WHEN p_action = 'determination_set' THEN 'account_determination'
    WHEN p_action LIKE 'rule\_set\_%' THEN 'posting_rule_set'
    WHEN p_action LIKE 'journal\_draft\_%' THEN 'journal_draft' -- R6-3
    WHEN p_action LIKE 'opening\_draft\_%' THEN 'opening_draft' -- R6-3
    WHEN p_action LIKE 'finance\_draft\_%' THEN 'finance_draft' -- R6-3B
    WHEN p_action LIKE 'journal\_%' THEN 'journal_entry'
    WHEN p_action LIKE 'fiscal\_year\_%' THEN 'fiscal_year'
    WHEN p_action = 'branch_locked' THEN 'branch_lock'
    WHEN p_action LIKE 'party\_%' THEN 'party'
    WHEN p_action LIKE 'treasury\_transfer\_%' THEN 'treasury_transfer'
    WHEN p_action LIKE 'treasury\_exchange\_%' THEN 'treasury_exchange' -- R6-3B
    WHEN p_action LIKE 'treasury\_%' THEN 'treasury'
    WHEN p_action LIKE 'payment\_%' THEN 'payment'
    WHEN p_action IN ('allocation_recorded', 'allocation_undone') THEN 'allocation'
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
    WHEN p_action = 'advance_repaid' THEN 'advance_repayment' -- R6-3B
    WHEN p_action LIKE 'period\_%' THEN 'period'
    ELSE 'membership' END
$$;
