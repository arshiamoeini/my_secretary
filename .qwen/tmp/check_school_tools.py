"""Smoke check: the three office-config tools register with valid schemas.

Run from the CowAgent root with the project venv:
    .venv\\Scripts\\python.exe ..\\..\\.qwen\\tmp\\check_school_tools.py
"""

import json
import sys
from pathlib import Path

COW = Path(__file__).resolve().parents[2] / "tools" / "CowAgent"
sys.path.insert(0, str(COW))

from agent.tools.tool_manager import ToolManager  # noqa: E402

tm = ToolManager()
tm.load_tools()
want = ["school_contacts", "school_roster", "school_schedule"]
missing = [n for n in want if n not in tm.tool_classes]
print("registered:", sorted(tm.tool_classes))
assert not missing, f"missing tools: {missing}"

for name in want:
    tool = tm.create_tool(name)
    schema = tool.get_json_schema()
    assert schema["name"] == name
    assert schema["description"].strip()
    props = schema["parameters"]["properties"]
    assert "op" in props and schema["parameters"]["required"] == ["op"], name
    assert tool.is_available(), f"{name} unavailable — school-run.mjs not found?"
    print(f"\n--- {name} available=True")
    print(json.dumps(schema, ensure_ascii=False, indent=2)[:700])

print("\nOK: 3 config tools registered with function-calling schemas")
