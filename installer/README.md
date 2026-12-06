# نصب My Secretary در ویندوز (بوت‌استرپ سبک)

به‌جای بسته‌بندی یک نصب‌کنندهٔ سنگین (MSI/Electron)، این پوشه یک **بوت‌استرپ ~۴۰ کیلوبایتی** است:
کد اپ از گیت کلون می‌شود (کل مخزن **۲٫۳ مگابایت** ردیابی‌شده، بدون هیچ وابستگی npm)،
قطعات سنگین **در زمان نیاز** دانلود می‌شوند، و اپ با **کلید میان‌بُر معمولی ویندوز** اجرا می‌شود.

## نصب

```bat
powershell -NoProfile -ExecutionPolicy Bypass -File installer\setup.ps1 -CowAgentDir C:\path\to\CowAgent -Desktop
```

یا (در ماشین توسعه‌ای که مخزن کامل + فراک + venv آماده دارد، مثلاً ماشین مالک):

```bat
powershell -NoProfile -ExecutionPolicy Bypass -File installer\setup.ps1 -InPlace -Desktop
```

**هیچ‌کدام ادمین نمی‌خواهد.** اجرا دو بار؟ بار دوم = تعمیر/به‌روزرسانی (idempotent).

### کارهایی که setup.ps1 می‌کند
1. **بررسی پیش‌نیاز** — Node ≥ 20 و Python 3.10–3.13 (با `-AutoInstallDeps` خودش از winget می‌گذارد؛
   اگر PC هیچ winget ندارد — ویندوز ۱۰ بدون App Installer — بوت‌استرپ exe خودش `node.exe` را از
   nodejs.org دانلود می‌کند در `%LOCALAPPDATA%\My Secretary\tools\node.exe` و setup اینستالر رسمی
   Python را per-user ساکت نصب می‌کند. مسیر node با `-NodeExe` به setup داده می‌شود، پس در PATH لازم نیست).
2. **منبع اپ** — `git clone` مخزن به `%LOCALAPPDATA%\MySecretary\app` (یا `-InPlace` از همین چک‌اوت).
3. **فراک CowAgent** — در مخزن عمومی **نیست** (fork خارج از گیت): با `-CowAgentDir <مسیر>` کپی می‌شود
   (بدون `.venv/.git`) یا `-CowAgentUrl <git-url>` کلون. ندادید؟ بقیه نصب می‌شود و doctor هش می‌دهد.
4. **venv پایتون** — یک‌بار `python -m venv` + `pip install -r requirements.txt` (≈۲۵۰ مگ چرخک — سنگین‌ترین مرحله، عمداً on-demand؛ با `-NoVenv` رد شوید).
5. **پیکربندی کاربر** — از مثال‌های مخزن در `%LOCALAPPDATA%\MySecretary\` ساخته می‌شود (اول اجرا خودکار هم می‌شود). **بدون هیچ رازی.**
6. **کلیدهای میان‌بُر** — منوی استارت: `My Secretary` (کنسول) و `My Secretary - Doctor` (بررسی محیط)؛ با `-Desktop` روی دسکتاپ هم.

### بعد از نصب
- **کلید Aval**: در `%LOCALAPPDATA%\MySecretary\phone.config.json` فیلد `aval.api_key` را بگذارید
  (یا `AVAL_API_KEY` در env، یا کانفیگ opencode — همان مسیر استاندارد پل؛ کلید هیچ‌وقت در مخزن/لاگ نوشته نمی‌شود).
- **دادهٔ آموزشگاه**: `app\product\office\data` (نمونه‌ها را با واقعی جایگزین کنید).
- **کانال بله**: لاگین یک‌بار `tools\bale-bridge\.venv\Scripts\python.exe tools\bale-bridge\login.py --phone 09...` (اختیاری — شبیه‌ساز بدون آن کار می‌کند).
- **بازکردن**: کلید میان‌بُر → پنجرهٔ کنسول (لاگ زنده) + مرورگر روی `http://127.0.0.1:9899`. بستن پنجره = توقف.

## اجراکننده‌ها
| فایل | نقش |
|---|---|
| `setup.ps1` | نصب/تعمیر (پارامترها بالا) |
| `launch.mjs` | هدف کلید میان‌بُر: `console` (پیش‌فرض) / `panel` / `doctor` / `report` |
| `env.mjs` | منطق مسیرها + seed + doctor (بدون وابستگی؛ در تست‌ها import می‌شود) |
| `run.cmd` | همان launch.mjs با دابل‌کلیک |
| `uninstall.ps1` | حذف کلیدها؛ با `-Purge` پوشهٔ `%LOCALAPPDATA%\MySecretary` هم (دادهٔ مدرسه!) |

## چک‌های محیطی
```bat
node installer\env.mjs --doctor          :: انسان‌خوانا، exit code دار
node installer\env.mjs --doctor --json   :: برای اسکریپت
node --test product\test\installer.test.mjs
```
doctor این‌ها را می‌سنجد: نسخه Node، سالمی چک‌اوت، بودِ فراک CowAgent، بودِ venv،
منبع کلید Aval (فقط «پیدا شد از کجا» — هرگز مقدار)، پوشهٔ office، venv پل بله، اشغال بودن پورت ۹۸۹۹.

### تست مسیر «بدون winget» (روی ماشین توسعه)
دو متغیر محیطی، همان سناریوی ویندوز ۱۰ فاکتور را بازسازی می‌کنند:

```bat
set MS_BOOTSTRAP_IGNORE_SYSTEM_NODE=1   # node سیستم را نادیده بگیر
set MS_BOOTSTRAP_NO_WINGET=1            # winget را اصلاً امتیا‌ن نکن
installer\dist\MySecretary-Setup-x64.exe --dest %TEMP%\bs-no-winget --dry-run --no-desktop --no-pause
```

باید `[..] winget is not available…` و در ادامه دانلود مستقیم node.exe دیده شود.
(حالت واقعی‌تر: `PATH` را به `C:\Windows\System32` محدود کنید تا Process.Start واقعاً شکست بخورد.)

## معاملهٔ اندازه (چرا این‌قدر کوچک)
| قطعه | حجم | در بستهٔ نصب؟ |
|---|---|---|
| بوت‌استرپ `installer/` | ≈۴۰ KB | بله — تنها چیزی که «بسته» می‌شود |
| کد اپ (مخزن ردیابی‌شده) | ۲.3 MB | `git clone` در زمان نصب |
| Node.js | ~30 MB | if-absent از winget؛ بدون winget: دانلود مستقیم `node.exe` (~۸۳ مگ، اپ هیچ وابستگی npm ندارد) |
| Python 3.12 | ~25 MB | if-absent از winget؛ بدون winget: اینستالر رسمی python.org (per-user, silent) |
| venv کوایجنت | ~246 MB | `pip install` در زمان نصب (یک‌بار) |
| **مدل‌های صوتی vendor/** | **533 MB** | **هرگز** — تماس شبیه‌سازی‌شده و صدای ابری Aval بدون آن کار می‌کنند؛ مسیر local-piper راهنمای جدا دارد |
| فراک CowAgent | 17 MB منبع | از `-CowAgentDir/-CowAgentUrl` (خارج از مخزن عمومی) |
| کلید/دادهٔ واقعی | — | **هرگز** — فقط در config کاربر/دفتر، gitignore شده |

## کارهای باقی‌مانده
- **میزبان فراک CowAgent**: بهترین راه، پوش کردن `tools/CowAgent` (بدون `.venv`) به یک ریپوی خصوصی GitHub است
  تا `-CowAgentUrl` کافی باشد؛ فعلاً `-CowAgentDir` دستی لازم است.
- **آیکون اختصاصی** برای `.lnk` (فعلاً پیش‌فرض node.exe).
- **استارت‌اپ اختیاری** (پوشه Startup) و حالت minimised-to-console.
- **خودِ پل بله**: venv بالِنوا (~۱۰۰ مگ پایتون) هنوز دستی طبق README خودش ساخته می‌شود — می‌تواند قدم `-WithBale` شود.
- **امضای کد** اگر روی ماشین‌های دیگر ExecutionPolicy سخت‌گیرانه باشد (راهنمای فعلی: `-ExecutionPolicy Bypass`).
- بستهٔ zip آفلاین (مخزن + اسکریپت‌ها) برای نصب بدون اینترنت — با `git archive` یک‌خطی ساخته می‌شود، فعلاً ساخته نشده.
