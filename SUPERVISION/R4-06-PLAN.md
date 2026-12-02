# R4-06: التوفر في الفروع الأخرى وطلب الصنف منها (خطة للتنفيذ)

**الحالة:** خطة جاهزة للتنفيذ. المنفّذ Gemini بقواعد `R4-GEMINI-RULES.md`. تبدأ بعد قبول R4-5.
**الأساس:** `R2-02B` كلها (B1–B10، الدورة §4، الجدول، الاستعلامات، الحدود، القبول §6: 6–17، Q27 أ–ج). **لا يُعاد فتح أي قرار فيها.**
**الترحيلات:** `0036_stock_requests.sql`، و`0037_stock_request_commands.sql`. **الاختبار:** `tests/pg-v2/requests.test.mjs`.

## 1. بكلام بسيط
زبونة في فرع المدينة تريد فستاناً مقاس 42، وهو غير موجود عندهم.
1. الكاشير يرى أن فرع السياحية **«متوفر»**: درجة فقط، بلا رقم ولا تكلفة.
2. يرسل طلباً، **ولا يتغير شيء** في مخزون السياحية.
3. موظف السياحية يقبل، **فتُحجز** القطعة 24 ساعة إن كانت للاستلام عندهم، أو 48 ساعة إن كانت للشحن. أو يرفض بسبب.
4. إذا لم يُجَب الطلب خلال ساعتين فإنه **ينتهي**. لا قبول آلي أبداً.

## 2. الجداول (0036)
| الجدول | الأعمدة | القيود |
|---|---|---|
| `branch_availability_settings` | `company_id, branch_id, shares boolean DEFAULT true, low_max smallint DEFAULT 2 (0..20), answer_minutes DEFAULT 120, hold_pickup_hours DEFAULT 24, hold_ship_hours DEFAULT 48, version` | `PK (company, branch)`. **الصف الغائب = القيم الافتراضية.** يُعدَّل بـ`stock_requests.set_settings` (`branches.manage` إن وُجد في الكتالوج، وإلا `company.manage`؛ تحقق من 0010 واختر الموجود) |
| `stock_requests` | كما R2-02B §4 حرفياً: `kind (pickup_there, ship_here), requester_branch_id, requester_register_id, supplier_branch_id, supplier_warehouse_id, status, requested_by, responded_by?, customer_id?, reason_code?, note, requested_at, answer_by, hold_until?, transfer_id?, year, no, version` | `requester_branch_id <> supplier_branch_id`. مخزن المورّد ضمن `branch_warehouses` لفرعه وقابل للبيع. `status ∈ (requested, held, rejected, cancelled, expired, released, shipped, fulfilled)`. الرقم من `next_document_no(requester_branch, 'stock_request', year)`. `reason_code ∈ (sold, damaged, reserved, other)`، و`other` يحتاج `note` |
| `stock_request_lines` | `company_id, request_id, line_no, variant_id, qty, accepted_qty?, suggested_variant_id?` | `qty > 0`. `0 ≤ accepted_qty ≤ qty`. حتى 20 سطراً |
| `stock_claims` (`ALTER`) | `kind='request'` مع `request_id, request_line` (مفتاح مؤجل) | بالطريقة نفسها التي أضاف بها R4-4 نوع `transfer`. `expires_at` = `hold_until` مسموح لهذا النوع (عدّل قيد CHECK) |
| `stock_transfers` (`ALTER`) | `request_id?` | فريد إذا وُجد. الربط في الاتجاهين يحسم الإلغاء المتزامن |

الفهارس من R2-02B §4 «الاستعلامات»:
- الوارد لفرعي: جزئي للمفتوح.
- طلباتي.
- `(answer_by) WHERE status='requested'`.
- `(hold_until) WHERE status='held'`.

## 3. القراءة: التوفر
`GET /availability?variant=&register=`. الشرط `can('stock.availability_others', NULL, NULL, register)` على **نقطة بيع المستخدم نفسه** (B2). تُرد صفوف `(branch_id, branch_name, level)` فقط:
- **الفروع:** فروع الشركة الأخرى النشطة التي `shares=true`. الفرع غير المشارك **لا يظهر إطلاقاً** (B10).
- **المتاح:** `Σ (on_hand − reserved)` من مخازن `branch_warehouses` للفرع القابلة للبيع فقط. لا عبور، ولا تالف، ولا حجر (B4، §6-14).
- **الدرجة:** `none` إذا كان المتاح 0، و`low` إذا كان 1 حتى `low_max`، و`available` فوق ذلك (B3).
- **فحص آلي:** الرد لا يحوي أي رقم كمية، ولا تكلفة، ولا معرّف مخزن أو دفعة (§6-9). صاحب `inventory.view` على مخزن الفرع الآخر يرى الأرقام من `/stock` الموجود، لا من هنا.
- **الحد:** 30 سؤالاً في الدقيقة لكل مستخدم (R2-02B §4). **لا يوجد محدد معدّل في `server/v2` اليوم.** إن لم يكن بناؤه ممكناً داخل القاعدة بجدول عدّاد بسيط لكل (مستخدم، دقيقة)، **فاذكره «لم يثبت»** ولا تعدّل `server/index.js`.

## 4. الأوامر (0037)
| الأمر | الصلاحية | ما يفعله |
|---|---|---|
| `stock_requests.create` | `stock_requests.create` على نقطة البيع `register` | `{register, supplier_branch, kind, lines, customer?, note?}`. لا أثر على أي رصيد ولا `seq` (§6-7). المخزن = أعلى أولوية في `branch_warehouses` للمورّد. `answer_by = now + answer_minutes`. **حد 10 طلبات مفتوحة لكل نقطة بيع** ⇒ 409 `REQUEST_LIMIT`، بقفل صف نقطة البيع (`FOR UPDATE`) قبل العدّ |
| `stock_requests.accept` | `stock_requests.respond` على **مخزن المورّد**، و**SoD**: `sod_check_document('stock_requests.respond','stock_requests.create', requested_by, reason)` | `{request, lines?: [{line, qty}]}`، والقبول قد يكون جزئياً. L1 الطلب، ثم `lock_stock`، ثم `claims_add` من نوع `request` بانتهاء `hold_until`، كلها أو 409 `NOT_AVAILABLE`. الحالة `held` |
| `stock_requests.reject` | كذلك | سبب من القائمة، و`suggested_variant` اختياري |
| `stock_requests.cancel` | الطالب (`stock_requests.create` على نقطته) | من `requested` أو `held`. يحرر claims. إذا وُجد تحويل مرتبط **لم يُرسل** يُلغى في المعاملة نفسها، وبعد الإرسال يُرفض بـ409 |
| `stock_requests.release` | أي الطرفين بصلاحيته | من `held` قبل الشحن: يحرر claims، والحالة `released` |
| `stock_requests.ship` | `stock_requests.respond` على مخزن المورّد | لنوع `ship_here` من `held` فقط. ينشئ تحويلاً **بحالة `approved`** من مخزن المورّد إلى مخزن بيع للفرع الطالب (أعلى أولوية). `created_by = requested_by` و`approved_by = المستخدم الحالي`، فـSoD محققة (B8). **claims الطلب تُغلق، وclaims التحويل تُفتح بالكمية نفسها في المعاملة نفسها، تحت قفل الرصيد نفسه.** بعد ذلك إرسال التحويل واستلامه بأوامر R4-4 المعتادة (B9). الحالة `shipped`، ثم `fulfilled` عند استلام التحويل (حدّث `transfers.receive` بـ`CREATE OR REPLACE`) |
| `stock_requests.set_settings` | انظر §2 | إعدادات الفرع |

- **الاستلام عند المورّد (`pickup_there`):** يستهلكه البيع في R6. في R4 ينتهي بالتحرير أو الانتهاء فقط.
- **الخصوصية (R2-02B §4):** قراءة الطلب الوارد قبل القبول تعرض **الاسم الأول وآخر رقمين من الهاتف** فقط. وبعد القبول الاسم والهاتف كاملين لفرع المورّد.

القراءات:
- `GET /stock-requests?box=incoming|outgoing&after=`: الوارد لمن يملك `respond` على مخزن المورّد، والصادر لمن يملك `create` على نقطة الطلب.
- `GET /stock-requests/{request}`.

## 5. مهمة العامل `stock_requests.expire` (كل دقيقة)
`app.worker_expire_requests()` يملكها `qayd_ops`، بالنموذج نفسه في `worker_expire_reservations` (0029):
- دفعات 200 لكل نوع، و`FOR UPDATE SKIP LOCKED`.
- `requested` تجاوزت `answer_by` ⇒ `expired`.
- `held` تجاوزت `hold_until` ⇒ تحرير claims، ثم `expired`.

**اتساع `qayd_ops` على `stock_requests` وclaims نوع `request`:** يُذكر فرقاً.

## 6. الاختبارات (`requests.test.mjs`، أرقام R2-02B §6)
| # | الاختبار |
|---|---|
| Q1 | الدورة: طلب (الأرصدة و`seq` بلا تغيير) ← قبول (claim) ← تحرير. ثم: طلب ← رفض بسبب. ثم: طلب ← انتهاء بالعامل |
| Q2 | **50 طلباً على آخر قطعة، ثم 50 قبولاً متزامناً** ⇒ claim واحد (6) |
| Q3 | قبول مع حجز أو تلف متزامن على القطعة نفسها ⇒ واحد (8) |
| Q4 | **رد التوفر:** لا رقم ولا تكلفة ولا معرّف مخزن أو دفعة (فحص مفاتيح الرد ونوع القيم آلياً). الدرجة عند الحدود 0 و1 و2 و3 مع `low_max=2` (9) |
| Q5 | انتهاء الحجز مقابل الاستلام أو الشحن المتزامن ⇒ واحد (10) |
| Q6 | **إلغاء الطلب والتحويل المرتبط متزامنين** ⇒ لا تحويل يتيم ولا claim يتيم (11) |
| Q7 | فرع لا يشارك لا يظهر، والرد لا يتغير طولاً أو ترتيباً بشكل يكشفه (12). شركة أخرى ⇒ صفر (13) |
| Q8 | مخزن تالف أو عبور أو غير مخدوم لا يُحسب (14). قطعة محجوزة لزبون لا تُعرض متوفرة (15) |
| Q9 | الحد: الطلب الحادي عشر من نقطة البيع نفسها ⇒ 409، ونقطة أخرى لا تتأثر (16) |
| Q10 | SoD: الطالب لا يقبل ولو كان يعمل في الفرعين. وكاشير الفرع أ على الفرع ب: لا `inventory.view` ولا `respond` (R2-02B §6: 1–5) |
| Q11 | `ship`: التحويل بحالة `approved`، وclaims انتقلت بلا فجوة (المتاح لم يرتفع لحظة)، ثم الإرسال والاستلام ⇒ `fulfilled` |
| Q12 | الخصوصية: الاسم الأول وآخر رقمين قبل القبول، والكامل بعده |

## 7. الطفرات (12–16)
- الطلب يحجز عند الإنشاء.
- القبول بلا SoD.
- التوفر يحسب الموجود لا المتاح.
- التوفر يحسب مخزن العبور.
- الفرع غير المشارك يظهر.
- الرد يحوي الكمية.
- الحد لا يُفحص.
- الحد بلا قفل.
- الإلغاء لا يلغي التحويل.
- `ship` يحرر ثم يحجز في خطوتين.
- الانتهاء لا يحرر.
- الخصوصية مكشوفة.
- قبول آلي عند الانتهاء.
- القبول بصلاحية الفرع الطالب.

## 8. القبول
`test:pg2` برمز 0. الطفرات مكشوفة. `GET /availability` p95 ≤ 30ms لشركة بـ50 فرعاً (أضفه إلى `perf:stock`). الملفات الممنوعة و0001–0035 بلا تغيير. commit محلي.

## 9. نتائج التنفيذ
| الأمر | النتيجة |
|---|---|
| `test:pg2` | رمز 0 · **231/231** · بلا skip · حذف 10 أدوار وبقي 0 (219 سابقة + Q1–Q12) · نحو 5.5 دقائق |
| `perf:stock` | جزء المخزون 10 بنود **p95 ‏5.09ms** (≤40) · الحجز **p95 ‏14.15ms** (≤100) · إرسال تحويل 10 سطور **p95 ‏41.43ms** (≤60) · **التوفر لـ50 فرعاً p95 ‏1.55ms** (≤30) |
| فرق الملفات الممنوعة و0001–0035 | فارغ |

**الطفرات:** 13 على نسخ مؤقتة (`PGV2_MIGRATIONS`)، **13/13 مكشوفة**: القبول بلا SoD، التوفر يحسب الموجود لا المتاح، التوفر يحسب مخزن العبور، ظهور الفرع غير المشارك، تسريب الكمية في رد التوفر، إهمال حد الـ10 طلبات، الحد بلا قفل صف نقطة البيع، الإلغاء لا يلغي التحويل المرتبط، الانتهاء لا يحرر claims، تسريب الخصوصية قبل القبول، قبول آلي عند الانتهاء، القبول بصلاحية الفرع الطالب، عدم إكمال حالة الطلب إلى `fulfilled` عند الاستلام.

### عيوب كشفها الاختبار وأُصلحت
1. قيود `jobs_kind_check` و`command_types_type_check` لم تكن تسمح بـ`_` قبل النقطة في `stock_requests.*`؛ وُسّع النمط إلى `^[a-z_]+\.[a-z_]{2,40}$` في 0036.
2. في Q9 استُبدل قفل الاختبار `FOR UPDATE` بـ`FOR SHARE` على `pos_registers` لعزل قفل `FOR UPDATE` الصريح عن قفل `FOR KEY SHARE` الخاص بالمفتاح الأجنبي، فانكشفت طفرة غياب القفل.

### فروق عن الخطة
1. **`qayd_ops` اتسع (مذكور في §5):** `SELECT` و`UPDATE(status, version)` على `stock_requests` لتشغيل مهمة `stock_requests.expire`.
2. **صلاحية `stock_requests.set_settings`:** اختيرت `branches.manage` لأنها موجودة في 0010.
3. **محدد المعدّل (30 سؤالاً/دقيقة لكل مستخدم لـ`GET /availability`):** غير مبني لأن `server/v2` بلا محدد معدّل و`list_availability` تعمل في معاملة `READ ONLY`، كما نصّت الخطة §3؛ يُذكر تحت «لم يثبت».
4. **عقود عُدّلت:** `commands.test.mjs` C1 (+7 أوامر)، `company.test.mjs` P25 (`{request}`), `reads.test.mjs` P27/P28/P36 (38 قراءة و`{request}`), `outbox.test.mjs` B6 (+مهمة `stock_requests.expire`), `rls.test.mjs` T4/T5 (+3 جداول), `roles.test.mjs` T20 (+`stock_requests` لـ`qayd_ops`), `structure.test.mjs` T7 (199 مفتاحاً و112 متقاطعاً).

### لم يثبت
محدد معدّل 30 سؤالاً/دقيقة لـ`GET /availability` · الاستلام عند المورّد `pickup_there` بالبيع (R6) · الشاشات · `test:browser` و`npm test`.
