// حلقهٔ Vanilla ReAct — اقتباس مستقیم از برندهٔ کنترلِ بنچمارک فریم‌ورک‌ها
// (benchmark/adapters/vanilla.mjs، امتیاز 0.974، میانهٔ 19.7s) و همان شکست
// PHONE_TOOL=1 که در bench/RESULTS.md 16/16 گذشت.
//
// سه تغییر نسبت به آن فایل، هر سه additive:
//   1) کلید هاردکد حذف شده — کلید/مدل/پایه از پیکربندی پل می‌آید (resolveAvalKey).
//   2) هر گام حلقه با onEvent بیرون استریم می‌شود (SSE سرور).
//   3) callModel تزریقی است تا تست‌ها بدون شبکه، کل حلقهٔ واقعی را برانند.
// کپ‌های اثبات‌شده دست‌نخورده‌اند: ۳۰ گام، ددلاین، سقف 2000 کاراکتر نتیجهٔ ابزار،
// temperature 0، سقف 8000/20000 کاراکتر خروجی shell/read.

import fs from "node:fs";
import { spawn } from "node:child_process";
import { listDir, readFile, writeFile, safeJoin } from "../tools/files.mjs";
import { phoneAction, phoneConfig } from "../tools/phone.mjs";
import { schoolAction } from "../tools/school.mjs";
import { buildSystemPrompt } from "./persona.mjs";

// ---------- ابزارها (اسکیمای عین بنچمارک) ----------

const baseTools = [
  {
    type: "function",
    function: {
      name: "list_dir",
      description: "List files under a directory (relative to the working directory).",
      parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
    },
  },
  {
    type: "function",
    function: {
      name: "read_file",
      description: "Read a UTF-8 text file.",
      parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
    },
  },
  {
    type: "function",
    function: {
      name: "write_file",
      description: "Write a UTF-8 text file, creating parent directories.",
      parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] },
    },
  },
  {
    type: "function",
    function: {
      name: "run_shell",
      description: "Run a shell command in the working directory (PowerShell on Windows).",
      parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
    },
  },
  {
    type: "function",
    function: {
      name: "done",
      description: "Finish the task and return your final answer to the user.",
      parameters: { type: "object", properties: { answer: { type: "string" } }, required: ["answer"] },
    },
  },
];

const phoneTools = [
  {
    type: "function",
    function: {
      name: "phone_call",
      description:
        "Dial a real Iranian number through the SIM in the operator's phone (ADB + the phone's own dialer) and optionally speak `greeting` with local Persian TTS. No telephony API and no per-minute fee, but it is a real call to a real person: it is blocked unless the operator sets PHONE_ALLOW_DIAL=1, the number passes PHONE_ALLOWLIST, and the hourly call cap is not reached. Set dry_run=true to validate and log without dialing.",
      parameters: {
        type: "object",
        properties: {
          to: { type: "string", description: "Iranian mobile or landline, e.g. 09121234567, 02112345678 or +989121234567" },
          greeting: { type: "string", description: "First sentences to speak once the call connects. Keep it under 1200 characters." },
          dry_run: { type: "boolean", description: "Validate the number and log the intent without dialing." },
        },
        required: ["to"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "phone_say",
      description:
        "Speak `text` into the active call using local text-to-speech. Returns the voice and any warning (for example, no Persian voice installed).",
      parameters: {
        type: "object",
        properties: { text: { type: "string", description: "Words to speak. One or two short sentences." } },
        required: ["text"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "phone_listen",
      description:
        "Record the other party for a few seconds and transcribe it locally. Returns `text`; an empty text means silence or that no local STT engine is configured — never assume what the caller said.",
      parameters: {
        type: "object",
        properties: { seconds: { type: "number", description: "Recording length, 2–30 seconds. Defaults to PHONE_LISTEN_SECONDS." } },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "phone_status",
      description:
        "Report the active call session and reconcile it with the phone's live telephony state. A call that ended on the phone is archived and reported as IDLE.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "phone_hangup",
      description: "End the active call and archive its transcript. Always call this when the conversation is over.",
      parameters: { type: "object", properties: {} },
    },
  },
];

const schoolTools = [
  {
    type: "function",
    function: {
      name: "school_task",
      description:
        "Run one deterministic school-office domain action on the office files (attendance, terms, tuition, class schedule, guardian outreach, Instagram content). Actions: report (daily summary), attendance {class,date?,records:[{student_id,status,reason?,excused?,reported_by?}]} or quick form {class,date?,absent?,tardy?,reason?,excused?} (comma/«و»-separated student ids, everyone else present; absent list empty = all present) or {class,roll:true} to list the class students for a short reply — recording attendance auto-checks term close (session 13 → invoice + guardian notification draft); term-status {class?|student_id?}; term-check {class?}; payment {student_id,term,amount,method?,note?}; reschedule {class,day?,start?,end?} — refuses teacher/student conflicts; outreach {op:list|approve|send,id?,approved_by?,dry_run?} — approve REQUIRES the human operator's name in approved_by, send only works on queued items and keeps every phone-bridge gate; content {topic,type?,class?,live?} — Instagram caption draft (live=true uses the Aval model). Never approve outreach yourself.",
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["report", "attendance", "term-status", "term-check", "payment", "reschedule", "outreach", "content"],
          },
          args: { type: "object", description: "Action-specific arguments (see description)." },
        },
        required: ["action"],
      },
    },
  },
];

const PHONE_TOOL_NAMES = new Set(phoneTools.map((tool) => tool.function.name));

/** اسکیمای ابزارها؛ run_shell طبق پیکربندی قابل حذف است. */
export function buildTools({ enableShell = true, channel = "gsm" } = {}) {
  const phone = channel === "bale" ? phoneTools.map(withBaleDescription) : phoneTools;
  const tools = [...baseTools, ...phone, ...schoolTools];
  return enableShell ? tools : tools.filter((t) => t.function.name !== "run_shell");
}

// کانال بله: همان نام‌ها، توضیح‌های متناسب با پل بله (شناسهٔ کاربری، دروازه‌های BALE_*).
const BALE_DESCRIPTIONS = {
  phone_call:
    "Dial a Bale messenger user by their numeric Bale user_id through the owner's logged-in Bale account (balenova + LiveKit) and optionally speak `greeting` with Persian TTS. It is a real call to a real person: blocked unless the operator sets BALE_ALLOW_DIAL=1, the id passes BALE_ALLOWLIST, and the hourly call cap is not reached. Set dry_run=true to preview without dialing.",
  phone_status:
    "Report the active Bale call session (call id, remote joined, duration, voice spend). A call that ended is reported as not active.",
};

function withBaleDescription(tool) {
  const override = BALE_DESCRIPTIONS[tool.function.name];
  if (!override) return tool;
  const next = { ...tool, function: { ...tool.function, description: override } };
  if (tool.function.name === "phone_call") {
    next.function.parameters = {
      ...tool.function.parameters,
      properties: {
        ...tool.function.parameters.properties,
        to: { type: "string", description: "Numeric Bale user_id of the target (not a phone number), e.g. 2006603165" },
      },
    };
  }
  return next;
}

/** نتیجهٔ ابزار تلفن اگر از 2000 کاراکتر گذشت، چاقی‌ها حذف می‌شوند نه بریدن JSON. */
function phoneResult(value) {
  const text = JSON.stringify(value);
  if (text.length <= 2000) return text;
  const { transcript, archive, preview, ...rest } = value ?? {};
  const compact = JSON.stringify(rest);
  return compact.length <= 2000 ? compact : compact.slice(0, 2000);
}

// ---------- اجرای یک ابزار ----------

async function runTool(name, args, ctx) {
  if (name === "done") return "ok";
  if (name === "list_dir") return listDir(ctx.sandbox, args.path);
  if (name === "read_file") return readFile(ctx.sandbox, args.path);
  if (name === "write_file") return writeFile(ctx.sandbox, args.path, args.content);
  if (name === "run_shell") return ctx.enableShell ? shell(ctx.sandbox, args.command || "") : "run_shell is disabled by configuration";
  if (PHONE_TOOL_NAMES.has(name)) {
    try {
      const call = await phoneAction(name, args, { config: ctx.phoneCfg, deps: ctx.phoneDeps });
      return phoneResult(call);
    } catch (e) {
      return `phone bridge error: ${e.message}`;
    }
  }
  if (name === "school_task") {
    try {
      const value = await schoolAction(args.action, args.args || {}, {
        root: ctx.sandbox,
        phoneCfg: ctx.phoneCfg,
        phoneDeps: ctx.phoneDeps,
      });
      return phoneResult(value);
    } catch (e) {
      return `school error: ${e.message}`;
    }
  }
  return "unknown tool";
}

function shell(cwd, command, timeoutMs = 60000) {
  return new Promise((resolve) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-Command", command], { cwd, windowsHide: true });
    let out = "";
    let err = "";
    const t = setTimeout(() => { try { child.kill(); } catch {} }, timeoutMs);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => { clearTimeout(t); resolve(`exit ${code}\n${out}${err}`.slice(0, 8000)); });
    child.on("error", (e) => { clearTimeout(t); resolve(`error ${e}`); });
  });
}

// ---------- فراخوانی مدل ----------

function defaultCallModel(ctx) {
  return async (messages, tools) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60000);
    try {
      const r = await fetch(`${ctx.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${ctx.apiKey}` },
        signal: controller.signal,
        body: JSON.stringify({ model: ctx.model, messages, tools, tool_choice: "auto", temperature: 0 }),
      });
      const t = await r.text();
      if (!r.ok) throw new Error(`HTTP ${r.status}: ${t.slice(0, 400)}`);
      return JSON.parse(t);
    } finally {
      clearTimeout(timer);
    }
  };
}

// ---------- یک نوبت ReAct ----------

/**
 * یک نوبت گفت‌وگو: تاریخچه را با ابزارها پیش می‌برد تا پاسخ نهایی.
 * همان قرارداد reactTurn بنچمارک + onEvent.
 * @returns {{answer, steps, viaDone, error, usage, durationMs}}
 */
export async function reactTurn({ ctx, messages, onEvent = () => {}, callModel } = {}) {
  const emit = typeof onEvent === "function" ? onEvent : () => {};
  const model = callModel || defaultCallModel(ctx);
  const tools = ctx.tools;
  const deadline = Date.now() + ctx.timeoutMs;
  const usage = { input: 0, output: 0 };
  const started = Date.now();

  let answer = "";
  let steps = 0;
  let viaDone = false;
  let error = null;

  while (steps < ctx.maxSteps && Date.now() < deadline) {
    if (steps > 0) await new Promise((r) => setTimeout(r, 200));
    steps++;
    let resp;
    const calledAt = Date.now();
    try {
      resp = await model(messages, tools);
    } catch (e) {
      error = String(e);
      emit({ type: "error", error });
      break;
    }
    emit({ type: "model", ms: Date.now() - calledAt, model: ctx.model });
    usage.input += resp.usage?.prompt_tokens || 0;
    usage.output += resp.usage?.completion_tokens || 0;

    const msg = resp.choices?.[0]?.message || {};
    messages.push(msg);
    const calls = msg.tool_calls || [];
    if (!calls.length) {
      answer = msg.content || "";
      emit({ type: "answer", answer });
      break;
    }
    for (const c of calls) {
      const name = c.function?.name;
      let args = {};
      try { args = JSON.parse(c.function?.arguments || "{}"); } catch {}
      const result = await runTool(name, args, ctx);
      emit({ type: "tool", name, args, result: String(result).slice(0, 2000) });
      messages.push({ role: "tool", tool_call_id: c.id, content: String(result) });
      if (name === "done") { answer = args.answer || ""; viaDone = true; emit({ type: "answer", answer }); }
    }
    if (answer || viaDone) break;
  }

  return { answer, steps, viaDone, error, usage, durationMs: Date.now() - started };
}

// ---------- زمینه ----------

/**
 * زمینهٔ یک بار اجرا: مدل/کلید از پیکربندی پل، sandbox از پیکربندی محصول.
 * کلید هرگز در رویدادها/لاگ‌ها بازنمی‌گردد.
 */
export function createContext({ productCfg, phoneCfg = null, deps = null } = {}) {
  const cfg = phoneCfg || phoneConfig();
  return {
    sandbox: productCfg.officeDir,
    baseUrl: cfg.aval.baseUrl,
    apiKey: cfg.aval.apiKey,
    model: productCfg.model || cfg.agent.model,
    enableShell: productCfg.enableShell,
    maxSteps: productCfg.maxSteps,
    timeoutMs: productCfg.timeoutMs,
    phoneCfg: cfg,
    phoneDeps: deps,
    tools: buildTools({ enableShell: productCfg.enableShell, channel: productCfg.phone?.channel }),
    system: buildSystemPrompt({ phone: true }),
  };
}

/** مغز زنده فقط با کلید و مدل معنی‌دار است؛ در غیر این صورت سرور mock را برمی‌گزیند. */
export function isLiveReady(ctx) {
  return Boolean(ctx.apiKey && ctx.model);
}

/** تاریخچهٔ چت را می‌سازد (system + seed اختیاری از AGENT.md دفتر). */
export function newMessages(ctx) {
  const messages = [{ role: "system", content: ctx.system }];
  const briefFile = safeJoin(ctx.sandbox, "AGENT.md");
  try {
    const brief = fs.readFileSync(briefFile, "utf8").slice(0, 2000);
    if (brief.trim()) messages.push({ role: "system", content: `قواعد این دفتر (office/AGENT.md):\n${brief}` });
  } catch {
    // دفتر هنوز AGENT.md ندارد؛ پرامپت اصلی کافی است.
  }
  return messages;
}

