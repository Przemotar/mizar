// Gate states: the README's pictures (B113 hero, B291 (3) first-steps strip, B442 redrawn after B155).
// `pnpm readme:shots` renders these states and copies them over screenshots/state-{1,2,3}-{theme}.png
// and screenshots/readme-hero-{theme}.png, so the README never shows an app that is gone.
//
// Public material: mock projects only (alpha / beta / gamma / repo / sandbox) and Unix-style mock
// folders (/mock/projects/<id>) - every state is Windows, where the installer is (its keys and window
// buttons), and no real path shows (CLAUDE.md rule 2). English, plain tasks a stranger recognises.
//
//   state-1  the empty window: the project list and a card per project to start
//   state-2  three sessions: alpha finished (its pane warm, its row "your turn"), beta and gamma working
//   state-3  Claude Code's permission prompt and its question, each a card in its pane
//   hero     three sessions: alpha finished and waiting, beta running the tests, gamma asking a question
import { step, spawnAgent, settle } from "../harness.mjs";
import { mustSee, mustSeeText, emit } from "../helpers.mjs";

const IDS = ["alpha", "beta", "gamma", "repo", "sandbox"];
const PROJECTS = `window.__mockAgents = ${JSON.stringify(IDS)}.map((id) => ({
  id, label: id, working_dir: "/mock/projects/" + id, locked: false,
  default_model: "opus-4-8", default_permission: "on", default_effort: "auto",
}));
window.__mockGitStatus = { branch: "main", modified: 0, added: 0, is_worktree: false };
// B590 (owner 2026-11-20: "why doesn't the left panel show usage, recent sessions?"): the sidebar's
// usage bar and Recent list as on a working machine - mock numbers and mock titles only.
localStorage.setItem("cl-usage-api-v1", "true"); window.__mockUsageQuota = { available: true, reason: null, five_hour_pct: 34, five_hour_resets_at: new Date(Date.now() + 118 * 60000).toISOString(), seven_day_pct: 18, seven_day_resets_at: new Date(Date.now() + 101 * 3600000).toISOString(), age_seconds: 20, stale: false };
window.__mockResumables = [
  { uuid: "0c1f4b2a-4444-4c1d-9e0a-dddddddddddd", cwd: "/mock/projects/alpha", mtime: Math.floor(Date.now() / 1000) - 2400, preview: "Add keyboard shortcuts to the toolbar", ai_title: "Toolbar shortcuts", message_count: 31 },
  { uuid: "0c1f4b2a-5555-4c1d-9e0a-eeeeeeeeeeee", cwd: "/mock/projects/gamma", mtime: Math.floor(Date.now() / 1000) - 10800, preview: "Write the release notes for 2.4", ai_title: "Release notes 2.4", message_count: 12 },
  { uuid: "0c1f4b2a-6666-4c1d-9e0a-ffffffffffff", cwd: "/mock/projects/beta", mtime: Math.floor(Date.now() / 1000) - 86400, preview: "Why is the CI cache missing on main?", ai_title: "CI cache miss", message_count: 18 },
];
{
  // the mock's spawn answers a Windows-style C:/mock/<id>; on the Mac the folder reads /mock/projects/<id>
  const inv = window.__TAURI_INTERNALS__.invoke;
  window.__TAURI_INTERNALS__.invoke = (cmd, args = {}) => {
    const r = inv(cmd, args);
    return cmd === "spawn_session" ? Promise.resolve(r).then((s) => ({ ...s, working_dir: "/mock/projects/" + args.agentId })) : r;
  };
}`;

// ---------- the conversations ----------
const MODEL = "claude-opus-5-5";
const usage = (read, out = 120) => ({ input_tokens: 6, output_tokens: out, cache_read_input_tokens: read, cache_creation_input_tokens: 2400, cache_creation: { ephemeral_1h_input_tokens: 2400, ephemeral_5m_input_tokens: 0 } });
const init = (s, tools = ["Bash", "Read", "Edit", "Grep"]) => ({ type: "system", subtype: "init", session_id: s, model: MODEL, tools, mcp_servers: [], plugins: [] });
const human = (text) => ({ type: "user", origin: { kind: "human" }, message: { role: "user", content: [{ type: "text", text }] } });
let n = 0;
const say = (text, read = 30000) => ({ type: "assistant", message: { id: `rm${++n}`, role: "assistant", model: MODEL, content: [{ type: "text", text }], usage: usage(read) } });
const tool = (id, name, input, text = null, read = 30000) => ({
  type: "assistant",
  message: { id: `rm${++n}`, role: "assistant", model: MODEL, content: [...(text ? [{ type: "text", text }] : []), { type: "tool_use", id, name, input }], usage: usage(read, 60) },
});
const result = (id, content) => ({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] } });
const title = (aiTitle) => ({ type: "ai-title", aiTitle });
const done = (s, ms, read = 30000) => ({ type: "result", subtype: "success", result: "done", total_cost_usd: 0, duration_ms: ms, session_id: s, usage: usage(read, 900) });

const S1 = "mock-sess-1";
const S2 = "mock-sess-2";
const S3 = "mock-sess-3";
const DIR = (id) => `/mock/projects/${id}`;

const ALPHA_ASK = "Add a dark-mode switch to the settings page";
const alphaDone = (s) => [
  init(s),
  human(ALPHA_ASK),
  title("Dark-mode switch"),
  tool("ra1", "Read", { file_path: `${DIR("alpha")}/src/settings/SettingsPage.tsx` }, "Reading the settings page first.", 27000),
  result("ra1", "export function SettingsPage() {\n  // 212 lines\n}"),
  tool("ra2", "Edit", { file_path: `${DIR("alpha")}/src/settings/SettingsPage.tsx`, old_string: "<Section title=\"Appearance\">", new_string: "<Section title=\"Appearance\">\n  <ThemeSwitch />" }, null, 29000),
  result("ra2", "The file has been updated."),
  tool("ra3", "Bash", { command: "pnpm vitest run src/settings", description: "Run the settings tests" }, null, 31000),
  result("ra3", " ✓ 14 passed"),
  say("## Done\n\nThe settings page has a **Dark mode** switch under *Appearance*:\n\n- it follows the system theme until you flip it\n- your choice is kept between launches\n\nThe settings tests pass (14 of 14). Want me to add it to the menu bar too?", 33000),
  done(s, 41000, 33000),
];

const TESTS_ASK = "Run the test suite and fix what fails";
const testsRunning = (s, id) => [
  init(s),
  human(TESTS_ASK),
  title("Fix the failing tests"),
  tool(`${id}1`, "Bash", { command: "pnpm test", description: "Run the test suite" }, "Running the suite first, then I will look at each failure.", 52000),
];

const RENAME_ASK = "Rename loadConfig to readSettings and update every caller";
const renameRunning = (s) => [
  init(s),
  human(RENAME_ASK),
  title("Rename loadConfig"),
  tool("rg1", "Grep", { pattern: "loadConfig", path: "src" }, "Finding every caller first.", 31000),
  result("rg1", "src/config/load.ts\nsrc/app/boot.ts\nsrc/cli/main.ts"),
  tool("rg2", "Edit", { file_path: `${DIR("gamma")}/src/config/load.ts`, old_string: "export function loadConfig(path: string) {", new_string: "export function readSettings(path: string) {" }, null, 33000),
];

// ---------- Claude Code's own screens (its terminal, as the pane's hidden terminal receives them) ----------
const RULE = "─".repeat(100);
const DASH = "╌".repeat(80);
const banner = (id, ask) => ["", " ▐▛███▜▌   Claude Code v2.1.353", "▝▜█████▛▘  Opus 5.5 · Claude Max", `  ▘▘ ▝▝    ${DIR(id)}`, "", `❯ ${ask}`, ""];
const PLAN_ASK = "Plan the settings page";
const QUESTION_SCREEN = [
  ...banner("gamma", PLAN_ASK),
  "● Two ways to lay it out. One decision before I start:",
  "",
  RULE,
  "  Ask · Layout",
  "",
  "  How should the settings be grouped?",
  "  ❯ 1. By task",
  "       what you want to do: appearance, sessions, updates",
  "    2. By scope",
  "       this app, this project, this session",
  "    3. Type something else",
  "",
  "  ↑/↓ to navigate · enter to select · esc to cancel",
].join("\r\n");
const DEPLOY_ASK = "Publish the docs site";
const PERMISSION_SCREEN = [
  ...banner("beta", DEPLOY_ASK),
  "● The build is ready; publishing it to the docs branch.",
  "  ⎿  $ pnpm docs:publish",
  "",
  RULE,
  " Bash command",
  " Publish the built docs to the gh-pages branch",
  DASH,
  " pnpm docs:publish --branch gh-pages",
  DASH,
  " Do you want to proceed?",
  " ❯ 1. Yes",
  `   2. Yes, and don't ask again for pnpm docs:publish commands in ${DIR("beta")}`,
  "   3. No",
  "",
  " tab to amend · ctrl+x r to report unwanted prompt · esc to cancel",
].join("\r\n");
const screen = async (p, s, text) => {
  for (let k = 0; k < 2; k++) {
    await p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [s, "\x1b[2J\x1b[H" + text]);
    await settle(p, 400);
  }
};

// ---------- driving ----------
const pane = (p, i) => p.locator(".lc-grid > .lc-pane").nth(i);
/** His message, sent from the pane's own input box (so the pane reads "working", as in real use). */
const send = async (p, i, text) => {
  const box = pane(p, i).locator("[data-testid='composer']").first();
  await box.click({ force: true });
  await box.fill(text);
  await p.keyboard.press("Enter");
  await settle(p, 300);
};
/** The pointer rests in the sidebar's empty space, so no hover affordance shows in a pane. */
const restMouse = async (p) => {
  const h = p.viewportSize()?.height ?? 800;
  await p.mouse.move(130, h - 160);
  await settle(p, 2800); // past the hold of the sessions' height (AgentSidebar HOLD_REST_MS)
};
/** A still picture: every animation held at its start, so a working band's sweep is never caught
 *  mid-pass (a smudge in a still) and two runs draw the same pixels. */
const hold = (p) =>
  p.evaluate(() => {
    for (const a of document.getAnimations()) {
      if (typeof CSSTransition !== "undefined" && a instanceof CSSTransition) continue;
      a.pause();
      a.currentTime = 0;
    }
  });
const openThree = async (p, ids) => {
  for (const id of ids) await spawnAgent(p, id);
  await settle(p, 500);
  const count = await p.locator(".lc-grid > .lc-pane").count();
  if (count !== ids.length) throw new Error(`readme: ${count} panes on screen, want ${ids.length}`);
};
/** Four minutes pass: a picture of who waits, and for how long, not of the second it happened. */
const later = async (p) => {
  await p.evaluate(() => {
    const now = Date.now;
    Date.now = () => now() + 4 * 60_000;
  });
  // the leap itself reads as a frozen window: that note goes. It comes with the app's next clock tick
  // and half a second more, so it is waited for - a slow machine drew it after a fixed 1.5 s
  const note = p.locator("[data-testid='stall-notice']");
  await note.waitFor({ timeout: 10_000 });
  await note.getByRole("button", { name: "Dismiss" }).click();
  await note.waitFor({ state: "detached", timeout: 5000 });
  await settle(p, 400);
};
/** What a sidebar session row says (the status word), by project. */
const rowSays = (p, id) => p.locator("[data-testid='sidebar-session-row']").filter({ hasText: id }).first().innerText();
const mustSay = async (p, id, word) => {
  const t = (await rowSays(p, id)).replace(/\s+/g, " ");
  if (!t.includes(word)) throw new Error(`readme: the ${id} row says "${t}", want "${word}"`);
};

const SIZE = { width: 1440, height: 900 };
for (const theme of ["dark", "light"]) {
  // state-1: no session yet - the project list and a card per project
  await step(`88-readme-state-1-${theme}`, {
    theme,
    platform: "win", // the installer is for Windows: Ctrl, not the Mac's keys
    ...SIZE,
    extraInit: PROJECTS,
    drive: async (p) => {
      await settle(p, 400);
      const cards = await p.locator(".lc-empty-card").count();
      if (cards !== 4) throw new Error(`readme: ${cards} project cards, want 4 (the quick picks)`);
      if ((await p.getByText("C:/mock").count()) > 0) throw new Error("readme: a C:/mock path in a public shot");
      await restMouse(p);
    },
  });

  // state-2: alpha finished while beta and gamma work - alpha's pane warm, its row "your turn"
  await step(`88-readme-state-2-${theme}`, {
    theme,
    platform: "win", // the installer is for Windows: Ctrl, not the Mac's keys
    ...SIZE,
    extraInit: PROJECTS,
    drive: async (p) => {
      await openThree(p, ["alpha", "beta", "gamma"]);
      await send(p, 0, ALPHA_ASK);
      await emit(p, S1, alphaDone(S1), 40);
      await later(p);
      await send(p, 1, TESTS_ASK);
      await emit(p, S2, testsRunning(S2, "rb"), 40);
      await send(p, 2, RENAME_ASK);
      await emit(p, S3, renameRunning(S3), 40);
      await restMouse(p);
      await settle(p, 1200);
      await hold(p);
      await mustSay(p, "alpha", "your turn");
      if ((await p.getByText("C:/mock").count()) > 0) throw new Error("readme: a C:/mock path in a public shot");
    },
  });

  // state-3: a permission prompt (beta) and a question (alpha), each Claude Code's own, as cards
  await step(`88-readme-state-3-${theme}`, {
    theme,
    platform: "win", // the installer is for Windows: Ctrl, not the Mac's keys
    ...SIZE,
    extraInit: PROJECTS,
    drive: async (p) => {
      await openThree(p, ["gamma", "beta"]);
      await send(p, 0, PLAN_ASK);
      await emit(p, S1, [init(S1, ["AskUserQuestion", "Read"]), human(PLAN_ASK), title("Settings page layout"), say("Two ways to lay it out. One decision before I start:")], 40);
      await screen(p, S1, QUESTION_SCREEN);
      await send(p, 1, DEPLOY_ASK);
      await emit(p, S2, [init(S2), human(DEPLOY_ASK), title("Publish the docs"), tool("rp1", "Bash", { command: "pnpm docs:publish --branch gh-pages", description: "Publish the built docs to the gh-pages branch" }, "The build is ready; publishing it to the docs branch.")], 40);
      await screen(p, S2, PERMISSION_SCREEN);
      await p.waitForFunction(() => document.querySelectorAll("[data-testid='pty-auq-card']").length >= 2, null, { timeout: 8000 }).catch(() => {});
      await restMouse(p);
      await settle(p, 800);
      await hold(p);
      const cards = await p.locator("[data-testid='pty-auq-card']").count();
      if (cards !== 2) throw new Error(`readme: ${cards} prompt cards, want 2 (a question and a permission)`);
      await mustSeeText(p, "How should the settings be grouped?", "the question");
      await mustSeeText(p, "pnpm docs:publish --branch gh-pages", "the permission prompt's command");
    },
  });

  // hero: alpha finished and waiting for you, beta running the tests, gamma asking a question
  await step(`88-readme-hero-${theme}`, {
    theme,
    platform: "win",
    width: 1600,
    height: 1000,
    extraInit: PROJECTS,
    drive: async (p) => {
      await openThree(p, ["alpha", "beta", "gamma"]);
      await send(p, 0, ALPHA_ASK);
      await emit(p, S1, alphaDone(S1), 40);
      await send(p, 2, PLAN_ASK);
      await emit(p, S3, [init(S3, ["AskUserQuestion", "Read"]), human(PLAN_ASK), title("Settings page layout"), say("Two ways to lay it out. One decision before I start:")], 40);
      await screen(p, S3, QUESTION_SCREEN);
      await p.waitForSelector("[data-testid='pty-auq-card']", { timeout: 8000 }).catch(() => {});
      await settle(p, 600);
      await later(p);
      await send(p, 1, TESTS_ASK);
      await emit(p, S2, testsRunning(S2, "rh"), 40);
      await p.locator("[data-testid='sidebar-session-row']").filter({ hasText: "gamma" }).first().click();
      await p.evaluate(() => document.activeElement?.blur()); // no row action over its words
      await restMouse(p);
      await settle(p, 1200);
      await hold(p);
      await mustSee(p, "[data-testid='pty-auq-card']", "gamma's question card");
      await mustSay(p, "alpha", "your turn");
      await mustSay(p, "gamma", "question");
      if ((await p.getByText(/froze|running a long time/).count()) > 0) throw new Error("readme: a warning of the leap in time is in the picture");
      if ((await p.getByText("C:/mock").count()) > 0) throw new Error("readme: a C:/mock path in a public shot");
    },
  });
}

