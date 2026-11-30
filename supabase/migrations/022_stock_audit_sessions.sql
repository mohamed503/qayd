-- ==============================================================================
-- Migration 022 (STEP 93): Pro Stock Audit Sessions & Lines (Exclusive-Arc)
--                          + Atomic Session Transition RPCs (DEC-05: per_session_choice)
--                          + approve_stock_audit_quantities_atomic (Quantities Only)
--                          + 8 Explicit RLS Policies (Zero FOR ALL, REVOKE anon/PUBLIC)
-- ==============================================================================
BEGIN;

ALTER TABLE public.inventory_movements ADD COLUMN IF NOT EXISTS stock_revision_at_mov BIGINT;
ALTER TABLE public.variant_stock_movements ADD COLUMN IF NOT EXISTS stock_revision_at_mov BIGINT;

CREATE TABLE IF NOT EXISTS public.inventory_audit_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  warehouse_id UUID NOT NULL,
  title TEXT NOT NULL DEFAULT 'جلسة جرد',
  scope_type TEXT NOT NULL DEFAULT 'warehouse' CHECK (scope_type IN ('warehouse','category','partial')),
  scope_filter_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  movement_policy TEXT CHECK (movement_policy IN ('allow_with_delta','freeze_scope')), -- DEC-05: يختاره المدير صراحةً لكل جلسة قبل counting
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','counting','review','approved','cancelled')),
  review_version INTEGER NOT NULL DEFAULT 1 CHECK (review_version >= 1),
  snapshot_stock_revision BIGINT NOT NULL DEFAULT 0,
  review_stock_revision BIGINT NOT NULL DEFAULT 0,
  journal_batch_id UUID,
  financial_posting_status TEXT NOT NULL DEFAULT 'not_applicable' CHECK (financial_posting_status IN ('not_applicable','pending_valuation_decision','posted')),
  created_by UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  approved_by UUID REFERENCES auth.users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_audit_sessions_project_id_id UNIQUE (project_id, id),
  CONSTRAINT chk_audit_financial_state CHECK (
    (financial_posting_status IN ('not_applicable','pending_valuation_decision') AND journal_batch_id IS NULL)
    OR (financial_posting_status = 'posted' AND journal_batch_id IS NOT NULL)
  ),
  CONSTRAINT fk_audit_sessions_wh FOREIGN KEY (project_id, warehouse_id) REFERENCES public.warehouses(project_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_audit_sessions_jb FOREIGN KEY (project_id, journal_batch_id) REFERENCES public.journal_batches(project_id, id) ON DELETE RESTRICT
);

ALTER TABLE public.inventory_audit_sessions
  ADD COLUMN IF NOT EXISTS financial_posting_status TEXT NOT NULL DEFAULT 'not_applicable'
  CHECK (financial_posting_status IN ('not_applicable','pending_valuation_decision','posted'));
ALTER TABLE public.inventory_audit_sessions
  ALTER COLUMN movement_policy DROP NOT NULL,
  ALTER COLUMN movement_policy DROP DEFAULT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'chk_audit_financial_state'
       AND conrelid = 'public.inventory_audit_sessions'::regclass
  ) THEN
    ALTER TABLE public.inventory_audit_sessions ADD CONSTRAINT chk_audit_financial_state
      CHECK (
        (financial_posting_status IN ('not_applicable','pending_valuation_decision') AND journal_batch_id IS NULL)
        OR (financial_posting_status = 'posted' AND journal_batch_id IS NOT NULL)
      );
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.inventory_audit_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  session_id UUID NOT NULL,
  inventory_item_id UUID,
  variant_id UUID,
  system_qty_snapshot NUMERIC(14,3) NOT NULL,
  delta_since_snapshot NUMERIC(14,3) NOT NULL DEFAULT 0,
  effective_expected_qty NUMERIC(14,3) GENERATED ALWAYS AS (system_qty_snapshot + delta_since_snapshot) STORED,
  counted_qty NUMERIC(14,3) CHECK (counted_qty IS NULL OR counted_qty >= 0),
  variance_qty NUMERIC(14,3) GENERATED ALWAYS AS (
    CASE WHEN counted_qty IS NULL THEN NULL ELSE counted_qty - (system_qty_snapshot + delta_since_snapshot) END
  ) STORED,
  unit_cost_snapshot NUMERIC(14,4) NOT NULL DEFAULT 0 CHECK (unit_cost_snapshot >= 0),
  recount_requested BOOLEAN NOT NULL DEFAULT FALSE,
  note TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT,
  counted_by UUID REFERENCES auth.users(id) ON DELETE RESTRICT,
  counted_at TIMESTAMPTZ,
  CONSTRAINT chk_audit_line_exclusive_arc CHECK (
    (inventory_item_id IS NOT NULL AND variant_id IS NULL)
    OR (inventory_item_id IS NULL AND variant_id IS NOT NULL)
  ),
  CONSTRAINT fk_audit_lines_session FOREIGN KEY (project_id, session_id) REFERENCES public.inventory_audit_sessions(project_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_audit_lines_inv FOREIGN KEY (project_id, inventory_item_id) REFERENCES public.inventory_items(project_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_audit_lines_var FOREIGN KEY (project_id, variant_id) REFERENCES public.product_variants(project_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_audit_line_inv ON public.inventory_audit_lines (session_id, inventory_item_id) WHERE inventory_item_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_audit_line_var ON public.inventory_audit_lines (session_id, variant_id) WHERE variant_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_audit_lines_proj_idem ON public.inventory_audit_lines (project_id, idempotency_key) WHERE idempotency_key IS NOT NULL AND idempotency_key <> '';

CREATE OR REPLACE FUNCTION public.guard_audit_session_immutable_keys()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.project_id IS DISTINCT FROM OLD.project_id
     OR NEW.warehouse_id IS DISTINCT FROM OLD.warehouse_id
     OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'AUDIT_SESSION_KEYS_IMMUTABLE';
  END IF;
  IF OLD.status IN ('approved', 'cancelled') THEN
    RAISE EXCEPTION 'AUDIT_SESSION_FINALIZED';
  END IF;
  IF OLD.status IN ('counting', 'review') AND NEW.movement_policy IS DISTINCT FROM OLD.movement_policy THEN
    RAISE EXCEPTION 'AUDIT_SESSION_KEYS_IMMUTABLE';
  END IF;
  IF NEW.status IN ('counting','review') AND NEW.movement_policy IS NULL THEN
    RAISE EXCEPTION 'AUDIT_MOVEMENT_POLICY_NOT_APPROVED';
  END IF;
  IF NEW.status = 'approved' AND pg_trigger_depth() < 1 AND NEW.approved_by IS NULL THEN
    RAISE EXCEPTION 'AUDIT_APPROVAL_MUST_USE_RPC';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_audit_session_immutable_keys() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_guard_audit_session_immutable_keys ON public.inventory_audit_sessions;
CREATE TRIGGER trg_guard_audit_session_immutable_keys BEFORE UPDATE ON public.inventory_audit_sessions
  FOR EACH ROW EXECUTE FUNCTION public.guard_audit_session_immutable_keys();

-- ACL صارمة: منع التعديل المباشر على الأعمدة الحساسة (status/approved_by/journal_batch_id/movement_policy)
REVOKE ALL ON public.inventory_audit_sessions FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.inventory_audit_sessions TO authenticated, service_role;
GRANT INSERT (project_id, warehouse_id, title, scope_type, scope_filter_json, created_by)
  ON public.inventory_audit_sessions TO authenticated, service_role;
GRANT UPDATE (title, scope_type, scope_filter_json)
  ON public.inventory_audit_sessions TO authenticated, service_role;

REVOKE ALL ON public.inventory_audit_lines FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.inventory_audit_lines TO authenticated, service_role;
GRANT INSERT (project_id, session_id, inventory_item_id, variant_id, system_qty_snapshot, unit_cost_snapshot, note, idempotency_key, counted_by, counted_at)
  ON public.inventory_audit_lines TO service_role;
GRANT UPDATE (counted_qty, recount_requested, note, counted_by, counted_at)
  ON public.inventory_audit_lines TO authenticated, service_role;

-- RPC انتقال الجلسة 1 (DEC-05: اختيار المدير لكل جلسة draft -> counting)
CREATE OR REPLACE FUNCTION public.start_inventory_audit_counting_atomic(
  p_project_id UUID, p_session_id UUID, p_movement_policy TEXT, p_actor_user_id UUID
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_sess RECORD;
  v_wh_rev BIGINT;
  v_lines_cnt INTEGER := 0;
BEGIN
  IF p_actor_user_id IS NULL THEN RAISE EXCEPTION 'ACTOR_USER_REQUIRED'; END IF;
  IF NOT public._has_project_permission_for_user(p_project_id, 'audit.count', p_actor_user_id) THEN
    RAISE EXCEPTION 'FORBIDDEN_PERMISSION';
  END IF;
  IF p_movement_policy NOT IN ('allow_with_delta', 'freeze_scope') THEN
    RAISE EXCEPTION 'AUDIT_MOVEMENT_POLICY_NOT_APPROVED';
  END IF;

  -- L1 ثم L2 (Unified Lock Ordering)
  SELECT * INTO v_sess FROM public.inventory_audit_sessions WHERE project_id = p_project_id AND id = p_session_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'AUDIT_SESSION_NOT_FOUND'; END IF;
  IF v_sess.status <> 'draft' THEN RAISE EXCEPTION 'AUDIT_NOT_IN_DRAFT'; END IF;

  SELECT stock_revision INTO v_wh_rev FROM public.warehouses WHERE project_id = p_project_id AND id = v_sess.warehouse_id FOR UPDATE;

  INSERT INTO public.inventory_audit_lines (project_id, session_id, inventory_item_id, variant_id, system_qty_snapshot, unit_cost_snapshot)
  SELECT p_project_id, p_session_id, wsb.inventory_item_id, wsb.variant_id, wsb.qty_on_hand, wsb.avg_unit_cost_lyd
    FROM public.warehouse_stock_balances wsb
   WHERE wsb.project_id = p_project_id AND wsb.warehouse_id = v_sess.warehouse_id
  ON CONFLICT DO NOTHING;

  GET DIAGNOSTICS v_lines_cnt = ROW_COUNT;

  UPDATE public.inventory_audit_sessions
     SET movement_policy = p_movement_policy,
         status = 'counting',
         snapshot_stock_revision = v_wh_rev,
         review_stock_revision = v_wh_rev
   WHERE project_id = p_project_id AND id = p_session_id;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'session_id', p_session_id,
    'status', 'counting',
    'movement_policy', p_movement_policy,
    'snapshot_stock_revision', v_wh_rev,
    'lines_initialized', v_lines_cnt
  );
END;
$$;
REVOKE ALL ON FUNCTION public.start_inventory_audit_counting_atomic(UUID, UUID, TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.start_inventory_audit_counting_atomic(UUID, UUID, TEXT, UUID) TO service_role;

-- RPC انتقال الجلسة 2 (counting -> review مع تثبيت review_stock_revision وزيادة review_version)
CREATE OR REPLACE FUNCTION public.submit_inventory_audit_review_atomic(
  p_project_id UUID, p_session_id UUID, p_actor_user_id UUID
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_sess RECORD;
  v_wh_rev BIGINT;
  v_uncounted_cnt INTEGER;
  v_next_ver INTEGER;
BEGIN
  IF p_actor_user_id IS NULL THEN RAISE EXCEPTION 'ACTOR_USER_REQUIRED'; END IF;
  IF NOT public._has_project_permission_for_user(p_project_id, 'audit.count', p_actor_user_id) THEN
    RAISE EXCEPTION 'FORBIDDEN_PERMISSION';
  END IF;

  SELECT * INTO v_sess FROM public.inventory_audit_sessions WHERE project_id = p_project_id AND id = p_session_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'AUDIT_SESSION_NOT_FOUND'; END IF;
  IF v_sess.status <> 'counting' THEN RAISE EXCEPTION 'AUDIT_NOT_IN_COUNTING'; END IF;

  SELECT COUNT(*) FILTER (WHERE counted_qty IS NULL)
    INTO v_uncounted_cnt
    FROM public.inventory_audit_lines WHERE project_id = p_project_id AND session_id = p_session_id;
  IF v_uncounted_cnt > 0 THEN RAISE EXCEPTION 'AUDIT_INCOMPLETE_UNCOUNTED_LINES'; END IF;

  SELECT stock_revision INTO v_wh_rev FROM public.warehouses WHERE project_id = p_project_id AND id = v_sess.warehouse_id FOR UPDATE;
  v_next_ver := v_sess.review_version + 1;

  UPDATE public.inventory_audit_sessions
     SET status = 'review',
         review_stock_revision = v_wh_rev,
         review_version = v_next_ver
   WHERE project_id = p_project_id AND id = p_session_id;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'session_id', p_session_id,
    'status', 'review',
    'review_version', v_next_ver,
    'review_stock_revision', v_wh_rev
  );
END;
$$;
REVOKE ALL ON FUNCTION public.submit_inventory_audit_review_atomic(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_inventory_audit_review_atomic(UUID, UUID, UUID) TO service_role;

-- المرحلة 1 (الكميات فقط): approve_stock_audit_quantities_atomic
CREATE OR REPLACE FUNCTION public.approve_stock_audit_quantities_atomic(
  p_project_id UUID, p_session_id UUID, p_expected_review_version INTEGER, p_approver_user_id UUID
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_sess RECORD; v_line RECORD; v_curr_rev BIGINT; v_new_qty NUMERIC(14,3);
  v_uncounted_cnt INTEGER; v_recount_cnt INTEGER; v_adjusted_cnt INTEGER := 0;
  v_fin_status TEXT;
BEGIN
  IF p_approver_user_id IS NULL THEN RAISE EXCEPTION 'APPROVER_USER_REQUIRED'; END IF;
  IF NOT public._has_project_permission_for_user(p_project_id, 'audit.approve', p_approver_user_id) THEN
    RAISE EXCEPTION 'FORBIDDEN_AUDIT_APPROVE';
  END IF;

  -- L1: قفل جلسة الجرد أولاً
  SELECT * INTO v_sess FROM public.inventory_audit_sessions WHERE project_id = p_project_id AND id = p_session_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'AUDIT_SESSION_NOT_FOUND'; END IF;
  IF v_sess.status <> 'review' THEN RAISE EXCEPTION 'AUDIT_NOT_IN_REVIEW'; END IF;
  IF v_sess.movement_policy IS NULL THEN RAISE EXCEPTION 'AUDIT_MOVEMENT_POLICY_NOT_APPROVED'; END IF;
  IF v_sess.created_by = p_approver_user_id OR EXISTS (
    SELECT 1 FROM public.inventory_audit_lines l
     WHERE l.project_id = p_project_id AND l.session_id = p_session_id AND l.counted_by = p_approver_user_id
  ) THEN RAISE EXCEPTION 'MAKER_CHECKER_VIOLATION'; END IF;

  SELECT COUNT(*) FILTER (WHERE counted_qty IS NULL), COUNT(*) FILTER (WHERE recount_requested = TRUE)
    INTO v_uncounted_cnt, v_recount_cnt
    FROM public.inventory_audit_lines WHERE project_id = p_project_id AND session_id = p_session_id;
  IF v_uncounted_cnt > 0 THEN RAISE EXCEPTION 'AUDIT_INCOMPLETE_UNCOUNTED_LINES'; END IF;
  IF v_recount_cnt > 0 THEN RAISE EXCEPTION 'AUDIT_PENDING_RECOUNT'; END IF;

  -- L2: قفل المخزن دائماً قبل أي رصيد (Unified Lock Ordering)
  SELECT stock_revision INTO v_curr_rev FROM public.warehouses WHERE project_id = p_project_id AND id = v_sess.warehouse_id FOR UPDATE;
  IF v_sess.review_version <> p_expected_review_version OR v_curr_rev <> v_sess.review_stock_revision THEN
    RAISE EXCEPTION 'STALE_AUDIT_SNAPSHOT';
  END IF;

  -- L3 + L4 + L5: تطبيق فروقات الكميات فقط وتسجيل حركات adjustment (بدون قيد مالي)
  FOR v_line IN
    SELECT * FROM public.inventory_audit_lines
     WHERE project_id = p_project_id AND session_id = p_session_id AND variance_qty IS NOT NULL AND variance_qty <> 0
     ORDER BY COALESCE(inventory_item_id, variant_id) ASC, id ASC
  LOOP
    v_adjusted_cnt := v_adjusted_cnt + 1;
    IF v_line.inventory_item_id IS NOT NULL THEN
      UPDATE public.warehouse_stock_balances SET qty_on_hand = qty_on_hand + v_line.variance_qty, updated_at = NOW()
       WHERE project_id = p_project_id AND warehouse_id = v_sess.warehouse_id AND inventory_item_id = v_line.inventory_item_id
      RETURNING qty_on_hand INTO v_new_qty;
      IF NOT FOUND THEN
        IF v_line.variance_qty < 0 THEN RAISE EXCEPTION 'NEGATIVE_STOCK_ON_AUDIT'; END IF;
        INSERT INTO public.warehouse_stock_balances (project_id, warehouse_id, inventory_item_id, qty_on_hand, avg_unit_cost_lyd)
        VALUES (p_project_id, v_sess.warehouse_id, v_line.inventory_item_id, v_line.variance_qty, 0);
      ELSIF v_new_qty < 0 THEN RAISE EXCEPTION 'NEGATIVE_STOCK_ON_AUDIT'; END IF;

      SELECT stock_revision INTO v_curr_rev FROM public.warehouses WHERE project_id = p_project_id AND id = v_sess.warehouse_id;
      UPDATE public.inventory_items
         SET qty = COALESCE((SELECT SUM(qty_on_hand) FROM public.warehouse_stock_balances WHERE project_id = p_project_id AND inventory_item_id = v_line.inventory_item_id), 0)
       WHERE project_id = p_project_id AND id = v_line.inventory_item_id;

      INSERT INTO public.inventory_movements (project_id, inventory_item_id, movement_type, qty_delta, unit_cost_lyd, reference_type, reference_id, idempotency_key, note, stock_revision_at_mov)
      VALUES (p_project_id, v_line.inventory_item_id, 'adjustment', v_line.variance_qty, 0, 'stock_audit', p_session_id, 'audit:'||p_session_id::text||':'||v_line.id::text, COALESCE(v_line.note,''), v_curr_rev);
    ELSE
      UPDATE public.warehouse_stock_balances SET qty_on_hand = qty_on_hand + v_line.variance_qty, updated_at = NOW()
       WHERE project_id = p_project_id AND warehouse_id = v_sess.warehouse_id AND variant_id = v_line.variant_id
      RETURNING qty_on_hand INTO v_new_qty;
      IF NOT FOUND THEN
        IF v_line.variance_qty < 0 THEN RAISE EXCEPTION 'NEGATIVE_STOCK_ON_AUDIT'; END IF;
        INSERT INTO public.warehouse_stock_balances (project_id, warehouse_id, variant_id, qty_on_hand, avg_unit_cost_lyd)
        VALUES (p_project_id, v_sess.warehouse_id, v_line.variant_id, v_line.variance_qty, 0);
      ELSIF v_new_qty < 0 THEN RAISE EXCEPTION 'NEGATIVE_STOCK_ON_AUDIT'; END IF;

      SELECT stock_revision INTO v_curr_rev FROM public.warehouses WHERE project_id = p_project_id AND id = v_sess.warehouse_id;
      UPDATE public.product_variants
         SET stock_qty = COALESCE((SELECT SUM(qty_on_hand) FROM public.warehouse_stock_balances WHERE project_id = p_project_id AND variant_id = v_line.variant_id), 0)
       WHERE project_id = p_project_id AND id = v_line.variant_id;

      INSERT INTO public.variant_stock_movements (project_id, variant_id, movement_type, qty_delta, unit_cost_lyd, reference_type, reference_id, idempotency_key, note, stock_revision_at_mov)
      VALUES (p_project_id, v_line.variant_id, 'adjustment', v_line.variance_qty, 0, 'stock_audit', p_session_id, 'audit:'||p_session_id::text||':'||v_line.id::text, COALESCE(v_line.note,''), v_curr_rev);
    END IF;
  END LOOP;

  v_fin_status := CASE WHEN v_adjusted_cnt = 0 THEN 'not_applicable' ELSE 'pending_valuation_decision' END;
  UPDATE public.inventory_audit_sessions
     SET status = 'approved',
         approved_by = p_approver_user_id,
         approved_at = NOW(),
         journal_batch_id = NULL,
         financial_posting_status = v_fin_status
   WHERE project_id = p_project_id AND id = p_session_id;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'session_id', p_session_id,
    'adjusted_lines', v_adjusted_cnt,
    'journal_batch_id', NULL,
    'financial_posting_status', v_fin_status
  );
END;
$$;
REVOKE ALL ON FUNCTION public.approve_stock_audit_quantities_atomic(UUID, UUID, INTEGER, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_stock_audit_quantities_atomic(UUID, UUID, INTEGER, UUID) TO service_role;

-- 8 سياسات RLS تفصيلية (4 لكل جدول، صفر FOR ALL، منع DELETE، وحظر PUBLIC/anon)
ALTER TABLE public.inventory_audit_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_audit_lines ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.inventory_audit_sessions, public.inventory_audit_lines FROM PUBLIC, anon;

DROP POLICY IF EXISTS aud_sess_select ON public.inventory_audit_sessions;
DROP POLICY IF EXISTS aud_sess_insert ON public.inventory_audit_sessions;
DROP POLICY IF EXISTS aud_sess_update ON public.inventory_audit_sessions;
DROP POLICY IF EXISTS aud_sess_delete_deny ON public.inventory_audit_sessions;

CREATE POLICY aud_sess_select ON public.inventory_audit_sessions FOR SELECT TO authenticated
  USING (public.has_project_permission(project_id, 'inventory.view'));
CREATE POLICY aud_sess_insert ON public.inventory_audit_sessions FOR INSERT TO authenticated
  WITH CHECK (public.has_project_permission(project_id, 'audit.count') AND status IN ('draft','counting') AND created_by = (SELECT auth.uid()));
CREATE POLICY aud_sess_update ON public.inventory_audit_sessions FOR UPDATE TO authenticated
  USING (public.has_project_permission(project_id, 'audit.count') AND status IN ('draft','counting','review'))
  WITH CHECK (public.has_project_permission(project_id, 'audit.count') AND status IN ('draft','counting','review'));
CREATE POLICY aud_sess_delete_deny ON public.inventory_audit_sessions FOR DELETE TO authenticated
  USING (FALSE);

DROP POLICY IF EXISTS aud_line_select ON public.inventory_audit_lines;
DROP POLICY IF EXISTS aud_line_insert ON public.inventory_audit_lines;
DROP POLICY IF EXISTS aud_line_update ON public.inventory_audit_lines;
DROP POLICY IF EXISTS aud_line_delete_deny ON public.inventory_audit_lines;

CREATE POLICY aud_line_select ON public.inventory_audit_lines FOR SELECT TO authenticated
  USING (public.has_project_permission(project_id, 'inventory.view'));
CREATE POLICY aud_line_insert ON public.inventory_audit_lines FOR INSERT TO authenticated
  WITH CHECK (
    public.has_project_permission(project_id, 'audit.count')
    AND EXISTS (
      SELECT 1 FROM public.inventory_audit_sessions s
       WHERE s.project_id = inventory_audit_lines.project_id
         AND s.id = inventory_audit_lines.session_id
         AND s.status IN ('draft','counting')
    )
  );
CREATE POLICY aud_line_update ON public.inventory_audit_lines FOR UPDATE TO authenticated
  USING (
    public.has_project_permission(project_id, 'audit.count')
    AND (counted_by IS NULL OR counted_by = (SELECT auth.uid()))
    AND EXISTS (
      SELECT 1 FROM public.inventory_audit_sessions s
       WHERE s.project_id = inventory_audit_lines.project_id
         AND s.id = inventory_audit_lines.session_id
         AND s.status IN ('draft','counting')
    )
  )
  WITH CHECK (
    public.has_project_permission(project_id, 'audit.count')
    AND counted_by = (SELECT auth.uid())
    AND EXISTS (
      SELECT 1 FROM public.inventory_audit_sessions s
       WHERE s.project_id = inventory_audit_lines.project_id
         AND s.id = inventory_audit_lines.session_id
         AND s.status IN ('draft','counting')
    )
  );
CREATE POLICY aud_line_delete_deny ON public.inventory_audit_lines FOR DELETE TO authenticated
  USING (FALSE);

COMMIT;
