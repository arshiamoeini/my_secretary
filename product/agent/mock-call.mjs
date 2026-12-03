// رانندهٔ قطعی گفت‌وگوی تماس برای حالت نمایشی — بدون هیچ فراخوانی LLM.
// همان شکل خروجی reactTurn؛ ابزارهای واقعی پل را در حالت شبیه‌ساز می‌رانند
// تا مسیر dial → listen → say → hangup با $0 از ابتدا تا انتها آزموده شود.

import { writeFile } from "../tools/files.mjs";
import { phoneAction } from "../tools/phone.mjs";

function today() {
  return new Date().toLocaleDateString("en-CA");
}

function event(name, args, result, emit) {
  emit({ type: "tool", name, args, result: JSON.stringify(result).slice(0, 2000) });
}

/**
 * یک تماس نمایشی کامل: سلام، شنیدن خطوط گویندهٔ اسکریپتی، پاسخ قطعی، قطع.
 * شمارهٔ مقصد صریح از آرگومان می‌آید؛ پیام گوینده در office/log/messages-YYYY-MM-DD.md ثبت می‌شود.
 */
export async function mockCallTurn({ ctx, messages = [], to = "09121234567", dryRun = false, onEvent = () => {} } = {}) {
  const emit = typeof onEvent === "function" ? onEvent : () => {};
  const started = Date.now();
  const transcript = [];
  const callerLines = [];
  let steps = 0;
  let state = "";
  let error = null;
  let answer = "";

  const bail = (message) => {
    error = message;
    return build();
  };
  const build = () => {
    emit({ type: "answer", answer });
    return {
      answer,
      steps,
      viaDone: false,
      error,
      usage: { input: 0, output: 0 },
      durationMs: Date.now() - started,
      transcript: transcript.join("\n"),
      callState: state,
    };
  };

  try {
    const greeting = "سلام، منشی هوشمند دفتر مدرسه هستم. در خدمت شما هستم.";

    steps++;
    if (dryRun) {
      const preview = await phoneAction("phone_call", { to, greeting, dry_run: true }, { config: ctx.phoneCfg, deps: ctx.phoneDeps });
      event("phone_call", { to, dry_run: true }, preview, emit);
      if (!preview.ok) return bail(preview.error || "dry-run blocked");
      answer = `بررسی dry-run انجام شد: شماره معتبر است و هیچ تماسی گرفته نشد (code: ${preview.code}).`;
      return build();
    }
    const dial = await phoneAction("phone_call", { to, greeting }, { config: ctx.phoneCfg, deps: ctx.phoneDeps });
    event("phone_call", { to, greeting }, dial, emit);
    if (!dial.ok) return bail(dial.error || "dial blocked");
    state = dial.state || "";
    transcript.push(`AI: ${greeting}`);

    // حداکثر ۳ نوبت شنیدن/پاسخ — شبیه‌ساز خطوط PHONE_SCRIPT را به‌ترتیب می‌دهد.
    const replies = [
      "شنیدم، ثبت کردم. چیزی دیگر اضافه می‌کنید؟",
      "پیام شما دقیق ثبت شد. به‌زودی پیگیری می‌شود. ممنون از تماس‌تان.",
      "خواهش می‌کنم. روز خوبی داشته باشید.",
    ];
    for (let i = 0; i < 3; i++) {
      steps++;
      const heard = await phoneAction("phone_listen", {}, { config: ctx.phoneCfg, deps: ctx.phoneDeps });
      event("phone_listen", {}, heard, emit);
      if (!heard.ok) return bail(heard.error || "listen failed");
      if (!heard.text) break;
      transcript.push(`Caller: ${heard.text}`);
      callerLines.push(heard.text);

      steps++;
      const say = await phoneAction("phone_say", { text: replies[Math.min(i, replies.length - 1)] }, { config: ctx.phoneCfg, deps: ctx.phoneDeps });
      event("phone_say", { text: say.text }, say, emit);
      if (!say.ok) return bail(say.error || "say failed");
      transcript.push(`AI: ${say.text}`);
    }

    steps++;
    const hang = await phoneAction("phone_hangup", {}, { config: ctx.phoneCfg, deps: ctx.phoneDeps });
    event("phone_hangup", {}, hang, emit);
    if (!hang.ok) return bail(hang.error || "hangup failed");

    // ثبت پیام‌های شنیده‌شده در دفتر
    if (callerLines.length) {
      steps++;
      const file = `log/messages-${today()}.md`;
      const content = `# پیام‌های امروز (${today()})\n\n${callerLines.map((l) => `- ${l}`).join("\n")}\n\n(تماس نمایشی — state: ${state})\n`;
      const written = writeFile(ctx.sandbox, file, content);
      event("write_file", { path: file }, written, emit);
    }

    answer = `تماس نمایشی کامل شد (${state}). ترنسکریپت:\n${transcript.join("\n")}`;
    return build();
  } catch (e) {
    return bail(String(e.message || e));
  }
}
