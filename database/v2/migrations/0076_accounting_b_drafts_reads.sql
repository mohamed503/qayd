-- R6-3 الجزء ب (3/3): مسودات المستندات المالية (B-1) وقراءات القوائم بالبحث (E3 وE7).
-- المسودة: سند قبض أو صرف، أو سند على حساب عام، أو مصروف؛ تُحفظ ناقصة وبلا رقم، والترحيل يمر بمعالج الأمر نفسه من الكتالوج
-- (فيمر بالرمز والموافقات والفحوص كلها، والرقم يُعطى عنده)، فلا مسار ثانٍ للكتابة.
SET LOCAL ROLE qayd_owner;

CREATE TABLE app.finance_drafts (
  company_id   uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id           uuid NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('receipt', 'disbursement', 'account_receipt', 'account_disbursement', 'expense')),
  status       text NOT NULL CHECK (status IN ('draft', 'submitted', 'posted')),
  branch_id    uuid NOT NULL,
  doc_date     date NOT NULL,
  party_id     uuid,
  amount       numeric(18,3),
  reference    text CHECK (reference IS NULL OR char_length(reference) <= 80),
  description  text CHECK (description IS NULL OR char_length(description) <= 300),
  body         jsonb NOT NULL CHECK (jsonb_typeof(body) = 'object' AND pg_column_size(body) <= 16384),
  document_id  uuid,
  approval_id  uuid,
  created_by   uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  updated_by   uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  version      integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  CHECK ((status = 'posted') = (document_id IS NOT NULL)),
  CHECK ((status = 'submitted') = (approval_id IS NOT NULL)),
  FOREIGN KEY (company_id, branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, party_id) REFERENCES app.parties (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, approval_id) REFERENCES app.approval_requests (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX finance_drafts_branch_idx ON app.finance_drafts (company_id, branch_id, id);
CREATE INDEX finance_drafts_party_idx ON app.finance_drafts (company_id, party_id) WHERE party_id IS NOT NULL;
CREATE INDEX finance_drafts_approval_idx ON app.finance_drafts (company_id, approval_id) WHERE approval_id IS NOT NULL;
CREATE INDEX finance_drafts_created_by_idx ON app.finance_drafts (created_by);
CREATE INDEX finance_drafts_updated_by_idx ON app.finance_drafts (updated_by);
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.finance_drafts FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.finance_drafts FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'kind', 'created_by', 'created_at');
ALTER TABLE app.finance_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.finance_drafts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.finance_drafts FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

-- نوع المسودة ← أمرها وصلاحيتها
CREATE FUNCTION app_private.finance_draft_target(p_kind text, OUT command text, OUT permission text, OUT direction text)
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT CASE p_kind WHEN 'receipt' THEN 'payments.receive' WHEN 'disbursement' THEN 'payments.disburse'
           WHEN 'expense' THEN 'expenses.create' ELSE 'payments.account_voucher' END,
         CASE p_kind WHEN 'receipt' THEN 'payments.collect' WHEN 'account_receipt' THEN 'payments.collect'
           WHEN 'expense' THEN 'expenses.create' ELSE 'payments.disburse' END,
         CASE p_kind WHEN 'account_receipt' THEN 'receive' WHEN 'account_disbursement' THEN 'disburse' END
$$;

-- المسودة للتعديل: بنسختها، ويراها من يملك صلاحية نوعها في فرعها، ولا تُعدّل بعد الإرسال أو الترحيل.
CREATE FUNCTION app_private.guard_finance_draft(p_draft uuid, p_version jsonb) RETURNS app.finance_drafts
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE d app.finance_drafts;
BEGIN
  BEGIN
    SELECT * INTO d FROM app.finance_drafts x WHERE x.company_id = app.company_id() AND x.id = p_draft FOR UPDATE;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('draft');
  END;
  IF d.id IS NULL OR NOT app_private.can((app_private.finance_draft_target(d.kind)).permission, d.branch_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF jsonb_typeof(p_version) IS DISTINCT FROM 'number' OR (p_version::text)::numeric <> d.version THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = d.version::text;
  END IF;
  -- مسودة أُرسلت للموافقة فرُفض طلبها أو أُلغي أو بطل: تعود مسودة قابلة للتعديل
  IF d.status = 'submitted' AND EXISTS (SELECT 1 FROM app.approval_requests ar WHERE ar.company_id = d.company_id AND ar.id = d.approval_id
       AND ar.status IN ('rejected', 'invalidated', 'cancelled')) THEN
    UPDATE app.finance_drafts x SET status = 'draft', approval_id = NULL WHERE x.company_id = d.company_id AND x.id = d.id RETURNING * INTO d;
  END IF;
  IF d.status <> 'draft' THEN
    RAISE EXCEPTION 'draft already posted' USING ERRCODE = 'QDSTA', DETAIL = 'ALREADY_POSTED';
  END IF;
  RETURN d;
END $$;

-- مبلغ نصي صالح أو رقم ⇒ قيمته، وإلا NULL (المسودة تقبل الناقص)
CREATE FUNCTION app_private.draft_amount(p jsonb) RETURNS numeric
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT CASE WHEN jsonb_typeof(p) IN ('number', 'string') AND (p #>> '{}') ~ '^\d{1,15}(\.\d{1,3})?$' THEN (p #>> '{}')::numeric END
$$;

CREATE FUNCTION app_private.do_finance_draft_save(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_kind text := p ->> 'kind';
  b uuid;
  t record;
  v_body jsonb := coalesce(p -> 'body', '{}'::jsonb);
  v_keys text[];
  v_party uuid;
  v_amount numeric;
  v_ref text;
  v_desc text;
  d app.finance_drafts;
  v_id uuid;
  ver integer;
BEGIN
  IF v_kind IS NULL OR v_kind NOT IN ('receipt', 'disbursement', 'account_receipt', 'account_disbursement', 'expense') THEN
    PERFORM app_private.invalid('kind');
  END IF;
  BEGIN
    b := (p ->> 'branch')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('branch');
  END;
  IF NOT EXISTS (SELECT 1 FROM app.branches x WHERE x.company_id = c AND x.id = b) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  t := app_private.finance_draft_target(v_kind);
  PERFORM app_private.require(t.permission, b);
  -- مفاتيح الجسم من مفاتيح أمره (بلا الفرع والتاريخ والاتجاه، فهي في رأس المسودة)
  SELECT ct.payload_keys INTO v_keys FROM app.command_types ct WHERE ct.type = t.command AND ct.version = 1;
  IF jsonb_typeof(v_body) <> 'object' OR pg_column_size(v_body) > 16384
     OR EXISTS (SELECT 1 FROM jsonb_object_keys(v_body) k WHERE k NOT IN (SELECT unnest(v_keys)) OR k IN ('branch', 'date', 'direction')) THEN
    PERFORM app_private.invalid('body');
  END IF;
  IF v_body ->> 'party' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    SELECT x.id INTO v_party FROM app.parties x WHERE x.company_id = c AND x.id = (v_body ->> 'party')::uuid;
  END IF;
  v_amount := CASE
    WHEN v_kind IN ('receipt', 'disbursement') THEN (SELECT sum(app_private.draft_amount(s -> 'amount')) FROM jsonb_array_elements(
      CASE WHEN jsonb_typeof(v_body -> 'splits') = 'array' THEN v_body -> 'splits' ELSE '[]' END) s WHERE jsonb_typeof(s) = 'object')
    WHEN v_kind = 'expense' THEN app_private.draft_amount(v_body -> 'net') + coalesce(app_private.draft_amount(v_body -> 'tax'), 0)
    ELSE app_private.draft_amount(v_body -> 'amount') END;
  v_ref := left(nullif(btrim(coalesce(v_body ->> 'reference', CASE WHEN jsonb_typeof(v_body -> 'splits') = 'array' THEN v_body -> 'splits' -> 0 ->> 'reference' END, '')), ''), 80);
  v_desc := left(nullif(btrim(coalesce(v_body ->> 'description', v_body ->> 'reason', '')), ''), 300);
  IF p ->> 'draft' IS NULL THEN
    v_id := app_private.new_id();
    INSERT INTO app.finance_drafts (company_id, id, kind, status, branch_id, doc_date, party_id, amount, reference, description, body, created_by, updated_by)
    VALUES (c, v_id, v_kind, 'draft', b, app_private.date_arg(p ->> 'date', 'date'), v_party, v_amount, v_ref, v_desc, v_body, app.user_id(), app.user_id())
    RETURNING version INTO ver;
  ELSE
    d := app_private.guard_finance_draft((p ->> 'draft')::uuid, p -> 'version');
    IF d.kind <> v_kind THEN
      PERFORM app_private.invalid('kind');
    END IF;
    v_id := d.id;
    UPDATE app.finance_drafts x SET branch_id = b, doc_date = app_private.date_arg(p ->> 'date', 'date'), party_id = v_party, amount = v_amount,
      reference = v_ref, description = v_desc, body = v_body, updated_by = app.user_id()
    WHERE x.company_id = c AND x.id = v_id RETURNING x.version INTO ver;
  END IF;
  PERFORM app_private.record_company_event(c, app.user_id(), 'finance_draft_saved', v_id);
  RETURN app_private.res('finance_draft', v_id, ver);
END $$;

CREATE FUNCTION app_private.do_finance_draft_delete(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE d app.finance_drafts;
BEGIN
  d := app_private.guard_finance_draft((p ->> 'draft')::uuid, p -> 'version');
  DELETE FROM app.finance_drafts x WHERE x.company_id = d.company_id AND x.id = d.id;
  PERFORM app_private.record_company_event(d.company_id, app.user_id(), 'finance_draft_deleted', d.id);
  RETURN app_private.res('finance_draft', d.id);
END $$;

-- الترحيل: معالج الأمر من الكتالوج (بغلاف الرمز إن كان له)، فيمر بكل فحوصه والموافقات، والرقم عنده.
CREATE FUNCTION app_private.do_finance_draft_post(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d app.finance_drafts;
  t record;
  v_handler text;
  v_payload jsonb;
  r jsonb;
  ver integer;
BEGIN
  d := app_private.guard_finance_draft((p ->> 'draft')::uuid, p -> 'version');
  t := app_private.finance_draft_target(d.kind);
  SELECT ct.handler INTO v_handler FROM app.command_types ct WHERE ct.type = t.command AND ct.version = 1;
  v_payload := d.body || jsonb_build_object('branch', d.branch_id, 'date', d.doc_date::text);
  IF t.direction IS NOT NULL THEN
    v_payload := v_payload || jsonb_build_object('direction', t.direction);
  END IF;
  EXECUTE format('SELECT app_private.%I($1, $2, $3)', v_handler) INTO r USING p_op, v_payload, NULL::integer;
  IF r ->> 'type' = 'approval_request' THEN
    UPDATE app.finance_drafts x SET status = 'submitted', approval_id = (r ->> 'id')::uuid, updated_by = app.user_id()
    WHERE x.company_id = c AND x.id = d.id RETURNING x.version INTO ver;
  ELSE
    UPDATE app.finance_drafts x SET status = 'posted', document_id = (r ->> 'id')::uuid, updated_by = app.user_id()
    WHERE x.company_id = c AND x.id = d.id RETURNING x.version INTO ver;
  END IF;
  PERFORM app_private.record_company_event(c, app.user_id(), 'finance_draft_posted', d.id);
  RETURN app_private.res('finance_draft', d.id, ver);
END $$;

ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('finance.save_draft', 1, 'company', 'do_finance_draft_save', NULL, 'payload', 'normal', false, false, false, 20, '{draft,version,kind,branch,date,body}', true, NULL, NULL, '{}'),
  ('finance.delete_draft', 1, 'company', 'do_finance_draft_delete', NULL, 'entity', 'normal', false, false, false, 1, '{draft,version}', true, NULL, NULL, '{}'),
  ('finance.post_draft', 1, 'company', 'do_finance_draft_post', NULL, 'entity', 'high', false, false, false, 20, '{draft,version}', true, NULL, NULL, '{}');
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;

-- القراءات ---------------------------------------------------------------------------------
-- بحث نصي: الرقم أو اسم الطرف أو المرجع أو الوصف، بلا حساسية لحالة الأحرف
CREATE FUNCTION app_private.q_match(p_q text, VARIADIC p_texts text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT p_q IS NULL OR btrim(p_q) = '' OR EXISTS (SELECT 1 FROM unnest(p_texts) x WHERE strpos(lower(x), lower(btrim(p_q))) > 0)
$$;

-- السندات: القبض والصرف، وعلى حساب عام، وسداد السلف، ومسودات السندات (غير المنفذة). الأحدث أولاً.
-- kind: receipt | disbursement | account_receipt | account_disbursement | advance_repayment | draft
CREATE FUNCTION app.list_vouchers(p_q text, p_kind text, p_from date, p_to date, p_after uuid)
RETURNS TABLE (id uuid, source text, kind text, status text, branch_id uuid, doc_date date, number text, party_id uuid, party_name text,
  account_id uuid, account_name text, treasury_id uuid, amount numeric, currency text, reference text, description text,
  approval_id uuid, approval_status text, created_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s record;
BEGIN
  PERFORM app_private.require_member();
  SELECT * INTO s FROM app_private.read_scope('{payments.collect,payments.disburse,reports.finance}');
  IF p_kind IS NOT NULL AND p_kind NOT IN ('receipt', 'disbursement', 'account_receipt', 'account_disbursement', 'advance_repayment', 'draft') THEN
    PERFORM app_private.invalid('kind');
  END IF;
  RETURN QUERY SELECT * FROM (
    SELECT x.id, 'payment'::text, CASE x.direction WHEN 'receive' THEN 'receipt' ELSE 'disbursement' END,
      CASE WHEN rv.payment_id IS NULL THEN 'posted' ELSE 'reversed' END, x.branch_id, x.payment_date,
      app_private.document_number(x.branch_id, CASE x.direction WHEN 'receive' THEN 'receipt' ELSE 'disbursement' END, x.year, x.no),
      x.party_id, pt.name, NULL::uuid, NULL::text,
      (SELECT ps.treasury_id FROM app.payment_splits ps WHERE ps.company_id = c AND ps.payment_id = x.id ORDER BY ps.line_no LIMIT 1),
      x.amount, x.currency,
      (SELECT string_agg(ps.reference, '، ' ORDER BY ps.line_no) FROM app.payment_splits ps WHERE ps.company_id = c AND ps.payment_id = x.id AND ps.reference IS NOT NULL),
      x.reason, NULL::uuid, NULL::text, x.created_at, 1
    FROM app.payments x
    JOIN app.parties pt ON pt.company_id = x.company_id AND pt.id = x.party_id
    LEFT JOIN app.payment_reversals rv ON rv.company_id = x.company_id AND rv.payment_id = x.id
    WHERE x.company_id = c AND (p_kind IS NULL OR p_kind = CASE x.direction WHEN 'receive' THEN 'receipt' ELSE 'disbursement' END)
      AND (s.is_all OR x.branch_id = ANY (s.branches))
    UNION ALL
    SELECT v.id, 'account_voucher', CASE v.direction WHEN 'receive' THEN 'account_receipt' ELSE 'account_disbursement' END, v.status, v.branch_id, v.voucher_date,
      app_private.document_number(v.branch_id, CASE v.direction WHEN 'receive' THEN 'receipt' ELSE 'disbursement' END, v.year, v.no),
      NULL, NULL, v.account_id, a.code || ' ' || a.name, v.treasury_id, v.amount, v.currency, v.reference, v.description, NULL, NULL, v.created_at, v.version
    FROM app.account_vouchers v JOIN app.accounts a ON a.company_id = v.company_id AND a.id = v.account_id
    WHERE v.company_id = c AND (p_kind IS NULL OR p_kind = CASE v.direction WHEN 'receive' THEN 'account_receipt' ELSE 'account_disbursement' END)
      AND (s.is_all OR v.branch_id = ANY (s.branches))
    UNION ALL
    SELECT r.id, 'advance_repayment', 'advance_repayment', 'posted', r.branch_id, r.repaid_at,
      app_private.document_number(r.branch_id, 'receipt', r.year, r.no), r.employee_id, pt.name, NULL, NULL, r.treasury_id, r.amount,
      (SELECT x.base_currency FROM app.companies x WHERE x.id = c), r.reference, NULL, NULL, NULL, r.created_at, 1
    FROM app.advance_repayments r JOIN app.parties pt ON pt.company_id = r.company_id AND pt.id = r.employee_id
    WHERE r.company_id = c AND (p_kind IS NULL OR p_kind = 'advance_repayment') AND (s.is_all OR r.branch_id = ANY (s.branches))
    UNION ALL
    SELECT d.id, 'draft', d.kind, d.status, d.branch_id, d.doc_date, NULL, d.party_id, pt.name, NULL, NULL, NULL, d.amount, NULL, d.reference, d.description,
      d.approval_id, ar.status, d.created_at, d.version
    FROM app.finance_drafts d
    LEFT JOIN app.parties pt ON pt.company_id = d.company_id AND pt.id = d.party_id
    LEFT JOIN app.approval_requests ar ON ar.company_id = d.company_id AND ar.id = d.approval_id
    WHERE d.company_id = c AND d.kind <> 'expense' AND d.status <> 'posted' AND ar.status IS DISTINCT FROM 'approved'
      AND (p_kind IS NULL OR p_kind = 'draft') AND app_private.can((app_private.finance_draft_target(d.kind)).permission, d.branch_id)
  ) z (id, source, kind, status, branch_id, doc_date, number, party_id, party_name, account_id, account_name, treasury_id, amount, currency, reference, description,
       approval_id, approval_status, created_at, version)
  WHERE (p_from IS NULL OR z.doc_date >= p_from) AND (p_to IS NULL OR z.doc_date <= p_to) AND (p_after IS NULL OR z.id < p_after)
    AND app_private.q_match(p_q, z.number, z.party_name, z.reference, z.description, z.account_name)
  ORDER BY z.id DESC
  LIMIT 101;
END $$;

-- المصروفات ومسوداتها. status: draft | pending_approval | posted | reversed
CREATE FUNCTION app.list_expenses(p_q text, p_status text, p_from date, p_to date, p_after uuid)
RETURNS TABLE (id uuid, source text, status text, branch_id uuid, doc_date date, number text, settlement text, party_id uuid, party_name text,
  treasury_id uuid, role text, account_id uuid, account_name text, cost_center_id uuid, net numeric, tax numeric, total numeric, description text,
  reversal_reason text, created_by uuid, created_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s record;
BEGIN
  PERFORM app_private.require_member();
  SELECT * INTO s FROM app_private.read_scope('{expenses.create,reports.finance}');
  IF p_status IS NOT NULL AND p_status NOT IN ('draft', 'pending_approval', 'posted', 'reversed') THEN
    PERFORM app_private.invalid('status');
  END IF;
  RETURN QUERY SELECT * FROM (
    SELECT e.id, 'expense'::text, e.status, e.branch_id, e.expense_date, app_private.document_number(e.branch_id, 'expense', e.year, e.no),
      e.settlement, e.party_id, pt.name, e.treasury_id, e.role, e.account_id, CASE WHEN a.id IS NOT NULL THEN a.code || ' ' || a.name END,
      e.cost_center_id, e.net, e.tax, e.total, e.description, e.reversal_reason, e.created_by, e.created_at, e.version
    FROM app.expenses e
    LEFT JOIN app.parties pt ON pt.company_id = e.company_id AND pt.id = e.party_id
    LEFT JOIN app.accounts a ON a.company_id = e.company_id AND a.id = e.account_id
    WHERE e.company_id = c AND (p_status IS NULL OR e.status = p_status) AND (s.is_all OR e.branch_id = ANY (s.branches))
    UNION ALL
    SELECT d.id, 'draft', 'draft', d.branch_id, d.doc_date, NULL, d.body ->> 'settlement', d.party_id, pt.name, NULL, d.body ->> 'role', NULL, NULL, NULL,
      app_private.draft_amount(d.body -> 'net'), app_private.draft_amount(d.body -> 'tax'), d.amount, d.description, NULL, d.created_by, d.created_at, d.version
    FROM app.finance_drafts d LEFT JOIN app.parties pt ON pt.company_id = d.company_id AND pt.id = d.party_id
    WHERE d.company_id = c AND d.kind = 'expense' AND d.status = 'draft' AND (p_status IS NULL OR p_status = 'draft')
      AND app_private.can('expenses.create', d.branch_id)
  ) z (id, source, status, branch_id, doc_date, number, settlement, party_id, party_name, treasury_id, role, account_id, account_name, cost_center_id,
       net, tax, total, description, reversal_reason, created_by, created_at, version)
  WHERE (p_from IS NULL OR z.doc_date >= p_from) AND (p_to IS NULL OR z.doc_date <= p_to) AND (p_after IS NULL OR z.id < p_after)
    AND app_private.q_match(p_q, z.number, z.party_name, z.description, z.account_name)
  ORDER BY z.id DESC
  LIMIT 101;
END $$;

-- تحويلات الخزائن وصرف العملة. kind: transfer | exchange ؛ status: sent | received | cancelled | rejected | posted
CREATE FUNCTION app.list_treasury_moves(p_q text, p_kind text, p_status text, p_from date, p_to date, p_after uuid)
RETURNS TABLE (id uuid, kind text, status text, doc_date date, number text, from_treasury_id uuid, from_name text, to_treasury_id uuid, to_name text,
  amount numeric, from_currency text, amount_to numeric, to_currency text, received_amount numeric, diff numeric, reference text, value_date date,
  close_reason text, sent_by uuid, created_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s record;
  v_tz text;
BEGIN
  PERFORM app_private.require_member();
  SELECT * INTO s FROM app_private.read_scope('{treasury.transfer,treasury.count,reports.finance}');
  IF p_kind IS NOT NULL AND p_kind NOT IN ('transfer', 'exchange') THEN
    PERFORM app_private.invalid('kind');
  END IF;
  SELECT x.timezone INTO v_tz FROM app.companies x WHERE x.id = c;
  RETURN QUERY SELECT * FROM (
    SELECT t.id, 'transfer'::text, t.status, (t.created_at AT TIME ZONE v_tz)::date,
      CASE WHEN t.no IS NOT NULL THEN app_private.document_number(f.branch_id, 'treasury_transfer', t.year, t.no) END,
      t.from_treasury_id, f.name, t.to_treasury_id, g.name, t.amount, f.currency, t.amount, g.currency, t.received_amount,
      CASE WHEN t.received_amount IS NOT NULL THEN t.amount - t.received_amount END, t.reference, t.value_date, t.close_reason, t.sent_by, t.created_at, t.version
    FROM app.treasury_transfers t
    JOIN app.treasuries f ON f.company_id = t.company_id AND f.id = t.from_treasury_id
    JOIN app.treasuries g ON g.company_id = t.company_id AND g.id = t.to_treasury_id
    WHERE t.company_id = c AND (p_kind IS NULL OR p_kind = 'transfer') AND (s.is_all OR f.branch_id = ANY (s.branches) OR g.branch_id = ANY (s.branches))
    UNION ALL
    SELECT x.id, 'exchange', 'posted', x.exchange_date, app_private.document_number(x.branch_id, 'exchange', x.year, x.no),
      x.from_treasury_id, f.name, x.to_treasury_id, g.name, x.amount_from, f.currency, x.amount_to, g.currency, NULL, x.base_to - x.base_from,
      x.reference, x.value_date, NULL, x.created_by, x.created_at, 1
    FROM app.treasury_exchanges x
    JOIN app.treasuries f ON f.company_id = x.company_id AND f.id = x.from_treasury_id
    JOIN app.treasuries g ON g.company_id = x.company_id AND g.id = x.to_treasury_id
    WHERE x.company_id = c AND (p_kind IS NULL OR p_kind = 'exchange') AND (s.is_all OR x.branch_id = ANY (s.branches))
  ) z (id, kind, status, doc_date, number, from_treasury_id, from_name, to_treasury_id, to_name, amount, from_currency, amount_to, to_currency,
       received_amount, diff, reference, value_date, close_reason, sent_by, created_at, version)
  WHERE (p_status IS NULL OR z.status = p_status) AND (p_from IS NULL OR z.doc_date >= p_from) AND (p_to IS NULL OR z.doc_date <= p_to)
    AND (p_after IS NULL OR z.id < p_after) AND app_private.q_match(p_q, z.number, z.reference, z.from_name, z.to_name)
  ORDER BY z.id DESC
  LIMIT 101;
END $$;

-- الأطراف التي لها دفعات مقدمة غير مخصصة وبنود مقابلة مفتوحة على الحساب نفسه (E3)، صف لكل طرف وحساباته فيه
CREATE FUNCTION app.list_unallocated_parties(p_after uuid)
RETURNS TABLE (id uuid, name text, kind text, accounts jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s record;
BEGIN
  PERFORM app_private.require_member();
  SELECT * INTO s FROM app_private.read_scope('{reports.finance,payments.collect,payments.disburse}');
  RETURN QUERY
  SELECT g.party_id, pt.name, pt.kind,
    jsonb_agg(jsonb_build_object('account_id', g.account_id, 'account', g.account_name, 'currency', g.currency, 'credit_open', g.credit_open,
      'debit_open', g.debit_open, 'credit_items', g.credit_items, 'debit_items', g.debit_items) ORDER BY g.account_name, g.currency)
  FROM (
    SELECT o.party_id, o.account_id, a.code || ' ' || a.name AS account_name, o.currency,
      sum(o.open) FILTER (WHERE o.side = 'credit') AS credit_open, sum(o.open) FILTER (WHERE o.side = 'debit') AS debit_open,
      count(*) FILTER (WHERE o.side = 'credit') AS credit_items, count(*) FILTER (WHERE o.side = 'debit') AS debit_items
    FROM app.open_items o
    JOIN app.journal_entries e ON e.company_id = o.company_id AND e.id = o.entry_id
    JOIN app.accounts a ON a.company_id = o.company_id AND a.id = o.account_id
    WHERE o.company_id = c AND o.open > 0 AND (s.is_all OR e.branch_id = ANY (s.branches)) AND (p_after IS NULL OR o.party_id < p_after)
    GROUP BY o.party_id, o.account_id, a.code, a.name, o.currency
    HAVING count(*) FILTER (WHERE o.side = 'credit') > 0 AND count(*) FILTER (WHERE o.side = 'debit') > 0
  ) g JOIN app.parties pt ON pt.company_id = c AND pt.id = g.party_id
  GROUP BY g.party_id, pt.name, pt.kind
  ORDER BY g.party_id DESC
  LIMIT 101;
END $$;

-- المسيرات: الأحدث أولاً بمجاميعها
CREATE FUNCTION app.list_payroll_runs(p_status text, p_after uuid)
RETURNS TABLE (id uuid, branch_id uuid, month date, status text, number text, gross_total numeric, net_total numeric, advance_total numeric, lines integer,
  prepared_by uuid, approved_by uuid, paid_by uuid, treasury_id uuid, unapprove_reason text, cancel_reason text, created_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s record;
BEGIN
  PERFORM app_private.require_member();
  SELECT * INTO s FROM app_private.read_scope('{payroll.view,payroll.manage,payroll.approve,reports.finance}');
  IF p_status IS NOT NULL AND p_status NOT IN ('draft', 'approved', 'paid', 'cancelled') THEN
    PERFORM app_private.invalid('status');
  END IF;
  RETURN QUERY
  SELECT r.id, r.branch_id, r.month, r.status,
    CASE WHEN r.no IS NOT NULL THEN app_private.document_number(r.branch_id, 'payroll', r.year, r.no) END,
    r.gross_total, (SELECT coalesce(sum(l.net), 0) FROM app.payroll_lines l WHERE l.company_id = c AND l.run_id = r.id),
    (SELECT coalesce(sum(l.advance_deduction), 0) FROM app.payroll_lines l WHERE l.company_id = c AND l.run_id = r.id),
    (SELECT count(*)::integer FROM app.payroll_lines l WHERE l.company_id = c AND l.run_id = r.id),
    r.prepared_by, r.approved_by, r.paid_by, r.treasury_id, r.unapprove_reason, r.cancel_reason, r.created_at, r.version
  FROM app.payroll_runs r
  WHERE r.company_id = c AND (p_status IS NULL OR r.status = p_status) AND (p_after IS NULL OR r.id < p_after) AND (s.is_all OR r.branch_id = ANY (s.branches))
  ORDER BY r.id DESC
  LIMIT 101;
END $$;

CREATE FUNCTION app.read_payroll_run(p_run uuid)
RETURNS TABLE (id uuid, branch_id uuid, month date, status text, number text, gross_total numeric, lines jsonb, prepared_by uuid, approved_by uuid,
  paid_by uuid, treasury_id uuid, accrual_entry_id uuid, payment_entry_id uuid, unapprove_reason text, cancel_reason text, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s record;
BEGIN
  PERFORM app_private.require_member();
  SELECT * INTO s FROM app_private.read_scope('{payroll.view,payroll.manage,payroll.approve,reports.finance}');
  RETURN QUERY
  SELECT r.id, r.branch_id, r.month, r.status,
    CASE WHEN r.no IS NOT NULL THEN app_private.document_number(r.branch_id, 'payroll', r.year, r.no) END, r.gross_total,
    (SELECT coalesce(jsonb_agg(jsonb_build_object('employee_id', l.employee_id, 'name', pt.name, 'base', l.base, 'allowances', l.allowances,
       'deductions', l.deductions, 'advance_deduction', l.advance_deduction, 'payable', l.payable, 'net', l.net) ORDER BY pt.name, l.employee_id), '[]'::jsonb)
     FROM app.payroll_lines l JOIN app.parties pt ON pt.company_id = l.company_id AND pt.id = l.employee_id
     WHERE l.company_id = c AND l.run_id = r.id),
    r.prepared_by, r.approved_by, r.paid_by, r.treasury_id, r.accrual_entry_id, r.payment_entry_id, r.unapprove_reason, r.cancel_reason, r.version
  FROM app.payroll_runs r WHERE r.company_id = c AND r.id = p_run AND (s.is_all OR r.branch_id = ANY (s.branches));
END $$;

-- السلف لكل موظف: الممنوح والمسترد والمحجوز في مسيرات لم تُصرف والمتاح للخصم أو السداد
CREATE FUNCTION app.list_advances(p_after uuid)
RETURNS TABLE (id uuid, name text, granted numeric, recovered numeric, reserved numeric, available numeric, last_granted date)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s record;
BEGIN
  PERFORM app_private.require_member();
  SELECT * INTO s FROM app_private.read_scope('{payroll.view,payroll.manage,payroll.approve,reports.finance}');
  RETURN QUERY
  SELECT a.employee_id, pt.name, sum(a.amount), sum(a.recovered),
    coalesce((SELECT sum(l.advance_deduction) FROM app.payroll_lines l JOIN app.payroll_runs r ON r.company_id = l.company_id AND r.id = l.run_id
              WHERE l.company_id = c AND l.employee_id = a.employee_id AND r.status <> 'paid'), 0),
    app_private.advance_available(a.employee_id), max(a.granted_at)
  FROM app.employee_advances a JOIN app.parties pt ON pt.company_id = a.company_id AND pt.id = a.employee_id
  WHERE a.company_id = c AND (p_after IS NULL OR a.employee_id < p_after) AND (s.is_all OR (SELECT t.branch_id FROM app.treasuries t WHERE t.company_id = c AND t.id = a.treasury_id) = ANY (s.branches))
  GROUP BY a.employee_id, pt.name
  ORDER BY a.employee_id DESC
  LIMIT 101;
END $$;

-- سياسات الموافقة السارية بخطواتها
CREATE FUNCTION app.list_approval_policies(p_after uuid)
RETURNS TABLE (id uuid, operation text, branch_id uuid, min_amount numeric, version integer, steps jsonb, created_by uuid, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s record;
BEGIN
  PERFORM app_private.require_member();
  SELECT * INTO s FROM app_private.read_scope('{approvals.manage,reports.finance}');
  RETURN QUERY
  SELECT x.id, x.operation, x.branch_id, x.min_amount, x.version,
    (SELECT coalesce(jsonb_agg(jsonb_build_object('step', st.step_no, 'permission', st.permission_key, 'approvers', st.approvers_required) ORDER BY st.step_no), '[]'::jsonb)
     FROM app.approval_steps st WHERE st.company_id = c AND st.policy_id = x.id),
    x.created_by, x.created_at
  FROM app.approval_policies x
  WHERE x.company_id = c AND x.status = 'active' AND (p_after IS NULL OR x.id < p_after) AND (s.is_all OR x.branch_id IS NULL OR x.branch_id = ANY (s.branches))
  ORDER BY x.id DESC
  LIMIT 101;
END $$;

CREATE FUNCTION app.read_finance_draft(p_draft uuid)
RETURNS TABLE (id uuid, kind text, status text, branch_id uuid, doc_date date, party_id uuid, amount numeric, reference text, description text, body jsonb,
  document_id uuid, approval_id uuid, approval_status text, updated_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s record;
BEGIN
  PERFORM app_private.require_member();
  SELECT * INTO s FROM app_private.read_scope('{payments.collect,payments.disburse,expenses.create}');
  RETURN QUERY
  SELECT d.id, d.kind, d.status, d.branch_id, d.doc_date, d.party_id, d.amount, d.reference, d.description, d.body, d.document_id, d.approval_id,
    ar.status, d.updated_at, d.version
  FROM app.finance_drafts d LEFT JOIN app.approval_requests ar ON ar.company_id = d.company_id AND ar.id = d.approval_id
  WHERE d.company_id = c AND d.id = p_draft AND app_private.can((app_private.finance_draft_target(d.kind)).permission, d.branch_id);
END $$;

GRANT EXECUTE ON FUNCTION app.list_vouchers(text, text, date, date, uuid), app.list_expenses(text, text, date, date, uuid),
  app.list_treasury_moves(text, text, text, date, date, uuid), app.list_unallocated_parties(uuid), app.list_payroll_runs(text, uuid),
  app.read_payroll_run(uuid), app.list_advances(uuid), app.list_approval_policies(uuid), app.read_finance_draft(uuid) TO qayd_app;
