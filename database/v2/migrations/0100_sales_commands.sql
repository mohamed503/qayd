-- R6-6 البيع (3/4): الأوامر. البيع من الكاشير مرحّلاً في عملية واحدة (pos.checkout)، وفاتورة المكتب مسودة ثم ترحيل،
-- وتسليم الحجز، ومندوب الزبون، ومدة السداد، وخزينة البطاقة، وفتح الدرج وإعادة الطباعة، والزبون السريع (R6-06-PLAN P2–P10، P15–P19، P24).
SET LOCAL ROLE qayd_owner;

-- 1. الحجز المسلَّم (P4): حالة جديدة fulfilled تغلق الحجز، وحدثها ---------------------------------------------------
DO $$
DECLARE k text;
BEGIN
  FOR k IN SELECT c.conname FROM pg_constraint c WHERE c.conrelid = 'app.reservations'::regclass AND c.contype = 'c'
    AND (pg_get_constraintdef(c.oid) LIKE '%hold_status%') LOOP
    EXECUTE format('ALTER TABLE app.reservations DROP CONSTRAINT %I', k);
  END LOOP;
  FOR k IN SELECT c.conname FROM pg_constraint c WHERE c.conrelid = 'app.reservation_events'::regclass AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) LIKE '%reallocated%' LOOP
    EXECUTE format('ALTER TABLE app.reservation_events DROP CONSTRAINT %I', k);
  END LOOP;
END $$;
ALTER TABLE app.reservations ADD CONSTRAINT reservations_hold_status_check CHECK (hold_status IN ('held', 'confirmed', 'waitlisted', 'released', 'expired', 'fulfilled'));
ALTER TABLE app.reservations ADD CONSTRAINT reservations_closed_check CHECK ((hold_status IN ('released', 'expired', 'fulfilled')) = (closed_at IS NOT NULL));
ALTER TABLE app.reservations ADD CONSTRAINT reservations_confirm_by_check CHECK ((hold_status = 'held') = (confirm_by IS NOT NULL));
ALTER TABLE app.reservation_events ADD CONSTRAINT reservation_events_type_check
  CHECK (type IN ('reserved', 'waitlisted', 'confirmed', 'extended', 'released', 'expired', 'overdue', 'reallocated', 'fulfilled'));

-- 2. مساعدات ---------------------------------------------------------------------------------------------------
-- الزبون الفعّال: حده ومدته ورصيده المدين بعملة الشركة، والتجاوز = الرصيد + الآجل − الحد (الحد الفارغ بلا سقف).
CREATE FUNCTION app_private.sales_customer(p_customer uuid, p_credit numeric, OUT excess numeric, OUT terms smallint, OUT balance numeric, OUT credit_limit numeric)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  pr app.party_roles;
BEGIN
  SELECT * INTO pr FROM app.party_roles x WHERE x.company_id = c AND x.party_id = p_customer AND x.role = 'customer' AND x.status = 'active';
  IF pr.party_id IS NULL THEN
    PERFORM app_private.invalid('customer');
  END IF;
  SELECT coalesce(sum(pb.balance), 0) INTO balance FROM app.party_balances pb JOIN app.accounts a ON a.company_id = pb.company_id AND a.id = pb.account_id
  WHERE pb.company_id = c AND pb.party_id = p_customer AND a.control_kind = 'receivable'
    AND pb.currency = (SELECT x.base_currency FROM app.companies x WHERE x.id = c);
  credit_limit := pr.credit_limit;
  terms := pr.payment_terms_days;
  excess := CASE WHEN pr.credit_limit IS NULL THEN 0 ELSE greatest(0, balance + coalesce(p_credit, 0) - pr.credit_limit) END;
END $$;

-- بوابة الكاشير عند البيع: السياسة (والخصم لا يتجاوز سقف الإعدادات حتى مع السماح)، ثم موافقة من قائمة الموافقات بفعلها.
CREATE FUNCTION app_private.sales_gate(p_action text, p_value numeric, p_fp bytea, p_approvals jsonb, p_register uuid, p_dcap numeric) RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  pol record;
  a jsonb;
BEGIN
  SELECT * INTO pol FROM app_private.pos_policy_for(app.user_id(), p_register, p_action);
  IF pol.mode = 'deny' THEN
    RAISE EXCEPTION 'policy denied' USING ERRCODE = 'QDSTA', DETAIL = 'POLICY_DENIED';
  END IF;
  IF (pol.mode = 'allow' AND (p_dcap IS NULL OR p_value <= p_dcap))
     OR (pol.mode = 'cap' AND p_value <= CASE WHEN p_dcap IS NULL THEN pol.cap ELSE least(pol.cap, p_dcap) END) THEN
    RETURN NULL;
  END IF;
  SELECT x INTO a FROM jsonb_array_elements(coalesce(p_approvals, '[]')) x
  JOIN app.pos_approval_tokens t ON t.company_id = app.company_id() AND t.id::text = x ->> 'request' AND t.action = p_action
  LIMIT 1;
  IF a IS NULL THEN
    RAISE EXCEPTION 'approval required' USING ERRCODE = 'QDSTA', DETAIL = 'APPROVAL_REQUIRED';
  END IF;
  RETURN app_private.consume_approval(a, p_action, p_value, p_fp, p_register);
END $$;

-- سطور المكتب كما يرسلها المتصفح (متغير، وحدة، كمية، سعر يدوي اختياري، خصم %، أرقام القطع)؛ المسودة تقبلها فارغة.
CREATE FUNCTION app_private.sales_lines_arg(p jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  e jsonb;
  i integer := 0;
  res jsonb := '[]';
  q numeric;
BEGIN
  IF jsonb_typeof(coalesce(p, '[]')) <> 'array' OR jsonb_array_length(coalesce(p, '[]')) > 200 THEN
    PERFORM app_private.invalid('lines');
  END IF;
  FOR e IN SELECT x FROM jsonb_array_elements(coalesce(p, '[]')) x LOOP
    i := i + 1;
    IF jsonb_typeof(e) <> 'object' OR coalesce(e ->> 'variant', '') !~ '^[0-9a-f-]{36}$' OR (e - '{variant,unit,qty,price,source,discount,serials}'::text[]) <> '{}'::jsonb THEN
      PERFORM app_private.invalid_why('lines', 'LINE_INVALID', i);
    END IF;
    q := app_private.parse_amount(e -> 'qty', 'lines');
    IF q <= 0 THEN
      PERFORM app_private.invalid_why('lines', 'QTY', i);
    END IF;
    IF e ? 'unit' AND jsonb_typeof(e -> 'unit') NOT IN ('string', 'null') THEN
      PERFORM app_private.invalid_why('lines', 'LINE_INVALID', i);
    END IF;
    IF jsonb_typeof(coalesce(e -> 'serials', '[]')) <> 'array'
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(e -> 'serials', '[]')) s WHERE jsonb_typeof(s) <> 'string' OR btrim(s #>> '{}') = '' OR char_length(s #>> '{}') > 64) THEN
      PERFORM app_private.invalid_why('lines', 'LINE_INVALID', i);
    END IF;
    res := res || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('variant', lower(e ->> 'variant'), 'unit', nullif(btrim(coalesce(e ->> 'unit', '')), ''), 'qty', q,
      'price', CASE WHEN e ? 'price' AND jsonb_typeof(e -> 'price') <> 'null' THEN app_private.parse_amount(e -> 'price', 'lines') END,
      'discount', CASE WHEN e ? 'discount' AND jsonb_typeof(e -> 'discount') <> 'null' THEN app_private.pos_pct(e -> 'discount', 'lines') END,
      'serials', CASE WHEN jsonb_array_length(coalesce(e -> 'serials', '[]')) > 0 THEN (SELECT jsonb_agg(btrim(s #>> '{}')) FROM jsonb_array_elements(e -> 'serials') s) END)));
  END LOOP;
  RETURN res;
END $$;

-- التسعير على الخادم (P5): لكل سطر السعر الفائز للزبون والفرع والتاريخ، أو السعر اليدوي (مصدره manual إلا إن ساوى الفائز).
CREATE FUNCTION app_private.sales_price_lines(p_lines jsonb, p_customer uuid, p_branch uuid, p_date date) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  e jsonb;
  i integer := 0;
  pz record;
  v_price numeric(18,3);
  v_src text;
  v_d numeric;
  res jsonb := '[]';
BEGIN
  FOR e IN SELECT x FROM jsonb_array_elements(p_lines) x LOOP
    i := i + 1;
    SELECT * INTO pz FROM app_private.resolve_price_core((e ->> 'variant')::uuid, e ->> 'unit', p_customer, p_branch, p_date);
    IF e ? 'price' THEN
      v_price := (e ->> 'price')::numeric;
      v_src := CASE WHEN v_price = pz.price THEN pz.source ELSE 'manual' END;
    ELSIF pz.price IS NULL THEN
      PERFORM app_private.invalid_why('lines', 'NO_PRICE', i);
    ELSE
      v_price := pz.price;
      v_src := pz.source;
    END IF;
    v_d := coalesce((e ->> 'discount')::numeric, 0);
    res := res || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('line', i, 'variant', e ->> 'variant', 'unit', pz.unit, 'factor', pz.factor,
      'qty', (e ->> 'qty')::numeric, 'price', v_price, 'source', v_src, 'list', CASE WHEN v_src = 'list' THEN pz.list_id END, 'discount', v_d,
      'net', round((e ->> 'qty')::numeric * v_price * (1 - v_d / 100), 3), 'serials', e -> 'serials')));
  END LOOP;
  RETURN res;
END $$;

-- أرجل دفع المكتب والتسليم: نقد بخزينة نقدية في الفرع، وبطاقة بخزينة جهاز أو مصرف في الفرع، والباقي آجل.
CREATE FUNCTION app_private.sales_office_pay(p jsonb, p_total numeric, p_branch uuid,
  OUT cash numeric, OUT card numeric, OUT credit numeric, OUT cash_treasury uuid, OUT card_treasury uuid)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  IF jsonb_typeof(coalesce(p, '{}')) <> 'object' OR (coalesce(p, '{}') - '{cash,card,cash_treasury,card_treasury}'::text[]) <> '{}'::jsonb THEN
    PERFORM app_private.invalid('pay');
  END IF;
  cash := coalesce(app_private.money_arg(p -> 'cash', 'pay'), 0);
  card := coalesce(app_private.money_arg(p -> 'card', 'pay'), 0);
  IF cash + card > p_total THEN
    PERFORM app_private.invalid_why('pay', 'PAYMENT_EXCEEDS', NULL);
  END IF;
  credit := p_total - cash - card;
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

-- الترحيل المشترك: الرقم، ثم المخزون والقيد الواحد (sales_book)، ثم الرأس والسطور والأرجل، والإيصال في outbox بمرجع الفاتورة فقط.
-- h: id, channel, branch, warehouse, register, shift, customer, rep, marketer, reservation, date, due_date, discount_pct, subtotal, discount,
--    total, cash, card, credit, rounding, tendered, change, cash_treasury, card_treasury, credit_override, note. p_lines من sales_price_lines.
CREATE FUNCTION app_private.sales_commit(p_op uuid, h jsonb, p_lines jsonb) RETURNS jsonb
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

  v_no := app_private.next_document_no(v_branch, 'invoice', v_year);
  v_desc := 'فاتورة مبيعات ' || app_private.document_number(v_branch, 'invoice', v_year, v_no);
  v_book := app_private.sales_book(p_op, v_id, v_branch, (h ->> 'warehouse')::uuid, v_date, v_lines, jsonb_build_object(
    'revenue', v_gross, 'discount', v_gross - v_net + (h ->> 'discount')::numeric, 'tax', 0,
    'cash', (h ->> 'cash')::numeric, 'card', (h ->> 'card')::numeric, 'credit', (h ->> 'credit')::numeric, 'rounding', (h ->> 'rounding')::numeric,
    'cash_treasury', h -> 'cash_treasury', 'card_treasury', h -> 'card_treasury', 'customer', h -> 'customer', 'due_date', h -> 'due_date',
    'credit_override', coalesce((h ->> 'credit_override')::boolean, false), 'description', v_desc));

  IF EXISTS (SELECT 1 FROM app.sales_invoices s WHERE s.company_id = c AND s.id = v_id) THEN
    UPDATE app.sales_invoices s SET status = 'posted', body = NULL, customer_id = (h ->> 'customer')::uuid, sales_rep_id = (h ->> 'rep')::uuid,
      marketer_id = (h ->> 'marketer')::uuid, due_date = (h ->> 'due_date')::date, year = v_year, no = v_no, discount_pct = (h ->> 'discount_pct')::numeric,
      subtotal = (h ->> 'subtotal')::numeric, discount = (h ->> 'discount')::numeric, tax = 0, total = (h ->> 'total')::numeric,
      cash = (h ->> 'cash')::numeric, card = (h ->> 'card')::numeric, credit = (h ->> 'credit')::numeric, rounding = (h ->> 'rounding')::numeric,
      tendered = (h ->> 'tendered')::numeric, change_due = (h ->> 'change')::numeric, cost = (v_book ->> 'cost')::numeric,
      writedown_release = (v_book ->> 'release')::numeric, stock_document_id = (v_book ->> 'stock_document')::uuid, entry_id = (v_book ->> 'entry')::uuid,
      posted_by = u, posted_at = now(), updated_by = u
    WHERE s.company_id = c AND s.id = v_id RETURNING s.version INTO v_ver;
  ELSE
    INSERT INTO app.sales_invoices (company_id, id, channel, status, branch_id, warehouse_id, register_id, shift_id, customer_id, sales_rep_id, marketer_id,
      reservation_id, doc_date, due_date, year, no, note, discount_pct, subtotal, discount, tax, total, cash, card, credit, rounding, tendered, change_due,
      cost, writedown_release, stock_document_id, entry_id, posted_by, posted_at, created_by, updated_by)
    VALUES (c, v_id, h ->> 'channel', 'posted', v_branch, (h ->> 'warehouse')::uuid, (h ->> 'register')::uuid, (h ->> 'shift')::uuid,
      (h ->> 'customer')::uuid, (h ->> 'rep')::uuid, (h ->> 'marketer')::uuid, (h ->> 'reservation')::uuid, v_date, (h ->> 'due_date')::date, v_year, v_no,
      h ->> 'note', (h ->> 'discount_pct')::numeric, (h ->> 'subtotal')::numeric, (h ->> 'discount')::numeric, 0, (h ->> 'total')::numeric,
      (h ->> 'cash')::numeric, (h ->> 'card')::numeric, (h ->> 'credit')::numeric, (h ->> 'rounding')::numeric, (h ->> 'tendered')::numeric,
      (h ->> 'change')::numeric, (v_book ->> 'cost')::numeric, (v_book ->> 'release')::numeric, (v_book ->> 'stock_document')::uuid,
      (v_book ->> 'entry')::uuid, u, now(), u, u)
    RETURNING version INTO v_ver;
  END IF;

  INSERT INTO app.sales_invoice_lines (company_id, invoice_id, line_no, variant_id, unit, factor, qty, base_qty, price, source, list_id, discount_pct, gross, net, cost, stock)
  SELECT c, v_id, (e ->> 'line')::smallint, (e ->> 'variant')::uuid, e ->> 'unit', (e ->> 'factor')::numeric, (e ->> 'qty')::numeric,
    (e ->> 'qty')::numeric * (e ->> 'factor')::numeric, (e ->> 'price')::numeric, e ->> 'source', (e ->> 'list')::uuid, (e ->> 'discount')::numeric,
    round((e ->> 'qty')::numeric * (e ->> 'price')::numeric, 3), (e ->> 'net')::numeric, coalesce((b ->> 'cost')::numeric, 0),
    CASE WHEN b -> 'stock' IS NOT NULL AND b -> 'stock' <> '{}'::jsonb THEN b -> 'stock' END
  FROM jsonb_array_elements(p_lines) e
  LEFT JOIN LATERAL (SELECT y FROM jsonb_array_elements(v_book -> 'lines') y WHERE (y ->> 'line')::integer = (e ->> 'line')::integer) z (b) ON true;

  INSERT INTO app.sales_invoice_payments (company_id, invoice_id, method, amount, treasury_id)
  SELECT c, v_id, m.method, m.amount, m.treasury FROM (VALUES
    ('cash', (h ->> 'cash')::numeric, (h ->> 'cash_treasury')::uuid),
    ('card', (h ->> 'card')::numeric, (h ->> 'card_treasury')::uuid),
    ('credit', (h ->> 'credit')::numeric, NULL::uuid)) m (method, amount, treasury)
  WHERE m.amount > 0;

  PERFORM app_private.enqueue(c, 'sales.receipt', v_id::text, v_id, p_op);
  PERFORM app_private.record_company_event(c, u, 'sales_invoice_posted', v_id);
  RETURN app_private.res('sales_invoice', v_id, v_ver);
END $$;

-- 3. البيع من الكاشير (P2، P6–P10): سلة مسعّرة على الخادم ببصمتها، والسياسات والموافقات، والأرجل والتقريب، مرحّلة في عملية واحدة.
CREATE FUNCTION app_private.do_pos_checkout(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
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
  IF jsonb_typeof(v_pay) <> 'object' OR (v_pay - '{cash,card,credit}'::text[]) <> '{}'::jsonb OR jsonb_typeof(v_appr) <> 'array' THEN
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
  v_tendered := coalesce(app_private.money_arg(v_pay -> 'cash', 'pay'), 0);
  IF v_card + v_credit > q.total THEN
    PERFORM app_private.invalid_why('pay', 'PAYMENT_EXCEEDS', NULL);
  END IF;
  IF v_card > 0 AND r.terminal_treasury_id IS NULL THEN
    RAISE EXCEPTION 'no terminal' USING ERRCODE = 'QDSTA', DETAIL = 'NO_TERMINAL';
  END IF;
  IF v_credit > 0 AND v_customer IS NULL THEN
    RAISE EXCEPTION 'customer required' USING ERRCODE = 'QDSTA', DETAIL = 'CUSTOMER_REQUIRED';
  END IF;
  v_due_cash := q.total - v_card - v_credit;
  v_cash := CASE WHEN st.rounding_step IS NULL OR v_due_cash = 0 THEN v_due_cash ELSE app.cash_round(v_due_cash, st.rounding_step, st.rounding_mode) END;
  IF v_tendered < v_cash THEN
    PERFORM app_private.invalid_why('pay', 'PAYMENT_SHORT', NULL);
  ELSIF v_cash = 0 AND v_tendered > 0 THEN
    PERFORM app_private.invalid_why('pay', 'PAYMENT_EXCEEDS', NULL);
  END IF;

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
    'rounding', v_cash - v_due_cash, 'tendered', v_tendered, 'change', v_tendered - v_cash,
    'cash_treasury', CASE WHEN v_cash > 0 THEN s.treasury_id END, 'card_treasury', CASE WHEN v_card > 0 THEN r.terminal_treasury_id END,
    'credit_override', v_override)), v_lines);
END $$;

-- 4. فاتورة المكتب (P3): مسودة بجسم jsonb، ثم ترحيل بالتسعير من الخادم في تاريخها. المرحّلة مختومة (O4).
CREATE FUNCTION app_private.sales_guard(p_id text, p_version jsonb, p_permission text) RETURNS app.sales_invoices
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE d app.sales_invoices;
BEGIN
  BEGIN
    SELECT * INTO d FROM app.sales_invoices x WHERE x.company_id = app.company_id() AND x.id = p_id::uuid FOR UPDATE;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('invoice');
  END;
  IF d.id IS NULL OR NOT app_private.can(p_permission, d.branch_id) THEN
    PERFORM app_private.require_any(p_permission);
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

CREATE FUNCTION app_private.do_sales_save(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  u uuid := app.user_id();
  d app.sales_invoices;
  v_id uuid;
  v_branch uuid;
  v_wh uuid;
  v_cu uuid;
  v_rep uuid;
  v_mk uuid;
  v_date date := app_private.date_arg(p ->> 'date', 'date');
  v_due date := CASE WHEN p ->> 'due_date' IS NULL THEN NULL ELSE app_private.date_arg(p ->> 'due_date', 'due_date') END;
  v_disc numeric := CASE WHEN p ? 'discount' AND jsonb_typeof(p -> 'discount') <> 'null' THEN app_private.pos_pct(p -> 'discount', 'discount') ELSE 0 END;
  v_lines jsonb := app_private.sales_lines_arg(p -> 'lines');
  v_pay jsonb := coalesce(p -> 'pay', '{}');
  v_body jsonb;
  v_ver integer;
BEGIN
  BEGIN
    v_branch := (p ->> 'branch')::uuid;
    v_wh := (p ->> 'warehouse')::uuid;
    v_cu := (p ->> 'customer')::uuid;
    v_rep := (p ->> 'rep')::uuid;
    v_mk := (p ->> 'marketer')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('invoice');
  END;
  PERFORM app_private.require('sales.create', v_branch);
  IF NOT EXISTS (SELECT 1 FROM app.branch_warehouses x WHERE x.company_id = c AND x.branch_id = v_branch AND x.warehouse_id = v_wh) THEN
    PERFORM app_private.invalid('warehouse');
  END IF;
  IF v_cu IS NOT NULL THEN
    PERFORM app_private.sales_customer(v_cu, 0);
  END IF;
  IF v_due IS NOT NULL AND v_due < v_date THEN
    PERFORM app_private.invalid('due_date');
  END IF;
  IF v_rep IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM app.party_roles x WHERE x.company_id = c AND x.party_id = v_rep AND x.role = 'employee' AND x.status = 'active') THEN
      PERFORM app_private.invalid('rep');
    END IF;
    IF v_rep IS DISTINCT FROM app_private.rep_on(v_cu, v_date) THEN
      PERFORM app_private.require('sales.set_rep', v_branch);
    END IF;
  END IF;
  IF v_mk IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.parties x WHERE x.company_id = c AND x.id = v_mk) THEN
    PERFORM app_private.invalid('marketer');
  END IF;
  PERFORM app_private.sales_office_pay(v_pay, 99999999999.999, v_branch);
  v_body := jsonb_build_object('lines', v_lines, 'pay', v_pay, 'rep_manual', v_rep IS NOT NULL);
  IF p ->> 'invoice' IS NULL THEN
    v_id := app_private.new_id();
    INSERT INTO app.sales_invoices (company_id, id, channel, status, branch_id, warehouse_id, customer_id, sales_rep_id, marketer_id, doc_date, due_date,
      discount_pct, note, body, created_by, updated_by)
    VALUES (c, v_id, 'office', 'draft', v_branch, v_wh, v_cu, coalesce(v_rep, CASE WHEN v_cu IS NOT NULL THEN app_private.rep_on(v_cu, v_date) END), v_mk,
      v_date, v_due, v_disc, nullif(btrim(coalesce(p ->> 'note', '')), ''), v_body, u, u)
    RETURNING version INTO v_ver;
  ELSE
    d := app_private.sales_guard(p ->> 'invoice', coalesce(p -> 'version', 'null'::jsonb), 'sales.create');
    v_id := d.id;
    UPDATE app.sales_invoices x SET branch_id = v_branch, warehouse_id = v_wh, customer_id = v_cu,
      sales_rep_id = coalesce(v_rep, CASE WHEN v_cu IS NOT NULL THEN app_private.rep_on(v_cu, v_date) END), marketer_id = v_mk, doc_date = v_date,
      due_date = v_due, discount_pct = v_disc, note = nullif(btrim(coalesce(p ->> 'note', '')), ''), body = v_body, updated_by = u
    WHERE x.company_id = c AND x.id = d.id RETURNING x.version INTO v_ver;
  END IF;
  PERFORM app_private.record_company_event(c, u, 'sales_invoice_saved', v_id);
  RETURN app_private.res('sales_invoice', v_id, v_ver);
END $$;

CREATE FUNCTION app_private.do_sales_delete(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE d app.sales_invoices := app_private.sales_guard(p ->> 'invoice', coalesce(p -> 'version', 'null'::jsonb), 'sales.create');
BEGIN
  DELETE FROM app.sales_invoices x WHERE x.company_id = d.company_id AND x.id = d.id;
  PERFORM app_private.record_company_event(d.company_id, app.user_id(), 'sales_invoice_deleted', d.id);
  RETURN app_private.res('sales_invoice', d.id);
END $$;

-- الآجل في المكتب: الزبون لازم، وتجاوز الحد بصلاحية sales.credit_override وسبب (P9).
CREATE FUNCTION app_private.sales_office_credit(p_customer uuid, p_credit numeric, p_branch uuid, p_override boolean, p_date date, OUT due date, OUT override boolean)
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE cu record;
BEGIN
  override := false;
  IF p_credit <= 0 THEN
    RETURN;
  END IF;
  IF p_customer IS NULL THEN
    RAISE EXCEPTION 'customer required' USING ERRCODE = 'QDSTA', DETAIL = 'CUSTOMER_REQUIRED';
  END IF;
  SELECT * INTO cu FROM app_private.sales_customer(p_customer, p_credit);
  IF cu.excess > 0 THEN
    IF NOT coalesce(p_override, false) THEN
      RAISE EXCEPTION 'credit limit exceeded' USING ERRCODE = 'QDSTA', DETAIL = 'CREDIT_LIMIT';
    END IF;
    PERFORM app_private.require('sales.credit_override', p_branch);
    IF char_length(btrim(coalesce(current_setting('app.op_reason', true), ''))) < 3 THEN
      PERFORM app_private.invalid('reason');
    END IF;
    override := true;
  END IF;
  due := p_date + coalesce(cu.terms, (app_private.pos_settings_of(app.company_id())).default_payment_terms_days);
END $$;

CREATE FUNCTION app_private.do_sales_post(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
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
    'total', v_total, 'cash', pay.cash, 'card', pay.card, 'credit', pay.credit, 'rounding', 0, 'tendered', pay.cash, 'change', 0,
    'cash_treasury', pay.cash_treasury, 'card_treasury', pay.card_treasury, 'credit_override', cr.override, 'note', d.note)), v_lines);
END $$;

-- 5. تسليم الحجز (P4): فاتورة تستهلك الكمية المحجوزة نفسها وتغلق الحجز (fulfilled)؛ الحجز الواحد فاتورة واحدة.
CREATE FUNCTION app_private.do_sales_pickup(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  u uuid := app.user_id();
  rs app.reservations;
  cl record;
  v_date date := app_private.op_date(p_op);
  v_in jsonb := '[]';
  v_lines jsonb;
  v_sub numeric(18,3);
  pay record;
  cr record;
  e jsonb;
  v_ser jsonb := coalesce(p -> 'serials', '[]');
BEGIN
  IF coalesce(p ->> 'reservation', '') !~ '^[0-9a-f-]{36}$' THEN
    PERFORM app_private.invalid('reservation');
  END IF;
  SELECT * INTO rs FROM app.reservations x WHERE x.company_id = c AND x.id = (p ->> 'reservation')::uuid FOR UPDATE;
  IF rs.id IS NULL OR NOT app_private.can('sales.post', rs.branch_id) THEN
    PERFORM app_private.require_any('sales.post');
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.require('sales.post', rs.branch_id);
  IF rs.hold_status NOT IN ('held', 'confirmed') THEN
    RAISE EXCEPTION 'reservation closed' USING ERRCODE = 'QDSTA', DETAIL = 'RESERVATION_CLOSED';
  END IF;
  IF jsonb_typeof(v_ser) <> 'array' THEN
    PERFORM app_private.invalid('serials');
  END IF;
  SELECT * INTO cl FROM app_private.reservation_claims(c, rs.id);
  -- كل سطر محجوز بكامل كميته، وإلا فليس جاهزاً للتسليم
  IF EXISTS (SELECT 1 FROM app.reservation_lines l WHERE l.company_id = c AND l.reservation_id = rs.id
       AND l.qty <> coalesce((SELECT sum((x ->> 'qty')::numeric) FROM jsonb_array_elements(cl.lines) x WHERE (x ->> 'line')::integer = l.line_no), 0)) THEN
    RAISE EXCEPTION 'not available' USING ERRCODE = 'QDSTA', DETAIL = 'NOT_AVAILABLE';
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('variant', l.variant_id, 'qty', l.qty, 'price', l.unit_price,
      'serials', (SELECT y -> 'serials' FROM jsonb_array_elements(v_ser) y WHERE (y ->> 'line')::integer = l.line_no LIMIT 1))) ORDER BY l.line_no), '[]')
  INTO v_in FROM app.reservation_lines l WHERE l.company_id = c AND l.reservation_id = rs.id;
  v_in := app_private.sales_lines_arg(v_in);
  v_lines := app_private.sales_price_lines(v_in, rs.customer_id, rs.branch_id, v_date);
  FOR e IN SELECT jsonb_array_elements(v_lines) LOOP
    IF e ->> 'source' = 'manual' THEN
      v_lines := jsonb_set(v_lines, ARRAY[((e ->> 'line')::integer - 1)::text, 'source'], '"reservation"');
    END IF;
  END LOOP;
  SELECT coalesce(sum((x ->> 'net')::numeric), 0) INTO v_sub FROM jsonb_array_elements(v_lines) x;
  SELECT * INTO pay FROM app_private.sales_office_pay(p -> 'pay', v_sub, rs.branch_id);
  SELECT * INTO cr FROM app_private.sales_office_credit(rs.customer_id, pay.credit, rs.branch_id, (p ->> 'override')::boolean, v_date);

  PERFORM app_private.claims_consume(c, cl.ids);
  UPDATE app.reservations x SET hold_status = 'fulfilled', confirm_by = NULL, closed_at = now() WHERE x.company_id = c AND x.id = rs.id;
  PERFORM app_private.reservation_event(c, rs.id, 'fulfilled', u, NULL);
  RETURN app_private.sales_commit(p_op, jsonb_strip_nulls(jsonb_build_object('id', app_private.new_id(), 'channel', 'office', 'branch', rs.branch_id,
    'warehouse', rs.warehouse_id, 'customer', rs.customer_id, 'rep', app_private.rep_on(rs.customer_id, v_date), 'reservation', rs.id, 'date', v_date,
    'due_date', CASE WHEN pay.credit > 0 THEN cr.due END, 'discount_pct', 0, 'subtotal', v_sub, 'discount', 0, 'total', v_sub,
    'cash', pay.cash, 'card', pay.card, 'credit', pay.credit, 'rounding', 0, 'tendered', pay.cash, 'change', 0,
    'cash_treasury', pay.cash_treasury, 'card_treasury', pay.card_treasury, 'credit_override', cr.override)), v_lines);
END $$;

-- 6. مندوب الزبون (P16): ينهي الفترة المفتوحة السابقة ويبدأ الجديدة؛ التداخل ⇒ REP_OVERLAP.
CREATE FUNCTION app_private.do_parties_assign_rep(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_cu uuid;
  v_rep uuid;
  v_from date := app_private.date_arg(p ->> 'from', 'from');
  v_id uuid := app_private.new_id();
BEGIN
  PERFORM app_private.require_any('parties.assign_rep');
  BEGIN
    v_cu := (p ->> 'customer')::uuid;
    v_rep := (p ->> 'rep')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('customer');
  END;
  IF NOT EXISTS (SELECT 1 FROM app.party_roles x WHERE x.company_id = c AND x.party_id = v_cu AND x.role = 'customer') THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.party_roles x WHERE x.company_id = c AND x.party_id = v_rep AND x.role = 'employee' AND x.status = 'active') THEN
    PERFORM app_private.invalid('rep');
  END IF;
  PERFORM 1 FROM app.parties x WHERE x.company_id = c AND x.id = v_cu FOR UPDATE;
  UPDATE app.party_rep_assignments a SET valid_to = v_from
  WHERE a.company_id = c AND a.customer_id = v_cu AND a.valid_to IS NULL AND a.valid_from < v_from;
  INSERT INTO app.party_rep_assignments (company_id, id, customer_id, rep_id, valid_from, created_by) VALUES (c, v_id, v_cu, v_rep, v_from, app.user_id());
  PERFORM app_private.record_company_event(c, app.user_id(), 'rep_assigned', v_id);
  RETURN app_private.res('party_rep_assignment', v_id, 1);
END $$;

-- مدة سداد الزبون (O3): فارغة = افتراض الإعدادات. بصلاحية حد الائتمان نفسها.
CREATE FUNCTION app_private.do_credit_set_terms(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v uuid;
  v_days smallint;
  v_ver integer;
BEGIN
  PERFORM app_private.require_any('credit.override');
  BEGIN
    v := (p ->> 'party')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('party');
  END;
  IF p ? 'days' AND jsonb_typeof(p -> 'days') <> 'null' THEN
    IF jsonb_typeof(p -> 'days') <> 'number' OR (p ->> 'days')::numeric NOT BETWEEN 0 AND 365 OR (p ->> 'days')::numeric <> trunc((p ->> 'days')::numeric) THEN
      PERFORM app_private.invalid('days');
    END IF;
    v_days := (p ->> 'days')::smallint;
  END IF;
  UPDATE app.party_roles x SET payment_terms_days = v_days
  WHERE x.company_id = c AND x.party_id = v AND x.role = 'customer' RETURNING x.version INTO v_ver;
  IF v_ver IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.record_company_event(c, app.user_id(), 'customer_terms_set', v);
  RETURN app_private.res('party', v, v_ver);
END $$;

-- خزينة البطاقة لنقطة البيع (P7).
CREATE FUNCTION app_private.do_org_set_register_terminal(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  r app.pos_registers;
  v_t uuid;
BEGIN
  IF coalesce(p ->> 'register', '') !~ '^[0-9a-f-]{36}$' OR coalesce(p ->> 'treasury', '') !~ '^([0-9a-f-]{36})?$' THEN
    PERFORM app_private.invalid('register');
  END IF;
  SELECT * INTO r FROM app.pos_registers x WHERE x.company_id = c AND x.id = (p ->> 'register')::uuid FOR UPDATE;
  IF r.id IS NULL THEN
    PERFORM app_private.require_any('registers.manage');
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.require('registers.manage', r.branch_id);
  v_t := nullif(p ->> 'treasury', '')::uuid;
  UPDATE app.pos_registers x SET terminal_treasury_id = v_t WHERE x.company_id = c AND x.id = r.id RETURNING x.version INTO r.version;
  PERFORM app_private.record_company_event(c, app.user_id(), 'register_terminal_set', r.id);
  RETURN app_private.res('pos_register', r.id, r.version);
END $$;

-- 7. أحداث الدرج بلا مال (P18، P19، O5) والزبون السريع (P24، O8) ----------------------------------------------------
CREATE FUNCTION app_private.pos_my_open_shift(p jsonb) RETURNS app.pos_shifts
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE s app.pos_shifts := app_private.pos_shift_for_update(p);
BEGIN
  IF s.opened_by <> app.user_id() THEN
    RAISE EXCEPTION 'not your shift' USING ERRCODE = 'QDSTA', DETAIL = 'SHIFT_NOT_YOURS';
  END IF;
  PERFORM app_private.require('pos.sell', s.branch_id, NULL, s.register_id);
  IF s.status = 'pending' THEN
    RAISE EXCEPTION 'shift pending' USING ERRCODE = 'QDSTA', DETAIL = 'SHIFT_PENDING';
  ELSIF s.status = 'closed' THEN
    RAISE EXCEPTION 'shift closed' USING ERRCODE = 'QDSTA', DETAIL = 'SHIFT_CLOSED';
  END IF;
  RETURN s;
END $$;

CREATE FUNCTION app_private.do_pos_open_drawer(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s app.pos_shifts := app_private.pos_my_open_shift(p);
  v_reason text := nullif(btrim(coalesce(p ->> 'reason', '')), '');
  v_tok uuid;
  v_id uuid := app_private.new_id();
BEGIN
  IF v_reason IS NULL OR char_length(v_reason) NOT BETWEEN 3 AND 300 THEN
    PERFORM app_private.invalid('reason');
  END IF;
  v_tok := app_private.pos_gate('open_drawer', 0, app_private.pos_fp('drawer', s.id::text), p -> 'approval', s.register_id);
  INSERT INTO app.pos_events (company_id, id, shift_id, kind, reason, approval_id, created_by) VALUES (c, v_id, s.id, 'drawer_open', v_reason, v_tok, app.user_id());
  PERFORM app_private.record_company_event(c, app.user_id(), 'pos_drawer_opened', v_id);
  RETURN app_private.res('pos_event', v_id, 1);
END $$;

-- إعادة طباعة إيصال من نقطة البيع نفسها: «نسخة رقم n» (الطباعة الأولى ليست إعادة).
CREATE FUNCTION app_private.do_pos_reprint(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s app.pos_shifts := app_private.pos_my_open_shift(p);
  v_inv uuid;
  v_n integer;
  v_tok uuid;
  v_id uuid := app_private.new_id();
BEGIN
  IF coalesce(p ->> 'invoice', '') !~ '^[0-9a-f-]{36}$' THEN
    PERFORM app_private.invalid('invoice');
  END IF;
  SELECT x.id INTO v_inv FROM app.sales_invoices x WHERE x.company_id = c AND x.id = (p ->> 'invoice')::uuid AND x.register_id = s.register_id AND x.status = 'posted' FOR UPDATE;
  IF v_inv IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  v_tok := app_private.pos_gate('reprint', 1, app_private.pos_fp('reprint', v_inv::text), p -> 'approval', s.register_id);
  UPDATE app.sales_invoices x SET reprints = x.reprints + 1, updated_by = app.user_id() WHERE x.company_id = c AND x.id = v_inv RETURNING x.reprints INTO v_n;
  INSERT INTO app.pos_events (company_id, id, shift_id, kind, invoice_id, copy_no, approval_id, created_by)
  VALUES (c, v_id, s.id, 'reprint', v_inv, v_n + 1, v_tok, app.user_id());
  PERFORM app_private.record_company_event(c, app.user_id(), 'pos_receipt_reprinted', v_id);
  RETURN app_private.res('pos_event', v_id, 1);
END $$;

-- زبون سريع: طرف بدور الزبون وحد ائتمان صفر (لا آجل حتى يحدد المدير حداً). الهاتف المكرر تنبيه.
CREATE FUNCTION app_private.do_pos_quick_customer(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  r app.pos_registers := app_private.pos_register_row(app_private.pos_register_arg(p));
  v uuid := app_private.new_id();
  ph text := app_private.norm_phone(p ->> 'phone');
BEGIN
  PERFORM app_private.require('pos.sell', r.branch_id, NULL, r.id);
  PERFORM app_private.require_any('customers.manage');
  IF char_length(btrim(coalesce(p ->> 'name', ''))) NOT BETWEEN 1 AND 120 THEN
    PERFORM app_private.invalid('name');
  END IF;
  IF p ? 'phone' AND jsonb_typeof(p -> 'phone') <> 'null' AND ph IS NULL THEN
    PERFORM app_private.invalid('phone');
  END IF;
  INSERT INTO app.parties (company_id, id, kind, name, phone) VALUES (c, v, 'person', btrim(p ->> 'name'), ph);
  INSERT INTO app.party_roles (company_id, party_id, role, credit_limit, created_by) VALUES (c, v, 'customer', 0, app.user_id());
  PERFORM app_private.record_company_event(c, app.user_id(), 'party_created', v);
  RETURN app_private.res('party', v, 1) || app_private.phone_warnings(ph, v);
END $$;

-- 8. طلب الموافقة: أفعال السلة تُبصم ببصمة التسعير نفسها التي يتحقق منها البيع (R6-5 كان يبصم السطور الخام)،
-- والآجل فوق الحد بقيمة التجاوز المحسوبة وبصمة تضيف مبلغ الآجل، وفتح الدرج بالوردية، وإعادة الطباعة بالفاتورة.
CREATE OR REPLACE FUNCTION app_private.do_pos_request_approval(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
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
  q record;
  cu record;
  v_reg uuid;
  v_value numeric(18,3);
  v_fp bytea;
  v_count numeric(18,3);
  v_amount numeric(18,3);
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
  ELSIF v_action IN ('cash_move', 'open_drawer', 'reprint') THEN
    IF s.id IS NULL THEN
      PERFORM app_private.invalid('shift');
    ELSIF s.status <> 'open' THEN
      RAISE EXCEPTION 'shift %', s.status USING ERRCODE = 'QDSTA', DETAIL = CASE s.status WHEN 'pending' THEN 'SHIFT_PENDING' ELSE 'SHIFT_CLOSED' END;
    END IF;
    IF v_action = 'open_drawer' THEN
      v_value := 0;
      v_fp := app_private.pos_fp('drawer', s.id::text);
    ELSIF v_action = 'reprint' THEN
      IF coalesce(p ->> 'invoice', '') !~ '^[0-9a-f-]{36}$'
         OR NOT EXISTS (SELECT 1 FROM app.sales_invoices x WHERE x.company_id = c AND x.id = (p ->> 'invoice')::uuid AND x.register_id = s.register_id AND x.status = 'posted') THEN
        PERFORM app_private.invalid('invoice');
      END IF;
      v_value := 1;
      v_fp := app_private.pos_fp('reprint', lower(p ->> 'invoice'));
    ELSIF p ->> 'kind' = 'drop' THEN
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
    -- أفعال السلة: البصمة بصمة التسعير على الخادم؛ والآجل فوق الحد: القيمة التجاوز والبصمة تضيف المبلغ.
    IF jsonb_typeof(v_cart) IS DISTINCT FROM 'object' OR jsonb_typeof(v_cart -> 'lines') IS DISTINCT FROM 'array'
       OR coalesce(v_cart ->> 'customer', '') !~ '^([0-9a-f-]{36})?$' THEN
      PERFORM app_private.invalid('cart');
    END IF;
    IF s.id IS NULL THEN
      SELECT * INTO s FROM app.pos_shifts x WHERE x.company_id = c AND x.register_id = r.id AND x.opened_by = u AND x.status = 'open';
    END IF;
    SELECT * INTO q FROM app.pos_quote_cart(v_cart, r.id);
    IF v_action = 'credit_over_limit' THEN
      v_amount := app_private.parse_amount(p -> 'amount', 'amount');
      IF v_amount <= 0 OR nullif(v_cart ->> 'customer', '') IS NULL THEN
        PERFORM app_private.invalid('amount');
      END IF;
      SELECT * INTO cu FROM app_private.sales_customer((v_cart ->> 'customer')::uuid, v_amount);
      v_value := cu.excess;
      IF v_value <= 0 THEN
        PERFORM app_private.invalid('amount');
      END IF;
      v_fp := app_private.pos_fp('credit', q.fingerprint, trim_scale(v_amount)::text);
    ELSE
      v_value := app_private.parse_amount(p -> 'value', 'value');
      v_fp := decode(q.fingerprint, 'hex');
    END IF;
  END IF;

  INSERT INTO app.pos_approval_tokens (company_id, id, register_id, shift_id, action, value, fingerprint, requested_by)
  VALUES (c, v_id, r.id, s.id, v_action, v_value, v_fp, u);
  PERFORM app_private.record_company_event(c, u, 'pos_approval_requested', v_id);
  RETURN app_private.res('pos_approval_token', v_id, 1);
END $$;

-- 9. الأوامر ---------------------------------------------------------------------------------------------------
ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
UPDATE app.command_types SET payload_keys = '{action,register,shift,value,count,kind,amount,transfer,cart,invoice}' WHERE type = 'pos.request_approval';
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields, operator_ok) VALUES
  ('pos.checkout', 1, 'company', 'do_pos_checkout', 'pos.sell', 'entity', 'normal', false, false, false, 200, '{shift,cart,fingerprint,pay,approvals,marketer}', true, NULL, NULL, '{}', true),
  ('pos.open_drawer', 1, 'company', 'do_pos_open_drawer', 'pos.sell', 'entity', 'normal', false, false, false, 1, '{shift,reason,approval}', true, NULL, NULL, '{}', true),
  ('pos.reprint', 1, 'company', 'do_pos_reprint', 'pos.sell', 'entity', 'normal', false, false, false, 1, '{shift,invoice,approval}', true, NULL, NULL, '{}', true),
  ('pos.quick_customer', 1, 'company', 'do_pos_quick_customer', 'pos.sell', 'payload', 'normal', false, false, false, 1, '{register,name,phone}', true, NULL, NULL, '{}', true),
  ('org.set_register_terminal', 1, 'company', 'do_org_set_register_terminal', 'registers.manage', 'entity', 'normal', false, false, false, 1, '{register,treasury}', true, NULL, NULL, '{}', false),
  ('sales.save', 1, 'company', 'do_sales_save', 'sales.create', 'payload', 'normal', false, false, false, 200,
   '{invoice,version,branch,warehouse,customer,date,due_date,rep,marketer,discount,note,lines,pay}', true, NULL, NULL, '{}', false),
  ('sales.delete', 1, 'company', 'do_sales_delete', 'sales.create', 'entity', 'normal', false, false, false, 1, '{invoice,version}', true, NULL, NULL, '{}', false),
  ('sales.post', 1, 'company', 'do_sales_post', 'sales.post', 'entity', 'high', false, false, false, 1, '{invoice,version,override,reason}', true, NULL, NULL, '{}', false),
  ('sales.pickup', 1, 'company', 'do_sales_pickup', 'sales.post', 'entity', 'high', false, false, false, 200, '{reservation,pay,serials,override,reason}', true, NULL, NULL, '{}', false),
  ('parties.assign_rep', 1, 'company', 'do_parties_assign_rep', 'parties.assign_rep', 'entity', 'normal', false, false, false, 1, '{customer,rep,from}', true, NULL, NULL, '{}', false),
  ('credit.set_terms', 1, 'company', 'do_credit_set_terms', 'credit.override', 'entity', 'normal', false, false, false, 1, '{party,days}', true, NULL, NULL, '{}', false);
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;
