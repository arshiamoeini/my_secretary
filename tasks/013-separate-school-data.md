# 013 — Move school data out of the app folder

## Goal
School data (roster, payments, terms, class schedule, marketing, scheduler tasks) lives outside the installed app folder, so re-running a newer installer never overwrites it. The app reads and writes this data from the external location only.

## Context
- Files: `installer/Bootstrap.cs`, `installer/setup.ps1`, `installer/build-exe.ps1`, `installer/uninstall.ps1`, `installer/README.md`
- Data currently inside the app tree: `product/office/data/` (roster, payments, terms.json, schedule/classes.json, marketing), `product/office/scheduler/tasks.json`
- Existing external location for config seeds and keys: `%LOCALAPPDATA%\My Secretary\` (survives updates, keep as is)
- Related: `uninstall.ps1 -Purge` removes `%LOCALAPPDATA%\My Secretary` entirely; it must still do so, and must ask or warn before deleting data.
- Packer excludes `contacts.json`, `phone.config.json`, logs, recordings, sessions. Data folders must be excluded from the packaged zip too, so the installer never ships or extracts them.

## Steps
1. Find every code path that reads or writes the data files above (grep for `office/data`, `roster`, `payments`, `terms.json`, `tasks.json`, `classes.json`). List them in the report.
2. Choose one data root: `%LOCALAPPDATA%\My Secretary\data`. Add a single config/env resolver in product code that returns this root (fallback to the repo `product/office/data` when running from source, so tests and dev still work).
3. Point every path found in step 1 at the resolver. Do not change file formats or file names.
4. On first run, if the external data root is empty and the old in-app data exists, copy the old data into the external root once. Never overwrite existing external files.
5. In `installer/build-exe.ps1`, exclude the data folders from the packaged zip. In `Bootstrap.cs` and `setup.ps1`, create the external data root if missing and never extract or overwrite files inside it.
6. Before the installer replaces app files on an update, zip the existing external data root to `%LOCALAPPDATA%\My Secretary\backups\data-<yyyyMMdd-HHmmss>.zip`.
7. Update `uninstall.ps1` so that a normal uninstall keeps `data\` and `backups\`, and `-Purge` removes them only after an explicit `-Purge` flag (keep the current behavior for that flag, but document it in `installer/README.md`).

## Constraints
- Do not read, print, or modify anything under `product/office/data/roster/` beyond copying it as a file in step 4. Do not print student names or phone numbers in reports.
- Do not change safety gates, tool permission rules, or the phone/Bale bridges.
- Do not change the file format of any data file.
- Do not commit. Do not touch `product/office/scheduler/tasks.json` content; only change where it is resolved from.
- Do not add new third-party dependencies.

## Acceptance
- Test command: `node --test product/test/` passes (check QWEN.md for the exact command if it differs)
- New tests:
  - the resolver returns the external root when set, and the repo path in source mode
  - migration copies old data once and does not overwrite existing external files
  - installer packaging excludes the data folders (a static check on `build-exe.ps1` is enough)
- Report lists every path changed in step 1 and each file touched.
- Report ends with `STATUS: done` or `STATUS: blocked`.
