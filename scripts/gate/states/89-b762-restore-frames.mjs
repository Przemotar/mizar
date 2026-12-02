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
  // B762 (verified 3.12 on his restart: "empty, then the content, then empty again with only the header
  // at the top, then the content"): the history counts as shown only when a row of it is INSIDE the
  // pane's visible area. innerText and checkVisibility both count rows scrolled out of view, so a pane
  // scrolled to its top (the banner alone) read as showing its history.
  const inView = (el) => {
    const r = el.getBoundingClientRect();
    if (!r.height) return false;
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      if (!/(auto|scroll|hidden)/.test(getComputedStyle(a).overflowY)) continue;
      const b = a.getBoundingClientRect();
      if (r.bottom <= b.top || r.top >= b.bottom) return false;
    }
    return true;
  };
  const lastShown = (pane) => [...pane.querySelectorAll("p, li, div")].some((el) => el.children.length === 0 && (el.textContent ?? "").includes("two fixes") && inView(el));
  const snap = () => {
    const panes = [...document.querySelectorAll(".lc-pane:not([data-minimized])")];
    const pane = panes[0];
    window.__lcFrames.push({
      t: Math.round(performance.now() - t0),
      pane: !!pane,
      panes: document.querySelectorAll(".lc-pane").length,
      history: !!pane && lastShown(pane),
      each: panes.map((p) => ({
        history: lastShown(p),
        loading: !!p.querySelector("[data-testid='resume-loading']"),
        starting: !!p.querySelector("[data-testid='spawning-overlay']"),
        top: p.querySelector("[data-testid='transcript']")?.scrollTop ?? null,
        sh: p.querySelector("[data-testid='transcript']")?.scrollHeight ?? null,
        last: !!p.querySelector("[data-testid='transcript-last-screen']"),
        bridge: !!p.querySelector("[data-testid='transcript-last-screen-bridge']"),
        rows: p.querySelectorAll("[data-testid='virtuoso-item-list'] > [data-index]").length,
        // where the newest message sits in the pane (a jump between the last screen, the cover and the list)
        y: (() => { const el = [...p.querySelectorAll("p, li, div")].find((e) => e.children.length === 0 && (e.textContent ?? "").includes("two fixes") && inView(e)); return el ? Math.round(el.getBoundingClientRect().top - p.getBoundingClientRect().top) : null; })(),
      })),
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
    // every visible pane on its own: after its history first showed in view, a frame without it
    const perPane = [];
    for (let i = 0; i < Math.max(0, ...frames.map((f) => f.each?.length ?? 0)); i++) {
      const seq = frames.map((f) => ({ t: f.t, ...(f.each?.[i] ?? {}) }));
      const at = seq.findIndex((s) => s.history);
      const gone = at < 0 ? [] : seq.slice(at).filter((s) => !s.history && !s.loading && !s.starting);
      const ys = [...new Set(seq.slice(at < 0 ? seq.length : at).map((s) => s.y).filter((y) => y !== null))];
      perPane.push({ pane: i, ys, firstMs: at < 0 ? null : seq[at].t, goneFrames: gone.length, goneFrom: gone[0]?.t ?? null, goneTo: gone.at(-1)?.t ?? null, tops: [...new Set(gone.map((s) => s.top))].slice(0, 4) });
    }
    console.log(`    b762 per pane: ${JSON.stringify(perPane)}`);
    if (process.env.B762_DUMP) {
      const at = frames.findIndex((f) => f.each?.[0]?.history);
      for (const f of frames.slice(Math.max(0, at - 3), at + 14)) console.log(`      +${f.t} ${JSON.stringify(f.each?.[0])}`);
    }
    // the mock restore measured clean (1.12: 0 and 0 at x1 and x4, 300 messages, 5 panes): asserted
    if (first < 0) throw new Error("b762: the restored history never showed");
    const blinked = perPane.filter((p) => p.goneFrames);
    if (blinked.length) throw new Error(`b762: ${blinked.length} pane(s) lost their history from view after it showed`);
    if (vanished.length) throw new Error(`b762: the history vanished for ${vanished.length} frame(s) after it showed`);
    if (bare.length) throw new Error(`b762: ${bare.length} bare frame(s) before the history`);
  },
});

// B765 (two reports 2.12: after a restart a re-attached pane "stopped showing new messages"): after the
// same restore, each session's stream brings one new reply; every visible pane must show its reply
// inside its own visible area (not only in the DOM, scrolled out of view).
await step("89-b765-restore-then-live-dark", {
  theme: "dark",
  width: 1400,
  extraInit: INIT,
  drive: async (p) => {
    await settle(p, 7000);
    for (let n = 1; n <= SESSIONS.length; n++) {
      const line = JSON.stringify({ type: "assistant", message: { id: `msg_live_${n}`, role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: `Live reply ${n} after the restore.` }] } });
      await p.evaluate(([s2, l]) => window.__mockEmit("claude-stream:" + s2, { type: "stdout", line: l }), [`mock-sess-${n}`, line]);
    }
    await settle(p, 2500);
    const seen = await p.evaluate(() =>
      [...document.querySelectorAll(".lc-pane:not([data-minimized])")].map((pane) => {
        const box = pane.getBoundingClientRect();
        const hit = [...pane.querySelectorAll("*")].find((el) => /^Live reply \d after the restore\.$/.test(el.textContent?.trim() ?? "") && el.children.length === 0);
        if (!hit) return { found: false };
        const r = hit.getBoundingClientRect();
        return { found: true, text: hit.textContent.trim(), inView: r.height > 0 && r.top >= box.top && r.bottom <= box.bottom };
      }),
    );
    console.log(`    b765 live after restore: ${JSON.stringify(seen)}`);
    const missing = seen.filter((s) => !s.found || !s.inView);
    if (missing.length) throw new Error(`b765: ${missing.length} of ${seen.length} pane(s) do not show their new reply in view`);
  },
});
