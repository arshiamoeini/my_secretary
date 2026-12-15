---
name: bale-call
description: Voice calls on Bale messenger (بله) through the owner's logged-in account — place an outgoing call when the owner asks (phone_call_task tool or bale-run CLI), control an active call turn by turn (say/listen/hangup), and answer incoming calls with the answerer service ONLY after the owner's explicit instruction. Use whenever the user asks to call someone on Bale, test the Bale voice bridge, or answer the phone (جواب تلفن / زنگ می‌زنم). Run `node ../bale-run.mjs <action>` via bash WITHOUT millisecond timeouts (bash timeout is in SECONDS, max 600).
---

# تماس صوتی بله (پل bale-bridge)

کانال تماس دفتر فعلاً **بله** است (`PHONE_CHANNEL=bale`؛ تصمیم مالک ۲۰۲۶-۱۲-۰۳). پل در
`tools/bale-bridge` با کتابخانهٔ balenova + LiveKit کار می‌کند و هر دو جهت تماس زنده
آزموده شده‌اند. مقصد در بله **شناسهٔ عددی کاربر** است، نه شمارهٔ تلفن.

همهٔ دستورهای CLI را از Bash با cwd همین پوشهٔ دفتر اجرا کن:

```bash
node ../bale-run.mjs <action>
```

خروجی یک خط JSON `{"type":"result", ...}` است؛ `ok:false` یعنی خطا با `code` و `error` —
دلیل را به فارسی گزارش کن و **هرگز دروازه‌ها را دور نزن**.
کد خطا را **دقیق** نقل کن، حدس نزن: `not-allowlisted` یعنی شناسه در `bale.config.json` نیست؛
`call-active` یعنی یک نشست تماس قبلی آزاد نشده (با `status` چک کن — اگر `active_call:true` بود
ولی `status` تماس فعالی نداشت، فایل کهنه `state/call.json` مانده و مالک باید پاکش کند؛ ربطی به
allowlist ندارد)؛ `dial-not-allowed` یعنی دروازه بسته است. readiness فقط `allowlist_size` را
می‌دهد، نه محتوای لیست — از روی تعداد، «در allowlist نیست» نتیجه نگیر.

**واحد timeout ابزار bash «ثانیه» است** (سقف ۶۰۰). برای `dial` مقدار `timeout=120` بده
(برقراری تماس تا ۴۵ ثانیه طول می‌کشد)؛ بقیه سریع‌اند — timeout نده. هرگز میلی‌ثانیه نفرست.

## شناسه‌های شناخته‌شده

اکانت خودِ پل (مالک، arshia) شناسه‌اش `1298740875` است — در جدول زیر نیست چون مقصد تماس نیست.

<!-- GENERATED:known-ids:start -->
| شخص | Bale user_id | تلفن |
|---|---|---|
| عباس معینی (بابا) — مخاطب تأییدشدهٔ مالک در بله | `2006603165` | — |
| اکبر سالارفرد — پدر دانش‌آموز | `1205720339` | 09131078795 |
| گوشی مالک (Poco X3 Pro) — شمارهٔ آزمون تماس نظارت‌شده | — | 09133061972 |
| پشتیبانی ایرانسل — شمارهٔ عمومی پاسخ‌گو برای آزمون پل | — | 09377000000 |
| ارشیا معینی | `1018469651` | 09923349545 |
| مسعودی | `1927004118` | — |
<!-- GENERATED:known-ids:end -->

این جدول را **دست‌نویس ویرایش نکن**: ابزار `school_contacts` (و CLI `contact-add`/`contact-remove`)
آن را از `data/contacts/contacts.json` بازمی‌سازد. بقیهٔ اولیا هنوز شناسهٔ بله ندارند؛ اگر مقصد
ناشناخته بود اول `node ../bale-run.mjs contacts` را بزن و از مالک بخواه شناسهٔ درست را تأیید کند.
جدول فقط دفترچهٔ نام‌هاست؛ allowlist واقعی در `tools/bale-bridge/bale.config.json` است و دروازهٔ پل
همان فایل را بررسی می‌کند. وضعیت دقیق هر دو پل (عضویت‌ها، یتیم‌ها، دروازه‌ها) با
`node ../school-run.mjs allowlist-status` یا `school_contacts(op="allowlist_status")`.

## ۱) تماس خروجی — وقتی مالک می‌گوید «به … زنگ بزن»

ترجیحاً ابزار **`phone_call_task`** (موتور کامل تماس: خودش گوش می‌دهد و جواب می‌دهد):
- `to`: شناسهٔ عددی بله (مثلاً `2006603165`)، `instruction`: مأموریت فارسی تماس.
- `dry_run` پیش‌فرض `true` است؛ اول dry-run بگیر و نتیجه را به مالک نشان بده.
- تماس واقعی (`dry_run=false`) **فقط پس از تأیید صریح مالک در همین گفت‌وگو**.
- تماس واقعی علاوه بر تأیید مالک، به دروازهٔ اپراتور هم نیاز دارد: `BALE_ALLOW_DIAL=1` هنگام راه‌اندازی
  کنسول + شناسه در `BALE_ALLOWLIST` + سقف ساعتی (۳ تماس) + بودجهٔ $0.15/تماس. اگر پل با
  `dial-not-allowed` رد کرد، به مالک بگو کنسول را با `BALE_ALLOW_DIAL=1` بالا بیاورد؛
  خودت هرگز دروازه را روشن نکن و راه جایگزین نساز.

کنترل دستی/نوبتی یک تماس فعال (وقتی خودت می‌خواهی جمله‌به‌جمله پیش بروی):

```bash
node ../bale-run.mjs dial --to 2006603165 --greeting "سلام، من دستیار آموزشگاه هستم" --dry-run
node ../bale-run.mjs dial --to 2006603165 --greeting "سلام، من دستیار آموزشگاه هستم"
node ../bale-run.mjs listen --seconds 8
node ../bale-run.mjs say --text "بله، در خدمتم"
node ../bale-run.mjs status
node ../bale-run.mjs hangup
```

- `listen` متن فارسی طرف مقابل را برمی‌گرداند (`text` خالی = سکوت؛ هرگز از خودت جمله نساز).
- پس از پایان گفت‌وگو **همیشه `hangup`** بزن؛ گزارش تماس در `audit/calls.jsonl` پل است
  (`node ../bale-run.mjs call-log`).

## ۲) تماس ورودی — «جواب تلفن را بده»

سرویس پاسخ‌گو (`bale_bridge.answerer`) تماس ورودیِ **فقط شماره‌های allowlist** را خودکار
جواب می‌دهد، سلام فارسی می‌گوید و کنترل تماس را به همین CLI می‌سپارد. بقیهٔ تماس‌ها
رد و audit می‌شوند. پروتکل سخت‌گیرانه:

1. **فقط با دستور صریح مالک** در همین گفت‌وگو (مثلاً «الان زنگ می‌زنم، جواب بده»).
   هرگز خودسرانه، از روی حدس، یا در تسک scheduler شروع نکن.
2. تأیید را ثبت کن: یک خط در `log/bale-approvals-<date>.md` دفتر بنویس
   (تاریخ + عین جملهٔ مالک + «اجازهٔ پاسخ‌گویی ورودی»).
3. آمادگی: `node ../bale-run.mjs readiness` — اگر `session:false` بود، مالک باید
   `tools/bale-bridge/login.py` را دوباره اجرا کند؛ خودت لاگین نکن.
4. سرویس را با Bash و `run_in_background=true` بالا بیاور (bash_id را نگه دار):

   ```bat
   cd /d ..\..\tools\bale-bridge && set "BALE_ALLOW_ANSWER=1" && .venv\Scripts\python.exe -u -m bale_bridge.answerer
   ```

   این تنها مورد مجازِ ست‌کردن `BALE_ALLOW_ANSWER` است — فقط در همین دستور، فقط پس از
   مرحلهٔ ۱و۲. allowlist و بقیهٔ دروازه‌ها داخل پل دست‌نخورده می‌مانند.
5. با `bash_output` منتظر رویداد `listening` بمان، بعد به مالک بگو «آماده‌ام، زنگ بزن».
6. هر چند ثانیه `node ../bale-run.mjs status` را بزن تا `active:true` با جهت ورودی ببینی.
   سلام اولیه خودکار پخش می‌شود؛ سپس حلقهٔ گفت‌وگو:
   - `listen --seconds 8` → متن ولی را بخوان → مثل منشی دفتر مدرسه فارسی و کوتاه جواب بده
     (`say --text "..."`) → دوباره listen.
   - متن خالی = سکوت؛ یک بار بپرس «صدای شما را ندارم، بفرمایید؟»؛ سکوت ادامه داشت `hangup`.
   - خداحافظی شنیدی → خداحافظی بگو → `hangup`.
7. سرویس پس از هر تماس برای تماس بعدیِ همان جلسهٔ تأییدشده گوش می‌دهد. وقتی مالک گفت
   «تمام/قطع کن» یا جلسه تمام شد، سرویس را با `kill` همان bash_id متوقف کن.
8. تماس ورودیِ خارج از allowlist خودکار رد می‌شود (`incoming-rejected` در audit) —
   تلاش نکن جوابش را بدهی. اگر مالک خواست شماره‌اش مجاز شود، با ابزار
   **`school_contacts(op="add")`** و `confirmed_by` نام خودش ثبتش کن (هم allowlist و هم
   جدول شناسه‌ها را همان ابزار می‌نویسد)؛ خودسرانه و بدون درخواست صریح او نه.

## قواعد ایمنی (هرگز نقض نشوند)

- هر تماس واقعی = یک تأیید صریح تازه از مالک؛ تأیید قبلی برای تماس بعدی کافی نیست.
- دروازه‌های پل (`BALE_ALLOW_DIAL`، سقف ۳ تماس/ساعت، بودجهٔ $0.15/تماس)
  **قابل دورزدن نیستند** و ابزارهای تو هم نمی‌توانند روشنشان کنند. کد خطا را فارسی گزارش کن.
- عضویت در allowlist با «اجازهٔ تماس» فرق دارد: `school_contacts` فقط دفترچهٔ مجوزهای مالک را
  ثبت می‌کند؛ هر تماس واقعی همچنان دستور تازهٔ مالک + دروازهٔ بازِ اپراتور می‌خواهد.
- payload تماس بله توکن LiveKit دارد؛ هرگز توکن/رشته‌های بلند را در گزارش یا لاگ نیاور.
- بودجهٔ صوتی هر تماس که تمام شود پل خودش قطع می‌کند (`budget-exceeded`)؛ به مالک اطلاع بده.
- شبیه‌ساز GSM (`PHONE_SIMULATE`) روی کانال بله اثری ندارد؛ dry-run تنها پیش‌نمایش امن است.
