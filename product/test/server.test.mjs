// تست‌های آفلاین سرور — HTTP روی 127.0.0.1 با پورت تصادفی، چت در حالت mock اجباری،
// تلفن در شبیه‌ساز. هیچ تستی به اینترنت زده نمی‌شود و تماس واقعی ممکن نیست.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { loadProductConfig, applyPhoneEnv } from "../config.mjs";
import { createContext, isLiveReady } from "../agent/loop.mjs";
import { createOfficeServer } from "../server.mjs";

const office = fs.mkdtempSync(path.join(os.tmpdir(), "office-srv-"));
const audit = fs.mkdtempSync(path.join(os.tmpdir(), "office-srv-audit-"));

let server;
let base;

before(async () => {
  process.env.OFFICE_MOCK = "1";
  process.env.OFFICE_DIR = office;
  process.env.OFFICE_PORT = "0";
  process.env.PHONE_SIMULATE = "1";
  process.env.PHONE_AUDIT_DIR = audit;
  process.env.PHONE_SCRIPT = "سلام، دخترم مریض است.\nممنون، خداحافظ.";
  delete process.env.OFFICE_CONFIG;

  const productCfg = loadProductConfig(process.env);
  applyPhoneEnv(productCfg, process.env);
  const ctx = createContext({ productCfg });
  const effective = { mock: productCfg.mock || !isLiveReady(ctx) };
  server = createOfficeServer({ productCfg, ctx, effective });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((resolve) => server.close(resolve)));

function sseEvents(text) {
  return text
    .split("\n\n")
    .filter((line) => line.startsWith("data: "))
    .map((line) => JSON.parse(line.slice(6)));
}

test("صفحهٔ اصلی سرو می‌شود", async () => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes("منشی مجازی دفتر مدرسه"));
  assert.ok(html.includes('dir="rtl"'));
});

test("خارج از public سرو نمی‌شود", async () => {
  const res = await fetch(`${base}/../config.mjs`);
  assert.ok([403, 404].includes(res.status), `status=${res.status}`);
});

test("meta: mock اجباری و شبیه‌ساز", async () => {
  const meta = await (await fetch(`${base}/api/meta`)).json();
  assert.equal(meta.ok, true);
  assert.equal(meta.mock, true);
  assert.equal(meta.simulate, true);
});

test("readiness در شبیه‌ساز: همهٔ چک‌ها سبز/رد‌شدنی", async () => {
  const rd = await (await fetch(`${base}/api/phone/readiness`)).json();
  assert.equal(rd.ok, true);
  const mode = rd.checks.find((c) => c.id === "mode");
  assert.equal(mode.ok, true);
  assert.ok(mode.detail.includes("simulation"));
});

test("چت mock: پیام ثبت می‌شود و فایل واقعی نوشته می‌شود", async () => {
  const res = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message: "پیام بگیر: علی امروز غیبت داشت" }),
  });
  assert.equal(res.status, 200);
  const events = sseEvents(await res.text());
  const types = events.map((e) => e.type);
  assert.ok(types.includes("tool"));
  assert.ok(types.includes("answer"));
  const done = events.find((e) => e.type === "done");
  assert.equal(done.ok, true);
  assert.equal(done.mock, true);
  assert.ok(done.answer.includes("ثبت شد"));
  assert.ok(done.sessionId);

  const tool = events.find((e) => e.type === "tool");
  assert.equal(tool.name, "write_file");
  const written = path.join(office, tool.args.path.replace(/\//g, path.sep));
  assert.ok(fs.existsSync(written), "فایل پیام باید واقعاً نوشته شده باشد");
});

test("چت خالی رد می‌شود", async () => {
  const res = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message: "   " }),
  });
  assert.equal(res.status, 400);
});

test("تلفن: dry-run از طریق API", async () => {
  const res = await fetch(`${base}/api/phone/call`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to: "09121234567", dryRun: true }),
  });
  const value = await res.json();
  assert.equal(value.ok, true);
  assert.equal(value.code, "dry-run");
});

test("تلفن: status بدون تماس = IDLE شبیه‌ساز", async () => {
  const st = await (await fetch(`${base}/api/phone/status`)).json();
  assert.equal(st.ok, true);
  assert.equal(st.state, "IDLE");
  assert.equal(st.simulated, true);
});

test("تلفن: شمارهٔ نامعتبر رد می‌شود", async () => {
  const res = await fetch(`${base}/api/phone/call`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to: "123" }),
  });
  const value = await res.json();
  assert.equal(value.ok, false);
  assert.equal(value.code, "invalid-number");
  assert.equal(res.status, 409);
});

test("چت: ریست نشست", async () => {
  const first = sseEvents(
    await (
      await fetch(`${base}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "سلام" }),
      })
    ).text()
  );
  const id = first.find((e) => e.type === "done").sessionId;
  const reset = await (await fetch(`${base}/api/chat/reset`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId: id }),
  })).json();
  assert.equal(reset.ok, true);
});
