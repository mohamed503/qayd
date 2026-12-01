# HANDOFF.md — ابدأ من هنا (لأي منفّذ: DeepSeek أو Gemini أو Claude)

## اقرأ فقط
1. هذا الملف. 2. `docs/PLAN_OF_RECORD.md`. 3. `PLAN-REVIEW.md` §5–§8. 4. `RESERVATIONS-SPEC.md` (معتمدة) عند العمل على R2 وR4–R6. 5. الأمر المفتوح. (لا حاجة لسجل الأوامر القديم.)

## الحالة
الفرع `phase1-2-fixes` (محلي، بلا push). **R0 وR1a منجزان** بانتظار قبول المالك. تغيير المنطق الوحيد بعد `50618f6`: F17 ورسالة F19. Staging مجمّد. التالي: R1b ثم R2.

## قواعد لا تُخرق
- الأصح لا الأقل تعديلاً؛ لا قيمتين لحقيقة واحدة؛ لا fallback صامت؛ لا ترقيع لمسار سيُستبدل.
- بداية مجانية + تصميم Tier L + توسع بالقراءات. لا تبعيات أو خدمات مدفوعة دون إذن.
- لا Migration قبل قبول R2. لا تعديل 001–023. لا Supabase. لا push. لا أسرار في ملف.
- لا تغيّر ترتيب R0–R12 ولا تعِد فتح `DEC-04/05/08/09` (محسومة). (حدث ذلك مرة وصُحّح.)
- PASS = أمر + رمز خروج + مخرجات. اختبر الأداة نفسها قبل نسب الفشل للتطبيق.
- المسار عربي: استخدم `fileURLToPath`، ولا تستخدم `URL.pathname`.

## أوامر التحقق
`npm.cmd test` (354 + 1 todo) · `npm.cmd run test:pg` (23 OK + F2 متوقع) · `npm.cmd run test:backup` (K1–K7) · `npm.cmd run perf:baseline -- S M` · `npm.cmd run perf:pgsize` · بصمة الواجهة `0a5cc037` · `npm.cmd install` ثم `npm.cmd run test:browser` (40، منها 6 `test.fail` لعيوب معروفة).

## العيوب المفتوحة
| # | الشدة | العيب | الإثبات | يُحل في |
|---|---|---|---|---|
| F25 | مغلق | تطبيق التاجر يُقلع ويعمل: حُذف كود الإدارة الميت، وُحّد 242 موضعاً على الدوال الأصلية، وأُصلح مترجم CSS الذي أسقط `.hidden` | `npm run test:browser` 16/16 حاسوب وجوال | — |
| F26 | P1 | لوحة القيادة تعرض رسماً وهمياً (أعمدة ستة أشهر و«هامش 74%») لمتجر مبيعاته صفر | لقطة شاشة | قرار المالك |
| F27–F30 | مغلق | الكاشير يبيع من `menuItems`، اختيار مقاس، باركود المقاس، معاينة الفاتورة، ورفض بيع بلا مقاس (`VARIANT_REQUIRED`) | `pos-journey.spec.mjs` + `pos_shifts.test.js` | — |
| F31 | P1 | نموذج المقاسات بلا خانة تكلفة | `test.fail` | R4 |
| F32 | P0 | `deductPosStock` يمرر نصاً إلى `computeVariantReservations` التي تتوقع كائناً: الحجوزات لا تُطرح في POS | قراءة | R4 مع F24 |
| F33 | P0 | تكلفة بيع POS تُقرأ من `costPrice` والنظام يحفظ `cost/unitCost` ⇒ تكلفة صفر وربح مبالغ فيه | `test.fail` | R4/R5 |
| F34 | P2 | رأس الفاتورة «متجري» بدل اسم المتجر | لقطة | R6 |
| F2 | P0 | trigger في 019 يرفض كل متغير | test:pg | R4 |
| F3 | P0 | الكميات لا تُحفظ في Supabase | تشغيل | R4 |
| F8–F10 | P0 | الذرية غير موصولة، الإصدار في الذاكرة، كيانات 020–023 لا تُحفظ | قراءة/بحث | R3–R6 |
| F12 | P1 | 55 جدولاً بلا صلاحية لـ service_role | تشغيل | R3 |
| F13 | P1 | التشخيص يعلن نوع التخزين استنتاجاً | قراءة | R1b |
| F14 | P2 | ملف اختبار فارغ | 0 بايت | R1b |
| F15 | P0 | بيع POS ينقص `qty` لا `stock` (بعد البيع: 1000000 / 999999) | تشغيل | R4 |
| F18 | P0 | `NODE_ENV=production` يثق بأول `X-Forwarded-For`: تزوير العنوان يتجاوز حد الطلبات والدخول | قراءة `index.js:122` + تجاوز فعلي لحد الطلبات بـ TRUST_PROXY | R3 |
| F20 | P0 | الخادم ينهار OOM عند حفظ متجر 100K فاتورة، ويوقف الجميع | تشغيل | R6 |
| F17 | مغلق | متغيرات النسخ: دالة واحدة `normalizeProductVariants` في `inventory.js` + `importReport` | `tests/backup_roundtrip_variants.test.js` | — |
| F19 | P1 | الرسالة أُصلحت (413 بعد تفريغ الجسم)، والحد 2MB باقٍ: متجر بنحو ألف فاتورة لا يُستعاد من التطبيق | اختبار | R2 تصميم، R7 تنفيذ |
| F22 | P0 | الاستيراد يُسقط حقولاً غير المتغيرات بعد بيع POS واحد: `menuItems.{costPrice,categoryId,attributes,barcode,stock}`؛ `invoices.{items,payments,shiftId,warehouseId,branchId,customerId,discount*,createdBy...}`؛ `bookings.{shiftId,warehouseId,customerId,subtotal,discount,remaining...}`؛ `inventoryMovements.{productId,variantId,warehouseId,actorId...}`؛ `auditLog.{actorId,actorName,at}`؛ ومجموعات `posReturns,posExchanges,accountMappings,paymentChannels,orders,products` (الأخيران قد يكونان مرآة) | تشغيل دورة كاملة | قرار المالك |
| F24 | P0 | آخر قطعة تُحجز مرتين: حاسبة الحجز تقرأ `orders` والطلبات في `bookings` | تشغيل | R4 (`RESERVATIONS-SPEC.md`) |
| F23 | P1 | الاستيراد يعيد توليد معرّفات المنتجات حتى لنفس المتجر؛ أثره على المراجع غير المحوَّلة لم يُحصر | تشغيل (`productId remapped: true`) | مع F22 |

## R1b — المطلوب التالي (بعد القبول)
1. E2E متصفح للمسارات الحرجة (دخول، بيع POS، مرتجع، فاتورة، طباعة). اختيار الأداة يحتاج إذن تبعية؛ اعرض خيارين بتكلفتهما.
2. سجلات منظمة: `request_id, operation_id, latency, status` بلا أسرار.
3. F13 وF14.
4. Staging: خطة فقط، بلا اتصال، حتى R3.
ثم R2 تصميم فقط.
