# PRO_MASTER_EXECUTION_PLAN.md — الخطة التنفيذية التفصيلية الصارمة (Pro All-Sectors Plan: STEP 61 – STEP 75)

- **المشروع:** Mashroui Min Beiti — v5 Platform (`5.0.0`)
- **تاريخ الاعتماد:** 2026-11-27
- **المرجع البروتوكولي المُلزم:** `REMEDIATION_PROTOCOL.md` (الدورة الذرية ذات الـ 9 مراحل + قاعدة الخطوة الواحدة + التوقف الإلزامي `STOP`)
- **ملف الحالة الحيّة:** `REMEDIATION_STATE.md`
- **خط الأساس المعتمد عند الإدراج:** `STEP 60.7` (`85 / 85 PASS` محلياً · `Migrations 001–015` · حالة البوابة: `PENDING LIVE VERIFICATION`)
- **معيار الأداء:** `speed-engineer` (**Tier S**: أقل من 1,000 مستخدم، خطة مجانية فقط)

---

## 1. القواعد الصارمة الحاكمة للتنفيذ (لا يجوز خرق أي بند)

1. **خطوة واحدة فقط في كل جلسة/رد:** يُمنع دمج خطوتين أو البدء بخطوة قبل الموافقة الصريحة من مالك المشروع وتنفيذ دورة الـ 9 مراحل كاملة (`READ_STATE -> INSPECT -> BASELINE -> PLAN -> IMPLEMENT -> VERIFY -> REGRESSION -> UPDATE_STATE -> REPORT & STOP`).
2. **بوابات التصميم الإلزامية (`Design-Only STOP Gates`):** الخطوات `STEP 64` و`STEP 68` و`STEP 71` هي خطوات تصميم معماري فقط (صفر تعديل كود). لا يُكتب سطر كود واحد لأي محرك Pro قبل اعتماد تصميمه كتابياً.
3. **حماية الترحيلات القائمة (`Migrations 001–015`):** يُمنع تعديل أو حذف أي ملف ترحيل من `001` إلى `015`. كل توسعة بيانات تُضاف بترحيل جديد متسلسل (`016`، `017`، `018`) مع `RLS` عبر `(SELECT auth.uid())` وقصر دوال الحفظ الذري على `service_role`.
4. **سياسة النسخ الاحتياطية قبل أي تعديل:** قبل تعديل أي ملف، تُحفظ نسخة احتياطية منه في `.remediation_backups/stepXX/` مع ذكر مسارها في تقرير الخطوة.
5. **الصدق الدليلي الصارم:** كل ادعاء إنجاز يُربط بـ `file:line` + اسم الدالة/SQL + مخرج الاختبار الفعلي. أي اختبار خارجي غير منفّذ يُكتب صراحةً `NOT TESTED — REASON: ...`.
6. **تطابق النسخة المستقلة والانحدار الصفري:** بعد كل تعديل في الواجهة أو النواة، يجب نجاح `npm run build:standalone` و`npm test` بـ `0 FAIL` و`0 SKIP` مقارنة بخط الأساس.
7. **إلزامية التوافق العكسي (Backward Compatibility):** كل محرك Pro جديد يجب أن يعمل مع البيانات والمنتجات والنسخ الاحتياطية القديمة (`schemaVersion 5`) دون كسر أو فقدان أي سجل.

---

## 2. خارطة المراحل والخطوات التفصيلية (`STEP 61` – `STEP 75`)

### PHASE 13 — بوابة التحقق الحي وإغلاق الثغرتين التجاريتين الحرجتين (`STEP 61` – `STEP 63`)

#### STEP 61 — إغلاق بوابة التحقق الحي (`Live Verification Gate — STEP 60.7`)
- **النوع:** تشغيل حي على جهاز مالك المشروع + تحليل تقارير (بدون تعديل كود ما لم يظهر خلل حقيقي).
- **النطاق:**
  1. تطبيق `supabase/migrations/015_step60_7_atomic_complete_system_state.sql` يدوياً على Supabase بعد التحقق من `001`–`014`.
  2. تشغيل `npm run diagnose:live`، ثم على قاعدة اختبار معزولة تشغيل `npm run test:supabase-live` و`npm run test:rls-live` و`npm run test:ai-live`.
  3. تشغيل `npm run test:e2e` (Selenium 4+ — 11 سيناريو) ثم `npm run release:gate`.
- **معيار القبول (Exit Criteria):** تحوّل كل بنود `RELEASE_GATE_REPORT.md` من `NOT TESTED` إلى `PASS` (أو فتح خطوة إصلاح فرعية `STEP 61B` لأي خلل حي مُثبت بالدليل).

#### STEP 62 — المسار العام الحقيقي للمتجر المستقل (`GET /store/:slug` + `POST /api/public/store/:slug/order`)
- **المشكلة المثبتة:** `frontend/index.html` ينسخ رابط `${origin}/store/${slug}`، بينما `server/index.js` لا يحتوي أي مسار `/store` ويُرجع `404`.
- **النطاق:**
  1. إضافة مسار عام قرائي `GET /store/:slug` و`GET /api/public/store/:slug` يعرض بيانات المتجر العامة فقط (الاسم، الوصف، رقم الواتساب، المنتجات النشطة بأسعارها وصورها — بدون أي بيانات مالية أو تكاليف أو عملاء أو بيانات مستأجر آخر).
  2. إضافة مسار محمي بـ Rate Limit (`POST /api/public/store/:slug/order`) يسمح للزبون بإرسال طلب مباشر يُسجَّل كطلبية بحالة `pending_confirmation` مع زر إرسال ملخص الطلب لواتساب التاجر، واحترام حد `storefront` و`maxMonthlyOperations` للباقة.
  3. تذييل واضح غير مزعج «متجر مبني عبر مشروعي من بيتي» كمحرك انتشار عضوي.
- **الملفات المستهدفة:** `server/index.js`, `server/storage.js`, `frontend/index.html`, `dist/mashroui-min-beiti-v2.html`, `tests/platform.test.js`.
- **معيار القبول:** فتح `/store/:slug` بدون جلسة دخول يعرض المتجر ويسمح بتكوين سلة وإرسال طلب؛ أي `slug` غير موجود يعطي `404` نظيفاً؛ عزل المستأجرين 100% وعدم تسريب `unitCost` أو أي بيانات داخلية.

#### STEP 63 — إغلاق دورة الدفع اليدوي ولوحة إدارة SaaS (`Manual Payment & Admin SaaS UI`)
- **المشكلة المثبتة:** مسارات `/api/subscription/payment-requests` و`/api/admin/payment-requests` و`/api/admin/plans` و`/api/admin/saas-metrics` موجودة في الخادم وغير مربوطة في `frontend/index.html` و`frontend/admin.html`.
- **النطاق:**
  1. في `frontend/index.html`: إضافة واجهة «ترقية وتجديد الاشتراك» تتيح للتاجر اختيار الباقة ورفع طلب دفع يدوي (وسيلة الدفع: موبي كاش / تداول / سداد / تحويل مصرفي + رقم المرجع + المبلغ + ملاحظة) ومتابعة حالة طلبه (`pending_verification` / `verified` / `rejected`).
  2. في `frontend/admin.html`: إضافة 3 أقسام مربوطة بالـ APIs القائمة: (أ) مراجعة واعتماد/رفض طلبات الدفع اليدوي، (ب) إدارة كتالوج الباقات والأسعار والحدود، (ج) لوحة مؤشرات SaaS (التحويل، الاحتفاظ، التكلفة التشغيلية لكل مستأجر).
- **الملفات المستهدفة:** `frontend/index.html`, `dist/mashroui-min-beiti-v2.html`, `frontend/admin.html`, `tests/platform.test.js`, `tests/browser_e2e.py`.
- **معيار القبول:** دورة كاملة ناجحة من رفع التاجر لطلب دفع يدوي -> ظهوره في `admin.html` -> اعتماده/رفضه -> تحديث اشتراك التاجر مع منع تكرار الدفع (`Idempotency`).

---

### PHASE 14 — محرك المتغيرات الاحترافي Pro (`Pro Variants Engine` — ملابس، أحذية، حقائب، هدايا) (`STEP 64` – `STEP 67`)

#### STEP 64 — تصميم معمارية محرك المتغيرات Pro (`Design Only — STOP Gate`)
- **النوع:** تصميم فقط — **صفر تعديل كود** (توقف إلزامي بعد `PLAN` بانتظار موافقة المالك).
- **المخرجات المطلوبة (`docs/PRO_VARIANTS_DESIGN_SPEC.md`):**
  1. قاموس البيانات الموحد: المنتج الأب (`products`)، الخصائص (`product_attributes`: لون، مقاس، خامة، موديل، سعة)، القيم (`product_attribute_values`)، التركيبات (`product_variants`: `id`, `product_id`, `sku`, `barcode`, `label`, `attributes_json`, `price_lyd`, `cost_lyd`, `stock_qty`, `min_stock`, `image_url`, `is_active`).
  2. سياسة التوافق العكسي مع `products.variants_json` و`orders.variant_label` القائمة في `Migration 011` دون كسر أي منتج قديم.
  3. تصميم `Migration 016` (الجداول + الفهارس `Tier S` + سياسات `RLS` + ربط `order_items.variant_id` و`inventory_movements.variant_id` + تحديث الدالة الذرية `save_complete_system_state_atomic`).
  4. قواعد تفرد `SKU` و`Barcode` داخل كل مشروع (`(project_id, sku)` و`(project_id, barcode)`).
  5. مصفوفة سيناريوهات الاختبار (إنشاء، توليد تركيبات مع استبعاد غير المتاح، بيع، خصم مخزون متغير، إلغاء، مرتجع جزئي لمتغير محدد، جرد، استيراد/تصدير CSV، نسخ احتياطي واستعادة).

#### STEP 65 — تنفيذ قاعدة البيانات والنواة الخلفية للمتغيرات Pro (`Migration 016` + `Core` + `API`)
- **النطاق:**
  1. إنشاء `supabase/migrations/016_pro_variants_engine.sql` (دون لمس `001`–`015`).
  2. تطوير `src/core/inventory.js` و`src/core/orders.js` و`src/core/sectors.js` و`src/core/migration.js` لحفظ وتحميل وتعديل وإيقاف المتغيرات، وخصم واسترجاع المخزون بدقة على مستوى `variant_id`، وتثبيت `sku` و`price` و`cost` و`attributes` وقت البيع.
  3. تحديث `server/storage.js` و`server/index.js` بمسارات CRUD كاملة للمتغيرات وتحديث الحفظ الذري + التحقق من تفرد `SKU/Barcode` داخل المشروع.
- **معيار القبول:** نجاح كامل لاختبارات الوحدة والتكامل وعزل المستأجرين على مستوى `variant_id` مع بقاء المنتجات القديمة بدون متغيرات تعمل بنسبة 100%.

#### STEP 66 — تنفيذ واجهة المتغيرات Pro والمتجر العام والـ CSV (`Frontend + Storefront`)
- **النطاق:**
  1. استبدال حقل `newProdVariantsInput` المعطّل في `frontend/index.html` بمنشئ متغيرات Pro: تعريف خصائص وقيم -> توليد تركيبات تلقائياً مع إمكانية حذف/إيقاف التركيبات غير الموجودة -> تحرير السعر والتكلفة والـ SKU والباركود والرصيد لكل تركيبة.
  2. دعم اختيار المتغير (اللون/المقاس) عند إنشاء الطلبية، في سلة المتجر العام `/store/:slug` (مع إظهار «نفد من المخزون» لكل تركيبة رصيدها 0)، وفي المرتجعات والجرد.
  3. إضافة بحث وفلترة حسب اللون/المقاس/الـ SKU/الباركود + استيراد وتصدير CSV للمتغيرات.
- **معيار القبول:** تاجر ملابس/أحذية/حقائب ينشئ منتجاً بـ 6 تركيبات، يبيع تركيبتين، يرجع واحدة، ويجرد الباقي بدقة 100% من الواجهة ومن المتجر العام.

#### STEP 67 — اختبارات القبول والانحدار لمحرك المتغيرات Pro (`Verification Gate`)
- **النطاق:** إضافة حزمة اختبار مخصصة `tests/pro_variants.test.js` + تحديث `tests/browser_e2e.py` بسيناريو متجر أزياء كامل + التحقق من `npm run build:standalone` و`npm test` و`EXPECTED_MIGRATIONS` (`001`–`016`).

---

### PHASE 15 — محرك المواعيد والخدمات الاحترافي Pro (`Pro Appointments Engine` — تجميل، تصوير، تصميم، دروس) (`STEP 68` – `STEP 70`)

#### STEP 68 — تصميم معمارية محرك المواعيد Pro (`Design Only — STOP Gate`)
- **النوع:** تصميم فقط — **صفر تعديل كود** (توقف إلزامي بعد `PLAN`).
- **المخرجات المطلوبة (`docs/PRO_APPOINTMENTS_DESIGN_SPEC.md`):**
  1. مخطط `Migration 017`: جدول `appointments` (`id`, `project_id`, `customer_id`, `service_id`, `staff_id`, `start_at`, `end_at`, `duration_minutes`, `status`, `deposit_lyd`, `total_lyd`, `notes`, `reminder_sent_at`) + إعدادات ساعات العمل وأيام الإجازة.
  2. خوارزمية منع تضارب المواعيد (`Overlap Guard`) على مستوى الموظف والمشروع مع التزامن الآمن.
  3. ربط العربون والإلغاء وإعادة الجدولة بالخزينة (`treasury.js`) والمالية (`finance.js`) وسجل زيارات العميل (`crm.js`).

#### STEP 69 — تنفيذ قاعدة البيانات والنواة والـ API للمواعيد Pro (`Migration 017` + `src/core/appointments.js` + `server`)
- **النطاق:** إنشاء `supabase/migrations/017_pro_appointments_engine.sql` + وحدة `src/core/appointments.js` + مسارات `/api/appointments` في `server/index.js` + تحديث `server/storage.js` و`migration.js` + اختبارات تضارب الأوقات والعربون والعزل.

#### STEP 70 — واجهة التقويم والمواعيد Pro وحجز المتجر العام + الاختبارات (`Frontend + Storefront + Tests`)
- **النطاق:** بناء عرض يومي/أسبوعي متجاوب للجوال في `frontend/index.html` + زر تذكير واتساب فوري + إتاحة طلب حجز موعد من `/store/:slug` لقطاع الخدمات + `tests/pro_appointments.test.js` وتحديث `browser_e2e.py`.

---

### PHASE 16 — محرك الصيانة والضمان الاحترافي Pro (`Pro Repairs & Warranty Engine` — صيانة وورش) (`STEP 71` – `STEP 73`)

#### STEP 71 — تصميم معمارية محرك الصيانة والضمان Pro (`Design Only — STOP Gate`)
- **النوع:** تصميم فقط — **صفر تعديل كود** (توقف إلزامي بعد `PLAN`).
- **المخرجات المطلوبة (`docs/PRO_REPAIRS_DESIGN_SPEC.md`):**
  1. مخطط `Migration 018`: جدول `repair_tickets` (`ticket_no`, `customer_id`, `device_type`, `device_brand_model`, `serial_or_imei`, `fault_description`, `diagnosis_notes`, `status`, `inspection_fee_lyd`, `labor_fee_lyd`, `parts_cost_lyd`, `total_lyd`, `warranty_days`, `warranty_expires_at`, `delivered_at`) + `repair_ticket_parts` المربوطة بالمخزون.
  2. آلة حالات التذكرة الصارمة: `received -> diagnosing -> awaiting_approval -> repairing -> ready -> delivered` (مع حالات `cancelled` و`warranty_return`).
  3. قواعد خصم واسترجاع قطع الغيار ذرياً وحساب صافي الربح لكل تذكرة.

#### STEP 72 — تنفيذ قاعدة البيانات والنواة والـ API للصيانة والضمان Pro (`Migration 018` + `src/core/repairs.js` + `server`)
- **النطاق:** إنشاء `supabase/migrations/018_pro_repairs_warranty_engine.sql` + وحدة `src/core/repairs.js` + مسارات `/api/repairs` في `server/index.js` + تحديث `server/storage.js` و`migration.js` + اختبارات دورة التذكرة وقطع الغيار والضمان والعزل.

#### STEP 73 — واجهة تذاكر الصيانة وإيصال الضمان + الاختبارات (`Frontend + Tests`)
- **النطاق:** لوحة متابعة حالات التذاكر، إيصال استلام وإيصال تسليم وضمان قابل للطباعة والإرسال عبر واتساب، بحث سريع برقم التذكرة أو السيريال/IMEI للتحقق من سريان الضمان، و`tests/pro_repairs.test.js` وتحديث `browser_e2e.py`.

---

### PHASE 17 — التكيّف الذكي حسب القطاع وبوابة الإطلاق الشاملة (`STEP 74` – `STEP 75`)

#### STEP 74 — التكيّف التلقائي حسب `businessSector` ومعالج الإعداد السريع (`Sector-Adaptive UX & 90s Onboarding`)
- **النطاق:**
  1. ربط جميع أعلام `BUSINESS_SECTORS` (`usesBom`, `usesVariants`, `usesPreOrder`, `usesAppointments`, `usesWarranty`) فعلياً في `frontend/index.html` بحيث يرى كل تاجر أدوات قطاعه الـ Pro فقط بدون تشتيت.
  2. وضع وحدات الـ ERP الثقيلة (الرواتب والسُلف، الأصول والالتزامات، دراسة الجدوى 12 شهراً، التقارير الـ 8، الأكاديمية) خلف مفتاح «الوضع المتقدم» (مُعطّل افتراضياً للتاجر الجديد، ومتاح بضغطة واحدة دون حذف أي ميزة).
  3. معالج ترحيب سريع من 3 خطوات للحسابات الجديدة (اختيار القطاع -> اسم المتجر ورقم الواتساب -> إضافة أول منتج/خدمة ومشاركة رابط `/store/:slug`).

#### STEP 75 — بوابة الإطلاق النهائية الشاملة (`Final Pro Release Gate — Migrations 001–018`)
- **النطاق:**
  1. تحديث `EXPECTED_MIGRATIONS` (`001`–`018`) في `scripts/live-diagnostics.js` و`scripts/release-gate.js` و`docs/STEP_BY_STEP_LAUNCH_GUIDE.md`.
  2. تشغيل كامل حزم الاختبارات المحلية (`npm test` + `npm run build:standalone`) وتجهيز اختبارات `browser_e2e.py` الشاملة للقطاعات الـ 7 والمتجر العام والدفع اليدوي.
  3. تنفيذ التحقق الحي النهائي على جهاز المالك وإصدار `RELEASE_GATE_REPORT.md` بقرار `GO` صادق وموثّق.
