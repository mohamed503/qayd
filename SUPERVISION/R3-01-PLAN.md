# R3-01 — خطة الدفعة R3-1: أدوار القاعدة، الهيكل، السياق الموقّع، RLS

**الحالة:** **قبلها المالك مع G1–G14 في 2026-12-01** · نُفذت، والنتائج في §14، بانتظار قبول التنفيذ.
**الأساس:** `R2-01 §3–6, §9, §12` · `R2-06 §6, §12` · `R2-05 §1, §3` (كلها معتمدة ولا يُعاد فتحها).

## 1. ماذا تعطي هذه الدفعة بكلام بسيط
تخيّل عمارة فيها محلات كثيرة:
- **الهيكل:** نبني الغرف نفسها (مجموعة، شركة، نشاط، فرع، مخزن، نقطة بيع).
- **RLS:** كل محل له باب؛ من في محل أ لا يرى محل ب، حتى لو نسي المبرمج شرطاً في استعلام.
- **السياق الموقّع:** بطاقة دخول مختومة تصلح لزيارة واحدة. من يكتب بطاقة بيده أو ينسخ بطاقة زيارة سابقة لا يفتح له الباب.
- **الأدوار:** حساب البرنامج يقرأ فقط، ولا يملك الأبواب ولا الختم.

**لا يتغير شيء اليوم:** لا شاشة ولا مسار ولا بيانات حالية. كل هذا في قاعدة جديدة فارغة بجانب النظام.

## 2. الحدود
| داخل | خارج (ومكانه) |
|---|---|
| 6 أدوار R2-06 §6 + دور سابع داخلي (G1) | الجلسات، المستخدمون، العضويات (R3-2) |
| 8 جداول الهيكل | الأدوار والصلاحيات والنطاق وSoD (R3-3) |
| `begin_context, company_id, user_id, session_id` | أوامر الإنشاء والتعديل والغلاف (R3-3/R3-4) |
| RLS وFORCE RLS وفحوص آلية | الأجهزة، `device_assignments`, dry-run (R3-5) |
| وحدة اتصال رفيعة غير موصولة بالخادم | `storefronts, customer_branches` (مع مجالاتها) |

**نتيجة مهمة:** لا كاتب للجداول في هذه الدفعة إلا بذور الاختبار. هذا مقصود: الكتابة تحتاج صلاحيات R3-3 وغلاف R3-4.

## 3. الملفات الجديدة
```
database/v2/
  bootstrap/01_roles.sql           أدوار العنقود (مرة واحدة، قابل للإعادة، بلا كلمات مرور)
  bootstrap/02_database.sql        pgcrypto في schema ext، وسحب صلاحيات PUBLIC وTEMP
  migrations/0001_schemas.sql      app, app_private, app_secret, app_migrations + الامتيازات الافتراضية
  migrations/0002_structure.sql    الجداول الثمانية
  migrations/0003_context.sql      مفتاح التوقيع ودوال السياق وعقد الجلسة المغلق
  migrations/0004_rls.sql          السياسات والمنح
  migrate.mjs                      المشغّل
  drop-dev.mjs                     حذف قاعدة التطوير فقط (§11)
server/v2/db/context.js            withCompanyContext(token, companyId, fn)
tests/pg-v2/
  harness.mjs  run.mjs             فوق tests/pg/lib.mjs كما هو
  fixtures/session_contract.sql    بديل اختباري للجلسات (في قاعدة الاختبار فقط)
  fixtures/seed.sql                مجموعتان، 3 شركات، فروع ومخازن
  roles|structure|context|rls|driver|ops.test.mjs، وperf.mjs
```
**تعديل في الموجود:** `package.json` (سطرا `test:pg2` و`perf:pg2`، وتبعية `pg` بإصدار مثبّت) و`package-lock.json` فقط. ويُقاس وزنها ويُشغَّل `npm audit` ويُسجَّل.

### العزل عن 001–023 وعن نظام اليوم
1. مجلد مستقل `database/v2` (لا `supabase/migrations`): فـ`live-diagnostics.js` و`backup-drill.mjs` واختبارات العدد لا ترى شيئاً.
2. **قاعدة منفصلة** باسم يبدأ بـ`qayd_v2`: اسما `branches, warehouses` موجودان في القديم، وقاعدة واحدة تعني خلطاً.
3. سجل ترحيل مستقل `app_migrations.ledger(version, name, sha256, applied_at)`؛ ملف طُبِّق ثم تغيّر ⇒ توقف؛ رقم ناقص ⇒ توقف؛ قفل advisory يمنع مشغّلين؛ كل ملف معاملة واحدة.
4. `migrate.mjs` يرفض أي مضيف غير `127.0.0.1/localhost` وأي اسم لا يبدأ بـ`qayd_v2`، ولا يقرأ `.env` ولا متغيرات Supabase.
5. `server/index.js` لا يستورد `server/v2`، واختبار يثبت ذلك. ولا منطق مشترك بين القديم والجديد.

## 4. الأدوار
| الدور | LOGIN | في R3-1 |
|---|---|---|
| `qayd_owner` | لا | يملك `app` و`app_private` والجداول؛ يخضع لـRLS بسبب FORCE |
| `qayd_context` (G1) | لا | يملك دوال السياق و`app_secret` فقط؛ قراءة ضيقة (§7) |
| `qayd_migrator` | نعم | `SET ROLE` إلى الاثنين (`INHERIT FALSE, SET TRUE`)؛ بلا BYPASSRLS |
| `qayd_app` | نعم | `SELECT` على 7 جداول + تنفيذ 4 دوال. لا INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER، لا TEMP، لا CREATE |
| `qayd_worker` | نعم | CONNECT فقط (G9) |
| `qayd_backup` | نعم | `SELECT` + BYPASSRLS (G3)؛ بلا وصول لـ`app_secret` |
| `qayd_support` | لا | لا شيء حتى منح الدعم |

- كل الأدوار: `NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION`، ولا عضوية لـ`qayd_app` في أي دور. كلمات المرور تُضبط خارج Git؛ ودور بلا كلمة لا يدخل تحت scram.
- `REVOKE ALL ON DATABASE / SCHEMA public FROM PUBLIC`، وREVOKE TEMP. والامتيازات الافتراضية `REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC` تُكتب **عامة لكل مالك** لا داخل schema (داخله لا تُسقط منح PUBLIC المدمج).
- مهلات `qayd_app`: ‏`lock_timeout=2s`, `statement_timeout=5s` (من R2-03)، و`idle_in_transaction_session_timeout=10s` و`CONNECTION LIMIT 30` (اقتراح R3-1 يُضبط بالقياس). و`log_parameter_max_length=0` (G6).

## 5. قواعد كل الجداول
- الجداول والدوال العامة في schema `app` (كي يبقى `search_path` المعتمد في R2-06 صحيحاً).
- `id uuid` بلا DEFAULT: يولّده التطبيق UUIDv7 (لا دالة له في PG16)، ونسيانه خطأ. لا CHECK على النسخة: `company.id = project.id` القديم قد يكون v4.
- `created_at, updated_at timestamptz NOT NULL DEFAULT now()` يفرضهما trigger من الخادم؛ `version integer NOT NULL DEFAULT 1 CHECK (version>0)` يزيده trigger (R2-03 ‏E4).
- trigger واحد `app_private.guard_identity()` يمنع تغيير `id, company_id, created_at`.
- الأسماء: `name text CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 120)`؛ الأكواد: مثلها بطول 1–32.
- كل FK ‏`ON DELETE RESTRICT ON UPDATE RESTRICT`. لا CASCADE إطلاقاً (فحص آلي).
- النصوص `text` + CHECK لا ENUM (تغيير القيم بلا قفل طويل).

## 6. الجداول
**`company_groups`** — ‏`id PK, name, status`؛ ‏`status ∈ active, archived` (G4).

**`companies`** — ‏`id PK, group_id NOT NULL → company_groups, name, status, base_currency, timezone`
- `status ∈ active, read_only, suspended, archived` · `base_currency ~ '^[A-Z]{3}$'` · `timezone` يتحقق منها trigger بمحاولة تحويل فعلية (خطأ المنطقة يفسد حدود اليوم لاحقاً).
- فهرس `(group_id, id)`.

**`activities`** — ‏`id PK, company_id → companies, code, name (G4), sector_key, status`
- `UNIQUE (company_id, id)` · `UNIQUE (company_id, lower(code))` · `status ∈ active, inactive` · `sector_key ~ '^[a-z][a-z0-9_]{1,39}$'` (G5).

**`branches`** — ‏`id PK, company_id → companies, code, name, status, is_default boolean NOT NULL DEFAULT false`
- `UNIQUE (company_id, id)` · `UNIQUE (company_id, lower(code))` · `UNIQUE (company_id) WHERE is_default` · `CHECK (NOT is_default OR status='active')`.

**`branch_activities`** — ‏`company_id, branch_id, activity_id`؛ PK ثلاثي؛ FK مركب ‏`(company_id, branch_id) → branches` و`(company_id, activity_id) → activities`؛ فهرس عكسي `(company_id, activity_id, branch_id)`. بلا `version/updated_at` (صف ربط لا يُعدّل).

**`warehouses`** — ‏`id PK, company_id, home_branch_id NOT NULL, code, name (G4), kind, status`
- `kind ∈ sales, central, transit, quarantine, damaged`.
- `is_sellable boolean GENERATED ALWAYS AS (kind IN ('sales','central')) STORED` (مشتق من القاعدة، لا قيمة ثانية).
- `UNIQUE (company_id, id)` · `UNIQUE (company_id, id, is_sellable)` · `UNIQUE (company_id, lower(code))` · FK ‏`(company_id, home_branch_id) → branches` · فهرس `(company_id, home_branch_id, id)`.

**`branch_warehouses`** — ‏`company_id, branch_id, warehouse_id, priority smallint NOT NULL DEFAULT 100 CHECK (priority BETWEEN 0 AND 1000), sellable boolean NOT NULL DEFAULT true CHECK (sellable)`
- PK ‏`(company_id, branch_id, warehouse_id)` · FK ‏`(company_id, branch_id) → branches` · FK ‏`(company_id, warehouse_id, sellable) → warehouses (company_id, id, is_sellable)`.
- **الأثر:** البيع من مخزن تالف أو عبور مستحيل بنيوياً، وتحويل مخزن مبيعات إلى تالف وهو مربوط بفرع يُرفض، بلا trigger وبلا سباق. **جُرّب على PG16.3: الحالتان مرفوضتان.**
- فهرس عكسي `(company_id, warehouse_id, branch_id)`. عند تساوي الأولوية الترتيب `priority, warehouse_id` (G4).

**`pos_registers`** — ‏`id PK, company_id, branch_id, default_warehouse_id NOT NULL (G4), code, name (G4), status`
- `UNIQUE (company_id, id)` · `UNIQUE (company_id, lower(code))` (على مستوى الشركة: R2-01 §9) · FK ‏`(company_id, branch_id, default_warehouse_id) → branch_warehouses`، وهو يضمن وجود الفرع في الشركة نفسها · فهرس `(company_id, branch_id, default_warehouse_id)`.

الترقيم للشاشات keyset بـ`(company_id, lower(code))`، الحد 100، من فهرس التفرد نفسه. كل FK له فهرس يبدأ بأعمدته (فحص آلي).

**حالات «لا تعطيل مع وردية/رصيد/مستند مفتوح»** لا تُفرض هنا لأن جداولها غير موجودة: R4 وR6.

## 7. السياق الموقّع
**القيمة:** متغير معاملة واحد `app.ctx = v|kid|company|user|session|hmac`.
**المُوقَّع:** الحقول + `pg_backend_pid()` + ‏`transaction_timestamp()` بالميكروثانية. ‏HMAC-SHA256 من `pgcrypto` بمفتاح 32 بايت من `gen_random_bytes` في `app_secret.context_keys(kid, secret, created_at, active)`.

**لماذا لا رقم المعاملة (xid)؟** أخذه يستهلك رقماً وWAL لكل قراءة ويفشل على خادم نسخة القراءة، وقرارنا التوسع بالقراءات. الربط بالعملية + وقت بدء المعاملة يعمل هناك.

| الدالة | المالك/النوع | السلوك |
|---|---|---|
| `app.begin_context(token bytea, company uuid)` | `qayd_context`, DEFINER, VOLATILE | رمز 32 بايت ← عقد الجلسة ← عقد العضوية ← حالة الشركة ← توقيع. يعيد `user_id, session_id, company_status`. **كل** فشل: خطأ واحد `28000` بنص واحد، فلا يُعرف هل الشركة موجودة. لا يكتب صفاً (يعمل في READ ONLY). سياق صحيح لشركة أخرى في المعاملة نفسها ⇒ رفض |
| `app.company_id() / user_id() / session_id()` | `qayd_context`, DEFINER, STABLE, **PARALLEL RESTRICTED** | توقيع صحيح ⇒ القيمة؛ وإلا NULL بلا خطأ، والتحويل إلى uuid بعد نجاح التوقيع فقط |
| `app_private.sign_context(...)` | `qayd_context` | داخلية؛ لا EXECUTE لأحد غيره |

`PARALLEL RESTRICTED` ضرورية: عامل التوازي له رقم عملية آخر، فيفشل التوقيع وتظهر **صفر صفوف بصمت**. كل دالة: `SET search_path = pg_catalog, app, pg_temp` (G2) وREVOKE من PUBLIC.

**الحالات:** في R3-1 تُقبل `active, read_only` فقط؛ `suspended, archived` ⇒ رفض، حتى يأتي مسار «تصدير المالك فقط» في R3-3. ومنع الكتابة في `read_only` مسؤولية الأوامر (R3-3/R3-4).

**تدوير المفتاح:** أضف kid جديداً نشطاً؛ القديم يتحقق ولا يوقّع؛ يُحذف بعد دقيقة (أطول من مهلات المعاملة). لا مفتاح ⇒ كل سياق مرفوض.

### فصل R3-2 وR3-3
`begin_context` لا يعرف جداول الجلسات، بل دالتي عقد في `app_private`، يملكهما `qayd_context`:

| العقد | R3-1 | R3-2 |
|---|---|---|
| `resolve_session(token bytea) → (user_id, session_id)` | **يعيد لا شيء دائماً** ⇒ كل سياق مرفوض | يقرأ `sessions` بالبصمة (الإبطال، الانتهاء، الخمول) وحالة `users` |
| `membership_active(company, user) → boolean` | **false دائماً** | يقرأ `company_memberships` |

- مغلق لا مفتوح: قاعدة R3-1 وحدها لا تُدخل أحداً. لا مستخدم وهمي ولا رمز تجريبي في الترحيلات.
- الاختبارات تستبدل جسمي الدالتين من `fixtures/session_contract.sql` (جدول `test_fixture` في قاعدة مؤقتة)، واختبار يثبت خلو `database/v2` من الـfixture وأن الجسم الأصلي يرفض.
- R3-2 يستبدل الجسمين فقط بالتوقيع نفسه، ثم **يعيد تشغيل مجموعة R3-1 كاملة** على الجداول الحقيقية. و`last_seen_at` يُحدّث خارج `begin_context`.
- R3-3 يضيف الصلاحيات **بعد** السياق في الأوامر، ولا يمس السياق.

## 8. RLS
- على الجداول الثمانية: `ENABLE` + `FORCE`.
- سياسة واحدة `tenant` لسبعة جداول: `FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (نفسه)`؛ وفي `companies` العمود `id`.
- `company_groups`: بلا سياسة ولا منح (رفض كامل) حتى عضويات المجموعة في R3-3؛ اسم المجموعة لا يُرى من داخل شركة.
- `companies`: سياسة قراءة ثانية لـ`qayd_context` وحده `USING (true)` مع منح عمودين `(id, status)` فقط؛ فالسياق لا يمكنه الاعتماد على نفسه. مثلها في R3-2 لجداول الجلسة والعضوية.
- **حد معلن:** RLS حد الشركة فقط (D10). القراءة المباشرة لـ`qayd_app` ترى كل فروع الشركة؛ حصرها بالفرع في R3-3 عبر `scope_set`، ولا مسار HTTP يستعملها قبله.

## 9. ما جُرّب الآن (نموذج مؤقت خارج المستودع، PG 16.3)
| الفحص | النتيجة |
|---|---|
| بلا سياق / بعد COMMIT / بعد ROLLBACK TO | 0 صفوف |
| إعادة استعمال سياق معاملة سابقة (محلياً أو على مستوى الجلسة) / قيمة مزورة | 0 صفوف |
| READ ONLY · تنفيذ موازٍ بـ4 عمال | يعمل (السياق يُحسب مرة في القائد) |
| TEMP · قراءة المفتاح · استدعاء التوقيع · DELETE · `row_security=off` | مرفوضة كلها |
| صفحة 100 صف (مليون صف، 100 شركة): موقّع مقابل `SET LOCAL` غير موقّع | **0.63ms مقابل 0.35ms** (مرتان لكل منهما): زيادة ≈0.28ms لكل معاملة، وفيها قراءة الشركة وليس فيها الجلسة والعضوية |
| `pg_dump` بدور مع RLS وبلا BYPASSRLS | يفشل؛ ومع `--enable-row-security` **ينجح ويخرج 0 صفوف** (نسخة فارغة بصمت ⇒ G3) |

هذا دليل جدوى لا قبول؛ القبول بالاختبارات أدناه.

## 10. الاختبارات والتحقق
**كلي** = رقم القبول مكتمل لنطاق R3-1. **جزئي** = يكتمل في الدفعة المذكورة.

| # | الاختبار | القبول |
|---|---|---|
| T1 | كل دور بخصائصه، ولا عضوية لـ`qayd_app`، ولا SUPERUSER، وBYPASSRLS لـ`qayd_backup` وحده | R2-06 §6 |
| T2 | `qayd_app`: كل كتابة وTRUNCATE وTEMP وCREATE و`SET ROLE` على كل جدول ⇒ رفض؛ و`public` مغلق | R2-06 §6 |
| T3 | فحص كتالوج: كل دالة في `app*` لها `search_path` المعتمد **بـpg_temp أخيراً** ولا EXECUTE لـPUBLIC؛ **ويُضاف عمداً مخالف للتأكد أن الفحص يفشل** | R2-06 **16** كلي |
| T4 | فحص كتالوج: كل جدول في `app` ‏ENABLE+FORCE، وله سياسة معتمدة أو هو في قائمة رفض مسماة؛ ومخالف متعمد يُسقطه | R2-01 **4** كلي |
| T5 | بلا سياق ⇒ 0 في كل جدول (يُكتشف من الكتالوج لا قائمة يدوية)، لـ`qayd_app` ولدالة يملكها `qayd_owner`؛ وفي الجدول صفوف فعلاً | R2-01 **4** كلي |
| T6 | سياق أ: صفوف أ فقط، وب غير مرئية، لكل جدول؛ و`company_groups` غير مقروءة | R2-01 **1** جزئي (R3-2) |
| T7 | لكل FK في الكتالوج: ربط بصف شركة أخرى ⇒ خطأ قاعدة (حتى للـsuperuser) | R2-01 **5** كلي |
| T8 | دالة اختبار يملكها `qayd_owner` تحاول كتابة صف شركة ب بسياق أ ⇒ رفض WITH CHECK (إثبات FORCE) | R2-01 §6 |
| T9 | تزوير: قيمة عشوائية، تبديل الشركة مع التوقيع نفسه، kid مجهول، نص طويل، NULL، إعادة من معاملة سابقة ومن اتصال آخر ⇒ 0 صفوف بلا خطأ تحويل | R2-06 **15** كلي |
| T10 | `qayd_app` لا يقرأ المفتاح ولا يستدعي `sign_context` ولا دالتي العقد | R2-06 **15** كلي |
| T11 | رمز خاطئ/منتهٍ/قصير/شركة غير موجودة/بلا عضوية/شركة `suspended` ⇒ الخطأ نفسه حرفياً | R2-01 **3** جزئي (R3-2: ‏403 وmetadata) |
| T12 | إيقاف عضوية بالـfixture ⇒ المعاملة التالية مرفوضة، وعضوية الشركة الأخرى تعمل | R2-01 **2**، R2-06 **7** جزئي (R3-2) |
| T13 | اتصالان ومجمّع بحجم 1: شركتان لمستخدم واحد، 200 معاملة متشابكة ⇒ صفر تسرب، ولا سياق بعد COMMIT أو خطأ أو انقطاع | R2-01 **1** جزئي |
| T14 | تبديل الشركة داخل معاملة ⇒ رفض؛ SAVEPOINT ثم رجوع ⇒ لا سياق | R2-01 §6 |
| T15 | READ ONLY؛ وتوازٍ مجبر (`debug_parallel_query` و4 عمال) ⇒ العدد صحيح لا صفر | R2-05 §3 |
| T16 | جسما العقد الأصليان يرفضان الجميع؛ وخلو `database/v2` من الـfixture | §7 |
| T17 | تدوير المفتاح أثناء حمل ⇒ لا طلب فاشل؛ حذف كل المفاتيح ⇒ رفض لا تجاوز | R2-06 **31** جزئي (سر واحد) |
| T18 | سجل القاعدة مع `log_min_duration_statement=0` وخطأ متعمد ⇒ لا أثر للرمز (hex وbase64) | R2-06 **20** جزئي |
| T19 | نصوص حقن في `name/code` ووسائط الوحدة عبر `pg` ⇒ بيانات لا أوامر | R2-06 **14** جزئي |
| T20 | `qayd_support` و`qayd_worker` ⇒ لا وصول | R2-01 **18** جزئي (R3-3) |
| T21 | حذف شركة/فرع/مخزن/نشاط له تابع ⇒ رفض؛ ولا CASCADE/SET NULL في الكتالوج | R2-01 **16** كلي |
| T22 | قيود كل جدول: افتراضيان، افتراضي معطّل، كود مكرر بحالة أحرف، كود في شركتين (مقبول)، حالة/نوع مجهول، مخزن تالف للبيع، تحويل مخزن مربوط، نقطة بيع بمخزن لا يخدم فرعها، منطقة زمنية خاطئة، تغيير `company_id` | R2-01 §4 |
| T23 | سباقان: فرعان افتراضيان معاً ⇒ واحد؛ ربط مخزن مع تحويل نوعه ⇒ واحد | R2-01 §4 |
| T24 | `migrate.mjs`: مرتان بلا أثر، مشغّلان متزامنان، ملف معدَّل، مضيف خارجي، اسم قاعدة ممنوع، فشل وسط ملف ⇒ لا أثر جزئي | §3 |
| T25 | نسخة واستعادة بـ`qayd_backup`: أعداد وبصمات كل جدول = المصدر؛ لا `app_secret` في النسخة؛ بعد الاستعادة بلا مفتاح ⇒ رفض، وبعد توليد جديد ⇒ يعمل | R2-06 **28** جزئي، **6** جزئي (R3-2) |
| T26 | EXPLAIN لكل شاشة هيكل (R2-01 §9): فهرس يبدأ بالشركة، بلا Seq Scan على حجم 10 آلاف شركة | R2-01 §9 |
| T27 | `server/index.js` وما يستورده لا يصل إلى `server/v2` ولا `pg` | §3 |

**القياس (`perf:pg2`)، 10 آلاف شركة و1/16 عميل:** سياق موقّع + صفحة مقابل `SET LOCAL`. **الهدف: p95 لـ`begin_context` ≤ 2ms داخل القاعدة** (نترك 3ms من ميزانية 5ms للجلسة والصلاحيات في R3-2/R3-3)، والزيادة على الصفحة ≤ 0.6ms. تجاوزه يُرفع للمالك، ولا يُرخى بصمت.

**ليست في R3-1 من R2-01 §12:** ‏6–11، 13، 19، 21 (R3-3) · 12، 20 (R3-3، G7) · 14 (R3-3/R3-4) · 15 (R3-2) · 17 (R3-5) · 22، 23 (R4).

```powershell
npm.cmd install
npm.cmd run test:pg2
npm.cmd run perf:pg2
npm.cmd test
npm.cmd run test:pg
npm.cmd run test:backup
npm.cmd run test:browser
npm.cmd audit --omit=dev
git diff --stat -- supabase/migrations server/index.js frontend
```
المتوقع: `test:pg2` ‏27/27 بلا skip؛ 354+1؛ ‏23+F2؛ K1–K7؛ 40؛ وآخر أمر **فارغ**، وبصمة الواجهة `0a5cc037`. القاعدة عنقود مؤقت من `tests/pg/lib.mjs` ويُحذف بعدها.

**ترتيب التنفيذ (كل خطوة: اختبار يفشل ← كود ← ينجح ← commit محلي):** المشغّل والأدوار (T1–T3، T24) ← الجداول (T7، T21–T23) ← السياق (T9–T12، T14–T17) ← RLS (T4–T6، T8، T20) ← الوحدة و`pg` (T13، T18، T19، T27) ← النسخ والقياس (T25، T26). مراجعة ثم تقرير قبول للمالك.

## 11. التراجع
- **قبل أن تُبنى R3-2:** `git revert` لـcommits الدفعة + `npm.cmd install` + ‏`drop-dev.mjs`. لا بيانات حقيقية فلا ضياع، والنظام الحالي لم يُمس.
- `drop-dev.mjs` يرفض غير المحلي، وغير `qayd_v2*`، وأي قاعدة فيها شركة خارج بذور الاختبار؛ ويحذف القاعدة ثم الأدوار إن لم تملك شيئاً في قاعدة أخرى.
- **بعد R3-2:** ملفات الترحيل المقبولة لا تُعدّل ولا تُحذف؛ التصحيح بملف جديد إلى الأمام.
- ميزة واحدة تفشل (مثل القياس): لا إرخاء لـRLS ولا `SET LOCAL` غير موقّع بديلاً؛ توقف وقرار مالك.

## 12. الفجوات المسجلة (قبول الخطة = قبول التوصيات)
| # | الفجوة | التوصية |
|---|---|---|
| G1 | R2-06 §6 يسمي 6 أدوار، و`begin_context` يجب أن يقرأ العضوية **قبل** وجود سياق بينما FORCE RLS يحجب المالك أيضاً، ولا BYPASSRLS | دور سابع داخلي `qayd_context` لا يدخل، يملك دوال السياق ومفتاحها، وسياسة قراءة ضيقة له. البديل: إضعاف FORCE أو BYPASSRLS |
| G2 | نص R2-06: ‏`search_path = pg_catalog, app` بلا `pg_temp`؛ وPostgreSQL يبحث في الجداول المؤقتة أولاً إن لم تُذكر، فيمكن خداع دالة DEFINER | `pg_catalog, app, pg_temp` + سحب TEMP. تشديد لا تغيير |
| G3 | «لا BYPASSRLS في التشغيل» مع نسخة كاملة تحت FORCE RLS: تجربتي أعطت نسخة **فارغة بنجاح كاذب** بدون BYPASSRLS | BYPASSRLS لـ`qayd_backup` وحده: قراءة فقط، خارج خادم الطلبات، ويُقارن العدد بعد الاستعادة (T25). الاستضافة المستقبلية يجب أن تسمح به |
| G4 | R2-01 لا يحدد: قيم `status` لغير الشركة؛ اسماً للنشاط والمخزن ونقطة البيع؛ إلزام المخزن الافتراضي لنقطة البيع؛ تفرد `priority` | `active/inactive` (والمجموعة `active/archived`)؛ إضافة `name`؛ إلزامي؛ بلا تفرد وترتيب ثابت |
| G5 | `sector_key` بلا قائمة قيم معتمدة هنا | فحص الشكل فقط، والمرجع إلى جدول القوالب حين يُبنى (R2-04B) |
| G6 | تمرير رمز الجلسة الخام إلى القاعدة قد يُكتب في سجلاتها (`log_parameter_max_length`)، وضبطه يحتاج superuser | رمز خام كما اعتُمد، مع إطفاء تسجيل المعاملات واختبار T18؛ وشرط على اختيار الاستضافة |
| G7 | إنشاء شركة: لا عضوية بعد ⇒ لا سياق ⇒ RLS يرفض الإدراج | أمر إنشاء واحد في R3-3 يوقّع سياق المعرّف الجديد داخلياً ثم يُدرج الشركة والعضوية ومنح المالك والفرع والمخزن معاً. ونقل المجموعة (قبول 20) معه |
| G8 | ERD يقول «واحد على الأقل» (فرع، نشاط، مخزن لكل فرع، شركة لكل مجموعة) و§4 لا يفرضه، ومخزن لكل فرع يناقض الخدمة من مخزن مركزي | «أقصى حد واحد افتراضي» يُفرض الآن؛ و«فرع افتراضي واحد تماماً» trigger مؤجل مع أمر الإنشاء في R3-3. والباقي ليس شرطاً |
| G9 | العامل `qayd_worker` بلا رمز جلسة، ولا ملف يحدد سياقه | سياق عامل مستقل في R3-4؛ وحتى ذلك بلا أي وصول |
| G10 | R2-06: «لا أسرار في القاعدة»، ومفتاح HMAC يجب أن تقرأه دالة القاعدة | استثناء وحيد: يولّد داخلها، لا يخرج منها ولا من النسخ، ولا يفك بيانات مخزنة. سرقة القاعدة وحدها لا تنفع به (يحتاج اتصالاً حياً) |
| G11 | `company_memberships` غير مسندة صراحة إلى R3-2 أو R3-3 في HANDOFF | R3-2 (الدعوات وإيقاف الموظف يحتاجانها)؛ و`role_grants` في R3-3 |
| G12 | `R2-01 §6.3` و`R2-03 §4` ما زالا يذكران `SET LOCAL` المباشر، و`R2-06 §6` هو الأحدث | المعتمد: R2-06. ملاحظة تصحيح في الملفين، بلا تغيير قرار |
| G13 | `qayd_app` «قراءة عبر RLS» مقابل D10 «الفرع في طبقة قراءة واحدة»: القراءة المباشرة لا تحصر الفرع | مقبول للهيكل في R3-1؛ R3-3 يقرر سحب SELECT المباشر لصالح دوال القراءة قبل أول مسار HTTP |
| G14 | محرك Node المعلن `>=18`؛ والمحلي 24.22 | لا يُغيَّر هنا؛ يُرفع في R3-2 مع Argon2 |

**كلفة:** لا خدمة مدفوعة. تبعية تشغيل واحدة: `pg` (مأذونة، مجانية).

## 13. المطلوب من المالك
سؤال واحد: **هل تقبل خطة R3-1 بتوصيات G1–G14؟** التوصية: نعم. بعد القبول يبدأ الكود، وقبله لا.

## 14. نتائج التنفيذ (2026-12-01)
| الأمر | النتيجة |
|---|---|
| `test:pg2` | رمز 0 · ‏27/27 · بلا skip · ثم حذف آخر قاعدة: 7 أدوار حُذفت وبقي 0 |
| `perf:pg2` (10 آلاف شركة) | رمز 0 · `begin_context` داخل القاعدة p50 ‏0.139ms، **p95 ‏0.168ms** (الهدف ≤2) · زيادة الصفحة p50 ‏0.258 و0.231ms (الهدف ≤0.6) · 16 عميلاً: p50 ‏4.8 مقابل 4.3–4.4ms |
| `npm test` / `test:pg` / `test:backup` / `test:browser` | ‏354+1 todo / رمز 0 وF2 المتوقع / K1–K7 / 40 |
| `npm audit --omit=dev` | 0 ثغرات · `pg` 8.23.1 مثبّتة |
| `git diff -- supabase/migrations server/index.js frontend` | فارغ |

**اختبار الاختبارات:** 17 عطلاً متعمداً في الترحيلات (بلا FORCE، سياسة مفتوحة، منح كتابة، بلا pg_temp، توقيع بلا عملية/وقت/مقارنة، توازٍ آمن، شركة موقوفة، تبديل شركة، تجاهل عضوية، عقد مفتوح، حذف مفتاح فوري، CASCADE، FK غير مركب، بيع من التالف، افتراضيان). الجولة الأولى **كشفت ثلاثة اختبارات ضعيفة** (T2، T9، T15) ثم T11، فقُوّيت؛ والآن 17/17 مكشوفة.

**حدود القياس:** العقد الاختباري للجلسة والعضوية بسيط؛ كلفتهما الحقيقية تُقاس في R3-2. جهاز واحد، والقاعدة والعميل عليه.

**فروق عن الخطة، مع سببها:**
1. المنطقة الزمنية: شكل مقيّد + تحويل فعلي بدل جدول `pg_timezone_names` (بطيء: إدراج آلاف الشركات استغرق دقائق ولم ينته).
2. إنشاء مفتاح التوقيع دالة `ensure_context_key()` تُستدعى في الترحيل وبعد الاستعادة، و`rotate-key/purge-keys` أوامر في `migrate.mjs`.
3. الأدوار تُحذف مع آخر قاعدة v2 فقط، كلها أو لا شيء (الحذف المتفرق كسر قاعدة أخرى في الاختبار).
4. بعد استعادة بلا مفتاح: الرفض بخطأ «الجدول غير موجود» لا `28000`؛ مغلق في الحالين.
5. ملفا `migrate` و`backup` للاختبار دُمجا في `ops.test.mjs`.

**تنبيه لـR3-3:** استعمل `(SELECT app.company_id())` لا `app.company_id()` مباشرة في الاستعلامات: المباشرة تُحسب لكل صف (نحو 34 ميكروثانية لكل استدعاء).
