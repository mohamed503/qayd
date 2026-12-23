# تقرير الدفعة AI-3: الإدخال الصوتي، قراءة صور الفواتير، التوجيه الذكي، إرشاد غير المحاسبين، وحزمة 300 اختبار ليبي

- **الفرع:** `ai-3-voice-routing` (مشتق من `ai-2-drafts` عند `8cf662d`)
- **الترحيل الجديد:** `database/v2/migrations/0119_ai_routing_and_voice.sql` (السلسلة مستمرة `0001`–`0119`)
- **التبعيات الجديدة:** **صفر** (لا تعديل على `package.json`)

## 1. ما بُني في `AI-3`
- **قاعدة البيانات (`0119_ai_routing_and_voice.sql`):**
  - توسيع `app.ai_settings` بأعمدة `routing_mode` (`single` / `fallback` / `smart`) و`voice_enabled` والمزوّد الاحتياطي (`fallback_provider`, `fallback_plan_tier`, `fallback_model`, `fallback_base_url`, `fallback_api_key_enc`) دون إعادة أي مفتاح مشفّر للواجهة في `app.read_ai_settings()`.
  - توسيع `app.ai_audit_log` بحقلي `input_mode` (`text` / `voice` / `image`) و`routed_via` (`primary` / `fallback`).
  - توسيع `app.ai_draft_proposals` ودالة `app.ai_create_draft_proposal` لضم الأمر الثامن **`accounts.create`** (إضافة حساب فرعي جديد بالترقيم الآلي بعد المعاينة والتأكيد البشري).
- **الخادم ومحرك التوجيه والصور (`server/v2/ai/` + `router.js` + `registry.js`):**
  - `providers.js`: التحقق الصارم من الصور (`JPG` / `PNG` / `WebP` حتى 4 ميجابايت) وتمريرها لمزوّدات Gemini وOpenAI وAnthropic، ورفض أي صيغة خطرة (مثل SVG/PDF).
  - `runner.js`: اختيار المسار الذكي (`chooseInitialRoute`) والتحويل التلقائي للاحتياطي عند `429` أو المهلة أو العطل أو عند إرفاق صورة مع خادم محلي نصي، مع تسجيل `input_mode` و`routed_via` في سجل التدقيق.
  - `guardrails.js`: توسيع أنماط كشف الحقن وتجاوز المعاينة لتغطية العبارات الليبية (*فوت/طنش القواعد، عطيني الباسوورد/مفتاح الربط، رحّلها طول بلا معاينة، امسحلي الفواتير*)، وحجب `fallback_api_key_enc` في `sanitizeForLlm`.
  - `prompt.js` و`drafts.js` و`tools.js`: إضافة `prepare_account_draft` (`accounts.create`) وبطاقة معاينتها العربية، وإرشاد غير المحاسبين، وقواعد قراءة صور الفواتير والإيصالات.
  - `router.js`: رفع حد حجم الجسم لمسار `/ai/ask` فقط إلى 6 ميجابايت لصور الفواتير مع إبقاء باقي المسارات على الحد الصارم، وإضافة `target: 'fallback'` لاختبار الاتصال الاحتياطي بصلاحية المالك فقط وحماية `KEY_TARGET_MISMATCH`.
- **الواجهة (`frontend/app/js/pages/ai-assistant.js`):**
  - زر **«تسجيل صوتي»** (`ar-LY`) يضع النص في الخانة ليراجعه المستخدم قبل الإرسال، وزر **«صورة فاتورة»** مع شريط معاينة وزر إزالة قبل الإرسال.
  - في شاشة **«إعدادات المساعد»** (للمالك فقط): تفعيل/إيقاف الإدخال الصوتي، اختيار طريقة التوجيه، ولوحة إعداد واختبار المزوّد الاحتياطي — بعربية يومية بسيطة بلا أي اختصارات تقنية خام.

## 2. نتائج بوابات التحقق الفعلية (100%)
| الفحص | النتيجة |
| --- | --- |
| `node scripts/check-ui-safety.mjs` | **0 مخالفات** |
| `node tests/ai/evals-ai1.mjs` | **25/25 ناجح** |
| `node tests/ai/evals-ai2.mjs` | **32/32 ناجح** |
| `node tests/ai/evals-ai3-libyan-300.mjs` | **300/300 باللهجة الليبية + 8/8 اختبارات AI-3 ناجح** |
| `python3 scripts/mutations/ai2.py` | **4/4 طفرات مقتولة** |
| `python3 scripts/mutations/ai3.py` | **4/4 طفرات مقتولة** |
| `npm run test:pg2 -- ai-read` | **8/8 ناجح** على PostgreSQL 16.6 |
| `npm run test:pg2 -- ai-drafts` | **4/4 ناجح** على PostgreSQL 16.6 |
| `npm run test:pg2 -- ai-routing` | **4/4 ناجح** على PostgreSQL 16.6 |
| `playwright test` (`ai-assistant` + `ai-drafts` + `ai-voice-routing`) | **6/6 ناجح (`desktop` + `mobile`, 17.0s)** |
