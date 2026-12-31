// B395 (owner 2026-11-01: "minimizing or maximizing takes several seconds - this disqualifies 0.2").
// A states file for the gate's runner:
//   `pnpm gate --states scripts/perf/window.mjs --out <dir>`  (PERF_CPU=4 slows the CPU 4x)
// Four panes with long conversations at his window, every one of them working (a tool row every
// 300 ms), then the window actions the webview sees:
//   - maximize / restore: the viewport grows 1400x800 -> 2048x1112 and back (what a native resize
//     hands the page);
//   - minimize -> restore: the window minimized for 8 s while the panes keep working (the way WebView2
//     reports it: a resize to 0x0, the page itself stays visible), then restored; the main thread's
//     ms/s while minimized is a figure of its own (B443);
//   - a pane's own maximize (its header button) and back.
// Per action: ms from the action to the first frame after it settled (two rAFs), the longest task
// in the 2 s after it, and the main thread's busy time in those 2 s. Prints `perfw:` lines and the
// medians of PERFW_RUNS runs (default 3), and writes the figures `pnpm perf-check` holds to a budget
// into `<out>/perfw.json` (the settled-frame medians: winMaximizeMs, winRestoreMs, winUnhideMs,
// paneFullMs, paneBackMs; winHiddenTaskMsPerSec is the ms/s while minimized). PERFW_TRACE=<prefix> / PERFW_LAYERS=1 / PERFW_ONLY_CENSUS=1 / PERFW_CSS /
// PERFW_DOM=1 are the investigation switches (a timeline trace of one action; the composited layers
// by reason; a stylesheet laid over the app before the census; the first scroller's markup).
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { OUT } from "../gate/env.mjs";
import { convo } from "../gate/fixtures.mjs";
import { step, spawnAgent, settle } from "../gate/harness.mjs";
import { longConvo, emit } from "../gate/helpers.mjs";
import { hoverPaneHeader } from "../../e2e/qa-case-pane.mjs";

const NAMES = ["alpha", "beta", "repo", "sandbox"];
const CPU = Number(process.env.PERF_CPU ?? 1);
const RUNS = Math.max(1, Number(process.env.PERFW_RUNS ?? 3));
const median = (xs) => {
  const v = xs.filter((x) => typeof x === "number").sort((a, b) => a - b);
  if (!v.length) return null;
  return v.length % 2 ? v[(v.length - 1) / 2] : Math.round((v[v.length / 2 - 1] + v[v.length / 2]) / 2);
};

const startRows = (p, sessions) =>
  p.evaluate((ss) => {
    let n = 0;
    window.__perfw = window.setInterval(() => {
      n += 1;
      for (const s2 of ss) {
        const id = `tu_pw_${s2}_${n}`;
        const out = (ev) => window.__mockEmit("claude-stream:" + s2, { type: "stdout", line: JSON.stringify(ev) });
        out({ type: "assistant", message: { id: `msg_pw_${s2}_${n}`, role: "assistant", model: "claude-fable-5", content: [{ type: "tool_use", id, name: "Bash", input: { command: `node tools/run.mjs --case ${n}`, description: `Run case ${n}` } }] } });
        out({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: `case ${n}: ok\n`.repeat(3) }] } });
      }
    }, 300);
  }, sessions);

const observe = (p) =>
  p.evaluate(() => {
    window.__lt = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) window.__lt.push({ start: e.startTime, dur: e.duration });
    }).observe({ type: "longtask", buffered: false });
  });

// B443: what WebView2 does when the window is minimized: the page stays visible (no
// visibilitychange, frames keep running) and Tauri reports a resize to 0x0; the app asks
// isMinimized() and goes into its own hidden state (src/lib/app-hidden.ts). Restore is a resize back.
const setMinimized = (p, minimized, size) =>
  p.evaluate(([m, w, h]) => {
    window.__mockMinimized = m;
    window.__mockEmit("tauri://resize", m ? { width: 0, height: 0 } : { width: w, height: h });
  }, [minimized, size.width, size.height]);

/** Main-thread busy ms per second over `ms` (CDP TaskDuration). */
const busyPerSec = async (p, cdp, ms) => {
  const task = async () => (await cdp.send("Performance.getMetrics")).metrics.find((x) => x.name === "TaskDuration")?.value ?? 0;
  const a = await task();
  await p.waitForTimeout(ms);
  return Math.round(((await task()) - a) * 1000 / (ms / 1000));
};

/** Run one action; ms to the settled frame, the longest task and the busy ms in the 2 s after it. */
const timed = async (p, cdp, name, act) => {
  const metric = async () => {
    const { metrics } = await cdp.send("Performance.getMetrics");
    const get = (k) => metrics.find((x) => x.name === k)?.value ?? 0;
    return { task: get("TaskDuration"), layout: get("LayoutDuration"), layouts: get("LayoutCount"), style: get("RecalcStyleDuration"), styles: get("RecalcStyleCount") };
  };
  const m0 = await metric();
  const profile = process.env.PERFW_PROFILE && name.startsWith(process.env.PERFW_PROFILE);
  // PERFW_TRACE=<prefix>: a devtools.timeline trace of the 2 s after the action, summed per event
  // kind, and the style recalcs / layouts grouped by the script frame that forced them.
  const trace = process.env.PERFW_TRACE && name.startsWith(process.env.PERFW_TRACE);
  let traced = [];
  if (trace) {
    cdp.on("Tracing.dataCollected", (ev) => { traced = traced.concat(ev.value); });
    await cdp.send("Tracing.start", { traceConfig: { includedCategories: ["devtools.timeline", "disabled-by-default-devtools.timeline", "disabled-by-default-devtools.timeline.stack"] }, transferMode: "ReportEvents" });
  }
  if (profile) {
    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
    await cdp.send("Profiler.start");
  }
  const t0 = await p.evaluate(() => performance.now());
  await act();
  const frameMs = await p.evaluate(
    (t) => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(() => res(Math.round(performance.now() - t))))),
    t0,
  );
  await p.waitForTimeout(profile ? 600 : 2000);
  if (profile) {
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
    const top = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 22).map(([k, v]) => `${v.toFixed(0)}ms ${k}`);
    console.log(`    perfw-profile (${name}, 600 ms):`);
    for (const line of top) console.log(`      ${line}`);
    await p.waitForTimeout(1400);
  }
  if (trace) {
    const done = new Promise((res) => cdp.once("Tracing.tracingComplete", res));
    await cdp.send("Tracing.end");
    await done;
    console.log(`    perfw-trace (${name}): ${traced.length} events, ph: ${[...new Set(traced.map((e) => e.ph))].join("")}`);
    const byName = new Map();
    const forced = new Map();
    for (const e of traced) {
      if (e.ph !== "X" || !e.dur) continue;
      byName.set(e.name, (byName.get(e.name) ?? 0) + e.dur / 1000);
      if (e.name === "UpdateLayoutTree" || e.name === "Layout") {
        const st = e.args?.beginData?.stackTrace?.[0];
        const key = `${e.name} <- ${st ? `${st.functionName || "(anon)"} ${(st.url || "").split("/").pop()}:${st.lineNumber}` : "(no script frame)"}`;
        const cur = forced.get(key) ?? { n: 0, ms: 0 };
        cur.n += 1; cur.ms += e.dur / 1000;
        forced.set(key, cur);
      }
    }
    console.log(`    perfw-trace (${name}): by event kind (ms):`);
    for (const [k, v] of [...byName.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14)) console.log(`      ${v.toFixed(0)}ms ${k}`);
    console.log(`    perfw-trace (${name}): style / layout by forcing frame:`);
    for (const [k, v] of [...forced.entries()].sort((a, b) => b[1].ms - a[1].ms).slice(0, 16)) console.log(`      ${v.ms.toFixed(0)}ms x${v.n} ${k}`);
    // The three longest main-thread tasks, each summed by the kinds of work nested in it.
    const xs = traced.filter((e) => e.ph === "X" && e.dur);
    const tasks = xs.filter((e) => e.name === "RunTask").sort((a, b) => b.dur - a.dur).slice(0, 3);
    for (const t of tasks) {
      const inside = new Map();
      for (const e of xs) {
        if (e === t || e.pid !== t.pid || e.tid !== t.tid || e.ts < t.ts || e.ts + e.dur > t.ts + t.dur) continue;
        inside.set(e.name, (inside.get(e.name) ?? 0) + e.dur / 1000);
      }
      const fns = new Map();
      for (const e of xs) {
        if (e.name !== "FunctionCall" || e.pid !== t.pid || e.tid !== t.tid || e.ts < t.ts || e.ts + e.dur > t.ts + t.dur) continue;
        const d = e.args?.data ?? {};
        const k = `${d.functionName || "(anon)"} ${(d.url || "").split("/").pop()}:${d.lineNumber}`;
        fns.set(k, (fns.get(k) ?? 0) + e.dur / 1000);
      }
      console.log(`    perfw-trace (${name}): task ${(t.dur / 1000).toFixed(0)}ms at +${((t.ts - tasks[0].ts) / 1000).toFixed(0)}ms: ${[...inside.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => `${k} ${v.toFixed(0)}`).join(", ")}`);
      if (fns.size) console.log(`      fns: ${[...fns.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => `${k} ${v.toFixed(0)}`).join(", ")}`);
    }
  }
  const m1 = await metric();
  const tasks = await p.evaluate((t) => window.__lt.filter((e) => e.start >= t), t0);
  const ms = (k) => Math.round((m1[k] - m0[k]) * 1000);
  const row = {
    action: name,
    frameMs,
    longestTaskMs: Math.round(tasks.reduce((m, e) => Math.max(m, e.dur), 0)),
    longTasks: tasks.length,
    busyMs2s: ms("task"),
    // the browser's own share of the busy time: style recalcs and layouts (count / ms) in the 2 s
    layoutMs: ms("layout"),
    layouts: m1.layouts - m0.layouts,
    styleMs: ms("style"),
    styles: m1.styles - m0.styles,
  };
  console.log(`    perfw: ${JSON.stringify(row)}`);
  return row;
};

await step("perfw-window-dark", {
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
    await cdp.send("Performance.enable");
    if (CPU > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU });
    await startRows(p, sessions);
    await observe(p);
    // What each pane has mounted (the relayout's working set): DOM nodes in the pane, rows the
    // virtual list keeps mounted, nodes of the hidden xterm host that belongs to it.
    const census = await p.evaluate(() => {
      const panes = [...document.querySelectorAll(".lc-grid > .lc-pane")];
      const hosts = [...document.querySelectorAll("[data-testid='pty-live-status-host']")];
      return {
        total: document.getElementsByTagName("*").length,
        panes: panes.map((el) => ({
          nodes: el.getElementsByTagName("*").length,
          rows: el.querySelectorAll(".lc-stream-view [data-index]").length,
          streamNodes: el.querySelector(".lc-stream-view")?.getElementsByTagName("*").length ?? 0,
        })),
        xtermHosts: hosts.map((h) => h.getElementsByTagName("*").length),
        animations: document.getAnimations().length,
        canvases: document.querySelectorAll("canvas").length,
        willChange: [...document.querySelectorAll("*")].filter((e) => getComputedStyle(e).willChange !== "auto").length,
        transforms: [...document.querySelectorAll("*")].filter((e) => getComputedStyle(e).transform !== "none").length,
        containPaint: [...document.querySelectorAll("*")].filter((e) => getComputedStyle(e).contain !== "none").length,
      };
    });
    const layers = await new Promise((res) => {
      let n = null;
      cdp.on("LayerTree.layerTreeDidChange", (ev) => { n = ev.layers?.length ?? null; });
      cdp.send("LayerTree.enable").then(() => setTimeout(() => cdp.send("LayerTree.disable").then(() => res(n)), 800));
    });
    console.log(`    perfw-census: ${JSON.stringify({ ...census, compositedLayers: layers })}`);
    // PERFW_LAYERS=1: the composited layers grouped by their compositing reasons, with sample elements.
    // B409: PERFW_CSS=<rules> adds a style before the census (an A/B of what promotes the rows)
    if (process.env.PERFW_CSS) { await p.addStyleTag({ content: process.env.PERFW_CSS }); await p.waitForTimeout(400); }
    // PERFW_DOM=1: the first scroller's children down to the first row, with what matters for
    // layerization (position, background, bounds): what the minimal page (layer-bisect.mjs) must model.
    if (process.env.PERFW_DOM) {
      const dump = await p.evaluate(() => {
        const sv = document.querySelector(".lc-stream-view");
        const row = sv?.querySelector("[data-index]");
        const out = [];
        const desc = (el) => {
          const cs = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          return `${el.tagName.toLowerCase()}${el.className ? "." + String(el.className).split(" ").slice(0, 2).join(".") : ""}${el.dataset.testid ? `[${el.dataset.testid}]` : ""} pos=${cs.position} bg=${cs.backgroundColor} contain=${cs.contain} clip=${cs.overflowClipMargin} z=${cs.zIndex} tr=${cs.transform} ${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}`;
        };
        if (!sv || !row) return ["(no scroller / row)"];
        for (let el = row; el && el !== sv.parentElement; el = el.parentElement) out.unshift(desc(el));
        out.push("--- the scroller's descendants before the first row:");
        const all = [...sv.querySelectorAll("*")];
        for (const el of all.slice(0, all.indexOf(row))) if (el.children.length === 0 || getComputedStyle(el).position !== "static" || getComputedStyle(el).backgroundColor !== "rgba(0, 0, 0, 0)") out.push("  " + desc(el));
        return out;
      });
      console.log(`    perfw-dom:\n      ${dump.join("\n      ")}`);
    }
    if (process.env.PERFW_LAYERS) {
      // the layer tree keeps changing (the panes stream): the reasons are asked while LayerTree stays
      // enabled, from the latest tree, and a layer gone in between is skipped
      let tree = null;
      cdp.on("LayerTree.layerTreeDidChange", (ev) => { tree = ev.layers ?? tree; });
      await cdp.send("LayerTree.enable");
      await p.waitForTimeout(600);
      await cdp.send("DOM.enable");
      await cdp.send("DOM.getDocument", { depth: 0 });
      const groups = new Map();
      const firstOverlap = [];
      for (const l of [...(tree ?? [])]) {
        let compositingReasonIds;
        try { ({ compositingReasonIds } = await cdp.send("LayerTree.compositingReasons", { layerId: l.layerId })); } catch { continue; }
        const key = (compositingReasonIds ?? []).sort().join("+") || "(none)";
        const g = groups.get(key) ?? { n: 0, area: 0, samples: [] };
        g.n += 1;
        g.area += (l.width ?? 0) * (l.height ?? 0);
        if (key === "Overlap" && firstOverlap.length < 14 && l.backendNodeId) {
          try {
            const { node } = await cdp.send("DOM.describeNode", { backendNodeId: l.backendNodeId });
            const attrs = node.attributes ?? [];
            const at = (n) => (attrs.includes(n) ? attrs[attrs.indexOf(n) + 1] : "");
            firstOverlap.push(`${node.nodeName.toLowerCase()}.${String(at("class")).split(" ").slice(0, 2).join(".")}${at("data-index") ? `[i=${at("data-index")}]` : ""} ${l.width}x${l.height}@${l.offsetX},${l.offsetY} parent=${l.parentLayerId}`);
          } catch { /* detached */ }
        }
        if (g.samples.length < 3 && l.backendNodeId) {
          try {
            const { node } = await cdp.send("DOM.describeNode", { backendNodeId: l.backendNodeId });
            const attrs = node.attributes ?? [];
            const cls = attrs[attrs.indexOf("class") + 1];
            g.samples.push(`${node.nodeName.toLowerCase()}${attrs.includes("class") ? "." + String(cls).split(" ").slice(0, 3).join(".") : ""} ${l.width}x${l.height}`);
          } catch { /* detached */ }
        }
        groups.set(key, g);
      }
      await cdp.send("LayerTree.disable");
      console.log(`    perfw-layers: ${tree?.length ?? 0} layers`);
      for (const f of firstOverlap) console.log(`      overlap: ${f}`);
      for (const [k, g] of [...groups.entries()].sort((a, b) => b[1].n - a[1].n)) console.log(`      x${g.n} ${k}  e.g. ${g.samples.join(" | ")}`);
    }
    await p.waitForTimeout(1500);
    if (process.env.PERFW_ONLY_CENSUS) { await p.evaluate(() => window.clearInterval(window.__perfw)); return; }
    const runs = [];
    for (let run = 1; run <= RUNS; run++) {
      const rows = [];
      await p.setViewportSize({ width: 1400, height: 800 });
      await p.waitForTimeout(1500);
      // The control: the same 2 s with no action, so the panes' own streaming load is known.
      rows.push(await timed(p, cdp, "idle (control, no action)", async () => {}));
      rows.push(await timed(p, cdp, "maximize (1400x800 -> 2048x1112)", () => p.setViewportSize({ width: 2048, height: 1112 })));
      rows.push(await timed(p, cdp, "restore (2048x1112 -> 1400x800)", () => p.setViewportSize({ width: 1400, height: 800 })));
      await p.setViewportSize({ width: 2048, height: 1112 });
      await p.waitForTimeout(1000);
      // B443: minimized for 8 s while the panes keep working; the busy ms/s is read over 5 s of it
      // (after 2 s for the hide itself to settle), beside the same read with the window shown.
      const visibleMsPerSec = await busyPerSec(p, cdp, 5000);
      await setMinimized(p, true, { width: 2048, height: 1112 });
      await p.waitForTimeout(2000);
      const hiddenMsPerSec = await busyPerSec(p, cdp, 5000);
      await p.waitForTimeout(1000);
      const hiddenRow = { action: "minimized (8 s, panes working): main thread ms/s", visibleMsPerSec, hiddenMsPerSec };
      console.log(`    perfw: ${JSON.stringify(hiddenRow)}`);
      rows.push(hiddenRow);
      rows.push(await timed(p, cdp, "minimize -> restore (hidden 8 s, panes working)", () => setMinimized(p, false, { width: 2048, height: 1112 })));
      // The pane header's own button: "Full window" (Maximize2), then "Restore the grid" (PaneHeader).
      const expand = p.locator(".lc-grid > .lc-pane").nth(1).locator("[aria-label='Full window']").first();
      if (await expand.count()) {
        rows.push(await timed(p, cdp, "pane maximize (Full window)", () => expand.click()));
        // B616: the three siblings parked off screen keep working; the main thread's ms/s while one
        // pane fills the window, beside the grid's own (visibleMsPerSec above)
        const soloRow = { action: "solo (3 siblings parked, working): main thread ms/s", soloMsPerSec: await busyPerSec(p, cdp, 4000) };
        console.log(`    perfw: ${JSON.stringify(soloRow)}`);
        rows.push(soloRow);
        const restore = p.locator("[aria-label='Restore the grid']").first();
        rows.push(await timed(p, cdp, "pane restore (Restore the grid)", () => restore.click()));
      }
      // B395 (report 2026-11-02-2049: "minimizing and un-minimizing a session still takes 2-3 s"):
      // the header's minimize button sends pane 2 to the dock, its sidebar row brings it back.
      const toDock = p.locator(".lc-grid > .lc-pane").nth(1).locator("[aria-label='Minimize this pane to the dock']").first();
      if (await toDock.count()) {
        await hoverPaneHeader(toDock);
        rows.push(await timed(p, cdp, "pane to dock (Minimize)", () => toDock.click()));
        const back = p.locator("[data-testid='sidebar-session-row'][data-minimized='1']").first();
        if (await back.count()) rows.push(await timed(p, cdp, "pane from dock (sidebar row)", () => back.click()));
      }
      // B395 + B639: a press into another pane (B575: it becomes the active one) - a real press in the
      // middle of a pane that is not the active one, where he clicks to go to it
      const otherAt = await p.evaluate(() => [...document.querySelectorAll(".lc-grid > .lc-pane")].findIndex((el) => !el.classList.contains("active") && !el.hasAttribute("data-minimized")));
      const other = otherAt >= 0 ? await p.locator(".lc-grid > .lc-pane").nth(otherAt).boundingBox() : null;
      if (other) rows.push(await timed(p, cdp, "pane activate (press into another pane)", () => p.mouse.click(other.x + other.width / 2, other.y + other.height / 2)));
      runs.push(rows);
    }
    const names = runs[0].map((r) => r.action);
    const medians = {};
    for (const n of names) {
      const of = (k) => median(runs.map((rs) => rs.find((r) => r.action === n)?.[k]));
      medians[n] = n.startsWith("minimized (")
        ? { visibleMsPerSec: of("visibleMsPerSec"), hiddenMsPerSec: of("hiddenMsPerSec") }
        : n.startsWith("solo (")
        ? { soloMsPerSec: of("soloMsPerSec") }
        : { frameMs: of("frameMs"), longestTaskMs: of("longestTaskMs"), busyMs2s: of("busyMs2s"), layoutMs: of("layoutMs"), styleMs: of("styleMs") };
      console.log(`    perfw-median: ${JSON.stringify({ action: n, ...medians[n], cpu: CPU })}`);
    }
    const frame = (prefix) => Object.entries(medians).find(([n]) => n.startsWith(prefix))?.[1]?.frameMs;
    const figures = {
      winMaximizeMs: frame("maximize"),
      winRestoreMs: frame("restore"),
      winUnhideMs: frame("minimize ->"),
      paneFullMs: frame("pane maximize"),
      paneBackMs: frame("pane restore"),
      paneToDockMs: frame("pane to dock"),
      paneFromDockMs: frame("pane from dock"),
      paneActivateMs: frame("pane activate"),
      // B616: main-thread ms/s while one pane fills the window and three working siblings are parked
      soloTaskMsPerSec: Object.entries(medians).find(([n]) => n.startsWith("solo ("))?.[1]?.soloMsPerSec,
      // B443: main-thread ms/s while minimized with the four panes working
      winHiddenTaskMsPerSec: Object.entries(medians).find(([n]) => n.startsWith("minimized ("))?.[1]?.hiddenMsPerSec,
    };
    writeFileSync(join(OUT, "perfw.json"), JSON.stringify({ at: new Date().toISOString(), cpu: CPU, runs: RUNS, census, figures, medians, detail: runs }, null, 2) + "\n");
    await p.evaluate(() => window.clearInterval(window.__perfw));
  },
});
