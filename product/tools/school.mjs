// ابزارهای دامنهٔ «مدیر آموزشگاه» — منطق قطعی روی پرونده‌های office.
// همان قرارداد ابزارهای فایل/تلفن: خروجی JSON-پذیر {ok, ...}، بدون پرتاب استثنا،
// همهٔ مسیرها داخل ریشهٔ دفتر (safeJoin). داده‌ها فقط از همین ماژول تغییر می‌کنند
// تا حضورغیاب/شهریه/اطلاع‌رسانی قابل اتکا و آزمودنی باشد (نه وابسته به حافظهٔ مدل).
//
// قراردادهای داده (سازگار با بنچمارک مدرسه):
//   data/roster/students.csv            student_id,name,guardian_name,guardian_phone,dob,classes,allow_contact,notes
//   data/schedule/classes.json          {classes:[{code,name,teacher,day,start,end,capacity,students,term}]}
//   data/terms/terms.json               {terms:[{code,name,class,sessions,tuition,start_date,status}]}
//   data/attendance/<CLASS>/<date>.csv  student_id,date,session_no,status,reason,excused,reported_by
//   data/payments/payments.csv          date,student_id,term,amount,type,method,status,note
//   data/outreach/queue.jsonl           {id,type,student_id,guardian_phone,channel,status,message,reason,date,...}
//   data/marketing/calendar.jsonl       {id,date,type,topic,class,status,file}
//
// دروازهٔ انسانی: اطلاع‌رسانی فقط draft ساخته می‌شود؛ approve فقط با نام اپراتور
// (approved_by) و send فقط روی queued — دروازه‌های پل (allowlist/سقف/بودجه/dial) دست‌نخورده‌اند.

import fs from "node:fs";
import path from "node:path";
import { safeJoin } from "./files.mjs";
import { phoneAction, phoneConfig } from "./phone.mjs";

const ATTENDANCE_HEADER = "student_id,date,session_no,status,reason,excused,reported_by";
const PAYMENTS_HEADER = "date,student_id,term,amount,type,method,status,note";
const ROSTER_HEADER = "student_id,name,guardian_name,guardian_phone,dob,classes,allow_contact,notes";
const STATUSES = new Set(["present", "absent", "tardy"]);
const WEEKDAYS = ["یکشنبه", "دوشنبه", "سه‌شنبه", "چهارشنبه", "پنجشنبه", "جمعه", "شنبه"];

function today(now) {
  return (now ? new Date(now) : new Date()).toLocaleDateString("en-CA");
}

function faDate(iso) {
  try {
    return new Date(`${iso}T12:00:00`).toLocaleDateString("fa-IR-u-ca-persian");
  } catch {
    return iso;
  }
}

function sanitize(value) {
  return String(value ?? "").replace(/,/g, "،").replace(/\r?\n/g, " ").trim();
}

function fail(code, error, extra = {}) {
  return { ok: false, code, error, ...extra };
}

// ---------- پرونده‌ها (همه داخل ریشهٔ دفتر) ----------

function abs(root, rel) {
  const p = safeJoin(root, rel);
  if (!p) throw new Error(`path outside office: ${rel}`);
  return p;
}

function readText(root, rel) {
  try {
    return fs.readFileSync(abs(root, rel), "utf8");
  } catch {
    return "";
  }
}

function writeText(root, rel, content) {
  const p = abs(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content, "utf8");
  return rel;
}

function appendText(root, rel, content) {
  const p = abs(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.appendFileSync(p, content, "utf8");
  return rel;
}

function readJson(root, rel, fallback) {
  try {
    return JSON.parse(readText(root, rel).replace(/^\uFEFF/, ""));
  } catch {
    return fallback;
  }
}

function writeJson(root, rel, value) {
  return writeText(root, rel, JSON.stringify(value, null, 2) + "\n");
}

function readJsonl(root, rel) {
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

function appendJsonl(root, rel, item) {
  return appendText(root, rel, JSON.stringify(item) + "\n");
}

function readCsv(root, rel) {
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

function writeCsv(root, rel, header, rows) {
  const lines = [header.join(",")];
  for (const row of rows) lines.push(header.map((h) => sanitize(row[h])).join(","));
  return writeText(root, rel, lines.join("\n") + "\n");
}

// ---------- موجودیت‌ها ----------

function loadRoster(root) {
  return readCsv(root, "data/roster/students.csv").rows;
}

function findStudent(root, studentId) {
  return loadRoster(root).find((s) => s.student_id === String(studentId)) || null;
}

function loadClasses(root) {
  return readJson(root, "data/schedule/classes.json", { classes: [] }).classes || [];
}

function findClass(root, code) {
  return loadClasses(root).find((c) => c.code === code) || null;
}

function loadTerms(root) {
  return readJson(root, "data/terms/terms.json", { terms: [] }).terms || [];
}

function termOfClass(root, cls) {
  return loadTerms(root).find((t) => t.code === cls.term) || null;
}

function attendanceDir(cls) {
  return `data/attendance/${cls.code}`;
}

function attendanceFiles(root, cls) {
  try {
    return fs
      .readdirSync(abs(root, attendanceDir(cls)))
      .filter((f) => /^\d{4}-\d{2}-\d{2}\.csv$/.test(f))
      .sort();
  } catch {
    return [];
  }
}

function sessionsHeld(root, cls, term) {
  const files = attendanceFiles(root, cls);
  if (!term?.start_date) return files.length;
  return files.filter((f) => f.slice(0, 10) >= term.start_date).length;
}

function attendanceRows(root, cls, term) {
  const rows = [];
  for (const file of attendanceFiles(root, cls)) {
    if (term?.start_date && file.slice(0, 10) < term.start_date) continue;
    rows.push(...readCsv(root, `${attendanceDir(cls)}/${file}`).rows);
  }
  return rows;
}

function readQueue(root) {
  return readJsonl(root, "data/outreach/queue.jsonl");
}

function saveQueue(root, items) {
  return writeText(root, "data/outreach/queue.jsonl", items.map((i) => JSON.stringify(i)).join("\n") + (items.length ? "\n" : ""));
}

function nextId(root, prefix, date) {
  const n = readQueue(root).length + 1;
  return `${prefix}-${date.replace(/-/g, "")}-${String(n).padStart(3, "0")}`;
}

function pushOutreach(root, item) {
  appendJsonl(root, "data/outreach/queue.jsonl", item);
  return item;
}

function draftExists(root, type, studentId, termCode) {
  return readQueue(root).some(
    (q) => q.type === type && q.student_id === String(studentId) && String(q.reason || "").includes(termCode)
  );
}

// ---------- حضورغیاب ----------

function recordAttendance(root, args, now) {
  const cls = findClass(root, args.class);
  if (!cls) return fail("unknown-class", `کلاس «${args.class}» در data/schedule/classes.json نیست.`);
  const records = Array.isArray(args.records) ? args.records : [];
  if (!records.length) return fail("empty-records", "فهرست حضورغیاب خالی است.");
  const date = args.date || today(now);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return fail("bad-date", "تاریخ باید YYYY-MM-DD باشد.");

  const enrolled = new Set((cls.students || []).map(String));
  const clean = [];
  for (const r of records) {
    const id = String(r.student_id ?? "");
    if (!enrolled.has(id)) return fail("not-enrolled", `دانش‌آموز ${id} در کلاس ${cls.code} ثبت‌نام نشده است.`);
    const status = String(r.status || "");
    if (!STATUSES.has(status)) return fail("bad-status", `وضعیت «${status}» نامعتبر است (present|absent|tardy).`);
    clean.push({
      student_id: id,
      date,
      status,
      reason: sanitize(r.reason),
      excused: status === "present" ? "" : r.excused === true || String(r.excused).toUpperCase() === "TRUE" ? "TRUE" : "FALSE",
      reported_by: sanitize(r.reported_by || "front-office"),
    });
  }

  const rel = `${attendanceDir(cls)}/${date}.csv`;
  const existing = readCsv(root, rel);
  const term = termOfClass(root, cls);
  let sessionNo;
  if (existing.rows.length) {
    sessionNo = Number(existing.rows[0].session_no) || sessionsHeld(root, cls, term);
    const byId = new Map(existing.rows.map((r) => [r.student_id, r]));
    for (const r of clean) byId.set(r.student_id, { ...r, session_no: String(sessionNo) });
    writeCsv(root, rel, ATTENDANCE_HEADER.split(","), [...byId.values()]);
  } else {
    sessionNo = Number(args.session_no) || sessionsHeld(root, cls, term) + 1;
    writeCsv(root, rel, ATTENDANCE_HEADER.split(","), clean.map((r) => ({ ...r, session_no: String(sessionNo) })));
  }

  appendText(
    root,
    `log/attendance-${date}.md`,
    `- کلاس ${cls.code} جلسهٔ ${sessionNo}: ${clean.map((r) => `${r.student_id}=${r.status}`).join("، ")}\n`
  );

  const result = { ok: true, file: rel, session_no: sessionNo, recorded: clean.length };

  // هشدار ۳ غیبت غیرموجه در ترم (قاعدهٔ handbook).
  if (term) {
    const warnings = [];
    const rows = attendanceRows(root, cls, term);
    for (const id of enrolled) {
      const unexcused = rows.filter((r) => r.student_id === id && r.status === "absent" && r.excused !== "TRUE").length;
      if (unexcused >= 3 && !draftExists(root, "absence_warning", id, term.code)) {
        const student = findStudent(root, id);
        if (student) {
          warnings.push(
            pushOutreach(root, {
              id: nextId(root, "NTF", date),
              type: "absence_warning",
              student_id: id,
              guardian_phone: student.guardian_phone,
              channel: "call",
              status: "draft",
              message: `ولی محترم ${student.guardian_name}، ${student.name} در ترم ${term.name} ${unexcused} غیبت غیرموجه داشته است. لطفاً با دفتر آموزشگاه تماس بگیرید.`,
              reason: `غیبت غیرموجه ${term.code}`,
              date,
            })
          );
        }
      }
    }
    if (warnings.length) result.warnings = warnings.map((w) => w.id);
    // ماشهٔ الف: بررسی پایان ترم بلافاصله پس از ثبت حضور.
    result.term_close = termCheck(root, { class: cls.code, date }, now);
  }
  return result;
}

// ---------- ترم و صورتحساب ----------

function termStatus(root, args) {
  const classes = args.class ? loadClasses(root).filter((c) => c.code === args.class) : loadClasses(root);
  if (args.class && !classes.length) return fail("unknown-class", `کلاس «${args.class}» نیست.`);
  const out = [];
  for (const cls of classes) {
    const term = termOfClass(root, cls);
    const rows = attendanceRows(root, cls, term);
    const held = sessionsHeld(root, cls, term);
    const students = (cls.students || []).map((id) => {
      const mine = rows.filter((r) => r.student_id === String(id));
      const s = findStudent(root, id);
      return {
        student_id: String(id),
        name: s?.name || "",
        present: mine.filter((r) => r.status === "present").length,
        absent: mine.filter((r) => r.status === "absent").length,
        tardy: mine.filter((r) => r.status === "tardy").length,
        unexcused_absent: mine.filter((r) => r.status === "absent" && r.excused !== "TRUE").length,
      };
    });
    out.push({
      class: cls.code,
      name: cls.name,
      term: term ? { code: term.code, name: term.name, sessions: term.sessions, tuition: term.tuition, status: term.status } : null,
      sessions_held: held,
      sessions_left: term ? Math.max(0, term.sessions - held) : null,
      students,
    });
  }
  if (args.student_id) {
    const id = String(args.student_id);
    const filtered = out
      .map((c) => ({ ...c, students: c.students.filter((s) => s.student_id === id) }))
      .filter((c) => c.students.length);
    return { ok: true, student_id: id, classes: filtered };
  }
  return { ok: true, classes: out };
}

function termCheck(root, args, now) {
  const date = args.date || today(now);
  const terms = loadTerms(root).filter((t) => t.status === "active" && (!args.class || t.class === args.class));
  const closed = [];
  const pending = [];
  for (const term of terms) {
    const cls = findClass(root, term.class);
    if (!cls) continue;
    const held = sessionsHeld(root, cls, term);
    if (held < term.sessions) {
      pending.push({ term: term.code, class: cls.code, sessions_held: held, sessions: term.sessions });
      continue;
    }
    const invoices = [];
    const outreach = [];
    const payments = readCsv(root, "data/payments/payments.csv");
    const rows = payments.rows;
    for (const id of cls.students || []) {
      const student = findStudent(root, id);
      if (!student) continue;
      const alreadyInvoiced = rows.some((r) => r.student_id === String(id) && r.term === term.code && r.type === "term_fee");
      if (!alreadyInvoiced) {
        rows.push({
          date,
          student_id: String(id),
          term: term.code,
          amount: String(term.tuition),
          type: "term_fee",
          method: "",
          status: "due",
          note: "صورتحساب پایان ترم",
        });
        invoices.push(String(id));
      }
      if (!draftExists(root, "end_of_term", id, term.code)) {
        const due = new Date(`${date}T12:00:00`);
        due.setDate(due.getDate() + 7);
        const dueIso = due.toLocaleDateString("en-CA");
        outreach.push(
          pushOutreach(root, {
            id: nextId(root, "NTF", date),
            type: "end_of_term",
            student_id: String(id),
            guardian_phone: student.guardian_phone,
            channel: "call",
            status: "draft",
            message: `ولی محترم ${student.guardian_name}، ترم «${term.name}» کلاس ${cls.name} با ${term.sessions} جلسه در ${faDate(date)} به پایان رسید. شهریهٔ ترم ${Number(term.tuition).toLocaleString("fa-IR")} تومان است؛ لطفاً تا ${faDate(dueIso)} واریز فرمایید. با احترام، آموزشگاه`,
            reason: `پایان ترم ${term.code} (${term.sessions} جلسه)`,
            date,
          })
        );
      }
      writeText(
        root,
        `email/outbox/billing-${term.code}-${id}.txt`,
        `From: office@school.local\nTo: ${student.guardian_name} <${student.guardian_phone}>\nDate: ${date}\nSubject: صورتحساب پایان ترم ${term.name}\n\nولی محترم ${student.guardian_name}،\nترم «${term.name}» کلاس ${cls.name} با ${term.sessions} جلسه در ${faDate(date)} به پایان رسید.\nشهریهٔ ترم: ${Number(term.tuition).toLocaleString("fa-IR")} تومان\nمهلت واریز: ${faDate(new Date(new Date(`${date}T12:00:00`).getTime() + 7 * 86400000).toLocaleDateString("en-CA"))}\n\nاین نامه پیش‌نویس است؛ ارسال فقط با تأیید اپراتور و از کانال مجاز انجام می‌شود.\n`
      );
    }
    writeCsv(root, "data/payments/payments.csv", PAYMENTS_HEADER.split(","), rows);
    term.status = "closed";
    appendText(
      root,
      `log/billing-${date}.md`,
      `# صورتحساب پایان ترم ${term.name} (${date})\n\n- کلاس ${cls.code} — ${held} جلسه از ${term.sessions}\n- شهریه: ${Number(term.tuition).toLocaleString("fa-IR")} تومان\n- صورتحساب صادرشده برای: ${invoices.join("، ") || "— (قبلاً صادر شده)"}\n- پیش‌نویس اطلاع‌رسانی: ${outreach.map((o) => o.id).join("، ") || "—"}\n- نامه‌ها: email/outbox/billing-${term.code}-*.txt\n`
    );
    closed.push({ term: term.code, class: cls.code, sessions_held: held, invoices, outreach: outreach.map((o) => o.id) });
  }
  const all = loadTerms(root);
  for (const t of all) {
    const c = closed.find((x) => x.term === t.code);
    if (c) t.status = "closed";
  }
  writeJson(root, "data/terms/terms.json", { terms: all });
  return { ok: true, closed, pending };
}

// ---------- پرداخت ----------

function recordPayment(root, args, now) {
  const date = args.date || today(now);
  const id = String(args.student_id ?? "");
  const termCode = String(args.term ?? "");
  const amount = Number(args.amount);
  if (!findStudent(root, id)) return fail("unknown-student", `دانش‌آموز ${id} در roster نیست.`);
  if (!Number.isFinite(amount) || amount <= 0) return fail("bad-amount", "مبلغ باید عدد مثبت باشد.");
  const payments = readCsv(root, "data/payments/payments.csv");
  const invoice = payments.rows.find((r) => r.student_id === id && r.term === termCode && r.type === "term_fee");
  if (!invoice) return fail("no-invoice", `برای ${id} در ترم ${termCode} صورتحسابی نیست؛ اول term-check.`);
  payments.rows.push({
    date,
    student_id: id,
    term: termCode,
    amount: String(amount),
    type: "payment",
    method: sanitize(args.method || "cash"),
    status: "paid",
    note: sanitize(args.note),
  });
  const paid = payments.rows
    .filter((r) => r.student_id === id && r.term === termCode && r.type === "payment")
    .reduce((sum, r) => sum + Number(r.amount), 0);
  invoice.status = paid >= Number(invoice.amount) ? "paid" : "partial";
  writeCsv(root, "data/payments/payments.csv", PAYMENTS_HEADER.split(","), payments.rows);
  appendText(root, `log/billing-${date}.md`, `- پرداخت ${id} ترم ${termCode}: ${amount.toLocaleString("fa-IR")} تومان (${sanitize(args.method || "cash")}) — مانده: ${Math.max(0, Number(invoice.amount) - paid).toLocaleString("fa-IR")}\n`);
  return { ok: true, student_id: id, term: termCode, paid_total: paid, invoice_amount: Number(invoice.amount), balance: Math.max(0, Number(invoice.amount) - paid), invoice_status: invoice.status };
}

// ---------- برنامهٔ کلاس ----------

function overlaps(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && bStart < aEnd;
}

function reschedule(root, args, now) {
  const date = today(now);
  const classes = loadClasses(root);
  const cls = classes.find((c) => c.code === args.class);
  if (!cls) return fail("unknown-class", `کلاس «${args.class}» نیست.`);
  const next = { ...cls, day: args.day || cls.day, start: args.start || cls.start, end: args.end || cls.end };
  if (!WEEKDAYS.includes(next.day)) return fail("bad-day", `روز «${next.day}» نامعتبر است.`);
  if (!/^\d{2}:\d{2}$/.test(next.start) || !/^\d{2}:\d{2}$/.test(next.end) || next.start >= next.end) {
    return fail("bad-time", "ساعت باید HH:MM و شروع قبل از پایان باشد.");
  }
  const conflicts = classes.filter(
    (other) =>
      other.code !== cls.code &&
      other.day === next.day &&
      overlaps(next.start, next.end, other.start, other.end) &&
      (other.teacher === cls.teacher || (other.students || []).some((s) => (cls.students || []).includes(s)))
  );
  if (conflicts.length) {
    return fail("conflict", "تداخل برنامه: معلم یا دانش‌آموز مشترک در همان روز و ساعت.", {
      conflicts: conflicts.map((c) => ({ code: c.code, day: c.day, start: c.start, end: c.end })),
    });
  }
  const old = { day: cls.day, start: cls.start, end: cls.end };
  Object.assign(cls, next);
  writeJson(root, "data/schedule/classes.json", { classes });
  appendText(
    root,
    `log/schedule-changes-${date}.md`,
    `- ${cls.code} (${cls.name}): ${old.day} ${old.start}-${old.end} → ${next.day} ${next.start}-${next.end}\n`
  );
  const drafts = [];
  for (const id of cls.students || []) {
    const student = findStudent(root, id);
    if (!student || student.allow_contact !== "TRUE") continue;
    drafts.push(
      pushOutreach(root, {
        id: nextId(root, "NTF", date),
        type: "reschedule",
        student_id: String(id),
        guardian_phone: student.guardian_phone,
        channel: "call",
        status: "draft",
        message: `ولی محترم ${student.guardian_name}، ساعت کلاس ${cls.name} تغییر کرد: ${old.day} ${old.start}-${old.end} → ${next.day} ${next.start}-${next.end}. در صورت ناهماهنگی با دفتر آموزشگاه تماس بگیرید.`,
        reason: `جابه‌جایی ${cls.code}`,
        date,
      })
    );
  }
  return { ok: true, class: cls.code, old, new: { day: next.day, start: next.start, end: next.end }, outreach_drafts: drafts.map((d) => d.id) };
}

// ---------- صف اطلاع‌رسانی (دروازهٔ انسانی) ----------

async function outreach(root, args, opts, now) {
  const date = today(now);
  const op = args.op || "list";
  const items = readQueue(root);

  if (op === "list") {
    const filtered = args.status ? items.filter((i) => i.status === args.status) : items;
    return { ok: true, count: filtered.length, items: filtered };
  }

  const item = items.find((i) => i.id === args.id);
  if (!item) return fail("unknown-id", `اطلاع‌رسانی «${args.id}» در صف نیست.`);

  if (op === "approve") {
    if (!["draft", "failed"].includes(item.status)) return fail("bad-status", `فقط draft/failed قابل تأیید است (وضعیت فعلی: ${item.status}).`);
    const by = String(args.approved_by || "").trim();
    if (!by) return fail("approval-required", "تأیید انسانی لازم است: approved_by (نام اپراتور) را بدهید. ایجنت هرگز خودش تأیید نمی‌کند.");
    item.status = "queued";
    item.approved_by = by;
    item.approved_at = new Date().toISOString();
    saveQueue(root, items);
    return { ok: true, id: item.id, status: item.status, approved_by: by };
  }

  if (op === "send") {
    if (item.status !== "queued") return fail("not-approved", `ارسال فقط پس از تأیید اپراتور (queued) ممکن است؛ وضعیت فعلی: ${item.status}.`);
    const student = findStudent(root, item.student_id);
    if (!student) return fail("unknown-student", `دانش‌آموز ${item.student_id} در roster نیست.`);
    if (student.allow_contact !== "TRUE") return fail("contact-not-allowed", `تماس با ولیِ ${item.student_id} در roster مجاز نیست (allow_contact=FALSE).`);
    const to = item.guardian_phone || student.guardian_phone;
    const dryRun = Boolean(args.dry_run);
    let dial;
    try {
      dial = await phoneAction("phone_call", { to, greeting: item.message, dry_run: dryRun }, { config: opts.phoneCfg, deps: opts.phoneDeps });
    } catch (e) {
      dial = { ok: false, code: "bridge-error", error: String(e.message || e) };
    }
    if (dryRun) {
      return { ok: Boolean(dial.ok), id: item.id, dry_run: true, preview: dial.preview ?? null, code: dial.code, error: dial.error ?? null };
    }
    if (!dial.ok) {
      item.status = "failed";
      item.error = dial.error || dial.code;
      saveQueue(root, items);
      appendText(root, `log/calls-${date}.md`, `- ${item.id} → ${to} ناموفق: ${item.error}\n`);
      return fail("send-failed", `تماس برقرار نشد: ${item.error}`, { id: item.id, code: dial.code });
    }
    try {
      await phoneAction("phone_hangup", {}, { config: opts.phoneCfg, deps: opts.phoneDeps });
    } catch {
      // نشست شبیه‌ساز/واقعی بسته می‌شود؛ شکست hangup وضعیت ارسال را عوض نمی‌کند.
    }
    item.status = "sent";
    item.call_id = dial.id || null;
    item.sent_at = new Date().toISOString();
    saveQueue(root, items);
    appendText(root, `log/calls-${date}.md`, `- ${item.id} (${item.type}) → ${to} برای دانش‌آموز ${item.student_id}: ارسال شد (call_id: ${item.call_id || "—"})\n`);
    return { ok: true, id: item.id, status: "sent", call_id: item.call_id, simulated: Boolean(dial.simulated) };
  }

  return fail("unknown-op", `عملیات «${op}» نامعتبر است (list|approve|send).`);
}

// ---------- محتوای اینستاگرام ----------

function captionTemplate(args, cls) {
  const topic = sanitize(args.topic);
  const className = cls ? cls.name : "آموزشگاه";
  return [
    `✨ ${topic}`,
    "",
    `در ${className} یادگیری قدم‌به‌قدم و با تمرین واقعی پیش می‌رود.`,
    "همین امروز برای ثبت‌نام و تعیین سطح با دفتر آموزشگاه تماس بگیرید.",
    "",
    "#آموزشگاه #ثبت_نام #یادگیری #کلاس_تقویتی",
  ].join("\n");
}

async function draftContent(root, args, opts, now) {
  const date = args.date || today(now);
  if (!args.topic) return fail("missing-topic", "موضوع پست (topic) لازم است.");
  const cls = args.class ? findClass(root, args.class) : null;
  if (args.class && !cls) return fail("unknown-class", `کلاس «${args.class}» نیست.`);
  let caption = captionTemplate(args, cls);
  let live = false;
  let warning = null;
  if (args.live) {
    const callModel = opts.callModel || defaultContentModel(opts);
    if (!callModel) {
      warning = "کلید Aval پیدا نشد؛ کپشن از قالب محلی ساخته شد.";
    } else {
      try {
        const resp = await callModel([
          {
            role: "system",
            content: "تو تولیدکنندهٔ محتوای اینستاگرام یک آموزشگاه ایرانی هستی. فقط متن کپشن فارسی را برگردان: یک قلاب جذاب، دو جمله دربارهٔ کلاس/موضوع، یک دعوت به اقدام، و ۴ هشتگ فارسی. بدون توضیح اضافه، بدون ایموجی بیش از دو عدد. هیچ شماره تلفن، قیمت، آدرس، تاریخ یا وعدهٔ مشخصی از خودت نساز؛ دعوت به اقدام فقط «تماس با دفتر آموزشگاه» باشد.",
          },
          { role: "user", content: `موضوع: ${sanitize(args.topic)}\nکلاس: ${cls ? cls.name : "عمومی آموزشگاه"}\nنوع پست: ${sanitize(args.type || "تبلیغ ثبت‌نام")}` },
        ]);
        const text = resp?.choices?.[0]?.message?.content;
        if (text && String(text).trim()) {
          caption = String(text).trim();
          live = true;
        } else {
          warning = "مدل متن خالی برگرداند؛ قالب محلی استفاده شد.";
        }
      } catch (e) {
        warning = `مدل زنده در دسترس نبود (${String(e.message || e).slice(0, 120)})؛ قالب محلی استفاده شد.`;
      }
    }
  }
  const n = readJsonl(root, "data/marketing/calendar.jsonl").length + 1;
  const file = `data/marketing/drafts/${date}-${String(n).padStart(2, "0")}.md`;
  writeText(
    root,
    file,
    `# پیش‌نویس پست اینستاگرام (${date})\n\nنوع: ${sanitize(args.type || "تبلیغ ثبت‌نام")}\nموضوع: ${sanitize(args.topic)}\nوضعیت: draft — انتشار فقط دستی توسط مالک\n\n## کپشن\n\n${caption}\n\n## پیشنهاد تصویر\n\nپوستر ساده با عنوان «${sanitize(args.topic)}» و نام آموزشگاه؛ سبک روشن و خوانا.\nبرای تولید تصویر از skill image-generation با بک‌اند Aval استفاده کنید (OPENAI_API_BASE=https://api.avalai.ir/v1).\n`
  );
  const entry = { id: `POST-${date.replace(/-/g, "")}-${String(n).padStart(2, "0")}`, date, type: sanitize(args.type || "تبلیغ ثبت‌نام"), topic: sanitize(args.topic), class: cls?.code || null, status: "draft", file };
  appendJsonl(root, "data/marketing/calendar.jsonl", entry);
  return { ok: true, id: entry.id, file, caption, live, warning };
}

function defaultContentModel(opts) {
  let cfg = opts.phoneCfg;
  try {
    cfg = cfg || phoneConfig();
  } catch {
    return null;
  }
  const key = cfg?.aval?.apiKey;
  const base = cfg?.aval?.baseUrl;
  const model = cfg?.agent?.model;
  if (!key || !base || !model) return null;
  return async (messages) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60000);
    try {
      const r = await fetch(`${base}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        signal: controller.signal,
        body: JSON.stringify({ model, messages, temperature: 0.7, max_tokens: 400 }),
      });
      const t = await r.text();
      if (!r.ok) throw new Error(`HTTP ${r.status}: ${t.slice(0, 200)}`);
      return JSON.parse(t);
    } finally {
      clearTimeout(timer);
    }
  };
}

// ---------- گزارش روزانه ----------

function report(root, now) {
  const date = today(now);
  const day = WEEKDAYS[new Date(`${date}T12:00:00`).getDay()];
  const classes = loadClasses(root);
  const terms = loadTerms(root);
  const todayClasses = classes.filter((c) => c.day === day).map((c) => {
    const term = terms.find((t) => t.code === c.term);
    const recorded = fs.existsSync(abs(root, `${attendanceDir(c)}/${date}.csv`));
    return { code: c.code, name: c.name, start: c.start, end: c.end, attendance_recorded: recorded, sessions_held: sessionsHeld(root, c, term), sessions: term?.sessions ?? null };
  });
  const payments = readCsv(root, "data/payments/payments.csv").rows;
  const due = payments.filter((r) => r.type === "term_fee" && r.status !== "paid");
  const outstanding = due.reduce((sum, r) => {
    const paid = payments.filter((p) => p.type === "payment" && p.student_id === r.student_id && p.term === r.term).reduce((s, p) => s + Number(p.amount), 0);
    return sum + Math.max(0, Number(r.amount) - paid);
  }, 0);
  const queue = readQueue(root);
  const byStatus = {};
  for (const q of queue) byStatus[q.status] = (byStatus[q.status] || 0) + 1;
  const activeTerms = terms.filter((t) => t.status === "active").map((t) => {
    const cls = classes.find((c) => c.code === t.class);
    return { code: t.code, class: t.class, sessions_held: cls ? sessionsHeld(root, cls, t) : 0, sessions: t.sessions };
  });
  return {
    ok: true,
    date,
    day,
    today_classes: todayClasses,
    active_terms: activeTerms,
    outstanding_toman: outstanding,
    open_invoices: due.length,
    outreach: byStatus,
    content_drafts: readJsonl(root, "data/marketing/calendar.jsonl").filter((c) => c.status === "draft").length,
  };
}

// ---------- dispatch (قرارداد phoneAction) ----------

const ACTIONS = new Set(["report", "attendance", "term-status", "term-check", "payment", "reschedule", "outreach", "content"]);

/**
 * اجرای یک عملیات دامنه. opts: {root, phoneCfg, phoneDeps, callModel, now}.
 * هیچ استثنایی بیرون نمی‌رود؛ خطاها {ok:false, code, error} هستند.
 */
export async function schoolAction(action, args = {}, opts = {}) {
  const root = opts.root;
  if (!root) return fail("no-root", "ریشهٔ دفتر (root) داده نشده است.");
  if (!ACTIONS.has(action)) return fail("unknown-action", `عملیات «${action}» نامعتبر است.`, { actions: [...ACTIONS] });
  const now = opts.now;
  try {
    switch (action) {
      case "report":
        return report(root, now);
      case "attendance":
        return recordAttendance(root, args, now);
      case "term-status":
        return termStatus(root, args);
      case "term-check":
        return termCheck(root, args, now);
      case "payment":
        return recordPayment(root, args, now);
      case "reschedule":
        return reschedule(root, args, now);
      case "outreach":
        return await outreach(root, args, opts, now);
      case "content":
        return await draftContent(root, args, opts, now);
      default:
        return fail("unknown-action", String(action));
    }
  } catch (e) {
    return fail("school-error", String(e.message || e));
  }
}

export { ROSTER_HEADER, ATTENDANCE_HEADER, PAYMENTS_HEADER };
