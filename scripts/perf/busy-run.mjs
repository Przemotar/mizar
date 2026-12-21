// B373 (owner reports 2026-10-26: "for a while scrolling and moving the session panels did not
// work"; "scrolling froze again, and at such a moment the whole launcher reacts slower"; then "a
// mega performance push, squeeze out everything so it runs smoothly and fast, but not at the cost of
// quality and UX"). His live copy after 45 h: the renderer ~half a core all the time, 1.15 GB.
// Both reports came from a pane holding a long autonomous run: ~45 finished subagents and one
// running, background commands (some failed), many tool rows, in a grid of five busy panes.
// A states file for the gate's runner (one browser, so `--jobs 1`):
//   `pnpm gate --jobs 1 --states scripts/perf/busy-run.mjs --out <dir>`
// Five panes at his window. Pane 1 gets the long run (BUSY_ROUNDS rounds of ~85 records, ~3800 at
// the default 45) with the subagents listed for it alone; panes 2-5 a long conversation and a turn
// in flight. Then (BUSY_PHASE=measure, the default):
//   1. rest, nothing arriving: main-thread ms/s, long tasks; the same with every animation paused;
//      each animation name playing alone;
//   2. live: a tool row in every pane every BUSY_EVERY_MS (200): ms/s, ms per update;
//   3. input during the live stretch: wheel in pane 1, a click on a tool group, typing in a composer
//      (Event Timing: input delay / handlers / paint after);
//   4. BUSY_PROFILE=1: a CPU profile of the live stretch, top self-time functions.
// BUSY_PHASE=soak: updates for BUSY_SOAK_S (300) seconds, the heap after a forced GC every minute.
// Prints `busy:` lines and writes `<out>/busy.json`.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { OUT } from "../gate/env.mjs";
import { convo } from "../gate/fixtures.mjs";
import { step, spawnAgent, settle } from "../gate/harness.mjs";
import { longConvo } from "../gate/helpers.mjs";

const IDS = ["alpha", "repo", "beta", "sandbox", "alpha"];
const PHASE = process.env.BUSY_PHASE ?? "measure";
const ROUNDS = Number(process.env.BUSY_ROUNDS ?? 45);
const EVERY_MS = Number(process.env.BUSY_EVERY_MS ?? 200);
const SOAK_S = Number(process.env.BUSY_SOAK_S ?? 300);
const M = "claude-opus-5-5";
const say = (id, text) => ({ type: "assistant", message: { id, role: "assistant", model: M, content: [{ type: "text", text }] } });
const call = (id, tid, name, input) => ({ type: "assistant", message: { id, role: "assistant", model: M, content: [{ type: "tool_use", id: tid, name, input }] } });
const res = (tid, content, isError = false) => ({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: tid, content, ...(isError ? { is_error: true } : {}) }] } });
const note = (id, status, summary) => ({
  type: "user",
  origin: { kind: "task-notification" },
  message: { role: "user", content: `<task-notification>\n<task-id>${id}</task-id>\n<status>${status}</status>\n<summary>${summary}</summary>\n</task-notification>` },
});
const TOOLS = (n, k) =>
  [
    ["Read", { file_path: `/mock/alpha/src/file-${n}-${k}.ts` }],
    ["Grep", { pattern: `card-${n}-${k}`, path: "/mock/alpha/src" }],
    ["Bash", { command: `pnpm vitest run part-${k}`, description: `Run tests part ${k}` }],
    ["Edit", { file_path: `/mock/alpha/src/file-${n}-${k}.ts`, old_string: "a", new_string: "b" }],
  ][k % 4];

/** The long autonomous run: each round a dispatched subagent, 36 tool rows, a background command,
 *  the notifications and prose; the last round's subagent and command still run. */
export const busyRun = (sessId, rounds = 45) => {
  const out = [{ type: "system", subtype: "init", session_id: sessId, model: M, tools: ["Read", "Bash", "Grep", "Edit", "Agent"], mcp_servers: [], plugins: [] }];
  out.push({ type: "user", origin: { kind: "human" }, message: { role: "user", content: "work through the queue" } });
  for (let r = 0; r < rounds; r++) {
    const n = String(r).padStart(2, "0");
    out.push(say(`m${n}a`, `Round ${n}: dispatching the worker for card T${n} and checking \`src/file-${n}-0.ts\` meanwhile.`));
    out.push(call(`m${n}b`, `ag${n}`, "Agent", { subagent_type: "general-purpose", description: `Worker for card T${n}`, prompt: `Do card T${n}.`, run_in_background: true }));
    out.push(res(`ag${n}`, "Async agent launched successfully"));
    for (let k = 0; k < 36; k++) {
      const tid = `t${n}_${k}`;
      const [name, input] = TOOLS(n, k);
      out.push(call(`m${n}c${k}`, tid, name, input));
      out.push(res(tid, k % 11 === 5 ? "Exit code 1\nerror: part failed" : `line one of ${tid}\nline two\nline three`, k % 11 === 5));
      if (k % 12 === 11) out.push(say(`m${n}s${k}`, `Checked ${k + 1} files for card T${n}; ` + "the pattern holds in every one of them and the tests pass. ".repeat(2)));
    }
    out.push(call(`m${n}d`, `bg${n}`, "Bash", { command: `pnpm build part-${n}`, description: `Build part ${n}`, run_in_background: true }));
    out.push(res(`bg${n}`, `Command running in background with ID: bg${n}x. Output is being written to: /mock/alpha/tasks/bg${n}x.output`));
    if (r < rounds - 1) {
      const failed = r % 4 === 0;
      out.push(note(`bg${n}x`, failed ? "failed" : "completed", `Background command "Build part ${n}" ${failed ? "failed with exit code 1" : "completed (exit code 0)"}`));
      out.push(note(`ag${n}x`, "completed", `Agent "Worker for card T${n}" finished`));
      out.push(say(`m${n}e`, `Card T${n} is done: the worker's report checks out, the build ${failed ? "failed and is re-queued" : "passed"}.\n\n- one\n- two\n- three`));
    }
  }
  return out;
};

const SUBAGENTS = `window.__mockSubagentsBySession = { "mock-sess-1": Array.from({ length: ${ROUNDS} }, (_, i) => {
  const n = String(i).padStart(2, "0");
  const last = i === ${ROUNDS} - 1;
  return { agent_id: "a" + i, tool_use_id: "ag" + n, agent_type: "general-purpose", description: "Worker for card T" + n, model: "opus", spawn_depth: 1,
    // finished workers' last activity lies in the past at any BUSY_ROUNDS (2026-10-27: "an hour ago
    // plus i minutes" put workers 60+ in the future at 135 rounds, and 84 rows drew as running)
    last_activity_ms: last ? Date.now() - 1000 : Date.now() - (${ROUNDS} - i) * 60000, first_activity_ms: Date.now() - (${ROUNDS} - i) * 60000 - 600000, has_transcript: true, last_line: "Read", stopped_by_user: false };
}) };`;

const metrics = async (cdp) => {
  const { metrics: m } = await cdp.send("Performance.getMetrics");
  const g = (k) => m.find((x) => x.name === k)?.value ?? 0;
  return { script: g("ScriptDuration"), layout: g("LayoutDuration"), style: g("RecalcStyleDuration"), task: g("TaskDuration"), layouts: g("LayoutCount"), styles: g("RecalcStyleCount"), heap: g("JSHeapUsedSize"), nodes: g("Nodes"), listeners: g("JSEventListeners"), t: g("Timestamp") };
};
const perSec = (a, b, k) => Math.round(((b[k] - a[k]) / (b.t - a.t)) * 1000 * 10) / 10;
const window_ = async (p, cdp, ms) => {
  await p.evaluate(() => { window.__longs = []; });
  const a = await metrics(cdp);
  await p.waitForTimeout(ms);
  const b = await metrics(cdp);
  const longs = await p.evaluate(() => window.__longs);
  return {
    taskMsPerSec: perSec(a, b, "task"), scriptMsPerSec: perSec(a, b, "script"), styleMsPerSec: perSec(a, b, "style"), layoutMsPerSec: perSec(a, b, "layout"),
    layoutsPerSec: Math.round((b.layouts - a.layouts) / (b.t - a.t)), stylesPerSec: Math.round((b.styles - a.styles) / (b.t - a.t)),
    longTasksPerMin: Math.round((longs.length / (b.t - a.t)) * 60 * 10) / 10, longMax: longs.length ? Math.max(...longs) : 0,
  };
};
const pct = (xs, q) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))] * 10) / 10;
};
const heapAfterGc = async (cdp) => {
  await cdp.send("HeapProfiler.collectGarbage");
  const m = await metrics(cdp);
  return { heapMb: Math.round((m.heap / 1048576) * 10) / 10, nodes: m.nodes, listeners: m.listeners };
};
const profileTop = (pr, n = 30) => {
  const dt = new Map();
  const ids = pr.samples ?? [];
  for (let i = 0; i < ids.length; i++) dt.set(ids[i], (dt.get(ids[i]) ?? 0) + (pr.timeDeltas?.[i + 1] ?? 0) / 1000);
  const self = new Map();
  for (const nd of pr.nodes) {
    const t = dt.get(nd.id) ?? 0;
    if (!t) continue;
    const f = nd.callFrame;
    const key = `${f.functionName || "(anon)"} ${(f.url || "").split("/").pop()}:${f.lineNumber}:${f.columnNumber}`;
    self.set(key, (self.get(key) ?? 0) + t);
  }
  return [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${v.toFixed(0)}ms ${k}`);
};

/** Running animations by pane, name and element (what keeps the main thread in frames). */
const animsNow = (p) =>
  p.evaluate(() => {
    const panes = [...document.querySelectorAll(".lc-grid > .lc-pane")];
    const by = {};
    for (const a of document.getAnimations()) {
      if (a.playState !== "running") continue;
      const el = a.effect?.target;
      const pane = panes.findIndex((x) => x.contains(el)) + 1;
      const key = `p${pane} ${a.animationName ?? a.transitionProperty ?? a.constructor.name} @ ${el?.tagName?.toLowerCase()}.${String(el?.className?.baseVal ?? el?.className ?? "").split(" ").slice(0, 2).join(".")}${a.effect?.pseudoElement ?? ""}`;
      by[key] = (by[key] ?? 0) + 1;
    }
    return by;
  });

/** A tool row in every pane every `every` ms, from a page interval (no round trip per row). BUSY_STAGGER=1:
 *  each pane at its own moment, as real sessions run (B693), not all in one frame. */
const startRows = (p, every) =>
  p.evaluate(([ids, ms, model, stagger]) => {
    let tick = 0;
    window.__busyRows = 0;
    window.__busyTimer = window.setInterval(() => {
      const turn = tick++, n = stagger ? Math.floor(turn / ids) + 1 : turn + 1;
      for (let i = 1; i <= ids; i++) {
        if (stagger && turn % ids !== i - 1) continue;
        const s2 = "mock-sess-" + i;
        const id = `tu_live_${i}_${n}`;
        const out = (ev) => window.__mockEmit("claude-stream:" + s2, { type: "stdout", line: JSON.stringify(ev) });
        out({ type: "assistant", message: { id: `msg_live_${i}_${n}`, role: "assistant", model, content: [{ type: "tool_use", id, name: "Bash", input: { command: `node tools/run.mjs --case ${n}`, description: `Run case ${n}` } }] } });
        out({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: `case ${n}: ok\n`.repeat(3) }] } });
        window.__busyRows += 1;
      }
    }, stagger ? ms / ids : ms);
  }, [IDS.length, every, M, process.env.BUSY_STAGGER === "1"]);
const stopRows = (p) => p.evaluate(() => window.clearInterval(window.__busyTimer));

await step(`busy-run-${PHASE}-dark`, {
  width: 2048,
  height: 1112,
  platform: "win",
  extraInit: SUBAGENTS,
  drive: async (p) => {
    for (const id of IDS) await spawnAgent(p, id);
    await settle(p, 800);
    const emitAll = async (events, s) => {
      for (let i = 0; i < events.length; i += 16) {
        const lines = events.slice(i, i + 16).map((ev) => JSON.stringify(ev));
        await p.evaluate(([s2, ls]) => { for (const line of ls) window.__mockEmit("claude-stream:" + s2, { type: "stdout", line }); }, [s, lines]);
      }
    };
    const run = busyRun("mock-sess-1", ROUNDS);
    await emitAll(run, "mock-sess-1");
    for (let i = 2; i <= IDS.length; i++) {
      await emitAll(longConvo(IDS[i - 1], "mock-sess-" + i), "mock-sess-" + i);
      await p.evaluate((s) => window.dispatchEvent(new CustomEvent("lc-local-user-msg", { detail: { sessionId: s, text: "next step" } })), "mock-sess-" + i);
      await emitAll(convo.slice(0, 3), "mock-sess-" + i);
    }
    await settle(p, 4000);
    const cdp = await p.context().newCDPSession(p);
    await cdp.send("Performance.enable");
    // B395: PERF_CPU=4 slows the CPU 4x (as window.mjs), for the wheel figure under a slow machine's load
    if (Number(process.env.PERF_CPU ?? 1) > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: Number(process.env.PERF_CPU) });
    await p.evaluate(() => {
      window.__longs = [];
      new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__longs.push(Math.round(e.duration)); }).observe({ type: "longtask", buffered: false });
      window.__ev = [];
      new PerformanceObserver((l) => {
        for (const e of l.getEntries())
          if (e.interactionId || e.name === "wheel")
            window.__ev.push({ name: e.name, start: e.startTime, dur: e.duration, delay: e.processingStart - e.startTime, proc: e.processingEnd - e.processingStart, paint: e.startTime + e.duration - e.processingEnd });
      }).observe({ type: "event", durationThreshold: 16, buffered: false });
    });
    const info = await p.evaluate(() => {
      const panes = [...document.querySelectorAll(".lc-grid > .lc-pane")];
      const sc = panes[0]?.querySelector("[data-testid='transcript']");
      return { panes: panes.length, nodes: document.getElementsByTagName("*").length, pane1Nodes: panes[0]?.getElementsByTagName("*").length ?? 0, pane1ScrollHeight: sc?.scrollHeight ?? 0, subagentRows: panes[0]?.querySelectorAll("[data-testid='panel-agent-row']").length ?? 0 };
    });
    info.records = run.length;
    const heap0 = await heapAfterGc(cdp);
    console.log(`    busy: ${JSON.stringify({ info, heap0 })}`);
    const result = { at: new Date().toISOString(), phase: PHASE, info, heap0 };

    if (PHASE === "soak") {
      await startRows(p, EVERY_MS);
      const samples = [{ s: 0, ...heap0 }];
      for (let s = 60; s <= SOAK_S; s += 60) {
        await p.waitForTimeout(60_000);
        const h = await heapAfterGc(cdp);
        const rows = await p.evaluate(() => window.__busyRows);
        samples.push({ s, rows, ...h });
        console.log(`    busy: ${JSON.stringify({ soak: samples.at(-1) })}`);
      }
      await stopRows(p);
      await settle(p, 2000);
      const rest = await window_(p, cdp, 5000);
      const h1 = await heapAfterGc(cdp);
      result.animsAfter = await animsNow(p);
      console.log(`    busy-anims after: ${JSON.stringify(result.animsAfter)}`);
      result.soak = { everyMs: EVERY_MS, samples, restAfter: rest, heapAfter: h1, mbPerMin: Math.round(((h1.heapMb - heap0.heapMb) / (SOAK_S / 60)) * 100) / 100 };
      console.log(`    busy: ${JSON.stringify({ soakEnd: result.soak.restAfter, heapAfter: h1, mbPerMin: result.soak.mbPerMin })}`);
      writeFileSync(join(OUT, "busy.json"), JSON.stringify(result, null, 2) + "\n");
      return;
    }

    // BUSY_CSS: a candidate fix as an in-page style, measured against the same page
    if (process.env.BUSY_CSS) {
      await p.addStyleTag({ content: process.env.BUSY_CSS });
      await settle(p, 500);
    }
    // 1. rest: nothing arriving (turns in flight in panes 2-5, the running subagent in pane 1)
    result.rest = await window_(p, cdp, 5000);
    console.log(`    busy: ${JSON.stringify({ rest: result.rest })}`);
    result.anims = await animsNow(p);
    console.log(`    busy-anims: ${JSON.stringify(result.anims)}`);
    await p.evaluate(() => { window.__paused = document.getAnimations().filter((x) => x.playState === "running"); window.__paused.forEach((x) => x.pause()); });
    result.restNoAnim = await window_(p, cdp, 4000);
    console.log(`    busy: ${JSON.stringify({ restNoAnim: result.restNoAnim })}`);
    const names = await p.evaluate(() => [...new Set(window.__paused.map((x) => x.animationName ?? "?"))]);
    result.alone = {};
    for (const nm of names) {
      await p.evaluate((n) => window.__paused.forEach((x) => ((x.animationName ?? "?") === n ? x.play() : x.pause())), nm);
      await p.waitForTimeout(300);
      const w = await window_(p, cdp, 2500);
      result.alone[nm] = { taskMsPerSec: w.taskMsPerSec, styleMsPerSec: w.styleMsPerSec };
    }
    await p.evaluate(() => window.__paused.forEach((x) => x.play()));
    console.log(`    busy: ${JSON.stringify({ alone: result.alone })}`);

    // 2. live: a tool row in every pane every EVERY_MS
    await startRows(p, EVERY_MS);
    await p.waitForTimeout(1500);
    if (process.env.BUSY_PROFILE) {
      await cdp.send("Profiler.enable");
      await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
      await cdp.send("Profiler.start");
    }
    const r0 = await p.evaluate(() => window.__busyRows);
    const live = await window_(p, cdp, 5000);
    const r1 = await p.evaluate(() => window.__busyRows);
    if (process.env.BUSY_PROFILE) result.profile = profileTop((await cdp.send("Profiler.stop")).profile);
    live.updatesPerSec = Math.round(((r1 - r0) / 5) * 10) / 10;
    live.msPerUpdateOverRest = Math.round(((live.taskMsPerSec - result.rest.taskMsPerSec) / live.updatesPerSec) * 10) / 10;
    result.live = live;
    console.log(`    busy: ${JSON.stringify({ live })}`);
    if (result.profile) console.log(`    busy-profile (5 s live):\n      ${result.profile.join("\n      ")}`);

    // 3. input while the rows keep arriving
    const pane = (i) => p.locator(".lc-grid > .lc-pane").nth(i);
    const centerOf = async (loc) => {
      const b = await loc.boundingBox({ timeout: 3000 });
      return b ? { x: b.x + b.width / 2, y: b.y + Math.min(b.height / 2, 14) } : null;
    };
    const worstSince = async (t0, name) => {
      const evs = await p.evaluate(([t, n]) => window.__ev.filter((e) => e.start >= t && (!n || e.name === n)), [t0, name]);
      const w = evs.reduce((m, e) => (e.dur > (m?.dur ?? -1) ? e : m), null);
      return { n: evs.length, worstMs: w ? Math.round(w.dur) : 0, delayMs: w ? Math.round(w.delay) : 0, procMs: w ? Math.round(w.proc) : 0, paintMs: w ? Math.round(w.paint) : 0, event: w?.name ?? "(under 16 ms)" };
    };
    const input = {};
    // wheel: one notch every 60 ms for 3 s in pane 1, frames sampled in the page
    const sc = await centerOf(pane(0).locator("[data-testid='transcript']").first());
    await p.evaluate(() => {
      const el = document.querySelectorAll(".lc-grid > .lc-pane")[0].querySelector("[data-testid='transcript']");
      window.__wheel = { el, top0: el.scrollTop, lat: [], frames: [] };
      el.addEventListener("wheel", (e) => { const ts = e.timeStamp; requestAnimationFrame(() => window.__wheel.lat.push(performance.now() - ts)); }, { passive: true });
      let last = performance.now();
      const loop = (t) => { window.__wheel.frames.push(t - last); last = t; if (!window.__wheel.stop) requestAnimationFrame(loop); };
      requestAnimationFrame(loop);
    });
    await p.mouse.move(sc.x, sc.y + 120);
    let t0 = await p.evaluate(() => performance.now());
    const tw = Date.now();
    while (Date.now() - tw < 3000) {
      await p.mouse.wheel(0, -120);
      await p.waitForTimeout(60);
    }
    const wh = await p.evaluate(() => { const w = window.__wheel; w.stop = true; return { lat: w.lat, frames: w.frames.slice(1), moved: Math.round(w.top0 - w.el.scrollTop) }; });
    input.wheel = { events: wh.lat.length, toFrameP50: pct(wh.lat, 0.5), toFrameP95: pct(wh.lat, 0.95), frameP50: pct(wh.frames, 0.5), frameP95: pct(wh.frames, 0.95), framesOver50: wh.frames.filter((f) => f > 50).length, movedPx: wh.moved };
    // click: a tool group header in pane 3, twice (open, close)
    const clicks = [];
    for (let i = 0; i < 2; i++) {
      const c = await centerOf(pane(2).locator("[data-testid='nc-group-header']").last()).catch(() => null);
      if (!c) break;
      t0 = await p.evaluate(() => performance.now());
      await p.mouse.click(c.x, c.y);
      await p.waitForTimeout(600);
      clicks.push(await worstSince(t0));
    }
    input.clickGroup = clicks;
    // typing: click into pane 2's composer, then ten characters 60 ms apart
    const cc = await centerOf(pane(1).locator("[data-testid='composer']").first()).catch(() => null);
    if (cc) {
      await p.mouse.click(cc.x, cc.y);
      await p.waitForTimeout(300);
      t0 = await p.evaluate(() => performance.now());
      await p.keyboard.type("abcdefghij", { delay: 60 });
      await p.waitForTimeout(500);
      const evs = await p.evaluate((t) => window.__ev.filter((e) => e.start >= t && e.name.startsWith("key")), t0);
      input.typing = { slowKeys: evs.length, worstMs: evs.length ? Math.round(Math.max(...evs.map((e) => e.dur))) : 0, p50Ms: pct(evs.map((e) => e.dur), 0.5) };
    }
    await stopRows(p);
    result.input = input;
    console.log(`    busy: ${JSON.stringify({ input })}`);
    await settle(p, 1500);
    result.restAfter = await window_(p, cdp, 4000);
    result.heapAfter = await heapAfterGc(cdp);
    result.animsAfter = await animsNow(p);
    console.log(`    busy-anims after: ${JSON.stringify(result.animsAfter)}`);
    console.log(`    busy: ${JSON.stringify({ restAfter: result.restAfter, heapAfter: result.heapAfter })}`);
    writeFileSync(join(OUT, "busy.json"), JSON.stringify(result, null, 2) + "\n");
  },
});
