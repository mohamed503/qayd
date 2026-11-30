# ORDER-001 — دليل التنفيذ التفصيلي (Claude ← Gemini)

المرجع `SUPERVISOR_ORDERS.md`. هذا الدليل **يوسّع المسموح** بملفين: `tests/setup-local.mjs` (جديد)، وتعديل سكربت `test` في `package.json` لإضافة `--import` فقط، مع تكييف اختبارات محوّل Supabase التي تتأثر بـ `STORAGE_MODE` (ضبط المتغير واستعادته فقط، دون لمس التأكيدات). المقتطفات إرشادية لم تُشغَّل؛ إن خالفت الكود الفعلي فالتزم بالقصد واذكر الاختلاف.

## T0 — نقطة الحفظ
1. `git check-ignore .env` يجب أن يطبع `.env`؛ وإلا توقف.
2. `git status --short` والصقه في التقرير. إن كان فيه غير المتوقع (ملفات المرحلتين 1–2 و`SUPERVISION/`) فتوقف واسأل.
3. `git switch -c phase1-2-fixes` ثم `git add -A` ثم `git diff --cached --name-only` (تأكد: لا `.env` ولا `data/`) ثم commit واحد.
4. شغّل `npm.cmd test` وسجّل العدد المرجعي (المتوقع 339).

## T1 — `tests/pg/run-migrations.mjs`
الخطوات:
1. `PG_BIN = process.env.PG_BIN || 'C:/Program Files/PostgreSQL/16/bin'`. غير موجود ⇒ خروج 2 برسالة `NOT RUN: PG_BIN missing`.
2. `work = fs.mkdtempSync(path.join(os.tmpdir(),'qayd-pg-'))`. **انسخ ملفات SQL إلى `work/sql`**: مسار المشروع عربي وقد يتعثر `psql -f` على Windows.
3. منفذ حر: افتح `net` server على `127.0.0.1:0`، خذ المنفذ، ثم أغلقه.
4. `initdb -D work/data -U postgres -A trust -E UTF8 --locale=C`.
5. `pg_ctl -D work/data -o "-p PORT -c listen_addresses=127.0.0.1" -l work/pg.log -w start` مع **`stdio:'ignore'`** وإلا سيعلق `spawnSync` لأن الخادم يرث الأنابيب.
6. بيئة العمليات الفرعية: `PATH`, `SystemRoot`, `TEMP`, و`PGCLIENTENCODING=UTF8` فقط. لا تمرر `DATABASE_URL` ولا `PG*` ولا `SUPABASE_*`.
7. طبّق `stub.sql` ثم كل ترحيل بترتيب الاسم:
   `psql -X -q -v ON_ERROR_STOP=1 -h 127.0.0.1 -p PORT -U postgres -d postgres -f FILE`. **لا تستخدم `-1`**: الترحيل 019 فيه `BEGIN` خاص به.
8. اطبع `OK file` أو `FAIL file :: أول سطر ERROR` وتوقف عند أول فشل بخروج 1.
9. `finally`: `pg_ctl -m fast stop` (أيضاً `stdio:'ignore'`) ثم حذف `work`. قبل الحذف تحقق أن المسار داخل `os.tmpdir()` واسمه يبدأ بـ `qayd-pg-`.

`tests/pg/stub.sql`:
```sql
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE SCHEMA auth; CREATE SCHEMA extensions; CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE TABLE auth.users(id uuid primary key default gen_random_uuid(), email text,
  raw_user_meta_data jsonb default '{}', raw_app_meta_data jsonb default '{}', created_at timestamptz default now());
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS
  $$ select nullif(current_setting('request.jwt.claims',true),'')::jsonb $$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ select nullif(auth.jwt()->>'sub','')::uuid $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS
  $$ select coalesce(nullif(current_setting('request.jwt.claim.role',true),''), auth.jwt()->>'role') $$;
GRANT USAGE ON SCHEMA public,auth,extensions TO anon,authenticated,service_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA auth TO anon,authenticated,service_role;
```
لا تضف `ALTER DEFAULT PRIVILEGES`؛ غيابها مقصود لكشف F12. لا تعرّف بدائل لدوال المشروع (مثل `is_platform_admin`)؛ هذا يخفي F1.
`package.json`: `"test:pg": "node tests/pg/run-migrations.mjs"`. المتوقع: `OK` لـ 001–010 ثم `FAIL 011`، خروج 1. لا تضمّه إلى `npm test`.

## T2 — اختيار المخزن (F6)
في `createPersistenceAdapter` احذف شرط `if (dataDir && !forceSupabase)` وضع مكانه، بعد حساب `forceSupabase`:
```js
const explicitLocal = String(process.env.STORAGE_MODE || '').trim().toLowerCase() === 'local';
if (explicitLocal) {
  if (process.env.NODE_ENV === 'production' || forceSupabase) {
    const err = new Error('STORAGE_MODE=local ممنوع في الإنتاج أو مع REQUIRE_SUPABASE');
    err.code = 'STORAGE_LOCAL_FORBIDDEN'; err.statusCode = 503; throw err;
  }
  return new DiskPersistenceAdapter(dataDir);
}
```
الباقي كما كان. `tests/setup-local.mjs`: `if (!process.env.STORAGE_MODE) process.env.STORAGE_MODE = 'local';`. سكربت `test` يبدأ بـ `node --import ./tests/setup-local.mjs --test ...`.
- اقرأ `loadDotEnvIfPresent` في `server/index.js:73` وتأكد أنه لا يطغى على قيمة موجودة؛ إن كان يطغى فتوقف واكتب سؤالاً (الملف ممنوع تعديله).
- اختبار يضبط `NODE_ENV=production` ويتعطل: مرّر له `storageAdapter: new DiskPersistenceAdapter(tmp)` صراحة.
- المصفوفة المطلوبة في الاختبار (احفظ المتغيرات واستعدها في `finally`):

| SUPABASE | DATA_DIR | STORAGE_MODE | NODE_ENV | النتيجة |
|---|---|---|---|---|
| مهيأ | نعم | غائب | production | `supabase-postgres` |
| مهيأ | نعم | غائب | development | `supabase-postgres` |
| مهيأ | نعم | local | development | `local-disk` |
| مهيأ | نعم | local | production | `STORAGE_LOCAL_FORBIDDEN` |
| URL فقط | نعم | غائب | أي | `SUPABASE_CONFIG_INCOMPLETE` |

السطر الأول يجب أن يفشل على الكود الحالي.

## T3 — مصدر المتغيرات (F4)
في `loadTenantState`:
1. احذف `varsByProd` وقراءة `product_variants` من `Promise.all` مع اسمها المقابل في التفكيك. **انتبه:** حذف أحدهما دون الآخر يزحزح كل ما بعده.
2. `resolvedVars` = `variants_json` إن كانت مصفوفة غير فارغة، وإلا `null`.
3. أبقِ قراءة التصنيفات والخصائص والمواعيد والصيانة.
4. اختبار: منتج بمتغيرين كميتهما 7 و5، احذف الثاني، احفظ ثم حمّل بمحوّل جديد. توقّع متغيراً واحداً بكمية 7، **مع بقاء الصف المحذوف في `product_variants` داخل الـ Mock**. بغير هذا الشرط لا يثبت الاختبار شيئاً.

## T4 — Mock صادق (F5)
1. في معالج `save_tenant_variants_atomic` احذف كتلة `if (snap.reconcileDeletes)` كاملة.
2. إدراج المتغير الجديد: `stock_qty: 0` دائماً. عند وجود الصف: حدّث الحقول الوصفية المذكورة في `019:652-687` وأبقِ `stock_qty` القديم. لا تمس `variant_stock_movements`.
3. `ON CONFLICT` لا يحدّث صف مشروع آخر: تجاهل الصف إن اختلف `project_id`.
4. احذف `reconcileDeletes: true` من `storage.js`: علم لا يقرؤه أحد ويوهم بسلوك غير موجود.
5. في FI-05: افصل تأكيدات حذف التصنيفات والخصائص والمتغيرات (الأسطر 616–618 تقريباً) في اختبار مستقل `{ todo: 'F5: save_tenant_variants_atomic (019) has no DELETE — pending 024' }`. أبقِ تأكيدات المواعيد والصيانة عاملة. اذكر عدد `todo` في التقرير.

## T5 — Replay آمن (F7)
دالة مشتركة قرب أعلى `storage.js`:
```js
function canonicalJson(v) {
  if (Array.isArray(v)) return `[${v.map((x) => canonicalJson(x === undefined ? null : x)).join(',')}]`;
  if (v && typeof v === 'object') {
    if (typeof v.toJSON === 'function') return canonicalJson(v.toJSON());
    return `{${Object.keys(v).filter((k) => v[k] !== undefined).sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}
export function payloadHash(state) {
  const { stateVersion, ...rest } = state && typeof state === 'object' ? state : { value: state };
  return crypto.createHash('sha256').update(canonicalJson(rest)).digest('hex');
}
```
في المحوّلين:
1. احسب البصمة **فقط** عند وجود `operationId` (حتى لا تُبطئ الحفظ العادي)، قبل أي كتابة، وخزّنها في `commitRecord.payloadHash`.
2. عند وجود عملية `committed` بنفس `operationId`:
   - بصمة مختلفة ⇒ ارمِ `code='IDEMPOTENCY_PAYLOAD_MISMATCH'`, `statusCode=409`، بلا أي كتابة.
   - سجل قديم بلا بصمة ⇒ عامله كاختلاف.
   - بصمة مطابقة ⇒ أعد الإيصال `{ ...existing, ok:true, idempotentReplay:true, currentVersion }` **دون لمس `state`**.
3. احذف `state.stateVersion = existing.newVersion` من فرع الـ replay في الموضعين.
4. `currentVersion` في القرص من الملف، وفي Supabase من `_committedVersions`.
5. FI-03 قد يؤكد `state.stateVersion` بعد replay: غيّره إلى تأكيد `receipt.newVersion`، واشرح ذلك في التقرير.

اختبارات لكل محوّل: (أ) حفظ بـ A، ثم 3 حفظات، ثم replay A بحمولة A الأصلية ⇒ إيصال، والإصدار المخزون 4 والحالة الممررة لم تتغير (قارن `structuredClone` قبل وبعد). (ب) replay A بحمولة مختلفة ⇒ 409 والمخزن كما هو. (ج) ترتيب مفاتيح مختلف ⇒ نفس البصمة.

## T6 — حد الذاكرة (F11)
1. ثوابت: `MAX_COMMIT_RECORDS = 1000`، `MAX_TENANT_SNAPSHOTS = 200`؛ واسمح بتمريرهما للمُنشئ لأجل الاختبار.
2. دالة إخلاء على أقدم مفتاح (`Map` تحفظ ترتيب الإدراج؛ احذف ثم أضف عند التحديث ليصبح الأحدث). للقطات: تخطَّ أي مستأجر في `_inFlightTenants`؛ إن كانوا كلهم قيد الحفظ فاسمح بالتجاوز مؤقتاً. وللسجلات: لا تُخلِ `pending`.
3. لا تُخلِ `_committedVersions`: إخلاؤها يُسقط فحص التعارض.
4. اختبار بحدود صغيرة (2): ثلاثة مستأجرين والأقدم قيد الحفظ ⇒ يبقى هو ويُخلى الذي يليه.

## التسليم (مهم لتوفير وقت المراجعة)
1. Commit واحد لكل مهمة: `T2: ...`، `T3: ...` وهكذا.
2. التقرير **80 سطراً كحد أقصى**: الأسطر الحاسمة فقط، لا مخرجات كاملة.
3. راجع نفسك قبل `STOP`، وأجب بنعم/لا مع الدليل:
   - هل لمستُ ملفاً ممنوعاً؟ (`git diff --stat <commit T0>`)
   - هل كل اختبار جديد فشل قبل إصلاحه؟
   - هل حذفتُ أو أضعفتُ تأكيداً غير المذكور هنا؟
   - هل بصمة `frontend/index.html` و`dist` تبدأ بـ `a1d766c7`؟
   - هل جرى أي اتصال بـ Supabase؟
   - `npm.cmd test`: pass/fail/todo. و`test:pg`: أول فشل.
