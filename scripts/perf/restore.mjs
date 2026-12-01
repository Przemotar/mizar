// B640 (report 2026-11-24-1842: "restoring sessions after an app restart slows the whole app"): the
// restore of the last run's panes, as he does it - the empty screen's Restore with 6 saved panes whose
// sessions survived (each comes back as a resumed pane with its history). A states file for the gate:
//   `pnpm gate --jobs 1 --states scripts/perf/restore.mjs`   (PERF_CPU=4 slows the CPU 4x)
// RESTORE_TRANSCRIPT=<file.json> uses a real read_resume_transcript answer (never commit one: it is
// someone's conversation); without it a synthetic one of the same shape (400 entries, tool rows with
// 2 KB results, ~2 MB as JSON) stands in. RESTORE_SPAWN_MS (default 2000) is a real attach's time.
// Prints `restore:` with: ms from the click to the last pane's history drawn, the main thread's long
// tasks in that time (count, sum, longest), and the p95 of keys typed into the first restored pane
// while the rest restore (Event Timing; budget 50 ms, B395).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OUT } from "../gate/env.mjs";
import { step, settle } from "../gate/harness.mjs";

const CPU = Number(process.env.PERF_CPU ?? 1);
const SPAWN_MS = Number(process.env.RESTORE_SPAWN_MS ?? 2000);
const PANES = 6;
const IDS = ["alpha", "beta", "repo", "sandbox", "alpha", "beta"];

function synthetic() {
  const b = (kind, extra) => ({ kind, text: null, tool_use_id: null, tool_name: null, tool_input: null, tool_result_content: null, is_error: null, ...extra });
  const out = [];
  const t0 = Date.parse("2026-11-24T16:00:00Z");
  const words = "the build reads the transcript and draws each row while the panes come back after a restart ".repeat(4);
  for (let i = 0; i < 100; i++) {
    const at = (s) => new Date(t0 + (i * 60 + s) * 1000).toISOString();
    out.push({ role: "user", timestamp: at(0), blocks: [b("text", { text: `Step ${i}: check the restore path and say what you find.` })] });
    out.push({ role: "assistant", timestamp: at(5), blocks: [b("tool_use", { tool_use_id: `t${i}`, tool_name: i % 2 ? "Read" : "Bash", tool_input: i % 2 ? { file_path: `/mock/alpha/src/file-${i}.ts` } : { command: `pnpm test restore-${i}` } })] });
    out.push({ role: "user", timestamp: at(8), blocks: [b("tool_result", { tool_use_id: `t${i}`, tool_result_content: words.repeat(5) })] });
    out.push({ role: "assistant", timestamp: at(20), turn_duration_ms: 20000, turn_ended_at: at(20), blocks: [b("text", { text: `Found it in step ${i}. ${words}` })] });
  }
  return out;
}

const transcript = process.env.RESTORE_TRANSCRIPT ? JSON.parse(readFileSync(process.env.RESTORE_TRANSCRIPT, "utf8")) : synthetic();
const snapshot = IDS.slice(0, PANES).map((agentId, k) => ({ agentId, label: agentId, overrides: {}, sessionUuid: `restore-${k}-0000-4000-8000-000000000000`, workingDir: `C:/mock/${agentId}` }));

// RESTORE_HEIGHTS_OUT=<file> keeps the row heights the restore measured (lc-row-heights-v1:*);
// RESTORE_HEIGHTS_IN=<file> starts from them - the second restore after a restart (B640 part 3, (1b))
const heightsIn = process.env.RESTORE_HEIGHTS_IN ? readFileSync(process.env.RESTORE_HEIGHTS_IN, "utf8") : "{}";
const INIT = `(() => {
  for (const [k, v] of Object.entries(${heightsIn})) localStorage.setItem(k, v);
  localStorage.setItem("claude-launcher:last-tabs", ${JSON.stringify(JSON.stringify(snapshot))});
  window.__mockPtyHostStatus = { detached: true };
  window.__mockSpawnDelayMs = ${SPAWN_MS};
  window.__mockResumeTranscript = ${JSON.stringify(transcript)};
  window.__att = [];
  window.addEventListener("lc-attention", (e) => window.__att.push(e.detail.event + (e.detail.sound ? "+sound" : "")));
  window.__lt = [];
  new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lt.push({ start: e.startTime, dur: e.duration }); }).observe({ type: "longtask", buffered: true });
  window.__loaf = [];
  try {
    new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__loaf.push({ start: e.startTime, dur: e.duration, render: e.renderStart ? e.startTime + e.duration - e.renderStart : 0, layout: e.styleAndLayoutStart ? e.startTime + e.duration - e.styleAndLayoutStart : 0, scripts: e.scripts.map((s) => ({ who: s.invoker, fn: s.sourceFunctionName, dur: Math.round(s.duration) })) }); }).observe({ type: "long-animation-frame", buffered: true });
  } catch {}
  // B640 part 3: how many times each pane's transcript list changed its height (one re-measure each)
  window.__listResizes = new Map();
  const listRo = new ResizeObserver((es) => { for (const e of es) window.__listResizes.set(e.target, (window.__listResizes.get(e.target) ?? 0) + 1); });
  new MutationObserver(() => { for (const el of document.querySelectorAll("[data-testid='virtuoso-item-list']")) if (!window.__listResizes.has(el)) { window.__listResizes.set(el, 0); listRo.observe(el); } }).observe(document, { childList: true, subtree: true });
  // E11: the moment every restored pane shows its history (its last-screen first paint or its list)
  window.__firstPaintAt = null;
  new MutationObserver(() => {
    if (window.__firstPaintAt !== null) return;
    const panes = [...document.querySelectorAll(".lc-grid > .lc-pane")];
    if (panes.length >= ${PANES} && panes.every((el) => el.querySelector("[data-testid='transcript-last-screen'], [data-testid='virtuoso-item-list']"))) window.__firstPaintAt = performance.now();
  }).observe(document, { childList: true, subtree: true });
  window.__ev = [];
  new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__ev.push({ name: e.name, start: e.startTime, dur: e.duration, wait: e.processingStart - e.startTime, run: e.processingEnd - e.processingStart }); }).observe({ type: "event", durationThreshold: 16, buffered: true });
})();`;

const pct = (xs, q) => {
  const v = [...xs].sort((a, b) => a - b);
  return v.length ? v[Math.min(v.length - 1, Math.floor(q * v.length))] : null;
};

await step(`perf-restore-${PANES}-x${CPU}`, {
  theme: "dark",
  width: 2048,
  height: 1112,
  extraInit: INIT,
  drive: async (p) => {
    const cdp = await p.context().newCDPSession(p);
    if (CPU > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU });
    // RESTORE_PROFILE=1: the functions the main thread spent the restore in (self time)
    if (process.env.RESTORE_PROFILE) {
      await cdp.send("Profiler.enable");
      await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
      await cdp.send("Profiler.start");
    }
    // RESTORE_TRACE=1: a timeline trace of the restore and the typing (trace.json in the out dir), to see
    // per frame what holds a key's paint back (perf-root-cause step 5)
    const traced = [];
    if (process.env.RESTORE_TRACE) {
      cdp.on("Tracing.dataCollected", (e) => traced.push(...e.value));
      await cdp.send("Tracing.start", {
        transferMode: "ReportEvents",
        traceConfig: { includedCategories: ["devtools.timeline", "disabled-by-default-devtools.timeline", "disabled-by-default-devtools.timeline.frame", "disabled-by-default-devtools.timeline.stack", "toplevel", "blink", "cc", "viz", "gpu", "benchmark", "input", "latencyInfo", "disabled-by-default-devtools.timeline.invalidationTracking"] },
      });
    }
    await settle(p, 1000);
    const t0 = await p.evaluate(() => performance.now());
    await p.getByRole("button", { name: "Restore" }).click();
    // type into the first restored pane while the rest come back
    const first = p.locator(".lc-grid > .lc-pane").first().locator("[data-testid='composer']").first();
    await first.waitFor({ timeout: 30000 });
    // RESTORE_TYPE_AFTER=1: type once every pane is back (the same 6 panes at rest), for comparison
    const typeNow = async () => {
      await first.click();
      const at = await p.evaluate(() => performance.now());
      await p.keyboard.type(keys, { delay: 80 });
      return at;
    };
    const keys = "typing while the other panes restore";
    let tk = process.env.RESTORE_TYPE_AFTER ? 0 : await typeNow();
    // what was on screen when his typing ended: first paints and mounted lists
    const atTypeEnd = await p.evaluate(() => ({ firstPaints: document.querySelectorAll(".lc-grid > .lc-pane [data-testid='transcript-last-screen']").length, lists: document.querySelectorAll(".lc-grid > .lc-pane [data-testid='virtuoso-item-list']").length }));
    // until every pane drew its history (a row of the transcript's last turn)
    let doneAt = null;
    for (let i = 0; i < 120 && doneAt === null; i++) {
      const drawn = await p.evaluate(() => [...document.querySelectorAll(".lc-grid > .lc-pane [data-testid='transcript']")].filter((el) => (el.textContent ?? "").length > 2000).length);
      if (drawn >= PANES) doneAt = await p.evaluate(() => performance.now());
      else await p.waitForTimeout(250);
    }
    // B640 part 3 (2): a pane's first paint is its last screen; its list mounts in a later turn
    let listsAt = null;
    for (let i = 0; i < 80 && listsAt === null; i++) {
      const lists = await p.evaluate(() => document.querySelectorAll(".lc-grid > .lc-pane [data-testid='virtuoso-item-list']").length);
      if (lists >= PANES) listsAt = await p.evaluate(() => performance.now());
      else await p.waitForTimeout(250);
    }
    if (process.env.RESTORE_TYPE_AFTER) {
      await p.waitForTimeout(1500);
      tk = await typeNow();
    }
    const r = await p.evaluate(([a, k]) => ({
      lt: window.__lt.filter((e) => e.start >= a),
      keys: window.__ev.filter((e) => e.start >= k && e.name.startsWith("key")).map((e) => e.dur),
      parts: window.__ev.filter((e) => e.start >= k && e.name.startsWith("key")).map((e) => [e.wait, e.run, e.dur - e.wait - e.run]),
      att: window.__att,
      // RESTORE_LOAF=1: the long animation frames a slow key's paint fell into
      evs: window.__ev.filter((e) => e.start >= k && e.name === "keydown" && e.dur > 60).map((e) => ({ start: e.start, dur: e.dur })),
      loaf: window.__loaf.filter((e) => e.start >= k - 500),
      listResizes: [...window.__listResizes.values()],
      firstPaintAt: window.__firstPaintAt,
    }), [t0, tk]);
    if (process.env.RESTORE_HEIGHTS_OUT) {
      await p.waitForTimeout(2500); // the heights are written 2 s after the last measure
      const kept = await p.evaluate(() => Object.fromEntries(Object.keys(localStorage).filter((k) => k.startsWith("lc-row-heights-v1:")).map((k) => [k, localStorage.getItem(k)])));
      writeFileSync(process.env.RESTORE_HEIGHTS_OUT, JSON.stringify(kept));
    }
    // RESTORE_ROWS=<file>: every mounted row's measured height with its text length and kind, to
    // calibrate the row height estimate (src/lib/row-heights.ts)
    if (process.env.RESTORE_ROWS) {
      const rows = await p.evaluate(() => [...document.querySelectorAll(".lc-grid > .lc-pane [data-testid='virtuoso-item-list'] > [data-index]")].map((el) => ({ i: Number(el.getAttribute("data-index")), h: el.offsetHeight, w: el.offsetWidth, len: (el.innerText ?? "").length, lines: (el.innerText ?? "").split("\n").length, cls: (el.firstElementChild?.firstElementChild?.className ?? "").toString().slice(0, 60), est: el.getAttribute("data-est") })));
      writeFileSync(process.env.RESTORE_ROWS, JSON.stringify(rows));
    }
    if (process.env.RESTORE_LOAF) {
      for (const key of r.evs) {
        const hit = r.loaf.filter((f) => f.start < key.start + key.dur && f.start + f.dur > key.start);
        console.log(`    slow key at +${Math.round(key.start - tk)} (${Math.round(key.dur)} ms): ${hit.map((f) => `frame ${Math.round(f.dur)} ms (render ${Math.round(f.render)}, style+layout ${Math.round(f.layout)}) ${f.scripts.slice(0, 4).map((x) => `${x.who}${x.fn ? ":" + x.fn : ""} ${x.dur}`).join(" | ")}`).join(" ; ") || "no long frame"}`);
      }
    }
    const keyDurs = [...r.keys, ...Array(Math.max(0, keys.length * 2 - r.keys.length)).fill(0)];
    const figures = {
      cpu: CPU,
      panes: PANES,
      spawnMs: SPAWN_MS,
      transcript: process.env.RESTORE_TRANSCRIPT ? "real" : "synthetic",
      restoreMs: doneAt === null ? null : Math.round(doneAt - t0),
      // E11: until every pane shows its history; budget: the attach (SPAWN_MS) + 1 s
      firstPaintMs: r.firstPaintAt === null ? null : Math.round(r.firstPaintAt - t0),
      // until every pane's list is mounted (after its first paint)
      listsMs: listsAt === null ? null : Math.round(listsAt - t0),
      atTypeEnd,
      longTasks: r.lt.length,
      longTaskMs: Math.round(r.lt.reduce((s, e) => s + e.dur, 0)),
      longestMs: Math.round(Math.max(0, ...r.lt.map((e) => e.dur))),
      keyP95Ms: pct(keyDurs, 0.95),
      slowKeys: r.keys.length,
      // a slow key's time split (Event Timing): waiting for the main thread, its handlers, then the paint
      slowKeyP50: ["wait", "handlers", "paint"].map((_, j) => Math.round(pct(r.parts.map((x) => x[j]), 0.5) ?? 0)),
      // the slowest keys: [wait, handlers, paint] ms each
      slowest: [...r.parts].sort((x, y) => y[0] + y[1] + y[2] - x[0] - x[1] - x[2]).slice(0, 8).map((x) => x.map(Math.round)),
      attention: r.att,
      // each pane's transcript list: how many times it changed height (sorted, one per pane)
      listResizes: [...r.listResizes].sort((x, y) => x - y),
    };
    console.log(`    restore: ${JSON.stringify(figures)}`);
    // E11's two budgets (B395: a key's paint within 50 ms; every pane's history within its attach + 1 s)
    const fpBudget = SPAWN_MS + 1000;
    console.log(`    restore budgets: keyP95Ms ${figures.keyP95Ms} / 50 ${figures.keyP95Ms <= 50 ? "ok" : "OVER"}; firstPaintMs ${figures.firstPaintMs} / ${fpBudget} ${figures.firstPaintMs !== null && figures.firstPaintMs <= fpBudget ? "ok" : "OVER"}`);
    if (process.env.RESTORE_PROFILE) {
      const pr = (await cdp.send("Profiler.stop")).profile;
      writeFileSync(join(OUT, `restore-profile-x${CPU}.cpuprofile`), JSON.stringify(pr));
      const dt = new Map();
      (pr.samples ?? []).forEach((id, i) => dt.set(id, (dt.get(id) ?? 0) + (pr.timeDeltas?.[i + 1] ?? 0) / 1000));
      const self = new Map();
      for (const nd of pr.nodes) {
        const t = dt.get(nd.id) ?? 0;
        if (!t || /^\((idle|program|garbage collector)\)$/.test(nd.callFrame.functionName)) continue;
        const f = nd.callFrame;
        const key = `${f.functionName || "(anon)"} ${(f.url || "").split("/").pop()}:${f.lineNumber}`;
        self.set(key, (self.get(key) ?? 0) + t);
      }
      const top = [...self.entries()].sort((x, y) => y[1] - x[1]).slice(0, 30).map(([k, v]) => `${v.toFixed(0)}ms ${k}`);
      console.log(`    restore profile:\n      ${top.join("\n      ")}`);
    }
    if (process.env.RESTORE_TRACE) {
      const done = new Promise((res) => cdp.once("Tracing.tracingComplete", res));
      await cdp.send("Tracing.end");
      await done;
      writeFileSync(join(OUT, `restore-trace-x${CPU}.json`), JSON.stringify(traced));
    }
    writeFileSync(join(OUT, `restore-x${CPU}.json`), JSON.stringify(figures, null, 2));
    if (doneAt === null) throw new Error("restore: not every pane drew its history in 30 s");
    if (listsAt === null) throw new Error("restore: not every pane mounted its list in 20 s after its first paint");
  },
});
