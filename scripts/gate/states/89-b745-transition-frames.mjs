// Gate states B745 (D0076, the user 2026-12-01: UI, UX and performance work also finds and fixes
// in-between states): core flows recorded frame by frame (scripts/gate/frames.mjs), the spawn held
// 1.5 s as a real Claude Code start is. A still state cannot see a frame that is gone a second later.
//
// - new session (B744): from the pane's first frame until its working folder shows, every frame has
//   the 'Starting the session' overlay - no bare banner and composer in between. Asserted.
// - resume from Recent (B749, found by this pass): the frames with neither the overlay nor any
//   history are counted and logged; asserted once B749 is fixed.
import { step, ensureSidebar, settle } from "../harness.mjs";
import { bareFrames, framesSummary, startFrames, stopFrames } from "../frames.mjs";

const PROBE = {
  pane: ".lc-pane",
  starting: "[data-testid='spawning-overlay']",
  history: "[data-testid='virtuoso-item-list'] > *",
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

const RESUMABLE = `${HELD} window.__mockResumables = [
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
    const bad = bareFrames(frames, { from: (f) => f.pane, until: (f) => f.ready, ok: (f) => f.starting || f.history });
    // B749 open: logged, not failed (1.12: about 0.7 s bare before 'Starting'); assert once fixed
    console.log(`    b749 resume: ${framesSummary(frames, bad)}`);
  },
});
