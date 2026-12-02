# R4-04: التحويل بين المخازن والجرد (خطة للتنفيذ)

**الحالة:** خطة جاهزة للتنفيذ. المنفّذ Gemini بقواعد `R4-GEMINI-RULES.md`.
**الأساس:** `R2-02` §5 (التحويل، الجرد، `warehouse_freezes`، «حالات لا تُترك»)، و§7، و§12 (6، 7، 9، 13)، و`DEC-05` = `per_session_choice`، و`R4-PLAN` §2–§6.
**الترحيلات:** `0030_transfers_counts.sql` (جداول ودوال داخلية)، و`0031_transfer_count_commands.sql` (أوامر وقراءات).
**الاختبار:** `tests/pg-v2/stock-moves.test.mjs` (لا تسمّه `transfers…`، انظر القواعد §2-3).

## 1. بكلام بسيط
- **التحويل:** فرع طرابلس يرسل 5 قمصان إلى بنغازي.
  1. يُنشأ طلب التحويل (draft).
  2. يعتمده شخص آخر، فتُحجز القطع في طرابلس ولا تُباع.
  3. يخرج الطرد، فتصبح القطع «في الطريق»: تنقص من طرابلس وتظهر في مخزن العبور.
  4. تستلم بنغازي 4 فقط، وتسجّل أن الخامسة ضاعت مع ذكر السبب، فيعود مخزن العبور إلى صفر.
- **الجرد:** أمين المخزن يبدأ جلسة جرد ويختار طريقتها **مرة واحدة**:
  - **مجمّد:** لا حركة بضاعة في المخزن حتى الاعتماد، والحجز مسموح.
  - **حي:** البيع مستمر، والمتوقع يُحسب لحظة العدّ.

  يعدّ **دون أن يرى الرقم المتوقع** (جرد أعمى). ثم يعتمد شخص آخر، فتُسجَّل الفروق حركات.

## 2. الجداول (0030)
| الجدول | الأعمدة الجوهرية | القيود |
|---|---|---|
| `stock_transfers` | `company_id, id, from_warehouse_id, to_warehouse_id, transit_warehouse_id, branch_id` (فرع المصدر: `home_branch_id` لمخزن المصدر، للترقيم)، `year, no, status (draft, approved, dispatched, received, cancelled), note, created_by, approved_by, dispatched_by, received_by, *_at, cancel_reason, version, created_at, updated_at` | المخازن الثلاثة مختلفة. `transit` من نوع `transit`. المصدر والوجهة **ليسا** من نوع `transit`. `UNIQUE (company, branch, year, no)`. الرأس يُدرج عند `create` (ليس مستند حركة). الرقم من `next_document_no(branch, 'transfer', year)` |
| `stock_transfer_lines` | `company_id, transfer_id, line_no, variant_id, qty, dispatched_qty, received_qty, lost_qty, dispatched_value, lost_reason` | `qty > 0`. `dispatched_qty ∈ {0, qty}` (لا إرسال جزئي في R4). `received_qty + lost_qty ≤ dispatched_qty`. `PK (company, transfer, line_no)`. متغير مرة واحدة في التحويل |
| `count_sessions` | `company_id, id, warehouse_id, branch_id, year, no, policy (freeze, live), scope (warehouse, lines), status (open, approved, cancelled), started_by, approved_by, document_id?, version, …` | **جلسة مفتوحة واحدة لكل مخزن**: `UNIQUE (company, warehouse) WHERE status='open'`. الطريقة والنطاق لا يتغيران بعد البدء (`guard_identity`) |
| `count_lines` | `company_id, session_id, variant_id, snapshot_qty, snapshot_seq, counted_qty?, expected_qty?, counted_seq?, counted_by?, counted_at?, delta?` | `PK (company, session, variant)`. `counted_qty ≥ 0` |
| `warehouse_freezes` | `company_id, warehouse_id, count_session_id, created_at` | `PK (company, warehouse)`: تجميد واحد لكل مخزن. يُحذف عند الاعتماد أو الإلغاء. **هذا الجدول وحده يُحذف منه** (لا `forbid_delete`)، والحذف من داخل الأوامر فقط |

إضافات على الموجود (بـ`ALTER` في 0030):
- **`stock_claims`:**
  - النوع الجديد `kind='transfer'`، والعمودان `transfer_id` و`transfer_line` مع مفتاح أجنبي مركب **مؤجل** إلى `stock_transfer_lines`.
  - اقرأ أسماء قيود CHECK الحالية من `pg_constraint` على قاعدتك المحلية، ثم احذفها بأسمائها وأعد إنشاءها:
    - `num_nonnulls(reservation_id, cart_id, transfer_id) = 1`.
    - `kind` يطابق مصدره.
    - `expires_at` للسلة فقط.
  - `UNIQUE (company, transfer_id, transfer_line) WHERE open > 0`، مع فهرس كامل على المفتاح الأجنبي.
  - أعد إنشاء trigger ‏`t20_identity` على `stock_claims` ليشمل العمودين الجديدين.
- **`stock_movement_types`:** أضف `('transfer_dispatch','إرسال تحويل','both',false)` و`('transfer_receive','استلام تحويل','both',false)`. **لا** تستعمل `transfer_out` و`transfer_in` القديمين.
- **`stock_apply`** (`CREATE OR REPLACE` بالتوقيع نفسه، وانسخ الدالة من 0028 كما هي)، وأضف اثنين فقط:
  1. **رقم سطر صريح:** إذا كان في السطر مفتاح `line` (عدد صحيح موجب)، يُستعمل بدل الترتيب. إما أن تحمل كل السطور `line` أو لا يحمله أي سطر، وإلا `invalid('lines')`.
  2. **التجميد:** بعد أقفال L2، إذا وُجد صف في `warehouse_freezes` لمخزن السطر، وجلسته `scope='warehouse'` أو المتغير ضمن `count_lines` الجلسة، يُرفع `QDSTA` مع `DETAIL='WAREHOUSE_FROZEN'`. **استثناء:** النوع `count_adjust` الذي يكتبه اعتماد الجرد نفسه.

## 3. الأوامر (0031)
| الأمر | الصلاحية | ما يفعله |
|---|---|---|
| `transfers.create` | `transfers.create` على مخزن المصدر، ونشاط منتجات السطور (`require_stock`) | `{from, to, transit?, lines:[{variant, qty}], note?}`. `transit` الغائب = مخزن العبور النشط **الوحيد** لفرع المصدر، وإن لم يوجد واحد بالضبط يُرد `invalid('transit')`. لا أثر على المخزون. الحالة `draft` |
| `transfers.approve` | `transfers.approve` على المصدر، مع SoD: `sod_check_document('transfers.approve','transfers.create', created_by, reason)` | L1 رأس التحويل، ثم `lock_stock(c, [المصدر × المتغيرات])`، ثم `claims_add` من `kind='transfer'` لكل سطر، كلها أو 409 بالرمز الذي ترفعه `claims_add` اليوم. **لا تغيّر توقيع `claims_add`**، لأن دوال 0029 تستدعيها. استعمل `CREATE OR REPLACE` بالتوقيع نفسه: عندما تكون `p_kind='transfer'`، يحمل `p_reservation` معرّف التحويل و`line` في كل عنصر رقم سطره، فيُكتبان في `transfer_id` و`transfer_line`. وانقل جسم الدالة الباقي حرفياً |
| `transfers.dispatch` | `transfers.create` على المصدر | `approved → dispatched`. L1، ثم `lock_stock(c, [المصدر والعبور × المتغيرات])` **مرة واحدة**، ثم تُستهلك claims التحويل (`consumed = qty`)، ثم مستند `transfer_dispatch` واحد بندائين لـ`stock_apply`: (1) سطور سالبة من المصدر `line=1..n`، تُحفظ قيمتها المحسوبة في `dispatched_value`؛ (2) سطور موجبة إلى العبور `line=n+1..2n` **بالقيمة نفسها صراحة**. مجموع الكمية والقيمة لكل متغير في المستند = صفر |
| `transfers.receive` | `inventory.receive` على **الوجهة** | `{transfer, lines:[{line, qty}], final?: bool, reason?}`. L1، ثم `lock_stock` على العبور والوجهة، ثم مستند `transfer_receive`: سالب من العبور وموجب إلى الوجهة. **القيمة من لقطة السطر لا من متوسط العبور:** `round(dispatched_value × qty ÷ dispatched_qty, 3)`، وآخر كمية للسطر تأخذ الباقي من اللقطة. إذا كان `final=true`، فالمتبقي لكل سطر يُكتب مستند `loss` من العبور بالقيمة الباقية من اللقطة، و`reason` إلزامي، ويُحفظ `lost_qty` و`lost_reason`. يُرد `dispatched → received` حين لا يبقى شيء في الطريق. الاستلام الجزئي بلا `final` يبقي الحالة `dispatched` |
| `transfers.cancel` | `transfers.create` على المصدر (أو `transfers.approve`) | من `draft` أو `approved` فقط، بسبب. يحرر claims التحويل (`claims_close`). بعد الإرسال يُرفض بـ`QDSTA` (`ALREADY_DISPATCHED`) |
| `counts.start` | `audit.count` على المخزن | `{warehouse, policy, scope, variants?}`. **L2 حصري** على المخزن (`pg_advisory_xact_lock`)، ثم لقطة: `count_lines` لكل رصيد في المخزن (scope=warehouse) أو للمتغيرات المحددة (scope=lines، والرصيد الناقص يُنشأ صفراً). كل سطر يأخذ `snapshot_qty = on_hand` و`snapshot_seq = seq`. إذا كانت `policy='freeze'` يُدرج صف `warehouse_freezes`. جلسة مفتوحة ثانية على المخزن نفسه ⇒ 409 `COUNT_OPEN` |
| `counts.record` | `audit.count` على المخزن | `{session, lines:[{variant, qty}]}` حتى 500 سطر. للطريقة الحية: `expected_qty = on_hand` الحالي و`counted_seq = seq` الحالي، تُقرأ بلا قفل حصري (قراءة الصف تكفي). للمجمّد: `expected_qty = snapshot_qty`. **متغير خارج اللقطة:** يُضاف بسطر لقطة صفري إن كان النطاق `warehouse`، وإلا `invalid('lines')`. إعادة العدّ تستبدل القيمة |
| `counts.approve` | `audit.approve` على المخزن، مع SoD ضد `started_by` بـ`sod_check_document('audit.approve','audit.count', …)` | `{session, release?: [reservation ids], uncounted?: 'skip'}`. L1، ثم **L2 حصري**، ثم أرصدة السطور بالترتيب. إذا جاءت `release`، تُحرَّر claims تلك الحجوزات **في هذا المخزن فقط** بحدث `released` وسبب `count`. ثم لكل سطر معدود: `delta = counted − expected`، ويُطبق على الرصيد **الحالي** بمستند `count_adjust` واحد. الزيادة بقيمة المتوسط أو التكلفة المرجعية، وإلا `invalid('cost')` (يُقبل `costs:[{variant, unit_cost}]` في المعاملة). النقص تحت المحجوز ⇒ 409 `BELOW_RESERVED`، ويحل المستخدم ذلك بإعادة الأمر مع `release`. يُحذف التجميد، وتصبح الحالة `approved` ويُربط `document_id`. السطور غير المعدودة لا تتغير |
| `counts.cancel` | `audit.count` | من `open` فقط، بسبب. يُحذف التجميد، ولا أثر على المخزون |

القراءات (`server/v2/authz/registry.js`):
- `GET /transfers?warehouse=&status=&after=`: لمن يملك `inventory.view` على المصدر أو الوجهة. الحد 100، keyset.
- `GET /transfers/{transfer}`: الرأس والسطور.
- `GET /counts?warehouse=&after=`.
- `GET /counts/{count}?after=`: سطور الجلسة 500 في الصفحة. **`expected_qty` و`snapshot_qty` و`delta` تُرد `null` لمن لا يملك `audit.approve`** (جرد أعمى).

الأحداث: كل أمر يسجل حدثاً عبر `record_company_event`، والكيانان هما `transfer` و`count`.

## 4. الفحص (`worker_check_stock`)
`CREATE OR REPLACE` بالسلوك الحالي كله، ويُضاف ثابت جديد: **رصيد كل (مخزن عبور، متغير) = Σ (`dispatched_qty − received_qty − lost_qty`)** لسطور التحويلات المرسلة إلى ذلك العبور.

هذا يحتاج قراءة `qayd_ops` لـ`stock_transfers` و`stock_transfer_lines` عبر سياسة `ops_read` (SELECT). **اذكره فرقاً في التقرير** (اتساع قراءة فقط).

## 5. الاختبارات (`stock-moves.test.mjs`)
| # | الاختبار | المرجع |
|---|---|---|
| M1 | دورة كاملة: إنشاء ← اعتماد (المتاح ينقص، الموجود لا) ← إرسال (المصدر ينقص، العبور يزيد بالقيمة نفسها، ومجموع المستند صفر) ← استلام جزئي 3 من 5 ← استلام نهائي 1 مع فقد 1 بسبب. **العبور = صفر كمية وقيمة**، وقيمة الوجهة + الفقد = قيمة الإرسال بالضبط | §12-9 |
| M2 | **لقطة العبور:** تحويلان للمتغير نفسه بتكلفتين مختلفتين في العبور نفسه، ثم استلام الثاني أولاً: كل استلام يأخذ قيمة لقطته لا المتوسط | §5 القيمة |
| M3 | SoD: المنشئ لا يعتمد (403)، إلا بـ`sod_mode='self_approval_logged'` مع سبب. الإلغاء بعد الإرسال 409. عكس مستند تحويل بـ`stock.reverse` يُرفض (ليس يدوياً) | Q2 |
| M4 | **50 اعتماداً وحجزاً متزامناً على آخر قطعة** ⇒ claim واحد ينجح | §12-1 |
| M5 | تحويلان متعاكسان متزامنان (A←B وB←A للمتغيرين نفسيهما) × 30 جولة ⇒ صفر deadlock | §7 |
| M6 | جرد **مجمّد**: الحركة على المخزن 409 `WAREHOUSE_FROZEN`، والحجز ينجح، والمخزن الآخر لا يتأثر. بعد الاعتماد تعود الحركة | `DEC-05` |
| M7 | جرد **حي**: بيع (`stock.dispose` مثلاً) بين البدء والعدّ ثم بين العدّ والاعتماد. الفرق = المعدود − المتوقع لحظة العدّ، والرصيد النهائي صحيح | §12-6 |
| M8 | **بلا تجويع:** 100 حركة متزامنة على المخزن + `counts.start` + `counts.approve`: البدء والاعتماد ينتهيان خلال `lock_timeout`، وكل الحركات تنتهي بنجاح أو 409 فقط (لا 500) | §12-6 |
| M9 | جرد تحت المحجوز ⇒ 409 `BELOW_RESERVED`، ثم الأمر نفسه مع `release:[الحجز]` ينجح ذرياً (حدث `released` بسبب `count`) | §12-7 |
| M10 | جرد أعمى: صاحب `audit.count` يرى `expected_qty=null`، وصاحب `audit.approve` يراه. فائض بلا تكلفة ⇒ 422 `cost`، ومع `costs` ينجح | |
| M11 | **حقن فشل** بعد كل قفل (رأس، L2، رصيد، claims، عدّاد) في الاعتماد والإرسال والاستلام ⇒ لا أثر | §12-13 |
| M12 | النطاق: موظف فرع آخر 403 على كل أمر وقراءة. الاستلام يحتاج صلاحية **الوجهة**. عزل شركتين | §12-18 |
| M13 | فحص الثوابت يكشف رصيد عبور مفسداً (`session_replication_role=replica`) | §7 |

## 6. الطفرات (12–16 مقترحة)
1. التجميد لا يُفحص.
2. الإرسال بلا `lock_stock` مسبق، أي نداءان منفصلان.
3. الاستلام بمتوسط العبور.
4. الاعتماد بلا SoD.
5. الاستلام بلا فحص `received + lost ≤ dispatched`.
6. الإلغاء بعد الإرسال مسموح.
7. الإلغاء لا يحرر claims.
8. الجرد الحي يستعمل اللقطة.
9. `counts.start` بقفل مشترك.
10. الجرد بلا فحص المحجوز.
11. `release` يحرر حجوزات كل المخازن.
12. القراءة تكشف المتوقع للعادّ.
13. الفحص بلا ثابت العبور.
14. جلستان مفتوحتان.
15. الاستلام بصلاحية المصدر.

## 7. القبول
`test:pg2` برمز 0 وكل الاختبارات تنجح. الطفرات كلها مكشوفة. `perf:stock` بلا انحدار أكبر من 20%، ويُضاف إليه قياس `transfers.dispatch` بـ10 سطور (p95 ≤ 60ms). الملفات الممنوعة و0001–0029 بلا تغيير. commit محلي.

## 8. نتائج التنفيذ
| الأمر | النتيجة |
|---|---|
| `test:pg2` | رمز 0 · **199/199** · بلا skip · حذف 10 أدوار وبقي 0 (186 سابقة + M1–M13) · نحو 5 دقائق |
| `perf:stock` | جزء المخزون 10 بنود **p95 ‏5.28ms** (≤40) · الحجز **p95 ‏14.59ms** (≤100) · **إرسال تحويل 10 سطور p95 ‏28.62ms** (≤60) · 913 ألف حركة |
| فرق الملفات الممنوعة و0001–0029 | فارغ |

**الطفرات:** 15 على نسخ مؤقتة (`PGV2_MIGRATIONS`)، **15/15 مكشوفة**: إزالة فحص التجميد، إرسال بلا `lock_stock` مسبق، الاستلام بمتوسط العبور، الاعتماد بلا SoD، الاستلام بلا فحص `received+lost≤dispatched`، السماح بالإلغاء بعد الإرسال، الإلغاء بلا تحرير claims، الجرد الحي يستعمل اللقطة، `counts.start` بقفل مشترك، الجرد بلا فحص المحجوز، `release` يحرر حجوزات مخزن آخر، كشف المتوقع للعادّ، الفحص بلا ثابت العبور، جلستان مفتوحتان، الاستلام بصلاحية المصدر.

### عيوب كشفها الاختبار وأُصلحت
1. `stock_movement_types` عليها `FORCE ROW LEVEL SECURITY`؛ أُحيط الإدراج في 0030 بـ`NO FORCE` ثم `FORCE`.
2. `min(w.id)` على `uuid` غير مدعوم في PostgreSQL؛ استُبدل بـ`min(w.id::text)::uuid` لاختيار مخزن العبور الوحيد.
3. أضيفت في M5/M6 اختبارات حتمية لترتيب الأقفال (`FOR UPDATE NOWAIT` على مخزن عبور بمعرّف أصغر) وللقفل الحصري L2 في `counts.start` لكشف طفرتي الأقفال.

### فروق عن الخطة
1. **`qayd_ops` اتسع قراءة فقط (مذكور في §4):** سياسة `ops_read` و`SELECT` على `stock_transfers` و`stock_transfer_lines` لفحص ثابت العبور في `worker_check_stock`، دون منح `warehouses`.
2. **عمود `settled_value` في `stock_transfer_lines`:** أُضيف لحفظ القيمة المسوّاة (المستلمة + المفقودة) لضمان مطابقة المجموع للقطة الإرسال حتى آخر درهم.
3. **أحداث التدقيق:** استُعملت البادئة `stock_transfer_*` بدل `transfer_*` لأن `transfer_*` محجوزة أصلاً في `entity_of` لـ`company_transfer`.
4. **عقود عُدّلت:** `commands.test.mjs` C1 (+9 أوامر)، `company.test.mjs` P25 (`{transfer}`, `{count}`), `reads.test.mjs` P26/P27/P28/P36 (دعم `filters`، و29 قراءة)، `rls.test.mjs` T4/T5 (+5 جداول)، `roles.test.mjs` T20 (+جدولان لـ`qayd_ops`)، `structure.test.mjs` T7 (165 مفتاحاً و84 متقاطعاً)، `stock.test.mjs` S10 (+نوعا حركة).

### لم يثبت
الشاشات · الجرد على آلاف السطور عبر عدة صفحات 500 · `test:browser` و`npm test` لم يُعادا (لا يمسان v2).
