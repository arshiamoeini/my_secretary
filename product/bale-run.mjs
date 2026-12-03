// CLI پل بله برای skill دفتر در CowAgent (همان قرارداد school-run.mjs).
//
//   node bale-run.mjs readiness
//   node bale-run.mjs dial --to 2006603165 [--greeting "سلام"] [--dry-run]
//   node bale-run.mjs say --text "..."
//   node bale-run.mjs listen [--seconds 8]
//   node bale-run.mjs hangup
//   node bale-run.mjs status
//   node bale-run.mjs call-log [--limit 20]
//   node bale-run.mjs contacts
//
// آخرین خط stdout همیشه {"type":"result",...} است. کد خروج: 0 موفق / 1 خطا / 2 usage.
// دروازه‌ها (BALE_ALLOW_DIAL/BALE_ALLOWLIST/سقف ساعتی/بودجه) داخل خود پل بله‌اند و
// اینجا هیچ دروازه‌ای روشن یا دور زده نمی‌شود.

import path from "node:path";
import { fileURLToPath } from "node:url";
import { baleAction, readiness, status, callLog, runCli } from "./tools/bale.mjs";

const USAGE = `usage: node bale-run.mjs <action> [--to <bale user_id>] [--greeting "..."] [--text "..."] [--seconds n] [--limit n] [--dry-run]
actions: readiness | dial | say | listen | hangup | status | call-log | contacts`;

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--to") args.to = argv[++i];
    else if (a === "--greeting") args.greeting = argv[++i];
    else if (a === "--text") args.text = argv[++i];
    else if (a === "--seconds") args.seconds = Number(argv[++i]);
    else if (a === "--limit") args.limit = Number(argv[++i]);
    else if (a === "--dry-run") args.dryRun = true;
    else if (a === "--help" || a === "-h") args.help = true;
    else if (!a.startsWith("--") && !args.action) args.action = a;
  }
  return args;
}

export async function runBale(args, { emit, deps } = {}) {
  let result;
  switch (args.action) {
    case "readiness":
      result = await readiness({ deps });
      break;
    case "status":
      result = await status({ deps });
      break;
    case "dial":
      if (!args.to) result = { ok: false, code: "usage", error: "--to (numeric Bale user_id) is required" };
      else result = await baleAction("phone_call", { to: args.to, greeting: args.greeting, dry_run: args.dryRun }, { deps });
      break;
    case "say":
      if (!args.text) result = { ok: false, code: "usage", error: "--text is required" };
      else result = await baleAction("phone_say", { text: args.text }, { deps });
      break;
    case "listen":
      result = await baleAction("phone_listen", { seconds: args.seconds }, { deps });
      break;
    case "hangup":
      result = await baleAction("phone_hangup", {}, { deps });
      break;
    case "call-log":
      result = { ok: true, calls: callLog(args.limit || 20, { root: deps?.root }) };
      break;
    case "contacts":
      result = await (deps?.runCli || runCli)(["contacts"], deps?.cliOptions);
      break;
    default:
      result = { ok: false, code: "unknown-action", error: `unknown action: ${args.action ?? "(none)"}` };
  }
  const report = { type: "result", action: args.action, ...result };
  if (emit) emit(report);
  return report;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.action) {
    process.stderr.write(USAGE + "\n");
    process.exit(2);
  }
  const result = await runBale(args, { emit: (r) => process.stdout.write(JSON.stringify(r) + "\n") });
  process.exit(result.ok ? 0 : 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
