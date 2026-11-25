// B263 (owner 2026-10-21: "some optimisation polish - so that clicking and actions are responsive and
// optimised for performance and responsiveness"). A states file for the gate's runner:
//   `pnpm gate --states scripts/perf/interactions.mjs --out <dir>`  (PERF_CPU=4 slows the CPU 4x)
// Four panes with long conversations at his window (2048 x 1112), every one of them working (a tool
// row every 300 ms), then the everyday actions done with real input (Playwright mouse / keyboard).
// Each is timed as the browser's Event Timing API times an interaction (INP: from the input to the
// next paint after its handlers ran): the longest event of the interaction. Good <= 100 ms, the line
// 200 ms. Prints one `perfx:` JSON line per action and run, then the median of the runs per action
// (`perfx-median:`; B290: one run's figures swing 480 vs 677 ms/s on the same build, so a budget can
// only be set on medians; PERFX_RUNS, default 3) and writes `<out>/perfx.json` (runs + medians).
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { OUT } from "../gate/env.mjs";
import { convo } from "../gate/fixtures.mjs";
import { step, spawnAgent, settle } from "../gate/harness.mjs";
import { longConvo, emit } from "../gate/helpers.mjs";

const NAMES = ["alpha", "beta", "repo", "sandbox"];
const CPU = Number(process.env.PERF_CPU ?? 1);
const RUNS = Math.max(1, Number(process.env.PERFX_RUNS ?? 3));

/** The median of the numbers (none -> null). */
const median = (xs) => {
  const v = xs.filter((x) => typeof x === "number").sort((a, b) => a - b);
  if (!v.length) return null;
  return v.length % 2 ? v[(v.length - 1) / 2] : Math.round((v[v.length / 2 - 1] + v[v.length / 2]) / 2);
};

const startRows = (p, sessions) =>
  p.evaluate((ss) => {
    let n = 0;
    window.__perfx = window.setInterval(() => {
      n += 1;
      for (const s2 of ss) {
        const id = `tu_px_${s2}_${n}`;
        const out = (ev) => window.__mockEmit("claude-stream:" + s2, { type: "stdout", line: JSON.stringify(ev) });
        out({ type: "assistant", message: { id: `msg_px_${s2}_${n}`, role: "assistant", model: "claude-fable-5", content: [{ type: "tool_use", id, name: "Bash", input: { command: `node tools/run.mjs --case ${n}`, description: `Run case ${n}` } }] } });
        out({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: `case ${n}: ok\n`.repeat(3) }] } });
      }
    }, 300);
  }, sessions);

// the Event Timing observer: every event of 16 ms or more, with its interaction id
const observe = (p) =>
  p.evaluate(() => {
    window.__px = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries())
        window.__px.push({
          name: e.name,
          start: e.startTime,
          dur: e.duration,
          id: e.interactionId ?? 0,
          proc: e.processingEnd - e.processingStart,
          // where the time went: waiting for the main thread, the handlers, then layout and paint
          delay: e.processingStart - e.startTime,
          paint: e.startTime + e.duration - e.processingEnd,
        });
    }).observe({ type: "event", durationThreshold: 16, buffered: false });
  });

/** Run one action and return the longest interaction it caused (ms), with its processing time. */
const timed = async (p, name, act) => {
  const t0 = await p.evaluate(() => performance.now());
  let ok = true;
  try {
    await act();
  } catch (e) {
    ok = false;
    console.log(`    perfx: ${JSON.stringify({ action: name, skipped: String(e).slice(0, 120) })}`);
  }
  await p.waitForTimeout(700);
  if (!ok) return null;
  const evs = await p.evaluate((t) => window.__px.filter((e) => e.start >= t && e.id > 0), t0);
  const worst = evs.reduce((m, e) => (e.dur > (m?.dur ?? -1) ? e : m), null);
  const row = {
    action: name,
    ms: worst ? Math.round(worst.dur) : 0,
    delayMs: worst ? Math.round(worst.delay) : 0,
    processingMs: worst ? Math.round(worst.proc) : 0,
    paintMs: worst ? Math.round(worst.paint) : 0,
    event: worst?.name ?? "(under 16 ms)",
  };
  console.log(`    perfx: ${JSON.stringify(row)}`);
  return row;
};

const center = async (p, loc) => {
  const b = await loc.boundingBox({ timeout: 3000 });
  if (!b) throw new Error("not on screen");
  return { x: b.x + b.width / 2, y: b.y + Math.min(b.height / 2, 14) };
};
const clickAt = async (p, loc) => {
  const c = await center(p, loc);
  await p.mouse.click(c.x, c.y);
};

await step("perfx-interactions-dark", {
  width: 2048,
  height: 1112,
  platform: "win",
  drive: async (p) => {
    for (const name of NAMES) await spawnAgent(p, name);
    const sessions = NAMES.map((_, i) => `mock-sess-${i + 1}`);
    for (const [i, s] of sessions.entries()) await emit(p, s, longConvo(NAMES[i], s), 0);
    for (const s of sessions) {
      await p.evaluate((s2) => window.dispatchEvent(new CustomEvent("lc-local-user-msg", { detail: { sessionId: s2, text: "next step" } })), s);
      await emit(p, s, convo.slice(0, 3).map((ev) => ({ ...ev, session_id: s })), 0);
    }
    await settle(p, 1200);
    const cdp = await p.context().newCDPSession(p);
    if (CPU > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU });
    await startRows(p, sessions);
    await observe(p);
    await p.waitForTimeout(1500);
    // how busy the main thread is while four panes stream, and (PERFX_PROFILE=1) on what
    await cdp.send("Performance.enable");
    const m = async () => {
      const { metrics } = await cdp.send("Performance.getMetrics");
      const g = (k) => metrics.find((x) => x.name === k)?.value ?? 0;
      return { task: g("TaskDuration"), script: g("ScriptDuration"), layout: g("LayoutDuration"), style: g("RecalcStyleDuration"), t: g("Timestamp") };
    };
    if (process.env.PERFX_PROFILE) {
      await cdp.send("Profiler.enable");
      await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
      await cdp.send("Profiler.start");
    }
    // B290: the busy figure is the median of RUNS 3 s windows (one window read 480 and 677 ms/s on
    // the same build)
    const busyRuns = [];
    for (let i = 0; i < RUNS; i++) {
      const m0 = await m();
      await p.waitForTimeout(3000);
      const m1 = await m();
      const per = (k) => Math.round(((m1[k] - m0[k]) / (m1.t - m0.t)) * 1000);
      busyRuns.push({ taskMsPerSec: per("task"), scriptMsPerSec: per("script"), layoutMsPerSec: per("layout"), styleMsPerSec: per("style") });
    }
    const busy = Object.fromEntries(Object.keys(busyRuns[0]).map((k) => [k, median(busyRuns.map((r) => r[k]))]));
    console.log(`    perfx-busy (4 panes streaming, CPU x${CPU}, median of ${RUNS}): ${JSON.stringify(busy)} runs ${JSON.stringify(busyRuns.map((r) => r.taskMsPerSec))}`);
    if (process.env.PERFX_SPLIT) {
      // the same 3 s with every animation paused, then with the rows stopped too: what each costs
      const anims = await p.evaluate(() => {
        const by = {};
        for (const a of document.getAnimations()) {
          if (a.playState !== "running") continue;
          const el = a.effect?.target;
          const key = `${a.animationName ?? a.transitionProperty ?? a.constructor.name} @ ${el?.tagName?.toLowerCase()}.${String(el?.className?.baseVal ?? el?.className ?? "").split(" ").slice(0, 2).join(".")}${a.effect?.pseudoElement ?? ""}`;
          by[key] = (by[key] ?? 0) + 1;
        }
        return by;
      });
      console.log(`    perfx-anims: ${JSON.stringify(anims)}`);
      await p.evaluate(() => {
        window.__pxPaused = document.getAnimations().filter((a) => a.playState === "running");
        window.__pxPaused.forEach((a) => a.pause());
      });
      const a0 = await m();
      await p.waitForTimeout(3000);
      const a1 = await m();
      const perA = (k) => Math.round(((a1[k] - a0[k]) / (a1.t - a0.t)) * 1000);
      console.log(`    perfx-busy (animations paused): ${JSON.stringify({ taskMsPerSec: perA("task"), styleMsPerSec: perA("style"), layoutMsPerSec: perA("layout"), scriptMsPerSec: perA("script") })}`);
      await p.evaluate(() => window.clearInterval(window.__perfx));
      const r0 = await m();
      await p.waitForTimeout(3000);
      const r1 = await m();
      const perR = (k) => Math.round(((r1[k] - r0[k]) / (r1.t - r0.t)) * 1000);
      console.log(`    perfx-busy (animations paused, no rows arriving): ${JSON.stringify({ taskMsPerSec: perR("task"), styleMsPerSec: perR("style"), layoutMsPerSec: perR("layout"), scriptMsPerSec: perR("script") })}`);
      await p.evaluate(() => window.__pxPaused.forEach((a) => a.play()));
      await startRows(p, sessions);
    }
    if (process.env.PERFX_PROFILE) {
      const { profile: pr } = await cdp.send("Profiler.stop");
      const dt = new Map();
      const ids = pr.samples ?? [];
      for (let i = 0; i < ids.length; i++) dt.set(ids[i], (dt.get(ids[i]) ?? 0) + (pr.timeDeltas?.[i + 1] ?? 0) / 1000);
      const self = new Map();
      for (const n of pr.nodes) {
        const t = dt.get(n.id) ?? 0;
        if (!t) continue;
        const f = n.callFrame;
        const key = `${f.functionName || "(anon)"} ${(f.url || "").split("/").pop()}:${f.lineNumber}`;
        self.set(key, (self.get(key) ?? 0) + t);
      }
      const top = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, v]) => `${v.toFixed(0)}ms ${k}`);
      console.log(`    perfx-profile (3 s, 4 panes streaming):\n      ${top.join("\n      ")}`);
    }
    const pane = (i) => p.locator(".lc-grid > .lc-pane").nth(i);
    const runs = [];
    for (let run = 1; run <= RUNS; run++) {
    const rows = [];
    const add = (r) => r && rows.push(r);

    add(await timed(p, "focus a pane (click its conversation)", () => clickAt(p, pane(1).locator("[data-testid='transcript']").first())));
    add(await timed(p, "focus a pane (sidebar row)", () => clickAt(p, p.locator(".lc-sb-session").nth(2))));
    add(await timed(p, "click into the composer", () => clickAt(p, pane(0).locator("[data-testid='composer']").first())));
    add(await timed(p, "type a character", () => p.keyboard.type("a")));
    add(await timed(p, "type five characters", () => p.keyboard.type("bcdef", { delay: 40 })));
    add(await timed(p, "send a message (Enter)", () => p.keyboard.press("Enter")));
    add(await timed(p, "expand a tool group", () => clickAt(p, pane(2).locator("[data-testid='nc-group-header']").last())));
    add(await timed(p, "collapse it again", () => clickAt(p, pane(2).locator("[data-testid='nc-group-header']").last())));
    // B290: the model control is the statusline's `.model-label` span (keyboard-activated), not a button
    add(await timed(p, "open the model picker", () => clickAt(p, pane(3).locator(".lc-pane-status .model-label").first())));
    add(await timed(p, "close it (Esc)", () => p.keyboard.press("Escape")));
    add(await timed(p, "Full window on a pane", () => clickAt(p, pane(1).locator("[data-testid='pane-fullwindow']").first())));
    add(await timed(p, "back from Full window", () => clickAt(p, p.locator("[data-testid='pane-fullwindow'][aria-pressed='true']").first())));
    add(await timed(p, "hide the sidebar", () => clickAt(p, p.locator("[data-testid='sidebar-toggle']").first())));
    add(await timed(p, "show the sidebar", () => clickAt(p, p.locator("[data-testid='sidebar-toggle']").first())));
    add(await timed(p, "switch the theme", () => clickAt(p, p.locator("[data-testid='app-bar-theme']").first())));
    add(await timed(p, "switch it back", () => clickAt(p, p.locator("[data-testid='app-bar-theme']").first())));
    add(await timed(p, "scroll a pane (wheel)", async () => {
      const c = await center(p, pane(0).locator("[data-testid='transcript']").first());
      await p.mouse.move(c.x, c.y + 120);
      await p.mouse.wheel(0, -600);
    }));

    runs.push(rows);
    console.log(`    perfx-run ${run}/${RUNS} done`);
    }
    await p.evaluate(() => window.clearInterval(window.__perfx));
    if (CPU > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    // the median per action over the runs (an action skipped in a run is left out of its median)
    const actions = [...new Set(runs.flat().map((r) => r.action))];
    const medians = actions.map((action) => {
      const of = runs.map((rs) => rs.find((r) => r.action === action)).filter(Boolean);
      const pick = (k) => median(of.map((r) => r[k]));
      return { action, ms: pick("ms"), delayMs: pick("delayMs"), processingMs: pick("processingMs"), paintMs: pick("paintMs"), runs: of.map((r) => r.ms) };
    });
    for (const r of medians) console.log(`    perfx-median: ${JSON.stringify(r)}`);
    const worst = [...medians].sort((a, b) => b.ms - a.ms);
    console.log(`    perfx-summary (CPU x${CPU}, medians of ${RUNS}): over 200 ms: ${worst.filter((r) => r.ms > 200).map((r) => `${r.action} ${r.ms}`).join(", ") || "none"}; 100-200 ms: ${worst.filter((r) => r.ms > 100 && r.ms <= 200).map((r) => `${r.action} ${r.ms}`).join(", ") || "none"}`);
    writeFileSync(join(OUT, "perfx.json"), JSON.stringify({ at: new Date().toISOString(), cpu: CPU, runs: RUNS, busy, busyRuns, medians, rows: runs }, null, 2) + "\n");
  },
});
