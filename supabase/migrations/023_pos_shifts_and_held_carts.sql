-- ==============================================================================
-- Migration 023 (v2.9.1.1 / STEP 102): POS Shifts, Cash Events & Held Carts
-- Multi-Tenant Composite FKs:
--   - fk_pos_shifts_wh_same_branch (project_id, branch_id, warehouse_id)
--   - fk_held_carts_customer (project_id, customer_id)
--   - fk_held_carts_shift_same_branch (project_id, branch_id, shift_id)
-- 12 Explicit RLS Policies (Zero FOR ALL) + REVOKE FROM PUBLIC, anon
-- ==============================================================================
BEGIN;

CREATE TABLE IF NOT EXISTS public.pos_shifts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  branch_id UUID NOT NULL,
  warehouse_id UUID NOT NULL,
  opened_by UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  opening_cash_lyd NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (opening_cash_lyd >= 0),
  cash_sales_lyd NUMERIC(14,3) NOT NULL DEFAULT 0,
  card_sales_lyd NUMERIC(14,3) NOT NULL DEFAULT 0,
  cash_in_lyd NUMERIC(14,3) NOT NULL DEFAULT 0,
  cash_out_lyd NUMERIC(14,3) NOT NULL DEFAULT 0,
  expected_cash_lyd NUMERIC(14,3) NOT NULL DEFAULT 0,
  counted_cash_lyd NUMERIC(14,3),
  variance_lyd NUMERIC(14,3),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  closed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  closed_at TIMESTAMPTZ,
  close_note TEXT NOT NULL DEFAULT '',
  CONSTRAINT uq_pos_shifts_project_id_id UNIQUE (project_id, id),
  CONSTRAINT uq_pos_shifts_proj_branch_id UNIQUE (project_id, branch_id, id),
  CONSTRAINT fk_pos_shifts_branch FOREIGN KEY (project_id, branch_id) REFERENCES public.branches(project_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_pos_shifts_wh_same_branch FOREIGN KEY (project_id, branch_id, warehouse_id) REFERENCES public.warehouses(project_id, branch_id, id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_pos_shifts_one_open_per_user ON public.pos_shifts (project_id, branch_id, opened_by) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS idx_pos_shifts_proj_status ON public.pos_shifts (project_id, status, opened_at DESC);

CREATE TABLE IF NOT EXISTS public.pos_shift_cash_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  shift_id UUID NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('cash_in','cash_out','drop')),
  amount_lyd NUMERIC(14,3) NOT NULL CHECK (amount_lyd > 0),
  reason TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT,
  created_by UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_shift_cash_events_shift FOREIGN KEY (project_id, shift_id) REFERENCES public.pos_shifts(project_id, id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_shift_cash_events_proj_idem ON public.pos_shift_cash_events (project_id, idempotency_key) WHERE idempotency_key IS NOT NULL AND idempotency_key <> '';

CREATE TABLE IF NOT EXISTS public.pos_held_carts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  branch_id UUID NOT NULL,
  shift_id UUID,
  label TEXT NOT NULL DEFAULT 'سلة معلقة',
  cart_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  customer_id UUID,
  created_by UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_held_carts_branch FOREIGN KEY (project_id, branch_id) REFERENCES public.branches(project_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_held_carts_shift_same_branch FOREIGN KEY (project_id, branch_id, shift_id) REFERENCES public.pos_shifts(project_id, branch_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_held_carts_customer FOREIGN KEY (project_id, customer_id) REFERENCES public.customers(project_id, id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_pos_held_carts_proj_created ON public.pos_held_carts (project_id, created_at DESC);

ALTER TABLE public.pos_shifts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_shift_cash_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_held_carts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pos_shifts, public.pos_shift_cash_events, public.pos_held_carts FROM PUBLIC, anon;

-- pos_shifts (4 policies)
DROP POLICY IF EXISTS pos_shifts_select ON public.pos_shifts;
DROP POLICY IF EXISTS pos_shifts_insert ON public.pos_shifts;
DROP POLICY IF EXISTS pos_shifts_update_deny ON public.pos_shifts;
DROP POLICY IF EXISTS pos_shifts_delete_deny ON public.pos_shifts;
CREATE POLICY pos_shifts_select ON public.pos_shifts FOR SELECT TO authenticated USING (public.has_project_permission(project_id, 'pos.sell'));
CREATE POLICY pos_shifts_insert ON public.pos_shifts FOR INSERT TO authenticated WITH CHECK (public.has_project_permission(project_id, 'pos.shift.open') AND status = 'open' AND opened_by = (SELECT auth.uid()));
CREATE POLICY pos_shifts_update_deny ON public.pos_shifts FOR UPDATE TO authenticated USING (FALSE) WITH CHECK (FALSE);
CREATE POLICY pos_shifts_delete_deny ON public.pos_shifts FOR DELETE TO authenticated USING (FALSE);

-- pos_shift_cash_events (4 policies)
DROP POLICY IF EXISTS pos_cash_ev_select ON public.pos_shift_cash_events;
DROP POLICY IF EXISTS pos_cash_ev_insert_deny ON public.pos_shift_cash_events;
DROP POLICY IF EXISTS pos_cash_ev_update_deny ON public.pos_shift_cash_events;
DROP POLICY IF EXISTS pos_cash_ev_delete_deny ON public.pos_shift_cash_events;
CREATE POLICY pos_cash_ev_select ON public.pos_shift_cash_events FOR SELECT TO authenticated USING (public.has_project_permission(project_id, 'pos.sell'));
CREATE POLICY pos_cash_ev_insert_deny ON public.pos_shift_cash_events FOR INSERT TO authenticated WITH CHECK (FALSE);
CREATE POLICY pos_cash_ev_update_deny ON public.pos_shift_cash_events FOR UPDATE TO authenticated USING (FALSE) WITH CHECK (FALSE);
CREATE POLICY pos_cash_ev_delete_deny ON public.pos_shift_cash_events FOR DELETE TO authenticated USING (FALSE);

-- pos_held_carts (4 policies)
DROP POLICY IF EXISTS pos_held_select ON public.pos_held_carts;
DROP POLICY IF EXISTS pos_held_insert ON public.pos_held_carts;
DROP POLICY IF EXISTS pos_held_update ON public.pos_held_carts;
DROP POLICY IF EXISTS pos_held_delete ON public.pos_held_carts;
CREATE POLICY pos_held_select ON public.pos_held_carts FOR SELECT TO authenticated USING (public.has_project_permission(project_id, 'pos.sell') AND (created_by = (SELECT auth.uid()) OR public.has_project_permission(project_id, 'pos.shift.close_any') OR public.is_project_owner(project_id)));
CREATE POLICY pos_held_insert ON public.pos_held_carts FOR INSERT TO authenticated WITH CHECK (public.has_project_permission(project_id, 'pos.sell') AND created_by = (SELECT auth.uid()));
CREATE POLICY pos_held_update ON public.pos_held_carts FOR UPDATE TO authenticated
  USING (public.has_project_permission(project_id, 'pos.sell') AND (created_by = (SELECT auth.uid()) OR public.has_project_permission(project_id, 'pos.shift.close_any') OR public.is_project_owner(project_id)))
  WITH CHECK (public.has_project_permission(project_id, 'pos.sell') AND (created_by = (SELECT auth.uid()) OR public.has_project_permission(project_id, 'pos.shift.close_any') OR public.is_project_owner(project_id)));
CREATE POLICY pos_held_delete ON public.pos_held_carts FOR DELETE TO authenticated USING (public.has_project_permission(project_id, 'pos.sell') AND (created_by = (SELECT auth.uid()) OR public.has_project_permission(project_id, 'pos.shift.close_any') OR public.is_project_owner(project_id)));

COMMIT;
