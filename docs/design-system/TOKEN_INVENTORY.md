# جرد CSS وTokens — Mashroui Min Beiti V5 (قيد — QAYD) — DS-01

**المرحلة:** DS-01 (جرد CSS وTokens وتصنيف الألوان المباشرة دون أي تعديل في الكود)  
**خط الأساس المعتمد:** `STEP 115D` (`docs/design-system/BASELINE.md`)  
**حالة تعديل CSS/HTML/JS:** لا يوجد أي تعديل (`0` ملفات تطبيقية معدّلة).

---

## 1. الجرد الكمي المحدّث للواجهات الأربع (STEP 115D)

> **اكتشاف مهم من الفحص المباشر:** من أصل `11` كتلة `<style>` في `frontend/index.html`، توجد **كتلتان فقط** داخل `<head>` (الأولى `#tw-offline-compiled` المولّدة آلياً، والثانية كتلة CSS التطبيق الرئيسية `L15–L750`)، بينما الكتل الـ **9** الأخرى (`L5072–L11767`) هي قوالب طباعة وتصدير داخل نصوص JavaScript (`Print-only`) ويجب عدم خلطها مع CSS الواجهة الحية.

| الملف | الحجم (حرف) | كتل `<style>` في `<head>` | كتل `<style>` في قوالب الطباعة (JS) | خصائص inline `style` | التوكنز الفريدة (إجمالي التعريفات) | ألوان Hex الفريدة (CSS) | قيم `border-radius` (HEAD) | تكرار `transition: all` |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `frontend/index.html` | 1,153,112 | 2 | 9 | 242 | 39 (212) | 124 | 26 | 0 |
| `frontend/admin.html` | 34,443 | 1 | 0 | 84 | 12 (12) | 19 | 3 | 0 |
| `frontend/landing.html` | 57,165 | 1 | 0 | 26 | 27 (54) | 34 | 15 | 0 |
| `frontend/storefront.html` | 25,152 | 1 | 0 | 22 | 12 (12) | 18 | 6 | 0 |

## 2. توكنز هوية «قيد — QAYD» المضافة (STEP 113–115D)

أُدرجت المتغيرات الجديدة الخاصة بهوية **«قيد — QAYD»** رسمياً في هذا الجرد لتغطيتها في `DS-03` و`DS-05` و`DS-06`:

| المتغير | الوظيفة المرصودة في الكود | عدد الاستخدامات في `index.html` | القيم عبر الثيمات/الأوضاع |
|---|---|---:|---|
| `--logo-sb-p` | اللون الأساسي لشعار «قيد — QAYD» المتكيّف في الشريط الجانبي | 5 | `t-emerald (default)/light`: `#F6F3EA` · `t-emerald/dark`: `#F6F3EA` · `t-violet/light`: `#5B3DF5` · `t-violet/dark`: `#F4F6FC` · `t-cloud/light`: `#0F1115` · `t-cloud/dark`: `#F8FAFC` |
| `--logo-sb-a` | اللون المميّز (Accent) لشعار «قيد — QAYD» المتكيّف في الشريط الجانبي | 3 | `t-emerald (default)/light`: `#C9A24A` · `t-emerald/dark`: `#D9B86A` · `t-violet/light`: `#10B981` · `t-violet/dark`: `#A594FF` · `t-cloud/light`: `#6366F1` · `t-cloud/dark`: `#818CF8` |
| `--mob-hdr-bg` | خلفية هيدر الجوال الجديد المتكيّفة مع الثيم والوضع | 1 | `t-emerald (default)/light`: `#06261C` · `t-emerald/dark`: `rgba(5, 19, 14, 0.94)` · `t-violet/light`: `rgba(242, 244, 252, 0.88)` · `t-violet/dark`: `rgba(15, 18, 30, 0.92)` · `t-cloud/light`: `rgba(235, 243, 250, 0.82)` · `t-cloud/dark`: `rgba(14, 18, 28, 0.88)` |

## 3. تدقيق التوكنز غير المستخدمة ومراجع `var()` غير المعرّفة

### أ. متغيرات معرّفة بـ `0` استخدام (`Unused Tokens`)
| الملف | المتغير | الملاحظة |
|---|---|---|
| `frontend/index.html` | `--bg-solid` | معرّف في `:root`/الوضع ولا يوجد له استدعاء `var(--bg-solid)` في الملف |
| `frontend/index.html` | `--flame` | معرّف في `:root`/الوضع ولا يوجد له استدعاء `var(--flame)` في الملف |
| `frontend/index.html` | `--flame-deep` | معرّف في `:root`/الوضع ولا يوجد له استدعاء `var(--flame-deep)` في الملف |
| `frontend/index.html` | `--hero-ink` | معرّف في `:root`/الوضع ولا يوجد له استدعاء `var(--hero-ink)` في الملف |
| `frontend/index.html` | `--logo-a` | معرّف في `:root`/الوضع ولا يوجد له استدعاء `var(--logo-a)` في الملف |
| `frontend/index.html` | `--logo-p` | معرّف في `:root`/الوضع ولا يوجد له استدعاء `var(--logo-p)` في الملف |
| `frontend/admin.html` | `--err` | معرّف في `:root`/الوضع ولا يوجد له استدعاء `var(--err)` في الملف |
| `frontend/admin.html` | `--indigo` | معرّف في `:root`/الوضع ولا يوجد له استدعاء `var(--indigo)` في الملف |
| `frontend/admin.html` | `--warn` | معرّف في `:root`/الوضع ولا يوجد له استدعاء `var(--warn)` في الملف |
| `frontend/landing.html` | `--accent-2` | معرّف في `:root`/الوضع ولا يوجد له استدعاء `var(--accent-2)` في الملف |
| `frontend/landing.html` | `--accent-deep` | معرّف في `:root`/الوضع ولا يوجد له استدعاء `var(--accent-deep)` في الملف |
| `frontend/landing.html` | `--surface-soft` | معرّف في `:root`/الوضع ولا يوجد له استدعاء `var(--surface-soft)` في الملف |

### ب. مراجع `var(--*)` غير معرّفة داخل نفس الملف
| الملف | المتغير المستدعى | عدد الاستدعاءات | الملاحظة |
|---|---|---:|---|
| `frontend/index.html` | `--accent-soft` | 5 | مستدعى عبر `var()` بدون تعريف صريح في `<style>` الملف (يعتمد على قيمة fallback إن وجدت) |
| `frontend/index.html` | `--bad` | 20 | مستدعى عبر `var()` بدون تعريف صريح في `<style>` الملف (يعتمد على قيمة fallback إن وجدت) |
| `frontend/index.html` | `--shadow` | 1 | مستدعى عبر `var()` بدون تعريف صريح في `<style>` الملف (يعتمد على قيمة fallback إن وجدت) |
| `frontend/index.html` | `--soft` | 2 | مستدعى عبر `var()` بدون تعريف صريح في `<style>` الملف (يعتمد على قيمة fallback إن وجدت) |
| `frontend/index.html` | `--surface-2` | 21 | مستدعى عبر `var()` بدون تعريف صريح في `<style>` الملف (يعتمد على قيمة fallback إن وجدت) |
| `frontend/index.html` | `--text` | 3 | مستدعى عبر `var()` بدون تعريف صريح في `<style>` الملف (يعتمد على قيمة fallback إن وجدت) |

## 4. الجدول الكامل لتوكنز CSS (`CSS Custom Properties`) في الملفات الأربع

إجمالي تعريفات التوكنز المستخرجة: **290** تعريفاً عبر الملفات الأربع.

| الاسم (Token) | القيمة (Value) | الملف | النطاق (Selector / Scope) | الثيم | الوضع | عدد الاستخدامات (`var()`) |
|---|---|---|---|---|---|---:|
| `--bg` | `#EFF8F5` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 20 |
| `--bg-solid` | `#EFF8F5` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 0 |
| `--surface` | `#FFFFFF` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 43 |
| `--surface-soft` | `#E4F3ED` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 69 |
| `--ink` | `#07291F` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 45 |
| `--ink-2` | `#244F42` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 11 |
| `--muted` | `#497165` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 501 |
| `--border` | `#D0E7DE` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 203 |
| `--accent` | `#065F46` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 177 |
| `--accent-ink` | `#FFFFFF` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 6 |
| `--flame` | `#065F46` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 0 |
| `--flame-deep` | `#044E3A` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 0 |
| `--flame-soft` | `#DCF5EC` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 21 |
| `--sunset` | `linear-gradient(155deg, #064E3B 0%, #022C22 100%)` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 5 |
| `--hero-ink` | `#FFFFFF` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 0 |
| `--sb-bg` | `#04392B` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 1 |
| `--sb-ink` | `#ECFDF5` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 3 |
| `--sb-muted` | `#99D5C0` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 1 |
| `--nav-bg` | `#04392B` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 1 |
| `--nav-ink` | `#99D5C0` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 1 |
| `--nav-active-bg` | `rgba(110, 231, 183, 0.22)` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 3 |
| `--nav-active-ink` | `#FFFFFF` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 3 |
| `--ok` | `#047857` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 75 |
| `--ok-bg` | `#D1FAE5` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 16 |
| `--warn` | `#B45309` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 37 |
| `--warn-bg` | `#FEF3C7` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 7 |
| `--err` | `#B91C1C` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 47 |
| `--err-bg` | `#FEE2E2` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 12 |
| `--card-shadow` | `0 8px 22px -12px rgba(4, 57, 43, 0.14)` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 6 |
| `--inner-top` | `none` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 4 |
| `--bg` | `#08120F` | `frontend/index.html` | `html.dark.t-emerald` | t-emerald | dark | 20 |
| `--bg-solid` | `#08120F` | `frontend/index.html` | `html.dark.t-emerald` | t-emerald | dark | 0 |
| `--surface` | `#0F1F1A` | `frontend/index.html` | `html.dark.t-emerald` | t-emerald | dark | 43 |
| `--surface-soft` | `#162B24` | `frontend/index.html` | `html.dark.t-emerald` | t-emerald | dark | 69 |
| `--ink` | `#ECFDF5` | `frontend/index.html` | `html.dark.t-emerald` | t-emerald | dark | 45 |
| `--ink-2` | `#C2E5D8` | `frontend/index.html` | `html.dark.t-emerald` | t-emerald | dark | 11 |
| `--muted` | `#84B3A2` | `frontend/index.html` | `html.dark.t-emerald` | t-emerald | dark | 501 |
| `--border` | `#213D34` | `frontend/index.html` | `html.dark.t-emerald` | t-emerald | dark | 203 |
| `--accent` | `#34D399` | `frontend/index.html` | `html.dark.t-emerald` | t-emerald | dark | 177 |
| `--accent-ink` | `#022C22` | `frontend/index.html` | `html.dark.t-emerald` | t-emerald | dark | 6 |
| `--flame` | `#34D399` | `frontend/index.html` | `html.dark.t-emerald` | t-emerald | dark | 0 |
| `--flame-deep` | `#10B981` | `frontend/index.html` | `html.dark.t-emerald` | t-emerald | dark | 0 |
| `--flame-soft` | `rgba(52, 211, 153, 0.16)` | `frontend/index.html` | `html.dark.t-emerald` | t-emerald | dark | 21 |
| `--sunset` | `linear-gradient(155deg, #064E3B 0%, #022C22 100%)` | `frontend/index.html` | `html.dark.t-emerald` | t-emerald | dark | 5 |
| `--sb-bg` | `#071914` | `frontend/index.html` | `html.dark.t-emerald` | t-emerald | dark | 1 |
| `--nav-bg` | `#09261E` | `frontend/index.html` | `html.dark.t-emerald` | t-emerald | dark | 1 |
| `--card-shadow` | `none` | `frontend/index.html` | `html.dark.t-emerald` | t-emerald | dark | 6 |
| `--inner-top` | `inset 0 1px 0 rgba(255, 255, 255, 0.06)` | `frontend/index.html` | `html.dark.t-emerald` | t-emerald | dark | 4 |
| `--bg` | `#EEF1F9` | `frontend/index.html` | `html.t-violet` | t-violet | light | 20 |
| `--bg-solid` | `#EEF1F9` | `frontend/index.html` | `html.t-violet` | t-violet | light | 0 |
| `--surface` | `#FFFFFF` | `frontend/index.html` | `html.t-violet` | t-violet | light | 43 |
| `--surface-soft` | `#F4F6FC` | `frontend/index.html` | `html.t-violet` | t-violet | light | 69 |
| `--ink` | `#141726` | `frontend/index.html` | `html.t-violet` | t-violet | light | 45 |
| `--ink-2` | `#3F4660` | `frontend/index.html` | `html.t-violet` | t-violet | light | 11 |
| `--muted` | `#646D8A` | `frontend/index.html` | `html.t-violet` | t-violet | light | 501 |
| `--border` | `#E2E7F4` | `frontend/index.html` | `html.t-violet` | t-violet | light | 203 |
| `--accent` | `#5B3DF5` | `frontend/index.html` | `html.t-violet` | t-violet | light | 177 |
| `--accent-ink` | `#FFFFFF` | `frontend/index.html` | `html.t-violet` | t-violet | light | 6 |
| `--flame` | `#5B3DF5` | `frontend/index.html` | `html.t-violet` | t-violet | light | 0 |
| `--flame-deep` | `#4628D8` | `frontend/index.html` | `html.t-violet` | t-violet | light | 0 |
| `--flame-soft` | `#EFEBFD` | `frontend/index.html` | `html.t-violet` | t-violet | light | 21 |
| `--sunset` | `linear-gradient(145deg, #5B3DF5 0%, #6845FA 100%)` | `frontend/index.html` | `html.t-violet` | t-violet | light | 5 |
| `--hero-ink` | `#FFFFFF` | `frontend/index.html` | `html.t-violet` | t-violet | light | 0 |
| `--sb-bg` | `#FFFFFF` | `frontend/index.html` | `html.t-violet` | t-violet | light | 1 |
| `--sb-ink` | `#141726` | `frontend/index.html` | `html.t-violet` | t-violet | light | 3 |
| `--sb-muted` | `#646D8A` | `frontend/index.html` | `html.t-violet` | t-violet | light | 1 |
| `--nav-bg` | `#FFFFFF` | `frontend/index.html` | `html.t-violet` | t-violet | light | 1 |
| `--nav-ink` | `#646D8A` | `frontend/index.html` | `html.t-violet` | t-violet | light | 1 |
| `--nav-active-bg` | `#EFEBFD` | `frontend/index.html` | `html.t-violet` | t-violet | light | 3 |
| `--nav-active-ink` | `#5B3DF5` | `frontend/index.html` | `html.t-violet` | t-violet | light | 3 |
| `--ok` | `#047857` | `frontend/index.html` | `html.t-violet` | t-violet | light | 75 |
| `--ok-bg` | `#ECFDF5` | `frontend/index.html` | `html.t-violet` | t-violet | light | 16 |
| `--warn` | `#B45309` | `frontend/index.html` | `html.t-violet` | t-violet | light | 37 |
| `--warn-bg` | `#FFFBEB` | `frontend/index.html` | `html.t-violet` | t-violet | light | 7 |
| `--err` | `#B91C1C` | `frontend/index.html` | `html.t-violet` | t-violet | light | 47 |
| `--err-bg` | `#FEF2F2` | `frontend/index.html` | `html.t-violet` | t-violet | light | 12 |
| `--card-shadow` | `0 10px 26px -14px rgba(59, 44, 145, 0.16)` | `frontend/index.html` | `html.t-violet` | t-violet | light | 6 |
| `--inner-top` | `none` | `frontend/index.html` | `html.t-violet` | t-violet | light | 4 |
| `--bg` | `#0E1018` | `frontend/index.html` | `html.dark.t-violet` | t-violet | dark | 20 |
| `--bg-solid` | `#0E1018` | `frontend/index.html` | `html.dark.t-violet` | t-violet | dark | 0 |
| `--surface` | `#171A26` | `frontend/index.html` | `html.dark.t-violet` | t-violet | dark | 43 |
| `--surface-soft` | `#1F2333` | `frontend/index.html` | `html.dark.t-violet` | t-violet | dark | 69 |
| `--ink` | `#F4F6FC` | `frontend/index.html` | `html.dark.t-violet` | t-violet | dark | 45 |
| `--ink-2` | `#CFD5E8` | `frontend/index.html` | `html.dark.t-violet` | t-violet | dark | 11 |
| `--muted` | `#949EB8` | `frontend/index.html` | `html.dark.t-violet` | t-violet | dark | 501 |
| `--border` | `#2A3044` | `frontend/index.html` | `html.dark.t-violet` | t-violet | dark | 203 |
| `--accent` | `#A594FF` | `frontend/index.html` | `html.dark.t-violet` | t-violet | dark | 177 |
| `--accent-ink` | `#0E1018` | `frontend/index.html` | `html.dark.t-violet` | t-violet | dark | 6 |
| `--flame` | `#A594FF` | `frontend/index.html` | `html.dark.t-violet` | t-violet | dark | 0 |
| `--flame-deep` | `#7357FA` | `frontend/index.html` | `html.dark.t-violet` | t-violet | dark | 0 |
| `--flame-soft` | `rgba(139, 115, 255, 0.16)` | `frontend/index.html` | `html.dark.t-violet` | t-violet | dark | 21 |
| `--sunset` | `linear-gradient(145deg, #4328D6 0%, #6042F5 100%)` | `frontend/index.html` | `html.dark.t-violet` | t-violet | dark | 5 |
| `--sb-bg` | `#131621` | `frontend/index.html` | `html.dark.t-violet` | t-violet | dark | 1 |
| `--sb-ink` | `#F4F6FC` | `frontend/index.html` | `html.dark.t-violet` | t-violet | dark | 3 |
| `--sb-muted` | `#949EB8` | `frontend/index.html` | `html.dark.t-violet` | t-violet | dark | 1 |
| `--nav-bg` | `#171A26` | `frontend/index.html` | `html.dark.t-violet` | t-violet | dark | 1 |
| `--nav-ink` | `#949EB8` | `frontend/index.html` | `html.dark.t-violet` | t-violet | dark | 1 |
| `--nav-active-bg` | `rgba(139, 115, 255, 0.2)` | `frontend/index.html` | `html.dark.t-violet` | t-violet | dark | 3 |
| `--nav-active-ink` | `#B7A8FF` | `frontend/index.html` | `html.dark.t-violet` | t-violet | dark | 3 |
| `--card-shadow` | `none` | `frontend/index.html` | `html.dark.t-violet` | t-violet | dark | 6 |
| `--inner-top` | `inset 0 1px 0 rgba(255, 255, 255, 0.06)` | `frontend/index.html` | `html.dark.t-violet` | t-violet | dark | 4 |
| `--bg` | `linear-gradient(180deg, #DAE6F2 0%, #EDF2F7 42%, #F4F6F9 100%)` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 20 |
| `--bg-solid` | `#EDF2F7` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 0 |
| `--surface` | `#FFFFFF` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 43 |
| `--surface-soft` | `#F1F5F9` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 69 |
| `--ink` | `#0F1115` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 45 |
| `--ink-2` | `#333A48` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 11 |
| `--muted` | `#5B6475` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 501 |
| `--border` | `#DCE4EE` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 203 |
| `--accent` | `#0F1115` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 177 |
| `--accent-ink` | `#FFFFFF` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 6 |
| `--flame` | `#0F1115` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 0 |
| `--flame-deep` | `#000000` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 0 |
| `--flame-soft` | `#E8EEF5` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 21 |
| `--sunset` | `linear-gradient(135deg, #1E293B 0%, #0F172A 100%)` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 5 |
| `--hero-ink` | `#FFFFFF` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 0 |
| `--sb-bg` | `rgba(255, 255, 255, 0.94)` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 1 |
| `--sb-ink` | `#0F1115` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 3 |
| `--sb-muted` | `#5B6475` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 1 |
| `--nav-bg` | `#FFFFFF` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 1 |
| `--nav-ink` | `#64748B` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 1 |
| `--nav-active-bg` | `#F1F5F9` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 3 |
| `--nav-active-ink` | `#0F1115` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 3 |
| `--ok` | `#047857` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 75 |
| `--ok-bg` | `#ECFDF5` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 16 |
| `--warn` | `#B45309` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 37 |
| `--warn-bg` | `#FFFBEB` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 7 |
| `--err` | `#B91C1C` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 47 |
| `--err-bg` | `#FEF2F2` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 12 |
| `--card-shadow` | `0 10px 28px -14px rgba(15, 23, 42, 0.12)` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 6 |
| `--inner-top` | `inset 0 1px 0 rgba(255, 255, 255, 0.9)` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 4 |
| `--bg` | `linear-gradient(180deg, #111622 0%, #0C0F16 45%, #0A0C12 100%)` | `frontend/index.html` | `html.dark.t-cloud` | t-cloud | dark | 20 |
| `--bg-solid` | `#0C0F16` | `frontend/index.html` | `html.dark.t-cloud` | t-cloud | dark | 0 |
| `--surface` | `#151924` | `frontend/index.html` | `html.dark.t-cloud` | t-cloud | dark | 43 |
| `--surface-soft` | `#1D2230` | `frontend/index.html` | `html.dark.t-cloud` | t-cloud | dark | 69 |
| `--ink` | `#F8FAFC` | `frontend/index.html` | `html.dark.t-cloud` | t-cloud | dark | 45 |
| `--ink-2` | `#CBD5E1` | `frontend/index.html` | `html.dark.t-cloud` | t-cloud | dark | 11 |
| `--muted` | `#94A3B8` | `frontend/index.html` | `html.dark.t-cloud` | t-cloud | dark | 501 |
| `--border` | `#282F42` | `frontend/index.html` | `html.dark.t-cloud` | t-cloud | dark | 203 |
| `--accent` | `#F8FAFC` | `frontend/index.html` | `html.dark.t-cloud` | t-cloud | dark | 177 |
| `--accent-ink` | `#0C0F16` | `frontend/index.html` | `html.dark.t-cloud` | t-cloud | dark | 6 |
| `--flame` | `#F8FAFC` | `frontend/index.html` | `html.dark.t-cloud` | t-cloud | dark | 0 |
| `--flame-deep` | `#E2E8F0` | `frontend/index.html` | `html.dark.t-cloud` | t-cloud | dark | 0 |
| `--flame-soft` | `rgba(248, 250, 252, 0.14)` | `frontend/index.html` | `html.dark.t-cloud` | t-cloud | dark | 21 |
| `--sunset` | `linear-gradient(135deg, #1E2538 0%, #151924 100%)` | `frontend/index.html` | `html.dark.t-cloud` | t-cloud | dark | 5 |
| `--sb-bg` | `#121620` | `frontend/index.html` | `html.dark.t-cloud` | t-cloud | dark | 1 |
| `--sb-ink` | `#F8FAFC` | `frontend/index.html` | `html.dark.t-cloud` | t-cloud | dark | 3 |
| `--sb-muted` | `#94A3B8` | `frontend/index.html` | `html.dark.t-cloud` | t-cloud | dark | 1 |
| `--nav-bg` | `#151924` | `frontend/index.html` | `html.dark.t-cloud` | t-cloud | dark | 1 |
| `--nav-ink` | `#94A3B8` | `frontend/index.html` | `html.dark.t-cloud` | t-cloud | dark | 1 |
| `--nav-active-bg` | `#23293A` | `frontend/index.html` | `html.dark.t-cloud` | t-cloud | dark | 3 |
| `--nav-active-ink` | `#FFFFFF` | `frontend/index.html` | `html.dark.t-cloud` | t-cloud | dark | 3 |
| `--card-shadow` | `none` | `frontend/index.html` | `html.dark.t-cloud` | t-cloud | dark | 6 |
| `--inner-top` | `inset 0 1px 0 rgba(255, 255, 255, 0.06)` | `frontend/index.html` | `html.dark.t-cloud` | t-cloud | dark | 4 |
| `--ok` | `#34D399` | `frontend/index.html` | `html.dark` | shared (all themes) | dark | 75 |
| `--ok-bg` | `rgba(52, 211, 153, 0.16)` | `frontend/index.html` | `html.dark` | shared (all themes) | dark | 16 |
| `--warn` | `#FBBF24` | `frontend/index.html` | `html.dark` | shared (all themes) | dark | 37 |
| `--warn-bg` | `rgba(251, 191, 36, 0.16)` | `frontend/index.html` | `html.dark` | shared (all themes) | dark | 7 |
| `--err` | `#F87171` | `frontend/index.html` | `html.dark` | shared (all themes) | dark | 47 |
| `--err-bg` | `rgba(248, 113, 113, 0.16)` | `frontend/index.html` | `html.dark` | shared (all themes) | dark | 12 |
| `--logo-sb-p` | `#F6F3EA` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 5 |
| `--logo-sb-a` | `#C9A24A` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 3 |
| `--logo-p` | `#0B3D2E` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 0 |
| `--logo-a` | `#C9A24A` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 0 |
| `--mob-hdr-bg` | `#06261C` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 1 |
| `--mob-hdr-ink` | `#F6F3EA` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 2 |
| `--mob-hdr-border` | `rgba(201, 162, 74, 0.22)` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 1 |
| `--mob-hdr-btn-bg` | `rgba(255, 255, 255, 0.09)` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 1 |
| `--mob-hdr-btn-border` | `rgba(201, 162, 74, 0.24)` | `frontend/index.html` | `:root, html.t-emerald` | t-emerald (default) | light | 1 |
| `--logo-sb-p` | `#F6F3EA` | `frontend/index.html` | `html.dark.t-emerald` | t-emerald | dark | 5 |
| `--logo-sb-a` | `#D9B86A` | `frontend/index.html` | `html.dark.t-emerald` | t-emerald | dark | 3 |
| `--logo-p` | `#F6F3EA` | `frontend/index.html` | `html.dark.t-emerald` | t-emerald | dark | 0 |
| `--logo-a` | `#D9B86A` | `frontend/index.html` | `html.dark.t-emerald` | t-emerald | dark | 0 |
| `--mob-hdr-bg` | `rgba(5, 19, 14, 0.94)` | `frontend/index.html` | `html.dark.t-emerald` | t-emerald | dark | 1 |
| `--mob-hdr-ink` | `#F6F3EA` | `frontend/index.html` | `html.dark.t-emerald` | t-emerald | dark | 2 |
| `--mob-hdr-border` | `rgba(217, 184, 106, 0.18)` | `frontend/index.html` | `html.dark.t-emerald` | t-emerald | dark | 1 |
| `--logo-sb-p` | `#5B3DF5` | `frontend/index.html` | `html.t-violet` | t-violet | light | 5 |
| `--logo-sb-a` | `#10B981` | `frontend/index.html` | `html.t-violet` | t-violet | light | 3 |
| `--logo-p` | `#5B3DF5` | `frontend/index.html` | `html.t-violet` | t-violet | light | 0 |
| `--logo-a` | `#10B981` | `frontend/index.html` | `html.t-violet` | t-violet | light | 0 |
| `--mob-hdr-bg` | `rgba(242, 244, 252, 0.88)` | `frontend/index.html` | `html.t-violet` | t-violet | light | 1 |
| `--mob-hdr-ink` | `#141729` | `frontend/index.html` | `html.t-violet` | t-violet | light | 2 |
| `--mob-hdr-border` | `rgba(91, 61, 245, 0.12)` | `frontend/index.html` | `html.t-violet` | t-violet | light | 1 |
| `--mob-hdr-btn-bg` | `#FFFFFF` | `frontend/index.html` | `html.t-violet` | t-violet | light | 1 |
| `--mob-hdr-btn-border` | `#E3E7F5` | `frontend/index.html` | `html.t-violet` | t-violet | light | 1 |
| `--logo-sb-p` | `#F4F6FC` | `frontend/index.html` | `html.dark.t-violet` | t-violet | dark | 5 |
| `--logo-sb-a` | `#A594FF` | `frontend/index.html` | `html.dark.t-violet` | t-violet | dark | 3 |
| `--logo-p` | `#F4F6FC` | `frontend/index.html` | `html.dark.t-violet` | t-violet | dark | 0 |
| `--logo-a` | `#A594FF` | `frontend/index.html` | `html.dark.t-violet` | t-violet | dark | 0 |
| `--mob-hdr-bg` | `rgba(15, 18, 30, 0.92)` | `frontend/index.html` | `html.dark.t-violet` | t-violet | dark | 1 |
| `--mob-hdr-ink` | `#F4F6FC` | `frontend/index.html` | `html.dark.t-violet` | t-violet | dark | 2 |
| `--mob-hdr-border` | `#252B42` | `frontend/index.html` | `html.dark.t-violet` | t-violet | dark | 1 |
| `--mob-hdr-btn-bg` | `#1D2235` | `frontend/index.html` | `html.dark.t-violet` | t-violet | dark | 1 |
| `--mob-hdr-btn-border` | `#2D3450` | `frontend/index.html` | `html.dark.t-violet` | t-violet | dark | 1 |
| `--logo-sb-p` | `#0F1115` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 5 |
| `--logo-sb-a` | `#6366F1` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 3 |
| `--logo-p` | `#0F1115` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 0 |
| `--logo-a` | `#6366F1` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 0 |
| `--mob-hdr-bg` | `rgba(235, 243, 250, 0.82)` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 1 |
| `--mob-hdr-ink` | `#0F1115` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 2 |
| `--mob-hdr-border` | `transparent` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 1 |
| `--mob-hdr-btn-bg` | `rgba(255, 255, 255, 0.82)` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 1 |
| `--mob-hdr-btn-border` | `rgba(255, 255, 255, 0.94)` | `frontend/index.html` | `html.t-cloud` | t-cloud | light | 1 |
| `--logo-sb-p` | `#F8FAFC` | `frontend/index.html` | `html.dark.t-cloud` | t-cloud | dark | 5 |
| `--logo-sb-a` | `#818CF8` | `frontend/index.html` | `html.dark.t-cloud` | t-cloud | dark | 3 |
| `--logo-p` | `#F8FAFC` | `frontend/index.html` | `html.dark.t-cloud` | t-cloud | dark | 0 |
| `--logo-a` | `#818CF8` | `frontend/index.html` | `html.dark.t-cloud` | t-cloud | dark | 0 |
| `--mob-hdr-bg` | `rgba(14, 18, 28, 0.88)` | `frontend/index.html` | `html.dark.t-cloud` | t-cloud | dark | 1 |
| `--mob-hdr-ink` | `#F8FAFC` | `frontend/index.html` | `html.dark.t-cloud` | t-cloud | dark | 2 |
| `--mob-hdr-border` | `transparent` | `frontend/index.html` | `html.dark.t-cloud` | t-cloud | dark | 1 |
| `--mob-hdr-btn-bg` | `rgba(255, 255, 255, 0.08)` | `frontend/index.html` | `html.dark.t-cloud` | t-cloud | dark | 1 |
| `--mob-hdr-btn-border` | `rgba(255, 255, 255, 0.14)` | `frontend/index.html` | `html.dark.t-cloud` | t-cloud | dark | 1 |
| `--bg` | `#0B0F17` | `frontend/admin.html` | `:root` | admin (independent) | dark | 1 |
| `--surface` | `#121826` | `frontend/admin.html` | `:root` | admin (independent) | dark | 1 |
| `--surface-2` | `#1A2234` | `frontend/admin.html` | `:root` | admin (independent) | dark | 4 |
| `--border` | `#263147` | `frontend/admin.html` | `:root` | admin (independent) | dark | 10 |
| `--ink` | `#F1F5F9` | `frontend/admin.html` | `:root` | admin (independent) | dark | 3 |
| `--ink-2` | `#CBD5E1` | `frontend/admin.html` | `:root` | admin (independent) | dark | 3 |
| `--muted` | `#94A3B8` | `frontend/admin.html` | `:root` | admin (independent) | dark | 33 |
| `--accent` | `#10B981` | `frontend/admin.html` | `:root` | admin (independent) | dark | 3 |
| `--accent-ink` | `#022C22` | `frontend/admin.html` | `:root` | admin (independent) | dark | 1 |
| `--indigo` | `#6366F1` | `frontend/admin.html` | `:root` | admin (independent) | dark | 0 |
| `--warn` | `#F59E0B` | `frontend/admin.html` | `:root` | admin (independent) | dark | 0 |
| `--err` | `#EF4444` | `frontend/admin.html` | `:root` | admin (independent) | dark | 0 |
| `--page-bg` | `#F6F7FC` | `frontend/landing.html` | `:root, html[data-mode="light"]` | landing (independent) | light | 3 |
| `--surface` | `#FFFFFF` | `frontend/landing.html` | `:root, html[data-mode="light"]` | landing (independent) | light | 16 |
| `--surface-soft` | `#F3F0FF` | `frontend/landing.html` | `:root, html[data-mode="light"]` | landing (independent) | light | 0 |
| `--tint-1` | `#EFEBFD` | `frontend/landing.html` | `:root, html[data-mode="light"]` | landing (independent) | light | 5 |
| `--tint-card` | `#F3F0FF` | `frontend/landing.html` | `:root, html[data-mode="light"]` | landing (independent) | light | 6 |
| `--ink` | `#141726` | `frontend/landing.html` | `:root, html[data-mode="light"]` | landing (independent) | light | 7 |
| `--ink-2` | `#3F4660` | `frontend/landing.html` | `:root, html[data-mode="light"]` | landing (independent) | light | 5 |
| `--muted` | `#646D8A` | `frontend/landing.html` | `:root, html[data-mode="light"]` | landing (independent) | light | 14 |
| `--border` | `#E4E8F5` | `frontend/landing.html` | `:root, html[data-mode="light"]` | landing (independent) | light | 17 |
| `--accent` | `#5B3DF5` | `frontend/landing.html` | `:root, html[data-mode="light"]` | landing (independent) | light | 22 |
| `--accent-2` | `#7C5CFF` | `frontend/landing.html` | `:root, html[data-mode="light"]` | landing (independent) | light | 0 |
| `--accent-deep` | `#4328D6` | `frontend/landing.html` | `:root, html[data-mode="light"]` | landing (independent) | light | 0 |
| `--accent-grad` | `linear-gradient(135deg, #5B3DF5 0%, #7C5CFF 100%)` | `frontend/landing.html` | `:root, html[data-mode="light"]` | landing (independent) | light | 8 |
| `--nav-bg` | `rgba(255, 255, 255, 0.92)` | `frontend/landing.html` | `:root, html[data-mode="light"]` | landing (independent) | light | 1 |
| `--hero-bg` | `radial-gradient(ellipse 68% 58% at 15% 18%, rgba(124, 92, 255, 0.28) 0%, transparent 62%), radial-gradient(ellipse 55% 55% at 88% 24%, rgba(91, 61, 245, 0.16) 0%, transparent 60%), radial-gradient(ellipse 60% 50% at 62% 88%, rgba(167, 139, 250, 0.24) 0%, transparent 65%), linear-gradient(165deg, #F8F6FF 0%, #ECE7FF 48%, #DFD6FF 100%)` | `frontend/landing.html` | `:root, html[data-mode="light"]` | landing (independent) | light | 1 |
| `--grid-dot` | `rgba(91, 61, 245, 0.11)` | `frontend/landing.html` | `:root, html[data-mode="light"]` | landing (independent) | light | 1 |
| `--ring-glow` | `rgba(91, 61, 245, 0.16)` | `frontend/landing.html` | `:root, html[data-mode="light"]` | landing (independent) | light | 1 |
| `--wave-back` | `rgba(124, 92, 255, 0.34)` | `frontend/landing.html` | `:root, html[data-mode="light"]` | landing (independent) | light | 1 |
| `--wave-front` | `#5B3DF5` | `frontend/landing.html` | `:root, html[data-mode="light"]` | landing (independent) | light | 1 |
| `--footer-grad` | `linear-gradient(180deg, #5B3DF5 0%, #4328D6 100%)` | `frontend/landing.html` | `:root, html[data-mode="light"]` | landing (independent) | light | 1 |
| `--shadow-soft` | `0 12px 30px -16px rgba(70, 40, 216, 0.18)` | `frontend/landing.html` | `:root, html[data-mode="light"]` | landing (independent) | light | 5 |
| `--shadow-float` | `0 22px 46px -18px rgba(70, 40, 216, 0.26)` | `frontend/landing.html` | `:root, html[data-mode="light"]` | landing (independent) | light | 4 |
| `--phone-bezel` | `#151828` | `frontend/landing.html` | `:root, html[data-mode="light"]` | landing (independent) | light | 3 |
| `--btn-dark-bg` | `#141726` | `frontend/landing.html` | `:root, html[data-mode="light"]` | landing (independent) | light | 1 |
| `--btn-dark-ink` | `#FFFFFF` | `frontend/landing.html` | `:root, html[data-mode="light"]` | landing (independent) | light | 1 |
| `--eyebrow-bg` | `rgba(255, 255, 255, 0.88)` | `frontend/landing.html` | `:root, html[data-mode="light"]` | landing (independent) | light | 1 |
| `--ok` | `#047857` | `frontend/landing.html` | `:root, html[data-mode="light"]` | landing (independent) | light | 3 |
| `--page-bg` | `#0E1018` | `frontend/landing.html` | `html[data-mode="dark"]` | landing (independent) | dark | 3 |
| `--surface` | `#171A26` | `frontend/landing.html` | `html[data-mode="dark"]` | landing (independent) | dark | 16 |
| `--surface-soft` | `#1F2335` | `frontend/landing.html` | `html[data-mode="dark"]` | landing (independent) | dark | 0 |
| `--tint-1` | `rgba(139, 115, 255, 0.16)` | `frontend/landing.html` | `html[data-mode="dark"]` | landing (independent) | dark | 5 |
| `--tint-card` | `#1D2032` | `frontend/landing.html` | `html[data-mode="dark"]` | landing (independent) | dark | 6 |
| `--ink` | `#F4F6FC` | `frontend/landing.html` | `html[data-mode="dark"]` | landing (independent) | dark | 7 |
| `--ink-2` | `#CFD5E8` | `frontend/landing.html` | `html[data-mode="dark"]` | landing (independent) | dark | 5 |
| `--muted` | `#949EB8` | `frontend/landing.html` | `html[data-mode="dark"]` | landing (independent) | dark | 14 |
| `--border` | `#2A3044` | `frontend/landing.html` | `html[data-mode="dark"]` | landing (independent) | dark | 17 |
| `--accent` | `#A594FF` | `frontend/landing.html` | `html[data-mode="dark"]` | landing (independent) | dark | 22 |
| `--accent-2` | `#8B73FF` | `frontend/landing.html` | `html[data-mode="dark"]` | landing (independent) | dark | 0 |
| `--accent-deep` | `#5B3DF5` | `frontend/landing.html` | `html[data-mode="dark"]` | landing (independent) | dark | 0 |
| `--accent-grad` | `linear-gradient(135deg, #5B3DF5 0%, #7C5CFF 100%)` | `frontend/landing.html` | `html[data-mode="dark"]` | landing (independent) | dark | 8 |
| `--nav-bg` | `rgba(14, 16, 24, 0.88)` | `frontend/landing.html` | `html[data-mode="dark"]` | landing (independent) | dark | 1 |
| `--hero-bg` | `radial-gradient(ellipse 68% 58% at 15% 18%, rgba(124, 92, 255, 0.26) 0%, transparent 62%), radial-gradient(ellipse 55% 55% at 88% 24%, rgba(91, 61, 245, 0.22) 0%, transparent 60%), radial-gradient(ellipse 60% 50% at 62% 88%, rgba(165, 148, 255, 0.14) 0%, transparent 65%), linear-gradient(165deg, #111320 0%, #16192B 52%, #1C1E35 100%)` | `frontend/landing.html` | `html[data-mode="dark"]` | landing (independent) | dark | 1 |
| `--grid-dot` | `rgba(165, 148, 255, 0.12)` | `frontend/landing.html` | `html[data-mode="dark"]` | landing (independent) | dark | 1 |
| `--ring-glow` | `rgba(165, 148, 255, 0.16)` | `frontend/landing.html` | `html[data-mode="dark"]` | landing (independent) | dark | 1 |
| `--wave-back` | `rgba(124, 92, 255, 0.28)` | `frontend/landing.html` | `html[data-mode="dark"]` | landing (independent) | dark | 1 |
| `--wave-front` | `#4328D6` | `frontend/landing.html` | `html[data-mode="dark"]` | landing (independent) | dark | 1 |
| `--footer-grad` | `linear-gradient(180deg, #4328D6 0%, #2B1894 100%)` | `frontend/landing.html` | `html[data-mode="dark"]` | landing (independent) | dark | 1 |
| `--shadow-soft` | `0 12px 30px -16px rgba(0, 0, 0, 0.55)` | `frontend/landing.html` | `html[data-mode="dark"]` | landing (independent) | dark | 5 |
| `--shadow-float` | `0 24px 50px -18px rgba(0, 0, 0, 0.72)` | `frontend/landing.html` | `html[data-mode="dark"]` | landing (independent) | dark | 4 |
| `--phone-bezel` | `#090B12` | `frontend/landing.html` | `html[data-mode="dark"]` | landing (independent) | dark | 3 |
| `--btn-dark-bg` | `#FFFFFF` | `frontend/landing.html` | `html[data-mode="dark"]` | landing (independent) | dark | 1 |
| `--btn-dark-ink` | `#141726` | `frontend/landing.html` | `html[data-mode="dark"]` | landing (independent) | dark | 1 |
| `--eyebrow-bg` | `rgba(23, 26, 38, 0.86)` | `frontend/landing.html` | `html[data-mode="dark"]` | landing (independent) | dark | 1 |
| `--ok` | `#34D399` | `frontend/landing.html` | `html[data-mode="dark"]` | landing (independent) | dark | 3 |
| `--bg` | `#EFF8F5` | `frontend/storefront.html` | `:root` | storefront (independent) | light | 1 |
| `--surface` | `#FFFFFF` | `frontend/storefront.html` | `:root` | storefront (independent) | light | 5 |
| `--surface-2` | `#E4F3ED` | `frontend/storefront.html` | `:root` | storefront (independent) | light | 4 |
| `--bd` | `#D0E7DE` | `frontend/storefront.html` | `:root` | storefront (independent) | light | 6 |
| `--ink` | `#07291F` | `frontend/storefront.html` | `:root` | storefront (independent) | light | 6 |
| `--ink-2` | `#244F42` | `frontend/storefront.html` | `:root` | storefront (independent) | light | 2 |
| `--muted` | `#497165` | `frontend/storefront.html` | `:root` | storefront (independent) | light | 4 |
| `--accent` | `#065F46` | `frontend/storefront.html` | `:root` | storefront (independent) | light | 6 |
| `--accent-ink` | `#FFFFFF` | `frontend/storefront.html` | `:root` | storefront (independent) | light | 2 |
| `--hero` | `linear-gradient(155deg, #064E3B 0%, #022C22 100%)` | `frontend/storefront.html` | `:root` | storefront (independent) | light | 1 |
| `--ok` | `#047857` | `frontend/storefront.html` | `:root` | storefront (independent) | light | 1 |
| `--err` | `#B91C1C` | `frontend/storefront.html` | `:root` | storefront (independent) | light | 2 |

## 5. تصنيف الألوان المباشرة (`Direct Hardcoded Colors`)

تم تصنيف جميع ألوان Hex المباشرة المستخدمة خارج تعريفات المتغيرات (`--*`) في كتل `<style>` المخصّصة وقوالب الطباعة وفق الفئات العشر المعتمدة في `DS-01`. **قاعدة التحقق:** كل لون يظهر في سياقات مختلطة أو غير محسومة أُبقي بصراحة تحت `Unknown pending review` دون تخمين.

### ملخص توزيع الألوان المباشرة حسب الفئة

| الفئة | عدد أزواج (ملف × لون) |
|---|---:|
| Brand | 9 |
| Surface | 3 |
| Text | 3 |
| Border | 0 |
| Semantic status | 10 |
| Chart/data visualization | 0 |
| POS-specific | 11 |
| Print-only | 5 |
| Decorative/hero | 10 |
| Unknown pending review | 13 |

### الجدول التفصيلي للألوان المباشرة في كتل `<style>`

| الملف | اللون (Hex) | التكرار | الفئة (Classification) | الخصائص | أمثلة Selectors / Scope |
|---|---|---:|---|---|---|
| `frontend/admin.html` | `#0e1420` | 1 | **Surface** | `background` | `.sidebar` |
| `frontend/admin.html` | `#1e293b` | 1 | **Surface** | `background` | `.toast` |
| `frontend/admin.html` | `#6ee7b7` | 2 | **Unknown pending review** | `color` | `.b-ok · .nav-btn.active` |
| `frontend/admin.html` | `#a5b4fc` | 1 | **Semantic status** | `color` | `.b-info` |
| `frontend/admin.html` | `#fca5a5` | 2 | **Semantic status** | `color` | `.b-err · .btn-danger` |
| `frontend/admin.html` | `#fcd34d` | 1 | **Semantic status** | `color` | `.b-warn` |
| `frontend/admin.html` | `#fff` | 1 | **Text** | `color` | `.toast` |
| `frontend/index.html` | `#000` | 1 | **Print-only** | `color` | `[@media print] body` |
| `frontend/index.html` | `#022c22` | 3 | **Unknown pending review** | `color` | `.hero-cta · html.dark.t-emerald .seg-btn.active · html.t-emerald .hero-cta` |
| `frontend/index.html` | `#042117` | 1 | **POS-specific** | `color` | `html.t-emerald #posCheckoutBtn` |
| `frontend/index.html` | `#04392b` | 1 | **Brand** | `background` | `html.t-emerald .seg-btn.active` |
| `frontend/index.html` | `#059669` | 6 | **Unknown pending review** | `background, border, border-color, color` | `.pv-badge-ok · .pv-btn-ok · .va-badge-ok (+1)` |
| `frontend/index.html` | `#06261c` | 1 | **Brand** | `background` | `html.t-emerald .pv-shell .pv-hdr` |
| `frontend/index.html` | `#0b0e15` | 1 | **POS-specific** | `color` | `html.dark.t-cloud #posCheckoutBtn` |
| `frontend/index.html` | `#0b3d2e` | 1 | **Brand** | `background` | `html.t-emerald .pv-shell .pv-hdr` |
| `frontend/index.html` | `#0f1115` | 2 | **Unknown pending review** | `background, color` | `html.t-cloud #posCheckoutBtn · html.t-cloud .pv-shell .pv-hdr` |
| `frontend/index.html` | `#0f172a` | 4 | **Unknown pending review** | `background, color` | `.pos-v12-calc-screen · .pos-v12-totals · body` |
| `frontend/index.html` | `#10b981` | 3 | **Unknown pending review** | `background` | `.pos-v12-usb-dot.is-on · html.dark.t-emerald .seg-btn.active · html.t-emerald .seg-m2` |
| `frontend/index.html` | `#111` | 3 | **Print-only** | `color` | `body` |
| `frontend/index.html` | `#141414` | 1 | **Surface** | `background` | `.toast` |
| `frontend/index.html` | `#191e2d` | 1 | **Decorative/hero** | `background` | `html.dark.t-cloud .hero-flame` |
| `frontend/index.html` | `#1d2333` | 1 | **Decorative/hero** | `background` | `html.dark.t-cloud .hero-flame` |
| `frontend/index.html` | `#22c55e` | 1 | **Brand** | `background` | `html.t-emerald .seg-m1` |
| `frontend/index.html` | `#2b2028` | 1 | **Decorative/hero** | `background` | `html.dark.t-cloud .hero-flame` |
| `frontend/index.html` | `#334155` | 1 | **POS-specific** | `border-top` | `.pos-v12-totals-sep` |
| `frontend/index.html` | `#34d399` | 3 | **POS-specific** | `background, color` | `.pos-v12-calc-screen · .pos-v12-emerald · html.t-emerald #posCheckoutBtn` |
| `frontend/index.html` | `#4628d8` | 1 | **Decorative/hero** | `color` | `html.t-violet .hero-cta` |
| `frontend/index.html` | `#5b3df5` | 3 | **Unknown pending review** | `background` | `html.t-violet #posCheckoutBtn · html.t-violet .pv-shell .pv-hdr · html.t-violet .seg-btn.active` |
| `frontend/index.html` | `#6ee7b7` | 1 | **POS-specific** | `color` | `.pos-v12-emerald-soft` |
| `frontend/index.html` | `#7b5cff` | 2 | **Brand** | `background` | `html.dark.t-violet .seg-btn.active · html.t-violet .pv-shell .pv-hdr` |
| `frontend/index.html` | `#7c5cfc` | 1 | **POS-specific** | `background` | `html.t-violet #posCheckoutBtn` |
| `frontend/index.html` | `#92400e` | 1 | **POS-specific** | `color` | `.pos-v12-badge-wt` |
| `frontend/index.html` | `#94a3b8` | 1 | **POS-specific** | `background` | `.pos-v12-usb-dot` |
| `frontend/index.html` | `#a3e635` | 1 | **Brand** | `background` | `html.t-emerald .seg-m1` |
| `frontend/index.html` | `#a7f3d0` | 2 | **Unknown pending review** | `background` | `html.t-emerald #posCheckoutBtn · html.t-emerald .hero-cta` |
| `frontend/index.html` | `#b45309` | 2 | **Semantic status** | `color` | `.pv-btn-warn · .sp-pill-warn` |
| `frontend/index.html` | `#cbd5e1` | 4 | **Unknown pending review** | `border, color` | `html.dark.t-cloud .hero-flame p, html.dark.t-cloud .hero-flame span · td,th · th,td` |
| `frontend/index.html` | `#d97706` | 3 | **Semantic status** | `border-color, color` | `.pv-badge-warn · .pv-btn-warn · .sp-pill-warn` |
| `frontend/index.html` | `#dc2626` | 4 | **Semantic status** | `background, border-color, color` | `.pv-badge-err · .sp-bell-badge · .sp-pill-crit` |
| `frontend/index.html` | `#ddd` | 4 | **Print-only** | `border` | `[@media print] .card · th,td` |
| `frontend/index.html` | `#ecfdf5` | 1 | **Brand** | `color` | `html.t-emerald .seg-btn.active` |
| `frontend/index.html` | `#f1f5f9` | 1 | **Print-only** | `background` | `th` |
| `frontend/index.html` | `#f59e0b` | 1 | **Semantic status** | `border-bottom` | `.pv-recover-banner` |
| `frontend/index.html` | `#f5f5f5` | 2 | **Print-only** | `background` | `th` |
| `frontend/index.html` | `#f6f3ea` | 1 | **Brand** | `color` | `html.t-emerald .pv-shell .pv-hdr` |
| `frontend/index.html` | `#f8fafc` | 3 | **Unknown pending review** | `background, color` | `.pos-v12-totals · html.dark.t-cloud #posCheckoutBtn · html.dark.t-cloud .hero-flame` |
| `frontend/index.html` | `#fcd34d` | 2 | **POS-specific** | `color` | `.pos-v12-amber · .pos-v12-disc-btn` |
| `frontend/index.html` | `#fde68a` | 1 | **POS-specific** | `color` | `.pos-v12-disc-btn:hover` |
| `frontend/index.html` | `#fef3c7` | 1 | **POS-specific** | `background` | `.pos-v12-badge-wt` |
| `frontend/index.html` | `#fff` | 7 | **Unknown pending review** | `background, color` | `.pv-btn-ok · .pv-btn-primary · .pv-type-btn.active (+3)` |
| `frontend/index.html` | `#ffffff` | 11 | **Unknown pending review** | `background, color` | `.btn-primary · .hero-cta · .pos-v12-pill.is-active (+8)` |
| `frontend/landing.html` | `#141726` | 1 | **Decorative/hero** | `background` | `.watch-card` |
| `frontend/landing.html` | `#2d334d` | 1 | **Decorative/hero** | `border` | `.watch-card` |
| `frontend/landing.html` | `#4328d6` | 1 | **Decorative/hero** | `color` | `.back-top` |
| `frontend/landing.html` | `#5b3df5` | 1 | **Decorative/hero** | `background` | `.watch-pill` |
| `frontend/landing.html` | `#fff` | 10 | **Text** | `color` | `.brand-circle · .btn-primary · .feat-icon (+7)` |
| `frontend/landing.html` | `#ffffff` | 2 | **Decorative/hero** | `background, color` | `.back-top · .wave-footer` |
| `frontend/storefront.html` | `#04392b` | 1 | **Brand** | `background` | `.cart-bar` |
| `frontend/storefront.html` | `#a7f3d0` | 2 | **Unknown pending review** | `border, color` | `.hero-meta · .msg.ok` |
| `frontend/storefront.html` | `#d1fae5` | 1 | **Decorative/hero** | `color` | `.hero p` |
| `frontend/storefront.html` | `#ecfdf5` | 1 | **Semantic status** | `background` | `.msg.ok` |
| `frontend/storefront.html` | `#fecaca` | 1 | **Semantic status** | `border` | `.msg.err` |
| `frontend/storefront.html` | `#fef2f2` | 1 | **Semantic status** | `background` | `.msg.err` |
| `frontend/storefront.html` | `#ffffff` | 2 | **Text** | `color` | `.cart-bar · header.hero` |

### ملاحظات إضافية على ألوان الرسوم والطبقة المجمّعة

- **كتلة Tailwind المجمّعة دون اتصال (`#tw-offline-compiled` في `frontend/index.html`):** تحتوي `12` لون Hex فريداً مولّداً آلياً من `frontend/tailwind-offline-compiler.js`: `#047857` (1x), `#059669` (1x), `#10b981` (2x), `#1565c0` (1x), `#15803d` (1x), `#b45309` (1x), `#d97706` (1x), `#dc2626` (2x), `#ef4444` (1x), `#f43f5e` (1x), `#f59e0b` (2x), `#ffffff` (2x).
- **ألوان الرسوم البيانية التنفيذية (JS SVG — `Chart/data visualization`):** تُرسم برمجياً داخل JavaScript (مثل اللون الذهبي `#c9a24a` لخط الربح في الثيم الزمردي) وتُصنّف جميعها ضمن `Chart/data visualization` ليُحفظ استقلالها في `DS-05`/`DS-06`.

## 6. جرد الخطوط (`font-family`) وقيم `border-radius` و`transition: all` (مرجع للخطوات التالية)

### `frontend/index.html`
- **عائلات الخطوط (`font-family`):** `'IBM Plex Sans Arabic', sans-serif`; `'JetBrains Mono', 'IBM Plex Sans Arabic', monospace`; `'Readex Pro', sans-serif`; `monospace`
- **قيم `border-radius` الفريدة (26):** `0`, `0.375rem`, `0.55rem`, `0.5rem`, `0.65rem`, `0.6rem`, `0.75rem`, `0.85rem`, `0.9rem`, `10px`, `12px`, `13px`, `14px`, `16px`, `18px`, `1rem`, `20px`, `22px`, `26px`, `28px`, `6px`, `8px`, `8px 8px 0 0`, `9999px`, `999px`, `9px`
- **تكرارات `transition: all`:** `0`

### `frontend/admin.html`
- **عائلات الخطوط (`font-family`):** `-apple-system, BlinkMacSystemFont, 'Segoe UI', Tahoma, Arial, sans-serif`; `inherit`; `ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`
- **قيم `border-radius` الفريدة (3):** `12px`, `18px`, `999px`
- **تكرارات `transition: all`:** `0`

### `frontend/landing.html`
- **عائلات الخطوط (`font-family`):** `'IBM Plex Sans Arabic', system-ui, -apple-system, sans-serif`; `'JetBrains Mono', 'IBM Plex Sans Arabic', monospace`; `'Readex Pro', 'IBM Plex Sans Arabic', sans-serif`; `inherit`
- **قيم `border-radius` الفريدة (15):** `10px`, `11px`, `12px`, `14px`, `16px`, `17px`, `22px`, `24px`, `26px`, `30px`, `36px`, `50%`, `54px 54px 26px 26px`, `999px`, `9px`
- **تكرارات `transition: all`:** `0`

### `frontend/storefront.html`
- **عائلات الخطوط (`font-family`):** `system-ui, -apple-system, 'Segoe UI', Tahoma, Arial, sans-serif`
- **قيم `border-radius` الفريدة (6):** `10px`, `12px`, `16px`, `20px`, `8px`, `999px`
- **تكرارات `transition: all`:** `0`
