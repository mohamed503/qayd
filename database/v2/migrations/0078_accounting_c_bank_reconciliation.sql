-- R6-3 الجزء ج (2/2): تسوية المصرف الأساسية (C-10).
-- كشف المصرف يُدخل يدوياً أو يُستورد CSV، ويُطابَق سطراً بسطور (أو سطوراً بسطور) مع حركات الخزينة المصرفية في الدفتر، ثم تُنهى بالرمز.
-- حركات الدفتر المعروضة: كل حركة على حساب الخزينة تاريخها من بداية أول تسوية للخزينة حتى نهاية هذا الكشف ولم تُطابَق في تسوية سابقة
-- (المعلّق من الكشوف السابقة ينتقل). العملة: الخزائن المصرفية بعملة الشركة فقط في هذه المرحلة (تعديل المالك 3)، والأجنبية تُرفض بسبب واضح.
-- القيد المطابَق في تسوية لا يُعكس قبل فك مطابقته (أو إعادة فتح التسوية المنتهية).
SET LOCAL ROLE qayd_owner;

CREATE TABLE app.bank_reconciliations (
  company_id      uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id              uuid NOT NULL,
  treasury_id     uuid NOT NULL,
  status          text NOT NULL CHECK (status IN ('draft', 'finished')),
  statement_from  date NOT NULL,
  statement_to    date NOT NULL,
  opening_balance numeric(18,3) NOT NULL,
  closing_balance numeric(18,3) NOT NULL,
  finished_by     uuid,
  finished_at     timestamptz,
  reopen_reason   text CHECK (reopen_reason IS NULL OR char_length(reopen_reason) BETWEEN 3 AND 300),
  created_by      uuid NOT NULL,
  updated_by      uuid NOT NULL,
  version         integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  CHECK (statement_from <= statement_to),
  CHECK ((status = 'finished') = (finished_at IS NOT NULL AND finished_by IS NOT NULL)),
  FOREIGN KEY (company_id, treasury_id) REFERENCES app.treasuries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX bank_reconciliations_draft_key ON app.bank_reconciliations (company_id, treasury_id) WHERE status = 'draft';
CREATE INDEX bank_reconciliations_treasury_idx ON app.bank_reconciliations (company_id, treasury_id, statement_to);
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.bank_reconciliations FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.bank_reconciliations FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'treasury_id', 'created_by', 'created_at');
ALTER TABLE app.bank_reconciliations ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.bank_reconciliations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.bank_reconciliations FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

-- المطابقة: مجموعة من سطور الكشف وسطور الدفتر بمجموع واحد
CREATE TABLE app.bank_matches (
  company_id        uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id                uuid NOT NULL,
  reconciliation_id uuid NOT NULL,
  amount            numeric(18,3) NOT NULL,
  auto              boolean NOT NULL DEFAULT false,
  created_by        uuid NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  FOREIGN KEY (company_id, reconciliation_id) REFERENCES app.bank_reconciliations (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX bank_matches_rec_idx ON app.bank_matches (company_id, reconciliation_id);

CREATE TABLE app.bank_statement_lines (
  company_id        uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id                uuid NOT NULL,
  reconciliation_id uuid NOT NULL,
  treasury_id       uuid NOT NULL,
  txn_date          date NOT NULL,
  description       text CHECK (description IS NULL OR char_length(description) BETWEEN 1 AND 200),
  reference         text CHECK (reference IS NULL OR char_length(reference) BETWEEN 1 AND 60),
  amount            numeric(18,3) NOT NULL CHECK (amount <> 0),
  source            text NOT NULL CHECK (source IN ('import', 'manual')),
  possible_duplicate boolean NOT NULL DEFAULT false,
  included          boolean NOT NULL DEFAULT true,
  match_id          uuid,
  created_by        uuid NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  CHECK (included OR match_id IS NULL),
  FOREIGN KEY (company_id, reconciliation_id) REFERENCES app.bank_reconciliations (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, treasury_id) REFERENCES app.treasuries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, match_id) REFERENCES app.bank_matches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX bank_statement_lines_rec_idx ON app.bank_statement_lines (company_id, reconciliation_id, txn_date);
CREATE INDEX bank_statement_lines_ref_idx ON app.bank_statement_lines (company_id, treasury_id, lower(reference)) WHERE reference IS NOT NULL;
CREATE INDEX bank_statement_lines_day_idx ON app.bank_statement_lines (company_id, treasury_id, txn_date, amount);
CREATE INDEX bank_statement_lines_match_idx ON app.bank_statement_lines (company_id, match_id) WHERE match_id IS NOT NULL;

-- سطر الدفتر يُطابَق مرة واحدة في حياته
CREATE TABLE app.bank_match_lines (
  company_id        uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  match_id          uuid NOT NULL,
  journal_line_id   uuid NOT NULL,
  reconciliation_id uuid NOT NULL,
  amount            numeric(18,3) NOT NULL,
  PRIMARY KEY (company_id, journal_line_id),
  FOREIGN KEY (company_id, match_id) REFERENCES app.bank_matches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, journal_line_id) REFERENCES app.journal_lines (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, reconciliation_id) REFERENCES app.bank_reconciliations (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX bank_match_lines_match_idx ON app.bank_match_lines (company_id, match_id);
CREATE INDEX bank_match_lines_rec_idx ON app.bank_match_lines (company_id, reconciliation_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['bank_matches', 'bank_statement_lines', 'bank_match_lines'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON app.%I FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()))', t);
  END LOOP;
END $$;

-- الحماية ---------------------------------------------------------------------------------------
-- التسوية للتعديل: بنسختها، وفي فرع خزينتها لمن يملك bank.reconcile، ومسودة فقط (إلا ما يطلب المنتهية).
CREATE FUNCTION app_private.guard_bank_rec(p_rec uuid, p_version jsonb, p_status text DEFAULT 'draft') RETURNS app.bank_reconciliations
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  r app.bank_reconciliations;
  b uuid;
BEGIN
  SELECT * INTO r FROM app.bank_reconciliations x WHERE x.company_id = app.company_id() AND x.id = p_rec FOR UPDATE;
  SELECT t.branch_id INTO b FROM app.treasuries t WHERE t.company_id = r.company_id AND t.id = r.treasury_id;
  IF r.id IS NULL OR NOT app_private.can('bank.reconcile', b) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF jsonb_typeof(p_version) IS DISTINCT FROM 'number' OR (p_version::text)::numeric <> r.version THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = r.version::text;
  END IF;
  IF r.status <> p_status THEN
    RAISE EXCEPTION 'reconciliation state' USING ERRCODE = 'QDSTA', DETAIL = CASE WHEN r.status = 'finished' THEN 'BANK_FINISHED' ELSE 'BANK_NOT_FINISHED' END;
  END IF;
  RETURN r;
END $$;

CREATE FUNCTION app_private.bump_bank_rec(p_rec uuid) RETURNS integer
LANGUAGE sql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
  UPDATE app.bank_reconciliations x SET updated_by = app.user_id() WHERE x.company_id = app.company_id() AND x.id = p_rec RETURNING x.version
$$;

-- مبلغ موقّع غير صفري بثلاثة منازل
CREATE FUNCTION app_private.signed_money_arg(p jsonb, p_field text, p_line integer) RETURNS numeric
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF p IS NULL OR jsonb_typeof(p) <> 'number' OR (p::text)::numeric = 0 OR abs((p::text)::numeric) > 99999999999.999
     OR round((p::text)::numeric, 3) <> (p::text)::numeric THEN
    PERFORM app_private.invalid_why(p_field, 'BANK_AMOUNT', p_line);
  END IF;
  RETURN (p::text)::numeric;
END $$;

-- بداية تسويات الخزينة: من أول كشف لها. لا يُطابَق ما قبلها.
CREATE FUNCTION app_private.bank_cutoff(p_company uuid, p_treasury uuid) RETURNS date
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT min(r.statement_from) FROM app.bank_reconciliations r WHERE r.company_id = p_company AND r.treasury_id = p_treasury
$$;

-- حركات الدفتر التي تعرضها التسوية: حساب الخزينة، من بداية التسويات حتى نهاية الكشف، ولم تُطابَق في غيرها.
CREATE FUNCTION app_private.bank_book_lines(p_company uuid, p_rec uuid)
RETURNS TABLE (id uuid, entry_id uuid, line_no smallint, entry_date date, amount numeric(18,3), match_id uuid)
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT l.id, l.entry_id, l.line_no, l.entry_date, l.amount, ml.match_id
  FROM app.bank_reconciliations r
  JOIN app.treasuries t ON t.company_id = r.company_id AND t.id = r.treasury_id
  JOIN app.journal_lines l ON l.company_id = r.company_id AND l.treasury_id = t.id AND l.account_id = t.account_id AND l.book = 'main'
    AND l.entry_date >= app_private.bank_cutoff(r.company_id, r.treasury_id) AND l.entry_date <= r.statement_to
  LEFT JOIN app.bank_match_lines ml ON ml.company_id = l.company_id AND ml.journal_line_id = l.id
  WHERE r.company_id = p_company AND r.id = p_rec AND (ml.journal_line_id IS NULL OR ml.reconciliation_id = r.id)
$$;

-- ملخص التسوية. الرصيد المعدّل للمصرف = رصيد الكشف الختامي + إيداعات في الطريق + مدفوعات معلّقة (سالبة)؛
-- الرصيد المعدّل للدفتر = رصيد حساب الخزينة حتى نهاية الكشف + سطور الكشف غير المسجلة. الفرق بينهما يجب أن يكون صفراً للإنهاء.
CREATE FUNCTION app_private.bank_summary(p_company uuid, p_rec uuid,
  OUT book_balance numeric(18,3), OUT statement_total numeric(18,3), OUT statement_gap numeric(18,3),
  OUT outstanding_deposits numeric(18,3), OUT outstanding_payments numeric(18,3), OUT unrecorded_total numeric(18,3), OUT unrecorded_count integer,
  OUT adjusted_bank numeric(18,3), OUT adjusted_book numeric(18,3), OUT diff numeric(18,3), OUT opening_book numeric(18,3))
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE r app.bank_reconciliations;
BEGIN
  SELECT * INTO r FROM app.bank_reconciliations x WHERE x.company_id = p_company AND x.id = p_rec;
  SELECT coalesce(sum(l.amount) FILTER (WHERE l.entry_date <= r.statement_to), 0),
         coalesce(sum(l.amount) FILTER (WHERE l.entry_date < app_private.bank_cutoff(p_company, r.treasury_id)), 0)
    INTO book_balance, opening_book
  FROM app.treasuries t JOIN app.journal_lines l ON l.company_id = t.company_id AND l.treasury_id = t.id AND l.account_id = t.account_id AND l.book = 'main'
  WHERE t.company_id = p_company AND t.id = r.treasury_id;
  SELECT coalesce(sum(s.amount), 0), coalesce(sum(s.amount) FILTER (WHERE s.match_id IS NULL), 0), count(*) FILTER (WHERE s.match_id IS NULL)
    INTO statement_total, unrecorded_total, unrecorded_count
  FROM app.bank_statement_lines s WHERE s.company_id = p_company AND s.reconciliation_id = p_rec AND s.included;
  SELECT coalesce(sum(b.amount) FILTER (WHERE b.match_id IS NULL AND b.amount > 0), 0), coalesce(sum(b.amount) FILTER (WHERE b.match_id IS NULL AND b.amount < 0), 0)
    INTO outstanding_deposits, outstanding_payments
  FROM app_private.bank_book_lines(p_company, p_rec) b;
  statement_gap := r.opening_balance + statement_total - r.closing_balance;
  adjusted_bank := r.closing_balance + outstanding_deposits + outstanding_payments;
  adjusted_book := book_balance + unrecorded_total;
  diff := adjusted_book - adjusted_bank;
END $$;

-- معالجات الأوامر --------------------------------------------------------------------------------
-- البدء: خزينة مصرفية بعملة الشركة، ولا مسودة أخرى لها. الرصيد الافتتاحي من ختام آخر تسوية منتهية (يُدخل في أول تسوية فقط)،
-- وبداية الكشف بعد نهاية آخر تسوية.
CREATE FUNCTION app_private.do_bank_start(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  t app.treasuries;
  prev app.bank_reconciliations;
  v_from date := app_private.date_arg(p ->> 'statement_from', 'statement_from');
  v_to date := app_private.date_arg(p ->> 'statement_to', 'statement_to');
  v_open numeric;
  v_id uuid := app_private.new_id();
BEGIN
  SELECT * INTO t FROM app.treasuries x WHERE x.company_id = c AND x.id = (p ->> 'treasury')::uuid FOR UPDATE;
  IF t.id IS NULL OR NOT app_private.can('bank.reconcile', t.branch_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.require('bank.reconcile', t.branch_id);
  IF t.kind <> 'bank' THEN
    PERFORM app_private.invalid_why('treasury', 'BANK_NOT_BANK', NULL);
  END IF;
  IF t.currency <> (SELECT x.base_currency FROM app.companies x WHERE x.id = c) THEN
    PERFORM app_private.invalid_why('treasury', 'BANK_FOREIGN_CURRENCY', NULL);
  END IF;
  IF v_to < v_from THEN
    PERFORM app_private.invalid_why('statement_to', 'BANK_DATES', NULL);
  END IF;
  IF EXISTS (SELECT 1 FROM app.bank_reconciliations x WHERE x.company_id = c AND x.treasury_id = t.id AND x.status = 'draft') THEN
    RAISE EXCEPTION 'draft exists' USING ERRCODE = 'QDSTA', DETAIL = 'BANK_DRAFT_EXISTS';
  END IF;
  SELECT * INTO prev FROM app.bank_reconciliations x WHERE x.company_id = c AND x.treasury_id = t.id ORDER BY x.statement_to DESC, x.id DESC LIMIT 1;
  IF prev.id IS NULL THEN
    v_open := app_private.signed_money_or_zero(p -> 'opening_balance', 'opening_balance');
  ELSE
    IF v_from <= prev.statement_to THEN
      PERFORM app_private.invalid_why('statement_from', 'BANK_OVERLAP', NULL);
    END IF;
    v_open := prev.closing_balance;
  END IF;
  INSERT INTO app.bank_reconciliations (company_id, id, treasury_id, status, statement_from, statement_to, opening_balance, closing_balance, created_by, updated_by)
  VALUES (c, v_id, t.id, 'draft', v_from, v_to, v_open, app_private.signed_money_or_zero(p -> 'closing_balance', 'closing_balance'), app.user_id(), app.user_id());
  PERFORM app_private.record_company_event(c, app.user_id(), 'bank_rec_started', v_id);
  RETURN app_private.res('bank_reconciliation', v_id, 1);
END $$;

-- رصيد موقّع (قد يكون صفراً أو سالباً لحساب مكشوف)
CREATE FUNCTION app_private.signed_money_or_zero(p jsonb, p_field text) RETURNS numeric
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF p IS NULL OR jsonb_typeof(p) = 'null' THEN
    RETURN 0;
  END IF;
  IF jsonb_typeof(p) <> 'number' OR abs((p::text)::numeric) > 99999999999.999 OR round((p::text)::numeric, 3) <> (p::text)::numeric THEN
    PERFORM app_private.invalid(p_field);
  END IF;
  RETURN (p::text)::numeric;
END $$;

-- التعديل: نهاية الكشف ورصيده الختامي، والافتتاحي في أول تسوية فقط. لا تقصر النهاية عن حركة مطابَقة.
CREATE FUNCTION app_private.do_bank_update(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  r app.bank_reconciliations := app_private.guard_bank_rec((p ->> 'reconciliation')::uuid, p -> 'version');
  v_to date := r.statement_to;
  v_first boolean;
  ver integer;
BEGIN
  IF p ? 'statement_to' THEN v_to := app_private.date_arg(p ->> 'statement_to', 'statement_to'); END IF;
  IF v_to < r.statement_from THEN
    PERFORM app_private.invalid_why('statement_to', 'BANK_DATES', NULL);
  END IF;
  IF EXISTS (SELECT 1 FROM app.bank_match_lines ml JOIN app.journal_lines l ON l.company_id = ml.company_id AND l.id = ml.journal_line_id
             WHERE ml.company_id = r.company_id AND ml.reconciliation_id = r.id AND l.entry_date > v_to) THEN
    RAISE EXCEPTION 'matched after end' USING ERRCODE = 'QDSTA', DETAIL = 'BANK_MATCHED_AFTER_END';
  END IF;
  v_first := NOT EXISTS (SELECT 1 FROM app.bank_reconciliations x WHERE x.company_id = r.company_id AND x.treasury_id = r.treasury_id AND x.id <> r.id);
  IF p ? 'opening_balance' AND NOT v_first THEN
    PERFORM app_private.invalid_why('opening_balance', 'BANK_OPENING_LOCKED', NULL);
  END IF;
  UPDATE app.bank_reconciliations x SET statement_to = v_to,
    opening_balance = CASE WHEN p ? 'opening_balance' THEN app_private.signed_money_or_zero(p -> 'opening_balance', 'opening_balance') ELSE x.opening_balance END,
    closing_balance = CASE WHEN p ? 'closing_balance' THEN app_private.signed_money_or_zero(p -> 'closing_balance', 'closing_balance') ELSE x.closing_balance END,
    updated_by = app.user_id()
  WHERE x.company_id = r.company_id AND x.id = r.id RETURNING x.version INTO ver;
  PERFORM app_private.record_company_event(r.company_id, app.user_id(), 'bank_rec_updated', r.id);
  RETURN app_private.res('bank_reconciliation', r.id, ver);
END $$;

-- إضافة سطور الكشف (استيراد أو يدوي). المكرر بمرجع غير فارغ (المرجع والمبلغ نفسهما في كشوف الخزينة) يُتجاهل؛
-- المتطابق في التاريخ والمبلغ بلا مرجع يُدرج موسوماً «محتمل مكرر» وخارج الحساب حتى يُختار (bank.set_line).
CREATE FUNCTION app_private.do_bank_add_lines(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  r app.bank_reconciliations := app_private.guard_bank_rec((p ->> 'reconciliation')::uuid, p -> 'version');
  v_source text := coalesce(p ->> 'source', 'manual');
  x jsonb;
  n integer := 0;
  v_date date;
  v_ref text;
  v_desc text;
  v_amt numeric;
  v_dup boolean;
  added integer := 0;
  skipped integer := 0;
  flagged integer := 0;
  ver integer;
BEGIN
  IF v_source NOT IN ('import', 'manual') THEN PERFORM app_private.invalid('source'); END IF;
  IF jsonb_typeof(p -> 'lines') IS DISTINCT FROM 'array' OR jsonb_array_length(p -> 'lines') NOT BETWEEN 1 AND 500 THEN
    PERFORM app_private.invalid('lines');
  END IF;
  FOR x IN SELECT jsonb_array_elements(p -> 'lines') LOOP
    n := n + 1;
    IF jsonb_typeof(x) <> 'object' OR (x - '{date,description,reference,amount}'::text[]) <> '{}'::jsonb THEN
      PERFORM app_private.invalid_why('lines', 'BANK_LINE', n);
    END IF;
    v_date := app_private.date_arg(x ->> 'date', 'lines');
    v_amt := app_private.signed_money_arg(x -> 'amount', 'lines', n);
    v_ref := nullif(left(btrim(x ->> 'reference'), 60), '');
    v_desc := nullif(left(btrim(x ->> 'description'), 200), '');
    IF v_ref IS NOT NULL AND EXISTS (SELECT 1 FROM app.bank_statement_lines s WHERE s.company_id = r.company_id AND s.treasury_id = r.treasury_id
                                     AND lower(s.reference) = lower(v_ref) AND s.amount = v_amt) THEN
      skipped := skipped + 1;
      CONTINUE;
    END IF;
    v_dup := v_ref IS NULL AND EXISTS (SELECT 1 FROM app.bank_statement_lines s WHERE s.company_id = r.company_id AND s.treasury_id = r.treasury_id
                                       AND s.txn_date = v_date AND s.amount = v_amt);
    INSERT INTO app.bank_statement_lines (company_id, id, reconciliation_id, treasury_id, txn_date, description, reference, amount, source, possible_duplicate, included, created_by)
    VALUES (r.company_id, app_private.new_id(), r.id, r.treasury_id, v_date, v_desc, v_ref, v_amt, v_source, v_dup, NOT v_dup, app.user_id());
    added := added + 1;
    IF v_dup THEN flagged := flagged + 1; END IF;
  END LOOP;
  ver := app_private.bump_bank_rec(r.id);
  PERFORM app_private.record_company_event(r.company_id, app.user_id(), 'bank_rec_lines_added', r.id);
  RETURN app_private.res('bank_reconciliation', r.id, ver); -- النتيجة الموحدة فقط: الإعادة بالمعرّف نفسه تعيدها كما هي، والأعداد تُقرأ من التسوية
END $$;

-- إدخال سطر الكشف في الحساب أو إخراجه (المحتمل المكرر). المطابَق لا يُخرج.
CREATE FUNCTION app_private.do_bank_set_line(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  r app.bank_reconciliations := app_private.guard_bank_rec((p ->> 'reconciliation')::uuid, p -> 'version');
  s app.bank_statement_lines;
  ver integer;
BEGIN
  SELECT * INTO s FROM app.bank_statement_lines x WHERE x.company_id = r.company_id AND x.reconciliation_id = r.id AND x.id = (p ->> 'line')::uuid FOR UPDATE;
  IF s.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  IF jsonb_typeof(p -> 'included') IS DISTINCT FROM 'boolean' THEN PERFORM app_private.invalid('included'); END IF;
  IF s.match_id IS NOT NULL THEN
    RAISE EXCEPTION 'line matched' USING ERRCODE = 'QDSTA', DETAIL = 'BANK_LINE_MATCHED';
  END IF;
  UPDATE app.bank_statement_lines x SET included = (p ->> 'included')::boolean WHERE x.company_id = s.company_id AND x.id = s.id;
  ver := app_private.bump_bank_rec(r.id);
  PERFORM app_private.record_company_event(r.company_id, app.user_id(), 'bank_rec_line_set', r.id);
  RETURN app_private.res('bank_reconciliation', r.id, ver);
END $$;

CREATE FUNCTION app_private.do_bank_delete_line(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  r app.bank_reconciliations := app_private.guard_bank_rec((p ->> 'reconciliation')::uuid, p -> 'version');
  s app.bank_statement_lines;
  ver integer;
BEGIN
  SELECT * INTO s FROM app.bank_statement_lines x WHERE x.company_id = r.company_id AND x.reconciliation_id = r.id AND x.id = (p ->> 'line')::uuid FOR UPDATE;
  IF s.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  IF s.match_id IS NOT NULL THEN
    RAISE EXCEPTION 'line matched' USING ERRCODE = 'QDSTA', DETAIL = 'BANK_LINE_MATCHED';
  END IF;
  DELETE FROM app.bank_statement_lines x WHERE x.company_id = s.company_id AND x.id = s.id;
  ver := app_private.bump_bank_rec(r.id);
  PERFORM app_private.record_company_event(r.company_id, app.user_id(), 'bank_rec_line_deleted', r.id);
  RETURN app_private.res('bank_reconciliation', r.id, ver);
END $$;

-- مطابقة سطور من الكشف بسطور من الدفتر (واحد لواحد أو مجموعة بمجموعة) بمجموع متساوٍ.
CREATE FUNCTION app_private.bank_make_match(r app.bank_reconciliations, p_statement uuid[], p_book uuid[], p_auto boolean) RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_id uuid := app_private.new_id();
  v_st numeric;
  v_bk numeric;
  n_st integer;
  n_bk integer;
BEGIN
  IF coalesce(cardinality(p_statement), 0) = 0 OR coalesce(cardinality(p_book), 0) = 0 THEN
    PERFORM app_private.invalid_why('lines', 'BANK_MATCH_EMPTY', NULL);
  END IF;
  SELECT count(*), sum(s.amount) INTO n_st, v_st FROM app.bank_statement_lines s
  WHERE s.company_id = r.company_id AND s.reconciliation_id = r.id AND s.id = ANY (p_statement) AND s.included AND s.match_id IS NULL;
  SELECT count(*), sum(b.amount) INTO n_bk, v_bk FROM app_private.bank_book_lines(r.company_id, r.id) b WHERE b.id = ANY (p_book) AND b.match_id IS NULL;
  IF n_st <> cardinality(ARRAY(SELECT DISTINCT unnest(p_statement))) OR n_bk <> cardinality(ARRAY(SELECT DISTINCT unnest(p_book))) THEN
    RAISE EXCEPTION 'line not available' USING ERRCODE = 'QDSTA', DETAIL = 'BANK_LINE_UNAVAILABLE';
  END IF;
  IF v_st <> v_bk THEN
    PERFORM app_private.invalid_why('lines', 'BANK_MATCH_SUM', NULL);
  END IF;
  INSERT INTO app.bank_matches (company_id, id, reconciliation_id, amount, auto, created_by) VALUES (r.company_id, v_id, r.id, v_st, p_auto, app.user_id());
  UPDATE app.bank_statement_lines s SET match_id = v_id WHERE s.company_id = r.company_id AND s.reconciliation_id = r.id AND s.id = ANY (p_statement);
  INSERT INTO app.bank_match_lines (company_id, match_id, journal_line_id, reconciliation_id, amount)
  SELECT r.company_id, v_id, l.id, r.id, l.amount FROM app.journal_lines l WHERE l.company_id = r.company_id AND l.id = ANY (p_book);
  RETURN v_id;
END $$;

CREATE FUNCTION app_private.uuid_list(p jsonb, p_field text) RETURNS uuid[]
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'array' OR jsonb_array_length(p) NOT BETWEEN 1 AND 200 THEN
    PERFORM app_private.invalid(p_field);
  END IF;
  RETURN ARRAY(SELECT (jsonb_array_elements_text(p))::uuid);
END $$;

CREATE FUNCTION app_private.do_bank_match(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  r app.bank_reconciliations := app_private.guard_bank_rec((p ->> 'reconciliation')::uuid, p -> 'version');
  m uuid;
  ver integer;
BEGIN
  m := app_private.bank_make_match(r, app_private.uuid_list(p -> 'statement_lines', 'statement_lines'), app_private.uuid_list(p -> 'book_lines', 'book_lines'), false);
  ver := app_private.bump_bank_rec(r.id);
  PERFORM app_private.record_company_event(r.company_id, app.user_id(), 'bank_rec_matched', r.id);
  RETURN app_private.res('bank_reconciliation', r.id, ver); -- النتيجة الموحدة فقط: الإعادة بالمعرّف نفسه تعيدها كما هي، والأعداد تُقرأ من التسوية
END $$;

CREATE FUNCTION app_private.do_bank_unmatch(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  r app.bank_reconciliations := app_private.guard_bank_rec((p ->> 'reconciliation')::uuid, p -> 'version');
  ver integer;
BEGIN
  -- بلا CASCADE (قاعدة الهيكل): السطور تُفك صراحة ثم تُحذف المطابقة
  PERFORM 1 FROM app.bank_matches x WHERE x.company_id = r.company_id AND x.reconciliation_id = r.id AND x.id = (p ->> 'match')::uuid;
  IF NOT FOUND THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  DELETE FROM app.bank_match_lines x WHERE x.company_id = r.company_id AND x.match_id = (p ->> 'match')::uuid;
  UPDATE app.bank_statement_lines s SET match_id = NULL WHERE s.company_id = r.company_id AND s.match_id = (p ->> 'match')::uuid;
  DELETE FROM app.bank_matches x WHERE x.company_id = r.company_id AND x.id = (p ->> 'match')::uuid;
  ver := app_private.bump_bank_rec(r.id);
  PERFORM app_private.record_company_event(r.company_id, app.user_id(), 'bank_rec_unmatched', r.id);
  RETURN app_private.res('bank_reconciliation', r.id, ver);
END $$;

-- المطابقة التلقائية: سطر كشف واحد بسطر دفتر واحد بالمبلغ نفسه وفرق تاريخ ≤ 3 أيام، حين يكون كل منهما المرشح الوحيد للآخر.
CREATE FUNCTION app_private.do_bank_auto_match(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  r app.bank_reconciliations := app_private.guard_bank_rec((p ->> 'reconciliation')::uuid, p -> 'version');
  x record;
  n integer := 0;
  ver integer;
BEGIN
  FOR x IN
    WITH s AS (SELECT s.id, s.txn_date, s.amount FROM app.bank_statement_lines s
               WHERE s.company_id = r.company_id AND s.reconciliation_id = r.id AND s.included AND s.match_id IS NULL),
    b AS (SELECT b.id, b.entry_date, b.amount FROM app_private.bank_book_lines(r.company_id, r.id) b WHERE b.match_id IS NULL),
    pair AS (SELECT s.id AS sid, b.id AS bid FROM s JOIN b ON b.amount = s.amount AND abs(b.entry_date - s.txn_date) <= 3)
    SELECT pair.sid, pair.bid FROM pair
    WHERE (SELECT count(*) FROM pair q WHERE q.sid = pair.sid) = 1 AND (SELECT count(*) FROM pair q WHERE q.bid = pair.bid) = 1
  LOOP
    PERFORM app_private.bank_make_match(r, ARRAY[x.sid], ARRAY[x.bid], true);
    n := n + 1;
  END LOOP;
  ver := app_private.bump_bank_rec(r.id);
  PERFORM app_private.record_company_event(r.company_id, app.user_id(), 'bank_rec_auto_matched', r.id);
  RETURN app_private.res('bank_reconciliation', r.id, ver); -- النتيجة الموحدة فقط: الإعادة بالمعرّف نفسه تعيدها كما هي، والأعداد تُقرأ من التسوية
END $$;

-- الإنهاء بالرمز: الكشف متسق (الافتتاحي + السطور = الختامي)، وكل سطوره المحسوبة مطابَقة، والفرق صفر.
CREATE FUNCTION app_private.do_bank_finish_mfa(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  r app.bank_reconciliations;
  s record;
  ver integer;
BEGIN
  PERFORM app_private.require_second_factor();
  r := app_private.guard_bank_rec((p ->> 'reconciliation')::uuid, p -> 'version');
  SELECT * INTO s FROM app_private.bank_summary(r.company_id, r.id);
  IF s.statement_gap <> 0 THEN
    RAISE EXCEPTION 'statement total' USING ERRCODE = 'QDSTA', DETAIL = 'BANK_STATEMENT_TOTAL';
  END IF;
  IF s.unrecorded_count > 0 THEN
    RAISE EXCEPTION 'unmatched lines' USING ERRCODE = 'QDSTA', DETAIL = 'BANK_UNMATCHED_LINES';
  END IF;
  IF s.diff <> 0 THEN
    RAISE EXCEPTION 'difference' USING ERRCODE = 'QDSTA', DETAIL = 'BANK_DIFF';
  END IF;
  UPDATE app.bank_reconciliations x SET status = 'finished', finished_by = app.user_id(), finished_at = now(), updated_by = app.user_id()
  WHERE x.company_id = r.company_id AND x.id = r.id RETURNING x.version INTO ver;
  PERFORM app_private.record_company_event(r.company_id, app.user_id(), 'bank_rec_finished', r.id);
  RETURN app_private.res('bank_reconciliation', r.id, ver);
END $$;

-- إعادة الفتح بالرمز وسبب: آخر تسوية منتهية للخزينة فقط، ولا مسودة أخرى مفتوحة لها.
CREATE FUNCTION app_private.do_bank_reopen_mfa(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  r app.bank_reconciliations;
  ver integer;
BEGIN
  PERFORM app_private.require_second_factor();
  r := app_private.guard_bank_rec((p ->> 'reconciliation')::uuid, p -> 'version', 'finished');
  IF EXISTS (SELECT 1 FROM app.bank_reconciliations x WHERE x.company_id = r.company_id AND x.treasury_id = r.treasury_id
             AND (x.status = 'draft' OR (x.statement_to, x.id) > (r.statement_to, r.id))) THEN
    RAISE EXCEPTION 'not latest' USING ERRCODE = 'QDSTA', DETAIL = 'BANK_NOT_LATEST';
  END IF;
  UPDATE app.bank_reconciliations x SET status = 'draft', finished_by = NULL, finished_at = NULL, reopen_reason = btrim(p ->> 'reason'), updated_by = app.user_id()
  WHERE x.company_id = r.company_id AND x.id = r.id RETURNING x.version INTO ver;
  PERFORM app_private.record_company_event(r.company_id, app.user_id(), 'bank_rec_reopened', r.id);
  RETURN app_private.res('bank_reconciliation', r.id, ver);
END $$;

CREATE FUNCTION app_private.do_bank_delete(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  r app.bank_reconciliations := app_private.guard_bank_rec((p ->> 'reconciliation')::uuid, p -> 'version');
BEGIN
  IF r.finished_by IS NOT NULL OR r.reopen_reason IS NOT NULL THEN
    RAISE EXCEPTION 'was finished' USING ERRCODE = 'QDSTA', DETAIL = 'BANK_WAS_FINISHED';
  END IF;
  DELETE FROM app.bank_match_lines x WHERE x.company_id = r.company_id AND x.reconciliation_id = r.id;
  DELETE FROM app.bank_statement_lines x WHERE x.company_id = r.company_id AND x.reconciliation_id = r.id;
  DELETE FROM app.bank_matches x WHERE x.company_id = r.company_id AND x.reconciliation_id = r.id;
  DELETE FROM app.bank_reconciliations x WHERE x.company_id = r.company_id AND x.id = r.id;
  PERFORM app_private.record_company_event(r.company_id, app.user_id(), 'bank_rec_deleted', r.id);
  RETURN app_private.res('bank_reconciliation', r.id);
END $$;

-- لا يُعكس قيد سطره مطابَق في تسوية: يُفك أولاً (أو تُعاد فتح المنتهية ثم يُفك).
CREATE FUNCTION app_private.guard_bank_reversal() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v_status text;
BEGIN
  IF NEW.reverses_id IS NULL THEN RETURN NEW; END IF;
  SELECT min(r.status) INTO v_status
  FROM app.journal_lines l
  JOIN app.bank_match_lines ml ON ml.company_id = l.company_id AND ml.journal_line_id = l.id
  JOIN app.bank_reconciliations r ON r.company_id = ml.company_id AND r.id = ml.reconciliation_id
  WHERE l.company_id = NEW.company_id AND l.entry_id = NEW.reverses_id;
  IF v_status IS NOT NULL THEN
    RAISE EXCEPTION 'entry matched in bank reconciliation' USING ERRCODE = 'QDSTA',
      DETAIL = CASE WHEN v_status = 'draft' THEN 'BANK_MATCHED' ELSE 'BANK_RECONCILED' END;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER t35_bank_reversal BEFORE INSERT ON app.journal_entries FOR EACH ROW EXECUTE FUNCTION app_private.guard_bank_reversal();

-- القراءات --------------------------------------------------------------------------------------
CREATE FUNCTION app.list_bank_reconciliations(p_treasury uuid, p_after uuid)
RETURNS TABLE (id uuid, treasury_id uuid, treasury_name text, branch_id uuid, status text, statement_from date, statement_to date,
  opening_balance numeric(18,3), closing_balance numeric(18,3), statement_lines integer, unmatched_lines integer, finished_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('bank.reconcile');
  RETURN QUERY
  SELECT r.id, r.treasury_id, t.name, t.branch_id, r.status, r.statement_from, r.statement_to, r.opening_balance, r.closing_balance,
    (SELECT count(*)::integer FROM app.bank_statement_lines s WHERE s.company_id = c AND s.reconciliation_id = r.id AND s.included),
    (SELECT count(*)::integer FROM app.bank_statement_lines s WHERE s.company_id = c AND s.reconciliation_id = r.id AND s.included AND s.match_id IS NULL),
    r.finished_at, r.version
  FROM app.bank_reconciliations r JOIN app.treasuries t ON t.company_id = r.company_id AND t.id = r.treasury_id
  WHERE r.company_id = c AND (p_treasury IS NULL OR r.treasury_id = p_treasury) AND app_private.can('bank.reconcile', t.branch_id)
    AND (p_after IS NULL OR r.id < p_after)
  ORDER BY r.id DESC
  LIMIT 101;
END $$;

-- التسوية كاملة: الرأس والملخص وسطور الكشف وحركات الدفتر (المطابَقة فيها والمعلّقة).
CREATE FUNCTION app.read_bank_reconciliation(p_rec uuid)
RETURNS TABLE (id uuid, treasury_id uuid, treasury_name text, branch_id uuid, currency text, status text, statement_from date, statement_to date,
  opening_balance numeric(18,3), closing_balance numeric(18,3), opening_editable boolean, cutoff date, finished_at timestamptz, reopen_reason text, version integer,
  book_balance numeric(18,3), opening_book numeric(18,3), statement_total numeric(18,3), statement_gap numeric(18,3),
  outstanding_deposits numeric(18,3), outstanding_payments numeric(18,3), unrecorded_total numeric(18,3), unrecorded_count integer,
  adjusted_bank numeric(18,3), adjusted_book numeric(18,3), diff numeric(18,3), statement_lines jsonb, book_lines jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  r app.bank_reconciliations;
  t app.treasuries;
  s record;
BEGIN
  PERFORM app_private.require_any('bank.reconcile');
  SELECT * INTO r FROM app.bank_reconciliations x WHERE x.company_id = c AND x.id = p_rec;
  SELECT * INTO t FROM app.treasuries x WHERE x.company_id = c AND x.id = r.treasury_id;
  IF r.id IS NULL OR NOT app_private.can('bank.reconcile', t.branch_id) THEN
    RETURN;
  END IF;
  SELECT * INTO s FROM app_private.bank_summary(c, r.id);
  RETURN QUERY SELECT r.id, r.treasury_id, t.name, t.branch_id, t.currency, r.status, r.statement_from, r.statement_to, r.opening_balance, r.closing_balance,
    NOT EXISTS (SELECT 1 FROM app.bank_reconciliations x WHERE x.company_id = c AND x.treasury_id = r.treasury_id AND x.id <> r.id),
    app_private.bank_cutoff(c, r.treasury_id), r.finished_at, r.reopen_reason, r.version,
    s.book_balance, s.opening_book, s.statement_total, s.statement_gap, s.outstanding_deposits, s.outstanding_payments, s.unrecorded_total, s.unrecorded_count,
    s.adjusted_bank, s.adjusted_book, s.diff,
    (SELECT coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'date', x.txn_date, 'description', x.description, 'reference', x.reference, 'amount', x.amount,
       'source', x.source, 'possible_duplicate', x.possible_duplicate, 'included', x.included, 'match', x.match_id) ORDER BY x.txn_date, x.created_at, x.id), '[]')
     FROM app.bank_statement_lines x WHERE x.company_id = c AND x.reconciliation_id = r.id),
    (SELECT coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'entry', b.entry_id, 'date', b.entry_date, 'amount', b.amount, 'match', b.match_id,
       'number', app_private.document_number(e.branch_id, 'journal', e.year, e.no), 'kind', e.kind, 'source_type', e.source_type, 'source_id', e.source_id,
       'description', coalesce(l.memo, e.description, e.reason)) ORDER BY b.entry_date, b.entry_id, b.line_no), '[]')
     FROM (SELECT * FROM app_private.bank_book_lines(c, r.id) LIMIT 3000) b
     JOIN app.journal_entries e ON e.company_id = c AND e.id = b.entry_id
     JOIN app.journal_lines l ON l.company_id = c AND l.entry_id = b.entry_id AND l.line_no = b.line_no);
END $$;

GRANT EXECUTE ON FUNCTION app.list_bank_reconciliations(uuid, uuid), app.read_bank_reconciliation(uuid) TO qayd_app;

-- قائمة الخزائن تُقرأ أيضاً بـ bank.reconcile: صفحة التسوية تختار منها الحساب المصرفي (نفس الأعمدة، النطاق نفسه).
CREATE OR REPLACE FUNCTION app.list_treasuries(p_after uuid)
RETURNS TABLE (id uuid, kind text, name text, branch_id uuid, register_id uuid, account_id uuid, currency text, status text, balance numeric(18,3), version integer, code text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s record;
BEGIN
  PERFORM app_private.require_member();
  SELECT * INTO s FROM app_private.read_scope('{reports.finance,treasury.count,bank.reconcile}');
  RETURN QUERY
  SELECT t.id, t.kind, t.name, t.branch_id, t.register_id, t.account_id, t.currency, t.status,
    (SELECT coalesce(sum(l.amount_tx), 0)::numeric(18,3) FROM app.journal_lines l
     WHERE l.company_id = c AND l.treasury_id = t.id AND l.account_id = t.account_id AND l.currency = t.currency AND l.book = 'main'),
    t.version, t.code
  FROM app.treasuries t
  WHERE t.company_id = c AND (s.is_all OR t.branch_id = ANY (s.branches)) AND (p_after IS NULL OR t.id > p_after)
  ORDER BY t.id
  LIMIT 101;
END $$;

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
    WHEN p_action LIKE 'bank\_rec\_%' THEN 'bank_reconciliation' -- R6-3C
    WHEN p_action LIKE 'period\_%' THEN 'period'
    ELSE 'membership' END
$$;

ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('bank.start', 1, 'company', 'do_bank_start', 'bank.reconcile', 'payload', 'normal', false, false, false, 1, '{treasury,statement_from,statement_to,opening_balance,closing_balance}', true, NULL, NULL, '{}'),
  ('bank.update', 1, 'company', 'do_bank_update', 'bank.reconcile', 'payload', 'normal', false, false, false, 1, '{reconciliation,version,statement_to,opening_balance,closing_balance}', true, NULL, NULL, '{}'),
  ('bank.add_lines', 1, 'company', 'do_bank_add_lines', 'bank.reconcile', 'payload', 'normal', false, false, false, 500, '{reconciliation,version,source,lines}', true, NULL, NULL, '{}'),
  ('bank.set_line', 1, 'company', 'do_bank_set_line', 'bank.reconcile', 'payload', 'normal', false, false, false, 1, '{reconciliation,version,line,included}', true, NULL, NULL, '{}'),
  ('bank.delete_line', 1, 'company', 'do_bank_delete_line', 'bank.reconcile', 'payload', 'normal', false, false, false, 1, '{reconciliation,version,line}', true, NULL, NULL, '{}'),
  ('bank.match', 1, 'company', 'do_bank_match', 'bank.reconcile', 'payload', 'normal', false, false, false, 200, '{reconciliation,version,statement_lines,book_lines}', true, NULL, NULL, '{}'),
  ('bank.unmatch', 1, 'company', 'do_bank_unmatch', 'bank.reconcile', 'payload', 'normal', false, false, false, 1, '{reconciliation,version,match}', true, NULL, NULL, '{}'),
  ('bank.auto_match', 1, 'company', 'do_bank_auto_match', 'bank.reconcile', 'payload', 'normal', false, false, false, 1, '{reconciliation,version}', true, NULL, NULL, '{}'),
  ('bank.finish', 1, 'company', 'do_bank_finish_mfa', 'bank.reconcile', 'payload', 'high', false, false, false, 1, '{reconciliation,version}', true, NULL, NULL, '{}'),
  ('bank.reopen', 1, 'company', 'do_bank_reopen_mfa', 'bank.reconcile', 'payload', 'high', true, false, false, 1, '{reconciliation,version,reason}', true, NULL, NULL, '{}'),
  ('bank.delete', 1, 'company', 'do_bank_delete', 'bank.reconcile', 'payload', 'normal', false, false, false, 1, '{reconciliation,version}', true, NULL, NULL, '{}');
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;
