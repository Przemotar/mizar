// B395 (owner 2026-11-01, translated: "it lags terribly with several sessions - now I have 54
// sessions; when I un-minimized a session and then maximized the whole app it lagged badly").
// A states file for the gate's runner (one browser, `--jobs 1`):
//   `pnpm gate --jobs 1 --states scripts/perf/scale.mjs --out <dir>`   (PERF_CPU=4 slows the CPU 4x)
// SCALE_SESSIONS (12 = the tabs store's cap on open panes; his "54 sessions" are sidebar sessions,
// which this scenario does not model) with long conversations at his window; SCALE_VISIBLE (6) stay
// in the grid, the rest are minimized to the dock (the header's "Minimize this pane to the dock"),
// where they stay mounted and parked off-screen (T1828 / B231). Then:
//   1. idle: main-thread ms/s for 4 s with nothing changing;
//   2. live: a tool row every 300 ms in SCALE_STREAMING (8) sessions, 2 of them visible: ms/s;
//   3. a session back from the dock (its dock chip), then the window maximized (1400x800 ->
//      2048x1112) and restored: ms from the action to the first settled frame (two rAFs), the longest
//      task and the main thread's busy / layout / style time in the 2 s after it (as window.mjs).
// Prints `scale:` lines and writes `<out>/scale.json`.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { OUT } from "../gate/env.mjs";
import { convo } from "../gate/fixtures.mjs";
import { step, spawnAgent, settle } from "../gate/harness.mjs";
import { longConvo, emit } from "../gate/helpers.mjs";

const NAMES = ["alpha", "beta", "repo", "sandbox"];
const SESSIONS = Number(process.env.SCALE_SESSIONS ?? 12);
const VISIBLE = Number(process.env.SCALE_VISIBLE ?? 6);
const STREAMING = Number(process.env.SCALE_STREAMING ?? 6);
const CPU = Number(process.env.PERF_CPU ?? 1);

const metrics = async (cdp) => {
  const { metrics: m } = await cdp.send("Performance.getMetrics");
  const g = (k) => m.find((x) => x.name === k)?.value ?? 0;
  return { script: g("ScriptDuration"), layout: g("LayoutDuration"), style: g("RecalcStyleDuration"), task: g("TaskDuration"), layouts: g("LayoutCount"), styles: g("RecalcStyleCount"), t: g("Timestamp") };
};
const rate = async (p, cdp, secs) => {
  const a = await metrics(cdp);
  await p.waitForTimeout(secs * 1000);
  const b = await metrics(cdp);
  const per = (k) => Math.round(((b[k] - a[k]) / (b.t - a.t)) * 1000 * 10) / 10;
  return { taskMsPerSec: per("task"), scriptMsPerSec: per("script"), styleMsPerSec: per("style"), layoutMsPerSec: per("layout"), stylesPerSec: Math.round((b.styles - a.styles) / (b.t - a.t)), layoutsPerSec: Math.round((b.layouts - a.layouts) / (b.t - a.t)) };
};

const startRows = (p, sessions) =>
  p.evaluate((ss) => {
    let n = 0;
    window.__scale = window.setInterval(() => {
      n += 1;
      for (const s2 of ss) {
        const id = `tu_sc_${s2}_${n}`;
        const out = (ev) => window.__mockEmit("claude-stream:" + s2, { type: "stdout", line: JSON.stringify(ev) });
        out({ type: "assistant", message: { id: `msg_sc_${s2}_${n}`, role: "assistant", model: "claude-fable-5", content: [{ type: "tool_use", id, name: "Bash", input: { command: `node tools/run.mjs --case ${n}`, description: `Run case ${n}` } }] } });
        out({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: `case ${n}: ok\n`.repeat(3) }] } });
      }
    }, 300);
  }, sessions);

/** One action; ms to the settled frame, the longest task and the busy / layout / style ms in the 2 s after it. */
const timed = async (p, cdp, name, act) => {
  const m0 = await metrics(cdp);
  const t0 = await p.evaluate(() => { window.__lt = []; return performance.now(); });
  await act();
  const frameMs = await p.evaluate(
    (t) => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(() => res(Math.round(performance.now() - t))))),
    t0,
  );
  await p.waitForTimeout(2000);
  const m1 = await metrics(cdp);
  const tasks = await p.evaluate(() => window.__lt);
  const ms = (k) => Math.round((m1[k] - m0[k]) * 1000);
  const row = { action: name, frameMs, longestTaskMs: Math.round(tasks.reduce((m, e) => Math.max(m, e.dur), 0)), busyMs2s: ms("task"), layoutMs: ms("layout"), layouts: m1.layouts - m0.layouts, styleMs: ms("style"), styles: m1.styles - m0.styles };
  console.log(`    scale: ${JSON.stringify(row)}`);
  return row;
};

await step("scale-sessions-dark", {
  width: 2048,
  height: 1112,
  platform: "win",
  drive: async (p) => {
    const t0 = Date.now();
    for (let i = 0; i < SESSIONS; i++) await spawnAgent(p, NAMES[i % NAMES.length]);
    const sessions = Array.from({ length: SESSIONS }, (_, i) => `mock-sess-${i + 1}`);
    for (const [i, s] of sessions.entries()) await emit(p, s, longConvo(NAMES[i % NAMES.length], s), 0);
    // the streaming ones get a turn in flight: the first two visible panes and the first hidden ones
    const streaming = [...sessions.slice(0, 2), ...sessions.slice(VISIBLE, VISIBLE + STREAMING - 2)];
    for (const s of streaming) {
      await p.evaluate((s2) => window.dispatchEvent(new CustomEvent("lc-local-user-msg", { detail: { sessionId: s2, text: "next step" } })), s);
      await emit(p, s, convo.slice(0, 3).map((ev) => ({ ...ev, session_id: s })), 0);
    }
    // minimize every pane past the visible ones (the header button; the grid lays the rest out again)
    const panes = p.locator(".lc-grid > .lc-pane:not([data-minimized])");
    while ((await panes.count()) > VISIBLE) {
      await panes.nth(VISIBLE).locator("[data-testid='pane-minimize']").first().click({ force: true });
      await p.waitForTimeout(40);
    }
    // the dock strip shows with the sidebar hidden (B129: an open sidebar lists the minimized ones itself)
    if ((await p.locator("[data-testid='pane-dock']").count()) === 0) await p.locator("[data-testid='sidebar-toggle']").first().click();
    await settle(p, 1500);
    const setupS = Math.round((Date.now() - t0) / 1000);
    const cdp = await p.context().newCDPSession(p);
    await cdp.send("Performance.enable");
    if (CPU > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU });
    await p.evaluate(() => {
      window.__lt = [];
      new PerformanceObserver((list) => { for (const e of list.getEntries()) window.__lt.push({ start: e.startTime, dur: e.duration }); }).observe({ type: "longtask", buffered: false });
    });
    const census = await p.evaluate(() => {
      const all = [...document.querySelectorAll(".lc-grid > .lc-pane")];
      const parked = all.filter((el) => el.hasAttribute("data-minimized"));
      const nodes = (els) => els.reduce((n, el) => n + el.getElementsByTagName("*").length, 0);
      return { total: document.getElementsByTagName("*").length, panes: all.length, parked: parked.length, parkedNodes: nodes(parked), visibleNodes: nodes(all.filter((el) => !el.hasAttribute("data-minimized"))), parkedRows: parked.reduce((n, el) => n + el.querySelectorAll(".lc-stream-view [data-index]").length, 0), dockChips: document.querySelectorAll("[data-testid='dock-chip']").length };
    });
    console.log(`    scale-census: ${JSON.stringify({ ...census, setupS, cpu: CPU })}`);
    await p.setViewportSize({ width: 1400, height: 800 });
    await settle(p, 1500);
    // SCALE_TRACE=1: a timeline trace of 2 idle seconds summed by event kind (where the ms/s go)
    if (process.env.SCALE_TRACE) {
      let traced = [];
      cdp.on("Tracing.dataCollected", (ev) => { traced = traced.concat(ev.value); });
      await cdp.send("Tracing.start", { traceConfig: { includedCategories: ["devtools.timeline", "disabled-by-default-devtools.timeline"] }, transferMode: "ReportEvents" });
      await p.waitForTimeout(2000);
      const done = new Promise((res) => cdp.once("Tracing.tracingComplete", res));
      await cdp.send("Tracing.end");
      await done;
      const byName = new Map();
      // the main thread = the thread with the most RunTask time (compositor threads run tasks too)
      const perTid = new Map();
      for (const e of traced) if (e.name === "RunTask" && e.dur) perTid.set(e.tid, (perTid.get(e.tid) ?? 0) + e.dur);
      const names = new Map(traced.filter((e) => e.ph === "M" && e.name === "thread_name").map((e) => [e.tid, e.args?.name]));
      const top = [...perTid.entries()].sort((x, y) => y[1] - x[1]).slice(0, 4);
      console.log(`    scale-trace threads by RunTask (2 s): ${top.map(([tid, us]) => `${names.get(tid) ?? tid} ${(us / 1000).toFixed(0)} ms`).join(", ")}`);
      const mainTid = [...names.entries()].find(([, n]) => n === "CrRendererMain")?.[0] ?? top[0]?.[0];
      for (const e of traced) {
        if (e.ph !== "X" || !e.dur || e.tid !== mainTid) continue;
        byName.set(e.name, (byName.get(e.name) ?? 0) + e.dur / 1000);
      }
      console.log(`    scale-trace (2 s idle, ${names.get(mainTid) ?? mainTid}, ms): ${[...byName.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([k, v]) => `${k} ${v.toFixed(0)}`).join(", ")}`);
    }
    const idle = await rate(p, cdp, 4);
    console.log(`    scale: ${JSON.stringify({ idle })}`);
    await startRows(p, streaming);
    await p.waitForTimeout(1500);
    const live = await rate(p, cdp, 4);
    console.log(`    scale: ${JSON.stringify({ live, streaming: streaming.length })}`);
    const rows = [];
    const chip = p.locator("[data-testid='dock-chip'] button").first();
    rows.push(await timed(p, cdp, "session back from the dock", () => chip.click()));
    rows.push(await timed(p, cdp, "maximize (1400x800 -> 2048x1112)", () => p.setViewportSize({ width: 2048, height: 1112 })));
    rows.push(await timed(p, cdp, "restore (2048x1112 -> 1400x800)", () => p.setViewportSize({ width: 1400, height: 800 })));
    await p.evaluate(() => window.clearInterval(window.__scale));
    const figures = { scaleIdleMsPerSec: idle.taskMsPerSec, scaleLiveMsPerSec: live.taskMsPerSec, scaleUndockMs: rows[0].frameMs, scaleMaximizeMs: rows[1].frameMs, scaleRestoreMs: rows[2].frameMs };
    console.log(`    scale-figures: ${JSON.stringify({ ...figures, cpu: CPU })}`);
    writeFileSync(join(OUT, "scale.json"), JSON.stringify({ at: new Date().toISOString(), cpu: CPU, sessions: SESSIONS, visible: VISIBLE, census, idle, live, actions: rows, figures }, null, 2) + "\n");
  },
});
