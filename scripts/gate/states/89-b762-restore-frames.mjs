// Gate state B762 (his report 1.12: after a restart the panes that re-attach to their running sessions
// "loaded, vanished for a moment and loaded again - as if it loaded twice"). The restart restore of five
// panes whose sessions live on in their hosts, each a long history (his run to hundreds of messages)
// read in 300 ms as a real disk read, recorded every animation frame from the app's first frame (the
// restore runs at start, before any click).
//
// Measured per frame: is the first pane's history on screen, its 'loading history' state, or the
// 'Starting the session' overlay. A frame after the history first showed with none of the three is the
// blink he saw (the history gone, nothing in its place).
import { step, settle } from "../harness.mjs";

const SESSIONS = [
  { agentId: "alpha", uuid: "b762-0001-4c1d-9e0a-aaaaaaaaaaaa", dir: "projects/alpha" },
  { agentId: "beta", uuid: "b762-0002-4c1d-9e0a-bbbbbbbbbbbb", dir: "projects/beta" },
  { agentId: "sandbox", uuid: "b762-0003-4c1d-9e0a-cccccccccccc", dir: "C:/mock/sandbox" },
  { agentId: "repo", uuid: "b762-0004-4c1d-9e0a-dddddddddddd", dir: "projects/workspace" },
  { agentId: "alpha", uuid: "b762-0005-4c1d-9e0a-eeeeeeeeeeee", dir: "projects/alpha" },
];
const LONG = Number(process.env.B762_MESSAGES ?? 300);

const history = [];
for (let i = 0; i < LONG; i++) {
  history.push({ role: "user", blocks: [{ kind: "text", text: `Step ${i}: check the module and list what changed` }], timestamp: null });
  history.push({
    role: "assistant",
    blocks: [{ kind: "text", text: [`Checked step ${i}.`, "", "- the parser", "- the store", "- the view", "", "```ts", `const x${i} = load(${i});`, "```"].join("\n") }],
    timestamp: null,
  });
}
history.push({ role: "user", blocks: [{ kind: "text", text: "Audit the release notes" }], timestamp: null });
history.push({ role: "assistant", blocks: [{ kind: "text", text: "The notes miss the two fixes of this week. I will add them." }], timestamp: null });
const snapshot = SESSIONS.map((s, i) => ({ agentId: s.agentId, label: s.agentId, overrides: {}, sessionUuid: s.uuid, workingDir: s.dir, tabId: `tab-b762-${i}` }));

const INIT = `
window.__mockPtyHostStatus = { detached: true };
window.__mockResumeTranscriptDelayMs = 300;
window.__mockResumeTranscript = ${JSON.stringify(history)};
window.localStorage.setItem("cl-restore-on-start-v1", "true");
window.localStorage.setItem("claude-launcher:last-tabs", ${JSON.stringify(JSON.stringify(snapshot))});
window.__lcFrames = [];
(function sample() {
  const t0 = performance.now();
  const snap = () => {
    const pane = document.querySelector(".lc-pane");
    const text = pane ? pane.innerText : "";
    window.__lcFrames.push({
      t: Math.round(performance.now() - t0),
      pane: !!pane,
      panes: document.querySelectorAll(".lc-pane").length,
      history: text.includes("two fixes"),
      loading: !!(pane && pane.querySelector("[data-testid='resume-loading']")),
      starting: !!(pane && pane.querySelector("[data-testid='spawning-overlay']")),
    });
    if (performance.now() - t0 < 9000) requestAnimationFrame(snap);
  };
  requestAnimationFrame(snap);
})();`;

await step("89-b762-restore-frames-dark", {
  theme: "dark",
  width: 1400,
  extraInit: INIT,
  drive: async (p) => {
    await settle(p, 9300);
    const frames = await p.evaluate(() => window.__lcFrames ?? []);
    const first = frames.findIndex((f) => f.history);
    const vanished = first < 0 ? [] : frames.slice(first).filter((f) => !f.history && !f.loading && !f.starting);
    const bare = frames.filter((f, i) => f.pane && (first < 0 || i < first) && !f.history && !f.loading && !f.starting);
    const most = Math.max(0, ...frames.map((f) => f.panes));
    console.log(
      `    b762 restore: ${frames.length} frames over ${frames.at(-1)?.t ?? 0} ms, ${most} pane(s); history first at +${first < 0 ? "never" : frames[first].t} ms; ` +
        `${vanished.length} frame(s) with the history gone after it showed${vanished.length ? ` (first at +${vanished[0].t} ms, last at +${vanished.at(-1).t} ms)` : ""}; ${bare.length} bare before it`,
    );
    // the mock restore measured clean (1.12: 0 and 0 at x1 and x4, 300 messages, 5 panes): asserted
    if (first < 0) throw new Error("b762: the restored history never showed");
    if (vanished.length) throw new Error(`b762: the history vanished for ${vanished.length} frame(s) after it showed`);
    if (bare.length) throw new Error(`b762: ${bare.length} bare frame(s) before the history`);
  },
});
