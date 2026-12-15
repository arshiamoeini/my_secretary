// ابزارهای دامنهٔ «مدیر آموزشگاه» — منطق قطعی روی پرونده‌های office.
// همان قرارداد ابزارهای فایل/تلفن: خروجی JSON-پذیر {ok, ...}، بدون پرتاب استثنا،
// همهٔ مسیرها داخل ریشهٔ دفتر. لایهٔ خواندن/نوشتن و قراردادهای داده در
// `office-store.mjs` اند (داده فقط از همان‌جا تغییر می‌کند تا حضورغیاب/شهریه/
// اطلاع‌رسانی قابل اتکا و آزمودنی باشد، نه وابسته به حافظهٔ مدل).
//
// دروازهٔ انسانی: اطلاع‌رسانی فقط draft ساخته می‌شود؛ approve فقط با نام اپراتور
// (approved_by) و send فقط روی queued — دروازه‌های پل (allowlist/سقف/بودجه/dial) دست‌نخورده‌اند.
// تنظیمات دامنه (مخاطب/allowlist/دانش‌آموز/کلاس/ترم) در `school-admin.mjs` است.

import fs from "node:fs";
import { phoneAction, phoneConfig } from "./phone.mjs";
import { reschedule } from "./school-admin.mjs";
import {
  ATTENDANCE_HEADER,
  PAYMENTS_HEADER,
  ROSTER_HEADER,
  STATUSES,
  WEEKDAYS,
  abs,
  appendJsonl,
  appendText,
  attendanceDir,
  attendanceRows,
  draftExists,
  faDate,
  fail,
  findClass,
  findStudent,
  loadClasses,
  loadTerms,
  nextId,
  pushOutreach,
  readCsv,
  readJsonl,
  readQueue,
  saveQueue,
  sanitize,
  sessionsHeld,
  termOfClass,
  today,
  writeCsv,
  writeJson,
  writeText,
} from "./office-store.mjs";

// ---------- حضورغیاب ----------

const FA_DIGITS = /[۰-۹٠-٩]/g;

function normalizeFaDigits(text) {
  return String(text).replace(FA_DIGITS, (d) => {
    const c = d.charCodeAt(0);
    return String(c >= 0x06f0 ? c - 0x06f0 : c - 0x0660);
  });
}

// فهرست کوتاه شناسه از پاسخ مالک: «۱۰۰۲», "1001، 1003", ["1002"], "" (همه حاضر).
// null یعنی کلید اصلاً داده نشده؛ [] یعنی فهرست صریحِ خالی.
function parseIdList(value) {
  if (value === undefined || value === null) return null;
  if (Array.isArray(value)) {
    return value.map((v) => normalizeFaDigits(v).trim()).filter(Boolean);
  }
  const text = normalizeFaDigits(value).trim();
  if (!text) return [];
  return text.split(/[،,;、\s]+|\s*و\s*/).map((t) => t.trim()).filter(Boolean);
}

function attendanceRoll(root, cls, date) {
  const students = (cls.students || []).map((raw) => {
    const id = String(raw);
    const s = findStudent(root, id);
    return { student_id: id, name: s?.name || "" };
  });
  return {
    ok: true,
    roll: true,
    class: cls.code,
    date,
    students,
    prompt:
      `حضورغیاب ${cls.name} در ${date}: ` +
      `${students.map((st) => `${st.name || "بدون نام"} (${st.student_id})`).join("، ")}. ` +
      "فقط بگویید چه کسانی غایب یا دیر بودند (مثلاً «۱۰۰۲ غایب»)؛ «همه حاضر» هم کافی است.",
  };
}

function recordAttendance(root, args, now) {
  const cls = findClass(root, args.class);
  if (!cls) return fail("unknown-class", `کلاس «${args.class}» در data/schedule/classes.json نیست.`);
  const date = args.date || today(now);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return fail("bad-date", "تاریخ باید YYYY-MM-DD باشد.");

  const enrolled = new Set((cls.students || []).map(String));

  // گام یک: پرسش فهرست کلاس (بدون نوشتن چیزی) تا مالک فقط غایبان را جواب دهد.
  if (args.roll) return attendanceRoll(root, cls, date);

  const records = Array.isArray(args.records) ? args.records : [];
  const clean = [];
  if (records.length) {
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
  } else {
    // گام دو: ثبت سریع — فقط فهرست غایبان/دیروقت‌ها؛ بقیه حاضر حساب می‌شوند.
    const absent = parseIdList(args.absent);
    const tardy = parseIdList(args.tardy);
    if (absent === null && tardy === null) {
      return fail(
        "empty-records",
        'فهرست حضورغیاب خالی است — یا records بدهید یا absent/tardy (مثلاً {"class":"MAT-7","absent":"1002"}؛ برای فهرست کلاس roll:true).'
      );
    }
    const absentSet = new Set(absent || []);
    const tardySet = new Set(tardy || []);
    for (const id of [...absentSet, ...tardySet]) {
      if (!enrolled.has(id)) return fail("not-enrolled", `دانش‌آموز ${id} در کلاس ${cls.code} ثبت‌نام نشده است.`);
    }
    const conflicting = [...absentSet].filter((id) => tardySet.has(id));
    if (conflicting.length) return fail("conflict-status", `دانش‌آموز ${conflicting.join("، ")} هم غایب و هم دیر نیست — یکی را انتخاب کنید.`);
    const reason = sanitize(args.reason);
    const excused = args.excused === true || String(args.excused).toUpperCase() === "TRUE" ? "TRUE" : "FALSE";
    const reportedBy = sanitize(args.reported_by || "owner quick");
    for (const id of enrolled) {
      const status = absentSet.has(id) ? "absent" : tardySet.has(id) ? "tardy" : "present";
      clean.push({
        student_id: id,
        date,
        status,
        reason: status === "present" ? "" : reason,
        excused: status === "present" ? "" : excused,
        reported_by: reportedBy,
      });
    }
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

// ---------- یادآوری حضورغیاب پس از پایان کلاس ----------

function parseHM(value) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(normalizeFaDigits(String(value ?? "")).trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h < 24 && min < 60 ? h * 60 + min : null;
}

// یادآوری داخل-اپ برای مالک: ~after دقیقه پس از پایان هر کلاسِ همان روز،
// فقط اگر حضورغیاب آن تاریخ ثبت نشده باشد. هر (کلاس، تاریخ) یک بار یادآوری
// می‌شود؛ خط log در log/attendance-reminders.jsonl هم یادداشت آتش است و هم
// جلوی تکرار را در تیک‌های بعدی scheduler می‌گیرد. مصرف‌کننده: تسک agent_task
// در scheduler/tasks.json (پاسخ خالی ایجنت = سکوت، چیزی برای مالک نمی‌رود).
function attendanceReminder(root, args, now) {
  const at = now ? new Date(now) : new Date();
  const date = today(now);
  const day = WEEKDAYS[new Date(`${date}T12:00:00`).getDay()];
  const after = Number(args.after_minutes) > 0 ? Number(args.after_minutes) : 10;
  const windowMin = Number(args.window_minutes) > 0 ? Number(args.window_minutes) : 30;
  const minutesNow = at.getHours() * 60 + at.getMinutes();
  const firedLog = readJsonl(root, "log/attendance-reminders.jsonl");
  const reminders = [];
  let checked = 0;
  for (const cls of loadClasses(root)) {
    if (cls.day !== day) continue;
    const endMin = parseHM(cls.end);
    if (endMin === null) continue;
    if (minutesNow < endMin + after || minutesNow >= endMin + after + windowMin) continue;
    checked += 1;
    if (fs.existsSync(abs(root, `${attendanceDir(cls)}/${date}.csv`))) continue;
    if (firedLog.some((f) => f.class === cls.code && f.date === date)) continue;
    const message =
      `یادآوری حضورغیاب: کلاس «${cls.name}» (${cls.code}) ساعت ${cls.end} تمام شده و ` +
      `حضورغیاب ${faDate(date)} هنوز ثبت نشده. برای ثبت سریع فقط غایبان/دیررس‌ها را بگویید ` +
      `(مثلاً «۱۰۰۲ غایب»)؛ برای دیدن فهرست کلاس: attendance با "roll":true.`;
    reminders.push({ class: cls.code, name: cls.name, end: cls.end, message });
    appendJsonl(root, "log/attendance-reminders.jsonl", {
      date,
      class: cls.code,
      fired_at: at.toISOString(),
      message,
    });
  }
  return {
    ok: true,
    date,
    day,
    checked,
    reminders,
    message: reminders.map((r) => r.message).join("\n"),
  };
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
// reschedule (جابه‌جایی ساعت با بررسی تداخل و پیش‌نویس اطلاع به اولیا) در
// school-admin.mjs تعریف شده و این‌جا فقط از همان یک نسخه استفاده می‌شود.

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

const ACTIONS = new Set(["report", "attendance", "attendance-reminder", "term-status", "term-check", "payment", "reschedule", "outreach", "content"]);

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
      case "attendance-reminder":
        return attendanceReminder(root, args, now);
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
