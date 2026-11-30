# المواصفة المعمارية لمحرك المواعيد والخدمات الاحترافي Pro (`Pro Appointments Engine`)

- **المرحلة:** `PHASE 15` (`STEP 68` – `STEP 70`)
- **الخطوة الحالية:** `STEP 68 — Design Only STOP Gate` *(تصميم معماري فقط — صفر تعديل على الكود أو قواعد البيانات)*
- **القطاعات المستهدفة:** التجميل والمكياج، التصوير الفوتوغرافي، التصميم والخدمات الرقمية، الدروس الخصوصية والاستشارات، وأي مشروع خدمي يعمل بنظام الحجز المسبق.
- **المرجع الإلزامي:** `REMEDIATION_PROTOCOL.md` + `docs/PRO_MASTER_EXECUTION_PLAN.md`
- **الدقة المالية:** 3 خانات عشرية للدينار الليبي (`0.001 د.ل` عبر `src/core/money.js` / `roundLYD`).
- **فئة الأداء:** `Tier S` (أقل من 1,000 مستخدم، خطة مجانية، فهارس مركّبة خفيفة بدون فهارس زائدة).

---

## 1. الأهداف ونطاق المحرك
يوفّر محرك المواعيد والخدمات Pro نظام حجز احترافي مدمج بالكامل داخل منصة **مشروعي من بيتي v5** دون الحاجة لتطبيقات خارجية:
1. **منع التضارب الذري (`Overlap Guard`)** على مستوى مقدّم الخدمة (`staff_id`) أو المشروع الفردي (`project_id`) حتى تحت الطلبات المتزامنة.
2. **إدارة ساعات العمل وأيام الإجازة ووقت الراحة (`Buffer`)** بين المواعيد تلقائياً.
3. **الربط المالي المحكم** مع الخزينة (`treasury.js`) وقنوات الدفع الليبية (نقدي، سداد، موبي كاش، تحويل مصرفي) لعربون الحجز، الإتمام والفوترة، أو ردّ/احتفاظ العربون عند الإلغاء.
4. **الربط بـ CRM وتذكير واتساب الفوري** عبر تطبيع رقم الهاتف الليبي (`normalizeLibyanPhone`) وتوليد رابط تذكير جاهز مع توثيق وقت الإرسال (`reminder_sent_at`).
5. **حجز عام آمن من المتجر المستقل (`/store/:slug`)** يعرض الفترات الزمنية المتاحة فقط دون تسريب أي بيانات أو مواعيد عملاء آخرين.

---

## 2. قاموس البيانات الموحد (State Schema)

### 2.1 إعدادات المواعيد (`state.appointmentSettings`)
```json
{
  "enabled": true,
  "publicBookingEnabled": true,
  "timezone": "Africa/Tripoli",
  "slotStepMinutes": 30,
  "defaultDurationMinutes": 60,
  "bufferMinutes": 15,
  "minAdvanceMinutes": 60,
  "maxAdvanceDays": 60,
  "requireDeposit": false,
  "defaultDepositPercent": 25,
  "workingDays": [0, 1, 2, 3, 4, 6],
  "workingHours": {
    "start": "09:00",
    "end": "20:00"
  },
  "blockedDates": ["2026-03-30"]
}
```
> ملاحظة: `workingDays` تستخدم ترقيم JavaScript (`0 = الأحد` ... `5 = الجمعة` إجازة افتراضية، `6 = السبت`).

### 2.2 سجل الموعد (`state.appointments[]`)
| الحقل | النوع | الوصف والقيود |
|---|---|---|
| `id` | `UUID` | معرّف فريد للموعد (معزول لكل مشروع) |
| `appointmentNo` | `string` | رقم مرجعي مقروء مثل `APT-101` |
| `customerName` | `string` | اسم العميل/العميلة (`2..100` حرف) |
| `customerPhone` | `string` | رقم هاتف ليبي مطبّع عبر `normalizeLibyanPhone` |
| `serviceId` | `UUID \| null` | معرّف الخدمة من `state.menuItems` (اختياري لخدمة مخصصة) |
| `serviceName` | `string` | لقطة ثابتة لاسم الخدمة وقت الحجز |
| `staffId` | `UUID \| null` | معرّف الموظف من `state.employees` (`null` للمشروع الفردي) |
| `staffName` | `string` | لقطة ثابتة لاسم مقدّم الخدمة |
| `startAt` | `ISO-8601` | وقت بداية الموعد (بتوقيت ليبيا/UTC قياسي) |
| `endAt` | `ISO-8601` | وقت نهاية الموعد (`endAt > startAt`) |
| `durationMinutes` | `integer` | المدة بالدقائق (`5..1440`) |
| `status` | `enum` | `pending` \| `confirmed` \| `in_progress` \| `completed` \| `cancelled` \| `no_show` |
| `price` | `number` | السعر الإجمالي بالدينار الليبي (`0.001`) |
| `deposit` | `number` | مبلغ العربون المدفوع (`0 <= deposit <= price`) |
| `paidAmount` | `number` | إجمالي المدفوع حتى الآن (العربون + التسويات) |
| `refundedDeposit` | `number` | مبلغ العربون المُسترد عند الإلغاء (إن وجد) |
| `paymentMethod` | `string` | قناة الدفع الليبية (`cash`, `sadad`, `mobicash`, `bank_transfer`, ...) |
| `source` | `enum` | `merchant` (من لوحة التاجر) \| `storefront` (من المتجر العام) |
| `linkedInvoiceId` | `UUID \| null` | معرّف الفاتورة الصادرة عند إتمام الموعد (لمنع التكرار) |
| `notes` | `string` | ملاحظات الخدمة أو تفاصيل العميل (`<= 500` حرف) |
| `reminderSentAt` | `ISO \| null` | طابع زمني لآخر تذكير واتساب أُرسل |
| `createdAt` / `updatedAt` | `ISO-8601` | طوابع الإنشاء والتحديث |

---

## 3. مخطط قاعدة البيانات (`Migration 017`)

الملف المستهدف في `STEP 69`: `supabase/migrations/017_pro_appointments_engine.sql` *(بدون أي تعديل على `001`–`016`)*.

### 3.1 الجداول الجديدة والقيود
1. **`public.appointment_settings`**:
   - المفتاح الأساسي: `project_id UUID PRIMARY KEY REFERENCES public.projects(id) ON DELETE CASCADE`
   - الأعمدة: `enabled BOOLEAN NOT NULL DEFAULT true`, `public_booking_enabled BOOLEAN NOT NULL DEFAULT true`, `timezone TEXT NOT NULL DEFAULT 'Africa/Tripoli'`, `slot_step_minutes INTEGER NOT NULL DEFAULT 30 CHECK (slot_step_minutes BETWEEN 5 AND 240)`, `default_duration_minutes INTEGER NOT NULL DEFAULT 60 CHECK (default_duration_minutes BETWEEN 5 AND 1440)`, `buffer_minutes INTEGER NOT NULL DEFAULT 15 CHECK (buffer_minutes BETWEEN 0 AND 240)`, `working_days_json JSONB NOT NULL DEFAULT '[0,1,2,3,4,6]'::jsonb`, `working_hours_json JSONB NOT NULL DEFAULT '{"start":"09:00","end":"20:00"}'::jsonb`, `blocked_dates_json JSONB NOT NULL DEFAULT '[]'::jsonb`, `require_deposit BOOLEAN NOT NULL DEFAULT false`, `default_deposit_percent NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (default_deposit_percent BETWEEN 0 AND 100)`, `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`.
2. **`public.appointments`**:
   - المفتاح الأساسي: `id UUID PRIMARY KEY`
   - المفاتيح والعلاقات: `project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE`, `service_id UUID NULL`, `staff_id UUID NULL`, `linked_invoice_id UUID NULL`.
   - قيود التكامل:
     - `CHECK (end_at > start_at)`
     - `CHECK (duration_minutes BETWEEN 5 AND 1440)`
     - `CHECK (status IN ('pending', 'confirmed', 'in_progress', 'completed', 'cancelled', 'no_show'))`
     - `CHECK (price_lyd >= 0 AND deposit_lyd >= 0 AND deposit_lyd <= price_lyd AND paid_lyd >= 0 AND refunded_deposit_lyd >= 0)`
     - `CHECK (source IN ('merchant', 'storefront'))`
   - فهارس `Tier S`:
     - `idx_appointments_project_start ON public.appointments (project_id, start_at)`
     - `idx_appointments_project_staff_window ON public.appointments (project_id, staff_id, start_at, end_at) WHERE status IN ('pending', 'confirmed', 'in_progress')`
     - `idx_appointments_project_status ON public.appointments (project_id, status)`

### 3.2 الأمان (`RLS`) والحفظ الذري (`RPC`)
- تفعيل `ENABLE ROW LEVEL SECURITY` على الجدولين مع سياسات عزل صارمة تستخدم **`(SELECT auth.uid())`** (نمط InitPlan المعتمد في `010` و`016`).
- إنشاء الدالة الذرية **`public.save_tenant_appointments_atomic(p_project_id UUID, p_settings JSONB, p_appointments JSONB)`**:
  - مقيدة بـ `REVOKE ALL FROM PUBLIC, anon, authenticated` و`GRANT EXECUTE ... TO service_role` فقط.
  - تبدأ بقفل معاملاتي `PERFORM pg_advisory_xact_lock(hashtext('appointments:' || p_project_id::text))` لمنع التضارب المتزامن.
  - تتحقق من ملكية `project_id` وترفض أي سجل بمشروع مخالف (`TENANT_ISOLATION_VIOLATION`).

---

## 4. خوارزمية منع تضارب الأوقات (`Overlap Guard`)

### 4.1 قاعدة التداخل الرياضية
لكل موعد جديد (أو مُعاد جدولته) بفاصل زمني `[newStart, newEnd)` مع مدة راحة `bufferMs = bufferMinutes * 60_000`:
- يُعتبر الموعد القائم `existing` متضارباً إذا تحققت الشروط الأربعة معاً:
  1. `existing.id !== excludeAppointmentId` (عند التعديل أو إعادة الجدولة).
  2. `existing.status` ضمن الحالات الحاجزة للوقت: `['pending', 'confirmed', 'in_progress']`.
  3. **نطاق المورد:**
     - إذا كان للموعد الجديد `staffId` محدد: يتضارب مع أي موعد قائم له نفس `staffId` **أو** موعد على مستوى المشروع كله (`existing.staffId === null`).
     - إذا كان `staffId === null` (مشروع منزلي/فردي بدون طاقم): يتضارب مع أي موعد قائم داخل نفس `project_id`.
  4. **شرط التقاطع مع الفاصل (`Buffer`):**
     ```js
     newStartMs < (existingEndMs + bufferMs) && (newEndMs + bufferMs) > existingStartMs
     ```
- عند اكتشاف أي تضارب يُرفض الطلب فوراً برمز HTTP **`409 Conflict`** وكود **`APPOINTMENT_CONFLICT`** مع إرجاع وقت الموعد المتعارض للتاجر فقط (وبدون كشف تفاصيل العميل الآخر في المسار العام).

### 4.2 التحقق من ساعات العمل وأيام الإجازة
- تتحقق الدالة `validateWorkingWindow(settings, startAt, endAt)` من:
  - أن اليوم ضمن `workingDays` وليس ضمن `blockedDates`.
  - أن وقت البداية والنهاية يقعان ضمن `workingHours.start .. workingHours.end`.
  - يمكن للمالك تجاوز ساعات العمل صراحةً بتمرير `allowOutsideHours: true` من لوحة التحكم، بينما يُمنع التجاوز نهائياً في الحجز العام `/store/:slug`.

### 4.3 توليد الفترات المتاحة (`computeAvailableSlots`)
- لليوم المطلوب `YYYY-MM-DD` ومدة الخدمة `durationMinutes`:
  - تولّد الخوارزمية نقاط البداية المتتالية بخطوة `slotStepMinutes` داخل ساعات العمل.
  - تستبعد كل فترة تتقاطع مع موعد نشط وفق قاعدة `Overlap Guard` أعلاه، وتستبعد الأوقات التي تقل عن `now + minAdvanceMinutes`.
  - تعيد قائمة مصفوفة نظيفة `[{ startAt, endAt, label }]` بدون أي بيانات حساسة.

---

## 5. دورة حياة الموعد والربط المالي وCRM

```text
[pending] ──(تأكيد)──► [confirmed] ──(بدء الخدمة)──► [in_progress] ──(إتمام + فوترة)──► [completed]
    │                       │
    ├──(إلغاء)──► [cancelled] (اختياري: رد العربون أو الاحتفاظ به)
    └──(لم يحضر)► [no_show]   (الاحتفاظ بالعربون كتعويض)
```

1. **تسجيل العربون عند الحجز أو التأكيد:**
   - إذا كان `deposit > 0`: يُضاف قيد تحصيل في `state.payments` (مربوط بـ `appointmentId`) على القناة المحددة (`normalizePaymentAccount(paymentMethod)`), وتُحدّث `paidAmount = roundLYD(deposit)`.
2. **إتمام الموعد (`completeAppointment`):**
   - إذا كان `linkedInvoiceId` فارغاً: تُنشأ فاتورة خدمة واحدة في `state.invoices` بقيمة `price` مع تسجيل المبلغ المدفوع مسبقاً، ويُحصّل المتبقي (`price - paidAmount`) تلقائياً عند التمرير `collectRemaining: true`.
   - حماية من تكرار الفوترة: محاولة إتمام موعد مُتمّ مسبقاً تُرجع الحالة الحالية بأمان دون إنشاء فاتورة ثانية.
3. **الإلغاء (`cancelled`) و`no_show`:**
   - عند `cancelled` مع `refundDeposit: true`: يُسجل قيد ردّ نقدي سلبي/استرجاع في `state.payments` بقيمة `min(refundAmount, paidAmount)` وتُحدّث `refundedDeposit` بدقة `0.001` د.ل؛ ويُحرر الوقت فوراً في التقويم.
   - عند `no_show`: يُحرر الوقت دون رد العربون افتراضياً، مع تسجيل حالة العميل في `auditLog` وCRM.
4. **تذكير واتساب والربط بـ CRM:**
   - دالة `buildAppointmentWhatsAppReminder(appointment, storeName)` تبني رابط `https://wa.me/218...` برسالة عربية مهذبة تحتوي اسم الخدمة والتاريخ والوقت والموقع.
   - تحديث `reminderSentAt` عند نقر التاجر لتجنب تكرار الإرسال.

---

## 6. تصميم مسارات الـ API (للتنفيذ في `STEP 69`)

| المسار | الطريقة | الصلاحية | الوظيفة |
|---|---|---|---|
| `/api/appointments/settings` | `GET` / `PUT` | تاجر / مالك | قراءة وتحديث ساعات العمل والإجازات ومدة الفاصل |
| `/api/appointments` | `GET` | تاجر | جلب المواعيد مفلترة بـ `from`, `to`, `staffId`, `status` |
| `/api/appointments/slots` | `GET` | تاجر | حساب الأوقات المتاحة ليوم وخدمة وموظف محدد |
| `/api/appointments` | `POST` | تاجر | إنشاء موعد جديد مع `Overlap Guard` وتسجيل العربون |
| `/api/appointments/:id` | `PATCH` | تاجر | تعديل تفاصيل/ملاحظات الموعد |
| `/api/appointments/:id/reschedule` | `POST` | تاجر | إعادة جدولة الموعد مع فحص التضارب والفاصل |
| `/api/appointments/:id/status` | `POST` | تاجر | تغيير الحالة (`confirmed`, `in_progress`, `completed`, `cancelled`, `no_show`) مع التسوية المالية |
| `/api/appointments/:id/reminder` | `POST` | تاجر | توليد رابط تذكير واتساب وتوثيق `reminderSentAt` |
| `/api/public/store/:slug/slots` | `GET` | عام | إرجاع الفترات المتاحة فقط (صفر تسريب لبيانات العملاء) |
| `/api/public/store/:slug/appointment` | `POST` | عام | طلب حجز موعد عام (Rate Limit + `Idempotency-Key` + `Overlap Guard`) |

---

## 7. مصفوفة اختبارات القبول والانحدار (`STEP 69` & `STEP 70`)
1. **منع التضارب التام والمتداخل (`Overlap Guard`):** رفض موعد يبدأ داخل موعد قائم أو داخل مدة الفاصل (`bufferMinutes`) بـ `409 APPOINTMENT_CONFLICT`.
2. **تعدد الموظفين:** السماح بموعدين في نفس الوقت لموظفين مختلفين (`staffA` و`staffB`)، ومنع تداخل موعدين لنفس الموظف.
3. **التزامن (`Concurrency`):** إرسال طلبي حجز متزامنين لنفس الوقت بالمللي ثانية -> نجاح واحد فقط وفشل الآخر بـ `409`.
4. **إعادة الجدولة والإلغاء:** إلغاء موعد يحرر فترته فوراً للحجز الجديد؛ إعادة الجدولة تستثني الموعد نفسه من التضارب.
5. **الدقة المالية والعربون:** عربون `35.250` د.ل + متبقي `64.750` د.ل = `100.000` د.ل في الفاتورة والخزينة، مع منع تكرار الفاتورة عند إعادة الإتمام، ورد العربون بدقة عند الإلغاء.
6. **عزل المستأجرين والخصوصية العامة:** `/api/public/store/:slug/slots` لا يكشف أسماء أو أرقام هواتف أو ملاحظات العملاء الآخرين إطلاقاً.
7. **التوافق العكسي وتسلسل Migrations:** بقاء جميع الاختبارات السابقة (`95 / 95`) ناجحة بالكامل وتحديث `EXPECTED_MIGRATIONS` إلى `001`–`017`.

---

## 8. تأكيد الامتثال لبروتوكول `STEP 68`
- **نوع الخطوة:** `Design Only — STOP Gate`.
- **التعديلات على الكود أو قاعدة البيانات:** **صفر** (`0` ملفات `.js` / `.html` / `.sql` معدّلة).
- **الحالة:** بانتظار موافقة المالك الصريحة للانتقال إلى **`STEP 69`** (التنفيذ الفعلي لـ `Migration 017` + `src/core/appointments.js` + `server/index.js` + `server/storage.js`).
