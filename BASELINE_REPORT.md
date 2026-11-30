# BASELINE_REPORT.md — تقرير خط الأساس الهندسي (المرحلة 0)

**تاريخ التنفيذ:** 2026-11-30  
**المستودع / المسار الفعلي:** `d:\مشاريع\qayd0.0.0.1\qayd0.0.0.1` (داخل المجلد الأب `d:\مشاريع\qayd0.0.0.1`)  
**إصدار الحزمة (`package.json`):** `5.0.0` (`mashroui-min-beiti-platform`)  
**المرجع التنفيذي:** الخطة الهندسية الشاملة لتطوير `qayd0.0.0.1` (Master Development Plan — المرحلة 0 فقط)

---

## 1. حالة Git وبيئة التشغيل (Baseline Snapshot)

### 1.1 حالة Git والتغييرات غير المحفوظة
| البند | النتيجة الفعلية المثبتة | الدليل |
|---|---|---|
| وجود مستودع Git | **غير موجود (`NOT A GIT REPOSITORY`)** | `git status --short` و`git branch -vv` و`git log` أعادت `fatal: not a git repository` في كلٍ من `d:\مشاريع\qayd0.0.0.1` و`d:\مشاريع\qayd0.0.0.1\qayd0.0.0.1`. `Test-Path .git` = `False`. |
| تغييرات المستخدم والملفات المسبقة | **محفوظة بالكامل ولم يُحذف أو يُعدّل أي كود** | مجلد `.remediation_backups/` (يحتوي نسخاً احتياطية سابقة للخطوات `step78`–`step109` و`plan_step98_qr_merge`) وملفات `REMEDIATION_*.md` موجودة كما هي. |
| تغييرات ناتجة عن تشغيل أوامر التشخيص في المرحلة 0 | **تقارير التشخيص فقط** | تشغيل `npm run diagnose:live` حدّث `LIVE_DIAGNOSTICS_REPORT.md` و`LIVE_DIAGNOSTICS_REPORT.json`، وتشغيل `npm run release:gate` حدّث `RELEASE_GATE_REPORT.md`. ملفا البناء `frontend/index.html` و`dist/mashroui-min-beiti-v2.html` بقيا متطابقين بايت-لبايت (`SHA-256` لم يتغير). |
| خطة التراجع (Rollback Plan) في غياب Git | **نسخ احتياطي ذري معزول قبل أي تعديل** | نظراً لعدم وجود `.git`، يتطلب أي تعديل مستقبلي أخذ نسخة احتياطية كاملة ببصمة `SHA-256` قبل البدء (أو تهيئة مستودع Git محلي بموافقة صريحة من المالك قبل المرحلة 1). |

### 1.2 مواصفات البيئة وإصدارات الأدوات
| المكوّن | القيمة المثبتة | ملاحظات |
|---|---|---|
| نظام التشغيل | `Microsoft Windows NT 10.0.26300.0` (`win32/x64`) | بيئة PowerShell |
| Node.js | `v24.22.0` | متوافق مع `"engines": { "node": ">=18.0.0" }` |
| npm | `11.19.1` | `npm.ps1` محجوب بسياسة تنفيذ PowerShell (`UnauthorizedAccess`)؛ `npm.cmd` يعمل طبيعياً |
| Python (`python`) | `Python 3.12.10` | يعمل عبر `python` |
| Python (`python3`) | **غير متاح (`exit=9009`)** | يشير إلى اختصار Microsoft Store على Windows |
| Selenium (`requirements.txt`) | **غير مثبت** | `ModuleNotFoundError: No module named 'selenium'` (المطلوب `selenium==4.27.1`, `urllib3==2.2.3`) |
| ملف `.env` | **غير موجود (`False`)** | يوجد `.env.example` فقط (61 سطراً) |
| Docker | **غير مستخدم** | يوجد `.dockerignore` فقط، واستخدام Docker ممنوع حسب الخطة |

---

## 2. نتائج الاختبارات والبناء والتشخيص (التنفيذ الحي في المرحلة 0)

| الأمر المنفّذ | التصنيف | رمز الخروج (`Exit Code`) | المدة | التفاصيل والأدلة المباشرة |
|---|---|---:|---:|---|
| `npm.cmd test` | **PASS** | `0` | `11799 ms` (`9603.31 ms` داخلياً) | **333 / 333 PASS** (`0 fail`, `0 skipped`, `0 cancelled`, `0 todo`). ملاحظة: ملف `tests/qayd_vouchers_ui_step114b.test.js` حجمه `0 bytes`. |
| `npm.cmd run build:standalone` | **PASS** | `0` | `555 ms` | ترجم `343` كلاس Tailwind (`13822 B`) + حقن `#qayd-design-tokens` (`16675 B`) وأنتج `dist/mashroui-min-beiti-v2.html` بحجم `1,246,679 B` متطابقاً بايت-لبايت مع `frontend/index.html`. |
| `npm.cmd run diagnose:live` | **PASS (جزئي: 2 PASS / 2 WARNING / 12 NOT TESTED / 0 FAIL)** | `0` | `1001 ms` (`400 ms` داخلياً) | نجح فحص الترحيلات المحلية وفحص `/api/health` (`HTTP 200`, `version=5.0.0`, `secretsLeaked=false`). تحذيرات: عدم ضبط `.env`/Supabase والعمل بوضع `local-disk`. فحوص Supabase الـ 10 + Gemini + Selenium مصنّفة `NOT TESTED`. |
| `npm.cmd run test:e2e` | **FAIL** | `9009` | — | فشل لأن `package.json` يستدعي `python3 tests/browser_e2e.py` و`python3` غير معرف على Windows (يرد باختصار Microsoft Store). |
| `python tests/browser_e2e.py` | **FAIL / BLOCKED** | `2` | — | فشل بالرسالة: `E2E_DEPENDENCY_MISSING: selenium is not installed (No module named 'selenium')`. |
| `npm.cmd run release:gate` | **FAIL (`NO-GO`)** | `1` | `10064 ms` | التحقق المحلي: `5 PASS` + `1 WARNING` (`.env` غير موجود)؛ التحقق الحي: `6 NOT TESTED` + `1 FAIL` (`test:e2e` أعاد `exit=9009`). القرار الصادر: `NO-GO`. |
| `npm.cmd run test:rls-live` | **SKIPPED** | `0` | `187.41 ms` | `0 pass, 0 fail, 1 skipped` — يتطلب `RUN_LIVE_RLS_ISOLATION_TESTS=1` و`ALLOW_STAGING_WRITE_TESTS=YES_NON_PRODUCTION` وبيئة Staging حية. |
| `node --test tests/live_supabase_integration.test.js` | **FAIL** | `1` | `218.93 ms` | **خطأ برمجي فعلي في الاختبار:** `ReferenceError: isLiveEnabled is not defined` في السطر `192`. كما أن سكربت `test:supabase-live` في `package.json` يستخدم صيغة Unix (`VAR=1 node ...`) غير متوافقة مع Windows CMD/PowerShell. |
| `node --test tests/live_ai_integration.test.js` | **SKIPPED** | `0` | `126.10 ms` | `0 pass, 0 fail, 1 skipped` — يتطلب `RUN_LIVE_AI_TESTS=1` ومفتاح `GEMINI_API_KEY`. |

---

## 3. التحقق من نقاط التدقيق السابقة (Section 3) على الكود الحالي

| البند من القسم 3 | الحالة المصنفة | الدليل المباشر من الكود والتشغيل الحالي |
|---|---|---|
| `npm test` (333/333 PASS) | **Verified in code** | نُفذ حياً في المرحلة 0: `333/333 PASS`، `0 fail`. |
| `npm run build:standalone` (~1,246,679 bytes) | **Verified in code** | نُفذ حياً: `1,246,679 bytes`، `SHA-256: a1d766c789f8133e...`. |
| `diagnose:live` نجاح جزئي فقط | **Verified in code** | فحص `/api/health` والملفات المحلية نجح؛ Supabase/RLS/Gemini بقيت `NOT TESTED` لعدم وجود `.env` وبيئة Staging. |
| E2E لم ينفذ لغياب Selenium | **Verified in code / Blocked** | في Windows الحالي: `selenium` غير مثبت (`exit=2` مع `python`) و`python3` غير موجود (`exit=9009` مع `npm run test:e2e`). |
| Release gate | **Verified in code (FAIL / NO-GO)** | اكتمل في `10.06s` وأصدر `NO-GO` (`exit=1`) بسبب فشل `test:e2e` (`exit=9009`) وبقاء الفحوص السحابية `NOT TESTED`. |
| 23 migration محلية `001`–`023` (غير مثبت تطبيقها حياً) | **Implemented but not live-verified** | `supabase/migrations/` تحتوي 23 ملفاً (`001`–`023`)، لكن لا توجد قاعدة Supabase/Staging متصلة للتحقق من سجلها الحي. |
| `saveTenantState()` ينفذ عدة RPC متتابعة (احتمال حفظ جزئي) | **Verified in code** | في `server/storage.js:1149-1206`: يستدعي `save_tenant_snapshot_atomic` ثم `save_tenant_phase11_12_atomic` ثم `_callRpcOptional` لـ `save_tenant_variants_atomic` و`save_tenant_appointments_atomic` و`save_tenant_repairs_atomic`. |
| تخطي RPC عند المصفوفات الفارغة قد يمنع حذف آخر عنصر | **Verified in code** | في `server/storage.js:1160-1199`: تحرس الشروط `if (hasProVariantsData)` و`if (hasAppointmentsData)` و`if ((state?.repairTickets?.length || 0) > 0)` استدعاء RPCs الاختيارية، فلا تُستدعى إذا أصبحت المصفوفة فارغة. |
| غياب عقد يضمن أن `stateVersion` يمثل اكتمال كل الأجزاء | **Verified in code** | في `server/storage.js:264-275`: `stateVersion` يُزاد محلياً في `DiskPersistenceAdapter` فقط، ولا يوجد `commit_id`/`operation_id`/staged version protocol عبر RPCs المتعددة في `SupabasePersistenceAdapter`. |
| Snapshot قابل للتضخم | **Verified in code** | `save_tenant_snapshot_atomic` يستقبل `basePayload` (`{ ...state, tenantId, customers }`) في `server/storage.js:1142-1152` مع تحذير فقط عند `SYSTEM_PAYLOAD_WARN_BYTES = 4MB` (`server/storage.js:36`). |
| Bearer token في `localStorage` وCSP تسمح `unsafe-inline` | **Verified in code** | `frontend/index.html:7711,7898,7927` تستخدم `localStorage` (`mashroui_v5_bearer_token`)؛ `frontend/admin.html:512,645` تستخدم `sessionStorage` (`mashroui_admin_token`)؛ `server/index.js:107-116` تحتوي `'unsafe-inline'` في `script-src` و`style-src`. |
| Rate limits في ذاكرة العملية و`scryptSync` يحجب Event Loop | **Verified in code** | `server/index.js:462-507` تستخدم Buckets في الذاكرة المحلية؛ `src/core/auth.js:32,44` تستخدم `crypto.scryptSync`. |
| الحد الأدنى لكلمة المرور 6 أحرف | **Verified in code** | `src/core/auth.js:28-29`: `if (pwd.length < 6) throw new Error('كلمة المرور يجب أن تكون 6 أحرف على الأقل')`. |
| Diagnostics يغطي 001–015 رغم وجود 001–023 | **Verified in code (جزئياً تم تحديث المصفوفة وبقي النص)** | في `scripts/live-diagnostics.js:24-48` تم توسيع `EXPECTED_MIGRATIONS` لتغطي `001`–`023` (ويظهر الـ 23 ملفاً في `LIVE_DIAGNOSTICS_REPORT.json`)، لكن عناوين التقرير والنص في السطور `503, 533, 605, 624, 1180, 1254` ما زالت تطبع `(001–015)`. |
| Offline-First وCompany Groups غير منفذين | **Not implemented** | لا يوجد Outbox/Inbox محلي أو IndexedDB/SQLite sync contract، ولا توجد كيانات `company_groups` / `companies` / `company_memberships` / `intercompany`. |
| قوالب الحقائب والأحذية المستقلة غير مكتملة | **Verified in code (واجهات أولية فقط / Not implemented في المحرك)** | في `frontend/index.html:2622-2624, 10502-10510` توجد أزرار `[data-var-preset]` بسيطة (`clothing`, `shoes`, `bags`) تملأ مصفوفتي خصائص في الواجهة فقط، بينما `src/core/sectors.js` لا يحتوي قوالب قطاعات مستقلة للأحذية والحقائب ولا سمات قطاعية مخصصة في `src/core/inventory.js`. |
| Browser E2E غير مثبت | **Verified in code / Blocked** | `tests/browser_e2e.py` موجود لكنه غير منفّذ لعدم تثبيت `selenium` وفشل `python3` على Windows. |

---

## 4. التعارضات والملاحظات المكتشفة في المرحلة 0 (تُرفع للمستخدم قبل أي تعديل)

1. **غياب مستودع Git:** المشروع لا يحتوي مجلد `.git`. يُنصح بأخذ قرار قبل المرحلة 1 حول تهيئة Git محلي (`git init`) مع استثناء `.env`/`data/` لحماية التعديلات وتتبع `git diff`، أو الاعتماد على نسخ `.remediation_backups/`.
2. **تعارض أسماء التشغيل على Windows في `package.json`:**
   - `test:e2e` يستخدم `python3` (يفشل على Windows برمز `9009` بينما `python` يعمل).
   - `test:supabase-live` و`test:ai-live` يستخدمان `VAR=1 node --test ...` (صيغة Unix غير صالحة لـ `cmd.exe`/PowerShell).
3. **خلل في اختبار التكامل الحي لـ Supabase (`tests/live_supabase_integration.test.js:192`):** يرمي `ReferenceError: isLiveEnabled is not defined` حتى عند مجرد استدعائه محلياً دون تفعيل Supabase.
4. **ملف اختبار فارغ:** `tests/qayd_vouchers_ui_step114b.test.js` بحجم `0 bytes` ومُدرج في `npm test`.
5. **عدم اتساق النصوص في `scripts/live-diagnostics.js`:** المصفوفة `EXPECTED_MIGRATIONS` تحوي `001`–`023` بينما نصوص العرض والاستعلامات تطبع `001–015`.

---

## 5. بصمات SHA-256 للملفات الحرجة ومخرجات البناء

### 5.1 مقارنة ما قبل التشغيل وما بعده (Build & Diagnostics)
- `frontend/index.html` (قبل البناء وبعده): `a1d766c789f8133eb4df0e6de7d3df3ac030b2f86bae51f81ce7e5e55100d0a7` (`1,246,679 B`) — **متطابق 100%**
- `dist/mashroui-min-beiti-v2.html` (قبل البناء وبعده): `a1d766c789f8133eb4df0e6de7d3df3ac030b2f86bae51f81ce7e5e55100d0a7` (`1,246,679 B`) — **متطابق 100%**

### 5.2 سجل بصمات SHA-256 المرجعي
| الملف | الحجم (Bytes) | SHA-256 |
|---|---:|---|
| `package.json` | 3177 | `af0bf5244f0135dfed013b0dbb90dcdc60ef6ba73021f268de5aa1b81adc52f3` |
| `.env.example` | 3040 | `d6ea51d6b2003e2979278a5dfe04deadab96e7aafef05f1f0b8efe6974240410` |
| `frontend/index.html` | 1246679 | `a1d766c789f8133eb4df0e6de7d3df3ac030b2f86bae51f81ce7e5e55100d0a7` |
| `dist/mashroui-min-beiti-v2.html` | 1246679 | `a1d766c789f8133eb4df0e6de7d3df3ac030b2f86bae51f81ce7e5e55100d0a7` |
| `frontend/admin.html` | 41523 | `63be21d2290fb5694b643a4148cb30a0129b92a2bad4e0410548152ba32f2d1f` |
| `frontend/landing.html` | 65933 | `ba115a957645d5c7598842f8482442b48909e81f9ceebd35395ea549629ed01e` |
| `frontend/storefront.html` | 30654 | `0f8720b72adf1803c1973bf3e7172d13e58c8c171395d16f822578a2bc3b7973` |
| `frontend/design-system/tokens.css` | 23761 | `6c7d96adb71380a6bf16d1b6f34204583b5625580d5847ebc1b8b9654187cbe6` |
| `frontend/build-standalone.js` | 2986 | `4b3defd66f37f67cdf91964e910c2e5ef0c1d63134c3a05831775a1b47580c21` |
| `frontend/tailwind-offline-compiler.js` | 13595 | `f3d28297b11147bbce06e2178fa9b7e3778755cd2f92dae14349d844790c71ba` |
| `server/index.js` | 184449 | `7e8050e759545072c85d9d0bd5ffb16fc0cffe3c1bf60feccc1e45330e833bb4` |
| `server/storage.js` | 60376 | `76c11a4e7876dccca43de19d6edf9a1df5e3d532caa2713af3cae72ea05bd95b` |
| `server/ai-provider.js` | 24753 | `bb9b59030f4aecf4ad9a663d1cb77c64c32366161558371ab46e3beeb632b730` |
| `server/mailer.js` | 9313 | `4ac1d715152aaff3a160776f08e2559f2c7e7a3fefaf2c8aa2f0dfb328f9faa7` |
| `server/payment-gateway.js` | 2578 | `2ed85f69f799c294d338c54fdd40d7d087b51fb1d9f9d5ef69b4828b8c8fa648` |
| `scripts/live-diagnostics.js` | 67819 | `2839edd4d4c31de1990f1659aeb725e8d51e12ffc7ff2be743d0c9087231a752` |
| `scripts/release-gate.js` | 20917 | `0ec14bedbd7d30b71311f83cf0a885d297cc02e9505fcd55de8b31d6a17fddcb` |
| `src/core/auth.js` | 15883 | `74aee393da831f2ef7fcd41c9cf0c4fbebe202225d2ed74b4b68a54fea99834e` |
| `src/core/inventory.js` | 69215 | `0f1f99a222756866f4c899074bf926842c2eea98ac7737620b8b9ee0373784d9` |
| `src/core/migration.js` | 35647 | `0285b4f4e8d108bb3f6433dd6fd930c0c00f2951b92e70b0ea9bb41190c75a45` |
| `src/core/pos.js` | 64568 | `724bc1211b150b88358f8d1ff7e387b0ae20af88b27199d68cac17830e5a0645` |
| `src/core/coa.js` | 28203 | `74e094cb024d4c1b722caa219093ae045f598fb46c676ebd9506b7fe7c23ec69` |
| `src/core/finance.js` | 32928 | `1624b67faed545e6d2b999ebcbff103f0ac9e90126e879e63c2def4bdd6970c1` |
| `src/core/accounting-vouchers.js` | 45992 | `88ca60af44dc8691eaf88161af7848ef89e1d5bed51106361502f4dd362c475c` |
| `src/core/rbac.js` | 10949 | `649060be1e869c28c3bf592205d01931a5bd08b3f840b5ab96d6dc48a2cdbfbc` |
| `src/core/sectors.js` | 6954 | `d29bfad96cd395591d51b365f6e4b9e2959f98fe5552b5a935e82dd568a2c878` |
| `src/core/supabase-auth.js` | 21781 | `7edb39c1190652054243f3d786a1054c8e9bdba6b0f2e80443cbcd8165472704` |
| `supabase/migrations/001`–`023` | 434,548 (المجموع) | موثّقة بالكامل في `SYSTEM_CONTEXT_MAP.md` |

---

## 6. جاهزية بوابة القبول للمرحلة 0

- [x] تسجيل حالة Git والفرع وworking tree (غير موجود — موثق).
- [x] فحص عدم مسح أي تغييرات للمستخدم.
- [x] جرد جميع مجلدات المشروع (`frontend/`, `server/`, `src/core/`, `supabase/migrations/`, `tests/`, `scripts/`, `docs/`, `dist/`).
- [x] خريطة التبعيات ونقاط الدخول والبناء (`SYSTEM_CONTEXT_MAP.md`).
- [x] تسجيل إصدارات Node/npm/Python والبيئة.
- [x] تشغيل `npm test` و`build:standalone` و`diagnose:live` و`test:e2e` و`release:gate` والاختبارات الحية وتصنيف كل نتيجة بدقة.
- [x] حفظ بصمات `SHA-256` للملفات الحرجة ومخرجات البناء.
- [x] إنشاء `BASELINE_REPORT.md` و`SYSTEM_CONTEXT_MAP.md` فقط دون المساس بالكود أو الواجهة أو Migrations.

**الحالة:** بانتظار مراجعة المالك وموافقته للانتقال إلى **المرحلة 1 (ذرية التخزين P0)**.
