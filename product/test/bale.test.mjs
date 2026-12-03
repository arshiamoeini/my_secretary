// تست‌های آفلاین اتصال محصول به پل بله — بدون شبکه، بدون تماس واقعی.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { baleAction, callLog, runCli, BALE_ROOT } from "../tools/bale.mjs";
import { phoneAction, phoneChannel } from "../tools/phone.mjs";
import { buildTools } from "../agent/loop.mjs";
import { loadProductConfig, applyPhoneEnv } from "../config.mjs";

/** runCli جعلی که argv را ضبط می‌کند و پاسخ ثابت می‌دهد. */
function fakeCli(result = { ok: true }) {
  const calls = [];
  return {
    calls,
    runCli: async (argv, options) => {
      calls.push({ argv, options });
      return result;
    },
  };
}

test("baleAction: نگاشت پنج ابزار به argv پل بله", async () => {
  const fake = fakeCli();
  const deps = { runCli: fake.runCli };
  await baleAction("phone_call", { to: "2006603165", greeting: "سلام", dry_run: true }, { deps });
  await baleAction("phone_say", { text: "متن" }, { deps });
  await baleAction("phone_listen", { seconds: 9 }, { deps });
  await baleAction("phone_hangup", {}, { deps });
  await baleAction("phone_status", {}, { deps });
  assert.deepEqual(fake.calls.map((c) => c.argv), [
    ["dial", "--to", "2006603165", "--greeting", "سلام", "--dry-run"],
    ["say", "--text", "متن"],
    ["listen", "--seconds", "9"],
    ["hangup"],
    ["status"],
  ]);
});

test("baleAction: phone_call بدون greeting و بدون dry_run", async () => {
  const fake = fakeCli();
  await baleAction("phone_call", { to: "42" }, { deps: { runCli: fake.runCli } });
  assert.deepEqual(fake.calls[0].argv, ["dial", "--to", "42"]);
});

test("baleAction: ابزار ناشناخته خطای صریح می‌دهد", async () => {
  const result = await baleAction("phone_teleport", {}, { deps: fakeCli() });
  assert.equal(result.ok, false);
  assert.equal(result.code, "unknown-phone-tool");
});

test("phoneAction: کانال bale به پل بله می‌رود (deps.channel)", async () => {
  const fake = fakeCli({ ok: true, call_id: 7 });
  const result = await phoneAction("phone_call", { to: "42" }, { deps: { channel: "bale", runCli: fake.runCli } });
  assert.equal(result.call_id, 7);
  assert.deepEqual(fake.calls[0].argv, ["dial", "--to", "42"]);
});

test("phoneChannel: پیش‌فرض gsm است و env آن را عوض می‌کند", () => {
  const prev = process.env.PHONE_CHANNEL;
  try {
    delete process.env.PHONE_CHANNEL;
    assert.equal(phoneChannel(), "gsm");
    process.env.PHONE_CHANNEL = "bale";
    assert.equal(phoneChannel(), "bale");
    assert.equal(phoneChannel({ channel: "gsm" }), "gsm");
  } finally {
    if (prev === undefined) delete process.env.PHONE_CHANNEL;
    else process.env.PHONE_CHANNEL = prev;
  }
});

test("callLog: خواندن audit پل بله به ترتیب معکوس با limit", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bale-log-"));
  fs.mkdirSync(path.join(root, "audit"), { recursive: true });
  const records = [
    { ts: 1, to: "a", reason: "hangup" },
    { ts: 2, to: "b", reason: "hangup" },
    { ts: 3, to: "c", reason: "budget-exceeded" },
  ];
  fs.writeFileSync(path.join(root, "audit", "calls.jsonl"), records.map((r) => JSON.stringify(r)).join("\n") + "\n");
  const log = callLog(2, { root });
  assert.equal(log.length, 2);
  assert.equal(log[0].to, "c");
  assert.equal(log[1].to, "b");
  assert.deepEqual(callLog(5, { root: path.join(root, "missing") }), []);
  fs.rmSync(root, { recursive: true, force: true });
});

test("buildTools: کانال bale توضیح شناسهٔ کاربری می‌دهد، gsm همان SIM", () => {
  const baleTools = buildTools({ channel: "bale" });
  const gsmTools = buildTools({ channel: "gsm" });
  const baleCall = baleTools.find((t) => t.function.name === "phone_call");
  const gsmCall = gsmTools.find((t) => t.function.name === "phone_call");
  assert.match(baleCall.function.description, /Bale user_id/);
  assert.match(baleCall.function.parameters.properties.to.description, /not a phone number/);
  assert.match(gsmCall.function.description, /SIM/);
  assert.equal(baleTools.length, gsmTools.length);
});

test("config: PHONE_CHANNEL از env و applyPhoneEnv آن را منتشر می‌کند", () => {
  const cfg = loadProductConfig({ PHONE_CHANNEL: "bale", OFFICE_CONFIG: "/nonexistent/product.config.json" });
  assert.equal(cfg.phone.channel, "bale");
  const env = {};
  applyPhoneEnv(cfg, env);
  assert.equal(env.PHONE_CHANNEL, "bale");
  const env2 = { PHONE_CHANNEL: "gsm" };
  applyPhoneEnv(cfg, env2);
  assert.equal(env2.PHONE_CHANNEL, "gsm", "env operator wins");
});

test("runCli: باینری ناموجود خطای صریح می‌دهد نه crash", async () => {
  const result = await runCli(["readiness"], { python: path.join(os.tmpdir(), "no-such-python-xyz.exe"), timeoutMs: 15000 });
  assert.equal(result.ok, false);
  assert.equal(result.code, "bale-cli-error");
});

test("BALE_ROOT به tools/bale-bridge اشاره می‌کند", () => {
  assert.equal(path.basename(BALE_ROOT), "bale-bridge");
});
