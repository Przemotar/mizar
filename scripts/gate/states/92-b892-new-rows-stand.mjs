// Gate state: B892 - four working panes at their end, a tool row in each every 200 ms: a new row never
// stands below the view's edge when a frame begins. The pin came from an observer inside that frame and
// showed only in the next one, so every new row was drawn once 17-66 px too low and then jumped up (seen
// in the browser's own frames, 21.12). Panes he is not in draw several rows at once (B693): the same rule.
import { sid } from "../fixtures.mjs";
import { step, spawnAndStream, spawnAgent, settle } from "../harness.mjs";
import { longConvo, emit } from "../helpers.mjs";

await step("92-b892-new-rows-stand-dark", {
  theme: "dark",
  width: 2000,
  height: 1066,
  platform: "win",
  drive: async (p) => {
    const ask = { type: "user", origin: { kind: "human" }, message: { role: "user", content: "Run every case again." } };
    await spawnAndStream([...longConvo("b892a", sid), ask], sid)(p);
    for (const name of ["beta", "repo", "sandbox"]) await spawnAgent(p, name);
    const sessions = [sid, "mock-sess-2", "mock-sess-3", "mock-sess-4"];
    for (const [i, s] of sessions.slice(1).entries()) await emit(p, s, [...longConvo(`b892${"bcd"[i]}`, s), ask], 0);
    await settle(p, 1500);
    const r = await p.evaluate((ss) => new Promise((done) => {
      let n = 0;
      const rows = window.setInterval(() => {
        n += 1;
        for (const s of ss) {
          const id = `tu_${s}_${n}`;
          const out = (ev) => window.__mockEmit("claude-stream:" + s, { type: "stdout", line: JSON.stringify(ev) });
          out({ type: "assistant", message: { id: `m_${s}_${n}`, role: "assistant", model: "claude-fable-5", content: [{ type: "tool_use", id, name: "Bash", input: { command: `node run.mjs ${n}`, description: `Run case ${n}` } }] } });
          out({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] } });
        }
      }, 200);
      const els = [...document.querySelectorAll("[data-testid='transcript']")];
      const h0 = els.map((e) => e.scrollHeight);
      const low = els.map(() => []);
      const end = performance.now() + 3000;
      const frame = () => {
        els.forEach((e, i) => {
          const gap = Math.round(e.scrollHeight - e.scrollTop - e.clientHeight);
          if (gap > 1) low[i].push(gap);
        });
        if (performance.now() < end) return void requestAnimationFrame(frame);
        clearInterval(rows);
        done({ low, grew: els.map((e, i) => e.scrollHeight - h0[i]) });
      };
      requestAnimationFrame(frame);
    }), sessions);
    console.log(`    b892: ${JSON.stringify(r)}`);
    if (r.low.length !== 4 || r.grew.some((g) => g < 100)) throw new Error(`b892: the panes did not grow: ${JSON.stringify(r.grew)}`);
    // the first frame after a stretch at the end may still settle once; more is the jump on every row
    if (r.low.some((l) => l.length > 1)) throw new Error(`b892: new rows stood below the edge: ${JSON.stringify(r.low)}`);
  },
});
