#!/usr/bin/env node
/**
 * perf-harness.mjs — headless PERFORMANCE measurement for the launcher's message list (s839).
 *
 * Replays a REAL Claude Code session transcript (~/.claude/projects/<slug>/<uuid>.jsonl, read-only)
 * into N panes of the built frontend, driven by Playwright against the same static-server + Tauri
 * mock `render-audit.mjs` uses, and reports the numbers a perf claim needs:
 *
 *   - DOM nodes (whole document + per transcript)
 *   - mounted rows (Virtuoso `[data-index]`) and mounted diff cards + their rendered <tr> count
 *   - append cost per streamed message: emit → next paint, median / p95 (ms)
 *   - idle main-thread work: CDP Performance ScriptDuration + Layout + RecalcStyle, ms per second
 *   - scroll frame time during a programmatic scroll: median / p95 (ms) and long-frame share
 *   - T1882: COUNTS per interaction (the replay, the scroll, a streamed answer) that do not
 *     depend on how busy the machine is: React commits, DOM mutation records, layouts and style
 *     recalcs
 *   - streaming: the fixture's longest assistant text streamed back as token deltas, one per frame
 *     (the `stream_event` path), with its frame times and counts
 *
 * Usage (from the launcher dir, dist built):
 *   node scripts/perf-harness.mjs --fixture <jsonl> [--fixture <jsonl>] --panes 1,2 --label before
 *   --chrome <path> / LC_CHROME      reuse a local browser (never downloads)
 *   --events N                       cap replayed records (default: all)
 *   --hud                            open the debug perf HUD (s839 obs 14) — its self-cost is the
 *                                    delta in idle scriptMsPerSec against the same run without it
 *   --out <file.json>                write the raw numbers
 *   --trace <file.json>              record a Chrome trace of the scroll window (T1882 step 3: the
 *                                    frames that miss the 8.33 ms / 120 Hz budget, with WHAT each
 *                                    one spent its time on — load it in DevTools > Performance)
 *   --profile-out <file.cpuprofile>  with --profile: also write the raw scroll CPU profile (opens in
 *                                    DevTools > Performance), so the flat self-time list is not the
 *                                    only artifact
 *
 * Read-only w.r.t. the transcripts. Prints a markdown table at the end.
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync, writeFileSync, createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { join, extname, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const __dirname = dirname(fileURLToPath(import.meta.url));
const LAUNCHER = resolve(__dirname, "..");
const DIST_ARG = (() => { const i = process.argv.indexOf("--dist"); return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : null; })();
const DIST = DIST_ARG ? resolve(DIST_ARG) : join(LAUNCHER, "dist");

const argv = process.argv.slice(2);
const arg = (n, d) => {
  const i = argv.indexOf(`--${n}`);
  return i > -1 && argv[i + 1] ? argv[i + 1] : d;
};
const argAll = (n) => argv.reduce((acc, v, i) => (v === `--${n}` && argv[i + 1] ? [...acc, argv[i + 1]] : acc), []);

const FIXTURES = argAll("fixture");
if (!FIXTURES.length && argv[argv.indexOf("--mode") + 1] !== "pty") {
  console.error("perf-harness: --fixture <transcript.jsonl> is required (repeat for more).");
  process.exit(2);
}
const REPEATS = parseInt(arg("repeats", "1"), 10) || 1;
const PANE_COUNTS = (arg("panes", "1,2") ?? "1,2").split(",").map((n) => parseInt(n, 10));
const LABEL = arg("label", "run");
const EVENT_CAP = parseInt(arg("events", "0"), 10) || 0;
const OUT = arg("out", null);
/** `list` (default) = replay a transcript into the message list. `pty` = paint the hidden xterm
 *  emulators the PTY transport mounts per pane and measure their steady-state main-thread cost. */
const MODE = arg("mode", "list");
const PROFILE = argv.includes("--profile");
const PROFILE_OUT = arg("profile-out", null);
const TRACE = arg("trace", null);
/** s839 (owner's real session): his panes ran with "File diffs: Expanded" ON — the collapsed
 *  default the earlier runs measured mounts no diff card at all, so it measured the wrong state.
 *  With this flag the page starts with the switch ON, which is what the owner was looking at. */
const EXPAND_DIFFS = argv.includes("--expand-diffs");
/** How often the synthetic PTY screen is repainted in `--mode pty` (Claude Code repaints its own
 *  status line at a rate nobody has measured; 100 ms is the worst case the poll can face). */
const PAINT_MS = parseInt(arg("paint-ms", "100"), 10);
/** s839 obs 14: start with the debug perf HUD OPEN. Run the same case with and without it and the
 *  difference in \`idle.scriptMsPerSec\` IS the HUD's self-cost — the number it claims in its own
 *  footer, measured from outside instead of taken on trust. */
const HUD = argv.includes("--hud");
if (!existsSync(join(DIST, "index.html"))) {
  console.error(`perf-harness: no built frontend at ${DIST} — run \`npx vite build\` first.`);
  process.exit(3);
}

// ---------- browser ----------
function loadChromium() {
  for (const mod of ["playwright", "playwright-core"]) {
    try {
      const { chromium } = createRequire(join(LAUNCHER, "package.json"))(mod);
      if (chromium) return chromium;
    } catch {
      /* next */
    }
  }
  console.error("perf-harness: no Playwright in the launcher's node_modules.");
  process.exit(3);
}
const LOCAL_BROWSERS = {
  darwin: [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  ],
  linux: ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"],
  win32: ["C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"],
};
function resolveBrowser() {
  const explicit = arg("chrome", null) ?? process.env.LC_CHROME ?? null;
  if (explicit) {
    if (!existsSync(explicit)) {
      console.error(`perf-harness: no browser at ${explicit}`);
      process.exit(3);
    }
    return explicit;
  }
  for (const c of LOCAL_BROWSERS[process.platform] ?? []) if (existsSync(c)) return c;
  return undefined;
}

// ---------- fixture: session JSONL → stream-json lines ----------
/**
 * A Claude Code session JSONL record and a `--output-format stream-json` event share the shape the
 * launcher's reducers read (`type` + `message.content[]`); the session file carries extra bookkeeping
 * records (attachments, modes, titles, file-history) the launcher never renders. Keep the three the
 * pane actually consumes and drop the rest, so the replay is the transcript the operator sees.
 */
async function loadFixture(path) {
  const out = [];
  const rl = createInterface({ input: createReadStream(path, "utf8"), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (rec.type === "assistant" || rec.type === "user") {
      if (!rec.message?.content) continue;
      out.push({ type: rec.type, message: rec.message, session_id: "REPLACE" });
    } else if (rec.type === "system" && rec.subtype === "init") {
      out.push({ type: "system", subtype: "init", session_id: "REPLACE", model: rec.model ?? "claude-opus-5", tools: [], mcp_servers: [], plugins: [] });
    }
    if (EVENT_CAP && out.length >= EVENT_CAP) break;
  }
  return out;
}

// ---------- Tauri mock (same contract as render-audit.mjs) ----------
const MOCK = `
(() => {
  const agents = [
    { id: "alpha", label: "alpha", working_dir: "projects/alpha", locked: false, default_model: "opus-4-8", default_permission: "on", default_effort: "auto" },
    { id: "repo", label: "repo", working_dir: "projects/workspace", locked: false, default_model: "opus-4-8", default_permission: "on", default_effort: "auto" },
    { id: "beta", label: "beta", working_dir: "projects/beta", locked: false, default_model: "sonnet-4-6", default_permission: "on", default_effort: "auto" },
    { id: "sandbox", label: "sandbox", working_dir: "C:/mock/sandbox", locked: false, user_added: true, default_model: "opus-4-8", default_permission: "on", default_effort: "auto" },
  ];
  let cbId = 0;
  const listeners = [];
  window.__mockEmit = (eventName, payload) => {
    let n = 0;
    for (const l of listeners) {
      if (l.event === eventName && typeof window["_" + l.handlerId] === "function") {
        window["_" + l.handlerId]({ event: eventName, id: l.handlerId, payload });
        n++;
      }
    }
    return n;
  };
  let sessionCounter = 0;
  const invokeMap = {
    auth_check: () => ({ authenticated: true }),
    list_agents: () => agents,
    spawn_session: (args) => ({ session_id: "mock-sess-" + (++sessionCounter), agent_id: args.agentId, working_dir: "C:/mock/" + args.agentId, spawned_at: new Date().toISOString() }),
    write_session: () => null,
    pty_send_keys: () => null,
    close_session: () => null,
    list_resumable_sessions: () => [],
    search_sessions: () => [],
    read_prompts_library: () => [],
    list_worktrees: () => [],
    list_slash_commands: () => [],
    get_observability_log: () => [],
    list_observability_sessions: () => [],
    read_usage_log_recent: () => [],
    get_runtime_diagnostics: () => ({ launcher_version: "0.1.1", platform: "darwin", claude_binary_found: true, claude_binary_path: "/mock/claude", cwd: "/mock", config_paths: [], agent_count: 4 }),
    read_agent_claude_md_info: () => null,
    read_quota_state: () => null,
    list_subagents: () => [],
    subagent_usage: () => null,
    cc_default_effort: () => "medium",
    // s839: WITHOUT this the command fell through to \`null\` and every Bash-written file sat on
    // "(reading git...)" forever - so a run with "File diffs: Expanded" ON mounted ZERO diff cards
    // and reported that the diff path costs nothing. It was the mock that was silent, not the app.
    // The owner's launcher has a real git behind this command, so the mock answers like one: a
    // two-hunk, 40-line unified diff, the shape \`git diff\` returns for an edited file.
    // s839 obs 14: the debug perf HUD's sampler. Without it the HUD's 1 Hz invoke resolves to
    // \`null\` and the panel measures nothing — so the harness answers like the real \`ps\` reader,
    // with CPU time that ADVANCES between samples (a constant would make every live % read zero).
    perf_sample: () => {
      const t = Date.now();
      // The real backend rescans the process table once per 10 samples (27 ms) and reads
      // proc_pidinfo on the other nine (~0.3 ms) — the mock bills the same way.
      window.__perfSampleN = (window.__perfSampleN ?? 0) + 1;
      const mk = (pid, role, label, cpuShare, rss, sid) => ({ pid, ppid: 1, role, label, rss_kb: rss, cpu_ms: Math.round(t * cpuShare) % 100000000, elapsed_s: 600, session_id: sid ?? null });
      return { supported: true, note: null, sampled_at_ms: t, sample_cost_ms: window.__perfSampleN % 10 === 1 ? 27.1 : 0.3, launcher_pid: 1000, processes: [
        mk(1000, "launcher", "launcher", 0.12, 483472),
        mk(1001, "webkit", "WebContent", 0.35, 869184),
        mk(1002, "webkit", "GPU", 0.08, 62384),
        mk(1003, "claude", "claude 17d2fd41", 0.09, 240112, "mock-sess-1"),
      ] };
    },
    perf_save_snapshot: () => "/mock/.claude-launcher/perf/snapshot.json",
    git_file_diff: (args) => {
      const path = String(args.path || "f");
      const hunk = (start) => "@@ -" + start + ",20 +" + start + ",20 @@\\n" +
        Array.from({ length: 20 }, (_, i) => (i % 3 === 0 ? "-old " : "+new ") + "line " + (start + i) + " of " + path).join("\\n");
      return { diff: "diff --git a/" + path + " b/" + path + "\\n--- a/" + path + "\\n+++ b/" + path + "\\n" + hunk(1) + "\\n" + hunk(90) + "\\n", source: "HEAD", reason: null, truncated: false };
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener: (event, id) => {
      const i = listeners.findIndex((l) => l.event === event && l.handlerId === id);
      if (i >= 0) listeners.splice(i, 1);
    },
  };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
    plugins: {},
    transformCallback: (cb) => { const id = ++cbId; window["_" + id] = cb; return id; },
    invoke: (cmd, args = {}) => {
      if (cmd === "plugin:event|listen") { listeners.push({ event: args.event, handlerId: args.handler }); return Promise.resolve(++cbId); }
      if (cmd === "plugin:event|unlisten") return Promise.resolve(null);
      if (cmd.startsWith("plugin:window|")) {
        if (cmd.endsWith("is_maximized")) return Promise.resolve(false);
        if (cmd.endsWith("theme")) return Promise.resolve("dark");
        return Promise.resolve(null);
      }
      if (cmd.startsWith("plugin:")) return Promise.resolve(null);
      if (invokeMap[cmd]) return Promise.resolve(invokeMap[cmd](args));
      return Promise.resolve(null);
    },
  };
})();
`;

// ---------- T1882: machine-independent counters (installed before the app's first script) ----------
/**
 * Wall-clock numbers move by tens of percent with machine load (s842); a COUNT of work does not.
 * Three counters, read as deltas around one interaction:
 *   - React commits: a stub of the DevTools global hook. React DOM (production builds included)
 *     calls `onCommitFiberRoot` once per commit when the hook exists, so the stub counts commits
 *     without shipping any profiling build.
 *   - component renders: in the same callback, the committed fiber tree is walked and every
 *     component fiber carrying React's PerformedWork flag (= its function actually ran in this
 *     commit) is counted. A list that re-renders every mounted row on each scroll step shows up
 *     here as a multiple of the row count, however fast the machine is.
 *   - DOM mutation records: one MutationObserver on the whole document.
 *   - layouts and style recalcs: CDP `Performance.getMetrics` LayoutCount / RecalcStyleCount.
 */
const COUNTERS = `
window.__lcCount = { commits: 0, renders: 0, mutations: 0, byName: {} };
// Function, class, forwardRef, memo and simple-memo fibers; flag 1 = PerformedWork.
// A subtree React skipped keeps the child pointer of the previous tree (\`child === alternate.child\`)
// and its fibers still carry the flags of the commit that last rendered them, so the walk stops
// there: only fibers this commit actually processed are looked at.
const LC_COMPONENT_TAGS = new Set([0, 1, 11, 14, 15]);
const lcCountRenders = (root) => {
  const stack = [root.current];
  let n = 0;
  while (stack.length) {
    const f = stack.pop();
    if (LC_COMPONENT_TAGS.has(f.tag) && (f.flags & 1) !== 0) {
      n++;
      // R06: which components, for --by-component (a name per fiber type; memo wraps its inner type).
      const t = f.type && (f.type.type || f.type.render || f.type);
      // A fiber with no alternate is a MOUNT; one with an alternate re-rendered an existing node.
      const name = ((t && (t.displayName || t.name)) || "anonymous") + (f.alternate ? " (update)" : " (mount)");
      window.__lcCount.byName[name] = (window.__lcCount.byName[name] || 0) + 1;
    }
    if (f.sibling) stack.push(f.sibling);
    if (f.child && !(f.alternate && f.alternate.child === f.child)) stack.push(f.child);
  }
  return n;
};
window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
  supportsFiber: true,
  isDisabled: false,
  renderers: new Map(),
  inject() { return 1; },
  onScheduleFiberRoot() {},
  onCommitFiberRoot(_id, root) { window.__lcCount.commits++; window.__lcCount.renders += lcCountRenders(root); },
  onPostCommitFiberRoot() {},
  onCommitFiberUnmount() {},
  checkDCE() {},
};
new MutationObserver((recs) => { window.__lcCount.mutations += recs.length; })
  .observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
`;

// ---------- in-page measurement helpers (stringified, run via page.evaluate) ----------
const PAGE_HELPERS = `
window.__longtasks = [];
try {
  new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__longtasks.push({ t: e.startTime, d: e.duration }); })
    .observe({ entryTypes: ["longtask"] });
} catch (e) { /* no longtask support */ }
window.__perf = {
  marks: () => performance.now(),
  longtasksSince: (t) => {
    const es = window.__longtasks.filter((e) => e.t >= t);
    return { count: es.length, totalMs: +es.reduce((a, e) => a + e.d, 0).toFixed(1), maxMs: +Math.max(0, ...es.map((e) => e.d)).toFixed(1) };
  },
  nextPaint: () => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(() => ok()))),
  feed: async (sid, lines) => {
    const times = [];
    for (const line of lines) {
      const t0 = performance.now();
      window.__mockEmit("claude-stream:" + sid, { type: "stdout", line });
      await window.__perf.nextPaint();
      times.push(performance.now() - t0);
    }
    return times;
  },
  counts: () => {
    const views = Array.from(document.querySelectorAll('[data-testid="transcript"]'));
    const per = views.map((v) => ({
      nodes: v.querySelectorAll("*").length,
      rows: v.querySelectorAll("[data-index]").length,
      diffCards: v.querySelectorAll("table").length,
      diffRows: v.querySelectorAll("table tr").length,
      // s839: a diff body mounted but off screen is the cost this run hunts; a deferred one is a
      // placeholder div instead.
      diffViews: v.querySelectorAll('[data-testid="diff-view"]').length,
      deferred: v.querySelectorAll('[data-testid="diff-deferred"]').length,
      imgs: v.querySelectorAll("img").length,
      scrollHeight: v.scrollHeight,
    }));
    return { documentNodes: document.querySelectorAll("*").length, panes: per };
  },
  /**
   * Paint the hidden 200x50 xterm emulators the PTY transport mounts per pane the way Claude Code
   * paints a working turn: a full-screen redraw every \`intervalMs\`, with only the status line
   * changing between frames. The launcher's per-pane buffer poll reads exactly this screen.
   */
  ptyPaint: (sids, frames, intervalMs) => new Promise((done) => {
    const filler = "  " + "the quick brown fox jumps over the lazy dog ".repeat(4);
    const body = Array.from({ length: 46 }, (_, r) => "\\r\\n" + (r % 7 === 0 ? "\\x1b[2m" + filler + "\\x1b[0m" : filler)).join("");
    let n = 0;
    const tick = () => {
      const screen =
        "\\x1b[H\\x1b[2J" + body +
        "\\r\\n\\r\\n\\x1b[2m\\u2731 Cooking\\u2026 (" + (n + 1) + "s \\u00b7 \\u2193 " + (n * 37) + " tokens \\u00b7 esc to interrupt)\\x1b[0m" +
        "\\r\\n\\x1b[2m  opus-5 \\u00b7 alpha \\u00b7 context 42% \\u00b7 bypass permissions\\x1b[0m";
      for (const sid of sids) window.__mockEmit("session:" + sid, { type: "data", chunk: screen });
      if (++n >= frames) return done(n);
      setTimeout(tick, intervalMs);
    };
    tick();
  }),
  xtermCount: () => document.querySelectorAll(".xterm").length,
  /**
   * T1761 — WHAT WINDOWING MUST NOT COST: the reading position, and a selection.
   *
   * The position is measured against the CONTENT, not against 'scrollTop'. A windowed list changes
   * its own 'scrollHeight' as rows mount, so the same 'scrollTop' denotes different content before
   * and after - the first cut of this probe compared raw offsets and reported +202 / -849 / -446 px
   * for one build, which is the instrument moving, not the app. The anchor is the row at the top of
   * the viewport ('[data-index]', react-virtuoso's own attribute): if that row is still the same
   * distance from the top of the viewport, the operator's place in the conversation survived.
   *
   * Three questions, each answered separately:
   *   drift          park the list, do nothing for a settle window - did the anchor move?
   *   selection      select text in the anchor, wait the same window - is the selection still there?
   *   away-and-back  scroll to the bottom and back - does the anchor come back where it was?
   */
  survivalProbe: async (settleMs) => {
    const view = document.querySelector('[data-testid="transcript"]');
    if (!view) return null;
    const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
    const anchor = () => {
      const v = view.getBoundingClientRect();
      const rows = [...view.querySelectorAll("[data-index]")];
      for (const el of rows) {
        const r = el.getBoundingClientRect();
        if (r.bottom > v.top + 4 && r.height > 8) {
          return { index: el.getAttribute("data-index"), top: Math.round(r.top - v.top) };
        }
      }
      return null;
    };
    const compare = (a, b) => {
      if (!a || !b) return { px: null, why: "no anchored row in the viewport" };
      if (a.index !== b.index) return { px: null, why: "the top row changed (" + a.index + " -> " + b.index + ")" };
      return { px: b.top - a.top, why: "" };
    };

    view.scrollTop = Math.floor(view.scrollHeight * 0.4);
    await window.__perf.nextPaint();
    await sleep(80);
    const a0 = anchor();

    // selection inside the anchored row
    let selectionKept = null;
    let selectedText = "";
    const el = a0 ? view.querySelector('[data-index="' + a0.index + '"]') : null;
    if (el) {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const n = walker.currentNode;
        if ((n.textContent ?? "").trim().length > 20) {
          const range = document.createRange();
          range.setStart(n, 0);
          range.setEnd(n, Math.min(20, n.textContent.length));
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
          selectedText = String(sel);
          break;
        }
      }
    }

    await sleep(settleMs);
    const drift = compare(a0, anchor());
    if (selectedText) selectionKept = String(window.getSelection()) === selectedText;

    const from = view.scrollTop;
    view.scrollTop = view.scrollHeight;
    await window.__perf.nextPaint();
    await sleep(150);
    view.scrollTop = from;
    await window.__perf.nextPaint();
    await sleep(settleMs);
    const back = compare(a0, anchor());

    return {
      anchorIndex: a0?.index ?? null,
      driftPx: drift.px,
      driftNote: drift.why,
      selectionKept,
      selectedChars: selectedText.length,
      returnErrorPx: back.px,
      returnNote: back.why,
    };
  },
  /** T1882: stream \`text\` as text_delta events, one \`chunk\`-sized delta per frame, at the end. */
  streamProbe: async (sid, text, chunk) => {
    const view = document.querySelector('[data-testid="transcript"]');
    if (view) view.scrollTop = view.scrollHeight;
    await window.__perf.nextPaint();
    const frames = [];
    let last = performance.now();
    for (let off = 0; off < text.length; off += chunk) {
      const line = JSON.stringify({
        type: "stream_event",
        message_id: "perf-stream",
        event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: text.slice(off, off + chunk) } },
      });
      window.__mockEmit("claude-stream:" + sid, { type: "stdout", line });
      await new Promise((ok) => requestAnimationFrame(ok));
      const now = performance.now();
      frames.push(now - last);
      last = now;
    }
    // Let the throttled renderer land the last delta before the window closes.
    await new Promise((ok) => setTimeout(ok, 250));
    return frames;
  },
  scrollProbe: async (steps, dy) => {
    const view = document.querySelector('[data-testid="transcript"]');
    if (!view) return null;
    view.scrollTop = view.scrollHeight;
    await window.__perf.nextPaint();
    const frames = [];
    let last = performance.now();
    for (let i = 0; i < steps; i++) {
      await new Promise((ok) => requestAnimationFrame(ok));
      view.scrollBy(0, dy);
      const now = performance.now();
      frames.push(now - last);
      last = now;
    }
    return frames;
  },
};
`;

const q = (arr, p) => {
  if (!arr?.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(2);
};
const median = (a) => q(a, 0.5);

// ---------- static server ----------
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".png": "image/png", ".json": "application/json" };
const server = createServer(async (req, res) => {
  let p = req.url.split("?")[0];
  if (p === "/") p = "/index.html";
  try {
    const data = await readFile(join(DIST, p));
    res.writeHead(200, { "Content-Type": MIME[extname(p)] ?? "application/octet-stream" });
    res.end(data);
  } catch {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(await readFile(join(DIST, "index.html")));
  }
});
const PORT = parseInt(arg("port", "14991"), 10);
await new Promise((ok) => server.listen(PORT, ok));
const URL_ = `http://localhost:${PORT}/`;

const chromium = loadChromium();
const exe = resolveBrowser();
const browser = await chromium.launch(exe ? { executablePath: exe } : {});

async function runCase(fixturePath, events, panes) {
  const ctx = await browser.newContext({ viewport: { width: 1728, height: 1000 }, colorScheme: "dark" });
  await ctx.addInitScript(MOCK);
  await ctx.addInitScript(COUNTERS);
  await ctx.addInitScript(`
    window.localStorage.setItem("theme", "dark");
    window.localStorage.setItem("cl-onboarding-dismissed-v1", "true");
    window.localStorage.setItem("claude-launcher:expand-diffs", ${EXPAND_DIFFS ? '"1"' : '"0"'});
    window.localStorage.setItem("claude-launcher:perf-hud", ${HUD ? '"1"' : '"0"'});
  `);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
  // A page the browser considers backgrounded has its timers throttled, which silently turns a
  // 10/s poll into a 1/s one and reports a cost nobody has.
  await page.bringToFront();
  await page.goto(URL_, { waitUntil: "networkidle" });
  await page.waitForTimeout(600);
  const hidden = await page.evaluate(() => document.hidden);
  if (hidden) console.log("  ! page reports document.hidden — timer throttling may skew this run");
  await page.evaluate(PAGE_HELPERS);

  // Spawn `panes` sessions by clicking the project rows (same affordance render-audit uses).
  const names = ["alpha", "repo", "beta", "sandbox"];
  for (let i = 0; i < panes; i++) {
    // R37: past the four mock projects, open another session in the active pane's project -
    // Ctrl+Shift+T, the user's own shortcut - so a 6- or 12-pane case can be measured.
    if (i >= names.length) {
      await page.keyboard.press("Control+Shift+T");
      await page.waitForTimeout(400);
      continue;
    }
    const name = names[i];
    const occ = await page.getByText(name, { exact: true }).count();
    const target = occ > 1 ? page.getByText(name, { exact: true }).nth(1) : page.getByText(name, { exact: true }).first();
    await target.click({ force: true });
    await page.waitForTimeout(400);
  }
  const sids = Array.from({ length: panes }, (_, i) => `mock-sess-${i + 1}`);

  const cdp0 = await ctx.newCDPSession(page);
  await cdp0.send("Performance.enable");
  const metrics = async () => Object.fromEntries((await cdp0.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
  /** T1882: the counters at one instant; `countDelta` turns two of them into one interaction's work. */
  const countSnap = async () => {
    const m = await metrics();
    const c = await page.evaluate(() => ({ ...window.__lcCount }));
    return {
      counts: { commits: c.commits, renders: c.renders, mutations: c.mutations, layouts: m.LayoutCount ?? 0, styleRecalcs: m.RecalcStyleCount ?? 0 },
      // Main-thread milliseconds by kind: machine-dependent, reported next to the counts so a slow
      // interaction can be split into script / layout / style without opening a trace.
      ms: { script: (m.ScriptDuration ?? 0) * 1000, layout: (m.LayoutDuration ?? 0) * 1000, style: (m.RecalcStyleDuration ?? 0) * 1000, task: (m.TaskDuration ?? 0) * 1000 },
    };
  };
  const countDelta = (a, b) => ({
    ...Object.fromEntries(Object.keys(a.counts).map((k) => [k, b.counts[k] - a.counts[k]])),
    ms: Object.fromEntries(Object.keys(a.ms).map((k) => [k, +(b.ms[k] - a.ms[k]).toFixed(1)])),
  });
  /** Main-thread ms per second of wall clock, between two metric snapshots. */
  const rate = (a, b, secs) => Object.fromEntries(
    ["ScriptDuration", "LayoutDuration", "RecalcStyleDuration", "TaskDuration"].map((k) => [
      k.replace("Duration", "").replace("RecalcStyle", "Style") + "MsPerSec",
      +((((b[k] ?? 0) - (a[k] ?? 0)) / secs) * 1000).toFixed(1),
    ]),
  );

  // --- mode: pty — the hidden per-pane xterm emulators, painted like a working turn. -------------
  if (MODE === "pty") {
    const xterms = await page.evaluate(() => window.__perf.xtermCount());
    const busyMark = await page.evaluate(() => window.__perf.marks());
    const b0 = await metrics();
    if (PROFILE) { await cdp0.send("Profiler.enable"); await cdp0.send("Profiler.setSamplingInterval", { interval: 200 }); await cdp0.send("Profiler.start"); }
    await page.evaluate(([s, f, i]) => window.__perf.ptyPaint(s, f, i), [sids, Math.round(5000 / PAINT_MS), PAINT_MS]);
    const b1 = await metrics();
    if (PROFILE) {
      const { profile } = await cdp0.send("Profiler.stop");
      const self = new Map();
      const byId = new Map(profile.nodes.map((n) => [n.id, n]));
      for (const id of profile.samples ?? []) {
        const n = byId.get(id);
        if (!n) continue;
        const cf = n.callFrame;
        const key = `${cf.functionName || "(anonymous)"} @ ${(cf.url || "").split("/").pop()}:${cf.lineNumber}`;
        self.set(key, (self.get(key) ?? 0) + 1);
      }
      const total = (profile.samples ?? []).length || 1;
      console.log(`  --- CPU profile during the pty paint window (${total} samples, ${panes} pane(s)) ---`);
      for (const [k, v] of [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20)) console.log(`    ${String(((v / total) * 100).toFixed(1)).padStart(5)}%  ${k}`);
    }
    const busy = rate(b0, b1, 5);
    const busyLongtasks = await page.evaluate((t) => window.__perf.longtasksSince(t), busyMark);
    // 12 s of silence puts the poll into its idle backoff; measure the resting cost after that.
    // The waits are broken into 1 s steps with a no-op evaluate between them: a page left entirely
    // alone gets frozen by the browser and its Performance counters then stop moving, which read
    // as a flat 0 ms/s and would have been reported as a perfect score.
    const settle = async (secs) => { for (let i = 0; i < secs; i++) { await page.waitForTimeout(1000); await page.evaluate(() => 0); } };
    await settle(12);
    const i0 = await metrics();
    await settle(5);
    const i1 = await metrics();
    const quiet = rate(i0, i1, 5);
    await ctx.close();
    return { fixture: "pty-paint", panes, events: 0, xterms, busy, busyLongtasks, quiet, pageErrors: errors.slice(0, 3) };
  }

  // Round-robin the replay across panes so every append lands with all panes populated.
  const lines = events.map((e) => JSON.stringify(e));
  const feedMark = await page.evaluate(() => window.__perf.marks());
  const feedCount0 = await countSnap();
  const t0 = Date.now();
  const appendTimes = [];
  const CHUNK = 25;
  for (let off = 0; off < lines.length; off += CHUNK) {
    const chunk = lines.slice(off, off + CHUNK);
    for (const sid of sids) {
      const times = await page.evaluate(([s, ls]) => window.__perf.feed(s, ls), [sid, chunk]);
      appendTimes.push(...times);
    }
  }
  const feedMs = Date.now() - t0;
  const feedCounts = countDelta(feedCount0, await countSnap());
  const feedLongtasks = await page.evaluate((t) => window.__perf.longtasksSince(t), feedMark);
  await page.waitForTimeout(1200);

  const counts = await page.evaluate(() => window.__perf.counts());

  // Idle main-thread work over 5 s (CDP Performance domain).
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Performance.enable");
  const idleMark = await page.evaluate(() => window.__perf.marks());
  const m0 = Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
  await page.waitForTimeout(5000);
  const m1 = Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
  const perSec = (k) => +(((m1[k] ?? 0) - (m0[k] ?? 0)) / 5 * 1000).toFixed(1);
  const idleLongtasks = await page.evaluate((t) => window.__perf.longtasksSince(t), idleMark);
  const idle = { scriptMsPerSec: perSec("ScriptDuration"), layoutMsPerSec: perSec("LayoutDuration"), styleMsPerSec: perSec("RecalcStyleDuration"), taskMsPerSec: perSec("TaskDuration") };

  // s839 obs 14: with --hud the run is only meaningful if the panel is actually ON SCREEN — a
  // silently-closed HUD would report its own absence as "costs nothing". Its own footer figure is
  // printed next to the externally measured delta so the two can be compared.
  if (HUD) {
    const hud = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="perf-hud"]');
      return {
        present: !!el,
        procRows: document.querySelectorAll('[data-testid="perf-hud-proc"]').length,
        footer: el?.querySelector(".lc-perf-hud-footer")?.textContent?.trim() ?? null,
      };
    });
    console.log(`  HUD: ${hud.present ? "on screen" : "NOT RENDERED"} · ${hud.procRows} process row(s) · ${hud.footer ?? "no footer"}`);
  }

  const scrollMark = await page.evaluate(() => window.__perf.marks());
  const scrollCount0 = await countSnap();
  // `--profile` samples the CPU during the scroll and reports the self-time leaders. Build with
  // `--minify false` first, or every frame is named after a one-letter minified symbol.
  if (PROFILE) await cdp0.send("Profiler.enable").then(() => cdp0.send("Profiler.setSamplingInterval", { interval: 200 })).then(() => cdp0.send("Profiler.start"));
  if (TRACE) {
    await browser.startTracing(page, {
      path: TRACE.replace(/(\.json)?$/, `-${panes}p-${Date.now()}.json`),
      categories: ["devtools.timeline", "disabled-by-default-devtools.timeline", "disabled-by-default-devtools.timeline.frame", "blink.user_timing", "v8.execute"],
    });
  }
  const byName0 = argv.includes("--by-component") ? await page.evaluate(() => ({ ...window.__lcCount.byName })) : null;
  const frames = await page.evaluate(() => window.__perf.scrollProbe(120, -500));
  if (TRACE) await browser.stopTracing();
  const scrollCounts = countDelta(scrollCount0, await countSnap());
  // R06: `--by-component` - which components rendered during the scroll, most first.
  if (byName0) {
    const byName1 = await page.evaluate(() => ({ ...window.__lcCount.byName }));
    const top = Object.entries(byName1)
      .map(([k, v]) => [k, v - (byName0[k] ?? 0)])
      .filter(([, d]) => d > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 20);
    console.log(`  --- renders by component during scroll (${panes} pane(s)) ---`);
    for (const [k, d] of top) console.log(`    ${String(d).padStart(6)}  ${k}`);
  }
  if (PROFILE) {
    const { profile } = await cdp0.send("Profiler.stop");
    const self = new Map();
    const byId = new Map(profile.nodes.map((n) => [n.id, n]));
    for (let i = 0; i < (profile.samples ?? []).length; i++) {
      const n = byId.get(profile.samples[i]);
      if (!n) continue;
      const cf = n.callFrame;
      const key = `${cf.functionName || "(anonymous)"} @ ${(cf.url || "").split("/").pop()}:${cf.lineNumber}`;
      self.set(key, (self.get(key) ?? 0) + 1);
    }
    if (PROFILE_OUT) writeFileSync(PROFILE_OUT.replace(/(\.cpuprofile)?$/, `-${panes}p-${Date.now()}.cpuprofile`), JSON.stringify(profile));
    const total = (profile.samples ?? []).length || 1;
    const top = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25);
    console.log(`  --- CPU profile during scroll (${total} samples, ${panes} pane(s)) ---`);
    for (const [k, v] of top) console.log(`    ${String(((v / total) * 100).toFixed(1)).padStart(5)}%  ${k}`);
  }
  const scrollLongtasks = await page.evaluate((t) => window.__perf.longtasksSince(t), scrollMark);
  const scroll = frames ? { medianMs: median(frames.slice(2)), p95Ms: q(frames.slice(2), 0.95), longFramePct: +((frames.slice(2).filter((f) => f > 32).length / (frames.length - 2)) * 100).toFixed(1) } : null;
  // T1761: the reading position and a selection, measured in the same run as the frame times.
  const survival = await page.evaluate(() => window.__perf.survivalProbe(1200));
  if (survival) {
    const px = (v, note) => (v === null ? `unknown (${note})` : `${v}px`);
    console.log(
      `  survival: anchor row ${survival.anchorIndex ?? "?"} · drift ${px(survival.driftPx, survival.driftNote)} after a 1.2s settle` +
        ` · selection ${survival.selectionKept === null ? "no text to select" : survival.selectionKept ? "kept" : "LOST"}` +
        ` · away-and-back ${px(survival.returnErrorPx, survival.returnNote)} off`,
    );
  }

  // The state the operator is actually in while reading: the list stays where the scroll left it
  // (scrolled UP, not at the bottom), nothing is streaming. Anything the app burns here it burns
  // while he is doing nothing but looking at the screen.
  const up0 = await metrics();
  for (let i = 0; i < 5; i++) { await page.waitForTimeout(1000); await page.evaluate(() => 0); }
  const up1 = await metrics();
  const idleScrolledUp = rate(up0, up1, 5);

  // T1758: MEMORY, from the same CDP Performance domain the durations come from. Taken after the
  // scroll, i.e. in the state the operator is left in - a heap read at mount would flatter every
  // case that only grows while he reads. `Nodes` is the engine's own node count; `documentNodes`
  // above is the DOM's, and the two are reported side by side rather than reconciled.
  // T1882 step 1: a long answer while it streams. The fixture's longest assistant text, in 40-char
  // deltas, one per frame — the cost the markdown renderer pays per tick, as counts and frames.
  const longest = events
    .filter((e) => e.type === "assistant")
    .flatMap((e) => (Array.isArray(e.message.content) ? e.message.content : []))
    .filter((b) => b?.type === "text" && typeof b.text === "string")
    .reduce((a, b) => (b.text.length > a.length ? b.text : a), "");
  let stream = null;
  if (longest.length > 0) {
    const streamCount0 = await countSnap();
    const sframes = await page.evaluate(([s, t]) => window.__perf.streamProbe(s, t, 40), [sids[0], longest]);
    const counts = countDelta(streamCount0, await countSnap());
    stream = {
      chars: longest.length,
      deltas: sframes.length,
      medianMs: median(sframes.slice(2)),
      p95Ms: q(sframes.slice(2), 0.95),
      counts,
    };
  }

  const memEnd = await metrics();
  const memory = {
    jsHeapUsedMB: +(((memEnd.JSHeapUsedSize ?? 0) / 1024 / 1024).toFixed(1)),
    jsHeapTotalMB: +(((memEnd.JSHeapTotalSize ?? 0) / 1024 / 1024).toFixed(1)),
    engineNodes: memEnd.Nodes ?? null,
    jsEventListeners: memEnd.JSEventListeners ?? null,
  };

  await ctx.close();
  return {
    memory,
    idleScrolledUp,
    stream,
    fixture: fixturePath.split("/").pop(),
    panes,
    events: events.length,
    feedSeconds: +(feedMs / 1000).toFixed(1),
    appendMedianMs: median(appendTimes),
    appendP95Ms: q(appendTimes, 0.95),
    documentNodes: counts.documentNodes,
    paneNodes: counts.panes.map((p) => p.nodes),
    paneRows: counts.panes.map((p) => p.rows),
    paneDiffCards: counts.panes.map((p) => p.diffCards),
    paneDiffViews: counts.panes.map((p) => p.diffViews),
    paneDeferred: counts.panes.map((p) => p.deferred),
    paneDiffRows: counts.panes.map((p) => p.diffRows),
    paneImgs: counts.panes.map((p) => p.imgs),
    counts: { feed: feedCounts, scroll: scrollCounts },
    feedLongtasks,
    idleLongtasks,
    scrollLongtasks,
    idle,
    scroll,
    survival,
    pageErrors: errors.slice(0, 3),
  };
}

/** commits / DOM mutation records / layouts / style recalcs. */
const fmtCounts = (c) => `${c.commits}c/${c.renders}r/${c.mutations}m/${c.layouts}L/${c.styleRecalcs}S (script ${c.ms.script} layout ${c.ms.layout} style ${c.ms.style} of ${c.ms.task} ms)`;
const results = [];
if (MODE === "pty") {
  for (let rep = 0; rep < REPEATS; rep++)
  for (const panes of PANE_COUNTS) {
    const r = await runCase("pty", [], panes);
    results.push(r);
    console.log(
      `  pty-paint · ${panes} pane(s): xterms ${r.xterms} · BUSY script ${r.busy.ScriptMsPerSec}ms/s task ${r.busy.TaskMsPerSec}ms/s style ${r.busy.StyleMsPerSec} layout ${r.busy.LayoutMsPerSec} (longtasks ${r.busyLongtasks.totalMs}ms/${r.busyLongtasks.count}) · QUIET script ${r.quiet.ScriptMsPerSec}ms/s task ${r.quiet.TaskMsPerSec}ms/s`,
    );
  }
  console.log(`\n### ${LABEL} (pty)\n`);
  console.log("| panes | xterms | busy script ms/s | busy task ms/s | busy style ms/s | quiet script ms/s | quiet task ms/s |");
  console.log("|---|---|---|---|---|---|---|");
  for (const r of results) {
    console.log(`| ${r.panes} | ${r.xterms} | ${r.busy.ScriptMsPerSec} | ${r.busy.TaskMsPerSec} | ${r.busy.StyleMsPerSec} | ${r.quiet.ScriptMsPerSec} | ${r.quiet.TaskMsPerSec} |`);
  }
  if (OUT) writeFileSync(OUT, JSON.stringify({ label: LABEL, mode: "pty", results }, null, 2));
  await browser.close();
  server.close();
  process.exit(0);
}

for (const f of FIXTURES) {
  const events = await loadFixture(f);
  console.log(`perf-harness: ${f.split("/").pop()} → ${events.length} replayable records`);
  // `--repeats N` runs every pane count N times. The main-thread numbers move by tens of percent
  // between identical runs on a busy machine (MEASURED s842: 8.5 → 11.4 ms/s at 4 panes, same
  // build), so anything that turns these into a pass/fail verdict needs more than one sample.
  for (let rep = 0; rep < REPEATS; rep++)
  for (const panes of PANE_COUNTS) {
    const r = await runCase(f, events, panes);
    results.push(r);
    console.log(
      `  ${r.fixture} · ${panes} pane(s): nodes ${r.documentNodes} · rows ${r.paneRows.join("/")} · diffCards ${r.paneDiffCards.join("/")} (${r.paneDiffRows.join("/")} rows) deferred ${r.paneDeferred.join("/")} · append med ${r.appendMedianMs}ms p95 ${r.appendP95Ms}ms · idle script ${r.idle.scriptMsPerSec}ms/s task ${r.idle.taskMsPerSec}ms/s · scroll med ${r.scroll?.medianMs}ms p95 ${r.scroll?.p95Ms}ms long ${r.scroll?.longFramePct}% · idle-scrolled-up script ${r.idleScrolledUp.ScriptMsPerSec}ms/s task ${r.idleScrolledUp.TaskMsPerSec}ms/s · counts feed ${fmtCounts(r.counts.feed)} scroll ${fmtCounts(r.counts.scroll)} · stream ${r.stream ? `${r.stream.chars} chars/${r.stream.deltas} deltas frame med ${r.stream.medianMs}ms p95 ${r.stream.p95Ms}ms ${fmtCounts(r.stream.counts)}` : "no assistant text"} · longtasks feed ${r.feedLongtasks.totalMs}ms/${r.feedLongtasks.count} idle ${r.idleLongtasks.totalMs}ms/${r.idleLongtasks.count} scroll ${r.scrollLongtasks.totalMs}ms/${r.scrollLongtasks.count} (max ${r.scrollLongtasks.maxMs}ms)`,
    );
  }
}

console.log(`\n### ${LABEL}\n`);
console.log("| fixture | panes | DOM nodes | rows mounted | diff cards (tr) | append med/p95 ms | idle script ms/s | idle task ms/s | scroll med/p95 ms | long frames % | scroll longtask ms (max) | JS heap MB | scroll commits / renders / mutations / layouts / style recalcs |");
console.log("|---|---|---|---|---|---|---|---|---|---|---|---|---|");
for (const r of results) {
  console.log(
    `| ${r.fixture.slice(0, 8)} | ${r.panes} | ${r.documentNodes} | ${r.paneRows.join("/")} | ${r.paneDiffCards.join("/")} (${r.paneDiffRows.join("/")}) | ${r.appendMedianMs}/${r.appendP95Ms} | ${r.idle.scriptMsPerSec} | ${r.idle.taskMsPerSec} | ${r.scroll?.medianMs}/${r.scroll?.p95Ms} | ${r.scroll?.longFramePct} | ${r.scrollLongtasks.totalMs} (${r.scrollLongtasks.maxMs}) | ${r.memory?.jsHeapUsedMB} | ${r.counts.scroll.commits} / ${r.counts.scroll.renders} / ${r.counts.scroll.mutations} / ${r.counts.scroll.layouts} / ${r.counts.scroll.styleRecalcs} |`,
  );
}
if (OUT) writeFileSync(OUT, JSON.stringify({ label: LABEL, results }, null, 2));

await browser.close();
server.close();
