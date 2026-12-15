// تست‌های آفلاین دامنهٔ آموزشگاه — office موقت، پل شبیه‌ساز، مدل ساختگی تزریقی.
// هیچ فراخوانی شبکه‌ای نیست؛ تماس‌ها شبیه‌سازی‌شده‌اند و هیچ «usd» در خروجی‌ها نیست.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../../tools/phone-bridge/src/config.mjs";
import { schoolAction } from "../tools/school.mjs";
import { buildTools, reactTurn, newMessages } from "../agent/loop.mjs";
import { mockTurn } from "../agent/mock.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, "..", "school-run.mjs");
const NOW = "2026-12-05T12:00:00";

function seed() {
  const office = fs.mkdtempSync(path.join(os.tmpdir(), "office-school-"));
  const audit = fs.mkdtempSync(path.join(os.tmpdir(), "office-school-audit-"));
  fs.mkdirSync(path.join(office, "data/roster"), { recursive: true });
  fs.mkdirSync(path.join(office, "data/schedule"), { recursive: true });
  fs.mkdirSync(path.join(office, "data/terms"), { recursive: true });
  fs.mkdirSync(path.join(office, "data/payments"), { recursive: true });
  fs.writeFileSync(
    path.join(office, "data/roster/students.csv"),
    "student_id,name,guardian_name,guardian_phone,dob,classes,allow_contact,notes\n" +
      "1001,سارا رضایی,مریم رضایی,09121234567,2012-04-15,MAT-7,TRUE,\n" +
      "1002,علی محمدی,رضا محمدی,09123456789,2011-09-02,MAT-7;FIZ-10,TRUE,\n" +
      "1003,نگار احمدی,زهرا احمدی,09129876543,2010-12-20,FIZ-10,FALSE,\n"
  );
  fs.writeFileSync(
    path.join(office, "data/schedule/classes.json"),
    JSON.stringify({
      classes: [
        { code: "MAT-7", name: "ریاضی هفتم", teacher: "آقای کریمی", day: "شنبه", start: "17:00", end: "18:30", capacity: 12, students: ["1001", "1002"], term: "1404-paeez" },
        { code: "FIZ-10", name: "فیزیک دهم", teacher: "خانم نادری", day: "دوشنبه", start: "18:00", end: "19:30", capacity: 10, students: ["1002", "1003"], term: "1404-paeez-fiz" },
      ],
    })
  );
  fs.writeFileSync(
    path.join(office, "data/terms/terms.json"),
    JSON.stringify({
      terms: [
        { code: "1404-paeez", name: "پاییز ۱۴۰۴", class: "MAT-7", sessions: 13, tuition: 4500000, start_date: "2026-10-04", status: "active" },
        { code: "1404-paeez-fiz", name: "پاییز ۱۴۰۴ — فیزیک", class: "FIZ-10", sessions: 13, tuition: 5200000, start_date: "2026-10-06", status: "active" },
      ],
    })
  );
  fs.writeFileSync(path.join(office, "data/payments/payments.csv"), "date,student_id,term,amount,type,method,status,note\n");
  const phoneCfg = loadConfig({ PHONE_SIMULATE: "1", PHONE_SCRIPT: "بله، ممنون.\nخداحافظ.", PHONE_AUDIT_DIR: audit });
  return { office, audit, phoneCfg };
}

function opts(env, extra = {}) {
  return { root: env.office, phoneCfg: env.phoneCfg, now: NOW, ...extra };
}

function readCsvRows(office, rel) {
  const text = fs.readFileSync(path.join(office, rel), "utf8").trim();
  const [head, ...lines] = text.split(/\r?\n/);
  const header = head.split(",");
  return lines.filter(Boolean).map((l) => Object.fromEntries(l.split(",").map((c, i) => [header[i], c])));
}

function queue(office) {
  const p = path.join(office, "data/outreach/queue.jsonl");
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
}

async function recordSessions(env, n, { student = "1001", status = "present", cls = "MAT-7", startDate = "2026-12-01" } = {}) {
  let last;
  for (let i = 0; i < n; i++) {
    const d = new Date(`${startDate}T12:00:00`);
    d.setDate(d.getDate() + i);
    const date = d.toLocaleDateString("en-CA");
    last = await schoolAction("attendance", { class: cls, date, records: [{ student_id: student, status }] }, opts(env));
    assert.equal(last.ok, true, JSON.stringify(last));
  }
  return last;
}

test("report: گزارش روزانه روی دفتر نمونه بدون خطا", async () => {
  const env = seed();
  const r = await schoolAction("report", {}, opts(env));
  assert.equal(r.ok, true);
  assert.equal(r.date, "2026-12-05");
  assert.equal(r.day, "شنبه");
  assert.equal(r.today_classes.length, 1); // MAT-7 شنبه است
  assert.equal(r.today_classes[0].attendance_recorded, false);
  assert.equal(r.active_terms.length, 2);
  assert.equal(r.outstanding_toman, 0);
});

test("attendance: شمارهٔ جلسه خودکار، ادغام همان تاریخ، فایل CSV با هدر بنچمارک", async () => {
  const env = seed();
  const r1 = await schoolAction("attendance", { class: "MAT-7", date: "2026-12-01", records: [{ student_id: "1001", status: "present" }] }, opts(env));
  assert.equal(r1.session_no, 1);
  const r2 = await schoolAction("attendance", { class: "MAT-7", date: "2026-12-02", records: [{ student_id: "1001", status: "absent", reason: "بیماری", excused: true }] }, opts(env));
  assert.equal(r2.session_no, 2);
  const r3 = await schoolAction("attendance", { class: "MAT-7", date: "2026-12-02", records: [{ student_id: "1002", status: "tardy" }] }, opts(env));
  assert.equal(r3.session_no, 2); // همان جلسه، ردیف جدید
  const rows = readCsvRows(env.office, "data/attendance/MAT-7/2026-12-02.csv");
  assert.equal(rows.length, 2);
  assert.equal(rows[0].excused, "TRUE");
  assert.equal(rows[1].status, "tardy");
  assert.ok(fs.existsSync(path.join(env.office, "log/attendance-2026-12-02.md")));
});

test("attendance: کلاس/دانش‌آموز/وضعیت نامعتبر رد می‌شود", async () => {
  const env = seed();
  const a = await schoolAction("attendance", { class: "NOPE", records: [{ student_id: "1001", status: "present" }] }, opts(env));
  assert.equal(a.code, "unknown-class");
  const b = await schoolAction("attendance", { class: "MAT-7", records: [{ student_id: "1003", status: "present" }] }, opts(env));
  assert.equal(b.code, "not-enrolled");
  const c = await schoolAction("attendance", { class: "MAT-7", records: [{ student_id: "1001", status: "here" }] }, opts(env));
  assert.equal(c.code, "bad-status");
});

test("attendance: ثبت سریع — roll فقط می‌پرسد، absent بقیه را حاضر می‌نویسد و audit می‌دهد", async () => {
  const env = seed();
  // roll: فهرست کلاس + پرسش، بدون نوشتن داده
  const roll = await schoolAction("attendance", { class: "MAT-7", date: "2026-12-05", roll: true }, opts(env));
  assert.equal(roll.ok, true);
  assert.equal(roll.roll, true);
  assert.equal(roll.students.length, 2);
  assert.ok(roll.prompt.includes("1001"));
  assert.ok(!fs.existsSync(path.join(env.office, "data/attendance/MAT-7/2026-12-05.csv")));
  // یک پیام کوتاه: «۱۰۰۲ غایب» (ارقام فارسی) → 1001 حاضر، 1002 غایبِ غیرموجه
  const quick = await schoolAction("attendance", { class: "MAT-7", date: "2026-12-05", absent: "۱۰۰۲", reason: "بیماری" }, opts(env));
  assert.equal(quick.ok, true);
  assert.equal(quick.recorded, 2);
  assert.equal(quick.session_no, 1);
  const rows = readCsvRows(env.office, "data/attendance/MAT-7/2026-12-05.csv");
  const byId = Object.fromEntries(rows.map((x) => [x.student_id, x]));
  assert.equal(byId["1001"].status, "present");
  assert.equal(byId["1002"].status, "absent");
  assert.equal(byId["1002"].reason, "بیماری");
  assert.equal(byId["1002"].excused, "FALSE");
  assert.equal(byId["1002"].reported_by, "owner quick");
  // audit log هر ثبت
  const logText = fs.readFileSync(path.join(env.office, "log/attendance-2026-12-05.md"), "utf8");
  assert.ok(logText.includes("کلاس MAT-7 جلسهٔ 1"));
  // absent:"" یعنی همه حاضر؛ tardy با جداکنندهٔ «و»
  const allPresent = await schoolAction("attendance", { class: "MAT-7", date: "2026-12-07", absent: "" }, opts(env));
  assert.equal(allPresent.recorded, 2);
  await schoolAction("attendance", { class: "MAT-7", date: "2026-12-07", absent: "1001", tardy: "1002", excused: true }, opts(env));
  const mixRows = Object.fromEntries((await readCsvRows(env.office, "data/attendance/MAT-7/2026-12-07.csv")).map((x) => [x.student_id, x]));
  assert.equal(mixRows["1001"].status, "absent");
  assert.equal(mixRows["1001"].excused, "TRUE");
  assert.equal(mixRows["1002"].status, "tardy");
  // خطاها: عضو نیست / همزمان غایب و دیر / بدون هیچ ورودی
  const badId = await schoolAction("attendance", { class: "MAT-7", date: "2026-12-08", absent: ["1003"] }, opts(env));
  assert.equal(badId.code, "not-enrolled");
  const both = await schoolAction("attendance", { class: "MAT-7", date: "2026-12-08", absent: "1001", tardy: "1001" }, opts(env));
  assert.equal(both.code, "conflict-status");
  const none = await schoolAction("attendance", { class: "MAT-7" }, opts(env));
  assert.equal(none.code, "empty-records");
});

test("attendance-reminder: ~۱۰ دقیقه پس از پایان کلاسِ ثبت‌نشده می‌آید، یک‌بار، فقط روز خودش", async () => {
  const env = seed();
  // شنبه ۲۰۲۶-۱۲-۰۵ — MAT-7 به ساعت ۱۸:۳۰ تمام می‌شود؛ پنجرهٔ یادآوری ۱۸:۴۰ تا ۱۹:۱۰.
  const tooEarly = await schoolAction("attendance-reminder", {}, opts(env, { now: "2026-12-05T18:35:00" }));
  assert.equal(tooEarly.ok, true);
  assert.equal(tooEarly.reminders.length, 0);
  const fired = await schoolAction("attendance-reminder", {}, opts(env, { now: "2026-12-05T18:42:00" }));
  assert.equal(fired.reminders.length, 1);
  assert.equal(fired.reminders[0].class, "MAT-7");
  assert.ok(fired.reminders[0].message.includes("ریاضی هفتم"));
  assert.ok(fired.reminders[0].message.includes("roll"));
  assert.equal(fired.message, fired.reminders[0].message);
  // خط log هنگام آتش‌زدن یادآوری نوشته می‌شود.
  const logLines = fs
    .readFileSync(path.join(env.office, "log/attendance-reminders.jsonl"), "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  assert.equal(logLines.length, 1);
  assert.equal(logLines[0].class, "MAT-7");
  assert.equal(logLines[0].date, "2026-12-05");
  // تیک بعدی همان پنجره: دیگر تکرار نمی‌شود (dedup از همان log).
  const again = await schoolAction("attendance-reminder", {}, opts(env, { now: "2026-12-05T18:52:00" }));
  assert.equal(again.reminders.length, 0);
  // FIZ-10 روز شنبه نیست — حتی بیرون پنجرهٔ MAT-7 یادآوری‌اش نمی‌آید.
  const wrongDay = await schoolAction("attendance-reminder", {}, opts(env, { now: "2026-12-05T19:42:00" }));
  assert.equal(wrongDay.reminders.length, 0);
});

test("attendance-reminder: وقتی حضورغیاب ثبت شده یادآوری نمی‌آید", async () => {
  const env = seed();
  const rec = await schoolAction("attendance", { class: "MAT-7", date: "2026-12-05", absent: "" }, opts(env, { now: "2026-12-05T18:38:00" }));
  assert.equal(rec.ok, true);
  const r = await schoolAction("attendance-reminder", {}, opts(env, { now: "2026-12-05T18:42:00" }));
  assert.equal(r.ok, true);
  assert.equal(r.reminders.length, 0);
  assert.equal(r.checked, 1); // کلاس کاندید بوده، فقط به‌خاطر ثبت‌شدن رد شده
  assert.ok(!fs.existsSync(path.join(env.office, "log/attendance-reminders.jsonl")));
});

test("term-status: شمارش حضور/غیبت و غیبت غیرموجه", async () => {
  const env = seed();
  await recordSessions(env, 2, { student: "1001", status: "present" });
  await schoolAction("attendance", { class: "MAT-7", date: "2026-12-03", records: [{ student_id: "1001", status: "absent", reason: "بدون اطلاع", excused: false }] }, opts(env));
  const r = await schoolAction("term-status", { class: "MAT-7" }, opts(env));
  assert.equal(r.ok, true);
  const cls = r.classes[0];
  assert.equal(cls.sessions_held, 3);
  assert.equal(cls.sessions_left, 10);
  const s = cls.students.find((x) => x.student_id === "1001");
  assert.equal(s.present, 2);
  assert.equal(s.unexcused_absent, 1);
});

test("term-check: پیش از جلسهٔ ۱۳ صورتحسابی صادر نمی‌شود", async () => {
  const env = seed();
  await recordSessions(env, 12);
  const r = await schoolAction("term-check", {}, opts(env));
  assert.equal(r.ok, true);
  assert.equal(r.closed.length, 0);
  assert.equal(r.pending.find((p) => p.term === "1404-paeez").sessions_held, 12);
  assert.equal(readCsvRows(env.office, "data/payments/payments.csv").length, 0);
  assert.equal(queue(env.office).length, 0);
});

test("جلسهٔ ۱۳: صورتحساب خودکار + پیش‌نویس اطلاع به ولی + نامهٔ outbox + بستن ترم (idempotent)", async () => {
  const env = seed();
  const last = await recordSessions(env, 13, { student: "1001" });
  // دانش‌آموز دوم را هم در جلسهٔ آخر حاضر ثبت کن تا صورتحساب برای هر دو صادر شود.
  await schoolAction("attendance", { class: "MAT-7", date: "2026-12-13", records: [{ student_id: "1002", status: "present" }] }, opts(env));
  const close = last.term_close;
  assert.equal(close.ok, true);
  const closed = close.closed.find((c) => c.term === "1404-paeez");
  assert.ok(closed, "ترم باید بسته شده باشد");
  assert.deepEqual(closed.invoices.sort(), ["1001", "1002"]);
  assert.equal(closed.outreach.length, 2);

  const payments = readCsvRows(env.office, "data/payments/payments.csv");
  assert.equal(payments.filter((p) => p.type === "term_fee" && p.status === "due").length, 2);
  assert.equal(payments[0].amount, "4500000");

  const drafts = queue(env.office).filter((q) => q.type === "end_of_term");
  assert.equal(drafts.length, 2);
  assert.equal(drafts[0].status, "draft");
  assert.ok(drafts[0].message.includes("۱۳") || drafts[0].message.includes("13"));
  assert.ok(drafts[0].message.includes("واریز"));
  assert.equal(drafts[0].guardian_phone, "09121234567");

  assert.ok(fs.existsSync(path.join(env.office, "email/outbox/billing-1404-paeez-1001.txt")));
  assert.ok(fs.existsSync(path.join(env.office, "log/billing-2026-12-13.md")));
  const terms = JSON.parse(fs.readFileSync(path.join(env.office, "data/terms/terms.json"), "utf8"));
  assert.equal(terms.terms.find((t) => t.code === "1404-paeez").status, "closed");

  // اجرای دوباره: نه صورتحساب جدید، نه پیش‌نویس جدید.
  const again = await schoolAction("term-check", {}, opts(env));
  assert.equal(again.closed.length, 0);
  assert.equal(readCsvRows(env.office, "data/payments/payments.csv").length, 2);
  assert.equal(queue(env.office).filter((q) => q.type === "end_of_term").length, 2);
});

test("۳ غیبت غیرموجه: پیش‌نویس هشدار به ولی ساخته می‌شود", async () => {
  const env = seed();
  await recordSessions(env, 3, { student: "1001", status: "absent" });
  const drafts = queue(env.office).filter((q) => q.type === "absence_warning" && q.student_id === "1001");
  assert.equal(drafts.length, 1);
  assert.ok(drafts[0].message.includes("غیبت غیرموجه"));
});

test("payment: قسطی → تسویهٔ کامل؛ بدون صورتحساب خطاست", async () => {
  const env = seed();
  const early = await schoolAction("payment", { student_id: "1001", term: "1404-paeez", amount: 100 }, opts(env));
  assert.equal(early.code, "no-invoice");
  await recordSessions(env, 13);
  const p1 = await schoolAction("payment", { student_id: "1001", term: "1404-paeez", amount: 2000000, method: "card" }, opts(env));
  assert.equal(p1.ok, true);
  assert.equal(p1.invoice_status, "partial");
  assert.equal(p1.balance, 2500000);
  const p2 = await schoolAction("payment", { student_id: "1001", term: "1404-paeez", amount: 2500000, method: "cash", note: "تسویه" }, opts(env));
  assert.equal(p2.invoice_status, "paid");
  assert.equal(p2.balance, 0);
  const r = await schoolAction("report", {}, opts(env));
  assert.equal(r.outstanding_toman, 4500000); // فقط صورتحساب 1002 باز است
});

test("reschedule: تداخل دانش‌آموز مشترک رد می‌شود و چیزی تغییر نمی‌کند", async () => {
  const env = seed();
  const before = fs.readFileSync(path.join(env.office, "data/schedule/classes.json"), "utf8");
  const r = await schoolAction("reschedule", { class: "MAT-7", day: "دوشنبه", start: "18:00", end: "19:30" }, opts(env));
  assert.equal(r.ok, false);
  assert.equal(r.code, "conflict");
  assert.equal(r.conflicts[0].code, "FIZ-10");
  assert.equal(fs.readFileSync(path.join(env.office, "data/schedule/classes.json"), "utf8"), before);
});

test("reschedule موفق: ثبت تغییر + پیش‌نویس اطلاع به اولیا", async () => {
  const env = seed();
  const r = await schoolAction("reschedule", { class: "MAT-7", day: "چهارشنبه", start: "18:00", end: "19:30" }, opts(env));
  assert.equal(r.ok, true);
  assert.equal(r.new.day, "چهارشنبه");
  const classes = JSON.parse(fs.readFileSync(path.join(env.office, "data/schedule/classes.json"), "utf8")).classes;
  assert.equal(classes.find((c) => c.code === "MAT-7").day, "چهارشنبه");
  assert.ok(fs.existsSync(path.join(env.office, "log/schedule-changes-2026-12-05.md")));
  const drafts = queue(env.office).filter((q) => q.type === "reschedule");
  assert.equal(drafts.length, 2); // 1001 و 1002 مجاز؛ 1003 در این کلاس نیست
  assert.ok(drafts[0].message.includes("چهارشنبه"));
});

test("outreach: تأیید انسانی الزامی است؛ ارسال بدون تأیید ممکن نیست", async () => {
  const env = seed();
  await recordSessions(env, 13);
  const draft = queue(env.office).find((q) => q.type === "end_of_term");
  const noName = await schoolAction("outreach", { op: "approve", id: draft.id }, opts(env));
  assert.equal(noName.code, "approval-required");
  const early = await schoolAction("outreach", { op: "send", id: draft.id }, opts(env));
  assert.equal(early.code, "not-approved");
  const ok = await schoolAction("outreach", { op: "approve", id: draft.id, approved_by: "آرشیا" }, opts(env));
  assert.equal(ok.ok, true);
  assert.equal(ok.status, "queued");
  assert.equal(ok.approved_by, "آرشیا");
});

test("outreach send: تماس شبیه‌سازی‌شده با ولی، ثبت call_id و log — صفر خرج", async () => {
  const env = seed();
  await recordSessions(env, 13);
  const draft = queue(env.office).find((q) => q.type === "end_of_term" && q.student_id === "1001");
  await schoolAction("outreach", { op: "approve", id: draft.id, approved_by: "آرشیا" }, opts(env));
  const dry = await schoolAction("outreach", { op: "send", id: draft.id, dry_run: true }, opts(env));
  assert.equal(dry.ok, true);
  assert.equal(dry.code, "dry-run");
  assert.equal(queue(env.office).find((q) => q.id === draft.id).status, "queued"); // dry-run وضعیت را عوض نمی‌کند
  const sent = await schoolAction("outreach", { op: "send", id: draft.id }, opts(env));
  assert.equal(sent.ok, true);
  assert.equal(sent.status, "sent");
  assert.equal(sent.simulated, true);
  assert.ok(sent.call_id);
  assert.ok(!/"usd"/.test(JSON.stringify(sent)));
  const item = queue(env.office).find((q) => q.id === draft.id);
  assert.equal(item.status, "sent");
  assert.equal(item.call_id, sent.call_id);
  assert.ok(fs.existsSync(path.join(env.office, "log/calls-2026-12-05.md")));
  // audit پل واقعاً نوشته شده و greeting همان پیام شهریه است.
  const auditLines = fs.readFileSync(path.join(env.audit, "calls.jsonl"), "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
  const dial = auditLines.find((a) => a.event === "dial" && a.id === sent.call_id);
  assert.ok(dial);
  assert.equal(dial.to, "09121234567");
  assert.ok(dial.greeting.includes("واریز"));
});

test("outreach: ولیِ بدون مجوز تماس (allow_contact=FALSE) رد می‌شود", async () => {
  const env = seed();
  const item = { id: "NTF-20261205-900", type: "end_of_term", student_id: "1003", guardian_phone: "09129876543", channel: "call", status: "queued", message: "تست", reason: "1404-paeez-fiz", date: "2026-12-05", approved_by: "آرشیا" };
  fs.mkdirSync(path.join(env.office, "data/outreach"), { recursive: true });
  fs.writeFileSync(path.join(env.office, "data/outreach/queue.jsonl"), JSON.stringify(item) + "\n");
  const r = await schoolAction("outreach", { op: "send", id: item.id }, opts(env));
  assert.equal(r.ok, false);
  assert.equal(r.code, "contact-not-allowed");
});

test("content: پیش‌نویس کپشن + تقویم؛ حالت زنده با مدل تزریقی", async () => {
  const env = seed();
  const t = await schoolAction("content", { topic: "ثبت‌نام ترم زمستان", class: "MAT-7" }, opts(env));
  assert.equal(t.ok, true);
  assert.equal(t.live, false);
  assert.ok(t.caption.includes("ثبت‌نام ترم زمستان"));
  assert.ok(fs.existsSync(path.join(env.office, t.file)));
  const cal = fs.readFileSync(path.join(env.office, "data/marketing/calendar.jsonl"), "utf8").trim().split(/\r?\n/).map((l) => JSON.parse(l));
  assert.equal(cal.length, 1);
  assert.equal(cal[0].status, "draft");

  const fakeModel = async () => ({ choices: [{ message: { content: "کپشن زندهٔ ساختگی ✨\n#آموزشگاه" } }] });
  const live = await schoolAction("content", { topic: "نمایشگاه پروژه‌ها", live: true }, opts(env, { callModel: fakeModel }));
  assert.equal(live.ok, true);
  assert.equal(live.live, true);
  assert.equal(live.caption, "کپشن زندهٔ ساختگی ✨\n#آموزشگاه");
});

test("CLI: خروجی result و کدهای خروج (0/1/2)", () => {
  const env = seed();
  const envVars = { ...process.env, PHONE_SIMULATE: "1", PHONE_AUDIT_DIR: env.audit, OFFICE_CONFIG: "", OFFICE_MOCK: "1" };
  delete envVars.OFFICE_DIR;
  const ok = spawnSync(process.execPath, [CLI, "report", "--office", env.office], { encoding: "utf8", env: envVars });
  assert.equal(ok.status, 0, ok.stderr);
  const line = ok.stdout.trim().split(/\r?\n/).pop();
  const result = JSON.parse(line);
  assert.equal(result.type, "result");
  assert.equal(result.ok, true);
  assert.equal(result.action, "report");

  const bad = spawnSync(process.execPath, [CLI, "nope", "--office", env.office], { encoding: "utf8", env: envVars });
  assert.equal(bad.status, 1);
  assert.equal(JSON.parse(bad.stdout.trim()).code, "unknown-action");

  const usage = spawnSync(process.execPath, [CLI], { encoding: "utf8", env: envVars });
  assert.equal(usage.status, 2);
});

test("حلقهٔ ReAct: school_task در ابزارهاست و حضورغیاب واقعی می‌نویسد", async () => {
  const env = seed();
  const tools = buildTools({ enableShell: false });
  assert.ok(tools.some((t) => t.function.name === "school_task"));
  let i = 0;
  const script = [
    { tool_calls: [{ id: "s1", function: { name: "school_task", arguments: JSON.stringify({ action: "attendance", args: { class: "MAT-7", date: "2026-12-05", records: [{ student_id: "1001", status: "present" }] } }) } }] },
    { content: "حضور سارا ثبت شد." },
  ];
  const fakeModel = async () => ({ choices: [{ message: script[Math.min(i++, script.length - 1)] }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
  const ctx = {
    sandbox: env.office, baseUrl: "http://127.0.0.1:9", apiKey: "test-key", model: "fake",
    enableShell: false, maxSteps: 5, timeoutMs: 10000, phoneCfg: env.phoneCfg, phoneDeps: {},
    tools, system: "sys",
  };
  const events = [];
  const turn = await reactTurn({ ctx, messages: newMessages(ctx), onEvent: (e) => events.push(e), callModel: fakeModel });
  assert.equal(turn.answer, "حضور سارا ثبت شد.");
  const toolEvent = events.find((e) => e.type === "tool" && e.name === "school_task");
  const value = JSON.parse(toolEvent.result);
  assert.equal(value.ok, true);
  assert.equal(value.session_no, 1);
  assert.ok(fs.existsSync(path.join(env.office, "data/attendance/MAT-7/2026-12-05.csv")));
});

test("mock: «گزارش آموزشگاه» گزارش قطعی می‌دهد (بدون LLM)", async () => {
  const env = seed();
  const ctx = { sandbox: env.office, phoneCfg: env.phoneCfg, phoneDeps: {} };
  const events = [];
  const turn = await mockTurn({ ctx, messages: [{ role: "user", content: "گزارش آموزشگاه را بده" }], onEvent: (e) => events.push(e) });
  assert.ok(turn.answer.includes("گزارش آموزشگاه"));
  assert.ok(events.some((e) => e.type === "tool" && e.name === "school_task"));
  assert.equal(turn.usage.input, 0);
});
