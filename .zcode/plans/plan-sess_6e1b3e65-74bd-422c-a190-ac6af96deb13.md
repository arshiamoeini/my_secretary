## زمینه (Context)

بازطراحی بر اساس تصمیم شما و متن بنچمارک: کنترل vanilla برندهٔ کیفیت/سرعت تسک بود ولی صراحتاً «not a candidate product» است؛ گزارش می‌گوید: «**CowAgent d5c17e0 is the pick if you want a product you can point a phone system at**» (17/17، میانهٔ 42.7s، قابل‌پیش‌بینی‌ترین تماس‌ها 59.0s، $0.0070/run). پس:

- **محصول = CowAgent**: کنسول وب آن رابط گرافیکی MVP است (memory، skills، ابزارهای فایل، پرسونا) — پوشهٔ `tools/CowAgent` با `.venv` پایتون 3.12 آماده.
- **موتور تماس = vanilla** (سرعت ثابت‌شدهٔ 18.3s/پاسخ در برابر 37.6s خود CowAgent): کل مکالمهٔ هر تماس در یک فرایند Node با همان حلقهٔ `product/agent/loop.mjs` اجرا و به‌صورت **یک ابزار** به CowAgent اضافه می‌شود.
- **پنل اپراتور**: رابط سفارشی قبلی (`product/server.mjs`) به‌عنوان پنل دستی تلفن می‌ماند (تصمیم شما).
- دروازه‌های ایمنی پل (allowlist، سقف ساعتی، بودجهٔ $0.15، `PHONE_ALLOW_DIAL`، announce_ai) همچنان authoritative؛ ابزار جدید هرگز آن‌ها را باز نمی‌کند.

## معماری

```
CowAgent (پایتون، کنسول وب http://127.0.0.1:9899) ← رابط گرافیکی محصول
  ├─ مغز: Aval.ai / grok-4-fast-non-reasoning (پین بنچمارک) — فقط با env، بدون کلید روی دیسک
  ├─ workspace: product/office (AGENT.md/RULE.md فارسی + دادهٔ دفتر مدرسه)
  ├─ ابزارهای داخلی read/write/edit/bash/ls/search روی همان workspace
  └─ ابزار جدید phone_call_task ──spawn──▶ product/phone-run.mjs (Node)
         └─ حلقهٔ Vanilla ReAct (product/agent/loop.mjs) + tools/phone-bridge
            (همان مسیر اندازه‌گیری‌شدهٔ bench/RESULTS.md؛ شبیه‌ساز و دروازه‌ها دست‌نخورده)
product/server.mjs:8787 ← پنل اپراتور (بدون تغییر کد)
```

## تغییرات فایل‌به‌فایل

**۱. `product/phone-run.mjs` (جدید)** — CLI سرویس تماس vanilla:
- آرگومان‌ها: `--to`، `--task` (دستور فارسی تماس)، `--dry-run`، `--script` (خطوط گویندهٔ شبیه‌ساز)، `--mock`
- از `createContext/reactTurn/persona` در `product/agent/loop.mjs` و `applyPhoneEnv` در `product/config.mjs` استفاده می‌کند؛ رویدادها JSONL روی stdout؛ خروجی نهایی JSON یک خط: `{ok, answer, transcript, steps, usage, durationMs}`
- حالت `--mock`: مغز قطعی محلی (سبک `product/agent/mock.mjs`) که گفت‌وگوی تماس شبیه‌ساز را می‌راند — **تست کامل E2E با $0 و بدون LLM**

**۲. `tools/CowAgent/agent/tools/phone/phone.py` + `__init__.py` (جدید)** — دو ابزار بر پایهٔ `BaseTool` (الگوی `agent/tools/bash/bash.py` برای config و `current_time` برای ساختار):
- `PhoneCallTaskTool` (name: `phone_call_task`): params `{to*, instruction*, dry_run=پیش‌فرض true}` → subprocess `node phone-run.mjs` با timeout 300s؛ پیشرفت هر turn با `report_progress` (رویدادهای `tool_execution_*` خود کنسول زنده نشان می‌دهند)؛ `ToolResult.success` با ترنسکریپت/خلاصه؛ config از بلاک `"tools": {"phone": {node_path, phone_run, bridge_root, timeout}}`
- `PhoneReadinessTool` (name: `phone_readiness`): `node tools/phone-bridge/src/cli.mjs readiness` → متن چک‌لیست
- هر دو ابزار با config قابل خاموشی (`tools.phone.enabled=false` → `is_available()=False`)

**۳. `tools/CowAgent/agent/tools/__init__.py` (ویرایش ۲ خطی)** — import + افزودن به `__all__` (چون `load_tools()` هنگام startup بدون آرگومان صدا زده می‌شود، `agent_initializer.py:968`). تنها تغییر در بدنهٔ CowAgent؛ در README مستند می‌شود.

**۴. `product/cow/launch.mjs` (جدید)** — راه‌انداز CowAgent:
- کلید را فقط از مسیر استاندارد می‌خواند (env `AVAL_API_KEY` → پیکربندی پل → OpenCode؛ منطق موجود `resolveAvalKey` از `tools/phone-bridge/src/config.mjs`) و **روی دیسک نمی‌نویسد**
- env-overrideهای پیکربندی (مکانیزم تأییدشدهٔ `config.py:664`): `bot_type=custom`، `custom_api_key/base=https://api.avalai.ir/v1`، `model=grok-4-fast-non-reasoning`، `channel_type=web`، `web_port=9899`، `agent_workspace=product/office`، `agent_permission_mode=workspace-write`، `COW_DATA_DIR=product/cow` + envهای پل (`PHONE_SIMULATE=1`, `PHONE_CONFIG=…`, `PHONE_SCRIPT=…`)
- سپس spawn: `tools/CowAgent/.venv/Scripts/python.exe app.py`

**۵. `product/office/`** — `AGENTS.md` → `AGENT.md` (پرسونای فارسی منشی برای CowAgent) + `RULE.md` جدید (قواعد قبلی + آداب ابزار تلفن: اول dry_run، هرگز دور زدن دروازه نه، معرفی خود به‌عنوان دستیار در تماس، ثبت نتیجهٔ تماس در `log/calls-YYYY-MM-DD.md`)

**۶. `product/test/phone-run.test.mjs` (جدید)** — تماس شبیه‌ساز E2E در حالت mock: JSON نهایی، ترنسکریپت گویندهٔ اسکریپتی، dry-run، صفر usd. تست‌های قبلی (25) سر جایشان.

**۷. `product/README.md`** — بازنویسی: معماری سه‌لایه (CowAgent/vanilla/bridge)، راه‌اندازی با `launch.mjs`، نقش پنل اپراتور، مسیر زنده‌شدن.

بدون تغییر: `product/server.mjs` + `public/` (پنل اپراتور)، `product/agent/*`، `product/tools/*`، کل `tools/phone-bridge`.

## نکات ایمنی
- ابزار تلفن پیش‌فرض `dry_run=true` و هرگز `PHONE_ALLOW_DIAL` را ست نمی‌کند؛ refusalهای دروازهٔ پل عیناً به مدل برگردانده می‌شود.
- حالت دسترسی CowAgent: `workspace-write` (نوشتن فقط داخل دفتر، نه کل دیسک).
- هزینهٔ شناخته‌شده: CowAgent ۱۸ فایل scaffolding داخل workspace می‌ریزد (گزارش §7.5) — داخل `product/office` می‌ماند و مستند می‌شود.

## صحت‌سنجی (خرج API: $0.00 — همهٔ آفلاین/mock/شبیه‌ساز)
1. `node --test product/test/` — شامل phone-run mock E2E؛ و یک‌بار `node --test tools/phone-bridge/test/` (79/79، پل دست‌نخورده).
2. `node product/phone-run.mjs --to 09121234567 --task "..." --mock --script "…"` → تماس شبیه‌ساز کامل با خروجی JSON، بدون هیچ فراخوانی LLM.
3. راه‌اندازی CowAgent با `launch.mjs` (بدون کلید هم باید بالا بیاید): کنسول در مرورگر باز شود و `GET /api/tools` دو ابزار جدید را لیست کند — آفلاین؛ چت زنده بعد از شارژ حساب (خارج از این MVP).
4. پنل اپراتور: همان راستی‌آزمایی مرورگری قبلی (چت mock + تماس شبیه‌ساز) دوباره تأیید می‌شود.

## کار باز سمت شما (پابرجا)
چرخش کلید نشت‌شده در `benchmark/adapters/vanilla.mjs:12` از پنل Aval.
