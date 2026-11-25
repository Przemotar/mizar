// B231 (owner 2026-10-18: "9 session panes open and it feels a bit sluggish at times; maximizing one
// of the windows had a visible delay"). A states file for the gate's runner, measuring what he felt:
//   `pnpm gate --states scripts/perf/nine-panes.mjs --out <dir>`
// Nine panes with long conversations at his window (2048 x 1112), five of them mid-turn; then
//   - idle main-thread work for 4 s (CDP Performance: script, layout, style recalc, task - ms per s),
//   - Full window on one pane and back: click -> the second frame after it (ms), three times each,
//   - the same with every pane idle.
// Prints one JSON line per measurement (`perf9:`), for a before / after table, and (B233) writes the
// figures `pnpm perf-check` holds to a budget into `<out>/perf9.json`, next to the shot.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { OUT } from "../gate/env.mjs";
import { convo } from "../gate/fixtures.mjs";
import { step, spawnAgent, settle } from "../gate/harness.mjs";
import { longConvo } from "../gate/helpers.mjs";

const IDS = ["alpha", "repo", "beta", "sandbox", "alpha", "repo", "beta", "sandbox", "alpha"];

const metrics = async (cdp) => {
  const { metrics: m } = await cdp.send("Performance.getMetrics");
  const g = (k) => m.find((x) => x.name === k)?.value ?? 0;
  return { script: g("ScriptDuration"), layout: g("LayoutDuration"), style: g("RecalcStyleDuration"), task: g("TaskDuration"), t: g("Timestamp") };
};
const idle = async (p, cdp, secs) => {
  const a = await metrics(cdp);
  await p.waitForTimeout(secs * 1000);
  const b = await metrics(cdp);
  const per = (k) => Math.round(((b[k] - a[k]) / (b.t - a.t)) * 1000 * 10) / 10;
  return { scriptMsPerSec: per("script"), layoutMsPerSec: per("layout"), styleMsPerSec: per("style"), taskMsPerSec: per("task") };
};
// B231: the top self-time functions of a CPU profile taken while `fn` runs
const profile = async (cdp, fn, label) => {
  await cdp.send("Profiler.enable");
  await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
  await cdp.send("Profiler.start");
  await fn();
  const { profile: pr } = await cdp.send("Profiler.stop");
  const dt = new Map(); // node id -> self time (ms)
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
  const top = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 18).map(([k, v]) => `${v.toFixed(0)}ms ${k}`);
  console.log(`    perf9-profile ${label}:\n      ${top.join("\n      ")}`);
};
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null;
};
const phaseMedian = (toggles, phase) => median(toggles.filter((t) => t.phase === phase && t.ms >= 0).map((t) => t.ms));
const toggleTimes = async (p, n = 3) => {
  const out = [];
  for (let i = 0; i < n; i++) {
    for (const phase of ["full", "back"]) {
      const ms = await p.evaluate(async (ph) => {
        const btn = ph === "full"
          ? document.querySelectorAll(".lc-grid > .lc-pane [data-testid='pane-fullwindow']")[4]
          : document.querySelector("[data-testid='pane-fullwindow'][aria-pressed='true']");
        if (!btn) return -1;
        const t0 = performance.now();
        btn.click();
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        return Math.round(performance.now() - t0);
      }, phase);
      out.push({ phase, ms });
      await settle(p, 400);
    }
  }
  return out;
};

await step("perf9-nine-panes-dark", {
  width: 2048,
  height: 1112,
  platform: "win",
  drive: async (p) => {
    for (const id of IDS) await spawnAgent(p, id);
    await settle(p, 800);
    const emitAll = async (events, s) => {
      for (const ev of events) await p.evaluate(([s2, line]) => window.__mockEmit("claude-stream:" + s2, { type: "stdout", line }), [s, JSON.stringify(ev)]);
    };
    for (let i = 1; i <= IDS.length; i++) await emitAll(longConvo(IDS[i - 1], "mock-sess-" + i), "mock-sess-" + i);
    await settle(p, 1500);
    const cdp = await p.context().newCDPSession(p);
    await cdp.send("Performance.enable");
    const panes = await p.evaluate(() => document.querySelectorAll(".lc-grid > .lc-pane").length);
    const nodes = await p.evaluate(() => document.getElementsByTagName("*").length);
    const idleAll = await idle(p, cdp, 4);
    console.log(`    perf9: ${JSON.stringify({ panes, nodes, ...idleAll, state: "all idle" })}`);
    const toggleIdle = await toggleTimes(p);
    console.log(`    perf9: ${JSON.stringify({ toggle: toggleIdle, state: "all idle" })}`);
    if (process.env.PERF9_PROFILE) await profile(cdp, () => toggleTimes(p, 1), "toggle, all idle");
    // five panes start a turn (a send, the first records, no result): their headers work
    for (let i = 1; i <= 5; i++) {
      await p.evaluate((s) => window.dispatchEvent(new CustomEvent("lc-local-user-msg", { detail: { sessionId: s, text: "next step" } })), "mock-sess-" + i);
      await emitAll(convo.slice(0, 3), "mock-sess-" + i);
    }
    await settle(p, 1200);
    const working = await p.evaluate(() => [...document.querySelectorAll(".lc-grid > .lc-pane")].filter((e) => e.getAttribute("data-attn") === "working").length);
    const idleWorking = await idle(p, cdp, 4);
    console.log(`    perf9: ${JSON.stringify({ working, ...idleWorking, state: "5 working" })}`);
    const toggleWorking = await toggleTimes(p);
    console.log(`    perf9: ${JSON.stringify({ toggle: toggleWorking, state: "5 working" })}`);
    // B233: the figures with a budget (main-thread ms per s; click -> second frame, the median of three)
    const figures = {
      idleTaskMsPerSec: idleAll.taskMsPerSec,
      workingTaskMsPerSec: idleWorking.taskMsPerSec,
      idleFullMs: phaseMedian(toggleIdle, "full"),
      idleBackMs: phaseMedian(toggleIdle, "back"),
      workingFullMs: phaseMedian(toggleWorking, "full"),
      workingBackMs: phaseMedian(toggleWorking, "back"),
    };
    writeFileSync(
      join(OUT, "perf9.json"),
      JSON.stringify({ at: new Date().toISOString(), panes, nodes, working, figures, detail: { idleAll, idleWorking, toggleIdle, toggleWorking } }, null, 2) + "\n",
    );
    if (process.env.PERF9_PROFILE) await profile(cdp, () => p.waitForTimeout(3000), "3 s, 5 working");
    // what moves on screen: running animations by name and element
    const anims = await p.evaluate(() => {
      const by = {};
      for (const a of document.getAnimations()) {
        if (a.playState !== "running") continue;
        const el = a.effect?.target;
        const key = `${a.animationName ?? a.constructor.name} @ ${el?.tagName?.toLowerCase()}.${String(el?.className?.baseVal ?? el?.className ?? "").split(" ").slice(0, 2).join(".")}${a.effect?.pseudoElement ?? ""}`;
        by[key] = (by[key] ?? 0) + 1;
      }
      return by;
    });
    console.log(`    perf9-anims: ${JSON.stringify(anims)}`);
  },
});
