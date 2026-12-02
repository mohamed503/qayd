-- دعم السيريال وGS1 في أوامر المخزون وقراءات السيريال (R4-05B).
SET LOCAL ROLE qayd_owner;

-- تحديث stock_lines لتمرير serials وgs1 (مع مطابقة GTIN-01 لباركود المتغير).
CREATE OR REPLACE FUNCTION app_private.stock_lines(p_warehouse uuid, p jsonb, p_mode text) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  x jsonb;
  q numeric;
  cost numeric;
  g jsonb;
  gtin text;
  vid uuid;
  lots_val jsonb;
  ser_val jsonb;
  res jsonb := '[]';
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'array' OR jsonb_array_length(p) = 0 THEN
    PERFORM app_private.invalid('lines');
  END IF;
  FOR x IN SELECT jsonb_array_elements(p) LOOP
    IF jsonb_typeof(x) IS DISTINCT FROM 'object' OR (x - CASE p_mode WHEN 'dispose' THEN '{variant,qty,lots,serials}'::text[] ELSE '{variant,qty,cost,lots,serials,gs1}'::text[] END) <> '{}'::jsonb
       OR jsonb_typeof(x -> 'variant') IS DISTINCT FROM 'string' THEN
      PERFORM app_private.invalid('lines');
    END IF;
    vid := (x ->> 'variant')::uuid;
    q := app_private.qty_arg(x -> 'qty', p_mode = 'adjust');
    cost := app_private.money_arg(x -> 'cost', 'lines');
    IF (p_mode = 'open' AND cost IS NULL) OR (p_mode = 'adjust' AND q < 0 AND cost IS NOT NULL) THEN
      PERFORM app_private.invalid('lines');
    END IF;
    lots_val := x -> 'lots';
    ser_val := x -> 'serials';
    IF x ? 'gs1' AND nullif(btrim(x ->> 'gs1'), '') IS NOT NULL THEN
      g := app_private.gs1_parse(x ->> 'gs1');
      gtin := g ->> 'gtin';
      IF gtin IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.variant_barcodes vb
           WHERE vb.company_id = c AND vb.variant_id = vid AND vb.barcode = app_private.norm_code(gtin)) THEN
        PERFORM app_private.invalid('gs1');
      END IF;
      IF g ? 'lot_no' AND lots_val IS NULL THEN
        lots_val := jsonb_build_array(jsonb_build_object('lot_no', g ->> 'lot_no', 'qty', abs(q))
          || CASE WHEN g ? 'expiry' THEN jsonb_build_object('expiry', g ->> 'expiry') ELSE '{}' END);
      END IF;
      IF g ? 'sn' AND ser_val IS NULL THEN
        ser_val := jsonb_build_array(jsonb_build_object('sn', g ->> 'sn') || CASE WHEN cost IS NOT NULL THEN jsonb_build_object('unit_cost', cost) ELSE '{}' END);
      END IF;
    END IF;
    res := res || (jsonb_build_object('warehouse', p_warehouse, 'variant', x ->> 'variant', 'qty', CASE p_mode WHEN 'dispose' THEN -q ELSE q END,
      'value', round(q * cost, 3))
      || CASE WHEN lots_val IS NOT NULL THEN jsonb_build_object('lots', lots_val) ELSE '{}' END
      || CASE WHEN ser_val IS NOT NULL THEN jsonb_build_object('serials', ser_val) ELSE '{}' END);
  END LOOP;
  RETURN res;
END $$;

-- القراءات: البحث بسيريال/IMEI، تاريخ القطعة، وقائمة القطع.
CREATE FUNCTION app.find_serial(p_value text)
RETURNS TABLE (id uuid, variant_id uuid, lot_id uuid, warehouse_id uuid, disposition text, unit_cost numeric, identifiers jsonb, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  nv text := app_private.norm_serial(p_value);
  u app.serial_units;
BEGIN
  IF NOT (app_private.can('inventory.view') OR app_private.can('pos.sell')
       OR EXISTS (SELECT 1 FROM app.warehouses w WHERE w.company_id = c AND app_private.can('inventory.view', NULL, w.id))
       OR EXISTS (SELECT 1 FROM app.branches b WHERE b.company_id = c AND app_private.can('pos.sell', b.id))) THEN
    PERFORM app_private.require_any('inventory.view');
  END IF;
  IF nv IS NULL THEN RETURN; END IF;
  SELECT x.* INTO u FROM app.serial_identifiers si JOIN app.serial_units x ON x.company_id = si.company_id AND x.id = si.unit_id
  WHERE si.company_id = c AND si.value = nv;
  IF u.id IS NULL THEN RETURN; END IF;
  IF u.warehouse_id IS NOT NULL AND NOT (app_private.can('inventory.view', NULL, u.warehouse_id) OR app_private.can('pos.sell')) THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT u.id, u.variant_id, u.lot_id, u.warehouse_id, u.disposition,
    CASE WHEN u.warehouse_id IS NULL OR app_private.can('inventory.adjust', NULL, u.warehouse_id) THEN u.unit_cost END,
    (SELECT jsonb_agg(jsonb_build_object('kind', s.kind, 'value', s.value) ORDER BY s.kind) FROM app.serial_identifiers s WHERE s.company_id = c AND s.unit_id = u.id),
    u.version;
END $$;

CREATE FUNCTION app.read_serial_history(p_unit uuid)
RETURNS TABLE (id uuid, variant_id uuid, warehouse_id uuid, disposition text, identifiers jsonb, history jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('inventory.view');
  RETURN QUERY SELECT u.id, u.variant_id, u.warehouse_id, u.disposition,
    (SELECT jsonb_agg(jsonb_build_object('kind', s.kind, 'value', s.value) ORDER BY s.kind) FROM app.serial_identifiers s WHERE s.company_id = c AND s.unit_id = u.id),
    coalesce((SELECT jsonb_agg(jsonb_build_object('warehouse', ms.warehouse_id, 'seq', ms.seq, 'document', sm.document_id, 'type', sd.type, 'qty', sm.qty_delta, 'at', sd.posted_at) ORDER BY sd.posted_at, ms.seq)
      FROM app.movement_serials ms
      JOIN app.stock_movements sm ON sm.company_id = ms.company_id AND sm.warehouse_id = ms.warehouse_id AND sm.variant_id = ms.variant_id AND sm.seq = ms.seq
      JOIN app.stock_documents sd ON sd.company_id = sm.company_id AND sd.id = sm.document_id
      WHERE ms.company_id = c AND ms.unit_id = u.id AND app_private.can('inventory.view', NULL, ms.warehouse_id)), '[]'::jsonb)
  FROM app.serial_units u WHERE u.company_id = c AND u.id = p_unit
    AND (u.warehouse_id IS NULL OR app_private.can('inventory.view', NULL, u.warehouse_id));
END $$;

CREATE FUNCTION app.list_serials(p_warehouse uuid, p_variant uuid, p_after uuid)
RETURNS TABLE (id uuid, variant_id uuid, warehouse_id uuid, disposition text, identifiers jsonb, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('inventory.view');
  RETURN QUERY SELECT u.id, u.variant_id, u.warehouse_id, u.disposition,
    (SELECT jsonb_agg(jsonb_build_object('kind', s.kind, 'value', s.value) ORDER BY s.kind) FROM app.serial_identifiers s WHERE s.company_id = c AND s.unit_id = u.id),
    u.version
  FROM app.serial_units u
  WHERE u.company_id = c
    AND (p_warehouse IS NULL OR u.warehouse_id = p_warehouse)
    AND (p_variant IS NULL OR u.variant_id = p_variant)
    AND (p_after IS NULL OR u.id > p_after)
    AND (u.warehouse_id IS NULL OR app_private.can('inventory.view', NULL, u.warehouse_id))
  ORDER BY u.id LIMIT 101;
END $$;

GRANT EXECUTE ON FUNCTION app.find_serial(text), app.read_serial_history(uuid), app.list_serials(uuid, uuid, uuid) TO qayd_app;
