# TENANT_ISOLATION_VERIFICATION.md — تقرير التحقق من عزل المشاريع بعد الإصلاح (STEP 05 / MBV5-P0-01)

- **تاريخ التحقق:** 2026-11-26
- **الإصدار:** Mashroui Min Beiti — v5 Platform (`5.0.0`)
- **نطاق المراجعة:** التحقق من اكتمال إصلاح ثغرة عزل المشاريع عبر مسار استيراد النسخ الاحتياطية وطبقة PostgreSQL RPC (`STEP 03` + `STEP 04`) مع الالتزام بمعايير `speed-engineer` (**Tier S**: أقل من 1,000 مستخدم، خطة مجانية).

---

## 1. ملخص طبقات الحماية المُثبتة

| الطبقة | الملف والأسطر | الآلية المطبّقة | الحالة |
|---|---|---|---|
| **طبقة الترحيل (Application)** | `src/core/migration.js:9-59, 412-432` | إعادة اشتقاق جميع المعرّفات (`toEntityUUID`, `mapOptionalUUID`) ومفاتيح التكرار (`scopeIdempotencyKey`) و`storeSlug` إلزامياً بنطاق `tenantId` عند الاستيراد. | ✅ مُتحقَّق منه |
| **طبقة الخادم (HTTP API)** | `server/index.js:711-717` | فرض `auth.assertOwnerAccess(token)` وتمرير `session.tenantId` و`session.userId` الإلزاميين إلى `importFullBackup(...)` قبل الحفظ. | ✅ مُتحقَّق منه |
| **طبقة قاعدة البيانات (PostgreSQL RPC)** | `supabase/migrations/007_tenant_isolation_upsert_hardening.sql:14-26, 143-178, 229-397, 422-425` | 1. فهارس فريدة جزئية مقيدة بـ `project_id` على `idempotency_key`.<br>2. فحص استباقي عبر 15 جدولاً (`id = ANY(...) AND project_id <> p_project_id`) يرفع `TENANT_ISOLATION_VIOLATION`.<br>3. تقييد جميع أوامر `ON CONFLICT (id) DO UPDATE` الـ 14 بشرط `WHERE public.<table>.project_id = p_project_id`.<br>4. حصر التنفيذ على `service_role`. | ✅ مُتحقَّق ساكنًا وعقديًا / ⚠️ التنفيذ الحي على PostgreSQL غير مختبر بالبيئة |

---

## 2. نتائج الاختبارات الفعلية بعد الإصلاح

### أ) الاختبارات المنفذة والناجحة (`npm test`)
- **الأمر:** `npm test`
- **النتيجة الإجمالية:** **15 / 15 ناجح (0 فشل)** خلال `18775.65 ms`.
- **الاختبارات الخاصة بعزل المشاريع:**
  1. `tests/platform.test.js:335-413` (الاختبار `21. [STEP 03]`): أثبت إعادة اشتقاق جميع معرّفات الموردين والمخزون والمنتجات والطلبات والفواتير والدفعات والحركات ودفتر الأستاذ وسجل التدقيق بنطاق المشروع المستهدف، وتطابق المفاتيح الأجنبية داخلياً، وعزل `idempotencyKey` و`storeSlug`، حتى عند تزوير `tenantId` داخل النسخة.
  2. `tests/v5_security_and_hardening.test.js:617-706` (الاختبار `[STEP 05]`):
     - تصدير نسخة احتياطية كاملة للمشروع A عبر `GET /api/backup/export` واستيرادها في المشروع B عبر `POST /api/backup/import` (مع تزوير `tenantId` داخل الحمولة).
     - التحقق من حصول المشروع B على معرّف UUID جديد ومختلف (`prodsB.json.items[0].id !== prodAId`) وبقاء بيانات المشروع A دون أي تغيير.
     - التحقق من رفض استدعاء RPC `save_tenant_snapshot_atomic` عبر `service_role` عند تمرير معرّف كيان عائد للمشروع A نحو المشروع B (`HTTP 400` + `TENANT_ISOLATION_VIOLATION`) وبقاء صف المشروع A سليماً.

### ب) مراجعة الأداء (`speed-engineer` — Tier S)
- الفحص الاستباقي في `007:143-174` يعتمد على فهارس المفتاح الأساسي (`PK` على `id`) عبر `ANY(uuid[])` دون مسح كامل للجداول.
- استبدال القيود العالمية على `idempotency_key` بفهارس جزئية مركبة (`idx_inventory_movements_project_idempotency`, `idx_financial_ledger_project_idempotency`) يمنع التصادم بين المشاريع دون إضافة أعباء غير مبررة لحجم Tier S.

### ج) ما لم يُختبر في بيئة العزل والسبب
- **التنفيذ الحي لترحيل `007` على PostgreSQL/Supabase:** `NOT TESTED — REASON: أدوات psql/postgres غير مثبتة ولا يوجد اتصال إنترنت خارجي أو مشروع Supabase حيّ في بيئة العزل.`
- **اختبار المتصفح `tests/browser_e2e.py`:** `NOT TESTED — REASON: Chromium في بيئة العزل يحجب http://127.0.0.1 بسياسة تنظيمية.`

### للتحقق الحي عند النشر على مشروع Supabase تجريبي
1. تطبيق `supabase/migrations/007_tenant_isolation_upsert_hardening.sql` في Supabase SQL Editor.
2. تشغيل `npm run test:supabase-live` مع ضبط `RUN_LIVE_SUPABASE_TESTS=1` ومتغيرات `SUPABASE_URL` و`SUPABASE_ANON_KEY` و`SUPABASE_SERVICE_ROLE_KEY`.
