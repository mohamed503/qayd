# تقرير الدفعة AI-2: تحضير المسودات فقط مع بطاقة معاينة وتأكيد بشري

- **الفرع**: `ai-2-drafts` (مشتق من `main` عند `6eb283d`)
- **الترحيل الجديد**: `database/v2/migrations/0118_ai_draft_proposals.sql` (السلسلة مستمرة `0001`–`0118` دون فجوات)
- **التبعيات الجديدة**: **صفر** (لا تعديل على `package.json`)

## 1. ما بُني في `AI-2`
- **قاعدة البيانات (`0118_ai_draft_proposals.sql`):**
  - جدول `app.ai_draft_proposals` بمفتاح `(company_id, id)` و`ENABLE` + `FORCE RLS` و`forbid_delete` وقيد `CHECK` مغلق على الأوامر السبعة فقط (`sales.save`, `purchases.save`, `po.save`, `journal.save_draft`, `finance.save_draft`, `parties.create`, `catalog.create_product`).
  - صلاحية `ai.draft` بنطاق `finest_scope = 'warehouse'` (تُمنح للمالك والأدوار التشغيلية ولا تغني أبداً عن الصلاحية الأصلية للأمر عند التأكيد).
  - دوال `SECURITY DEFINER` ممنوحة لـ `qayd_app`: `app.ai_create_draft_proposal` و`app.ai_claim_draft_proposal` (قفل `FOR UPDATE` ذري لمنع التنفيذ المزدوج وضمان ملكية الشركة والمستخدم والمهلة) و`app.ai_finish_draft_proposal` و`app.ai_cancel_draft_proposal` و`app.list_ai_draft_proposals`.
  - توسيع حالات `app.ai_audit_log` لتسجيل `draft_prepared` و`draft_confirmed` و`draft_cancelled`.
- **محرك المسودات والحارس (`server/v2/ai/`):**
  - `drafts.js`: تطبيع وتحقق صارم لحمولات المسودات السبع، بناء بطاقة معاينة عربية يومية بلا اختصارات تقنية خام ولا حساب ذهني، وتنفيذ التأكيد حصراً عبر `app.run_command` بمعرّف عملية `UUIDv7` وبجلسة المستخدم نفسه.
  - `guardrails.js` و`prompt.js` و`tools.js` و`runner.js`: إضافة 4 أدوات قراءة مرجعية (`get_branches`, `get_warehouses`, `get_parties`, `get_accounts`)، 7 أدوات تحضير مسودات (`prepare_*_draft`)، دعم جولتين في المنسّق (قراءة مرجعية ثم تحضير مسودة)، وحظر قاطع لأي أمر ترحيل أو حذف أو عكس أو دفع مباشر أو تجاوز معاينة.
  - مسارات الخادم (`server/v2/http/router.js` و`server/v2/authz/registry.js`):
    - `POST /api/v2/companies/{id}/ai/drafts/{proposal}/confirm`
    - `POST /api/v2/companies/{id}/ai/drafts/{proposal}/cancel`
    - `GET /api/v2/companies/{id}/ai-drafts`
- **الواجهة (`frontend/app/js/pages/ai-assistant.js`):**
  - بطاقة معاينة مسودة داخل المحادثة (`h()` + `on: { click }`، دون `innerHTML` أو `https://` أو اختصارات خام) تعرض الحقول والسطور وملاحظة عدم الترحيل التلقائي وزرّي **«تأكيد وحفظ كمسودة»** (يولّد `UUIDv7` عبر `newOperationId()`) و**«إلغاء»** ورابط مباشر لشاشة المستند بعد الحفظ.

## 2. نتائج الفحوصات المنفّذة
| الفحص | النتيجة |
| --- | --- |
| `node scripts/check-ui-safety.mjs` | **0 مخالفات** |
| `node tests/ai/evals-ai1.mjs` | **25/25 ناجح** |
| `node tests/ai/evals-ai2.mjs` | **32/32 ناجح** (القائمة البيضاء السبع، المعاينة، التحقق، حظر الترحيل، UUIDv7، اللهجة الليبية) |
| `python3 scripts/mutations/ai2.py` | **4/4 طفرات أمنية مقتولة** |
| `node --check` لجميع الملفات المعدّلة والجديدة | **ناجح 100%** |

> **فحوصات بيئة PostgreSQL 16 + Playwright (تُشغَّل على جهازك بعد تطبيق الـ patch):**
> - `npm run test:pg2 -- ai-drafts`
> - `npm run test:pg2 -- ai-read`
> - `npx playwright test -c playwright.v2.config.mjs tests/e2e-v2/ai-drafts.spec.mjs`
