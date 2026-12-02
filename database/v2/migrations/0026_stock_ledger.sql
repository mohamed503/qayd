-- دفتر المخزون (R2-02 §5 و§7، R4-02): رصيد واحد لكل (مخزن، متغير) بكميته وقيمته، ومستندات وحركات إدراج فقط.
-- المحجوز والحجوزات (R4-3)، والتجميد والتحويل (R4-4)، والدفعات والسيريال (R4-5): لا عمود بلا مستعمل.
SET LOCAL ROLE qayd_owner;

-- قائمة واحدة لأنواع الحركة (تغلق F40). direction: in وارد، out صادر، both الاثنان. manual: تنشئه أوامر الدفتر ويُعكس بـ stock.reverse.
CREATE TABLE app.stock_movement_types (
  key       text PRIMARY KEY CHECK (key ~ '^[a-z][a-z_]{2,29}$'),
  name      text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  direction text NOT NULL CHECK (direction IN ('in', 'out', 'both')),
  manual    boolean NOT NULL DEFAULT false
);
INSERT INTO app.stock_movement_types (key, name, direction, manual) VALUES
  ('opening', 'رصيد افتتاحي', 'in', true),
  ('adjustment', 'تسوية', 'both', true),
  ('damage', 'تلف', 'out', true),
  ('loss', 'فقد', 'out', true),
  ('purchase_receipt', 'استلام مشتريات', 'in', false),
  ('purchase_return', 'مرتجع مشتريات', 'out', false),
  ('sale', 'بيع', 'out', false),
  ('sale_return', 'مرتجع بيع', 'in', false),
  ('transfer_out', 'تحويل صادر', 'out', false),
  ('transfer_in', 'تحويل وارد', 'in', false),
  ('handover', 'تسليم لمندوب', 'both', false),
  ('courier_return', 'رجوع من مندوب', 'both', false),
  ('courier_delivery', 'تسليم للزبون', 'out', false),
  ('count_adjust', 'فرق جرد', 'both', false),
  ('production_out', 'صرف للإنتاج', 'out', false),
  ('production_in', 'وارد إنتاج', 'in', false),
  ('production_consume', 'استهلاك إنتاج', 'out', false),
  ('production_output', 'ناتج إنتاج', 'in', false),
  ('coproduct', 'منتج مشترك', 'in', false),
  ('byproduct', 'منتج ثانوي', 'in', false),
  ('custody', 'عهدة', 'both', false),
  ('repair_consume', 'قطع صيانة', 'out', false),
  ('repair_return', 'رد قطع صيانة', 'in', false);

-- القيمة لا المتوسط (S5): المتوسط = value ÷ on_hand. الكمية صفر ⇒ القيمة صفر. held_at: أوقفه فحص الثوابت.
CREATE TABLE app.stock_balances (
  company_id   uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  warehouse_id uuid NOT NULL,
  variant_id   uuid NOT NULL,
  on_hand      numeric(14,3) NOT NULL DEFAULT 0,
  value        numeric(14,3) NOT NULL DEFAULT 0,
  seq          bigint NOT NULL DEFAULT 0,
  held_at      timestamptz,
  PRIMARY KEY (company_id, warehouse_id, variant_id),
  CHECK (on_hand >= 0 AND value >= 0 AND (on_hand > 0 OR value = 0) AND seq >= 0),
  FOREIGN KEY (company_id, warehouse_id) REFERENCES app.warehouses (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, variant_id) REFERENCES app.product_variants (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
) WITH (fillfactor = 70);
-- رصيد متغير في كل المخازن (R2-02 §8). لا فهرس على عمود متغير (HOT).
CREATE INDEX stock_balances_variant_idx ON app.stock_balances (company_id, variant_id, warehouse_id);

-- الرقم لكل (فرع، سنة بتوقيت الشركة)، ويُحجز آخر المعاملة (L7). العكس مرة واحدة.
CREATE TABLE app.stock_documents (
  company_id   uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id           uuid NOT NULL,
  type         text NOT NULL REFERENCES app.stock_movement_types (key) ON DELETE RESTRICT ON UPDATE RESTRICT,
  branch_id    uuid NOT NULL,
  year         smallint NOT NULL CHECK (year BETWEEN 2000 AND 2199),
  no           bigint NOT NULL CHECK (no > 0),
  occurred_at  timestamptz NOT NULL,
  posted_at    timestamptz NOT NULL DEFAULT now(),
  actor_id     uuid NOT NULL,
  operation_id uuid NOT NULL,
  reason       text CHECK (char_length(reason) BETWEEN 3 AND 300),
  reverses_id  uuid,
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, branch_id, year, no),
  FOREIGN KEY (company_id, branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, reverses_id) REFERENCES app.stock_documents (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK (reverses_id IS DISTINCT FROM id)
);
CREATE UNIQUE INDEX stock_documents_reverses_key ON app.stock_documents (company_id, reverses_id) WHERE reverses_id IS NOT NULL;
CREATE INDEX stock_documents_type_idx ON app.stock_documents (type);

-- بطاقة الصنف = المفتاح نفسه تنازلياً. المستند يُدرج آخر المعاملة (رقمه آخر قفل)، فمفتاحه مؤجل.
CREATE TABLE app.stock_movements (
  company_id    uuid NOT NULL,
  warehouse_id  uuid NOT NULL,
  variant_id    uuid NOT NULL,
  seq           bigint NOT NULL CHECK (seq > 0),
  document_id   uuid NOT NULL,
  line_no       smallint NOT NULL CHECK (line_no > 0),
  qty_delta     numeric(14,3) NOT NULL,
  value_delta   numeric(14,3) NOT NULL,
  on_hand_after numeric(14,3) NOT NULL,
  value_after   numeric(14,3) NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, warehouse_id, variant_id, seq),
  UNIQUE (company_id, document_id, line_no),
  CHECK (qty_delta <> 0 OR value_delta <> 0),
  CHECK (on_hand_after >= 0 AND value_after >= 0 AND (on_hand_after > 0 OR value_after = 0)),
  FOREIGN KEY (company_id, warehouse_id, variant_id) REFERENCES app.stock_balances (company_id, warehouse_id, variant_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, document_id) REFERENCES app.stock_documents (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT DEFERRABLE INITIALLY DEFERRED
);

-- ما وجده فحص الثوابت: الرصيد كما هو، وما تقوله الحركات. لا تصحيح صامت.
CREATE TABLE app.stock_issues (
  company_id     uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id             uuid NOT NULL,
  warehouse_id   uuid NOT NULL,
  variant_id     uuid NOT NULL,
  on_hand        numeric(14,3) NOT NULL,
  value          numeric(14,3) NOT NULL,
  seq            bigint NOT NULL,
  ledger_on_hand numeric(14,3) NOT NULL,
  ledger_value   numeric(14,3) NOT NULL,
  ledger_seq     bigint NOT NULL,
  found_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  FOREIGN KEY (company_id, warehouse_id, variant_id) REFERENCES app.stock_balances (company_id, warehouse_id, variant_id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX stock_issues_balance_idx ON app.stock_issues (company_id, warehouse_id, variant_id, found_at);

-- الحركة تتبع رصيدها المقفل: seq التالي، وafter = before + delta.
CREATE FUNCTION app_private.guard_stock_movement() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE b record;
BEGIN
  SELECT s.on_hand, s.value, s.seq INTO b FROM app.stock_balances s
  WHERE s.company_id = NEW.company_id AND s.warehouse_id = NEW.warehouse_id AND s.variant_id = NEW.variant_id;
  IF b.seq IS NULL OR NEW.seq <> b.seq + 1 OR NEW.on_hand_after <> b.on_hand + NEW.qty_delta OR NEW.value_after <> b.value + NEW.value_delta THEN
    RAISE EXCEPTION 'stock movement does not follow its balance' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

-- الرصيد يولد صفراً، ولا يتغير إلا بحركته (seq الجديد وقيمه)؛ والإيقاف لا يُرفع هنا (مع الجرد R4-4).
CREATE FUNCTION app_private.guard_stock_balance() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.on_hand <> 0 OR NEW.value <> 0 OR NEW.seq <> 0 OR NEW.held_at IS NOT NULL THEN
      RAISE EXCEPTION 'stock balance starts empty' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.on_hand, NEW.value, NEW.seq) IS DISTINCT FROM (OLD.on_hand, OLD.value, OLD.seq)
     AND (NEW.seq <> OLD.seq + 1 OR NOT EXISTS (SELECT 1 FROM app.stock_movements m
       WHERE m.company_id = NEW.company_id AND m.warehouse_id = NEW.warehouse_id AND m.variant_id = NEW.variant_id
         AND m.seq = NEW.seq AND m.on_hand_after = NEW.on_hand AND m.value_after = NEW.value)) THEN
    RAISE EXCEPTION 'stock balance changes only with its movement' USING ERRCODE = '23514';
  END IF;
  IF OLD.held_at IS NOT NULL AND NEW.held_at IS DISTINCT FROM OLD.held_at THEN
    RAISE EXCEPTION 'stock hold is released by a count' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER t05_guard BEFORE INSERT OR UPDATE ON app.stock_balances FOR EACH ROW EXECUTE FUNCTION app_private.guard_stock_balance();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.stock_balances FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'warehouse_id', 'variant_id');
CREATE TRIGGER t05_guard BEFORE INSERT ON app.stock_movements FOR EACH ROW EXECUTE FUNCTION app_private.guard_stock_movement();
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['stock_documents','stock_movements','stock_issues'] LOOP
    EXECUTE format('CREATE TRIGGER t40_keep BEFORE UPDATE OR DELETE ON app.%I FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete()', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['stock_balances','stock_documents','stock_movements','stock_issues'] LOOP
    IF t = 'stock_balances' THEN
      EXECUTE format('CREATE TRIGGER t40_keep BEFORE DELETE ON app.%I FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete()', t);
    END IF;
    EXECUTE format('CREATE TRIGGER t41_keep BEFORE TRUNCATE ON app.%I FOR EACH STATEMENT EXECUTE FUNCTION app_private.forbid_delete()', t);
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON app.%I FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()))', t);
  END LOOP;
END $$;
ALTER TABLE app.stock_movement_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.stock_movement_types FORCE ROW LEVEL SECURITY;
CREATE POLICY catalog_read ON app.stock_movement_types FOR SELECT TO qayd_owner USING (true);

-- الدالة الداخلية الوحيدة التي تحرك المخزون (G3). يستدعيها أمر داخل معاملته؛ لا باب لـ qayd_app.
-- p_lines: [{warehouse, variant, qty (موقّعة), value (فارغة = الصادر بالمتوسط، والوارد بالمتوسط ثم المرجعية)}].
-- الأقفال (R2-02 §7): L2 مشترك لكل مخزن بترتيب المفتاح ← L3 الأرصدة بترتيب (مخزن، متغير) ← L5 الحركات. لا قفل للشركة.
CREATE FUNCTION app_private.stock_apply(p_document uuid, p_type text, p_reversal boolean, p_lines jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  dir text;
  k bigint;
  l record;
  b record;
  q numeric;
  v numeric;
  ref numeric;
  res jsonb := '[]';
BEGIN
  SELECT t.direction INTO dir FROM app.stock_movement_types t WHERE t.key = p_type;
  IF dir IS NULL OR jsonb_typeof(p_lines) IS DISTINCT FROM 'array' OR jsonb_array_length(p_lines) = 0 OR jsonb_array_length(p_lines) > 500 THEN
    PERFORM app_private.invalid('lines');
  END IF;
  IF p_reversal THEN
    dir := CASE dir WHEN 'in' THEN 'out' WHEN 'out' THEN 'in' ELSE dir END;
  END IF;
  -- السطر: متغير مرة واحدة في المخزن، كمية بإشارة النوع، وقيمة بإشارة الكمية
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(p_lines) x (warehouse uuid, variant uuid, qty numeric, value numeric)
       WHERE x.warehouse IS NULL OR x.variant IS NULL OR x.qty IS NULL OR x.qty = 0 OR round(x.qty, 3) <> x.qty
         OR (dir = 'in' AND x.qty < 0) OR (dir = 'out' AND x.qty > 0) OR sign(x.value) = -sign(x.qty))
     OR (SELECT count(DISTINCT (x.warehouse, x.variant)) FROM jsonb_to_recordset(p_lines) x (warehouse uuid, variant uuid)) <> jsonb_array_length(p_lines) THEN
    PERFORM app_private.invalid('lines');
  END IF;

  FOR k IN SELECT DISTINCT hashtextextended('stock:' || c::text || ':' || x.warehouse::text, 0) FROM jsonb_to_recordset(p_lines) x (warehouse uuid) ORDER BY 1 LOOP
    PERFORM pg_advisory_xact_lock_shared(k);
  END LOOP;

  -- مخزن نشط ومتغير لمنتج ذي مخزون؛ الوارد لا يدخل متغيراً معطلاً إلا عكساً
  FOR l IN SELECT x.warehouse, x.variant, x.qty, w.status AS w_status, v2.status AS v_status, p.kind, p.status AS p_status
    FROM jsonb_to_recordset(p_lines) x (warehouse uuid, variant uuid, qty numeric)
    LEFT JOIN app.warehouses w ON w.company_id = c AND w.id = x.warehouse
    LEFT JOIN app.product_variants v2 ON v2.company_id = c AND v2.id = x.variant
    LEFT JOIN app.products p ON p.company_id = c AND p.id = v2.product_id LOOP
    IF l.w_status IS NULL OR l.v_status IS NULL THEN
      RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
    END IF;
    IF l.kind = 'service' THEN
      PERFORM app_private.invalid('lines');
    END IF;
    IF l.w_status <> 'active' OR (l.qty > 0 AND NOT p_reversal AND (l.v_status <> 'active' OR l.p_status <> 'active')) THEN
      RAISE EXCEPTION 'inactive warehouse or variant' USING ERRCODE = 'QDSTA';
    END IF;
  END LOOP;

  INSERT INTO app.stock_balances (company_id, warehouse_id, variant_id)
  SELECT c, x.warehouse, x.variant FROM jsonb_to_recordset(p_lines) x (warehouse uuid, variant uuid) ORDER BY 2, 3
  ON CONFLICT DO NOTHING;
  PERFORM 1 FROM app.stock_balances s
  WHERE s.company_id = c AND (s.warehouse_id, s.variant_id) IN (SELECT x.warehouse, x.variant FROM jsonb_to_recordset(p_lines) x (warehouse uuid, variant uuid))
  ORDER BY s.warehouse_id, s.variant_id FOR UPDATE;

  FOR l IN SELECT (e.x ->> 'warehouse')::uuid AS warehouse, (e.x ->> 'variant')::uuid AS variant, (e.x ->> 'qty')::numeric AS qty, (e.x ->> 'value')::numeric AS value, e.ord
    FROM jsonb_array_elements(p_lines) WITH ORDINALITY e (x, ord) ORDER BY 1, 2 LOOP
    SELECT s.on_hand, s.value, s.seq, s.held_at INTO b FROM app.stock_balances s
    WHERE s.company_id = c AND s.warehouse_id = l.warehouse AND s.variant_id = l.variant;
    IF b.held_at IS NOT NULL THEN
      RAISE EXCEPTION 'stock balance held by integrity check' USING ERRCODE = 'QDSTA', DETAIL = 'STOCK_HELD';
    END IF;
    q := l.qty;
    IF q < 0 AND -q > b.on_hand THEN
      RAISE EXCEPTION 'insufficient stock' USING ERRCODE = 'QDSTA', DETAIL = 'INSUFFICIENT_STOCK';
    END IF;
    IF l.value IS NOT NULL THEN
      v := l.value;
    ELSIF b.on_hand > 0 THEN
      v := round(b.value * q / b.on_hand, 3); -- المتوسط المرجّح للمخزن، صادراً أو وارداً
    ELSE
      SELECT r.cost INTO ref FROM app.variant_reference_costs r WHERE r.company_id = c AND r.variant_id = l.variant ORDER BY r.set_at DESC, r.id DESC LIMIT 1;
      IF ref IS NULL THEN
        PERFORM app_private.invalid('cost');
      END IF;
      v := round(ref * q, 3);
    END IF;
    IF b.on_hand + q = 0 THEN
      v := -b.value; -- آخر قطعة تأخذ الباقي: لا قيمة بلا كمية
    END IF;
    IF b.value + v < 0 THEN
      RAISE EXCEPTION 'stock value below zero' USING ERRCODE = 'QDSTA', DETAIL = 'VALUE_BELOW_ZERO';
    END IF;
    INSERT INTO app.stock_movements (company_id, warehouse_id, variant_id, seq, document_id, line_no, qty_delta, value_delta, on_hand_after, value_after)
    VALUES (c, l.warehouse, l.variant, b.seq + 1, p_document, l.ord, q, v, b.on_hand + q, b.value + v);
    UPDATE app.stock_balances s SET on_hand = b.on_hand + q, value = b.value + v, seq = b.seq + 1
    WHERE s.company_id = c AND s.warehouse_id = l.warehouse AND s.variant_id = l.variant;
    res := res || jsonb_build_object('line', l.ord, 'warehouse', l.warehouse, 'variant', l.variant, 'qty', q, 'value', v, 'seq', b.seq + 1);
  END LOOP;
  RETURN res;
END $$;

-- فحص الثوابت (R2-02 §7): قراءة بلقطة واحدة لكل دفعة؛ الرصيد = آخر حركة = مجاميع الحركات وعددها.
-- الفرق ⇒ صف في stock_issues وإيقاف الكتابة على ذلك الرصيد. يعبر الشركات بمؤشر المفتاح.
ALTER TABLE app.jobs NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.jobs (id, kind, every, next_operation_id) VALUES (app_private.new_id(), 'stock.check', '1 day', app_private.new_id());
ALTER TABLE app.jobs FORCE ROW LEVEL SECURITY;

CREATE POLICY ops_read ON app.stock_balances FOR SELECT TO qayd_ops USING (true);
CREATE POLICY ops_update ON app.stock_balances FOR UPDATE TO qayd_ops USING (true) WITH CHECK (true);
CREATE POLICY ops_read ON app.stock_movements FOR SELECT TO qayd_ops USING (true);
CREATE POLICY ops_insert ON app.stock_issues FOR INSERT TO qayd_ops WITH CHECK (true);
GRANT SELECT ON app.stock_balances, app.stock_movements TO qayd_ops;
GRANT UPDATE (held_at) ON app.stock_balances TO qayd_ops;
GRANT INSERT ON app.stock_issues TO qayd_ops;

SET LOCAL ROLE qayd_ops;
CREATE FUNCTION app.worker_check_stock(p_cursor jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  z uuid := '00000000-0000-0000-0000-000000000000';
  n integer;
  lc uuid;
  lw uuid;
  lv uuid;
BEGIN
  -- عبارة واحدة = لقطة واحدة: الرصيد وحركاته متسقان، فلا إنذار كاذب من كتابة متزامنة
  WITH s AS (
    SELECT * FROM app.stock_balances x
    WHERE (x.company_id, x.warehouse_id, x.variant_id) > (coalesce((p_cursor ->> 'c')::uuid, z), coalesce((p_cursor ->> 'w')::uuid, z), coalesce((p_cursor ->> 'v')::uuid, z))
    ORDER BY x.company_id, x.warehouse_id, x.variant_id LIMIT 2000
  ), chk AS (
    SELECT s.company_id, s.warehouse_id, s.variant_id, s.on_hand, s.value, s.seq, coalesce(m.q, 0) AS l_on_hand, coalesce(m.v, 0) AS l_value, coalesce(m.n, 0) AS l_seq,
      s.held_at IS NULL AND NOT (s.seq = coalesce(m.n, 0) AND s.seq = coalesce(m.mx, 0) AND s.on_hand = coalesce(m.q, 0) AND s.value = coalesce(m.v, 0)
        AND s.on_hand = coalesce(t.on_hand_after, 0) AND s.value = coalesce(t.value_after, 0)) AS bad
    FROM s
    LEFT JOIN LATERAL (SELECT count(*) AS n, max(y.seq) AS mx, sum(y.qty_delta) AS q, sum(y.value_delta) AS v FROM app.stock_movements y
      WHERE y.company_id = s.company_id AND y.warehouse_id = s.warehouse_id AND y.variant_id = s.variant_id) m ON true
    LEFT JOIN LATERAL (SELECT y.on_hand_after, y.value_after FROM app.stock_movements y
      WHERE y.company_id = s.company_id AND y.warehouse_id = s.warehouse_id AND y.variant_id = s.variant_id ORDER BY y.seq DESC LIMIT 1) t ON true
  ), issues AS (
    INSERT INTO app.stock_issues (company_id, id, warehouse_id, variant_id, on_hand, value, seq, ledger_on_hand, ledger_value, ledger_seq)
    SELECT x.company_id, app_private.new_id(), x.warehouse_id, x.variant_id, x.on_hand, x.value, x.seq, x.l_on_hand, x.l_value, x.l_seq FROM chk x WHERE x.bad
  ), held AS (
    UPDATE app.stock_balances b SET held_at = clock_timestamp() FROM chk x
    WHERE x.bad AND b.company_id = x.company_id AND b.warehouse_id = x.warehouse_id AND b.variant_id = x.variant_id AND b.held_at IS NULL
  )
  SELECT (SELECT count(*) FROM chk), l.company_id, l.warehouse_id, l.variant_id INTO n, lc, lw, lv
  FROM (SELECT * FROM chk ORDER BY 1 DESC, 2 DESC, 3 DESC LIMIT 1) l;
  RETURN CASE WHEN n >= 2000 THEN jsonb_build_object('c', lc, 'w', lw, 'v', lv) END;
END $$;
GRANT EXECUTE ON FUNCTION app.worker_check_stock(jsonb) TO qayd_worker;
