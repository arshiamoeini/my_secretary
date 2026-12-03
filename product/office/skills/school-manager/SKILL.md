---
name: school-manager
description: Manage the school (آموزشگاه) end-to-end — record per-session attendance, auto-close terms (e.g. 13 sessions) with tuition invoices and guardian notification drafts, record payments, reschedule classes without conflicts, run the guardian outreach queue with human approval, draft Instagram content, and schedule nightly checks. Use whenever the user asks about attendance, terms, tuition, class schedules, calling parents, or Instagram content. Run `node ../school-run.mjs <action>` via bash WITHOUT any timeout argument (bash timeout is in SECONDS, max 600; these CLIs finish in seconds).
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

## ۱) گزارش روزانه و وضعیت
```bash
node ../school-run.mjs report
node ../school-run.mjs term-status --json "{\"class\":\"MAT-7\"}"
node ../school-run.mjs term-status --json "{\"student_id\":\"1001\"}"
```
`report`: کلاس‌های امروز (بر اساس روز هفته)، حضورغیابِ ثبت‌نشدهٔ امروز، پیشرفت ترم‌ها، ماندهٔ شهریه، وضعیت صف اطلاع‌رسانی.

## ۲) حضورغیاب هر جلسه (مهم‌ترین کار)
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
