// تست‌های آفلاین CLI بله (bale-run.mjs) و پیش‌فرض کانال در راه‌انداز CowAgent.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { runBale } from "../bale-run.mjs";
import { buildEnv } from "../cow/launch.mjs";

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

test("runBale: نگاشت اکشن‌ها به argv پل بله", async () => {
  const fake = fakeCli();
  const deps = { runCli: fake.runCli };
  await runBale({ action: "readiness" }, { deps });
  await runBale({ action: "status" }, { deps });
  await runBale({ action: "dial", to: "2006603165", greeting: "سلام", dryRun: true }, { deps });
  await runBale({ action: "say", text: "متن" }, { deps });
  await runBale({ action: "listen", seconds: 9 }, { deps });
  await runBale({ action: "hangup" }, { deps });
  await runBale({ action: "contacts" }, { deps });
  assert.deepEqual(fake.calls.map((c) => c.argv), [
    ["readiness"],
    ["status"],
    ["dial", "--to", "2006603165", "--greeting", "سلام", "--dry-run"],
    ["say", "--text", "متن"],
    ["listen", "--seconds", "9"],
    ["hangup"],
    ["contacts"],
  ]);
});

test("runBale: dial بدون to و say بدون text خطای usage می‌دهند (بدون تماس با پل)", async () => {
  const fake = fakeCli();
  const deps = { runCli: fake.runCli };
  const dial = await runBale({ action: "dial" }, { deps });
  const say = await runBale({ action: "say" }, { deps });
  assert.equal(dial.ok, false);
  assert.equal(dial.code, "usage");
  assert.equal(say.ok, false);
  assert.equal(say.code, "usage");
  assert.equal(fake.calls.length, 0);
});

test("runBale: اکشن ناشناخته", async () => {
  const result = await runBale({ action: "teleport" }, { deps: fakeCli() });
  assert.equal(result.ok, false);
  assert.equal(result.code, "unknown-action");
});

test("runBale: گزارش نهایی type=result و action دارد و emit می‌شود", async () => {
  const emitted = [];
  const result = await runBale({ action: "status" }, { emit: (r) => emitted.push(r), deps: fakeCli({ ok: true, active: false }) });
  assert.equal(result.type, "result");
  assert.equal(result.action, "status");
  assert.equal(result.active, false);
  assert.deepEqual(emitted, [result]);
});

test("runBale: call-log از audit پل می‌خواند (جدیدترین اول، با limit)", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bale-run-log-"));
  try {
    fs.mkdirSync(path.join(tmp, "audit"), { recursive: true });
    const rows = [{ ts: 1, to: "111" }, { ts: 2, to: "222" }, { ts: 3, to: "333" }];
    fs.writeFileSync(path.join(tmp, "audit", "calls.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n"), "utf8");
    const result = await runBale({ action: "call-log", limit: 2 }, { deps: { root: tmp } });
    assert.equal(result.ok, true);
    assert.deepEqual(result.calls.map((c) => c.to), ["333", "222"]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("launch buildEnv: کانال پیش‌فرض کنسول bale است و env اپراتور مقدم می‌ماند", () => {
  const env = buildEnv({});
  assert.equal(env.PHONE_CHANNEL, "bale");
  const gsm = buildEnv({ PHONE_CHANNEL: "gsm" });
  assert.equal(gsm.PHONE_CHANNEL, "gsm");
});
