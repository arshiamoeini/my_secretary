# پل تماس صوتی بله (bale-bridge)

تماس صوتی زنده در پیام‌رسان **بله** با اکانت شخصی مالک — جایگزین موقت مسیر GSM در `tools/phone-bridge`.

- کتابخانه: [`balenova`](https://github.com/iliasync/balenova) 0.5.0 (کلاینت غیررسمی اکانت بله) + `livekit` 1.3.0
- صدا: همان جفت پین‌شدهٔ Aval — TTS `eleven_v4_turbo`، STT `scribe_v2` (فارسی)
- FFmpeg: از vendor پل تلفن (`tools/phone-bridge/vendor/ffmpeg/ffmpeg.exe`)

## معماری

```
محصول (Node) ──spawn──> python -m bale_bridge.cli <command>   → JSON یک‌خطی
                              │ dial (detached)
                              ▼
                    bale_bridge.server  ← یک فرایند per تماس
                    balenova Client (نشست sessions/owner.session)
                    StartCall → LiveKit Room
                      ├─ ارسال: Aval TTS → ffmpeg → PCM 48k → AudioSource (فریم ۱۰ms)
                      └─ دریافت: AudioStream ترک راه‌دور → بافر → WAV 16k → Aval STT
                    کنترل: TCP 127.0.0.1:<port> (state/call.json)
```

## دروازه‌های ایمنی (مثل phone-bridge)

| دروازه | پیش‌فرض | فعال‌سازی |
|---|---|---|
| `BALE_ALLOW_DIAL` | خاموش | فقط با تأیید انسانی مالک |
| `BALE_ALLOWLIST` | خالی | شناسهٔ عددی بلهٔ مقصد (نه شمارهٔ تلفن) |
| سقف ساعتی | ۳ تماس/ساعت | `BALE_MAX_CALLS` |
| بودجهٔ صوتی | $0.15/تماس | `BALE_AVAL_BUDGET_USD` |
| ضبط تماس | خاموش | `BALE_RECORD_CALLS=1` (یا `record_calls` در config) — رضایت صریح مالک |
| `--dry-run` | — | پیش‌نمایش بدون تماس |

کلید Aval از همان مسیرهای phone-bridge خوانده می‌شود (env → `bale.config.json` → opencode.json) و هرگز چاپ/لاگ نمی‌شود. نشست بله در `sessions/` (gitignore) می‌ماند.

## اجرا

```bat
:: محیط یک‌بار ساخته شد: .venv با balenova[voice]
set PY=tools\bale-bridge\.venv\Scripts\python.exe

%PY% tools\bale-bridge\login.py --phone 09xxxxxxxxx   :: کد در state/code.txt
%PY% -m bale_bridge.cli readiness
%PY% -m bale_bridge.cli contacts                      :: یافتن user_id مقصد
%PY% -m bale_bridge.cli dial --to <user_id> --dry-run
%PY% -m bale_bridge.cli dial --to <user_id> --greeting "سلام ..."
%PY% -m bale_bridge.cli say --text "..."
%PY% -m bale_bridge.cli listen --seconds 8
%PY% -m bale_bridge.cli hangup
```

(از ریشهٔ مخزن، یا با `cwd=tools/bale-bridge` و `%PY% -m bale_bridge.cli ...`)

## تست

```bat
tools\bale-bridge\.venv\Scripts\python.exe -m unittest discover -s tools\bale-bridge\test -v
```

## پاسخ‌گویی به تماس ورودی

```bat
set BALE_ALLOW_ANSWER=1
%PY% -m bale_bridge.answerer
```

سرویس بلندمدت: تماس ورودیِ کاربرِ allowlist را جواب می‌دهد، سلام فارسی
(`answer_greeting` در config یا `BALE_ANSWER_GREETING`) می‌گوید و همان کنترل
تماس خروجی را می‌دهد (`state/call.json` با `direction: "incoming"` + CLI
`say/listen/hangup/status`). تماس‌های ردشده/نادیده‌گرفته‌شده audit می‌شوند.
دروازهٔ `BALE_ALLOW_ANSWER` پیش‌فرض خاموش است. مغزِ گفت‌وگوی خودکار (LLM)
برای تماس ورودی فاز بعد است؛ فعلاً سلام + کنترل دستی/محصول.

## ضبط صدای تماس (WAV)

با `BALE_RECORD_CALLS=1` (پیش‌فرض خاموش) هر تماس به‌صورت یک فایل **WAV استریو
48kHz** ذخیره می‌شود: کانال چپ = صدای ما (TTS)، کانال راست = صدای ولی.
طراحی: PCM دوطرفه حین تماس در دو فایل raw کنار فایل نهایی tee می‌شود
(مقاوم در برابر مرگ فرایند) و هنگام hangup با هم اینترلیو و یک WAV ساخته
می‌شود؛ سقف حجم `BALE_RECORD_MAX_MINUTES` (پیش‌فرض ۲۰ دقیقه) و مسیر
`BALE_RECORD_DIR` (پیش‌فرض `audit/recordings/` — داخل gitignore).

مسیر فایل در پاسخ `hangup`، در `status` پس از پایان، و در رکورد
`audit/calls.jsonl` (کلید `recording`) می‌آید. تماس‌های ورودی (answerer) هم
با همین گیت ضبط می‌شوند.

> ⚠️ تماس‌ها با اولیای دانش‌آموز است: پیش از روشن‌کردن ضبط، رضایت مالک ثبت
> شود و به ولی در ابتدای مکالمه اعلام گردد (مثلاً افزودن جملهٔ «صدای این
> تماس جهت ثبت مذاکرات ضبط می‌شود» به `answer_greeting` و greeting تماس خروجی).

## اتصال محصول

محصول (`product/`) با `PHONE_CHANNEL=bale` پنج ابزار تلفنی را به همین CLI می‌نگارد
(`product/tools/bale.mjs` → `product/tools/phone.mjs`). مقصد = شناسهٔ عددی بله.
تست زندهٔ دوطرفه ۲۰۲۶-۱۲-۰۳ موفق بود (تماس با ولیِ آزمایشی، ۱۰۳ ثانیه، $0.0165).

## یادداشت‌ها

- balenova 0.5.0 روی ویندوز به shim برای `os.fchmod` نیاز دارد (در `__init__.py` و `login.py`).
- شمارهٔ ورود باید بین‌المللی باشد (`+989...`)؛ `login.py` خودش نرمال می‌کند.
- `StartPhoneAuth` محدودیت نرخ دارد؛ پس از خطای `phone auth limit exceeded` چند دقیقه صبر کنید.
- تماس ورودی: `python -m bale_bridge.answerer` (بالا را ببینید).
- حساب بله ممکن است برای خودکارسازی غیررسمی محدود شود؛ استفادهٔ عملیاتی با احتیاط و نظارت مالک.
