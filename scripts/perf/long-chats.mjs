// B864: what a frame costs in LONG REAL conversations, four sessions at once with their diffs open.
//   LONG_JSONL="<a.jsonl>;<b.jsonl>;<c.jsonl>;<d.jsonl>" GATE_NO_BUILD=1 \
//     pnpm gate --jobs 1 --states scripts/perf/long-chats.mjs --out <scratch dir>
// Four panes at his window (2048 x 1112), each with a real transcript streamed in but for its last
// LONG_LIVE records (default 60), every edit in view with its diff open. Then, per LONG_RUNS (3):
//   rest    4 s with nothing arriving;
//   live    the held-back records arrive, one per pane every LONG_EVERY ms (500), for 12 s;
//   wheel   the same, while the wheel turns the first pane up for 4 s and back down for 4 s;
//   typing  the same, while a word is typed into the first pane's composer.
// Per stretch: main-thread ms/s (script / layout / style), the frame gaps, tasks over 50 ms and
// the longest; typing adds key -> next frame. LONG_NO_RAF=1: no frame counter of its
// own (it forces a frame at every vsync); LONG_TRACE=<stretch><run>: the native work by kind. Prints `long:` lines and the medians, writes
// `<out>/long.json`. PERF_CPU=4 is the weaker machine. LONG_PROFILE=<stretch> prints the functions by
// self and by total time of that stretch (read it on an unminified build). The shots show real
// conversations: --out is a scratch folder, never the repository.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OUT } from "../gate/env.mjs";
import { step, spawnAgent, settle } from "../gate/harness.mjs";

const FILES = (process.env.LONG_JSONL ?? "").split(";").filter(Boolean);
if (FILES.length === 0) throw new Error("long-chats: LONG_JSONL names no transcript");
const LIVE = Number(process.env.LONG_LIVE ?? 60);
const EVERY = Number(process.env.LONG_EVERY ?? 500);
const RUNS = Number(process.env.LONG_RUNS ?? 3);
const CPU = Number(process.env.PERF_CPU ?? 1);
const ONLY = (process.env.LONG_ONLY ?? "rest,live,wheel,typing").split(",");
const NAMES = ["alpha", "beta", "repo", "sandbox"];

const records = (file, sess) => [
  { type: "system", subtype: "init", session_id: sess, model: "claude-opus-5-5", tools: ["Read"], mcp_servers: [], plugins: [] },
  ...readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))
    .filter((r) => (r.type === "user" || r.type === "assistant") && !r.isSidechain),
];
const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const pct = (a, q) => (a.length ? [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(q * a.length))] : 0);
const r1 = (n) => Math.round(n * 10) / 10;

/** Self and total ms per function of a CPU profile. */
const top = (pr, n = 30) => {
  const self = new Map(), byId = new Map(pr.nodes.map((x) => [x.id, x]));
  pr.samples.forEach((id, i) => self.set(id, (self.get(id) ?? 0) + (pr.timeDeltas[i + 1] ?? 0) / 1000));
  const name = (x) => `${x.callFrame.functionName || "(anon)"} ${x.callFrame.url.split("/").pop()}:${x.callFrame.lineNumber + 1}`;
  const selfBy = new Map(), totalBy = new Map();
  const walk = (id, seen) => {
    const x = byId.get(id), k = name(x), first = !seen.has(k);
    if (first) seen.add(k);
    let t = self.get(id) ?? 0;
    selfBy.set(k, (selfBy.get(k) ?? 0) + t);
    for (const c of x.children ?? []) t += walk(c, seen);
    if (first) { totalBy.set(k, (totalBy.get(k) ?? 0) + t); seen.delete(k); }
    return t;
  };
  walk(pr.nodes[0].id, new Set());
  const list = (m) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${v.toFixed(0).padStart(6)} ms ${k}`).join("\n      ");
  return `self:\n      ${list(selfBy)}\n    total:\n      ${list(totalBy)}`;
};

/** The longest stretches with no idle sample between them, each with the functions it went to: what one
 *  stall is made of (the totals above say only what costs most over all). */
const bursts = (pr, n = 6, min = 40) => {
  const byId = new Map(pr.nodes.map((x) => [x.id, x])), parent = new Map();
  for (const x of pr.nodes) for (const c of x.children ?? []) parent.set(c, x.id);
  const name = (x) => `${x.callFrame.functionName || "(anon)"}:${x.callFrame.lineNumber + 1}`;
  const out = []; let cur = null, at = 0;
  pr.samples.forEach((id, i) => {
    const dt = (pr.timeDeltas[i + 1] ?? 0) / 1000; at += dt;
    if (byId.get(id).callFrame.functionName === "(idle)") { if (cur) out.push(cur); cur = null; return; }
    cur ??= { from: at, ms: 0, self: new Map(), total: new Map() };
    cur.ms += dt; const k = name(byId.get(id)); cur.self.set(k, (cur.self.get(k) ?? 0) + dt);
    const seen = new Set(); for (let x = id; x !== undefined; x = parent.get(x)) { const t = name(byId.get(x)); if (!seen.has(t)) { seen.add(t); cur.total.set(t, (cur.total.get(t) ?? 0) + dt); } }
  });
  if (cur) out.push(cur);
  const infra = /^(\(root\)|\(anon\)|performWork|performSync|flush|renderRoot|beginWork|update(Function|Memo|Simple|Forward|Class|Host)|processRoot|commit|recursively|workLoop|performUnit|callComponent|runWith|exports\.)/;
  const list = (m, skip) => [...m].filter(([k]) => !skip || !infra.test(k)).sort((a, b) => b[1] - a[1]).slice(0, 9).map(([k, v]) => `${k} ${v.toFixed(0)}`).join(" | ");
  return out.filter((b) => b.ms >= min).sort((a, b) => b.ms - a.ms).slice(0, n).map((b) => `${b.ms.toFixed(0)} ms at ${(b.from / 1000).toFixed(1)} s\n        total: ${list(b.total, true)}\n        self:  ${list(b.self)}`).join("\n      ") || "none";
};

await step(`long-chats${CPU > 1 ? `-cpu${CPU}` : ""}`, {
  width: 2048, height: 1112, theme: "dark", platform: "win",
  drive: async (p) => {
    const held = [];
    for (let i = 0; i < NAMES.length; i++) {
      await spawnAgent(p, NAMES[i]);
      const sess = `mock-sess-${i + 1}`;
      const all = records(FILES[i % FILES.length], sess);
      const keep = all.slice(0, -LIVE * RUNS * 3);
      held.push({ sess, rows: all.slice(-LIVE * RUNS * 3).map((r) => JSON.stringify(r)) });
      for (let k = 0; k < keep.length; k += 50) {
        await p.evaluate(([s, ls]) => { for (const line of ls) window.__mockEmit("claude-stream:" + s, { type: "stdout", line }); }, [sess, keep.slice(k, k + 50).map((r) => JSON.stringify(r))]);
      }
      console.log(`    pane ${NAMES[i]}: ${keep.length} records in, ${held[i].rows.length} held for the live stretches`);
    }
    await settle(p, 3000);
    const openDiffs = () => p.evaluate(() => { for (const b of document.querySelectorAll("[data-testid='nc-group-diff']")) if (!b.closest("[data-testid='nc-group']")?.querySelector("[data-testid='nc-diff']")) b.click(); });
    await openDiffs();
    await settle(p, 1000);
    await p.evaluate((h) => {
      window.__held = h;
      window.__feed = (ms) => {
        window.__feedId = window.setInterval(() => {
          for (const x of window.__held) {
            const line = x.rows.shift();
            if (line) window.__mockEmit("claude-stream:" + x.sess, { type: "stdout", line });
          }
        }, ms);
      };
    }, held);
    const cdp = await p.context().newCDPSession(p);
    await cdp.send("Performance.enable");
    if (CPU > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU });
    const metrics = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
    const pane = p.locator("[data-testid='transcript']").first();
    const box = await pane.boundingBox();

    let runNo = 0;
    const census = () => p.evaluate(() => {
      const m = {};
      for (const a of document.getAnimations()) {
        if (a.playState !== "running") continue;
        const t = a.effect?.target, r = t?.getBoundingClientRect();
        const k = `${a.animationName ?? a.transitionProperty ?? "js"} on ${t?.tagName.toLowerCase()}.${String(t?.className?.baseVal ?? t?.className ?? "").split(" ").slice(0, 2).join(".")}${a.effect?.pseudoElement ?? ""} [${[...new Set(a.effect.getKeyframes().flatMap((f) => Object.keys(f)))].filter((x) => !/^(offset|computedOffset|easing|composite)$/.test(x)).join(",")}]${r && r.width > 0 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight ? "" : " OFFSCREEN"}`;
        m[k] = (m[k] ?? 0) + 1;
      }
      return m;
    });
    const traced = async (fn) => {
      const ev = []; const on = (d) => ev.push(...d.value); cdp.on("Tracing.dataCollected", on);
      await cdp.send("Tracing.start", { transferMode: "ReportEvents", traceConfig: { includedCategories: ["devtools.timeline", "disabled-by-default-devtools.timeline", "disabled-by-default-devtools.timeline.invalidationTracking", "toplevel", "blink", "cc"], excludedCategories: ["*"] } });
      const t0 = Date.now(); const out = await fn(); const s = (Date.now() - t0) / 1000;
      const done = new Promise((r) => cdp.once("Tracing.tracingComplete", r)); await cdp.send("Tracing.end"); await done; cdp.off("Tracing.dataCollected", on);
      const main = new Set(ev.filter((e) => e.name === "thread_name" && e.args?.name === "CrRendererMain").map((e) => `${e.pid}:${e.tid}`));
      const byT = new Map();
      for (const e of ev) if (e.ph === "X" && main.has(`${e.pid}:${e.tid}`)) { const k = `${e.pid}:${e.tid}`; (byT.get(k) ?? byT.set(k, []).get(k)).push(e); }
      const xs = [...byT.values()].sort((a, b) => b.length - a.length)[0].sort((a, b) => a.ts - b.ts || b.dur - a.dur);
      const self = new Map(), n = new Map(), stack = [];
      for (const e of xs) {
        while (stack.length && stack.at(-1).ts + stack.at(-1).dur <= e.ts) stack.pop();
        const top = stack.at(-1); if (top) self.set(top.name, self.get(top.name) - e.dur);
        self.set(e.name, (self.get(e.name) ?? 0) + e.dur); n.set(e.name, (n.get(e.name) ?? 0) + 1); stack.push(e);
      }
      console.log(`    trace (${s.toFixed(1)} s), self ms/s (count/s):\n      ` + [...self].sort((a, b) => b[1] - a[1]).slice(0, 22).map(([k, v]) => `${(v / 1000 / s).toFixed(1).padStart(7)}  (${(n.get(k) / s).toFixed(0)}/s) ${k}`).join("\n      "));
      const cnt = (f) => { const m = new Map(); for (const e of ev) { const k = f(e); if (k) m.set(k, (m.get(k) ?? 0) + 1); } return [...m].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, v]) => `${(v / s).toFixed(1)}/s ${k}`).join(" | "); };
      console.log("    invalidations: " + cnt((e) => e.name === "StyleRecalcInvalidationTracking" && `${e.args?.data?.reason} ${e.args?.data?.extraData ?? ""} ${String(e.args?.data?.nodeName).slice(0, 70)}`));
      console.log("    asked by: " + cnt((e) => (e.name === "TimerFire" || e.name === "FireAnimationFrame" || e.name === "EventDispatch" || e.name === "FunctionCall") && `${e.name} ${e.args?.data?.type ?? ""}${e.args?.data?.functionName ?? ""}:${e.args?.data?.lineNumber ?? ""}`));
      return out;
    };
    const stretch = async (name, live, act) => {
      await p.evaluate((noRaf) => {
        const f = { gaps: [], tasks: [], keys: [], stop: false };
        window.__f = f;
        f.obs = new PerformanceObserver((l) => { for (const e of l.getEntries()) f.tasks.push(e.duration); });
        f.obs.observe({ type: "longtask" });
        let last = performance.now();
        const loop = () => { const t = performance.now(); f.gaps.push(t - last); last = t; if (!f.stop) requestAnimationFrame(loop); };
        if (!noRaf) requestAnimationFrame(loop);
      }, process.env.LONG_NO_RAF === "1");
      if (live) await p.evaluate((ms) => window.__feed(ms), EVERY);
      const prof = process.env.LONG_PROFILE === name;
      if (prof) { await cdp.send("Profiler.enable"); await cdp.send("Profiler.setSamplingInterval", { interval: 250 }); await cdp.send("Profiler.start"); }
      const a = await metrics(), t0 = Date.now();
      if (process.env.LONG_TRACE === `${name}${runNo}`) await traced(act); else await act();
      const b = await metrics(), s = (Date.now() - t0) / 1000;
      if (prof) { const pr = (await cdp.send("Profiler.stop")).profile; console.log(`    profile of ${name} (${s.toFixed(1)} s)\n    ${top(pr)}\n    stalls:\n      ${bursts(pr)}`); }
      const f = await p.evaluate(() => { clearInterval(window.__feedId); window.__f.stop = true; window.__f.obs.disconnect(); return { gaps: window.__f.gaps, tasks: window.__f.tasks, keys: window.__f.keys }; });
      const per = (k) => r1(((b[k] - a[k]) * 1000) / s);
      const out = {
        name, msPerS: per("TaskDuration"), script: per("ScriptDuration"), layout: per("LayoutDuration"), style: per("RecalcStyleDuration"),
        gapP95: r1(pct(f.gaps, 0.95)), gapMax: r1(Math.max(0, ...f.gaps)), over33: f.gaps.filter((g) => g > 33).length, over50: f.gaps.filter((g) => g > 50).length,
        tasks50: f.tasks.length, taskMax: r1(Math.max(0, ...f.tasks)), nodes: b.Nodes, heapMB: Math.round(b.JSHeapUsedSize / 1e6),
        ...(f.keys.length ? { keyP50: r1(pct(f.keys, 0.5)), keyP95: r1(pct(f.keys, 0.95)), keyMax: r1(Math.max(...f.keys)) } : {}),
      };
      console.log(`    long: ${JSON.stringify(out)}`);
      if (name === "rest") console.log(`    animations: ${JSON.stringify(await census(), null, 0)}`);
      await settle(p, 700);
      return out;
    };

    const all = [];
    for (let run = 0; run < RUNS; run++) {
      runNo = run;
      if (ONLY.includes("rest")) all.push(await stretch("rest", false, () => p.waitForTimeout(4000)));
      if (ONLY.includes("live")) all.push(await stretch("live", true, async () => { for (let k = 0; k < 4; k++) { await p.waitForTimeout(3000); await openDiffs(); } }));
      if (ONLY.includes("wheel")) all.push(await stretch("wheel", true, async () => {
        await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        for (const dir of [-1, 1]) for (const end = Date.now() + 4000; Date.now() < end;) { await p.mouse.wheel(0, dir * 200); await p.waitForTimeout(40); }
      }));
      if (ONLY.includes("typing")) {
        const ta = p.locator("[data-testid='pane-input'] textarea, .lc-pane textarea, textarea").first();
        await ta.click();
        all.push(await stretch("typing", true, async () => {
          await p.evaluate(() => {
            window.addEventListener("keydown", () => { const t = performance.now(); requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = () => window.__f.keys.push(performance.now() - t); c.port2.postMessage(0); }); }, { capture: true, once: false });
          });
          for (let k = 0; k < 60; k++) { await p.keyboard.press("abcdefgh"[k % 8]); await p.waitForTimeout(60); }
        }));
        await ta.fill("");
      }
    }
    const medians = {};
    for (const n of ONLY) {
      const rows = all.filter((x) => x.name === n);
      if (rows.length) medians[n] = Object.fromEntries(Object.keys(rows[0]).filter((k) => k !== "name").map((k) => [k, med(rows.map((x) => x[k]))]));
    }
    for (const [n, m] of Object.entries(medians)) console.log(`    long-median ${n}: ${JSON.stringify(m)}`);
    writeFileSync(join(OUT, "long.json"), JSON.stringify({ medians, all }, null, 1));
  },
});
