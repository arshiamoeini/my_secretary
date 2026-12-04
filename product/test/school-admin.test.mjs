// تست‌های آفلاین پیکربندی دفتر — دفتر موقت + دو فایل پیکربندی پلِ موقت.
// هیچ تستی فایل‌های واقعی allowlist را نمی‌خواند و نمی‌نویسد (مسیرها تزریق می‌شوند).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { adminAction, ADMIN_ACTIONS } from "../tools/school-admin.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, "..", "school-run.mjs");
const NOW = "2026-12-05T12:00:00";

const GSM_SEED =
  "\uFEFF" +
  JSON.stringify(
    {
      _comment: "سازگار با ویرایش دستی — باید دست‌نخورده بماند",
      simulate: false,
      dry_run: false,
      allow_dial: true,
      allowlist: ["09133061972"],
      _allowlist_note: "شمارهٔ تست اپراتور",
      max_calls: 2,
      announce_ai: true,
      aval: { budget_usd_per_call: 0.15, tts_model: "eleven_v4_turbo" },
    },
    null,
    2
  ) +
  "\n";

const BALE_SEED = JSON.stringify(
  {
    allowlist: ["2006603165"],
    allow_dial: true,
    max_calls: 3,
    announce_ai: true,
    aval: { budget_usd_per_call: 0.15, stt_model: "scribe_v2" },
  },
  null,
  2
) +
  "\n";

const SKILL_SEED = `---
name: bale-call
---

## شناسه‌های شناخته‌شده

${"<!-- GENERATED:known-ids:start -->"}
| شخص | Bale user_id |
|---|---|
| دستی (بازنویسی شود) | \`000\` |
${"<!-- GENERATED:known-ids:end -->"}

بقیه متن skill دست‌نخورده می‌ماند.
`;

function seed() {
  const office = fs.mkdtempSync(path.join(os.tmpdir(), "office-admin-"));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-admin-"));
  fs.mkdirSync(path.join(office, "data/roster"), { recursive: true });
  fs.mkdirSync(path.join(office, "data/schedule"), { recursive: true });
  fs.mkdirSync(path.join(office, "data/terms"), { recursive: true });
  fs.mkdirSync(path.join(office, "data/payments"), { recursive: true });
  fs.mkdirSync(path.join(office, "skills/bale-call"), { recursive: true });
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
  const gsm = path.join(tmp, "phone.config.json");
  const bale = path.join(tmp, "bale.config.json");
  fs.writeFileSync(gsm, GSM_SEED, "utf8");
  fs.writeFileSync(bale, BALE_SEED, "utf8");
  fs.writeFileSync(path.join(office, "skills/bale-call/SKILL.md"), SKILL_SEED, "utf8");
  return {
    office,
    tmp,
    gsm,
    bale,
    opts: { root: office, now: NOW, gsmConfigPath: gsm, baleConfigPath: bale },
  };
}

const run = (action, args, env) => adminAction(action, args, env.opts);
const readJsonFile = (file) => JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
const rosterRows = (office) =>
  fs
    .readFileSync(path.join(office, "data/roster/students.csv"), "utf8")
    .replace(/^\uFEFF/, "")
    .trim()
    .split(/\r?\n/)
    .slice(1)
    .map((l) => l.split(","));
const contacts = (office) => readJsonFile(path.join(office, "data/contacts/contacts.json")).contacts;

// ---------- مجوز تماس ----------

test("contact-add بدون confirmed_by رد می‌شود و هیچ فایلی عوض نمی‌شود", async () => {
  const env = seed();
  const before = { gsm: fs.readFileSync(env.gsm, "utf8"), bale: fs.readFileSync(env.bale, "utf8") };
  const r = await run("contact-add", { name: "مهدی رضایی", phone: "09131078795", bale_id: "1205720339" }, env);
  assert.equal(r.ok, false);
  assert.equal(r.code, "confirmation-required");
  assert.equal(fs.readFileSync(env.gsm, "utf8"), before.gsm);
  assert.equal(fs.readFileSync(env.bale, "utf8"), before.bale);
  assert.equal(fs.existsSync(path.join(env.office, "data/contacts/contacts.json")), false);
});

test("contact-add مخاطب را در دفتر ثبت و روی هر دو allowlist تصویر می‌کند", async () => {
  const env = seed();
  const r = await run("contact-add", { name: "مهدی رضایی", relationship: "پدر دانش‌آموز", phone: "+989131078795", bale_id: "۱۲۰۵۷۲۰۳۳۹", confirmed_by: "آرشیا" }, env);
  assert.equal(r.ok, true, r.error);
  assert.equal(r.contact.phone, "09131078795", "فرمت ملی استاندارد شد");
  assert.equal(r.contact.bale_id, "1205720339", "رقم فارسی تبدیل شد");
  assert.deepEqual(readJsonFile(env.gsm).allowlist, ["09133061972", "09131078795"], "شمارهٔ مالک پاک نشد");
  assert.deepEqual(readJsonFile(env.bale).allowlist, ["2006603165", "1205720339"]);

  // دروازه‌ها و یادداشت‌های دستی باید دست‌نخورده بمانند.
  const gsm = readJsonFile(env.gsm);
  assert.equal(gsm.allow_dial, true);
  assert.equal(gsm.max_calls, 2);
  assert.equal(gsm.announce_ai, true);
  assert.equal(gsm.simulate, false);
  assert.equal(gsm.dry_run, false);
  assert.equal(gsm.aval.budget_usd_per_call, 0.15);
  assert.equal(gsm.aval.tts_model, "eleven_v4_turbo");
  assert.equal(gsm._comment, "سازگار با ویرایش دستی — باید دست‌نخورده بماند");
  assert.equal(gsm._allowlist_note, "شمارهٔ تست اپراتور");
  assert.equal(gsm._allowlist_sync.source, "data/contacts/contacts.json");
  assert.ok(fs.readFileSync(env.gsm, "utf8").charCodeAt(0) === 0xfeff, "BOM حفظ شد");

  // audit + جدول شناسه‌ها
  assert.ok(fs.existsSync(path.join(env.office, "log/allowlist-changes-2026-12-05.md")));
  const skill = fs.readFileSync(path.join(env.office, "skills/bale-call/SKILL.md"), "utf8");
  assert.ok(skill.includes("`1205720339`"), "جدول از دفتر بازسازی شد");
  assert.ok(skill.includes("مهدی رضایی"));
  assert.ok(!skill.includes("دستی (بازنویسی شود)"));
  assert.ok(skill.includes("بقیه متن skill دست‌نخورده می‌ماند"), "متن بیرون بلوک حفظ شد");
});

test("contact-add دوباره = ادغام، نه مخاطب یا عضو تکراری", async () => {
  const env = seed();
  const a = await run("contact-add", { name: "مهدی رضایی", phone: "09131078795", bale_id: "1205720339", confirmed_by: "آرشیا" }, env);
  const b = await run("contact-add", { name: "مهدی رضایی", phone: "9131078795", bale_id: "1205720339", confirmed_by: "آرشیا" }, env);
  assert.equal(b.ok, true, b.error);
  assert.equal(b.merged, true);
  assert.equal(b.contact.id, a.contact.id);
  assert.equal(contacts(env.office).length, 1);
  assert.deepEqual(readJsonFile(env.gsm).allowlist, ["09133061972", "09131078795"], "بدون درج مجدد");
  assert.ok(b.projections.every((p) => p.already_present.length || p.unchanged));
});

test("contact-add ورودی نامعتبر را رد می‌کند", async () => {
  const env = seed();
  const badPhone = await run("contact-add", { name: "ض", phone: "9990", confirmed_by: "آرشیا" }, env);
  assert.equal(badPhone.ok, false);
  assert.equal(badPhone.code, "bad-phone");

  const badId = await run("contact-add", { name: "ض", bale_id: "abc12", confirmed_by: "آرشیا" }, env);
  assert.equal(badId.ok, false);
  assert.equal(badId.code, "bad-bale-id");

  const noDest = await run("contact-add", { name: "ض", confirmed_by: "آرشیا" }, env);
  assert.equal(noDest.ok, false);
  assert.equal(noDest.code, "missing-destination");

  const noName = await run("contact-add", { phone: "09120000000", confirmed_by: "آرشیا" }, env);
  assert.equal(noName.ok, false);
  assert.equal(noName.code, "missing-name");
  assert.equal(fs.existsSync(path.join(env.office, "data/contacts/contacts.json")), false);
});

test("contact-add با for_calls=false مخاطب را ثبت می‌کند بی‌آنکه allowlist باز شود", async () => {
  const env = seed();
  const r = await run("contact-add", { name: "شمارهٔ نمونه", phone: "09121112233", for_calls: false, confirmed_by: "آرشیا" }, env);
  assert.equal(r.ok, true, r.error);
  assert.equal(r.projections.length, 0);
  assert.deepEqual(readJsonFile(env.gsm).allowlist, ["09133061972"]);
  assert.equal(contacts(env.office)[0].approved_for_calls, false);
});

test("contact-remove فقط وقتی مشترک نباشد از هر دو پل برمی‌دارد", async () => {
  const env = seed();
  await run("contact-add", { name: "مریم رضایی", phone: "09121234567", bale_id: "1205720339", confirmed_by: "آرشیا" }, env);
  const second = await run("contact-add", { name: "رضا محمدی", phone: "09121234567", bale_id: "1205720339", confirmed_by: "آرشیا" }, env);
  assert.equal(second.ok, true, second.error);
  assert.equal(second.merged, true, "شمارهٔ مشترک = همان مخاطب (ادغام)، نه مخاطب دوم");

  // حالا دو مخاطب با یک شمارهٔ مشترک بسازیم تا مسیر «مشترک» واقعاً آزموده شود.
  const list = contacts(env.office);
  list.push({ id: "CT-002", name: "زهرا احمدی", relationship: "", phone: "09121234567", bale_id: "1205720339", approved_for_calls: true, approved_by: "آرشیا", approved_on: "2026-12-05", note: "" });
  fs.writeFileSync(path.join(env.office, "data/contacts/contacts.json"), JSON.stringify({ contacts: list }, null, 2) + "\n");

  const noConfirm = await run("contact-remove", { id: "CT-001" }, env);
  assert.equal(noConfirm.ok, false);
  assert.equal(noConfirm.code, "confirmation-required");

  const r = await run("contact-remove", { id: "CT-001", confirmed_by: "آرشیا" }, env);
  assert.equal(r.ok, true, r.error);
  assert.equal(r.kept_shared.gsm, "09121234567", "شمارهٔ مشترک باید در allowlist بماند");
  assert.deepEqual(readJsonFile(env.gsm).allowlist, ["09133061972", "09121234567"]);

  const gone = await run("contact-remove", { id: "CT-002", confirmed_by: "آرشیا" }, env);
  assert.equal(gone.ok, true, gone.error);
  assert.deepEqual(readJsonFile(env.gsm).allowlist, ["09133061972"], "حالا که مرجوعی نماند حذف شد");
  assert.deepEqual(readJsonFile(env.bale).allowlist, ["2006603165"]);
  assert.ok(gone.restart_required.includes("پاسخ‌گو"), "خطر پاسخ‌گوی بالا باید اعلام شود");
  assert.equal(contacts(env.office).find((c) => c.id === "CT-002").approved_for_calls, false, "پرونده برای تاریخچه می‌ماند");
});

test("allowlist-status یتیم‌ها و واژدهی‌ها را نشان می‌دهد", async () => {
  const env = seed();
  await run("contact-add", { name: "مهدی رضایی", phone: "09131078795", bale_id: "1205720339", confirmed_by: "آرشیا" }, env);
  const st = await run("allowlist-status", {}, env);
  assert.equal(st.ok, true);
  assert.deepEqual(st.gsm.orphan_entries, ["09133061972"], "شمارهٔ دستی مالک یتیم گزارش می‌شود");
  assert.deepEqual(st.gsm.not_in_allowlist, []);
  assert.deepEqual(st.bale.orphan_entries, ["2006603165"]);
  assert.equal(st.gsm.gates.allow_dial, true);
  assert.ok(st.restart_required);

  // مخاطبی که در allowlist نیست (for_calls=false) باید در not_in_allowlist نیاید.
  await run("contact-add", { name: "بدون مجوز", phone: "09121112233", for_calls: false, confirmed_by: "آرشیا" }, env);
  const st2 = await run("allowlist-status", {}, env);
  assert.deepEqual(st2.gsm.not_in_allowlist, []);
});

test("contact-list دروازه‌ها را می‌خواند و عضویت را علامت می‌زند", async () => {
  const env = seed();
  await run("contact-add", { name: "مهدی رضایی", phone: "09131078795", bale_id: "1205720339", confirmed_by: "آرشیا" }, env);
  const r = await run("contact-list", {}, env);
  assert.equal(r.ok, true);
  assert.equal(r.count, 1);
  assert.equal(r.contacts[0].in_gsm_allowlist, true);
  assert.equal(r.contacts[0].in_bale_allowlist, true);
  assert.equal(r.gates.gsm.allow_dial, true);
  assert.equal(r.gates.bale.allow_dial, true);
});

test("پیکربندی پل نبود → خطای خوانا، نه نوشتن کورکورانه", async () => {
  const env = seed();
  fs.rmSync(env.gsm);
  const r = await run("contact-add", { name: "مهدی", phone: "09131078795", confirmed_by: "آرشیا" }, env);
  assert.equal(r.ok, false);
  assert.equal(r.code, "projection-failed");
  assert.match(r.error, /پیکربندی پل|پیدا نشد/);
  assert.equal(contacts(env.office).length, 1, "ثبت دفتر می‌ماند؛ تصویرکردن دوباره شدنی است");
});

test("عضو دستی allowlist موقع افزودن «صاحب‌دار» می‌شود و موقع لغو گزارش می‌شود", async () => {
  const env = seed();
  const r = await run("contact-add", { name: "گوشی مالک", phone: "09133061972", confirmed_by: "آرشیا" }, env);
  assert.equal(r.ok, true, r.error);
  assert.equal(r.contact.preexisting_gsm, true, "از قبل دستی در allowlist بود");
  assert.ok(r.warnings.some((w) => /پیش از دفترچه/.test(w)), "باید همان لحظه هشدار دهد");

  const gone = await run("contact-remove", { id: r.id, confirmed_by: "آرشیا" }, env);
  assert.equal(gone.ok, true, gone.error);
  assert.deepEqual(gone.revoked_preexisting, { gsm: true, bale: false });
  assert.deepEqual(readJsonFile(env.gsm).allowlist, [], "حذف می‌شود (جهت ایمن: تماس کم می‌شود) و در نتیجه اعلام می‌گردد");
});

// ---------- دانش‌آموز ----------

test("student-add شناسهٔ بعدی را می‌دهد و allow_contact پیش‌فرض FALSE است", async () => {
  const env = seed();
  const r = await run("student-add", { name: "پریا کاظمی", guardian_name: "فریده کاظمی", guardian_phone: "0912 998 7766", dob: "2013-01-20" }, env);
  assert.equal(r.ok, true, r.error);
  assert.equal(r.student_id, "1004");
  assert.equal(r.row.allow_contact, "FALSE");
  assert.equal(r.row.guardian_phone, "09129987766");
  assert.equal(rosterRows(env.office).length, 4);
  assert.ok(fs.existsSync(path.join(env.office, "log/roster-changes-2026-12-05.md")));

  const dup = await run("student-add", { student_id: "1001", name: "تکراری", guardian_name: "الف", guardian_phone: "09120000000" }, env);
  assert.equal(dup.ok, false);
  assert.equal(dup.code, "duplicate-student");

  const badPhone = await run("student-add", { name: "ب", guardian_name: "الف", guardian_phone: "12345" }, env);
  assert.equal(badPhone.ok, false);
  assert.equal(badPhone.code, "bad-phone");
});

test("student-add با فهرست کلاس‌ها ثبت‌نام همزمان می‌کند و ستون classes را می‌سازد", async () => {
  const env = seed();
  const r = await run("student-add", { name: "پریا کاظمی", guardian_name: "فریده کاظمی", guardian_phone: "09129987766", classes: ["MAT-7"] }, env);
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.enrolled, ["MAT-7"]);
  const row = rosterRows(env.office).find((c) => c[0] === "1004");
  assert.equal(row[5], "MAT-7", "ستون classes همگام شد");
  const cls = readJsonFile(path.join(env.office, "data/schedule/classes.json")).classes.find((c) => c.code === "MAT-7");
  assert.ok(cls.students.includes("1004"));
});

test("student-enroll هم classes.json و هم ستون roster را همگام می‌کند", async () => {
  const env = seed();
  const add = await run("student-enroll", { student_id: "1001", class: "FIZ-10", op: "add" }, env);
  assert.equal(add.ok, true, add.error);
  const cls = readJsonFile(path.join(env.office, "data/schedule/classes.json")).classes.find((c) => c.code === "FIZ-10");
  assert.deepEqual(cls.students, ["1002", "1003", "1001"]);
  assert.equal(rosterRows(env.office).find((c) => c[0] === "1001")[5], "MAT-7;FIZ-10");

  const again = await run("student-enroll", { student_id: "1001", class: "FIZ-10", op: "add" }, env);
  assert.equal(again.ok, true);
  assert.equal(again.already, true);

  const drop = await run("student-enroll", { student_id: "1001", class: "MAT-7", op: "remove" }, env);
  assert.equal(drop.ok, true, drop.error);
  assert.equal(rosterRows(env.office).find((c) => c[0] === "1001")[5], "FIZ-10", "ستون roster از روی classes.json بازمحاسبه شد");

  const ghost = await run("student-enroll", { student_id: "9999", class: "MAT-7", op: "add" }, env);
  assert.equal(ghost.ok, false);
  assert.equal(ghost.code, "unknown-student");
});

test("ظرفیت پر رد می‌شود", async () => {
  const env = seed();
  fs.writeFileSync(
    path.join(env.office, "data/schedule/classes.json"),
    JSON.stringify({ classes: [{ code: "ART-1", name: "هنر", teacher: "خانم رستمی", day: "سه‌شنبه", start: "16:00", end: "17:00", capacity: 1, students: ["1002"], term: "" }] })
  );
  const r = await run("student-enroll", { student_id: "1001", class: "ART-1", op: "add" }, env);
  assert.equal(r.ok, false);
  assert.equal(r.code, "class-full");
});

test("student-update: فیلدهای عادی آزاد، تغییر مجوز تماس نیاز به confirmed_by دارد", async () => {
  const env = seed();
  const note = await run("student-update", { student_id: "1003", fields: { notes: "تماس فقط عصرها" } }, env);
  assert.equal(note.ok, true, note.error);
  assert.equal(note.row.notes, "تماس فقط عصرها");

  const noConfirm = await run("student-update", { student_id: "1003", fields: { allow_contact: true } }, env);
  assert.equal(noConfirm.ok, false);
  assert.equal(noConfirm.code, "confirmation-required");

  const yes = await run("student-update", { student_id: "1003", fields: { allow_contact: true }, confirmed_by: "آرشیا" }, env);
  assert.equal(yes.ok, true, yes.error);
  assert.equal(yes.row.allow_contact, "TRUE");
  assert.equal(yes.consent_changed.confirmed_by, "آرشیا");
  assert.ok(yes.warnings.some((w) => /allowlist/.test(w)), "باید بگوید شماره در allowlist پل نیست");

  const empty = await run("student-update", { student_id: "1003" }, env);
  assert.equal(empty.ok, false);
  assert.equal(empty.code, "no-fields");
});

// ---------- کلاس و ترم ----------

test("class-add کلاس جدید را با بررسی تداخل می‌سازد", async () => {
  const env = seed();
  const r = await run("class-add", { code: "chm-8", name: "شیمی هشتم", teacher: "آقای کریمی", day: "شنبه", start: "19:00", end: "20:30", capacity: 8, students: ["1001"] }, env);
  assert.equal(r.ok, true, r.error);
  assert.equal(r.class.code, "CHM-8");
  const cls = readJsonFile(path.join(env.office, "data/schedule/classes.json")).classes;
  assert.equal(cls.length, 3);
  assert.equal(rosterRows(env.office).find((c) => c[0] === "1001")[5], "MAT-7;CHM-8");
  assert.ok(fs.existsSync(path.join(env.office, "log/schedule-changes-2026-12-05.md")));
});

test("class-add تداخل، روز نامعتبر، ظرفیت و شناسهٔ نامعلوم را رد می‌کند", async () => {
  const env = seed();
  const conflict = await run("class-add", { code: "MAT-8", name: "ریاضی هشتم", teacher: "آقای کریمی", day: "شنبه", start: "18:00", end: "19:00", capacity: 10 }, env);
  assert.equal(conflict.ok, false);
  assert.equal(conflict.code, "conflict");
  assert.equal(conflict.conflicts[0].code, "MAT-7");

  const badDay = await run("class-add", { code: "MAT-8", name: "ریاضی هشتم", teacher: "آقای جدیدی", day: "Monday", start: "08:00", end: "09:00", capacity: 10 }, env);
  assert.equal(badDay.ok, false);
  assert.equal(badDay.code, "bad-day");

  const badTime = await run("class-add", { code: "MAT-8", name: "ریاضی هشتم", teacher: "آقای جدیدی", day: "چهارشنبه", start: "19:00", end: "18:00", capacity: 10 }, env);
  assert.equal(badTime.ok, false);
  assert.equal(badTime.code, "bad-time");

  const ghost = await run("class-add", { code: "MAT-8", name: "ریاضی هشتم", teacher: "آقای جدیدی", day: "چهارشنبه", start: "18:00", end: "19:00", capacity: 10, students: ["9999"] }, env);
  assert.equal(ghost.ok, false);
  assert.equal(ghost.code, "unknown-students");

  const dup = await run("class-add", { code: "MAT-7", name: "تکراری", teacher: "یکی دیگر", day: "پنجشنبه", start: "18:00", end: "19:00", capacity: 10 }, env);
  assert.equal(dup.ok, false);
  assert.equal(dup.code, "duplicate-class");
});

test("class-update ظرفیت کمتر از حاضران را رد و ساعت را می‌گیرد", async () => {
  const env = seed();
  const tiny = await run("class-update", { class: "MAT-7", capacity: 1 }, env);
  assert.equal(tiny.ok, false);
  assert.equal(tiny.code, "over-capacity");

  const ok = await run("class-update", { class: "MAT-7", teacher: "آقای معینی", capacity: 20 }, env);
  assert.equal(ok.ok, true, ok.error);
  assert.equal(ok.class.teacher, "آقای معینی");
  assert.equal(ok.class.capacity, 20);
});

test("class-set-time همان reschedule است و پیش‌نویس اطلاع به اولیا می‌سازد", async () => {
  const env = seed();
  const r = await run("class-set-time", { class: "MAT-7", day: "چهارشنبه", start: "18:00", end: "19:30" }, env);
  assert.equal(r.ok, true, r.error);
  assert.equal(r.new.day, "چهارشنبه");
  assert.equal(r.outreach_drafts.length, 2, "دو ولی با allow_contact=TRUE");
  const queue = fs.readFileSync(path.join(env.office, "data/outreach/queue.jsonl"), "utf8").trim().split(/\r?\n/).map((l) => JSON.parse(l));
  assert.equal(queue[0].type, "reschedule");
});

test("class-remove تأیید می‌خواهد و پیشینهٔ حضورغیاب را نگه می‌دارد", async () => {
  const env = seed();
  const noConfirm = await run("class-remove", { class: "MAT-7" }, env);
  assert.equal(noConfirm.ok, false);
  assert.equal(noConfirm.code, "confirmation-required");

  const clean = await run("class-remove", { class: "FIZ-10", confirmed_by: "آرشیا" }, env);
  assert.equal(clean.ok, true, clean.error);
  assert.equal(readJsonFile(path.join(env.office, "data/schedule/classes.json")).classes.length, 1);
  assert.equal(rosterRows(env.office).find((c) => c[0] === "1003")[5], "", "ستون classes آزاد شد");

  fs.mkdirSync(path.join(env.office, "data/attendance/MAT-7"), { recursive: true });
  fs.writeFileSync(path.join(env.office, "data/attendance/MAT-7/2026-12-05.csv"), "student_id,date,session_no,status,reason,excused,reported_by\n1001,2026-12-05,1,present,,,office\n");
  const guarded = await run("class-remove", { class: "MAT-7", confirmed_by: "آرشیا" }, env);
  assert.equal(guarded.ok, false);
  assert.equal(guarded.code, "has-attendance");
  const forced = await run("class-remove", { class: "MAT-7", confirmed_by: "آرشیا", force: true }, env);
  assert.equal(forced.ok, true, forced.error);
  assert.equal(forced.attendance_files_kept.length, 1);
});

test("term-add ترم را برای کلاس موجود می‌سازد و اعتبارسنجی می‌کند", async () => {
  const env = seed();
  const r = await run("term-add", { code: "1404-zemestan", name: "زمستان ۱۴۰۴", class: "MAT-7", sessions: 13, tuition: 4800000, start_date: "2026-12-20" }, env);
  assert.equal(r.ok, true, r.error);
  assert.equal(r.term.status, "active");
  const terms = readJsonFile(path.join(env.office, "data/terms/terms.json")).terms;
  assert.equal(terms.length, 3);

  const ghost = await run("term-add", { code: "x", name: "ا", class: "NOPE", sessions: 13, tuition: 1 }, env);
  assert.equal(ghost.ok, false);
  assert.equal(ghost.code, "unknown-class");

  const dup = await run("term-add", { code: "1404-paeez", name: "تکراری", class: "MAT-7", sessions: 13, tuition: 1 }, env);
  assert.equal(dup.ok, false);
  assert.equal(dup.code, "duplicate-term");

  const badSessions = await run("term-add", { code: "y", name: "ب", class: "MAT-7", sessions: 0, tuition: 1 }, env);
  assert.equal(badSessions.ok, false);
  assert.equal(badSessions.code, "bad-sessions");
});

// ---------- قرارداد dispatch و CLI ----------

test("dispatch: اکشن ناشناخته فهرست اکشن‌ها را برمی‌گرداند، ریشهٔ ناقص رد می‌شود", async () => {
  const env = seed();
  const unknown = await adminAction("nope", {}, env.opts);
  assert.equal(unknown.ok, false);
  assert.equal(unknown.code, "unknown-action");
  assert.deepEqual(unknown.actions, [...ADMIN_ACTIONS]);

  const noRoot = await adminAction("contact-list", {}, {});
  assert.equal(noRoot.ok, false);
  assert.equal(noRoot.code, "no-root");
});

test("CLI: contact-add/--confirmed-by و allowlist-status از راه env به فایل‌های موقت", () => {
  const env = seed();
  const envVars = { ...process.env, OFFICE_DIR: env.office, PHONE_CONFIG: env.gsm, BALE_CONFIG: env.bale, OFFICE_CONFIG: "" };
  const add = spawnSync(process.execPath, [CLI, "contact-add", "--json", JSON.stringify({ name: "مهدی رضایی", phone: "09131078795", bale_id: "1205720339" }), "--confirmed-by", "آرشیا"], { encoding: "utf8", env: envVars });
  assert.equal(add.status, 0, add.stderr);
  const result = JSON.parse(add.stdout.trim().split(/\r?\n/).pop());
  assert.equal(result.type, "result");
  assert.equal(result.action, "contact-add");
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(readJsonFile(env.bale).allowlist, ["2006603165", "1205720339"]);

  const status = spawnSync(process.execPath, [CLI, "allowlist-status"], { encoding: "utf8", env: envVars });
  assert.equal(status.status, 0, status.stderr);
  const st = JSON.parse(status.stdout.trim().split(/\r?\n/).pop());
  assert.equal(st.ok, true);
  assert.equal(st.gsm.file, env.gsm, "PHONE_CONFIG رعایت شد");
  assert.equal(st.bale.file, env.bale, "BALE_CONFIG رعایت شد");

  const refused = spawnSync(process.execPath, [CLI, "contact-add", "--json", JSON.stringify({ name: "بی‌تأیید", phone: "09131078795" })], { encoding: "utf8", env: envVars });
  assert.equal(refused.status, 1, "ردشدنی با کد ۱");
  assert.equal(JSON.parse(refused.stdout.trim()).code, "confirmation-required");

  const usage = spawnSync(process.execPath, [CLI], { encoding: "utf8", env: envVars });
  assert.equal(usage.status, 2);
  assert.ok(usage.stderr.includes("contact-add"), "USAGE اکشن‌های پیکربندی را فهرست می‌کند");
});
