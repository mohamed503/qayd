# وثيقة التصميم المعماري والمحاسبي للجرد المخزني الاحترافي (`STEP 92` — Design Only)
**المشروع:** مشروعي من بيتي V5 (`mashroui-min-beiti-platform` v5.0.0)  
**المرجع الحاكم:** القسم `6.4` والأقسام `8` و`10` و`12` من `docs/mashroui_v5_ux_gap_analysis_and_atomic_plan_ar_v2_9_1_1_final.md` (`v2.9.1.1`)  
**نطاق هذه الخطوة (`STEP 92`):** وثيقة تصميم فقط (**صفر كود برمجي وصفر SQL**). تم حسم **`DEC-05`** باختيار المدير لكل جلسة (`allow_with_delta` أو `freeze_scope`).

---

## 1. الأهداف والقيود الصارمة
1. **إغلاق الثغرة التاريخية:** منع أي تعديل صامت على أرصدة المخزون؛ كل تسوية جرد تمر عبر جلسة جرد موثّقة بدورة حالات صارمة وسجل حركات غير قابل للتلاعب (`inventory_movements` / `variant_stock_movements`).
2. **فصل اعتماد الكميات عن الترحيل المالي (مرحلتان مستقلتان):**
   - **المرحلة 1 (الكميات فقط):** دالة RPC الذرية الوحيدة `public.approve_stock_audit_quantities_atomic(p_project_id, p_session_id, p_expected_review_version, p_approver_user_id)` تُعدّل الكميات في `warehouse_stock_balances` وتُسجل الحركات وتُرجع `{ ok, session_id, adjusted_lines, journal_batch_id: null, financial_posting_status: 'pending_valuation' }`. لا تُرجع `total_loss_lyd` أو `total_gain_lyd` ولا تنشئ قيداً مالياً.
   - **المرحلة 2 (التقييم والترحيل المالي — وفق `DEC-04` و`DEC-09` المعتمدَين):** ترحيل فروق الجرد عبر `WAC` (البديل أ لفائض الجرد) إلى حسابات النظام المربوطة بـ `system_role` (`1200` أصل المخزون، `4210` إيراد فائض الجرد، `5120` مصروف عجز وتلف الجرد) مع شمول `variantsAssetValue` دون ازدواج مع المنتج الأب.
3. **رفض الاعتماد الناقص أو المتقادم:** يُرفض أي تصميم يسمح باعتماد أسطر غير معدودة (`counted_qty IS NULL`) أو أسطر بحالة إعادة عدّ (`needs_recount`) أو تجاوز `warehouses.stock_revision` / `review_stock_revision`.

---

## 2. قرار المالك المعتمد لـ `DEC-05` (مُقفَل)
**القرار المعتمد من مالك المشروع:** يُترك الخيار للمدير **عند فتح كل جلسة جرد (`per_session_choice`)** ليختار صراحةً بين **`allow_with_delta`** (استمرار البيع واحتساب فروقات الحركات تلقائياً) أو **`freeze_scope`** (إيقاف البيع والصرف على نطاق الجرد حتى الإغلاق).
- لا توجد قيمة افتراضية صامتة في SQL (`movement_policy` يبقى `NULL` في `draft` ويُشترط تحديده صراحةً قبل الانتقال إلى `counting`)، وتُقفَل السياسة المختارة بمجرد بدء العدّ (`AUDIT_SESSION_KEYS_IMMUTABLE`) ويدعم المحرك والـ API والواجهة كلتا السياستين بالكامل:

| الخيار | السلوك التشغيلي أثناء الجرد | الأثر على `delta_since_snapshot` والاعتماد | متى يُختار؟ |
| :--- | :--- | :--- | :--- |
| **`allow_with_delta`** *(موصى به للمتاجر النشطة)* | يستمر البيع والاستلام والتحويل بشكل طبيعي أثناء العدّ. | يُحتسب صافي الحركات اللاحقة للقطة (`delta_since_snapshot`) بين `snapshot_stock_revision` و`review_stock_revision`؛ وإذا تغير `warehouses.stock_revision` بعد دخول المراجعة يُرفض الاعتماد بـ `STALE_AUDIT_SNAPSHOT` حتى تحديث اللقطة. | محلات التجزئة، الأزياء، نقاط البيع المفتوحة أثناء الجرد. |
| **`freeze_scope`** *(صارم)* | تُجمَّد حركات البيع والصرف والتحويل على المخزن/الأصناف المشمولة في الجلسة حتى إغلاقها أو إلغائها. | يكون `delta_since_snapshot = 0` حتمياً؛ أي محاولة حركة على النطاق المجمّد تُرفض حتى انتهاء الجرد. | الجرد السنوي المغلق بعد ساعات الدوام أو المخازن المركزية. |

> **حالة البوابة لـ `STEP 93`:** تم اعتماد `DEC-05` (`per_session_choice`: دعم السياستين معاً باختيار المدير لكل جلسة جرد)، وبالتالي أصبحت `STEP 93` جاهزة للتنفيذ فور موافقة المالك.

---

## 3. دورة حياة جلسة الجرد الكاملة (12 خطوة وحالات صارمة)
تتحرك جلسة الجرد حصراً عبر آلة حالات مغلقة (لا يُسمح بالقفز العشوائي ولا التعديل بعد `locked`/`approved`):

1. **`draft` (مسودة):** اختيار المخزن (`warehouse_id`)، النطاق (`full` / `category` / `spot`)، وسياسة الحركات (`movement_policy` المعتمدة في `DEC-05`).
2. **التقاط اللقطة الأولية (`start_inventory_audit_counting_atomic`):** قفل صف المخزن وتسجيل `snapshot_stock_revision = warehouses.stock_revision` ونسخ أرصدة `warehouse_stock_balances` (`system_qty_snapshot`, `unit_cost_snapshot`) إلى `inventory_audit_lines`، والانتقال إلى **`counting`**.
3. **`counting` (قيد العدّ الفعلي):** إدخال `counted_qty` لكل سطر (يدوياً أو بالباركود) مع تسجيل `counted_by` و`counted_at`.
4. **إرسال للمراجعة (`submit_inventory_audit_for_review_atomic`):** التحقق من عدم وجود أي سطر غير معدود (`counted_qty IS NULL`)، وتثبيت `review_stock_revision = warehouses.stock_revision` وزيادة `review_version`، والانتقال إلى **`in_review`**.
5. **المراجعة وطلب إعادة العدّ (اختياري):** يمكن للمراجع وسم أي سطر مشكوك فيه بـ `needs_recount = TRUE` (يُمنع الاعتماد بـ `AUDIT_PENDING_RECOUNT` ما دام أي سطر يحمل هذه العلامة).
6. **تحديث اللقطة عند تغيّر المخزون (`refresh_inventory_audit_review_snapshot_atomic`):** في حالة تغيّر `warehouses.stock_revision` أثناء المراجعة (تحت `allow_with_delta`)، يُحدّث المراجع `delta_since_snapshot` و`review_stock_revision` ويرفع `review_version`.
7. **فحص `Maker-Checker` الصارم:** يُمنع أن يكون المعتمد (`p_approver_user_id`) هو نفسه منشئ الجلسة أو آخر من عدّ سطراً فيها (`MAKER_CHECKER_VIOLATION`)، ويُشترط امتلاك صلاحية **`audit.approve`** (المفصولة عن `audit.count` في سجل الـ 43 صلاحية).
8. **اعتماد فروقات الكميات ذرياً (`approve_stock_audit_quantities_atomic`):** تنفيذ المعاملة بترتيب الأقفال الموحّد (`L1..L5`)، رفض الرصيد السالب (`NEGATIVE_STOCK_ON_AUDIT`)، تحديث `warehouse_stock_balances`، مزامنة `inventory_items` / `product_variants` دون ازدواجية، وإدراج حركات `adjustment` موثّقة.
9. **تجميد الجلسة (`approved` / `locked`):** إقفال مفاتيح الجلسة (`AUDIT_SESSION_KEYS_IMMUTABLE`) ومنع الحذف (`DELETE` ممنوع كلياً).
10. **التقييم والترحيل المالي (المرحلة 2 — وفق `DEC-04` و`DEC-09`):** احتساب `variance_value_lyd = round(abs(variance_qty) * reference_unit_cost, 3)` وترحيل دفعة متوازنة (`1200` مقابل `4210` للفائض أو `5120` للعجز) مع تحديث `financial_posting_status = 'posted'`.
11. **الإلغاء الآمن (`cancelled`):** مسموح فقط في `draft` أو `counting` أو `in_review` (قبل الاعتماد) بدون أي أثر مخزني أو مالي.
12. **الأرشفة والتدقيق:** الاحتفاظ الكامل بلقطات الأرصدة والفروقات ومنفذي كل خطوة في سجل التدقيق (`audit_log`).

---

## 4. مخطط `Migration 022` (`022_stock_audit_sessions.sql`)
*ملاحظة: لا تعديل إطلاقاً على الترحيلات التاريخية `001–021`.*

### 4.1 جدول `public.inventory_audit_sessions`
- المفاتيح والعزل: `id UUID PRIMARY KEY`، `project_id UUID NOT NULL`، `warehouse_id UUID NOT NULL` (مفتاح أجنبي مركب `(project_id, warehouse_id) REFERENCES warehouses(project_id, id) ON DELETE RESTRICT`).
- الحقول الأساسية: `session_no TEXT NOT NULL`، `scope_type TEXT CHECK (scope_type IN ('full','category','spot'))`، `movement_policy TEXT CHECK (movement_policy IN ('allow_with_delta','freeze_scope'))` *(NULL بدون قيمة افتراضية)*، `status TEXT CHECK (status IN ('draft','counting','in_review','approved','cancelled'))`، `financial_posting_status TEXT NOT NULL DEFAULT 'pending_valuation' CHECK (financial_posting_status IN ('pending_valuation','posted','not_applicable'))`.
- حقول التزامن والتدقيق: `snapshot_stock_revision BIGINT`، `review_stock_revision BIGINT`، `review_version INTEGER NOT NULL DEFAULT 0`، `created_by UUID`، `approved_by UUID`، `approved_at TIMESTAMPTZ`، `journal_batch_id UUID NULL`.

### 4.2 جدول `public.inventory_audit_lines` (`Exclusive-Arc`)
- المفتاح المركب للجلسة: `FOREIGN KEY (project_id, session_id) REFERENCES inventory_audit_sessions(project_id, id) ON DELETE CASCADE`.
- **قيد `Exclusive-Arc` الإلزامي:**
  ```sql
  CHECK (
    (inventory_item_id IS NOT NULL AND variant_id IS NULL) OR
    (inventory_item_id IS NULL AND variant_id IS NOT NULL)
  )
  ```
  مع فهرسين فريدين جزئيين لمنع تكرار نفس الصنف أو المتغير داخل نفس الجلسة (`uq_audit_lines_item` و`uq_audit_lines_variant`).
- الحقول الحسابية: `system_qty_snapshot NUMERIC(14,3) NOT NULL`، `delta_since_snapshot NUMERIC(14,3) NOT NULL DEFAULT 0`، `counted_qty NUMERIC(14,3) NULL`، `variance_qty NUMERIC(14,3) NULL`، `unit_cost_snapshot NUMERIC(14,3) NOT NULL DEFAULT 0`، `needs_recount BOOLEAN NOT NULL DEFAULT FALSE`، `counted_by UUID`، `counted_at TIMESTAMPTZ`.

### 4.3 الحماية والصلاحيات (8 سياسات RLS + حظر `anon` و`DELETE`)
- **8 سياسات RLS** (4 على `inventory_audit_sessions` و4 على `inventory_audit_lines`) معزولة بـ `project_id` عبر `InitPlan`.
- **`REVOKE ALL` من `PUBLIC` و`anon`** على الجداول والدوال، و**منع `DELETE`** على الجلسات والأسطر المعتمدة، ومنع تغيير حالة الجلسة إلى `approved` خارج RPC (`AUDIT_APPROVAL_MUST_USE_RPC`) ومنع تعديل مفاتيح الجلسة بعد البدء (`AUDIT_SESSION_KEYS_IMMUTABLE`).

---

## 5. آلية `warehouses.stock_revision` وترتيب الأقفال (`Unified Lock Ordering Protocol`)
1. **عدم قابلية تزوير `stock_revision` (صفر GUC / `current_setting`):**
   - تُسحب صلاحية `UPDATE` الجدولية عن `public.warehouses` وتُمنح فقط على الأعمدة غير الحساسة (`branch_id, code, name, is_default, is_active`)، بينما تُدار `stock_revision` حصراً عبر 3 مشغلات `FOR EACH STATEMENT` مع `Transition Tables` وحارس `pg_trigger_depth() >= 2` بزيادة أحادية `+1`.
2. **ترتيب الأقفال التصاعدي الموحد (منع `40P01 Deadlock`):**
   - **L1:** `inventory_audit_sessions` (`FOR UPDATE ORDER BY id ASC`).
   - **L2:** `warehouses` (`FOR UPDATE ORDER BY id ASC`) — **دائماً قبل الأرصدة** حتى يكون القفل مستحوذاً عليه عند تحديث `stock_revision`.
   - **L3:** `warehouse_stock_balances` (`FOR UPDATE ORDER BY warehouse_id ASC, COALESCE(inventory_item_id, variant_id) ASC`).
   - **L4:** `inventory_items` / `product_variants` (`FOR UPDATE ORDER BY id ASC`).
   - **L5:** `inventory_movements` / `variant_stock_movements` (`INSERT` مع `idempotency_key`).
   - **L6:** `journal_batches` ← `financial_ledger` (في مرحلة الترحيل المالي اللاحقة).

---

## 6. عقد أخطاء RPC الإلزامية الـ 9 (`approve_stock_audit_quantities_atomic`)
| رمز الخطأ | سبب الرفض | حالة HTTP المقابلة |
| :--- | :--- | :--- |
| `FORBIDDEN_AUDIT_APPROVE` | غياب صلاحية `audit.approve` أو محاولة `admin` | `403` |
| `AUDIT_NOT_IN_REVIEW` | الجلسة ليست في حالة `in_review` | `409` |
| `MAKER_CHECKER_VIOLATION` | المعتمد هو نفسه منشئ الجلسة أو من قام بالعدّ | `403` |
| `AUDIT_INCOMPLETE_UNCOUNTED_LINES` | وجود سطر واحد على الأقل بـ `counted_qty IS NULL` | `422` |
| `AUDIT_PENDING_RECOUNT` | وجود سطر واحد على الأقل بـ `needs_recount = TRUE` | `409` |
| `STALE_AUDIT_SNAPSHOT` | تغيّر `warehouses.stock_revision` أو عدم تطابق `p_expected_review_version` | `409` |
| `NEGATIVE_STOCK_ON_AUDIT` | التسوية تؤدي إلى رصيد سالب (`< 0`) في `warehouse_stock_balances` | `422` |
| `AUDIT_APPROVAL_MUST_USE_RPC` | محاولة تحديث `status = 'approved'` مباشرةً خارج دالة RPC | `403` |
| `AUDIT_SESSION_KEYS_IMMUTABLE` | محاولة تعديل `project_id` أو `warehouse_id` أو `movement_policy` بعد بدء الجلسة | `409` |

---

## 7. معايير التحقق والاختبار المطلوبة للمراحل اللاحقة (`STEP 93–96`)
- **`STEP 93` (Migration 022 + Storage):** التحقق البنيوي من `022_stock_audit_sessions.sql` (8 سياسات RLS، `Exclusive-Arc`، `REVOKE anon`، عدم مساس `001–021`)، تحديث `EXPECTED_MIGRATIONS` إلى `001–022`.
- **`STEP 94` (`src/core/stock-audit.js`):** اختبارات وحدة كاملة لجميع الحالات والأخطاء الـ 9، حسابات `variance_qty` و`WAC` (البديل أ)، ومنع الازدواج مع المتغيرات (`DEC-09`).
- **`STEP 95` (API `/api/stock-audits*`):** اختبارات HTTP شاملة لصلاحيات `audit.count` مقابل `audit.approve` و`Maker-Checker` وتضارب `409 STALE_AUDIT_SNAPSHOT` وعزل `project_id`.
- **`STEP 96` (UI):** شاشة الجرد المخزني داخل تبويب المخزون مع تطابق `dist` بايت-لبايت.
- **الاختبارات الحية المؤجلة (`NOT RUN` محلياً):** `T-CONC-01..04` و`T-REV-01..09` و`T-PRIV-01..04` تُنفّذ على PostgreSQL حي عند إغلاق `STEP 61`/`STEP 110`.
