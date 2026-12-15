---
name: school-manager
description: Manage the school (آموزشگاه) end-to-end — configure who may be called (contacts and call allowlists), student accounts and enrollment, classes and terms (add/reschedule/open a term), record per-session attendance, auto-close terms (e.g. 13 sessions) with tuition invoices and guardian notification drafts, record payments, run the guardian outreach queue with human approval, draft Instagram content, and schedule nightly checks. Use whenever the user asks about attendance, terms, tuition, class schedules, adding a student or class, authorizing a phone number, calling parents, or Instagram content. Run `node ../school-run.mjs <action>` via bash WITHOUT any timeout argument (bash timeout is in SECONDS, max 600; these CLIs finish in seconds) — or prefer the native tools school_contacts / school_roster / school_schedule for configuration.
---

# مدیر آموزشگاه

منطق دامنه قطعی و آزموده در `product/tools/school.mjs` است و از CLI اجرا می‌شود.
**همهٔ دستورهای زیر را از Bash با cwd همین پوشهٔ دفتر اجرا کن** (مسیر CLI نسبت به دفتر: `../school-run.mjs`).
خروجی همیشه یک خط JSON `{"type":"result", ...}` است؛ `ok:false` یعنی خطا با `code` و `error` — دلیل را به فارسی گزارش کن و دور نزن.

```bash
node ../school-run.mjs <action> --json '<args>'
```

**مهم — واحد timeout در ابزار bash «ثانیه» است** (پیش‌فرض ۱۲۰، سقف ۶۰۰). برای این CLIها اصلاً timeout نده یا `timeout=60` بگذار؛ هرگز مقدار میلی‌ثانیه‌ای مثل 120000 نفرست (رد می‌شود). این دستورها در چند ثانیه تمام می‌شوند؛ `run_in_background` لازم نیست.

اکشن‌ها: `report` `attendance` `term-status` `term-check` `payment` `reschedule` `outreach` `content`

## ۰) کارهای پیکربندی — ابزارهای تابعی (به‌جای ساختن رشتهٔ bash)

سه ابزار native داری function calling برای **تنظیمات** دفتر هست؛ آن‌ها را به CLI ترجیح بده:

| ابزار | برای چه | opها |
|---|---|---|
| `school_contacts` | چه کسی اجازهٔ تماس دارد (دفترچهٔ مخاطب + allowlist هر دو پل) | `list` `add` `remove` `allowlist_status` |
| `school_roster` | حساب یک دانش‌آموز | `add_student` `update_student` `enroll` |
| `school_schedule` | کلاس‌ها و ترم‌ها | `add_class` `update_class` `remove_class` `set_time` `add_term` |

- نوشتن‌ها از همان `school-run.mjs` و `product/tools/school-admin.mjs` می‌گذرد؛ نتیجهٔ JSON
  (`ok:false` با `code` و `error` فارسی) را دست‌نخورده گزارش کن و دروازه را دور نزن.
- **`confirmed_by` = نام مالک، فقط وقتی خودش در همین گفت‌وگو صریحاً خواسته.** برای افزودن/لغو
  مخاطب مجاز، تغییر `allow_contact` و حذف کلاس الزامی است؛ اگر نداری، ابزار رد می‌شود —
  از مالک بپرس، نه اینکه خودت پر کنی.
- `contact-add` شماره را نرمال می‌کند (09131078795) و در **هر دو** allowlist (GSM و بله) و جدول
  شناسه‌ها ثبت می‌کند؛ اگر فقط یکی را می‌خواهی، همان یکی را بده. برای ثبت شخص **بدون** مجوز
  تماس `contact.for_calls=false`.
- عضویت در allowlist ≠ اجازهٔ تماس: هر تماس واقعی دستور تازهٔ مالک + دروازهٔ dial اپراتور را
  می‌خواهد. این ابزارها هیچ‌وقت `allow_dial`/سقف/بودجه را عوض نمی‌کنند (و رد می‌شوند اگر کسی بخواهد).
- اگر سرویس پاسخ‌گوی بله بالا باشد، allowlist جدید را تا راه‌اندازی مجدد نمی‌بیند
  (نتیجه‌ها این را در `restart_required` می‌گویند) — به مالک بگو.

همان کارها با CLI (برای اپراتور و تست): `contact-list` `contact-add` `contact-remove`
`allowlist-status` `student-add` `student-update` `student-enroll` `class-add` `class-update`
`class-remove` `class-set-time` `term-add` — با گزینهٔ `--confirmed-by "نام مالک"`:

```bash
node ../school-run.mjs allowlist-status
node ../school-run.mjs contact-add --json "{\"name\":\"مهدی رضایی\",\"relationship\":\"پدر علی\",\"phone\":\"09131078795\",\"bale_id\":\"1205720339\",\"student_id\":\"1002\"}" --confirmed-by "آرشیا"
node ../school-run.mjs class-add --json "{\"code\":\"CHM-8\",\"name\":\"شیمی هشتم\",\"teacher\":\"خانم نادری\",\"day\":\"سه‌شنبه\",\"start\":\"17:00\",\"end\":\"18:30\",\"capacity\":8}"
node ../school-run.mjs student-enroll --json "{\"student_id\":\"1004\",\"class\":\"CHM-8\",\"op\":\"add\"}"
node ../school-run.mjs term-add --json "{\"code\":\"1404-zemestan\",\"name\":\"زمستان ۱۴۰۴\",\"class\":\"CHM-8\",\"sessions\":13,\"tuition\":4800000}"
```

## ۱) گزارش روزانه و وضعیت
```bash
node ../school-run.mjs report
node ../school-run.mjs term-status --json "{\"class\":\"MAT-7\"}"
node ../school-run.mjs term-status --json "{\"student_id\":\"1001\"}"
```
`report`: کلاس‌های امروز (بر اساس روز هفته)، حضورغیابِ ثبت‌نشدهٔ امروز، پیشرفت ترم‌ها، ماندهٔ شهریه، وضعیت صف اطلاع‌رسانی.

## ۲) حضورغیاب هر جلسه (مهم‌ترین کار)
**راه سریع (همیشه این را ترجیح بده):** مالک فقط می‌گوید چه کسانی غایب/دیر بودند. اگر شناسه‌ها را نداری، اول فهرست کلاس را بگیر (چیزی نمی‌نویسد) و همان را یک‌خطی بپرس:
```bash
node ../school-run.mjs attendance --json "{\"class\":\"MAT-7\",\"roll\":true}"
# مالک جواب داد «۱۰۰۲ غایب» یا «همه حاضر»:
node ../school-run.mjs attendance --json "{\"class\":\"MAT-7\",\"absent\":\"1002\"}"
node ../school-run.mjs attendance --json "{\"class\":\"MAT-7\",\"absent\":\"\"}"
node ../school-run.mjs attendance --json "{\"class\":\"MAT-7\",\"absent\":\"1001 و 1002\",\"tardy\":\"1003\",\"reason\":\"بیماری\",\"excused\":true}"
```
- در حالت سریع دانش‌آموزانِ فهرست‌نشده خودکار `present` می‌شوند؛ ارقام فارسی پذیرفته می‌شوند؛ `absent:""` یعنی همه حاضر. شناسهٔ غیرعضو → `not-enrolled`.
- هر ثبت (سریع یا کامل) یک خط audit در `log/attendance-<date>.md` می‌نویسد.

**حالت کامل** (وقتی وضعیت تک‌تک دانش‌آموزان یا منبعِ خبرِ ولی مهم است):
```bash
node ../school-run.mjs attendance --json "{\"class\":\"MAT-7\",\"date\":\"2026-12-05\",\"records\":[{\"student_id\":\"1001\",\"status\":\"present\"},{\"student_id\":\"1002\",\"status\":\"absent\",\"reason\":\"بیماری\",\"excused\":true,\"reported_by\":\"guardian phone\"}]}"
```
- status: `present|absent|tardy`؛ غیبت موجه `excused:true`.
- `session_no` خودکار شمرده می‌شود؛ ثبت همان تاریخ دوباره = ادغام ردیف‌ها (جلسهٔ جدید نمی‌سازد).
- **ثبت حضور خودکار پایان ترم را بررسی می‌کند**: اگر جلسات برگزارشده به عدد ترم (مثلاً ۱۳) برسد، برای هر دانش‌آموز صورتحساب شهریه + پیش‌نویس اطلاع به ولی ساخته می‌شود (`term_close` در خروجی).
- ۳ غیبت غیرموجه در ترم → پیش‌نویس هشدار به ولی.

## ۳) پایان ترم و شهریه
```bash
node ../school-run.mjs term-check
node ../school-run.mjs payment --json "{\"student_id\":\"1001\",\"term\":\"1404-paeez\",\"amount\":4500000,\"method\":\"card\",\"note\":\"واریز کامل\"}"
```
- `term-check` همهٔ ترم‌های جاری را بررسی می‌کند (ماشهٔ پشتیبان؛ ماشهٔ اصلی هنگام attendance است).
- صورتحساب در `data/payments/payments.csv` (status=due)، نامه در `email/outbox/billing-<term>-<student>.txt`، گزارش در `log/billing-<date>.md`.
- پرداخت partial هم پذیرفته می‌شود؛ مانده خودکار حساب می‌شود.

## ۴) جابه‌جایی کلاس
```bash
node ../school-run.mjs reschedule --json "{\"class\":\"MAT-7\",\"day\":\"چهارشنبه\",\"start\":\"18:00\",\"end\":\"19:30\"}"
```
- تداخل معلم/دانش‌آموز مشترک → `code:"conflict"` با فهرست تداخل‌ها؛ تغییر نده، گزینهٔ دیگری پیشنهاد کن.
- تغییر موفق → ثبت در `log/schedule-changes-<date>.md` + پیش‌نویس اطلاع به اولیای کلاس.

## ۵) اطلاع‌رسانی به اولیا (دروازهٔ انسانی)
```bash
node ../school-run.mjs outreach --json "{\"op\":\"list\",\"status\":\"draft\"}"
node ../school-run.mjs outreach --json "{\"op\":\"approve\",\"id\":\"NTF-20261205-001\"}" --approved-by "آرشیا"
node ../school-run.mjs outreach --json "{\"op\":\"send\",\"id\":\"NTF-20261205-001\"}" --dry-run
node ../school-run.mjs outreach --json "{\"op\":\"send\",\"id\":\"NTF-20261205-001\"}"
```
- **هرگز خودت approve نکن.** پیش‌نویس‌ها را به مالک نشان بده؛ فقط پس از تأیید صریح او، نام خودش را در `--approved-by` بگذار.
- `send` فقط روی `queued`؛ کانال = تماس صوتی (`phone_call_task` همان پل است). پیش‌فرض محصول شبیه‌ساز است (`PHONE_SIMULATE=1`) — تماس واقعی نیاز به گوشی + مسیر صدا + `PHONE_ALLOW_DIAL=1` + allowlist دارد و دروازه‌های پل (سقف ساعتی، بودجهٔ $0.15/تماس) هرگز قابل دورزدن نیستند.
- برای اطمینان اول `--dry-run`؛ نتیجهٔ ارسال در `log/calls-<date>.md` و `call_id` لینک به audit پل است.
- پیامک/واتس‌اپ وجود ندارد؛ ادعای ارسال نکن. نامهٔ نوشتاری در `email/outbox/` است.

## ۶) محتوای اینستاگرام
```bash
node ../school-run.mjs content --json "{\"topic\":\"ثبت‌نام ترم زمستان\",\"class\":\"MAT-7\",\"type\":\"تبلیغ ثبت‌نام\"}"
node ../school-run.mjs content --json "{\"topic\":\"نمایشگاه پروژه‌های دانش‌آموزان\"}" --live
```
- پیش‌نویس کپشن فارسی + تقویم در `data/marketing/`؛ `--live` کپشن را با مدل Aval می‌سازد (بدون کلید، قالب محلی).
- تصویر: skill `image-generation` — راه‌انداز محصول `OPENAI_API_KEY`/`OPENAI_API_BASE` را روی Aval ست می‌کند، پس همان skill با مدل‌های Aval (مثلاً `gpt-image-2.5-flare`) کار می‌کند. timeout دست‌کم ۶۰۰ ثانیه.
- **انتشار خودکار وجود ندارد**؛ پست نهایی را مالک دستی منتشر می‌کند. وضعیت calendar را پس از انتشار دستی به `published` تغییر نده مگر مالک بگوید.

## ۷) کار زمان‌دار (scheduler)
هر شب بررسی پایان ترم‌ها + حضورغیابِ ثبت‌نشده + صف‌های منتظر تأیید:
```
scheduler: action=create, name="بررسی شبانهٔ آموزشگاه",
  ai_task="گزارش روزانهٔ آموزشگاه را با node ../school-run.mjs report بگیر؛ برای هر کلاسِ امروز که حضورغیابش ثبت نشده به مالک یادآوری کن؛ term-check را اجرا کن و پیش‌نویس‌های جدید اطلاع‌رسانی را برای تأیید فهرست کن؛ هرگز خودت approve/send نکن.",
  schedule_type=cron, schedule_value="0 21 * * *", timezone="Asia/Tehran"
```
- ذخیره در `scheduler/tasks.json` همین دفتر (با `schedule/` برنامهٔ کلاس اشتباه نشود).
- تست فوری: از کنسول وب `/api/scheduler` با run-now، یا یک تسک `once` با `+2m`.

## دادهٔ نمونه
`data/roster/students.csv`، `data/schedule/classes.json`، `data/terms/terms.json` نمونه‌اند (دو کلاس، ترم ۱۳ جلسه‌ای). مالک باید دادهٔ واقعی را جایگزین کند؛ قالب‌ها در `data/README.md`.
