-- أوامر دفتر المخزون وقراءاته (R4-02): افتتاحي، تسوية، تلف وفقد، عكس. كلها عبر stock_apply؛ والمستند آخر المعاملة.
SET LOCAL ROLE qayd_owner;

ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('stock.open', 1, 'company', 'do_stock_open', 'inventory.adjust', 'payload', 'normal', false, false, false, 500, '{warehouse,lines,reason}', true, NULL, NULL, '{}'),
  ('stock.adjust', 1, 'company', 'do_stock_adjust', 'inventory.adjust', 'payload', 'normal', true, false, false, 500, '{warehouse,lines,reason}', true, NULL, NULL, '{}'),
  ('stock.dispose', 1, 'company', 'do_stock_dispose', 'inventory.dispose', 'payload', 'normal', true, false, false, 500, '{warehouse,kind,lines,reason}', true, NULL, NULL, '{}'),
  ('stock.reverse', 1, 'company', 'do_stock_reverse', 'inventory.adjust', 'entity', 'normal', true, false, false, 1, '{document,reason}', true, NULL, NULL, '{}');
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;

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
    WHEN p_action = 'device_code_issued' THEN 'device_enrollment'
    WHEN p_action LIKE 'device\_%' THEN 'device'
    WHEN p_action LIKE 'operator\_%' THEN 'operator_session'
    WHEN p_action LIKE 'attribute\_%' THEN 'attribute_definition'
    WHEN p_action LIKE 'category\_%' THEN 'category'
    WHEN p_action LIKE 'product\_%' THEN 'product'
    WHEN p_action IN ('variant_updated', 'barcode_added', 'barcode_removed', 'unit_added', 'reference_cost_set', 'recipe_set') THEN 'product_variant'
    WHEN p_action = 'template_applied' THEN 'template_application'
    WHEN p_action LIKE 'stock\_%' THEN 'stock_document'
    ELSE 'membership' END
$$;

-- كمية بثلاثة منازل؛ signed: غير الصفر بأي إشارة، وإلا موجبة.
CREATE FUNCTION app_private.qty_arg(p jsonb, p_signed boolean) RETURNS numeric
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v numeric;
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'number' THEN
    PERFORM app_private.invalid('lines');
  END IF;
  v := (p::text)::numeric;
  IF v = 0 OR (v < 0 AND NOT p_signed) OR abs(v) > 99999999999.999 OR round(v, 3) <> v THEN
    PERFORM app_private.invalid('lines');
  END IF;
  RETURN v;
END $$;

-- سطور الأمر إلى سطور stock_apply. open: كمية وتكلفة وحدة إلزامية · adjust: كمية موقّعة وتكلفة اختيارية للزيادة · dispose: كمية تخرج بالمتوسط.
CREATE FUNCTION app_private.stock_lines(p_warehouse uuid, p jsonb, p_mode text) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  x jsonb;
  q numeric;
  cost numeric;
  res jsonb := '[]';
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'array' OR jsonb_array_length(p) = 0 THEN
    PERFORM app_private.invalid('lines');
  END IF;
  FOR x IN SELECT jsonb_array_elements(p) LOOP
    IF jsonb_typeof(x) IS DISTINCT FROM 'object' OR (x - CASE p_mode WHEN 'dispose' THEN '{variant,qty}'::text[] ELSE '{variant,qty,cost}'::text[] END) <> '{}'::jsonb
       OR jsonb_typeof(x -> 'variant') IS DISTINCT FROM 'string' THEN
      PERFORM app_private.invalid('lines');
    END IF;
    q := app_private.qty_arg(x -> 'qty', p_mode = 'adjust');
    cost := app_private.money_arg(x -> 'cost', 'lines');
    IF (p_mode = 'open' AND cost IS NULL) OR (p_mode = 'adjust' AND q < 0 AND cost IS NOT NULL) THEN
      PERFORM app_private.invalid('lines');
    END IF;
    res := res || jsonb_build_object('warehouse', p_warehouse, 'variant', x ->> 'variant', 'qty', CASE p_mode WHEN 'dispose' THEN -q ELSE q END,
      'value', round(q * cost, 3));
  END LOOP;
  RETURN res;
END $$;

-- الصلاحية على المخزن ونشاط منتجات السطور معاً (منح محصور بنشاط لا يمس غيره).
CREATE FUNCTION app_private.require_stock(p_permission text, p_warehouse uuid, p_lines jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.warehouses w WHERE w.company_id = app.company_id() AND w.id = p_warehouse) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.require(p_permission, NULL, p_warehouse, NULL, ARRAY(
    SELECT DISTINCT p.activity_id FROM jsonb_to_recordset(p_lines) x (variant uuid)
    JOIN app.product_variants v ON v.company_id = app.company_id() AND v.id = x.variant
    JOIN app.products p ON p.company_id = v.company_id AND p.id = v.product_id
    WHERE p.activity_id IS NOT NULL ORDER BY 1));
END $$;

-- رأس المستند آخر المعاملة: رقمه آخر قفل (L7) بسنة توقيت الشركة.
CREATE FUNCTION app_private.stock_document(p_id uuid, p_type text, p_branch uuid, p_op uuid, p_reverses uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  y integer := extract(year FROM now() AT TIME ZONE (SELECT x.timezone FROM app.companies x WHERE x.id = c))::integer;
BEGIN
  INSERT INTO app.stock_documents (company_id, id, type, branch_id, year, no, occurred_at, actor_id, operation_id, reason, reverses_id)
  VALUES (c, p_id, p_type, p_branch, y, app_private.next_document_no(p_branch, 'stock', y),
    coalesce((SELECT o.occurred_at FROM app.operations o WHERE o.company_id = c AND o.operation_id = p_op), now()),
    app.user_id(), p_op, nullif(btrim(current_setting('app.op_reason', true)), ''), p_reverses);
END $$;

CREATE FUNCTION app_private.do_stock_open(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  w uuid := (p ->> 'warehouse')::uuid;
  d uuid := app_private.new_id();
  l jsonb := app_private.stock_lines(w, p -> 'lines', 'open');
BEGIN
  PERFORM app_private.require_stock('inventory.adjust', w, l);
  -- الافتتاحي أول حركة للرصيد؛ يُفحص بعد القفل فلا يمر اثنان متزامنان
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(app_private.stock_apply(d, 'opening', false, l)) x WHERE (x ->> 'seq')::bigint > 1) THEN
    RAISE EXCEPTION 'stock already has movements' USING ERRCODE = 'QDSTA', DETAIL = 'ALREADY_OPENED';
  END IF;
  PERFORM app_private.stock_document(d, 'opening', (SELECT x.home_branch_id FROM app.warehouses x WHERE x.company_id = app.company_id() AND x.id = w), p_op, NULL);
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'stock_opened', d);
  RETURN app_private.res('stock_document', d, 1);
END $$;

CREATE FUNCTION app_private.do_stock_adjust(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  w uuid := (p ->> 'warehouse')::uuid;
  d uuid := app_private.new_id();
  l jsonb := app_private.stock_lines(w, p -> 'lines', 'adjust');
BEGIN
  PERFORM app_private.require_stock('inventory.adjust', w, l);
  PERFORM app_private.stock_apply(d, 'adjustment', false, l);
  PERFORM app_private.stock_document(d, 'adjustment', (SELECT x.home_branch_id FROM app.warehouses x WHERE x.company_id = app.company_id() AND x.id = w), p_op, NULL);
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'stock_adjusted', d);
  RETURN app_private.res('stock_document', d, 1);
END $$;

CREATE FUNCTION app_private.do_stock_dispose(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  w uuid := (p ->> 'warehouse')::uuid;
  d uuid := app_private.new_id();
  t text := p ->> 'kind';
  l jsonb := app_private.stock_lines(w, p -> 'lines', 'dispose');
BEGIN
  IF t IS NULL OR t NOT IN ('damage', 'loss') THEN
    PERFORM app_private.invalid('kind');
  END IF;
  PERFORM app_private.require_stock('inventory.dispose', w, l);
  PERFORM app_private.stock_apply(d, t, false, l);
  PERFORM app_private.stock_document(d, t, (SELECT x.home_branch_id FROM app.warehouses x WHERE x.company_id = app.company_id() AND x.id = w), p_op, NULL);
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'stock_disposed', d);
  RETURN app_private.res('stock_document', d, 1);
END $$;

-- العكس: مستند يدوي (manual) مرة واحدة، بالكميات والقيم نفسها معكوسة؛ لا عكس للعكس. L1: رأس الأصل.
CREATE FUNCTION app_private.do_stock_reverse(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  src uuid := (p ->> 'document')::uuid;
  o app.stock_documents;
  d uuid := app_private.new_id();
  l jsonb;
  w uuid;
BEGIN
  SELECT * INTO o FROM app.stock_documents x WHERE x.company_id = c AND x.id = src FOR UPDATE;
  IF o.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT jsonb_agg(jsonb_build_object('warehouse', m.warehouse_id, 'variant', m.variant_id, 'qty', -m.qty_delta, 'value', -m.value_delta) ORDER BY m.line_no)
  INTO l FROM app.stock_movements m WHERE m.company_id = c AND m.document_id = src;
  FOR w IN SELECT DISTINCT (x ->> 'warehouse')::uuid FROM jsonb_array_elements(l) x LOOP
    PERFORM app_private.require_stock('inventory.adjust', w, (SELECT jsonb_agg(x) FROM jsonb_array_elements(l) x WHERE (x ->> 'warehouse')::uuid = w));
  END LOOP;
  IF o.reverses_id IS NOT NULL OR NOT (SELECT t.manual FROM app.stock_movement_types t WHERE t.key = o.type) THEN
    RAISE EXCEPTION 'document cannot be reversed' USING ERRCODE = 'QDSTA', DETAIL = 'NOT_REVERSIBLE';
  END IF;
  IF EXISTS (SELECT 1 FROM app.stock_documents x WHERE x.company_id = c AND x.reverses_id = src) THEN
    RAISE EXCEPTION 'document already reversed' USING ERRCODE = 'QDSTA', DETAIL = 'ALREADY_REVERSED';
  END IF;
  PERFORM app_private.stock_apply(d, o.type, true, l);
  PERFORM app_private.stock_document(d, o.type, o.branch_id, p_op, src);
  PERFORM app_private.record_company_event(c, app.user_id(), 'stock_reversed', d);
  RETURN app_private.res('stock_document', d, 1);
END $$;

-- أرصدة مخزن بالصفحة (مفتاح الرصيد). الكمية لصاحب inventory.view على المخزن ونشاط المنتج؛ القيمة والمتوسط لصاحب inventory.adjust.
CREATE FUNCTION app.list_stock(p_warehouse uuid, p_after uuid) RETURNS TABLE (id uuid, product_id uuid, product_name text, label text, on_hand numeric, value numeric, average numeric, held boolean, seq bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('inventory.view');
  RETURN QUERY SELECT s.variant_id, p.id, p.name, v.label, s.on_hand,
    CASE WHEN x.costs THEN s.value END, CASE WHEN x.costs AND s.on_hand > 0 THEN round(s.value / s.on_hand, 3) END, s.held_at IS NOT NULL, s.seq
  FROM app.stock_balances s
  JOIN app.product_variants v ON v.company_id = s.company_id AND v.id = s.variant_id
  JOIN app.products p ON p.company_id = v.company_id AND p.id = v.product_id
  CROSS JOIN LATERAL (SELECT app_private.can('inventory.view', NULL, p_warehouse, NULL, app_private.activity_list(p.activity_id)) AS sees,
    app_private.can('inventory.adjust', NULL, p_warehouse, NULL, app_private.activity_list(p.activity_id)) AS costs) x
  WHERE s.company_id = c AND s.warehouse_id = p_warehouse AND (p_after IS NULL OR s.variant_id > p_after) AND x.sees
  ORDER BY s.variant_id LIMIT 101;
END $$;

-- المستند بسطوره؛ يُرى كله أو لا شيء (404 من المسار): كل سطر يحتاج inventory.view على مخزنه ونشاطه.
CREATE FUNCTION app.read_stock_document(p_document uuid) RETURNS TABLE (id uuid, type text, branch_id uuid, year smallint, no bigint, occurred_at timestamptz, posted_at timestamptz,
  actor_id uuid, reason text, reverses_id uuid, reversed_by uuid, lines jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('inventory.view');
  IF EXISTS (SELECT 1 FROM app.stock_movements m
       JOIN app.product_variants v ON v.company_id = m.company_id AND v.id = m.variant_id
       JOIN app.products p ON p.company_id = v.company_id AND p.id = v.product_id
       WHERE m.company_id = c AND m.document_id = p_document
         AND NOT app_private.can('inventory.view', NULL, m.warehouse_id, NULL, app_private.activity_list(p.activity_id))) THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT d.id, d.type, d.branch_id, d.year, d.no, d.occurred_at, d.posted_at, d.actor_id, d.reason, d.reverses_id,
    (SELECT r.id FROM app.stock_documents r WHERE r.company_id = c AND r.reverses_id = d.id),
    (SELECT jsonb_agg(jsonb_build_object('line', m.line_no, 'warehouse', m.warehouse_id, 'variant', m.variant_id, 'qty', m.qty_delta, 'onHandAfter', m.on_hand_after, 'seq', m.seq)
        || CASE WHEN app_private.can('inventory.adjust', NULL, m.warehouse_id, NULL, app_private.activity_list(p.activity_id))
             THEN jsonb_build_object('value', m.value_delta, 'valueAfter', m.value_after) ELSE '{}' END ORDER BY m.line_no)
       FROM app.stock_movements m
       JOIN app.product_variants v ON v.company_id = m.company_id AND v.id = m.variant_id
       JOIN app.products p ON p.company_id = v.company_id AND p.id = v.product_id
      WHERE m.company_id = c AND m.document_id = d.id)
  FROM app.stock_documents d WHERE d.company_id = c AND d.id = p_document;
END $$;

GRANT EXECUTE ON FUNCTION app.list_stock(uuid, uuid), app.read_stock_document(uuid) TO qayd_app;
