-- R6-4 الجزء ج (C7–C9): تكلفة الاستبدال اليوم وتنبيهات الهامش. قراءة فقط: لا قيد ولا حركة ولا تعديل تكلفة ولا سعر بيع.
-- الاستبدال = آخر سعر شراء للقطعة من فاتورة مرحّلة (صافي الخصم بالوحدة الأساسية) × سعر الموازي المعتمد + نصيب القطعة
-- من التكاليف الإضافية المرحّلة على سطر تلك الفاتورة (بالعملة الأساسية المجمَّدة). صنف بلا فاتورة ⇒ no_purchase.
SET LOCAL ROLE qayd_owner;

-- 1. حد التنبيه في «إعدادات الفواتير»: margin_alert_pct (0–100، افتراضياً 25). نسخة 0081 + المفتاح الجديد -------
CREATE OR REPLACE FUNCTION app_private.do_invoice_settings_set(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_kind text := p ->> 'kind';
  v_s jsonb := p -> 'settings';
  s app.document_ui_settings;
  v_ver integer;
BEGIN
  PERFORM app_private.require('settings.manage');
  IF coalesce(v_kind, '') NOT IN ('purchase_invoice', 'purchase_order', 'purchase_receipt', 'landed_cost', 'purchase_return') THEN
    PERFORM app_private.invalid('kind');
  END IF;
  IF jsonb_typeof(v_s) IS DISTINCT FROM 'object'
     OR (v_s - '{required_columns,hidden_columns,require_supplier_no,default_settlement,default_rate_basis,print_format,show_last_price,match_tolerance_pct,default_lc_method,margin_alert_pct}'::text[]) <> '{}'::jsonb
     OR EXISTS (SELECT 1 FROM unnest('{required_columns,hidden_columns}'::text[]) k WHERE v_s ? k AND (jsonb_typeof(v_s -> k) <> 'array' OR jsonb_array_length(v_s -> k) > 40
                OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_s -> k) e WHERE jsonb_typeof(e) <> 'string' OR (e #>> '{}') !~ '^[a-z][a-z0-9_]{0,29}$')))
     OR EXISTS (SELECT 1 FROM unnest('{require_supplier_no,show_last_price}'::text[]) k WHERE v_s ? k AND jsonb_typeof(v_s -> k) <> 'boolean')
     OR (v_s ? 'default_settlement' AND coalesce(v_s ->> 'default_settlement', '') NOT IN ('credit', 'cash'))
     OR (v_s ? 'default_rate_basis' AND coalesce(v_s ->> 'default_rate_basis', '') NOT IN ('official', 'market', 'actual'))
     OR (v_s ? 'print_format' AND coalesce(v_s ->> 'print_format', '') NOT IN ('a4', 'receipt80'))
     OR (v_s ? 'match_tolerance_pct' AND (jsonb_typeof(v_s -> 'match_tolerance_pct') <> 'number' OR (v_s ->> 'match_tolerance_pct')::numeric NOT BETWEEN 0 AND 100))
     OR (v_s ? 'margin_alert_pct' AND (v_kind <> 'purchase_invoice' OR jsonb_typeof(v_s -> 'margin_alert_pct') <> 'number' OR (v_s ->> 'margin_alert_pct')::numeric NOT BETWEEN 0 AND 100))
     OR (v_s ? 'default_lc_method' AND coalesce(v_s ->> 'default_lc_method', '') NOT IN ('value', 'qty', 'weight', 'volume', 'manual')) THEN
    PERFORM app_private.invalid('settings');
  END IF;
  SELECT * INTO s FROM app.document_ui_settings x WHERE x.company_id = c AND x.doc_kind = v_kind FOR UPDATE;
  IF s.doc_kind IS NOT NULL AND (p -> 'version') IS DISTINCT FROM to_jsonb(s.version) THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = s.version::text;
  END IF;
  INSERT INTO app.document_ui_settings AS x (company_id, doc_kind, settings, updated_by) VALUES (c, v_kind, v_s, app.user_id())
  ON CONFLICT (company_id, doc_kind) DO UPDATE SET settings = EXCLUDED.settings, updated_by = EXCLUDED.updated_by
  RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'invoice_settings_set', c);
  RETURN app_private.res('document_ui_settings', c, v_ver);
END $$;

-- 2. القراءة (C7، C8): صف لكل متغير فعّال. status: no_purchase | no_rate | ok. المعتمد يُستعمل وحده،
-- والمقترح المعلّق يُعاد بجانبه بتاريخه للعرض فقط. الفاتورة الأخيرة من الفروع المسموح بها لمن يقرأ.
CREATE FUNCTION app.read_replacement_costs(p_q text, p_alerts text, p_variant uuid, p_after uuid)
RETURNS TABLE (id uuid, product_id uuid, name text, label text, sku text, sale_price numeric, status text,
  invoice_id uuid, invoice_number text, invoice_date date, currency text, unit_tx numeric, invoice_rate numeric, landed_unit numeric,
  rate_used numeric, rate_at timestamptz, proposal_rate numeric, proposal_at timestamptz,
  replacement numeric, margin_pct numeric, alert_pct numeric, alert boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  k constant text[] := '{procurement.view,procurement.invoice,reports.finance}';
  v_base text := (SELECT x.base_currency FROM app.companies x WHERE x.id = c);
  v_pct numeric := 25;
  v_br uuid[];
BEGIN
  IF NOT app_private.has_any_scope(k) THEN
    PERFORM app_private.require_any('procurement.view');
  END IF;
  IF p_alerts IS NOT NULL AND p_alerts NOT IN ('only') THEN
    PERFORM app_private.invalid('alerts');
  END IF;
  SELECT coalesce((x.settings ->> 'margin_alert_pct')::numeric, 25) INTO v_pct FROM app.document_ui_settings x WHERE x.company_id = c AND x.doc_kind = 'purchase_invoice';
  v_pct := coalesce(v_pct, 25);
  SELECT coalesce(array_agg(b.id), '{}') INTO v_br FROM app.branches b WHERE b.company_id = c AND app_private.can_any(k, b.id, NULL);
  RETURN QUERY
  WITH v AS (
    SELECT pv.id, pv.product_id, p.name, pv.label, pv.sku, coalesce(pv.price, p.price) AS price
    FROM app.product_variants pv JOIN app.products p ON p.company_id = pv.company_id AND p.id = pv.product_id
    WHERE pv.company_id = c AND pv.status = 'active' AND (p_after IS NULL OR pv.id > p_after) AND (p_variant IS NULL OR pv.id = p_variant)
      AND (p_q IS NULL OR app_private.q_match(p_q, p.name, pv.label, pv.sku))
  ), last AS (
    SELECT v.*, li.invoice_id, li.line_no, li.inv_branch, li.inv_year, li.inv_no, li.doc_date AS inv_date, li.currency AS inv_cur, li.rate AS inv_rate,
      li.unit_tx AS u_tx, li.base_qty
    FROM v LEFT JOIN LATERAL (
      SELECT l.invoice_id, l.line_no, i.branch_id AS inv_branch, i.year AS inv_year, i.no AS inv_no, i.doc_date, i.currency, i.rate,
        l.net_tx / (l.qty * l.factor) AS unit_tx, l.qty * l.factor AS base_qty
      FROM app.purchase_invoice_lines l JOIN app.purchase_invoices i ON i.company_id = l.company_id AND i.id = l.invoice_id
      WHERE l.company_id = c AND l.variant_id = v.id AND i.status = 'posted' AND i.branch_id = ANY (v_br)
      ORDER BY i.doc_date DESC, i.posted_at DESC, l.line_no DESC LIMIT 1) li ON true
  ), r AS (
    SELECT l.*,
      (SELECT sum(a.total_base) FROM app.landed_cost_allocations a JOIN app.landed_costs lc ON lc.company_id = a.company_id AND lc.id = a.landed_cost_id
       WHERE a.company_id = c AND a.invoice_id = l.invoice_id AND a.invoice_line_no = l.line_no AND lc.status = 'posted') / nullif(l.base_qty, 0) AS lc_unit,
      ap.rate AS ap_rate, ap.effective_at AS ap_at, pr.rate AS pr_rate, pr.effective_at AS pr_at
    FROM last l
    LEFT JOIN LATERAL (SELECT x.rate, x.effective_at FROM app.fx_rates x
      WHERE x.company_id = c AND x.currency = l.inv_cur AND l.inv_cur <> v_base AND x.rate_type = 'market' AND x.status = 'approved'
      ORDER BY x.effective_at DESC, x.approved_at DESC LIMIT 1) ap ON true
    LEFT JOIN LATERAL (SELECT x.rate, x.effective_at FROM app.fx_rates x
      WHERE x.company_id = c AND x.currency = l.inv_cur AND l.inv_cur <> v_base AND x.source = 'dinarix' AND x.status = 'pending'
      ORDER BY x.effective_at DESC LIMIT 1) pr ON true
  ), z AS (
    SELECT r.*,
      CASE WHEN r.invoice_id IS NULL THEN 'no_purchase' WHEN r.inv_cur <> v_base AND r.ap_rate IS NULL THEN 'no_rate' ELSE 'ok' END AS st,
      CASE WHEN r.invoice_id IS NULL THEN NULL WHEN r.inv_cur = v_base THEN 1::numeric ELSE r.ap_rate END AS used
    FROM r
  ), m AS (
    SELECT z.*, round(z.u_tx * z.used + coalesce(z.lc_unit, 0), 3) AS repl FROM z
  ), o AS (
    SELECT m.*, CASE WHEN m.repl IS NOT NULL AND m.price > 0 THEN round((m.price - m.repl) * 100 / m.price, 3) END AS mg FROM m
  )
  SELECT o.id, o.product_id, o.name, o.label, o.sku, o.price, o.st,
    o.invoice_id, CASE WHEN o.inv_no IS NOT NULL THEN app_private.document_number(o.inv_branch, 'purchase_invoice', o.inv_year, o.inv_no) END,
    o.inv_date, o.inv_cur, round(o.u_tx, 6), o.inv_rate, round(o.lc_unit, 6),
    o.used, CASE WHEN o.inv_cur <> v_base THEN o.ap_at END, o.pr_rate, o.pr_at,
    o.repl, o.mg, v_pct, coalesce(o.mg < v_pct, false)
  FROM o
  WHERE p_alerts IS NULL OR coalesce(o.mg < v_pct, false)
  ORDER BY o.id LIMIT 101;
END $$;
GRANT EXECUTE ON FUNCTION app.read_replacement_costs(text, text, uuid, uuid) TO qayd_app;
