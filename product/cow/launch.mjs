// راه‌انداز CowAgent برای منشی دفتر مدرسه.
//
//   node product/cow/launch.mjs
//
// کارها: کلید فقط از مسیر استاندارد پل خوانده می‌شود و فقط در env می‌نشیند
// (هیچ کلیدی روی دیسک نوشته نمی‌شود)، پیکربندی موتور با env-overrideهای خود
// CowAgent (config.py «override config with environ args») ست می‌شود و
// پایتونِ venv پروژه با app.py بالا می‌آید. پل تلفن هم در همان env آماده است
// (شبیه‌ساز به‌صورت پیش‌فرض) تا ابزارهای phone آن را ارث ببرند.

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadProductConfig, applyPhoneEnv, PRODUCT_ROOT, REPO_ROOT, DEFAULT_PHONE_CONFIG } from "../config.mjs";
import { loadConfig as loadBridgeConfig } from "../../tools/phone-bridge/src/config.mjs";

export const COW_ROOT = path.join(REPO_ROOT, "tools", "CowAgent");
export const PYTHON_EXE = path.join(COW_ROOT, ".venv", "Scripts", "python.exe");
export const DATA_DIR = path.join(PRODUCT_ROOT, "cow", "data");

/** همهٔ envهای لازم برای یک اجرای CowAgent دفتر مدرسه را می‌سازد. */
export function buildEnv(env = process.env) {
  const merged = { ...env };
  const productCfg = loadProductConfig(merged);
  if (!merged.PHONE_CONFIG) merged.PHONE_CONFIG = productCfg.phone.configPath || DEFAULT_PHONE_CONFIG;
  // کانال پیش‌فرض کنسول دفتر: بله (تصمیم مالک ۲۰۲۶-۱۲-۰۳؛ سیستم تلفن GSM فعلاً متوقف است).
  // PHONE_CHANNEL صریحِ اپراتور در env بر این پیش‌فرض مقدم است (مثلاً PHONE_CHANNEL=gsm).
  if (!merged.PHONE_CHANNEL) merged.PHONE_CHANNEL = "bale";
  applyPhoneEnv(productCfg, merged);
  const bridge = loadBridgeConfig(merged);

  merged.COW_DATA_DIR = DATA_DIR;
  merged.bot_type = "custom";
  merged.channel_type = "web";
  merged.web_port = String(process.env.COW_WEB_PORT || 9899);
  merged.custom_api_base = bridge.aval.baseUrl || "https://api.avalai.ir/v1";
  merged.model = String(merged.OFFICE_MODEL || bridge.agent.model || "grok-4-fast-non-reasoning");
  if (bridge.aval.apiKey) {
    merged.custom_api_key = bridge.aval.apiKey;
    // همان کلید فقط در env، برای پل تلفن (CLI) و skill تصویر که بک‌اند OpenAI را
    // به Aval می‌دوزند (OPENAI_API_BASE). هیچ کلیدی روی دیسک نوشته نمی‌شود.
    merged.AVAL_API_KEY = bridge.aval.apiKey;
    merged.OPENAI_API_KEY = bridge.aval.apiKey;
    merged.OPENAI_API_BASE = merged.custom_api_base;
  } else {
    delete merged.custom_api_key; // بدون کلید: کنسول بالا می‌آید، چت زنده نه
  }
  merged.agent_workspace = productCfg.officeDir;
  merged.agent_permission_mode = "workspace-write";
  return merged;
}

export function main() {
  if (!fs.existsSync(PYTHON_EXE)) {
    console.error(`پایتون venv پیدا نشد: ${PYTHON_EXE}`);
    console.error("اول venv پروژهٔ CowAgent را بسازید (tools/CowAgent/.venv).");
    process.exit(2);
  }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const env = buildEnv(process.env);
  const model = env.model;
  console.log("CowAgent منشی دفتر مدرسه …");
  console.log(`  مغز: ${model}${env.custom_api_key ? "" : " (کلید Aval پیدا نشد — چت زنده کار نمی‌کند)"}`);
  console.log(`  کانال تماس: ${env.PHONE_CHANNEL}${env.PHONE_CHANNEL === "bale" ? " (پل بله — دروازه‌های BALE_ALLOW_DIAL/BALE_ALLOWLIST)" : env.PHONE_SIMULATE === "1" ? " (شبیه‌ساز)" : " (زنده، دروازه‌های پل)"}`);
  console.log(`  دفتر (workspace): ${env.agent_workspace}`);
  console.log(`  کنسول: http://127.0.0.1:${env.web_port}`);
  const child = spawn(PYTHON_EXE, ["app.py"], { cwd: COW_ROOT, env, stdio: "inherit" });
  child.on("exit", (code) => process.exit(code ?? 1));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
