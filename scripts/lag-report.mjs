#!/usr/bin/env node
// "It lags" (owner 2026-11-28: "add logging and analysis of what slows it, or hook into the running
// Mizar live and see what is wrong"): a summary of the RUNNING app's flight recorder (B642), the
// file it writes all the time (`<app log dir>/flight-recorder.jsonl`, plus its rolled `.1`).
//
//   pnpm lag                    the last 20 minutes
//   pnpm lag --min 60           another window
//   pnpm lag --watch            live: a new summary every 30 s over the last 5 minutes
//   pnpm lag --file <path>      another copy's recorder (the audit instance, a report's attachment)
//   pnpm lag --json             the figures as JSON (for a before / after)
//
// What it reads (each line a JSON object, `k` its kind): `web` every 30 s (IPC calls by command,
// DOM size, panes), `page-mem` (the JS heap's low point of a period, the profiler's sampler), `ipc-slow` (one IPC call over its threshold, with its time), `main-slow` /
// `main-blocked` / `main-recovered` (the app's main thread late or stuck), `long-frame` (a frame
// over the stall threshold and the script that held it), `proc` (working set, handles, processes
// spawned). Main-thread hang dumps (`main-thread-hang-*.dmp`) in the window are listed.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = argv.indexOf(`--${name}`);
  return i > -1 ? argv[i + 1] : dflt;
};
const WATCH = argv.includes("--watch");
const JSON_OUT = argv.includes("--json");
const MINUTES = Number(arg("min", WATCH ? 5 : 20));

/** The app's log folder, from its own bundle identifier (Tauri's app log dir per platform). */
function logDir() {
  const conf = JSON.parse(readFileSync(join(ROOT, "src-tauri", "tauri.conf.json"), "utf8"));
  const id = conf.identifier;
  if (process.platform === "win32") return join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), id, "logs");
  if (process.platform === "darwin") return join(homedir(), "Library", "Logs", id);
  return join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), id, "logs");
}

function readLines(file) {
  const out = [];
  for (const f of [`${file}.1`.replace(/\.jsonl\.1$/, ".1.jsonl"), file]) {
    if (!existsSync(f)) continue;
    for (const line of readFileSync(f, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line));
      } catch {
        /* a line cut by the roll */
      }
    }
  }
  return out;
}

const at = (l) => Date.parse(l.at ?? l.t);
const r1 = (n) => Math.round(n * 10) / 10;

/** The figures of one window; pure, so a test can feed it lines. */
export function summarize(lines, sinceMs, nowMs) {
  const w = lines.filter((l) => at(l) >= sinceMs && at(l) <= nowMs);
  const web = w.filter((l) => l.k === "web");
  const seconds = Math.max(1, web.length * 30);
  const calls = {};
  for (const s of web) for (const [c, n] of Object.entries(s.ipc_top ?? {})) calls[c] = (calls[c] ?? 0) + n;
  const ipcTotal = web.reduce((a, s) => a + (s.ipc_total ?? 0), 0);
  const slow = {};
  for (const l of w.filter((l) => l.k === "ipc-slow")) {
    const s = (slow[l.cmd] ??= { n: 0, ms: 0, max: 0 });
    s.n++;
    s.ms += l.ms;
    s.max = Math.max(s.max, l.ms);
  }
  const main = w.filter((l) => /^main-(slow|blocked)$/.test(l.k));
  const frames = w.filter((l) => l.k === "long-frame");
  const byScript = {};
  for (const f of frames) if (f.script) byScript[f.script] = (byScript[f.script] ?? 0) + f.ms;
  const proc = w.filter((l) => l.k === "proc");
  // O0147: the heap is the profiler sampler's newest low point, even one from before the window (it writes one a period:
  // 15 min with the profiler open, an hour otherwise)
  const pageMem = lines.filter((l) => l.k === "page-mem" && at(l) <= nowMs).sort((a, b) => at(a) - at(b));
  const lastProc = proc.at(-1) ?? null;
  const spawns = proc.reduce((a, p) => a + (p.spawns ?? 0), 0);
  return {
    minutes: r1((nowMs - sinceMs) / 60_000),
    samples: web.length,
    ipcPerSec: r1(ipcTotal / seconds),
    callsPerSec: Object.entries(calls)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([cmd, n]) => ({ cmd, perSec: r1(n / seconds) })),
    slowIpc: Object.entries(slow)
      .sort((a, b) => b[1].ms - a[1].ms)
      .slice(0, 10)
      .map(([cmd, s]) => ({ cmd, n: s.n, avgMs: Math.round(s.ms / s.n), maxMs: s.max })),
    mainThread: { late: main.length, worstMs: Math.max(0, ...main.map((l) => l.ms ?? 0)), blocked: w.filter((l) => l.k === "main-blocked").length },
    longFrames: { n: frames.length, worstMs: Math.max(0, ...frames.map((f) => f.ms)), topScripts: Object.entries(byScript).sort((a, b) => b[1] - a[1]).slice(0, 3) },
    process: lastProc ? { workingSetMb: Math.round((lastProc.working_set_kb ?? 0) / 1024), handles: lastProc.handles ?? null, spawnsPerMin: r1(spawns / Math.max(1, (nowMs - sinceMs) / 60_000)) } : null,
    // O0147: the heap comes from the profiler's DevTools sampler ('page-mem': the low point of a period), not the web sample
    heapMb: pageMem.length ? Math.round((pageMem.at(-1).js_min_kb ?? 0) / 1024) : null,
    panes: web.length ? web.at(-1).panes : null,
  };
}

function print(s, dumps) {
  const lines = [];
  lines.push(`lag: the last ${s.minutes} min (${s.samples} samples of 30 s), ${s.panes ?? "?"} panes, heap low point ${s.heapMb ?? "?"} MB`);
  lines.push(`  IPC ${s.ipcPerSec}/s (at rest it should be under 0.5): ${s.callsPerSec.map((c) => `${c.cmd} ${c.perSec}`).join(", ")}`);
  if (s.slowIpc.length) {
    lines.push("  slow IPC (count, average, worst):");
    for (const c of s.slowIpc) lines.push(`    ${c.cmd.padEnd(30)} ${String(c.n).padStart(5)}  ${String(c.avgMs).padStart(6)} ms  ${c.maxMs} ms`);
  }
  lines.push(`  main thread: late ${s.mainThread.late}x, worst ${s.mainThread.worstMs} ms, stuck ${s.mainThread.blocked}x`);
  lines.push(`  long frames: ${s.longFrames.n}, worst ${s.longFrames.worstMs} ms${s.longFrames.topScripts.length ? `; by script: ${s.longFrames.topScripts.map(([n, ms]) => `${n} ${ms} ms`).join(", ")}` : ""}`);
  if (s.process) lines.push(`  process: ${s.process.workingSetMb} MB, ${s.process.handles} handles, ${s.process.spawnsPerMin} processes spawned a minute`);
  if (dumps.length) lines.push(`  hang dumps: ${dumps.join(", ")}`);
  console.log(lines.join("\n"));
}

function once(file) {
  const now = Date.now();
  const since = now - MINUTES * 60_000;
  const s = summarize(readLines(file), since, now);
  const dir = dirname(file);
  const dumps = existsSync(dir)
    ? readdirSync(dir).filter((f) => /^main-thread-hang-.*\.dmp$/.test(f) && statSync(join(dir, f)).mtimeMs >= since)
    : [];
  if (JSON_OUT) console.log(JSON.stringify({ ...s, dumps }, null, 2));
  else print(s, dumps);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const file = arg("file", join(logDir(), "flight-recorder.jsonl"));
  if (!existsSync(file)) {
    console.error(`lag: no flight recorder at ${file} (is the app running, a dev or build:exe copy? public installers carry none)`);
    process.exit(1);
  }
  once(file);
  if (WATCH) setInterval(() => (console.log(""), once(file)), 30_000);
}
