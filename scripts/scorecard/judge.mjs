#!/usr/bin/env node
// B646 part 2: the blind judge and the card (docs/scorecard/SCORECARD.md, method 3-4).
//
//   node scripts/scorecard/judge.mjs [--runs <dir>] [--scenarios S1-S13] [--card]
//
// Per scenario: a fresh judge session (`claude -p`, no tools, no settings, nothing saved) gets the
// scenario's words and every product's log with the product names blinded and the products under
// letters; it says per letter whether the done condition was really reached and lists the stumbles.
// The letters are put back after the verdict; the time is the log's own (outcome.json). With --card
// the card's table in SCORECARD.md is rewritten from every judged scenario.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { auditStateDir } from "../../e2e/audit-instance.mjs";
import { cardRow, letters } from "./card-lib.mjs";
import { CAP_MS, SCENARIOS, parseScenarioList, scenario } from "./scenarios.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const argv = process.argv.slice(2);
const opt = (k, d) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : d);
const RUNS = resolve(opt("--runs", join(auditStateDir(homedir()), "scorecard", "runs", new Date().toISOString().slice(0, 10))));
const ids = parseScenarioList(opt("--scenarios", "S1-S13"));
const PRODUCTS = ["mizar", "t3code", "claude-app", "cli"];
const JUDGED = join(RUNS, "judged");
mkdirSync(JUDGED, { recursive: true });

const childEnv = () => {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^CLAUDE/i.test(k) && k !== "CLAUDE_CONFIG_DIR") delete env[k];
  return env;
};

function judgePrompt(s, logs) {
  return [
    "You judge usability test runs. Several testers did the same task, each with a different product (named only by a letter).",
    `The task: ${s.text}`,
    `Done when: ${s.pass}.`,
    "",
    "A stumble is: a retry of the same step (RETRY or an obvious repeat), a guess the tester names (GUESS), a move outside the product (LEFT PRODUCT, another program, a terminal, documentation) the task did not ask for, or an error dialog of the product.",
    "Clicking around to find something the first time is not a stumble. A tool error of the tester's own hands (a bad element id) that the tester fixes at once is not a stumble of the product.",
    "The tester's hands post keys to a window; in some window types (an embedded web view) posted keys never reach a text box, and the tester then sets the text through UI Automation. A person typing on a keyboard never meets this: text that did not land after posted keys, and its retries until the text is set another way, are NOT stumbles of the product. Count what the product did once the text was in (a message lost after it was really sent is a stumble).",
    "For each letter decide whether the done condition was really reached according to what the tester SAW (not only what it claims), and list its stumbles with their time offsets.",
    'Answer with JSON only, no prose: {"A": {"passed": true, "stumbles": [{"at": "+12.0s", "what": "..."}], "note": "one line"}, ...}',
    "",
    ...Object.entries(logs).map(([l, text]) => `===== Product ${l} =====\n${text}\n`),
  ].join("\n");
}

function parseJson(text) {
  const m = /\{[\s\S]*\}/.exec(text);
  return JSON.parse(m ? m[0] : text);
}

function judge(id) {
  const s = scenario(id);
  const ran = PRODUCTS.filter((p) => existsSync(join(RUNS, p, `${id}.md`)));
  if (!ran.length) return null;
  const map = letters(ran, id);
  const logs = Object.fromEntries(Object.entries(map).map(([l, p]) => [l, readFileSync(join(RUNS, p, `${id}.md`), "utf8")]));
  const r = spawnSync(
    "claude",
    ["-p", "--model", opt("--model", "claude-opus-5-5"), "--output-format", "json", "--setting-sources", "", "--strict-mcp-config", "--tools", "", "--no-session-persistence", "--disable-slash-commands", "--system-prompt", "You are a strict, impartial judge of usability test logs. You answer with JSON only."],
    { input: judgePrompt(s, logs), encoding: "utf8", env: childEnv(), timeout: 600000, windowsHide: true, maxBuffer: 64 << 20 },
  );
  let verdict;
  try {
    verdict = parseJson(JSON.parse(r.stdout).result);
  } catch {
    console.error(`${id}: the judge's answer did not parse: ${(r.stdout || r.stderr || "").slice(0, 400)}`);
    return null;
  }
  const out = {};
  for (const [l, p] of Object.entries(map)) {
    const o = JSON.parse(readFileSync(join(RUNS, p, `${id}.outcome.json`), "utf8"));
    const v = verdict[l] ?? { passed: false, stumbles: [], note: "no verdict" };
    out[p] = { letter: l, pass: !!(o.pass && v.passed), ms: o.pass && v.passed ? o.ms : CAP_MS, stumbles: (v.stumbles ?? []).length, list: v.stumbles ?? [], note: v.note ?? "", runner: o.reason };
  }
  writeFileSync(join(JUDGED, `${id}.json`), JSON.stringify(out, null, 1));
  return out;
}

if (!argv.includes("--card-only")) {
  for (const id of ids) {
    if (existsSync(join(JUDGED, `${id}.json`)) && !argv.includes("--again")) continue;
    const v = judge(id);
    console.log(`${id}: ${v ? Object.entries(v).map(([p, x]) => `${p} ${x.pass ? "pass" : "fail"} ${x.stumbles} st.`).join(", ") : "not judged"}`);
  }
}

if (argv.includes("--card") || argv.includes("--card-only")) {
  const rows = SCENARIOS.map((s) => {
    const f = join(JUDGED, `${s.id}.json`);
    return cardRow(s.id, existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : {});
  });
  const card = join(ROOT, "docs/scorecard/SCORECARD.md");
  const text = readFileSync(card, "utf8");
  const begin = "<!-- card:begin -->";
  const end = "<!-- card:end -->";
  const table = ["| # | Mizar | T3 Code | Claude app | Bare Claude Code | Verdict for Mizar |", "|---|---|---|---|---|---|", ...rows].join("\n");
  if (!text.includes(begin)) throw new Error("SCORECARD.md has no card markers");
  writeFileSync(card, text.replace(new RegExp(`${begin}[\\s\\S]*${end}`), `${begin}\n${table}\n${end}`));
  // the judged detail beside the card: each run's result, time, stumbles with what they were
  const detail = ["# Scorecard results: each run as judged", "", `Runs of ${RUNS.split(/[\\/]/).pop()}; the card and the method: SCORECARD.md. Times from the first action to the pass; a failure counts 600 s.`, ""];
  for (const s of SCENARIOS) {
    const f = join(JUDGED, `${s.id}.json`);
    if (!existsSync(f)) continue;
    detail.push(`## ${s.id}: ${s.title}`, "");
    for (const [p, x] of Object.entries(JSON.parse(readFileSync(f, "utf8")))) {
      detail.push(`- **${p}** (letter ${x.letter}): ${x.pass ? "pass" : "failed"}, ${Math.round(x.ms / 1000)} s, ${x.stumbles} stumble(s). ${x.note}${x.pass || !x.runner ? "" : ` Runner: ${x.runner}.`}`);
      for (const st of x.list) detail.push(`  - ${st.at ?? ""} ${st.what ?? ""}`);
    }
    detail.push("");
  }
  writeFileSync(join(ROOT, "docs/scorecard/results.md"), detail.join("\n"));
  console.log("card written");
}
