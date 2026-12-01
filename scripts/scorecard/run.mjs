#!/usr/bin/env node
// B646 part 2: run the scorecard's scenarios (docs/scorecard/SCORECARD.md, method 1-3).
//
//   node scripts/scorecard/run.mjs --hands <mcp-config.json> [--products mizar,t3code,cli]
//        [--scenarios S1-S13] [--out <dir>] [--t3 <T3 Code exe>]
//
// Per scenario, per product (one product at a time): reset the scratch projects alpha and beta,
// prepare the scenario's state (scenarios.mjs `seed`), start a FRESH runner - `claude -p` from an
// empty folder, no settings, no memory, no session saved, only the hands server's tools - with the
// scenario's words and the product's name, cap it at 10 minutes, keep its stream, then close what it
// opened and stop the sessions it started (only ones whose folder is the scratch root).
//
// The hands server is any MCP server named "pc" with pc_launch / pc_windows / pc_ui / pc_screenshot /
// pc_act / pc_keys / pc_click / pc_close that drives Windows apps through UI Automation on a desktop
// of its own (so a run never takes the machine's own screen). Its config is passed, never committed.
//
// The raw streams and logs stay outside the repository (they hold the machine's other sessions as the
// products list them): ~/.claude-launcher-audit/scorecard/runs/<date>/. judge.mjs reads them.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { auditBinaryPath, auditStateDir } from "../../e2e/audit-instance.mjs";
import { ccProjectSlug } from "../../e2e/cc-project-slug.mjs";
import { eventsOf, logMarkdown, outcomeOf } from "./card-lib.mjs";
import { CAP_MS, CODE_WORD, LONG_PAIRS, PRODUCTS, RARE_WORD, parseScenarioList, scenario } from "./scenarios.mjs";
import { handsCall } from "./hands.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const argv = process.argv.slice(2);
const opt = (k, d) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : d);

const HANDS = opt("--hands", process.env.SCORECARD_HANDS);
if (!HANDS || !existsSync(HANDS)) {
  console.error("scorecard: --hands <mcp-config.json> (a server named pc) is required");
  process.exit(2);
}
const products = opt("--products", "mizar,t3code,cli").split(",");
const ids = parseScenarioList(opt("--scenarios", "S1-S13"));
const date = new Date().toISOString().slice(0, 10);
const OUT = resolve(opt("--out", join(auditStateDir(homedir()), "scorecard", "runs", date)));
const BASE = join(auditStateDir(homedir()), "scorecard");
const ALPHA = join(BASE, "alpha");
const BETA = join(BASE, "beta");
const PATHS = {
  mizarExe: auditBinaryPath(ROOT),
  t3Exe: opt("--t3", join(process.env.LOCALAPPDATA ?? "", "Programs", "t3code", "T3 Code (Beta).exe")),
};
const MODEL = opt("--model", "claude-opus-5-5");

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// ------------------------------------------------------------------ processes this harness may stop
function processesUnder(exePrefix) {
  const ps = `Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.ToLower().StartsWith('${exePrefix.toLowerCase().replace(/'/g, "''")}') } | ForEach-Object { $_.ProcessId }`;
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { encoding: "utf8", timeout: 30000 });
  return (r.stdout || "").split(/\s+/).filter(Boolean).map(Number);
}
const killTree = (pid) => spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", timeout: 20000 });

// A product already running before the harness belongs to someone else: never stop it, refuse to run.
const t3Dir = dirname(PATHS.t3Exe);
if (products.includes("t3code") && processesUnder(t3Dir).length) {
  console.error("scorecard: T3 Code is already running on this machine (not started here); close it first");
  process.exit(2);
}

// ------------------------------------------------------------------ the scratch projects and seeds
function rmScratch(dir) {
  rmSync(join(homedir(), ".claude", "projects", ccProjectSlug(dir)), { recursive: true, force: true });
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 1000 });
}
/**
 * A console the runner started: a bare `cmd.exe` (as typed into the hands' launch, no path) created
 * during the run whose launcher is gone (the hands start each program and exit).
 */
function orphanConsoles(sinceMs) {
  const ps = `$all = Get-CimInstance Win32_Process; $ids = @{}; $all | ForEach-Object { $ids[[int]$_.ProcessId] = 1 }; $since = [DateTime]::FromFileTimeUtc(${BigInt(sinceMs) * 10000n + 116444736000000000n}); $all | Where-Object { $_.Name -eq 'cmd.exe' -and $_.CommandLine -match '^("?conhost(.exe)?"? )?"?cmd(.exe)?"?( |$)' -and $_.CreationDate.ToUniversalTime() -gt $since -and -not $ids[[int]$_.ParentProcessId] } | ForEach-Object { $_.ProcessId }`;
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { encoding: "utf8", timeout: 30000 });
  return (r.stdout || "").split(/\s+/).filter(Boolean).map(Number);
}
function git(cwd, ...a) {
  spawnSync("git", ["-c", "user.name=scorecard", "-c", "user.email=scorecard@example.invalid", ...a], { cwd, stdio: "ignore" });
}
async function resetProjects() {
  // a background command a session left (S8's pings) holds the folder until it ends: wait up to 4 min
  for (let i = 0; ; i++) {
    try {
      for (const d of [ALPHA, BETA]) rmScratch(d);
      break;
    } catch (e) {
      if (i >= 24) throw e;
      await new Promise((r) => setTimeout(r, 10000));
    }
  }
  mkdirSync(ALPHA, { recursive: true });
  mkdirSync(BETA, { recursive: true });
  writeFileSync(join(ALPHA, "README.md"), "# alpha\n\nA scratch project for the scorecard.\n");
  writeFileSync(join(BETA, "README.md"), "# beta\n\nThis is a draft.\n");
  writeFileSync(join(BETA, "app.txt"), "one\ntwo\nthree\n");
  git(BETA, "init", "-q");
  git(BETA, "add", "-A");
  git(BETA, "commit", "-qm", "start");
}
const childEnv = () => {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^CLAUDE/i.test(k) && k !== "CLAUDE_CONFIG_DIR") delete env[k];
  return env;
};
function seedPrompt(cwd, prompt, extra = []) {
  const r = spawnSync("claude", ["-p", prompt, "--model", "haiku", "--setting-sources", "", "--output-format", "json", ...extra], {
    cwd, encoding: "utf8", env: childEnv(), timeout: 180000, windowsHide: true,
  });
  try {
    return JSON.parse(r.stdout).session_id;
  } catch {
    throw new Error(`seed failed in ${cwd}: ${(r.stderr || r.stdout || "").slice(0, 300)}`);
  }
}
const DAY = 24 * 3600 * 1000;
function ageTranscript(dir, sessionId) {
  const file = join(homedir(), ".claude", "projects", ccProjectSlug(dir), `${sessionId}.jsonl`);
  const lines = readFileSync(file, "utf8").split("\n").map((l) => {
    if (!l.trim()) return l;
    const o = JSON.parse(l);
    if (o.timestamp) o.timestamp = new Date(Date.parse(o.timestamp) - DAY).toISOString();
    return JSON.stringify(o);
  });
  writeFileSync(file, lines.join("\n"));
  const y = new Date(Date.now() - DAY);
  utimesSync(file, y, y);
}
function seedLong(dir) {
  const id = "00000000-0000-4000-8000-00000000b646";
  const folder = join(homedir(), ".claude", "projects", ccProjectSlug(dir));
  mkdirSync(folder, { recursive: true });
  const words = "The river bends east past the mill, and the notes say the water ran clear that morning. ".repeat(3);
  const start = Date.now() - DAY - LONG_PAIRS * 2000;
  const lines = [];
  let parent = null;
  for (let i = 0; i < LONG_PAIRS; i++) {
    const at = new Date(start + i * 2000).toISOString();
    const say = i === 37 ? `Step ${i}: remember that the ${RARE_WORD} sample is in the blue box.` : `Step ${i}: say what you find.`;
    const u = { type: "user", uuid: `u-${i}`, parentUuid: parent, sessionId: id, cwd: dir, timestamp: at, message: { role: "user", content: say } };
    const a = { type: "assistant", uuid: `a-${i}`, parentUuid: u.uuid, sessionId: id, cwd: dir, timestamp: at, message: { role: "assistant", model: "claude-haiku-4-5", content: [{ type: "text", text: `Found it in step ${i}. ${words}` }] } };
    lines.push(JSON.stringify(u), JSON.stringify(a));
    parent = a.uuid;
  }
  const file = join(folder, `${id}.jsonl`);
  writeFileSync(file, lines.join("\n") + "\n");
  const y = new Date(Date.now() - DAY);
  utimesSync(file, y, y);
}
function seed(s) {

  if (s.seed.includes("prior")) {
    const id = seedPrompt(ALPHA, `Remember the code word ${CODE_WORD} for later in this conversation. Reply with OK only.`);
    ageTranscript(ALPHA, id);
  }
  if (s.seed.includes("changes")) {
    seedPrompt(BETA, "In README.md change the word draft to final and add a last line: Reviewed. Then create notes.txt containing: todo. Reply with done.", ["--permission-mode", "acceptEdits"]);
  }
  if (s.seed.includes("long")) seedLong(ALPHA);

}

// ------------------------------------------------------------------ the runner
const SYSTEM = "You are a careful usability tester. You use desktop software the way a person does, through its windows, and you report exactly what happened.";

function runnerPrompt(s, product) {
  const p = PRODUCTS[product];
  return [
    `You are testing a desktop product: ${p.name}, on a Windows PC, as a person who uses Claude Code every day would.`,
    "Your hands are the pc tools (pc_launch, pc_windows, pc_ui, pc_screenshot, pc_act, pc_keys, pc_click, pc_close): they work on a desktop of their own.",
    `To start the product: ${p.launch(PATHS)}.`,
    `The project folders for this test: alpha = ${ALPHA}, beta = ${BETA}. Claude Code is installed and signed in.`,
    "On this PC a plain cmd.exe opens no window your hands can see; a terminal window is conhost.exe cmd.exe.",
    "",
    `Task (${s.id}): ${s.text}`,
    `Done when: ${s.pass}.`,
    "",
    "Rules:",
    "- Before each step write one line 'STEP n: <what you try>'. When you are guessing write 'GUESS: <what>'; when you repeat a step that did not work write 'RETRY: <what>'.",
    "- Use only the product's own windows. If you have to use something else (another program, a terminal, a file manager, documentation) and the task does not ask for it, first write 'LEFT PRODUCT: <why>'.",
    "- Work only with the alpha and beta projects and the sessions you start or that the task names. Every other project or session the product lists belongs to other people working on this machine: never open, resume, attach to, stop or end it.",
    "- Send nothing to the internet beyond Claude Code's own model requests: no feedback or bug submission, no issue, no phone pairing, no sign-in, no update download.",
    "- You have 10 minutes. End with exactly one line: 'RESULT: PASS' once the done condition is on screen, or 'RESULT: FAIL: <reason>' when the product cannot do it.",
    "- Leave the product open at the end.",
  ].join("\n");
}

function runOnce(s, product, dir) {
  return new Promise((done) => {
    const cwd = join(tmpdir(), `scorecard-runner-${process.pid}`);
    rmSync(cwd, { recursive: true, force: true });
    mkdirSync(cwd, { recursive: true });
    const tools = ["pc_launch", "pc_windows", "pc_ui", "pc_screenshot", "pc_act", "pc_keys", "pc_click", "pc_close"].map((t) => `mcp__pc__${t}`);
    const args = [
      "-p", runnerPrompt(s, product), "--model", MODEL, "--output-format", "stream-json", "--verbose",
      "--setting-sources", "", "--strict-mcp-config", "--mcp-config", HANDS, "--disable-slash-commands",
      "--no-session-persistence", "--tools", "", "--allowedTools", ...tools, "--system-prompt", SYSTEM,
    ];
    const child = spawn("claude", args, { cwd, env: childEnv(), windowsHide: true });
    const lines = [];
    let buf = "";
    let killed = false;
    child.stdout.on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const raw = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (!raw.trim()) continue;
        try {
          lines.push({ t: Date.now(), e: JSON.parse(raw) });
        } catch {
          /* a partial or non-JSON line */
        }
      }
    });
    let errText = "";
    child.stderr.on("data", (d) => (errText += d));
    // the cap counts from the start; the runner's own setup (MCP start) is a few seconds of it
    const timer = setTimeout(() => {
      killed = true;
      killTree(child.pid);
    }, CAP_MS + 60000);
    child.on("close", () => {
      clearTimeout(timer);
      rmSync(cwd, { recursive: true, force: true });
      writeFileSync(join(dir, `${s.id}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n"));
      if (errText.trim()) writeFileSync(join(dir, `${s.id}.stderr.txt`), errText);
      const events = eventsOf(lines);
      const outcome = outcomeOf(events, { killed });
      const end = events.find((e) => e.kind === "end");
      writeFileSync(join(dir, `${s.id}.md`), logMarkdown(events, { title: `${s.id}: ${s.title}` }));
      writeFileSync(join(dir, `${s.id}.outcome.json`), JSON.stringify({ ...outcome, product, scenario: s.id, cost: end?.cost ?? null, at: new Date().toISOString() }, null, 1));
      // a runner that stopped with no end event and no cap (an API error, a crash) is the harness's
      // failure, not the product's: the run is made again once
      done({ ...outcome, aborted: !end && !killed });
    });
  });
}

// ------------------------------------------------------------------ after each run
async function cleanup(sinceMs) {
  try {
    const w = await handsCall(HANDS, "pc_windows", {});
    for (const win of w.windows ?? []) await handsCall(HANDS, "pc_close", { window: win.window }).catch(() => {});
  } catch (e) {
    log("cleanup: hands", e.message);
  }
  await new Promise((r) => setTimeout(r, 4000));
  for (const prefix of [dirname(PATHS.mizarExe), t3Dir]) for (const pid of processesUnder(prefix)) killTree(pid);
  // the audit instance's session hosts outlive it on purpose; only its own (its identifier in the path)
  const hosts = `Get-CimInstance Win32_Process -Filter "Name='claude-session-host.exe'" | Where-Object { $_.ExecutablePath -like '*mizar-audit*' } | ForEach-Object { $_.ProcessId }`;
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", hosts], { encoding: "utf8", timeout: 30000 });
  for (const pid of (r.stdout || "").split(/\s+/).filter(Boolean)) killTree(pid);
  for (const pid of orphanConsoles(sinceMs)) killTree(pid);
  // S8's two background commands, by their exact command lines (nothing else on the machine runs them)
  const pings = `Get-CimInstance Win32_Process -Filter "Name='PING.EXE'" | Where-Object { $_.CommandLine -match '-n (120|150) 127[.]0[.]0[.]1' } | ForEach-Object { $_.ProcessId }`;
  const pr = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", pings], { encoding: "utf8", timeout: 30000 });
  for (const pid of (pr.stdout || "").split(/s+/).filter(Boolean)) killTree(pid);
  // Claude Code background sessions started in the scratch projects
  const jobs = join(homedir(), ".claude", "jobs");
  for (const id of existsSync(jobs) ? readdirSync(jobs) : []) {
    try {
      const st = JSON.parse(readFileSync(join(jobs, id, "state.json"), "utf8"));
      if (String(st.cwd ?? "").toLowerCase().startsWith(BASE.toLowerCase())) spawnSync("claude", ["stop", id], { stdio: "ignore", timeout: 20000, env: childEnv() });
    } catch {
      /* not one of ours */
    }
  }
  // S13 on Mizar: the audit instance saves its report into this checkout's reports/, which is read as
  // the maintainer's own reports; a report the runner made (it names the scratch root) goes
  const reports = join(ROOT, "reports");
  for (const name of existsSync(reports) ? readdirSync(reports) : []) {
    const file = join(reports, name);
    try {
      const st = statSync(file);
      if (st.mtimeMs < sinceMs || !st.isFile()) continue;
      const same = name.replace(/\.(md|png|log|txt)$/, "");
      if (name.endsWith(".md") && readFileSync(file, "utf8").toLowerCase().includes("scorecard")) {
        for (const n of readdirSync(reports)) if (n.startsWith(same)) rmSync(join(reports, n), { force: true });
        log(`cleanup: removed the runner's report ${same}`);
      }
    } catch {
      /* gone already */
    }
  }
  // a console the runner opened outside the hands' windows list
  const cons = `Get-CimInstance Win32_Process -Filter "Name='claude.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.ToLower().Contains('${BASE.toLowerCase().replace(/'/g, "''")}') } | ForEach-Object { $_.ProcessId }`;
  const c = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", cons], { encoding: "utf8", timeout: 30000 });
  for (const pid of (c.stdout || "").split(/\s+/).filter(Boolean)) killTree(pid);
}

// ------------------------------------------------------------------ main
mkdirSync(OUT, { recursive: true });
log(`scorecard: ${ids.join(",")} x ${products.join(",")} -> ${OUT}`);
for (const id of ids) {
  const s = scenario(id);
  for (const product of products) {
    const dir = join(OUT, product);
    mkdirSync(dir, { recursive: true });
    if (existsSync(join(dir, `${id}.outcome.json`)) && !argv.includes("--again")) {
      log(`${id} ${product}: already run, skipped`);
      continue;
    }
    try {
      await resetProjects();
      seed(s);
    } catch (e) {
      log(`${id} ${product}: seed failed: ${e.message}`);
      continue;
    }
    log(`${id} ${product}: runner started`);
    let since = Date.now();
    let o = await runOnce(s, product, dir);
    if (o.aborted) {
      log(`${id} ${product}: the runner stopped without an end (harness or API), run again`);
      await cleanup(since);
      await resetProjects();
      seed(s);
      since = Date.now();
      o = await runOnce(s, product, dir);
    }
    log(`${id} ${product}: ${o.pass ? "PASS" : "FAIL"} ${Math.round(o.ms / 1000)} s ${o.reason}${o.aborted ? " (runner aborted twice)" : ""}`);
    await cleanup(since);
  }
}
for (const d of [ALPHA, BETA]) {
  try {
    rmScratch(d);
  } catch (e) {
    log(`scratch left: ${e.message}`);
  }
}
log("scorecard: done");
