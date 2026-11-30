# PRO_VARIANTS_DESIGN_SPEC.md — التصميم المعماري المعتمد لمحرك المتغيرات الاحترافي Pro (`STEP 64 — Design Only`)

- **الخطوة:** `STEP 64` (بوابة تصميم فقط — **صفر تعديل على الكود التنفيذي أو الترحيلات**)
- **المشروع:** Mashroui Min Beiti — v5 Platform (`5.0.0`)
- **النطاق المستهدف:** قطاعات الملابس والعبايات (`fashion`)، الأحذية والحقائب، الهدايا والعطور (`gifts`)، الطلب المسبق (`preorder`)، والنشاط المخصص (`custom`).
- **معيار الأداء:** `speed-engineer` (**Tier S**: فهارس مركّبة وجزئية خفيفة، بدون تعقيد فائض).
- **التوافق العكسي:** 100% متوافق مع المنتجات القديمة (بدون متغيرات) ومع `products.variants_json` و`orders.variant_label` المضافة في `Migration 011`، ودون المساس بترحيلات `001`–`015`.

---

## 1. قاموس البيانات والمفاهيم المعتمدة

| الكيان | الدور | القواعد الصارمة |
| :--- | :--- | :--- |
| **المنتج الأب (`products`)** | الحاوية التجارية العامة (اسم، تصنيف، وصف، صورة رئيسية، سعر وتكلفة افتراضيان، وصفة BOM اختيارية). | يبقى يعمل كما هو للمنتجات البسيطة (مثل الحلويات) دون إلزامها بمتغيرات. |
| **الخصائص (`product_attributes`)** | تعريف المحاور لكل منتج (مثل: `اللون`، `المقاس`، `الخامة`، `الموديل`، `السعة`). | حتى 3 محاور لكل منتج في الواجهة لمنع انفجار التركيبات، وكل خاصية لها قائمة قيم منظمة (`values_json`). |
| **التركيبة / المتغير (`product_variants`)** | وحدة البيع والمخزون المستقلة (مثل: `أسود / مقاس 40` أو `كحلي / L / كتان`). | لها `id` ثابت (UUID)، و`sku` و`barcode` فريدان **على مستوى المشروع**، وسعر وتكلفة (يرثان من المنتج الأب عند عدم التخصيص)، و`stock_qty` و`min_stock` وحالة `is_active` (تعطيل بدون حذف للحفاظ على الفواتير القديمة). |
| **حركات مخزون المتغيرات (`variant_stock_movements`)** | دفتر تدقيق مستقل وغير قابل للتكرار لكل خصم أو إضافة أو مرتجع أو جرد لمتغير. | منفصل عن `inventory_movements` (الذي يرتبط بـ `inventory_items` بـ `NOT NULL`) لتجنب كسر BOM أو ترحيلات `001`–`015`؛ محمي بـ `(project_id, idempotency_key)`. |
| **بند الطلبية (`order_items`)** | يثبّت لقطة المتغير لحظة البيع (`variant_id`, `variant_sku`, `variant_label`, `variant_attributes_json`, `unit_price_lyd`, `unit_cost_lyd`). | تعديل سعر أو اسم المتغير لاحقاً لا يغيّر الفواتير والطلبيات التاريخية أبداً. |

---

## 2. مخطط قاعدة البيانات المقترح (`Migration 016: 016_pro_variants_engine.sql`)

### أ. الجداول الجديدة
1. **`public.product_attributes`**
   - الأعمدة: `id UUID PRIMARY KEY`, `project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE`, `product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE`, `name TEXT NOT NULL`, `values_json JSONB NOT NULL DEFAULT '[]'::jsonb`, `sort_order INTEGER NOT NULL DEFAULT 0`, `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`.
   - الفهرس: `(project_id, product_id, sort_order)`.

2. **`public.product_variants`**
   - الأعمدة:
     - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
     - `project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE`
     - `product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE`
     - `sku TEXT NOT NULL DEFAULT ''`
     - `barcode TEXT NOT NULL DEFAULT ''`
     - `label TEXT NOT NULL`
     - `attributes_json JSONB NOT NULL DEFAULT '{}'::jsonb`
     - `price_lyd NUMERIC(12,3) NOT NULL CHECK (price_lyd >= 0)`
     - `cost_lyd NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK (cost_lyd >= 0)`
     - `stock_qty NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK (stock_qty >= 0)`
     - `min_stock NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK (min_stock >= 0)`
     - `image_url TEXT NOT NULL DEFAULT ''`
     - `is_active BOOLEAN NOT NULL DEFAULT TRUE`
     - `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`, `updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`
   - القيود والفهارس (`Tier S`):
     - `CREATE UNIQUE INDEX uq_product_variants_project_sku ON public.product_variants (project_id, lower(sku)) WHERE sku <> '';`
     - `CREATE UNIQUE INDEX uq_product_variants_project_barcode ON public.product_variants (project_id, lower(barcode)) WHERE barcode <> '';`
     - `CREATE INDEX idx_product_variants_project_product ON public.product_variants (project_id, product_id, is_active);`

3. **`public.variant_stock_movements`**
   - الأعمدة: `id UUID PRIMARY KEY`, `project_id UUID NOT NULL`, `variant_id UUID NOT NULL REFERENCES public.product_variants(id) ON DELETE CASCADE`, `movement_type TEXT NOT NULL CHECK (movement_type IN ('purchase_in','order_out','return_in','cancel_restore','adjustment'))`, `qty_delta NUMERIC(12,3) NOT NULL`, `unit_cost_lyd NUMERIC(12,3) NOT NULL DEFAULT 0`, `reference_type TEXT`, `reference_id UUID`, `idempotency_key TEXT`, `note TEXT`, `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`.
   - الفهرس الفريد المعزول للمشروع: `CREATE UNIQUE INDEX uq_variant_movements_project_idem ON public.variant_stock_movements (project_id, idempotency_key) WHERE idempotency_key IS NOT NULL AND idempotency_key <> '';`

### ب. التوسعة غير الكاسرة على `public.order_items`
- `ALTER TABLE public.order_items ADD COLUMN IF NOT EXISTS variant_id UUID REFERENCES public.product_variants(id) ON DELETE SET NULL;`
- `ALTER TABLE public.order_items ADD COLUMN IF NOT EXISTS variant_sku TEXT NOT NULL DEFAULT '';`
- `ALTER TABLE public.order_items ADD COLUMN IF NOT EXISTS variant_label TEXT NOT NULL DEFAULT '';`
- `ALTER TABLE public.order_items ADD COLUMN IF NOT EXISTS variant_attributes_json JSONB NOT NULL DEFAULT '{}'::jsonb;`

### ج. الأمان والعزل (`RLS` + `Atomic RPC`)
- تفعيل `ROW LEVEL SECURITY` على الجداول الثلاثة الجديدة مع سياسة InitPlan قياسية عبر `(SELECT auth.uid())` للتحقق من ملكية/عضوية `project_id`، وحظر تام لدور `anon`.
- إضافة دالة حفظ ذرية `public.save_tenant_variants_atomic(p_project_id UUID, p_snapshot JSONB)` محمية بـ `assert_service_role_caller('save_tenant_variants_atomic')` و`pg_advisory_xact_lock` ومحصورة بدور `service_role` فقط (تُستدعى داخل `SupabasePersistenceAdapter.saveTenantState` بعد الدوال القائمة دون تعديل `001`–`015`).

---

## 3. قواعد المنطق التجاري والمحاسبي (`src/core/`)

1. **إنشاء وتعديل المنتج (`upsertProduct` في `src/core/inventory.js`):**
   - قراءة وحفظ `payload.attributes` و`payload.variants` بعد تطبيعها عبر محرك متغيرات موحد (`normalizeProductVariantsPro`).
   - التحقق الصارم من عدم تكرار `sku` أو `barcode` (غير الفارغين) عبر جميع منتجات المشروع (يرفض بـ `409 DUPLICATE_SKU` أو `409 DUPLICATE_BARCODE`).
   - السماح بتعطيل تركيبة (`isActive: false`) دون حذفها إذا كانت مرتبطة بطلبيات سابقة.
2. **خصم المخزون عند التسليم (`deductInventoryForOrder`):**
   - إذا كان بند الطلبية يحتوي على `variantId`: يخصم من `variant.stock` ويسجل حركة `order_out` في `state.variantMovements` بمفتاح `variant_out:${order.id}:${variantId}` (ويحسب `COGS` من `variant.cost` أو `product.unitCost`).
   - رفض الخصم إذا كان الرصيد غير كافٍ مع رسالة واضحة باسم التركيبة والمقاس/اللون.
   - إذا كان المنتج بلا متغيرات (مثل الحلويات): يستمر مسار `BOM` (`product.recipe`) القديم دون أي تغيير.
3. **الإلغاء والمرتجع الكلي/الجزئي (`restoreInventoryForOrder` & `returnOrder`):**
   - استرجاع الكمية لنفس `variantId` بالضبط عبر حركة `cancel_restore` أو `return_in` بمفتاح منع تكرار `variant_restore:${order.id}:${variantId}` (ممنوع الاسترجاع المزدوج).
   - دعم المرتجع الجزئي لمتغير محدد (مثلاً إرجاع قطعة مقاس `M` فقط من طلبية فيها `M` و`L`).
4. **الجرد والتعديل اليدوي (`adjustVariantStock`):**
   - تسجيل حركة `adjustment` بدفتر `variantMovements` مع سبب واضح.
5. **التوافق العكسي والترحيل (`src/core/migration.js`):**
   - عند استيراد نسخة قديمة تحتوي على `product.variants` بالشكل البسيط (`STEP 46`)، تُحوّل تلقائياً للصيغة Pro دون فقدان أي سعر أو رصيد، مع إعادة توليد UUIDs معزولة عند الاستيراد بين مشاريع مختلفة (`MBV5-P0-01`).

---

## 4. تصميم تجربة المستخدم والمتجر العام (يُنفّذ في `STEP 66`)

1. **منشئ المتغيرات في `frontend/index.html`:** استبدال حقل `newProdVariantsInput` المعطّل بواجهة واضحة:
   - إضافة خاصية + قيمها (أمثلة جاهزة بنقرة واحدة: ملابس `مقاس + لون`، أحذية `مقاس 36–45 + لون`، حقائب `لون + حجم`).
   - زر «توليد التركيبات» يولّد التركيبات الممكنة مع زر حذف/استبعاد فوري لأي تركيبة غير متوفرة في السوق.
   - جدول تحرير سريع لكل تركيبة: السعر، التكلفة، الرصيد، حد التنبيه، SKU، الباركود، وتفعيل/إيقاف.
2. **في الطلبيات والمتجر العام (`/store/:slug`):**
   - الزبون والتاجر يختاران التركيبة المتاحة فقط؛ التركيبات ذات الرصيد `0` تظهر كـ «نفد من المخزون» ولا يمكن طلبها.
   - حساب السعر على الخادم في `POST /api/public/store/:slug/order` يقرأ `variant.price` مباشرة من الخادم (منع أي تلاعب).
3. **استيراد وتصدير CSV + البحث والفلترة:** فلترة المنتجات والتركيبات حسب اللون/المقاس/الـ SKU/الباركود وتصدير/استيراد CSV بأمان (حماية CSV Formula Injection).

---

## 5. خطة التنفيذ المرحلية ومعايير القبول (`STEP 65` – `STEP 67`)

- **`STEP 65` (Backend + DB):** إنشاء `Migration 016` + تحديث `src/core/inventory.js`, `orders.js`, `sectors.js`, `migration.js` + `server/storage.js`, `server/index.js` (بما فيه دعم `variantId` في `/api/public/store/:slug/order`).
- **`STEP 66` (Frontend + Storefront + CSV):** بناء واجهة منشئ المتغيرات في `frontend/index.html` + دعم اختيار المتغير في `frontend/storefront.html` + البحث والفلترة وCSV.
- **`STEP 67` (Verification Gate):** حزمة اختبارات `tests/pro_variants.test.js` تغطي: CRUD المتغيرات، تفرد SKU/Barcode داخل المشروع والسماح بتكراره بين مستأجرين مختلفين، البيع والخصم الذري، رفض البيع عند نفاد رصيد المتغير، الإلغاء والمرتجع الجزئي لمتغير محدد، الجرد، التوافق العكسي والنسخ الاحتياطي، تحديث `EXPECTED_MIGRATIONS` (`001`–`016`)، وتحديث `tests/browser_e2e.py`.
