// Gate states: B171 batch 2 (overlays and in-pane cards in the A4 look), at his window (1512 x 949),
// dark and light. Run in this order by scripts/render-audit.mjs; each `step()` is one state.
//
// Two kinds of surface:
//   - `gate: true`: no other state showed it before B171 (the plan-mode banner, Runtime diagnostics,
//     the Usage inspector, the host note, the Claude Code configuration inspector, the image preview,
//     the composer's consent step and broadcast note; the welcome dialog was here until B264 O9
//     removed it). These run in every gate.
//   - the rest already have a state elsewhere (palette 03/19, shortcuts 04, model picker 95, ...). They are
//     here only for the batch's before / after review page (docs/build/b171/batch-2.html) and run
//     with `B171_REVIEW_SHOTS=1`; the gate does not draw them twice.
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { mustSee, mustSeeText } from "../helpers.mjs";

const SIZE = { width: 1512, height: 949 };
const REVIEW = process.env.B171_REVIEW_SHOTS === "1";

/** Type into the first pane's composer and send (a local slash command never reaches Claude Code). */
const sendInComposer = async (p, text) => {
  const box = p.locator("[data-testid='composer']").first();
  await box.click({ force: true });
  await box.fill(text);
  await settle(p, 200);
  await p.keyboard.press("Enter");
  await settle(p, 600);
};

/** A neutral picture for the image preview, drawn in the page (no binary fixture in the repo). */
const emitImageMessage = (p) =>
  p.evaluate((s2) => {
    const c = document.createElement("canvas");
    c.width = 960;
    c.height = 600;
    const g = c.getContext("2d");
    g.fillStyle = "#24262b";
    g.fillRect(0, 0, 960, 600);
    g.fillStyle = "#3a3d45";
    g.fillRect(48, 48, 864, 64);
    g.fillRect(48, 144, 520, 408);
    g.fillStyle = "#5b8def";
    g.fillRect(600, 144, 312, 180);
    g.fillStyle = "#d0d3da";
    g.font = "28px sans-serif";
    g.fillText("alpha · mock screenshot", 72, 90);
    const data = c.toDataURL("image/png").split(",")[1];
    const ev = {
      type: "user",
      origin: { kind: "human" },
      message: { role: "user", content: [{ type: "text", text: "This is what the page shows now." }, { type: "image", source: { type: "base64", media_type: "image/png", data } }] },
    };
    window.__mockEmit("claude-stream:" + s2, { type: "stdout", line: JSON.stringify(ev) });
  }, sid);

const PERF_SAMPLE = `window.__mockPerfSample = {
  supported: true, note: null, sampled_at_ms: Date.now(), sample_cost_ms: 1.4, launcher_pid: 4242,
  processes: [
    { pid: 4242, ppid: 1, role: "launcher", label: "launcher", rss_kb: 184320, cpu_ms: 9100, elapsed_s: 640 },
    { pid: 4243, ppid: 4242, role: "webkit", label: "WebContent", rss_kb: 421888, cpu_ms: 31200, elapsed_s: 640 },
    { pid: 4321, ppid: 4242, role: "claude", label: "claude", rss_kb: 96256, cpu_ms: 5400, elapsed_s: 300, session_id: "mock-sess-1" },
  ],
};`;

// Runtime diagnostics in the shape the Rust command answers (diagnostics.rs RuntimeDiagnostics); the
// shared mock's older shape (no agent_config_paths) crashes the dialog, which is the mock's fault.
const DIAG = `{
  const inner = window.__TAURI_INTERNALS__.invoke;
  window.__TAURI_INTERNALS__.invoke = (cmd, args) =>
    cmd === "get_runtime_diagnostics"
      ? Promise.resolve({ launcher_version: "0.1.54", platform: "macos / aarch64", claude_binary_found: true, claude_binary: "/mock/bin/claude", cwd: "/mock/alpha", agent_config_paths: [{ path: "/mock/.config/launcher/agents-config.yaml", exists: true }, { path: "/mock/alpha/agents-config.yaml", exists: false }], agent_count: 5 })
      : inner(cmd, args);
}`;

// The direct PTY host (sessions are the launcher's own children), where the session host can run.
const HOST_DIRECT = `{
  const inner = window.__TAURI_INTERNALS__.invoke;
  window.__TAURI_INTERNALS__.invoke = (cmd, args) =>
    cmd === "pty_host_status" ? Promise.resolve({ detached: false, degraded: false, host_available: true }) : inner(cmd, args);
}`;

const openFromPalette = async (p, label, query = label) => {
  await p.keyboard.press("Control+k");
  await settle(p, 400);
  await p.keyboard.type(query);
  await settle(p, 300);
  await p.locator("[role='dialog'][aria-label='Command palette'] .lc-palette-row", { hasText: label }).first().click();
  await settle(p, 700);
};

/** [surface, gate, opts]: `gate` = no other state shows it. */
const SURFACES = [
  // ---- already shown by another state (review shots only) ----
  ["palette", false, {
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await p.keyboard.press("Control+k");
      await settle(p, 500);
      await mustSee(p, "[role='dialog'][aria-label='Command palette']", "the command palette");
    },
  }],
  ["cross-pane-search", false, {
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await p.keyboard.press("Control+Shift+F");
      await settle(p, 400);
      await mustSee(p, "[role='dialog'][aria-label='Search sessions']", "the cross-pane search");
      await p.keyboard.type("repo state");
      await settle(p, 700);
    },
  }],
  ["shortcuts-help", false, {
    drive: async (p) => {
      await p.keyboard.press("Shift+Slash");
      await settle(p, 500);
      await mustSee(p, "[role='dialog'][aria-label='Keyboard shortcuts']", "the shortcuts help");
    },
  }],
  ["model-picker", false, {
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await p.locator(".model-label").first().click();
      await settle(p, 600);
      await mustSee(p, "[role='dialog'][aria-label='Choose a model']", "the model picker");
    },
  }],
  ["effort-picker", false, {
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await sendInComposer(p, "/effort");
      await mustSee(p, "[role='dialog'][aria-label='Choose the effort']", "the effort picker");
    },
  }],
  ["update-popover", false, {
    extraInit: `window.__mockChannels = { release: true, source: false };
window.__mockUpdateCheck = { kind: "available", current: "0.1.52", version: "0.2.0", notes: "Fixes and a calmer look.", date: "2026-10-20T09:00:00Z" };`,
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await p.keyboard.press("Control+Comma");
      await settle(p, 400);
      await p.locator("[data-testid='settings-screen'] nav button", { hasText: "Updates" }).first().click();
      await settle(p, 300);
      await p.getByRole("button", { name: "Check for updates" }).first().click();
      await settle(p, 500);
      await p.getByRole("button", { name: "Download update" }).first().click();
      await settle(p, 500);
      await p.keyboard.press("Escape");
      await settle(p, 400);
      await p.locator("[data-testid='release-update-chip']").first().click();
      await settle(p, 500);
      await mustSee(p, "[data-testid='update-popover']", "the update-ready popover");
    },
  }],
  ["rebuild-panel", false, {
    extraInit: `window.__mockFreshness = { status: "stale", commits_behind: 3, recent: ["a1b2c3d report: Save report", "b2c3d4e sidebar: footer on one row", "c3d4e5f gate: light contrast"] };`,
    drive: async (p) => {
      await settle(p, 800);
      await p.locator("[data-testid='update-chip']").first().click();
      await settle(p, 500);
      await mustSee(p, "[data-testid='rebuild-note']", "the rebuild panel");
    },
  }],
  ["cc-version-banner", false, {
    extraInit: `window.__mockLiveCatalog = { ccVersion: "9.9.999", catalog: null, error: null };`,
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await mustSee(p, "[data-testid='cc-version-banner']", "the Claude Code version banner");
    },
  }],
  ["usage-limit", false, {
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      const screen = ["> ", "  ctx: ? | 5h: 100% →0:52 | 7d: 48%/57% | msg ? | opus-5 @high", "  Usage limit reached · continuing automatically at 8:49pm · esc to cancel"].join("\r\n");
      for (let k = 0; k < 2; k++) {
        await p.evaluate(([s2, chunk]) => window.__mockEmit("session:" + s2, { type: "data", chunk: "\x1b[2J\x1b[H" + chunk }), [sid, screen]);
        await settle(p, 500);
      }
      await p.waitForSelector("[data-testid='usage-limit-notice']", { timeout: 6000 }).catch(() => {});
      await mustSee(p, "[data-testid='usage-limit-notice']", "the usage limit notice");
    },
  }],
  ["perf-hud", false, {
    extraInit: `window.localStorage.setItem("claude-launcher:perf-hud", "1");\n${PERF_SAMPLE}`,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 6), sid)(p);
      await mustSee(p, "[data-testid='perf-hud']", "the perf HUD over a pane");
    },
  }],
  // ---- no state showed these before B171 ----
  ["plan-banner", true, {
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      // Claude Code's own footer is the truth the banner follows (s825).
      // B585 (12): the footer is read under the prompt box's closing rule, as on Claude Code's screen.
      const rule = "─".repeat(60);
      const screen = [rule, "> ", rule, "  ⏸ plan mode on (shift+tab to cycle)"].join("\r\n");
      for (let k = 0; k < 2; k++) {
        await p.evaluate(([s2, chunk]) => window.__mockEmit("session:" + s2, { type: "data", chunk: "\x1b[2J\x1b[H" + chunk }), [sid, screen]);
        await settle(p, 500);
      }
      await p.waitForFunction(() => document.body.textContent.includes("PLAN MODE active"), null, { timeout: 6000 }).catch(() => {});
      await mustSeeText(p, "PLAN MODE active", "the plan-mode banner");
    },
  }],
  ["runtime-diagnostics", true, {
    extraInit: DIAG,
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await openFromPalette(p, "Runtime diagnostics");
      await mustSee(p, "[role='dialog'][aria-label='Runtime diagnostics']", "Runtime diagnostics");
    },
  }],
  ["host-note", true, {
    extraInit: HOST_DIRECT,
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await mustSee(p, "[data-testid='direct-host-chip']", "the host chip");
      await p.locator("[data-testid='direct-host-chip']").first().click();
      await settle(p, 500);
      await mustSee(p, "[data-testid='direct-host-popover']", "the host note");
      // B187: the note sits inside the sidebar, which clips its overflow
      const g = await p.evaluate(() => {
        const n = document.querySelector("[data-testid='direct-host-popover']")?.getBoundingClientRect();
        const a = document.querySelector("aside.lc-sidebar")?.getBoundingClientRect();
        return { right: Math.round(n?.right ?? 0), edge: Math.round(a?.right ?? 0) };
      });
      if (g.right > g.edge) throw new Error(`b187: the host note runs past the sidebar: ${JSON.stringify(g)}`);
    },
  }],
  ["cc-inspector", true, {
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await sendInComposer(p, "/permissions");
      await mustSee(p, "[data-testid='cc-inspector']", "the Claude Code configuration inspector");
    },
  }],
  ["image-preview", true, {
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await emitImageMessage(p);
      await settle(p, 800);
      await mustSee(p, "[data-testid='image-thumb']", "the image in the message");
      await p.locator("[data-testid='image-thumb']").first().click();
      await settle(p, 700);
      await mustSee(p, "[data-testid='image-lightbox']", "the image preview");
    },
  }],
  // B255 (owner 2026-10-19): the consent step before /model and /effort is gone - the launcher puts
  // Claude Code's global default back itself - so its state went with it.
  ["broadcast-note", true, {
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      // The note the composer shows for 3 s after a broadcast (lc-broadcast-confirm).
      await p.evaluate(() => window.dispatchEvent(new CustomEvent("lc-broadcast-confirm", { detail: { count: 2, total: 3, skipped: 1 } })));
      await settle(p, 300);
      await mustSeeText(p, "Broadcast: prompt sent to", "the broadcast note");
    },
  }],
];

for (const [surface, gate, opts] of SURFACES) {
  if (!gate && !REVIEW) continue;
  for (const theme of ["dark", "light"]) {
    await step(`183-b171-2-${surface}-${theme}`, { ...SIZE, theme, ...opts });
  }
}
