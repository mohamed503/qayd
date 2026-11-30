# ORDER-002 — دليل التنفيذ التفصيلي

> **تنبيه:** الأقسام (ب) و(ج) من T2 واختبارات B2–B9 وB11–B12 **ملغاة**. راجع "تعديل على ORDER-002" في `SUPERVISOR_ORDERS.md`.

الفرع نفسه `phase1-2-fixes`، وcommit لكل مهمة. المقتطفات **لم تُشغَّل**؛ إثباتها مسؤوليتك على PostgreSQL المؤقت. عند تعارضها مع المخطط الفعلي: التزم بالقصد واذكر الاختلاف.

## T0 — F16
1. `.gitattributes`:
```text
* text=auto eol=lf
*.png binary
*.jpg binary
*.jpeg binary
*.webp binary
*.ico binary
*.woff2 binary
*.pdf binary
*.zip binary
```
2. لا تشغّل `git add --renormalize`. أولاً: `git ls-files --eol | grep -v "i/lf"` واعرض الناتج. إن وُجد ملف نصي `i/crlf` فتوقف واسأل.
3. الإثبات: `git -c core.autocrlf=true worktree add <temp> HEAD` بعد commit، شغّل فيه `npm.cmd test` وقارن بصمات `frontend/index.html` و`011`، ثم `git worktree remove`. المتوقع: 0 fail وبصمتا `a1d766c7` و`4abbb8e6`.

## T1 — هيكل اختبارات 024 (قبل كتابة SQL)
- طوّر `run-migrations.mjs`: بعد الترحيلات يشغّل كل `tests/pg/behavior/*.sql` بالترتيب، كل ملف في قاعدة منفصلة تُنشأ بـ `CREATE DATABASE ... TEMPLATE` من قاعدة رُحّلت (القالب بلا اتصالات مفتوحة). يطبع `PASS/FAIL file`، وأي فشل ⇒ خروج 1.
- كل ملف يستخدم `DO $$ ... RAISE EXCEPTION 'ASSERT: ...' $$`. لمحاكاة الخادم: `SET ROLE service_role` مع `set_config('request.jwt.claims','{"role":"service_role"}',false)`.
- استبدل `known-defects.sql` باختبار F2 الإيجابي (B1): الإدخال ينجح، ومتغير لمنتج من مشروع آخر يُرفض بـ `CROSS_TENANT_VARIANT_PRODUCT_FORBIDDEN`.
- شغّلها قبل 024 وسجّل فشلها.

## T2 — `024_tenant_document_atomic_commit.sql`
غلّفها بـ `BEGIN; ... COMMIT;`.

**(أ) F2** — لا تقرأ عمود جدول آخر في نفس التعبير:
```sql
CREATE OR REPLACE FUNCTION public.guard_legacy_same_project_refs() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_TABLE_NAME = 'customers' THEN
    IF NEW.referred_by IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.customers c WHERE c.id = NEW.referred_by AND c.project_id = NEW.project_id) THEN
      RAISE EXCEPTION 'CROSS_TENANT_REFERRAL_FORBIDDEN';
    END IF;
  ELSIF TG_TABLE_NAME = 'product_variants' THEN
    IF NOT EXISTS (SELECT 1 FROM public.products p WHERE p.id = NEW.product_id AND p.project_id = NEW.project_id) THEN
      RAISE EXCEPTION 'CROSS_TENANT_VARIANT_PRODUCT_FORBIDDEN';
    END IF;
  END IF;
  RETURN NEW;
END $$;
```
وأعد `REVOKE ALL ... FROM PUBLIC, anon, authenticated, service_role` كما في 019.

**(ب) الجداول**
```sql
CREATE TABLE public.tenant_state_documents (
  project_id UUID PRIMARY KEY REFERENCES public.projects(id) ON DELETE CASCADE,
  state_version BIGINT NOT NULL CHECK (state_version > 0),
  document JSONB NOT NULL CHECK (jsonb_typeof(document) = 'object'),
  payload_hash TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE public.tenant_commit_log (
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  commit_id UUID NOT NULL,
  operation_id TEXT,
  expected_version BIGINT NOT NULL,
  new_version BIGINT NOT NULL,
  payload_hash TEXT NOT NULL,
  committed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (project_id, commit_id),
  UNIQUE (project_id, new_version)
);
CREATE UNIQUE INDEX uq_tenant_commit_operation ON public.tenant_commit_log(project_id, operation_id)
  WHERE operation_id IS NOT NULL;
```
`ENABLE ROW LEVEL SECURITY` للاثنين بلا سياسات. `REVOKE ALL` من `PUBLIC, anon, authenticated, service_role` ثم `GRANT SELECT` لـ `service_role`. **لا صف `pending`:** الفشل يتراجع كله، فالسجل لا يحوي إلا الملتزم.

**(ج) الدالة** `save_tenant_complete_atomic(p_project_id UUID, p_operation_id TEXT, p_commit_id UUID, p_expected_version BIGINT, p_payload_hash TEXT, p_document JSONB, p_snapshot JSONB, p_variants JSONB, p_settings JSONB, p_appointments JSONB, p_tickets JSONB) RETURNS JSONB`، وهي `SECURITY DEFINER SET search_path = public`. بهذا الترتيب:
1. `assert_service_role_caller('save_tenant_complete_atomic')`.
2. تحقق: المعرّفات و`p_expected_version` والبصمة (`~ '^[0-9a-f]{64}$'`) غير NULL، و`p_document->>'tenantId' = p_project_id::text`، وكل المصفوفات نوعها `array`. الخطأ `INVALID_COMMIT` بـ `ERRCODE='PT400'`.
3. `PERFORM pg_advisory_xact_lock(hashtextextended('tenant_commit:' || p_project_id::text, 0))`.
4. Replay: صف بنفس `operation_id` ⇒ بصمة مختلفة: `RAISE ... 'IDEMPOTENCY_PAYLOAD_MISMATCH' USING ERRCODE='PT409'`؛ متطابقة: أعد `{ok, replay:true, commit_id, new_version, current_version}` بلا كتابة.
5. `current := COALESCE((SELECT state_version ... FOR UPDATE), 0)`؛ إن اختلف عن `p_expected_version` ⇒ `CONCURRENCY_CONFLICT` بـ `PT409`. أول حفظ يمرر 0.
6. `save_tenant_snapshot_atomic` ثم `save_tenant_phase11_12_atomic`، وافحص `ok` لكل نتيجة وارمِ استثناءً إن لم تكن true.
7. **تسوية الحذف قبل** `save_tenant_variants_atomic` (وإلا تعارضت القيود الفريدة):
   - المعرّفات الباقية من `p_variants`؛ الفراغ `ARRAY[]::uuid[]` لا NULL.
   - متغير غائب **غير مُشار إليه** في `variant_stock_movements`, `warehouse_stock_balances`, `stock_transfer_items`, `inventory_audit_lines`, `order_items` ⇒ `DELETE`.
   - متغير غائب **مُشار إليه** ⇒ أرشفة: `is_active=false, sku='', barcode='', attributes_json = attributes_json || jsonb_build_object('_archived', id::text)`. (`variant_stock_movements` بـ CASCADE: الحذف يمحو التاريخ، وهذا ممنوع.) الأرشفة idempotent.
   - الخصائص الغائبة: `DELETE`. التصنيفات الغائبة: `DELETE` (المراجع `SET NULL`).
   - تحقق من القائمة باستعلام `pg_constraint` لكل ما يشير إلى `product_variants`، وأضف ما فات.
8. `save_tenant_variants_atomic`, `save_tenant_appointments_atomic`, `save_tenant_repairs_atomic`.
9. إسقاط الكميات: `UPDATE inventory_items SET qty` من `p_snapshot->'inventory'`، و`product_variants SET stock_qty` من `p_variants->'productVariants'` (الحقل `stock`). مقيّد بـ `project_id`. قيمة سالبة أو غير رقمية ⇒ ارفض `INVALID_STOCK_QTY` ولا تقصّها إلى صفر.
   لا تُنشئ حركات: الحركات داخل الوثيقة، وهذا الإسقاط آمن بفضل فحص الإصدار في الخطوة 5.
10. Upsert للوثيقة: `jsonb_set(p_document,'{stateVersion}',to_jsonb(current+1))`، ثم أدرج السجل.
11. أعد `{ok, replay:false, commit_id, new_version}`.

`REVOKE ALL ... FROM PUBLIC, anon, authenticated; GRANT EXECUTE ... TO service_role`.

**(د) F12 الصلاحيات** — انتبه: 020–023 تسحب كتابة `service_role` عمداً عن القيود والجرد. **ممنوع** `GRANT ALL ON ALL TABLES`.
- `GRANT USAGE ON SCHEMA public` و`GRANT SELECT ON ALL TABLES IN SCHEMA public TO service_role`.
- الكتابة: استخرج من `server/storage.js` و`src/core/supabase-auth.js` كل جدول يُكتب عبر REST مباشرة (لا عبر RPC)، وامنح له العملية المستخدمة فقط. اعرض الجدول/العملية/السطر في التقرير. إن كان الجدول من 020–023 فتوقف واسأل.
- لا تمنح `anon` ولا `authenticated` شيئاً جديداً.

## T3 — اختبارات السلوك (`tests/pg/behavior/`)
| # | الإثبات |
|---|---|
| B1 | F2 كما في T1 |
| B2 | صنف `qty:50` ومتغير `stock:7` ⇒ الجدولان والوثيقة 50 و7 |
| B3 | حفظ متغيرين ثم واحد ⇒ المحذوف بلا مراجع يختفي |
| B4 | المحذوف ذو حركة ⇒ مؤرشف والحركة باقية، وإنشاء متغير جديد بنفس `attributes` والـ SKU ينجح |
| B5 | كل المصفوفات فارغة بعد امتلائها ⇒ الجداول الموافقة فارغة |
| B6 | **الذرية:** تذكرة صيانة غير صالحة ⇒ فشل، ولا تغيّر في المشروع ولا المخزون ولا الوثيقة ولا السجل (قارن قبل/بعد) |
| B7 | `expected` قديم ⇒ SQLSTATE `PT409` ولا كتابة |
| B8 | Replay بنفس البصمة ⇒ نفس `new_version` وصف سجل واحد؛ بصمة مختلفة ⇒ `PT409` |
| B9 | الوثيقة تحفظ `chartOfAccounts, journalBatches, posShifts, warehouses, stockAuditSessions, accountingVouchers, lockDate` كما هي |
| B10 | `anon`/`authenticated`: مرفوض في الدالة والجدولين. `service_role`: كتابة مباشرة على الجدولين مرفوضة، وكتابته على `journal_batches` ما زالت مرفوضة |
| B11 | `tenantId` في الوثيقة لمشروع آخر ⇒ مرفوض، ومعرّف صنف يخص مشروعاً آخر ⇒ لا يتغير صف المشروع الآخر |
| B12 | **تزامن حقيقي** (في `run-migrations.mjs` بعمليتي `psql` غير متزامنتين `spawn`): حفظان بنفس `expected` ⇒ نجاح واحد و`PT409` واحد |

## T4 — F15 في `src/core/pos.js`
1. الاختبار أولاً في `tests/pos_shifts.test.js`: متغير `stock:7` بلا `qty` ⇒ بيع 2 عبر POS ⇒ `variant.stock===5`؛ ثم توريد 3 عبر دالة `inventory.js` ⇒ POS يرى 8؛ ثم إرجاع/استبدال POS لقطعة ⇒ `stock===9`. أظهر فشل التأكيد السلوكي.
2. الإصلاح: الحقل المعتمد `variant.stock`. في القراءة (`~687`) والخصم (`~702`) والإرجاع (`~779`) وكل موضع آخر لـ `variant.qty` في الملف.
3. بيانات قديمة فيها `qty` و`stock` مختلفان: **لا تخمّن أيهما الصحيح.** استخدم `stock` إن كان رقماً، و`qty` فقط إن غاب `stock`، واكتب إلى `stock` دائماً ولا تُنشئ `qty`. إن وُجد `qty` فحدّثه بنفس القيمة حتى لا يتباعدا. اذكر الخطر في التقرير.
4. لا تغيّر فرعي `invItem.qty` و`product.stock`.
5. اختبار قائم يؤكد `variant.qty`: لا تعدّله بصمت؛ اذكر كل سطر وسببه.

## التسليم
تقرير ≤ 80 سطراً، الفشل السلوكي قبل كل إصلاح، و`git diff --stat 50618f6`.
مراجعة ذاتية: ملفات ممنوعة؟ · تأكيد أُضعف؟ · هل B6 وB12 يعملان على PostgreSQL حقيقي؟ · بصمة الواجهة `a1d766c7`؟ · بصمات 001–023 لم تتغير؟ · اتصال بـ Supabase؟ · `npm.cmd test` و`test:pg` النهائيان. ثم `STOP`.
