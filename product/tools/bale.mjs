// نگاشت پنج ابزار تلفنی به پل بله (tools/bale-bridge — CLI پایتون).
// همان قرارداد phone.mjs: خروجی JSON، دروازه‌ها داخل خود پل (BALE_ALLOW_DIAL،
// BALE_ALLOWLIST، سقف ساعتی، بودجه). مقصد در بله شناسهٔ عددی کاربر است، نه شمارهٔ تلفن.

import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const TOOLS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(TOOLS_DIR, "..", "..");
export const BALE_ROOT = path.join(REPO_ROOT, "tools", "bale-bridge");

/** مفسر پایتون محیط مجازی پل بله (یا BALE_PYTHON از env). */
export function balePython(env = process.env) {
  if (env.BALE_PYTHON) return env.BALE_PYTHON;
  const exe = process.platform === "win32" ? "Scripts/python.exe" : "bin/python";
  return path.join(BALE_ROOT, ".venv", exe);
}

const ACTIONS = {
  phone_call: (args) => {
    const argv = ["dial", "--to", String(args.to)];
    const greeting = args.greeting ?? args.text;
    if (greeting) argv.push("--greeting", String(greeting));
    if (args.dry_run) argv.push("--dry-run");
    return argv;
  },
  phone_say: (args) => ["say", "--text", String(args.text ?? "")],
  phone_listen: (args) => (args.seconds ? ["listen", "--seconds", String(args.seconds)] : ["listen"]),
  phone_hangup: () => ["hangup"],
  phone_status: () => ["status"],
};

/** اجرای CLI پل بله؛ آخرین خط JSON stdout به‌عنوان نتیجه برگردانده می‌شود. */
export function runCli(argv, { python = balePython(), cwd = BALE_ROOT, timeoutMs = 120000, env = process.env } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(python, ["-u", "-m", "bale_bridge.cli", ...argv], { cwd, env, windowsHide: true });
    } catch (e) {
      resolve({ ok: false, code: "bale-cli-error", error: String(e.message || e) });
      return;
    }
    const outChunks = [];
    const errChunks = [];
    const timer = setTimeout(() => { try { child.kill(); } catch { /* already gone */ } }, timeoutMs);
    child.stdout.on("data", (d) => { outChunks.push(d); });
    child.stderr.on("data", (d) => { errChunks.push(d); });
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ ok: false, code: "bale-cli-error", error: String(e.message || e) });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const out = Buffer.concat(outChunks).toString("utf8");
      const err = Buffer.concat(errChunks).toString("utf8");
      const line = out.trim().split(/\r?\n/).filter(Boolean).pop() || "";
      try {
        resolve(JSON.parse(line));
      } catch {
        resolve({ ok: false, code: "bale-cli-bad-output", error: (err || out || `exit ${code}`).trim().slice(0, 400), exitCode: code });
      }
    });
  });
}

export async function baleAction(name, args = {}, { deps } = {}) {
  const build = ACTIONS[name];
  if (!build) return { ok: false, code: "unknown-phone-tool", error: `unknown phone tool: ${name}` };
  const run = deps?.runCli || runCli;
  return run(build(args), deps?.cliOptions);
}

export async function readiness(opts = {}) {
  return (opts.deps?.runCli || runCli)(["readiness"], opts.deps?.cliOptions);
}

export async function status(opts = {}) {
  return (opts.deps?.runCli || runCli)(["status"], opts.deps?.cliOptions);
}

/** دفترچهٔ تماس‌ها از audit JSONL پل بله. */
export function callLog(limit = 20, opts = {}) {
  const file = path.join(opts.root || BALE_ROOT, "audit", "calls.jsonl");
  try {
    const lines = fs.readFileSync(file, "utf8").trim().split(/\r?\n/).filter(Boolean);
    return lines.slice(-limit)
      .map((line) => { try { return JSON.parse(line); } catch { return null; } })
      .filter(Boolean)
      .reverse();
  } catch {
    return [];
  }
}
