// B401 (owner 2026-11-01: "scrolling the session windows works oddly - it jumps, skips, is not
// smooth; it must work flawlessly"). A measurement, not a gate state:
//   `pnpm gate --jobs 1 --states scripts/perf/scroll-jumps.mjs`
// One pane with a long, varied conversation (replies, tool groups, a code block, a long command),
// optionally a second pane streaming rows (SJ_BUSY=1) and a slowed CPU (PERF_CPU=4). The wheel turns
// up one notch (100 px) every 50 ms for SJ_SECONDS (3), then down for as long. Every animation frame
// records the scroller's scrollTop and where the row at the scroller's middle sits on screen.
// A JUMP is a frame where that row moved on screen against the wheel (content going down while the
// wheel goes up, or the other way) by more than 2 px, or by more than 400 px in one frame - what he
// sees as the view jumping or skipping. Frame gaps over 20 / 50 ms are counted as well.
// SJ_LIGHT=1: frame times only (no layout read in the frame loop: the cleanest frame figure).
// SJ_PROFILE=1: a CPU profile of the wheel stretch, the top self-time entries.
// SJ_AFTER_PAINT=1: read each frame in a task after its rendering steps, what the frame painted. An
// animation frame runs BEFORE layout and ResizeObserver, so the default read also catches a row that
// grew and whose correction lands later in that same frame, which the screen never shows.
// SJ_SELF=1: the scrolled pane itself streams rows, not a second one.
// SJ_JSONL=<file>: a real transcript instead of the made-up conversation (a local run only: its shot
// shows that conversation, so --out goes to a scratch folder and never into the repo).
// Prints `scroll:` lines and writes `<out>/scroll-jumps.json`.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OUT } from "../gate/env.mjs";
import { sid } from "../gate/fixtures.mjs";
import { step, spawnAndStream, spawnAgent, settle } from "../gate/harness.mjs";
import { longConvo, emit } from "../gate/helpers.mjs";

const SECONDS = Number(process.env.SJ_SECONDS ?? 3);
const BUSY = process.env.SJ_BUSY === "1";
const CPU = Number(process.env.PERF_CPU ?? 1);
const M = "claude-opus-5-5";
const say = (id, text) => ({ type: "assistant", message: { id, role: "assistant", model: M, content: [{ type: "text", text }] } });
const call = (id, tid, name, input) => ({ type: "assistant", message: { id, role: "assistant", model: M, content: [{ type: "tool_use", id: tid, name, input }] } });
const res = (tid, content) => ({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: tid, content }] } });

// a conversation whose rows differ a lot in height: what the list has to estimate before it measures
const varied = (tag) => {
  const out = [];
  for (let r = 0; r < 40; r++) {
    out.push({ type: "user", origin: { kind: "human" }, message: { role: "user", content: `Round ${r}: check the ${["build", "tests", "docs", "release"][r % 4]} and report.` } });
    out.push(say(`${tag}_a${r}`, r % 3 === 0
      ? `Here is what I found in round ${r}:\n\n${Array.from({ length: 6 + (r % 5) }, (_, i) => `${i + 1}. item ${i} of the list, with enough words to wrap on a narrow pane once or twice`).join("\n")}\n\n\`\`\`ts\n${Array.from({ length: 8 + (r % 7) }, (_, i) => `const v${i} = compute(${i}); // line ${i}`).join("\n")}\n\`\`\``
      : `Round ${r} is done; nothing else stands out.`));
    for (let k = 0; k < (r % 4) + 1; k++) {
      const tid = `${tag}_t${r}_${k}`;
      out.push(call(`${tag}_c${r}_${k}`, tid, k % 2 ? "Read" : "Bash", k % 2 ? { file_path: `/mock/alpha/src/file${k}.ts` } : { command: `node tools/run.mjs --round ${r} --case ${k}`, description: `Run case ${k}` }));
      out.push(res(tid, Array.from({ length: 3 + ((r + k) % 9) }, (_, i) => `out ${i}`).join("\n")));
    }
  }
  return out;
};

/** The main thread of a real transcript, as the stream would have brought it. */
const realTranscript = (file) => [
  { type: "system", subtype: "init", session_id: sid, model: M, tools: ["Read"], mcp_servers: [], plugins: [] },
  ...readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((r) => (r.type === "user" || r.type === "assistant") && !r.isSidechain),
];

const startRows = (p, s2) =>
  p.evaluate((s) => {
    let n = 0;
    window.__sjRows = window.setInterval(() => {
      n += 1;
      const id = `tu_sj_${n}`;
      const out = (ev) => window.__mockEmit("claude-stream:" + s, { type: "stdout", line: JSON.stringify(ev) });
      out({ type: "assistant", message: { id: `msg_sj_${n}`, role: "assistant", model: "claude-opus-5-5", content: [{ type: "tool_use", id, name: "Bash", input: { command: `node run.mjs ${n}`, description: `Run ${n}` } }] } });
      out({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: `ok ${n}\n`.repeat(3) }] } });
    }, 200);
  }, s2);

const profileTop = (pr, n = 25) => {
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

const pct = (a, q) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  return Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))] * 10) / 10;
};

await step(`scroll-jumps${BUSY ? "-busy" : ""}${CPU > 1 ? `-cpu${CPU}` : ""}`, {
  width: 1512,
  height: 900,
  theme: "dark",
  platform: "win",
  ...(process.env.SJ_LIGHT ? { extraInit: "window.__sjLight = true;" } : process.env.SJ_AFTER_PAINT ? { extraInit: "window.__sjAfterPaint = true;" } : {}),
  drive: async (p) => {
    await spawnAndStream(process.env.SJ_JSONL ? realTranscript(process.env.SJ_JSONL) : [...longConvo("sj", sid), ...varied("sj")], sid)(p);
    if (BUSY) {
      await spawnAgent(p, "beta");
      await emit(p, "mock-sess-2", longConvo("sjb", "mock-sess-2"), 0);
      await startRows(p, "mock-sess-2");
    }
    if (process.env.SJ_SELF) await startRows(p, sid);
    await settle(p, 1500);
    const cdp = await p.context().newCDPSession(p);
    if (CPU > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU });
    const sc = p.locator("[data-testid='transcript']").first();
    const box = await sc.boundingBox();
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await p.evaluate(() => {
      const el = document.querySelector("[data-testid='transcript']");
      const rec = { frames: [], dir: 0, stop: false };
      window.__sj = rec;
      let last = performance.now();
      // the probe must not cost a frame itself: one remembered row, re-picked by a hit test only
      // when it left the DOM or the scroller's middle third
      const box = el.getBoundingClientRect();
      let anchor = null;
      const pick = () => {
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        anchor = hit?.closest("[data-index]") ?? null;
      };
      const probe = () => {
        let y = anchor?.isConnected ? anchor.getBoundingClientRect().top : null;
        if (y === null || y < box.top - box.height / 3 || y > box.bottom - box.height / 3) {
          pick();
          y = anchor ? anchor.getBoundingClientRect().top : null;
        }
        return anchor ? { idx: anchor.getAttribute("data-index"), y } : null;
      };
      const read = (t) => {
        rec.frames.push(window.__sjLight ? { t, gap: t - last, dir: rec.dir } : { t, gap: t - last, top: el.scrollTop, h: el.scrollHeight, dir: rec.dir, mid: probe() });
        last = t;
      };
      const after = new MessageChannel();
      after.port1.onmessage = (e) => read(e.data);
      const loop = (t) => {
        if (window.__sjAfterPaint) after.port2.postMessage(t);
        else read(t);
        if (!rec.stop) requestAnimationFrame(loop);
      };
      requestAnimationFrame(loop);
    });
    const notches = Math.round((SECONDS * 1000) / 50);
    if (process.env.SJ_PROFILE) {
      await cdp.send("Profiler.enable");
      await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
      await cdp.send("Profiler.start");
    }
    await p.evaluate(() => { window.__sj.dir = -1; });
    for (let k = 0; k < notches; k++) {
      await p.mouse.wheel(0, -100);
      await p.waitForTimeout(50);
    }
    await p.evaluate(() => { window.__sj.dir = 1; });
    for (let k = 0; k < notches; k++) {
      await p.mouse.wheel(0, 100);
      await p.waitForTimeout(50);
    }
    await p.waitForTimeout(400);
    const frames = await p.evaluate(() => { window.__sj.stop = true; return window.__sj.frames; });
    if (process.env.SJ_PROFILE) console.log(`    scroll profile:\n      ${profileTop((await cdp.send("Profiler.stop")).profile).join("\n      ")}`);
    if (BUSY || process.env.SJ_SELF) await p.evaluate(() => window.clearInterval(window.__sjRows));
    if (CPU > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    // a jump: the middle row (the same one in both frames) moved on screen against the wheel, or far
    const jumps = [];
    for (let i = 1; i < frames.length; i++) {
      const a = frames[i - 1], b = frames[i];
      if (!a.mid || !b.mid || a.mid.idx !== b.mid.idx || !b.dir) continue;
      const moved = b.mid.y - a.mid.y; // wheel up (dir -1): content moves DOWN on screen (moved > 0)
      const against = b.dir < 0 ? moved < -2 : moved > 2;
      if (against || Math.abs(moved) > 400) jumps.push({ i, idx: b.mid.idx, moved: Math.round(moved), topDelta: Math.round(b.top - a.top), hDelta: Math.round(b.h - a.h), dir: b.dir });
    }
    const gaps = frames.slice(1).map((f) => f.gap);
    const summary = {
      frames: frames.length,
      jumps: jumps.length,
      jumpsUp: jumps.filter((j) => j.dir < 0).length,
      jumpsDown: jumps.filter((j) => j.dir > 0).length,
      worst: jumps.sort((x, y) => Math.abs(y.moved) - Math.abs(x.moved)).slice(0, 8),
      gapP50: pct(gaps, 0.5),
      gapP95: pct(gaps, 0.95),
      over20: gaps.filter((g) => g > 20).length,
      over50: gaps.filter((g) => g > 50).length,
      heightChanges: frames.slice(1).filter((f, i) => f.h !== frames[i].h).length,
    };
    console.log(`    scroll: ${JSON.stringify(summary)}`);
    writeFileSync(join(OUT, "scroll-jumps.json"), JSON.stringify({ summary, frames }, null, 1));
  },
});
