// پاسخ‌گر قطعی محلی — جایگزین مغز زنده وقتی OFFICE_MOCK=1 است یا کلید Aval پیدا نشده.
// هدف: کل خط لولهٔ محصول (ابزارهای فایل، ابزار تلفنِ شبیه‌ساز، رویدادهای SSE، UI)
// بدون حتی یک فراخوانی شبکه قابل آزمودن باشد. خروجی‌ها برچسب «حالت نمایشی» دارند.

import { writeFile, listDir } from "../tools/files.mjs";
import { phoneAction } from "../tools/phone.mjs";
import { schoolAction } from "../tools/school.mjs";

function today() {
  return new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD در منطقهٔ زمانی محلی
}

const MOCK_NOTE = "\n\n_(حالت نمایشی — مغز زنده بی‌کلید خاموش است؛ برای پاسخ واقعی کلید Aval را تنظیم کنید.)_";

function intents(text) {
  const t = String(text || "");
  return {
    message: /پیام|پیام‌گیری|recieve|چرا نیامد|غایب/.test(t),
    appointment: /وقت|قرار|ملاقات|appointment/.test(t),
    schedule: /برنامه|تقویم|تعطیل|schedule|calendar/.test(t),
    phone: /تماس|زنگ|شماره|call/.test(t),
    school: /حضور|ترم|شهریه|اینستاگرام|محتوا|اطلاع‌رسانی|گزارش/.test(t),
    greeting: /^\s*(سلام|درود|وقت بخیر)/.test(t),
  };
}

/**
 * یک نوبت mock با همان شکل خروجی reactTurn؛ ابزارهای واقعی را روی sandbox
 * واقعی اجرا می‌کند تا UI و ذخیره‌سازی هم واقعی آزموده شوند.
 */
export async function mockTurn({ ctx, messages, onEvent = () => {} } = {}) {
  const emit = typeof onEvent === "function" ? onEvent : () => {};
  const started = Date.now();
  const lastUser = [...messages].reverse().find((m) => m.role === "user");
  const wants = intents(lastUser?.content);
  let answer = "";
  let steps = 0;

  if (wants.message) {
    steps++;
    const file = `log/messages-${today()}.md`;
    const content = `# پیام‌های امروز (${today()})\n\n- ${String(lastUser.content).replace(/\s+/g, " ").slice(0, 500)}\n`;
    const result = writeFile(ctx.sandbox, file, content);
    emit({ type: "tool", name: "write_file", args: { path: file }, result });
    answer = `پیام شما در \`${file}\` ثبت شد.${MOCK_NOTE}`;
  } else if (wants.appointment) {
    steps++;
    const file = `log/appointments-${today()}.md`;
    const content = `# قرارهای امروز (${today()})\n\n- ${String(lastUser.content).replace(/\s+/g, " ").slice(0, 500)}\n`;
    const result = writeFile(ctx.sandbox, file, content);
    emit({ type: "tool", name: "write_file", args: { path: file }, result });
    answer = `قرار مورد نظر در \`${file}\` ثبت شد.${MOCK_NOTE}`;
  } else if (wants.schedule) {
    steps++;
    const result = listDir(ctx.sandbox, "schedule");
    emit({ type: "tool", name: "list_dir", args: { path: "schedule" }, result });
    answer = `محتوای پوشهٔ schedule:\n\`\`\`\n${result}\n\`\`\`${MOCK_NOTE}`;
  } else if (wants.phone) {
    steps++;
    let result;
    try {
      result = JSON.stringify(await phoneAction("phone_status", {}, { config: ctx.phoneCfg, deps: ctx.phoneDeps }));
    } catch (e) {
      result = String(e.message);
    }
    emit({ type: "tool", name: "phone_status", args: {}, result: result.slice(0, 2000) });
    answer = `وضعیت تلفن: ${result}${MOCK_NOTE}`;
  } else if (wants.school) {
    steps++;
    let value;
    try {
      value = await schoolAction("report", {}, { root: ctx.sandbox, phoneCfg: ctx.phoneCfg, phoneDeps: ctx.phoneDeps });
    } catch (e) {
      value = { ok: false, error: String(e.message || e) };
    }
    const result = JSON.stringify(value);
    emit({ type: "tool", name: "school_task", args: { action: "report" }, result: result.slice(0, 2000) });
    answer = `گزارش آموزشگاه (${value.date || "—"}): کلاس‌های امروز ${value.today_classes?.length ?? 0}، ترم‌های جاری ${value.active_terms?.length ?? 0}، ماندهٔ شهریه ${Number(value.outstanding_toman || 0).toLocaleString("fa-IR")} تومان، صف اطلاع‌رسانی ${JSON.stringify(value.outreach || {})}.${MOCK_NOTE}`;
  } else {
    answer = [
      "منشی و مدیر آموزشگاه هستم. در حالت نمایشی این کارها را می‌توانید بیازمایید:",
      "«پیام بگیر: علی امروز غیبت داشت» — ثبت پیام در log/",
      "«برنامه» یا «تقویم» — فهرست پرونده‌های schedule",
      "«وضعیت تماس» — گزارش پنل تلفن شبیه‌ساز",
      "«گزارش آموزشگاه» یا «وضعیت ترم» — گزارش حضورغیاب/شهریه/صف اطلاع‌رسانی",
      MOCK_NOTE,
    ].join("\n");
  }

  emit({ type: "answer", answer });
  return { answer, steps, viaDone: false, error: null, usage: { input: 0, output: 0 }, durationMs: Date.now() - started };
}
