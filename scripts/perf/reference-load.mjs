// B412 / B395 (owner 2026-11-01: 0.2 waits until the app meets these budgets on the reference load,
// on his machine AND on a weaker-machine profile, CPU x4): the reference load is 8 sessions, all
// working, each with 2 subagents running. His budgets:
//   - input p95 < 50 ms (typing into a composer while everything streams);
//   - scrolling: no frame over 8 ms (120 Hz+), no jump;
//   - pane toggle (Full window and back) < 100 ms to the settled frame;
//   - main thread with the 8 panes working < 50 ms/s.
// A states file for the gate's runner (one browser): `pnpm gate --jobs 1 --states scripts/perf/reference-load.mjs`
// (PERF_CPU=4 for the weaker machine). Prints `refload:` lines with each figure beside its budget and
// writes `<out>/refload.json`. It reports; perf-check holds the baseline-relative regressions.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { OUT } from "../gate/env.mjs";
import { convo } from "../gate/fixtures.mjs";
import { step, spawnAgent, settle } from "../gate/harness.mjs";
import { longConvo, emit } from "../gate/helpers.mjs";

const IDS = ["alpha", "beta", "repo", "sandbox", "alpha", "beta", "repo", "sandbox"];
const CPU = Number(process.env.PERF_CPU ?? 1);
const EVERY_MS = Number(process.env.REF_EVERY_MS ?? 400);
export const BUDGETS = { inputP95Ms: 50, frameOverMs: 8, toggleMs: 100, workingMsPerSec: 50 };

// two running subagents per session, fresh for the whole run (a getter, so they never age into done)
const SUBAGENTS = `(() => {
  const by = {};
  for (let s = 1; s <= ${IDS.length}; s++) {
    by["mock-sess-" + s] = [0, 1].map((k) => {
      const a = { agent_id: "ref" + s + "_" + k, tool_use_id: "toolu_ref" + s + "_" + k, agent_type: "general-purpose", description: "Worker " + k + " of session " + s, model: k ? "sonnet" : "opus", spawn_depth: 1, first_activity_ms: Date.now() - 300000, has_transcript: true, last_line: "Bash", stopped_by_user: false };
      Object.defineProperty(a, "last_activity_ms", { get: () => Date.now() - 1200, enumerable: true });
      return a;
    });
  }
  window.__mockSubagentsBySession = by;
})();`;

// B625: REF_CONTENT=text - each record is an answer as Claude Code writes them (Markdown with a
// list, inline code and a 24-line TypeScript block) and an Edit call with its diff, instead of a Bash row
const CONTENT = process.env.REF_CONTENT ?? "rows";
const startRows = (p, sessions, every) =>
  p.evaluate(([ss, ms, content]) => {
    let n = 0;
    const code = (k) =>
      Array.from({ length: 24 }, (_, i) => `  const value${i} = await load("${k}-${i}", { retries: ${i % 4}, timeoutMs: ${1000 + i * 50} }); // step ${i}`).join("\n");
    window.__refRows = window.setInterval(() => {
      n += 1;
      for (const s of ss) {
        const id = `tu_ref_${s}_${n}`;
        const out = (ev) => window.__mockEmit("claude-stream:" + s, { type: "stdout", line: JSON.stringify(ev) });
        if (content === "text") {
          const text = `## Step ${n}\n\nThe loader now retries **${n % 5} times** before it gives up:\n\n- \`load()\` keeps its timeout\n- the cache key is \`${s}-${n}\`\n- errors carry the attempt number\n\n\`\`\`ts\nexport async function run${n}() {\n${code(n)}\n}\n\`\`\`\n\nNext I update the call site.`;
          out({ type: "assistant", message: { id: `msg_ref_${s}_${n}`, role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text }, { type: "tool_use", id, name: "Edit", input: { file_path: `/mock/src/run${n}.ts`, old_string: code(n - 1), new_string: code(n) } }] } });
          out({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: `The file /mock/src/run${n}.ts has been updated.` }] } });
          continue;
        }
        out({ type: "assistant", message: { id: `msg_ref_${s}_${n}`, role: "assistant", model: "claude-opus-5-5", content: [{ type: "tool_use", id, name: "Bash", input: { command: `node run.mjs --case ${n}`, description: `Run case ${n}` } }] } });
        out({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: `case ${n}: ok\n`.repeat(3) }] } });
      }
    }, ms);
  }, [sessions, every, CONTENT]);

const metrics = async (cdp) => {
  const { metrics: m } = await cdp.send("Performance.getMetrics");
  const g = (k) => m.find((x) => x.name === k)?.value ?? 0;
  return { task: g("TaskDuration"), style: g("RecalcStyleDuration"), layout: g("LayoutDuration"), script: g("ScriptDuration"), t: g("Timestamp") };
};
const pct = (xs, q) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))] * 10) / 10;
};
const nextFrames = (p) => p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(performance.now())))));

await step(`refload${CPU > 1 ? `-cpu${CPU}` : ""}`, {
  width: 2048,
  height: 1112,
  theme: "dark",
  platform: "win",
  extraInit: SUBAGENTS,
  drive: async (p) => {
    const sessions = IDS.map((_, i) => "mock-sess-" + (i + 1));
    for (const name of IDS) await spawnAgent(p, name);
    await settle(p, 800);
    for (const [i, s] of sessions.entries()) {
      await emit(p, s, longConvo(`ref${i}`, s), 0);
      await p.evaluate((sid) => window.dispatchEvent(new CustomEvent("lc-local-user-msg", { detail: { sessionId: sid, text: "next step" } })), s);
      await emit(p, s, convo.slice(0, 3), 0);
    }
    await settle(p, 3000);
    const panes = await p.locator(".lc-grid > .lc-pane").count();
    const cdp = await p.context().newCDPSession(p);
    await cdp.send("Performance.enable");
    if (CPU > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU });
    await p.evaluate(() => {
      window.__ev = [];
      new PerformanceObserver((l) => {
        for (const e of l.getEntries()) if (e.interactionId) window.__ev.push({ name: e.name, start: e.startTime, dur: e.duration });
      }).observe({ type: "event", durationThreshold: 16, buffered: false });
    });
    // REF_NOANIM=1: every CSS animation off (what the motion costs at this load)
    if (process.env.REF_NOANIM) await p.addStyleTag({ content: "*, *::before, *::after { animation: none !important; transition: none !important; }" });
    // B625: every pane at its end before the stretch (a pane left above the end mounts nothing new,
    // and the measured work then depends on which panes happened to be pinned: 0-104 blocks a run)
    for (const b of await p.locator("[data-testid='jump-to-end']").all()) await b.click().catch(() => {});
    await settle(p, 400);
    await startRows(p, sessions, EVERY_MS);
    await p.waitForTimeout(1500);

    // 1. main thread, everything working (REF_PROFILE=1: the stretch's top self-time functions, and
    // the share of script vs style / layout / paint)
    if (process.env.REF_PROFILE) {
      await cdp.send("Profiler.enable");
      await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
      await cdp.send("Profiler.start");
    }
    // B625: REF_MUT=1 - DOM churn of the stretch: code blocks and nodes added / removed per second
    if (process.env.REF_MUT)
      await p.evaluate(() => {
        const c = (window.__mut = { blocksAdded: 0, blocksRemoved: 0, nodesAdded: 0, nodesRemoved: 0, rowsAdded: 0 });
        const blocks = (n) => (n.nodeType === 1 ? (n.matches("[data-code-block]") ? 1 : 0) + n.querySelectorAll("[data-code-block]").length : 0);
        window.__mutObs = new MutationObserver((list) => {
          for (const m of list) {
            c.nodesAdded += m.addedNodes.length;
            c.nodesRemoved += m.removedNodes.length;
            for (const n of m.addedNodes) {
              c.blocksAdded += blocks(n);
              if (n.nodeType === 1 && n.matches("[data-index]")) c.rowsAdded += 1;
            }
            for (const n of m.removedNodes) c.blocksRemoved += blocks(n);
          }
        });
        window.__mutObs.observe(document.body, { childList: true, subtree: true });
      });
    // REF_TRACE=1: a timeline trace of the stretch (refload-trace.json in the out dir): per frame who
    // forced a style / layout and what it cost (perf-root-cause step 5)
    const traced = [];
    if (process.env.REF_TRACE) {
      cdp.on("Tracing.dataCollected", (e) => traced.push(...e.value));
      await cdp.send("Tracing.start", {
        transferMode: "ReportEvents",
        traceConfig: { includedCategories: ["devtools.timeline", "disabled-by-default-devtools.timeline", "disabled-by-default-devtools.timeline.frame", "disabled-by-default-devtools.timeline.stack", "toplevel", "blink", "v8.execute"] },
      });
    }
    // REF_ATTR=1: class / style / data-* changes of the stretch on elements with many descendants (a
    // change there re-styles and re-lays out the whole subtree), grouped by element and attribute
    if (process.env.REF_ATTR)
      await p.evaluate(() => {
        const c = (window.__attr = {});
        const name = (el) => `${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""}${el.getAttribute("data-testid") ? "[" + el.getAttribute("data-testid") + "]" : ""}.${[...el.classList].slice(0, 3).join(".")}`;
        window.__attrObs = new MutationObserver((list) => {
          for (const m of list) {
            const el = m.target;
            if (el.nodeType !== 1) continue;
            const n = el.getElementsByTagName("*").length;
            if (n < 200) continue;
            const k = `${name(el)} ${m.attributeName} (${n} below)`;
            const v = (c[k] ??= { n: 0, ex: [] });
            v.n += 1;
            if (v.ex.length < 3) v.ex.push(`${m.oldValue ?? ""} -> ${el.getAttribute(m.attributeName) ?? ""}`.slice(0, 160));
          }
        });
        window.__attrObs.observe(document.body, { attributes: true, attributeOldValue: true, subtree: true });
      });
    // REF_ROWLIFE=1: a new row's measured height in its first frames (pane 1), to see a row that mounts
    // in more than one step
    if (process.env.REF_ROWLIFE)
      await p.evaluate(() => {
        const list = document.querySelector(".lc-grid > .lc-pane [data-testid='virtuoso-item-list']");
        window.__life = [];
        new MutationObserver((ms) => {
          for (const m of ms) for (const n of m.addedNodes) {
            if (n.nodeType !== 1 || !n.matches("[data-index]") || window.__life.length > 12) continue;
            const seen = [];
            let k = 0;
            const tick = () => { seen.push(n.isConnected ? n.offsetHeight : -1); if (++k < 6) requestAnimationFrame(tick); else window.__life.push({ i: n.getAttribute("data-index"), text: (n.textContent ?? "").slice(0, 30), h: seen }); };
            requestAnimationFrame(tick);
          }
        }).observe(list, { childList: true });
      });
    const a = await metrics(cdp);
    await p.waitForTimeout(5000);
    if (process.env.REF_ROWLIFE) console.log(`    refload row life: ${JSON.stringify(await p.evaluate(() => window.__life))}`);
    if (process.env.REF_ATTR) {
      const at = await p.evaluate(() => (window.__attrObs.disconnect(), window.__attr));
      const lines = Object.entries(at).sort((x, y) => y[1].n - x[1].n).slice(0, 20).map(([k, v]) => `      ${v.n}x ${k} e.g. ${v.ex.join(" | ")}`);
      console.log(["    refload attribute changes on big subtrees (5 s):", ...lines].join(String.fromCharCode(10)));
    }
    const b = await metrics(cdp);
    if (process.env.REF_TRACE) {
      const done = new Promise((res) => cdp.once("Tracing.tracingComplete", res));
      await cdp.send("Tracing.end");
      await done;
      writeFileSync(join(OUT, `refload-trace-x${CPU}.json`), JSON.stringify(traced));
    }
    if (process.env.REF_MUT) {
      const m = await p.evaluate(() => (window.__mutObs.disconnect(), window.__mut));
      console.log(`    refload churn (5 s): ${JSON.stringify(m)}`);
    }
    const per = (k) => Math.round(((b[k] - a[k]) / (b.t - a.t)) * 1000 * 10) / 10;
    const workingMsPerSec = per("task");
    const split = { scriptMsPerSec: per("script"), styleMsPerSec: per("style"), layoutMsPerSec: per("layout") };
    console.log(`    refload split: ${JSON.stringify(split)}`);
    if (process.env.REF_PROFILE) {
      const pr = (await cdp.send("Profiler.stop")).profile;
      const dt = new Map();
      (pr.samples ?? []).forEach((id, i) => dt.set(id, (dt.get(id) ?? 0) + (pr.timeDeltas?.[i + 1] ?? 0) / 1000));
      const self = new Map();
      for (const nd of pr.nodes) {
        const t = dt.get(nd.id) ?? 0;
        if (!t) continue;
        const f = nd.callFrame;
        const key = `${f.functionName || "(anon)"} ${(f.url || "").split("/").pop()}:${f.lineNumber}:${f.columnNumber}`;
        self.set(key, (self.get(key) ?? 0) + t);
      }
      const top = [...self.entries()].sort((x, y) => y[1] - x[1]).slice(0, 25).map(([k, v]) => `${v.toFixed(0)}ms ${k}`);
      console.log(`    refload profile (5 s):\n      ${top.join("\n      ")}`);
    }

    // REF_ANIMS=1: each running animation name, how many, and the main thread with it alone playing
    if (process.env.REF_ANIMS) {
      const names = await p.evaluate(() => {
        window.__anims = document.getAnimations().filter((x) => x.playState === "running");
        const c = {};
        for (const x of window.__anims) { const n = x.animationName ?? x.transitionProperty ?? "?"; c[n] = (c[n] ?? 0) + 1; }
        window.__anims.forEach((x) => x.pause());
        return c;
      });
      const m0 = await metrics(cdp); await p.waitForTimeout(2500); const m1 = await metrics(cdp);
      const none = Math.round(((m1.task - m0.task) / (m1.t - m0.t)) * 1000);
      const alone = {};
      for (const nm of Object.keys(names)) {
        await p.evaluate((n) => window.__anims.forEach((x) => ((x.animationName ?? x.transitionProperty ?? "?") === n ? x.play() : x.pause())), nm);
        await p.waitForTimeout(300);
        const x0 = await metrics(cdp); await p.waitForTimeout(2500); const x1 = await metrics(cdp);
        alone[nm] = { n: names[nm], msPerSec: Math.round(((x1.task - x0.task) / (x1.t - x0.t)) * 1000) - none };
      }
      await p.evaluate(() => window.__anims.forEach((x) => x.play()));
      console.log(`    refload anims: none playing ${none} ms/s; each alone, over that: ${JSON.stringify(alone)}`);
    }

    // 2. typing into pane 2's composer (Event Timing reports only events over 16 ms; the rest count as fast)
    const comp = p.locator(".lc-grid > .lc-pane").nth(1).locator("[data-testid='composer']").first();
    await comp.click();
    await p.waitForTimeout(300);
    const t0 = await p.evaluate(() => performance.now());
    const keys = "the reference load types here";
    await p.keyboard.type(keys, { delay: 60 });
    await p.waitForTimeout(500);
    const slow = await p.evaluate((t) => window.__ev.filter((e) => e.start >= t && e.name.startsWith("key")).map((e) => e.dur), t0);
    const keyDurs = [...slow, ...Array(Math.max(0, keys.length * 2 - slow.length)).fill(0)];
    const inputP95Ms = pct(keyDurs, 0.95);

    // 3. wheel in pane 1: frame gaps while every pane streams
    const sc = p.locator(".lc-grid > .lc-pane").first().locator("[data-testid='transcript']").first();
    const box = await sc.boundingBox();
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await p.evaluate(() => {
      window.__fr = { frames: [], stop: false };
      let last = performance.now();
      const loop = (t) => { window.__fr.frames.push(t - last); last = t; if (!window.__fr.stop) requestAnimationFrame(loop); };
      requestAnimationFrame(loop);
    });
    for (let k = 0; k < 40; k++) {
      await p.mouse.wheel(0, -100);
      await p.waitForTimeout(50);
    }
    const frames = await p.evaluate(() => { window.__fr.stop = true; return window.__fr.frames.slice(1); });
    const scroll = { frames: frames.length, p50: pct(frames, 0.5), p95: pct(frames, 0.95), over8: frames.filter((f) => f > 8.5).length, over16: frames.filter((f) => f > 17).length };

    // 4. pane toggle: Full window and back on pane 3, to the second frame after the click
    const toggles = [];
    for (const which of ["full", "back"]) {
      // back: the one pane on screen, its button pressed
      const btn = which === "full"
        ? p.locator(".lc-grid > .lc-pane").nth(2).locator("[data-testid='pane-fullwindow']").first()
        : p.locator("[data-testid='pane-fullwindow'][aria-pressed='true']").first();
      const s0 = await p.evaluate(() => performance.now());
      await btn.click();
      const s1 = await nextFrames(p);
      toggles.push(Math.round(s1 - s0));
      await p.waitForTimeout(600);
    }
    await p.evaluate(() => window.clearInterval(window.__refRows));
    if (CPU > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });

    const figures = { cpu: CPU, panes, everyMs: EVERY_MS, workingMsPerSec, inputP95Ms, slowKeys: slow.length, scroll, toggleMs: toggles };
    const verdict = {
      workingMsPerSec: workingMsPerSec <= BUDGETS.workingMsPerSec ? "ok" : "over",
      inputP95Ms: (inputP95Ms ?? 0) <= BUDGETS.inputP95Ms ? "ok" : "over",
      scroll: scroll.over8 === 0 ? "ok" : `over (${scroll.over8} frames > 8 ms)`,
      toggleMs: toggles.every((t) => t <= BUDGETS.toggleMs) ? "ok" : "over",
    };
    console.log(`    refload: ${JSON.stringify(figures)}`);
    console.log(`    refload budgets: ${JSON.stringify(verdict)}`);
    writeFileSync(join(OUT, `refload${CPU > 1 ? `-cpu${CPU}` : ""}.json`), JSON.stringify({ figures, budgets: BUDGETS, verdict }, null, 2) + "\n");
  },
});
