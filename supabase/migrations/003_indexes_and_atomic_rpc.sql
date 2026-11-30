-- ==============================================================================
-- مشروعي من بيتي — Migration 003: Advanced Indexes & Atomic Transactional RPCs
-- مصمم لتحمل آلاف المشاريع (Multi-Tenant) واستعلامات سريعة بدون Sequential Scans
-- ==============================================================================

-- 1. فهارس المفاتيح الأجنبية (Foreign Key Indexes — تمنع إبطاء JOIN وON DELETE)
CREATE INDEX IF NOT EXISTS idx_project_members_user ON public.project_members(user_id, project_id);
CREATE INDEX IF NOT EXISTS idx_subscriptions_project_status ON public.subscriptions(project_id, status, expires_at DESC);
CREATE INDEX IF NOT EXISTS idx_sub_payments_project_date ON public.subscription_payments(project_id, paid_at DESC);
CREATE INDEX IF NOT EXISTS idx_suppliers_project ON public.suppliers(project_id, name);
CREATE INDEX IF NOT EXISTS idx_products_project_active ON public.products(project_id, is_active, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_recipes_product ON public.product_recipes(product_id, inventory_item_id);
CREATE INDEX IF NOT EXISTS idx_recipes_inventory ON public.product_recipes(inventory_item_id);
CREATE INDEX IF NOT EXISTS idx_order_items_order ON public.order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_order_items_product ON public.order_items(project_id, product_id);
CREATE INDEX IF NOT EXISTS idx_payments_order ON public.payments(order_id, paid_at DESC);
CREATE INDEX IF NOT EXISTS idx_payments_invoice ON public.payments(invoice_id, paid_at DESC);
CREATE INDEX IF NOT EXISTS idx_payments_project_date ON public.payments(project_id, paid_at DESC);
CREATE INDEX IF NOT EXISTS idx_campaigns_project_date ON public.marketing_campaigns(project_id, start_date DESC);

-- 2. الفهارس الجزئية (Partial Indexes — صغيرة جداً وفائقة السرعة للحالات الساخنة فقط)
-- الطلبيات النشطة فقط (لشاشة مركز القيادة ومتابعة المندوبين)
CREATE INDEX IF NOT EXISTS idx_orders_active_hot
  ON public.orders(project_id, delivery_date, status)
  WHERE status NOT IN ('delivered', 'cancelled', 'returned');

-- الفواتير غير المسددة بالكامل فقط (لحساب الذمم Receivables فورياً)
CREATE INDEX IF NOT EXISTS idx_invoices_unpaid_hot
  ON public.invoices(project_id, issued_at DESC)
  INCLUDE (total_lyd, paid_lyd)
  WHERE status IN ('unpaid', 'partial');

-- نواقص المخزون فقط (لتنبيهات مركز القيادة)
CREATE INDEX IF NOT EXISTS idx_inventory_low_stock_hot
  ON public.inventory_items(project_id, qty, min_qty)
  WHERE qty <= min_qty;

-- الاشتراكات النشطة فقط (لتسريع التحقق من الصلاحية في كل Request)
CREATE INDEX IF NOT EXISTS idx_subscriptions_active_hot
  ON public.subscriptions(project_id, expires_at DESC)
  WHERE status = 'active';

-- 3. فهارس تغطية (Covering Indexes) لتقارير الأرباح والخسائر بدون Heap Fetch
CREATE INDEX IF NOT EXISTS idx_ledger_pnl_covering
  ON public.financial_ledger(project_id, entry_date DESC, entry_type)
  INCLUDE (amount_lyd, direction, category);

-- 4. فهرس بحث سريع للعملاء برقم الهاتف داخل كل مشروع
CREATE INDEX IF NOT EXISTS idx_customers_project_phone
  ON public.customers(project_id, phone)
  WHERE phone IS NOT NULL;

-- 5. دالة ذرية (Atomic RPC) لتسليم الطلبية: خصم المخزون بالـ BOM + إصدار فاتورة واحدة بدون تكرار
-- تستخدم SELECT ... FOR UPDATE لمنع تضارب الطلبات المتزامنة (Race Conditions)
CREATE OR REPLACE FUNCTION public.deliver_order_atomic(
  p_project_id UUID,
  p_order_id UUID,
  p_collect_remaining BOOLEAN DEFAULT TRUE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_item RECORD;
  v_recipe RECORD;
  v_total_cogs NUMERIC(12,3) := 0;
  v_invoice_id UUID;
  v_invoice_no TEXT;
  v_remaining NUMERIC(12,3);
BEGIN
  -- التحقق من صلاحية المستخدم على المشروع
  IF NOT public.is_project_member(p_project_id) THEN
    RAISE EXCEPTION 'FORBIDDEN: لا تملك صلاحية على هذا المشروع';
  END IF;

  -- قفل صف الطلبية لمنع التنفيذ المتزامن المزدوج
  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id AND project_id = p_project_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: الطلبية غير موجودة';
  END IF;

  IF v_order.status IN ('cancelled', 'returned') THEN
    RAISE EXCEPTION 'INVALID_STATE: لا يمكن تسليم طلبية ملغية أو مرتجعة';
  END IF;

  -- 1) خصم المخزون المرتبط بالوصفات فقط مرة واحدة (Idempotent)
  IF NOT v_order.stock_deducted THEN
    FOR v_item IN
      SELECT oi.product_id, oi.qty, oi.unit_cost_lyd
      FROM public.order_items oi
      WHERE oi.order_id = v_order.id AND oi.project_id = p_project_id
    LOOP
      IF v_item.product_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.product_recipes pr WHERE pr.product_id = v_item.product_id
      ) THEN
        FOR v_recipe IN
          SELECT pr.inventory_item_id, pr.qty_per_unit, ii.unit_cost_lyd
          FROM public.product_recipes pr
          JOIN public.inventory_items ii ON ii.id = pr.inventory_item_id
          WHERE pr.product_id = v_item.product_id AND pr.project_id = p_project_id
          FOR UPDATE OF ii
        LOOP
          UPDATE public.inventory_items
          SET qty = GREATEST(0, qty - (v_recipe.qty_per_unit * v_item.qty)),
              updated_at = NOW()
          WHERE id = v_recipe.inventory_item_id AND project_id = p_project_id;

          INSERT INTO public.inventory_movements (
            project_id, inventory_item_id, movement_type, qty_delta, unit_cost_lyd,
            reference_type, reference_id, idempotency_key, note
          ) VALUES (
            p_project_id, v_recipe.inventory_item_id, 'order_out',
            -(v_recipe.qty_per_unit * v_item.qty), v_recipe.unit_cost_lyd,
            'order', v_order.id, 'order_out:' || v_order.id || ':' || v_recipe.inventory_item_id,
            'خصم تلقائي للطلبية ' || v_order.order_no
          ) ON CONFLICT (idempotency_key) DO NOTHING;

          v_total_cogs := v_total_cogs + ROUND((v_recipe.qty_per_unit * v_item.qty * v_recipe.unit_cost_lyd)::numeric, 3);
        END LOOP;
      ELSE
        v_total_cogs := v_total_cogs + ROUND((v_item.qty * COALESCE(v_item.unit_cost_lyd, 0))::numeric, 3);
      END IF;
    END LOOP;
  ELSE
    v_total_cogs := v_order.cogs_lyd;
  END IF;

  -- 2) إصدار الفاتورة بدون تكرار عبر قيد UNIQUE(order_id)
  SELECT id, invoice_no INTO v_invoice_id, v_invoice_no
  FROM public.invoices
  WHERE order_id = v_order.id AND project_id = p_project_id;

  IF v_invoice_id IS NULL THEN
    v_invoice_no := 'INV-' || EXTRACT(EPOCH FROM NOW())::BIGINT;
    v_remaining := GREATEST(0, (v_order.subtotal_lyd + v_order.delivery_fee_lyd) - v_order.paid_lyd);

    INSERT INTO public.invoices (
      project_id, invoice_no, order_id, customer_id, customer_name,
      subtotal_lyd, delivery_fee_lyd, total_lyd, paid_lyd, cogs_lyd, status
    ) VALUES (
      p_project_id, v_invoice_no, v_order.id, v_order.customer_id, v_order.customer_name,
      v_order.subtotal_lyd, v_order.delivery_fee_lyd,
      v_order.subtotal_lyd + v_order.delivery_fee_lyd,
      CASE WHEN p_collect_remaining THEN v_order.subtotal_lyd + v_order.delivery_fee_lyd ELSE v_order.paid_lyd END,
      v_total_cogs,
      CASE WHEN p_collect_remaining OR v_remaining = 0 THEN 'paid' WHEN v_order.paid_lyd > 0 THEN 'partial' ELSE 'unpaid' END
    ) RETURNING id INTO v_invoice_id;

    -- قيد الإيراد (Idempotent)
    INSERT INTO public.financial_ledger (
      project_id, entry_type, category, title, amount_lyd, direction,
      reference_type, reference_id, idempotency_key
    ) VALUES (
      p_project_id, 'revenue', 'مبيعات', 'فاتورة ' || v_invoice_no,
      v_order.subtotal_lyd, 'credit', 'invoice', v_invoice_id, 'rev:order:' || v_order.id
    ) ON CONFLICT (idempotency_key) DO NOTHING;

    IF v_total_cogs > 0 THEN
      INSERT INTO public.financial_ledger (
        project_id, entry_type, category, title, amount_lyd, direction,
        reference_type, reference_id, idempotency_key
      ) VALUES (
        p_project_id, 'cogs', 'تكلفة بضاعة مباعة', 'تكلفة ' || v_invoice_no,
        v_total_cogs, 'debit', 'invoice', v_invoice_id, 'cogs:order:' || v_order.id
      ) ON CONFLICT (idempotency_key) DO NOTHING;
    END IF;
  END IF;

  -- تحديث حالة الطلبية
  UPDATE public.orders
  SET status = 'delivered',
      stock_deducted = TRUE,
      invoiced = TRUE,
      cogs_lyd = v_total_cogs,
      paid_lyd = CASE WHEN p_collect_remaining THEN subtotal_lyd + delivery_fee_lyd ELSE paid_lyd END,
      updated_at = NOW()
  WHERE id = v_order.id;

  RETURN jsonb_build_object(
    'order_id', v_order.id,
    'invoice_id', v_invoice_id,
    'invoice_no', v_invoice_no,
    'cogs_lyd', v_total_cogs
  );
END;
$$;
