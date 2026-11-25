// B233 follow-up (owner 2026-10-18: "more serious stress tests ... to catch regressions or weak
// performance", before going public). A states file for the gate's runner:
//   `pnpm gate --states scripts/perf/stress.mjs --out <dir>`   (STRESS_IDLE_S=120 by default)
// Fifteen panes at his window, each with a long conversation (three times nine-panes' length), then:
//   1. at rest: DOM nodes, JS heap after a forced GC, main-thread ms/s;
//   2. streaming: five panes receive an answer at once, one record per pane every 150 ms for 12 s -
//      frame times (p50 / p95 / frames over 50 ms), main-thread ms/s;
//   3. typing while they stream: a key in another pane's composer -> the next frame (p50 / p95 ms);
//   4. Full window and back with everything loaded (click -> second frame);
//   5. an idle stretch (STRESS_IDLE_S seconds), then the heap after a forced GC again - growth while
//      nothing happens is a leak.
// Prints `stress:` JSON lines and writes `<out>/stress.json`.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { OUT } from "../gate/env.mjs";
import { step, spawnAgent, settle } from "../gate/harness.mjs";
import { longConvo } from "../gate/helpers.mjs";

const IDS = Array.from({ length: 15 }, (_, i) => ["alpha", "repo", "beta", "sandbox"][i % 4]);
const IDLE_S = Number(process.env.STRESS_IDLE_S) || 120;
const result = {};
const log = (k, v) => {
  result[k] = v;
  console.log(`    stress: ${JSON.stringify({ [k]: v })}`);
};

const metrics = async (cdp) => {
  const { metrics: m } = await cdp.send("Performance.getMetrics");
  const g = (k) => m.find((x) => x.name === k)?.value ?? 0;
  return { task: g("TaskDuration"), t: g("Timestamp"), heap: g("JSHeapUsedSize"), nodes: g("Nodes") };
};
const busy = (a, b) => Math.round(((b.task - a.task) / (b.t - a.t)) * 1000 * 10) / 10;
const heapAfterGc = async (cdp) => {
  await cdp.send("HeapProfiler.collectGarbage");
  return Math.round((await metrics(cdp)).heap / 1048576 * 10) / 10;
};
const pct = (xs, q) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))] * 10) / 10;
};

await step("stress-15-panes-dark", {
  width: 2048,
  height: 1112,
  platform: "win",
  drive: async (p) => {
    for (const id of IDS) await spawnAgent(p, id);
    await settle(p, 800);
    const emitAll = async (events, s) => {
      for (let i = 0; i < events.length; i += 8) {
        const lines = events.slice(i, i + 8).map((ev) => JSON.stringify(ev));
        await p.evaluate(([s2, ls]) => { for (const line of ls) window.__mockEmit("claude-stream:" + s2, { type: "stdout", line }); }, [s, lines]);
      }
    };
    for (let i = 1; i <= IDS.length; i++) {
      const c = longConvo(IDS[i - 1], "mock-sess-" + i);
      await emitAll([...c, ...c.slice(1), ...c.slice(1)], "mock-sess-" + i);
    }
    await settle(p, 3000);
    const cdp = await p.context().newCDPSession(p);
    await cdp.send("Performance.enable");

    // 1. at rest
    const r0 = await metrics(cdp);
    await p.waitForTimeout(5000);
    const r1 = await metrics(cdp);
    log("rest", { panes: await p.evaluate(() => document.querySelectorAll(".lc-grid > .lc-pane").length), nodes: r1.nodes, heapMb: await heapAfterGc(cdp), taskMsPerSec: busy(r0, r1) });

    // 2. streaming in five panes, frame times sampled in the page
    await p.evaluate(() => {
      window.__frames = [];
      let last = performance.now();
      const loop = (t) => { window.__frames.push(t - last); last = t; if (!window.__stopFrames) requestAnimationFrame(loop); };
      requestAnimationFrame(loop);
    });
    for (let i = 1; i <= 5; i++) await p.evaluate((s) => window.dispatchEvent(new CustomEvent("lc-local-user-msg", { detail: { sessionId: s, text: "go on" } })), "mock-sess-" + i);
    const s0 = await metrics(cdp);
    const keyLat = [];
    const t0 = Date.now();
    let n = 0;
    while (Date.now() - t0 < 12000) {
      n++;
      await p.evaluate(([k]) => {
        for (let i = 1; i <= 5; i++) {
          const line = JSON.stringify({ type: "assistant", message: { id: `stress-${i}-${k}`, role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: `Streaming part ${k}: ` + "a reasonably long sentence about the repository state and what changes next. ".repeat(3) }] } });
          window.__mockEmit("claude-stream:mock-sess-" + i, { type: "stdout", line });
        }
      }, [n]);
      // 3. a key in pane 10's composer every few records: key -> next frame
      if (n % 4 === 0) {
        const ms = await p.evaluate(async () => {
          const box = document.querySelectorAll("[data-testid='composer']")[9];
          if (!box) return -1;
          box.focus();
          const t = performance.now();
          document.execCommand("insertText", false, "x");
          await new Promise((r) => requestAnimationFrame(() => r()));
          return performance.now() - t;
        });
        if (ms >= 0) keyLat.push(ms);
      }
      await p.waitForTimeout(150);
    }
    const s1 = await metrics(cdp);
    const frames = await p.evaluate(() => { window.__stopFrames = true; return window.__frames.slice(5); });
    log("streaming", { records: n * 5, taskMsPerSec: busy(s0, s1), frameP50: pct(frames, 0.5), frameP95: pct(frames, 0.95), framesOver50: frames.filter((f) => f > 50).length, frames: frames.length });
    log("typing", { keyToFrameP50: pct(keyLat, 0.5), keyToFrameP95: pct(keyLat, 0.95), samples: keyLat.length });
    // the five turns end
    for (let i = 1; i <= 5; i++) await p.evaluate((s) => window.__mockEmit("claude-stream:" + s, { type: "stdout", line: JSON.stringify({ type: "result", subtype: "success", is_error: false, duration_ms: 1000, num_turns: 1, result: "done", session_id: s, total_cost_usd: 0, usage: { input_tokens: 10, output_tokens: 10 } }) }), "mock-sess-" + i);
    await settle(p, 2000);

    // 4. Full window and back, everything loaded
    const toggles = [];
    for (let k = 0; k < 3; k++) {
      for (const phase of ["full", "back"]) {
        toggles.push(await p.evaluate(async (ph) => {
          const btn = ph === "full" ? document.querySelectorAll(".lc-grid > .lc-pane [data-testid='pane-fullwindow']")[6] : document.querySelector("[data-testid='pane-fullwindow'][aria-pressed='true']");
          if (!btn) return -1;
          const t = performance.now();
          btn.click();
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          return Math.round(performance.now() - t);
        }, phase));
        await settle(p, 400);
      }
    }
    log("fullWindow", { ms: toggles, p50: pct(toggles, 0.5) });

    // 5. idle, then the heap again
    const h0 = await heapAfterGc(cdp);
    const i0 = await metrics(cdp);
    await p.waitForTimeout(IDLE_S * 1000);
    const i1 = await metrics(cdp);
    const h1 = await heapAfterGc(cdp);
    log("idle", { seconds: IDLE_S, taskMsPerSec: busy(i0, i1), heapMbBefore: h0, heapMbAfter: h1, growthMb: Math.round((h1 - h0) * 10) / 10, nodesAfter: i1.nodes });
    writeFileSync(join(OUT, "stress.json"), JSON.stringify(result, null, 2));
  },
});
