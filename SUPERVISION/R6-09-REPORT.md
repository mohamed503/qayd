# تقرير تنفيذ الدفعة `R6-9`: التوريد والتسوية وكشف حساب المندوب والاستثناءات

- **الفرع:** `r6-9-remittance` (متفرّع من `main` عند `754ee39` — غير مدموج في `main`)
- **الترحيلات المضافة:** `0113` – `0116` (التسلسل الكامل `0001` – `0116` بلا فجوات)
- **تاريخ الإنجاز:** 2026-12-22

---

## 1. ملخص ما تم بناؤه

### قاعدة البيانات والترحيلات (`database/v2/migrations/`)
1. **`0113_remittance_core.sql`**
   - 4 جداول جديدة مع `company_id` أول المفتاح الأساسي ومفاتيح أجنبية مركّبة `ON DELETE RESTRICT` و`ENABLE/FORCE RLS`:
     - `app.courier_events`: سجل أحداث التوصيل مع منع التكرار بـ `event_id` وتعليق الحدث خارج الترتيب (`held`) وتحريره تلقائياً عند وصول سابقه.
     - `app.courier_remittances`: كشوف التوريد (`draft` / `settled` / `cancelled`) مع ترقيم تسلسلي مستقل بنوع مستند `RM` وقفل التعديل بعد الترحيل (`t30_sealed`).
     - `app.remittance_lines`: سطور مطابقة البوليصات (`matched` / `short` / `over` / `unknown_waybill` / `duplicate_in_file` / `already_settled`) وفهرس تفرد جزئي يمنع تسوية نفس الشحنة مرتين.
     - `app.remittance_exceptions`: استثناءات التوريد المفتوحة والمغلقة (`short` / `over` / `unknown_waybill` / `duplicate`).
   - إضافة 6 صلاحيات (`courier.events.record`، `courier.remittance.record`، `courier.remittance.settle`، `courier.remittance.resolve`، `courier.short.writeoff`، `courier.over.income`) وزوجي فصل المهام (`courier.remittance.record × courier.short.writeoff` و`courier.over.income × courier.remittance.record`).
2. **`0114_remittance_posting.sql`**
   - دوال الترحيل المحاسبي عبر `app_private.ledger_post` وبلا أرقام حسابات ثابتة (`resolve_account`):
     - تسوية التوريد: فصل العمولة والرسوم في مصروف التوصيل، إيداع الصافي في الخزينة، تصفير عهدة المندوب، ومقاصة مطالبات الفقد إن وُجدت.
     - شطب العجز: ترحيل خسائر المندوبين (`courier_short_writeoff`).
     - رد الزيادة أو إثباتها كإيراد آخر (`other_income`)، وتحصيل تعويض الفقد المباشر.
   - توسيع قائمة الإقفال `app_private.close_checklist` من 14 إلى **16 بنداً** بإضافة `remittance_drafts` و`remittance_exceptions_open`.
3. **`0115_remittance_commands.sql`**
   - 7 أوامر مسجّلة عبر `app.run_command` بعقد إعادة متماثل (`app_private.res`):
     `courier.record_event`، `courier.record_remittance`، `courier.settle_remittance`، `courier.cancel_remittance`، `courier.resolve_exception`، `courier.write_off_short`، `courier.collect_claim`.
4. **`0116_remittance_reads.sql`**
   - 6 دوال قراءة محمية بتفويض القراءة (`list_courier_remittances`، `read_courier_remittance`، `list_remittance_exceptions`، `list_courier_events`، `courier_statement`، `list_open_courier_claims`)، مع تحقق مطابقة `Σ أرصدة المناديب = حساب العهدة`.

### الخادم (`server/v2/`)
- تسجيل الأوامر السبعة في `server/v2/commands/registry.js`.
- تسجيل مسارات القراءة الستة في `server/v2/authz/registry.js`.
- تسجيل رموز أخطاء `R6-9` في `server/v2/errors.js`.

### الواجهة العربية البسيطة (`frontend/app/`)
- شاشة جديدة `frontend/app/js/pages/remittances.js` («التوريد والتسوية») بـ 4 تبويبات: **كشوف التوريد**، **الاستثناءات**، **كشف الحساب الكامل**، و**سجل أحداث التوصيل**.
- ربط الشاشة في `frontend/app/js/pages/index.js`، و`frontend/app/js/nav.js`، وزر «كشف الحساب» في `frontend/app/js/pages/couriers.js`.
- إزالة الاختصار التقني `(GRNI)` من `frontend/app/js/pages/purchases-b.js` التزاماً بقاعدة العربية البسيطة.

---

## 2. نتائج الاختبارات والطفرات (أرقام فعلية مُقاسة)

| الفحص / المجموعة | النتيجة | التفاصيل |
|---|---|---|
| `tests/pg-v2/remittance.test.mjs` | **16 / 16 PASS** | تغطية كاملة (`REM1`–`REM16`): التوريد، العمولة، منع الازدواج، الاستثناءات، شطب العجز وSoD، رد/إيراد الزيادة، ربط المجهول، مقاصة وتحصيل التعويض، الختم، سجل الأحداث، كشف الحساب ومطابقة العهدة، RLS، وبندا الإقفال |
| `scripts/mutations/remittance.py` | **14 / 14 KILLED (100%)** | قتل جميع الطفرات الـ 14 (`M1`–`M14`) على الترحيل، العزل، فصل المهام، الختم، ومنع الازدواج |
| `tests/e2e-v2/remittance.spec.mjs` | **8 / 8 PASS** | 4 حالات × (`desktop` + `mobile`) مع تحقق `scrollWidth - clientWidth <= 1` وخلو الواجهة من الاختصارات التقنية |
| `node scripts/check-ui-safety.mjs` | **0 مخالفات** | فحص كامل مجلد `frontend/app/` |
| `tests/pg-v2/commands.test.mjs` | **6 / 6 PASS** | `C1`–`C6` شاملة أوامر `R6-9` السبعة |
| `tests/pg-v2/structure.test.mjs` | **4 / 4 PASS** | `T7` (701 FK منها 407 مركّب)، `T21`، `T22`، `T23` |
| `tests/pg-v2/closing.test.mjs` | **9 / 9 PASS** | شاملة `K3` و`K1` (10,000 عملية متزامنة) و`G11` |
| `tests/pg-v2/opening-migration.test.mjs` | **7 / 7 PASS** | `O1`–`O7` مع قائمة الإقفال 16 بنداً |
| `tests/pg-v2/reads.test.mjs` | **10 / 10 PASS** | `P26`–`P36` شاملة 176 دالة قراءة محمية ومسار `{remittance}` |
| `tests/pg-v2/rls.test.mjs` | **4 / 4 PASS** | `T4`–`T6`, `T8` شاملة الجداول الأربعة الجديدة |
| `tests/pg-v2/docnumber.test.mjs` | **4 / 4 PASS** | `DN1`–`DN4` شاملة 26 نوع مستند (`RM`) |
| `tests/pg-v2/sod.test.mjs` | **3 / 3 PASS** | `P16`, `P18`, `P19` شاملة زوجي `R6-9` |
| `tests/pg-v2/grants.test.mjs` | **4 / 4 PASS** | `P7`, `P10`, `P14`, `P15` (بلا تعديل في الاختبار) |
| مجموعات القاعدة المجاورة | **100% PASS** | `3pl` (12/12)، `orders` (14/14)، `shipments` (20/20)، `authorize` (10/10)، `audit` (7/7)، `finreports` (7/7) |

---

## 3. توثيق التعديلات على الاختبارات القائمة (سطراً بسطر)

لم يُحذف أو يُضعَّف أي اختبار قديم. كل تعديل أدناه هو تحديث عدّاد أو فهرس كتالوجي لاستيعاب كائنات `R6-9` الجديدة:

1. **`tests/pg-v2/closing.test.mjs`**
   - السطر `79` (في `K3`): تحديث عدد بنود قائمة الإقفال من `14` إلى `16` (+ `remittance_drafts` و`remittance_exceptions_open`).
   - السطر `370` (في `K1`): تحديث عدد بنود قائمة الإقفال من `14` إلى `16`.
2. **`tests/pg-v2/opening-migration.test.mjs`**
   - السطر `157` (في `O3+O4+O6`): تحديث `r.checklist.length` من `14` إلى `16`.
3. **`tests/pg-v2/docnumber.test.mjs`**
   - السطر `21` (في `DN1`): تحديث عدد أنواع المستندات من `25` إلى `26` (+ `courier_remittance` باختصار `RM`).
4. **`tests/pg-v2/sod.test.mjs`**
   - السطر `78` (في `P16`): إضافة `'courier.remittance.record'` إلى مصفوفة دور الاختبار في شركة 2 لتغطية زوجي فصل المهام الجديدين (`courier.short.writeoff` و`courier.over.income`).
5. **`tests/pg-v2/rls.test.mjs`**
   - الأسطر `100`–`102`: تسجيل سياسات الجداول الأربعة الجديدة (`courier_events` و`remittance_lines` بسياسة `['tenant']`، و`courier_remittances` و`remittance_exceptions` بسياسة `['ops_read', 'tenant']` لدعم فحص الإقفال).
6. **`tests/pg-v2/reads.test.mjs`**
   - السطر `18`: إضافة `.replace('{remittance}', o.remittance ?? uid(1))` إلى دالة `fill()` لتغطية مسار `/courier-remittances/{remittance}`.
   - السطر `93` (في `P27`): تحديث عدد دوال القراءة المحمية لـ `qayd_app` من `170` إلى `176` (+ 6 دوال قراءة في `0116`).
7. **`tests/pg-v2/commands.test.mjs`**
   - الأسطر `527`–`542` (في `C1`): إضافة تشغيل وفحص إعادة الأوامر السبعة الجديدة في `R6-9` وتطابق كيانات التدقيق الخاصة بها.
8. **`tests/pg-v2/structure.test.mjs`**
   - الأسطر `445`–`452` (في `T7`): إضافة صفوف عينة للجداول الأربعة الجديدة (`courier_events`، `courier_remittances`، `remittance_lines`، `remittance_exceptions`).
   - السطر `455`: تحديث إجمالي المفاتيح الأجنبية من `679` إلى `701` (+22).
   - السطر `461`: إضافة `remittance_exceptions_company_id_remittance_id_line_no` إلى `SHADOWED`.
   - الأسطر `598`–`602`: توليد قيم فريدة غير متصادمة عند اختبار اختراق المفاتيح الأجنبية عبر الشركات على الجداول الأربعة.
   - السطر `632`: تحديث عدد المفاتيح الأجنبية المركّبة من `394` إلى `407` (+13).
