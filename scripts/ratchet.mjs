#!/usr/bin/env node
// B643 (2026-11-24): the ratchet. Numbers that may only fall: the size of the files where most fixes
// land (hotspots, measured from git: fix commits x size), the count of files over BIG lines, eslint
// warnings and knip's dead exports. Each task's done record runs it; a number above its baseline
// fails the task until the growth is taken out or argued for.
//
//   node scripts/ratchet.mjs                    check against scripts/ratchet-baseline.json (exit 1 on growth)
//   node scripts/ratchet.mjs --fast             the same without eslint and knip (seconds instead of a minute)
//   node scripts/ratchet.mjs --tighten          lower every baseline number to today's value (never raises)
//   node scripts/ratchet.mjs --allow <metric> --reason "<why>"
//                                               raise one number to today's value; the reason is kept in the file
//
// A hotspot file may grow by at most SLACK lines over its baseline (a fix needs a few lines; a pile
// of them is the drift this exists to stop). Lines are counted with no exemption for comments.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isTestPath, repoFiles } from "./repo-files.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASELINE = path.join(ROOT, "scripts", "ratchet-baseline.json");
export const SLACK = 25;
export const BIG = 1500;
const SOURCES = ["src", "src-tauri/src"];
/** Not hand-written source: generated code and recorded fixtures. */
const NOT_SOURCE = /(^|\/)(generated|fixtures|tui-fixtures)\//;
let listed = null;
const files = () => (listed ??= repoFiles(ROOT) ?? []);

/** Every source file (TS, TSX, CSS, Rust) under the source roots, tests and generated files left out. */
function sourceFiles() {
  return files().filter((f) => SOURCES.some((s) => f.startsWith(`${s}/`)) && /\.(tsx?|css|rs)$/.test(f) && !isTestPath(f) && !NOT_SOURCE.test(f));
}

export function countLines(text) {
  if (!text) return 0;
  return text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
}

/** The numbers of today: lines per tracked file, the big-file count, and (unless fast) lint and dead code. */
export function measure({ fast = false, tracked = [] } = {}) {
  const lines = {};
  let big = 0;
  for (const f of sourceFiles()) {
    const n = countLines(readFileSync(path.join(ROOT, f), "utf8"));
    if (n > BIG) big++;
    if (n > BIG || tracked.includes(f)) lines[f] = n;
  }
  for (const f of tracked) if (!(f in lines) && existsSync(path.join(ROOT, f))) {
    lines[f] = countLines(readFileSync(path.join(ROOT, f), "utf8"));
  }
  const metrics = { "big-files": big, ...invariants({ fast }) };
  if (!fast) {
    metrics["eslint-warnings"] = eslintWarnings();
    metrics["knip-dead-exports"] = knipDead();
  }
  return { lines, metrics };
}

function npx(args) {
  try {
    return execFileSync(process.platform === "win32" ? "npx.cmd" : "npx", args, {
      cwd: ROOT,
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
      shell: process.platform === "win32",
    });
  } catch (e) {
    return e.stdout ?? ""; // eslint and knip exit non-zero when they find something
  }
}

function eslintWarnings() {
  const out = npx(["eslint", ".", "--cache", "-f", "json"]);
  return JSON.parse(out).reduce((a, f) => a + f.warningCount, 0);
}

function knipDead() {
  const out = npx(["knip", "--no-progress", "--include", "exports,types", "--reporter", "json"]);
  const j = JSON.parse(out || "{}");
  return (j.issues ?? []).reduce((a, f) => a + (f.exports?.length ?? 0) + (f.types?.length ?? 0), 0);
}

const read = (f) => readFileSync(path.join(ROOT, f), "utf8");
const lcClasses = (css) => new Set([...css.matchAll(/^\.(lc-[a-z0-9-]+)/gm)].map((m) => m[1]));

/** B643 part 1b: the outside audit's invariants (2026-11-24) that are not one pattern per line
 *  (those live in scripts/owners.json). Each may only fall. */
export function invariants({ fast = false } = {}) {
  const files = sourceFiles();
  const rust = files.filter((f) => f.endsWith(".rs"));
  const ts = files.filter((f) => /\.tsx?$/.test(f));
  const text = Object.fromEntries(files.map((f) => [f, read(f)]));
  // I3: a transcript reader that parses JSONL records without the shared classifier
  const readers = rust.filter(
    (f) => text[f].includes('get("message")') && text[f].includes("serde_json::from_str") && !text[f].includes("transcript_records::"),
  ).length;
  // I15: subagent.rs reads transcripts without the shared filter (1 = it still does)
  const subagent = text["src-tauri/src/subagent.rs"]?.includes("transcript_records::") ? 0 : 1;
  // I8: .lc-* class families styled in both style sheets
  const styles = lcClasses(read("src/styles.css"));
  const shell = lcClasses(read("src/shell.css"));
  const shared = [...styles].filter((c) => shell.has(c)).length;
  // I9: .lc-* classes no source file names (a ratchet: classes built from template strings are missed)
  const code = ts.map((f) => text[f]).join("\n");
  const dead = [...new Set([...styles, ...shell])].filter((c) => !code.includes(c)).length;
  // I10: exports only tests use (named by no other source file, named by a test); seconds, so not --fast
  const tests = fast ? [] : listTests().map(read);
  let testOnly = 0;
  for (const f of fast ? [] : ts) {
    for (const m of text[f].matchAll(/^export\s+(?:async\s+)?(?:function|const|let|class|type|interface|enum)\s+([A-Za-z_$][\w$]*)/gm)) {
      if (/^__|Test/.test(m[1])) continue;
      const re = new RegExp(`\\b${m[1].replace(/\$/g, "\\$")}\\b`);
      if (!ts.some((g) => g !== f && re.test(text[g])) && tests.some((t) => re.test(t))) testOnly++;
    }
  }
  return {
    "transcript-readers-without-classifier": readers,
    "subagent-without-filter": subagent,
    "css-classes-in-both-sheets": shared,
    "css-classes-unused": dead,
    ...(fast ? {} : { "test-only-exports": testOnly }),
  };
}

/** The TS test files under src (I10 reads them). */
function listTests() {
  return files().filter((f) => f.startsWith("src/") && /\.test\.tsx?$/.test(f));
}

/** B643 part 1b: the per-concern owners check (scripts/owners.json); its own baseline, its own exit. */
export function ownersCheck() {
  try {
    execFileSync(process.execPath, [path.join(ROOT, "scripts", "owners.mjs"), "check", "--manifest", path.join(ROOT, "scripts", "owners.json")], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return [];
  } catch (e) {
    return String(e.stdout ?? "").split("\n").filter((l) => l.startsWith("owners: FAIL"));
  }
}

/** Every number above its baseline (a tracked file: above baseline + SLACK). Empty = the ratchet holds. */
export function compare(baseline, current) {
  const grown = [];
  for (const [f, was] of Object.entries(baseline.lines ?? {})) {
    const now = current.lines[f];
    if (now !== undefined && now > was + SLACK) grown.push(`${f}: ${was} -> ${now} lines (slack ${SLACK})`);
  }
  for (const [f, now] of Object.entries(current.lines)) {
    if (!(f in (baseline.lines ?? {})) && now > BIG) grown.push(`${f}: a new file over ${BIG} lines (${now})`);
  }
  for (const [m, now] of Object.entries(current.metrics)) {
    const was = baseline.metrics?.[m];
    if (was !== undefined && now > was) grown.push(`${m}: ${was} -> ${now}`);
  }
  return grown;
}

/** The baseline lowered to today's value wherever today is lower; nothing is raised. */
export function tighten(baseline, current) {
  const lines = {};
  for (const [f, was] of Object.entries(baseline.lines ?? {})) {
    if (current.lines[f] === undefined) continue; // the file is gone: its line goes too
    lines[f] = Math.min(was, current.lines[f]);
  }
  const metrics = { ...baseline.metrics };
  for (const [m, now] of Object.entries(current.metrics)) {
    if (metrics[m] === undefined || now < metrics[m]) metrics[m] = now;
  }
  return { ...baseline, lines, metrics };
}

function main() {
  const argv = process.argv.slice(2);
  const fast = argv.includes("--fast");
  const base = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, "utf8")) : null;
  const tracked = base ? Object.keys(base.lines) : (argv[argv.indexOf("--init") + 1] ?? "").split(",").filter(Boolean);
  const current = measure({ fast, tracked });
  if (!base || argv.includes("--init")) {
    writeFileSync(BASELINE, JSON.stringify({ note: "B643: numbers that may only fall (scripts/ratchet.mjs)", lines: current.lines, metrics: current.metrics, raised: [] }, null, 2) + "\n");
    console.log(`ratchet: baseline written (${Object.keys(current.lines).length} files, ${JSON.stringify(current.metrics)})`);
    return 0;
  }
  if (argv.includes("--tighten")) {
    writeFileSync(BASELINE, JSON.stringify(tighten(base, current), null, 2) + "\n");
    console.log("ratchet: baseline lowered where today is lower");
    return 0;
  }
  const allow = argv.indexOf("--allow");
  if (allow >= 0) {
    const metric = argv[allow + 1];
    const reason = argv[argv.indexOf("--reason") + 1];
    if (!metric || argv.indexOf("--reason") < 0 || !reason) {
      console.error('ratchet: --allow <metric|file> --reason "<why>"');
      return 2;
    }
    const next = { ...base, lines: { ...base.lines }, metrics: { ...base.metrics }, raised: [...(base.raised ?? [])] };
    if (metric in current.lines) next.lines[metric] = current.lines[metric];
    else if (metric in current.metrics) next.metrics[metric] = current.metrics[metric];
    else {
      console.error(`ratchet: no number named ${metric}`);
      return 2;
    }
    next.raised.push({ date: new Date().toISOString().slice(0, 10), metric, reason });
    writeFileSync(BASELINE, JSON.stringify(next, null, 2) + "\n");
    console.log(`ratchet: ${metric} raised (${reason})`);
    return 0;
  }
  const grown = [...compare(base, current), ...ownersCheck()];
  if (grown.length) {
    console.error("✗ ratchet: numbers that may only fall have grown:");
    for (const g of grown) console.error(`  ${g}`);
    console.error('  Take the growth out, or argue for it: node scripts/ratchet.mjs --allow <name> --reason "<why>"');
    return 1;
  }
  console.log(`✓ ratchet: holds (${Object.keys(base.lines).length} files${fast ? ", fast" : ""}, ${JSON.stringify(current.metrics)})`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main());
