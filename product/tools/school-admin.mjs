// ابزارهای «پیکربندی دفتر» — همان منطق دامنهٔ قطعی، ولی روی تنظیمات: مخاطب و
// مجوز تماس، دانش‌آموز، کلاس/ترم. قرارداد خروجی مثل school.mjs است ({ok, code, error}،
// بدون پرتاب استثنا) تا هم CLI و هم ابزارهای تابعی CowAgent یک‌شکل مصرفشان کنند.
//
// منبع حقیقت مخاطب‌ها: data/contacts/contacts.json (شماره/شناسهٔ واقعی؛ gitignore).
// از آن به دو فایل پل «تصویر» می‌شود:
//   tools/phone-bridge/phone.config.json → allowlist (فرمت ملی 09xxxxxxxx)
//   tools/bale-bridge/bale.config.json   → allowlist (شناسهٔ عددی کاربر بله)
// و جدول شناسه‌های skills/bale-call/SKILL.md از همان بازسازی می‌شود.
//
// دو قاعدهٔ ایمنی که این ماژول هرگز نمی‌شکند:
// ۱) فقط آرایهٔ allowlist نوشته می‌شود؛ دروازه‌های dial (allow_dial/max_calls/
//    budget/announce_ai/dry_run/simulate) خوانده و دست‌نخورده تحویل داده می‌شوند،
//    و پیش از نوشتن مقایسه می‌شوند (guard). افزودن مخاطب ≠ اجازهٔ تماس واقعی.
// ۲) allowlist بازنویسی کلی نمی‌شود: فقط همان مقدار افزوده یا حذف می‌شود، پس
//    شماره‌هایی که مالک دستی اضافه کرده (شمارهٔ تست اپراتور و…) پاک نمی‌شوند.

import fs from "node:fs";
import path from "node:path";
import { normalizeIranNumber, toLatinDigits } from "../../tools/phone-bridge/src/numbers.mjs";
import { BALE_ROOT } from "./bale.mjs";
import { DEFAULT_PHONE_CONFIG, loadProductConfig } from "../config.mjs";
import {
  ROSTER_HEADER,
  WEEKDAYS,
  abs,
  appendText,
  attendanceFiles,
  fail,
  findClass,
  findStudent,
  loadClasses,
  loadTerms,
  nextId,
  pushOutreach,
  overlaps,
  readCsv,
  readJson,
  sanitize,
  today,
  writeCsv,
  writeJson,
} from "./office-store.mjs";

const CONTACTS_REL = "data/contacts/contacts.json";
const SKILL_REL = "skills/bale-call/SKILL.md";
const BLOCK_START = "<!-- GENERATED:known-ids:start -->";
const BLOCK_END = "<!-- GENERATED:known-ids:end -->";

// دروازه‌هایی که این ماژول فقط می‌خواند. اگر بعد از نوشتن فرق کرده باشند، نوشتن پس زده می‌شود.
const GUARD_KEYS = ["allow_dial", "allow_answer", "max_calls", "announce_ai", "dry_run", "simulate"];

function gatesOf(cfg) {
  const snap = {};
  for (const k of GUARD_KEYS) if (cfg[k] !== undefined) snap[k] = cfg[k];
  const budget = (cfg.aval || {}).budget_usd_per_call;
  if (budget !== undefined) snap["aval.budget_usd_per_call"] = budget;
  return snap;
}

// ---------- مسیر پیکربندی پل‌ها ----------

function gsmConfigPath(opts = {}) {
  if (opts.gsmConfigPath) return opts.gsmConfigPath;
  if (process.env.PHONE_CONFIG) return path.resolve(process.env.PHONE_CONFIG);
  try {
    return loadProductConfig().phone.configPath || DEFAULT_PHONE_CONFIG;
  } catch {
    return DEFAULT_PHONE_CONFIG;
  }
}

function baleConfigPath(opts = {}) {
  if (opts.baleConfigPath) return opts.baleConfigPath;
  if (process.env.BALE_CONFIG) return path.resolve(process.env.BALE_CONFIG);
  return path.join(BALE_ROOT, "bale.config.json");
}

// ---------- ثبت مخاطب‌ها ----------

function loadContacts(root) {
  return readJson(root, CONTACTS_REL, { contacts: [] }).contacts || [];
}

function saveContacts(root, list) {
  return writeJson(root, CONTACTS_REL, { contacts: list });
}

function nextContactId(list) {
  const max = list.reduce((m, c) => {
    const n = Number(String(c.id || "").replace(/^CT-/, ""));
    return Number.isFinite(n) && n > m ? n : m;
  }, 0);
  return `CT-${String(max + 1).padStart(3, "0")}`;
}

function cleanPhone(value) {
  if (value === undefined || value === null || String(value).trim() === "") return { ok: true, value: "" };
  const n = normalizeIranNumber(value);
  if (!n.ok) return { ok: false, reason: n.reason };
  return { ok: true, value: n.national, e164: n.e164, kind: n.kind };
}

function cleanBaleId(value) {
  if (value === undefined || value === null || String(value).trim() === "") return { ok: true, value: "" };
  const s = toLatinDigits(value).replace(/[\s\-()]/g, "");
  if (!/^\d{4,}$/.test(s)) return { ok: false, reason: "شناسهٔ بله باید دست‌کم ۴ رقم باشد (مثلاً 2006603165)" };
  return { ok: true, value: s };
}

/** شماره/شناسه‌ای که هنوز در دفتر به کسی وصل است حذف نمی‌شود (اولیا مشترک، خواهر و برادر). */
function stillReferenced(list, field, value) {
  return list.some((c) => c[field] === value && c.approved_for_calls !== false);
}

// ---------- تصویر کردن روی allowlist پل ----------

function readBridgeFile(file) {
  try {
    const text = fs.readFileSync(file, "utf8");
    return { text, json: JSON.parse(text.replace(/^\uFEFF/, "")) };
  } catch (e) {
    return { error: e.code === "ENOENT" ? "فایل پیکربندی پل پیدا نشد" : `پیکربندی پل خوانده نشد: ${e.message}`, json: null };
  }
}

function writeBridgeFile(file, json, prevText) {
  const bom = prevText && prevText.charCodeAt(0) === 0xfeff ? "\uFEFF" : "";
  fs.writeFileSync(file, bom + JSON.stringify(json, null, 2) + "\n", "utf8");
}

/**
 * یک مقدار را به allowlist یک پل اضافه یا از آن حذف می‌کند.
 * kind: "gsm" (شمارهٔ ملی) | "bale" (شناسهٔ عددی کاربر)
 */
function syncAllowlist(kind, value, mode, opts, at) {
  const file = kind === "bale" ? baleConfigPath(opts) : gsmConfigPath(opts);
  const envVar = kind === "bale" ? "BALE_ALLOWLIST" : "PHONE_ALLOWLIST";
  const out = { kind, file, added: [], removed: [], already_present: [], not_present: [] };
  if (!value) return { ok: true, ...out, skipped: "no-value" };

  const read = readBridgeFile(file);
  if (read.error) return { ok: false, code: "config-unreadable", error: read.error, ...out };

  const cfg = read.json || {};
  const beforeGates = gatesOf(cfg);
  const current = Array.isArray(cfg.allowlist) ? cfg.allowlist.slice() : [];
  const norm = (v) => (kind === "gsm" ? (normalizeIranNumber(v).ok ? normalizeIranNumber(v).national : String(v).trim()) : toLatinDigits(v));
  const here = current.some((e) => norm(e) === value);

  let nextList = current;
  if (mode === "add") {
    if (here) out.already_present.push(value);
    else nextList = [...current, value];
  } else {
    nextList = current.filter((e) => norm(e) !== value);
    if (nextList.length === current.length) out.not_present.push(value);
  }
  const changed = JSON.stringify(nextList) !== JSON.stringify(current);
  if (!changed && cfg._allowlist_sync) {
    out.unchanged = true;
    return { ok: true, ...out };
  }

  cfg.allowlist = nextList;
  cfg._allowlist_sync = { source: CONTACTS_REL, at, by: "school-admin" };
  if (JSON.stringify(gatesOf(cfg)) !== JSON.stringify(beforeGates)) {
    return { ok: false, code: "gate-changed", error: "تغییر رد شده: مقدار دروازهٔ تماس عوض شده بود.", ...out };
  }
  try {
    writeBridgeFile(file, cfg, read.text);
  } catch (e) {
    return { ok: false, code: "config-unwritable", error: `نوشتن ${path.basename(file)} نشد: ${e.message}`, ...out };
  }
  if (changed) (mode === "add" ? out.added : out.removed).push(value);
  out.gates = gatesOf(cfg);
  if (process.env[envVar]) out.env_shadowed = `${envVar} روی این فرایند ست است؛ فایل خوانده نمی‌شود.`;
  return { ok: true, ...out };
}

// ---------- جدول شناسه‌های skill ----------

function renderKnownIds(list) {
  const rows = list.filter((c) => c.bale_id || c.phone);
  if (!rows.length) return "| — | — | — |\n| (هنوز مخاطبی در دفتر ثبت نشده) | | |";
  const head = "| شخص | Bale user_id | تلفن |";
  const lines = rows.map((c) => {
    const who = [c.name, c.relationship].filter(Boolean).join(" — ");
    const why = c.approved_for_calls === false ? " (بدون مجوز تماس)" : "";
    return `| ${who}${why} | ${c.bale_id ? `\`${c.bale_id}\`` : "—"} | ${c.phone || "—"} |`;
  });
  return [head, "|---|---|---|", ...lines].join("\n");
}

function syncSkillTable(root, list) {
  const rel = SKILL_REL;
  const text = (() => {
    try {
      return fs.readFileSync(abs(root, rel), "utf8");
    } catch {
      return "";
    }
  })();
  if (!text) return { updated: false, reason: "SKILL.md پیدا نشد" };
  const i = text.indexOf(BLOCK_START);
  const j = text.indexOf(BLOCK_END);
  if (i < 0 || j < 0 || j < i) return { updated: false, reason: "بلوک GENERATION ندارد (دست‌نویس می‌ماند)" };
  const body = `\n${renderKnownIds(list)}\n`;
  const next = text.slice(0, i + BLOCK_START.length) + body + text.slice(j);
  if (next === text) return { updated: false, reason: "بدون تغییر" };
  fs.writeFileSync(abs(root, rel), next, "utf8");
  return { updated: true, file: rel };
}

// ---------- audit ----------

function audit(root, date, line) {
  const rel = `log/allowlist-changes-${date}.md`;
  try {
    if (!fs.existsSync(abs(root, rel))) appendText(root, rel, `# تغییرات دفترچهٔ تماس (${date})\n\n`);
  } catch {
    /* اولین خط خود فایل را می‌سازد */
  }
  appendText(root, rel, line);
  return rel;
}

// ---------- مخاطب‌ها ----------

function contactList(root, opts = {}) {
  const list = loadContacts(root);
  const gsm = readBridgeFile(gsmConfigPath(opts));
  const bale = readBridgeFile(baleConfigPath(opts));
  const inList = (r, v) => v && Array.isArray(r.json?.allowlist) && r.json.allowlist.some((e) => toLatinDigits(e) === v);
  return {
    ok: true,
    count: list.length,
    contacts: list.map((c) => ({ ...c, in_gsm_allowlist: inList(gsm, c.phone), in_bale_allowlist: inList(bale, c.bale_id) })),
    gates: { gsm: gsm.error ? gsm.error : gatesOf(gsm.json || {}), bale: bale.error ? bale.error : gatesOf(bale.json || {}) },
    note: "افزودن مخاطب فقط عضویت در allowlist است؛ هر تماس واقعی همچنان به دستور صریح مالک و دروازهٔ dial نیاز دارد.",
  };
}

function allowlistStatus(root, opts) {
  const list = loadContacts(root);
  const one = (label, file, envVar, kind, values) => {
    const r = readBridgeFile(file);
    if (r.error) return { label, file, error: r.error };
    const entries = (r.json.allowlist || []).map((v) => toLatinDigits(v));
    const owners = (v) => list.filter((c) => (kind === "gsm" ? c.phone : c.bale_id) === v).map((c) => c.name || c.id);
    const registry = list.filter((c) => c.approved_for_calls !== false).map((c) => (kind === "gsm" ? c.phone : c.bale_id)).filter(Boolean);
    return {
      label,
      file,
      allowlist: r.json.allowlist || [],
      entries_detail: entries.map((v) => ({ value: v, contact: owners(v), orphan: !owners(v).length })),
      not_in_allowlist: registry.filter((v) => !entries.includes(v)),
      orphan_entries: entries.filter((v) => !owners(v).length),
      gates: gatesOf(r.json),
      env_shadowed: process.env[envVar] ? `${envVar} ست است — فایل اثر ندارد` : null,
      values,
    };
  };
  return {
    ok: true,
    contacts: list.length,
    gsm: one("تماس GSM (شمارهٔ تلفن)", gsmConfigPath(opts), "PHONE_ALLOWLIST", "gsm", list.map((c) => c.phone).filter(Boolean)),
    bale: one("تماس بله (شناسهٔ کاربر)", baleConfigPath(opts), "BALE_ALLOWLIST", "bale", list.map((c) => c.bale_id).filter(Boolean)),
    restart_required: "سرویس پاسخ‌گوی بله allowlist را هنگام شروع بارگذاری می‌کند؛ برای دیدن تغییرات answerer را دوباره بالا بیاورید.",
  };
}

function contactAdd(root, args, opts, now) {
  const date = today(now);
  const by = String(args.confirmed_by || "").trim();
  if (!by) {
    return fail("confirmation-required", "افزودن مخاطبِ مجاز-to-تماس فقط با دستور صریح مالک: confirmed_by (نام مالک در همین گفت‌وگو) را بدهید.");
  }
  const name = sanitize(args.name);
  if (!name) return fail("missing-name", "نام مخاطب لازم است.");
  const phone = cleanPhone(args.phone);
  if (!phone.ok) return fail("bad-phone", `شمارهٔ تلفن معتبر نیست: ${phone.reason}`);
  const bale = cleanBaleId(args.bale_id);
  if (!bale.ok) return fail("bad-bale-id", bale.reason);
  if (!phone.value && !bale.value) return fail("missing-destination", "حداقل یکی از phone یا bale_id لازم است.");

  const forCalls = args.for_calls !== false && args.for_calls !== "false";
  const list = loadContacts(root);
  let contact = list.find(
    (c) => (phone.value && c.phone === phone.value) || (bale.value && c.bale_id === bale.value)
  );
  const merged = Boolean(contact);
  if (!contact) {
    contact = { id: nextContactId(list) };
    list.push(contact);
  }
  Object.assign(contact, {
    name: name || contact.name,
    relationship: sanitize(args.relationship) || contact.relationship || "",
    phone: phone.value || contact.phone || "",
    bale_id: bale.value || contact.bale_id || "",
    note: sanitize(args.note) || contact.note || "",
    approved_for_calls: forCalls,
    approved_by: by,
    approved_on: date,
  });
  if (args.student_id) {
    const id = String(args.student_id);
    if (!findStudent(root, id)) return fail("unknown-student", `دانش‌آموز ${id} در roster نیست.`);
    contact.student_ids = Array.from(new Set([...(contact.student_ids || []), id]));
  }
  saveContacts(root, list);

  const projections = [];
  if (forCalls && phone.value) projections.push(syncAllowlist("gsm", phone.value, "add", opts, new Date().toISOString()));
  if (forCalls && bale.value) projections.push(syncAllowlist("bale", bale.value, "add", opts, new Date().toISOString()));

  // اگر مقدار پیش از این (دستی، بی‌صاحب) در allowlist بود، «صاحب‌دار» می‌شود. موقع
  // لغو باید گفتیم که این عضویت ریشه‌اش بیرون دفترچه بود تا مالک بداند چه برمی‌گردد.
  if (forCalls) {
    const others = (field, value) => list.some((c) => c !== contact && c[field] === value && c.approved_for_calls !== false);
    const adopted = (kind) => (projections.find((p) => p.kind === kind) || {}).already_present?.length > 0 && !others(kind === "gsm" ? "phone" : "bale_id", kind === "gsm" ? phone.value : bale.value);
    if (adopted("gsm")) contact.preexisting_gsm = true;
    if (adopted("bale")) contact.preexisting_bale = true;
    if (contact.preexisting_gsm || contact.preexisting_bale) saveContacts(root, list);
  }

  const table = syncSkillTable(root, loadContacts(root));
  const logFile = audit(
    root,
    date,
    `- ${new Date().toISOString()} | افزودن/به‌روزرسانی مخاطب ${contact.id} «${contact.name}» (تأیید: ${by}) | GSM: ${contact.phone || "—"} | بله: ${contact.bale_id || "—"} | ${forCalls ? "در allowlist" : "بدون مجوز تماس"}\n`
  );
  const failed = projections.filter((p) => !p.ok);
  if (failed.length) {
    // پروندهٔ دفتر ثبت می‌ماند (منبع حقیقت) و فقط تصویرکردن به پل شکست خورد؛
    // اجرای دوبارهٔ همان دستور مجاز است (idempotent) پس نیازی به عقب‌زدن نیست.
    return fail(
      "projection-failed",
      `مخاطب ${contact.id} در دفتر ثبت شد ولی allowlist پل به‌روز نشد: ${failed.map((f) => f.error).join(" / ")}. بعد از رفع مشکل، contact-add را دوباره اجرا کنید تا مجدداً تصویر شود.`,
      { id: contact.id, contact, projections, partial: true }
    );
  }
  const warnings = [];
  if (contact.preexisting_gsm || contact.preexisting_bale) {
    const which = [contact.preexisting_gsm && "GSM", contact.preexisting_bale && "بله"].filter(Boolean).join(" و ");
    warnings.push(`این مقدار پیش از دفترچه دستی در allowlist (${which}) بود؛ از این پس دفترچه صاحبش است و contact-remove آن را برمی‌دارد.`);
  }
  for (const p of projections) if (p.env_shadowed) warnings.push(p.env_shadowed);
  for (const p of projections) if (p.already_present.length) warnings.push(`${p.kind}: ${p.already_present.join(", ")} از قبل در allowlist بود.`);
  if (args.student_id) {
    const st = findStudent(root, args.student_id);
    if (st && st.guardian_phone && st.guardian_phone !== contact.phone) {
      warnings.push(`شمارهٔ ولیِ ${args.student_id} در roster (${st.guardian_phone}) با این مخاطب فرق دارد.`);
    }
    if (st && st.allow_contact !== "TRUE") {
      warnings.push(`allow_contact دانش‌آموز ${args.student_id} هنوز FALSE است؛ صف اطلاع‌رسانی جدا از allowlist همین را هم بررسی می‌کند.`);
    }
  }
  return {
    ok: true,
    id: contact.id,
    merged,
    contact,
    projections,
    skill_table: table,
    audit: logFile,
    restart_required: forCalls ? "اگر سرویس پاسخ‌گوی بله بالا باشد، allowlist جدید را تا راه‌اندازی مجدد نمی‌بیند." : null,
    warnings,
    note: "عضویت در allowlist به‌خودی‌خود اجازهٔ تماس نیست؛ هر تماس واقعی دستور تازهٔ مالک + دروازهٔ dial می‌خواهد.",
  };
}

function contactRemove(root, args, opts, now) {
  const date = today(now);
  const by = String(args.confirmed_by || "").trim();
  if (!by) return fail("confirmation-required", "حذف مجوز تماس فقط با دستور صریح مالک: confirmed_by لازم است.");
  const key = String(args.id || args.name || "").trim();
  if (!key) return fail("missing-id", "id (مثلاً CT-001) یا نام مخاطب را بدهید.");
  const list = loadContacts(root);
  const contact = list.find((c) => c.id === key || c.name === key);
  if (!contact) return fail("unknown-contact", `مخاطب «${key}» در ${CONTACTS_REL} نیست.`);

  const rest = list.filter((c) => c !== contact);
  const dropPhone = contact.phone && !stillReferenced(rest, "phone", contact.phone);
  const dropBale = contact.bale_id && !stillReferenced(rest, "bale_id", contact.bale_id);
  const removedIndex = list.indexOf(contact);
  rest.push({ ...contact, approved_for_calls: false, approved_by: by, approved_on: date, note: `${contact.note} | حذف‌شده ${date}`.trim() });
  saveContacts(root, rest);

  const projections = [];
  if (dropPhone) projections.push(syncAllowlist("gsm", contact.phone, "remove", opts, new Date().toISOString()));
  if (dropBale) projections.push(syncAllowlist("bale", contact.bale_id, "remove", opts, new Date().toISOString()));
  const table = syncSkillTable(root, loadContacts(root));
  const logFile = audit(
    root,
    date,
    `- ${new Date().toISOString()} | لغو مجوز تماس ${contact.id} «${contact.name}» (تأیید: ${by}) | GSM: ${dropPhone ? `حذف ${contact.phone}` : "باقی (مشترک)"} | بله: ${dropBale ? `حذف ${contact.bale_id}` : "باقی (مشترک)"}\n`
  );
  return {
    ok: true,
    id: contact.id,
    removed_from_allowlist: { gsm: dropPhone ? contact.phone : null, bale: dropBale ? contact.bale_id : null },
    revoked_preexisting: { gsm: Boolean(contact.preexisting_gsm), bale: Boolean(contact.preexisting_bale) },
    kept_shared: { gsm: dropPhone ? null : contact.phone || null, bale: dropBale ? null : contact.bale_id || null },
    projections,
    skill_table: table,
    audit: logFile,
    removed_index: removedIndex,
    restart_required: "مهم: سرویس پاسخ‌گوی بله اجازهٔ قبلی را در حافظه دارد — تا answerer دوباره بالا نیاید ممکن است به همین شناسه زنگ بزند یا پاسخ دهد.",
    note: "پروندهٔ مخاطب برای تاریخچه نگه داشته شد و فقط approved_for_calls=false شد. حذف کامل از CSV/JSON با درخواست صریح مالک.",
  };
}

// ---------- دانش‌آموز ----------

function nextStudentId(rows) {
  const max = rows.reduce((m, r) => {
    const n = Number(String(r.student_id || "").match(/\d+/)?.[0] || "");
    return Number.isFinite(n) && n > m ? n : m;
  }, 1000);
  return String(max + 1);
}

/** ستون classes پروندهٔ roster همیشه از classes.json بازمحاسبه می‌شود (منبع one_truth). */
function syncRosterClasses(root, studentIds) {
  const roster = readCsv(root, "data/roster/students.csv");
  if (!roster.rows.length) return 0;
  const classes = loadClasses(root);
  let changed = 0;
  for (const row of roster.rows) {
    if (studentIds && !studentIds.includes(String(row.student_id))) continue;
    const codes = classes.filter((c) => (c.students || []).map(String).includes(String(row.student_id))).map((c) => c.code);
    const value = codes.join(";");
    if (value !== (row.classes || "")) {
      row.classes = value;
      changed++;
    }
  }
  if (changed) writeCsv(root, "data/roster/students.csv", roster.header.length ? roster.header : ROSTER_HEADER.split(","), roster.rows);
  return changed;
}

function studentAdd(root, args, now) {
  const date = today(now);
  const name = sanitize(args.name);
  if (!name) return fail("missing-name", "نام دانش‌آموز لازم است.");
  const roster = readCsv(root, "data/roster/students.csv");
  const header = roster.header.length ? roster.header : ROSTER_HEADER.split(",");
  const rows = roster.rows;
  const id = String(args.student_id || nextStudentId(rows)).trim();
  if (!id) return fail("bad-student-id", "شناسهٔ دانش‌آموز نامعتبر است.");
  if (rows.some((r) => r.student_id === id)) return fail("duplicate-student", `دانش‌آموز ${id} از قبل در roster هست.`);
  const phone = cleanPhone(args.guardian_phone);
  if (!phone.ok) return fail("bad-phone", `شمارهٔ ولی معتبر نیست: ${phone.reason}`);
  const guardian = sanitize(args.guardian_name);
  if (!guardian) return fail("missing-guardian", "نام ولی لازم است (ملاک احراز هویت در تماس).");
  const dob = String(args.dob || "").trim();
  if (dob && !/^\d{4}-\d{2}-\d{2}$/.test(dob)) return fail("bad-dob", "تاریخ تولد باید YYYY-MM-DD باشد.");
  const allow = args.allow_contact === true || String(args.allow_contact).toUpperCase() === "TRUE";

  const row = {
    student_id: id,
    name,
    guardian_name: guardian,
    guardian_phone: phone.value,
    dob,
    classes: "",
    allow_contact: allow ? "TRUE" : "FALSE",
    notes: sanitize(args.notes) || "ثبت‌شده با ابزار پیکربندی",
  };
  writeCsv(root, "data/roster/students.csv", header, [...rows, row]);
  appendText(root, `log/roster-changes-${date}.md`, `- ${date}: افزودن دانش‌آموز ${id} (${name}) — ولی: ${guardian}${phone.value ? ` ${phone.value}` : ""} — مجوز تماس: ${row.allow_contact}\n`);

  const enrolled = [];
  const wanted = Array.isArray(args.classes) ? args.classes : String(args.classes || "").split(/[;،]/).map((s) => s.trim()).filter(Boolean);
  for (const code of wanted) {
    const r = studentEnroll(root, { student_id: id, class: code, op: "add" }, now);
    if (r.ok) enrolled.push(code);
    else return { ...r, student_id: id, enrolled, error: `${r.error} (کلاس ${code} از درخواست ثبت‌نام)` };
  }
  if (!enrolled.length) syncRosterClasses(root, [id]);
  return { ok: true, student_id: id, row, enrolled, allow_contact: row.allow_contact, file: "data/roster/students.csv", note: allow ? "" : "allow_contact پیش‌فرض FALSE است؛ برای تماس با ولی جداگانه مجوز بدهید." };
}

function studentUpdate(root, args, opts, now) {
  const date = today(now);
  const id = String(args.student_id || "").trim();
  const roster = readCsv(root, "data/roster/students.csv");
  const row = roster.rows.find((r) => r.student_id === id);
  if (!row) return fail("unknown-student", `دانش‌آموز ${id} در roster نیست.`);

  const fields = args.fields && typeof args.fields === "object" ? args.fields : args;
  const patch = {};
  for (const k of ["name", "guardian_name", "notes"]) {
    if (fields[k] !== undefined) {
      const v = sanitize(fields[k]);
      if (k !== "notes" && !v) return fail("empty-field", `«${k}» نمی‌تواند خالی باشد.`);
      patch[k] = v;
    }
  }
  if (fields.dob !== undefined) {
    const dob = String(fields.dob).trim();
    if (dob && !/^\d{4}-\d{2}-\d{2}$/.test(dob)) return fail("bad-dob", "تاریخ تولد باید YYYY-MM-DD باشد.");
    patch.dob = dob;
  }
  let phoneWarn = null;
  if (fields.guardian_phone !== undefined) {
    const p = cleanPhone(fields.guardian_phone);
    if (!p.ok) return fail("bad-phone", `شمارهٔ ولی معتبر نیست: ${p.reason}`);
    if (row.guardian_phone && p.value && p.value !== row.guardian_phone) phoneWarn = `شماره از ${row.guardian_phone} به ${p.value} عوض شد — شمارهٔ قبلی هنوز در allowlist پل است (با contact-remove لغو شود).`;
    patch.guardian_phone = p.value;
  }
  let consentChanged = null;
  if (fields.allow_contact !== undefined) {
    const next = fields.allow_contact === true || String(fields.allow_contact).toUpperCase() === "TRUE";
    const prev = String(row.allow_contact).toUpperCase() === "TRUE";
    if (next !== prev) {
      const by = String(args.confirmed_by || fields.confirmed_by || "").trim();
      if (!by) return fail("confirmation-required", "تغییر مجوز تماس (allow_contact) فقط با دستور صریح مالک: confirmed_by لازم است.");
      consentChanged = { from: prev, to: next, confirmed_by: by };
      patch.allow_contact = next ? "TRUE" : "FALSE";
    }
  }
  if (!Object.keys(patch).length) return fail("no-fields", "هیچ فیلدی برای تغییر داده نشد.");

  Object.assign(row, patch);
  writeCsv(root, "data/roster/students.csv", roster.header.length ? roster.header : ROSTER_HEADER.split(","), roster.rows);
  appendText(root, `log/roster-changes-${date}.md`, `- ${date}: ویرایش ${id} — ${Object.entries(patch).map(([k, v]) => `${k}=${v}`).join("، ")}${consentChanged ? ` (تأیید: ${consentChanged.confirmed_by})` : ""}\n`);

  const warnings = [];
  if (phoneWarn) warnings.push(phoneWarn);
  if (consentChanged) {
    const gsm = readBridgeFile(gsmConfigPath(opts));
    const listed = Array.isArray(gsm.json?.allowlist) && gsm.json.allowlist.some((e) => normalizeIranNumber(e).ok && normalizeIranNumber(e).national === (patch.guardian_phone || row.guardian_phone));
    warnings.push(
      consentChanged.to
        ? `allow_contact=TRUE شد.${listed ? " شماره در allowlist پل هست." : " شماره هنوز در allowlist پل نیست — برای تماس واقعی مخاطب را با contact-add ثبت کنید."}`
        : "allow_contact=FALSE شد: صف اطلاع‌رسانی این شماره را تماس نمی‌گیرد، ولی عضویت در allowlist پل را خودکار لغو نمی‌کند (برای لغو، contact-remove)."
    );
  }
  return { ok: true, student_id: id, row, consent_changed: consentChanged, warnings, file: "data/roster/students.csv" };
}

function studentEnroll(root, args, now) {
  const date = today(now);
  const id = String(args.student_id || "").trim();
  const code = String(args.class || "").trim();
  const op = args.op === "remove" ? "remove" : "add";
  const student = findStudent(root, id);
  if (!student) return fail("unknown-student", `دانش‌آموز ${id} در roster نیست.`);
  const classes = loadClasses(root);
  const cls = classes.find((c) => c.code === code);
  if (!cls) return fail("unknown-class", `کلاس «${code}» در data/schedule/classes.json نیست.`);
  const students = (cls.students || []).map(String);
  const has = students.includes(id);
  if (op === "add") {
    if (has) return { ok: true, already: true, student_id: id, class: code, students };
    const cap = Number(cls.capacity);
    if (Number.isFinite(cap) && cap > 0 && students.length >= cap) {
      return fail("class-full", `کلاس ${code} پر است (${students.length}/${cap}).`);
    }
    cls.students = [...students, id];
  } else if (!has) {
    return { ok: true, already: true, student_id: id, class: code, students };
  } else {
    cls.students = students.filter((s) => s !== id);
  }
  writeJson(root, "data/schedule/classes.json", { classes });
  syncRosterClasses(root, [id]);
  appendText(root, `log/schedule-changes-${date}.md`, `- ${date}: ${op === "add" ? "ثبت‌نام" : "خروج"} ${id} (${student.name}) ${op === "add" ? "در" : "از"} کلاس ${code} (${cls.name}) — حاضران: ${cls.students.length}${cls.capacity ? `/${cls.capacity}` : ""}\n`);
  return { ok: true, student_id: id, class: code, op, enrolled: op === "add" ? !has : has, students: cls.students };
}

// ---------- کلاس و ترم ----------

function validateClassShape(c, root, self) {
  if (!WEEKDAYS.includes(c.day)) return fail("bad-day", `روز «${c.day}» نامعتبر است (${WEEKDAYS.join(" | ")}).`);
  if (!/^\d{2}:\d{2}$/.test(c.start) || !/^\d{2}:\d{2}$/.test(c.end) || c.start >= c.end) {
    return fail("bad-time", "ساعت باید HH:MM و شروع قبل از پایان باشد.");
  }
  const cap = Number(c.capacity);
  if (!Number.isInteger(cap) || cap <= 0) return fail("bad-capacity", "ظرفیت باید عدد صحیح مثبت باشد.");
  const enrolled = (c.students || []).length;
  if (enrolled > cap) return fail("over-capacity", `دانش‌آموزان (${enrolled}) از ظرفیت (${cap}) بیشترند.`);
  const conflict = loadClasses(root).filter(
    (other) =>
      other.code !== (self || c).code &&
      other.day === c.day &&
      overlaps(c.start, c.end, other.start, other.end) &&
      ((c.teacher && other.teacher === c.teacher) || (other.students || []).some((s) => (c.students || []).map(String).includes(String(s))))
  );
  if (conflict.length) {
    return fail("conflict", "تداخل برنامه: معلم یا دانش‌آموز مشترک در همان روز و ساعت.", {
      conflicts: conflict.map((x) => ({ code: x.code, teacher: x.teacher, day: x.day, start: x.start, end: x.end })),
    });
  }
  return null;
}

function classAdd(root, args, now) {
  const date = today(now);
  const code = String(args.code || "").trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9-]{1,11}$/.test(code)) return fail("bad-code", "کد کلاس باید ۲ تا ۱۲ حرف/عدد لاتین (با -) باشد، مثل MAT-7.");
  const name = sanitize(args.name);
  if (!name) return fail("missing-name", "نام کلاس لازم است.");
  const classes = loadClasses(root);
  if (classes.some((c) => c.code === code)) return fail("duplicate-class", `کلاس ${code} از قبل هست؛ برای تغییر، update_class.`);
  const teacher = sanitize(args.teacher);
  if (!teacher) return fail("missing-teacher", "نام معلم لازم است (ملاک تشخیص تداخل).");
  const students = Array.from(new Set((Array.isArray(args.students) ? args.students : []).map(String)));
  const unknown = students.filter((s) => !findStudent(root, s));
  if (unknown.length) return fail("unknown-students", `این شناسه‌ها در roster نیستند: ${unknown.join(", ")}`);
  const term = String(args.term || "").trim();
  if (term && !loadTerms(root).some((t) => t.code === term)) return fail("unknown-term", `ترم «${term}» در data/terms/terms.json نیست.`);
  const cls = { code, name, teacher, day: args.day, start: args.start, end: args.end, capacity: Number(args.capacity ?? 12), students, term };
  const bad = validateClassShape(cls, root, cls);
  if (bad) return bad;

  classes.push(cls);
  writeJson(root, "data/schedule/classes.json", { classes });
  if (students.length) syncRosterClasses(root, students);
  appendText(root, `log/schedule-changes-${date}.md`, `- ${date}: ساخت کلاس ${code} (${name}) — ${teacher}، ${cls.day} ${cls.start}-${cls.end}، ظرفیت ${cls.capacity}، ثبت‌نام: ${students.join("، ") || "—"}${term ? `، ترم ${term}` : ""}\n`);
  return { ok: true, class: cls, enrolled: students.length, file: "data/schedule/classes.json" };
}

function classUpdate(root, args, now) {
  const date = today(now);
  const code = String(args.class || args.code || "").trim();
  const classes = loadClasses(root);
  const cls = classes.find((c) => c.code === code);
  if (!cls) return fail("unknown-class", `کلاس «${code}» نیست.`);
  const next = { ...cls };
  for (const k of ["name", "teacher"]) if (args[k] !== undefined) {
    const v = sanitize(args[k]);
    if (!v) return fail("empty-field", `«${k}» نمی‌تواند خالی باشد.`);
    next[k] = v;
  }
  for (const k of ["day", "start", "end"]) if (args[k] !== undefined) next[k] = args[k];
  if (args.capacity !== undefined) next.capacity = Number(args.capacity);
  if (args.term !== undefined) {
    const term = String(args.term).trim();
    if (term && !loadTerms(root).some((t) => t.code === term)) return fail("unknown-term", `ترم «${term}» نیست.`);
    next.term = term;
  }
  const bad = validateClassShape(next, root, cls);
  if (bad) return bad;
  const old = { day: cls.day, start: cls.start, end: cls.end, capacity: cls.capacity, teacher: cls.teacher, name: cls.name };
  Object.assign(cls, next);
  writeJson(root, "data/schedule/classes.json", { classes });
  appendText(root, `log/schedule-changes-${date}.md`, `- ${date}: ویرایش کلاس ${code}: ${Object.entries(next).filter(([k, v]) => old[k] !== undefined && old[k] !== v).map(([k, v]) => `${k}: ${old[k]}→${v}`).join("، ")}\n`);
  return { ok: true, class: cls, old, file: "data/schedule/classes.json" };
}

function classRemove(root, args, opts, now) {
  const date = today(now);
  const by = String(args.confirmed_by || "").trim();
  if (!by) return fail("confirmation-required", "حذف کلاس فقط با دستور صریح مالک: confirmed_by لازم است.");
  const code = String(args.class || args.code || "").trim();
  const classes = loadClasses(root);
  const cls = classes.find((c) => c.code === code);
  if (!cls) return fail("unknown-class", `کلاس «${code}» نیست.`);
  const files = attendanceFiles(root, cls);
  if (files.length && args.force !== true) {
    return fail("has-attendance", `کلاس ${code} پیشینهٔ حضورغیاب دارد (${files.length} جلسه)؛ برای بایگانی، ترم را ببندید نه کلاس را. حذف با force=true ممکن است.`);
  }
  const students = (cls.students || []).map(String);
  const rest = classes.filter((c) => c.code !== code);
  writeJson(root, "data/schedule/classes.json", { classes: rest });
  syncRosterClasses(root, students);
  appendText(root, `log/schedule-changes-${date}.md`, `- ${date}: حذف کلاس ${code} (${cls.name}) با تأیید ${by} — دانش‌آموزان آزادشده: ${students.join("، ") || "—"}\n`);
  return { ok: true, removed: code, freed_students: students, attendance_files_kept: files, confirmed_by: by };
}

function termAdd(root, args, now) {
  const date = today(now);
  const code = String(args.code || "").trim();
  if (!code) return fail("missing-code", "کد ترم لازم است (مثلاً 1404-zemestan).");
  const terms = readJson(root, "data/terms/terms.json", { terms: [] }).terms || [];
  if (terms.some((t) => t.code === code)) return fail("duplicate-term", `ترم ${code} از قبل هست.`);
  const name = sanitize(args.name);
  if (!name) return fail("missing-name", "نام ترم لازم است.");
  const cls = findClass(root, String(args.class || "").trim());
  if (!cls) return fail("unknown-class", `کلاس «${args.class}» نیست — اول کلاس را بسازید.`);
  const sessions = Number(args.sessions);
  if (!Number.isInteger(sessions) || sessions <= 0) return fail("bad-sessions", "تعداد جلسه باید عدد صحیح مثبت باشد (مثلاً ۱۳).");
  const tuition = Number(args.tuition);
  if (!Number.isFinite(tuition) || tuition < 0) return fail("bad-tuition", "شهریه باید عدد باشد.");
  const start = String(args.start_date || date).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return fail("bad-date", "تاریخ شروع باید YYYY-MM-DD باشد.");
  const term = { code, name, class: cls.code, sessions, tuition, start_date: start, status: "active" };
  terms.push(term);
  writeJson(root, "data/terms/terms.json", { terms });
  appendText(root, `log/schedule-changes-${date}.md`, `- ${date}: ساخت ترم ${code} (${name}) برای ${cls.code} — ${sessions} جلسه، شهریه ${tuition.toLocaleString("fa-IR")} تومان، شروع ${start}\n`);
  return { ok: true, term, note: `ماشهٔ پایان ترم: با رسیدن جلساتِ برگزارشده به ${sessions}، صورتحساب و پیش‌نویس اطلاع به ولی خودکار ساخته می‌شود.` };
}

// ---------- جابه‌جایی ساعت (همان نسخهٔ قبلی school.mjs) ----------

export function reschedule(root, args, now) {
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

// ---------- dispatch ----------

export const ADMIN_ACTIONS = new Set([
  "contact-list",
  "contact-add",
  "contact-remove",
  "allowlist-status",
  "student-add",
  "student-update",
  "student-enroll",
  "class-add",
  "class-update",
  "class-remove",
  "class-set-time",
  "term-add",
]);

/**
 * اجرای یک عملیات پیکربندی. opts: {root, now, gsmConfigPath, baleConfigPath}.
 * هیچ استثنایی بیرون نمی‌رود؛ خطاها {ok:false, code, error} هستند.
 */
export async function adminAction(action, args = {}, opts = {}) {
  const root = opts.root;
  if (!root) return fail("no-root", "ریشهٔ دفتر (root) داده نشده است.");
  if (!ADMIN_ACTIONS.has(action)) return fail("unknown-action", `عملیات پیکربندی «${action}» نامعتبر است.`, { actions: [...ADMIN_ACTIONS] });
  const now = opts.now;
  try {
    switch (action) {
      case "contact-list":
        return contactList(root, opts);
      case "allowlist-status":
        return allowlistStatus(root, opts);
      case "contact-add":
        return contactAdd(root, args, opts, now);
      case "contact-remove":
        return contactRemove(root, args, opts, now);
      case "student-add":
        return studentAdd(root, args, now);
      case "student-update":
        return studentUpdate(root, args, opts, now);
      case "student-enroll":
        return studentEnroll(root, args, now);
      case "class-add":
        return classAdd(root, args, now);
      case "class-update":
        return classUpdate(root, args, now);
      case "class-remove":
        return classRemove(root, args, opts, now);
      case "class-set-time":
        return reschedule(root, { class: args.class, day: args.day, start: args.start, end: args.end }, now);
      case "term-add":
        return termAdd(root, args, now);
      default:
        return fail("unknown-action", String(action));
    }
  } catch (e) {
    return fail("admin-error", String(e.message || e));
  }
}
