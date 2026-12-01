// Gate states B745 (D0076, the user 2026-12-01: UI, UX and performance work also finds and fixes
// in-between states): core flows recorded frame by frame (scripts/gate/frames.mjs), the spawn held
// 1.5 s as a real Claude Code start is. A still state cannot see a frame that is gone a second later.
//
// - new session (B744): from the pane's first frame until its working folder shows, every frame has
//   the 'Starting the session' overlay - no bare banner and composer in between. Asserted.
// - resume from Recent (B749, found by this pass), its history read in 300 ms: from the pane's first
//   frame until its working folder shows, every frame has 'loading history', the history or the
//   'Starting the session' overlay - the history never vanishes between its last screen and the list
//   (it did for ~170 ms). Asserted.
import { step, ensureSidebar, settle } from "../harness.mjs";
import { bareFrames, framesSummary, startFrames, stopFrames } from "../frames.mjs";

const PROBE = {
  pane: ".lc-pane",
  starting: "[data-testid='spawning-overlay']",
  history: "text:two fixes",
  loadingHistory: "[data-testid='resume-loading']",
  ready: "text:C:/mock/alpha",
};
const HELD = `window.__mockSpawnDelayMs = 1500;`;

await step("89-b744-new-session-frames-dark", {
  theme: "dark",
  width: 1400,
  extraInit: HELD,
  drive: async (p) => {
    await settle(p, 600);
    await startFrames(p, { probe: PROBE });
    const n = await p.getByText("alpha", { exact: true }).count();
    await (n > 1 ? p.getByText("alpha", { exact: true }).nth(1) : p.getByText("alpha", { exact: true }).first()).click({ force: true });
    await settle(p, 3300);
    const frames = await stopFrames(p);
    if (!frames.some((f) => f.pane) || !frames.some((f) => f.ready)) throw new Error("b744: the pane never appeared or never became ready");
    const bad = bareFrames(frames, { from: (f) => f.pane, until: (f) => f.ready, ok: (f) => f.starting });
    console.log(`    b744 new session: ${framesSummary(frames, bad)}`);
    if (bad.length) throw new Error(`b744: ${bad.length} frame(s) of the new pane without its starting state, first at +${bad[0].t} ms`);
  },
});

// a real resume: its history comes off the disk in about 300 ms
const RESUMABLE = `${HELD} window.__mockResumeTranscriptDelayMs = 300; window.__mockResumeTranscript = [
  { role: "user", blocks: [{ kind: "text", text: "Audit the release notes" }], timestamp: null },
  { role: "assistant", blocks: [{ kind: "text", text: "The notes miss the two fixes of this week. I will add them." }], timestamp: null },
];
window.__mockResumables = [
  { uuid: "b745-0001-4c1d-9e0a-aaaaaaaaaaaa", cwd: "projects/alpha", mtime: Math.floor(Date.now() / 1000) - 420, preview: "audit the release", ai_title: "Release audit", context_tokens: 41200, model: "claude-opus-5-5" },
];`;

await step("89-b749-resume-frames-dark", {
  theme: "dark",
  width: 1400,
  extraInit: RESUMABLE,
  drive: async (p) => {
    await ensureSidebar(p);
    await settle(p, 400);
    await startFrames(p, { probe: PROBE });
    await p.locator(".lc-sb-recent [data-testid='resume-row']").first().click({ force: true });
    await settle(p, 3300);
    const frames = await stopFrames(p);
    if (!frames.some((f) => f.pane)) throw new Error("b749: the resumed pane never appeared");
    const bad = bareFrames(frames, { from: (f) => f.pane, until: (f) => f.ready, ok: (f) => f.starting || f.history || f.loadingHistory });
    console.log(`    b749 resume: ${framesSummary(frames, bad)}`);
    if (bad.length) throw new Error(`b749: ${bad.length} frame(s) of the resumed pane with neither its history nor a loading state, first at +${bad[0].t} ms`);
  },
});

// B721 audit (part 4, 1.12): more core flows; both measured clean (0 bare), so asserted.
// - a send: from the frame the composer empties until his message shows in the conversation, every
//   frame is a gap (neither the text in the box nor the bubble).
// - a minimize: from the frame the pane leaves the grid until its chip is in the dock.
import { spawnAndStream as spawnFrames } from "../harness.mjs";
import { sid as frameSid, convo as frameConvo } from "../fixtures.mjs";

await step("89-b721-send-frames-dark", {
  theme: "dark",
  width: 1400,
  drive: async (p) => {
    await spawnFrames(frameConvo.slice(0, 4), frameSid)(p);
    await settle(p, 500);
    const box = p.locator("[data-testid='composer']").first();
    await box.click({ force: true });
    await box.fill("Frames probe: check the notes");
    await startFrames(p, { probe: { empty: "[data-testid='composer']:placeholder-shown", bubble: "text:Frames probe: check the notes" }, ms: 2000 });
    await p.keyboard.press("Enter");
    await settle(p, 2300);
    const frames = await stopFrames(p);
    const bad = bareFrames(frames, { from: (f) => f.empty, until: (f) => f.bubble, ok: () => false });
    console.log(`    b721 send: ${framesSummary(frames, bad)}; bubble seen: ${frames.some((f) => f.bubble)}`);
    if (!frames.some((f) => f.bubble)) throw new Error("b721: the sent message never showed");
    if (bad.length) throw new Error(`b721: ${bad.length} frame(s) with neither the text in the box nor the bubble, first at +${bad[0].t} ms`);
  },
});

await step("89-b721-minimize-frames-dark", {
  theme: "dark",
  width: 1400,
  drive: async (p) => {
    await spawnFrames(frameConvo.slice(0, 4), frameSid)(p);
    await p.keyboard.press("Control+Shift+T");
    await settle(p, 800);
    await startFrames(p, { probe: { panes: ".lc-grid > .lc-pane:not([data-minimized]) + .lc-pane:not([data-minimized])", chip: "[data-testid='dock-chip'], [data-minimized='1']" }, ms: 2000 });
    await p.locator(".lc-grid > .lc-pane:not([data-minimized]) [data-testid='pane-minimize']").last().click({ force: true });
    await settle(p, 2300);
    const frames = await stopFrames(p);
    const bad = bareFrames(frames, { from: (f) => !f.panes, until: (f) => f.chip, ok: () => false });
    console.log(`    b721 minimize: ${framesSummary(frames, bad)}; chip seen: ${frames.some((f) => f.chip)}`);
    if (!frames.some((f) => f.chip)) throw new Error("b721: the minimized pane never showed in the dock or the sidebar");
    if (bad.length) throw new Error(`b721: ${bad.length} frame(s) with the pane in neither the grid nor the dock, first at +${bad[0].t} ms`);
  },
});
