// B609 (report 2026-11-24-1502): how many processes does Mizar start per minute with N panes open?
// Windows only. Runs the AUDIT instance (its own identifier, config and port; never his copy) inside
// a job object (scripts/perf/job-count.ps1), which counts every process the app starts - git, shells,
// helpers, WebView2's own - while the session hosts leave the job as they always do, so what Claude
// Code itself starts is not counted. Throwaway git projects (mock names) with Claude Code idle in
// them: no prompt is sent, nothing is spent.
//
//   node scripts/perf/spawn-rate.mjs [--panes 5] [--minutes 3] [--idle-minutes 1] [--out <dir>]
//
// Build the audit instance first (CONTRIBUTING § Auditing a second instance). Prints `spawns:` lines
// (per minute with no pane, then with the panes, and the short-lived images seen) and writes
// <out>/spawn-rate.json. Cleans up: the sessions are ended, the app stopped, the projects, their
// transcripts and the audit config removed, ~/.claude/settings.json written back if it moved.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { auditBinaryPath, auditConfigDir, backgroundWindowEnv, mainLauncherPids, scratchRoot, stopByPid } from "../../e2e/audit-instance.mjs";
import { ccProjectSlug } from "../../e2e/cc-project-slug.mjs";
import { hoverPaneHeader } from "../../e2e/qa-case-pane.mjs";

if (process.platform !== "win32") {
  console.error("spawn-rate: Windows only (a job object counts the processes)");
  process.exit(2);
}
const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : dflt;
};
const PANES = Number(arg("panes", 5));
const MINUTES = Number(arg("minutes", 3));
const IDLE_MINUTES = Number(arg("idle-minutes", 1));
const OUT = resolve(arg("out", join(process.env.TEMP ?? ".", "spawn-rate")));
const PORT = Number(arg("port", 1461));
const CDP = Number(arg("cdp", 9461));
const LAUNCHER = resolve(import.meta.dirname, "../..");
const BIN = auditBinaryPath(LAUNCHER);
const CONFIG_DIR = auditConfigDir();
const SCRATCH = join(scratchRoot(), `spawn-rate-${process.pid}`);
const NAMES = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta", "theta"].slice(0, PANES);
const USER_SETTINGS = join(homedir(), ".claude", "settings.json");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (s) => console.log(s);

if (!existsSync(BIN)) {
  console.error(`spawn-rate: no audit binary at ${BIN}`);
  process.exit(2);
}
if (existsSync(join(CONFIG_DIR, "agents-config.yaml"))) {
  console.error(`spawn-rate: ${CONFIG_DIR} already has a project list (another audit run?) - not touched`);
  process.exit(2);
}
mkdirSync(OUT, { recursive: true });
const configExisted = existsSync(CONFIG_DIR);
const settingsBefore = existsSync(USER_SETTINGS) ? readFileSync(USER_SETTINGS, "utf8") : null;

// the throwaway projects: a git repository each (the polls Mizar runs need one), Claude Code idle
const git = (cwd, ...a) => spawnSync("git", ["-c", "user.email=a@mock", "-c", "user.name=alpha", ...a], { cwd, windowsHide: true });
for (const n of NAMES) {
  const d = join(SCRATCH, n);
  mkdirSync(join(d, ".claude"), { recursive: true });
  writeFileSync(join(d, "README.md"), `# ${n}\n`);
  writeFileSync(join(d, ".claude", "settings.json"), JSON.stringify({ model: "haiku", permissions: { defaultMode: "default" }, disableAllHooks: true }, null, 2));
  git(d, "init", "-q");
  git(d, "add", ".");
  git(d, "commit", "-q", "-m", "start");
}
mkdirSync(CONFIG_DIR, { recursive: true });
writeFileSync(
  join(CONFIG_DIR, "agents-config.yaml"),
  ["agents:", ...NAMES.flatMap((n) => [`  - id: sr-${n}`, `    label: ${n}`, `    working_dir: ${join(SCRATCH, n)}`, "    locked: false", "    default_model: haiku", '    default_permission: "on"', "    default_effort: auto"]), ""].join("\n"),
);

// the app inside the job
const PROTECTED = mainLauncherPids();
const samples = [];
const births = [];
let appPid = null;
const counter = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(LAUNCHER, "scripts", "perf", "job-count.ps1"), "-Exe", BIN, "-Arguments", "--audit-driver"], {
  windowsHide: true,
  env: {
    ...process.env,
    ...backgroundWindowEnv(),
    LC_HOOK_PORT: String(PORT),
    LC_AUDIT_DRIVER: "1",
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${CDP} --disable-backgrounding-occluded-windows --disable-renderer-backgrounding`,
    WEBVIEW2_USER_DATA_FOLDER: join(process.env.TEMP ?? ".", `wv2-spawn-rate-${CDP}`),
  },
});
let buf = "";
counter.stdout.on("data", (d) => {
  buf += d;
  let nl;
  while ((nl = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line.startsWith("{")) continue;
    try {
      const j = JSON.parse(line);
      if (j.started) appPid = j.started;
      else if (j.new) births.push({ t: j.t, what: `${j.parent} > ${j.new}`, cmd: j.cmd ?? "" });
      else samples.push({ t: j.t, total: j.total });
    } catch {
      // a partial line from PowerShell: the next sample follows
    }
  }
});
counter.stderr.on("data", (d) => process.stderr.write(`job-count: ${d}`));

const totalNow = () => samples.at(-1)?.total ?? 0;
/** Processes the job took in a window of `ms` (its own count), and each one's parent > image. */
const measure = async (ms) => {
  const t0 = samples.at(-1);
  const from = Date.now();
  await sleep(ms);
  const by = {};
  for (const b of births) if (b.t >= from && b.t < from + ms) by[b.what] = (by[b.what] ?? 0) + 1;
  const started = totalNow() - (t0?.total ?? 0);
  const perMin = (n) => Math.round((n / (ms / 60000)) * 10) / 10;
  const kinds = Object.fromEntries(Object.entries(by).sort((a, b) => b[1] - a[1]).map(([k, n]) => [k, perMin(n)]));
  // the git calls by their command (the folder and paths cut: what is asked, not where)
  const git = {};
  for (const b of births) {
    if (b.t < from || b.t >= from + ms || !/> git\.exe$/.test(b.what)) continue;
    const what = b.cmd.replace(/^.*?git(\.exe)?"?\s+/i, "").replace(/-c \S+\s+/g, "").split(/\s+/).filter((w) => !/[\\/:]/.test(w)).slice(0, 5).join(" ");
    git[what] = (git[what] ?? 0) + 1;
  }
  const gitPerMinute = Object.fromEntries(Object.entries(git).sort((a, b) => b[1] - a[1]).map(([k, n]) => [k, perMin(n)]));
  return { started, perMinute: perMin(started), perMinuteByKind: kinds, gitPerMinute };
};

let browser = null;
const result = { panes: PANES, minutes: MINUTES, idleMinutes: IDLE_MINUTES, at: new Date().toISOString() };
try {
  for (let i = 0; i < 60 && !appPid; i++) await sleep(500);
  if (!appPid) throw new Error("the audit instance did not start");
  for (let i = 0; i < 40 && !browser; i++) {
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP}`).catch(() => null);
    if (!browser) await sleep(1000);
  }
  if (!browser) throw new Error("the audit webview never exposed CDP");
  const page = browser.contexts()[0].pages()[0];
  await page.waitForSelector(`[data-agent-id="sr-${NAMES[0]}"]`, { timeout: 60000 });
  await sleep(10000);
  log(`spawns: measuring ${IDLE_MINUTES} min with no pane`);
  result.noPane = await measure(IDLE_MINUTES * 60000);
  log(`spawns: no pane: ${result.noPane.started} in ${IDLE_MINUTES} min = ${result.noPane.perMinute}/min`);
  for (const n of NAMES) {
    const before = await page.locator(".lc-grid > .lc-pane").count();
    for (let i = 0; i < 30; i++) {
      if (i % 10 === 0) await page.locator(`[data-agent-id="sr-${n}"]`).first().click({ timeout: 2000 }).catch(() => {});
      await sleep(1000);
      if ((await page.locator(".lc-grid > .lc-pane").count()) > before) break;
    }
  }
  const panes = await page.locator(".lc-grid > .lc-pane").count();
  result.panesOpen = panes;
  log(`spawns: ${panes} pane(s) open; settling 30 s`);
  await sleep(30000);
  log(`spawns: measuring ${MINUTES} min with ${panes} panes`);
  result.withPanes = await measure(MINUTES * 60000);
  log(`spawns: ${panes} panes: ${result.withPanes.started} in ${MINUTES} min = ${result.withPanes.perMinute}/min`);
  log(`spawns: per minute by parent > image: ${JSON.stringify(result.withPanes.perMinuteByKind)}`);
  log(`spawns: git per minute by command: ${JSON.stringify(result.withPanes.gitPerMinute)}`);
  // end the sessions (a kept one would outlive the run in Claude Code's background)
  for (let i = 0; i < panes + 2; i++) {
    const close = page.locator(".lc-grid > .lc-pane").last().locator("button[aria-label='Close session']");
    if (!(await close.count())) break;
    await hoverPaneHeader(close);
    await close.click().catch(() => {});
    await sleep(800);
    await page.locator("[data-testid=confirm-choice-end], [data-testid=confirm-confirm]").first().click({ timeout: 2000 }).catch(() => {});
    await sleep(1500);
  }
} catch (e) {
  result.error = String(e?.message ?? e);
  log(`spawns: ERROR ${result.error}`);
} finally {
  writeFileSync(join(OUT, "spawn-rate.json"), JSON.stringify(result, null, 2));
  await browser?.close().catch(() => {});
  if (appPid) log(`stop: ${JSON.stringify(stopByPid(appPid, { guardPids: PROTECTED }))}`);
  await sleep(2000);
  counter.kill();
  for (const n of NAMES) rmSync(join(homedir(), ".claude", "projects", ccProjectSlug(join(SCRATCH, n))), { recursive: true, force: true });
  rmSync(SCRATCH, { recursive: true, force: true });
  if (configExisted) rmSync(join(CONFIG_DIR, "agents-config.yaml"), { force: true });
  else rmSync(CONFIG_DIR, { recursive: true, force: true });
  if (settingsBefore !== null && readFileSync(USER_SETTINGS, "utf8") !== settingsBefore) {
    writeFileSync(USER_SETTINGS, settingsBefore);
    log("spawns: ~/.claude/settings.json had changed - written back");
  }
  log(`spawns: written ${join(OUT, "spawn-rate.json")}`);
}
