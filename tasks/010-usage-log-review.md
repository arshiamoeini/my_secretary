# 010 — Usage log review (read-only)

## Goal
Summarize how the first real user (the school owner, Arshia) used the app on day 1 and day 2, and what went wrong or was unclear. Do not change any file.

## Read
- `product/cow/data/run.log` (304 KB). Read in portions (start with the first ~300 lines, then search for errors, tool calls, session starts/ends). Do not read it all at once.
- `product/office/log/attendance-2026-12-14.md`
- `product/office/log/` directory listing only (names, no contents of other files)

## Do NOT
- Read or modify anything under `product/office/data/roster/`.
- Modify any file. Read-only task.

## Report (final message, max 10 lines, Persian or English is fine)
- Session count and time span per day, and how long each session lasted.
- What the user asked for (categories only, no student names or personal data).
- Every error, exception, failed tool call, or timeout, with counts.
- Whether attendance was actually recorded (yes/no, with count of entries).
- Where the agent stopped early or the user got stuck.
- Anything that suggests the user did not understand how to use the app.

STATUS: done
