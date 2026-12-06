// منطق مشترک نصب My Secretary در ویندوز — مسیرها، آماده‌سازی پیکربندی، و doctor.
//
//   node installer/env.mjs --layout             چاپ مسیرهای نصب (JSON)
//   node installer/env.mjs --seed               ساخت فایل‌های پیکربندی کاربر (در %LOCALAPPDATA%\MySecretary)
//   node installer/env.mjs --doctor [--json]    بررسی محیط و چاپ راهنمای رفع مشکل
//
// هیچ وابستگی npm ندارد و فقط با Node اجرا می‌شود؛ همین ماژول در
// product/test/installer.test.mjs به‌صورت آفلاین آزموده می‌شود.
//
// اصول حفظ‌شده از معماری فعلی:
// - کلید Aval هرگز اینجا خوانده/نوشته نمی‌شود مگر از مسیر استاندارد پل
//   (env → phone.config.json → opencode.json) و فقط «بود/نبود» گزارش می‌شود.
// - فایل‌های پیکربندی پیش‌فرض از *مثال‌های داخل مخزن* کپی می‌شوند (منبع واحد).
// - دادهٔ دفتر (office/) همان‌جا می‌ماند؛ چیزی به بیرون از AppRoot منتقل نمی‌شود.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { fileURLToPath } from "node:url";

export const APP_NAME = "My Secretary";
export const CONSOLE_PORT_DEFAULT = 9899;
export const PANEL_PORT_DEFAULT = 8787;
export const MIN_NODE = [20, 0, 0];

/** "v26.13.1" → [26,13,1] ; ورودی نامعتبر → null */
export function parseVersion(value) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(value || "").trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

export function versionAtLeast(value, minimum) {
  const v = Array.isArray(value) ? value : parseVersion(value);
  if (!v) return false;
  for (let i = 0; i < minimum.length; i++) {
    if ((v[i] || 0) > minimum[i]) return true;
    if ((v[i] || 0) < minimum[i]) return false;
  }
  return true;
}

/** ریشهٔ دادهٔ کاربر: %LOCALAPPDATA%\MySecretary (بازنویسی MS_DATA_DIR برای تست). */
export function dataHome(env = process.env) {
  if (env.MS_DATA_DIR) return path.resolve(env.MS_DATA_DIR);
  const base = env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  return path.join(base, APP_NAME);
}

/**
 * چیدمان نصب. appRoot = ریشهٔ مخزن (پوشهٔ بالای installer)، با بازنویسی MS_APP_DIR.
 * پیکربندی کاربر بیرون از مخزن (LOCALAPPDATA) است تا `git pull` و uninstall امن بمانند؛
 * اگر نسخهٔ پروژه در خود مخزن باشد (ماشین مالک)، همان مقدم است — مسیرهای موجود.
 */
export function resolveLayout({ env = process.env, scriptDir } = {}) {
  const installerDir = scriptDir || path.dirname(fileURLToPath(import.meta.url));
  const appRoot = env.MS_APP_DIR ? path.resolve(env.MS_APP_DIR) : path.resolve(installerDir, "..");
  const home = dataHome(env);
  return {
    appRoot,
    home,
    logDir: path.join(home, "logs"),
    productConfig: path.join(home, "product.config.json"),
    phoneConfig: path.join(home, "phone.config.json"),
    // نسخهٔ داخل مخزن (ماشین توسعه) اگر باشد مقدم است:
    repoProductConfig: path.join(appRoot, "product", "product.config.json"),
    repoPhoneConfig: path.join(appRoot, "tools", "phone-bridge", "phone.config.json"),
    officeDir: path.join(appRoot, "product", "office"),
    cowRoot: path.join(appRoot, "tools", "CowAgent"),
    cowApp: path.join(appRoot, "tools", "CowAgent", "app.py"),
    cowRequirements: path.join(appRoot, "tools", "CowAgent", "requirements.txt"),
    cowPython: path.join(appRoot, "tools", "CowAgent", ".venv", "Scripts", "python.exe"),
    balePython: path.join(appRoot, "tools", "bale-bridge", ".venv", "Scripts", "python.exe"),
    consoleLaunch: path.join(appRoot, "product", "cow", "launch.mjs"),
    panelScript: path.join(appRoot, "product", "server.mjs"),
    productExample: path.join(appRoot, "product", "config.example.json"),
    phoneExample: path.join(appRoot, "tools", "phone-bridge", "phone.config.example.json"),
  };
}

/** اولین مسیری که روی دیسک وجود دارد، وگرنه null. */
export function firstExisting(paths, fsImpl = fs) {
  return paths.find((p) => p && fsImpl.existsSync(p)) || null;
}

/** فایل پیکربندی مؤثر (مخزن > LOCALAPPDATA > هیچ). */
export function effectiveConfig(layout, kind, fsImpl = fs) {
  if (kind === "office") {
    return firstExisting([layout.repoProductConfig, layout.productConfig], fsImpl);
  }
  if (kind === "phone") {
    return firstExisting([layout.repoPhoneConfig, layout.phoneConfig], fsImpl);
  }
  throw new Error(`unknown config kind: ${kind}`);
}

/**
 * ساخت فایل‌های پیکربندی کاربر از مثال‌های مخزن (اگر هنوز نساخته باشیم).
 * برگشت: فهرست اقدام برای چاپ/لاگ. مثال‌ها فقط کلیدخالی‌اند — راز اینجا نوشته نمی‌شود.
 */
export function seedConfigFiles(layout, fsImpl = fs) {
  const actions = [];
  const jobs = [
    { from: layout.productExample, to: layout.productConfig, label: "product.config.json" },
    { from: layout.phoneExample, to: layout.phoneConfig, label: "phone.config.json" },
  ];
  for (const job of jobs) {
    if (fsImpl.existsSync(job.to)) {
      actions.push({ file: job.label, action: "kept" });
      continue;
    }
    if (!fsImpl.existsSync(job.from)) {
      actions.push({ file: job.label, action: "skipped", reason: "example-not-found" });
      continue;
    }
    fsImpl.mkdirSync(path.dirname(job.to), { recursive: true });
    fsImpl.copyFileSync(job.from, job.to);
    actions.push({ file: job.label, action: "created", path: job.to });
  }
  return actions;
}

/** بازتولید ترتیل resolveAvalKey پل — فقط «پیدا شد / نشد»، مقدار هرگز برگشت نمی‌شود. */
export function avalKeySource(env = process.env, phoneConfigPath = null, fsImpl = fs) {
  if (String(env.AVAL_API_KEY || env.AVALAI_API_KEY || "").trim()) return "env";
  if (phoneConfigPath) {
    try {
      const file = JSON.parse(fsImpl.readFileSync(phoneConfigPath, "utf8").replace(/^\uFEFF/, ""));
      if (String(file?.aval?.api_key || "").trim()) return "phone.config.json";
    } catch {
      /* فایل بد = همان «نداشتیم»؛ doctor خودش گزارش می‌دهد */
    }
  }
  const home = env.USERPROFILE || env.HOME || os.homedir();
  try {
    const oc = JSON.parse(
      fsImpl.readFileSync(path.join(home, ".config", "opencode", "opencode.json"), "utf8").replace(/^\uFEFF/, "")
    );
    if (String(oc?.providers?.avalai?.settings?.apiKey || "").trim()) return "opencode.json";
  } catch {
    /* اختیاری */
  }
  return null;
}

export function portInUse(port, host = "127.0.0.1") {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    socket.setTimeout(400);
    const done = (value) => {
      socket.destroy();
      resolve(value);
    };
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
    socket.connect(port, host);
  });
}

/**
 * بررسی‌های doctor. probe برای قابل‌آزمودن بودن تزریق می‌شود:
 * { fsImpl, env, nodeVersion, ports: {9899: bool} }
 * خروج: [{ id, status: ok|warn|error|info, message, fix? }]
 */
export function runDoctor(layout, probe = {}) {
  const fsImpl = probe.fsImpl || fs;
  const env = probe.env || process.env;
  const nodeVersion = probe.nodeVersion || process.version;
  const ports = probe.ports || {};
  const findings = [];
  const add = (id, status, message, fix) => findings.push({ id, status, message, ...(fix ? { fix } : {}) });

  if (versionAtLeast(nodeVersion, MIN_NODE)) {
    add("node", "ok", `Node ${nodeVersion} (نسخهٔ کافی است)`);
  } else {
    add("node", "error", `Node ${nodeVersion} قدیمی است (>= 20 لازم)`, "winget install -e --id OpenJS.NodeJS.LTS");
  }

  add(
    "app-layout",
    fsImpl.existsSync(layout.consoleLaunch) ? "ok" : "error",
    fsImpl.existsSync(layout.consoleLaunch)
      ? `مخزن در ${layout.appRoot} سالم است`
      : `product/cow/launch.mjs پیدا نشد — AppRoot خراب به‌نظر می‌رسد`,
    "setup.ps1 را دوباره اجرا کنید"
  );

  const forkOk = fsImpl.existsSync(layout.cowApp);
  add(
    "cowagent-fork",
    forkOk ? "ok" : "warn",
    forkOk ? "فراک CowAgent موجود است" : "فراک CowAgent نصب نیست (کنسول بالا نمی‌آید)",
    "setup.ps1 -CowAgentDir <مسیر> یا -CowAgentUrl <git-url>"
  );

  const venvOk = fsImpl.existsSync(layout.cowPython);
  add(
    "cowagent-venv",
    venvOk ? "ok" : forkOk ? "warn" : "info",
    venvOk ? "venv پایتون CowAgent آماده است" : "venvCowAgent ساخته نشده (~۲۵۰ مگ، یک‌بار دانلود)",
    "setup.ps1 (بدون -NoVenv) یا: python -m venv tools\\CowAgent\\.venv && pip install -r tools\\CowAgent\\requirements.txt"
  );

  const phoneFile = effectiveConfig(layout, "phone", fsImpl);
  const keySource = avalKeySource(env, phoneFile, fsImpl);
  add(
    "aval-key",
    keySource ? "ok" : "warn",
    keySource ? `کلید Aval از ${keySource} خوانده می‌شود (چت زنده فعال)` : "کلید Aval نیست — کنسول بالا می‌آید ولی چت زنده کار نمی‌کند",
    keySource ? undefined : `aval.api_key را در ${phoneFile || layout.phoneConfig} بگذارید یا AVAL_API_KEY را در env ست کنید`
  );

  add(
    "office-workspace",
    fsImpl.existsSync(layout.officeDir) ? "ok" : "error",
    fsImpl.existsSync(layout.officeDir) ? `دفتر (workspace) موجود است: ${layout.officeDir}` : "پوشهٔ product/office نیست"
  );

  add(
    "bale-venv",
    fsImpl.existsSync(layout.balePython) ? "ok" : "info",
    fsImpl.existsSync(layout.balePython) ? "پل بله آماده است (کانال پیش‌فرض تماس)" : "venv پل بله نیست — تماس بله کار نمی‌کند (شبیه‌ساز کار می‌کند)",
    fsImpl.existsSync(layout.balePython) ? undefined : "به tools/bale-bridge/README.md نگاه کنید"
  );

  const consoleBusy = ports[layout.consolePort || CONSOLE_PORT_DEFAULT] ?? null;
  if (consoleBusy === true) {
    add("console-port", "info", `پورت کنسول اشغال است — نمونه‌ای در حال اجراست (کلید میان‌بُر فقط مرورگر را باز می‌کند)`);
  }

  return findings;
}

export function formatFindings(findings) {
  const mark = { ok: "[ok]  ", warn: "[!]   ", error: "[X]   ", info: "[..]  " };
  return findings
    .map(
      (f) =>
        `${mark[f.status] || f.status} ${f.message}${f.fix && f.status !== "ok" ? `\n       رفع: ${f.fix}` : ""}`
    )
    .join("\n");
}

// ---------------------------------------------------------------- CLI
async function cliMain() {
  const args = process.argv.slice(2);
  const layout = resolveLayout();
  if (args.includes("--layout")) {
    console.log(JSON.stringify(layout, null, 2));
    return;
  }
  if (args.includes("--seed")) {
    const actions = seedConfigFiles(layout);
    console.log(JSON.stringify(actions, null, 2));
    return;
  }
  if (args.includes("--doctor")) {
    const port = Number(process.env.COW_WEB_PORT || CONSOLE_PORT_DEFAULT);
    const findings = runDoctor(layout, { ports: { [port]: await portInUse(port) } });
    if (args.includes("--json")) {
      console.log(JSON.stringify(findings, null, 2));
    } else {
      console.log(`My Secretary — doctor\n  AppRoot: ${layout.appRoot}\n  Data:    ${layout.home}\n`);
      console.log(formatFindings(findings));
    }
    process.exit(findings.some((f) => f.status === "error") ? 1 : 0);
  }
  console.log("usage: node installer/env.mjs --layout | --seed | --doctor [--json]");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  cliMain().catch((error) => {
    console.error(String(error?.message || error));
    process.exit(1);
  });
}
