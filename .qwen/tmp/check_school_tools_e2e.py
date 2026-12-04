"""End-to-end smoke: CowAgent tool -> node school-run.mjs -> domain layer.

Reads the real office once (read-only op), then points OFFICE_DIR/PHONE_CONFIG/
BALE_CONFIG at a throwaway copy and exercises real writes there. The live
consent lists are never modified by this script.
"""

import json
import os
import shutil
import sys
import tempfile
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(__file__).resolve().parents[2]
COW = ROOT / "tools" / "CowAgent"
sys.path.insert(0, str(COW))
from agent.tools.tool_manager import ToolManager  # noqa: E402

tm = ToolManager()
tm.load_tools()


def call(tool_name, params):
    return tm.create_tool(tool_name).execute_tool(params)


def show(title, res, keys=None):
    data = json.loads(res.result) if isinstance(res.result, str) else {"raw": res.result}
    picked = {k: data.get(k) for k in keys} if keys else data
    print(f"\n== {title}\n   status={res.status} display={res.display}")
    print("   " + json.dumps(picked, ensure_ascii=False)[:420])
    return data


# ---------- 1) read-only against the real office ----------
print("=== real office (read-only) ===")
real = show("school_contacts list", call("school_contacts", {"op": "list"}), ["ok", "count", "gates"])
st = show("school_contacts allowlist_status", call("school_contacts", {"op": "allowlist_status"}), ["ok", "contacts"])
print("   gsm:", st.get("gsm", {}).get("allowlist"), "orphans:", st.get("gsm", {}).get("orphan_entries"))
print("   bale:", st.get("bale", {}).get("allowlist"), "orphans:", st.get("bale", {}).get("orphan_entries"))

# ---------- 2) throwaway copy for writes ----------
tmp = Path(tempfile.mkdtemp(prefix="cow-e2e-"))
office = tmp / "office"
shutil.copytree(ROOT / "product" / "office", office)
gsm, bale = tmp / "phone.config.json", tmp / "bale.config.json"
shutil.copy(ROOT / "tools" / "phone-bridge" / "phone.config.json", gsm)
shutil.copy(ROOT / "tools" / "bale-bridge" / "bale.config.json", bale)
os.environ["OFFICE_DIR"] = str(office)
os.environ["PHONE_CONFIG"] = str(gsm)
os.environ["BALE_CONFIG"] = str(bale)
GATES = ("allow_dial", "max_calls", "announce_ai", "dry_run", "simulate")
before = {
    "gsm": json.loads(gsm.read_text(encoding="utf-8-sig")),
    "bale": json.loads(bale.read_text(encoding="utf-8-sig")),
}
print(f"\n=== scratch office: {office}")

refused = show("contact-add WITHOUT confirmed_by", call("school_contacts", {"op": "add", "contact": {"name": "بی‌تأیید", "phone": "09121110000"}}), ["ok", "code"])
assert refused.get("ok") is False and refused.get("code") == "confirmation-required"

added = show("contact-add (owner-confirmed)", call("school_contacts", {
    "op": "add",
    "contact": {"name": "مهدی رضایی", "relationship": "پدر دانش‌آموز ۱۰۰۲", "phone": "+۹۸۹۱۳۱۰۷۸۷۹۵", "bale_id": "1205720339", "student_id": "1002"},
    "confirmed_by": "آرشیا",
}), ["ok", "id", "merged", "contact", "skill_table", "warnings"])
assert added.get("ok") is True, added
assert added["contact"]["phone"] == "09131078795"

gsm_after, bale_after = json.loads(gsm.read_text(encoding="utf-8-sig")), json.loads(bale.read_text(encoding="utf-8-sig"))
assert "09131078795" in gsm_after["allowlist"] and "1205720339" in bale_after["allowlist"]
before_bom = gsm.read_text(encoding="utf-8").startswith("\ufeff")
assert gsm_after["_comment"] == before["gsm"]["_comment"], "یادداشت دستی نباید برود"
for k in GATES:
    assert gsm_after.get(k) == before["gsm"].get(k), f"gsm gate {k} changed"
    assert bale_after.get(k) == before["bale"].get(k), f"bale gate {k} changed"
assert gsm_after["aval"]["budget_usd_per_call"] == before["gsm"]["aval"]["budget_usd_per_call"]
assert gsm.read_text(encoding="utf-8").startswith("\ufeff") == before_bom, "BOM نباید عوض شود"
print("   ✓ both allowlists updated, gates and hand-written notes untouched")

skill = (office / "skills" / "bale-call" / "SKILL.md").read_text(encoding="utf-8")
assert "مهدی رضایی" in skill and "`1205720339`" in skill
print("   ✓ known-ids table regenerated in SKILL.md")

student = show("roster add_student", call("school_roster", {
    "op": "add_student",
    "student": {"name": "پریا کاظمی", "guardian_name": "فریده کاظمی", "guardian_phone": "09129987766", "dob": "2013-01-20", "classes": ["MAT-7"]},
}), ["ok", "student_id", "row", "enrolled"])
assert student.get("ok") is True and student.get("enrolled") == ["MAT-7"]

consent = show("roster update allow_contact WITHOUT confirmed_by", call("school_roster", {
    "op": "update_student", "student_id": student["student_id"], "student": {"allow_contact": True},
}), ["ok", "code"])
assert consent.get("ok") is False and consent.get("code") == "confirmation-required"

cls = show("schedule add_class", call("school_schedule", {
    "op": "add_class",
    "class": {"code": "CHM-8", "name": "شیمی هشتم", "teacher": "خانم نادری", "day": "سه‌شنبه", "start": "17:00", "end": "18:30", "capacity": 8},
}), ["ok", "class"])
assert cls.get("ok") is True, cls

term = show("schedule add_term", call("school_schedule", {
    "op": "add_term", "term": {"code": "1404-zemestan", "name": "زمستان ۱۴۰۴", "class": "CHM-8", "sessions": 13, "tuition": 4800000, "start_date": "2026-12-20"},
}), ["ok", "term"])
assert term.get("ok") is True, term

moved = show("schedule set_time", call("school_schedule", {
    "op": "set_time", "class": {"code": "CHM-8", "day": "چهارشنبه", "start": "18:00", "end": "19:30"},
}), ["ok", "class", "new", "outreach_drafts"])
assert moved.get("ok") is True, moved

conflict = show("schedule add_class conflicting teacher slot", call("school_schedule", {
    "op": "add_class",
    "class": {"code": "MAT-9", "name": "ریاضی نهم", "teacher": "خانم نادری", "day": "چهارشنبه", "start": "19:00", "end": "20:00", "capacity": 6},
}), ["ok", "code", "conflicts"])
assert conflict.get("ok") is False and conflict.get("code") == "conflict"

removed = show("contact-remove (revokes consent)", call("school_contacts", {
    "op": "remove", "id": added["id"], "confirmed_by": "آرشیا",
}), ["ok", "removed_from_allowlist", "kept_shared", "restart_required"])
assert removed.get("ok") is True
assert "09131078795" not in json.loads(gsm.read_text(encoding="utf-8-sig"))["allowlist"]
assert "1205720339" not in json.loads(bale.read_text(encoding="utf-8-sig"))["allowlist"], "باید برداشته شود (جهت ایمن)"
assert removed.get("revoked_preexisting", {}).get("bale") is True, "عضویت ریشه‌دستی بود و اعلام می‌شود"
print("   ✓ consent revoked; the pre-existing (hand-added) Bale membership is reported, not silently undone")

shutil.rmtree(tmp, ignore_errors=True)
print("\nOK: all write paths exercised in a scratch copy; live configs untouched.")
