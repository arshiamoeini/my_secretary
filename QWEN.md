# QWEN.md — standing instructions for this repository

## Project overview

This repo builds "My Secretary": an AI school-manager (Persian: آموزشگاه) for a solo
school owner. A CowAgent console (web UI on 127.0.0.1:9899) is the product surface;
a deterministic Node domain layer handles attendance, 13-session terms, tuition
billing, class scheduling, parent-notification queues, and Instagram content.
Voice calls to parents go through two bridges — `tools/phone-bridge` (Android SIM
via ADB) and `tools/bale-bridge` (personal Bale messenger) — both gated by
allowlist, per-hour caps, a $0.15/call budget, and explicit `allow_dial` flags.
All LLM/voice traffic uses Aval.ai models (`grok-4-fast-non-reasoning` pinned).
`benchmark/` is a separate 17-task evaluation suite that picked the architecture.
Distribution is a single Windows exe built from `installer/`.

## Layout

- `product/` — the shipped app: `school-run.mjs` / `bale-run.mjs` / `phone-run.mjs` CLIs, `agent/` ReAct loop, `tools/` domain logic (`school.mjs`, `school-admin.mjs`, `office-store.mjs`), `server.mjs` operator panel (8787), `cow/launch.mjs` CowAgent launcher, `office/` the agent workspace (AGENT.md, data, skills, scheduler), `test/` offline suites.
- `product/office/data/` — school records (roster, attendance, terms, payments, contacts). **Contains personal data.**
- `tools/phone-bridge/` — Node GSM voice bridge: src/, test/, NEXT-AGENT.md, phone.config.example.json.
- `tools/bale-bridge/` — Python Bale/LiveKit voice bridge: bale_bridge/, login.py, test/, own .venv.
- `tools/CowAgent/` — untracked fork of the agent framework (not in git; do not edit blindly).
- `tools/openagent/` — untracked third-party checkout; runtime output only.
- `installer/` — Windows bootstrap: `build-exe.ps1` → single-file setup exe, `setup.ps1`, `env.mjs` (doctor), `launch.mjs`.
- `benchmark/` — Maplewood fixture, 17 tasks + validators, adapters for 4 agent frameworks, results scripts. Runs need Aval credits; `golden.mjs` is offline.
- `workspace/` — unrelated agent-workspace scaffolding (AGENTS.md, SOUL.md). Not app code.

## How to run tests

All commands from the repo root, in Git Bash. Verified 2026-12-15 — all green.

- Product (offline, node:test): `node --test product/test/` → 95 pass, 0 fail (~8s).
  Installer is covered here; run alone with `node --test product/test/installer.test.mjs`.
- Phone bridge (offline, node:test): `cd tools/phone-bridge && node --test test/` → 79 pass, 0 fail (~6s).
- Bale bridge (Python unittest; venv is committed-ignored, exists on this machine):
  `tools/bale-bridge/.venv/Scripts/python.exe -m unittest discover -s tools/bale-bridge/test -v` → 34 tests, OK.
- Benchmark validator self-check (offline): `cd benchmark && node golden.mjs` → "All validators accept the gold solution".
  `benchmark/run.mjs` needs a funded Aval key — do not run it as a test check.
- Environment doctor (not a test, useful pre-flight): `node installer/env.mjs --doctor --json`.

## Coding conventions observed

- Node: pure ESM `.mjs`, `"type": "module"`, zero npm dependencies (no node_modules anywhere in first-party code). Engines: >=18 (product), >=20 (phone-bridge); dev machine is Node v26.
- Python: 3.12 in `tools/bale-bridge/.venv`; stdlib + balenova/LiveKit; tests use `unittest`, not pytest.
- Domain CLIs are one-shot: `node product/school-run.mjs <action> --json "{...}"`, JSON result on stdout, exit codes 0/1/2; the CowAgent tools just shell out to them — all validation, gates and audit live in the Node layer.
- Config pattern: `*.config.example.json` committed, real `*.config.json` gitignored; the Aval API key is read only from the standard bridge locations and kept in env — never written to disk or logged.
- Safety defaults are dry-run/simulate; real dialing requires explicit flags (`allow_dial`, `PHONE_ALLOW_DIAL`, `BALE_ALLOW_DIAL`), and agent tools may never change those gates.
- User-facing strings, data, and agent prompts are Persian; code identifiers and comments in English.
- Tests are offline and deterministic; Persian fixtures live in `product/office/data` samples, English fixtures in `benchmark/school`.

## Working rules

- Each task arrives as a spec file in tasks/NNN-name.md or as a prompt. Do exactly the spec; do not refactor unrelated code.
- After every change, run the relevant test command. Iterate until tests pass. Never delete or weaken a test to make it pass.
- Add or update tests for new behavior.
- Never modify, print, or copy contents of personal data: product/office/data/roster/ (student data), any .env, credentials or tokens.
- Never run git commit, git push, git reset, git checkout of files, or delete directories outside the task scope.
- If blocked after 3 attempts, stop and explain the blocker.

## Final report format

When finished, reply with at most 6 lines: STATUS: done|blocked; FILES: changed files; TESTS: the exact command run and pass/fail counts; NOTES: anything the reviewer must know (max 2 lines). Do not paste code, diffs or logs in the reply.
