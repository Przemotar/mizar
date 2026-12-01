#!/usr/bin/env node
// MZ-4 2a (the scorecard's times vs bare Claude Code): split each Mizar run's time into what the
// MEASURING costs (the runner's posted keys do not reach a text box inside the web view, so every
// text entry becomes a UI Automation hunt: a tree dump, an element id, set_value) and what is left,
// the app's own cost (steps it forces, waits on it). A person types into the box; the CLI runner
// types too, so one typed entry is priced at the CLI runner's median typed-entry step and only the
// rest of a Mizar text-entry step counts as the artifact.
//
//   node scripts/scorecard/time-split.mjs [<runs dir>]   (default: the newest run under the audit
//                                                          state dir's scorecard/runs)
// Reads <runs>/<product>/S<n>.md (logMarkdown's `+<s>s SAY|DO|SAW: ...` lines), S<n>.outcome.json and the
// judge's verdict (<runs>/judged/S<n>.json), which wins over the runner's own claim.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The log's lines as {t (s), k: SAY | DO | SAW, x}. */
export function parseLog(md) {
  return md
    .split("\n")
    .map((l) => {
      const m = /^\+(-?[\d.]+)s (SAY|DO|SAW): ?(.*)$/.exec(l);
      return m ? { t: Number(m[1]), k: m[2], x: m[3] } : null;
    })
    .filter(Boolean);
}

/** One step per SAY line: its time span (to the next SAY) and the tool calls inside it. */
export function stepsOf(events) {
  const out = [];
  for (const e of events) {
    if (e.k === "SAY") out.push({ say: e.x, t0: e.t, calls: [] });
    else if (e.k === "DO" && out.length) out.at(-1).calls.push(e.x);
  }
  const end = events.length ? events.at(-1).t : 0;
  out.forEach((s, i) => (s.t1 = i + 1 < out.length ? out[i + 1].t0 : end));
  return out;
}

const SET_VALUE = /"action":"set_value"/;
const TYPED = /^pc_keys .*"text"/;
/** A step spent getting text into a box: it sets a value through UI Automation, or it says the typed text did not land. */
export const isTextEntry = (s) =>
  s.calls.some((c) => SET_VALUE.test(c)) || /did not land|didn't land|still empty|text.*(did not|didn't) (appear|land)|keys don't type|posted keys|set_value|set value/i.test(s.say);

/** Seconds of the median CLI step that types one entry (the price of typing for a runner that can type). */
export function typedEntryPrice(cliSteps) {
  const per = [];
  for (const s of cliSteps) {
    const n = s.calls.filter((c) => TYPED.test(c)).length;
    if (n) per.push((s.t1 - s.t0) / n);
  }
  per.sort((a, b) => a - b);
  return per.length ? per[Math.floor(per.length / 2)] : 0;
}

/** Mizar's run split: the artifact (text-entry steps minus one typed entry each) and the rest. */
export function splitRun(mizarSteps, totalS, price) {
  const text = mizarSteps.filter(isTextEntry).reduce((a, s) => a + Math.max(0, s.t1 - s.t0), 0);
  const entries = mizarSteps.reduce((a, s) => a + s.calls.filter((c) => SET_VALUE.test(c)).length, 0);
  const artifact = Math.max(0, Math.round(text - entries * price));
  return { total: totalS, textSteps: Math.round(text), entries, artifact, app: totalS - artifact, steps: mizarSteps.length };
}

function newestRun(dir) {
  const runs = existsSync(dir) ? readdirSync(dir).filter((d) => /^\d{4}-\d\d-\d\d/.test(d)).sort() : [];
  return runs.length ? join(dir, runs.at(-1)) : null;
}

function main() {
  const runs = resolve(process.argv[2] ?? newestRun(join(homedir(), ".claude-launcher-audit", "scorecard", "runs")) ?? ".");
  const read = (p, s) => {
    const f = join(runs, p, `${s}.md`);
    if (!existsSync(f)) return null;
    let o = JSON.parse(readFileSync(join(runs, p, `${s}.outcome.json`), "utf8"));
    // the judge's verdict wins over the runner's own claim (it checks the pass against what was SEEN)
    const judged = join(runs, "judged", `${s}.json`);
    if (existsSync(judged)) o = { ...o, ...(JSON.parse(readFileSync(judged, "utf8"))[p] ?? {}) };
    return { steps: stepsOf(parseLog(readFileSync(f, "utf8"))), totalS: Math.round(o.ms / 1000), pass: o.pass };
  };
  const ids = Array.from({ length: 15 }, (_, i) => `S${i + 1}`);
  const cli = ids.map((s) => read("cli", s)).filter(Boolean);
  const price = typedEntryPrice(cli.flatMap((r) => r.steps));
  console.log(`time-split: ${runs}; one typed entry priced at ${price.toFixed(1)} s (the CLI runner's median)`);
  console.log("| Scenario | Mizar total | text-entry steps | entries | measuring artifact | Mizar without it | bare CLI | real gap |");
  console.log("|---|---|---|---|---|---|---|---|");
  for (const s of ids) {
    const m = read("mizar", s);
    if (!m) continue;
    const c = read("cli", s);
    const r = splitRun(m.steps, m.totalS, price);
    const cliCell = !c ? "-" : c.pass ? `${c.totalS} s` : "failed";
    const gap = c?.pass && m.pass ? `${r.app - c.totalS} s` : "-";
    console.log(`| ${s} | ${m.pass ? `${r.total} s` : "failed"} | ${r.textSteps} s | ${r.entries} | ${r.artifact} s | ${r.app} s | ${cliCell} | ${gap} |`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) main();
