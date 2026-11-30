-- ==============================================================================
-- Migration 021 (v2.7): Branches, Warehouses (pg_trigger_depth + REVOKE UPDATE),
--                       Exclusive-Arc Balances, Transfers & Variant Uniqueness
-- Proposed Reference SQL (NOT EXECUTED) — Design-level Idempotent
-- ==============================================================================
BEGIN;

CREATE TABLE IF NOT EXISTS public.branches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_branches_project_id_id UNIQUE (project_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_branches_project_code ON public.branches (project_id, lower(code));
CREATE UNIQUE INDEX IF NOT EXISTS uq_branches_one_default ON public.branches (project_id) WHERE is_default = TRUE;

CREATE TABLE IF NOT EXISTS public.warehouses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  branch_id UUID NOT NULL,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  stock_revision BIGINT NOT NULL DEFAULT 0 CHECK (stock_revision >= 0),
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_warehouses_project_id_id UNIQUE (project_id, id),
  CONSTRAINT uq_warehouses_proj_branch_id UNIQUE (project_id, branch_id, id),
  CONSTRAINT fk_warehouses_branch FOREIGN KEY (project_id, branch_id) REFERENCES public.branches(project_id, id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_warehouses_project_code ON public.warehouses (project_id, lower(code));
CREATE UNIQUE INDEX IF NOT EXISTS uq_warehouses_one_default ON public.warehouses (project_id) WHERE is_default = TRUE;

-- قفل الصلاحيات الفعلية على warehouses: سحب UPDATE الجدولي أولاً ثم منح UPDATE العمودي على الأعمدة الآمنة فقط (دون stock_revision)
REVOKE ALL ON public.warehouses FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.warehouses TO authenticated, service_role;
GRANT INSERT (project_id, branch_id, code, name, is_default, is_active) ON public.warehouses TO authenticated, service_role;
GRANT UPDATE (branch_id, code, name, is_default, is_active) ON public.warehouses TO authenticated, service_role;

-- حارس يعتمد على نواة PostgreSQL pg_trigger_depth() (>= 2 فقط من داخل مشغّل الأرصدة)
CREATE OR REPLACE FUNCTION public.guard_warehouse_stock_revision()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.project_id IS DISTINCT FROM OLD.project_id THEN RAISE EXCEPTION 'WAREHOUSE_PROJECT_IMMUTABLE'; END IF;
  IF NEW.stock_revision IS DISTINCT FROM OLD.stock_revision THEN
    IF pg_trigger_depth() < 2 THEN
      RAISE EXCEPTION 'STOCK_REVISION_DIRECT_UPDATE_FORBIDDEN: direct UPDATE on stock_revision is blocked';
    END IF;
    IF NEW.stock_revision <> OLD.stock_revision + 1 THEN
      RAISE EXCEPTION 'STOCK_REVISION_NON_MONOTONIC: expected % got %', OLD.stock_revision + 1, NEW.stock_revision;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_warehouse_stock_revision() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_guard_warehouse_stock_revision ON public.warehouses;
CREATE TRIGGER trg_guard_warehouse_stock_revision BEFORE UPDATE ON public.warehouses
  FOR EACH ROW EXECUTE FUNCTION public.guard_warehouse_stock_revision();

CREATE TABLE IF NOT EXISTS public.warehouse_stock_balances (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  warehouse_id UUID NOT NULL,
  inventory_item_id UUID,
  variant_id UUID,
  qty_on_hand NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (qty_on_hand >= 0),
  qty_reserved NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (qty_reserved >= 0),
  avg_unit_cost_lyd NUMERIC(14,4) NOT NULL DEFAULT 0 CHECK (avg_unit_cost_lyd >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_wsb_exclusive_arc CHECK ((inventory_item_id IS NOT NULL AND variant_id IS NULL) OR (inventory_item_id IS NULL AND variant_id IS NOT NULL)),
  CONSTRAINT chk_wsb_reserved_le_on_hand CHECK (qty_reserved <= qty_on_hand),
  CONSTRAINT fk_wsb_warehouse FOREIGN KEY (project_id, warehouse_id) REFERENCES public.warehouses(project_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_wsb_inventory_item FOREIGN KEY (project_id, inventory_item_id) REFERENCES public.inventory_items(project_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_wsb_variant FOREIGN KEY (project_id, variant_id) REFERENCES public.product_variants(project_id, id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_wsb_wh_inv ON public.warehouse_stock_balances (project_id, warehouse_id, inventory_item_id) WHERE inventory_item_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_wsb_wh_var ON public.warehouse_stock_balances (project_id, warehouse_id, variant_id) WHERE variant_id IS NOT NULL;

-- فهارس تفرد SKU وBarcode وتوليفة خصائص المتغيرات للملابس والأحذية والحقائب (القسم 13)
CREATE UNIQUE INDEX IF NOT EXISTS uq_variants_proj_sku ON public.product_variants (project_id, lower(sku)) WHERE sku <> '';
CREATE UNIQUE INDEX IF NOT EXISTS uq_variants_proj_barcode ON public.product_variants (project_id, barcode) WHERE barcode <> '';
CREATE UNIQUE INDEX IF NOT EXISTS uq_variants_proj_prod_attrs ON public.product_variants (project_id, product_id, attributes_json) WHERE is_active = TRUE;

-- مفتاح صف الرصيد ثابت؛ مشغّل UPDATE يطابق OLD/NEW عبر id، لذا تغيير id ممنوع صراحةً.
CREATE OR REPLACE FUNCTION public.guard_wsb_id_immutable()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'WSB_ID_IMMUTABLE';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_wsb_id_immutable() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS trg_guard_wsb_id_immutable ON public.warehouse_stock_balances;
CREATE TRIGGER trg_guard_wsb_id_immutable BEFORE UPDATE OF id ON public.warehouse_stock_balances
  FOR EACH ROW EXECUTE FUNCTION public.guard_wsb_id_immutable();

-- 3 مشغلات FOR EACH STATEMENT بـ Transition Tables: ترفع stock_revision حتمياً بدون أي current_setting أو set_config قابل للتزوير
CREATE OR REPLACE FUNCTION public.bump_wh_rev_on_ins()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_rec RECORD;
BEGIN
  FOR v_rec IN SELECT DISTINCT project_id, warehouse_id FROM new_rows ORDER BY project_id ASC, warehouse_id ASC LOOP
    UPDATE public.warehouses SET stock_revision = stock_revision + 1
     WHERE project_id = v_rec.project_id AND id = v_rec.warehouse_id;
  END LOOP;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.bump_wh_rev_on_ins() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.bump_wh_rev_on_del()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_rec RECORD;
BEGIN
  FOR v_rec IN SELECT DISTINCT project_id, warehouse_id FROM old_rows ORDER BY project_id ASC, warehouse_id ASC LOOP
    UPDATE public.warehouses SET stock_revision = stock_revision + 1
     WHERE project_id = v_rec.project_id AND id = v_rec.warehouse_id;
  END LOOP;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.bump_wh_rev_on_del() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.bump_wh_rev_on_upd()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_rec RECORD;
BEGIN
  -- يشمل المخزن القديم والجديد عند تغير warehouse_id أو project_id أو هوية الصنف/المتغير أو الكميات/التكلفة، بترتيب `(project_id, warehouse_id)` تصاعدي لمنع Deadlock
  FOR v_rec IN
    SELECT DISTINCT proj_id, wh_id FROM (
      SELECT o.project_id AS proj_id, o.warehouse_id AS wh_id
        FROM old_rows o JOIN new_rows n ON n.id = o.id
       WHERE o.project_id IS DISTINCT FROM n.project_id OR o.warehouse_id IS DISTINCT FROM n.warehouse_id
      UNION
      SELECT n.project_id AS proj_id, n.warehouse_id AS wh_id
        FROM old_rows o JOIN new_rows n ON n.id = o.id
       WHERE o.project_id IS DISTINCT FROM n.project_id OR o.warehouse_id IS DISTINCT FROM n.warehouse_id
          OR o.inventory_item_id IS DISTINCT FROM n.inventory_item_id OR o.variant_id IS DISTINCT FROM n.variant_id
          OR o.qty_on_hand IS DISTINCT FROM n.qty_on_hand OR o.qty_reserved IS DISTINCT FROM n.qty_reserved
          OR o.avg_unit_cost_lyd IS DISTINCT FROM n.avg_unit_cost_lyd
    ) affected
    ORDER BY proj_id ASC, wh_id ASC
  LOOP
    UPDATE public.warehouses SET stock_revision = stock_revision + 1
     WHERE project_id = v_rec.proj_id AND id = v_rec.wh_id;
  END LOOP;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.bump_wh_rev_on_upd() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_bump_warehouse_stock_revision ON public.warehouse_stock_balances;
DROP TRIGGER IF EXISTS trg_bump_wh_rev_ins ON public.warehouse_stock_balances;
DROP TRIGGER IF EXISTS trg_bump_wh_rev_del ON public.warehouse_stock_balances;
DROP TRIGGER IF EXISTS trg_bump_wh_rev_upd ON public.warehouse_stock_balances;

CREATE TRIGGER trg_bump_wh_rev_ins AFTER INSERT ON public.warehouse_stock_balances
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.bump_wh_rev_on_ins();
CREATE TRIGGER trg_bump_wh_rev_del AFTER DELETE ON public.warehouse_stock_balances
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.bump_wh_rev_on_del();
CREATE TRIGGER trg_bump_wh_rev_upd AFTER UPDATE ON public.warehouse_stock_balances
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.bump_wh_rev_on_upd();

CREATE TABLE IF NOT EXISTS public.stock_transfers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  from_warehouse_id UUID NOT NULL,
  to_warehouse_id UUID NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','in_transit','completed','cancelled')),
  note TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  approved_by UUID REFERENCES auth.users(id) ON DELETE RESTRICT,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_transfers_project_id_id UNIQUE (project_id, id),
  CONSTRAINT chk_transfer_diff_wh CHECK (from_warehouse_id <> to_warehouse_id),
  CONSTRAINT fk_tr_from_wh FOREIGN KEY (project_id, from_warehouse_id) REFERENCES public.warehouses(project_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_tr_to_wh FOREIGN KEY (project_id, to_warehouse_id) REFERENCES public.warehouses(project_id, id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_transfers_proj_idem ON public.stock_transfers (project_id, idempotency_key) WHERE idempotency_key IS NOT NULL AND idempotency_key <> '';

CREATE TABLE IF NOT EXISTS public.stock_transfer_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  transfer_id UUID NOT NULL,
  inventory_item_id UUID,
  variant_id UUID,
  qty NUMERIC(14,3) NOT NULL CHECK (qty > 0),
  unit_cost_snapshot NUMERIC(14,4) NOT NULL DEFAULT 0 CHECK (unit_cost_snapshot >= 0),
  CONSTRAINT chk_tri_exclusive_arc CHECK ((inventory_item_id IS NOT NULL AND variant_id IS NULL) OR (inventory_item_id IS NULL AND variant_id IS NOT NULL)),
  CONSTRAINT fk_tri_transfer FOREIGN KEY (project_id, transfer_id) REFERENCES public.stock_transfers(project_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_tri_inv FOREIGN KEY (project_id, inventory_item_id) REFERENCES public.inventory_items(project_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_tri_var FOREIGN KEY (project_id, variant_id) REFERENCES public.product_variants(project_id, id) ON DELETE RESTRICT
);

CREATE OR REPLACE FUNCTION public.guard_transfer_items_draft_only()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_status TEXT; v_tr_id UUID; v_proj UUID;
BEGIN
  v_tr_id := COALESCE(NEW.transfer_id, OLD.transfer_id);
  v_proj := COALESCE(NEW.project_id, OLD.project_id);
  SELECT status INTO v_status FROM public.stock_transfers WHERE project_id = v_proj AND id = v_tr_id FOR KEY SHARE;
  IF v_status IS DISTINCT FROM 'draft' THEN RAISE EXCEPTION 'TRANSFER_ITEMS_IMMUTABLE_NON_DRAFT'; END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
REVOKE ALL ON FUNCTION public.guard_transfer_items_draft_only() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_guard_transfer_items_draft_only ON public.stock_transfer_items;
CREATE TRIGGER trg_guard_transfer_items_draft_only BEFORE INSERT OR UPDATE OR DELETE ON public.stock_transfer_items
  FOR EACH ROW EXECUTE FUNCTION public.guard_transfer_items_draft_only();

INSERT INTO public.branches (project_id, code, name, is_default)
SELECT p.id, 'MAIN', 'الفرع الرئيسي', TRUE FROM public.projects p
 WHERE NOT EXISTS (SELECT 1 FROM public.branches b WHERE b.project_id = p.id AND b.is_default = TRUE)
ON CONFLICT DO NOTHING;

INSERT INTO public.warehouses (project_id, branch_id, code, name, is_default)
SELECT b.project_id, b.id, 'WH-MAIN', 'المخزن الرئيسي', TRUE FROM public.branches b
 WHERE b.is_default = TRUE AND NOT EXISTS (SELECT 1 FROM public.warehouses w WHERE w.project_id = b.project_id AND w.is_default = TRUE)
ON CONFLICT DO NOTHING;

ALTER TABLE public.branches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.warehouses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.warehouse_stock_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_transfer_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.branches, public.warehouse_stock_balances, public.stock_transfers, public.stock_transfer_items FROM PUBLIC, anon;

DROP POLICY IF EXISTS br_select ON public.branches; DROP POLICY IF EXISTS br_insert ON public.branches; DROP POLICY IF EXISTS br_update ON public.branches; DROP POLICY IF EXISTS br_delete_deny ON public.branches;
CREATE POLICY br_select ON public.branches FOR SELECT TO authenticated USING (public.is_project_member(project_id));
CREATE POLICY br_insert ON public.branches FOR INSERT TO authenticated WITH CHECK (public.has_project_permission(project_id, 'branches.manage'));
CREATE POLICY br_update ON public.branches FOR UPDATE TO authenticated USING (public.has_project_permission(project_id, 'branches.manage')) WITH CHECK (public.has_project_permission(project_id, 'branches.manage'));
CREATE POLICY br_delete_deny ON public.branches FOR DELETE TO authenticated USING (FALSE);

DROP POLICY IF EXISTS wh_select ON public.warehouses; DROP POLICY IF EXISTS wh_insert ON public.warehouses; DROP POLICY IF EXISTS wh_update ON public.warehouses; DROP POLICY IF EXISTS wh_delete_deny ON public.warehouses;
CREATE POLICY wh_select ON public.warehouses FOR SELECT TO authenticated USING (public.is_project_member(project_id));
CREATE POLICY wh_insert ON public.warehouses FOR INSERT TO authenticated WITH CHECK (public.has_project_permission(project_id, 'branches.manage'));
CREATE POLICY wh_update ON public.warehouses FOR UPDATE TO authenticated USING (public.has_project_permission(project_id, 'branches.manage')) WITH CHECK (public.has_project_permission(project_id, 'branches.manage'));
CREATE POLICY wh_delete_deny ON public.warehouses FOR DELETE TO authenticated USING (FALSE);

DROP POLICY IF EXISTS wsb_select ON public.warehouse_stock_balances; DROP POLICY IF EXISTS wsb_insert_deny ON public.warehouse_stock_balances; DROP POLICY IF EXISTS wsb_update_deny ON public.warehouse_stock_balances; DROP POLICY IF EXISTS wsb_delete_deny ON public.warehouse_stock_balances;
CREATE POLICY wsb_select ON public.warehouse_stock_balances FOR SELECT TO authenticated USING (public.has_project_permission(project_id, 'inventory.view'));
CREATE POLICY wsb_insert_deny ON public.warehouse_stock_balances FOR INSERT TO authenticated WITH CHECK (FALSE);
CREATE POLICY wsb_update_deny ON public.warehouse_stock_balances FOR UPDATE TO authenticated USING (FALSE) WITH CHECK (FALSE);
CREATE POLICY wsb_delete_deny ON public.warehouse_stock_balances FOR DELETE TO authenticated USING (FALSE);

DROP POLICY IF EXISTS tr_select ON public.stock_transfers; DROP POLICY IF EXISTS tr_insert ON public.stock_transfers; DROP POLICY IF EXISTS tr_update_deny ON public.stock_transfers; DROP POLICY IF EXISTS tr_delete_deny ON public.stock_transfers;
CREATE POLICY tr_select ON public.stock_transfers FOR SELECT TO authenticated USING (public.has_project_permission(project_id, 'inventory.view'));
CREATE POLICY tr_insert ON public.stock_transfers FOR INSERT TO authenticated WITH CHECK (public.has_project_permission(project_id, 'transfers.create') AND status = 'draft');
CREATE POLICY tr_update_deny ON public.stock_transfers FOR UPDATE TO authenticated USING (FALSE) WITH CHECK (FALSE);
CREATE POLICY tr_delete_deny ON public.stock_transfers FOR DELETE TO authenticated USING (FALSE);

DROP POLICY IF EXISTS tri_select ON public.stock_transfer_items; DROP POLICY IF EXISTS tri_insert ON public.stock_transfer_items; DROP POLICY IF EXISTS tri_update_deny ON public.stock_transfer_items; DROP POLICY IF EXISTS tri_delete_deny ON public.stock_transfer_items;
CREATE POLICY tri_select ON public.stock_transfer_items FOR SELECT TO authenticated USING (public.has_project_permission(project_id, 'inventory.view'));
CREATE POLICY tri_insert ON public.stock_transfer_items FOR INSERT TO authenticated WITH CHECK (
  public.has_project_permission(project_id, 'transfers.create')
  AND EXISTS (SELECT 1 FROM public.stock_transfers t WHERE t.project_id = stock_transfer_items.project_id AND t.id = stock_transfer_items.transfer_id AND t.status = 'draft')
);
CREATE POLICY tri_update_deny ON public.stock_transfer_items FOR UPDATE TO authenticated USING (FALSE) WITH CHECK (FALSE);
CREATE POLICY tri_delete_deny ON public.stock_transfer_items FOR DELETE TO authenticated USING (FALSE);

COMMIT;
