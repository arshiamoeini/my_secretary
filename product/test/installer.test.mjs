// تست‌های آفلاین بوت‌استرپ نصب ویندوز (installer/env.mjs) — بدون شبکه، بدون ادمین،
// همه نوشتن‌ها در پوشهٔ موقت. منطق path/seed/doctor تزریق‌پذیر است.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import {
  parseVersion,
  versionAtLeast,
  resolveLayout,
  dataHome,
  firstExisting,
  effectiveConfig,
  seedConfigFiles,
  avalKeySource,
  portInUse,
  runDoctor,
  MIN_NODE,
} from "../../installer/env.mjs";
import { loadProductConfig } from "../config.mjs";

function tmpRoot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ms-installer-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** fs جعلی ساده: فقط مجموعهٔ مسیرهای موجود + نقشهٔ محتوا. */
function fakeFs({ files = {}, contents = {} } = {}) {
  const norm = (p) => path.resolve(p);
  return {
    existsSync: (p) => files.some((f) => norm(f) === norm(p)),
    readFileSync: (p) => {
      const key = Object.keys(contents).find((c) => norm(c) === norm(p));
      if (!key) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      return contents[key];
    },
    mkdirSync: () => {},
    copyFileSync: () => {},
  };
}

test("parseVersion/versionAtLeast — ورودی‌های کج‌ومعوج", () => {
  assert.deepEqual(parseVersion("v26.13.1"), [26, 13, 1]);
  assert.deepEqual(parseVersion("20.0.0"), [20, 0, 0]);
  assert.equal(parseVersion("node"), null);
  assert.equal(versionAtLeast("v20.0.0", MIN_NODE), true);
  assert.equal(versionAtLeast("v18.20.4", MIN_NODE), false);
  assert.equal(versionAtLeast(null, MIN_NODE), false);
});

test("resolveLayout — MS_APP_DIR/MS_DATA_DIR بازنویسی می‌شوند؛ پیش‌فرض نسبت به scriptDir", (t) => {
  const dir = tmpRoot(t);
  const layout = resolveLayout({
    env: { MS_APP_DIR: dir, MS_DATA_DIR: path.join(dir, "data"), LOCALAPPDATA: "C:\\should-not-be-used" },
    scriptDir: dir,
  });
  assert.equal(layout.appRoot, dir);
  assert.equal(layout.home, path.join(dir, "data"));
  assert.equal(layout.cowPython, path.join(dir, "tools", "CowAgent", ".venv", "Scripts", "python.exe"));
  // پیش‌فرض: مخزن = پوشهٔ بالای installer
  const byDir = resolveLayout({ env: {}, scriptDir: path.resolve("..", "installer") });
  assert.ok(!byDir.appRoot.endsWith("installer"));
  assert.ok(dataHome({ LOCALAPPDATA: "D:\\Users\\x\\AppData\\Local" }).endsWith("My Secretary"));
});

test("firstExisting/effectiveConfig — نسخهٔ داخل مخزن بر LOCALAPPDATA مقدم است", () => {
  const layout = {
    repoProductConfig: "C:\\app\\product\\product.config.json",
    productConfig: "C:\\user\\product.config.json",
    repoPhoneConfig: "C:\\app\\tools\\phone-bridge\\phone.config.json",
    phoneConfig: "C:\\user\\phone.config.json",
  };
  const f = fakeFs({ files: ["C:\\user\\product.config.json", "C:\\app\\tools\\phone-bridge\\phone.config.json"] });
  assert.equal(effectiveConfig(layout, "office", f), "C:\\user\\product.config.json");
  assert.equal(effectiveConfig(layout, "phone", f), path.resolve("C:\\app\\tools\\phone-bridge\\phone.config.json"));
  assert.equal(firstExisting(["x", "y"], fakeFs({ files: [] })), null);
});

test("seedConfigFiles — از مثال‌ها می‌سازد، idempotent است، مثالِ نبود را skip می‌کند", (t) => {
  const dir = tmpRoot(t);
  const layout = {
    productExample: path.join(dir, "product.example.json"),
    phoneExample: path.join(dir, "phone.example.json"),
    productConfig: path.join(dir, "home", "product.config.json"),
    phoneConfig: path.join(dir, "home", "phone.config.json"),
  };
  fs.writeFileSync(layout.productExample, '{"port":8787}');
  // phone.example عمداً نیست
  const first = seedConfigFiles(layout);
  assert.deepEqual(first.map((a) => [a.file, a.action]), [
    ["product.config.json", "created"],
    ["phone.config.json", "skipped"],
  ]);
  assert.ok(fs.existsSync(layout.productConfig));
  const second = seedConfigFiles(layout);
  assert.equal(second[0].action, "kept");
});

test("seed از مثال‌های واقعی مخزن برای loadProductConfig معتبر است", (t) => {
  const dir = tmpRoot(t);
  const real = resolveLayout({ env: {} }); // مخزن واقعی (محل اجرای تست)
  assert.ok(fs.existsSync(real.productExample), "product/config.example.json باید در مخزن باشد");
  assert.ok(fs.existsSync(real.phoneExample), "phone.config.example.json باید در مخزن باشد");
  const layout = { ...real, productConfig: path.join(dir, "p.json"), phoneConfig: path.join(dir, "ph.json") };
  const actions = seedConfigFiles(layout);
  assert.deepEqual(actions.map((a) => a.action), ["created", "created"]);
  const cfg = loadProductConfig({ OFFICE_CONFIG: layout.productConfig });
  assert.equal(Number.isInteger(cfg.port), true);
  assert.ok(path.isAbsolute(cfg.phone.configPath));
  // مثال پل هم باید JSON سالم باشد (BOM-تحمل در خود loader پل است؛ اینجا خام می‌خوانیم)
  assert.doesNotThrow(() => JSON.parse(fs.readFileSync(layout.phoneConfig, "utf8").replace(/^﻿/, "")));
});

test("avalKeySource — ترتیل resolveAvalKey پل؛ فقط منبع برمی‌گردد نه مقدار", () => {
  const phoneWithKey = "C:\\u\\phone.config.json";
  const f = fakeFs({
    files: [phoneWithKey, "C:\\home\\.config\\opencode\\opencode.json"],
    contents: {
      [phoneWithKey]: '{"aval":{"api_key":"secret-xyz"}}',
      "C:\\home\\.config\\opencode\\opencode.json": '{"providers":{"avalai":{"settings":{"apiKey":"oc-key"}}}}',
    },
  });
  assert.equal(avalKeySource({ AVAL_API_KEY: "k" }, null, f), "env");
  assert.equal(avalKeySource({ USERPROFILE: "C:\\home" }, phoneWithKey, f), "phone.config.json");
  assert.equal(avalKeySource({ USERPROFILE: "C:\\home" }, null, f), "opencode.json");
  const empty = fakeFs({ files: [phoneWithKey], contents: { [phoneWithKey]: '{"aval":{"api_key":""}}' } });
  assert.equal(avalKeySource({ USERPROFILE: "C:\\nonexistent-home" }, phoneWithKey, empty), null);
});

test("runDoctor — نبود فراک/ونو و Node قدیمی درست علامت می‌خورند", () => {
  const dir = "C:\\app";
  const layout = resolveLayout({
    env: { MS_APP_DIR: dir, MS_DATA_DIR: path.join(dir, "data") },
    scriptDir: path.join(dir, "installer"),
  });
  const broken = fakeFs({ files: [layout.consoleLaunch, layout.officeDir] });
  const findings = runDoctor(layout, {
    fsImpl: broken,
    env: {},
    nodeVersion: "v18.0.1",
    ports: { 9899: true },
  });
  const byId = Object.fromEntries(findings.map((x) => [x.id, x]));
  assert.equal(byId.node.status, "error");
  assert.equal(byId["cowagent-fork"].status, "warn");
  assert.equal(byId["cowagent-venv"].status, "info");
  assert.equal(byId["app-layout"].status, "ok");
  assert.equal(byId["office-workspace"].status, "ok");
  assert.equal(byId["aval-key"].status, "warn");
  assert.equal(byId["console-port"].status, "info");
  // هیچ یافته‌ای نباید راز را فاش کند
  assert.ok(!JSON.stringify(findings).includes("secret"));
});

test("portInUse — پورت باز/اشغالی را درست تشخیص می‌دهد", async () => {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  assert.equal(await portInUse(port), true);
  await new Promise((resolve) => server.close(resolve));
  assert.equal(await portInUse(port), false);
});
