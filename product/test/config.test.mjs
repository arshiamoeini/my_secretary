// تست‌های آفلاین پیکربندی محصول — بدون شبکه، بدون فایل بیرون از tmp.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { loadProductConfig, applyPhoneEnv, DEFAULT_PHONE_CONFIG } from "../config.mjs";

const PRODUCT_ROOT = fileURLToPath(new URL("..", import.meta.url));

function cleanEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!k.startsWith("OFFICE_") && !k.startsWith("PHONE_")) env[k] = v;
  }
  return env;
}

test("پیش‌فرض‌ها: شبیه‌ساز روشن، پورت 8787، mock خاموش", () => {
  const cfg = loadProductConfig(cleanEnv());
  assert.equal(cfg.port, 8787);
  assert.equal(cfg.host, "127.0.0.1");
  assert.equal(cfg.mock, false);
  assert.equal(cfg.enableShell, true);
  assert.equal(cfg.phone.simulate, true);
  assert.equal(cfg.phone.configPath, DEFAULT_PHONE_CONFIG);
  assert.ok(path.resolve(cfg.officeDir).startsWith(path.resolve(PRODUCT_ROOT)));
});

test("اولویت env بر پیش‌فرض", () => {
  const env = cleanEnv();
  env.OFFICE_PORT = "9999";
  env.OFFICE_MOCK = "1";
  env.OFFICE_DIR = os.tmpdir();
  env.OFFICE_SHELL = "0";
  env.OFFICE_MODEL = "test-model";
  env.PHONE_SIMULATE = "0";
  const cfg = loadProductConfig(env);
  assert.equal(cfg.port, 9999);
  assert.equal(cfg.mock, true);
  assert.equal(cfg.officeDir, path.resolve(os.tmpdir()));
  assert.equal(cfg.enableShell, false);
  assert.equal(cfg.model, "test-model");
  assert.equal(cfg.phone.simulate, false);
});

test("applyPhoneEnv مسیر پیکربندی پل و شبیه‌ساز را آماده می‌کند", () => {
  const env = cleanEnv();
  const cfg = loadProductConfig(env);
  env.PHONE_SCRIPT = "خط اول\nخط دوم";
  applyPhoneEnv(cfg, env);
  assert.equal(env.PHONE_CONFIG, DEFAULT_PHONE_CONFIG);
  assert.equal(env.PHONE_SIMULATE, "1");
  assert.equal(env.PHONE_SCRIPT, "خط اول\nخط دوم");
  // دروازهٔ تأیید تماس واقعی هرگز توسط محصول روشن نمی‌شود.
  assert.equal(env.PHONE_ALLOW_DIAL, undefined);
  assert.equal(env.PHONE_DRY_RUN, undefined);
});

test("applyPhoneEnv مقدارهای دستِ اپراتور را بازنویسی نمی‌کند", () => {
  const env = cleanEnv();
  const cfg = loadProductConfig(env);
  env.PHONE_CONFIG = "C:\\my-bridge-config.json";
  env.PHONE_SIMULATE = "0";
  applyPhoneEnv(cfg, env);
  assert.equal(env.PHONE_CONFIG, "C:\\my-bridge-config.json");
  assert.equal(env.PHONE_SIMULATE, "0");
});
