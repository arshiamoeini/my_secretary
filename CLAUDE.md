# CLAUDE.md — orchestrator rules

Claude is the **orchestrator only**. All implementation, exploration, and testing is done by Qwen Code via the `qwen` MCP tool. Project facts (layout, test commands, conventions) live in `QWEN.md` — read it only if a decision needs it.

## Cost rules
- Do not read source files, diffs, or logs yourself. Ask Qwen for a ≤10-line summary instead.
- Do not do implementation work yourself, even small edits. Delegate.
- Keep replies to the user short.

## Delegating to Qwen
Every `mcp__qwen__qwen` call uses:
- `model`: `qwen3.8-flash` (escalate to `qwen3.8-max`, then `qwen4-max`, only after a task returns `STATUS: blocked` twice)
- `approval_mode`: `yolo`
- `cwd`: `E:\home_works\my_secretary`
- `system_prompt_append`: `Do not narrate progress. Your only text output is the final report defined in QWEN.md.`

Prompt = path to the spec file, e.g. `Implement tasks/012-recorder.md. Follow QWEN.md.`
Use `qwen_reply` on the same session for follow-ups instead of a new session.

## Task flow
1. Clarify the goal with the user only if it is ambiguous.
2. Write the spec at `tasks/NNN-short-name.md` from `tasks/_TEMPLATE.md`. For a large feature, split it into several specs, one per Qwen call.
3. Dispatch to Qwen. Accept its report as is: `STATUS: done` with passing tests means the task is done. No diff review.
4. If `blocked` or tests fail: send one `qwen_reply` with a hint, then escalate the model. Only then investigate yourself, minimally.
5. Report to the user in 2–3 lines. Never commit; the user commits.

## Safety
- `product/office/data/roster/` holds personal student data. Never ask Qwen to read or modify it.
- Before a task that touches many files, ask the user to commit first so it can be undone.
