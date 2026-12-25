-- الترحيل 0129: تسريع البحث العربي في نقطة البيع (pos_catalog) عبر فهارس pg_trgm على norm_value
-- وتقسيم فروع البحث إلى UNION مفهرس، وتسريع حركة الأصناف (list_movements) عبر حصر الصفحة (LIMIT 101)
-- باستخدام فهرس stock_movements_key_idx وتأجيل document_number واختبار الصلاحية per-row.
-- يحافظ على نفس التواقيع والنتائج والترتيب والصلاحيات تماماً دون أي تغيير سلوكي.
SET LOCAL ROLE qayd_owner;

-- 1. فهارس pg_trgm GIN مطابقة تماماً لتعبير app_private.norm_value المستعمل في app.pos_catalog
DO $$
DECLARE
  v_schema text;
BEGIN
  SELECT n.nspname INTO v_schema
  FROM pg_extension e
  JOIN pg_namespace n ON n.oid = e.extnamespace
  WHERE e.extname = 'pg_trgm';
  IF v_schema IS NOT NULL THEN
    EXECUTE format(
      'CREATE INDEX IF NOT EXISTS products_norm_name_trgm_idx ON app.products USING gin (app_private.norm_value(name) %I.gin_trgm_ops)',
      v_schema
    );
    EXECUTE format(
      'CREATE INDEX IF NOT EXISTS product_variants_norm_label_trgm_idx ON app.product_variants USING gin (app_private.norm_value(coalesce(label, '''')) %I.gin_trgm_ops)',
      v_schema
    );
  END IF;
END $$;

-- 2. app.pos_catalog: نفس التوقيع والنتائج والترتيب تماماً (بما فيها image_url من 0128)،
-- مع فصل مسار q IS NOT NULL إلى فروع UNION يستفيد كل منها من فهرسه (trgm / sku / plu / barcode).
CREATE OR REPLACE FUNCTION app.pos_catalog(p_query text DEFAULT NULL, p_register uuid DEFAULT NULL, p_limit integer DEFAULT 200)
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

  IF q IS NULL THEN
    RETURN QUERY
    WITH paged AS (
      SELECT v.id AS variant_id, pr.id AS product_id, pr.name AS product_name, v.label AS variant_label,
        v.sku, v.plu, cat.name AS category, pr.base_unit, pr.image_url
      FROM app.product_variants v
      JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id AND pr.status = 'active' AND pr.kind <> 'material'
      LEFT JOIN app.categories cat ON cat.company_id = pr.company_id AND cat.id = pr.category_id
      WHERE v.company_id = c AND v.status = 'active'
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
  ELSE
    RETURN QUERY
    WITH matched AS (
      SELECT v.id AS variant_id
      FROM app.products pr
      JOIN app.product_variants v ON v.company_id = pr.company_id AND v.product_id = pr.id AND v.status = 'active'
      WHERE pr.company_id = c AND pr.status = 'active' AND pr.kind <> 'material'
        AND app_private.norm_value(pr.name) LIKE '%' || q || '%'
      UNION
      SELECT v.id
      FROM app.product_variants v
      WHERE v.company_id = c AND v.status = 'active'
        AND app_private.norm_value(coalesce(v.label, '')) LIKE '%' || q || '%'
      UNION
      SELECT v.id
      FROM app.product_variants v
      WHERE v.company_id = c AND v.status = 'active'
        AND lower(v.sku) = q AND v.sku = upper(q)
      UNION
      SELECT v.id
      FROM app.product_variants v
      WHERE v.company_id = c AND v.status = 'active'
        AND v.plu = q
      UNION
      SELECT b.variant_id
      FROM app.variant_barcodes b
      WHERE b.company_id = c AND b.barcode = upper(q)
    ),
    paged AS (
      SELECT v.id AS variant_id, pr.id AS product_id, pr.name AS product_name, v.label AS variant_label,
        v.sku, v.plu, cat.name AS category, pr.base_unit, pr.image_url
      FROM matched m
      JOIN app.product_variants v ON v.company_id = c AND v.id = m.variant_id AND v.status = 'active'
      JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id AND pr.status = 'active' AND pr.kind <> 'material'
      LEFT JOIN app.categories cat ON cat.company_id = pr.company_id AND cat.id = pr.category_id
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
  END IF;
END $$;

-- 3. app.list_movements: حصر الصفحة (LIMIT 101) أولاً مع فهرس stock_movements_key_idx
-- وفحص scope_is_all مرة واحدة وتأجيل document_number واختبار inventory.adjust لما بعد LIMIT 101.
CREATE OR REPLACE FUNCTION app.list_movements(p_variant uuid, p_warehouse uuid, p_type text, p_from date, p_to date, p_after uuid)
RETURNS TABLE (id uuid, at timestamptz, document_id uuid, number text, type text, type_name text, warehouse_id uuid, warehouse text,
  variant_id uuid, product_id uuid, code text, name text, label text, base_unit text, qty numeric, on_hand_after numeric, value numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  tz text := (SELECT x.timezone FROM app.companies x WHERE x.id = c);
  v_view_all boolean;
  v_adjust_all boolean;
BEGIN
  PERFORM app_private.require_any('inventory.view');
  v_view_all := app_private.scope_is_all('inventory.view');
  v_adjust_all := app_private.scope_is_all('inventory.adjust');

  RETURN QUERY
  WITH paged AS (
    SELECT app_private.movement_key(m.document_id, m.line_no) AS move_id,
      d.occurred_at, d.id AS doc_id, d.branch_id, d.year, d.no, d.type AS doc_type, t.name AS doc_type_name,
      w.id AS wh_id, w.name AS wh_name,
      v.id AS var_id, p.id AS prod_id, p.code AS prod_code, p.name AS prod_name, p.activity_id,
      v.label AS var_label, p.base_unit AS prod_base_unit,
      m.qty_delta, m.on_hand_after, m.value_delta
    FROM app.stock_movements m
    JOIN app.stock_documents d ON d.company_id = m.company_id AND d.id = m.document_id
    JOIN app.stock_movement_types t ON t.key = d.type
    JOIN app.warehouses w ON w.company_id = m.company_id AND w.id = m.warehouse_id
    JOIN app.product_variants v ON v.company_id = m.company_id AND v.id = m.variant_id
    JOIN app.products p ON p.company_id = v.company_id AND p.id = v.product_id
    WHERE m.company_id = c
      AND (p_variant IS NULL OR m.variant_id = p_variant)
      AND (p_warehouse IS NULL OR m.warehouse_id = p_warehouse)
      AND (p_type IS NULL OR d.type = p_type)
      AND (p_from IS NULL OR (d.occurred_at AT TIME ZONE tz)::date >= p_from)
      AND (p_to IS NULL OR (d.occurred_at AT TIME ZONE tz)::date <= p_to)
      AND (p_after IS NULL OR app_private.movement_key(m.document_id, m.line_no) < p_after)
      AND (v_view_all OR app_private.can('inventory.view', NULL, m.warehouse_id, NULL, app_private.activity_list(p.activity_id)))
    ORDER BY app_private.movement_key(m.document_id, m.line_no) DESC
    LIMIT 101
  )
  SELECT x.move_id, x.occurred_at, x.doc_id,
    app_private.document_number(x.branch_id, 'stock', x.year, x.no),
    x.doc_type, x.doc_type_name, x.wh_id, x.wh_name,
    x.var_id, x.prod_id, x.prod_code, x.prod_name, x.var_label, x.prod_base_unit,
    x.qty_delta, x.on_hand_after,
    CASE WHEN v_adjust_all OR app_private.can('inventory.adjust', NULL, x.wh_id, NULL, app_private.activity_list(x.activity_id)) THEN x.value_delta END
  FROM paged x
  ORDER BY x.move_id DESC;
END $$;
