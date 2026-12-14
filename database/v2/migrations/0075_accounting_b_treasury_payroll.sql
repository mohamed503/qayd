-- R6-3 الجزء ب (2/3): الخزائن والصرف والمصروفات والرواتب والسلف (R6-03-PLAN §ب، E3 وE5 وE6 وE8 وB-5).
-- التحويل: رقم TT ومرجع وتاريخ قيمة، ورفض عملتين مختلفتين بسبب، وإلغاء المرسل أو رفض المستلم قبل الاستلام (عكس قيد الإرسال).
-- صرف العملة: مستند FX بين خزينتين بعملتين في فرع واحد؛ قيد خروج وقيد دخول عبر حساب العبور، والفرق ربح أو خسارة صرف محققة.
-- الخزينة: حسابها يُنشأ تلقائياً تحت مجموعة حساب الخزينة الافتراضي إن لم يُختر.
-- المصروف: حساب المصروف من الدليل ومركز التكلفة والأبعاد، وعكس المرحّل (مع فك تخصيص الآجل).
-- السلف: رقم AV، وسداد نقدي بسند قبض. المسير: رقم PY، وإلغاء الاعتماد قبل الصرف، وإلغاء المسودة لإعادة الإعداد.
-- الرمز الثنائي (B-5): اعتماد السعر، اعتماد المسير وصرفه، منح السلفة، سياسة الموافقات، صرف العملة، عكس المصروف وإلغاء الاعتماد.
SET LOCAL ROLE qayd_owner;

-- التحويل -------------------------------------------------------------------------------
ALTER TABLE app.treasury_transfers DROP CONSTRAINT treasury_transfers_status_check;
ALTER TABLE app.treasury_transfers ADD CONSTRAINT treasury_transfers_status_check CHECK (status IN ('sent', 'received', 'cancelled', 'rejected'));
ALTER TABLE app.treasury_transfers
  ADD COLUMN reference text CHECK (reference IS NULL OR char_length(reference) BETWEEN 1 AND 80),
  ADD COLUMN value_date date,
  ADD COLUMN year smallint CHECK (year IS NULL OR year BETWEEN 2000 AND 2199),
  ADD COLUMN no bigint CHECK (no IS NULL OR no > 0),
  ADD COLUMN closed_by uuid REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD COLUMN closed_at timestamptz,
  ADD COLUMN close_reason text CHECK (close_reason IS NULL OR char_length(close_reason) BETWEEN 3 AND 300),
  ADD COLUMN close_entry_id uuid,
  ADD CONSTRAINT treasury_transfers_close_entry_fk FOREIGN KEY (company_id, close_entry_id) REFERENCES app.journal_entries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT treasury_transfers_closed_check CHECK ((status IN ('cancelled', 'rejected')) = (closed_by IS NOT NULL AND close_reason IS NOT NULL AND close_entry_id IS NOT NULL));
CREATE INDEX treasury_transfers_close_entry_idx ON app.treasury_transfers (company_id, close_entry_id) WHERE close_entry_id IS NOT NULL;
CREATE INDEX treasury_transfers_closed_by_idx ON app.treasury_transfers (closed_by) WHERE closed_by IS NOT NULL;

-- صرف العملة: مستند لا يُعدَّل ولا يُحذف
CREATE TABLE app.treasury_exchanges (
  company_id       uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id               uuid NOT NULL,
  branch_id        uuid NOT NULL,
  exchange_date    date NOT NULL,
  from_treasury_id uuid NOT NULL,
  to_treasury_id   uuid NOT NULL,
  amount_from      numeric(18,3) NOT NULL CHECK (amount_from > 0),
  amount_to        numeric(18,3) NOT NULL CHECK (amount_to > 0),
  base_from        numeric(18,3) NOT NULL,
  base_to          numeric(18,3) NOT NULL,
  reference        text CHECK (reference IS NULL OR char_length(reference) BETWEEN 1 AND 80),
  value_date       date,
  year             smallint NOT NULL CHECK (year BETWEEN 2000 AND 2199),
  no               bigint NOT NULL CHECK (no > 0),
  out_entry_id     uuid NOT NULL,
  in_entry_id      uuid NOT NULL,
  diff_entry_id    uuid,
  created_by       uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  operation_id     uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, branch_id, year, no),
  CHECK (from_treasury_id <> to_treasury_id),
  FOREIGN KEY (company_id, branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, from_treasury_id) REFERENCES app.treasuries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, to_treasury_id) REFERENCES app.treasuries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, out_entry_id) REFERENCES app.journal_entries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, in_entry_id) REFERENCES app.journal_entries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, diff_entry_id) REFERENCES app.journal_entries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX treasury_exchanges_from_idx ON app.treasury_exchanges (company_id, from_treasury_id);
CREATE INDEX treasury_exchanges_to_idx ON app.treasury_exchanges (company_id, to_treasury_id);
CREATE INDEX treasury_exchanges_out_idx ON app.treasury_exchanges (company_id, out_entry_id);
CREATE INDEX treasury_exchanges_in_idx ON app.treasury_exchanges (company_id, in_entry_id);
CREATE INDEX treasury_exchanges_diff_idx ON app.treasury_exchanges (company_id, diff_entry_id) WHERE diff_entry_id IS NOT NULL;
CREATE INDEX treasury_exchanges_created_by_idx ON app.treasury_exchanges (created_by);
CREATE TRIGGER t40_no_update BEFORE UPDATE ON app.treasury_exchanges FOR EACH ROW EXECUTE FUNCTION app_private.forbid_update();
CREATE TRIGGER t40_keep BEFORE DELETE ON app.treasury_exchanges FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

-- المصروف: الحساب ومركز التكلفة والأبعاد، والعكس ---------------------------------------------
ALTER TABLE app.expenses DROP CONSTRAINT expenses_status_check;
ALTER TABLE app.expenses DROP CONSTRAINT expenses_check2;
ALTER TABLE app.expenses
  ADD COLUMN account_id uuid,
  ADD COLUMN cost_center_id uuid,
  ADD COLUMN dimensions jsonb CHECK (dimensions IS NULL OR jsonb_typeof(dimensions) = 'object'),
  ADD COLUMN reversed_by uuid REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD COLUMN reversed_at timestamptz,
  ADD COLUMN reversal_reason text CHECK (reversal_reason IS NULL OR char_length(reversal_reason) BETWEEN 3 AND 300),
  ADD COLUMN reversal_entry_id uuid,
  ADD CONSTRAINT expenses_status_check CHECK (status IN ('pending_approval', 'posted', 'reversed')),
  ADD CONSTRAINT expenses_entry_check CHECK ((status IN ('posted', 'reversed')) = (entry_id IS NOT NULL)),
  ADD CONSTRAINT expenses_reversed_check CHECK ((status = 'reversed') = (reversed_by IS NOT NULL AND reversal_entry_id IS NOT NULL AND reversal_reason IS NOT NULL)),
  ADD CONSTRAINT expenses_account_fk FOREIGN KEY (company_id, account_id) REFERENCES app.accounts (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT expenses_cost_center_fk FOREIGN KEY (company_id, cost_center_id) REFERENCES app.cost_centers (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT expenses_reversal_entry_fk FOREIGN KEY (company_id, reversal_entry_id) REFERENCES app.journal_entries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX expenses_account_idx ON app.expenses (company_id, account_id) WHERE account_id IS NOT NULL;
CREATE INDEX expenses_cost_center_idx ON app.expenses (company_id, cost_center_id) WHERE cost_center_id IS NOT NULL;
CREATE INDEX expenses_reversal_entry_idx ON app.expenses (company_id, reversal_entry_id) WHERE reversal_entry_id IS NOT NULL;
CREATE INDEX expenses_reversed_by_idx ON app.expenses (reversed_by) WHERE reversed_by IS NOT NULL;

-- السلف والمسيرات: الترقيم، وإلغاء الاعتماد والإلغاء ------------------------------------------
ALTER TABLE app.employee_advances
  ADD COLUMN year smallint CHECK (year IS NULL OR year BETWEEN 2000 AND 2199),
  ADD COLUMN no bigint CHECK (no IS NULL OR no > 0);
ALTER TABLE app.payroll_runs DROP CONSTRAINT payroll_runs_status_check;
ALTER TABLE app.payroll_runs DROP CONSTRAINT payroll_runs_check;
ALTER TABLE app.payroll_runs
  ADD COLUMN year smallint CHECK (year IS NULL OR year BETWEEN 2000 AND 2199),
  ADD COLUMN no bigint CHECK (no IS NULL OR no > 0),
  ADD COLUMN unapproved_by uuid REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD COLUMN unapproved_at timestamptz,
  ADD COLUMN unapprove_reason text CHECK (unapprove_reason IS NULL OR char_length(unapprove_reason) BETWEEN 3 AND 300),
  ADD COLUMN cancelled_by uuid REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD COLUMN cancel_reason text CHECK (cancel_reason IS NULL OR char_length(cancel_reason) BETWEEN 3 AND 300),
  ADD CONSTRAINT payroll_runs_status_check CHECK (status IN ('draft', 'approved', 'paid', 'cancelled')),
  ADD CONSTRAINT payroll_runs_check CHECK (status IN ('draft', 'cancelled') OR approved_by IS NOT NULL),
  ADD CONSTRAINT payroll_runs_cancel_check CHECK ((status = 'cancelled') = (cancelled_by IS NOT NULL AND cancel_reason IS NOT NULL));
CREATE INDEX payroll_runs_unapproved_by_idx ON app.payroll_runs (unapproved_by) WHERE unapproved_by IS NOT NULL;
CREATE INDEX payroll_runs_cancelled_by_idx ON app.payroll_runs (cancelled_by) WHERE cancelled_by IS NOT NULL;

-- رقم المسير عند الإعداد (لا قيد في الإعداد، فلا ترتيب أقفال يتأثر)
CREATE FUNCTION app_private.number_payroll_run() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  NEW.year := extract(year FROM NEW.month)::smallint;
  NEW.no := app_private.next_document_no(NEW.branch_id, 'payroll', NEW.year);
  RETURN NEW;
END $$;
CREATE TRIGGER t05_number BEFORE INSERT ON app.payroll_runs FOR EACH ROW EXECUTE FUNCTION app_private.number_payroll_run();

-- سطور المسير: تُحذف فقط مع إلغاء مسودتها
DROP TRIGGER t40_no_delete ON app.payroll_lines;
CREATE FUNCTION app_private.payroll_lines_delete_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.payroll_runs r WHERE r.company_id = OLD.company_id AND r.id = OLD.run_id AND r.status = 'draft') THEN
    RAISE EXCEPTION 'payroll lines are kept' USING ERRCODE = 'QDSTA', DETAIL = 'RUN_NOT_DRAFT';
  END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER t40_no_delete BEFORE DELETE ON app.payroll_lines FOR EACH ROW EXECUTE FUNCTION app_private.payroll_lines_delete_guard();

-- سداد السلفة نقداً: سند قبض بسلسلة القبض، ويسترد الأقدم أولاً
CREATE TABLE app.advance_repayments (
  company_id   uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id           uuid NOT NULL,
  employee_id  uuid NOT NULL,
  branch_id    uuid NOT NULL,
  treasury_id  uuid NOT NULL,
  amount       numeric(18,3) NOT NULL CHECK (amount > 0),
  repaid_at    date NOT NULL,
  reference    text CHECK (reference IS NULL OR char_length(reference) BETWEEN 1 AND 80),
  year         smallint NOT NULL CHECK (year BETWEEN 2000 AND 2199),
  no           bigint NOT NULL CHECK (no > 0),
  entry_id     uuid NOT NULL,
  created_by   uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  operation_id uuid NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  FOREIGN KEY (company_id, employee_id) REFERENCES app.parties (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, treasury_id) REFERENCES app.treasuries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, entry_id) REFERENCES app.journal_entries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX advance_repayments_employee_idx ON app.advance_repayments (company_id, employee_id, repaid_at);
CREATE INDEX advance_repayments_branch_idx ON app.advance_repayments (company_id, branch_id);
CREATE INDEX advance_repayments_treasury_idx ON app.advance_repayments (company_id, treasury_id);
CREATE INDEX advance_repayments_entry_idx ON app.advance_repayments (company_id, entry_id);
CREATE INDEX advance_repayments_created_by_idx ON app.advance_repayments (created_by);
CREATE TRIGGER t40_no_update BEFORE UPDATE ON app.advance_repayments FOR EACH ROW EXECUTE FUNCTION app_private.forbid_update();
CREATE TRIGGER t40_keep BEFORE DELETE ON app.advance_repayments FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['treasury_exchanges', 'advance_repayments'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON app.%I FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()))', t);
  END LOOP;
END $$;

-- التحويل: العملة الواحدة بسبب واضح، والرقم قبل القيد ---------------------------------------
CREATE OR REPLACE FUNCTION app_private.do_treasury_transfer(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v uuid := app_private.new_id();
  f app.treasuries;
  t app.treasuries;
  v_amt numeric(18,3);
  v_entry uuid;
  v_date date := app_private.op_date(p_op);
  v_ref text := nullif(btrim(coalesce(p ->> 'reference', '')), '');
  v_value date;
  v_no bigint;
BEGIN
  f := app_private.treasury_of((p ->> 'from')::uuid, 'from');
  PERFORM app_private.require('treasury.transfer', f.branch_id);
  t := app_private.treasury_of((p ->> 'to')::uuid, 'to');
  IF t.id = f.id THEN
    PERFORM app_private.invalid('to');
  END IF;
  IF t.currency <> f.currency THEN
    PERFORM app_private.invalid_why('to', 'CURRENCY_MISMATCH', NULL);
  END IF;
  v_amt := app_private.parse_amount(p -> 'amount', 'amount');
  IF v_amt <= 0 THEN
    PERFORM app_private.invalid('amount');
  END IF;
  IF v_ref IS NOT NULL AND char_length(v_ref) > 80 THEN
    PERFORM app_private.invalid('reference');
  END IF;
  IF p ? 'value_date' THEN
    v_value := app_private.date_arg(p ->> 'value_date', 'value_date');
  END IF;
  v_no := app_private.next_document_no(f.branch_id, 'treasury_transfer', extract(year FROM v_date)::int);
  v_entry := app_private.ledger_post(p_op, 'treasury_transfer_out', 'treasury_transfer', v, v_date, f.branch_id,
    jsonb_build_object('amount', v_amt), '{}', app_private.subledger_context(f.id, t.id, NULL));
  INSERT INTO app.treasury_transfers (company_id, id, from_treasury_id, to_treasury_id, amount, sent_by, sent_entry_id, reference, value_date, year, no)
  VALUES (c, v, f.id, t.id, v_amt, app.user_id(), v_entry, v_ref, v_value, extract(year FROM v_date)::smallint, v_no);
  PERFORM app_private.record_company_event(c, app.user_id(), 'treasury_transfer_sent', v);
  RETURN app_private.res('treasury_transfer', v, 1);
END $$;

-- إلغاء المرسل أو رفض المستلم: التحويل في الطريق فقط؛ يُعكس قيد الإرسال فيعود المبلغ للخزينة المرسلة.
CREATE FUNCTION app_private.close_transfer(p_op uuid, p jsonb, p_kind text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  tr app.treasury_transfers;
  f app.treasuries;
  t app.treasuries;
  v_reason text := btrim(coalesce(p ->> 'reason', ''));
  v_rev uuid;
  v_ver integer;
BEGIN
  BEGIN
    SELECT * INTO tr FROM app.treasury_transfers x WHERE x.company_id = c AND x.id = (p ->> 'transfer')::uuid FOR UPDATE;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('transfer');
  END;
  IF tr.id IS NULL THEN
    PERFORM app_private.require_any(CASE p_kind WHEN 'cancel' THEN 'treasury.transfer' ELSE 'treasury.count' END);
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO f FROM app.treasuries x WHERE x.company_id = c AND x.id = tr.from_treasury_id;
  SELECT * INTO t FROM app.treasuries x WHERE x.company_id = c AND x.id = tr.to_treasury_id;
  IF p_kind = 'cancel' THEN
    PERFORM app_private.require('treasury.transfer', f.branch_id);
  ELSE
    PERFORM app_private.require('treasury.count', t.branch_id);
    IF tr.sent_by = app.user_id() THEN
      RAISE EXCEPTION 'separation of duties: treasury.transfer x treasury.count' USING ERRCODE = 'QDSOD';
    END IF;
  END IF;
  IF tr.status <> 'sent' THEN
    RAISE EXCEPTION 'transfer is %', tr.status USING ERRCODE = 'QDSTA', DETAIL = CASE tr.status WHEN 'received' THEN 'TRANSFER_RECEIVED' ELSE 'TRANSFER_CLOSED' END;
  END IF;
  IF char_length(v_reason) NOT BETWEEN 3 AND 300 THEN
    PERFORM app_private.invalid('reason');
  END IF;
  v_rev := app_private.ledger_reverse(p_op, tr.sent_entry_id, app_private.op_date(p_op), v_reason, 'treasury_transfer', tr.id);
  UPDATE app.treasury_transfers x SET status = CASE p_kind WHEN 'cancel' THEN 'cancelled' ELSE 'rejected' END,
    closed_by = app.user_id(), closed_at = now(), close_reason = v_reason, close_entry_id = v_rev
  WHERE x.company_id = c AND x.id = tr.id RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), CASE p_kind WHEN 'cancel' THEN 'treasury_transfer_cancelled' ELSE 'treasury_transfer_rejected' END, tr.id);
  RETURN app_private.res('treasury_transfer', tr.id, v_ver);
END $$;

CREATE FUNCTION app_private.do_treasury_cancel_transfer(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE sql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$ SELECT app_private.close_transfer(p_op, p, 'cancel') $$;
CREATE FUNCTION app_private.do_treasury_reject_transfer(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE sql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$ SELECT app_private.close_transfer(p_op, p, 'reject') $$;

-- صرف العملة (E3): خزينتان في فرع واحد بعملتين. السعر الضمني يُقارن بسعري تاريخ المستند بحد انحراف السياسة.
CREATE FUNCTION app_private.do_treasury_exchange(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v uuid := app_private.new_id();
  f app.treasuries;
  t app.treasuries;
  v_from numeric(18,3);
  v_to numeric(18,3);
  v_date date;
  v_at text;
  v_ref text := nullif(btrim(coalesce(p ->> 'reference', '')), '');
  v_value date;
  v_base text;
  v_rf numeric;
  v_rt numeric;
  v_dev numeric;
  v_gate jsonb;
  v_no bigint;
  v_out uuid;
  v_in uuid;
  v_diff_entry uuid;
  v_bo numeric(18,3);
  v_bi numeric(18,3);
BEGIN
  BEGIN
    f := app_private.treasury_of((p ->> 'from')::uuid, 'from');
    t := app_private.treasury_of((p ->> 'to')::uuid, 'to');
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('payload');
  END;
  PERFORM app_private.require('treasury.transfer', f.branch_id);
  IF t.branch_id <> f.branch_id OR t.id = f.id THEN
    PERFORM app_private.invalid_why('to', 'TREASURY_BRANCH', NULL);
  END IF;
  IF t.currency = f.currency THEN
    PERFORM app_private.invalid_why('to', 'SAME_CURRENCY', NULL);
  END IF;
  v_from := app_private.parse_amount(p -> 'amount_from', 'amount_from');
  v_to := app_private.parse_amount(p -> 'amount_to', 'amount_to');
  IF v_from <= 0 THEN
    PERFORM app_private.invalid('amount_from');
  END IF;
  IF v_to <= 0 THEN
    PERFORM app_private.invalid('amount_to');
  END IF;
  v_date := CASE WHEN p ? 'date' THEN app_private.date_arg(p ->> 'date', 'date') ELSE app_private.op_date(p_op) END;
  IF v_ref IS NOT NULL AND char_length(v_ref) > 80 THEN
    PERFORM app_private.invalid('reference');
  END IF;
  IF p ? 'value_date' THEN
    v_value := app_private.date_arg(p ->> 'value_date', 'value_date');
  END IF;
  v_at := app_private.doc_rate_at(v_date);
  SELECT x.base_currency INTO v_base FROM app.companies x WHERE x.id = c;
  v_rf := (app_private.fx_rate(c, f.currency, v_at::timestamptz)).rate;
  v_rt := (app_private.fx_rate(c, t.currency, v_at::timestamptz)).rate;
  -- السعر الضمني (كم من عملة المصدر لكل وحدة من الهدف) مقابل المرجع rt / rf
  v_dev := abs((v_from / v_to) / (v_rt / v_rf) - 1) * 100;
  IF v_dev > coalesce((SELECT min(x.max_deviation_pct) FROM app.fx_rate_policies x WHERE x.company_id = c AND x.currency IN (f.currency, t.currency) AND x.currency <> v_base), 100) THEN
    PERFORM app_private.invalid_why('amount_to', 'FX_DEVIATION', NULL);
  END IF;
  v_gate := app_private.approval_gate(p_op, 'treasury.exchange', p, app_private.base_value(v_from, f.currency, v_date), f.branch_id, NULL);
  IF v_gate IS NOT NULL THEN
    RETURN v_gate;
  END IF;
  v_no := app_private.next_document_no(f.branch_id, 'exchange', extract(year FROM v_date)::int);
  v_out := app_private.ledger_post(p_op, 'treasury_exchange_out', 'treasury_exchange', v, v_date, f.branch_id, jsonb_build_object('amount', v_from), '{}',
    app_private.subledger_context(f.id, f.id, NULL) || jsonb_build_object('rate_at', v_at));
  v_in := app_private.ledger_post(p_op, 'treasury_exchange_in', 'treasury_exchange', v, v_date, f.branch_id, jsonb_build_object('amount', v_to), '{}',
    app_private.subledger_context(t.id, t.id, NULL) || jsonb_build_object('rate_at', v_at));
  SELECT sum(greatest(l.amount, 0)) INTO v_bo FROM app.journal_lines l WHERE l.company_id = c AND l.entry_id = v_out;
  SELECT sum(greatest(l.amount, 0)) INTO v_bi FROM app.journal_lines l WHERE l.company_id = c AND l.entry_id = v_in;
  IF v_bi <> v_bo THEN
    v_diff_entry := app_private.ledger_post(p_op, 'treasury_exchange_diff', 'treasury_exchange', v, v_date, f.branch_id,
      jsonb_build_object('amount', abs(v_bi - v_bo)), jsonb_build_object('direction', CASE WHEN v_bi > v_bo THEN 'gain' ELSE 'loss' END),
      app_private.subledger_context(t.id, t.id, NULL) || jsonb_build_object('currency', v_base, 'revaluation', true));
  END IF;
  INSERT INTO app.treasury_exchanges (company_id, id, branch_id, exchange_date, from_treasury_id, to_treasury_id, amount_from, amount_to, base_from, base_to,
    reference, value_date, year, no, out_entry_id, in_entry_id, diff_entry_id, created_by, operation_id)
  VALUES (c, v, f.branch_id, v_date, f.id, t.id, v_from, v_to, v_bo, v_bi, v_ref, v_value, extract(year FROM v_date)::smallint, v_no,
    v_out, v_in, v_diff_entry, app.user_id(), p_op);
  PERFORM app_private.record_company_event(c, app.user_id(), 'treasury_exchange_posted', v);
  RETURN app_private.res('treasury_exchange', v, 1);
END $$;

CREATE FUNCTION app_private.do_treasury_exchange_mfa(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.require_second_factor();
  RETURN app_private.do_treasury_exchange(p_op, p, p_expected);
END $$;

-- الخزينة: الحساب اختياري؛ بدونه يُنشأ حساب ترحيل مراقب تحت مجموعة حساب الخزينة الافتراضي، بعملتها إن كانت أجنبية.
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
  v_base text;
  v_parent uuid;
  v_role text;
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
  SELECT x.base_currency INTO v_base FROM app.companies x WHERE x.id = c;
  v_cur := coalesce(p ->> 'currency', v_base);
  IF v_cur !~ '^[A-Z]{3}$' THEN
    PERFORM app_private.invalid('currency');
  END IF;
  IF v_acc IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM app.accounts a WHERE a.company_id = c AND a.id = v_acc AND a.is_posting AND a.status = 'active' AND a.control_kind = 'treasury') THEN
      PERFORM app_private.invalid('account');
    END IF;
    IF EXISTS (SELECT 1 FROM app.accounts a WHERE a.company_id = c AND a.id = v_acc AND a.currency IS NOT NULL AND a.currency <> v_cur) THEN
      PERFORM app_private.invalid('currency');
    END IF;
  END IF;
  IF v_reg IS NOT NULL AND EXISTS (SELECT 1 FROM app.treasuries t WHERE t.company_id = c AND t.register_id = v_reg) THEN
    RAISE EXCEPTION 'register already has a drawer' USING ERRCODE = 'QDSTA', DETAIL = 'DRAWER_EXISTS';
  END IF;
  IF v_acc IS NULL THEN
    SELECT r.key INTO v_role FROM app.posting_roles r WHERE r.account_from_treasury AND r.status = 'active' ORDER BY r.key LIMIT 1;
    SELECT a.parent_id INTO v_parent FROM app.accounts a
    WHERE a.company_id = c AND a.id = app_private.resolve_account(c, v_role, app_private.op_date(p_op), v_branch);
    IF v_parent IS NULL THEN
      PERFORM app_private.invalid_why('account', 'ACCOUNT_MISSING', NULL);
    END IF;
    v_acc := app_private.new_id();
    INSERT INTO app.accounts (company_id, id, name, type, parent_id, is_posting, control_kind, currency)
    SELECT c, v_acc, btrim(p ->> 'name'), pa.type, pa.id, true, 'treasury', CASE WHEN v_cur <> v_base THEN v_cur END
    FROM app.accounts pa WHERE pa.company_id = c AND pa.id = v_parent;
    PERFORM app_private.record_company_event(c, app.user_id(), 'account_created', v_acc);
  END IF;
  INSERT INTO app.treasuries (company_id, id, kind, name, branch_id, register_id, account_id, currency)
  VALUES (c, v, v_kind, btrim(p ->> 'name'), v_branch, v_reg, v_acc, v_cur);
  IF v_kind IN ('drawer', 'safe') THEN
    INSERT INTO app.treasury_balances (company_id, treasury_id) VALUES (c, v);
  END IF;
  PERFORM app_private.record_company_event(c, app.user_id(), 'treasury_created', v);
  RETURN app_private.res('treasury', v, 1);
END $$;

-- المصروف: الحساب المختار يحل محل حساب دوره، ومعه مركز التكلفة والأبعاد --------------------------
CREATE OR REPLACE FUNCTION app_private.expense_values(p jsonb) RETURNS app.expenses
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
    e.cost_center_id := (p ->> 'cost_center')::uuid;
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
  IF p ? 'account' AND p -> 'account' <> 'null'::jsonb THEN
    e.account_id := app_private.override_account(p ->> 'account', e.role);
  END IF;
  IF e.cost_center_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.cost_centers x WHERE x.company_id = c AND x.id = e.cost_center_id AND x.status = 'active') THEN
    PERFORM app_private.invalid('cost_center');
  END IF;
  IF p ? 'dimensions' AND p -> 'dimensions' NOT IN ('null'::jsonb, '{}'::jsonb) THEN
    IF jsonb_typeof(p -> 'dimensions') <> 'object' THEN
      PERFORM app_private.invalid('dimensions');
    END IF;
    e.dimensions := p -> 'dimensions';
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

CREATE OR REPLACE FUNCTION app_private.expense_payload(e app.expenses) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT jsonb_build_object('expense', e.id, 'branch', e.branch_id, 'date', e.expense_date, 'role', e.role, 'net', e.net, 'tax', e.tax,
    'settlement', e.settlement, 'treasury', e.treasury_id, 'party', e.party_id, 'description', e.description)
    || jsonb_strip_nulls(jsonb_build_object('account', e.account_id, 'cost_center', e.cost_center_id, 'dimensions', e.dimensions))
$$;

CREATE OR REPLACE FUNCTION app_private.expense_post(p_op uuid, p_expense uuid) RETURNS integer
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
  IF e.account_id IS NOT NULL THEN
    v_ctx := v_ctx || jsonb_build_object('accounts', jsonb_build_object(e.role, e.account_id));
  END IF;
  IF e.cost_center_id IS NOT NULL THEN
    v_ctx := v_ctx || jsonb_build_object('cost_center', e.cost_center_id);
  END IF;
  IF e.dimensions IS NOT NULL THEN
    v_ctx := v_ctx || jsonb_build_object('dimensions', e.dimensions);
  END IF;
  v_entry := app_private.ledger_post(p_op, 'expense', 'expense', e.id, e.expense_date, e.branch_id,
    jsonb_build_object('net', e.net, 'tax', e.tax, 'total', e.total), jsonb_build_object('settlement', e.settlement), v_ctx);
  UPDATE app.expenses x SET status = 'posted', entry_id = v_entry WHERE x.company_id = c AND x.id = e.id RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'expense_posted', e.id);
  RETURN v_ver;
END $$;

-- إدراج المصروف بحقوله الجديدة (create يُعاد كما هو مع الأعمدة الثلاثة)
CREATE OR REPLACE FUNCTION app_private.do_expenses_create(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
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
  INSERT INTO app.expenses (company_id, id, branch_id, expense_date, role, net, tax, total, settlement, party_id, treasury_id, description, year, no, created_by,
    account_id, cost_center_id, dimensions)
  VALUES (c, v, e.branch_id, e.expense_date, e.role, e.net, e.tax, e.total, e.settlement, e.party_id, e.treasury_id, e.description,
    extract(year FROM e.expense_date)::smallint, app_private.next_document_no(e.branch_id, 'expense', extract(year FROM e.expense_date)::int), app.user_id(),
    e.account_id, e.cost_center_id, e.dimensions);
  PERFORM app_private.record_company_event(c, app.user_id(), 'expense_created', v);
  SELECT * INTO e FROM app.expenses x WHERE x.company_id = c AND x.id = v;
  v_gate := app_private.approval_gate(p_op, 'expenses.create', app_private.expense_payload(e), e.total, e.branch_id, e.id);
  IF v_gate IS NOT NULL THEN
    RETURN v_gate;
  END IF;
  RETURN app_private.res('expense', v, app_private.expense_post(p_op, v));
END $$;

CREATE OR REPLACE FUNCTION app_private.do_expenses_update(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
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
  -- تغيير الدور بلا حساب جديد يُسقط الحساب المختار للدور القديم
  IF p ? 'role' AND NOT (p ? 'account') THEN
    v_merged := v_merged - 'account';
  END IF;
  n := app_private.expense_values(jsonb_strip_nulls(v_merged));
  UPDATE app.expenses x SET expense_date = n.expense_date, role = n.role, net = n.net, tax = n.tax, total = n.total, settlement = n.settlement,
    party_id = n.party_id, treasury_id = n.treasury_id, description = n.description, account_id = n.account_id, cost_center_id = n.cost_center_id,
    dimensions = n.dimensions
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

-- عكس المصروف المرحّل (E2): الآجل يُفك تخصيصه أولاً فتعود فاتورة المورد كما كانت قبل أي سداد.
CREATE FUNCTION app_private.do_expenses_reverse(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  e app.expenses;
  v_reason text := btrim(coalesce(p ->> 'reason', ''));
  v_date date;
  v_items uuid[];
  v_rev uuid;
  v_ver integer;
BEGIN
  BEGIN
    SELECT * INTO e FROM app.expenses x WHERE x.company_id = c AND x.id = (p ->> 'expense')::uuid FOR UPDATE;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('expense');
  END;
  IF e.id IS NULL THEN
    PERFORM app_private.require_any('expenses.create');
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.require('expenses.create', e.branch_id);
  IF e.status <> 'posted' THEN
    RAISE EXCEPTION 'expense is %', e.status USING ERRCODE = 'QDSTA', DETAIL = CASE e.status WHEN 'reversed' THEN 'ALREADY_REVERSED' ELSE 'EXPENSE_NOT_POSTED' END;
  END IF;
  IF char_length(v_reason) NOT BETWEEN 3 AND 300 THEN
    PERFORM app_private.invalid('reason');
  END IF;
  v_date := CASE WHEN p ? 'date' THEN app_private.date_arg(p ->> 'date', 'date') ELSE app_private.op_date(p_op) END;
  IF v_date < e.expense_date THEN
    PERFORM app_private.invalid_why('date', 'BEFORE_DOCUMENT', NULL);
  END IF;
  SELECT array_agg(o.id) INTO v_items FROM app.open_items o WHERE o.company_id = c AND o.entry_id = e.entry_id;
  PERFORM app_private.unreconcile(p_op, coalesce(v_items, '{}'), v_date, v_reason);
  v_rev := app_private.ledger_reverse(p_op, e.entry_id, v_date, v_reason, 'expense', e.id);
  UPDATE app.expenses x SET status = 'reversed', reversed_by = app.user_id(), reversed_at = now(), reversal_reason = v_reason, reversal_entry_id = v_rev
  WHERE x.company_id = c AND x.id = e.id RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'expense_reversed', e.id);
  RETURN app_private.res('expense', e.id, v_ver);
END $$;

CREATE FUNCTION app_private.do_expenses_reverse_mfa(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.require_second_factor();
  RETURN app_private.do_expenses_reverse(p_op, p, p_expected);
END $$;

-- السلف: الرقم قبل القيد --------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.do_advances_grant(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v uuid := app_private.new_id();
  v_emp uuid;
  v_amt numeric(18,3);
  v_date date;
  t app.treasuries;
  v_entry uuid;
  v_no bigint;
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
  v_no := app_private.next_document_no(t.branch_id, 'advance', extract(year FROM v_date)::int);
  v_entry := app_private.ledger_post(p_op, 'advance_granted', 'employee_advance', v, v_date, t.branch_id, jsonb_build_object('amount', v_amt), '{}',
    app_private.subledger_context(t.id, NULL, NULL));
  INSERT INTO app.employee_advances (company_id, id, employee_id, amount, granted_at, treasury_id, entry_id, year, no)
  VALUES (c, v, v_emp, v_amt, v_date, t.id, v_entry, extract(year FROM v_date)::smallint, v_no);
  PERFORM app_private.record_company_event(c, app.user_id(), 'advance_granted', v);
  RETURN app_private.res('employee_advance', v, 1);
END $$;

-- سداد السلفة نقداً خارج المسير: لا يتجاوز المتاح (المتبقي ناقص المحجوز في مسيرات لم تُصرف)
CREATE FUNCTION app_private.do_advances_repay(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v uuid := app_private.new_id();
  v_emp uuid;
  v_amt numeric(18,3);
  v_date date;
  v_ref text := nullif(btrim(coalesce(p ->> 'reference', '')), '');
  t app.treasuries;
  a record;
  v_left numeric(18,3);
  v_take numeric(18,3);
  v_no bigint;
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
  IF v_ref IS NOT NULL AND char_length(v_ref) > 80 THEN
    PERFORM app_private.invalid('reference');
  END IF;
  PERFORM 1 FROM app.employee_advances x WHERE x.company_id = c AND x.employee_id = v_emp ORDER BY x.id FOR UPDATE;
  IF v_amt > app_private.advance_available(v_emp) THEN
    PERFORM app_private.invalid_why('amount', 'EXCEEDS_ADVANCE', NULL);
  END IF;
  v_left := v_amt;
  FOR a IN SELECT x.id, x.amount - x.recovered AS open FROM app.employee_advances x
           WHERE x.company_id = c AND x.employee_id = v_emp AND x.recovered < x.amount ORDER BY x.granted_at, x.id LOOP
    EXIT WHEN v_left = 0;
    v_take := least(v_left, a.open);
    UPDATE app.employee_advances x SET recovered = x.recovered + v_take WHERE x.company_id = c AND x.id = a.id;
    v_left := v_left - v_take;
  END LOOP;
  v_no := app_private.next_document_no(t.branch_id, 'receipt', extract(year FROM v_date)::int);
  v_entry := app_private.ledger_post(p_op, 'advance_repaid', 'advance_repayment', v, v_date, t.branch_id, jsonb_build_object('amount', v_amt), '{}',
    app_private.subledger_context(t.id, NULL, NULL));
  INSERT INTO app.advance_repayments (company_id, id, employee_id, branch_id, treasury_id, amount, repaid_at, reference, year, no, entry_id, created_by, operation_id)
  VALUES (c, v, v_emp, t.branch_id, t.id, v_amt, v_date, v_ref, extract(year FROM v_date)::smallint, v_no, v_entry, app.user_id(), p_op);
  PERFORM app_private.record_company_event(c, app.user_id(), 'advance_repaid', v);
  RETURN app_private.res('advance_repayment', v, 1);
END $$;

-- المسير: إلغاء الاعتماد قبل الصرف (عكس قيد الاستحقاق ويعود مسودة)، وإلغاء المسودة (تُحذف سطورها فيُعاد إعداد الشهر)
CREATE FUNCTION app_private.do_payroll_unapprove(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  run app.payroll_runs;
  v_reason text := btrim(coalesce(p ->> 'reason', ''));
  v_ver integer;
BEGIN
  PERFORM app_private.require('payroll.approve');
  BEGIN
    SELECT * INTO run FROM app.payroll_runs x WHERE x.company_id = c AND x.id = (p ->> 'run')::uuid FOR UPDATE;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('run');
  END;
  IF run.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF run.status <> 'approved' THEN
    RAISE EXCEPTION 'payroll run is %', run.status USING ERRCODE = 'QDSTA', DETAIL = CASE run.status WHEN 'paid' THEN 'RUN_PAID' ELSE 'RUN_NOT_APPROVED' END;
  END IF;
  IF char_length(v_reason) NOT BETWEEN 3 AND 300 THEN
    PERFORM app_private.invalid('reason');
  END IF;
  PERFORM app_private.ledger_reverse(p_op, run.accrual_entry_id, app_private.op_date(p_op), v_reason, 'payroll_run', run.id);
  UPDATE app.payroll_runs x SET status = 'draft', approved_by = NULL, accrual_entry_id = NULL,
    unapproved_by = app.user_id(), unapproved_at = now(), unapprove_reason = v_reason
  WHERE x.company_id = c AND x.id = run.id RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'payroll_unapproved', run.id);
  RETURN app_private.res('payroll_run', run.id, v_ver);
END $$;

CREATE FUNCTION app_private.do_payroll_unapprove_mfa(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.require_second_factor();
  RETURN app_private.do_payroll_unapprove(p_op, p, p_expected);
END $$;

CREATE FUNCTION app_private.do_payroll_cancel(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  run app.payroll_runs;
  v_reason text := btrim(coalesce(p ->> 'reason', ''));
  v_ver integer;
BEGIN
  PERFORM app_private.require('payroll.manage');
  BEGIN
    SELECT * INTO run FROM app.payroll_runs x WHERE x.company_id = c AND x.id = (p ->> 'run')::uuid FOR UPDATE;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('run');
  END;
  IF run.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF run.status <> 'draft' THEN
    RAISE EXCEPTION 'payroll run is %', run.status USING ERRCODE = 'QDSTA', DETAIL = 'RUN_NOT_DRAFT';
  END IF;
  IF char_length(v_reason) NOT BETWEEN 3 AND 300 THEN
    PERFORM app_private.invalid('reason');
  END IF;
  DELETE FROM app.payroll_lines x WHERE x.company_id = c AND x.run_id = run.id;
  UPDATE app.payroll_runs x SET status = 'cancelled', cancelled_by = app.user_id(), cancel_reason = v_reason
  WHERE x.company_id = c AND x.id = run.id RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'payroll_cancelled', run.id);
  RETURN app_private.res('payroll_run', run.id, v_ver);
END $$;

-- الموافقات: عمليتا الجزء ب
CREATE OR REPLACE FUNCTION app_private.do_approvals_set_policy(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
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
  IF v_operation IS NULL OR v_operation NOT IN ('journal.post', 'journal.reverse', 'receivables.write_off', 'periods.reopen', 'payroll.approve', 'expenses.create',
                                                'payments.disburse', 'treasury.exchange') THEN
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

-- أغلفة الرمز الثنائي للأوامر القائمة (B-5)
CREATE FUNCTION app_private.do_fx_approve_mfa(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.require_second_factor();
  RETURN app_private.do_fx_approve(p_op, p, p_expected);
END $$;
CREATE FUNCTION app_private.do_payroll_approve_mfa(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.require_second_factor();
  RETURN app_private.do_payroll_approve(p_op, p, p_expected);
END $$;
CREATE FUNCTION app_private.do_payroll_pay_mfa(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.require_second_factor();
  RETURN app_private.do_payroll_pay(p_op, p, p_expected);
END $$;
CREATE FUNCTION app_private.do_advances_grant_mfa(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.require_second_factor();
  RETURN app_private.do_advances_grant(p_op, p, p_expected);
END $$;
CREATE FUNCTION app_private.do_approvals_set_policy_mfa(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.require_second_factor();
  RETURN app_private.do_approvals_set_policy(p_op, p, p_expected);
END $$;

-- أنواع الأوامر ------------------------------------------------------------------------------
ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
DO $$
DECLARE n integer;
BEGIN
  UPDATE app.command_types SET handler = handler || '_mfa'
  WHERE type IN ('fx.approve', 'payroll.approve', 'payroll.pay', 'advances.grant', 'approvals.set_policy') AND version = 1 AND handler NOT LIKE '%\_mfa';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 5 THEN
    RAISE EXCEPTION 'expected 5 handlers, got %', n;
  END IF;
END $$;
UPDATE app.command_types SET payload_keys = '{from,to,amount,reference,value_date}' WHERE type = 'treasury.transfer' AND version = 1;
UPDATE app.command_types SET payload_keys = '{branch,date,role,net,tax,settlement,treasury,party,description,account,cost_center,dimensions}'
WHERE type = 'expenses.create' AND version = 1;
UPDATE app.command_types SET payload_keys = '{expense,date,role,net,tax,settlement,treasury,party,description,account,cost_center,dimensions}'
WHERE type = 'expenses.update' AND version = 1;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('treasury.cancel_transfer', 1, 'company', 'do_treasury_cancel_transfer', NULL, 'entity', 'high', true, false, false, 1, '{transfer,reason}', true, NULL, NULL, '{}'),
  ('treasury.reject_transfer', 1, 'company', 'do_treasury_reject_transfer', NULL, 'entity', 'high', true, false, false, 1, '{transfer,reason}', true, NULL, NULL, '{}'),
  ('treasury.exchange', 1, 'company', 'do_treasury_exchange_mfa', 'treasury.transfer', 'payload', 'high', false, false, false, 1,
   '{from,to,amount_from,amount_to,date,reference,value_date}', true, NULL, NULL, '{}'),
  ('expenses.reverse', 1, 'company', 'do_expenses_reverse_mfa', 'expenses.create', 'entity', 'high', true, false, false, 1, '{expense,reason,date}', true, NULL, NULL, '{}'),
  ('advances.repay', 1, 'company', 'do_advances_repay', 'payroll.manage', 'company', 'high', false, false, false, 1, '{employee,amount,treasury,date,reference}', true, NULL, NULL, '{}'),
  ('payroll.unapprove', 1, 'company', 'do_payroll_unapprove_mfa', 'payroll.approve', 'entity', 'high', true, false, false, 1, '{run,reason}', true, NULL, NULL, '{}'),
  ('payroll.cancel', 1, 'company', 'do_payroll_cancel', 'payroll.manage', 'entity', 'normal', true, false, false, 1, '{run,reason}', true, NULL, NULL, '{}');
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;
