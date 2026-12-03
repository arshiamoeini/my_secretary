// تست‌های آفلاین سرویس تماس (phone-run) و راه‌انداز CowAgent (launch).
// همه در حالت mock/شبیه‌ساز — بدون شبکه، بدون LLM، بدون dial واقعی.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildEnv, DATA_DIR } from "../cow/launch.mjs";

const PRODUCT_ROOT = fileURLToPath(new URL("..", import.meta.url));
const PHONE_RUN = path.join(PRODUCT_ROOT, "phone-run.mjs");
const SCRIPT = "سلام، دخترم امروز مریض است و نمی‌آید.\nممنون، خداحافظ.";

/** هر فراخوانی دفتر و audit تازهٔ خودش را دارد تا تست‌ها مستقل بمانند. */
function runPhoneRun(extraArgs) {
  const office = fs.mkdtempSync(path.join(os.tmpdir(), "office-prun-"));
  const audit = fs.mkdtempSync(path.join(os.tmpdir(), "audit-prun-"));
  const env = {
    ...process.env,
    OFFICE_DIR: office,
    PHONE_SIMULATE: "1",
    PHONE_AUDIT_DIR: audit,
    PHONE_SCRIPT: SCRIPT,
    AVAL_API_KEY: "",
    AVALAI_API_KEY: "",
  };
  const r = spawnSync(process.execPath, [PHONE_RUN, ...extraArgs], { encoding: "utf8", env, timeout: 120000 });
  return { r, office };
}

function parseJsonl(stdout) {
  return stdout.split(/\r?\n/).filter((l) => l.startsWith("{")).map((l) => JSON.parse(l));
}

test("phone-run mock: تماس شبیه‌ساز کامل با ترنسکریپت و ثبت پیام — صفر usd", () => {
  const { r, office } = runPhoneRun(["--to", "09121234567", "--task", "پیام غیبت را بگیر و مطمئن شو ثبت شد", "--mock"]);
  assert.equal(r.status, 0, `stderr: ${(r.stderr || "").slice(0, 400)}`);
  const events = parseJsonl(r.stdout).filter((e) => e.name);
  const names = events.map((e) => e.name);
  assert.ok(names.includes("phone_call"));
  assert.ok(names.includes("phone_listen"));
  assert.ok(names.includes("phone_say"));
  assert.ok(names.includes("phone_hangup"));

  const result = parseJsonl(r.stdout).find((e) => e.type === "result");
  assert.equal(result.ok, true);
  assert.equal(result.mock, true);
  assert.ok(result.transcript.includes("Caller: سلام، دخترم امروز مریض است و نمی‌آید."));
  assert.ok(result.transcript.includes("AI:"));
  assert.equal(result.usage.output, 0);
  assert.ok(!r.stdout.includes('"usd"'), "no spend anywhere");

  // پیام گوینده واقعاً در دفتر ثبت شده باشد
  const files = fs.readdirSync(path.join(office, "log")).filter((f) => f.startsWith("messages-"));
  assert.equal(files.length, 1, "one message file written");
  assert.ok(fs.readFileSync(path.join(office, "log", files[0]), "utf8").includes("مریض"));
});

test("phone-run dry-run: PREVIEW بدون هیچ تماس و بدون ثبت پیام", () => {
  const { r, office } = runPhoneRun(["--to", "09121234567", "--task", "بررسی شماره", "--mock", "--dry-run"]);
  assert.equal(r.status, 0);
  const call = JSON.parse(parseJsonl(r.stdout).find((e) => e.name === "phone_call").result);
  assert.equal(call.code, "dry-run");
  assert.equal(call.state, "PREVIEW");
  const result = parseJsonl(r.stdout).find((e) => e.type === "result");
  assert.equal(result.dryRun, true);
  const logDir = path.join(office, "log");
  const files = fs.existsSync(logDir) ? fs.readdirSync(logDir).filter((f) => f.startsWith("messages-")) : [];
  assert.equal(files.length, 0, "no message file on dry-run");
});

test("phone-run شمارهٔ نامعتبر: خطای تمیز نه کرش", () => {
  const { r } = runPhoneRun(["--to", "123", "--task", "تست", "--mock"]);
  assert.equal(r.status, 1);
  const result = parseJsonl(r.stdout).find((e) => e.type === "result");
  assert.equal(result.ok, false);
  assert.ok(r.stdout.includes("invalid-number"), "bridge refusal surfaces in events");
});

test("phone-run بدون آرگومان: usage و کد ۲", () => {
  const { r } = runPhoneRun([]);
  assert.equal(r.status, 2);
  assert.ok((r.stderr || "").includes("usage:"));
});

test("launch.buildEnv: پیکربندی کامل CowAgent در env، بدون کلید روی دیسک", () => {
  const env = buildEnv({
    AVAL_API_KEY: "test-key-xyz",
    OFFICE_DIR: os.tmpdir(),
    PHONE_AUDIT_DIR: os.tmpdir(),
  });
  assert.equal(env.bot_type, "custom");
  assert.equal(env.channel_type, "web");
  assert.equal(env.web_port, "9899");
  assert.equal(env.custom_api_key, "test-key-xyz");
  assert.ok(env.custom_api_base.includes("avalai"));
  assert.ok(String(env.model).includes("grok-4-fast-non-reasoning"), `model=${env.model}`);
  assert.equal(env.agent_workspace, path.resolve(os.tmpdir()));
  assert.equal(env.agent_permission_mode, "workspace-write");
  assert.equal(env.COW_DATA_DIR, DATA_DIR);
  assert.equal(env.PHONE_SIMULATE, "1");
  assert.ok(String(env.PHONE_CONFIG).toLowerCase().includes("phone.config.json"));
});

test("launch.buildEnv: بدون کلید، custom_api_key حذف می‌شود", () => {
  const env = buildEnv({ OFFICE_DIR: os.tmpdir(), PHONE_AUDIT_DIR: os.tmpdir(), AVAL_API_KEY: "", AVALAI_API_KEY: "" });
  assert.equal(env.custom_api_key, undefined);
});
