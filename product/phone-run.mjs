// سرویس تماس تلفنی منشی — حلقهٔ Vanilla ReAct روی پل (همان مسیر اندازه‌گیری‌شدهٔ bench).
//
//   node phone-run.mjs --to 09121234567 --task "پیام غیبت را بگیر" [--dry-run] [--mock] [--script "..."]
//
// خروجی: هر رویداد یک خط JSON روی stdout ({"type":"event",...}) و آخرین خط
// {"type":"result",...}. کد خروج: 0 موفق / 1 خطا / 2 پیکربندی ناقص.
// حالت --mock (یا فقدان کلید Aval): گفت‌وگو با رانندهٔ قطعی محلی — $0 و بدون LLM.

import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadProductConfig, applyPhoneEnv, PRODUCT_ROOT } from "./config.mjs";
import { createContext, reactTurn, isLiveReady, newMessages } from "./agent/loop.mjs";
import { mockCallTurn } from "./agent/mock-call.mjs";

function parseArgs(argv) {
  const args = { script: [], timeoutMs: 240000 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--to") args.to = argv[++i];
    else if (a === "--task") args.task = argv[++i];
    else if (a === "--dry-run") args.dryRun = true;
    else if (a === "--mock") args.mock = true;
    else if (a === "--script") args.script.push(...String(argv[++i]).split(/\r?\n/).map((s) => s.trim()).filter(Boolean));
    else if (a === "--timeout") args.timeoutMs = Math.max(10000, Number(argv[++i]) || args.timeoutMs);
    else if (a === "--help" || a === "-h") args.help = true;
  }
  return args;
}

const USAGE = `usage: node phone-run.mjs --to <number> --task "<دستور فارسی تماس>" [--dry-run] [--mock] [--script "<خط1>\\n<خط2>"] [--timeout ms]`;

function prompt(args) {
  return [
    `یک تماس تلفنی برقرار کن و مأموریت زیر را انجام بده.`,
    `شمارهٔ مقصد: ${args.to}`,
    `مأموریت تماس: ${args.task}`,
    args.dryRun ? `این اجرا فقط dry-run است: با dry_run=true شماره‌گیری کن و هیچ تماس واقعی نگیر.` : "",
    `در پایان حتماً phone_hangup بزن و خلاصهٔ نتیجه را به فارسی بنویس.`,
  ].filter(Boolean).join("\n");
}

/** ترنسکریپت خوانا از رویدادهای ابزار تلفن. */
function transcriptFromEvents(events) {
  const lines = [];
  for (const e of events) {
    if (e.type !== "tool") continue;
    let v = null;
    try { v = JSON.parse(e.result); } catch { continue; }
    if (e.name === "phone_call" && v?.greeting?.text) lines.push(`AI: ${v.greeting.text}`);
    else if (e.name === "phone_call" && typeof v?.preview?.greeting === "string") lines.push(`AI (dry-run): ${v.preview.greeting}`);
    else if (e.name === "phone_listen" && v?.text) lines.push(`Caller: ${v.text}`);
    else if (e.name === "phone_say" && v?.text) lines.push(`AI: ${v.text}`);
    else if (e.name === "phone_hangup") lines.push(`— تماس تمام شد —`);
  }
  return lines.join("\n");
}

export async function runCall(args, { emit: emitFn } = {}) {
  if (args.script.length) process.env.PHONE_SCRIPT = args.script.join("\n");
  const productCfg = loadProductConfig();
  applyPhoneEnv(productCfg);
  const ctx = createContext({ productCfg });
  ctx.timeoutMs = args.timeoutMs;
  const mock = Boolean(args.mock) || !isLiveReady(ctx);

  const events = [];
  const emit = (e) => { events.push(e); if (emitFn) emitFn(e); };

  const messages = newMessages(ctx);
  messages.push({ role: "user", content: prompt(args) });

  const turn = mock
    ? await mockCallTurn({ ctx, messages, to: args.to, dryRun: Boolean(args.dryRun), onEvent: emit })
    : await reactTurn({ ctx, messages, onEvent: emit });

  return {
    ok: !turn.error,
    error: turn.error ?? null,
    answer: turn.answer || "",
    transcript: turn.transcript ?? transcriptFromEvents(events),
    steps: turn.steps,
    usage: turn.usage,
    durationMs: turn.durationMs,
    mock,
    dryRun: Boolean(args.dryRun),
    events,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.to || !args.task) {
    process.stderr.write(USAGE + "\n");
    process.exit(2);
  }
  const result = await runCall(args, { emit: (e) => process.stdout.write(JSON.stringify(e) + "\n") });
  const { events, ...report } = result;
  process.stdout.write(JSON.stringify({ type: "result", ...report }) + "\n");
  process.exit(result.ok ? 0 : 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
