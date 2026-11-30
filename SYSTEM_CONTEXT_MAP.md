# SYSTEM_CONTEXT_MAP.md — خريطة النظام والبنية والتبعيات (المرحلة 0)

**تاريخ الإنشاء:** 2026-11-30  
**نطاق المسح:** `d:\مشاريع\qayd0.0.0.1\qayd0.0.0.1`  
**الحالة:** موثّق بالتحقق المباشر من الشيفرة المصدرية (`Verified in code`)

---

## 1. جرد هيكل المشروع الكامل

| المجلد / النطاق | العدد | الوصف |
|---|---:|---|
| `frontend/` | 7 ملفات | 4 أسطح HTML (`index.html`, `landing.html`, `storefront.html`, `admin.html`) + `design-system/tokens.css` + `build-standalone.js` + `tailwind-offline-compiler.js` |
| `dist/` | 1 ملف | النسخة المستقلة المبنية: `dist/mashroui-min-beiti-v2.html` (`1,246,679 B`) |
| `server/` | 5 ملفات | خادم HTTP (`index.js` — `184,449 B`)، التخزين (`storage.js` — `60,376 B`)، الذكاء الاصطناعي (`ai-provider.js`)، البريد (`mailer.js`)، بوابة الدفع (`payment-gateway.js`) |
| `src/core/` | 32 وحدة ES Module | منطق المجال والمحاسبة والمخزون والـ POS والـ RBAC والمصادقة والمزامنة (`money.js`, `auth.js`, `rbac.js`, `inventory.js`, `pos.js`, `coa.js`, `finance.js`, `accounting-vouchers.js`, `warehouses.js`, `stock-audit.js`, `wac.js`, `procurement.js`, `treasury.js`, `vouchers.js`, `orders.js`, `appointments.js`, `repairs.js`, `crm.js`, `marketing.js`, `reports.js`, `advisor-queries.js`, `intelligence.js`, `decision-engine.js`, `financial-intelligence.js`, `feasibility.js`, `search-index.js`, `barcode.js`, `sectors.js`, `payroll.js`, `subscriptions.js`, `migration.js`, `supabase-auth.js`) |
| `supabase/migrations/` | 23 ملف SQL | من `001_initial_schema.sql` إلى `023_pos_shifts_and_held_carts.sql` (مطبّقة محلياً كملفات؛ **غير متحقق من تطبيقها حياً** `Implemented but not live-verified`) |
| `tests/` | 64 ملفاً | 60 ملف اختبار JS مدرجة في `npm test` (منها `qayd_vouchers_ui_step114b.test.js` بحجم `0 B`) + 3 اختبارات تكامل حي (`live_supabase_integration.test.js`, `live_ai_integration.test.js`, `live_rls_tenant_isolation.test.js`) + `browser_e2e.py` |
| `scripts/` | 2 ملف | `live-diagnostics.js` (`67,819 B`)، `release-gate.js` (`20,917 B`) |
| `docs/` | 40 ملفاً | تقارير هندسية ومواصفات التصميم ومجلد `docs/design-system/` ومجلد `docs/ui-prototypes/` |
| `review/audit/` | 2 ملف | مرجع التدقيق الأصلي `mashrou-min-beiti-original.html` + `original.sha256` |
| `.remediation_backups/` | مجلد نسخ احتياطية | نسخ احتياطية مرحلية سابقة (`step78`–`step109`) |

---

## 2. نقاط الدخول وسلسلة البناء (Entry Points & Build Pipeline)

### 2.1 نقاط الدخول التشغيلية (`package.json`)
| السكربت | الأمر الفعلي | الغرض |
|---|---|---|
| `start` | `node server/index.js` | تشغيل خادم HTTP + واجهات التطبيق + API |
| `build:standalone` | `node frontend/build-standalone.js` | توليد CSS لـ Tailwind محلياً وحقن `tokens.css` في `frontend/index.html` ونسخه إلى `dist/mashroui-min-beiti-v2.html` |
| `test` | `node --test tests/*.test.js` (60 ملفاً محددة صراحة) | اختبارات الوحدة والعقود والمحاكاة المحلية |
| `diagnose:live` | `node scripts/live-diagnostics.js` | تشخيص Read-Only وتوليد `LIVE_DIAGNOSTICS_REPORT.{md,json}` |
| `release:gate` | `node scripts/release-gate.js` | بوابة الإطلاق وتوليد `RELEASE_GATE_REPORT.md` |
| `test:e2e` | `python3 tests/browser_e2e.py` | اختبارات المتصفح الموحدة (11 سيناريو Selenium — معطّل على Windows بسبب `python3` ونقص `selenium`) |
| `test:supabase-live` | `RUN_LIVE_SUPABASE_TESTS=1 node --test tests/live_supabase_integration.test.js` | اختبارات Supabase الحية (صيغة Unix + `ReferenceError` في السطر 192) |
| `test:rls-live` | `node --test tests/live_rls_tenant_isolation.test.js` | اختبار RLS الحي بين المستأجرين على Staging |
| `test:ai-live` | `RUN_LIVE_AI_TESTS=1 node --test tests/live_ai_integration.test.js` | اختبار Gemini الحي (صيغة Unix) |

### 2.2 أسطح الواجهة الأمامية (Frontend Surfaces)
| المسار في الخادم (`server/index.js`) | الملف المصدري | العنوان والوظيفة |
|---|---|---|
| `GET /` | `frontend/landing.html` | الصفحة الترحيبية والتعريفية |
| `GET /app`, `GET /index.html` | `frontend/index.html` (ومطابق لـ `dist/mashroui-min-beiti-v2.html`) | تطبيق قيد QAYD الرئيسي (ERP / POS / Accounting / Inventory / CRM) |
| `GET /store/:slug` (عبر المسارات العامة) | `frontend/storefront.html` | واجهة المتجر العام وحجوزات المواعيد والطلبات |
| `GET /admin`, `GET /admin/` | `frontend/admin.html` | بوابة إدارة المنصة (معزولة؛ تستخدم `sessionStorage` لرمز المسؤول) |

### 2.3 مسار البناء المستقل (`frontend/build-standalone.js`)
1. يقرأ `frontend/index.html` ويزيل أي وسم `<style id="qayd-design-tokens">` سابق.
2. يشغّل `compileOfflineTailwind(html)` من `frontend/tailwind-offline-compiler.js`؛ إذا وُجد أي كلاس غير مترجم يخرج برمز `1`.
3. يحدّث `<style id="tw-offline-compiled">` داخل الـ HTML.
4. يضغط `frontend/design-system/tokens.css` ويحقنه قبل `</head>` في `<style id="qayd-design-tokens">`.
5. يكتب `frontend/index.html` في مكانه ثم ينسخه إلى `dist/mashroui-min-beiti-v2.html`.

---

## 3. خريطة التبعيات الداخلية (Dependency Graph)

### 3.1 التبعيات الخارجية
- **حزم npm خارجية:** **صفر (0)** — لا توجد `dependencies` أو `devDependencies` في `package.json`. يعتمد المشروع كلياً على وحدات Node.js القياسية (`node:http`, `node:fs`, `node:path`, `node:crypto`, `node:zlib`, `node:url`, `node:test`, `node:assert`).
- **اعتماديات Python (لـ E2E فقط):** `selenium==4.27.1`, `urllib3==2.2.3` في `requirements.txt` (غير مثبتة حالياً).

### 3.2 طبقة الخادم (`server/`)
```text
server/index.js (HTTP Router, Security Headers, Rate Limiting, Concurrency Locks, 100+ API Routes)
 ├── server/storage.js         (DiskPersistenceAdapter | SupabasePersistenceAdapter)
 ├── server/ai-provider.js     (AIProviderAdapter -> Gemini/OpenAI + Local Fallback)
 ├── server/mailer.js          (SMTP TCP/TLS Mailer)
 ├── server/payment-gateway.js (Manual Payment Gateway Stub/Adapter)
 └── src/core/*                (يستورد 27 وحدة من src/core)
```

### 3.3 طبقة المنطق الأساسي (`src/core/`)
- **النواة المالية والمشتركة (أساس بدون تبعيات داخلية تقريباً):**
  - `money.js` (دقة المليم `roundLYD`/`roundBase`, `toMilliemes`/`fromMilliemes`, UUID, تحويل FX)
  - `rbac.js` (مصفوفة الصلاحيات و`assertPermission` و`assertMakerChecker` و`PLATFORM_ADMIN_ROLES`)
  - `search-index.js` (محرك بحث المستأجر والإشعارات)
- **وحدات المصادقة والاشتراكات:**
  - `auth.js` (تعتمد `node:crypto` `scryptSync`, `money.js` — الحد الأدنى لكلمة المرور 6 أحرف)
  - `supabase-auth.js` (تعتمد `node:crypto`, `auth.js`, `money.js`)
  - `subscriptions.js` (تعتمد `node:crypto`, `money.js`)
- **وحدات المحاسبة والمخزون والعمليات:**
  - `wac.js` ← `money.js`
  - `coa.js` ← `money.js` (دليل الحسابات، القيود المتوازنة، العكس، ميزان المراجعة)
  - `finance.js` ← `money.js`, `coa.js`
  - `warehouses.js` ← `money.js`, `wac.js`, `rbac.js`, `coa.js`
  - `inventory.js` ← `money.js`, `wac.js`, `warehouses.js`, `coa.js`
  - `stock-audit.js` ← `money.js`, `wac.js`, `inventory.js`, `coa.js`
  - `pos.js` ← `money.js`, `warehouses.js`, `rbac.js`, `coa.js`, `treasury.js`, `stock-audit.js`, `inventory.js`, `barcode.js`
  - `accounting-vouchers.js` ← `money.js`, `coa.js`, `finance.js`, `inventory.js`, `warehouses.js`, `wac.js`
  - `vouchers.js` ← `money.js`, `warehouses.js`, `coa.js`, `finance.js`
  - `procurement.js` ← `money.js`, `finance.js`, `treasury.js`, `inventory.js`, `coa.js`, `wac.js`, `warehouses.js`
  - `treasury.js` ← `money.js`, `finance.js`, `coa.js`
  - `orders.js` ← `money.js`, `inventory.js`, `finance.js`
  - `payroll.js` ← `money.js`, `finance.js`, `treasury.js`
  - `sectors.js` ← `money.js`
  - `crm.js`, `appointments.js`, `repairs.js`, `barcode.js`, `reports.js`, `marketing.js`, `feasibility.js`, `intelligence.js`, `decision-engine.js`, `financial-intelligence.js`, `advisor-queries.js`, `migration.js`

---

## 4. طبقة التخزين الحالية (Storage & Migrations)

### 4.1 محوّلات التخزين (`server/storage.js`)
- `createPersistenceAdapter()` يختار تلقائياً:
  - `SupabasePersistenceAdapter`: عند ضبط `SUPABASE_URL` و`SUPABASE_SERVICE_ROLE_KEY` بقيم غير افتراضية.
  - `DiskPersistenceAdapter`: عند غيابهما (الوضع النشط حالياً: `local-disk` مع `write-then-rename` + `.bak` + عزل `.corrupt`).
- **ملاحظة ذرية P0 (Verified in code):**
  - في `SupabasePersistenceAdapter.saveTenantState()` (`server/storage.js:1127-1207`): يتم تنفيذ `save_tenant_snapshot_atomic` ثم `save_tenant_phase11_12_atomic` ثم استدعاءات اختيارية (`_callRpcOptional`) لـ `save_tenant_variants_atomic` (عند `hasProVariantsData`) و`save_tenant_appointments_atomic` (عند `hasAppointmentsData`) و`save_tenant_repairs_atomic` (عند `repairTickets.length > 0`).
  - هذا التصميم متعدد الـ RPCs خارج معاملة موحدة واحدة لا يضمن ذرية شاملة عند فشل RPC لاحق أو حذف آخر عنصر.

### 4.2 ملفات الترحيل المحلية (`supabase/migrations/`, 23 ملفاً)
| الرقم | اسم الملف | الحجم (B) | SHA-256 | الحالة الحية |
|---|---|---:|---|---|
| 001 | `001_initial_schema.sql` | 13494 | `cdea310f416857da351dc870362532af54766323b6ebe4d719fae953a0938acc` | Implemented but not live-verified |
| 002 | `002_rls_and_functions.sql` | 5416 | `4d5e2078191ef1c26aaee9a3da3dc8f5d154ae69267d7fbf0706a7a1cb798f6f` | Implemented but not live-verified |
| 003 | `003_indexes_and_atomic_rpc.sql` | 9320 | `7dd67ea818dc720143ef321afb24b4bef747d9d4db3ff5c7f496de4738e595d8` | Implemented but not live-verified |
| 004 | `004_transactional_snapshot_rpc.sql` | 5805 | `71a9cd45c2363bd9a43f3ac1c01d035b4fb372afb6296822fd1e8d663a0bc35f` | Implemented but not live-verified |
| 005 | `005_complete_schema_and_atomic_sync.sql` | 42400 | `ec2b2665ec768d59ff58bef5c18461783ed6600aa0d20af5397de6ee4c82f904` | Implemented but not live-verified |
| 006 | `006_security_hardening_rpc_rls_atomic_reset.sql` | 43825 | `5d1aa79e59113f54fe5af18d8c9e271f3fc40616e414cf648a7b28e09d6defaa` | Implemented but not live-verified |
| 007 | `007_tenant_isolation_upsert_hardening.sql` | 34763 | `2edb413ad972334e125affecd8351a7fb59c10d860a9de11dd29ba6acf08a5af` | Implemented but not live-verified |
| 008 | `008_speed_tier_s_indexes.sql` | 2176 | `f5fb885284059c2257ad25645db67ec4d5b3beea0e657d80897cead7dadd8c6f` | Implemented but not live-verified |
| 009 | `009_phase7_query_indexes.sql` | 1580 | `9475ec4536edacf0a3a94699b8765b4d253670dd06d7c188f6d88f292dc72af9` | Implemented but not live-verified |
| 010 | `010_audit_hardening_and_perf.sql` | 48985 | `ee131f66360131b1e087fc3941dc140cd0d12d3b5e6c00e08865ca220049a036` | Implemented but not live-verified |
| 011 | `011_phase10_12_persistence_and_rls.sql` | 26947 | `38b1f6d5401e89e3aa576495bd2f0a243238e2ee9cfb83a86e9a4398499bd6fd` | Implemented but not live-verified |
| 012 | `012_saas_plans_metering_and_manual_payments.sql` | 6000 | `26f8de392023d71dfcece1d961e1fc8d8b2307bb3b6b7f94698a79ff14b175a1` | Implemented but not live-verified |
| 013 | `013_step58a_saas_persistence_and_scoped_idempotency.sql` | 8266 | `2607826daf1158d0386642a7f2d0138d022d6c2cd725793973c3d1339fee45c4` | Implemented but not live-verified |
| 014 | `014_step60_fix_saas_rpc_and_diagnostics.sql` | 7299 | `e625ea1c57607a61401082c60e067e0d772511c66ccafe3d56cfcfe6c2edace9` | Implemented but not live-verified |
| 015 | `015_step60_7_atomic_complete_system_state.sql` | 14481 | `1b0e4de972ee6fda9473ea0c5e9d59ba90b93184be0225a9c0c8ed14ba063361` | Implemented but not live-verified |
| 016 | `016_pro_variants_and_categories_engine.sql` | 14304 | `25b8d7538c73bccead0ab2e4a7388cdfd52ca5507456260aaded00b4541ad484` | Implemented but not live-verified |
| 017 | `017_pro_appointments_engine.sql` | 11969 | `b4f0a10b942ebc77d10e4a219cb347ec200ffaad5e994633872d05bb59ea8dd0` | Implemented but not live-verified |
| 018 | `018_pro_repairs_warranty_engine.sql` | 11528 | `a5c85be2cf89132ecbc53ad48c8e3ecf9a3b1a20ff54aaf48211a2f90a573a73` | Implemented but not live-verified |
| 019 | `019_granular_rbac_permissions.sql` | 61730 | `f0278059c435cee6759becbe1f268e1dcd7557fbb81604c6626a9dd3244a9173` | Implemented but not live-verified |
| 020 | `020_coa_journal_batches_and_statements.sql` | 28658 | `be73bf51c90f3240cf8baeddcf08773875623982479cf52fbd59d351bc76bf64` | Implemented but not live-verified |
| 021 | `021_multi_branch_warehouse_and_transfers.sql` | 18741 | `19706775b30af860474af6cb089d12df1186dfb4dc9c919c1acdff69fb432cef` | Implemented but not live-verified |
| 022 | `022_stock_audit_sessions.sql` | 22531 | `3d326db4a82179bf6a92424b69e4f3a995e95277ba5720f0660e28de9f47ee31` | Implemented but not live-verified |
| 023 | `023_pos_shifts_and_held_carts.sql` | 7690 | `a25addd750265c1dd27a5de33b679345537ff448a9f63662fa439b6fe757c127` | Implemented but not live-verified |

---

## 5. حالة الجاهزية المعمارية للمراحل القادمة (Capabilities Readiness)

| القدرة المستهدفة في الخطة | التصنيف الحالي | الملاحظة الهندسية |
|---|---|---|
| ذرية التخزين (`saveTenantState` / `commit_id`) | **Implemented (partial/non-atomic across RPCs)** | يتطلب توحيداً في المرحلة 1 + معالجة الحذف الأخير (`empty-array reconciliation`) |
| DB الحية وRLS وStaging | **Not live-verified** | يتطلب تهيئة بيئة Staging ومفاتيح `.env` في المرحلة 2 |
| الأمن والجلسات وCSP | **Verified in code (needs hardening)** | Bearer في `localStorage` + `unsafe-inline` + rate limit بالذاكرة + `scryptSync` + min length 6 |
| Company Groups | **Not implemented** | النموذج الحالي أحادي الـ `tenantId` (`project_id`) |
| المحاسبة متعددة الشركات والـ FX المتقدم | **Partially implemented (single-tenant COA + basic FX)** | يوجد `coa.js`, `accounting-vouchers.js`, `money.js`؛ غير معزول بـ Accounting Profile متعدد الشركات أو FX approvals/revaluation |
| المعاملات البينية (`Intercompany`) | **Not implemented** | — |
| Offline Foundation & Controlled POS | **Not implemented** | — |
| قوالب الملابس والحقائب والأحذية | **Designed/UI-stub only** | محرك `inventory.js` موجود ويدعم المتغيرات العامة؛ القوالب المتخصصة للقطاعات الثلاثة غير مبنية في الـ Backend |
| تقارير المجموعة المجمّعة | **Not implemented** | — |
