-- الترحيل 0128: دعم صور الأصناف بصيغة WebP في البطاقة وقائمة الأصناف ونقطة البيع (POS)
-- يُحفظ الرابط النسبي الآمن فقط داخل app.products (لا ثنائيات ولا Base64 في قاعدة البيانات).
SET LOCAL ROLE qayd_owner;

-- 1. عمود صورة الصنف مع قيد صارم يقبل فقط مسار WebP نسبي خاص بالشركة والصنف
ALTER TABLE app.products
  ADD COLUMN IF NOT EXISTS image_url text
  CHECK (image_url IS NULL OR image_url ~ '^/api/v2/media/products/[0-9a-f-]{36}/[0-9a-f-]{36}-[0-9a-f]{16}\.webp$');

-- 2. دالة آمنة لتعيين أو إزالة صورة الصنف (تتحقق من صلاحية catalog.manage وربط الشركة والصنف)
CREATE OR REPLACE FUNCTION app.set_product_image(p_product uuid, p_image_url text)
RETURNS TABLE (id uuid, image_url text, previous_image_url text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_old text;
BEGIN
  PERFORM app_private.require_any('catalog.manage');
  IF p_image_url IS NOT NULL AND p_image_url !~ ('^/api/v2/media/products/' || c::text || '/' || p_product::text || '-[0-9a-f]{16}\.webp$') THEN
    PERFORM app_private.invalid('image');
  END IF;

  SELECT p.image_url INTO v_old
  FROM app.products p
  WHERE p.company_id = c AND p.id = p_product
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;

  UPDATE app.products p
  SET image_url = p_image_url, updated_at = now()
  WHERE p.company_id = c AND p.id = p_product;

  RETURN QUERY SELECT p_product, p_image_url, v_old;
END $$;
GRANT EXECUTE ON FUNCTION app.set_product_image(uuid, text) TO qayd_app;

-- 3. تحديث app.list_items لإرجاع image_url في قائمة الأصناف
DROP FUNCTION app.list_items(text, text, text, text, uuid, text, integer, uuid);
CREATE FUNCTION app.list_items(p_q text, p_tracking text, p_category text, p_brand text, p_warehouse uuid, p_stock text, p_le integer, p_after uuid)
RETURNS TABLE (id uuid, code text, name text, kind text, category_id uuid, category text, category_code text, brand_id uuid, brand text,
  base_unit text, price numeric, status text, tracking text, variants integer, barcode text, on_hand numeric, version integer, image_url text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  q text := nullif(lower(btrim(p_q)), '');
  qc text := app_private.norm_code(nullif(btrim(p_q), ''));
BEGIN
  PERFORM app_private.require_any('catalog.view');
  IF p_warehouse IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.warehouses w WHERE w.company_id = c AND w.id = p_warehouse AND app_private.can('inventory.view', NULL, w.id)) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  RETURN QUERY SELECT p.id, p.code, p.name, p.kind, p.category_id, cat.name, cat.code, p.brand_id, br.name, p.base_unit, p.price, p.status, app_private.tracking_of(p),
    (SELECT count(*)::integer FROM app.product_variants v WHERE v.company_id = c AND v.product_id = p.id),
    (SELECT b.barcode FROM app.variant_barcodes b JOIN app.product_variants v ON v.company_id = b.company_id AND v.id = b.variant_id
      WHERE b.company_id = c AND v.product_id = p.id ORDER BY b.unit_id NULLS FIRST, v.id, b.created_at, b.barcode LIMIT 1),
    oh.qty, p.version, p.image_url
  FROM app.products p
  LEFT JOIN app.categories cat ON cat.company_id = p.company_id AND cat.id = p.category_id
  LEFT JOIN app.brands br ON br.company_id = p.company_id AND br.id = p.brand_id
  CROSS JOIN LATERAL (SELECT CASE WHEN p.kind <> 'service' THEN (SELECT coalesce(sum(s.on_hand), 0) FROM app.stock_balances s
      JOIN app.product_variants v ON v.company_id = s.company_id AND v.id = s.variant_id
      WHERE s.company_id = c AND v.product_id = p.id AND (p_warehouse IS NULL OR s.warehouse_id = p_warehouse)
        AND app_private.can('inventory.view', NULL, s.warehouse_id, NULL, app_private.activity_list(p.activity_id))) END AS qty) oh
  WHERE p.company_id = c AND (p_after IS NULL OR p.id > p_after)
    AND (p_tracking IS NULL OR app_private.tracking_of(p) = p_tracking)
    AND (p_category IS NULL OR (p_category ~ '^[0-9]{1,20}$' AND cat.code LIKE p_category || '%'))
    AND (p_brand IS NULL OR (p_brand = 'none' AND p.brand_id IS NULL)
      OR (lower(p_brand) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' AND p.brand_id = CASE WHEN p_brand <> 'none' THEN lower(p_brand)::uuid END))
    AND (p_stock IS NULL OR (p_stock = 'in' AND oh.qty > 0) OR (p_stock = 'out' AND oh.qty = 0) OR (p_stock = 'le' AND oh.qty <= coalesce(p_le, 0)))
    AND (q IS NULL OR lower(p.name) LIKE '%' || q || '%' OR p.code = btrim(p_q)
      OR EXISTS (SELECT 1 FROM app.variant_barcodes b JOIN app.product_variants v ON v.company_id = b.company_id AND v.id = b.variant_id
                 WHERE b.company_id = c AND b.barcode = qc AND v.product_id = p.id)
      OR EXISTS (SELECT 1 FROM app.product_variants v WHERE v.company_id = c AND v.product_id = p.id AND v.sku = qc))
  ORDER BY p.id LIMIT 101;
END $$;
GRANT EXECUTE ON FUNCTION app.list_items(text, text, text, text, uuid, text, integer, uuid) TO qayd_app;

-- 4. تحديث app.read_item لإرجاع image_url في بطاقة الصنف
DROP FUNCTION app.read_item(uuid);
CREATE FUNCTION app.read_item(p_product uuid)
RETURNS TABLE (id uuid, code text, name text, kind text, category_id uuid, category text, category_code text, brand_id uuid, brand text, base_unit text, price numeric, status text, tracking jsonb,
  variants jsonb, balances jsonb, version integer, base_unit_lock text, options jsonb, extras jsonb, fields jsonb, image_url text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('catalog.view');
  RETURN QUERY SELECT p.id, p.code, p.name, p.kind, p.category_id, cat.name, cat.code, p.brand_id, br.name, p.base_unit, p.price, p.status,
    jsonb_build_object('kind', app_private.tracking_of(p), 'lot', p.track_lot, 'expiry', p.track_expiry, 'serial', p.track_serial, 'valuation', p.valuation),
    (SELECT coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'label', v.label, 'sku', v.sku, 'price', coalesce(v.price, p.price), 'status', v.status,
        'values', (SELECT coalesce(jsonb_agg(vv.value_id ORDER BY o.position), '[]') FROM app.variant_values vv
          JOIN app.product_options o ON o.company_id = vv.company_id AND o.product_id = vv.product_id AND o.definition_id = vv.definition_id
          WHERE vv.company_id = c AND vv.variant_id = v.id),
        'units', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'unit', u.unit, 'factor', u.factor, 'price', u.price, 'parent', u.parent_unit_id,
            'contains', u.contains, 'buyDefault', u.buy_default, 'sellDefault', u.sell_default, 'canBuy', u.can_buy, 'canSell', u.can_sell) ORDER BY u.factor, u.position), '[]')
          FROM app.variant_units u WHERE u.company_id = c AND u.variant_id = v.id AND u.status = 'active'),
        'barcodes', (SELECT coalesce(jsonb_agg(jsonb_build_object('barcode', b.barcode, 'unit', b.unit_id, 'unitName', coalesce(u.unit, p.base_unit),
            'internal', b.barcode ~ '^200[0-9]{10}$') ORDER BY b.unit_id NULLS FIRST, b.created_at, b.barcode), '[]')
          FROM app.variant_barcodes b LEFT JOIN app.variant_units u ON u.company_id = b.company_id AND u.id = b.unit_id
          WHERE b.company_id = c AND b.variant_id = v.id AND (u.id IS NULL OR u.status = 'active'))) ORDER BY v.created_at, v.id), '[]')
     FROM app.product_variants v WHERE v.company_id = c AND v.product_id = p.id),
    (SELECT coalesce(jsonb_agg(jsonb_build_object('warehouse', w.id, 'name', w.name, 'variant', s.variant_id, 'onHand', s.on_hand)
        || CASE WHEN app_private.can('inventory.adjust', NULL, w.id, NULL, app_private.activity_list(p.activity_id)) THEN jsonb_build_object('value', s.value) ELSE '{}' END
        ORDER BY w.code, s.variant_id), '[]')
     FROM app.stock_balances s JOIN app.product_variants v ON v.company_id = s.company_id AND v.id = s.variant_id
     JOIN app.warehouses w ON w.company_id = s.company_id AND w.id = s.warehouse_id
     WHERE s.company_id = c AND v.product_id = p.id AND app_private.can('inventory.view', NULL, w.id, NULL, app_private.activity_list(p.activity_id))),
    p.version,
    app_private.base_unit_lock(c, p.id),
    (SELECT coalesce(jsonb_agg(jsonb_build_object('definition', d.id, 'name', d.name,
        'values', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', av.id, 'value', av.value) ORDER BY av.position, av.value), '[]')
          FROM app.attribute_values av WHERE av.company_id = c AND av.definition_id = d.id)) ORDER BY o.position), '[]')
     FROM app.product_options o JOIN app.attribute_definitions d ON d.company_id = o.company_id AND d.id = o.definition_id
     WHERE o.company_id = c AND o.product_id = p.id),
    (SELECT coalesce(jsonb_agg(jsonb_build_object('value', e.value_id, 'extra', e.price_extra) ORDER BY e.value_id), '[]')
     FROM app.product_value_extras e WHERE e.company_id = c AND e.product_id = p.id),
    (SELECT coalesce(jsonb_agg(jsonb_build_object('field', fv.field_id, 'value', coalesce(to_jsonb(fv.value_text), to_jsonb(fv.value_number), to_jsonb(fv.value_date), to_jsonb(fv.value_bool)),
        'text', app_private.field_text(fv)) ORDER BY fv.field_id), '[]')
     FROM app.product_field_values fv WHERE fv.company_id = c AND fv.product_id = p.id),
    p.image_url
  FROM app.products p
  LEFT JOIN app.categories cat ON cat.company_id = p.company_id AND cat.id = p.category_id
  LEFT JOIN app.brands br ON br.company_id = p.company_id AND br.id = p.brand_id
  WHERE p.company_id = c AND p.id = p_product;
END $$;
GRANT EXECUTE ON FUNCTION app.read_item(uuid) TO qayd_app;

-- 5. تحديث app.pos_catalog لإرجاع image_url في نقطة البيع مع الحفاظ على تحسين WITH paged من الترحيل 0126
DROP FUNCTION app.pos_catalog(text, uuid, integer);
CREATE FUNCTION app.pos_catalog(p_query text DEFAULT NULL, p_register uuid DEFAULT NULL, p_limit integer DEFAULT 200)
RETURNS TABLE (variant_id uuid, product_id uuid, product_name text, variant_label text, sku text, barcode text, plu text,
  category text, base_unit text, price numeric, source text, units jsonb, on_hand numeric, groups uuid[], image_url text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  r app.pos_registers := app_private.pos_read_register(p_register);
  c uuid := r.company_id;
  q text := nullif(app_private.norm_value(coalesce(p_query, '')), '');
  v_today date := app_private.company_today(app.company_id());
BEGIN
  PERFORM app_private.require_any('pos.sell');
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 500 THEN
    PERFORM app_private.invalid('limit');
  END IF;
  RETURN QUERY
  WITH paged AS (
    SELECT v.id AS variant_id, pr.id AS product_id, pr.name AS product_name, v.label AS variant_label,
      v.sku, v.plu, cat.name AS category, pr.base_unit, pr.image_url
    FROM app.product_variants v
    JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id AND pr.status = 'active' AND pr.kind <> 'material'
    LEFT JOIN app.categories cat ON cat.company_id = pr.company_id AND cat.id = pr.category_id
    WHERE v.company_id = c AND v.status = 'active'
      AND (q IS NULL OR app_private.norm_value(pr.name) LIKE '%' || q || '%' OR app_private.norm_value(coalesce(v.label, '')) LIKE '%' || q || '%'
        OR v.sku = upper(q) OR v.plu = q OR EXISTS (SELECT 1 FROM app.variant_barcodes b WHERE b.company_id = c AND b.variant_id = v.id AND b.barcode = upper(q)))
    ORDER BY pr.name, v.label NULLS FIRST
    LIMIT p_limit
  )
  SELECT p.variant_id, p.product_id, p.product_name, p.variant_label, p.sku,
    (SELECT min(b.barcode) FROM app.variant_barcodes b WHERE b.company_id = c AND b.variant_id = p.variant_id AND b.unit_id IS NULL),
    p.plu, p.category, p.base_unit, z.price, z.source,
    (SELECT coalesce(jsonb_agg(jsonb_build_object('unit', u.unit, 'factor', u.factor, 'default', u.sell_default) ORDER BY u.factor), '[]')
     FROM app.variant_units u WHERE u.company_id = c AND u.variant_id = p.variant_id AND u.status = 'active' AND u.can_sell),
    coalesce((SELECT sb.on_hand FROM app.stock_balances sb WHERE sb.company_id = c AND sb.warehouse_id = r.default_warehouse_id AND sb.variant_id = p.variant_id), 0)::numeric,
    (SELECT coalesce(array_agg(gi.group_id), '{}') FROM app.pos_quick_group_items gi
     JOIN app.pos_quick_groups g ON g.company_id = gi.company_id AND g.id = gi.group_id AND g.status = 'active'
     WHERE gi.company_id = c AND gi.product_id = p.product_id),
    p.image_url
  FROM paged p
  CROSS JOIN LATERAL app_private.resolve_price_core(p.variant_id, NULL, NULL, r.branch_id, v_today) z
  ORDER BY p.product_name, p.variant_label NULLS FIRST;
END $$;
GRANT EXECUTE ON FUNCTION app.pos_catalog(text, uuid, integer) TO qayd_app;
