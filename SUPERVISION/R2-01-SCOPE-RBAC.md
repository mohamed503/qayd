# R2-01 — نموذج الشركات والفروع والصلاحيات (تصميم فقط)

**الحالة:** **معتمدة من المالك 2026-12-01** (Q1–Q4 بالتوصيات، و4 إضافات بعد مقارنة الأنظمة الكبيرة) · بلا كود ولا Migration.
**الأساس:** `MASTER §2.2، §2.4، §2.5، المرحلة 4` · `PLAN-REVIEW §5–§8` · `RESERVATIONS-SPEC §5–§7` · `ADR-0001`.
**خارج هذه الدفعة:** المخزون والحجوزات (R2-02)، غلاف العمليات وidempotency وoutbox (R2-03)، المحاسبة ومصفوفة الموافقات (R2-04)، تجربة التقسيم وباقي الشاشات (R2-05)، Threat Model الكامل (R2-06).

## 1. الواقع المقاس الذي يحكم التصميم
| # | النتيجة | الدليل (قراءة، لم يُشغَّل) |
|---|---|---|
| F35 (P0) | من لا عضوية له يُعطى شركة من `default_project_id` ثم من `user_metadata.tenantId`، ودوره الافتراضي **owner**. و`user_metadata` يعدّله المستخدم نفسه في Supabase Auth. وحذف صف العضوية وحده لا يسحب الوصول | `supabase-auth.js:110-126` |
| F36 (P0) | في Supabase: ‏manager وaccountant يصبحان `staff`، والموظف يُنشأ `staff` مهما اختير، و`permissions_json` لا تُقرأ للجلسة ⇒ منح الصلاحية **وسحبها** بلا أثر على فحص الخادم | `supabase-auth.js:104,115,294` · `rbac.js:220-247` |
| F37 (P1) | المستخدم متعدد الشركات يدخل `memberships[0]` بلا ترتيب: شركة غير محددة | `supabase-auth.js:104,109` |
| F38 (P0) | 52 مفتاحاً أجنبياً `ON DELETE CASCADE` من `projects`: حذف المشروع يحذف ما يتبعه، ومنه سجلات مالية | حصر `001–023` |
| F39 (P1) | المالك يضع كلمة مرور الموظف ويعرفها، والبريد الموجود لا يُضاف لشركة ثانية | `index.js:1142` · `supabase-auth.js:298` |
| ملكية بقيمتين | `projects.owner_id` و`project_members.role='owner'` | `001`، `006:12` |
| صلاحيات بقيمتين | القوائم الافتراضية مكتوبة في `rbac.js` وفي SQL ‏`019` | قراءة |
| RLS غير فاعل للخادم | الخادم يتصل بـ `service_role` الذي يتجاوز RLS؛ الـ216 سياسة لا تحمي مساره | `storage.js:453` |
| لا نطاق | الصلاحية على مستوى المشروع فقط: من يبيع في فرع يبيع في كل الفروع | `019`، `rbac.js` |

## 2. القرارات
| # | القرار | لماذا، والبديل المرفوض |
|---|---|---|
| D1 | **المشروع الحالي = شركة.** `company.id = project.id` | له دفتر ومخزون واشتراك مستقل. اعتباره مجموعة يفرض تقسيم دفاتر قائمة |
| D2 | كل شركة تتبع مجموعة واحدة **دائماً** (`group_id NOT NULL`)، تُنشأ تلقائياً وتبقى مخفية حتى الشركة الثانية | قيمة فارغة = مساران في كل استعلام |
| D3 | `company_id` في **كل** صف أعمال، وكل ربط مفتاح مركّب `(company_id, x_id)` | الخلط بين شركتين مستحيل بنيوياً لا بالفحص |
| D4 | حساب مستخدم واحد؛ عضوية مستقلة لكل شركة؛ الجلسة **غير مربوطة بشركة** | تبويبان لشركتين لا يتداخلان، وإيقاف عضوية لا يمس الأخرى |
| D5 | الشركة في المسار: `/api/v2/companies/{companyId}/…`، لا من الجسم ولا من ملف المستخدم ولا من metadata | يغلق F35 وF37 |
| D6 | الدور يُمنح **بنطاق**؛ أعمدة نطاق حقيقية بمفاتيح أجنبية، لا `scope_type/scope_id` | المفتاح متعدد الأشكال لا تحميه القاعدة |
| D7 | مصدر الصلاحيات **القاعدة** وحدها؛ `permissions_json` والقوائم المكررة تُلغى | قيمة واحدة للحقيقة |
| D8 | الملكية = منح دور `owner` بنطاق الشركة؛ `owner_id` يُلغى. مالك واحد فعّال على الأقل دائماً | كما سبق |
| D9 | عضوية المجموعة لا تعطي أي وصول لشركة. منح المجموعة **يسمّي كل شركة**؛ والشركة الجديدة لا تظهر تلقائياً | `MASTER 2.2` |
| D10 | RLS = حد الشركة فقط. الفرع والمخزن في طبقة أوامر وقراءة واحدة داخل القاعدة | حد الشركة مساواة رخيصة تخدم الفهرس. أما الفرع فليس 1:1 مع الجدول (كاشير يرجع فاتورة فرع آخر) |
| D11 | لا `CASCADE` من الشركة: `RESTRICT` في كل مكان. الشركة تُؤرشف ولا تُحذف | يغلق F38 |
| D12 | نقطة البيع (درج ونقد) ≠ الجهاز (عتاد ومفتاح)، وبينهما إسناد مؤرّخ | نقل الجهاز لا يغيّر تاريخ نقطة البيع (`2.4`) |
| D13 | النشاط بُعد على العمليات، وعلاقته بالفرع متعددة | فرع يبيع ملابس وأحذية. `Activities→Branches` شجرياً يكرر الفرع |
| D14 | هوية المستخدم في جدولنا، ومزود الدخول مجرد ربط `(provider, subject)`؛ لا FK إلى `auth.users` | ‏PostgreSQL قياسي بلا ارتباط بمزود (`PLAN-REVIEW §8.2`) |

## 3. ERD
```mermaid
erDiagram
  company_groups ||--|{ companies : owns
  companies ||--|{ activities : has
  companies ||--|{ branches : has
  branches ||--|{ warehouses : "home of"
  branches ||--o{ branch_warehouses : "served by"
  warehouses ||--o{ branch_warehouses : serves
  branches ||--o{ branch_activities : runs
  activities ||--o{ branch_activities : in
  branches ||--o{ pos_registers : has
  companies ||--o{ devices : enrolls
  devices ||--o{ device_assignments : history
  pos_registers ||--o{ device_assignments : history
  companies ||--o{ storefronts : publishes
  users ||--|{ user_identities : "signs in by"
  users ||--o{ sessions : opens
  users ||--o{ company_memberships : joins
  companies ||--|{ company_memberships : has
  company_memberships ||--o{ role_grants : receives
  company_memberships ||--o{ permission_exceptions : receives
  roles ||--o{ role_grants : "granted as"
  roles ||--|{ role_permissions : contains
  roles ||--o{ role_limits : caps
  permissions ||--o{ role_permissions : in
  users ||--o{ group_memberships : joins
  company_groups ||--o{ group_memberships : has
  group_memberships ||--o{ group_grants : "per company"
```

## 4. الجداول والقيود
كل جدول شركة: `UNIQUE (company_id, id)`، و`company_id` غير قابل للتعديل، والوقت من الخادم. المعرّف UUIDv7 يولّده التطبيق أو الجهاز. **PK الجداول الضخمة يبدأ بـ`company_id`، ولا تقسيم عند الإطلاق (R2-05 §4)**؛ جداول هذه الدفعة صغيرة (≈75 ألف منح لعشرة آلاف شركة).

### الهيكل
| الجدول | أعمدة جوهرية | قيود |
|---|---|---|
| `company_groups` | `name, status` | — |
| `companies` | `group_id, name, status, base_currency, timezone` | `status ∈ active, read_only, suspended, archived`؛ الانتقالات بأمر فقط. نقل المجموعة بأمر يقبله الطرفان ويُنهي منح المجموعة القديمة، ويُكتب في التدقيق |
| `activities` | `company_id, code, sector_key, status` | `UNIQUE (company_id, lower(code))` |
| `branches` | `company_id, code, name, status, is_default` | افتراضي واحد (فهرس جزئي)؛ لا تعطيل مع وردية مفتوحة أو رصيد أو حجز مفتوح |
| `branch_activities` | `company_id, branch_id, activity_id` | PK ثلاثي، FK مركّبان |
| `warehouses` | `company_id, home_branch_id, code, kind, status` | `kind ∈ sales, central, transit, quarantine, damaged`؛ `home_branch` = العهدة فقط؛ لا يتغير مع مستند أو حجز أو جرد أو تحويل مفتوح (أمر بقفل المخزن) |
| `branch_warehouses` | `company_id, branch_id, warehouse_id, priority` | الصف = الفرع **يبيع** من المخزن (ومنه مخزنه)؛ البيع من `sales/central` فقط |
| `pos_registers` | `company_id, branch_id, default_warehouse_id, code, status` | FK ‏`(company_id, branch_id, default_warehouse_id)` ← `branch_warehouses` |
| `devices` | `company_id, public_key, status, offline_until` | المخزّن `pending, active, suspended, revoked`؛ أما Offline Authorized وRenewal Required **فمشتقّتان** من `offline_until`. تسجيل مستقل لكل شركة على الجهاز نفسه |
| `device_assignments` | `company_id, device_id, register_id, epoch, started_at, ended_at` | مفتوح واحد لكل جهاز ولكل نقطة بيع (فهرسان جزئيان)؛ لا إغلاق مع Outbox معلّق إلا بتسوية إدارية مسجلة |
| `storefronts`, `storefront_warehouses` | `company_id, slug, branch_id, status` | `slug` فريد على المنصة؛ المتجر العام يرى المتاح من مخازنه فقط |
| `customer_branches` | `company_id, customer_id, branch_id` | اختياري: بلا صفوف = الزبون لكل الفروع؛ بصفوف = يُرى في فروعها ولمن نطاقه الشركة. حصر رؤية فقط: الدين والسجل واحد. FK للزبون يُضاف مع جدوله |

### الهوية
| الجدول | أعمدة جوهرية | قيود |
|---|---|---|
| `users` | `display_name, status` | بلا دور وبلا شركة افتراضية |
| `user_identities` | `user_id, provider, subject, verified_at` | `UNIQUE (provider, subject)` |
| `sessions` | `user_id, token_hash, created_at, last_seen_at, expires_at, revoked_at, reauth_at` | الرمز لا يُخزَّن؛ إبطال فوري |
| `invitations` | `company_id, contact, role_grants_draft, token_hash, expires_at, invited_by, used_at` | مرة واحدة، 72 ساعة، ومربوطة بالبريد/الهاتف الموثّق. المدعو يضع كلمة مروره؛ وصاحب الحساب الموجود يقبل فقط (يغلق F39). صلاحية الداعي تُفحص عند الإرسال **وعند القبول** |
| `company_memberships` | `company_id, user_id, status, ended_at` | `UNIQUE (company_id, user_id)`؛ `active, suspended, ended`؛ لا تُحذف (التدقيق يشير إليها) |
| `group_memberships` | `group_id, user_id, status` | مستقلة تماماً |
| `platform_admins` | كما هو، خارج الشركات | ‏`OR is_platform_admin()` يُزال من بيانات الشركات. الدعم عبر `support_access_grants`: يوافق عليه المالك، مؤقت، قراءة فقط، ومسجل |

### الصلاحيات
| الجدول | أعمدة جوهرية | قيود |
|---|---|---|
| `permissions` | `key, finest_scope, risk, owner_only` | بذور Migration؛ التطبيق يفشل عند الإقلاع إن استعمل مفتاحاً غير موجود |
| `roles` | `company_id NULL, key, name, is_system` | NULL = قالب نظام للقراءة فقط؛ التخصيص نسخة تملكها الشركة |
| `role_permissions` | `role_id, permission_key` | — |
| `role_limits` | `role_id, limit_key, value, currency` | خصم%، سقف رد، فرق صندوق، تمديد حجز |
| `role_grants` | `company_id, membership_id, role_id, branch_id?, warehouse_id?, register_id?, activity_id?, granted_by, expires_at?, revoked_at?` | `num_nonnulls(branch, warehouse, register) ≤ 1`؛ FK مركّب لكل بُعد؛ `UNIQUE NULLS NOT DISTINCT` للحي؛ الدور قالب أو من الشركة نفسها (trigger) |
| `permission_exceptions` | كالمنح + `permission_key, effect, reason, expires_at` | `allow` يتطلب سبباً وانتهاءً؛ `deny` قد يدوم. لا `allow` لمفتاح `owner_only` |
| `sod_rules` | `permission_a, permission_b, level` | `same_document` (وقت الأمر) أو `same_user` (وقت المنح) |
| `group_grants` | `group_membership_id, company_id, permission_key` | الشركة ضمن المجموعة نفسها؛ مفاتيح قراءة تقارير فقط |

## 5. معنى النطاق
`NULL` في كل أبعاد المكان = الشركة كلها. `activity_id` **و** المكان معاً تقاطع.

| المنح على | يغطي |
|---|---|
| شركة | كل ما فيها |
| فرع | نقاط بيعه، والمخازن التي `home_branch` لها هو. المخزن الذي يخدمه فقط: رؤية رصيد وبيع منه، لا جرد ولا تسوية ولا تحويل |
| مخزن | حركاته وأرصدته فقط |
| نقطة بيع | البيع والوردية عليها |
| نشاط | العملية التي **كل** سطورها منه |

**القرار:**
`سماح = عضوية active ∧ حالة الشركة تسمح ∧ (منح حي دوره يحوي المفتاح ويغطي الهدف، أو allow حي يغطيه) ∧ لا deny حي يغطيه`
- **المنع يغلب**، والمجهول مرفوض. هدف على مستوى الشركة (دليل الحسابات) يتطلب منحاً بلا نطاق.
- `finest_scope`: منح دور بنطاق أضيق مما يقبله أحد مفاتيحه **يُرفض** مع تسمية المفاتيح؛ لا إسقاط صامت. وتعديل دور يعيد فحص منحه القائمة.
- السقف الفعّال = أعلى سقف بين المنح التي تغطي الهدف وتحوي المفتاح.
- القوائم: `scope_set(permission)` تعيد «الكل» أو قوائم معرّفات، وتدخل الاستعلام نفسه (لا تصفية بعد الجلب).
- `read_only` (اشتراك منتهٍ): قراءة وتصدير وإغلاق وردية قائمة. `suspended`: تصدير المالك فقط.

**منع التصعيد:** لا تمنح إلا ما تملكه وبنطاقك أو أضيق · لا تعدّل منحك · `owner` يمنحه مالك بإعادة مصادقة وقبول الطرف الآخر · آخر مالك محمي بقفل صف الشركة و`CONSTRAINT TRIGGER` مؤجل.

## 6. مسار الطلب وRLS
1. رمز الجلسة ← `sessions` ← المستخدم. الشركة من المسار، والفرع/نقطة البيع من الهدف المطلوب، والجهاز من توقيعه.
2. استعلام واحد: عضوية + منح + استثناءات. **بلا cache بين الطلبات**: السحب يسري في الطلب التالي ولا إبطال يُنسى.
3. دور اتصال `qayd_app` بلا `BYPASSRLS` وليس مالك الجداول، و`FORCE ROW LEVEL SECURITY`. في كل معاملة: `SET LOCAL app.user_id, app.company_id` (يناسب transaction pooling).
4. السياسة الموحدة: `company_id = (SELECT app.company_id())`؛ بلا سياق ⇒ NULL ⇒ صفر صفوف.
5. لا كتابة مباشرة لـ `qayd_app` على المال والمخزون والصلاحيات: دوال أوامر فقط، **تعيد فحص العضوية والصلاحية داخل المعاملة** (و`FOR SHARE` على العضوية للاعتماد وإدارة الصلاحيات).
6. `service_role` لا يُستعمل في مسار الطلبات؛ الـMigrations والمهام بدورين منفصلين.

**تحسين معتمد (R2-06 §6):** السياق موقّع عبر `app.begin_context` بدل `SET LOCAL` المباشر. **خطر متبقٍ معلن:** من يسيطر على عملية الخادم يستطيع استعمال الجلسات الحية. RLS هنا ضد خطأ استعلام منسي لا ضد خادم مخترق، ويُعالج الباقي في R2-06.

## 7. مفاتيح الصلاحيات
الـ43 الحالية تبقى بأسمائها، وتُضاف إليها:
- **شركة:** `company.manage, company.export, warehouses.manage, registers.manage, devices.approve, devices.transfer, members.invite, members.suspend, roles.manage`. (`rbac.manage` يتوزع على الثلاثة الأخيرة ثم يُلغى.)
- **قراءات ناقصة:** `branches.view, invoices.view, pos.view, audit.view` (الآن `inventory.view` يفتح قراءة الفروع: `index.js:2122`).
- **أُضيفت لاحقاً:** `stock.lot_override` (R2-02) · `accounting.rules.manage, templates.apply, capabilities.manage` (R2-04B) · صلاحيات R2-04 §9، وR2-04B §5.1، وR2-04C §7 و§9.5.
- **حجوزات (`SPEC §7`):** `reservations.view, .create, .extend, .release, .handover, .record_collection, .settle, .write_off`.
- **مجموعة:** `group.reports.view, group.companies.create, group.members.manage`؛ ومُنشئ الشركة يصبح مالكها بمنح صريح في المعاملة نفسها.

**قوالب:** مالك، مدير شركة، مدير فرع، محاسب، كاشير، أمين مخزن، مسؤول حجوزات، مسوّي توصيل.
**SoD افتراضي:** `reservations.record_collection × settle` (نفس المستند ونفس المستخدم) · `transfers.create × approve` · `audit.count × approve` · `expenses.create × journal.post` (نفس المستند).

## 8. ملكية البيانات
| المستوى | الكيانات |
|---|---|
| منصة | المستخدم، الجلسة، قوالب الأدوار، مصادر أسعار العملات الخام |
| مجموعة | عضويات المجموعة، قوالب دليل تُنسخ ولا تُشارك، تجميعات قراءة (R11) |
| شركة | الكتالوج والمتغيرات، الزبائن، الموردون، الدفاتر والفترات والضرائب، أسعار معتمدة، سياسات الحجز |
| فرع / نشاط | قوائم أسعار، مستندات بيع، أبعاد القيد |
| مخزن | أرصدة، محجوز، حركات، جرد |
| نقطة بيع / جهاز | ورديات ونقد / حصص وحزم Offline |

لا كتالوج ولا زبائن مشتركين بين الشركات؛ التعامل بينها عبر R8 فقط.

## 9. الاستعلامات والفهارس
| الشاشة / العملية | الاستعلام | الفهرس | الترقيم والحد | الطزاجة |
|---|---|---|---|---|
| كل طلب: الجلسة | بـ `token_hash` | `UNIQUE (token_hash)` | 1 | فوري |
| كل طلب: الصلاحية | منح واستثناءات العضوية | `UNIQUE (company_id, user_id)`؛ `(company_id, membership_id)` جزئي للحي في الجدولين | حد أعمال 50 منحاً حياً للعضو | فوري |
| مبدّل الشركات | عضوياتي الفعالة | `company_memberships (user_id, company_id) WHERE status='active'` | keyset، 50 | فوري |
| الأعضاء | حسب الشركة والحالة | `(company_id, status, id)` | keyset، 100 | فوري |
| عضو ← منح | منحه | أعلاه | 50 | فوري |
| «من يملك هذا الدور؟» | حسب الدور | `role_grants (company_id, role_id) WHERE revoked_at IS NULL` | keyset، 100 | فوري |
| فروع ومخازن ونقاط بيع | حسب الشركة | `UNIQUE (company_id, lower(code))` | keyset، 100 | فوري؛ ETag للواجهة |
| من يغطي فرعاً (قبل تعطيله) | منح بنطاقه | فهارس FK جزئية `WHERE branch_id IS NOT NULL` ومثيلاتها للمخزن ونقطة البيع والنشاط | keyset، 100 | فوري |
| زبائن فرع محصورون | حسب الفرع | PK ‏`(company_id, customer_id, branch_id)` + `(company_id, branch_id, customer_id)` | keyset، 100 | فوري |
| متجر عام | بـ `slug` | `UNIQUE (slug)` | 1 | دقائق للكتالوج، فوري للمتاح |
| دعوة | بـ `token_hash` | `UNIQUE (token_hash)` | 1 | فوري |

**ميزانية:** سياق الطلب (جلسة + صلاحية) رحلة قاعدة واحدة، p95 ≤ 5ms في القاعدة بحجم L. **هدف غير مقاس بعد**، يُثبت في R3 بـ `EXPLAIN (ANALYZE, BUFFERS)`.

## 10. ملاءمة الجداول الحالية (هذه الدفعة: 8 من 59)
| الجدول | الحكم | لماذا |
|---|---|---|
| `projects` | استبدال بـ `companies` + `storefronts` + سياسات | يخلط شركة ومتجراً وتوصيلاً ودفعاً؛ المعرّف يبقى |
| `project_members` | استبدال | بلا حالة ولا نطاق، وصلاحيات JSON |
| `user_profiles` | استبدال بـ `users` + `user_identities` | دور وشركة افتراضية خارج العضوية (F35) |
| `password_reset_tokens` | إبقاء، وربط بـ `users` | بصمة ومرة واحدة |
| `platform_admins` | إبقاء، وإزالة تجاوز RLS | عزل المنصة |
| `project_settings` | تفكيك في R4–R7 | تُحسم حقولها مع مجالاتها |
| `branches` | توسعة | المفاتيح المركبة سليمة |
| `warehouses` | توسعة: `home_branch_id`, `kind` + `branch_warehouses` | المخزن المركزي غير ممكن الآن |

## 11. ترحيل البيانات (dry-run في R3)
1. `company.id = project.id`، ومجموعة لكل شركة (لا تُدمج شركتان لأن مالكهما واحد؛ الدمج بطلب المالك).
2. `owner_id` ← منح `owner`. اختلافه عن `role='owner'` ⇒ **تقرير يوقف الشركة**، لا اختيار صامت.
3. الأدوار ← قوالب بنطاق الشركة (حفظ السلوك المقصود). كل مجموعة `permissions_json` مختلفة ← دور مخصص للشركة؛ لا تُختلق أسباب لاستثناءات.
4. ملف بـ `default_project_id` بلا عضوية ⇒ **لا وصول** ويُدرج في التقرير.
5. شركة بلا فرع/مخزن ⇒ افتراضيان، وربط `branch_warehouses`.
6. مطابقة: أعداد، بصمات، علاقات؛ ولكل عضو: صلاحيات `rbac.js` المقصودة = الجديدة، وكل فرق مبرر. (سلوك Supabase الحالي ليس مرجعاً بسبب F36.)

## 12. القبول (تُكتب اختباراتها في R3 على PostgreSQL حقيقي)
1. مستخدم بشركتين وتبويبين متزامنين: لا تسرب. 2. إيقاف عضوية لا يمس الأخرى، ويسري في الطلب التالي. 3. بلا عضوية، أو بـ metadata مزوّر ⇒ 403. 4. بلا `SET LOCAL` ⇒ صفر صفوف في كل جدول (فحص آلي لكل الجداول). 5. FK بصف شركة أخرى ⇒ خطأ قاعدة لكل علاقة. 6. كاشير فرع أ لا يبيع في ب ولا يرى قوائمه. 7. مخزن مخدوم: بيع نعم، جرد لا. 8. دور بنطاق أضيق من `finest_scope` ⇒ رفض. 9. deny يغلب منحين. 10. استثناء منتهٍ بلا أثر في اللحظة نفسها. 11. تصعيد ذاتي ونطاق أوسع ⇒ رفض. 12. مالكان يخرجان متزامنين ⇒ يبقى واحد. 13. عضو مجموعة بلا منح ⇒ صفر؛ وشركة جديدة لا تظهر له. 14. سباق سحب صلاحية مع اعتماد. 15. دعوة تُقبل مرتين متزامنتين ⇒ واحدة؛ وبعد سحب صلاحية الداعي ⇒ رفض. 16. حذف شركة ذات بيانات ⇒ رفض. 17. جهاز على نقطتي بيع ⇒ رفض؛ ونقل مع Outbox معلّق ⇒ رفض. 18. مدير المنصة بلا منح دعم ⇒ صفر. 19. كل مسار أعمال يعلن صلاحيته ونطاقه، ومسار بلا إعلان يُسقط الاختبار. 20. نقل الشركة بين مجموعتين يُنهي منح القديمة. 21. النطاق يُطبَّق على السطور والتقارير والتصدير والبحث والمجاميع، لا رأس المستند فقط. 22. زبون محصور بفرع لا يظهر في بحث فرع آخر ولا تصديره، ودينه لا ينقسم. 23. نقل مخزن متزامن مع فتح مستند عليه ⇒ واحد فقط ينجح.

## 13. قرارات المالك — **محسومة بالتوصيات 2026-12-01، لا يُعاد فتحها**
| # | السؤال | التوصية | أثر البديل |
|---|---|---|---|
| Q1 | الاشتراك على الشركة أم المجموعة؟ | **الشركة** (كما الآن)، والمجموعة دافع موحّد اختياري | على المجموعة: تأخر واحد يوقف كل الشركات |
| Q2 | SoD لمتجر شخص واحد؟ | إعداد صريح: `self_approval_logged` عند الإنشاء (اعتماد ذاتي بسبب ومسجل)، أو `enforced` ويتطلب شخصين مؤهلين | الفرض دائماً يوقف المتاجر الفردية |
| Q3 | سائق PostgreSQL (`pg`، مفتوح ومجاني) كأول تبعية خادم؟ | **نعم**: RLS فعلي ومعاملات قياسية بلا ارتباط بمزود | البقاء على REST: بتوقيع JWT لكل طلب؛ معاملة لكل استدعاء فقط، وارتباط بـ PostgREST ومفاتيح المزود |
| Q4 | زبائن الشركة مرئيون لكل فروعها؟ | **نعم** لمن يملك `customers.view` بأي نطاق، إلا المحصور عبر `customer_branches`؛ والفواتير بنطاقها | عزلهم بالفرع يكرر الزبون ويقسم دينه |

## 14. قيود على الدفعات التالية
- R2-02: `transit` هنا **نوع مخزن**، و`SPEC §5` يذكر أيضاً عمود `in_transit`: تُعتمد صورة واحدة. التوصية: المخزن، والكمية مشتقة.
- R2-03: كل أمر يحمل `(company_id, user_id, session_id, device_id?, register_id?)` في الغلاف والتدقيق، ومفتاح التكرار فريد ضمن الشركة.
- R2-04: `approval_policies` تعتمد مفاتيح ونطاق هذا الملف ولا تعرّف صلاحيات ثانية. وللفرع أن يقفل فترته قبل الشركة، ولا يفتح ما أقفلته (القفل الفعلي = الأبعد منهما).
