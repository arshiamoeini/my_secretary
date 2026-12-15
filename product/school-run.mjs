// سرویس دامنهٔ «مدیر آموزشگاه» — CLI یک‌عملیاتی با خروجی JSON (کلون قرارداد phone-run.mjs).
//
//   node school-run.mjs report
//   node school-run.mjs attendance --json "{\"class\":\"MAT-7\",\"records\":[{\"student_id\":\"1001\",\"status\":\"present\"}]}"
//   # ثبت سریع (یک پیام کوتاه): فهرست غایبان/دیروقت‌ها، بقیه خودکار حاضر —
//   node school-run.mjs attendance --json "{\"class\":\"MAT-7\",\"absent\":\"1002\",\"reason\":\"بیماری\"}"
//   node school-run.mjs attendance --json "{\"class\":\"MAT-7\",\"roll\":true}"   # فهرست کلاس + پرسش، بدون نوشتن
//   node school-run.mjs term-check
//   node school-run.mjs outreach --json "{\"op\":\"approve\",\"id\":\"NTF-…\"}" --approved-by "مالک"
//   node school-run.mjs outreach --json "{\"op\":\"send\",\"id\":\"NTF-…\"}" [--dry-run]
//   node school-run.mjs content --json "{\"topic\":\"ثبت‌نام ترم زمستان\"}" [--live]
//   # پیکربندی دفتر (مخاطب/allowlist/دانش‌آموز/کلاس/ترم):
//   node school-run.mjs contact-add --json "{\"name\":\"…\",\"phone\":\"0912…\",\"bale_id\":\"…\"}" --confirmed-by "مالک"
//   node school-run.mjs allowlist-status
//   node school-run.mjs class-add --json "{\"code\":\"CHM-8\",\"name\":\"شیمی هشتم\",\"teacher\":\"…\",\"day\":\"سه‌شنبه\",\"start\":\"17:00\",\"end\":\"18:30\",\"capacity\":10}"
//   node school-run.mjs student-enroll --json "{\"student_id\":\"1001\",\"class\":\"CHM-8\",\"op\":\"add\"}"
//
// آخرین خط stdout همیشه {"type":"result",...} است. کد خروج: 0 موفق / 1 خطا / 2 usage.
// مصرف‌کننده‌ها: ابزارهای تابعی CowAgent (school_contacts/school_roster/school_schedule)،
// skill دفتر (از Bash با cwd=office: node ../school-run.mjs …)،
// scheduler (ai_task)، و اپراتور. مغز زنده فقط برای content --live (مدل Aval) لازم است.

import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadProductConfig, applyPhoneEnv } from "./config.mjs";
import { phoneConfig } from "./tools/phone.mjs";
import { schoolAction } from "./tools/school.mjs";
import { adminAction, ADMIN_ACTIONS } from "./tools/school-admin.mjs";

const USAGE = `usage: node school-run.mjs <action> [--json '<args>'] [--office <dir>] [--live] [--dry-run] [--approved-by <name>] [--confirmed-by <name>]
actions: report | attendance | attendance-reminder | term-status | term-check | payment | reschedule | outreach | content
config:  contact-list | contact-add | contact-remove | allowlist-status | student-add | student-update | student-enroll | class-add | class-update | class-remove | class-set-time | term-add`;

function parseArgs(argv) {
  const args = { json: "{}" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") args.json = argv[++i];
    else if (a === "--office") args.office = argv[++i];
    else if (a === "--live") args.live = true;
    else if (a === "--dry-run") args.dryRun = true;
    else if (a === "--approved-by") args.approvedBy = argv[++i];
    else if (a === "--confirmed-by") args.confirmedBy = argv[++i];
    else if (a === "--help" || a === "-h") args.help = true;
    else if (!a.startsWith("--") && !args.action) args.action = a;
  }
  return args;
}

export async function runSchool(args, { emit } = {}) {
  if (args.office) process.env.OFFICE_DIR = args.office;
  const productCfg = loadProductConfig();
  applyPhoneEnv(productCfg);
  let parsed;
  try {
    parsed = JSON.parse(args.json || "{}");
  } catch (e) {
    return { ok: false, code: "bad-json", error: `--json معتبر نیست: ${e.message}` };
  }
  if (args.live) parsed.live = true;
  if (args.dryRun) parsed.dry_run = true;
  if (args.approvedBy) parsed.approved_by = args.approvedBy;
  if (args.confirmedBy) parsed.confirmed_by = args.confirmedBy;
  const admin = ADMIN_ACTIONS.has(args.action);
  const result = admin
    ? await adminAction(args.action, parsed, { root: productCfg.officeDir, phoneCfg: phoneConfig() })
    : await schoolAction(args.action, parsed, {
        root: productCfg.officeDir,
        phoneCfg: phoneConfig(),
      });
  const report = { type: "result", action: args.action, ...result };
  if (emit) emit(report);
  return report;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.action) {
    process.stderr.write(USAGE + "\n");
    process.exit(2);
  }
  const result = await runSchool(args, { emit: (r) => process.stdout.write(JSON.stringify(r) + "\n") });
  process.exit(result.ok ? 0 : 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
