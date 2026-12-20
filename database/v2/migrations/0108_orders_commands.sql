-- R6-8 الطلبات والعربون والتوصيل (3/5): أوامر الطلب والعربون وملف المندوب ودمج الزبون وسياسة الطلبات (D3، D5–D10، D23)،
-- والاستلام من المحل برجل العربون (O10)، والترحيل المشترك لفاتورة البيع بأرجل التسليم.
-- التسمية: orders.* للطلب فوق محرك الحجز (orders.create يستدعي reservations.reserve داخلياً بدل إصدار ثانٍ منه)، courier.set_profile،
-- customers.merge، orders.set_policy.
SET LOCAL ROLE qayd_owner;

-- 1. مساعدات -------------------------------------------------------------------------------------------------------
-- قيم الطلب: إجمالي السطور بسعرها المجمَّد، والصافي بعد خصم الطلب.
CREATE FUNCTION app_private.order_gross(p_order uuid) RETURNS numeric
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT coalesce(sum(round(l.qty * coalesce(l.unit_price, 0), 3)), 0) FROM app.reservation_lines l WHERE l.company_id = app.company_id() AND l.reservation_id = p_order
$$;

-- الحقول القابلة للتعديل للطلب (العنوان والرسم والخصم والمندوب...) من الحمولة، مع التحقق. يعيد صفاً جاهزاً للتحديث.
CREATE FUNCTION app_private.order_fields(p jsonb, p_branch uuid, p_old app.reservations) RETURNS app.reservations
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  r app.reservations := p_old;
  v_gross numeric;
BEGIN
  IF p ? 'fulfillment' THEN
    IF coalesce(p ->> 'fulfillment', '') NOT IN ('pickup', 'courier') THEN
      PERFORM app_private.invalid('fulfillment');
    END IF;
    r.fulfillment := p ->> 'fulfillment';
  END IF;
  IF p ? 'city' THEN
    IF p -> 'city' = 'null'::jsonb THEN
      r.city_id := NULL;
    ELSIF jsonb_typeof(p -> 'city') <> 'number' OR NOT EXISTS (SELECT 1 FROM app.cities x WHERE x.id = (p ->> 'city')::smallint) THEN
      PERFORM app_private.invalid('city');
    ELSE
      r.city_id := (p ->> 'city')::smallint;
    END IF;
  END IF;
  IF p ? 'area' THEN r.area := nullif(btrim(p ->> 'area'), ''); END IF;
  IF p ? 'street' THEN r.street := nullif(btrim(p ->> 'street'), ''); END IF;
  IF p ? 'landmark' THEN r.landmark := nullif(btrim(p ->> 'landmark'), ''); END IF;
  IF p ? 'note' THEN r.note := nullif(btrim(p ->> 'note'), ''); END IF;
  IF p ? 'phone2' THEN
    r.phone2 := CASE WHEN nullif(btrim(coalesce(p ->> 'phone2', '')), '') IS NULL THEN NULL ELSE app_private.norm_phone(p ->> 'phone2') END;
    IF nullif(btrim(coalesce(p ->> 'phone2', '')), '') IS NOT NULL AND r.phone2 IS NULL THEN
      PERFORM app_private.invalid('phone2');
    END IF;
  END IF;
  IF p ? 'discount' THEN r.order_discount := coalesce(app_private.money_arg(p -> 'discount', 'discount'), 0); END IF;
  IF p ? 'fee' THEN r.delivery_fee := coalesce(app_private.money_arg(p -> 'fee', 'fee'), 0); END IF;
  IF p ? 'fee_payer' THEN
    IF coalesce(p ->> 'fee_payer', '') NOT IN ('customer', 'store', 'split') THEN
      PERFORM app_private.invalid('fee_payer');
    END IF;
    r.fee_payer := p ->> 'fee_payer';
  END IF;
  IF p ? 'store_share' THEN r.store_fee_share := coalesce(app_private.money_arg(p -> 'store_share', 'store_share'), 0); END IF;
  IF r.fee_payer <> 'split' THEN r.store_fee_share := 0; END IF;
  IF p ? 'allow_open' THEN
    IF jsonb_typeof(p -> 'allow_open') <> 'boolean' THEN
      PERFORM app_private.invalid('allow_open');
    END IF;
    r.allow_open_package := (p ->> 'allow_open')::boolean;
  END IF;
  IF p ? 'courier' THEN
    r.courier_id := nullif(p ->> 'courier', '')::uuid;
    IF r.courier_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.courier_profiles x WHERE x.company_id = c AND x.party_id = r.courier_id AND x.status = 'active') THEN
      PERFORM app_private.invalid('courier');
    END IF;
  END IF;
  IF p ? 'marketer' THEN
    r.marketer_id := nullif(p ->> 'marketer', '')::uuid;
    IF r.marketer_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.parties x WHERE x.company_id = c AND x.id = r.marketer_id AND x.merged_into IS NULL) THEN
      PERFORM app_private.invalid('marketer');
    END IF;
  END IF;
  IF r.fulfillment = 'pickup' THEN
    r.delivery_fee := 0;
    r.store_fee_share := 0;
    r.courier_id := NULL;
    r.fee_payer := 'customer';
  ELSIF r.city_id IS NULL THEN
    PERFORM app_private.invalid_why('city', 'ADDRESS_REQUIRED', NULL);
  END IF;
  IF r.fee_payer = 'split' AND (r.store_fee_share <= 0 OR r.store_fee_share > r.delivery_fee) THEN
    PERFORM app_private.invalid('store_share');
  END IF;
  IF r.id IS NOT NULL THEN
    v_gross := app_private.order_gross(r.id);
    IF r.order_discount > v_gross THEN
      PERFORM app_private.invalid('discount');
    END IF;
  END IF;
  RETURN r;
END $$;

-- 2. الطلب الجديد (D2، D3، E9): الزبون بالهاتف E.164 من الأطراف (لا زبون مكرر)، ويُنشأ صف customers تلقائياً لطرف بلا واحد،
--    ثم محرك الحجز كما هو، ثم حقول الطلب. waitlist كما في الحجز.
CREATE FUNCTION app_private.do_orders_create(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  u uuid := app.user_id();
  b uuid := (p ->> 'branch')::uuid;
  cu uuid := nullif(p ->> 'customer', '')::uuid;
  ph text := CASE WHEN nullif(btrim(coalesce(p ->> 'phone', '')), '') IS NOT NULL THEN app_private.norm_phone(p ->> 'phone') END;
  v_name text := nullif(btrim(coalesce(p ->> 'name', '')), '');
  v_res jsonb;
  v_id uuid;
  r app.reservations;
  n app.reservations;
  v_new boolean := false;
BEGIN
  PERFORM app_private.require('reservations.create', b);
  IF nullif(btrim(coalesce(p ->> 'phone', '')), '') IS NOT NULL AND ph IS NULL THEN
    PERFORM app_private.invalid('phone');
  END IF;
  IF cu IS NULL THEN
    IF ph IS NULL THEN
      PERFORM app_private.invalid('phone');
    END IF;
    -- طرف بالهاتف نفسه (الأقدم غير المدموج): زبون موجود أو طرف بلا صف زبون
    SELECT pa.id INTO cu FROM app.parties pa
    WHERE pa.company_id = c AND pa.phone = ph AND pa.merged_into IS NULL
    ORDER BY EXISTS (SELECT 1 FROM app.customers x WHERE x.company_id = pa.company_id AND x.party_id = pa.id) DESC, pa.created_at, pa.id LIMIT 1;
    IF cu IS NULL THEN
      SELECT x.party_id INTO cu FROM app.customers x JOIN app.parties pa ON pa.company_id = x.company_id AND pa.id = x.party_id
      WHERE x.company_id = c AND x.phone = ph AND pa.merged_into IS NULL ORDER BY x.created_at, x.party_id LIMIT 1;
    END IF;
    IF cu IS NULL THEN
      IF v_name IS NULL OR char_length(v_name) > 120 THEN
        PERFORM app_private.invalid('name');
      END IF;
      PERFORM app_private.require('customers.manage', b);
      cu := app_private.new_id();
      INSERT INTO app.parties (company_id, id, kind, name, phone) VALUES (c, cu, 'person', v_name, ph);
      v_new := true;
    END IF;
  ELSIF NOT EXISTS (SELECT 1 FROM app.parties pa WHERE pa.company_id = c AND pa.id = cu AND pa.merged_into IS NULL) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.customers x WHERE x.company_id = c AND x.party_id = cu) THEN
    ph := coalesce(ph, (SELECT pa.phone FROM app.parties pa WHERE pa.company_id = c AND pa.id = cu));
    IF ph IS NULL THEN
      PERFORM app_private.invalid('phone');
    END IF;
    INSERT INTO app.customers (company_id, party_id, phone) VALUES (c, cu, ph);
    IF NOT v_new THEN
      PERFORM app_private.record_company_event(c, u, 'customer_created', cu);
    END IF;
  END IF;
  INSERT INTO app.customer_branches (company_id, customer_id, branch_id) VALUES (c, cu, b) ON CONFLICT DO NOTHING;
  IF v_new THEN
    PERFORM app_private.record_company_event(c, u, 'customer_created', cu);
  END IF;

  v_res := app_private.do_reservations_reserve(p_op, jsonb_strip_nulls(jsonb_build_object('branch', b, 'warehouse', p ->> 'warehouse', 'customer', cu,
    'source', coalesce(p ->> 'source', 'whatsapp'), 'lines', p -> 'lines', 'waitlist', p -> 'waitlist')), NULL);
  v_id := (v_res ->> 'id')::uuid;
  SELECT * INTO r FROM app.reservations x WHERE x.company_id = c AND x.id = v_id FOR UPDATE;
  n := app_private.order_fields(p, b, r);
  UPDATE app.reservations x SET fulfillment = n.fulfillment, city_id = n.city_id, area = n.area, street = n.street, landmark = n.landmark,
    phone2 = n.phone2, order_discount = n.order_discount, delivery_fee = n.delivery_fee, fee_payer = n.fee_payer, store_fee_share = n.store_fee_share,
    courier_id = n.courier_id, marketer_id = n.marketer_id, allow_open_package = n.allow_open_package, note = n.note
  WHERE x.company_id = c AND x.id = v_id;
  RETURN v_res || app_private.phone_warnings(ph, cu); -- النتيجة قياسية لتتطابق الإعادة بالمعرّف نفسه
END $$;

-- تعديل الطلب قبل التجهيز (D23: reservations.update_order): الحقول وحدها، لا السطور.
CREATE FUNCTION app_private.do_orders_update(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  r app.reservations := app_private.guard_reservation((p ->> 'reservation')::uuid, 'reservations.create');
  n app.reservations;
BEGIN
  IF r.version <> p_expected THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = r.version::text;
  END IF;
  IF r.stage NOT IN ('pending', 'reserved') THEN
    RAISE EXCEPTION 'order is being delivered' USING ERRCODE = 'QDSTA', DETAIL = 'ORDER_IN_PROGRESS';
  END IF;
  n := app_private.order_fields(p - 'reservation', r.branch_id, r);
  UPDATE app.reservations x SET fulfillment = n.fulfillment, city_id = n.city_id, area = n.area, street = n.street, landmark = n.landmark,
    phone2 = n.phone2, order_discount = n.order_discount, delivery_fee = n.delivery_fee, fee_payer = n.fee_payer, store_fee_share = n.store_fee_share,
    courier_id = n.courier_id, marketer_id = n.marketer_id, allow_open_package = n.allow_open_package, note = n.note, version = x.version + 1
  WHERE x.company_id = c AND x.id = r.id;
  PERFORM app_private.reservation_event(c, r.id, 'order_updated', app.user_id(), NULL);
  PERFORM app_private.record_company_event(c, app.user_id(), 'reservation_order_updated', r.id);
  RETURN app_private.res('reservation', r.id, r.version + 1);
END $$;

-- 3. العربون (D5–D8) -------------------------------------------------------------------------------------------------
-- الخزينة: من الكاشير (درج الوردية أو جهاز البطاقة للمشغّل، O9) أو خزينة الفرع النشطة من المكتب.
CREATE FUNCTION app_private.deposit_treasury(p jsonb, p_branch uuid, p_method text, OUT treasury uuid, OUT shift uuid, OUT register uuid)
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s app.pos_shifts;
  rg app.pos_registers;
BEGIN
  IF p_method NOT IN ('cash', 'card') THEN
    PERFORM app_private.invalid('method');
  END IF;
  IF p ? 'shift' AND p ->> 'shift' IS NOT NULL THEN
    s := app_private.pos_my_open_shift(p);
    IF s.branch_id <> p_branch THEN
      PERFORM app_private.invalid('shift');
    END IF;
    shift := s.id;
    register := s.register_id;
    IF p_method = 'cash' THEN
      treasury := s.treasury_id;
    ELSE
      SELECT x.* INTO rg FROM app.pos_registers x WHERE x.company_id = c AND x.id = s.register_id;
      treasury := rg.terminal_treasury_id;
      IF treasury IS NULL THEN
        PERFORM app_private.invalid('method');
      END IF;
    END IF;
    RETURN;
  END IF;
  IF coalesce(p ->> 'treasury', '') !~ '^[0-9a-f-]{36}$' THEN
    PERFORM app_private.invalid('treasury');
  END IF;
  treasury := (p ->> 'treasury')::uuid;
  IF NOT EXISTS (SELECT 1 FROM app.treasuries t WHERE t.company_id = c AND t.id = treasury AND t.branch_id = p_branch AND t.status = 'active'
       AND CASE p_method WHEN 'cash' THEN t.kind NOT IN ('terminal', 'drawer') ELSE t.kind IN ('terminal', 'bank') END) THEN
    PERFORM app_private.invalid('treasury');
  END IF;
END $$;

-- حركة سند عربون برقمها وقيدها
CREATE FUNCTION app_private.deposit_row(p_op uuid, r app.reservations, p_kind text, p_amount numeric, p_method text, p_treasury uuid, p_shift uuid,
  p_register uuid, p_invoice uuid, p_entry uuid, p_group uuid, p_reason text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v uuid := app_private.new_id();
  y integer := extract(year FROM app_private.op_date(p_op))::integer;
BEGIN
  INSERT INTO app.order_deposits (company_id, id, reservation_id, branch_id, kind, year, no, amount, method, treasury_id, register_id, shift_id, invoice_id,
    entry_id, group_id, reason, created_by, operation_id)
  VALUES (c, v, r.id, r.branch_id, p_kind, CASE WHEN p_kind <> 'applied' THEN y END,
    CASE WHEN p_kind <> 'applied' THEN app_private.next_document_no(r.branch_id, 'order_deposit', y) END,
    p_amount, p_method, p_treasury, p_register, p_shift, p_invoice, p_entry, p_group, p_reason, app.user_id(), p_op);
  RETURN v;
END $$;

CREATE FUNCTION app_private.do_orders_take_deposit(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  r app.reservations := app_private.guard_reservation((p ->> 'reservation')::uuid, 'reservations.take_deposit');
  v_amt numeric := app_private.parse_amount(p -> 'amount', 'amount');
  v_method text := coalesce(p ->> 'method', 'cash');
  t record;
  v_entry uuid;
  v_id uuid;
  v_date date := app_private.op_date(p_op);
BEGIN
  IF r.stage NOT IN ('pending', 'reserved', 'packing', 'out', 'returning') THEN
    RAISE EXCEPTION 'order closed' USING ERRCODE = 'QDSTA', DETAIL = 'ORDER_CLOSED';
  END IF;
  IF v_amt <= 0 THEN
    PERFORM app_private.invalid('amount');
  END IF;
  SELECT * INTO t FROM app_private.deposit_treasury(p, r.branch_id, v_method);
  v_entry := app_private.ledger_post(p_op, 'deposit_received', 'order_deposit', r.id, v_date, r.branch_id, jsonb_build_object('amount', v_amt), '{}',
    jsonb_build_object('treasuries', jsonb_build_object('treasury', t.treasury), 'description',
      'عربون ' || app_private.document_number(r.branch_id, 'reservation', r.year, r.no)));
  v_id := app_private.deposit_row(p_op, r, 'received', v_amt, v_method, t.treasury, t.shift, t.register, NULL, v_entry, app_private.new_id(), NULL);
  -- العربون يؤكد الحجز المؤقت (بانتظار التأكيد ⇒ محجوز، والمهلة تسقط)
  UPDATE app.reservations x SET deposit_balance = x.deposit_balance + v_amt,
    hold_status = CASE WHEN x.hold_status = 'held' THEN 'confirmed' ELSE x.hold_status END,
    confirm_by = CASE WHEN x.hold_status = 'held' THEN NULL ELSE x.confirm_by END, version = x.version + 1
  WHERE x.company_id = c AND x.id = r.id;
  IF r.hold_status = 'held' THEN
    PERFORM app_private.reservation_event(c, r.id, 'confirmed', app.user_id(), NULL);
  END IF;
  PERFORM app_private.reservation_event(c, r.id, 'deposit_received', app.user_id(), NULL);
  PERFORM app_private.record_company_event(c, app.user_id(), 'order_deposit_received', v_id);
  RETURN app_private.res('order_deposit', v_id, 1);
END $$;

-- الرد (D7): orders.refund بسقفه orders.refund_max؛ فوق السقف يرده من سقفه أعلى (رفض REFUND_LIMIT).
CREATE FUNCTION app_private.do_orders_refund_deposit(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  r app.reservations := app_private.guard_reservation((p ->> 'reservation')::uuid, 'reservations.view');
  v_amt numeric := app_private.parse_amount(p -> 'amount', 'amount');
  v_method text := coalesce(p ->> 'method', 'cash');
  v_cap numeric;
  t record;
  v_entry uuid;
  v_id uuid;
BEGIN
  PERFORM app_private.require('orders.refund', r.branch_id);
  IF v_amt <= 0 OR v_amt > r.deposit_balance THEN
    PERFORM app_private.invalid_why('amount', 'DEPOSIT_EXCEEDED', NULL);
  END IF;
  v_cap := app_private.effective_limit('orders.refund_max', r.branch_id);
  IF v_cap IS NOT NULL AND v_amt > v_cap THEN
    RAISE EXCEPTION 'refund above limit' USING ERRCODE = 'QDSTA', DETAIL = 'REFUND_LIMIT';
  END IF;
  SELECT * INTO t FROM app_private.deposit_treasury(p, r.branch_id, v_method);
  v_entry := app_private.ledger_post(p_op, 'deposit_refunded', 'order_deposit', r.id, app_private.op_date(p_op), r.branch_id, jsonb_build_object('amount', v_amt), '{}',
    jsonb_build_object('treasuries', jsonb_build_object('treasury', t.treasury), 'description',
      'رد عربون ' || app_private.document_number(r.branch_id, 'reservation', r.year, r.no)));
  v_id := app_private.deposit_row(p_op, r, 'refunded', v_amt, v_method, t.treasury, t.shift, t.register, NULL, v_entry, app_private.new_id(), nullif(btrim(p ->> 'reason'), ''));
  UPDATE app.reservations x SET deposit_balance = x.deposit_balance - v_amt, version = x.version + 1 WHERE x.company_id = c AND x.id = r.id;
  PERFORM app_private.reservation_event(c, r.id, 'deposit_refunded', app.user_id(), p ->> 'reason');
  PERFORM app_private.record_company_event(c, app.user_id(), 'order_deposit_refunded', v_id);
  RETURN app_private.res('order_deposit', v_id, 1);
END $$;

-- المصادرة (D7): بعد انتهاء مهلة الحجز الأصلية أو رفض مسجَّل من الزبون، بسبب، كاملة أو جزئية مع رد الباقي في قيد واحد.
-- فصل المهام: من قبض العربون لا يصادره (نفس المستند)، إلا بسبب في وضع الاعتماد الذاتي المسجَّل.
CREATE FUNCTION app_private.order_refused(p_order uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM app.delivery_attempts a JOIN app.shipments s ON s.company_id = a.company_id AND s.id = a.shipment_id
    WHERE a.company_id = app.company_id() AND s.reservation_id = p_order AND a.result = 'refused')
$$;

CREATE FUNCTION app_private.do_orders_forfeit_deposit(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  r app.reservations := app_private.guard_reservation((p ->> 'reservation')::uuid, 'reservations.forfeit_deposit');
  v_amt numeric := app_private.parse_amount(p -> 'amount', 'amount');
  v_refund numeric := r.deposit_balance - v_amt;
  v_reason text := nullif(btrim(coalesce(p ->> 'reason', '')), '');
  v_hours integer;
  v_taker uuid;
  t record;
  v_entry uuid;
  v_group uuid := app_private.new_id();
  v_id uuid;
  v_ref uuid;
BEGIN
  PERFORM app_private.require('reservations.forfeit_deposit', r.branch_id);
  IF v_reason IS NULL OR char_length(v_reason) NOT BETWEEN 3 AND 300 THEN
    PERFORM app_private.invalid('reason');
  END IF;
  IF v_amt <= 0 OR v_amt > r.deposit_balance THEN
    PERFORM app_private.invalid_why('amount', 'DEPOSIT_EXCEEDED', NULL);
  END IF;
  SELECT coalesce(pp.hold_hours, 48) INTO v_hours FROM (SELECT 1) z LEFT JOIN app.reservation_policies pp ON pp.company_id = c AND pp.id = r.policy_id;
  IF r.created_at + make_interval(hours => v_hours) > now() AND NOT app_private.order_refused(r.id) THEN
    RAISE EXCEPTION 'deposit cannot be forfeited yet' USING ERRCODE = 'QDSTA', DETAIL = 'FORFEIT_TOO_EARLY';
  END IF;
  SELECT d.created_by INTO v_taker FROM app.order_deposits d WHERE d.company_id = c AND d.reservation_id = r.id AND d.kind = 'received' ORDER BY d.created_at DESC LIMIT 1;
  IF v_taker IS NOT NULL THEN
    PERFORM app_private.sod_check_document('reservations.forfeit_deposit', 'reservations.take_deposit', v_taker, v_reason);
  END IF;
  IF v_refund > 0 THEN
    SELECT * INTO t FROM app_private.deposit_treasury(p, r.branch_id, coalesce(p ->> 'method', 'cash'));
    v_entry := app_private.ledger_post(p_op, 'deposit_settled', 'order_deposit', r.id, app_private.op_date(p_op), r.branch_id,
      jsonb_build_object('deposit', r.deposit_balance, 'forfeit', v_amt, 'refund', v_refund), '{}',
      jsonb_build_object('treasuries', jsonb_build_object('treasury', t.treasury), 'description',
        'مصادرة عربون ' || app_private.document_number(r.branch_id, 'reservation', r.year, r.no)));
  ELSE
    v_entry := app_private.ledger_post(p_op, 'deposit_forfeited', 'order_deposit', r.id, app_private.op_date(p_op), r.branch_id,
      jsonb_build_object('amount', v_amt), '{}', jsonb_build_object('description', 'مصادرة عربون ' || app_private.document_number(r.branch_id, 'reservation', r.year, r.no)));
  END IF;
  v_id := app_private.deposit_row(p_op, r, 'forfeited', v_amt, NULL, NULL, NULL, NULL, NULL, v_entry, v_group, v_reason);
  IF v_refund > 0 THEN
    v_ref := app_private.deposit_row(p_op, r, 'refunded', v_refund, coalesce(p ->> 'method', 'cash'), t.treasury, t.shift, t.register, NULL, v_entry, v_group, v_reason);
  END IF;
  UPDATE app.reservations x SET deposit_balance = 0, version = x.version + 1 WHERE x.company_id = c AND x.id = r.id;
  PERFORM app_private.reservation_event(c, r.id, 'deposit_forfeited', app.user_id(), v_reason);
  PERFORM app_private.record_company_event(c, app.user_id(), 'order_deposit_forfeited', v_id);
  RETURN app_private.res('order_deposit', v_id, 1);
END $$;

-- تحويل العربون إلى رصيد للزبون (D8، C3 1): بند دائن مفتوح على الذمم يُستعمل لاحقاً برجل «رصيد الزبون» (R6-7).
CREATE FUNCTION app_private.deposit_to_credit(p_op uuid, r app.reservations, p_amount numeric) RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_entry uuid;
  v_id uuid;
BEGIN
  v_entry := app_private.ledger_post(p_op, 'deposit_to_credit', 'order_deposit', r.id, app_private.op_date(p_op), r.branch_id,
    jsonb_build_object('amount', p_amount), '{}',
    app_private.subledger_context(NULL, NULL, r.customer_id) || jsonb_build_object('description',
      'تحويل عربون إلى رصيد الزبون ' || app_private.document_number(r.branch_id, 'reservation', r.year, r.no)));
  v_id := app_private.deposit_row(p_op, r, 'to_credit', p_amount, NULL, NULL, NULL, NULL, NULL, v_entry, app_private.new_id(), NULL);
  UPDATE app.reservations x SET deposit_balance = x.deposit_balance - p_amount WHERE x.company_id = c AND x.id = r.id;
  PERFORM app_private.reservation_event(c, r.id, 'deposit_to_credit', app.user_id(), NULL);
  PERFORM app_private.record_company_event(c, app.user_id(), 'order_deposit_credited', v_id);
  RETURN v_id;
END $$;

-- إغلاق الطلب (D8): لا شحنة مفتوحة؛ العربون الباقي يُرد أو يُحوَّل رصيداً بالأمر نفسه، وإلا DEPOSIT_OPEN من قادح المرحلة.
-- طلب لم يُشحن منه شيء يُلغى (تحرير المحجوز)؛ وما سُلِّم ⇒ مغلق «سُلِّم»، وما رجع كله ⇒ مغلق «راجع».
CREATE FUNCTION app_private.order_close(p_op uuid, r app.reservations) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  o record;
  v_deliv numeric;
  v_ship integer;
BEGIN
  SELECT count(*) INTO v_ship FROM app.shipments s WHERE s.company_id = c AND s.reservation_id = r.id AND s.result IS DISTINCT FROM 'cancelled';
  SELECT coalesce(sum(l.delivered), 0) INTO v_deliv FROM app.shipment_lines l JOIN app.shipments s ON s.company_id = l.company_id AND s.id = l.shipment_id
  WHERE l.company_id = c AND l.reservation_id = r.id;
  SELECT * INTO o FROM app_private.reservation_claims(c, r.id);
  IF o.ids <> '{}' THEN
    PERFORM app_private.lock_stock(c, o.lines);
    PERFORM app_private.claims_close(c, o.ids);
  END IF;
  UPDATE app.reservations x SET hold_status = CASE WHEN v_deliv > 0 THEN 'fulfilled' ELSE 'released' END, confirm_by = NULL, closed_at = now(),
    stage = 'closed', close_reason = CASE WHEN v_deliv > 0 THEN 'delivered' WHEN v_ship > 0 THEN 'returned' ELSE 'cancelled' END, stage_at = now(),
    version = x.version + 1
  WHERE x.company_id = c AND x.id = r.id;
  PERFORM app_private.reservation_event(c, r.id, 'closed', app.user_id(), NULL);
  PERFORM app_private.record_company_event(c, app.user_id(), 'reservation_closed', r.id);
END $$;

CREATE FUNCTION app_private.do_orders_close(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  r app.reservations := app_private.guard_reservation((p ->> 'reservation')::uuid, 'reservations.release');
  v_dep text := p ->> 'deposit';
  t record;
  v_entry uuid;
BEGIN
  IF r.stage = 'closed' THEN
    RAISE EXCEPTION 'order closed' USING ERRCODE = 'QDSTA', DETAIL = 'ORDER_CLOSED';
  END IF;
  IF EXISTS (SELECT 1 FROM app.shipments s WHERE s.company_id = c AND s.reservation_id = r.id AND s.status <> 'closed') THEN
    RAISE EXCEPTION 'order is being delivered' USING ERRCODE = 'QDSTA', DETAIL = 'ORDER_IN_PROGRESS';
  END IF;
  IF r.deposit_balance > 0 AND v_dep IS NOT NULL THEN
    IF v_dep = 'credit' THEN
      PERFORM app_private.deposit_to_credit(p_op, r, r.deposit_balance);
    ELSIF v_dep = 'refund' THEN
      PERFORM app_private.do_orders_refund_deposit(p_op, (p - 'deposit') || jsonb_build_object('amount', r.deposit_balance), NULL);
    ELSE
      PERFORM app_private.invalid('deposit');
    END IF;
    SELECT * INTO r FROM app.reservations x WHERE x.company_id = c AND x.id = r.id FOR UPDATE;
  END IF;
  PERFORM app_private.order_close(p_op, r);
  RETURN app_private.res('reservation', r.id, r.version + 1);
END $$;

-- 4. ملف المندوب (D9، D10، D12): الطرف يأخذ دور courier، ومخزن طريقه يُنشأ مع الملف في فرعه ---------------------------------
CREATE FUNCTION app_private.do_courier_set_profile(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  u uuid := app.user_id();
  v_party uuid := nullif(p ->> 'party', '')::uuid;
  v_kind text := coalesce(p ->> 'kind', 'company');
  v_name text := nullif(btrim(coalesce(p ->> 'name', '')), '');
  b uuid := nullif(p ->> 'branch', '')::uuid;
  old app.courier_profiles;
  w uuid;
  v_ver integer;
  ph text;
BEGIN
  PERFORM app_private.require('courier.manage');
  IF p ? 'liable' AND jsonb_typeof(p -> 'liable') <> 'boolean' THEN
    PERFORM app_private.invalid('liable');
  END IF;
  IF v_kind NOT IN ('company', 'private') THEN
    PERFORM app_private.invalid('kind');
  END IF;
  IF coalesce(p ->> 'principal', CASE v_kind WHEN 'company' THEN 'courier' ELSE 'store' END) NOT IN ('courier', 'store') THEN
    PERFORM app_private.invalid('principal');
  END IF;
  IF coalesce(p ->> 'mode', 'self') <> 'self' THEN
    PERFORM app_private.invalid_why('mode', 'NOT_YET', NULL); -- 3PL في R6-8B
  END IF;
  IF v_party IS NULL THEN
    IF v_name IS NULL OR char_length(v_name) > 120 THEN
      PERFORM app_private.invalid('name');
    END IF;
    ph := CASE WHEN nullif(btrim(coalesce(p ->> 'phone', '')), '') IS NOT NULL THEN app_private.norm_phone(p ->> 'phone') END;
    v_party := app_private.new_id();
    INSERT INTO app.parties (company_id, id, kind, name, phone) VALUES (c, v_party, CASE v_kind WHEN 'company' THEN 'organization' ELSE 'person' END, v_name, ph);
    PERFORM app_private.record_company_event(c, u, 'party_created', v_party);
  ELSIF NOT EXISTS (SELECT 1 FROM app.parties x WHERE x.company_id = c AND x.id = v_party AND x.merged_into IS NULL) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  INSERT INTO app.party_roles (company_id, party_id, role, created_by) VALUES (c, v_party, 'courier', u)
  ON CONFLICT (company_id, party_id, role) DO UPDATE SET status = 'active' WHERE app.party_roles.status <> 'active';
  SELECT * INTO old FROM app.courier_profiles x WHERE x.company_id = c AND x.party_id = v_party FOR UPDATE;
  IF old.party_id IS NULL THEN
    IF b IS NULL OR NOT EXISTS (SELECT 1 FROM app.branches x WHERE x.company_id = c AND x.id = b AND x.status = 'active') THEN
      PERFORM app_private.invalid('branch');
    END IF;
    w := app_private.new_id();
    INSERT INTO app.warehouses (id, company_id, home_branch_id, name, kind)
    VALUES (w, c, b, left('في الطريق: ' || (SELECT x.name FROM app.parties x WHERE x.company_id = c AND x.id = v_party), 120), 'transit');
    PERFORM app_private.record_company_event(c, u, 'warehouse_created', w);
    INSERT INTO app.courier_profiles (company_id, party_id, kind, delivery_principal, default_fee, refusal_fee, liable_for_loss, branch_id, transit_warehouse_id, created_by)
    VALUES (c, v_party, v_kind, coalesce(p ->> 'principal', CASE v_kind WHEN 'company' THEN 'courier' ELSE 'store' END),
      coalesce(app_private.money_arg(p -> 'fee', 'fee'), 0), coalesce(app_private.money_arg(p -> 'refusal_fee', 'refusal_fee'), 0),
      coalesce((p ->> 'liable')::boolean, false), b, w, u);
    v_ver := 1;
  ELSE
    IF p_expected IS NOT NULL AND old.version <> p_expected THEN
      RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = old.version::text;
    END IF;
    UPDATE app.courier_profiles x SET kind = v_kind, delivery_principal = coalesce(p ->> 'principal', x.delivery_principal),
      default_fee = CASE WHEN p ? 'fee' THEN coalesce(app_private.money_arg(p -> 'fee', 'fee'), 0) ELSE x.default_fee END,
      refusal_fee = CASE WHEN p ? 'refusal_fee' THEN coalesce(app_private.money_arg(p -> 'refusal_fee', 'refusal_fee'), 0) ELSE x.refusal_fee END,
      liable_for_loss = coalesce((p ->> 'liable')::boolean, x.liable_for_loss),
      status = coalesce(p ->> 'status', x.status), version = x.version + 1
    WHERE x.company_id = c AND x.party_id = v_party RETURNING x.version INTO v_ver;
  END IF;
  PERFORM app_private.record_company_event(c, u, 'courier_profile_set', v_party);
  RETURN app_private.res('courier_profile', v_party, v_ver);
END $$;

-- 5. دمج زبون مكرر (D3، O3): المدموج بلا رصيد ولا بنود مفتوحة ولا مستند مرحّل ولا عربون؛ تُنقل حجوزاته وفروعه ومسوداته
--    وتعيينات مندوبه إلى الأصل، ويُعلَّم merged_into. ما عليه تاريخ مرحّل لا يُدمج (MERGE_POSTED).
CREATE FUNCTION app_private.do_customers_merge(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_from uuid := (p ->> 'from')::uuid;
  v_into uuid := (p ->> 'into')::uuid;
  pf app.parties;
  pi app.parties;
BEGIN
  PERFORM app_private.require('customers.merge');
  IF v_from IS NULL OR v_into IS NULL OR v_from = v_into THEN
    PERFORM app_private.invalid('into');
  END IF;
  -- قفل الطرفين بترتيب المعرّف
  PERFORM 1 FROM app.parties x WHERE x.company_id = c AND x.id IN (v_from, v_into) ORDER BY x.id FOR UPDATE;
  SELECT * INTO pf FROM app.parties x WHERE x.company_id = c AND x.id = v_from;
  SELECT * INTO pi FROM app.parties x WHERE x.company_id = c AND x.id = v_into;
  IF pf.id IS NULL OR pi.id IS NULL OR pf.merged_into IS NOT NULL OR pi.merged_into IS NOT NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF EXISTS (SELECT 1 FROM app.journal_lines l WHERE l.company_id = c AND l.party_id = v_from)
     OR EXISTS (SELECT 1 FROM app.open_items o WHERE o.company_id = c AND o.party_id = v_from)
     OR EXISTS (SELECT 1 FROM app.party_balances b WHERE b.company_id = c AND b.party_id = v_from AND b.balance <> 0)
     OR EXISTS (SELECT 1 FROM app.sales_invoices s WHERE s.company_id = c AND (s.customer_id = v_from OR s.sales_rep_id = v_from OR s.marketer_id = v_from) AND s.status = 'posted')
     OR EXISTS (SELECT 1 FROM app.sales_returns s WHERE s.company_id = c AND s.customer_id = v_from AND s.status = 'posted')
     OR EXISTS (SELECT 1 FROM app.reservations x WHERE x.company_id = c AND x.customer_id = v_from AND (x.deposit_balance > 0 OR x.stage IN ('packing', 'out', 'returning')))
     OR EXISTS (SELECT 1 FROM app.courier_profiles x WHERE x.company_id = c AND x.party_id = v_from)
     OR EXISTS (SELECT 1 FROM app.party_roles r WHERE r.company_id = c AND r.party_id = v_from AND r.role <> 'customer') THEN
    RAISE EXCEPTION 'party has posted history' USING ERRCODE = 'QDSTA', DETAIL = 'MERGE_POSTED';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.customers x WHERE x.company_id = c AND x.party_id = v_into) THEN
    INSERT INTO app.customers (company_id, party_id, phone)
    SELECT c, v_into, coalesce(pi.phone, x.phone) FROM app.customers x WHERE x.company_id = c AND x.party_id = v_from;
    INSERT INTO app.party_roles (company_id, party_id, role, created_by) VALUES (c, v_into, 'customer', app.user_id()) ON CONFLICT DO NOTHING;
  END IF;
  INSERT INTO app.customer_branches (company_id, customer_id, branch_id)
  SELECT c, v_into, x.branch_id FROM app.customer_branches x WHERE x.company_id = c AND x.customer_id = v_from ON CONFLICT DO NOTHING;
  -- الدمج أولاً: مشغّل الطلب لا يقبل تغيير الزبون إلا إلى من دُمج فيه
  UPDATE app.parties x SET merged_into = v_into, merged_at = now(), version = x.version + 1 WHERE x.company_id = c AND x.id = v_from;
  UPDATE app.reservations x SET customer_id = v_into, version = x.version + 1 WHERE x.company_id = c AND x.customer_id = v_from;
  UPDATE app.sales_invoices x SET customer_id = v_into WHERE x.company_id = c AND x.customer_id = v_from AND x.status = 'draft';
  UPDATE app.sales_returns x SET customer_id = v_into WHERE x.company_id = c AND x.customer_id = v_from AND x.status = 'draft';
  UPDATE app.party_roles x SET status = 'inactive' WHERE x.company_id = c AND x.party_id = v_from AND x.status = 'active';
  PERFORM app_private.record_company_event(c, app.user_id(), 'customer_merged', v_from);
  RETURN app_private.res('party', v_into, pi.version);
END $$;

-- سياسة الطلبات (O7)
CREATE FUNCTION app_private.do_orders_set_policy(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_ver integer;
BEGIN
  PERFORM app_private.require('company.manage');
  INSERT INTO app.order_policies (company_id, return_due_days, max_attempts) VALUES (c, (p ->> 'return_days')::smallint, (p ->> 'attempts')::smallint)
  ON CONFLICT (company_id) DO UPDATE SET return_due_days = excluded.return_due_days, max_attempts = excluded.max_attempts, version = app.order_policies.version + 1
  RETURNING version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'order_policy_set', c);
  RETURN app_private.res('order_policy', c, v_ver);
END $$;

-- 6. الترحيل المشترك لفاتورة البيع (نسخة 0104) بأرجل التسليم: deposit (عربون الطلب)، cod (تحصيل المندوب بطرفه)، delivery_fee
--    (إيراد توصيل حين يكون المحل أصيلاً)، والمخزن الذي يخرج منه المخزون (stock_warehouse، مخزن طريق المندوب) ونوع الحركة.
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
  v_book := app_private.sales_book(p_op, v_id, v_branch, coalesce((h ->> 'stock_warehouse')::uuid, (h ->> 'warehouse')::uuid), v_date, v_lines, jsonb_build_object(
    'revenue', v_gross, 'discount', v_gross - v_net + (h ->> 'discount')::numeric, 'tax', 0,
    'cash', (h ->> 'cash')::numeric, 'card', (h ->> 'card')::numeric, 'credit', (h ->> 'credit')::numeric + v_sc, 'rounding', (h ->> 'rounding')::numeric,
    'cash_treasury', h -> 'cash_treasury', 'card_treasury', h -> 'card_treasury', 'customer', h -> 'customer', 'due_date', h -> 'due_date',
    'credit_override', coalesce((h ->> 'credit_override')::boolean, false), 'description', v_desc,
    'deposit', h -> 'deposit', 'cod', h -> 'cod', 'delivery_fee', h -> 'delivery_fee', 'courier', h -> 'courier', 'stock_type', h -> 'stock_type'));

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
      cost, writedown_release, stock_document_id, entry_id, exchange_id, shipment_id, courier_id, deposit, cod, delivery_fee, posted_by, posted_at, created_by, updated_by)
    VALUES (c, v_id, h ->> 'channel', 'posted', v_branch, (h ->> 'warehouse')::uuid, (h ->> 'register')::uuid, (h ->> 'shift')::uuid,
      (h ->> 'customer')::uuid, (h ->> 'rep')::uuid, (h ->> 'marketer')::uuid, (h ->> 'reservation')::uuid, v_date, (h ->> 'due_date')::date, v_year, v_no,
      h ->> 'note', (h ->> 'discount_pct')::numeric, (h ->> 'subtotal')::numeric, (h ->> 'discount')::numeric, 0, (h ->> 'total')::numeric,
      (h ->> 'cash')::numeric, (h ->> 'card')::numeric, (h ->> 'credit')::numeric, v_sc, (h ->> 'rounding')::numeric, (h ->> 'tendered')::numeric,
      (h ->> 'change')::numeric, (v_book ->> 'cost')::numeric, (v_book ->> 'release')::numeric, (v_book ->> 'stock_document')::uuid,
      (v_book ->> 'entry')::uuid, (h ->> 'exchange')::uuid, (h ->> 'shipment')::uuid, (h ->> 'courier')::uuid,
      coalesce((h ->> 'deposit')::numeric, 0), coalesce((h ->> 'cod')::numeric, 0), coalesce((h ->> 'delivery_fee')::numeric, 0), u, now(), u, u)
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
    ('store_credit', v_sc, NULL::uuid),
    ('deposit', coalesce((h ->> 'deposit')::numeric, 0), NULL::uuid),
    ('cod', coalesce((h ->> 'cod')::numeric, 0), NULL::uuid)) m (method, amount, treasury)
  WHERE m.amount > 0;
  IF v_sc > 0 THEN
    PERFORM app_private.store_credit_take(p_op, (v_book ->> 'entry')::uuid, (h ->> 'customer')::uuid, v_sc, v_branch);
  END IF;

  PERFORM app_private.enqueue(c, 'sales.receipt', v_id::text, v_id, p_op);
  PERFORM app_private.record_company_event(c, u, 'sales_invoice_posted', v_id);
  RETURN app_private.res('sales_invoice', v_id, v_ver);
END $$;

-- 7. الاستلام من المحل (O10، نسخة 0100): رجل العربون من رصيد الطلب، والباقي بأرجل الدفع.
CREATE OR REPLACE FUNCTION app_private.do_sales_pickup(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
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
  v_dep numeric;
  v_res jsonb;
  v_inv uuid;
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
  IF rs.fulfillment = 'courier' THEN
    RAISE EXCEPTION 'order is for delivery' USING ERRCODE = 'QDSTA', DETAIL = 'ORDER_FOR_DELIVERY';
  END IF;
  -- خصم الطلب على الفاتورة، ثم العربون بقدر الفاتورة (الزائد يبقى ويُرد أو يُحوَّل رصيداً بإغلاق الطلب)
  IF rs.order_discount > v_sub THEN
    PERFORM app_private.invalid('discount');
  END IF;
  v_dep := least(rs.deposit_balance, v_sub - rs.order_discount);
  SELECT * INTO pay FROM app_private.sales_office_pay(p -> 'pay', v_sub - rs.order_discount - v_dep, rs.branch_id);
  SELECT * INTO cr FROM app_private.sales_office_credit(rs.customer_id, pay.credit, rs.branch_id, (p ->> 'override')::boolean, v_date);

  IF rs.deposit_balance > v_dep THEN
    RAISE EXCEPTION 'order has an open deposit' USING ERRCODE = 'QDSTA', DETAIL = 'DEPOSIT_OPEN';
  END IF;
  PERFORM app_private.claims_consume(c, cl.ids);
  UPDATE app.reservations x SET hold_status = 'fulfilled', confirm_by = NULL, closed_at = now(), deposit_balance = x.deposit_balance - v_dep
  WHERE x.company_id = c AND x.id = rs.id;
  PERFORM app_private.reservation_event(c, rs.id, 'fulfilled', u, NULL);
  v_res := app_private.sales_commit(p_op, jsonb_strip_nulls(jsonb_build_object('id', app_private.new_id(), 'channel', 'office', 'branch', rs.branch_id,
    'warehouse', rs.warehouse_id, 'customer', rs.customer_id, 'rep', app_private.rep_on(rs.customer_id, v_date), 'marketer', rs.marketer_id, 'reservation', rs.id, 'date', v_date,
    'due_date', CASE WHEN pay.credit > 0 THEN cr.due END, 'discount_pct', 0, 'subtotal', v_sub, 'discount', rs.order_discount, 'total', v_sub - rs.order_discount,
    'deposit', CASE WHEN v_dep > 0 THEN v_dep END,
    'cash', pay.cash, 'card', pay.card, 'credit', pay.credit, 'rounding', 0, 'tendered', pay.cash, 'change', 0,
    'cash_treasury', pay.cash_treasury, 'card_treasury', pay.card_treasury, 'credit_override', cr.override)), v_lines);
  IF v_dep > 0 THEN
    v_inv := (v_res ->> 'id')::uuid;
    PERFORM app_private.deposit_row(p_op, rs, 'applied', v_dep, NULL, NULL, NULL, NULL, v_inv,
      (SELECT s.entry_id FROM app.sales_invoices s WHERE s.company_id = c AND s.id = v_inv), app_private.new_id(), NULL);
  END IF;
  RETURN v_res;
END $$;

-- 8. الأوامر -----------------------------------------------------------------------------------------------------------
ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields, operator_ok) VALUES
  ('orders.create', 1, 'company', 'do_orders_create', 'reservations.create', 'payload', 'normal', false, false, false, 200,
   '{branch,warehouse,customer,phone,name,source,lines,waitlist,fulfillment,city,area,street,landmark,phone2,discount,fee,fee_payer,store_share,courier,marketer,allow_open,note}', true, NULL, NULL, '{}', false),
  ('orders.update', 1, 'company', 'do_orders_update', 'reservations.create', 'entity', 'normal', false, true, false, 1,
   '{reservation,fulfillment,city,area,street,landmark,phone2,discount,fee,fee_payer,store_share,courier,marketer,allow_open,note}', true, NULL, NULL, '{}', false),
  ('orders.take_deposit', 1, 'company', 'do_orders_take_deposit', 'reservations.take_deposit', 'entity', 'normal', false, false, false, 1, '{reservation,amount,method,treasury}', true, NULL, NULL, '{}', false),
  -- O9: قبض العربون من الكاشير بالـPIN داخل الوردية (درجها أو جهاز بطاقتها)
  ('pos.take_deposit', 1, 'company', 'do_orders_take_deposit', 'reservations.take_deposit', 'entity', 'normal', false, false, false, 1, '{shift,reservation,amount,method}', true, NULL, NULL, '{}', true),
  ('orders.refund_deposit', 1, 'company', 'do_orders_refund_deposit', 'orders.refund', 'entity', 'normal', false, false, false, 1, '{reservation,amount,method,treasury,reason}', true, NULL, NULL, '{}', false),
  ('orders.forfeit_deposit', 1, 'company', 'do_orders_forfeit_deposit', 'reservations.forfeit_deposit', 'entity', 'high', true, false, false, 1, '{reservation,amount,method,treasury,reason}', true, NULL, NULL, '{}', false),
  ('orders.close', 1, 'company', 'do_orders_close', 'reservations.release', 'entity', 'normal', false, false, false, 1, '{reservation,deposit,method,treasury,reason}', true, NULL, NULL, '{}', false),
  ('orders.set_policy', 1, 'company', 'do_orders_set_policy', 'company.manage', 'company', 'normal', false, false, false, 1, '{return_days,attempts}', true, NULL, NULL, '{}', false),
  ('courier.set_profile', 1, 'company', 'do_courier_set_profile', 'courier.manage', 'company', 'normal', false, false, false, 1, '{party,name,phone,kind,principal,mode,fee,refusal_fee,liable,branch,status}', true, NULL, NULL, '{}', false),
  ('customers.merge', 1, 'company', 'do_customers_merge', 'customers.merge', 'company', 'high', false, false, false, 1, '{from,into}', true, NULL, NULL, '{}', false);
UPDATE app.command_types SET payload_keys = '{reservation,pay,serials,override,reason}' WHERE type = 'sales.pickup' AND version = 1;
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;
