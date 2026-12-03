// پیکربندی لایهٔ محصول. پل تلفنی پیکربندی خودش را دارد (phone.config.json) و
// این ماژول فقط محیط را آماده می‌کند تا آن پیکربندی خوانده شود.
//
// اولویت‌ها مثل خود پل: env > product.config.json > پیش‌فرض.
// هیچ کلیدی اینجا ذخیره نمی‌شود؛ کلید از مسیر resolveAvalKey پل می‌آید.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const PRODUCT_ROOT = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(PRODUCT_ROOT, "..");
export const BRIDGE_ROOT = path.join(REPO_ROOT, "tools", "phone-bridge");
export const DEFAULT_PHONE_CONFIG = path.join(BRIDGE_ROOT, "phone.config.json");
export const DEFAULT_OFFICE_DIR = path.join(PRODUCT_ROOT, "office");

function readJsonFile(file) {
  try {
    // مثل پل: Notepad/PowerShell 5 یک BOM اضافه می‌کنند و JSON.parse از آن رد می‌شود.
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw new Error(`cannot read office config ${file}: ${error.message}`);
  }
}

function asBool(value, fallback = false) {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value === "boolean") return value;
  return ["1", "true", "yes", "on"].includes(String(value).toLowerCase());
}

function splitLines(value) {
  return (Array.isArray(value) ? value : String(value ?? "").split(/\r?\n/))
    .map((item) => String(item).trim())
    .filter(Boolean);
}

export function loadProductConfig(env = process.env) {
  const file = readJsonFile(env.OFFICE_CONFIG || path.join(PRODUCT_ROOT, "product.config.json"));
  const pick = (name, fallback) => (env[name] !== undefined && env[name] !== "" ? env[name] : fallback);

  const officeDir = path.resolve(pick("OFFICE_DIR", file.office_dir || DEFAULT_OFFICE_DIR));

  return {
    port: Number(pick("OFFICE_PORT", file.port ?? 8787)),
    host: String(pick("OFFICE_HOST", file.host || "127.0.0.1")),
    officeDir,
    mock: asBool(pick("OFFICE_MOCK", file.mock), false),
    enableShell: asBool(pick("OFFICE_SHELL", file.enable_shell), true),
    model: String(pick("OFFICE_MODEL", file.model || "")).trim(),
    maxSteps: Math.max(1, Number(pick("OFFICE_MAX_STEPS", file.max_steps ?? 30))),
    timeoutMs: Math.max(5000, Number(pick("OFFICE_TIMEOUT_MS", file.timeout_ms ?? 120000))),
    phone: {
      configPath: path.resolve(pick("PHONE_CONFIG", file.phone?.config_path || DEFAULT_PHONE_CONFIG)),
      // کانال تماس: gsm (پل تلفن اندروید) یا bale (پل بله با اکانت شخصی مالک).
      channel: String(pick("PHONE_CHANNEL", file.phone?.channel || "gsm")).toLowerCase(),
      // پیش‌فرض MVP: تماس شبیه‌سازی‌شده — بدون گوشی، بدون صدا، بدون خرج.
      simulate: asBool(pick("PHONE_SIMULATE", file.phone?.simulate), true),
      dryRun: asBool(pick("PHONE_DRY_RUN", file.phone?.dry_run), false),
      script: splitLines(pick("PHONE_SCRIPT", file.phone?.script ?? [])),
    },
  };
}

/**
 * محیط را برای loadConfig پل آماده می‌کند — فقط وقتی خود اپراتور مقدار نداده باشد.
 * هرگز PHONE_ALLOW_DIAL را روشن نمی‌کند؛ تأیید تماس واقعی همیشه دست اپراتور می‌ماند.
 */
export function applyPhoneEnv(cfg, env = process.env) {
  if (!env.PHONE_CONFIG) env.PHONE_CONFIG = cfg.phone.configPath;
  if (!env.PHONE_CHANNEL) env.PHONE_CHANNEL = cfg.phone.channel || "gsm";
  if (env.PHONE_SIMULATE === undefined || env.PHONE_SIMULATE === "") {
    env.PHONE_SIMULATE = cfg.phone.simulate ? "1" : "0";
  }
  if ((env.PHONE_SCRIPT === undefined || env.PHONE_SCRIPT === "") && cfg.phone.script.length) {
    env.PHONE_SCRIPT = cfg.phone.script.join("\n");
  }
  return env;
}
