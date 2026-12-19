-- R6-7 المرتجع (3/4): الأوامر. مرتجع الكاشير مرحّلاً في عملية واحدة (pos.return)، والاستبدال أمراً واحداً (pos.exchange)،
-- وطلب موافقة المرتجع ببصمته (pos.request_return_approval)، ومرتجع المكتب مسودة ثم ترحيل، والفحص، وسياسة المهلة، وقابلية الإرجاع،
-- ورجل «رصيد الزبون» في البيع (R6-07-PLAN R2–R4، R8–R15، R20–R22، O1، وضوابط المالك 1–3).
-- التسمية: أمر الكاشير pos.return (سياق المشغّل) وأوامر المكتب sales.return_* (بلا مشغّل)، كما فُصل البيع في R6-6.
SET LOCAL ROLE qayd_owner;

-- 1. رصيد الزبون (R10، O1، ضابط المالك 1) -------------------------------------------------------------------------
-- البنود الدائنة المفتوحة للزبون على حسابات الذمم بعملة الشركة، مقفلة (FOR UPDATE) بترتيب الأقدم: عمليتان متزامنتان على الرصيد نفسه
-- تنتظر الثانية الأولى ثم تقرأ ما بقي، فلا يُنفق مرتين. يعيد المتاح.
CREATE FUNCTION app_private.store_credit_lock(p_customer uuid) RETURNS numeric
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v numeric := 0;
  o record;
BEGIN
  FOR o IN SELECT x.open_tx FROM app.open_items x JOIN app.accounts a ON a.company_id = x.company_id AND a.id = x.account_id
    WHERE x.company_id = c AND x.party_id = p_customer AND x.side = 'credit' AND x.open_tx > 0 AND a.control_kind = 'receivable'
      AND x.currency = (SELECT y.base_currency FROM app.companies y WHERE y.id = c)
    ORDER BY x.created_at, x.id FOR UPDATE OF x LOOP
    v := v + o.open_tx;
  END LOOP;
  RETURN v;
END $$;

-- الاستهلاك بعد الترحيل: البند المدين الذي أنشأه قيد الفاتورة يُسوّى من البنود الدائنة الأقدم أولاً.
CREATE FUNCTION app_private.store_credit_take(p_op uuid, p_entry uuid, p_customer uuid, p_amount numeric, p_branch uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_debit uuid;
  v_left numeric := p_amount;
  v_take numeric;
  o record;
BEGIN
  SELECT x.id INTO v_debit FROM app.open_items x WHERE x.company_id = c AND x.entry_id = p_entry AND x.party_id = p_customer AND x.side = 'debit' ORDER BY x.line_no LIMIT 1;
  IF v_debit IS NULL THEN
    PERFORM app_private.invalid('store_credit');
  END IF;
  FOR o IN SELECT x.id, x.open_tx FROM app.open_items x JOIN app.accounts a ON a.company_id = x.company_id AND a.id = x.account_id
    WHERE x.company_id = c AND x.party_id = p_customer AND x.side = 'credit' AND x.open_tx > 0 AND a.control_kind = 'receivable'
      AND x.currency = (SELECT y.base_currency FROM app.companies y WHERE y.id = c)
    ORDER BY x.created_at, x.id FOR UPDATE OF x LOOP
    EXIT WHEN v_left <= 0;
    v_take := least(v_left, o.open_tx);
    PERFORM app_private.allocate_items(p_op, v_debit, o.id, v_take, 'store_credit', NULL, 'store_credit', p_branch);
    v_left := v_left - v_take;
  END LOOP;
  IF v_left > 0 THEN
    RAISE EXCEPTION 'store credit short' USING ERRCODE = 'QDSTA', DETAIL = 'STORE_CREDIT_SHORT';
  END IF;
END $$;

-- 2. أرجل دفع المكتب برجل الرصيد (توقيع جديد ⇒ حذف وإنشاء)، والترحيل المشترك ونقطة البيع وترحيل المكتب برجل الرصيد والاستبدال ----
DROP FUNCTION app_private.sales_office_pay(jsonb, numeric, uuid);
CREATE FUNCTION app_private.sales_office_pay(p jsonb, p_total numeric, p_branch uuid,
  OUT cash numeric, OUT card numeric, OUT credit numeric, OUT store_credit numeric, OUT cash_treasury uuid, OUT card_treasury uuid)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  IF jsonb_typeof(coalesce(p, '{}')) <> 'object' OR (coalesce(p, '{}') - '{cash,card,store_credit,cash_treasury,card_treasury}'::text[]) <> '{}'::jsonb THEN
    PERFORM app_private.invalid('pay');
  END IF;
  cash := coalesce(app_private.money_arg(p -> 'cash', 'pay'), 0);
  card := coalesce(app_private.money_arg(p -> 'card', 'pay'), 0);
  store_credit := coalesce(app_private.money_arg(p -> 'store_credit', 'pay'), 0);
  IF cash + card + store_credit > p_total THEN
    PERFORM app_private.invalid_why('pay', 'PAYMENT_EXCEEDS', NULL);
  END IF;
  credit := p_total - cash - card - store_credit;
  IF cash > 0 THEN
    IF coalesce(p ->> 'cash_treasury', '') !~ '^[0-9a-f-]{36}$' THEN
      PERFORM app_private.invalid('cash_treasury');
    END IF;
    cash_treasury := (p ->> 'cash_treasury')::uuid;
    IF NOT EXISTS (SELECT 1 FROM app.treasuries t WHERE t.company_id = c AND t.id = cash_treasury AND t.branch_id = p_branch AND t.status = 'active' AND t.kind <> 'terminal') THEN
      PERFORM app_private.invalid('cash_treasury');
    END IF;
  END IF;
  IF card > 0 THEN
    IF coalesce(p ->> 'card_treasury', '') !~ '^[0-9a-f-]{36}$' THEN
      PERFORM app_private.invalid('card_treasury');
    END IF;
    card_treasury := (p ->> 'card_treasury')::uuid;
    IF NOT EXISTS (SELECT 1 FROM app.treasuries t WHERE t.company_id = c AND t.id = card_treasury AND t.branch_id = p_branch AND t.status = 'active' AND t.kind IN ('terminal', 'bank')) THEN
      PERFORM app_private.invalid('card_treasury');
    END IF;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION app_private.sales_commit(p_op uuid, h jsonb, p_lines jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  u uuid := app.user_id();
  v_id uuid := (h ->> 'id')::uuid;
  v_branch uuid := (h ->> 'branch')::uuid;
  v_date date := (h ->> 'date')::date;
  v_year integer := extract(year FROM (h ->> 'date')::date)::integer;
  v_no bigint;
  v_desc text;
  v_book jsonb;
  v_lines jsonb := '[]';
  v_gross numeric := 0;
  v_net numeric := 0;
  v_ver integer;
  x jsonb;
  bq numeric;
  v_sc numeric := coalesce((h ->> 'store_credit')::numeric, 0);
  v_avail numeric;
BEGIN
  IF jsonb_array_length(p_lines) = 0 THEN
    PERFORM app_private.invalid_why('lines', 'NO_LINES', NULL);
  END IF;
  IF (h ->> 'total')::numeric <= 0 THEN
    PERFORM app_private.invalid_why('lines', 'ZERO_TOTAL', NULL);
  END IF;
  IF v_date > app_private.op_date(p_op) THEN
    PERFORM app_private.invalid_why('date', 'FUTURE_DATE', NULL);
  END IF;
  FOR x IN SELECT jsonb_array_elements(p_lines) LOOP
    bq := (x ->> 'qty')::numeric * (x ->> 'factor')::numeric;
    IF round(bq, 3) <> bq THEN
      PERFORM app_private.invalid_why('lines', 'QTY', (x ->> 'line')::integer);
    END IF;
    v_gross := v_gross + round((x ->> 'qty')::numeric * (x ->> 'price')::numeric, 3);
    v_net := v_net + (x ->> 'net')::numeric;
    v_lines := v_lines || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('line', (x ->> 'line')::integer, 'variant', x ->> 'variant', 'base_qty', bq, 'serials', x -> 'serials')));
  END LOOP;

  -- رصيد الزبون (O1 + ضابط المالك 1): البنود الدائنة المفتوحة تُقفل قبل الترحيل، فلا يُنفق الرصيد نفسه مرتين بالتزامن
  IF v_sc > 0 THEN
    IF h ->> 'customer' IS NULL THEN
      RAISE EXCEPTION 'customer required' USING ERRCODE = 'QDSTA', DETAIL = 'CUSTOMER_REQUIRED';
    END IF;
    v_avail := app_private.store_credit_lock((h ->> 'customer')::uuid);
    IF v_avail < v_sc THEN
      RAISE EXCEPTION 'store credit short' USING ERRCODE = 'QDSTA', DETAIL = 'STORE_CREDIT_SHORT';
    END IF;
  END IF;
  v_no := app_private.next_document_no(v_branch, 'invoice', v_year);
  v_desc := 'فاتورة مبيعات ' || app_private.document_number(v_branch, 'invoice', v_year, v_no);
  v_book := app_private.sales_book(p_op, v_id, v_branch, (h ->> 'warehouse')::uuid, v_date, v_lines, jsonb_build_object(
    'revenue', v_gross, 'discount', v_gross - v_net + (h ->> 'discount')::numeric, 'tax', 0,
    'cash', (h ->> 'cash')::numeric, 'card', (h ->> 'card')::numeric, 'credit', (h ->> 'credit')::numeric + v_sc, 'rounding', (h ->> 'rounding')::numeric,
    'cash_treasury', h -> 'cash_treasury', 'card_treasury', h -> 'card_treasury', 'customer', h -> 'customer', 'due_date', h -> 'due_date',
    'credit_override', coalesce((h ->> 'credit_override')::boolean, false), 'description', v_desc));

  IF EXISTS (SELECT 1 FROM app.sales_invoices s WHERE s.company_id = c AND s.id = v_id) THEN
    UPDATE app.sales_invoices s SET status = 'posted', body = NULL, customer_id = (h ->> 'customer')::uuid, sales_rep_id = (h ->> 'rep')::uuid,
      marketer_id = (h ->> 'marketer')::uuid, due_date = (h ->> 'due_date')::date, year = v_year, no = v_no, discount_pct = (h ->> 'discount_pct')::numeric,
      subtotal = (h ->> 'subtotal')::numeric, discount = (h ->> 'discount')::numeric, tax = 0, total = (h ->> 'total')::numeric,
      cash = (h ->> 'cash')::numeric, card = (h ->> 'card')::numeric, credit = (h ->> 'credit')::numeric, store_credit = v_sc, rounding = (h ->> 'rounding')::numeric,
      tendered = (h ->> 'tendered')::numeric, change_due = (h ->> 'change')::numeric, cost = (v_book ->> 'cost')::numeric,
      writedown_release = (v_book ->> 'release')::numeric, stock_document_id = (v_book ->> 'stock_document')::uuid, entry_id = (v_book ->> 'entry')::uuid,
      posted_by = u, posted_at = now(), updated_by = u
    WHERE s.company_id = c AND s.id = v_id RETURNING s.version INTO v_ver;
  ELSE
    INSERT INTO app.sales_invoices (company_id, id, channel, status, branch_id, warehouse_id, register_id, shift_id, customer_id, sales_rep_id, marketer_id,
      reservation_id, doc_date, due_date, year, no, note, discount_pct, subtotal, discount, tax, total, cash, card, credit, store_credit, rounding, tendered, change_due,
      cost, writedown_release, stock_document_id, entry_id, exchange_id, posted_by, posted_at, created_by, updated_by)
    VALUES (c, v_id, h ->> 'channel', 'posted', v_branch, (h ->> 'warehouse')::uuid, (h ->> 'register')::uuid, (h ->> 'shift')::uuid,
      (h ->> 'customer')::uuid, (h ->> 'rep')::uuid, (h ->> 'marketer')::uuid, (h ->> 'reservation')::uuid, v_date, (h ->> 'due_date')::date, v_year, v_no,
      h ->> 'note', (h ->> 'discount_pct')::numeric, (h ->> 'subtotal')::numeric, (h ->> 'discount')::numeric, 0, (h ->> 'total')::numeric,
      (h ->> 'cash')::numeric, (h ->> 'card')::numeric, (h ->> 'credit')::numeric, v_sc, (h ->> 'rounding')::numeric, (h ->> 'tendered')::numeric,
      (h ->> 'change')::numeric, (v_book ->> 'cost')::numeric, (v_book ->> 'release')::numeric, (v_book ->> 'stock_document')::uuid,
      (v_book ->> 'entry')::uuid, (h ->> 'exchange')::uuid, u, now(), u, u)
    RETURNING version INTO v_ver;
  END IF;

  INSERT INTO app.sales_invoice_lines (company_id, invoice_id, line_no, variant_id, unit, factor, qty, base_qty, price, source, list_id, discount_pct, gross, net, cost, stock, returnable)
  SELECT c, v_id, (e ->> 'line')::smallint, (e ->> 'variant')::uuid, e ->> 'unit', (e ->> 'factor')::numeric, (e ->> 'qty')::numeric,
    (e ->> 'qty')::numeric * (e ->> 'factor')::numeric, (e ->> 'price')::numeric, e ->> 'source', (e ->> 'list')::uuid, (e ->> 'discount')::numeric,
    round((e ->> 'qty')::numeric * (e ->> 'price')::numeric, 3), (e ->> 'net')::numeric, coalesce((b ->> 'cost')::numeric, 0),
    CASE WHEN b -> 'stock' IS NOT NULL AND b -> 'stock' <> '{}'::jsonb THEN b -> 'stock' END,
    app_private.variant_returnable((e ->> 'variant')::uuid) -- R13: الحكم لحظة البيع يُنسخ إلى السطر
  FROM jsonb_array_elements(p_lines) e
  LEFT JOIN LATERAL (SELECT y FROM jsonb_array_elements(v_book -> 'lines') y WHERE (y ->> 'line')::integer = (e ->> 'line')::integer) z (b) ON true;

  INSERT INTO app.sales_invoice_payments (company_id, invoice_id, method, amount, treasury_id)
  SELECT c, v_id, m.method, m.amount, m.treasury FROM (VALUES
    ('cash', (h ->> 'cash')::numeric, (h ->> 'cash_treasury')::uuid),
    ('card', (h ->> 'card')::numeric, (h ->> 'card_treasury')::uuid),
    ('credit', (h ->> 'credit')::numeric, NULL::uuid),
    ('store_credit', v_sc, NULL::uuid)) m (method, amount, treasury)
  WHERE m.amount > 0;
  IF v_sc > 0 THEN
    PERFORM app_private.store_credit_take(p_op, (v_book ->> 'entry')::uuid, (h ->> 'customer')::uuid, v_sc, v_branch);
  END IF;

  PERFORM app_private.enqueue(c, 'sales.receipt', v_id::text, v_id, p_op);
  PERFORM app_private.record_company_event(c, u, 'sales_invoice_posted', v_id);
  RETURN app_private.res('sales_invoice', v_id, v_ver);
END $$;

-- p_ex: سياق الاستبدال (R22) {id, cash} أو NULL: cash = ما استُبدل من المرتجع ويُعدّ نقداً حاضراً في الدرج قبل ما يدفعه الزبون.
CREATE FUNCTION app_private.pos_checkout_core(p_op uuid, p jsonb, p_ex jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  u uuid := app.user_id();
  s app.pos_shifts;
  r app.pos_registers;
  st app.pos_settings := app_private.pos_settings_of(c);
  q record;
  cu record;
  v_cart jsonb := p -> 'cart';
  v_pay jsonb := coalesce(p -> 'pay', '{}');
  v_appr jsonb := coalesce(p -> 'approvals', '[]');
  v_fp bytea;
  v_customer uuid;
  v_disc numeric;
  v_max numeric;
  v_card numeric(18,3);
  v_credit numeric(18,3);
  v_sc numeric(18,3);
  v_exc numeric(18,3) := coalesce((p_ex ->> 'cash')::numeric, 0);
  v_part numeric(18,3);
  v_tendered numeric(18,3);
  v_due_cash numeric(18,3);
  v_cash numeric(18,3);
  v_override boolean := false;
  v_lines jsonb := '[]';
  v_in jsonb;
  e jsonb;
  i integer := 0;
  v_date date := app_private.op_date(p_op);
  v_due date;
  v_mk uuid;
BEGIN
  s := app_private.pos_shift_for_update(p);
  IF s.opened_by <> u THEN
    RAISE EXCEPTION 'not your shift' USING ERRCODE = 'QDSTA', DETAIL = 'SHIFT_NOT_YOURS';
  END IF;
  PERFORM app_private.require('pos.sell', s.branch_id, NULL, s.register_id);
  IF s.status = 'pending' THEN
    RAISE EXCEPTION 'shift pending' USING ERRCODE = 'QDSTA', DETAIL = 'SHIFT_PENDING';
  ELSIF s.status = 'closed' THEN
    RAISE EXCEPTION 'shift closed' USING ERRCODE = 'QDSTA', DETAIL = 'SHIFT_CLOSED';
  END IF;
  r := app_private.pos_register_row(s.register_id);
  IF jsonb_typeof(v_cart) IS DISTINCT FROM 'object' OR jsonb_typeof(v_cart -> 'lines') IS DISTINCT FROM 'array' OR jsonb_array_length(v_cart -> 'lines') = 0 THEN
    PERFORM app_private.invalid('cart');
  END IF;
  IF jsonb_typeof(v_pay) <> 'object' OR (v_pay - '{cash,card,credit,store_credit}'::text[]) <> '{}'::jsonb OR jsonb_typeof(v_appr) <> 'array' THEN
    PERFORM app_private.invalid('pay');
  END IF;
  v_in := app_private.sales_lines_arg(v_cart -> 'lines');

  -- السعر من الخادم، وأي فرق عن تسعير الشاشة ⇒ QUOTE_STALE (تُعاد الشاشة للتسعير)
  SELECT * INTO q FROM app.pos_quote_cart(v_cart, r.id);
  IF coalesce(p ->> 'fingerprint', '') <> q.fingerprint THEN
    RAISE EXCEPTION 'quote stale' USING ERRCODE = 'QDSTA', DETAIL = 'QUOTE_STALE';
  END IF;
  v_fp := decode(q.fingerprint, 'hex');
  v_customer := nullif(v_cart ->> 'customer', '')::uuid;
  v_disc := CASE WHEN v_cart ? 'discount' AND jsonb_typeof(v_cart -> 'discount') <> 'null' THEN app_private.pos_pct(v_cart -> 'discount', 'discount') ELSE 0 END;

  -- السياسات: خصم السطر وخصم الفاتورة والسعر اليدوي (بموافقة مربوطة بالبصمة)
  SELECT max((x ->> 'discount')::numeric) INTO v_max FROM jsonb_array_elements(q.lines) x WHERE (x ->> 'discount')::numeric > 0;
  IF v_max IS NOT NULL THEN
    PERFORM app_private.sales_gate('line_discount', v_max, v_fp, v_appr, r.id, coalesce(q.discount_cap, 0));
  END IF;
  IF v_disc > 0 THEN
    PERFORM app_private.sales_gate('invoice_discount', v_disc, v_fp, v_appr, r.id, coalesce(q.discount_cap, 0));
  END IF;
  SELECT max((x ->> 'price')::numeric) INTO v_max FROM jsonb_array_elements(q.lines) x WHERE x ->> 'source' = 'manual';
  IF v_max IS NOT NULL THEN
    PERFORM app_private.sales_gate('manual_price', v_max, v_fp, v_appr, r.id, NULL);
  END IF;

  -- الأرجل: البطاقة والآجل بالمبلغ الدقيق، والنقد المستحق يُقرَّب وحده، والمدفوع نقداً ≥ المقرَّب والباقي يُعاد
  v_card := coalesce(app_private.money_arg(v_pay -> 'card', 'pay'), 0);
  v_credit := coalesce(app_private.money_arg(v_pay -> 'credit', 'pay'), 0);
  v_sc := coalesce(app_private.money_arg(v_pay -> 'store_credit', 'pay'), 0);
  v_tendered := coalesce(app_private.money_arg(v_pay -> 'cash', 'pay'), 0);
  IF v_card + v_credit + v_sc + v_exc > q.total THEN
    PERFORM app_private.invalid_why('pay', 'PAYMENT_EXCEEDS', NULL);
  END IF;
  IF v_card > 0 AND r.terminal_treasury_id IS NULL THEN
    RAISE EXCEPTION 'no terminal' USING ERRCODE = 'QDSTA', DETAIL = 'NO_TERMINAL';
  END IF;
  IF (v_credit > 0 OR v_sc > 0) AND v_customer IS NULL THEN
    RAISE EXCEPTION 'customer required' USING ERRCODE = 'QDSTA', DETAIL = 'CUSTOMER_REQUIRED';
  END IF;
  -- في الاستبدال: النقد المستحق = ما استُبدل (حاضر) + ما يدفعه الزبون، والتقريب على جزء الزبون وحده
  v_due_cash := q.total - v_card - v_credit - v_sc;
  v_part := v_due_cash - v_exc;
  v_cash := v_exc + CASE WHEN st.rounding_step IS NULL OR v_part = 0 THEN v_part ELSE app.cash_round(v_part, st.rounding_step, st.rounding_mode) END;
  IF v_tendered < v_cash - v_exc THEN
    PERFORM app_private.invalid_why('pay', 'PAYMENT_SHORT', NULL);
  ELSIF v_cash - v_exc = 0 AND v_tendered > 0 THEN
    PERFORM app_private.invalid_why('pay', 'PAYMENT_EXCEEDS', NULL);
  END IF;
  v_tendered := v_tendered + v_exc;

  -- الزبون: فعّال، والآجل فوق الحد يمر بسياسة credit_over_limit (البصمة تضيف مبلغ الآجل)
  IF v_customer IS NOT NULL THEN
    SELECT * INTO cu FROM app_private.sales_customer(v_customer, v_credit);
    IF v_credit > 0 THEN
      IF cu.excess > 0 THEN
        PERFORM app_private.sales_gate('credit_over_limit', cu.excess, app_private.pos_fp('credit', q.fingerprint, trim_scale(v_credit)::text), v_appr, r.id, NULL);
        v_override := true;
      END IF;
      v_due := v_date + coalesce(cu.terms, st.default_payment_terms_days);
    END IF;
  END IF;
  IF coalesce(p ->> 'marketer', '') <> '' THEN
    IF p ->> 'marketer' !~ '^[0-9a-f-]{36}$' OR NOT EXISTS (SELECT 1 FROM app.parties x WHERE x.company_id = c AND x.id = (p ->> 'marketer')::uuid) THEN
      PERFORM app_private.invalid('marketer');
    END IF;
    v_mk := (p ->> 'marketer')::uuid;
  END IF;

  FOR e IN SELECT x FROM jsonb_array_elements(q.lines) x LOOP
    i := i + 1;
    v_lines := v_lines || jsonb_build_array(e || jsonb_strip_nulls(jsonb_build_object('line', i, 'list', e -> 'list', 'serials', v_in -> (i - 1) -> 'serials')));
  END LOOP;

  RETURN app_private.sales_commit(p_op, jsonb_strip_nulls(jsonb_build_object('id', app_private.new_id(), 'channel', 'pos', 'branch', s.branch_id,
    'warehouse', r.default_warehouse_id, 'register', r.id, 'shift', s.id, 'customer', v_customer,
    'rep', CASE WHEN v_customer IS NOT NULL THEN app_private.rep_on(v_customer, v_date) END, 'marketer', v_mk, 'date', v_date, 'due_date', v_due,
    'discount_pct', v_disc, 'subtotal', q.subtotal, 'discount', q.discount, 'total', q.total, 'cash', v_cash, 'card', v_card, 'credit', v_credit,
    'store_credit', v_sc, 'exchange', p_ex ->> 'id',
    'rounding', v_cash - v_due_cash, 'tendered', v_tendered, 'change', v_tendered - v_cash,
    'cash_treasury', CASE WHEN v_cash > 0 THEN s.treasury_id END, 'card_treasury', CASE WHEN v_card > 0 THEN r.terminal_treasury_id END,
    'credit_override', v_override)), v_lines);
END $$;

CREATE OR REPLACE FUNCTION app_private.do_pos_checkout(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE sql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT app_private.pos_checkout_core(p_op, p, NULL)
$$;

CREATE OR REPLACE FUNCTION app_private.do_sales_post(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  d app.sales_invoices := app_private.sales_guard(p ->> 'invoice', coalesce(p -> 'version', 'null'::jsonb), 'sales.post');
  v_lines jsonb;
  v_sub numeric(18,3);
  v_disc numeric(18,3);
  v_total numeric(18,3);
  pay record;
  cr record;
  v_rep uuid;
BEGIN
  PERFORM app_private.require('sales.post', d.branch_id);
  v_lines := app_private.sales_price_lines(coalesce(d.body -> 'lines', '[]'), d.customer_id, d.branch_id, d.doc_date);
  SELECT coalesce(sum((x ->> 'net')::numeric), 0) INTO v_sub FROM jsonb_array_elements(v_lines) x;
  v_disc := round(v_sub * d.discount_pct / 100, 3);
  v_total := v_sub - v_disc;
  SELECT * INTO pay FROM app_private.sales_office_pay(d.body -> 'pay', v_total, d.branch_id);
  SELECT * INTO cr FROM app_private.sales_office_credit(d.customer_id, pay.credit, d.branch_id, (p ->> 'override')::boolean, d.doc_date);
  v_rep := CASE WHEN coalesce((d.body ->> 'rep_manual')::boolean, false) THEN d.sales_rep_id
                WHEN d.customer_id IS NOT NULL THEN app_private.rep_on(d.customer_id, d.doc_date) END;
  RETURN app_private.sales_commit(p_op, jsonb_strip_nulls(jsonb_build_object('id', d.id, 'channel', 'office', 'branch', d.branch_id, 'warehouse', d.warehouse_id,
    'customer', d.customer_id, 'rep', v_rep, 'marketer', d.marketer_id, 'date', d.doc_date,
    'due_date', CASE WHEN pay.credit > 0 THEN coalesce(d.due_date, cr.due) END, 'discount_pct', d.discount_pct, 'subtotal', v_sub, 'discount', v_disc,
    'total', v_total, 'cash', pay.cash, 'card', pay.card, 'credit', pay.credit, 'store_credit', pay.store_credit, 'rounding', 0, 'tendered', pay.cash, 'change', 0,
    'cash_treasury', pay.cash_treasury, 'card_treasury', pay.card_treasury, 'credit_override', cr.override, 'note', d.note)), v_lines);
END $$;

-- 3. بصمة المرتجع (R15): الشركة ونقطة البيع والوردية والفاتورة والزبون والسطور والكميات (والقطع) وطريقة الرد، وبصمة سلة الاستبدال.
CREATE FUNCTION app_private.return_fp(p_reg uuid, p_shift uuid, p_invoice uuid, p_customer uuid, p_lines jsonb, p_refund text, p_cart text) RETURNS bytea
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT app_private.pos_fp('return', app.company_id()::text, p_reg::text, p_shift::text, p_invoice::text, p_customer::text,
    (SELECT coalesce(string_agg(x.k, ';' ORDER BY x.k), '') FROM (
      SELECT concat_ws(':', coalesce(l ->> 'line', lower(l ->> 'variant')), coalesce(l ->> 'unit', 'base'),
        CASE WHEN jsonb_typeof(l -> 'qty') = 'number' THEN trim_scale((l ->> 'qty')::numeric)::text ELSE l ->> 'qty' END,
        (SELECT string_agg(s, ',' ORDER BY s) FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(l -> 'serials') = 'array' THEN l -> 'serials' ELSE '[]' END) s)) AS k
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_lines) = 'array' THEN p_lines ELSE '[]' END) l) x),
    p_refund, p_cart)
$$;

-- 4. إعداد المرتجع: السطور المحسوبة، والمهلة، وأرجل الرد بالترتيب الثابت (R8)، والسياسات اللازمة بقيمها.
-- p: {invoice?, customer?, lines, refund?}. p_reg/p_shift: للكاشير (NULL في المكتب). p_cart_total: إجمالي سلة الاستبدال أو NULL.
-- الأرجل: credit = تخفيض ذمة الفاتورة أولاً (بقفل بنودها)؛ ثم to_sale (ما يذهب للبيع الجديد في الاستبدال)؛ ثم الباقي out بالطريقة:
-- نقد (مقرَّب عند الكاشير إن فعّل المتجر التقريب، R7) أو رصيد للزبون (بلا تقريب). بلا فاتورة: رصيد فقط (R11).
CREATE FUNCTION app_private.return_prepare(p_op uuid, p jsonb, p_branch uuid, p_wh uuid, p_reg uuid, p_shift uuid, p_date date,
  p_cart_total numeric, p_cart_fp text, p_round boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  inv app.sales_invoices;
  st app.pos_settings := app_private.pos_settings_of(c);
  pol record := app_private.return_policy();
  v_cu uuid;
  v_calc jsonb;
  v_total numeric;
  v_open numeric := 0;
  v_credit numeric := 0;
  v_rest numeric;
  v_method text := nullif(p ->> 'refund', '');
  v_tosale numeric := 0;
  v_out numeric;
  v_cash_exact numeric := 0;
  v_cash numeric := 0;
  v_sc numeric := 0;
  v_late integer := 0;
  v_excess numeric := 0;
  v_paid numeric;
  v_before numeric;
  v_gates jsonb := '[]';
BEGIN
  IF coalesce(p ->> 'invoice', '') <> '' THEN
    IF p ->> 'invoice' !~ '^[0-9a-f-]{36}$' THEN
      PERFORM app_private.invalid('invoice');
    END IF;
    SELECT * INTO inv FROM app.sales_invoices x WHERE x.company_id = c AND x.id = (p ->> 'invoice')::uuid AND x.status = 'posted';
    IF inv.id IS NULL THEN
      RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
    END IF;
    -- O4: مرتجع في فرع غير فرع البيع لصاحب الصلاحية في الفرعين؛ والقيد والمخزن والدرج لفرع الاستلام (ضابط المالك 2)
    IF inv.branch_id <> p_branch AND NOT (app_private.can('sales.return', inv.branch_id) OR app_private.can('pos.sell', inv.branch_id)) THEN
      RAISE EXCEPTION 'other branch' USING ERRCODE = 'QDSTA', DETAIL = 'RETURN_OTHER_BRANCH';
    END IF;
    v_cu := inv.customer_id;
    v_late := greatest(0, (p_date - inv.doc_date) - CASE WHEN p_cart_total IS NULL THEN pol.return_days ELSE pol.exchange_days END);
  ELSE
    IF coalesce(p ->> 'customer', '') !~ '^[0-9a-f-]{36}$' THEN
      RAISE EXCEPTION 'customer required' USING ERRCODE = 'QDSTA', DETAIL = 'CUSTOMER_REQUIRED';
    END IF;
    v_cu := (p ->> 'customer')::uuid;
    PERFORM app_private.sales_customer(v_cu, 0);
    IF v_method = 'cash' THEN
      PERFORM app_private.invalid_why('refund', 'NO_INVOICE_CREDIT_ONLY', NULL);
    END IF;
  END IF;
  v_method := coalesce(v_method, CASE WHEN inv.id IS NULL THEN 'store_credit' ELSE 'cash' END);
  IF v_method NOT IN ('cash', 'store_credit') THEN
    PERFORM app_private.invalid('refund');
  END IF;

  v_calc := app_private.return_calc(inv.id, p -> 'lines', v_cu, p_branch, p_wh, p_date);
  v_total := (v_calc ->> 'total')::numeric;
  IF v_total <= 0 THEN
    PERFORM app_private.invalid_why('lines', 'ZERO_TOTAL', NULL);
  END IF;

  -- R8: الآجل غير المسدد يُخفَّض أولاً (بنود الفاتورة المدينة مقفلة حتى التخصيص)
  IF inv.id IS NOT NULL AND v_cu IS NOT NULL THEN
    SELECT round(coalesce(sum(o.open_tx), 0), 3) INTO v_open FROM ( -- open_tx بست خانات، والمبالغ بثلاث
      SELECT x.open_tx FROM app.open_items x WHERE x.company_id = c AND x.source_type = 'sales_invoice' AND x.source_id = inv.id
        AND x.side = 'debit' AND x.party_id = v_cu AND x.open_tx > 0 ORDER BY x.id FOR UPDATE) o;
    v_credit := least(v_total, v_open);
  END IF;
  v_rest := v_total - v_credit;
  v_tosale := CASE WHEN p_cart_total IS NULL THEN 0 ELSE least(v_rest, p_cart_total) END;
  v_out := v_rest - v_tosale;
  IF v_method = 'store_credit' THEN
    IF v_cu IS NULL AND v_out > 0 THEN
      RAISE EXCEPTION 'customer required' USING ERRCODE = 'QDSTA', DETAIL = 'CUSTOMER_REQUIRED';
    END IF;
    v_sc := v_out;
  ELSE
    v_cash_exact := v_out;
    v_cash := CASE WHEN p_round AND st.rounding_step IS NOT NULL AND v_out > 0 THEN app.cash_round(v_out, st.rounding_step, st.rounding_mode) ELSE v_out END;
  END IF;

  -- R9: النقد الذي يتجاوز ما دُفع نقداً (أو برصيد) في الفاتورة هو رد لرجل بطاقة ⇒ سياسة refund_card_as_cash بقيمة التجاوز
  IF inv.id IS NOT NULL AND inv.card > 0 AND v_cash_exact > 0 THEN
    v_paid := inv.cash - inv.rounding + inv.store_credit;
    SELECT coalesce(sum(r.cash - r.rounding), 0) INTO v_before FROM app.sales_returns r
    WHERE r.company_id = c AND r.invoice_id = inv.id AND r.status = 'posted' AND r.exchange_id IS NULL;
    v_excess := greatest(0, least(v_cash_exact, v_before + v_cash_exact - v_paid));
  END IF;

  IF inv.id IS NULL THEN
    v_gates := v_gates || jsonb_build_array(jsonb_build_object('action', 'return_without_invoice', 'value', v_total));
  END IF;
  IF v_late > 0 THEN
    v_gates := v_gates || jsonb_build_array(jsonb_build_object('action', 'return_late', 'value', v_late));
  END IF;
  IF (v_calc ->> 'non_returnable')::boolean THEN
    v_gates := v_gates || jsonb_build_array(jsonb_build_object('action', 'return_non_returnable', 'value', v_total));
  END IF;
  IF v_excess > 0 THEN
    v_gates := v_gates || jsonb_build_array(jsonb_build_object('action', 'refund_card_as_cash', 'value', v_excess));
  END IF;

  RETURN jsonb_build_object('invoice', inv.id, 'customer', v_cu, 'rep', inv.sales_rep_id, 'marketer', inv.marketer_id, 'calc', v_calc, 'total', v_total,
    'credit', v_credit, 'to_sale', v_tosale, 'cash', v_cash + v_tosale, 'rounding', v_cash - v_cash_exact, 'store_credit', v_sc, 'method', v_method,
    'late', v_late > 0, 'late_days', v_late, 'gates', v_gates,
    'fingerprint', encode(app_private.return_fp(p_reg, p_shift, inv.id, v_cu, p -> 'lines', v_method, p_cart_fp), 'hex'));
END $$;

-- البوابات: كل سياسة لازمة تمر بسياسة الدور ثم موافقة من القائمة مربوطة ببصمة المرتجع (sales_gate من R6-6 بلا سقف خصم).
-- الرفض يحمل اسم السياسة في HINT (APPROVAL_REQUIRED + return_late مثلاً) لتطلب الشاشة موافقة تلك السياسة بعينها.
CREATE FUNCTION app_private.return_gates(p_prep jsonb, p_approvals jsonb, p_register uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  g jsonb;
  v_d text;
BEGIN
  IF jsonb_typeof(coalesce(p_approvals, '[]')) <> 'array' THEN
    PERFORM app_private.invalid('approvals');
  END IF;
  FOR g IN SELECT jsonb_array_elements(p_prep -> 'gates') LOOP
    BEGIN
      PERFORM app_private.sales_gate(g ->> 'action', (g ->> 'value')::numeric, decode(p_prep ->> 'fingerprint', 'hex'), coalesce(p_approvals, '[]'), p_register, NULL);
    EXCEPTION WHEN SQLSTATE 'QDSTA' THEN
      GET STACKED DIAGNOSTICS v_d = PG_EXCEPTION_DETAIL;
      IF v_d IN ('APPROVAL_REQUIRED', 'POLICY_DENIED') THEN
        RAISE EXCEPTION 'return gate' USING ERRCODE = 'QDSTA', DETAIL = v_d, HINT = g ->> 'action';
      END IF;
      RAISE;
    END;
  END LOOP;
END $$;

-- 5. الترحيل المشترك للمرتجع: الرقم، ثم المخزون والقيد الواحد (return_book)، ثم الرأس والسطور والأرجل، ثم تخفيض ذمة الفاتورة،
-- ثم ثابت «مجموع المردود ≤ صافي الفاتورة» (R5).
-- h: id, channel, branch, warehouse, quarantine, register, shift, date, late, note, exchange, cash_treasury + ما أعده return_prepare.
CREATE FUNCTION app_private.return_commit(p_op uuid, h jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  u uuid := app.user_id();
  v_id uuid := (h ->> 'id')::uuid;
  v_branch uuid := (h ->> 'branch')::uuid;
  v_q uuid := (h ->> 'quarantine')::uuid;
  v_date date := (h ->> 'date')::date;
  v_year integer := extract(year FROM (h ->> 'date')::date)::integer;
  v_calc jsonb := h -> 'calc';
  v_inv uuid := nullif(h ->> 'invoice', '')::uuid;
  v_cu uuid := nullif(h ->> 'customer', '')::uuid;
  v_no bigint;
  v_desc text;
  v_book jsonb;
  v_stock jsonb;
  v_ver integer;
  v_cash numeric := (h ->> 'cash')::numeric;
BEGIN
  IF v_date > app_private.op_date(p_op) THEN
    PERFORM app_private.invalid_why('date', 'FUTURE_DATE', NULL);
  END IF;
  IF v_cash > 0 AND nullif(h ->> 'cash_treasury', '') IS NULL THEN
    PERFORM app_private.invalid('cash_treasury');
  END IF;
  v_no := app_private.next_document_no(v_branch, 'sales_return', v_year);
  v_desc := 'مرتجع مبيعات ' || app_private.document_number(v_branch, 'sales_return', v_year, v_no);
  SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('line', (x ->> 'line')::int, 'variant', x ->> 'variant', 'base_qty', (x ->> 'base_qty')::numeric,
      'cost', (x ->> 'cost')::numeric, 'serials', x -> 'serials', 'lots', x -> 'lots')) ORDER BY (x ->> 'line')::int), '[]')
  INTO v_stock FROM jsonb_array_elements(v_calc -> 'lines') x WHERE (x ->> 'stocked')::boolean;
  v_book := app_private.return_book(p_op, v_id, v_branch, v_q, v_date, v_stock, jsonb_build_object(
    'revenue', (v_calc ->> 'gross')::numeric, 'discount', (v_calc ->> 'discount')::numeric, 'cash', v_cash,
    'credit', (h ->> 'credit')::numeric + (h ->> 'store_credit')::numeric, 'rounding', (h ->> 'rounding')::numeric,
    'reinstate', (v_calc ->> 'reinstate')::numeric, 'releases', v_calc -> 'releases',
    'cash_treasury', CASE WHEN v_cash > 0 THEN h ->> 'cash_treasury' END,
    'customer', CASE WHEN (h ->> 'credit')::numeric + (h ->> 'store_credit')::numeric > 0 THEN v_cu END, 'description', v_desc));

  IF EXISTS (SELECT 1 FROM app.sales_returns r WHERE r.company_id = c AND r.id = v_id) THEN
    UPDATE app.sales_returns r SET status = 'posted', body = NULL, invoice_id = v_inv, customer_id = v_cu, sales_rep_id = (h ->> 'rep')::uuid,
      marketer_id = (h ->> 'marketer')::uuid, quarantine_id = v_q, year = v_year, no = v_no, late = coalesce((h ->> 'late')::boolean, false),
      gross = (v_calc ->> 'gross')::numeric, discount = (v_calc ->> 'discount')::numeric, total = (v_calc ->> 'total')::numeric, cash = v_cash,
      rounding = (h ->> 'rounding')::numeric, credit = (h ->> 'credit')::numeric, store_credit = (h ->> 'store_credit')::numeric,
      cost = (v_book ->> 'cost')::numeric, reinstate = (v_calc ->> 'reinstate')::numeric, stock_document_id = (v_book ->> 'stock_document')::uuid,
      entry_id = (v_book ->> 'entry')::uuid, posted_by = u, posted_at = now(), updated_by = u
    WHERE r.company_id = c AND r.id = v_id RETURNING r.version INTO v_ver;
  ELSE
    INSERT INTO app.sales_returns (company_id, id, channel, status, branch_id, warehouse_id, quarantine_id, register_id, shift_id, invoice_id, customer_id,
      sales_rep_id, marketer_id, exchange_id, doc_date, year, no, note, late, gross, discount, total, cash, rounding, credit, store_credit, cost, reinstate,
      stock_document_id, entry_id, posted_by, posted_at, created_by, updated_by)
    VALUES (c, v_id, h ->> 'channel', 'posted', v_branch, (h ->> 'warehouse')::uuid, v_q, (h ->> 'register')::uuid, (h ->> 'shift')::uuid, v_inv, v_cu,
      (h ->> 'rep')::uuid, (h ->> 'marketer')::uuid, (h ->> 'exchange')::uuid, v_date, v_year, v_no, h ->> 'note', coalesce((h ->> 'late')::boolean, false),
      (v_calc ->> 'gross')::numeric, (v_calc ->> 'discount')::numeric, (v_calc ->> 'total')::numeric, v_cash, (h ->> 'rounding')::numeric,
      (h ->> 'credit')::numeric, (h ->> 'store_credit')::numeric, (v_book ->> 'cost')::numeric, (v_calc ->> 'reinstate')::numeric,
      (v_book ->> 'stock_document')::uuid, (v_book ->> 'entry')::uuid, u, now(), u, u)
    RETURNING version INTO v_ver;
  END IF;

  INSERT INTO app.sales_return_lines (company_id, return_id, line_no, invoice_id, invoice_line_no, variant_id, unit, factor, qty, base_qty, price, price_source,
    gross, line_discount, invoice_discount_share, net, cost, reinstate, returnable, stock)
  SELECT c, v_id, (x ->> 'line')::smallint, CASE WHEN x ? 'invoice_line' THEN v_inv END, (x ->> 'invoice_line')::smallint, (x ->> 'variant')::uuid,
    x ->> 'unit', (x ->> 'factor')::numeric, (x ->> 'qty')::numeric, (x ->> 'base_qty')::numeric, (x ->> 'price')::numeric, x ->> 'source',
    (x ->> 'gross')::numeric, (x ->> 'line_discount')::numeric, (x ->> 'share')::numeric, (x ->> 'net')::numeric,
    coalesce((b ->> 'cost')::numeric, 0), (x ->> 'reinstate')::numeric, (x ->> 'returnable')::boolean,
    CASE WHEN b -> 'stock' IS NOT NULL AND b -> 'stock' <> '{}'::jsonb THEN b -> 'stock' END
  FROM jsonb_array_elements(v_calc -> 'lines') x
  LEFT JOIN LATERAL (SELECT y FROM jsonb_array_elements(v_book -> 'lines') y WHERE (y ->> 'line')::integer = (x ->> 'line')::integer) z (b) ON true;

  INSERT INTO app.sales_return_refunds (company_id, return_id, method, amount, treasury_id)
  SELECT c, v_id, m.method, m.amount, m.treasury FROM (VALUES
    ('cash', v_cash, CASE WHEN v_cash > 0 THEN (h ->> 'cash_treasury')::uuid END),
    ('credit', (h ->> 'credit')::numeric, NULL::uuid),
    ('store_credit', (h ->> 'store_credit')::numeric, NULL::uuid)) m (method, amount, treasury)
  WHERE m.amount > 0;

  PERFORM app_private.return_allocate(p_op, (v_book ->> 'entry')::uuid, v_inv, v_cu, (h ->> 'credit')::numeric, v_branch);

  -- R5: لا يتجاوز المردود عبر كل المرتجعات صافي الفاتورة أبداً
  IF v_inv IS NOT NULL AND (SELECT coalesce(sum(r.total), 0) FROM app.sales_returns r WHERE r.company_id = c AND r.invoice_id = v_inv AND r.status = 'posted')
       > (SELECT i.total FROM app.sales_invoices i WHERE i.company_id = c AND i.id = v_inv) THEN
    RAISE EXCEPTION 'returns exceed invoice' USING ERRCODE = 'QDSTA', DETAIL = 'RETURN_EXCEEDS_INVOICE';
  END IF;

  PERFORM app_private.record_company_event(c, u, 'sales_return_posted', v_id);
  RETURN app_private.res('sales_return', v_id, v_ver);
END $$;

-- 6. مرتجع الكاشير (R2): بسياق المشغّل والوردية، مرحّلاً في عملية واحدة. النقد من درج الوردية الحالية دائماً (O5).
CREATE FUNCTION app_private.do_pos_return(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s app.pos_shifts := app_private.pos_my_open_shift(p);
  r app.pos_registers := app_private.pos_register_row(s.register_id);
  v_date date := app_private.op_date(p_op);
  v_prep jsonb;
BEGIN
  v_prep := app_private.return_prepare(p_op, p, s.branch_id, r.default_warehouse_id, r.id, s.id, v_date, NULL, NULL, true);
  PERFORM app_private.return_gates(v_prep, p -> 'approvals', r.id);
  RETURN app_private.return_commit(p_op, v_prep || jsonb_build_object('id', app_private.new_id(), 'channel', 'pos', 'branch', s.branch_id,
    'warehouse', r.default_warehouse_id, 'quarantine', app_private.branch_quarantine(c, s.branch_id), 'register', r.id, 'shift', s.id,
    'date', v_date, 'cash_treasury', s.treasury_id, 'note', nullif(btrim(coalesce(p ->> 'note', '')), '')));
END $$;

-- 7. الاستبدال (R22): أمر واحد ينشئ مرتجعاً وفاتورة بيع مرتبطين بـexchange_id بقيدين في عملية واحدة.
-- ما استُبدل من المرتجع يمر بالدرج «حاضراً» (قيد المرتجع يدائن الدرج، وقيد البيع يدينه)، والزبون يدفع الفرق أو يُرد له حسب R8.
-- البصمة تشمل بصمة السلة الجديدة، فأي تغيير في أحدهما يبطل الموافقة.
CREATE FUNCTION app_private.do_pos_exchange(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s app.pos_shifts := app_private.pos_my_open_shift(p);
  r app.pos_registers := app_private.pos_register_row(s.register_id);
  v_date date := app_private.op_date(p_op);
  v_ret jsonb := p -> 'return';
  q record;
  v_prep jsonb;
  v_ex uuid := app_private.new_id();
  v_rid jsonb;
  v_sale jsonb;
BEGIN
  IF jsonb_typeof(v_ret) IS DISTINCT FROM 'object' THEN
    PERFORM app_private.invalid('return');
  END IF;
  IF jsonb_typeof(p -> 'cart') IS DISTINCT FROM 'object' OR jsonb_typeof(p -> 'cart' -> 'lines') IS DISTINCT FROM 'array' OR jsonb_array_length(p -> 'cart' -> 'lines') = 0 THEN
    PERFORM app_private.invalid('cart');
  END IF;
  SELECT * INTO q FROM app.pos_quote_cart(p -> 'cart', r.id);
  IF coalesce(p ->> 'fingerprint', '') <> q.fingerprint THEN
    RAISE EXCEPTION 'quote stale' USING ERRCODE = 'QDSTA', DETAIL = 'QUOTE_STALE';
  END IF;
  -- زبون السلة الجديدة هو زبون الفاتورة الأصلية إن وُجد (لا يُستبدل لزبون آخر)
  v_prep := app_private.return_prepare(p_op, v_ret || jsonb_build_object('refund', coalesce(p ->> 'refund', 'cash')), s.branch_id, r.default_warehouse_id,
    r.id, s.id, v_date, q.total, q.fingerprint, true);
  IF v_prep ->> 'customer' IS NOT NULL AND coalesce(p -> 'cart' ->> 'customer', '') <> v_prep ->> 'customer' THEN
    PERFORM app_private.invalid('customer');
  END IF;
  PERFORM app_private.return_gates(v_prep, p -> 'approvals', r.id);
  v_rid := app_private.return_commit(p_op, v_prep || jsonb_build_object('id', app_private.new_id(), 'channel', 'pos', 'branch', s.branch_id,
    'warehouse', r.default_warehouse_id, 'quarantine', app_private.branch_quarantine(c, s.branch_id), 'register', r.id, 'shift', s.id,
    'date', v_date, 'cash_treasury', s.treasury_id, 'exchange', v_ex));
  v_sale := app_private.pos_checkout_core(p_op, jsonb_strip_nulls(jsonb_build_object('shift', s.id, 'cart', p -> 'cart', 'fingerprint', p ->> 'fingerprint',
    'pay', coalesce(p -> 'pay', '{}'), 'approvals', coalesce(p -> 'approvals', '[]'), 'marketer', p -> 'marketer')),
    jsonb_build_object('id', v_ex, 'cash', (v_prep ->> 'to_sale')::numeric));
  PERFORM app_private.record_company_event(c, app.user_id(), 'sales_exchanged', (v_rid ->> 'id')::uuid);
  -- النتيجة القياسية وحدها (تتطابق عند الإعادة بالمعرّف نفسه)؛ فاتورة الاستبدال تُقرأ من إيصال المرتجع (exchangeInvoice)
  RETURN app_private.res('sales_return', (v_rid ->> 'id')::uuid, (v_rid ->> 'version')::integer);
END $$;

-- 8. طلب موافقة المرتجع (R15): القيمة والبصمة من الإعداد نفسه الذي يستعمله الأمر، فتتطابقان.
CREATE FUNCTION app_private.do_pos_request_return_approval(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  u uuid := app.user_id();
  s app.pos_shifts := app_private.pos_my_open_shift(p);
  r app.pos_registers := app_private.pos_register_row(s.register_id);
  v_qtot numeric := NULL;
  v_qfp text := NULL;
  v_prep jsonb;
  g jsonb;
  v_id uuid := app_private.new_id();
BEGIN
  IF coalesce(p ->> 'action', '') NOT IN ('return_without_invoice', 'return_late', 'return_non_returnable', 'refund_card_as_cash') THEN
    PERFORM app_private.invalid('action');
  END IF;
  IF jsonb_typeof(p -> 'return') IS DISTINCT FROM 'object' THEN
    PERFORM app_private.invalid('return');
  END IF;
  IF p ? 'cart' AND jsonb_typeof(p -> 'cart') = 'object' THEN
    SELECT x.total, x.fingerprint INTO v_qtot, v_qfp FROM app.pos_quote_cart(p -> 'cart', r.id) x;
  END IF;
  v_prep := app_private.return_prepare(p_op, (p -> 'return') || jsonb_build_object('refund', coalesce(p ->> 'refund', p -> 'return' ->> 'refund')),
    s.branch_id, r.default_warehouse_id, r.id, s.id, app_private.op_date(p_op), v_qtot, v_qfp, true);
  SELECT x INTO g FROM jsonb_array_elements(v_prep -> 'gates') x WHERE x ->> 'action' = p ->> 'action';
  IF g IS NULL THEN
    PERFORM app_private.invalid('action');
  END IF;
  INSERT INTO app.pos_approval_tokens (company_id, id, register_id, shift_id, action, value, fingerprint, requested_by)
  VALUES (c, v_id, r.id, s.id, p ->> 'action', (g ->> 'value')::numeric, decode(v_prep ->> 'fingerprint', 'hex'), u);
  PERFORM app_private.record_company_event(c, u, 'pos_approval_requested', v_id);
  RETURN app_private.res('pos_approval_token', v_id, 1);
END $$;

-- 9. مرتجع المكتب (R2): مسودة بجسم jsonb ثم ترحيل. سياسات الكاشير لا تنطبق في المكتب؛ بدلها صلاحية sales.return (عالية الخطورة)،
-- وسبب لازم للمتأخر وغير القابل للإرجاع وبلا فاتورة. النقد من خزينة نقدية في فرع الاستلام، بلا تقريب (كفاتورة المكتب).
CREATE FUNCTION app_private.return_guard(p_id text, p_version jsonb) RETURNS app.sales_returns
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE d app.sales_returns;
BEGIN
  BEGIN
    SELECT * INTO d FROM app.sales_returns x WHERE x.company_id = app.company_id() AND x.id = p_id::uuid FOR UPDATE;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('return');
  END;
  IF d.id IS NULL OR NOT app_private.can('sales.return', d.branch_id) THEN
    PERFORM app_private.require_any('sales.return');
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF p_version IS NOT NULL AND (jsonb_typeof(p_version) IS DISTINCT FROM 'number' OR (p_version::text)::numeric <> d.version) THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = d.version::text;
  END IF;
  IF d.status <> 'draft' THEN
    RAISE EXCEPTION 'already posted' USING ERRCODE = 'QDSTA', DETAIL = 'ALREADY_POSTED';
  END IF;
  RETURN d;
END $$;

CREATE FUNCTION app_private.do_sales_return_save(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  u uuid := app.user_id();
  d app.sales_returns;
  v_id uuid;
  v_branch uuid;
  v_wh uuid;
  v_inv uuid;
  v_cu uuid;
  v_date date := app_private.date_arg(p ->> 'date', 'date');
  v_body jsonb;
  v_ver integer;
BEGIN
  BEGIN
    v_branch := (p ->> 'branch')::uuid;
    v_wh := (p ->> 'warehouse')::uuid;
    v_inv := nullif(p ->> 'invoice', '')::uuid;
    v_cu := nullif(p ->> 'customer', '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('return');
  END;
  PERFORM app_private.require('sales.return', v_branch);
  IF NOT EXISTS (SELECT 1 FROM app.branch_warehouses x WHERE x.company_id = c AND x.branch_id = v_branch AND x.warehouse_id = v_wh) THEN
    PERFORM app_private.invalid('warehouse');
  END IF;
  IF v_inv IS NOT NULL THEN
    SELECT x.customer_id INTO v_cu FROM app.sales_invoices x WHERE x.company_id = c AND x.id = v_inv AND x.status = 'posted';
    IF NOT FOUND THEN
      PERFORM app_private.invalid('invoice');
    END IF;
  ELSIF v_cu IS NOT NULL THEN
    PERFORM app_private.sales_customer(v_cu, 0);
  END IF;
  IF jsonb_typeof(coalesce(p -> 'lines', '[]')) <> 'array' OR jsonb_array_length(coalesce(p -> 'lines', '[]')) > 200 THEN
    PERFORM app_private.invalid('lines');
  END IF;
  IF coalesce(p ->> 'refund', 'cash') NOT IN ('cash', 'store_credit') THEN
    PERFORM app_private.invalid('refund');
  END IF;
  IF coalesce(p ->> 'cash_treasury', '') !~ '^([0-9a-f-]{36})?$' THEN
    PERFORM app_private.invalid('cash_treasury');
  END IF;
  v_body := jsonb_strip_nulls(jsonb_build_object('lines', coalesce(p -> 'lines', '[]'), 'refund', coalesce(p ->> 'refund', 'cash'), 'cash_treasury', nullif(p ->> 'cash_treasury', '')));
  IF p ->> 'return' IS NULL THEN
    v_id := app_private.new_id();
    INSERT INTO app.sales_returns (company_id, id, channel, status, branch_id, warehouse_id, invoice_id, customer_id, doc_date, note, body, created_by, updated_by)
    VALUES (c, v_id, 'office', 'draft', v_branch, v_wh, v_inv, v_cu, v_date, nullif(btrim(coalesce(p ->> 'note', '')), ''), v_body, u, u)
    RETURNING version INTO v_ver;
  ELSE
    d := app_private.return_guard(p ->> 'return', coalesce(p -> 'version', 'null'::jsonb));
    v_id := d.id;
    UPDATE app.sales_returns x SET branch_id = v_branch, warehouse_id = v_wh, invoice_id = v_inv, customer_id = v_cu, doc_date = v_date,
      note = nullif(btrim(coalesce(p ->> 'note', '')), ''), body = v_body, updated_by = u
    WHERE x.company_id = c AND x.id = d.id RETURNING x.version INTO v_ver;
  END IF;
  PERFORM app_private.record_company_event(c, u, 'sales_return_saved', v_id);
  RETURN app_private.res('sales_return', v_id, v_ver);
END $$;

CREATE FUNCTION app_private.do_sales_return_delete(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE d app.sales_returns := app_private.return_guard(p ->> 'return', coalesce(p -> 'version', 'null'::jsonb));
BEGIN
  DELETE FROM app.sales_returns x WHERE x.company_id = d.company_id AND x.id = d.id;
  PERFORM app_private.record_company_event(d.company_id, app.user_id(), 'sales_return_deleted', d.id);
  RETURN app_private.res('sales_return', d.id);
END $$;

CREATE FUNCTION app_private.do_sales_return_post(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d app.sales_returns := app_private.return_guard(p ->> 'return', coalesce(p -> 'version', 'null'::jsonb));
  v_prep jsonb;
  v_tr uuid;
BEGIN
  PERFORM app_private.require('sales.return', d.branch_id);
  v_prep := app_private.return_prepare(p_op, jsonb_strip_nulls(jsonb_build_object('invoice', d.invoice_id, 'customer', d.customer_id, 'lines', d.body -> 'lines',
    'refund', d.body ->> 'refund')), d.branch_id, d.warehouse_id, NULL, NULL, d.doc_date, NULL, NULL, false);
  IF jsonb_array_length(v_prep -> 'gates') > 0 AND char_length(btrim(coalesce(current_setting('app.op_reason', true), ''))) < 3 THEN
    PERFORM app_private.invalid('reason');
  END IF;
  IF (v_prep ->> 'cash')::numeric > 0 THEN
    v_tr := nullif(d.body ->> 'cash_treasury', '')::uuid;
    IF v_tr IS NULL OR NOT EXISTS (SELECT 1 FROM app.treasuries t WHERE t.company_id = c AND t.id = v_tr AND t.branch_id = d.branch_id
         AND t.status = 'active' AND t.kind <> 'terminal') THEN
      PERFORM app_private.invalid('cash_treasury');
    END IF;
  END IF;
  RETURN app_private.return_commit(p_op, v_prep || jsonb_build_object('id', d.id, 'channel', 'office', 'branch', d.branch_id, 'warehouse', d.warehouse_id,
    'quarantine', app_private.branch_quarantine(c, d.branch_id), 'date', d.doc_date, 'cash_treasury', v_tr, 'note', d.note));
END $$;

-- 10. الفحص (R20، R21): قرار بكمية من مخزن الفحص لسطر مرتجع. الكمية لا تتجاوز ما بقي من السطر بلا فحص (والرصيد يمنع ما ليس في المخزن).
-- sound: خروج إلى المخزن البيعي بتكلفته ونصيبه من صافي التخفيض (move_out/move_in بلا أثر في الأستاذ).
-- discounted: تخفيض إلى صافي القيمة البيعية بأمر التخفيض القائم (صلاحيته والتحقق الثنائي وسبب) ثم الخروج كالسليم.
-- scrap: حركة damage بقيدها القائم (خسارة) بالتحقق الثنائي وسبب، ويُعكس نصيبها من صافي التخفيض (الخسارة الصافية = التكلفة).
CREATE FUNCTION app_private.do_returns_inspect(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  u uuid := app.user_id();
  rt app.sales_returns;
  rl app.sales_return_lines;
  pr app.products;
  v_dec text := p ->> 'decision';
  v_qty numeric;
  v_done numeric;
  v_reason text := nullif(btrim(coalesce(p ->> 'reason', '')), '');
  v_amt numeric := 0;
  v_to uuid;
  v_doc uuid := app_private.new_id();
  v_units jsonb := '[]';
  v_lots jsonb := '[]';
  v_rem numeric;
  v_take numeric;
  lt jsonb;
  v_out jsonb;
  v_val numeric;
  v_net numeric;
  v_oh numeric;
  v_share numeric := 0;
  v_entry uuid;
  v_id uuid := app_private.new_id();
  v_date date := app_private.op_date(p_op);
BEGIN
  IF coalesce(p ->> 'return', '') !~ '^[0-9a-f-]{36}$' OR jsonb_typeof(p -> 'line') IS DISTINCT FROM 'number' THEN
    PERFORM app_private.invalid('return');
  END IF;
  SELECT * INTO rt FROM app.sales_returns x WHERE x.company_id = c AND x.id = (p ->> 'return')::uuid AND x.status = 'posted' FOR UPDATE;
  IF rt.id IS NULL OR NOT app_private.can('returns.inspect', rt.branch_id, rt.quarantine_id) THEN
    PERFORM app_private.require_any('returns.inspect');
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.require('returns.inspect', rt.branch_id, rt.quarantine_id);
  SELECT * INTO rl FROM app.sales_return_lines x WHERE x.company_id = c AND x.return_id = rt.id AND x.line_no = (p ->> 'line')::smallint;
  IF rl.line_no IS NULL THEN
    PERFORM app_private.invalid('line');
  END IF;
  SELECT pp.* INTO pr FROM app.product_variants v JOIN app.products pp ON pp.company_id = v.company_id AND pp.id = v.product_id WHERE v.company_id = c AND v.id = rl.variant_id;
  IF pr.kind = 'service' THEN
    PERFORM app_private.invalid('line');
  END IF;
  IF v_dec IS NULL OR v_dec NOT IN ('sound', 'discounted', 'scrap') THEN
    PERFORM app_private.invalid('decision');
  END IF;
  v_qty := app_private.parse_amount(p -> 'qty', 'qty');
  IF v_qty <= 0 OR (pr.track_serial AND v_qty <> trunc(v_qty)) THEN
    PERFORM app_private.invalid('qty');
  END IF;
  SELECT coalesce(sum(i.base_qty), 0) INTO v_done FROM app.return_inspections i WHERE i.company_id = c AND i.return_id = rt.id AND i.line_no = rl.line_no;
  IF v_done + v_qty > rl.base_qty THEN
    RAISE EXCEPTION 'inspection exceeds returned quantity' USING ERRCODE = 'QDSTA', DETAIL = 'INSPECT_QTY_EXCEEDED';
  END IF;
  IF v_dec <> 'sound' THEN
    PERFORM app_private.require_second_factor();
    IF v_reason IS NULL OR char_length(v_reason) NOT BETWEEN 3 AND 300 THEN
      PERFORM app_private.invalid('reason');
    END IF;
  END IF;
  -- المخزن البيعي الهدف: المحدد في الفرع، وإلا مخزن المرتجع
  v_to := coalesce(nullif(p ->> 'warehouse', '')::uuid, rt.warehouse_id);
  IF v_dec <> 'scrap' AND NOT EXISTS (SELECT 1 FROM app.branch_warehouses x WHERE x.company_id = c AND x.branch_id = rt.branch_id AND x.warehouse_id = v_to) THEN
    PERFORM app_private.invalid('warehouse');
  END IF;

  -- القطع: من قطع السطر التي ما زالت في مخزن الفحص؛ والدفعات: من دفعات السطر بما في مخزن الفحص منها
  IF pr.track_serial THEN
    SELECT coalesce(jsonb_agg(z.id ORDER BY z.id), '[]') INTO v_units FROM (
      SELECT u2.id FROM app.serial_units u2 WHERE u2.company_id = c AND rl.stock -> 'serials' ? u2.id::text
        AND u2.disposition = 'stock' AND u2.warehouse_id = rt.quarantine_id ORDER BY u2.id LIMIT v_qty::integer) z;
    IF jsonb_array_length(v_units) <> v_qty THEN
      RAISE EXCEPTION 'inspection exceeds quarantine' USING ERRCODE = 'QDSTA', DETAIL = 'INSPECT_QTY_EXCEEDED';
    END IF;
  END IF;
  IF pr.track_lot THEN
    v_rem := v_qty;
    FOR lt IN SELECT jsonb_array_elements(coalesce(rl.stock -> 'lots', '[]')) LOOP
      EXIT WHEN v_rem <= 0;
      SELECT least(v_rem, greatest(0, lb.on_hand - lb.reserved)) INTO v_take FROM app.lot_balances lb
      WHERE lb.company_id = c AND lb.warehouse_id = rt.quarantine_id AND lb.variant_id = rl.variant_id AND lb.lot_id = (lt ->> 'lot')::uuid;
      CONTINUE WHEN coalesce(v_take, 0) <= 0;
      v_lots := v_lots || jsonb_build_array(jsonb_build_object('lot', lt ->> 'lot', 'qty', v_take));
      v_rem := v_rem - v_take;
    END LOOP;
    IF v_rem > 0 THEN
      RAISE EXCEPTION 'inspection exceeds quarantine' USING ERRCODE = 'QDSTA', DETAIL = 'INSPECT_QTY_EXCEEDED';
    END IF;
  END IF;

  -- التخفيض قبل الخروج (المخفّض): بالأمر القائم داخلياً (صلاحية inventory.adjust وحدود صافي التخفيض)
  IF v_dec = 'discounted' THEN
    v_amt := app_private.parse_amount(p -> 'amount', 'amount');
    IF v_amt <= 0 THEN
      PERFORM app_private.invalid('amount');
    END IF;
    PERFORM app_private.stock_writedown(p_op, jsonb_build_object('warehouse', rt.quarantine_id, 'variant', rl.variant_id, 'amount', v_amt, 'reason', v_reason), false);
  END IF;

  -- نصيب الكمية من صافي التخفيض في مخزن الفحص (والرصيد مقفل بالحركة بعده؛ الكل يأخذ الصافي كله)
  PERFORM 1 FROM app.stock_balances b WHERE b.company_id = c AND b.warehouse_id = rt.quarantine_id AND b.variant_id = rl.variant_id FOR UPDATE;
  SELECT b.on_hand INTO v_oh FROM app.stock_balances b WHERE b.company_id = c AND b.warehouse_id = rt.quarantine_id AND b.variant_id = rl.variant_id;
  v_net := app_private.writedown_net(rt.quarantine_id, rl.variant_id);
  IF v_net > 0 AND coalesce(v_oh, 0) > 0 THEN
    v_share := app_private.pro_rata(v_net, v_qty, v_oh);
  END IF;

  IF v_dec = 'scrap' THEN
    v_out := app_private.stock_apply(v_doc, 'damage', false, jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('line', 1, 'warehouse', rt.quarantine_id,
      'variant', rl.variant_id, 'qty', -v_qty, 'serials', CASE WHEN pr.track_serial THEN v_units END, 'lots', CASE WHEN pr.track_lot THEN v_lots END))));
    PERFORM app_private.stock_document(v_doc, 'damage', rt.branch_id, p_op, NULL);
    IF v_share > 0 THEN
      v_entry := app_private.ledger_post(p_op, 'stock_writedown_reversal', 'stock_writedown', v_id, v_date, rt.branch_id,
        jsonb_build_object('amount', v_share), '{}', '{}');
      INSERT INTO app.inventory_writedowns (company_id, id, warehouse_id, variant_id, kind, amount, entry_id, reason, actor_id, operation_id)
      VALUES (c, app_private.new_id(), rt.quarantine_id, rl.variant_id, 'reversal', v_share, v_entry, 'عكس التخفيض عند إهلاك مرتجع', u, p_op);
    END IF;
  ELSE
    v_out := app_private.stock_apply(v_doc, 'quarantine_release', false, jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('line', 1,
      'warehouse', rt.quarantine_id, 'variant', rl.variant_id, 'qty', -v_qty, 'serials', CASE WHEN pr.track_serial THEN v_units END,
      'lots', CASE WHEN pr.track_lot THEN v_lots END))));
    v_val := -((v_out -> 0 ->> 'value')::numeric);
    PERFORM app_private.stock_apply(v_doc, 'quarantine_release', false, jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('line', 2,
      'warehouse', v_to, 'variant', rl.variant_id, 'qty', v_qty, 'value', v_val,
      'serials', CASE WHEN pr.track_serial THEN (SELECT jsonb_agg(jsonb_build_object('unit', x)) FROM jsonb_array_elements_text(v_units) x) END,
      'lots', CASE WHEN pr.track_lot THEN v_out -> 0 -> 'lots' END))));
    PERFORM app_private.stock_document(v_doc, 'quarantine_release', rt.branch_id, p_op, NULL);
    IF v_share > 0 THEN
      SELECT e.id INTO v_entry FROM app.journal_entries e WHERE e.company_id = c AND e.source_type = 'stock_document' AND e.source_id = v_doc ORDER BY e.entry_seq LIMIT 1;
      INSERT INTO app.inventory_writedowns (company_id, id, warehouse_id, variant_id, kind, amount, entry_id, reason, actor_id, operation_id) VALUES
        (c, app_private.new_id(), rt.quarantine_id, rl.variant_id, 'move_out', v_share, v_entry, 'نقل التخفيض مع خروج المرتجع من الفحص', u, p_op),
        (c, app_private.new_id(), v_to, rl.variant_id, 'move_in', v_share, v_entry, 'نقل التخفيض مع خروج المرتجع من الفحص', u, p_op);
    END IF;
  END IF;

  INSERT INTO app.return_inspections (company_id, id, return_id, line_no, base_qty, decision, writedown, reason, warehouse_id, stock_document_id, created_by, operation_id)
  VALUES (c, v_id, rt.id, rl.line_no, v_qty, v_dec, v_amt, v_reason, CASE WHEN v_dec = 'scrap' THEN rt.quarantine_id ELSE v_to END, v_doc, u, p_op);
  PERFORM app_private.record_company_event(c, u, 'return_inspected', v_id);
  RETURN app_private.res('return_inspection', v_id, 1);
END $$;

-- 11. سياسة المهلة (R14) وقابلية الإرجاع (R13، ضابط المالك 3) -------------------------------------------------------
CREATE FUNCTION app_private.do_returns_set_policy(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_r smallint;
  v_e smallint;
  v_ver integer;
BEGIN
  PERFORM app_private.require('returns.settings');
  IF jsonb_typeof(p -> 'return_days') IS DISTINCT FROM 'number' OR (p ->> 'return_days')::numeric NOT BETWEEN 0 AND 365
     OR (p ->> 'return_days')::numeric <> trunc((p ->> 'return_days')::numeric) THEN
    PERFORM app_private.invalid('return_days');
  END IF;
  v_r := (p ->> 'return_days')::smallint;
  IF p ? 'exchange_days' AND jsonb_typeof(p -> 'exchange_days') <> 'null' THEN
    IF jsonb_typeof(p -> 'exchange_days') <> 'number' OR (p ->> 'exchange_days')::numeric NOT BETWEEN 0 AND 365
       OR (p ->> 'exchange_days')::numeric <> trunc((p ->> 'exchange_days')::numeric) THEN
      PERFORM app_private.invalid('exchange_days');
    END IF;
    v_e := (p ->> 'exchange_days')::smallint;
  END IF;
  INSERT INTO app.return_policies AS x (company_id, return_days, exchange_days) VALUES (c, v_r, v_e)
  ON CONFLICT (company_id) DO UPDATE SET return_days = EXCLUDED.return_days, exchange_days = EXCLUDED.exchange_days, version = x.version + 1
  RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'return_policy_set', c);
  RETURN app_private.res('return_policy', c, v_ver);
END $$;

-- الفئة: نعم/لا (يرثها ما تحتها)؛ الصنف: نعم/لا أو null (يرث من فئته).
CREATE FUNCTION app_private.do_returns_set_returnable(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v uuid;
  v_val boolean;
BEGIN
  PERFORM app_private.require('returns.settings');
  IF (p ? 'category') = (p ? 'product') THEN
    PERFORM app_private.invalid('category');
  END IF;
  IF p ? 'category' THEN
    IF coalesce(p ->> 'category', '') !~ '^[0-9a-f-]{36}$' OR jsonb_typeof(p -> 'returnable') IS DISTINCT FROM 'boolean' THEN
      PERFORM app_private.invalid('returnable');
    END IF;
    v := (p ->> 'category')::uuid;
    UPDATE app.categories x SET returnable = (p ->> 'returnable')::boolean WHERE x.company_id = c AND x.id = v;
  ELSE
    IF coalesce(p ->> 'product', '') !~ '^[0-9a-f-]{36}$' OR jsonb_typeof(p -> 'returnable') NOT IN ('boolean', 'null') THEN
      PERFORM app_private.invalid('returnable');
    END IF;
    v := (p ->> 'product')::uuid;
    v_val := CASE WHEN jsonb_typeof(p -> 'returnable') = 'boolean' THEN (p ->> 'returnable')::boolean END;
    UPDATE app.products x SET returnable = v_val WHERE x.company_id = c AND x.id = v;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.record_company_event(c, app.user_id(), 'returnable_set', v);
  RETURN app_private.res('returnable', v, 1);
END $$;

-- 12. الأوامر ---------------------------------------------------------------------------------------------------
ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields, operator_ok) VALUES
  ('pos.return', 1, 'company', 'do_pos_return', 'pos.sell', 'entity', 'normal', false, false, false, 200, '{shift,invoice,customer,lines,refund,approvals,note}', true, NULL, NULL, '{}', true),
  ('pos.exchange', 1, 'company', 'do_pos_exchange', 'pos.sell', 'entity', 'normal', false, false, false, 200, '{shift,return,refund,cart,fingerprint,pay,approvals,marketer}', true, NULL, NULL, '{}', true),
  ('pos.request_return_approval', 1, 'company', 'do_pos_request_return_approval', 'pos.sell', 'entity', 'normal', false, false, false, 200, '{shift,action,return,refund,cart}', true, NULL, NULL, '{}', true),
  ('sales.return_save', 1, 'company', 'do_sales_return_save', 'sales.return', 'payload', 'normal', false, false, false, 200,
   '{return,version,branch,warehouse,invoice,customer,date,lines,refund,cash_treasury,note}', true, NULL, NULL, '{}', false),
  ('sales.return_delete', 1, 'company', 'do_sales_return_delete', 'sales.return', 'entity', 'normal', false, false, false, 1, '{return,version}', true, NULL, NULL, '{}', false),
  ('sales.return_post', 1, 'company', 'do_sales_return_post', 'sales.return', 'entity', 'high', false, false, false, 1, '{return,version,reason}', true, NULL, NULL, '{}', false),
  ('returns.inspect', 1, 'company', 'do_returns_inspect', 'returns.inspect', 'entity', 'high', false, false, false, 1, '{return,line,qty,decision,amount,warehouse,reason}', true, NULL, NULL, '{}', false),
  ('returns.set_policy', 1, 'company', 'do_returns_set_policy', 'returns.settings', 'entity', 'normal', false, false, false, 1, '{return_days,exchange_days}', true, NULL, NULL, '{}', false),
  ('returns.set_returnable', 1, 'company', 'do_returns_set_returnable', 'returns.settings', 'entity', 'normal', false, false, false, 1, '{category,product,returnable}', true, NULL, NULL, '{}', false);
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;
