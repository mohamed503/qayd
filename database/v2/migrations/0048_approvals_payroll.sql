-- الموافقات والمصروفات والرواتب والسلف: الجداول (R5-06 §2–§4؛ R5-PLAN R5-6 وG8؛ R2-04 §9 وQ15). يغلق F46 للراتب في 0049.
-- الطلب يحفظ الحمولة وبصمتها وسياسته، والقرار إدراج فقط. السياسة لا تُعدَّل: إصدار جديد والقديمة retired.
-- role_overrides في ledger_post: تبديل دور سطر غير محمي بدور من أنواعه، والسطر يحفظ rule_line الأصلي.
SET LOCAL ROLE qayd_owner;

-- المنصة: السياسات الافتراضية (Q15). البذور قبل RLS.
CREATE TABLE app.default_approval_policies (
  operation      text NOT NULL PRIMARY KEY CHECK (operation IN ('journal.post', 'journal.reverse', 'receivables.write_off', 'periods.reopen', 'payroll.approve', 'expenses.create')),
  permission_key text NOT NULL REFERENCES app.permissions (key) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX default_approval_policies_permission_idx ON app.default_approval_policies (permission_key);
INSERT INTO app.default_approval_policies (operation, permission_key) VALUES
  ('journal.post', 'approvals.manage'), ('journal.reverse', 'approvals.manage'),
  ('receivables.write_off', 'writeoff.approve'), ('periods.reopen', 'periods.reopen');
ALTER TABLE app.default_approval_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.default_approval_policies FORCE ROW LEVEL SECURITY;
CREATE POLICY catalog_read ON app.default_approval_policies FOR SELECT TO qayd_owner USING (true);

-- السياسة: صف لكل إصدار؛ سياسة فعالة واحدة لكل عملية وفرع
CREATE TABLE app.approval_policies (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id         uuid NOT NULL,
  operation  text NOT NULL CHECK (operation IN ('journal.post', 'journal.reverse', 'receivables.write_off', 'periods.reopen', 'payroll.approve', 'expenses.create')),
  version    integer NOT NULL CHECK (version > 0),
  branch_id  uuid,
  min_amount numeric(18,3) CHECK (min_amount IS NULL OR min_amount >= 0),
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  valid_from timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  FOREIGN KEY (company_id, branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX approval_policies_version_key ON app.approval_policies (company_id, operation, coalesce(branch_id, '00000000-0000-0000-0000-000000000000'::uuid), version);
CREATE UNIQUE INDEX approval_policies_active_key ON app.approval_policies (company_id, operation, coalesce(branch_id, '00000000-0000-0000-0000-000000000000'::uuid)) WHERE status = 'active';
CREATE INDEX approval_policies_branch_idx ON app.approval_policies (company_id, branch_id) WHERE branch_id IS NOT NULL;

CREATE TABLE app.approval_steps (
  company_id         uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  policy_id          uuid NOT NULL,
  step_no            smallint NOT NULL CHECK (step_no >= 1 AND step_no <= 5),
  permission_key     text NOT NULL REFERENCES app.permissions (key) ON DELETE RESTRICT ON UPDATE RESTRICT,
  approvers_required smallint NOT NULL CHECK (approvers_required >= 1 AND approvers_required <= 3),
  PRIMARY KEY (company_id, policy_id, step_no),
  FOREIGN KEY (company_id, policy_id) REFERENCES app.approval_policies (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX approval_steps_permission_idx ON app.approval_steps (permission_key);

-- الطلب: الحمولة وبصمتها، والسياسة المحفوظة تقرر خطواته (تغيير السياسة لا يمسه)
CREATE TABLE app.approval_requests (
  company_id   uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id           uuid NOT NULL,
  operation    text NOT NULL CHECK (operation IN ('journal.post', 'journal.reverse', 'receivables.write_off', 'periods.reopen', 'payroll.approve', 'expenses.create')),
  payload      jsonb NOT NULL,
  content_hash text NOT NULL CHECK (content_hash ~ '^[0-9a-f]{32}$'),
  amount       numeric(18,3),
  branch_id    uuid,
  document_id  uuid,
  policy_id    uuid NOT NULL,
  requested_by uuid NOT NULL,
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'invalidated', 'cancelled')),
  current_step smallint NOT NULL DEFAULT 1 CHECK (current_step >= 1 AND current_step <= 5),
  deadline     timestamptz NOT NULL,
  executing_op uuid,
  result       jsonb,
  closed_at    timestamptz,
  version      integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  CHECK ((status = 'pending') = (closed_at IS NULL)),
  CHECK (status = 'approved' OR result IS NULL),
  CHECK (status = 'pending' OR executing_op IS NULL),
  FOREIGN KEY (company_id, policy_id) REFERENCES app.approval_policies (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
-- «موافقاتي» (R2-04 §10)
CREATE INDEX approval_requests_mine_idx ON app.approval_requests (company_id, status, deadline, id) WHERE status = 'pending';
CREATE INDEX approval_requests_policy_idx ON app.approval_requests (company_id, policy_id);
CREATE INDEX approval_requests_branch_idx ON app.approval_requests (company_id, branch_id) WHERE branch_id IS NOT NULL;
CREATE INDEX approval_requests_document_idx ON app.approval_requests (company_id, document_id) WHERE document_id IS NOT NULL;

CREATE TABLE app.approval_decisions (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  request_id uuid NOT NULL,
  step_no    smallint NOT NULL CHECK (step_no >= 1 AND step_no <= 5),
  actor_id   uuid NOT NULL,
  decision   text NOT NULL CHECK (decision IN ('approve', 'reject')),
  reason     text CHECK (reason IS NULL OR char_length(reason) BETWEEN 3 AND 300),
  self_approved boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, request_id, step_no, actor_id),
  CHECK (NOT self_approved OR reason IS NOT NULL),
  FOREIGN KEY (company_id, request_id) REFERENCES app.approval_requests (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

-- المصروف: الدور من أدوار المصروف، والحساب من الاشتقاق
CREATE TABLE app.expenses (
  company_id   uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id           uuid NOT NULL,
  branch_id    uuid NOT NULL,
  expense_date date NOT NULL,
  role         text NOT NULL REFERENCES app.posting_roles (key) ON DELETE RESTRICT ON UPDATE RESTRICT,
  net          numeric(18,3) NOT NULL CHECK (net > 0),
  tax          numeric(18,3) NOT NULL DEFAULT 0 CHECK (tax >= 0),
  total        numeric(18,3) NOT NULL,
  settlement   text NOT NULL CHECK (settlement IN ('cash', 'credit')),
  party_id     uuid,
  treasury_id  uuid,
  description  text NOT NULL CHECK (char_length(description) BETWEEN 1 AND 300),
  status       text NOT NULL DEFAULT 'pending_approval' CHECK (status IN ('pending_approval', 'posted')),
  entry_id     uuid,
  year         smallint NOT NULL CHECK (year BETWEEN 2000 AND 2199),
  no           bigint NOT NULL CHECK (no > 0),
  created_by   uuid NOT NULL,
  version      integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, branch_id, year, no),
  CHECK (total = net + tax),
  CHECK ((settlement = 'cash' AND treasury_id IS NOT NULL AND party_id IS NULL) OR (settlement = 'credit' AND party_id IS NOT NULL AND treasury_id IS NULL)),
  CHECK ((status = 'posted') = (entry_id IS NOT NULL)),
  FOREIGN KEY (company_id, branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, party_id) REFERENCES app.parties (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, treasury_id) REFERENCES app.treasuries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, entry_id) REFERENCES app.journal_entries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX expenses_role_idx ON app.expenses (role);
CREATE INDEX expenses_party_idx ON app.expenses (company_id, party_id) WHERE party_id IS NOT NULL;
CREATE INDEX expenses_treasury_idx ON app.expenses (company_id, treasury_id) WHERE treasury_id IS NOT NULL;
CREATE INDEX expenses_entry_idx ON app.expenses (company_id, entry_id) WHERE entry_id IS NOT NULL;

-- مسير الرواتب: إعداد ثم اعتماد (قيد استحقاق) ثم صرف (قيد دفع)
CREATE TABLE app.payroll_runs (
  company_id       uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id               uuid NOT NULL,
  branch_id        uuid NOT NULL,
  month            date NOT NULL CHECK (extract(day FROM month) = 1),
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'paid')),
  gross_total      numeric(18,3) NOT NULL CHECK (gross_total >= 0),
  prepared_by      uuid NOT NULL,
  approved_by      uuid,
  paid_by          uuid,
  accrual_entry_id uuid,
  payment_entry_id uuid,
  treasury_id      uuid,
  version          integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, id, month),
  CHECK (status = 'draft' OR approved_by IS NOT NULL),
  CHECK ((status = 'paid') = (paid_by IS NOT NULL AND treasury_id IS NOT NULL)),
  FOREIGN KEY (company_id, branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, accrual_entry_id) REFERENCES app.journal_entries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, payment_entry_id) REFERENCES app.journal_entries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, treasury_id) REFERENCES app.treasuries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX payroll_runs_branch_idx ON app.payroll_runs (company_id, branch_id, month);
CREATE INDEX payroll_runs_accrual_idx ON app.payroll_runs (company_id, accrual_entry_id) WHERE accrual_entry_id IS NOT NULL;
CREATE INDEX payroll_runs_payment_idx ON app.payroll_runs (company_id, payment_entry_id) WHERE payment_entry_id IS NOT NULL;
CREATE INDEX payroll_runs_treasury_idx ON app.payroll_runs (company_id, treasury_id) WHERE treasury_id IS NOT NULL;

-- سطر لكل موظف؛ راتب الشهر مرة واحدة للموظف (بند القبول 25)
CREATE TABLE app.payroll_lines (
  company_id        uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  run_id            uuid NOT NULL,
  employee_id       uuid NOT NULL,
  month             date NOT NULL,
  base              numeric(18,3) NOT NULL CHECK (base >= 0),
  allowances        numeric(18,3) NOT NULL DEFAULT 0 CHECK (allowances >= 0),
  deductions        numeric(18,3) NOT NULL DEFAULT 0 CHECK (deductions >= 0),
  advance_deduction numeric(18,3) NOT NULL DEFAULT 0 CHECK (advance_deduction >= 0),
  payable           numeric(18,3) NOT NULL CHECK (payable >= 0),
  net               numeric(18,3) NOT NULL CHECK (net >= 0),
  PRIMARY KEY (company_id, run_id, employee_id),
  CONSTRAINT payroll_lines_employee_month_key UNIQUE (company_id, employee_id, month),
  CHECK (payable = base + allowances - deductions),
  CHECK (net = payable - advance_deduction),
  FOREIGN KEY (company_id, run_id, month) REFERENCES app.payroll_runs (company_id, id, month) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, employee_id) REFERENCES app.parties (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX payroll_lines_run_idx ON app.payroll_lines (company_id, run_id, month);

CREATE TABLE app.employee_advances (
  company_id  uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id          uuid NOT NULL,
  employee_id uuid NOT NULL,
  amount      numeric(18,3) NOT NULL CHECK (amount > 0),
  granted_at  date NOT NULL,
  treasury_id uuid NOT NULL,
  entry_id    uuid NOT NULL,
  recovered   numeric(18,3) NOT NULL DEFAULT 0,
  version     integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  CHECK (recovered >= 0 AND recovered <= amount),
  FOREIGN KEY (company_id, employee_id) REFERENCES app.parties (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, treasury_id) REFERENCES app.treasuries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, entry_id) REFERENCES app.journal_entries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX employee_advances_employee_idx ON app.employee_advances (company_id, employee_id, granted_at, id);
CREATE INDEX employee_advances_treasury_idx ON app.employee_advances (company_id, treasury_id);
CREATE INDEX employee_advances_entry_idx ON app.employee_advances (company_id, entry_id);

-- القوادح ------------------------------------------------------------------
-- السياسة لا تُعدَّل: التغيير الوحيد active ⇒ retired
CREATE FUNCTION app_private.guard_approval_policy() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF OLD.status <> 'active' OR NEW.status <> 'retired'
     OR (to_jsonb(NEW) - 'status') IS DISTINCT FROM (to_jsonb(OLD) - 'status') THEN
    RAISE EXCEPTION 'approval policies are retired, never edited' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER t20_retire_only BEFORE UPDATE ON app.approval_policies FOR EACH ROW EXECUTE FUNCTION app_private.guard_approval_policy();
CREATE TRIGGER t40_keep BEFORE DELETE ON app.approval_policies FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
CREATE TRIGGER t40_no_update BEFORE UPDATE ON app.approval_steps FOR EACH ROW EXECUTE FUNCTION app_private.forbid_update();
CREATE TRIGGER t40_no_delete BEFORE DELETE ON app.approval_steps FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.approval_requests FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.approval_requests FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'operation',
  'payload', 'content_hash', 'amount', 'branch_id', 'document_id', 'policy_id', 'requested_by', 'deadline', 'created_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.approval_requests FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
CREATE TRIGGER t40_no_update BEFORE UPDATE ON app.approval_decisions FOR EACH ROW EXECUTE FUNCTION app_private.forbid_update();
CREATE TRIGGER t40_no_delete BEFORE DELETE ON app.approval_decisions FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.expenses FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.expenses FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'branch_id', 'year', 'no', 'created_by', 'created_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.expenses FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.payroll_runs FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.payroll_runs FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'branch_id', 'month', 'gross_total', 'prepared_by', 'created_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.payroll_runs FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
CREATE TRIGGER t40_no_update BEFORE UPDATE ON app.payroll_lines FOR EACH ROW EXECUTE FUNCTION app_private.forbid_update();
CREATE TRIGGER t40_no_delete BEFORE DELETE ON app.payroll_lines FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.employee_advances FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.employee_advances FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'employee_id',
  'amount', 'granted_at', 'treasury_id', 'entry_id', 'created_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.employee_advances FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['approval_policies', 'approval_steps', 'approval_requests', 'approval_decisions', 'expenses', 'payroll_runs',
      'payroll_lines', 'employee_advances'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON app.%I FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()))', t);
  END LOOP;
END $$;

-- السياسات الافتراضية لشركة (لا تُنشأ لعملية لها سياسة من قبل)
CREATE FUNCTION app_private.seed_approval_policies(p_company uuid, p_user uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  d record;
  v uuid;
BEGIN
  FOR d IN SELECT x.operation, x.permission_key FROM app.default_approval_policies x ORDER BY x.operation LOOP
    CONTINUE WHEN EXISTS (SELECT 1 FROM app.approval_policies p WHERE p.company_id = p_company AND p.operation = d.operation);
    v := app_private.new_id();
    INSERT INTO app.approval_policies (company_id, id, operation, version, valid_from, created_by)
    VALUES (p_company, v, d.operation, 1, '-infinity', p_user);
    INSERT INTO app.approval_steps (company_id, policy_id, step_no, permission_key, approvers_required)
    VALUES (p_company, v, 1, d.permission_key, 1);
  END LOOP;
END $$;

-- القالب: بعد الدليل والاشتقاق والسنة، السياسات الافتراضية (نسخة 0043 كاملة + السطر الأخير)
CREATE OR REPLACE FUNCTION app_private.apply_accounting_template(p_company uuid, p_template text, p_user uuid) RETURNS smallint
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  t app.accounting_templates;
  pr app.accounting_profiles;
  a record;
  ex record;
  v_today date;
  v_month smallint;
  v_start date;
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
  -- R5-3: حساب الدور بنوع المخزن (مثل مخزون العبور)
  INSERT INTO app.account_determination (company_id, id, role, account_id, warehouse_kind, valid_from, created_by)
  SELECT p_company, app_private.new_id(), k.role, x.id, k.warehouse_kind, DATE '2000-01-01', p_user
  FROM app.template_kind_accounts k JOIN app.accounts x ON x.company_id = p_company AND upper(x.code) = upper(k.code)
  WHERE k.template_key = t.key AND k.version = t.version
    AND NOT EXISTS (SELECT 1 FROM app.account_determination d WHERE d.company_id = p_company AND d.role = k.role
      AND d.warehouse_kind = k.warehouse_kind AND num_nonnulls(d.branch_id, d.activity_id, d.category_id) = 0)
  ORDER BY k.role, k.warehouse_kind;
  IF pr.company_id IS NULL THEN
    INSERT INTO app.accounting_profiles (company_id, template_key, template_version) VALUES (p_company, t.key, t.version);
    v_month := 1;
  ELSE
    UPDATE app.accounting_profiles x SET template_version = t.version WHERE x.company_id = p_company;
    v_month := pr.fiscal_start_month;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.fiscal_years y WHERE y.company_id = p_company) THEN
    SELECT (now() AT TIME ZONE c.timezone)::date INTO v_today FROM app.companies c WHERE c.id = p_company;
    v_start := make_date(extract(year FROM v_today)::int - CASE WHEN extract(month FROM v_today)::int < v_month THEN 1 ELSE 0 END, v_month, 1);
    PERFORM app_private.open_fiscal_year(p_company, v_start);
  END IF;
  -- R5-6: الموافقات الافتراضية (Q15)
  PERFORM app_private.seed_approval_policies(p_company, p_user);
  RETURN t.version;
END $$;

-- استكمال الشركات الموجودة ذات الملف المحاسبي. FORCE RLS يحجب الإدراج بلا سياق، فيُرفع ويعاد في المعاملة نفسها.
ALTER TABLE app.approval_policies NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.approval_steps NO FORCE ROW LEVEL SECURITY;
SELECT app_private.seed_approval_policies(p.company_id, NULL) FROM app.accounting_profiles p ORDER BY p.company_id;
ALTER TABLE app.approval_steps FORCE ROW LEVEL SECURITY;
ALTER TABLE app.approval_policies FORCE ROW LEVEL SECURITY;

-- الكاتب الوحيد للأستاذ: تبديل دور سطر (R5-06 §3) --------------------------------
-- role_overrides: {"<دور السطر>": "<دور آخر>"}: الأصلي والبديل غير محميين (بلا نوع مراقبة)، وأنواع البديل ضمن أنواع الأصلي؛
-- الحساب يُشتق للبديل، والسطر يحفظ rule_line الأصلي. المبلغ والجانب لا يتغيران فالتوازن الرمزي باقٍ.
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
