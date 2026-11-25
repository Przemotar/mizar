#!/usr/bin/env node
/**
 * probe-viewer-width-s829.mjs — is the subagent viewer's EMPTY body at 820 px a width bug or a race?
 *
 * `g3-subagent-viewer-inpane-narrow-light.png` showed the viewer open — blue border, breadcrumb,
 * `running` — with a completely blank conversation area, while the same agent at 1440 px rendered a
 * full transcript. Two explanations fit one observation: the list measures 0 in a narrow container
 * (the react-virtuoso class), or the shot simply fired before the transcript resolved. A defect
 * report must not pick one by taste.
 *
 * So: open the viewer at several widths, in both themes, and sample the rendered message count at
 * 0.5 / 1.5 / 3.0 / 5.0 s. A width that is still empty at 5 s while a wider one filled at 0.5 s is a
 * width bug; every width filling eventually is a race, and the numbers say which.
 *
 * Prints a table. No verdict line — the reader draws it. Usage: node e2e/probe-viewer-width-s829.mjs
 */
import { createServer } from "node:http";
import { readFile, readdir } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { join, extname, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import os from "node:os";

const __dirname = dirname(fileURLToPath(import.meta.url));
const LAUNCHER = resolve(__dirname, "..");
const DIST = join(LAUNCHER, "dist");
const CHROME = process.env.LC_CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const { chromium } = createRequire(join(LAUNCHER, "package.json"))("playwright-core");

// --- the same real transcripts state-shots uses, loaded the same way ---------------------------
async function findDir() {
  const projects = join(os.homedir(), ".claude", "projects");
  let best = null;
  for (const proj of await readdir(projects)) {
    let sessions = [];
    try {
      sessions = await readdir(join(projects, proj));
    } catch {
      continue;
    }
    for (const s of sessions) {
      const sub = join(projects, proj, s, "subagents");
      if (!existsSync(sub)) continue;
      const n = (await readdir(sub)).filter((f) => f.endsWith(".jsonl")).length;
      if (!best || n > best.count) best = { dir: sub, count: n, parent: s };
    }
  }
  return best;
}
function blocksOf(msg) {
  const c = msg?.content;
  if (typeof c === "string") return [{ kind: "text", text: c, tool_use_id: null, tool_name: null, tool_input: null, tool_result_content: null, is_error: null }];
  if (!Array.isArray(c)) return [];
  return c.map((b) => ({
    kind: b.type ?? "text",
    text: typeof b.text === "string" ? b.text : typeof b.thinking === "string" ? b.thinking : null,
    tool_use_id: b.id ?? b.tool_use_id ?? null,
    tool_name: b.name ?? null,
    tool_input: b.input ?? null,
    tool_result_content: typeof b.content === "string" ? b.content : b.content ? JSON.stringify(b.content).slice(0, 4000) : null,
    is_error: typeof b.is_error === "boolean" ? b.is_error : null,
  }));
}
const found = await findDir();
const files = (await readdir(found.dir)).filter((f) => f.endsWith(".jsonl")).sort();
const transcripts = {};
let firstAgent = null;
for (const f of files) {
  const agentId = f.replace(/^agent-/, "").replace(/\.jsonl$/, "");
  const msgs = [];
  for (const line of readFileSync(join(found.dir, f), "utf8").split("\n").filter(Boolean)) {
    let r;
    try {
      r = JSON.parse(line);
    } catch {
      continue;
    }
    if (r.type !== "user" && r.type !== "assistant") continue;
    msgs.push({ role: r.message?.role ?? r.type, blocks: blocksOf(r.message), timestamp: r.timestamp ?? null });
  }
  if (!msgs.length) continue;
  if (!firstAgent) firstAgent = agentId;
  transcripts[agentId] = { agent_id: agentId, path: join(found.dir, f), messages: msgs.slice(-200), agent_type: "general-purpose", description: "probe", model: "opus", last_activity_ms: Date.now() };
}
console.log(`transcript under test: ${firstAgent} (${transcripts[firstAgent].messages.length} messages)\n`);

const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".png": "image/png", ".json": "application/json" };
const server = createServer(async (req, res) => {
  let p = req.url.split("?")[0];
  if (p === "/") p = "/index.html";
  try {
    const d = await readFile(join(DIST, p));
    res.writeHead(200, { "Content-Type": MIME[extname(p)] ?? "application/octet-stream" });
    res.end(d);
  } catch {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(await readFile(join(DIST, "index.html")));
  }
});
await new Promise((ok) => server.listen(14993, ok));

const browser = await chromium.launch({ executablePath: CHROME });
const SAMPLES = [500, 1500, 3000, 5000];

console.log("width x height  theme   messages rendered at 0.5s / 1.5s / 3.0s / 5.0s   bodyH  scrollH");
for (const theme of ["dark", "light"]) {
  for (const [w, h] of [[1440, 900], [1100, 800], [820, 720], [700, 700]]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: theme });
    await ctx.addInitScript(`window.__T = ${JSON.stringify(transcripts)};`);
    const page = await ctx.newPage();
    // The own-window route renders the viewer with no pane, no strip, no click to race with — the
    // narrowest possible reproduction of "does the conversation body fill".
    await ctx.addInitScript(`
      (() => {
        let cbId = 0;
        window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
        window.__TAURI_INTERNALS__ = {
          metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
          plugins: {},
          transformCallback: (cb) => { const id = ++cbId; window["_" + id] = cb; return id; },
          invoke: (cmd, args = {}) => {
            if (cmd === "plugin:event|listen") return Promise.resolve(++cbId);
            if (cmd.startsWith("plugin:")) return Promise.resolve(cmd.endsWith("theme") ? "dark" : null);
            if (cmd === "subagent_transcript") {
              const t = window.__T[args.agentId];
              return t ? Promise.resolve(t) : Promise.reject("SUBAGENT_TRANSCRIPT_NOT_FOUND:x");
            }
            if (cmd === "auth_check") return Promise.resolve({ authenticated: true });
            if (cmd === "list_agents") return Promise.resolve([]);
            return Promise.resolve(null);
          },
        };
      })();
    `);
    await page.goto(`http://localhost:14993/?subagent=${firstAgent}&parent=${found.parent}`, { waitUntil: "networkidle" });
    await page.evaluate((t) => {
      if (t === "dark") document.documentElement.classList.add("dark");
      else document.documentElement.classList.remove("dark");
    }, theme);
    const counts = [];
    let prev = 0;
    for (const at of SAMPLES) {
      await page.waitForTimeout(at - prev);
      prev = at;
      counts.push(
        await page.evaluate(() => {
          const body = document.querySelector("[data-testid='subagent-conversation']");
          if (!body) return -1;
          return body.querySelectorAll("[data-index], article, li, .message, [class*='row']").length;
        }),
      );
    }
    const geom = await page.evaluate(() => {
      const b = document.querySelector("[data-testid='subagent-conversation']");
      if (!b) return { h: -1, s: -1 };
      return { h: Math.round(b.getBoundingClientRect().height), s: b.scrollHeight };
    });
    console.log(
      `${String(w).padStart(4)} x ${String(h).padStart(3)}   ${theme.padEnd(6)}  ${counts.map((c) => String(c).padStart(5)).join(" / ")}      ${String(geom.h).padStart(4)}  ${String(geom.s).padStart(6)}`,
    );
    await ctx.close();
  }
}
// --- part 2: the IN-PANE overlay, which is the surface the blank shot actually came from --------
//
// Part 1 clears the own-window route at every width, so if the in-pane overlay blanks at 820 px the
// difference is the overlay, not the viewer. The other candidate is that the narrow shot simply
// entered a DIFFERENT row — one with no transcript — because the row buttons reflow. So this pass
// enters a NAMED agent (the one part 1 just rendered 97+ messages for) via its own row, and reports
// the breadcrumb it landed on alongside the count. A blank body under the right breadcrumb is a
// width bug; a blank body under a different breadcrumb is the probe's own click, not a defect.
console.log("\n== in-pane overlay: same agent, entered from the strip ==");
console.log("width  theme   breadcrumb                                        msgs@1.5s  msgs@4s  pending");
const entries = Object.values(transcripts).map((t, i) => ({
  agent_id: t.agent_id,
  tool_use_id: `tu_${t.agent_id}`,
  agent_type: "general-purpose",
  description: `probe agent ${i + 1}`,
  model: "opus",
  spawn_depth: 1,
  last_activity_ms: t.last_activity_ms,
  has_transcript: true,
  last_line: "probe",
}));
const target = entries.find((e) => e.agent_id === firstAgent);

for (const theme of ["dark", "light"]) {
  for (const [w, h] of [[1440, 900], [820, 720]]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: theme });
    await ctx.addInitScript(`
      window.__T = ${JSON.stringify(transcripts)};
      window.__E = ${JSON.stringify(entries)};
      window.localStorage.setItem("cl-onboarding-dismissed-v1", "true");
      (() => {
        let cbId = 0; const listeners = [];
        window.__mockEmit = (ev, payload) => {
          let n = 0;
          for (const l of listeners) if (l.event === ev && typeof window["_" + l.handlerId] === "function") { window["_" + l.handlerId]({ event: ev, id: l.handlerId, payload }); n++; }
          return n;
        };
        const agents = [{ id: "alpha", label: "alpha", working_dir: "a", locked: false, default_model: "opus-5", default_permission: "on", default_effort: "auto" }];
        const map = {
          auth_check: () => ({ authenticated: true }),
          list_agents: () => agents,
          spawn_session: () => ({ session_id: "s1", agent_id: "alpha", working_dir: "/m", spawned_at: new Date().toISOString() }),
          list_subagents: () => window.__E,
          subagent_transcript: (a) => window.__T[a.agentId] ?? Promise.reject("SUBAGENT_TRANSCRIPT_NOT_FOUND:x"),
          read_quota_state: () => null,
          claude_account: () => ({ email: "x@y.z", plan: "Max" }),
          repo_freshness: () => ({ status: "current", commits_behind: 0 }),
          build_freshness: () => ({ status: "current" }),
        };
        window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
        window.__TAURI_INTERNALS__ = {
          metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
          plugins: {},
          transformCallback: (cb) => { const id = ++cbId; window["_" + id] = cb; return id; },
          invoke: (cmd, args = {}) => {
            if (cmd === "plugin:event|listen") { listeners.push({ event: args.event, handlerId: args.handler }); return Promise.resolve(++cbId); }
            if (cmd.startsWith("plugin:")) return Promise.resolve(cmd.endsWith("theme") ? "dark" : null);
            if (map[cmd]) return Promise.resolve(map[cmd](args));
            return Promise.resolve(null);
          },
        };
      })();
    `);
    const page = await ctx.newPage();
    await page.goto("http://localhost:14993/", { waitUntil: "networkidle" });
    await page.evaluate((t) => {
      if (t === "dark") document.documentElement.classList.add("dark");
      else document.documentElement.classList.remove("dark");
    }, theme);
    await page.waitForTimeout(500);
    const c = await page.getByText("alpha", { exact: true }).count();
    await page.getByText("alpha", { exact: true }).nth(c > 1 ? 1 : 0).click({ force: true });
    await page.waitForTimeout(600);
    // one Agent dispatch per entry, so the strip has the rows
    await page.evaluate(
      ([sid, es]) =>
        window.__mockEmit("claude-stream:" + sid, {
          type: "stdout",
          line: JSON.stringify({
            type: "assistant",
            message: { id: "m1", role: "assistant", model: "claude-opus-5", content: es.map((e) => ({ type: "tool_use", id: e.tool_use_id, name: "Agent", input: { subagent_type: e.agent_type, description: e.description } })) },
          }),
        }),
      ["s1", entries],
    );
    await page.waitForTimeout(1200);
    // Enter the TARGET row by its own description, not by button index.
    const row = page.locator("[data-testid='subagent-strip']").locator("*", { hasText: target.description });
    let entered = false;
    const enters = page.locator("[data-testid='subagent-strip'] button");
    const n = await enters.count();
    for (let i = 0; i < n && !entered; i++) {
      const label = (await enters.nth(i).innerText().catch(() => "")).trim();
      if (label !== "enter") continue;
      await enters.nth(i).click({ force: true }).catch(() => {});
      await page.waitForTimeout(400);
      entered = (await page.locator("[data-testid='subagent-viewer']").count()) > 0;
    }
    void row;
    const count = async () =>
      page.evaluate(() => {
        const b = document.querySelector("[data-testid='subagent-conversation']");
        return b ? b.querySelectorAll("[data-index], article, li, .message, [class*='row']").length : -1;
      });
    await page.waitForTimeout(1100);
    const at15 = await count();
    await page.waitForTimeout(2500);
    const at40 = await count();
    const crumb = (await page.locator("[data-testid='subagent-breadcrumb']").first().innerText().catch(() => "(none)")).replace(/\s+/g, " ").trim();
    const pending = await page.locator("[data-testid='subagent-pending']").count();
    console.log(`${String(w).padStart(4)}  ${theme.padEnd(6)}  ${crumb.slice(0, 48).padEnd(48)}  ${String(at15).padStart(8)}  ${String(at40).padStart(7)}  ${pending}`);
    await ctx.close();
  }
}

await browser.close();
server.close();
