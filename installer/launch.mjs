// هدفِ کلید میان‌بُر My Secretary در ویندوز.
//
//   node installer/launch.mjs            = کنسول CowAgent (پیش‌فرض) + باز کردن مرورگر
//   node installer/launch.mjs panel      = پنل اپراتور تلفن (8787)
//   node installer/launch.mjs doctor     = بررسی محیط
//   node installer/launch.mjs report     = گزارش روزانهٔ دفتر (school-run report)
//
// هیچ کلیدی نمی‌نویسد و نمی‌خواند؛ فقط envهای مسیر پیکربندی را ست می‌کند
// (مخزن اگر فایل خودش را داشت مقدم است) و همان معماری فعلی را اجرا می‌کند.
// پنجرهٔ کنسول همان لاگ زنده است؛ بستنِ پنجره = توقف سرویس.

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  resolveLayout,
  effectiveConfig,
  seedConfigFiles,
  runDoctor,
  formatFindings,
  portInUse,
  CONSOLE_PORT_DEFAULT,
} from "./env.mjs";

const INSTALLER_DIR = path.dirname(fileURLToPath(import.meta.url));

function openBrowser(url) {
  if (process.platform === "win32") {
    spawn("cmd", ["/c", "start", "", url], { stdio: "ignore", detached: true }).unref();
  } else {
    console.log(`  مرورگر را باز کنید: ${url}`);
  }
}

async function waitForPort(port, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await portInUse(port)) return true;
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

function childEnv(layout) {
  const env = { ...process.env };
  const office = effectiveConfig(layout, "office");
  const phone = effectiveConfig(layout, "phone");
  if (office && !env.OFFICE_CONFIG) env.OFFICE_CONFIG = office;
  if (phone && !env.PHONE_CONFIG) env.PHONE_CONFIG = phone;
  return env;
}

async function modeConsole(layout) {
  seedConfigFiles(layout); // بی‌آزار اگر موجود باشد (اول اجرا)
  if (!fs.existsSync(layout.cowApp)) {
    console.error("[X] فراک CowAgent نصب نیست — کنسول بالا نمی‌آید.");
    console.error(`    رفع: powershell -File "${path.join(INSTALLER_DIR, "setup.ps1")}" -CowAgentDir <مسیر CowAgent>`);
    console.error("    موقتاً: node installer/launch.mjs panel  (پنل اپراتور بدون CowAgent کار می‌کند)");
    process.exit(2);
  }
  if (!fs.existsSync(layout.cowPython)) {
    console.error("[X] venv پایتون CowAgent ساخته نشده (~۲۵۰ مگ، یک‌بار).");
    console.error(`    رفع: powershell -File "${path.join(INSTALLER_DIR, "setup.ps1")}" -InPlace`);
    process.exit(2);
  }
  const port = Number(process.env.COW_WEB_PORT || CONSOLE_PORT_DEFAULT);
  if (await portInUse(port)) {
    console.log(`کنسول از قبل در حال اجراست: http://127.0.0.1:${port}`);
    openBrowser(`http://127.0.0.1:${port}`);
    return;
  }
  const url = `http://127.0.0.1:${port}`;
  console.log(`My Secretary — کنسول مدیر آموزشگاه  (${url})`);
  console.log("  برای توقف: Ctrl+C یا بستن همین پنجره");
  const child = spawn(process.execPath, [layout.consoleLaunch], {
    cwd: layout.appRoot,
    env: childEnv(layout),
    stdio: "inherit",
  });
  const opened = waitForPort(port).then((up) => {
    if (up) openBrowser(url);
  });
  child.on("exit", (code) => {
    opened.catch(() => {});
    process.exit(code ?? 1);
  });
}

async function modeSpawnScript(layout, script, label, args = []) {
  if (!fs.existsSync(script)) {
    console.error(`[X] ${label} پیدا نشد: ${script}`);
    process.exit(2);
  }
  const child = spawn(process.execPath, [script, ...args], {
    cwd: layout.appRoot,
    env: childEnv(layout),
    stdio: "inherit",
  });
  child.on("exit", (code) => process.exit(code ?? 1));
}

async function modeDoctor(layout) {
  const port = Number(process.env.COW_WEB_PORT || CONSOLE_PORT_DEFAULT);
  const findings = runDoctor(layout, { ports: { [port]: await portInUse(port) } });
  console.log(`My Secretary — doctor\n  AppRoot: ${layout.appRoot}\n  Data:    ${layout.home}\n`);
  console.log(formatFindings(findings));
  process.exit(findings.some((f) => f.status === "error") ? 1 : 0);
}

async function main() {
  const mode = String(process.argv[2] || "console").toLowerCase();
  const layout = resolveLayout({ scriptDir: INSTALLER_DIR });
  if (mode === "doctor") return modeDoctor(layout);
  if (mode === "panel") return modeSpawnScript(layout, layout.panelScript, "پنل اپراتور");
  if (mode === "report") {
    return modeSpawnScript(layout, path.join(layout.appRoot, "product", "school-run.mjs"), "school-run.mjs", ["report"]);
  }
  if (mode === "console") return modeConsole(layout);
  console.error(`ناشناخته: ${mode}  (console | panel | doctor | report)`);
  process.exit(2);
}

main().catch((error) => {
  console.error(String(error?.message || error));
  process.exit(1);
});
