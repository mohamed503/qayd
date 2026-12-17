-- R6-5: ورديات نقطة البيع والدرج (P1–P8، P28). الدرج = خزينة نقطة البيع (treasuries.register_id).
-- وردية واحدة غير مغلقة لكل درج ولكل كاشير. الفتح بعدّ؛ فرقه قيد cash_count_difference بمرجع الوردية السابقة.
-- الإغلاق بعدٍّ أعمى: المتوقع = رصيد الدرج الدفتري؛ الفرق ضمن السقف ⇒ يُقيَّد ويُغلق، وفوقه ⇒ «بانتظار اعتماد» بلا إعادة عدّ.
-- التوريد والتعزيز يلفّان تحويلات الخزائن القائمة. ويصير بند open_shift في قائمة الإقفال حقيقياً.
SET LOCAL ROLE qayd_owner;

ALTER TABLE app.document_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.document_types (doc_type, prefix, name) VALUES ('pos_shift', 'SH', 'وردية نقطة بيع');
ALTER TABLE app.document_types FORCE ROW LEVEL SECURITY;

-- 1. الجداول -----------------------------------------------------------------------------------------------------------
CREATE TABLE app.pos_shifts (
  company_id          uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id                  uuid NOT NULL,
  register_id         uuid NOT NULL,
  treasury_id         uuid NOT NULL,
  branch_id           uuid NOT NULL,
  year                smallint NOT NULL CHECK (year BETWEEN 2000 AND 2199),
  no                  bigint NOT NULL CHECK (no > 0),
  status              text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'pending', 'closed')),
  opened_by           uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  opened_at           timestamptz NOT NULL DEFAULT now(),
  opening_book        numeric(18,3) NOT NULL CHECK (opening_book >= 0),
  opening_count       numeric(18,3) NOT NULL CHECK (opening_count >= 0),
  opening_difference  numeric(18,3) NOT NULL,
  previous_shift_id   uuid,
  opening_approval_id uuid,
  opening_reviewed_by uuid REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  opening_reviewed_at timestamptz,
  closed_count        numeric(18,3) CHECK (closed_count >= 0),
  expected            numeric(18,3) CHECK (expected >= 0),
  close_difference    numeric(18,3),
  counted_by          uuid REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  counted_at          timestamptz,
  closed_at           timestamptz,
  approved_by         uuid REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  close_approval_id   uuid,
  version             integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  FOREIGN KEY (company_id, register_id) REFERENCES app.pos_registers (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, treasury_id) REFERENCES app.treasuries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, previous_shift_id) REFERENCES app.pos_shifts (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, opening_approval_id) REFERENCES app.pos_approval_tokens (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, close_approval_id) REFERENCES app.pos_approval_tokens (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK (previous_shift_id IS DISTINCT FROM id),
  CHECK (opening_difference = opening_count - opening_book),
  CHECK ((opening_reviewed_by IS NULL) = (opening_reviewed_at IS NULL)),
  CHECK ((status = 'open') = (closed_count IS NULL)),
  CHECK ((closed_count IS NULL) = (expected IS NULL) AND (expected IS NULL) = (close_difference IS NULL)
     AND (close_difference IS NULL) = (counted_by IS NULL) AND (counted_by IS NULL) = (counted_at IS NULL)),
  CHECK (close_difference IS NULL OR close_difference = closed_count - expected),
  CHECK ((status = 'closed') = (closed_at IS NOT NULL)),
  CHECK (approved_by IS NULL OR status = 'closed')
);
CREATE UNIQUE INDEX pos_shifts_one_per_register ON app.pos_shifts (company_id, register_id) WHERE status <> 'closed';
CREATE UNIQUE INDEX pos_shifts_one_per_cashier ON app.pos_shifts (company_id, opened_by) WHERE status <> 'closed';
CREATE UNIQUE INDEX pos_shifts_number ON app.pos_shifts (company_id, branch_id, year, no);
CREATE INDEX pos_shifts_register_idx ON app.pos_shifts (company_id, register_id, opened_at DESC);
CREATE INDEX pos_shifts_treasury_idx ON app.pos_shifts (company_id, treasury_id);
CREATE INDEX pos_shifts_previous_idx ON app.pos_shifts (company_id, previous_shift_id);
CREATE INDEX pos_shifts_opening_approval_idx ON app.pos_shifts (company_id, opening_approval_id);
CREATE INDEX pos_shifts_close_approval_idx ON app.pos_shifts (company_id, close_approval_id);
CREATE INDEX pos_shifts_opened_by_idx ON app.pos_shifts (opened_by);
CREATE INDEX pos_shifts_reviewed_by_idx ON app.pos_shifts (opening_reviewed_by);
CREATE INDEX pos_shifts_counted_by_idx ON app.pos_shifts (counted_by);
CREATE INDEX pos_shifts_approved_by_idx ON app.pos_shifts (approved_by);
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.pos_shifts FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.pos_shifts FOR EACH ROW
  EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'register_id', 'treasury_id', 'branch_id', 'year', 'no', 'opened_by', 'opened_at',
    'opening_book', 'opening_count', 'opening_difference', 'previous_shift_id', 'opening_approval_id', 'created_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.pos_shifts FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
ALTER TABLE app.pos_shifts ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.pos_shifts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.pos_shifts FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

-- العدّ بالفئات (اختياري): مرة للفتح ومرة للإغلاق، ولا يُعدَّل.
CREATE TABLE app.pos_shift_counts (
  company_id   uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  shift_id     uuid NOT NULL,
  phase        text NOT NULL CHECK (phase IN ('open', 'close')),
  denomination numeric(18,3) NOT NULL CHECK (denomination > 0),
  quantity     integer NOT NULL CHECK (quantity BETWEEN 0 AND 100000),
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, shift_id, phase, denomination),
  FOREIGN KEY (company_id, shift_id) REFERENCES app.pos_shifts (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE TRIGGER t40_keep BEFORE DELETE ON app.pos_shift_counts FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
ALTER TABLE app.pos_shift_counts ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.pos_shift_counts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.pos_shift_counts FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

-- حركات الصندوق المربوطة بالوردية: كل حركة تحويل خزائن قائم (P28).
CREATE TABLE app.pos_shift_moves (
  company_id  uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  transfer_id uuid NOT NULL,
  shift_id    uuid NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('drop', 'float')),
  amount      numeric(18,3) NOT NULL CHECK (amount > 0),
  reason      text CHECK (reason IS NULL OR char_length(reason) BETWEEN 3 AND 300),
  approval_id uuid,
  created_by  uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, transfer_id),
  FOREIGN KEY (company_id, transfer_id) REFERENCES app.treasury_transfers (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, shift_id) REFERENCES app.pos_shifts (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, approval_id) REFERENCES app.pos_approval_tokens (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX pos_shift_moves_shift_idx ON app.pos_shift_moves (company_id, shift_id);
CREATE INDEX pos_shift_moves_approval_idx ON app.pos_shift_moves (company_id, approval_id);
CREATE INDEX pos_shift_moves_created_by_idx ON app.pos_shift_moves (created_by);
CREATE TRIGGER t40_keep BEFORE DELETE ON app.pos_shift_moves FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
ALTER TABLE app.pos_shift_moves ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.pos_shift_moves FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.pos_shift_moves FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

-- رمز الموافقة يُربط بالوردية الآن وقد صار جدولها موجوداً.
ALTER TABLE app.pos_approval_tokens ADD FOREIGN KEY (company_id, shift_id) REFERENCES app.pos_shifts (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX pos_approval_tokens_shift_idx ON app.pos_approval_tokens (company_id, shift_id);

-- 2. أدوات ------------------------------------------------------------------------------------------------------------
CREATE FUNCTION app_private.pos_register_row(p_register uuid) RETURNS app.pos_registers
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE r app.pos_registers;
BEGIN
  SELECT * INTO r FROM app.pos_registers x WHERE x.company_id = app.company_id() AND x.id = p_register AND x.status = 'active';
  IF r.id IS NULL THEN
    PERFORM app_private.invalid('register');
  END IF;
  RETURN r;
END $$;

CREATE FUNCTION app_private.pos_drawer_of(p_register uuid) RETURNS app.treasuries
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE t app.treasuries;
BEGIN
  SELECT * INTO t FROM app.treasuries x WHERE x.company_id = app.company_id() AND x.register_id = p_register AND x.kind = 'drawer' AND x.status = 'active';
  IF t.id IS NULL THEN
    RAISE EXCEPTION 'register has no drawer' USING ERRCODE = 'QDSTA', DETAIL = 'NO_DRAWER';
  END IF;
  RETURN t;
END $$;

CREATE FUNCTION app_private.pos_drawer_book(p_treasury uuid) RETURNS numeric
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT coalesce((SELECT b.balance FROM app.treasury_balances b WHERE b.company_id = app.company_id() AND b.treasury_id = p_treasury), 0)::numeric(18,3)
$$;

-- الوردية بقفل، مع حصر سياق المشغّل في نقطة بيعه.
CREATE FUNCTION app_private.pos_shift_for_update(p jsonb) RETURNS app.pos_shifts
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  s app.pos_shifts;
  v_op uuid := app_private.operator_register();
BEGIN
  IF coalesce(p ->> 'shift', '') !~ '^[0-9a-f-]{36}$' THEN
    PERFORM app_private.invalid('shift');
  END IF;
  SELECT * INTO s FROM app.pos_shifts x WHERE x.company_id = app.company_id() AND x.id = (p ->> 'shift')::uuid FOR UPDATE;
  IF s.id IS NULL THEN
    PERFORM app_private.require_any('pos.sell');
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_op IS NOT NULL AND v_op <> s.register_id THEN
    RAISE EXCEPTION 'operator scope' USING ERRCODE = 'QDOPS';
  END IF;
  RETURN s;
END $$;

-- آخر وردية مغلقة على نقطة البيع (مرجع فرق الافتتاح).
CREATE FUNCTION app_private.pos_last_closed(p_register uuid) RETURNS app.pos_shifts
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT x.* FROM app.pos_shifts x WHERE x.company_id = app.company_id() AND x.register_id = p_register AND x.status = 'closed'
  ORDER BY x.closed_at DESC, x.no DESC LIMIT 1
$$;

-- سقف فرق الكاشير: حدّه على pos.shift.close_own، وإلا إعداد المتجر.
CREATE FUNCTION app_private.pos_shift_cap(p_branch uuid, p_register uuid) RETURNS numeric
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v numeric := app_private.effective_limit('pos.cash_difference_max', p_branch, NULL, p_register);
BEGIN
  RETURN CASE WHEN v > 0 THEN v ELSE (app_private.pos_settings_of(app.company_id())).cash_difference_max END;
END $$;

-- الفئات: [{value, quantity}] مجموعها = المعدود؛ تُعاد مرتبة أو NULL.
CREATE FUNCTION app_private.pos_denominations(p jsonb, p_total numeric) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  e jsonb;
  v_val numeric(18,3);
  v_qty integer;
  v_sum numeric(18,3) := 0;
  v_out jsonb := '[]';
BEGIN
  IF p IS NULL OR jsonb_typeof(p) = 'null' THEN
    RETURN NULL;
  END IF;
  IF jsonb_typeof(p) <> 'array' OR jsonb_array_length(p) NOT BETWEEN 1 AND 30 THEN
    PERFORM app_private.invalid('denominations');
  END IF;
  FOR e IN SELECT x FROM jsonb_array_elements(p) x LOOP
    IF jsonb_typeof(e) <> 'object' OR jsonb_typeof(e -> 'quantity') <> 'number' OR (e ->> 'quantity') !~ '^[0-9]{1,6}$' THEN
      PERFORM app_private.invalid('denominations');
    END IF;
    v_val := app_private.parse_amount(e -> 'value', 'denominations');
    v_qty := (e ->> 'quantity')::integer;
    IF v_val <= 0 OR v_qty > 100000 OR v_out @> jsonb_build_array(jsonb_build_object('value', v_val)) THEN
      PERFORM app_private.invalid('denominations');
    END IF;
    v_sum := v_sum + v_val * v_qty;
    v_out := v_out || jsonb_build_array(jsonb_build_object('value', v_val, 'quantity', v_qty));
  END LOOP;
  IF v_sum <> p_total THEN
    PERFORM app_private.invalid_why('denominations', 'SUM_MISMATCH', NULL);
  END IF;
  RETURN v_out;
END $$;

CREATE FUNCTION app_private.pos_save_counts(p_shift uuid, p_phase text, p_denoms jsonb) RETURNS void
LANGUAGE sql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
  INSERT INTO app.pos_shift_counts (company_id, shift_id, phase, denomination, quantity)
  SELECT app.company_id(), p_shift, p_phase, (e ->> 'value')::numeric, (e ->> 'quantity')::integer
  FROM jsonb_array_elements(coalesce(p_denoms, '[]')) e
$$;

-- قيد فرق العد على الدرج (صفر ⇒ لا قيد).
CREATE FUNCTION app_private.pos_post_difference(p_op uuid, p_shift uuid, t app.treasuries, p_diff numeric) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF p_diff <> 0 THEN
    PERFORM app_private.ledger_post(p_op, 'cash_count_difference', 'pos_shift', p_shift, app_private.op_date(p_op), t.branch_id,
      jsonb_build_object('amount', abs(p_diff)), jsonb_build_object('direction', CASE WHEN p_diff < 0 THEN 'short' ELSE 'over' END),
      app_private.subledger_context(t.id, NULL, NULL));
  END IF;
END $$;

-- بصمات الموافقات غير السلة (تُحسب بالصيغة نفسها عند الطلب وعند الاستهلاك).
CREATE FUNCTION app_private.pos_fp_opening(p_register uuid, p_previous uuid, p_count numeric) RETURNS bytea
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT app_private.pos_fp('opening', app.company_id()::text, p_register::text, p_previous::text, p_count::numeric(18,3)::text)
$$;
CREATE FUNCTION app_private.pos_fp_close(s app.pos_shifts) RETURNS bytea
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT app_private.pos_fp('close', s.company_id::text, s.register_id::text, s.id::text, s.closed_count::text)
$$;
CREATE FUNCTION app_private.pos_fp_move(s app.pos_shifts, p_kind text, p_ref text, p_amount numeric) RETURNS bytea
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT app_private.pos_fp('cash_move', s.company_id::text, s.register_id::text, s.id::text, p_kind, p_ref, p_amount::numeric(18,3)::text)
$$;

-- 3. الفتح ---------------------------------------------------------------------------------------------------------------
CREATE FUNCTION app_private.do_pos_open_shift(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  u uuid := app.user_id();
  v_reg uuid := app_private.pos_register_arg(p);
  r app.pos_registers;
  d app.treasuries;
  prev app.pos_shifts;
  v_count numeric(18,3);
  v_denoms jsonb;
  v_book numeric(18,3);
  v_diff numeric(18,3);
  v_tok uuid;
  v_approver uuid;
  v_id uuid := app_private.new_id();
  v_date date := app_private.op_date(p_op);
  v_no bigint;
  v_con text;
BEGIN
  r := app_private.pos_register_row(v_reg);
  PERFORM app_private.require('pos.shift.open', r.branch_id, NULL, r.id);
  d := app_private.pos_drawer_of(r.id);
  v_count := app_private.parse_amount(p -> 'openingCount', 'openingCount');
  v_denoms := app_private.pos_denominations(p -> 'denominations', v_count);
  PERFORM app_private.lock_period_shared(c);
  PERFORM 1 FROM app.treasuries x WHERE x.company_id = c AND x.id = d.id FOR NO KEY UPDATE;
  IF EXISTS (SELECT 1 FROM app.pos_shifts x WHERE x.company_id = c AND x.register_id = r.id AND x.status <> 'closed') THEN
    RAISE EXCEPTION 'shift already open on register' USING ERRCODE = 'QDSTA', DETAIL = 'SHIFT_ALREADY_OPEN';
  END IF;
  IF EXISTS (SELECT 1 FROM app.pos_shifts x WHERE x.company_id = c AND x.opened_by = u AND x.status <> 'closed') THEN
    RAISE EXCEPTION 'cashier has an open shift' USING ERRCODE = 'QDSTA', DETAIL = 'CASHIER_HAS_SHIFT';
  END IF;
  prev := app_private.pos_last_closed(r.id);
  v_book := app_private.pos_drawer_book(d.id);
  v_diff := v_count - v_book;
  IF v_diff <> 0 AND abs(v_diff) > app_private.pos_shift_cap(r.branch_id, r.id)
     AND (app_private.pos_policy_for(u, r.id, 'close_difference')).mode <> 'allow' THEN
    IF p -> 'approval' IS NULL OR jsonb_typeof(p -> 'approval') = 'null' THEN
      RAISE EXCEPTION 'approval required' USING ERRCODE = 'QDSTA', DETAIL = 'APPROVAL_REQUIRED';
    END IF;
    v_tok := app_private.consume_approval(p -> 'approval', 'opening_difference', abs(v_diff), app_private.pos_fp_opening(r.id, prev.id, v_count), r.id);
    SELECT x.approved_by INTO v_approver FROM app.pos_approval_tokens x WHERE x.company_id = c AND x.id = v_tok;
  END IF;
  v_no := app_private.next_document_no(r.branch_id, 'pos_shift', extract(year FROM v_date)::int);
  BEGIN
    INSERT INTO app.pos_shifts (company_id, id, register_id, treasury_id, branch_id, year, no, opened_by, opening_book, opening_count, opening_difference,
      previous_shift_id, opening_approval_id, opening_reviewed_by, opening_reviewed_at)
    VALUES (c, v_id, r.id, d.id, r.branch_id, extract(year FROM v_date)::smallint, v_no, u, v_book, v_count, v_diff,
      prev.id, v_tok, v_approver, CASE WHEN v_approver IS NOT NULL THEN now() END);
  EXCEPTION WHEN unique_violation THEN
    GET STACKED DIAGNOSTICS v_con = CONSTRAINT_NAME;
    RAISE EXCEPTION 'shift conflict' USING ERRCODE = 'QDSTA',
      DETAIL = CASE v_con WHEN 'pos_shifts_one_per_cashier' THEN 'CASHIER_HAS_SHIFT' ELSE 'SHIFT_ALREADY_OPEN' END;
  END;
  PERFORM app_private.pos_save_counts(v_id, 'open', v_denoms);
  PERFORM app_private.pos_post_difference(p_op, v_id, d, v_diff);
  PERFORM app_private.record_company_event(c, u, 'pos_shift_opened', v_id);
  RETURN app_private.res('pos_shift', v_id, 1);
END $$;

-- مراجعة فرق الافتتاح ضمن السقف: مشرف غير الفاتح.
CREATE FUNCTION app_private.do_pos_review_opening_difference(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  s app.pos_shifts;
  v_ver integer;
BEGIN
  IF app_private.operator_register() IS NOT NULL THEN
    RAISE EXCEPTION 'operator scope' USING ERRCODE = 'QDOPS';
  END IF;
  s := app_private.pos_shift_for_update(p);
  PERFORM app_private.require('pos.shift.close_any', s.branch_id, NULL, s.register_id);
  IF s.opening_difference = 0 OR s.opening_reviewed_by IS NOT NULL THEN
    RAISE EXCEPTION 'nothing to review' USING ERRCODE = 'QDSTA', DETAIL = 'OPENING_REVIEWED';
  END IF;
  IF s.opened_by = app.user_id() THEN
    RAISE EXCEPTION 'separation of duties: pos.shift.open x pos.shift.close_any' USING ERRCODE = 'QDSOD';
  END IF;
  UPDATE app.pos_shifts x SET opening_reviewed_by = app.user_id(), opening_reviewed_at = now()
  WHERE x.company_id = s.company_id AND x.id = s.id RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(s.company_id, app.user_id(), 'pos_opening_reviewed', s.id);
  RETURN app_private.res('pos_shift', s.id, v_ver);
END $$;

-- 4. الإغلاق ------------------------------------------------------------------------------------------------------------
CREATE FUNCTION app_private.pos_finalize_shift(p_op uuid, s app.pos_shifts, p_approver uuid, p_token uuid) RETURNS integer
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  d app.treasuries;
  v_ver integer;
BEGIN
  SELECT * INTO d FROM app.treasuries x WHERE x.company_id = s.company_id AND x.id = s.treasury_id;
  PERFORM app_private.pos_post_difference(p_op, s.id, d, s.close_difference);
  UPDATE app.pos_shifts x SET status = 'closed', closed_at = now(), approved_by = p_approver, close_approval_id = p_token
  WHERE x.company_id = s.company_id AND x.id = s.id RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(s.company_id, app.user_id(), 'pos_shift_closed', s.id);
  RETURN v_ver;
END $$;

CREATE FUNCTION app_private.do_pos_close_shift(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  u uuid := app.user_id();
  s app.pos_shifts;
  v_count numeric(18,3);
  v_denoms jsonb;
  v_expected numeric(18,3);
  v_tok uuid;
  v_approver uuid;
  v_ver integer;
BEGIN
  s := app_private.pos_shift_for_update(p);
  IF s.opened_by = u THEN
    PERFORM app_private.require('pos.shift.close_own', s.branch_id, NULL, s.register_id);
  ELSE
    PERFORM app_private.require('pos.shift.close_any', s.branch_id, NULL, s.register_id);
  END IF;
  IF s.status = 'closed' THEN
    RAISE EXCEPTION 'shift closed' USING ERRCODE = 'QDSTA', DETAIL = 'SHIFT_CLOSED';
  END IF;
  v_count := app_private.parse_amount(p -> 'count', 'count');
  PERFORM app_private.lock_period_shared(c);
  PERFORM 1 FROM app.treasuries x WHERE x.company_id = c AND x.id = s.treasury_id FOR NO KEY UPDATE;

  IF s.status = 'open' THEN
    v_denoms := app_private.pos_denominations(p -> 'denominations', v_count);
    v_expected := app_private.pos_drawer_book(s.treasury_id);
    UPDATE app.pos_shifts x SET status = 'pending', closed_count = v_count, expected = v_expected, close_difference = v_count - v_expected,
      counted_by = u, counted_at = now()
    WHERE x.company_id = c AND x.id = s.id RETURNING x.* INTO s;
    PERFORM app_private.pos_save_counts(s.id, 'close', v_denoms);
    IF s.close_difference = 0 OR abs(s.close_difference) <= app_private.pos_shift_cap(s.branch_id, s.register_id)
       OR (app_private.pos_policy_for(u, s.register_id, 'close_difference')).mode = 'allow' THEN
      v_ver := app_private.pos_finalize_shift(p_op, s, NULL, NULL);
    ELSE
      PERFORM app_private.record_company_event(c, u, 'pos_shift_pending', s.id);
      v_ver := s.version;
    END IF;
    RETURN app_private.res('pos_shift', s.id, v_ver);
  END IF;

  -- بانتظار الاعتماد: لا إعادة عدّ؛ العدّ المرسل يطابق المحفوظ.
  IF v_count <> s.closed_count THEN
    RAISE EXCEPTION 'count differs from the submitted count' USING ERRCODE = 'QDSTA', DETAIL = 'COUNT_MISMATCH';
  END IF;
  IF p -> 'approval' IS NOT NULL AND jsonb_typeof(p -> 'approval') <> 'null' THEN
    v_tok := app_private.consume_approval(p -> 'approval', 'close_difference', abs(s.close_difference), app_private.pos_fp_close(s), s.register_id);
    SELECT x.approved_by INTO v_approver FROM app.pos_approval_tokens x WHERE x.company_id = c AND x.id = v_tok;
  ELSIF s.opened_by = u THEN
    RAISE EXCEPTION 'approval required' USING ERRCODE = 'QDSTA', DETAIL = 'APPROVAL_REQUIRED';
  ELSE
    -- مشرف بجلسته: يحمل pos.approve وسقفه يغطي الفرق.
    PERFORM app_private.require('pos.approve', s.branch_id, NULL, s.register_id);
    IF abs(s.close_difference) > app_private.pos_approver_cap('close_difference', s.branch_id, s.register_id) THEN
      RAISE EXCEPTION 'over approver cap' USING ERRCODE = 'QDSTA', DETAIL = 'APPROVAL_OVER_CAP';
    END IF;
    v_approver := u;
  END IF;
  v_ver := app_private.pos_finalize_shift(p_op, s, v_approver, v_tok);
  RETURN app_private.res('pos_shift', s.id, v_ver);
END $$;

-- 5. حركة الصندوق ------------------------------------------------------------------------------------------------------
CREATE FUNCTION app_private.pos_open_shift_of(p jsonb) RETURNS app.pos_shifts
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE s app.pos_shifts := app_private.pos_shift_for_update(p);
BEGIN
  IF s.opened_by <> app.user_id() THEN
    PERFORM app_private.require('pos.shift.close_any', s.branch_id, NULL, s.register_id);
  ELSE
    PERFORM app_private.require('pos.sell', s.branch_id, NULL, s.register_id);
  END IF;
  IF s.status = 'pending' THEN
    RAISE EXCEPTION 'shift pending' USING ERRCODE = 'QDSTA', DETAIL = 'SHIFT_PENDING';
  ELSIF s.status = 'closed' THEN
    RAISE EXCEPTION 'shift closed' USING ERRCODE = 'QDSTA', DETAIL = 'SHIFT_CLOSED';
  END IF;
  RETURN s;
END $$;

-- توريد من الدرج: تحويل خزائن إلى خزنة (يبقى في الطريق حتى يستلمه المحاسب).
CREATE FUNCTION app_private.do_pos_cash_drop(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s app.pos_shifts := app_private.pos_open_shift_of(p);
  d app.treasuries;
  t app.treasuries;
  v_amt numeric(18,3);
  v_reason text := nullif(btrim(coalesce(p ->> 'reason', '')), '');
  v_tok uuid;
  v_tr uuid := app_private.new_id();
  v_date date := app_private.op_date(p_op);
  v_entry uuid;
  v_no bigint;
  v_to uuid;
BEGIN
  SELECT * INTO d FROM app.treasuries x WHERE x.company_id = c AND x.id = s.treasury_id;
  v_amt := app_private.parse_amount(p -> 'amount', 'amount');
  IF v_amt <= 0 THEN
    PERFORM app_private.invalid('amount');
  END IF;
  IF v_reason IS NOT NULL AND char_length(v_reason) NOT BETWEEN 3 AND 300 THEN
    PERFORM app_private.invalid('reason');
  END IF;
  IF p ? 'to' AND jsonb_typeof(p -> 'to') <> 'null' THEN
    IF coalesce(p ->> 'to', '') !~ '^[0-9a-f-]{36}$' THEN
      PERFORM app_private.invalid('to');
    END IF;
    t := app_private.treasury_of((p ->> 'to')::uuid, 'to');
  ELSE
    SELECT x.id INTO v_to FROM app.treasuries x
    WHERE x.company_id = c AND x.branch_id = d.branch_id AND x.kind = 'safe' AND x.status = 'active' AND x.currency = d.currency;
    IF NOT FOUND OR (SELECT count(*) FROM app.treasuries x WHERE x.company_id = c AND x.branch_id = d.branch_id AND x.kind = 'safe'
                     AND x.status = 'active' AND x.currency = d.currency) <> 1 THEN
      PERFORM app_private.invalid_why('to', 'NO_DEFAULT_SAFE', NULL);
    END IF;
    t := app_private.treasury_of(v_to, 'to');
  END IF;
  IF t.id = d.id OR t.kind = 'drawer' THEN
    PERFORM app_private.invalid('to');
  END IF;
  IF t.currency <> d.currency THEN
    PERFORM app_private.invalid_why('to', 'CURRENCY_MISMATCH', NULL);
  END IF;
  -- الرصيد قبل البوابة: لا يُستهلك رمز موافقة على إيداع مستحيل.
  PERFORM 1 FROM app.treasuries x WHERE x.company_id = c AND x.id = d.id FOR NO KEY UPDATE;
  IF v_amt > app_private.pos_drawer_book(d.id) THEN
    PERFORM app_private.invalid_why('amount', 'EXCEEDS_DRAWER', NULL);
  END IF;
  v_tok := app_private.pos_gate('cash_move', v_amt, app_private.pos_fp_move(s, 'drop', NULL, v_amt), p -> 'approval', s.register_id);
  v_no := app_private.next_document_no(d.branch_id, 'treasury_transfer', extract(year FROM v_date)::int);
  v_entry := app_private.ledger_post(p_op, 'treasury_transfer_out', 'treasury_transfer', v_tr, v_date, d.branch_id,
    jsonb_build_object('amount', v_amt), '{}', app_private.subledger_context(d.id, t.id, NULL));
  INSERT INTO app.treasury_transfers (company_id, id, from_treasury_id, to_treasury_id, amount, sent_by, sent_entry_id, reference, year, no)
  VALUES (c, v_tr, d.id, t.id, v_amt, app.user_id(), v_entry, app_private.document_number(s.branch_id, 'pos_shift', s.year, s.no),
    extract(year FROM v_date)::smallint, v_no);
  INSERT INTO app.pos_shift_moves (company_id, transfer_id, shift_id, kind, amount, reason, approval_id, created_by)
  VALUES (c, v_tr, s.id, 'drop', v_amt, v_reason, v_tok, app.user_id());
  PERFORM app_private.record_company_event(c, app.user_id(), 'pos_cash_dropped', s.id);
  RETURN app_private.res('pos_shift', s.id, s.version);
END $$;

-- تعزيز الدرج: استلام تحويل معلّق موجّه إلى الدرج كاملاً (المرسل غير المستلم).
CREATE FUNCTION app_private.do_pos_receive_float(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s app.pos_shifts := app_private.pos_open_shift_of(p);
  d app.treasuries;
  tr app.treasury_transfers;
  v_tok uuid;
  v_entry uuid;
BEGIN
  SELECT * INTO d FROM app.treasuries x WHERE x.company_id = c AND x.id = s.treasury_id;
  IF coalesce(p ->> 'transfer', '') !~ '^[0-9a-f-]{36}$' THEN
    PERFORM app_private.invalid('transfer');
  END IF;
  SELECT * INTO tr FROM app.treasury_transfers x WHERE x.company_id = c AND x.id = (p ->> 'transfer')::uuid FOR UPDATE;
  IF tr.id IS NULL OR tr.to_treasury_id <> d.id THEN
    PERFORM app_private.invalid('transfer');
  END IF;
  IF tr.status <> 'sent' THEN
    RAISE EXCEPTION 'transfer is %', tr.status USING ERRCODE = 'QDSTA', DETAIL = CASE tr.status WHEN 'received' THEN 'TRANSFER_RECEIVED' ELSE 'TRANSFER_CLOSED' END;
  END IF;
  IF tr.sent_by = app.user_id() THEN
    RAISE EXCEPTION 'separation of duties: treasury.transfer x pos.receive_float' USING ERRCODE = 'QDSOD';
  END IF;
  v_tok := app_private.pos_gate('cash_move', tr.amount, app_private.pos_fp_move(s, 'float', tr.id::text, tr.amount), p -> 'approval', s.register_id);
  PERFORM 1 FROM app.treasuries x WHERE x.company_id = c AND x.id = d.id FOR NO KEY UPDATE;
  v_entry := app_private.ledger_post(p_op, 'treasury_transfer_in', 'treasury_transfer', tr.id, app_private.op_date(p_op), d.branch_id,
    jsonb_build_object('amount', tr.amount), '{}', app_private.subledger_context(d.id, d.id, NULL));
  UPDATE app.treasury_transfers x SET status = 'received', received_amount = tr.amount, received_by = app.user_id(), received_entry_id = v_entry
  WHERE x.company_id = c AND x.id = tr.id;
  INSERT INTO app.pos_shift_moves (company_id, transfer_id, shift_id, kind, amount, approval_id, created_by)
  VALUES (c, tr.id, s.id, 'float', tr.amount, v_tok, app.user_id());
  PERFORM app_private.record_company_event(c, app.user_id(), 'pos_float_received', s.id);
  RETURN app_private.res('pos_shift', s.id, s.version);
END $$;

-- 6. طلب موافقة: الخادم يحسب القيمة والبصمة؛ الطالب لا يرى القيمة (الإغلاق الأعمى).
CREATE FUNCTION app_private.do_pos_request_approval(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  u uuid := app.user_id();
  v_action text := p ->> 'action';
  s app.pos_shifts;
  r app.pos_registers;
  d app.treasuries;
  prev app.pos_shifts;
  tr app.treasury_transfers;
  v_reg uuid;
  v_value numeric(18,3);
  v_fp bytea;
  v_count numeric(18,3);
  v_cart jsonb := p -> 'cart';
  v_id uuid := app_private.new_id();
BEGIN
  IF v_action IS NULL OR NOT (v_action = ANY (app_private.pos_actions() || '{opening_difference}'::text[])) THEN
    PERFORM app_private.invalid('action');
  END IF;
  IF p ? 'shift' AND jsonb_typeof(p -> 'shift') <> 'null' THEN
    s := app_private.pos_shift_for_update(p);
    v_reg := s.register_id;
  ELSE
    v_reg := app_private.pos_register_arg(p);
  END IF;
  r := app_private.pos_register_row(v_reg);
  PERFORM app_private.require('pos.sell', r.branch_id, NULL, r.id);
  IF s.id IS NOT NULL AND s.opened_by <> u THEN
    RAISE EXCEPTION 'not your shift' USING ERRCODE = 'QDSTA', DETAIL = 'SHIFT_NOT_YOURS';
  END IF;

  IF v_action = 'opening_difference' THEN
    d := app_private.pos_drawer_of(r.id);
    prev := app_private.pos_last_closed(r.id);
    v_count := app_private.parse_amount(p -> 'count', 'count');
    v_value := abs(v_count - app_private.pos_drawer_book(d.id));
    IF v_value = 0 THEN
      PERFORM app_private.invalid('count');
    END IF;
    v_fp := app_private.pos_fp_opening(r.id, prev.id, v_count);
    s := NULL;
  ELSIF v_action = 'close_difference' THEN
    IF s.id IS NULL THEN
      PERFORM app_private.invalid('shift');
    ELSIF s.status <> 'pending' THEN
      RAISE EXCEPTION 'shift not pending' USING ERRCODE = 'QDSTA', DETAIL = 'SHIFT_NOT_PENDING';
    END IF;
    v_value := abs(s.close_difference);
    v_fp := app_private.pos_fp_close(s);
  ELSIF v_action = 'cash_move' THEN
    IF s.id IS NULL THEN
      PERFORM app_private.invalid('shift');
    ELSIF s.status <> 'open' THEN
      RAISE EXCEPTION 'shift %', s.status USING ERRCODE = 'QDSTA', DETAIL = CASE s.status WHEN 'pending' THEN 'SHIFT_PENDING' ELSE 'SHIFT_CLOSED' END;
    END IF;
    IF p ->> 'kind' = 'drop' THEN
      v_value := app_private.parse_amount(p -> 'amount', 'amount');
      IF v_value <= 0 THEN
        PERFORM app_private.invalid('amount');
      END IF;
      v_fp := app_private.pos_fp_move(s, 'drop', NULL, v_value);
    ELSIF p ->> 'kind' = 'float' THEN
      IF coalesce(p ->> 'transfer', '') !~ '^[0-9a-f-]{36}$' THEN
        PERFORM app_private.invalid('transfer');
      END IF;
      SELECT * INTO tr FROM app.treasury_transfers x WHERE x.company_id = c AND x.id = (p ->> 'transfer')::uuid AND x.to_treasury_id = s.treasury_id AND x.status = 'sent';
      IF tr.id IS NULL THEN
        PERFORM app_private.invalid('transfer');
      END IF;
      v_value := tr.amount;
      v_fp := app_private.pos_fp_move(s, 'float', tr.id::text, tr.amount);
    ELSE
      PERFORM app_private.invalid('kind');
    END IF;
  ELSE
    -- إجراءات السلة (تُستهلك في دفعات البيع): القيمة من الطلب، والبصمة من السلة.
    v_value := app_private.parse_amount(p -> 'value', 'value');
    IF jsonb_typeof(v_cart) IS DISTINCT FROM 'object' OR jsonb_typeof(v_cart -> 'lines') IS DISTINCT FROM 'array' THEN
      PERFORM app_private.invalid('cart');
    END IF;
    IF coalesce(v_cart ->> 'customer', '') !~ '^([0-9a-f-]{36})?$' THEN
      PERFORM app_private.invalid('cart');
    END IF;
    IF s.id IS NULL THEN
      SELECT * INTO s FROM app.pos_shifts x WHERE x.company_id = c AND x.register_id = r.id AND x.opened_by = u AND x.status = 'open';
    END IF;
    v_fp := app.pos_cart_fingerprint(c, r.id, s.id, nullif(v_cart ->> 'customer', '')::uuid,
      CASE WHEN v_cart ? 'discount' THEN app_private.parse_amount(v_cart -> 'discount', 'cart') ELSE 0 END, v_cart -> 'lines');
  END IF;

  INSERT INTO app.pos_approval_tokens (company_id, id, register_id, shift_id, action, value, fingerprint, requested_by)
  VALUES (c, v_id, r.id, s.id, v_action, v_value, v_fp, u);
  PERFORM app_private.record_company_event(c, u, 'pos_approval_requested', v_id);
  RETURN app_private.res('pos_approval_token', v_id, 1);
END $$;

-- 7. الأوامر -----------------------------------------------------------------------------------------------------------
ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields, operator_ok) VALUES
  ('pos.open_shift', 1, 'company', 'do_pos_open_shift', 'pos.shift.open', 'payload', 'normal', false, false, false, 30, '{register,openingCount,denominations,approval}', true, NULL, NULL, '{}', true),
  ('pos.close_shift', 1, 'company', 'do_pos_close_shift', NULL, 'entity', 'normal', false, false, false, 30, '{shift,count,denominations,approval}', true, NULL, NULL, '{}', true),
  ('pos.review_opening_difference', 1, 'company', 'do_pos_review_opening_difference', 'pos.shift.close_any', 'entity', 'normal', false, false, false, 1, '{shift}', true, NULL, NULL, '{}', false),
  ('pos.cash_drop', 1, 'company', 'do_pos_cash_drop', 'pos.sell', 'entity', 'normal', false, false, false, 1, '{shift,amount,to,reason,approval}', true, NULL, NULL, '{}', true),
  ('pos.receive_float', 1, 'company', 'do_pos_receive_float', 'pos.sell', 'entity', 'normal', false, false, false, 1, '{shift,transfer,approval}', true, NULL, NULL, '{}', true),
  ('pos.request_approval', 1, 'company', 'do_pos_request_approval', 'pos.sell', 'payload', 'normal', false, false, false, 200,
    '{action,register,shift,value,count,kind,amount,transfer,cart}', true, NULL, NULL, '{}', true);
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;

-- 8. القراءات -------------------------------------------------------------------------------------------------------
-- يرى المتوقع: حامل pos.shift.close_any، أو صاحب الوردية بعد أن عدّ.
CREATE FUNCTION app_private.pos_shift_json(s app.pos_shifts, p_supervisor boolean) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT jsonb_build_object(
    'id', s.id, 'number', app_private.document_number(s.branch_id, 'pos_shift', s.year, s.no), 'status', s.status, 'version', s.version,
    'register', s.register_id, 'treasury', s.treasury_id,
    'openedBy', jsonb_build_object('id', s.opened_by, 'name', (SELECT u.display_name FROM app.users u WHERE u.id = s.opened_by)),
    'mine', s.opened_by = app.user_id(), 'openedAt', s.opened_at,
    'openingCount', s.opening_count, 'openingBook', s.opening_book, 'openingDifference', s.opening_difference,
    'previousShift', s.previous_shift_id, 'openingReviewed', s.opening_difference = 0 OR s.opening_reviewed_by IS NOT NULL,
    'drops', (SELECT coalesce(sum(m.amount), 0) FROM app.pos_shift_moves m WHERE m.company_id = s.company_id AND m.shift_id = s.id AND m.kind = 'drop'),
    'floats', (SELECT coalesce(sum(m.amount), 0) FROM app.pos_shift_moves m WHERE m.company_id = s.company_id AND m.shift_id = s.id AND m.kind = 'float'),
    'cashSales', 0, 'cashReturns', 0,
    'expected', CASE WHEN s.status <> 'open' THEN s.expected WHEN p_supervisor THEN app_private.pos_drawer_book(s.treasury_id) END,
    'counted', s.closed_count, 'difference', s.close_difference, 'countedAt', s.counted_at, 'closedAt', s.closed_at,
    'approvedBy', CASE WHEN s.approved_by IS NOT NULL THEN jsonb_build_object('id', s.approved_by, 'name', (SELECT u.display_name FROM app.users u WHERE u.id = s.approved_by)) END)
$$;

CREATE FUNCTION app.pos_drawer_status(p_register uuid DEFAULT NULL)
RETURNS TABLE (register jsonb, drawer jsonb, shift jsonb, previous jsonb, supervisor boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_op uuid := app_private.operator_register();
  v_reg uuid := coalesce(p_register, v_op);
  r app.pos_registers;
  d app.treasuries;
  s app.pos_shifts;
  prev app.pos_shifts;
BEGIN
  IF NOT app_private.can('pos.shift.close_any') THEN
    PERFORM app_private.require_any('pos.sell');
  END IF;
  IF v_op IS NOT NULL AND v_reg <> v_op THEN
    RAISE EXCEPTION 'operator scope' USING ERRCODE = 'QDOPS';
  END IF;
  -- بلا نقطة بيع (جلسة الشركة بلا معامل): لا صف، فيرد المسار «غير موجود» بدل خطأ تحقق في قراءة
  IF v_reg IS NULL THEN
    RETURN;
  END IF;
  r := app_private.pos_register_row(v_reg);
  supervisor := app_private.can('pos.shift.close_any', r.branch_id, NULL, r.id);
  IF NOT supervisor THEN
    PERFORM app_private.require('pos.sell', r.branch_id, NULL, r.id);
  END IF;
  SELECT * INTO d FROM app.treasuries x WHERE x.company_id = r.company_id AND x.register_id = r.id AND x.kind = 'drawer' AND x.status = 'active';
  SELECT * INTO s FROM app.pos_shifts x WHERE x.company_id = r.company_id AND x.register_id = r.id AND x.status <> 'closed';
  prev := app_private.pos_last_closed(r.id);
  register := jsonb_build_object('id', r.id, 'code', r.code, 'name', r.name, 'branch', r.branch_id, 'warehouse', r.default_warehouse_id);
  drawer := CASE WHEN d.id IS NOT NULL THEN jsonb_build_object('id', d.id, 'name', d.name, 'currency', d.currency,
    'book', CASE WHEN s.id IS NULL OR supervisor THEN app_private.pos_drawer_book(d.id) END) END;
  shift := CASE WHEN s.id IS NOT NULL THEN app_private.pos_shift_json(s, supervisor) END;
  previous := CASE WHEN prev.id IS NOT NULL THEN jsonb_build_object('id', prev.id,
    'number', app_private.document_number(prev.branch_id, 'pos_shift', prev.year, prev.no),
    'cashier', (SELECT u.display_name FROM app.users u WHERE u.id = prev.opened_by), 'counted', prev.closed_count, 'closedAt', prev.closed_at) END;
  RETURN NEXT;
END $$;
GRANT EXECUTE ON FUNCTION app.pos_drawer_status(uuid) TO qayd_app;

-- قائمة الورديات: المشرف يرى ورديات نطاقه، والكاشير وردياته.
CREATE FUNCTION app.list_pos_shifts(p_status text DEFAULT NULL, p_register uuid DEFAULT NULL)
RETURNS TABLE (shift jsonb, branch_id uuid, register_name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF NOT app_private.can('pos.shift.close_any') THEN
    PERFORM app_private.require_any('pos.sell');
  END IF;
  IF p_status IS NOT NULL AND p_status NOT IN ('open', 'pending', 'closed', 'review') THEN
    PERFORM app_private.invalid('status');
  END IF;
  RETURN QUERY
  SELECT app_private.pos_shift_json(s, app_private.can('pos.shift.close_any', s.branch_id, NULL, s.register_id)), s.branch_id, r.name
  FROM app.pos_shifts s JOIN app.pos_registers r ON r.company_id = s.company_id AND r.id = s.register_id
  WHERE s.company_id = app.company_id()
    AND (p_register IS NULL OR s.register_id = p_register)
    AND (p_status IS NULL OR (p_status = 'review' AND s.opening_difference <> 0 AND s.opening_reviewed_by IS NULL) OR s.status = p_status)
    AND (s.opened_by = app.user_id() OR app_private.can('pos.shift.close_any', s.branch_id, NULL, s.register_id))
  ORDER BY s.opened_at DESC
  LIMIT 200;
END $$;
GRANT EXECUTE ON FUNCTION app.list_pos_shifts(text, uuid) TO qayd_app;

-- الوردية وتقرير Z: الرأس والفئات والحركات.
CREATE FUNCTION app.read_pos_shift(p_shift uuid)
RETURNS TABLE (shift jsonb, counts jsonb, moves jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  s app.pos_shifts;
  v_sup boolean;
  v_op uuid := app_private.operator_register();
BEGIN
  SELECT * INTO s FROM app.pos_shifts x WHERE x.company_id = app.company_id() AND x.id = p_shift;
  IF s.id IS NULL THEN
    IF NOT app_private.can('pos.shift.close_any') THEN
      PERFORM app_private.require_any('pos.sell');
    END IF;
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_op IS NOT NULL AND v_op <> s.register_id THEN
    RAISE EXCEPTION 'operator scope' USING ERRCODE = 'QDOPS';
  END IF;
  v_sup := app_private.can('pos.shift.close_any', s.branch_id, NULL, s.register_id);
  IF NOT v_sup AND s.opened_by <> app.user_id() THEN
    PERFORM app_private.require('pos.shift.close_any', s.branch_id, NULL, s.register_id);
  END IF;
  shift := app_private.pos_shift_json(s, v_sup);
  SELECT coalesce(jsonb_agg(jsonb_build_object('phase', k.phase, 'value', k.denomination, 'quantity', k.quantity) ORDER BY k.phase, k.denomination DESC), '[]')
  INTO counts FROM app.pos_shift_counts k WHERE k.company_id = s.company_id AND k.shift_id = s.id;
  SELECT coalesce(jsonb_agg(jsonb_build_object('transfer', m.transfer_id, 'kind', m.kind, 'amount', m.amount, 'reason', m.reason,
    'at', m.created_at, 'status', t.status, 'number', app_private.document_number(fb.id, 'treasury_transfer', t.year, t.no)) ORDER BY m.created_at), '[]')
  INTO moves FROM app.pos_shift_moves m
  JOIN app.treasury_transfers t ON t.company_id = m.company_id AND t.id = m.transfer_id
  JOIN app.treasuries f ON f.company_id = t.company_id AND f.id = t.from_treasury_id
  JOIN app.branches fb ON fb.company_id = f.company_id AND fb.id = f.branch_id
  WHERE m.company_id = s.company_id AND m.shift_id = s.id;
  RETURN NEXT;
END $$;
GRANT EXECUTE ON FUNCTION app.read_pos_shift(uuid) TO qayd_app;

-- تحويلات معلّقة موجّهة إلى درج نقطة البيع (لاختيار التعزيز).
CREATE FUNCTION app.list_pos_incoming_floats(p_register uuid DEFAULT NULL)
RETURNS TABLE (transfer_id uuid, amount numeric, from_name text, sent_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_op uuid := app_private.operator_register();
  v_reg uuid := coalesce(p_register, v_op);
  r app.pos_registers;
BEGIN
  IF v_op IS NOT NULL AND v_reg <> v_op THEN
    RAISE EXCEPTION 'operator scope' USING ERRCODE = 'QDOPS';
  END IF;
  r := app_private.pos_register_row(v_reg);
  PERFORM app_private.require('pos.sell', r.branch_id, NULL, r.id);
  RETURN QUERY
  SELECT t.id, t.amount, f.name, t.created_at
  FROM app.treasury_transfers t
  JOIN app.treasuries d ON d.company_id = t.company_id AND d.id = t.to_treasury_id AND d.register_id = r.id AND d.kind = 'drawer'
  JOIN app.treasuries f ON f.company_id = t.company_id AND f.id = t.from_treasury_id
  WHERE t.company_id = r.company_id AND t.status = 'sent'
  ORDER BY t.created_at;
END $$;
GRANT EXECUTE ON FUNCTION app.list_pos_incoming_floats(uuid) TO qayd_app;

-- 9. الإقفال: بند open_shift حقيقي، والأمر يرفض OPEN_SHIFTS (نسخة 0051 مع تغيير هذين الموضعين فقط).
CREATE OR REPLACE FUNCTION app_private.close_checklist(p_company uuid, p_period uuid)
RETURNS TABLE (check_item text, check_status text, check_detail jsonb)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_start date;
  v_end date;
  v_cur text;
  v_tz text;
  v_bad jsonb;
  v_num numeric;
BEGIN
  SELECT p.start_date, p.end_date INTO v_start, v_end FROM app.periods p WHERE p.company_id = p_company AND p.id = p_period;
  IF v_start IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT x.base_currency, x.timezone INTO v_cur, v_tz FROM app.companies x WHERE x.id = p_company;

  -- قيد غير متوازن في الفترة (لا يقع؛ القادح المؤجل يمنعه)
  SELECT coalesce(jsonb_agg(z.id), '[]') INTO v_bad FROM (
    SELECT e.id FROM app.journal_entries e
    CROSS JOIN LATERAL (SELECT count(*) AS n, coalesce(sum(l.amount), 0) AS s FROM app.journal_lines l WHERE l.company_id = e.company_id AND l.entry_id = e.id) t
    WHERE e.company_id = p_company AND e.entry_date >= v_start AND e.entry_date <= v_end AND (t.n < 2 OR t.s <> 0) LIMIT 20) z;
  check_item := 'unbalanced_entry'; check_status := CASE WHEN v_bad = '[]' THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('entries', v_bad);
  RETURN NEXT;

  -- ميزان المراجعة حتى نهاية الفترة
  SELECT coalesce(sum(l.amount), 0) INTO v_num FROM app.journal_lines l WHERE l.company_id = p_company AND l.book = 'main' AND l.entry_date <= v_end;
  check_item := 'trial_balance'; check_status := CASE WHEN v_num = 0 THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('sum', v_num);
  RETURN NEXT;

  -- DEC-09: قيمة كل مخزن = سطور حسابات المخزون بمخزنه
  SELECT coalesce(jsonb_agg(jsonb_build_object('warehouse', z.w, 'stock', z.sv, 'ledger', z.lv)), '[]') INTO v_bad FROM (
    SELECT coalesce(s.w, j.w) AS w, coalesce(s.v, 0) AS sv, coalesce(j.v, 0) AS lv
    FROM (SELECT b.warehouse_id AS w, sum(b.value) AS v FROM app.stock_balances b WHERE b.company_id = p_company GROUP BY 1) s
    FULL JOIN (SELECT l.warehouse_id AS w, sum(l.amount) AS v FROM app.journal_lines l
               JOIN app.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
               WHERE l.company_id = p_company AND l.book = 'main' AND a.control_kind = 'inventory' GROUP BY 1) j ON j.w = s.w
    WHERE coalesce(s.v, 0) <> coalesce(j.v, 0) LIMIT 20) z;
  check_item := 'inventory'; check_status := CASE WHEN v_bad = '[]' THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('warehouses', v_bad);
  RETURN NEXT;

  -- رصيد كل خزينة نقد = سطورها على حسابها
  SELECT coalesce(jsonb_agg(jsonb_build_object('treasury_id', z.t, 'balance', z.b, 'ledger', z.l)), '[]') INTO v_bad FROM (
    SELECT b.treasury_id AS t, b.balance AS b, coalesce((SELECT sum(l.amount) FROM app.journal_lines l
        WHERE l.company_id = b.company_id AND l.treasury_id = b.treasury_id AND l.account_id = x.account_id AND l.book = 'main'), 0) AS l
    FROM app.treasury_balances b JOIN app.treasuries x ON x.company_id = b.company_id AND x.id = b.treasury_id
    WHERE b.company_id = p_company) z WHERE z.b <> z.l;
  check_item := 'treasury'; check_status := CASE WHEN v_bad = '[]' THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('treasuries', v_bad);
  RETURN NEXT;

  -- رصيد كل طرف = سطوره = صافي بنوده المفتوحة
  SELECT coalesce(jsonb_agg(jsonb_build_object('party', z.p, 'account', z.a, 'balance', z.b, 'ledger', z.l, 'open', z.o)), '[]') INTO v_bad FROM (
    SELECT b.party_id AS p, b.account_id AS a, b.balance AS b,
      coalesce((SELECT sum(l.amount) FROM app.journal_lines l WHERE l.company_id = b.company_id AND l.party_id = b.party_id AND l.account_id = b.account_id AND l.book = 'main'), 0) AS l,
      coalesce((SELECT sum(CASE o.side WHEN 'debit' THEN o.open ELSE -o.open END) FROM app.open_items o
        WHERE o.company_id = b.company_id AND o.party_id = b.party_id AND o.account_id = b.account_id), 0) AS o
    FROM app.party_balances b WHERE b.company_id = p_company) z WHERE z.b <> z.l OR z.b <> z.o;
  check_item := 'party'; check_status := CASE WHEN v_bad = '[]' THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('parties', v_bad);
  RETURN NEXT;

  -- مستند مخزون بقيمة بلا قيد (حتى نهاية الفترة)، أو قيد مصدره مستند مخزون غير موجود
  SELECT coalesce(jsonb_agg(z.id), '[]') INTO v_bad FROM (
    SELECT d.id FROM app.stock_documents d
    WHERE d.company_id = p_company AND (d.occurred_at AT TIME ZONE v_tz)::date <= v_end
      AND NOT EXISTS (SELECT 1 FROM app.journal_entries e WHERE e.company_id = d.company_id AND e.source_type = 'stock_document' AND e.source_id = d.id)
      AND CASE
        WHEN d.reverses_id IS NOT NULL THEN EXISTS (SELECT 1 FROM app.journal_entries e WHERE e.company_id = d.company_id AND e.source_type = 'stock_document' AND e.source_id = d.reverses_id)
        WHEN EXISTS (SELECT 1 FROM app.stock_posting_rules r WHERE r.stock_type = d.type AND r.direction = 'move') THEN
          EXISTS (SELECT 1 FROM app.stock_movements m WHERE m.company_id = d.company_id AND m.document_id = d.id GROUP BY m.warehouse_id HAVING sum(m.value_delta) <> 0)
        WHEN EXISTS (SELECT 1 FROM app.stock_posting_rules r WHERE r.stock_type = d.type) THEN
          EXISTS (SELECT 1 FROM app.stock_movements m WHERE m.company_id = d.company_id AND m.document_id = d.id AND m.value_delta <> 0)
        ELSE false END
    UNION ALL
    SELECT e.id FROM app.journal_entries e
    WHERE e.company_id = p_company AND e.source_type = 'stock_document'
      AND NOT EXISTS (SELECT 1 FROM app.stock_documents d WHERE d.company_id = e.company_id AND d.id = e.source_id)
    LIMIT 20) z;
  check_item := 'document_entry'; check_status := CASE WHEN v_bad = '[]' THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('documents', v_bad);
  RETURN NEXT;

  -- طلب موافقة معلق لعملية تاريخها في الفترة (تاريخ الحمولة، وإلا يوم الطلب). طلب إعادة فتح ليس عملية في الفترة.
  SELECT coalesce(jsonb_agg(z.id), '[]') INTO v_bad FROM (
    SELECT r.id FROM app.approval_requests r
    WHERE r.company_id = p_company AND r.status = 'pending' AND r.operation <> 'periods.reopen'
      AND coalesce(app_private.safe_date(r.payload ->> 'date'), (r.created_at AT TIME ZONE v_tz)::date) >= v_start
      AND coalesce(app_private.safe_date(r.payload ->> 'date'), (r.created_at AT TIME ZONE v_tz)::date) <= v_end
    LIMIT 20) z;
  check_item := 'pending_approval'; check_status := CASE WHEN v_bad = '[]' THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('requests', v_bad);
  RETURN NEXT;

  -- ورديات POS غير مغلقة فُتحت حتى نهاية الفترة (R6-5)
  SELECT coalesce(jsonb_agg(z.id), '[]') INTO v_bad FROM (
    SELECT s.id FROM app.pos_shifts s
    WHERE s.company_id = p_company AND s.status <> 'closed' AND (s.opened_at AT TIME ZONE v_tz)::date <= v_end LIMIT 20) z;
  check_item := 'open_shift'; check_status := CASE WHEN v_bad = '[]' THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('shifts', v_bad);
  RETURN NEXT;

  -- تحويل خزائن مرسل لم يُستلم، أُرسل حتى نهاية الفترة
  SELECT coalesce(jsonb_agg(z.id), '[]') INTO v_bad FROM (
    SELECT t.id FROM app.treasury_transfers t
    WHERE t.company_id = p_company AND t.status = 'sent' AND (t.created_at AT TIME ZONE v_tz)::date <= v_end LIMIT 20) z;
  check_item := 'treasury_transit'; check_status := CASE WHEN v_bad = '[]' THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('transfers', v_bad);
  RETURN NEXT;

  -- خزينة أو بند نقدي بعملة أجنبية بلا إعادة تقييم بتاريخ نهاية الفترة
  IF NOT EXISTS (SELECT 1 FROM app.fx_revaluations v WHERE v.company_id = p_company AND v.as_of = v_end) THEN
    SELECT coalesce(jsonb_agg(z.cur), '[]') INTO v_bad FROM (
      SELECT DISTINCT q.cur FROM (
        SELECT t.currency AS cur FROM app.treasuries t
        WHERE t.company_id = p_company AND t.currency <> v_cur
          AND EXISTS (SELECT 1 FROM app.journal_lines l WHERE l.company_id = t.company_id AND l.treasury_id = t.id AND l.entry_date <= v_end)
        UNION ALL
        SELECT o.currency FROM app.open_items o
        WHERE o.company_id = p_company AND o.currency <> v_cur AND o.monetary AND o.open > 0) q) z;
  ELSE
    v_bad := '[]';
  END IF;
  check_item := 'revaluation'; check_status := CASE WHEN v_bad = '[]' THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('currencies', v_bad);
  RETURN NEXT;

  -- معلومة لا مانع: قيمة مخازن العبور
  SELECT coalesce(sum(b.value), 0) INTO v_num FROM app.stock_balances b JOIN app.warehouses w ON w.company_id = b.company_id AND w.id = b.warehouse_id
  WHERE b.company_id = p_company AND w.kind = 'transit';
  check_item := 'stock_in_transit'; check_status := 'ok'; check_detail := jsonb_build_object('value', v_num, 'info', true);
  RETURN NEXT;
END $$;

-- الفحص الدوري للعامل (worker_ledger_check بدور qayd_ops) يقرأ بند الورديات المفتوحة: قراءة فقط، كجداول الإقفال في 0050.
CREATE POLICY ops_read ON app.pos_shifts FOR SELECT TO qayd_ops USING (true);
GRANT SELECT ON app.pos_shifts TO qayd_ops;

-- الإقفال الداخلي (للأمر ولإقفال السنة): L6 حصري ← الفترة ← الترتيب ← القائمة ← الحالة ← اللقطة ← الختم
CREATE OR REPLACE FUNCTION app_private.close_period(p_op uuid, p_period uuid) RETURNS integer
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  per app.periods;
  v_blocked text;
  v_ver integer;
BEGIN
  PERFORM app_private.lock_period_exclusive(c);
  SELECT * INTO per FROM app.periods p WHERE p.company_id = c AND p.id = p_period FOR UPDATE;
  IF per.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF per.status = 'closed' THEN
    RAISE EXCEPTION 'period already closed' USING ERRCODE = 'QDSTA', DETAIL = 'PERIOD_CLOSED';
  END IF;
  IF EXISTS (SELECT 1 FROM app.periods p WHERE p.company_id = c AND p.start_date < per.start_date AND p.status <> 'closed') THEN
    RAISE EXCEPTION 'a previous period is open' USING ERRCODE = 'QDSTA', DETAIL = 'PREVIOUS_OPEN';
  END IF;
  IF EXISTS (SELECT 1 FROM app.pos_shifts s JOIN app.companies x ON x.id = s.company_id
             WHERE s.company_id = c AND s.status <> 'closed' AND (s.opened_at AT TIME ZONE x.timezone)::date <= per.end_date) THEN
    RAISE EXCEPTION 'open POS shifts in period' USING ERRCODE = 'QDSTA', DETAIL = 'OPEN_SHIFTS';
  END IF;
  SELECT string_agg(k.check_item, ',' ORDER BY k.check_item) INTO v_blocked
  FROM app_private.close_checklist(c, per.id) k WHERE k.check_status = 'blocked';
  IF v_blocked IS NOT NULL THEN
    RAISE EXCEPTION 'close blocked: %', v_blocked USING ERRCODE = 'QDSTA', DETAIL = 'CLOSE_BLOCKED';
  END IF;
  PERFORM app_private.save_close_checks(c, per.id);
  UPDATE app.periods p SET status = 'closed' WHERE p.company_id = c AND p.id = per.id RETURNING p.version INTO v_ver;
  INSERT INTO app.period_balances (company_id, period_id, account_id, branch_id, debit, credit, seal)
  SELECT c, per.id, l.account_id, l.branch_id, sum(greatest(l.amount, 0)), sum(greatest(-l.amount, 0)),
    md5(concat_ws('|', per.id, l.account_id, l.branch_id, sum(greatest(l.amount, 0)), sum(greatest(-l.amount, 0))))
  FROM app.journal_lines l
  WHERE l.company_id = c AND l.book = 'main' AND l.entry_date >= per.start_date AND l.entry_date <= per.end_date
  GROUP BY l.account_id, l.branch_id;
  PERFORM app_private.ledger_seal(c, per.id);
  PERFORM app_private.record_company_event(c, app.user_id(), 'period_closed', per.id);
  RETURN v_ver;
END $$;
