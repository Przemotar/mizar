#!/usr/bin/env node
// B250 (owner 2026-10-19: "maybe you should test it yourself - cases, what Claude Code says, messages
// - and look for bugs and rough edges, UI that works badly, weak UX, as preparation for the 0.2
// polish"): an exploratory QA run against REAL Claude Code sessions in the audit instance.
//
// It never touches the owner's launcher (`e2e/audit-instance.mjs`: own identifier, own config dir,
// own port, stops only the pid it started) and never the OS mouse or keyboard: clicks and keys go
// through CDP into the audit instance's webview, whose window opens off screen.
//
//   node e2e/qa-run.mjs --catalog docs/qa/b250/CATALOG.json --out <dir> [--only C01,C02]
//                       [--port 1446] [--cdp 9333] [--keep] [--budget-usd 5] [--fresh-root <dir>]
//
// B855: a case drives and reads only its OWN pane (found by its tab id; `$PANE` in a catalogue
// script or selector), clicks its sidebar row again only when no pane of it came, and closes every
// pane it opened. A `wait_for` matches only what follows the case's latest message, the messages it
// sent taken out. A `fresh_folder` case runs in a folder under --fresh-root (else the OS temp dir)
// that no trusted parent covers; `leave_trust` keeps the runner's hand off the trust question.
//
// For each case: a throwaway project folder (its `setup` files), one agent per case in the audit
// instance's own agents-config.yaml (model haiku), a session opened from its sidebar row, the steps
// run, and at every `shot` (and at the end) three records: the pane as rendered (PNG), the pane's
// text (what Mizar says), and Claude Code's own screen from the hidden emulator (Ctrl+Shift+B).
// The run stops before the budget: Claude Code's own cost line (`/cost`) is not readable for
// subscription accounts, so the guard counts turns at a measured ceiling per turn (haiku, short).
//
// B255 (owner 2026-10-19, via another agent: "it must not break the rest when it tests"): the sessions
// run on the owner's own Claude Code config, and a `/model` or `/effort` in a case is saved by Claude
// Code as HIS user-wide default (C38 left it on Haiku; two sessions of other agents started on it).
// The launcher now puts that default back itself; on top of that this run keeps the text of
// `~/.claude/settings.json` from its start and writes it back after every case and on any exit.
//
// B303 - on macOS. WKWebView speaks no CDP, so there the run drives the app's own `/ui/*` channel
// through `e2e/qa-driver.mjs` (a Playwright-shaped page over the verbs) and starts the signed audit
// twin with `open -g -n <app> --env LC_AUDIT_DRIVER=1 --env LC_HOOK_PORT=<port>`:
//
//   node e2e/qa-run.mjs --only C01 --port 1447 [--app "<path>/Mizar Audit.app"] [--dry]
//
// B789: the cases' sessions read no user settings (`--setting-sources project,local`: the owner's own
// hooks named sessions and blocked a case's command); `--real-settings` keeps them, for the screen cases
// cc-update runs on real settings on purpose.
//
// `--dry` (both platforms) starts the instance and drives only what spends nothing: each case's
// sidebar row is found (by selector and by its text), photographed and read, a harmless Escape is
// pressed, and the steps are listed as not driven. No session is opened, no model turn spent, and
// the audit instance's agent registry is put back as it was.

import { asideFor, isJsonEncodedRegistry, previousRegistry } from "./qa-registry.mjs";
import {
  LAST_PANE_SELECTOR,
  fillCaseScript,
  fillPaneSelector,
  followedPane,
  freshLeaf,
  freshRemovable,
  hoverPaneHeader,
  logSince,
  newPaneIds,
  nextPaneToClose,
  paneIdsFromQuery,
  paneSelector,
  queryInPage,
  sampleVerdict,
  screenBody,
  shouldClickRow,
  TRUST_QUESTION_RE,
  trustedAncestor,
  trustVerdict,
  waitHit,
} from "./qa-case-pane.mjs";
import { chromium } from "playwright-core";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync, appendFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path, { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AUDIT_IDENTIFIER,
  auditBinaryPath,
  auditConfigDir,
  auditStateDir,
  backgroundWindowEnv,
  backgroundWindowHide,
  mainLauncherPids,
  pidAlive,
  stopByPid, scratchRoot, sweepScratch } from "./audit-instance.mjs";
import { ccProjectSlug } from "./cc-project-slug.mjs";
import { countCase, sendRight, userRowsIn } from "./send-count.mjs";
import { tinyPngBase64 } from "./image-send.mjs";
import {
  CAPTURE_KEY,
  OWNER_PORT,
  UiPage,
  auditBundleRefusal,
  bundleIdentifier,
  macOpenArgs,
  macStopTwin,
  QA_SETTING_SOURCES,
  mainCheckoutDir,
  parseQaArgs,
  pidOnPort,
  qaKey,
  resolveMacAuditApp,
  twinPids,
} from "./qa-driver.mjs";

const LAUNCHER = resolve(dirname(fileURLToPath(import.meta.url)), "..");
let ARGS;
try {
  ARGS = parseQaArgs(process.argv.slice(2));
} catch (e) {
  console.error(`qa-run: ${e.message}`);
  process.exit(2);
}
if (ARGS.port === OWNER_PORT) {
  console.error(`qa-run: port ${OWNER_PORT} is the owner's own launcher - pass another --port`);
  process.exit(2);
}
const flag = (name) => ARGS[name] === true;

const PORT = ARGS.port;
const CDP = ARGS.cdp;
const OUT = resolve(ARGS.out);
const CATALOG = JSON.parse(readFileSync(resolve(ARGS.catalog), "utf8"));
const ONLY = ARGS.only;
const BUDGET_USD = ARGS.budgetUsd;
const DRY = ARGS.dry;
/** A short haiku turn, measured from Claude Code's usage lines: well under a cent; the guard
 *  assumes a generous 3 cents so it stops early rather than late. */
const USD_PER_TURN = 0.03;
const SCRATCH = join(scratchRoot(), `qa-run-${process.pid}`); // B359
const CAPTURES = join(auditStateDir(), "captures");
const CONFIG_DIR = auditConfigDir();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const USER_SETTINGS = join(homedir(), ".claude", "settings.json");
const USER_SETTINGS_TEXT = existsSync(USER_SETTINGS) ? readFileSync(USER_SETTINGS, "utf8") : null;
/** Put the owner's settings back if a case changed them; returns true when it had to. */
const keepUserSettings = (when) => {
  if (USER_SETTINGS_TEXT === null) return false;
  const now = existsSync(USER_SETTINGS) ? readFileSync(USER_SETTINGS, "utf8") : null;
  if (now === USER_SETTINGS_TEXT) return false;
  writeFileSync(USER_SETTINGS, USER_SETTINGS_TEXT);
  console.log(`qa-run: ~/.claude/settings.json had changed (${when}) - written back`);
  return true;
};
process.on("exit", () => keepUserSettings("exit"));
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => process.exit(130));

const cases = CATALOG.filter((c) => !ONLY || ONLY.includes(c.id));
mkdirSync(OUT, { recursive: true });
sweepScratch(); // what an interrupted run left
mkdirSync(SCRATCH, { recursive: true });
const log = (s) => {
  console.log(s);
  writeFileSync(join(OUT, "run.log"), `${s}\n`, { flag: "a" });
};

// ---------------------------------------------------------------- projects and the agent registry
// The catalogue's `setup` is prose (docs/qa/b250/README.md § Base folder); the files it names are
// written here. The model comes from Claude Code's own settings (the launcher keeps none per project
// since B26): haiku everywhere; the owner's global hooks are off except where a case tests hooks.
const agentId = (c) => `qa-${c.id.toLowerCase()}`;
const HOOK_BLOCK = `let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s||"{}");if(String(j.tool_input?.command??"").includes("forbidden")){process.stderr.write("Blocked by the QA hook: the word forbidden is not allowed");process.exit(2)}process.exit(0)});`;
const HOOK_PROMPT = `let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s||"{}");if(String(j.prompt??"").includes("BLOCKME")){process.stderr.write(("QA prompt hook: this message was refused on purpose by the QA run. ").repeat(6).slice(0,400));process.exit(2)}process.exit(0)});`;
const NOTEBOOK = JSON.stringify({ cells: [{ cell_type: "code", execution_count: null, metadata: {}, outputs: [], source: ["print(1)"] }], metadata: {}, nbformat: 4, nbformat_minor: 5 });
function setupFiles(c) {
  // defaultMode "default": the owner's own settings run in auto mode, which asks nothing (pilot C01)
  // B803 (MEASURED 3.12 on 2.1.332: a project's disableAllHooks turns Mizar's own mod off - 0 events
  // instead of 2 - so the cases tested the screen-reader fallback, not what he runs): hooks stay on
  // where the session reads no user settings (B789's isolation already keeps his hooks out); only a
  // case on his real settings turns them all off, and its mod is off with them
  const settings = { permissions: { allow: ["Bash(sleep:*)", "Bash(seq:*)", "Bash(node:*)"], defaultMode: "default" }, model: "haiku", disableAllHooks: Boolean(c.real_settings || flag("real-settings")) };
  const files = [
    { path: "README.md", text: "# QA project\nFirst line for subagents.\n" },
    { path: "notes.txt", text: "alpha\nold value\ngamma\n" },
  ];
  const s = String(c.setup ?? "");
  if (/multi\.txt/.test(s)) files.push({ path: "multi.txt", text: "one\ntwo\nthree\nfour\nfive\n" });
  if (/nb\.ipynb/.test(s)) files.push({ path: "nb.ipynb", text: NOTEBOOK });
  if (/img\.png/.test(s)) files.push({ path: "img.png", base64: tinyPngBase64(64, [220, 40, 40]) });
  if (/img2\.png/.test(s)) files.push({ path: "img2.png", base64: tinyPngBase64(64, [40, 70, 220]) });
  if (/block\.js/.test(s)) {
    files.push({ path: ".claude/hooks/block.js", text: HOOK_BLOCK });
    settings.disableAllHooks = false;
    settings.hooks = { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/block.js"' }] }] };
  }
  if (/block-prompt\.js/.test(s)) {
    files.push({ path: ".claude/hooks/block-prompt.js", text: HOOK_PROMPT });
    settings.disableAllHooks = false;
    settings.hooks = { UserPromptSubmit: [{ hooks: [{ type: "command", command: 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/block-prompt.js"' }] }] };
  }
  // B355: the statusline feed case keeps hooks on - disableAllHooks also turns Claude Code's
  // statusLine off, and a project file cannot drop the user's own hooks while keeping it (they merge)
  if (/statusline feed/.test(s)) settings.disableAllHooks = false;
  // Perf A: a git repository with everything committed, and the Edit tool allowed (the git chip case)
  if (/git repo/.test(s)) settings.permissions.allow.push("Edit");
  if (/\.mcp\.json/.test(s)) files.push({ path: ".mcp.json", text: JSON.stringify({ mcpServers: { everything: { command: "npx", args: ["-y", "@modelcontextprotocol/server-everything"] } } }) });
  files.push({ path: ".claude/settings.json", text: JSON.stringify(settings, null, 2) });
  return files;
}
/** Cases that need earlier turns in the session before their own steps. */
function warmup(c) {
  const s = String(c.setup ?? "");
  const m = /(\w+) (?:earlier |short )?turns?|one earlier turn/.exec(s);
  if (!m) return [];
  const n = /three/.test(s) ? 3 : /two or three|two/.test(s) ? 2 : 1;
  return Array.from({ length: n }, (_, i) => ({ send: `Warm-up ${i + 1}: reply with the single word ok${i + 1}.` }));
}
// B855: a `fresh_folder` case (the trust question) gets a folder outside any tree Claude Code trusts:
// under --fresh-root, else the OS temp dir; a folder a trusted parent covers fails the case up front
// (no session spent) - on a machine with a trusted drive root pass --fresh-root on another drive.
// The folder is created first and then named by its REAL path (macOS: /var/folders is
// /private/var/folders to Claude Code; Windows: an 8.3 short TEMP like USERNA~1 is expanded), so the trust
// check, the registry, the transcript folder and the clean-up all use the path Claude Code records.
const CLAUDE_JSON = join(process.env.CLAUDE_CONFIG_DIR ?? homedir(), ".claude.json");
const FRESH = new Map(); // case id -> its folder
const FRESH_REFUSED = new Map(); // case id -> why it cannot run
const FRESH_CREATED = new Set(); // the folders this run made itself: the only ones it removes
let FRESH_ROOT = null; // the real path of the root they sit in
for (const c of cases.filter((x) => x.fresh_folder)) {
  try {
    const leaf = freshLeaf(process.pid, c.id);
    const root = resolve(ARGS.freshRoot ?? tmpdir());
    mkdirSync(root, { recursive: true });
    FRESH_ROOT ??= realpathSync.native(root);
    mkdirSync(join(FRESH_ROOT, leaf)); // not recursive: a folder already there is not this run's
    const dir = realpathSync.native(join(FRESH_ROOT, leaf));
    FRESH_CREATED.add(dir);
    FRESH.set(c.id, dir);
    let cfg = null;
    try {
      cfg = JSON.parse(readFileSync(CLAUDE_JSON, "utf8"));
    } catch {
      /* no config yet: nothing is trusted */
    }
    const covered = trustedAncestor(dir, cfg);
    if (covered) FRESH_REFUSED.set(c.id, `fresh_folder: ${dir} is inside ${covered}, which Claude Code already trusts (${CLAUDE_JSON}) - no trust question would come; pass --fresh-root <a folder outside it>`);
  } catch (e) {
    FRESH_REFUSED.set(c.id, `fresh_folder: could not make the case's folder: ${e?.message ?? e}`);
  }
}
/** Removes the fresh folders - only ones this run created, directly under the root, named as its own. */
function removeFreshFolders() {
  for (const dir of FRESH_CREATED) {
    if (freshRemovable(dir, { root: FRESH_ROOT, pid: process.pid, created: FRESH_CREATED, path })) {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 1000 });
    } else console.log(`qa-run: left ${dir} in place (not provably this run's fresh folder)`);
  }
}
/** The case's project folder: its own fresh one, else under this run's scratch. */
const caseDir = (c) => FRESH.get(c.id) ?? join(SCRATCH, c.id);
for (const c of cases) {
  if (FRESH_REFUSED.has(c.id)) continue;
  const dir = caseDir(c);
  mkdirSync(dir, { recursive: true });
  for (const f of setupFiles(c)) {
    mkdirSync(dirname(join(dir, f.path)), { recursive: true });
    writeFileSync(join(dir, f.path), f.base64 ? Buffer.from(f.base64, "base64") : f.text ?? "");
  }
  if (/git repo/.test(String(c.setup ?? ""))) {
    const git = (...a) => execFileSync("git", ["-c", "user.name=qa", "-c", "user.email=qa@example.invalid", ...a], { cwd: dir, stdio: "ignore" });
    git("init", "-q");
    git("add", "-A");
    git("commit", "-q", "-m", "init");
  }
}
mkdirSync(CONFIG_DIR, { recursive: true });
// --dry leaves nothing behind, and B309 (c): a real run neither - the audit instance's own registry goes back as it was
// (absent before = removed after). On exit the instance is stopped FIRST (macOS: synchronously,
// waiting for the pid), so a twin still shutting down cannot write the registry after it.
const REGISTRY = join(CONFIG_DIR, "agents-config.yaml");
// B512: --keep leaves the instance up, so the case registry stays with it (put back, the kept panes
// said "unknown agent"); the registry from before waits beside it and the next run puts it back.
const REGISTRY_SIDE = `${REGISTRY}.qa-run-was`;
// B716: the aside copy is the YAML itself (it was a JSON string of it), "none" a marker beside it
const REGISTRY_PATHS = { registry: REGISTRY, side: REGISTRY_SIDE, none: `${REGISTRY}.qa-run-was-none` };
const fsText = { exists: existsSync, read: (f) => readFileSync(f, "utf8") };
if (existsSync(REGISTRY) && isJsonEncodedRegistry(readFileSync(REGISTRY, "utf8"))) {
  console.error(
    `qa-run: ${REGISTRY} is a JSON string of YAML, which Mizar cannot read (most likely an old qa-run --keep side file, ` +
      `${REGISTRY_SIDE}, copied back). Put the YAML back (JSON.parse of its text) or remove the file, then run again.`,
  );
  process.exit(2);
}
const REGISTRY_WAS = previousRegistry(REGISTRY_PATHS, fsText);
let stopOnExit = () => {};
process.on("exit", () => {
  stopOnExit();
  if (flag("keep")) {
    const [aside, text] = asideFor(REGISTRY_WAS, REGISTRY_PATHS);
    rmSync(REGISTRY_SIDE, { force: true });
    rmSync(REGISTRY_PATHS.none, { force: true });
    writeFileSync(aside, text);
    console.log(`qa-run: --keep: the case registry stays with the instance; the one from before is in ${REGISTRY_SIDE} (the next run puts it back)`);
    return;
  }
  rmSync(REGISTRY_SIDE, { force: true });
  rmSync(REGISTRY_PATHS.none, { force: true });
  if (REGISTRY_WAS === false) rmSync(join(CONFIG_DIR, "agents-config.yaml"), { force: true });
  else if (REGISTRY_WAS !== null) writeFileSync(REGISTRY, REGISTRY_WAS);
  // --dry opens no session, so its throwaway folders hold nothing: gone on an early exit too
  if (DRY && !flag("keep")) {
    rmSync(SCRATCH, { recursive: true, force: true });
    removeFreshFolders();
  }
});
writeFileSync(
  join(CONFIG_DIR, "agents-config.yaml"),
  [
    "agents:",
    ...cases.flatMap((c) => [
      `  - id: ${agentId(c)}`,
      `    label: ${c.id}`,
      `    working_dir: ${caseDir(c)}`,
      "    locked: false",
      "    default_model: haiku",
      `    default_permission: "${c.permission ?? "on"}"`,
      "    default_effort: auto",
    ]),
    "",
  ].join("\n"),
);

// ---------------------------------------------------------------- the audit instance, with CDP
// the per-launch token lives in the AUDIT instance's config dir (control-token.mjs reads the main one)
let token = null;
const tokenFile = join(CONFIG_DIR, `control-token-${PORT}`);
const readToken = async () => {
  for (let i = 0; i < 30 && !token; i++) {
    if (existsSync(tokenFile)) token = readFileSync(tokenFile, "utf8").trim();
    else await sleep(500);
  }
};
let browser = null;
let page = null;
/** B765: quits the audit instance and starts it again, `between` run while it is down.
 *  B789: `restartTwin(isolate)` starts it in that mode (the cases' sessions with or without the
 *  owner's own settings). */
let restartTwin = null;
/** B789: the mode the twin was started in; a case with `real_settings: true` needs it off (in an
 *  isolated session the folder's trust is not kept, so no session reaches Claude Code's background). */
let twinIsolated = !flag("real-settings");
let stop = () => {};
let VIEWPORT = null;
if (ARGS.driver === "cdp") {
  const BIN = auditBinaryPath(LAUNCHER);
  if (!existsSync(BIN)) {
    console.error(`no audit binary at ${BIN} - run \`node e2e/accept.mjs --no-send\` once to build it`);
    process.exit(2);
  }
  const PROTECTED = mainLauncherPids();
  // a fresh webview profile each run: the last run's panes (restored at start) drove a case's sends
  // into another case's session (release check 3.12, send-check S1 wrote into a restored S5 pane)
  rmSync(join(process.env.TEMP ?? ".", `wv2-qa-${CDP}`), { recursive: true, force: true });
  let pid = null;
  const start = (isolate) => {
    rmSync(tokenFile, { force: true });
    token = null;
    const env = {
      ...process.env,
      ...backgroundWindowEnv(),
      LC_HOOK_PORT: String(PORT),
      LC_AUDIT_DRIVER: "1",
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${CDP} --disable-backgrounding-occluded-windows --disable-renderer-backgrounding`,
      WEBVIEW2_USER_DATA_FOLDER: join(process.env.TEMP ?? ".", `wv2-qa-${CDP}`),
    };
    // B789: the cases run without the owner's own hooks and settings (--real-settings keeps them)
    if (isolate) env.LC_QA_SETTING_SOURCES = QA_SETTING_SOURCES;
    else delete env.LC_QA_SETTING_SOURCES;
    const app = spawn(BIN, ["--audit-driver"], { windowsHide: backgroundWindowHide(), detached: true, stdio: "ignore", env });
    app.unref();
    pid = app.pid;
  };
  const connect = async () => {
    browser = null;
    page = null;
    for (let i = 0; i < 40 && !page; i++) {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP}`).catch(() => null);
      page = browser?.contexts()[0]?.pages().find((p) => !/detached|devtools/.test(p.url())) ?? null;
      if (!page) {
        await browser?.close().catch(() => {});
        await sleep(1000);
      }
    }
    if (!page) return false;
    await page.setViewportSize({ width: 1600, height: 1000 }).catch(() => {});
    await readToken();
    return true;
  };
  start(twinIsolated);
  log(`qa-run: audit instance pid ${pid}, port ${PORT}, cdp ${CDP}; out ${OUT}`);

  stop = () => {
    if (flag("keep")) return log(`--keep: the audit instance stays up (pid ${pid})`);
    log(`stop: ${JSON.stringify(stopByPid(pid, { guardPids: PROTECTED }))}`);
  };
  stopOnExit = () => pidAlive(pid) && !flag("keep") && stopByPid(pid, { guardPids: PROTECTED });

  if (!(await connect())) {
    stop();
    console.error("qa-run: the audit webview never exposed CDP");
    process.exit(2);
  }
  // B765 / D0100: the user's restart - the window's close (sessions kept), then a new start on the same
  // profile; an instance that does not leave by itself in 15 s is stopped, as a crash would end it.
  restartTwin = async (isolate = twinIsolated, between = null) => {
    const was = pid;
    twinIsolated = isolate;
    spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `(Get-Process -Id ${was} -ErrorAction SilentlyContinue) | ForEach-Object { $_.CloseMainWindow() | Out-Null }`], { stdio: "ignore", timeout: 20000, windowsHide: true });
    for (let i = 0; i < 30 && pidAlive(was); i++) {
      await page.locator("[data-testid=confirm-choice-keep]").first().click({ timeout: 300 }).catch(() => {});
      await sleep(200);
    }
    const closed = !pidAlive(was);
    if (!closed) stopByPid(was, { guardPids: PROTECTED });
    await browser?.close().catch(() => {});
    await between?.();
    start(isolate);
    if (!(await connect())) throw new Error("restart: the audit webview never exposed CDP again");
    return `pid ${was} -> ${pid} (${closed ? "closed by its window" : "stopped"})`;
  };
} else {
  // B303 - macOS: the signed audit twin (its own identifier, so its own config dir, token and
  // single-instance lock), started by LaunchServices and driven over its `/ui/*` channel.
  const APP = resolveMacAuditApp({ flag: ARGS.app, launcherDir: LAUNCHER, mainDir: mainCheckoutDir(LAUNCHER) });
  if (!APP) {
    console.error(`qa-run: no audit app${ARGS.app ? ` at ${ARGS.app}` : ""} - build it (CONTRIBUTING § Auditing a second instance) or pass --app`);
    process.exit(2);
  }
  // only the audit identity is started: the owner's bundle with an armed driver would run on HIS
  // config dir, registry and sessions
  const refusal = auditBundleRefusal(APP, bundleIdentifier(APP));
  if (refusal) {
    console.error(`qa-run: ${refusal}`);
    process.exit(2);
  }
  // A running twin would take this launch over (single instance per identifier) on ITS port.
  const running = twinPids(APP);
  if (running.length) {
    console.error(`qa-run: the audit twin already runs (pid ${running.join(", ")}) - quit it first; this run stops only what it starts`);
    process.exit(2);
  }
  const taken = pidOnPort(PORT);
  if (taken) {
    console.error(`qa-run: port ${PORT} is taken by pid ${taken} - pass another --port (never the owner's 1436)`);
    process.exit(2);
  }
  rmSync(tokenFile, { force: true });
  const opened = spawnSync("open", macOpenArgs(APP, PORT, { show: flag("show"), isolate: !flag("real-settings") }), { encoding: "utf8" });
  if (opened.status !== 0) {
    console.error(`qa-run: open failed (${opened.status}): ${(opened.stderr ?? "").trim()}`);
    process.exit(2);
  }
  let pid = null;
  for (let i = 0; i < 40 && !pid; i++) {
    const p = pidOnPort(PORT);
    // ours only if it runs the twin's binary; anything else on the port is not ours to drive
    if (p && twinPids(APP).includes(p)) pid = p;
    else await sleep(500);
  }
  let stopped = false;
  stop = () => {
    if (stopped) return;
    stopped = true;
    if (flag("keep")) return log(`--keep: the audit twin stays up (pid ${pid})`);
    log(`stop: ${JSON.stringify(macStopTwin(pid, APP))}`);
  };
  stopOnExit = stop; // Ctrl+C, a throw, an early exit: the twin goes too
  if (!pid) {
    // `open` succeeded, so a twin may be up without serving the port: none ran before, so any
    // twin running now is the one this run started
    stopped = true;
    for (const p of twinPids(APP)) log(`stop (never served ${PORT}): ${JSON.stringify(macStopTwin(p, APP))}`);
    console.error(`qa-run: the audit twin never served port ${PORT} (${AUDIT_IDENTIFIER})`);
    process.exit(2);
  }
  log(`qa-run: audit twin pid ${pid}, port ${PORT}, ui driver; app ${APP}; out ${OUT}`);
  await readToken();
  if (token) process.env.LC_CONTROL_TOKEN = token; // ui-driver-client reads the main copy's dir otherwise
  page = new UiPage({ port: PORT, pid, log });
  let health = null;
  for (let i = 0; i < 40 && !health?.armed; i++) {
    health = await page.drv.health();
    if (!health.armed) await sleep(500);
  }
  if (!health?.armed) {
    stop();
    console.error(`qa-run: the twin's UI driver is not armed: ${health?.reason}`);
    process.exit(2);
  }
  const shots = await page.drv.call("health");
  log(`qa-run: ui driver armed, screen recording ${shots.screen_recording ?? "?"}`);
  await page.setViewportSize({ width: 1600, height: 1000 }).catch(async (e) => {
    // the screen is smaller than the run asks for: the size the cases really ran at goes into
    // every result, so a judge does not read a narrow-pane defect into a clamped window
    const view = await page.drv.query("html");
    VIEWPORT = { asked: "1600x1000", got: view.ok ? `${view.clientWidth}x${view.clientHeight}` : "unknown" };
    log(`  resize: ${e.message}; running at ${VIEWPORT.got}`);
  });
  // B765: a `restart` step - the twin quits and starts again, as his Mizar does on a restart; the
  // case's session lives on in Claude Code's background and its pane re-attaches on the new start.
  restartTwin = async (isolate = twinIsolated, between = null) => {
    const was = pid;
    twinIsolated = isolate;
    log(`  restart: ${JSON.stringify(macStopTwin(pid, APP))}`);
    for (let i = 0; i < 20 && twinPids(APP).length; i++) await sleep(500);
    await between?.();
    rmSync(tokenFile, { force: true });
    token = null;
    const again = spawnSync("open", macOpenArgs(APP, PORT, { show: flag("show"), isolate }), { encoding: "utf8" });
    if (again.status !== 0) throw new Error(`restart: open failed (${again.status}): ${(again.stderr ?? "").trim()}`);
    pid = null;
    for (let i = 0; i < 60 && !pid; i++) {
      const p = pidOnPort(PORT);
      if (p && twinPids(APP).includes(p)) pid = p;
      else await sleep(500);
    }
    if (!pid) throw new Error(`restart: the twin never served port ${PORT} again`);
    await readToken();
    if (token) process.env.LC_CONTROL_TOKEN = token;
    page = new UiPage({ port: PORT, pid, log });
    let armed = null;
    for (let i = 0; i < 40 && !armed?.armed; i++) {
      armed = await page.drv.health();
      if (!armed.armed) await sleep(500);
    }
    if (!armed?.armed) throw new Error(`restart: the UI driver is not armed: ${armed?.reason}`);
    await page.setViewportSize({ width: 1600, height: 1000 }).catch(() => {});
    return `pid ${was} -> ${pid}`;
  };
}
const orch = async (route, body) => {
  const r = await fetch(`http://127.0.0.1:${PORT}/orchestrator/${route}`, {
    method: body ? "POST" : "GET",
    headers: { "X-Launcher-Token": token ?? "", "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  }).catch(() => null);
  return r ? r.json().catch(() => null) : null;
};

// ---------------------------------------------------------------- per case
const newestCapture = () => {
  if (!existsSync(CAPTURES)) return null;
  const files = readdirSync(CAPTURES).map((f) => join(CAPTURES, f));
  files.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  return files[0] ?? null;
};

/** The session of the case running now (its capture is asked for by id). */
let caseSid = null;
/** B855: the case's own pane - by its tab id where the driver reads attributes (CDP); null = the
 *  grid's last pane (the macOS UI channel, which answers no attributes). Every read and click of a
 *  case goes through it: with a leftover pane in the grid, "the last pane" or `document`'s first
 *  composer was another case's (12.12: C49 read a leftover pane's composer). */
let casePaneSel = null;
const casePane = () => (casePaneSel ? page.locator(casePaneSel).first() : page.locator(".lc-grid > .lc-pane").last());
const paneCss = () => casePaneSel ?? LAST_PANE_SELECTOR;
/** The grid's panes in order: tab ids (CDP), or `#1..#n` by count where only a count is readable;
 *  null when the grid could not be read (unknown - never "no panes"). */
async function gridPaneIds() {
  if (typeof page.evaluate === "function") {
    return page.evaluate(() => [...document.querySelectorAll(".lc-grid > .lc-pane")].map((e) => e.getAttribute("data-pane-tab") ?? "")).catch(() => null);
  }
  return paneIdsFromQuery(await page.drv?.query(".lc-grid > .lc-pane").catch(() => null));
}
/** Closes every pane that was not in the grid before the case (its sessions END); returns how many
 *  could not be closed, -1 when the grid could not be read. A pane whose close did nothing is not
 *  tried again; the others still are. */
async function closeCasePanes(before) {
  const tried = new Set();
  for (let round = 0; round < 8; round++) {
    const mine = newPaneIds(before, await gridPaneIds());
    if (mine === null) return -1;
    const id = nextPaneToClose(mine, tried);
    if (id === null) return mine.length;
    tried.add(id);
    const pane = id.startsWith("#") ? page.locator(".lc-grid > .lc-pane").last() : page.locator(paneSelector(id)).first();
    const x = pane.locator("button[aria-label='Close session']");
    await hoverPaneHeader(x);
    await x.click({ timeout: 2000 }).catch(() => {});
    await sleep(800);
    // B518: closing a pane asks End / Keep running in background; a case's session ENDS (a kept one
    // would block the next spawn behind the dialog and outlive the run in Claude Code's background).
    await page
      .locator("[data-testid=confirm-choice-end], [data-testid=confirm-confirm]")
      .first()
      .click({ timeout: 2000 })
      .catch(() => {});
    await sleep(1200);
  }
  const left = newPaneIds(before, await gridPaneIds());
  return left === null ? -1 : left.length;
}

/** Stops the sessions in Claude Code's background whose folder is one of `dirs`: since B932 a pane's X
 *  leaves its session running, and one left over holds the case's folder and stands in his own list. */
function stopSessionsIn(dirs) {
  const jobs = join(homedir(), ".claude", "jobs");
  const own = dirs.map((d) => d.toLowerCase());
  for (const id of existsSync(jobs) ? readdirSync(jobs) : []) {
    try {
      const cwd = String(JSON.parse(readFileSync(join(jobs, id, "state.json"), "utf8")).cwd ?? "").toLowerCase();
      if (own.some((d) => cwd === d || cwd.startsWith(d + path.sep))) spawnSync("claude", ["stop", id], { stdio: "ignore", timeout: 20000, windowsHide: true });
    } catch {
      /* not a job of this run, or already gone */
    }
  }
}

/** The instance's own log lines since `ms` (its newest files: a start may begin a new one). */
function appLogSince(ms) {
  const dir = process.platform === "win32" ? join(process.env.LOCALAPPDATA ?? "", AUDIT_IDENTIFIER, "logs") : join(homedir(), "Library", "Logs", AUDIT_IDENTIFIER);
  const files = (existsSync(dir) ? readdirSync(dir) : []).filter((f) => f.endsWith(".log")).map((f) => join(dir, f)).filter((f) => statSync(f).mtimeMs >= ms - 1000);
  return files.flatMap((f) => logSince(readFileSync(f, "utf8"), ms));
}

/** Claude Code's own screen through the app's capture (Ctrl+Shift+B aimed at the case's pane). */
async function ccScreen() {
  const pane = casePane();
  const before = newestCapture();
  if (caseSid && typeof page.evaluate === "function") {
    // B493 review: the capture is asked for directly, for the case's session, with no `fromKey` -
    // a key press here put a "Buffer saved" toast into every frame and into the pane's text.
    await page
      .evaluate((sid) => window.dispatchEvent(new CustomEvent("lc-capture-pty-buffer", { detail: { sessionId: sid } })), caseSid)
      .catch(() => {});
  } else {
    // The UI driver (macOS): its keys are synthetic, untrusted, so the capture shows no toast either.
    const header = pane.locator(".lc-pane-header-row1").first();
    // B341: the capture key belongs to the pane it is pressed in (else the pane last pressed in), so
    // press the pane first and aim the key at an element inside it - never at whatever holds focus.
    await header.click({ position: { x: 4, y: 4 } }).catch(() => {});
    await header.press(CAPTURE_KEY, { timeout: 2000 }).catch(() => {});
  }
  for (let i = 0; i < 20; i++) {
    await sleep(200);
    const now = newestCapture();
    if (now && now !== before) {
      const text = readFileSync(now, "utf8");
      rmSync(now, { force: true });
      return text;
    }
  }
  return "";
}

async function record(c, dir, tag) {
  const pane = casePane();
  await pane.screenshot({ path: join(dir, `${tag}.png`), timeout: 5000 }).catch((e) => log(`  shot ${tag}: ${e.message}`));
  await page.screenshot({ path: join(dir, `${tag}-window.png`) }).catch(() => {});
  const text = await pane.innerText().catch(() => "");
  writeFileSync(join(dir, `${tag}-pane.txt`), text);
  const sidebar = await page.locator(".lc-sidebar").first().innerText().catch(() => "");
  writeFileSync(join(dir, `${tag}-sidebar.txt`), sidebar);
  writeFileSync(join(dir, `${tag}-cc-screen.txt`), await ccScreen());
  return text;
}

/** What the UI driver had to approximate (macOS) goes into the case's own steps. CDP: nothing. */
const drainNotes = (res) => {
  for (const n of page.takeNotes?.() ?? []) res.steps.push(`note (ui-driver): ${n}`);
};

/** --dry: what spends nothing - the case's sidebar row found two ways, shot and read; Escape. */
async function dryCase(c, dir, res) {
  const row = page.locator(`[data-agent-id="${agentId(c)}"]`).first();
  let seen = false;
  for (let i = 0; i < 20 && !seen; i++) {
    seen = await row.isVisible().catch(() => false);
    if (!seen) await sleep(500);
  }
  res.steps.push(`dry: sidebar row ${agentId(c)} by selector: ${seen ? "visible" : "NOT VISIBLE"}`);
  const byText = await page.locator(".lc-sidebar").first().getByText(c.id).first().isVisible().catch(() => false);
  res.steps.push(`dry: sidebar row by its text ${c.id}: ${byText ? "found" : "NOT FOUND"}`);
  if (seen) await row.screenshot({ path: join(dir, "00-row.png") }).then(() => res.steps.push("dry: row shot"), (e) => log(`  shot row: ${e.message}`));
  await page.screenshot({ path: join(dir, "00-window.png") }).then(() => res.steps.push("dry: window shot"), (e) => log(`  shot window: ${e.message}`));
  const sidebar = await page.locator(".lc-sidebar").first().innerText().catch(() => "");
  writeFileSync(join(dir, "00-sidebar.txt"), sidebar);
  res.steps.push(`dry: sidebar text ${sidebar.length} chars`);
  await page.keyboard.press(qaKey("esc")).then(() => res.steps.push("dry: key Escape sent"), (e) => res.steps.push(`dry: key Escape: ${e.message}`));
  for (const s of [...warmup(c), ...(c.steps ?? [])]) res.steps.push(`not driven (--dry): ${JSON.stringify(s).slice(0, 100)}`);
  log(`  ${c.id}: ${res.steps.slice(0, 5).join("; ")}`);
}

let turns = 0;
const results = [];
for (const c of cases) {
  if (turns * USD_PER_TURN >= BUDGET_USD) {
    log(`budget: stopping before ${c.id} (${turns} turns ~ $${(turns * USD_PER_TURN).toFixed(2)})`);
    break;
  }
  const dir = join(OUT, c.id);
  mkdirSync(dir, { recursive: true });
  log(`\n== ${c.id} ${c.title}`);
  const res = { id: c.id, title: c.title, steps: [], error: null, ...(VIEWPORT ? { viewport: VIEWPORT } : {}) };
  page.resetNotes?.();
  if (DRY) {
    await dryCase(c, dir, res).catch((e) => (res.error = String(e?.message ?? e)));
    drainNotes(res);
    results.push(res);
    writeFileSync(join(OUT, "results.json"), JSON.stringify(results, null, 2));
    continue;
  }
  // B789: a case that needs the owner's own settings (a session in Claude Code's background) runs on
  // a twin started without the isolation, and the next isolated case gets it back
  const wantIsolated = !flag("real-settings") && !c.real_settings;
  if (restartTwin && wantIsolated !== twinIsolated) {
    log(`  twin: ${wantIsolated ? "isolated" : "with the owner's settings"} for ${c.id}: ${await restartTwin(wantIsolated).catch((e) => `FAILED ${e.message}`)}`);
    await sleep(4000);
  }
  if (FRESH_REFUSED.has(c.id)) {
    res.error = FRESH_REFUSED.get(c.id);
    log(`  ${c.id}: ${res.error}`);
    results.push(res);
    writeFileSync(join(OUT, "results.json"), JSON.stringify(results, null, 2));
    continue;
  }
  casePaneSel = null;
  caseSid = null;
  // B855 review: an unread grid is unknown, not empty (else every leftover pane counts as the case's)
  let panesBefore = null;
  for (let i = 0; i < 5 && panesBefore === null; i++) {
    panesBefore = await gridPaneIds();
    if (panesBefore === null) await sleep(1000);
  }
  if (panesBefore?.length) log(`  ${c.id}: ${panesBefore.length} pane(s) already in the grid before the case`);
  /** The texts this case sent, in order (B855: a wait_for never matches them). */
  const sent = [];
  /** A `type` step's text, sent when an Enter key step submits it. */
  let typed = null;
  /** Terminals a step opened on the case's session (their pids). */
  const elsewhere = [];
  /** When the case began, or its last restart (ms): what `expect_log` reads from. */
  let logFrom = Date.now();
  /** The trust question seen in the pane or on Claude Code's screen (a `leave_trust` case needs it). */
  let trustSeen = false;
  try {
    if (panesBefore === null) throw new Error("the grid could not be read before the case - its own pane could not be told apart");
    const sel = `[data-agent-id="${agentId(c)}"]`;
    const list = async () => { const r = await orch("sessions"); return Array.isArray(r) ? r : []; };
    const before = new Set((await list()).map((s) => s.session_id));
    let sid = null;
    let mine = [];
    let casePaneId = null;
    let lastClick = null;
    let clicks = 0;
    // a background start takes 4-7 s on 2.1.332, and the orchestrator lists the session later still:
    // B855 (12.12, C30 / C35: a second click 20 s on opened a second session, the case typed into the
    // one still starting) - the row is clicked again only when no pane of the case has come at all
    // (an unread grid, null, is no reason to click); the session gets 45 s, its pane 60 s
    for (const t0 = Date.now(); Date.now() - t0 < (sid ? 60000 : 45000) && !(sid && mine?.length); ) {
      mine = newPaneIds(panesBefore, await gridPaneIds());
      if (!sid && shouldClickRow({ sinceClickMs: lastClick === null ? null : Date.now() - lastClick, newPanes: mine === null ? null : mine.length })) {
        await page.locator("[data-testid=projects-fold][aria-expanded=false]").first().click({ timeout: 500 }).catch(() => {}); // a longer list starts folded
        await page.locator(sel).first().click({ timeout: 2000 }).catch(() => {});
        lastClick = Date.now();
        clicks++;
      }
      await sleep(1000);
      if (!sid) sid = (await list()).map((s) => s.session_id).find((s) => !before.has(s)) ?? null;
    }
    mine = newPaneIds(panesBefore, await gridPaneIds());
    if (clicks > 1) res.steps.push(`spawn: the row clicked ${clicks} times (no pane came after the first)`);
    if (mine?.length > 1) res.steps.push(`spawn: ${mine.length} panes opened for this case - driving the first`);
    if (!sid) throw new Error(`no session spawned in 45 s (${mine === null ? "grid unread" : `${mine.length} new pane(s)`})`);
    res.sid = sid;
    caseSid = sid;
    // B855 review: no pane of its own = no case; the grid's last pane would be an older case's (C49)
    if (mine === null) throw new Error("the grid could not be read after the spawn - the case's pane is unknown");
    if (!mine.length) throw new Error(`session ${sid.slice(0, 8)} spawned but no pane of its own came (${panesBefore.length} pane(s) before the case)`);
    if (!mine[0].startsWith("#")) casePaneSel = paneSelector(mine[0]);
    casePaneId = mine[0];
    // past Claude Code's start-up: a trust question is answered by the case or by the first option
    let composer = casePane().locator("[data-testid=composer]").first();
    // Claude Code draws its trust question a few seconds AFTER the composer shows (measured in the
    // pilot): ready = the composer visible and no trust card for 6 quiet seconds
    let trusted = false;
    let quiet = 0;
    for (let i = 0; i < 90 && quiet < 6; i++) {
      const card = page.locator(`${paneCss()} [data-testid=pty-auq-card]`).last();
      const cardText = (await card.isVisible().catch(() => false)) ? await card.innerText().catch(() => "") : "";
      // a `leave_trust` case looks at Claude Code's own screen too: the launcher may answer before a card draws
      if (c.leave_trust && !trustSeen && !TRUST_QUESTION_RE.test(cardText) && TRUST_QUESTION_RE.test(await ccScreen())) {
        trustSeen = true;
        res.steps.push("trust question seen on Claude Code's screen; left to the launcher (leave_trust)");
      }
      if (TRUST_QUESTION_RE.test(cardText)) {
        quiet = 0;
        trustSeen = true;
        if (!trusted) await record(c, dir, "trust");
        // B855: a `leave_trust` case (C41) leaves the question to the launcher's own responder
        if (c.leave_trust) {
          res.steps.push("trust question seen; left to the launcher (leave_trust)");
          break;
        }
        trusted = true;
        await card.getByText(/I trust this folder/).first().click().catch(() => {});
      } else if (await composer.isVisible().catch(() => false)) {
        quiet++;
      } else {
        quiet = 0;
      }
      await sleep(1000);
    }
    // B855 review: a fresh_folder + leave_trust case that never saw the question tested nothing
    const trustBad = trustVerdict(c, trustSeen);
    if (trustBad) {
      res.steps.push(trustBad);
      res.error ??= trustBad;
    }
    await record(c, dir, "00-ready");
    // the case's pane was opened again under a new tab id (S2, C38, C47, a restart): the case goes on in it
    const follow = async () => {
      const next = followedPane(casePaneId, newPaneIds(panesBefore, await gridPaneIds()));
      if (!next || next.startsWith("#")) return;
      casePaneId = next;
      casePaneSel = paneSelector(next);
      composer = casePane().locator("[data-testid=composer]").first();
      res.steps.push("the case follows its pane, opened again");
    };
    let n = 0;
    for (const s of [...warmup(c).map((w) => ({ ...w, warm: true })), ...(c.steps ?? [])]) {
      await follow();
      n++;
      const tag = String(n).padStart(2, "0");
      if (s.send !== undefined) {
        // B906: `no_click` = the box takes the keyboard under the cover of a starting session (a click would
        // wait for the cover to go)
        if (!s.no_click) await composer.click({ timeout: 5000 }).catch(() => {});
        if (s.picture) {
          // B899: a picture with no words, pasted; `send` is what its row in the transcript holds
          if (composer.pastePicture) await composer.pastePicture(tinyPngBase64(64, [220, 40, 40]));
          else await composer.evaluate((box, b64) => {
            const data = new DataTransfer();
            data.items.add(new File([Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0))], "shot.png", { type: "image/png" }));
            box.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
          }, tinyPngBase64(64, [220, 40, 40]));
          await sleep(2000);
        } else await composer.fill(s.send);
        await (s.no_click ? composer.press("Enter") : page.keyboard.press("Enter"));
        sent.push(s.send);
        typed = null;
        turns++;
        res.steps.push(`send: ${s.send.slice(0, 80)}`);
      } else if (s.type !== undefined) {
        await composer.click({ timeout: 5000 }).catch(() => {});
        await composer.fill(s.type);
        typed = s.type;
        res.steps.push(`type: ${s.type.slice(0, 80)}`);
      } else if (s.shell !== undefined) {
        // B634: a shell command in the case folder (a git fixture, a check of what a step left);
        // Git Bash on Windows, the one Claude Code itself uses
        const sh = process.platform === "win32" ? (process.env.CLAUDE_CODE_GIT_BASH_PATH || "C:/Program Files/Git/bin/bash.exe") : "/bin/sh";
        const r = spawnSync(sh, ["-c", s.shell.split("$SID").join(caseSid ?? "")], { cwd: caseDir(c), encoding: "utf8", timeout: 60000, windowsHide: true });
        const out = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
        const ok = r.status === 0 && (!s.expect_out || new RegExp(s.expect_out).test(out));
        res.steps.push(`shell ${s.shell.slice(0, 60)}: ${ok ? "ok" : `FAILED (${r.status})`} ${out.slice(0, 160)}`);
        if (!ok) res.error ??= `shell ${s.shell.slice(0, 60)}: ${out.slice(0, 160)}`;
      } else if (s.expect_files) {
        // B633: files in the case folder after a step (what a rewind restored): present / absent
        const dirOf = caseDir(c);
        const bad = [
          ...(s.expect_files.present ?? []).filter((f) => !existsSync(join(dirOf, f))).map((f) => `${f} missing`),
          ...(s.expect_files.absent ?? []).filter((f) => existsSync(join(dirOf, f))).map((f) => `${f} still there`),
        ];
        res.steps.push(`expect_files: ${bad.length ? bad.join(", ") : "ok"}`);
        if (bad.length) res.error ??= `expect_files: ${bad.join(", ")}`;
      } else if (s.fill) {
        // B632: a form field in a dialog (the MCP add form), filled the way Playwright types
        const ok = await page.locator(fillPaneSelector(s.fill, paneCss())).last().fill(s.value ?? "", { timeout: 8000 }).then(() => true, () => false);
        res.steps.push(`fill ${s.fill}: ${ok ? "ok" : "NOT FOUND"}`);
        if (!ok && s.must) res.error ??= `fill ${s.fill}: not found`;
      } else if (s.attach) {
        const r = await fetch(`http://127.0.0.1:${PORT}/ui/paste`, {
          method: "POST",
          headers: { "X-Launcher-Token": token ?? "", "Content-Type": "application/json" },
          body: JSON.stringify({ selector: `${paneCss()} [data-testid=composer]`, paths: [join(caseDir(c), s.attach)] }),
        }).then((x) => x.json()).catch((e) => ({ error: String(e) }));
        res.steps.push(`attach ${s.attach}: ${JSON.stringify(r).slice(0, 80)}`);
      } else if (s.ui) {
        res.steps.push(`MANUAL (not driven): ${s.ui}`);
        log(`  ${c.id}: manual step left for a hand run - ${s.ui}`);
      } else if (s.key) {
        const k = qaKey(s.key);
        await page.keyboard.press(k);
        // B855 review: an Enter submits what a `type` step typed - a wait after it anchors on that text (C51)
        if (/^enter$/i.test(s.key) && typed !== null && sent[sent.length - 1] !== typed) sent.push(typed);
        res.steps.push(`key: ${k}`);
      } else if (s.expect_box !== undefined) {
        let v = "";
        const re = new RegExp(s.expect_box, "i");
        for (let i = 0; i < (s.timeout_s ?? 10) && !re.test(v); i++) {
          v = await composer.inputValue({ timeout: 2000 }).catch(() => "");
          if (!re.test(v)) await sleep(1000);
        }
        const ok = re.test(v);
        res.steps.push(`expect_box /${s.expect_box}/: ${ok ? "ok" : `NOT (box: ${v.slice(0, 80)})`}`);
        if (!ok) res.error ??= `the box does not hold /${s.expect_box}/ (box: ${v.slice(0, 80)})`;
      } else if (s.leave_in_line) {
        // B938: words written into Claude Code's own input line with no Enter, as a terminal on the session or a
        // lost Enter leaves them there
        const r = await page.evaluate(([sessionId, keys]) => window.__TAURI_INTERNALS__.invoke("pty_send_keys", { sessionId, keys, reason: null }).then(() => "written", (e) => String(e)), [caseSid, `\x1b[200~${s.leave_in_line}\x1b[201~`]);
        res.steps.push(`leave_in_line: ${r}`);
        if (r !== "written") res.error ??= `leave_in_line: ${r}`;
      } else if (s.append_transcript) {
        // B622: a record Claude Code cannot be made to write on demand (an API error it gave up on),
        // appended to the case session's own transcript between turns, in its measured shape; the
        // app reads it through its real transcript reader. `$SID` / `$NOW` are filled in.
        const dirOf = join(homedir(), ".claude", "projects", ccProjectSlug(caseDir(c)));
        const file = join(dirOf, `${caseSid}.jsonl`);
        const line = JSON.stringify(s.append_transcript).split("$SID").join(caseSid ?? "").split("$NOW").join(new Date().toISOString());
        const ok = existsSync(file);
        if (ok) appendFileSync(file, line + "\n");
        res.steps.push(`append_transcript: ${ok ? "appended" : `NO TRANSCRIPT ${file}`}`);
        if (!ok) res.error ??= "append_transcript: the case session has no transcript";
      } else if (s.relaunch_args) {
        // B623: a second launch of the audit binary with these arguments (`$SID` = the case session),
        // as a terminal running `mizar --resume <id>` would; the single-instance channel hands them to
        // the running instance and the second process exits.
        const args = s.relaunch_args.map((x) => String(x).split("$SID").join(caseSid ?? ""));
        const r = spawnSync(auditBinaryPath(LAUNCHER), args, { windowsHide: true, timeout: 30000, env: { ...process.env, ...backgroundWindowEnv() } });
        res.steps.push(`relaunch ${args.join(" ")}: exit ${r.status}`);
      } else if (s.restart) {
        // B765: the app restarts under a session that keeps working in Claude Code's background
        if (!restartTwin || (s.mac_only && process.platform !== "darwin")) {
          // `mac_only`: a restart only the macOS run needs; elsewhere the case goes on without it and is
          // judged whole. Any other case cannot be judged without its restart.
          res.steps.push(`restart: ${s.mac_only ? "passed over, macOS only" : "NOT ON THIS PLATFORM"}`);
          if (!s.mac_only) res.error ??= "restart: not on this platform";
        } else {
          // `stop_between`: Claude Code stopped the idle session while Mizar was closed, so the start wakes it (B927)
          const between = s.stop_between ? () => spawnSync("claude", ["stop", caseSid.slice(0, 8)], { stdio: "ignore", timeout: 20000, windowsHide: true }) : null;
          logFrom = Date.now();
          res.steps.push(`restart: ${await restartTwin(twinIsolated, between)}`);
          // a woken or resumed session may ask for its folder's trust again; the card would cover the box
          for (const t0 = Date.now(); Date.now() - t0 < (s.settle_ms ?? 8000); ) {
            const yes = page.locator(".lc-grid > .lc-pane [data-testid=pty-auq-card]").getByText(/I trust this folder/).first();
            if (await yes.isVisible().catch(() => false)) {
              await yes.click({ timeout: 1000 }).catch(() => {});
              res.steps.push("restart: Claude Code asked for the folder's trust again; answered Yes");
              await sleep(2000);
            } else await sleep(500);
          }
          composer = casePane().locator("[data-testid=composer]").first();
          await follow();
        }
      } else if (s.open_more) {
        // D0100: more panes of this project, each with a turn of its own (`$N` = its number)
        const opened = [];
        for (let k = 1; k <= s.open_more; k++) {
          const had = await gridPaneIds();
          await page.locator(`[data-agent-id="${agentId(c)}"]`).first().click({ timeout: 5000 });
          let id = null;
          for (let i = 0; i < 45 && !id; i++) {
            await sleep(1000);
            id = newPaneIds(had, await gridPaneIds())?.[0] ?? null;
          }
          if (!id || id.startsWith("#")) throw new Error(`open_more: pane ${k} never came`);
          const box = page.locator(`${paneSelector(id)} [data-testid=composer]`).first();
          for (let i = 0, quiet = 0; i < 60 && quiet < 4; i++) {
            const trust = page.locator(`${paneSelector(id)} [data-testid=pty-auq-card]`).getByText(/I trust this folder/).first();
            if (await trust.isVisible().catch(() => false)) await trust.click().catch(() => {});
            else quiet = (await box.isVisible().catch(() => false)) ? quiet + 1 : 0;
            await sleep(1000);
          }
          await box.click({ timeout: 5000 }).catch(() => {});
          await box.fill(String(s.each).split("$N").join(String(k)));
          await page.keyboard.press("Enter");
          turns++;
          opened.push(id);
        }
        const waiting = new Set(opened);
        for (let i = 0; i < 90 && waiting.size; i++) {
          for (const id of waiting) if (/· done \d/.test(await page.locator(paneSelector(id)).first().innerText().catch(() => ""))) waiting.delete(id);
          await sleep(1000);
        }
        res.steps.push(`open_more: ${opened.length} pane(s), ${waiting.size} without an answer`);
        if (waiting.size) res.error ??= `open_more: ${waiting.size} pane(s) without an answer in 90 s`;
      } else if (s.attach_elsewhere) {
        // B610: another terminal takes the session, in a console nobody sees
        if (process.platform !== "win32") throw new Error("attach_elsewhere: Windows only");
        const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `(Start-Process -FilePath claude -ArgumentList 'attach','${caseSid.slice(0, 8)}' -WindowStyle Hidden -PassThru).Id`], { encoding: "utf8", timeout: 30000, windowsHide: true });
        const other = Number(/\d+/.exec(r.stdout ?? "")?.[0]);
        if (!other) throw new Error(`attach_elsewhere: ${(r.stderr ?? "").slice(0, 160)}`);
        elsewhere.push(other);
        res.steps.push(`attach_elsewhere: pid ${other}`);
      } else if (s.expect_log) {
        // what the app's own log says since the case began or its last restart
        const lines = appLogSince(logFrom);
        const bad = s.expect_log.absent && lines.find((l) => new RegExp(s.expect_log.absent.split("$SID").join(caseSid ?? "")).test(l));
        const missing = s.expect_log.present && !lines.some((l) => new RegExp(s.expect_log.present.split("$SID").join(caseSid ?? "")).test(l));
        const verdict = bad ? `FOUND ${bad.slice(0, 200)}` : missing ? `MISSING /${s.expect_log.present}/` : `ok (${lines.length} lines)`;
        res.steps.push(`expect_log ${s.what ?? ""}: ${verdict}`);
        if (bad || missing || !lines.length) res.error ??= `expect_log ${s.what ?? ""}: ${lines.length ? verdict : "no log line at all"}`;
      } else if (s.sample) {
        // his "the chat jumps up and down" (2.12): the transcript's scroll geometry and its tail read
        // through the driver's query verb every `every_ms` while the turn runs, a row per change, until
        // `until` (a regex on the tail) or `ms`; the record goes whole into the case's folder
        // B855 (12.12, C54: "0 changes in 25 s", passed): on Windows there is no UI driver, so the
        // element is read in the page (the same answer's shape); `$PANE` = the case's pane; a
        // sampler that read nothing fails the case
        const query = (sel) =>
          page.drv?.query ? page.drv.query(sel) : typeof page.evaluate === "function" ? page.evaluate(queryInPage, sel) : Promise.resolve(null);
        const target = fillPaneSelector(s.sample, paneCss());
        const t0 = Date.now();
        const until = s.until ? new RegExp(s.until, "i") : null;
        const rows = [];
        let last = "";
        let reads = 0;
        let misses = 0;
        while (Date.now() - t0 < (s.ms ?? 60000)) {
          const q = await query(target).catch(() => null);
          if (q?.ok) reads++;
          else misses++;
          if (q?.ok) {
            const text = String(q.text ?? "");
            const tail = text.replace(/\s+/g, " ").slice(-90);
            const k = `${q.scrollHeight}|${Math.round(q.scrollTop ?? 0)}|${text.length}|${tail}`;
            // `more`: other elements' heights (and a little of their text) beside it - which one comes and goes
            const extra = [];
            for (const [name, sel] of Object.entries(s.more ?? {})) {
              const m = await query(fillPaneSelector(sel, paneCss())).catch(() => null);
              extra.push(m && m.ok !== false && m.rect ? `${name}:${Math.round(m.rect.height ?? m.rect.h ?? 0)}:${String(m.text ?? "").replace(/\s+/g, " ").slice(0, 50)}` : `${name}:-`);
            }
            const kk = `${k}|${extra.join("|")}`;
            if (kk !== last) {
              last = kk;
              rows.push([Date.now() - t0, q.scrollHeight, Math.round(q.scrollTop ?? 0), q.clientHeight, text.length, tail, ...extra]);
            }
            if (until && until.test(tail)) break;
          }
          await sleep(s.every_ms ?? 80);
        }
        writeFileSync(join(dir, s.save_as ?? "sample.json"), JSON.stringify(rows));
        res.steps.push(`sample: ${rows.length} changes in ${Math.round((Date.now() - t0) / 1000)} s (${reads} reads, ${misses} misses)`);
        const empty = sampleVerdict(rows, { reads, misses, sel: target });
        if (empty) {
          log(`  ${c.id}: ${empty}`);
          res.error ??= empty;
        }
      } else if (s.wait_ms) {
        await sleep(s.wait_ms);
      } else if (s.wait_for) {
        // B855 (12.12: C33 "sleep 30", C32 "Agent", C15 "plan mode" matched the runner's own words;
        // C34's "· done \d" an earlier turn's line): only what comes after the case's latest message,
        // its own messages taken out, counts - on the pane and on Claude Code's screen alike
        const re = new RegExp(s.wait_for, "i");
        const pane = casePane();
        let hit = false;
        // B621: `poll_ms` for a moment that passes quickly (a message absorbed before the model reads it)
        const pollMs = s.poll_ms ?? 1000;
        const tries = Math.ceil(((s.timeout_s ?? 90) * 1000) / pollMs);
        for (let i = 0; i < tries && !hit; i++) {
          hit = waitHit(re, await pane.innerText().catch(() => ""), sent);
          if (!hit && pollMs >= 1000 && i % 4 === 3) hit = waitHit(re, screenBody(await ccScreen()), sent);
          if (!hit) await sleep(pollMs);
        }
        res.steps.push(`wait_for ${s.wait_for}: ${hit ? "seen" : "NOT SEEN"}`);
        if (!hit) log(`  ${c.id}: wait_for /${s.wait_for}/ not seen in the pane`);
        if (!hit && s.must) res.error ??= `wait_for /${s.wait_for}/ not seen`;
        // B318: the moment a wait is met is the card the next step answers - the shots after a send
        // or an answer never caught it (C01, C04's whole-file Write card).
        // B714: not for a quick moment - the shots and the screen take ~2 s, and S5's Stop came after
        // the reply it had to beat; the step after it is what must be on time.
        if (hit && s.poll_ms === undefined) await record(c, dir, `${tag}-seen`);
      } else if (s.answer) {
        // "Type something: <text>" = pick the own-text row, type the text, Enter
        const own = /^Type something:\s*(.*)$/s.exec(s.answer);
        // the card draws "Type something" as its own text field (placeholder "Your own answer…")
        // Audit 2026-11-20: `:text()` is a substring match and `.last()` took the LAST hit, so
        // "Yes" clicked "Yes, and switch to auto mode" and the cases after it ran in auto mode.
        // An option whose text IS the answer wins; the substring match only when none is.
        const scopes = [`${paneCss()} [data-testid=pty-auq-card]`, "[data-testid=auq-modal]", "[role=dialog]"];
        const exact = page.locator(scopes.map((sc) => `${sc} :text-is("${s.answer}")`).join(", ")).first();
        const loose = page.locator(scopes.map((sc) => `${sc} :text("${s.answer}")`).join(", ")).last();
        const opt = own
          ? page.locator(`${paneCss()} [data-testid=pty-auq-card] input[placeholder^='Your own answer'], ${paneCss()} [data-testid=pty-auq-card] textarea[placeholder^='Your own answer']`).last()
          : (await exact.count().catch(() => 0)) > 0
            ? exact
            : loose;
        let ok = false;
        for (let i = 0; i < 15 && !ok; i++) {
          ok = await opt.click({ timeout: 1000 }).then(() => true, () => false);
          if (!ok) await sleep(1000);
        }
        if (ok && own) {
          await opt.fill(own[1]);
          await page.keyboard.press("Enter");
        }
        res.steps.push(`answer ${s.answer}: ${ok ? "clicked" : "NOT FOUND"}`);
      } else if (s.answer_if_card) {
        // B318: a card Claude Code may or may not show (C02: 2.1.309 asks again for the second
        // command). Answered when it comes within `within_s`, recorded as absent otherwise.
        // B585 (25, readers audit): the same substring trap as `answer` above - C02's "Yes" clicked
        // "Yes, and switch to auto mode"; an option whose text IS the answer wins.
        const exactIf = page.locator(`${paneCss()} [data-testid=pty-auq-card] :text-is("${s.answer_if_card}")`).first();
        const looseIf = page.locator(`${paneCss()} [data-testid=pty-auq-card] :text("${s.answer_if_card}")`).last();
        let ok = false;
        for (let i = 0; i < (s.within_s ?? 20) && !ok; i++) {
          const opt = (await exactIf.count().catch(() => 0)) > 0 ? exactIf : looseIf;
          if (await opt.isVisible().catch(() => false)) {
            await record(c, dir, `${tag}-seen`);
            ok = await opt.click({ timeout: 1000 }).then(() => true, () => false);
          }
          if (!ok) await sleep(1000);
        }
        res.steps.push(`answer_if_card ${s.answer_if_card}: ${ok ? "clicked" : "no card"}`);
      } else if (s.eval !== undefined || s.expect_eval !== undefined) {
        // B628 / B629: a page-side script (`eval`, its value logged) or a condition the page must
        // reach within `timeout_s` (`expect_eval`, else the case fails) - what a state the pane's
        // text does not show (an inbox group, an attention event) is checked by.
        // B633: `$SID` / `$DIR` = the case session and its folder (a check through the app's own IPC)
        // B855: `$PANE` = the case's pane element (a script reads it, never `document`'s first match)
        const src = fillCaseScript(s.eval ?? s.expect_eval, { sid: caseSid ?? "", dir: caseDir(c), paneSel: paneCss() });
        const run = () => (typeof page.evaluate === "function" ? page.evaluate((code) => (0, eval)(code), src) : page.runScript(src));
        if (s.eval !== undefined) {
          const v = await run().catch((e) => `ERROR ${e.message}`);
          res.steps.push(`eval: ${JSON.stringify(v)?.slice(0, 200)}`);
          // a value longer than the step line (a frame sampler's record) goes whole into the case's folder
          if (s.save_as) writeFileSync(join(dir, s.save_as), typeof v === "string" ? v : JSON.stringify(v));
        } else {
          let v = null;
          for (let i = 0; i < (s.timeout_s ?? 10) * 2 && !v; i++) {
            v = await run().catch(() => null);
            if (!v) await sleep(500);
          }
          res.steps.push(`expect_eval ${s.what ?? src.slice(0, 60)}: ${v ? `ok ${JSON.stringify(v).slice(0, 160)}` : "NOT REACHED"}`);
          if (!v) res.error ??= `expect_eval not reached: ${s.what ?? src.slice(0, 80)}`;
        }
      } else if (s.click) {
        // B855: `$PANE` = the case's pane, so a click lands in it and not in another pane's copy
        // `hover`: what must be under the pointer first (a row that shows its buttons then); `must`: a click that
        // found nothing fails the case
        if (s.hover) await page.locator(fillPaneSelector(s.hover, paneCss())).last().hover?.({ timeout: 3000 }).catch(() => {});
        const target = page.locator(fillPaneSelector(s.click, paneCss())).last();
        await hoverPaneHeader(target);
        const ok = await target.click({ timeout: 8000 }).then(() => true, () => false);
        res.steps.push(`click ${s.click}: ${ok ? "ok" : "NOT FOUND"}`);
        if (!ok && s.must) res.error ??= `click ${s.click}: not found`;
      } else if (s.resume_copy) {
        // B482 part 2 (owner 2026-11-08: "load old sessions and compare how Claude Code rendered them
        // with how Mizar renders them"): a COPY of a transcript - never the original, which a
        // resume would append to - goes into this case's project folder under a new id, its own id
        // and folder rewritten, and is resumed through the orchestrator (no turn is spent).
        const src = resolve(s.resume_copy);
        const oldId = src.replace(/^.*[\\/]/, "").replace(/\.jsonl$/, "");
        const newId = crypto.randomUUID();
        const folder = caseDir(c);
        const slugDir = join(homedir(), ".claude", "projects", ccProjectSlug(folder));
        mkdirSync(slugDir, { recursive: true });
        const text = readFileSync(src, "utf8");
        const cwdOf = /"cwd":"((?:[^"\\]|\\.)*)"/.exec(text)?.[1];
        let copy = text.split(oldId).join(newId);
        if (cwdOf) copy = copy.split(`"cwd":"${cwdOf}"`).join(`"cwd":${JSON.stringify(folder)}`);
        writeFileSync(join(slugDir, `${newId}.jsonl`), copy);
        // resumed the way he does it - the /resume picker, its row - so the pane is a real one (an
        // orchestrator spawn starts the session without a pane in this window)
        await composer.click({ timeout: 5000 }).catch(() => {});
        await composer.fill("/resume");
        await page.keyboard.press("Enter");
        const row = page.locator(`[data-testid=resume-modal-row][data-session-id="${newId}"] button.lc-resume-main`).first();
        let ok = false;
        for (let i = 0; i < 20 && !ok; i++) {
          ok = await row.click({ timeout: 1000 }).then(() => true, () => false);
          if (!ok) await sleep(500);
        }
        // B518: closing a pane asks End / Keep running in background; a case's session ENDS (a kept one
    // would block the next spawn behind the dialog and outlive the run in Claude Code's background).
    await page
      .locator("[data-testid=confirm-choice-end], [data-testid=confirm-confirm]")
      .first()
      .click({ timeout: 2000 })
      .catch(() => {});
        res.steps.push(`resume_copy ${oldId.slice(0, 8)} as ${newId.slice(0, 8)} (${Math.round(text.length / 1024)} KB): ${ok ? "resumed from the picker" : "ROW NOT FOUND"}`);
        await sleep(s.settle_ms ?? 8000);
        // B906: on a busy PC the start outlasts that; the list stays open over the pane until it is over, and
        // a send then went to the list's own button (S3 red, 22.12)
        for (let i = 0; i < 60 && (await page.locator("[data-testid=resume-modal], [data-testid=spawning-quiet], [data-testid=spawning-overlay]").count()); i++) await sleep(1000);
        // B855: a resume that opened its own pane - the case follows it (and closes both at its end)
        const opened = newPaneIds(panesBefore, await gridPaneIds());
        const newest = opened[opened.length - 1];
        if (newest && !newest.startsWith("#") && paneSelector(newest) !== casePaneSel) {
          casePaneSel = paneSelector(newest);
          casePaneId = newest;
          caseSid = newId; // its screen is captured by its own id, not the case's first session's
          composer = casePane().locator("[data-testid=composer]").first();
          res.steps.push("resume_copy: the case follows the resumed pane");
        }
      } else if (s.frames) {
        // B482 (owner 2026-11-08: "compare frame by frame what Mizar shows with what Claude Code
        // shows"): a run of records - the pane, its text, Claude Code's own screen - every `every_ms`,
        // each tagged with its time from the step's start, until `frames` are taken or `until`
        // (a regex on the pane's text) is met.
        const t0 = Date.now();
        const until = s.until ? new RegExp(s.until, "i") : null;
        let taken = 0;
        for (; taken < s.frames; taken++) {
          const at = Date.now();
          const text = await record(c, dir, `${tag}-f${String(taken).padStart(3, "0")}-t${String(Math.round((at - t0) / 100) / 10).padStart(5, "0")}s`);
          if (until && until.test(text)) {
            taken++;
            break;
          }
          await sleep(Math.max(0, (s.every_ms ?? 1000) - (Date.now() - at)));
        }
        res.steps.push(`frames: ${taken} in ${Math.round((Date.now() - t0) / 1000)} s`);
      }
      if (s.shot || s.send !== undefined || s.answer || s.answer_if_card) {
        await sleep(s.settle_ms ?? 1500);
        await follow(); // a take back opens the pane again
        await record(c, dir, `${tag}-${s.shot ?? "after"}`);
      }
      drainNotes(res);
    }
    // the end state: wait for the turn to settle (no working word in the pane), then record
    for (let i = 0; i < (c.end_timeout_s ?? 60); i++) {
      const t = await casePane().innerText().catch(() => "");
      if (!/working \d|esc to interrupt/i.test(t)) break;
      await sleep(1000);
    }
    await sleep(1500);
    await record(c, dir, "99-end");
  } catch (e) {
    res.error = String(e?.message ?? e);
    log(`  ${c.id}: ERROR ${res.error}`);
    await record(c, dir, "error").catch(() => {});
  }
  // a dialog the case left open covers the rows the next one clicks (C48's, six cases lost behind it)
  for (let i = 0; i < 3 && (await page.locator("[role=dialog]").first().isVisible().catch(() => false)); i++) {
    await page.keyboard.press("Escape").catch(() => {});
    await sleep(600);
  }
  // B855: every pane the case opened closes (a failed case's too), so the next case starts alone;
  // 12.12 left C30's and C35's second panes open through C49
  const leftOpen = await closeCasePanes(panesBefore).catch(() => -1);
  if (leftOpen) {
    res.steps.push(`close: ${leftOpen < 0 ? "the grid could not be read" : `${leftOpen} pane(s) of this case LEFT OPEN`}`);
    log(`  ${c.id}: panes of this case left open (${leftOpen})`);
  }
  for (const p of elsewhere) stopByPid(p);
  if (!flag("keep")) stopSessionsIn([caseDir(c)]);
  if (keepUserSettings(`after ${c.id}`)) res.userSettingsRestored = true;
  drainNotes(res);
  results.push(res);
  writeFileSync(join(OUT, "results.json"), JSON.stringify(results, null, 2));
}

log(`\nqa-run: ${results.length} case(s), ${turns} turn(s) (~$${(turns * USD_PER_TURN).toFixed(2)} by the guard's ceiling)`);
// B626 send set (D0024): each sent message in Claude Code's transcript once and in the pane once
if (process.argv.includes("--count-sends")) {
  const counted = [];
  for (const c of cases) {
    const sendSteps = (c.steps ?? []).filter((s) => typeof s.send === "string");
    const sent = sendSteps.map((s) => s.send);
    if (!sent.length) continue;
    const rows = userRowsIn(join(homedir(), ".claude", "projects", ccProjectSlug(caseDir(c))));
    const paneFile = join(OUT, c.id, "99-end-pane.txt");
    const pane = existsSync(paneFile) ? readFileSync(paneFile, "utf8") : "";
    // a bubble that scrolled out of the list is not in the last text (S4's, above a long /context): it is
    // counted where the case last saw it
    const seen = existsSync(join(OUT, c.id)) ? readdirSync(join(OUT, c.id)).filter((f) => f.endsWith("-pane.txt")).map((f) => countCase(sent, rows, readFileSync(join(OUT, c.id, f), "utf8"))) : [];
    countCase(sent, rows, pane).map((r, i) => (r.bubbles ? r : { ...r, bubbles: Math.max(0, ...seen.map((v) => v[i].bubbles)) })).forEach((r, i) => counted.push({ id: c.id, ...r, ...(sendSteps[i].expect ? { expect: sendSteps[i].expect } : {}) }));
  }
  writeFileSync(join(OUT, "sends.json"), JSON.stringify(counted, null, 2));
  for (const r of counted) log(`  ${sendRight(r) ? "ok  " : "BAD "} ${r.id} transcript ${r.transcript} bubbles ${r.bubbles}  ${r.text.slice(0, 70)}`);
  const bad = counted.filter((r) => !sendRight(r));
  log(bad.length ? `send-check: ${bad.length} of ${counted.length} message(s) not exactly once` : `send-check: all ${counted.length} message(s) exactly once`);
  if (bad.length || results.some((r) => r.error)) process.exitCode = 1;
}
await browser?.close().catch(() => {});
stop();
// The cases' sessions run in Claude Code's background and outlive the instance: stop each one whose
// folder is this run's scratch (they showed in his own sidebar and held the folder against the rm).
// On Windows the AUDIT instance's session hosts outlive it too (a host breaks away from the job on
// purpose): end those - only the ones run from the audit instance's own folder, never his.
if (!flag("keep") && process.platform === "win32") {
  const ps = `Get-CimInstance Win32_Process -Filter "Name='claude-session-host.exe'" | Where-Object { $_.ExecutablePath -like '*${AUDIT_IDENTIFIER}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`;
  spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { stdio: "ignore", timeout: 30000 });
}
if (!flag("keep")) stopSessionsIn([SCRATCH, ...FRESH.values()]);
// the throwaway projects and their Claude Code transcript folders
if (!flag("keep")) {
  for (const c of cases) {
    const slug = ccProjectSlug(caseDir(c));
    rmSync(join(homedir(), ".claude", "projects", slug), { recursive: true, force: true });
  }
  // B855: the fresh folders live outside the scratch (each named qa-fresh-<pid>-<case> by this run)
  removeFreshFolders();
  // a stopped session lets go of its folder a moment later (EPERM on the first try)
  rmSync(SCRATCH, { recursive: true, force: true, maxRetries: 10, retryDelay: 1000 });
}
