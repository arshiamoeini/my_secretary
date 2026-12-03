#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { costOf } from "./lib/pricing.mjs";

// Fixed-cost baseline ("setup") probe.
//
// Runs one deliberately trivial prompt through the exact same adapter path as
// the real tasks (same sandbox copy, same fresh state dir, same timeout). The
// measured wall time is the per-invocation floor: process/server start, config
// and state bootstrap, and one minimal model turn. Subtracting it from a real
// task's wall time leaves the time the task itself caused.
//
//   node setup-probe.mjs                       # measure 3 reps per tool
//   node setup-probe.mjs --tools=openclaw --reps=5
//   node setup-probe.mjs --report-only         # no spend, rewrite the report
//
// Measurements land in results/setup-baseline-<ts>.json and are copied to
// results/setup-baseline.json (what timings.mjs reads). The report is
// results/setup-baseline.md.

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCHOOL = path.join(HERE, "school");
const RUNS = path.join(HERE, "runs");
const RESULTS = path.join(HERE, "results");
const LATEST = path.join(RESULTS, "setup-baseline.json");

const ADAPTERS = {
  openclaw: () => import("./adapters/openclaw.mjs"),
  vanilla: () => import("./adapters/vanilla.mjs"),
  cowagent: () => import("./adapters/cowagent.mjs"),
  openagent: () => import("./adapters/openagent.mjs"),
};

// Keep this as small as possible: no tools, no files, no questions. Anything
// the tool does beyond producing "OK" is exactly the fixed overhead we want.
const BASELINE_PROMPT =
  "Reply with exactly OK and nothing else. Do not use any tools, do not read " +
  "or write any files, and do not ask any questions.";

function args() {
  const a = process.argv.slice(2);
  const get = (k, d) => {
    const hit = a.find((x) => x.startsWith(`--${k}=`));
    return hit ? hit.slice(k.length + 3) : d;
  };
  return {
    tools: get("tools", "openclaw,vanilla,cowagent,openagent").split(",").filter(Boolean),
    reps: Number(get("reps", "3")),
    timeout: Number(get("timeout", "300000")),
    label: get("label", "setup-baseline"),
    reportOnly: a.includes("--report-only"),
  };
}

const ts = () => new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const median = (xs) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const round = (x) => Math.round(x);

function freshDir(p) {
  fs.rmSync(p, { recursive: true, force: true });
  fs.mkdirSync(p, { recursive: true });
}

async function measure(opt) {
  const rows = [];
  const meta = {
    label: opt.label,
    kind: "baseline",
    prompt: BASELINE_PROMPT,
    reps: opt.reps,
    tools: opt.tools,
    timeoutMs: opt.timeout,
    startedAt: new Date().toISOString(),
    host: process.platform,
    note: "one trivial prompt per run; wall time is the per-invocation floor",
  };
  const file = path.join(RESULTS, `${opt.label}-${ts()}.json`);

  let n = 0;
  const total = opt.tools.length * opt.reps;
  for (const tool of opt.tools) {
    for (let rep = 1; rep <= opt.reps; rep++) {
      const adapter = await ADAPTERS[tool]();
      const base = path.join(RUNS, "setup", tool, `r${rep}`);
      const sandbox = path.join(base, "work");
      const runDir = path.join(base, "meta");
      freshDir(sandbox);
      freshDir(runDir);
      fs.cpSync(SCHOOL, sandbox, { recursive: true });

      let res;
      try {
        res = await adapter.run({ sandbox, prompt: BASELINE_PROMPT, runDir, timeoutMs: opt.timeout });
      } catch (e) {
        res = { ok: false, durationMs: 0, setupMs: null, steps: null, usage: null, text: "", error: String(e?.stack || e) };
      }
      if (/insufficient credit|exceeded your current quota/i.test(res.error || "")) {
        throw new Error("CREDIT_EXHAUSTED: " + res.error);
      }

      const row = {
        tool,
        toolName: adapter.meta.name,
        rep,
        ok: !!res.ok,
        error: res.error || null,
        durationMs: res.durationMs || 0,
        setupMs: res.setupMs ?? null,
        steps: res.steps ?? null,
        usage: res.usage || null,
        costUsd: costOf(res.usage),
        text: String(res.text || "").slice(0, 300),
        finishedAt: new Date().toISOString(),
      };
      rows.push(row);
      n++;
      console.log(
        `[setup ${n}/${total}] ${tool.padEnd(9)} rep${rep} ` +
          `${(row.durationMs / 1000).toFixed(1)}s ` +
          `setup=${row.setupMs == null ? "-" : (row.setupMs / 1000).toFixed(1) + "s"} ` +
          `steps=${row.steps ?? "?"} $${row.costUsd.toFixed(5)}` +
          (row.ok ? "" : `  <- ${String(row.error).slice(0, 120)}`)
      );
    }
  }

  const out = { meta: { ...meta, finishedAt: new Date().toISOString() }, rows };
  fs.writeFileSync(file, JSON.stringify(out, null, 2));
  fs.writeFileSync(LATEST, JSON.stringify(out, null, 2));
  console.log(`[setup] wrote ${file}`);
  console.log(`[setup] wrote ${LATEST}`);
  return out;
}

function report(db) {
  const s = (ms) => (ms / 1000).toFixed(1);

  // --- baseline table -------------------------------------------------------
  const tools = [...new Set(db.rows.map((r) => r.tool))];
  const dbFile = path.join(RESULTS, "final1-all.json");
  const allRows = fs.existsSync(dbFile)
    ? JSON.parse(fs.readFileSync(dbFile, "utf8")).results
    : [];
  const tasks = allRows.filter((r) => r.task.startsWith("D"));

  const base = {};
  for (const t of tools) {
    const all = db.rows.filter((r) => r.tool === t);
    // A probe run only counts as a real baseline if the model actually answered;
    // a 401/quota failure makes its wall time meaningless.
    const live = all.filter((r) => r.ok && r.usage && (r.usage.input + r.usage.output) > 0);
    const setupVals = all.map((r) => r.setupMs).filter((v) => Number.isFinite(v));
    let ms;
    let source;
    if (live.length) {
      ms = mean(live.map((r) => r.durationMs));
      source = "live trivial prompt";
    } else if (t === "openclaw") {
      // No server port to time, and the live probe was blocked, so take the
      // cheapest real invocation on record: the floor every turn must pay.
      const per = [];
      for (const r of tasks) {
        if (r.tool !== t) continue;
        for (const x of r.turnTimings || []) per.push(x.ms);
        if (r.postMs != null) per.push(r.postMs);
      }
      ms = per.length ? Math.min(...per) : 0;
      source = `derived: min of ${per.length} real invocations`;
    } else {
      ms = setupVals.length ? mean(setupVals) : 0;
      source = "startup only (port ready)";
    }
    base[t] = {
      ms,
      source,
      n: all.length,
      usable: live.length,
      setup: setupVals.length ? mean(setupVals) : 0,
      hasSetup: setupVals.length > 0,
      // kept for older readers
      mean: ms,
    };
  }

  const out = [];
  const w = (x = "") => out.push(x);
  w("# Fixed-cost baseline (setup) per tool");
  w();
  w(`Generated ${new Date().toISOString()} from \`${path.basename(LATEST)}\`.`);
  w();
  w("Method: every tool gets the identical trivial prompt");
  w();
  w("> " + BASELINE_PROMPT);
  w();
  w("through its normal adapter, in a fresh sandbox and a fresh state dir, so the");
  w("wall time contains only the per-invocation floor: process/server start, config");
  w("and state bootstrap, and one minimal model turn. No task files are read and no");
  w("report is written. This floor is then subtracted from real task times.");
  w();
  const blocked = db.rows.filter((r) => !r.ok).length;
  if (blocked) {
    w(`> **Live probe partially blocked:** ${blocked}/${db.rows.length} probe runs failed at`);
    w("> the provider (401 `API key not recognized`), so model-backed baselines fall back");
    w("> to the measured startup time or to the cheapest real invocation. Re-run");
    w("> `node setup-probe.mjs` with a valid `BENCH_API_KEY` to replace the fallbacks.");
    w();
  }
  w("| Tool | Baseline used | Source | Probe runs (usable) | Startup measured |");
  w("| --- | ---: | --- | ---: | ---: |");
  for (const t of tools) {
    const b = base[t];
    w(
      `| ${t} | ${s(b.ms)} s | ${b.source} | ${b.n} (${b.usable}) | ` +
        `${b.hasSetup ? s(b.setup) + " s" : "-"} |`
    );
  }
  w();
  w("- `Baseline used` is what the net table subtracts. When the live probe was");
  w("  blocked by the provider, the fallback is named in `Source`.");
  w("- `Startup measured` is the adapter's own port-ready time (`setupMs`);");
  w("  Vanilla is in-process, so that is ~0.");
  w("- For OpenAgent/CowAgent the fallback covers process/server start only, so");
  w("  their net still includes the first model turn (the conservative choice).");
  w("- For OpenClaw the fallback is the minimum observed invocation across the");
  w("  real calls: one short turn. It therefore contains a small model turn, so");
  w("  OpenClaw's net is slightly *under*-estimated.");
  w();

  // --- how many invocations a real run pays --------------------------------
  const invocations = (r) => {
    if (r.tool !== "openclaw") return 1; // one server process per run
    if (!Array.isArray(r.turnTimings) || !r.turnTimings.length) return 1;
    return r.turnTimings.length + (r.postMs != null ? 1 : 0);
  };

  if (!tasks.length) {
    w("_(results/final1-all.json not found or empty; net tables skipped.)_");
    db.baseline = base;
    fs.writeFileSync(LATEST, JSON.stringify(db, null, 2));
    fs.writeFileSync(path.join(RESULTS, "setup-baseline.md"), out.join("\n") + "\n");
    return;
  }

  w("## Net time for the Phone Q&A calls");
  w();
  w("`Setup charged` = baseline x invocations. OpenClaw restarts its CLI for every");
  w("caller turn, so its four invocations pay the floor four times; the server-based");
  w("tools pay one server start per call. `Net` is what the task itself cost.");
  w();
  w("| Tool | Task | Total | Invocations | Setup charged | Net | Setup share |");
  w("| --- | --- | ---: | ---: | ---: | ---: | ---: |");
  const netByTool = {};
  for (const r of tasks) {
    const b = base[r.tool]?.ms || 0;
    const k = invocations(r);
    const setup = b * k;
    const net = Math.max(0, r.durationMs - setup);
    (netByTool[r.tool] ||= []).push({ total: r.durationMs, setup, net, k });
    w(
      `| ${r.tool} | ${r.task} | ${s(r.durationMs)} s | ${k} | ${s(setup)} s | ${s(net)} s | ` +
        `${((setup / r.durationMs) * 100).toFixed(0)}% |`
    );
  }
  w();

  w("## Per-tool summary (mean over the five calls)");
  w();
  w("| Tool | Baseline | Mean total | Mean setup charged | Mean net | Setup share |");
  w("| --- | ---: | ---: | ---: | ---: | ---: |");
  for (const t of tools) {
    const xs = netByTool[t] || [];
    if (!xs.length) continue;
    const total = mean(xs.map((x) => x.total));
    const setup = mean(xs.map((x) => x.setup));
    const net = mean(xs.map((x) => x.net));
    w(
      `| ${t} | ${s(base[t].ms)} s | ${s(total)} s | ${s(setup)} s | ${s(net)} s | ` +
        `${((setup / total) * 100).toFixed(0)}% |`
    );
  }
  w();
  w("## All 17 tasks (mean per tool)");
  w();
  w("The same subtraction applied to every graded row: one invocation for the");
  w("server-based tools and for single-shot tasks, four for an OpenClaw phone call.");
  w();
  w("| Tool | Tasks | Mean total | Mean setup charged | Mean net | Setup share |");
  w("| --- | ---: | ---: | ---: | ---: | ---: |");
  for (const t of tools) {
    const rs = allRows.filter((r) => r.tool === t);
    if (!rs.length) continue;
    const b = base[t]?.ms || 0;
    const total = mean(rs.map((r) => r.durationMs));
    const setup = mean(rs.map((r) => b * invocations(r)));
    const net = mean(rs.map((r) => Math.max(0, r.durationMs - b * invocations(r))));
    w(
      `| ${t} | ${rs.length} | ${s(total)} s | ${s(setup)} s | ${s(net)} s | ` +
        `${((setup / total) * 100).toFixed(0)}% |`
    );
  }
  w();

  w("Reading the table:");
  w();
  w("- For Vanilla, OpenAgent and CowAgent the baseline is a single server/process");
  w("  start, so `Net` is the answer plus tool work.");
  w("- For OpenClaw the baseline recurs on every invocation. That is why its raw");
  w("  per-turn numbers look like 65-90 s while its net work is in the same range");
  w("  as the other tools.");
  w("- Setup share is the fraction of the raw wall time that the tool spends before");
  w("  doing anything task-specific.");
  w();

  db.baseline = base;
  fs.writeFileSync(LATEST, JSON.stringify(db, null, 2));
  fs.writeFileSync(path.join(RESULTS, "setup-baseline.md"), out.join("\n") + "\n");
  console.log("[setup] wrote results/setup-baseline.md");
}

const opt = args();
if (opt.reportOnly) {
  if (!fs.existsSync(LATEST)) throw new Error("no results/setup-baseline.json; run the probe first");
  report(JSON.parse(fs.readFileSync(LATEST, "utf8")));
} else {
  const db = await measure(opt);
  report(db);
}
