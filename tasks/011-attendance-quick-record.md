# 011 — Quick attendance recording

## Goal
The owner forgets to record attendance after each class (the biggest pain point; 0 attendance entries exist in the logs). Make recording attendance fast: one short action per class, through the existing domain CLI and tools, with an audit log entry.

## Context
- Domain data changes only through `product/office/school-run.mjs` (action `attendance`) or the school tools. Do not write data files by hand.
- Logs go to `product/office/log/attendance-YYYY-MM-DD.md`.
- The app is installed on the owner's laptop; keep changes small and backward compatible.

## Do
1. Find the existing `attendance` action and confirm it can record present/absent for a class and date, for the students of that class.
2. If the owner cannot do this in one short step (for example, a single message listing which students were absent), add the smallest change that makes it possible: a clear prompt that lists the class's students and accepts a short reply.
3. Make sure every recording writes an entry to `log/attendance-<date>.md`.
4. Add or update a test for the recording path.

## Do NOT
- Read or modify anything under `product/office/data/roster/` (personal student data). Use the CLI to read and write only if needed for the test, and never print student names in the report.
- Change safety gates (dial limits, allow_dial, budgets, dry_run).
- Commit.

## Done when
- Tests pass, including the new one.
- The final report (max 10 lines) says: which action records attendance, how a user triggers it in one step, and the path of the test file.

STATUS: done
