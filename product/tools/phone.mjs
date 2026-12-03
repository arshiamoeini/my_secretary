// نگاشت پنج ابزار تلفنی حلقهٔ ReAct به پل. هیچ منطق جدیدی اینجا نیست —
// دقیقاً همان فراخوانی‌هایی که benchmark/adapters/vanilla.mjs در PHONE_TOOL=1 می‌کرد.
// دروازه‌های ایمنی (allowlist، سقف ساعتی، بودجهٔ صوتی، تأیید dial) همه در خود پل‌اند.

import * as bridge from "../../tools/phone-bridge/src/index.mjs";
import { loadConfig } from "../../tools/phone-bridge/src/config.mjs";
import * as store from "../../tools/phone-bridge/src/store.mjs";
import * as bale from "./bale.mjs";

let cachedConfig = null;

/** کانال تماس: gsm (پل تلفن) یا bale (پل بله). env بر deps مقدم نیست — deps برای تست. */
export function phoneChannel(deps) {
  return String(deps?.channel || process.env.PHONE_CHANNEL || "gsm").toLowerCase();
}

/** پیکربندی پل را یک بار می‌خواند (env از قبل توسط applyPhoneEnv آماده شده است). */
export function phoneConfig(env = process.env) {
  if (!cachedConfig) cachedConfig = loadConfig(env);
  return cachedConfig;
}

/** برای تست‌ها — پیکربندی محیط‌متغیر جدید دوباره خوانده شود. */
export function resetPhoneConfig() {
  cachedConfig = null;
}

const ACTIONS = {
  phone_call: "dial",
  phone_say: "say",
  phone_listen: "listen",
  phone_hangup: "hangup",
  phone_status: "status",
};

export async function phoneAction(name, args = {}, { config, deps } = {}) {
  if (phoneChannel(deps) === "bale") return bale.baleAction(name, args, { deps });
  const cfg = config || phoneConfig();
  const fn = ACTIONS[name];
  if (!fn) return { ok: false, code: "unknown-phone-tool", error: `unknown phone tool: ${name}` };
  if (fn === "dial") {
    return bridge.dial({
      to: args.to,
      greeting: args.greeting ?? args.text,
      dryRun: Boolean(args.dry_run),
      config: cfg,
      deps,
    });
  }
  if (fn === "say") return bridge.say({ text: args.text, config: cfg, deps });
  if (fn === "listen") return bridge.listen({ seconds: args.seconds, config: cfg, deps });
  if (fn === "hangup") return bridge.hangup({ config: cfg, deps });
  return bridge.status({ config: cfg, deps });
}

export async function readiness(opts = {}) {
  if (phoneChannel(opts.deps) === "bale") return bale.readiness(opts);
  return bridge.readiness({ config: opts.config || phoneConfig(), deps: opts.deps });
}

export async function status(opts = {}) {
  if (phoneChannel(opts.deps) === "bale") return bale.status(opts);
  return bridge.status({ config: opts.config || phoneConfig(), deps: opts.deps });
}

/** دفترچهٔ تماس‌ها از audit JSONL پل (بسته به کانال). */
export function callLog(limit = 20, opts = {}) {
  if (phoneChannel(opts.deps) === "bale") return bale.callLog(limit, opts);
  return store.readCallRecords(opts.config || phoneConfig(), limit);
}
