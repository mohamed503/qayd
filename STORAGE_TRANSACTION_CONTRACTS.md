# STORAGE_TRANSACTION_CONTRACTS.md — عقود المعاملات وبروتوكول الحفظ الذري (المرحلة 1 — الخطوة 1.2)

**تاريخ الإنشاء:** 2026-11-30  
**المرجع:** المرحلة 1 من الخطة الهندسية الشاملة + [DATA_OWNERSHIP_MATRIX.md](file:///d:/مشاريع/qayd0.0.0.1/qayd0.0.0.1/DATA_OWNERSHIP_MATRIX.md)  
**قيد التنفيذ المُلزم:** لا تُنشأ أي SQL Migration قبل فحص قاعدة البيانات الحية وStaging في المرحلة 2؛ لذلك يفصل هذا العقد بوضوح بين:
- **المثبت في الكود الحالي (`Verified in code`)**
- **بروتوكول التطبيق والمحولات المنفّذ في المرحلة 1 (`Designed for Phase 1 JS/Adapter`)**
- **المعاملة الموحدة داخل PostgreSQL المؤجلة لما بعد فحص Staging في المرحلة 2 (`Designed for Phase 2 SQL Migration`)**

---

## 1. تتبّع مسار القراءة والحفظ والإصدار الحالي (`Verified in code`)

### 1.1 مسار الطلبية والحفظ في الخادم ([server/index.js](file:///d:/مشاريع/qayd0.0.0.1/qayd0.0.0.1/server/index.js))
1. يتحقق الخادم من `idempotencyCache` في الذاكرة فقط (`MAX_IDEMPOTENCY_ENTRIES = 1000`, `TTL = 10m`, `server/index.js:132-133, 434-460, 1375-1380`).
2. يكتسب قفلاً تسلسلياً داخل ذاكرة العملية عبر `withTenantLock(tenantId, ...)` (`server/index.js:315-328`).
3. يقرأ الحالة من `tenantStates` Cache أو يستدعي `storage.loadTenantState(tenantId)` (`server/index.js:303-313`).
4. ينفّذ `mutateFn(state)` داخل الذاكرة ثم يستدعي `storage.saveTenantState(tenantId, state)` (`server/index.js:350-355`).
5. عند فشل `saveTenantState`، يحذف `tenantStates.delete(tenantId)` (`server/index.js:340, 358`).

### 1.2 الفجوات المثبتة في مسار الحفظ ([server/storage.js](file:///d:/مشاريع/qayd0.0.0.1/qayd0.0.0.1/server/storage.js))
| الفجوة | الدليل في الكود | الأثر |
|---|---|---|
| **تعدد RPCs غير الذري** | `server/storage.js:1149-1206` | `save_tenant_snapshot_atomic` تُنفّذ `COMMIT`، وإذا فشلت `save_tenant_phase11_12_atomic` أو RPC لاحقة تبقى قاعدة البيانات بحالة جزئية. |
| **تأخر فحص `phaseRes.ok`** | `server/storage.js:1156-1205` | فحص `!phaseRes || phaseRes.ok !== true` يقع *بعد* استدعاء RPCs المتغيرات والمواعيد والصيانة. |
| **تخطي حذف آخر عنصر (Empty-Array Skip)** | `server/storage.js:1160-1199` | عند حذف آخر موعد (`appointments=[]` بلا `blockedDates`) أو آخر تذكرة صيانة (`repairTickets=[]`) أو آخر متغير/تصنيف، لا تُستدعى RPC الخاصة بها أصلاً. |
| **غياب `DELETE` في `save_tenant_variants_atomic`** | `supabase/migrations/019_granular_rbac_permissions.sql:585-689` | الدالة تنفذ `INSERT ... ON CONFLICT DO UPDATE` فقط دون `DELETE ... NOT (id = ANY(...))`، فلا يُحذف التصنيف/الخاصية/المتغير المزال في PostgreSQL حتى لو استُدعيت الدالة. |
| **عدم تكافؤ `stateVersion` و`operation_id`** | `server/storage.js:264-275` vs `1127-1207` | `DiskPersistenceAdapter` فقط يفحص `stateVersion`؛ `SupabasePersistenceAdapter` لا يملك `expected_version` ولا `operation_id` ولا `commit_id` ولا سجل `idempotency` لحفظ اللقطة. |
| **عدم تكافؤ قراءة `016`–`023`** | `server/storage.js:772-1029` | `SupabasePersistenceAdapter.loadTenantState()` لا يقرأ جداول `016`–`018` ولا `020`–`023`، بينما `DiskPersistenceAdapter` يحفظها ويقرؤها. |

---

## 2. مواصفة بروتوكول الحفظ الذري (`Commit Protocol Specification` — `Designed only`)

### 2.1 حقول العقد الإلزامية (`CommitEnvelope`)
كل عملية حفظ للحالة الكاملة أو تعديل مجال تمر عبر عقد موحد بالخصائص التالية:

| الحقل | النوع | الوصف |
|---|---|---|
| `operation_id` | `UUID` | معرّف العملية المنطقية (مشتق من `Idempotency-Key` أو مُمرر من الخادم/العميل). تكراره لا يعيد تنفيذ الأثر ولا يضاعف `new_version`. |
| `commit_id` | `UUID` | معرّف محاولة الحفظ الفعلية (فريد لكل تنفيذ جديد للعملية). |
| `tenant_id` | `UUID` | معرّف المستأجر المالك (إلزامي، ولا يقبل تجاوزه من الحمولة). |
| `expected_version` | `integer \| null` | رقم الإصدار المتوقع قبل الحفظ (`stateVersion`). إذا اختلف عن آخر نسخة `committed` يُرفض الطلب بـ `409 CONCURRENCY_CONFLICT`. |
| `new_version` | `integer` | `expected_version + 1` (أو `1` عند الإنشاء الأول). لا يُكشف للقارئ إلا عند انتقال الحالة إلى `committed`. |
| `status` | `'pending' \| 'committed' \| 'failed'` | دورة حياة المعاملة: تبدأ `pending` وتنتهي `committed` فقط بعد نجاح كل الأجزاء، أو `failed` مع استعادة/عزل كامل. |
| `idempotency_key` | `string \| null` | مفتاح منع التكرار المعزول بنطاق `(tenant_id, scope, key)`؛ إعادة المحاولة بعد `timeout after commit` تعيد نفس إيصال `committed` المخزن. |

### 2.2 آلة حالات الالتزام (`Commit State Machine`)
```text
[NONE] --(beginCommit: expected_version match)--> [PENDING (commit_id, new_version)]
  |--(all parts succeed & staged promoted)-------> [COMMITTED (visible to readers, version = new_version)]
  |--(any RPC/IO failure or version mismatch)----> [FAILED (reader still sees prior committed version)]
```

**الضمان الصارم للقراءة (`Read Committed Isolation`):**
- القارئ (`loadTenantState`) يرى **آخر نسخة `committed` فقط**.
- أثناء وجود عملية في حالة `pending` (أو إذا انتهت `failed`)، لا يرى أي قارئ متزامن البيانات غير المكتملة ولا `new_version` غير المثبت.

### 2.3 التنفيذ المرحلي المتوافق مع قاعدة عدم تعديل DB قبل Staging
1. **المرحلة 1 (طبقة المحولات `server/storage.js` + `server/index.js` — قبل المرحلة 2):**
   - **في `DiskPersistenceAdapter`:**
     - إضافة سجل التزام متين لكل مستأجر (`<tid>.commits.json` / staged promotion): يكتب الحمولة المرحلية أولاً بحالة `pending`، ويتحقق من `expected_version` و`operation_id`، ولا يبدّل الملف الرئيسي `<tid>.json` إلا ذرياً عند `committed`، ويسجل `operation_id` لمنع التكرار عند إعادة المحاولة (`timeout after commit`).
   - **في `SupabasePersistenceAdapter`:**
     - فرض تمرير `operation_id`, `commit_id`, `expected_version`, `new_version` مع فحص `expected_version` وتكرار `operation_id` (Idempotency Ledger).
     - تصحيح ترتيب الفحص (`phaseRes.ok` فوراً بعد RPC الثانية).
     - **إلغاء تخطي المصفوفات الفارغة (`Empty-Array Reconciliation`):** استدعاء RPCs المواعيد والصيانة والمتغيرات حتى عند فراغ مصفوفاتها (مع تمرير إشارة الحذف الصريح `p_reconcile_empty = true` / أو مسار الحذف عند الدعم)، وعدم إخفاء حذف آخر عنصر.
     - **حماية القارئ والرجوع التعويضي عند فشل RPC لاحقة:** في وضع تعدد RPCs الحالي (قبل توحيدها بـ PostgreSQL Transaction في المرحلة 2)، يُحتفظ بلقطة `lastCommittedSnapshot` أو يتم تعويض الاستعادة ذرياً عند فشل RPC 2/3/4/5 ويُمنع القارئ من رؤية حالة `pending`/`failed`، مع حقن أعطال حتمي (`Fault Injection`) يثبت السلوك في الاختبارات.
2. **المرحلة 2 (بعد فحص قاعدة البيانات الحية وStaging):**
   - إنشاء Forward Migration تضيف:
     - `projects.state_version BIGINT NOT NULL DEFAULT 0`
     - جدول `public.tenant_commit_log (commit_id, tenant_id, operation_id, expected_version, new_version, status, error_code, receipt_json, created_at, committed_at)`
     - دالة PostgreSQL واحدة `save_tenant_complete_atomic(p_project_id, p_operation_id, p_commit_id, p_expected_version, p_snapshot)` تجمع `019 + 011 + 016 + 017 + 018` (+ جداول `020`–`023`) في معاملة PostgreSQL واحدة وتضيف `DELETE ... NOT (id = ANY(...))` لـ `product_categories`, `product_attributes`, `product_variants`.

---

## 3. مصفوفة عقود العمليات (`Transaction Contracts`)

| العملية | التحقق المسبق (`Preconditions`) | الآثار (`Side Effects`) | الإصدار والتدقيق | سلوك Retry / Timeout |
|---|---|---|---|---|
| `saveTenantState` | `tenantId` UUID صالح + `expected_version` يطابق آخر `committed` | حفظ جميع كيانات المستأجر + ترحيل الحذف للمصفوفات الفارغة | `new_version = expected_version + 1` | نفس `operation_id` يعيد إيصال `committed` المحفوظ دون تكرار الحفظ |
| `applyInventoryMovement` / `applyVariantMovement` | `qtyDelta != 0`، عدم وجود تجميد جرد نشط، تحقق الرصيد الكافي | إدراج حركة + تحديث رصيد الصنف/المتغير ذرياً | `idempotency_key` في جدول الحركة + `auditLog` | إعادة المحاولة بنفس `idempotency_key` تُرفض كـ duplicate أو تعيد النتيجة المخزنة دون خصم مزدوج |
| `createOrder` / `deliverOrder` / `returnOrder` | قفل الطلب `withOrderLock` + قفل المستأجر + تحقق الحالة والكميات | تحديث الطلب + خصم/استعادة المخزون + فاتورة/قيد | `stateVersion + 1` + `auditLog` | محمي بـ `Idempotency-Key` + `operation_id` |
| `posCheckout` / `posReturn` | وردية مفتوحة + رصيد مخزني كافٍ + صلاحية RBAC | فاتورة POS + دفعة + حركة مخزون + قيد محاسبي | `stateVersion + 1` + `auditLog` | `Idempotency-Key` يمنع تكرار الفاتورة والخصم |
| `postJournalBatch` / `reverseJournalBatch` | قيد متوازن + فترة غير مغلقة (`lockDate`) + عدم الترحيل المسبق | تثبيت القيد أو إنشاء قيد عكسي مع سلسلة `SHA-256` | `stateVersion + 1` + `auditLog` | منع الترحيل المزدوج (`POSTED_IMMUTABLE`) |
| `deleteLastEntity` (موعد / تذكرة صيانة / متغير / تصنيف) | فحص عدم وجود حجوزات/ارتباطات تمنع الحذف (مثل متغير برصيد/حجز = `409`) | إزالة من المصفوفة + إرسال المصفوفة الفارغة `[]` لطبقة التخزين لتنفيذ `DELETE` | `stateVersion + 1` + `auditLog` | بعد إعادة التحميل (`reload`) تبقى المصفوفة فارغة `[]` |
| `importFullBackup` | `migrateAndValidateState` + حصر UUIDs بنطاق `tenantId` | استبدال كامل لقطة المستأجر ضمن معاملة واحدة | `stateVersion + 1` + `auditLog` | `operation_id` يمنع تكرار الاستيراد |

---

## 4. مصفوفة سيناريوهات حقن الأعطال الإلزامية (`Fault Injection Matrix` — للتنفيذ في الخطوات 1.3–1.4)

| # | السيناريو | نقطة الحقن | السلوك المطلوب إثباته |
|---|---|---|---|
| **FI-01** | فشل RPC ثانية (`save_tenant_phase11_12_atomic`) بعد نجاح الأولى (`save_tenant_snapshot_atomic`) | بعد التزام RPC-1 وقبل إكمال RPC-2 | لا يبقى أثر جزئي مرئياً للقارئ؛ يعود القارئ لآخر نسخة `committed` ويظل `stateVersion` دون زيادة، ويعود خطأ واضح للمستدعي. |
| **FI-02** | فشل RPC متأخرة (`appointments` / `repairs` / `variants`) | بعد نجاح RPC-1 وRPC-2 | لا ينكشف الإصدار الجديد، ولا تُحدث `stateVersion`، ويُعوض/يُعزل الأثر غير المكتمل. |
| **FI-03** | `timeout` بعد نجاح الالتزام ثم `retry` بنفس `operation_id` | بعد إتمام الحفظ وقبل وصول الاستجابة | إعادة المحاولة بنفس `operation_id` تعيد النتيجة المؤكدة (`idempotent replay`) دون زيادة `stateVersion` مرتين أو تكرار الصفوف. |
| **FI-04** | قراءة متزامنة (`loadTenantState`) أثناء تنفيذ `saveTenantState` (`in-flight`) | منتصف نافذة الحفظ (`pending`) | القارئ يرى آخر نسخة `committed` السابقة فقط، ولا يرى حالة `pending` أو بيانات نصف محفوظة. |
| **FI-05** | حذف آخر عنصر (`appointments=[]`, `repairTickets=[]`, `variants=[]`, `categories=[]`) + حذف عنصر من مجموعة | إزالة العناصر وحفظ ثم `reload` | تصل المصفوفة الفارغة إلى طبقة التخزين وتُحذف فعلياً وتبقى محذوفة بعد إعادة التحميل في كلٍ من `DiskPersistenceAdapter` و`SupabasePersistenceAdapter`. |
