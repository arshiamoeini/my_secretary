# مدیر آموزشگاه — MVP (منشی + مدیریت کامل)

معماری سه‌لایه بر اساس نتیجهٔ بنچمارک‌ها (تصمیم 2026-11-29) + لایهٔ دامنهٔ آموزشگاه (2026-12-02):

| لایه | چیست | چرا |
|---|---|---|
| **محصول** | **CowAgent** (`tools/CowAgent`، کنسول وب فارسی‌سازِ UI در `http://127.0.0.1:9899`) | برندهٔ بنچمارک برای «محصولی که می‌توان سامانهٔ تلفن به آن وصل کرد» — 17/17، میانهٔ 42.7s؛ memory، skills، ابزارهای فایل، پرسونا و **scheduler** دارد |
| **موتور تماس** | **حلقهٔ Vanilla ReAct** (`product/agent/loop.mjs` → `product/phone-run.mjs`) | برندهٔ بنچمارک تماس: پاسخ 18.3s؛ `phone_call_task` کل یک تماس را در یک فرایند Node می‌راند |
| **پل تلفن** | `tools/phone-bridge` | صوت فارسی پین‌شده (TTS `eleven_v4_turbo`، STT `scribe_v2`)، شبیه‌ساز، و همهٔ دروازه‌های ایمنی (allowlist، سقف ساعتی، بودجهٔ $0.15/تماس، `PHONE_ALLOW_DIAL`، announce_ai) |
| **دامنهٔ آموزشگاه** | **`product/tools/school.mjs` + `product/school-run.mjs`** | منطق قطعی و آزمودنیِ حضورغیاب، ترم/شهریه، برنامهٔ کلاس، صف اطلاع‌رسانی اولیا و محتوای اینستاگرام — مستقل از حافظهٔ مدل، با audit کامل |

مغز همهٔ لایه‌ها یک مدل پین‌شده است: **`grok-4-fast-non-reasoning`** از Aval.ai (برندهٔ `tools/phone-bridge/bench/RESULTS.md`).

## قابلیت‌های مدیر آموزشگاه (نیازمندی کارفرما، 2026-12-02)

| نیازمندی | پیاده‌سازی |
|---|---|
| حضورغیاب هر جلسه (درد اصلی: فراموشی) | `attendance` — یک CSV به جلسه با `session_no` خودکار؛ یادآوری روزانه با scheduler |
| پایان ترم ۱۳ جلسه‌ای → پیام به ولی | ماشهٔ خودکار هنگام ثبت حضور + `term-check` پشتیبان: صورتحساب شهریه + پیش‌نویس تماس/نامه به ولی |
| حسابداری/شهریه | `payment` — صورتحساب due/partial/paid، اقساط، مانده‌گیری خودکار، گزارش `log/billing-*` |
| هماهنگی کلاس‌ها/جابه‌جایی ساعت | `reschedule` — رد تداخل معلم/دانش‌آموز، ثبت تغییر، پیش‌نویس اطلاع به اولیا |
| زنگ به اولیا / جواب تلفن | صف `outreach` (draft→queued→sent) + `phone_call_task`؛ **تأیید انسانی الزامی** (`approved_by`) |
| برنامه‌ریزی خودش | ابزار `scheduler` کو (cron/timezone تهران) — الگوی کار شبانه در skill |
| محتوای اینستاگرام | `content` — کپشن فارسی (قالب یا `--live` با مدل Aval) + تقویم؛ تصویر با skill image-generation روی بک‌اند Aval |
| فروش/سایت | **غایب — زیرساخت خارجی لازم** (درگاه پرداخت، Graph API اینستاگرام، میزبانی عمومی). پرداخت‌ها دستی ثبت می‌شوند؛ انتشار پست دستی با مالک |

پیامک/واتس‌اپ در پل ممنوع است (قاعدهٔ NEXT-AGENT پل: بدون سرویس تلفنی ثالث)؛ کانال اطلاع‌رسانی = تماس صوتی فارسی + بایگانی نوشتاری در `email/outbox/`.

## کانال بله (جایگزین موقت GSM — تصمیم 2026-12-03)

تماس صوتی می‌تواند به‌جای سیم‌کارت، از **اکانت شخصی بلهٔ مالک** برود (`tools/bale-bridge` — balenova + LiveKit + همان صدای Aval). تست زندهٔ دوطرفه با نظارت مالک انجام شد (۱۰۳ ثانیه، $0.0165).

```bat
set PHONE_CHANNEL=bale
node product/phone-run.mjs --to <Bale user_id> --task "..." --dry-run
```

- **مقصد = شناسهٔ عددی بله** (نه شمارهٔ تلفن). شناسهٔ ولی‌ها باید در `BALE_ALLOWLIST` و roster باشد.
- دروازه‌ها: `BALE_ALLOW_DIAL` (پیش‌فرض خاموش)، allowlist، سقف ۳ تماس/ساعت، بودجهٔ $0.15/تماس.
- لاگین یک‌بار: `tools\bale-bridge\.venv\Scripts\python.exe tools\bale-bridge\login.py --phone 09...` (کد تأیید در `state/code.txt`).
- کانال پیش‌فرضِ کتابخانه‌ها همان `gsm` است، ولی **کنسول CowAgent از 2026-12-03 پیش‌فرض `bale` بالا می‌آید** (`cow/launch.mjs`؛ با `PHONE_CHANNEL=gsm` در env برگشت‌پذیر است).
- **مهارت دفتر:** `office/skills/bale-call/SKILL.md` به ایجنت یاد می‌دهد با دستور مالک تماس بله بگیرد (`phone_call_task` با شناسهٔ عددی) و تماس ورودی را جواب دهد. CLI دستی: `node product/bale-run.mjs <action>` (readiness/dial/say/listen/hangup/status/call-log/contacts — همان قرارداد school-run).
- پاسخ‌گویی تماس ورودی: سرویس `answerer` پل (`BALE_ALLOW_ANSWER=1` + allowlist) سلام فارسی می‌گوید و کنترل را به همان CLI می‌سپارد؛ **مغز گفت‌وگوی ورودی خود ایجنت است** (حلقهٔ listen→say در skill). شروع سرویس فقط با دستور صریح مالک + ثبت تأیید در `log/bale-approvals-<date>.md` دفتر.
- `phone_readiness` در CowAgent کانال‌آگاه است: با `PHONE_CHANNEL=bale` آمادگی پل بله (session/livekit/ffmpeg/کلید/دروازه‌ها) را گزارش می‌دهد.

## اجرا

```
node product/cow/launch.mjs        # محصول اصلی — کنسول CowAgent روی 9899
node product/server.mjs            # پنل اپراتور تلفن — روی 8787 (اختیاری)
node --test product/test/          # تست‌های آفلاین (64)

# CLI دامنه (از ریشهٔ مخزن؛ یا از office با ../school-run.mjs):
node product/school-run.mjs report
node product/school-run.mjs attendance --json "{\"class\":\"MAT-7\",\"records\":[{\"student_id\":\"1001\",\"status\":\"present\"}]}"
node product/school-run.mjs term-check
node product/school-run.mjs outreach --json "{\"op\":\"approve\",\"id\":\"NTF-…\"}" --approved-by "نام مالک"
node product/school-run.mjs outreach --json "{\"op\":\"send\",\"id\":\"NTF-…\"}" --dry-run
node product/school-run.mjs content --json "{\"topic\":\"ثبت‌نام ترم زمستان\"}" --live

# CLI پل بله (از office با ../bale-run.mjs؛ skill bale-call از همین استفاده می‌کند):
node product/bale-run.mjs readiness
node product/bale-run.mjs dial --to 2006603165 --greeting "سلام" --dry-run
node product/bale-run.mjs listen --seconds 8
```

- **کنسول CowAgent** = رابط گرافیکی محصول: گفت‌وگو با مدیر آموزشگاه، Management، Monitor. skillهای `office/skills/school-manager/` و `office/skills/bale-call/` گردش‌کارها را به ایجنت یاد می‌دهند (CLI از Bash با cwd=office). ابزارهای `phone_call_task`، `phone_readiness` و `scheduler` ثبت‌اند؛ کانال تماس پیش‌فرض کنسول **بله** است.
- **پنل اپراتور** = کنترل دستی پل تلفن (dry-run، گوش بده/بگو/قطع، readiness، دفترچهٔ تماس).
- راه‌انداز کلید Aval را فقط از مسیر استاندارد پل می‌خواند و **فقط در env** می‌گذارد (`custom_api_key`، `AVAL_API_KEY`، و `OPENAI_API_KEY`/`OPENAI_API_BASE` برای skill تصویر روی Aval) — هیچ کلیدی روی دیسک نوشته نمی‌شود.
- **واحد timeout در bash کو «ثانیه» است (سقف ۶۰۰)**؛ برای CLIهای دامنه اصلاً timeout داده نشود (در AGENT.md و skill تذکر داده شده).

## ساختار

```
product/
├── cow/launch.mjs            راه‌انداز CowAgent (env-only، بدون کلید روی دیسک)
├── phone-run.mjs             سرویس تماس vanilla — CLI یک‌تماسه با خروجی JSONL
├── school-run.mjs            سرویس دامنه — CLI یک‌عملیاتی با خروجی JSON result
├── bale-run.mjs              CLI پل بله برای skill دفتر (readiness/dial/say/listen/hangup/status/call-log/contacts)
├── agent/                    حلقهٔ Vanilla ReAct + پرسونای فارسی (منشی+مدیر) + پاسخ‌گرهای mock
├── tools/                    ابزارهای فایل sandbox، نگاشت تلفن، و منطق دامنه (school.mjs)
├── server.mjs                پنل اپراتور تلفن (8787)
├── public/                   UI پنل اپراتور (RTL فارسی)
├── office/                   دفتر آموزشگاه = workspace CowAgent
│   ├── AGENT.md/RULE.md      نقش مدیر + قواعد نوشتن/تأیید/حریم خصوصی
│   ├── policies/handbook.md  آیین‌نامه (غیبت موجه، هشدار ۳ غیبت، احراز هویت ولی، مهلت ۷ روز)
│   ├── data/                 roster، schedule/classes، terms (۱۳ جلسه)، attendance، payments، outreach، marketing
│   ├── skills/school-manager/  گردش‌کارهای CLI + scheduler + اینستاگرام
│   ├── skills/bale-call/       تماس صوتی بله: خروجی با دستور مالک + پاسخ‌گویی ورودی با اجازهٔ صریح
│   └── scheduler/tasks.json  کارهای زمان‌دار (ذخیرهٔ خود کو)
├── cow/data/                 دادهٔ اجرای CowAgent (gitignore)
└── test/                     تست‌های آفلاین (node:test — 64)
```

تغییرات بدنهٔ CowAgent (fork، خارج از گیت):
1. ثبت دو ابزار تلفن در `agent/tools/__init__.py` + پکیج `agent/tools/phone/phone.py` (با `tools.phone` قابل خاموشی؛ پیش‌فرض `dry_run=true`). از 2026-12-03 کانال‌آگاه: با `PHONE_CHANNEL=bale` توضیح مقصد = شناسهٔ عددی بله و `phone_readiness` از `product/bale-run.mjs readiness` گزارش می‌گیرد.
2. `models/openai_compatible_bot.py`: پارامترهای `frequency_penalty`/`presence_penalty` فقط وقتی غیرصفر باشند ارسال می‌شوند — Aval برای grok حتی مقدار ۰ را با **403 permission_denied** رد می‌کند (ریشه‌یابی زنده 2026-12-02). برای بقیهٔ ارائه‌دهندگان بی‌اثر است.

## حالت‌ها

| حالت | شرط | خرج |
|---|---|---|
| تماس شبیه‌ساز | پیش‌فرض (`PHONE_SIMULATE=1`) | صفر — تماس اسکریپت‌شده؛ صف outreach کامل قابل تست |
| نمایشی (`--mock`) | بدون کلید یا `--mock` | صفر — بدون LLM، رانندهٔ قطعی |
| چت/تماس زنده | شارژ Aval + کلید در `AVAL_API_KEY` | توکن مدل (~$0.01/تسک) + صوت طبق بودجهٔ پل |
| محتوای زنده | `content --live` | چند صد توکن مدل Aval |
| dial واقعی | + گوشی اندروید، مسیر صدا، `PHONE_ALLOW_DIAL=1` و allowlist | دروازه‌های پل فعّال |

## مسیر زنده‌شدن

1. شارژ حساب Aval → چت زنده در کنسول (تأییدشده 2026-12-02: گزارش CLI از طریق bash + پاسخ فارسی؛ scheduler با run-now تست شد).
2. کار شبانه: در کنسول بگویید «هر شب ساعت ۲۱ گزارش آموزشگاه و پایان ترم‌ها را بررسی کن» — skill الگوی cron آماده دارد (`0 21 * * *`، Asia/Tehran).
3. دادهٔ نمونه (`data/roster|schedule|terms`) را با دادهٔ واقعی آموزشگاه جایگزین کنید؛ شمارهٔ اولیا را به allowlist پل اضافه کنید.
4. `node tools/phone-bridge/src/cli.mjs readiness` → گوشی + مسیر صدا → L1–L6 طبق `tools/phone-bridge/NEXT-AGENT.md`.
5. تماس واقعی فقط برای شماره‌های allowlist و با تأیید صریح اپراتور (`approved_by` در صف outreach + `PHONE_ALLOW_DIAL`).

## یادداشت امنیتی

- کلید هاردکدشدهٔ قدیمی در تاریخچهٔ گیت (`benchmark/adapters/vanilla.mjs`) با کلید فعلی چرخش شده؛ پاک‌سازی تاریخچه همچنان توصیه می‌شود.
- هر دو سرور فقط روی `127.0.0.1` گوش می‌دهند؛ سرویس شبکه‌ای بدون احراز هویت ممنوع.
- دروازهٔ انسانی اطلاع‌رسانی: ایجنت هرگز خودش `approve` نمی‌کند؛ `send` فقط روی `queued` و از دروازه‌های پل می‌گذرد.
- CowAgent در workspace دفتر فایل‌های scaffolding خودش را می‌سازد (رفتار شناخته‌شده، گزارش بنچمارک §7.5) — در `product/office` می‌ماند.
