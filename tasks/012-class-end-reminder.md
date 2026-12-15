# 012 — Class-end attendance reminder

## Goal
The owner forgets to record attendance. After each scheduled class ends, the app should remind the owner (inside the app, not by SMS or outbound contact) to record attendance, using the quick flow from task 011.

## Context
- Scheduled jobs live in `product/office/scheduler/` (`tasks.json`). Do not confuse it with `product/office/schedule/` (class timetable).
- Class times come from `product/office/data/schedule/` through the existing school tools or CLI. Read times only through the tools.
- Attendance quick flow: `school-run.mjs attendance` with `{"class":"…","roll":true}` (task 011).
- Logs go to `product/office/log/`.

## Do
1. Find how the scheduler runs jobs and how a job can post a message to the owner.
2. Add a reminder that fires about 10 minutes after each class's end time, only on that class's days, and only if attendance for that class and date is not yet recorded.
3. The reminder text (Persian, short) names the class and offers the quick recording step.
4. Write a log line to `log/` when a reminder fires.
5. Add or update a test for: fires when not recorded, does not fire when recorded.

## Do NOT
- Read or modify anything under `product/office/data/roster/`.
- Send anything to parents or external contacts. Reminders go to the owner only.
- Change safety gates (dial limits, allow_dial, budgets, dry_run).
- Commit.

## Done when
- Tests pass, including the new ones.
- The final report (max 10 lines) says: what triggers the reminder, where the job is configured, and the test file path.

STATUS: done
