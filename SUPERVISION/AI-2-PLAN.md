# خطة الدفعة AI-2: تحضير المسودات فقط مع بطاقة معاينة وتأكيد بشري

- **الفرع**: `ai-2-drafts` (مشتق من `main` عند `6eb283d` بعد دمج `PR #7 / AI-1`)
- **الترحيل المخطّط**: `0118_ai_draft_proposals.sql` (أول ترحيل بعد `0117`)
- **التبعيات الجديدة**: **صفر** — اعتماد كامل على محوّل `fetch` القائم و`server/v2/commands/registry.js` و`app.run_command`
- **الواجهة**: داخل `frontend/app/` فقط (عربية يومية بسيطة، صفر اختصارات تقنية خام أو رموز دفعات)

---

## 1. القاعدة الذهبية ومبدأ المرحلتين
> **المساعد يقرأ ويشرح ويحضّر مقترح مسودة فقط — لا يحسب في رأسه ولا يرحّل ولا يحرّك مالاً أو مخزوناً؛ الإنسان يراجع بطاقة المعاينة ويؤكد، ومحرك قاعدة البيانات (`app.run_command`) هو من يحسب ويحفظ.**

1. **المرحلة الأولى (التحضير — `POST /api/v2/companies/{id}/ai/ask`):**
   - يقرأ المساعد السجلات المرجعية الحقيقية أولاً (الفروع، المخازن، الأصناف، الجهات، الحسابات، الخزائن) ضمن جلسة وصلاحيات السائل نفسه.
   - يتحقق الخادم من صحة الحقول عبر مخطط `COMMANDS` قبل حفظ **مقترح مسودة** في `app.ai_draft_proposals` بحالة `pending` (مهلة 30 دقيقة).
   - **لا تُكتب أي بيانات في الجداول المحاسبية أو التشغيلية في هذه المرحلة.**
2. **المرحلة الثانية (المعاينة والتأكيد — `POST /api/v2/companies/{id}/ai/drafts/{proposal}/confirm` و`.../cancel`):**
   - تظهر في واجهة المساعد **بطاقة معاينة** مقروءة بالعربية مع زرّي **«تأكيد وحفظ»** و**«إلغاء»**.
   - عند التأكيد، يقفل الخادم المقترح ذرياً، يتحقق من ملكية الشركة والمستخدم وصلاحية المهلة، ثم يستدعي الأمر المسموح حصراً عبر `app.run_command` بمعرّف عملية `UUIDv7` وبجلسة المستخدم نفسه.

---

## 2. القائمة البيضاء المغلقة للمسودات المسموحة (7 أوامر فقط)
| الأداة التحضيرية | الأمر المنفَّذ بعد التأكيد | الوصف |
| --- | --- | --- |
| `prepare_sales_draft` | `sales.save` | مسودة فاتورة مبيعات (تبقى غير مرحَّلة) |
| `prepare_purchase_draft` | `purchases.save` | مسودة فاتورة شراء (تبقى غير مرحَّلة) |
| `prepare_po_draft` | `po.save` | مسودة أمر شراء (تبقى غير معتمدة) |
| `prepare_journal_draft` | `journal.save_draft` | مسودة قيد يومية (تبقى غير مرحَّلة) |
| `prepare_finance_draft` | `finance.save_draft` | مسودة سند قبض / صرف / مصروف (تبقى غير مرحَّلة) |
| `prepare_party_draft` | `parties.create` | مسودة إضافة جهة (مورد / زبون / موظف / مندوب توصيل) |
| `prepare_product_draft` | `catalog.create_product` | مسودة إضافة صنف جديد (دون حركة مخزون) |

**المحظور قطعاً (على مستوى البرومبت والحارس والخادم وقيود SQL):**
- أي أمر ترحيل (`*.post`, `*.post_draft`, `po.approve`), حذف (`*.delete*`), عكس (`*.reverse`), دفع مباشر (`payments.receive/disburse`), نقطة بيع (`pos.checkout`), أو تعديل إعدادات وصلاحيات.

---

## 3. أدوات القراءة المرجعية الإضافية
تُضاف 4 أدوات قراءة فقط من `COMPANY_READS` القائمة لمطابقة الأسماء مع المعرّفات الحقيقية دون تخمين:
- `get_branches` (`/api/v2/companies/{id}/branches`)
- `get_warehouses` (`/api/v2/companies/{id}/warehouses`)
- `get_parties` (`/api/v2/companies/{id}/parties`)
- `get_accounts` (`/api/v2/companies/{id}/accounts`)

---

## 4. قاعدة البيانات — الترحيل `0118_ai_draft_proposals.sql`
1. جدول **`app.ai_draft_proposals`** (`PRIMARY KEY (company_id, id)` + `ENABLE` و`FORCE RLS` + `forbid_delete` + قيد `CHECK` على الأوامر السبعة فقط).
2. صلاحية **`ai.draft`** بـ `finest_scope = 'warehouse'` (ممنوحة للمالك والأدوار التشغيلية، ولا تغني أبداً عن الصلاحية الأصلية للأمر عند التأكيد).
3. دوال `SECURITY DEFINER` ممنوحة لـ `qayd_app`:
   - `app.ai_create_draft_proposal`
   - `app.ai_claim_draft_proposal` (قفل `FOR UPDATE` ذري لمنع التنفيذ المزدوج وضمان ملكية المستخدم)
   - `app.ai_finish_draft_proposal`
   - `app.ai_cancel_draft_proposal`
   - `app.list_ai_draft_proposals`
4. توسيع قيد `status` في `app.ai_audit_log` ليشمل `draft_prepared` و`draft_confirmed` و`draft_cancelled`.

---

## 5. بوابة القبول
1. `node scripts/check-ui-safety.mjs`: **0 مخالفات**.
2. `node tests/ai/evals-ai1.mjs` و`node tests/ai/evals-ai2.mjs`: **100% نجاح**.
3. `python3 scripts/mutations/ai2.py`: **قتل جميع الطفرات الأمنية**.
4. `npm run test:pg2 -- ai-drafts` و`npm run test:pg2 -- ai-read`: **100% نجاح** على PostgreSQL 16.
5. `playwright test -c playwright.v2.config.mjs tests/e2e-v2/ai-drafts.spec.mjs`: **نجاح على الحاسوب والجوال بصفر تجاوز أفقي وصفر اختصارات خام**.
