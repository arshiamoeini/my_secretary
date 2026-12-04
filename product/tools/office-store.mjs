// هستهٔ دسترسی به پرونده‌های دفتر — همان لایهٔ خواندن/نوشتن‌ای که school.mjs می‌ساخت و
// school-admin.mjs هم رویش سوار می‌شود. انتقال دست‌نخوردهٔ توابع از school.mjs است:
// منطق دامنه این‌جا نیست، فقط قرارداد داده (CSV/JSON/JSONL داخل ریشهٔ دفتر) و audit.
//
// قراردادهای داده (سازگار با بنچمارک مدرسه):
//   data/roster/students.csv            student_id,name,guardian_name,guardian_phone,dob,classes,allow_contact,notes
//   data/schedule/classes.json          {classes:[{code,name,teacher,day,start,end,capacity,students,term}]}
//   data/terms/terms.json               {terms:[{code,name,class,sessions,tuition,start_date,status}]}
//   data/contacts/contacts.json         {contacts:[{id,name,relationship,phone,bale_id,student_ids,approved_for_calls,approved_by,approved_on,note}]}
//   data/attendance/<CLASS>/<date>.csv  student_id,date,session_no,status,reason,excused,reported_by
//   data/payments/payments.csv          date,student_id,term,amount,type,method,status,note
//   data/outreach/queue.jsonl           {id,type,student_id,guardian_phone,channel,status,message,reason,date,...}
//   data/marketing/calendar.jsonl       {id,date,type,topic,class,status,file}

import fs from "node:fs";
import path from "node:path";
import { safeJoin } from "./files.mjs";

export const ATTENDANCE_HEADER = "student_id,date,session_no,status,reason,excused,reported_by";
export const PAYMENTS_HEADER = "date,student_id,term,amount,type,method,status,note";
export const ROSTER_HEADER = "student_id,name,guardian_name,guardian_phone,dob,classes,allow_contact,notes";
export const STATUSES = new Set(["present", "absent", "tardy"]);
export const WEEKDAYS = ["یکشنبه", "دوشنبه", "سه‌شنبه", "چهارشنبه", "پنجشنبه", "جمعه", "شنبه"];

export function today(now) {
  return (now ? new Date(now) : new Date()).toLocaleDateString("en-CA");
}

export function faDate(iso) {
  try {
    return new Date(`${iso}T12:00:00`).toLocaleDateString("fa-IR-u-ca-persian");
  } catch {
    return iso;
  }
}

export function sanitize(value) {
  return String(value ?? "").replace(/,/g, "،").replace(/\r?\n/g, " ").trim();
}

export function fail(code, error, extra = {}) {
  return { ok: false, code, error, ...extra };
}

// ---------- پرونده‌ها (همه داخل ریشهٔ دفتر) ----------

export function abs(root, rel) {
  const p = safeJoin(root, rel);
  if (!p) throw new Error(`path outside office: ${rel}`);
  return p;
}

export function readText(root, rel) {
  try {
    return fs.readFileSync(abs(root, rel), "utf8");
  } catch {
    return "";
  }
}

export function writeText(root, rel, content) {
  const p = abs(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content, "utf8");
  return rel;
}

export function appendText(root, rel, content) {
  const p = abs(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.appendFileSync(p, content, "utf8");
  return rel;
}

export function readJson(root, rel, fallback) {
  try {
    return JSON.parse(readText(root, rel).replace(/^\uFEFF/, ""));
  } catch {
    return fallback;
  }
}

export function writeJson(root, rel, value) {
  return writeText(root, rel, JSON.stringify(value, null, 2) + "\n");
}

export function readJsonl(root, rel) {
  return readText(root, rel)
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

export function appendJsonl(root, rel, item) {
  return appendText(root, rel, JSON.stringify(item) + "\n");
}

export function readCsv(root, rel) {
  const text = readText(root, rel).replace(/^\uFEFF/, "").trim();
  if (!text) return { header: [], rows: [] };
  const [head, ...lines] = text.split(/\r?\n/);
  const header = head.split(",").map((h) => h.trim());
  const rows = lines
    .filter((l) => l.trim())
    .map((line) => {
      const cells = line.split(",");
      const row = {};
      header.forEach((h, i) => (row[h] = (cells[i] ?? "").trim()));
      return row;
    });
  return { header, rows };
}

export function writeCsv(root, rel, header, rows) {
  const lines = [header.join(",")];
  for (const row of rows) lines.push(header.map((h) => sanitize(row[h])).join(","));
  return writeText(root, rel, lines.join("\n") + "\n");
}

// ---------- موجودیت‌ها ----------

export function loadRoster(root) {
  return readCsv(root, "data/roster/students.csv").rows;
}

export function findStudent(root, studentId) {
  return loadRoster(root).find((s) => s.student_id === String(studentId)) || null;
}

export function loadClasses(root) {
  return readJson(root, "data/schedule/classes.json", { classes: [] }).classes || [];
}

export function findClass(root, code) {
  return loadClasses(root).find((c) => c.code === code) || null;
}

export function loadTerms(root) {
  return readJson(root, "data/terms/terms.json", { terms: [] }).terms || [];
}

export function termOfClass(root, cls) {
  return loadTerms(root).find((t) => t.code === cls.term) || null;
}

export function attendanceDir(cls) {
  return `data/attendance/${cls.code}`;
}

export function attendanceFiles(root, cls) {
  try {
    return fs
      .readdirSync(abs(root, attendanceDir(cls)))
      .filter((f) => /^\d{4}-\d{2}-\d{2}\.csv$/.test(f))
      .sort();
  } catch {
    return [];
  }
}

export function sessionsHeld(root, cls, term) {
  const files = attendanceFiles(root, cls);
  if (!term?.start_date) return files.length;
  return files.filter((f) => f.slice(0, 10) >= term.start_date).length;
}

export function attendanceRows(root, cls, term) {
  const rows = [];
  for (const file of attendanceFiles(root, cls)) {
    if (term?.start_date && file.slice(0, 10) < term.start_date) continue;
    rows.push(...readCsv(root, `${attendanceDir(cls)}/${file}`).rows);
  }
  return rows;
}

// ---------- صف اطلاع‌رسانی ----------

export function readQueue(root) {
  return readJsonl(root, "data/outreach/queue.jsonl");
}

export function saveQueue(root, items) {
  return writeText(root, "data/outreach/queue.jsonl", items.map((i) => JSON.stringify(i)).join("\n") + (items.length ? "\n" : ""));
}

export function nextId(root, prefix, date) {
  const n = readQueue(root).length + 1;
  return `${prefix}-${date.replace(/-/g, "")}-${String(n).padStart(3, "0")}`;
}

export function pushOutreach(root, item) {
  appendJsonl(root, "data/outreach/queue.jsonl", item);
  return item;
}

export function draftExists(root, type, studentId, termCode) {
  return readQueue(root).some(
    (q) => q.type === type && q.student_id === String(studentId) && String(q.reason || "").includes(termCode)
  );
}

// ---------- برنامه ----------

export function overlaps(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && bStart < aEnd;
}
