-- الترحيل 0125: فهارس أداء Keyset Pagination لحركة المخزون وورديات نقطة البيع والشحنات غير المورّدة.
-- لا يغيّر أي سلوك أو صلاحية أو هيكل جدول؛ يضيف 3 فهارس مطابقة لترتيب الاستعلامات في 0063 و0122.
SET LOCAL ROLE qayd_owner;

-- 1. فهرس تعبيري لحركة الأصناف يطابق app.list_movements (0063_inventory_part_a.sql:523,536-538)
CREATE INDEX IF NOT EXISTS stock_movements_key_idx
  ON app.stock_movements (company_id, app_private.movement_key(document_id, line_no) DESC);

-- 2. فهرس مركب لورديات نقطة البيع يطابق app.list_pos_shifts (0122_perf_scale.sql:138-139) عند عرض كل الأجهزة
CREATE INDEX IF NOT EXISTS pos_shifts_opened_idx
  ON app.pos_shifts (company_id, opened_at DESC, id DESC);

-- 3. فهرس جزئي للشحنات المغلقة المسلّمة يطابق app.list_unsettled_shipments (0122_perf_scale.sql:174,183)
CREATE INDEX IF NOT EXISTS shipments_unsettled_delivered_idx
  ON app.shipments (company_id, delivered_at DESC NULLS LAST, id DESC)
  WHERE status = 'closed' AND result IN ('delivered', 'partial');
