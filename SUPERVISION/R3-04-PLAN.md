# R3-04 — العمليات ومنع التكرار والتدقيق وoutbox (خطة ثم تنفيذ)

**الحالة:** أذن المالك بالتنفيذ المباشر 2026-12-01 (بلا توقف لقبول الخطة). R3-3 مقبولة بفروقها.
**الأساس:** `R2-03` (معتمدة، Q10–Q12)، `R2-05 §1–§5`. **خارجها:** بيع ومخزون وقيد (R4–R6)، الأجهزة وPIN (R3-5)، المزامنة (R9)، الشاشات.

## 1. الملفات
| الملف | المحتوى |
|---|---|
| `database/v2/bootstrap/01_roles.sql` | دور عاشر `qayd_ops` بلا دخول (L1)، وحدود `qayd_worker` |
| `0016_operations.sql` | `command_types, operations, account_operations`، البصمة وفحص زمن المعرّف |
| `0017_audit.sql` | `audit_events, audit_changes, audit_seals, audit_state`، الختم والتحقق |
| `0018_outbox.sql` | `outbox_topics, outbox, outbox_attempts, inbox, jobs` ودوال العامل |
| `0019_counters.sql` | `document_counters` و`next_document_no` |
| `0020_commands.sql` | معالجات 22 أمراً، `app.run_command`, `app.run_account_command`، شاشة التدقيق |
| `0021_auth_mail.sql` | بريد الدخول والدعوة عبر outbox (H4) |
| `server/v2/errors.js` | جدول الرموز الواحد (HTTP، يُعاد؟، النص العربي) |
| `server/v2/commands/{registry,run}.js` | مخطط كل أمر، الإعادة، النتيجة المجهولة، السجل المنظم |
| `server/v2/worker/{worker,mail}.js`, `server/v2/inbox.js` | العامل، بناء الرسالة وقت الإرسال، التحقق من توقيع الحدث |
| `tests/pg-v2/{operations,commands,audit,outbox}.test.mjs`, `perf-envelope.mjs` | الاختبارات والقياس |
| `scripts/live-diagnostics.js`, `server/storage.js` | F13 · `tests/qayd_vouchers_ui_step114b.test.js` F14 |

## 2. الجداول
| الجدول | المفتاح والقيود | الفهارس |
|---|---|---|
| `command_types` | PK ‏`(type, version)`؛ FK للصلاحية؛ قراءة فقط (ترحيل) | PK، الصلاحية |
| `operations` | PK ‏`(company_id, operation_id)`؛ FK شركة RESTRICT؛ بصمة 32 بايت | **PK وحده** (R2-03 §13) |
| `account_operations` | PK ‏`(user_id, operation_id)` لأوامر بلا شركة (L2) | PK |
| `audit_events` | PK ‏`(company_id, id)`؛ إدراج فقط؛ RESTRICT | PK زمني، `(company, entity_type, entity_id, id)`، BRIN ‏`tx` |
| `audit_changes` | PK ‏`(company_id, event_id, field)`؛ FK للحدث؛ `masked` | PK |
| `audit_seals` / `audit_state` | PK ‏`(company_id, seq)`؛ سلسلة لكل شركة / صف واحد | PK |
| `outbox` | حالة، إيجار، ترتيب `aggregate_key, seq`؛ مراجع لا بيانات | جزئية للمعلّق `(lane, available_at)` و`(lane, aggregate_key, seq)`، والميتة |
| `outbox_attempts`, `inbox` (UNIQUE مزود+حساب+حدث), `jobs` | إيجار، مؤشر، معرّف أمر الدفعة التالية | جزئية |
| `document_counters` | PK ‏`(company, branch, doc_type, year)` | PK |

كلها ENABLE+FORCE RLS، و`qayd_app` بلا أي منح عليها.

## 3. الأوامر (22، كلها من R3-2/R3-3)
شركة: `members.invite, members.revoke_invitation, members.set_status, roles.create, roles.update, roles.grant, roles.revoke, roles.set_exception, roles.revoke_exception, org.offer_ownership, org.cancel_ownership, org.accept_ownership, org.set_sod_mode, org.grant_reports, org.revoke_reports, org.request_transfer, org.cancel_transfer`.
حساب: `org.create_company, org.group_add_member, org.group_set_status, org.group_set_permission, org.accept_transfer`.
الدورة: سياق ← زمن المعرّف ← نوع وحقول ← L0 إدراج ← إعادة أو تابع ← حالة الشركة والصلاحية ← قفل الشركة ← لقطة قبل ← الأمر ← تدقيق وفروق ← outbox ← تثبيت النتيجة ← COMMIT، **برحلة واحدة**.

## 4. الاختبارات (أرقام R2-03 §14)
| §14 | الاختبار | | §14 | الاختبار |
|---|---|---|---|---|
| 1, 4 | O1 ‏50 متزامناً وخادمان | | 13, 14 | B2 فشل المزود، B3 عامل يموت |
| 2, 3 | O2/O3 حقن بعد كل خطوة: خطأ وقتل اتصال، وقطع بعد COMMIT | | 15 | B4 عدالة 10 آلاف رسالة |
| 5, 6 | O4 محتوى، فاعل، شركة | | 16 | B5 inbox مكرر وغير موقّع |
| 7 | O5 رفض عمل ثم نجاح بالمعرّف نفسه | | 17, 18 | A2 إدراج فقط والختم، A3 معاملة متأخرة |
| 8, 9 | O6 زمن المعرّف | | 19 | O8 ‏100 متزامن بلا فجوة |
| 10 | O7 تعديلان بنسخة واحدة | | 22 | B6 مهمة تنقطع وتُستأنف |
| 12 | O9 خطأ برمجي ⇒ 500 بلا تفاصيل | | 24 | O10 فحص السجلات |

11 و20 و21 و23 لدفعاتها (واجهة، R9، R7، R4–R5). ومعها: C1–C6 كل أمر عبر HTTP، M1–M4 البريد.

## 5. الفجوات والحل المختار
| # | الفجوة | الحل |
|---|---|---|
| L1 | من يملك دوال العامل العابرة للشركات؟ `qayd_auth` يقرأ كلمات المرور | دور `qayd_ops` بلا دخول: طابور وتدقيق فقط، ولا يرى هوية ولا عملاً |
| L2 | أوامر بلا شركة (إنشاء شركة، مجموعة) لا مكان لها في PK الشركة | `account_operations` بالمستخدم |
| L3 | بصمة RFC 8785 أين؟ | في القاعدة على `jsonb` (ترتيب مفاتيح ثابت): مكان واحد موثوق لا يخطئه Node. RFC 8785 نفسها لتوقيع الأجهزة (R9) |
| L4 | `SET LOCAL` للمهلات داخل الأمر لا يغيّر مؤقت الجملة الجارية | مهلات الدور (2s/5s) موجودة؛ اختبار يثبتها |
| L5 | حقول الجهاز (`device_*`, `depends_on`, `price_bundle`) بلا جدول أجهزة | تُرفض الآن؛ أعمدتها مع مفتاحها الأجنبي في R3-5/R9 (إضافة عمود فارغ مجانية) |
| L6 | أسرار الروابط (تأكيد، استعادة، دعوة) والرسالة تُبنى وقت الإرسال | **الرمز يولَّد في العامل لحظة الإرسال وتُحفظ بصمته**؛ لا رمز خام ولا بريد في outbox؛ وإعادة الإرسال تبطل الرابط السابق ولا تعيد مستعملاً |
| L7 | `xid` لا يبقى معناه بعد استعادة منطقية، فيختلط الختم | `epoch` يزيد في `post_restore` بعد ختم الباقي |
| L8 | مفاتيح أجنبية للفاعل والجلسة في `operations/audit` تكلف فهرساً لكل كتابة | بلا FK لها: المستخدم لا يُحذف أصلاً؛ الشركة RESTRICT |
| L9 | فهرس `(company, at, id)` للتدقيق | المعرّف UUIDv7 زمني: PK ‏`(company, id)` يكفي |
| L10 | فهرس outbox ‏`(available_at, company)` لا يعطي عدالة | `(lane, available_at)`: قفز بين الشركات بحد لكل شركة |
| L11 | رسالة ميتة هل توقف ما بعدها من نفس المفتاح؟ | لا: الميتة والمراجَعة تُعلَّم وتُنبَّه ولا توقف؛ والمعلّقة توقف |
| L12 | `P0002` في الأوامر يجمع «غير موجود» و«تغيّر» | حارس قبل الأمر: بلا صلاحية 403، خارج النطاق أو غير موجود 404، نسخة أخرى 409 برقمها |
| L13 | أخطاء القيود: مستخدم أم خلل؟ | ما يُرفع عمداً (RAISE) والمفتاح الأجنبي والتفرد ⇒ 4xx؛ قيد CHECK لم يتوقعه أحد ⇒ 500 ويُنبَّه |
| L14 | «تغيير صلاحية» في `security_events` وفي التدقيق معاً = حقيقتان | تغيير صلاحية الشركة في `audit_events`؛ `security_events` للحساب والمجموعة |
| L15 | فشل دائم للختم أو للطابور يمر بصمت | سجل `error` بحدث ثابت: `outbox_dead`, `job_failed` |
| L16 | `companies.write_mode` والمزامنة و`device_sequences` | مع R4–R7 وR9؛ لا عمود بلا مستعمل |
| L17 | أسماء الرموز في R2-03 (`SESSION_EXPIRED`...) وفي R3-2 أسماء قائمة (`SIGN_IN_REQUIRED`...) | تبقى القائمة؛ لا اسمين لمعنى واحد |
| L18 | F13: الخادم الذي يشغله الفحص الذاتي معزول على القرص دائماً، فنوعه لا يقول شيئاً عن الحقيقي | دالة الخادم نفسها `createPersistenceAdapter` بالبيئة المفحوصة، بلا شبكة، و`mode` منها |

## 6. التراجع
إضافة فقط وغير موصولة بالنظام الحالي: `git revert` للـcommits، وقاعدة v2 محلية تُبنى من جديد (`drop-dev`). F13/F14 مستقلتان.
