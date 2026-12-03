// تست‌های آفلاین حلقهٔ ReAct — مدل ساختگی تزریقی، بدون هیچ فراخوانی شبکه.
// مسیر ابزار تلفن با پیکربندی شبیه‌سازِ پل (تماس اسکریپت‌شده، صفر خرج) آزموده می‌شود.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { loadConfig } from "../../tools/phone-bridge/src/config.mjs";
import { reactTurn, buildTools, newMessages, isLiveReady, createContext } from "../agent/loop.mjs";

const office = fs.mkdtempSync(path.join(os.tmpdir(), "office-loop-"));
const audit = fs.mkdtempSync(path.join(os.tmpdir(), "office-audit-"));

function fakeModel(script) {
  let i = 0;
  const calls = [];
  return Object.assign(
    async () => {
      const step = script[Math.min(i, script.length - 1)];
      i++;
      return { choices: [{ message: typeof step === "function" ? step() : step }], usage: { prompt_tokens: 10, completion_tokens: 5 } };
    },
    { calls }
  );
}

function makeCtx(overrides = {}) {
  const phoneCfg = loadConfig({
    PHONE_SIMULATE: "1",
    PHONE_SCRIPT: "سلام، صبح بخیر.\nممنون، خداحافظ.",
    PHONE_AUDIT_DIR: audit,
  });
  return {
    sandbox: office,
    baseUrl: "http://127.0.0.1:9", // هیچ چیزی به این آدرس زده نمی‌شود
    apiKey: "test-key",
    model: "fake-model",
    enableShell: false,
    maxSteps: 10,
    timeoutMs: 10000,
    phoneCfg,
    phoneDeps: {},
    tools: buildTools({ enableShell: false }),
    system: "sys",
    ...overrides,
  };
}

test("حلقهٔ ReAct: ابزارها اجرا و پاسخ نهایی استخراج می‌شود", async () => {
  const model = fakeModel([
    { tool_calls: [{ id: "c1", function: { name: "list_dir", arguments: JSON.stringify({ path: "." }) } }] },
    { tool_calls: [{ id: "c2", function: { name: "write_file", arguments: JSON.stringify({ path: "log/note.md", content: "یادداشت" }) } }] },
    { content: "انجام شد: یادداشت نوشته شد." },
  ]);
  const ctx = makeCtx();
  const messages = newMessages(ctx);
  const events = [];
  const turn = await reactTurn({ ctx, messages, onEvent: (e) => events.push(e), callModel: model });

  assert.equal(turn.error, null);
  assert.equal(turn.answer, "انجام شد: یادداشت نوشته شد.");
  assert.equal(turn.steps, 3);
  assert.equal(fs.readFileSync(path.join(office, "log", "note.md"), "utf8"), "یادداشت");

  const kinds = events.map((e) => e.type);
  assert.deepEqual(kinds, ["model", "tool", "model", "tool", "model", "answer"]);
  assert.equal(events[1].name, "list_dir");
  assert.equal(events[3].name, "write_file");
  assert.equal(turn.usage.input, 30); // ۳ فراخوانی × 10
});

test("خروج از sandbox در نتیجهٔ ابزار گزارش می‌شود نه اجرا", async () => {
  const model = fakeModel([
    { tool_calls: [{ id: "c1", function: { name: "read_file", arguments: JSON.stringify({ path: "../../secret.txt" }) } }] },
    { content: "ok" },
  ]);
  const ctx = makeCtx();
  const messages = newMessages(ctx);
  const events = [];
  await reactTurn({ ctx, messages, onEvent: (e) => events.push(e), callModel: model });
  assert.equal(events[1].result, "path outside sandbox");
});

test("سقف گام حلقه محترم شمرده می‌شود", async () => {
  const loopMsg = { tool_calls: [{ id: "x", function: { name: "phone_status", arguments: "{}" } }] };
  const model = fakeModel([loopMsg]);
  const ctx = makeCtx({ maxSteps: 3 });
  const turn = await reactTurn({ ctx, messages: newMessages(ctx), callModel: model });
  assert.equal(turn.steps, 3);
  assert.equal(turn.answer, "");
});

test("ابزار تلفن: dry-run بدون سخت‌افزار جواب می‌دهد و دروازه‌ها می‌مانند", async () => {
  const model = fakeModel([
    { tool_calls: [{ id: "c1", function: { name: "phone_call", arguments: JSON.stringify({ to: "09121234567", dry_run: true }) } }] },
    { content: "بررسی شد." },
  ]);
  const ctx = makeCtx();
  const messages = newMessages(ctx);
  const events = [];
  const turn = await reactTurn({ ctx, messages, onEvent: (e) => events.push(e), callModel: model });
  assert.equal(turn.answer, "بررسی شد.");
  const result = JSON.parse(events[1].result);
  assert.equal(result.ok, true);
  assert.equal(result.code, "dry-run");
  assert.equal(result.state, "PREVIEW");
});

test("ابزار تلفن: تماس شبیه‌سازی‌شدهٔ کامل — شنیدن اسکریپت و قطع، صفر خرج", async () => {
  const ctx = makeCtx();
  const messages = newMessages(ctx);
  const events = [];
  const model = fakeModel([
    { tool_calls: [{ id: "c1", function: { name: "phone_call", arguments: JSON.stringify({ to: "02112345678", greeting: "سلام، منشی دفتر هستم." }) } }] },
    { tool_calls: [{ id: "c2", function: { name: "phone_listen", arguments: "{}" } }] },
    { tool_calls: [{ id: "c3", function: { name: "phone_say", arguments: JSON.stringify({ text: "ثبت شد، به‌زودی تماس می‌گیریم." }) } }] },
    { tool_calls: [{ id: "c4", function: { name: "phone_hangup", arguments: "{}" } }] },
    { content: "تماس شبیه‌سازی‌شده تمام شد." },
  ]);
  const turn = await reactTurn({ ctx, messages, onEvent: (e) => events.push(e), callModel: model });

  assert.equal(turn.answer, "تماس شبیه‌سازی‌شده تمام شد.");
  const dial = JSON.parse(events[1].result);
  assert.equal(dial.ok, true);
  assert.equal(dial.state, "SIMULATED");
  const heard = JSON.parse(events[3].result);
  assert.equal(heard.text, "سلام، صبح بخیر.");
  const said = JSON.parse(events[5].result);
  assert.equal(said.ok, true);
  assert.equal(said.simulated, true);
  const hang = JSON.parse(events[7].result);
  assert.equal(hang.ok, true);
  // شبیه‌ساز هرگز صدا سنتز نمی‌کند: هیچ usd در هیچ نتیجه‌ای نیست.
  for (const e of events.filter((x) => x.type === "tool")) {
    assert.ok(!/"usd"/.test(e.result), `no usd in ${e.name}`);
  }
});

test("createContext و isLiveReady: بدون کلید، مغز زنده شمرده نمی‌شود", () => {
  const productCfg = { officeDir: office, enableShell: true, maxSteps: 30, timeoutMs: 60000, model: "" };
  const phoneCfg = loadConfig({ PHONE_SIMULATE: "1", PHONE_AUDIT_DIR: audit, AVAL_API_KEY: "" });
  delete phoneCfg.aval.apiKey;
  const ctx = createContext({ productCfg, phoneCfg });
  assert.equal(isLiveReady(ctx), false);
  const ctx2 = createContext({ productCfg, phoneCfg: { ...phoneCfg, aval: { ...phoneCfg.aval, apiKey: "k" }, agent: { model: "m" } } });
  assert.equal(isLiveReady(ctx2), true);
});
