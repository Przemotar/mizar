#!/usr/bin/env node
// B618 (measurement only): the probe mod through the real app. The audit instance (its own
// identity, never his launcher) starts with CLAUDE_CODE_PLUGIN_DIRS naming the probe mod, so the
// sessions its panes start carry it with no change to Mizar; a pane is opened on a scratch folder,
// one prompt is typed into the composer and sent, and the run reports whether the mod's log saw
// the session, the prompt and the turn end, and when the page showed the answer.
//
//   node scripts/probes/mod-probe/mizar.mjs [--exe <audit exe>] [--cwd <trusted scratch folder>]
//
// The audit config dir is shared with another agent's runs: its agents-config.yaml is backed up and
// restored byte for byte. The background session this run started is stopped with `claude stop`.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { auditBinaryPath, auditConfigDir, backgroundWindowEnv, backgroundWindowHide, parseTasklistPids, scratchRoot } from "../../../e2e/audit-instance.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const LAUNCHER = resolve(HERE, "..", "..", "..");
const { chromium } = createRequire(join(LAUNCHER, "package.json"))("playwright-core");
const argv = process.argv.slice(2);
const arg = (n, d) => {
  const i = argv.indexOf(`--${n}`);
  return i > -1 && argv[i + 1] ? argv[i + 1] : d;
};
const EXE = arg("exe", auditBinaryPath(LAUNCHER));
const CWD = arg("cwd", join(scratchRoot(), "mod-probe"));
const PLUGIN = join(HERE, "plugin");
const OUT = join(PLUGIN, "out");
const HOOK_PORT = Number(arg("port", "1449"));
const CDP_PORT = Number(arg("cdp", "9336"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (m) => console.log(`[mod-probe] ${m}`);

if (process.platform !== "win32") {
  console.log("SKIP: CDP attach needs WebView2 (Windows)");
  process.exit(3);
}
const image = EXE.split(/[\\/]/).pop();
const running = parseTasklistPids(spawnSync("tasklist", ["/FI", `IMAGENAME eq ${image}`, "/FO", "CSV", "/NH"], { encoding: "utf8" }).stdout ?? "");
if (running.length) {
  console.log(`SKIP: ${image} is already running (pid ${running.join(", ")}); not this probe's to stop`);
  process.exit(3);
}

const CONFIG_DIR = auditConfigDir();
const CONFIG = join(CONFIG_DIR, "agents-config.yaml");
const backup = existsSync(CONFIG) ? readFileSync(CONFIG) : null;
mkdirSync(CONFIG_DIR, { recursive: true });
mkdirSync(CWD, { recursive: true });
writeFileSync(
  CONFIG,
  ["agents:", "  - id: modprobe", "    label: Modprobe", `    working_dir: ${CWD}`, "    locked: false", "    default_model: haiku-4-5", '    default_permission: "on"', "    default_effort: auto", ""].join("\n"),
);
const before = new Set(existsSync(OUT) ? readdirSync(OUT) : []);
const t0 = Date.now();
const child = spawn(EXE, [], {
  windowsHide: backgroundWindowHide(),
  detached: true,
  stdio: "ignore",
  env: {
    ...process.env,
    ...backgroundWindowEnv(),
    CLAUDE_CODE_PLUGIN_DIRS: PLUGIN,
    LC_HOOK_PORT: String(HOOK_PORT),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${CDP_PORT}`,
  },
});
child.unref();
say(`started pid ${child.pid}`);

const modLines = (file) => readFileSync(join(OUT, file), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const newLog = () => (existsSync(OUT) ? readdirSync(OUT).find((f) => !before.has(f)) : undefined);
let browser = null;
let verdict = "FAIL: did not reach the measurement";
let file;
try {
  for (let i = 0; i < 600 && !browser; i++) {
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP_PORT}`).catch(() => null);
    if (!browser) await sleep(50);
  }
  if (!browser) throw new Error("CDP never answered");
  let page = null;
  for (let i = 0; i < 200 && !page; i++) {
    page = browser.contexts()[0]?.pages().find((p) => p.url() !== "about:blank") ?? null;
    if (!page) await sleep(50);
  }
  if (!page) throw new Error("no app page");
  await page.waitForFunction(() => !!document.querySelector('[data-agent-id="modprobe"]'), null, { timeout: 30000 });
  await page.evaluate(() => [...document.querySelectorAll("button")].find((b) => /Got it/.test(b.textContent ?? ""))?.click());
  // One click opens one pane; a second click would open another session.
  await page.evaluate(() => document.querySelector('[data-agent-id="modprobe"]')?.click());
  for (let i = 0; i < 90 && !file; i++) {
    await sleep(500);
    file = newLog();
  }
  if (!file) throw new Error("the mod never logged a session start: not loaded into the pane's session");
  say(`mod log ${file} (session.start ${modLines(file)[0].t - t0} ms after the app started)`);
  await page.waitForSelector('textarea[data-testid="composer"]', { timeout: 30000 });
  await sleep(3000);
  await page.click('textarea[data-testid="composer"]');
  await page.keyboard.type("Reply with exactly one word: pong");
  const sentAt = Date.now();
  await page.keyboard.press("Enter");
  let shownAt = null;
  let done = null;
  for (let i = 0; i < 1200 && !(shownAt && done); i++) {
    // the answer is a line of its own; the prompt holds the word too, inside a sentence
    if (!shownAt && (await page.evaluate(() => document.body.innerText.split("\n").some((l) => l.trim().toLowerCase() === "pong")))) shownAt = Date.now();
    done = modLines(file).find((l) => l.ev === "turn.complete") ?? null;
    await sleep(50);
  }
  const lines = modLines(file);
  const submit = lines.find((l) => l.ev === "prompt.submit");
  say(`events: ${lines.map((l) => l.ev).join(", ")}`);
  if (!submit || !done) throw new Error("the mod did not see the prompt and the turn end");
  if (arg("shot", null)) await page.screenshot({ path: arg("shot", null) }).catch(() => {});
  verdict =
    `PASS: in a Mizar pane the mod saw session.start, prompt.submit (+${submit.t - sentAt} ms after Enter) and ` +
    `turn.complete (+${done.t - sentAt} ms); the page showed the answer at +${shownAt ? shownAt - sentAt : "never"} ms`;
} catch (e) {
  verdict = `FAIL: ${e}`;
} finally {
  await browser?.close().catch(() => {});
  const r = spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { encoding: "utf8" });
  say(`stopped pid ${child.pid} (taskkill ${r.status})`);
  // every live background session in the probe's own scratch folder: the pane this run opened, and
  // any pane the audit instance restored from an earlier run (a resume keeps its id and log name)
  const listed = spawnSync("claude", ["agents", "--json", "--all"], { encoding: "utf8", shell: true }).stdout ?? "[]";
  let rows = [];
  try {
    const j = JSON.parse(listed);
    rows = Array.isArray(j) ? j : (j.sessions ?? []);
  } catch {
    say("claude agents --json gave no list; stop the probe folder's sessions by hand");
  }
  for (const s of rows.filter((x) => x.kind === "background" && x.pid && resolve(x.cwd ?? "") === resolve(CWD))) {
    const r = spawnSync("claude", ["stop", s.id], { encoding: "utf8", shell: true });
    say(`claude stop ${s.id}: ${(r.stdout || r.stderr).trim()}`);
  }
  if (backup) writeFileSync(CONFIG, backup);
  else rmSync(CONFIG, { force: true });
}
console.log(verdict);
process.exit(verdict.startsWith("PASS") ? 0 : 1);
