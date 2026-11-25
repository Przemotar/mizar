// B239 (a measurement on another agent's machine, 2026-10-18: the launcher's renderer at 1.16 GB after 2.5
// days): does a pane leave anything behind when it closes? A states file for the gate's runner:
//   `pnpm gate --states scripts/perf/churn.mjs --out <dir>`   (CHURN_CYCLES=8 by default)
// One pane stays open the whole time (alpha). Each cycle opens five more, streams a long
// conversation into each, closes the five, and reads the JS heap after a forced GC and the DOM node
// count (detached nodes still referenced count too). A leak grows with every cycle; a clean close
// comes back to the same level after the first cycle or two (lazy chunks, caches that fill once).
// Prints `churn:` JSON lines and writes `<out>/churn.json`.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { OUT } from "../gate/env.mjs";
import { step, spawnAgent, settle } from "../gate/harness.mjs";
import { longConvo } from "../gate/helpers.mjs";

const CYCLES = Number(process.env.CHURN_CYCLES) || 8;
const PER_CYCLE = ["repo", "beta", "sandbox", "repo", "beta"];
const rows = [];

const metrics = async (cdp) => {
  const { metrics: m } = await cdp.send("Performance.getMetrics");
  const g = (k) => m.find((x) => x.name === k)?.value ?? 0;
  return { heap: g("JSHeapUsedSize"), nodes: g("Nodes"), listeners: g("JSEventListeners"), docs: g("Documents") };
};
const afterGc = async (cdp) => {
  await cdp.send("HeapProfiler.collectGarbage");
  await cdp.send("HeapProfiler.collectGarbage");
  const m = await metrics(cdp);
  return { heapMb: Math.round((m.heap / 1048576) * 10) / 10, nodes: m.nodes, listeners: m.listeners, docs: m.docs };
};

// net addEventListener count per target and type, so a listener a closed pane leaves is named
const COUNT_LISTENERS = `(() => {
  const net = (window.__lsNet = {});
  const key = (t, type) => (t === window ? "window" : t === document ? "document" : t?.nodeType === 1 ? "element" : t?.constructor?.name ?? "?") + ":" + type;
  const add = EventTarget.prototype.addEventListener, rm = EventTarget.prototype.removeEventListener;
  const live = (window.__lsLive = new Map());
  Error.stackTraceLimit = 40;
  EventTarget.prototype.addEventListener = function (type, f, o) { const k = key(this, type); net[k] = (net[k] || 0) + 1; if (!k.startsWith("element:")) live.set(f, k + " " + (new Error().stack ?? "").split("\\n").slice(2, 40).join(" | ")); return add.call(this, type, f, o); };
  EventTarget.prototype.removeEventListener = function (type, f, o) { const k = key(this, type); net[k] = (net[k] || 0) - 1; live.delete(f); return rm.call(this, type, f, o); };
})();`;

await step("churn-panes-dark", {
  width: 2048,
  height: 1112,
  platform: "win",
  extraInit: COUNT_LISTENERS,
  drive: async (p) => {
    const errs = new Map();
    p.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") { const t = m.text().slice(0, 160); errs.set(t, (errs.get(t) ?? 0) + 1); } });
    p.on("pageerror", (e) => { const t = "pageerror " + String(e).slice(0, 160); errs.set(t, (errs.get(t) ?? 0) + 1); });
    await spawnAgent(p, "alpha");
    await settle(p, 800);
    const cdp = await p.context().newCDPSession(p);
    await cdp.send("Performance.enable");
    const emitAll = async (events, s) => {
      for (let i = 0; i < events.length; i += 8) {
        const lines = events.slice(i, i + 8).map((ev) => JSON.stringify(ev));
        await p.evaluate(([s2, ls]) => { for (const line of ls) window.__mockEmit("claude-stream:" + s2, { type: "stdout", line }); }, [s, lines]);
      }
    };
    const net0 = await p.evaluate(() => ({ ...window.__lsNet }));
    rows.push({ cycle: 0, panes: 1, ...(await afterGc(cdp)) });
    console.log(`    churn: ${JSON.stringify(rows[0])}`);
    let sess = 1;
    for (let c = 1; c <= CYCLES; c++) {
      for (const id of PER_CYCLE) {
        await spawnAgent(p, id);
        sess += 1;
        const conv = longConvo(id, "mock-sess-" + sess);
        await emitAll([...conv, ...conv.slice(1)], "mock-sess-" + sess);
      }
      await settle(p, 1500);
      const open = await p.locator(".lc-grid > .lc-pane").count();
      // close every pane but the first (alpha), from the last one back
      for (let k = open - 1; k >= 1; k--) {
        await p.locator(".lc-grid > .lc-pane").nth(k).locator("[aria-label='Close session']").first().click({ force: true });
        await settle(p, 150);
        const confirm = p.locator("[role='dialog'] button", { hasText: /^(Close|End|Close session)/ });
        if ((await confirm.count()) > 0) {
          await confirm.first().click({ force: true });
          await settle(p, 150);
        }
      }
      await settle(p, 1200);
      const row = { cycle: c, peakPanes: open, panes: await p.locator(".lc-grid > .lc-pane").count(), ...(await afterGc(cdp)) };
      rows.push(row);
      console.log(`    churn: ${JSON.stringify(row)}`);
    }
    // the window / document listeners that grew over the run (element listeners go with their node)
    const net1 = await p.evaluate(() => ({ ...window.__lsNet }));
    const grew = Object.entries(net1).map(([k, v]) => [k, v - (net0[k] ?? 0)]).filter(([k, d]) => d > 0 && !k.startsWith("element:"));
    console.log(`    churn: ${JSON.stringify({ listenersGrew: Object.fromEntries(grew) })}`);
    if (process.env.CHURN_STACKS) {
      const stacks = await p.evaluate(() => { const c = {}; for (const v of window.__lsLive.values()) c[v] = (c[v] || 0) + 1; return Object.entries(c).filter(([, n]) => n > 2); });
      for (const [k, n] of stacks) console.log(`    churn: live x${n}: ${k}`);
    }
    if (process.env.CHURN_STACKS) for (const [t, n] of errs) console.log(`    churn: console x${n}: ${t}`);
    // CHURN_SNAPSHOT=<file>: a heap snapshot at the end, for finding what holds a closed pane
    if (process.env.CHURN_SNAPSHOT) {
      const chunks = [];
      cdp.on("HeapProfiler.addHeapSnapshotChunk", (e) => chunks.push(e.chunk));
      await cdp.send("HeapProfiler.collectGarbage");
      await cdp.send("HeapProfiler.takeHeapSnapshot", { reportProgress: false });
      writeFileSync(process.env.CHURN_SNAPSHOT, chunks.join(""));
      console.log(`    churn: snapshot -> ${process.env.CHURN_SNAPSHOT}`);
    }
    // growth per cycle over the second half (the first cycles fill lazy chunks and caches)
    const half = rows.slice(Math.ceil(rows.length / 2));
    const per = (k) => (half.length > 1 ? Math.round(((half[half.length - 1][k] - half[0][k]) / (half.length - 1)) * 10) / 10 : null);
    const summary = { cycles: CYCLES, heapMbPerCycle: per("heapMb"), nodesPerCycle: per("nodes"), listenersPerCycle: per("listeners") };
    console.log(`    churn: ${JSON.stringify({ summary })}`);
    writeFileSync(join(OUT, "churn.json"), JSON.stringify({ rows, summary }, null, 2));
  },
});
