-- R6-8B: مسار تشغيل 3PL — الأعمدة والضوابط (C1-B، B1، B2، منع السيريال افتراضياً)
SET LOCAL ROLE qayd_owner;

-- 1. توسيع ملف المندوب بمخزن التخزين البيعي لدى شركة 3PL وخيار السماح بالسيريال ---------------------------------------
ALTER TABLE app.courier_profiles
  ADD COLUMN storage_warehouse_id uuid,
  ADD COLUMN serials_allowed boolean NOT NULL DEFAULT false;

ALTER TABLE app.courier_profiles
  ADD CONSTRAINT courier_profiles_storage_fkey
    FOREIGN KEY (company_id, storage_warehouse_id) REFERENCES app.warehouses (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT courier_profiles_3pl_shape_check CHECK (
    (fulfillment_mode = 'self' AND storage_warehouse_id IS NULL AND quarantine_3pl_id IS NULL)
    OR (fulfillment_mode = '3pl' AND kind = 'company' AND storage_warehouse_id IS NOT NULL AND quarantine_3pl_id IS NOT NULL)
  ),
  ADD CONSTRAINT courier_profiles_warehouses_distinct_check CHECK (
    (storage_warehouse_id IS NULL OR storage_warehouse_id <> transit_warehouse_id)
    AND (quarantine_3pl_id IS NULL OR quarantine_3pl_id <> transit_warehouse_id)
    AND (storage_warehouse_id IS NULL OR quarantine_3pl_id IS NULL OR storage_warehouse_id <> quarantine_3pl_id)
  );

CREATE UNIQUE INDEX courier_profiles_storage_key ON app.courier_profiles (company_id, storage_warehouse_id) WHERE storage_warehouse_id IS NOT NULL;
CREATE UNIQUE INDEX courier_profiles_q3pl_key ON app.courier_profiles (company_id, quarantine_3pl_id) WHERE quarantine_3pl_id IS NOT NULL;

-- حراسة ملف المندوب: التحقق من مخازن 3PL (تخزين بيعي مرتبط بالفرع + فحص خاص) إضافةً لمخزن الطريق ودور courier
CREATE OR REPLACE FUNCTION app_private.guard_courier_profile() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.warehouses w WHERE w.company_id = NEW.company_id AND w.id = NEW.transit_warehouse_id
       AND w.kind = 'transit' AND w.home_branch_id = NEW.branch_id) THEN
    RAISE EXCEPTION 'courier transit warehouse must be a transit warehouse of its branch' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.party_roles r WHERE r.company_id = NEW.company_id AND r.party_id = NEW.party_id AND r.role = 'courier') THEN
    RAISE EXCEPTION 'courier profile needs the courier role' USING ERRCODE = '23514';
  END IF;
  IF NEW.storage_warehouse_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM app.warehouses w JOIN app.branch_warehouses bw
         ON bw.company_id = w.company_id AND bw.warehouse_id = w.id AND bw.branch_id = NEW.branch_id
         WHERE w.company_id = NEW.company_id AND w.id = NEW.storage_warehouse_id
           AND w.kind IN ('sales', 'central') AND w.home_branch_id = NEW.branch_id) THEN
      RAISE EXCEPTION '3pl storage warehouse must be a sellable warehouse of its branch' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW.quarantine_3pl_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM app.warehouses w WHERE w.company_id = NEW.company_id AND w.id = NEW.quarantine_3pl_id
         AND w.kind = 'quarantine' AND w.home_branch_id = NEW.branch_id) THEN
      RAISE EXCEPTION '3pl quarantine warehouse must be a quarantine warehouse of its branch' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- 2. ضابط C1-B: مخزن الفحص العام للفرع يستبعد مخازن فحص 3PL عدّاً واختياراً (كما استبعدت C1 مخازن الطريق) --------------
CREATE OR REPLACE FUNCTION app_private.branch_quarantine(c uuid, b uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  n integer;
  w uuid;
BEGIN
  SELECT count(*), min(x.id::text)::uuid INTO n, w
  FROM app.warehouses x WHERE x.company_id = c AND x.home_branch_id = b AND x.kind = 'quarantine' AND x.status = 'active'
    AND NOT EXISTS (SELECT 1 FROM app.courier_profiles cp WHERE cp.company_id = x.company_id AND cp.quarantine_3pl_id = x.id);
  IF n = 0 THEN
    PERFORM 1 FROM app.branches x WHERE x.company_id = c AND x.id = b FOR UPDATE;
    SELECT count(*), min(x.id::text)::uuid INTO n, w
    FROM app.warehouses x WHERE x.company_id = c AND x.home_branch_id = b AND x.kind = 'quarantine' AND x.status = 'active'
      AND NOT EXISTS (SELECT 1 FROM app.courier_profiles cp WHERE cp.company_id = x.company_id AND cp.quarantine_3pl_id = x.id);
    IF n = 0 THEN
      w := app_private.new_id();
      INSERT INTO app.warehouses (id, company_id, home_branch_id, name, kind) VALUES (w, c, b, 'فحص المرتجعات', 'quarantine');
      RETURN w;
    END IF;
  END IF;
  IF n <> 1 THEN
    PERFORM app_private.invalid('quarantine');
  END IF;
  RETURN w;
END $$;

-- 3. B1: أعمدة صرف 3PL على الشحنة (مستند الصرف ومن صرفه لحفظ فصل المهام عند الفقد) وتوسيع قيد الخروج -------------------
ALTER TABLE app.shipments
  ADD COLUMN dispatched_by uuid REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD COLUMN handover_document_id uuid;

ALTER TABLE app.shipments
  ADD CONSTRAINT shipments_handover_doc_fkey
    FOREIGN KEY (company_id, handover_document_id) REFERENCES app.stock_documents (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE INDEX shipments_dispatched_by_idx ON app.shipments (dispatched_by) WHERE dispatched_by IS NOT NULL;
CREATE INDEX shipments_handover_doc_idx ON app.shipments (company_id, handover_document_id) WHERE handover_document_id IS NOT NULL;

DO $$
DECLARE v_con text;
BEGIN
  SELECT c.conname INTO v_con FROM pg_constraint c
  WHERE c.conrelid = 'app.shipments'::regclass AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) LIKE '%manifest_id IS NOT NULL%';
  IF v_con IS NOT NULL THEN
    EXECUTE format('ALTER TABLE app.shipments DROP CONSTRAINT %I', v_con);
  END IF;
END $$;

ALTER TABLE app.shipments
  ADD CONSTRAINT shipments_dispatch_doc_check CHECK (
    status IN ('created', 'packed')
    OR manifest_id IS NOT NULL
    OR (fulfillment_mode = '3pl' AND handover_document_id IS NOT NULL)
    OR result = 'cancelled'
  );
