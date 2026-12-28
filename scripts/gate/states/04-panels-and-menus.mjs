// Gate states: rebuild panel, update chip, search, slash popover, pane menu, model picker, minimized strip, previews.
// Run in this order by scripts/render-audit.mjs; each `step()` is one state.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LAUNCHER } from "../env.mjs";
import { sid, convo, DOCK_VISIBLE } from "../fixtures.mjs";
import { step, spawnAgent, openLaunchOptions, spawnAndStream, settle } from "../harness.mjs";
import { mustSee, mustSeeText, mustNotAsk, B61_REPO } from "../helpers.mjs";

// R56: a build behind its source - the sidebar's "update +3" chip and, clicked, the rebuild panel.
await step("83-r56-rebuild-panel-dark", {
  extraInit: `window.__mockFreshness = { status: "stale", commits_behind: 3, recent: ["a1b2c3d report: Save report", "b2c3d4e sidebar: footer on one row", "c3d4e5f gate: light contrast"] };`,
  drive: async (p) => {
    await settle(p, 800);
    await mustSee(p, "[data-testid='update-chip']", "the update chip");
    await p.locator("[data-testid='update-chip']").first().click();
    await settle(p, 500);
    await mustSee(p, "[data-testid='rebuild-note']", "the rebuild panel");
  },
});

// R56: a newer signed release on the release channel - the chip in the sidebar footer.
await step("84-r56-release-update-chip-light", {
  theme: "light",
  extraInit: `window.__mockChannels = { release: true, source: false };
window.__mockUpdateCheck = { kind: "available", current: "0.1.30", version: "0.1.31", notes: "Fixes", date: null };`,
  drive: async (p) => {
    // The automatic check waits 15 s after start; the user's own path is Settings > Updates.
    await p.keyboard.press("Control+Comma");
    await settle(p, 400);
    await p.locator("[data-testid='settings-screen'] nav button", { hasText: "Updates" }).first().click();
    await settle(p, 300);
    await p.getByRole("button", { name: "Check for updates" }).first().click();
    await settle(p, 600);
    await mustSee(p, "[data-testid='release-update-status']", "the check's answer on the Updates page");
    await p.keyboard.press("Escape");
    await settle(p, 500);
    await mustSee(p, "[data-testid='release-update-chip']", "the new-release chip");
  },
});

// R57: menus and search no state opened, and the grid at its limit. The Display menu is state 59,
// the mode popover 60.
await step("85-r57-cross-pane-search-dark", {
  drive: async (p) => {
    await spawnAndStream(convo, sid)(p);
    await p.keyboard.press("Control+Shift+F");
    await settle(p, 400);
    await mustSee(p, "[role='dialog'][aria-label='Search sessions']", "the cross-pane search");
    await p.keyboard.type("repo state");
    await settle(p, 700);
  },
});

await step("86-r57-slash-popover-light", {
  theme: "light",
  width: 1100,
  drive: async (p) => {
    await spawnAndStream(convo.slice(0, 4), sid)(p);
    const box = p.locator("[data-testid='composer']").first();
    await box.click({ force: true });
    await p.keyboard.type("/");
    await settle(p, 500);
    await mustSee(p, ".lc-slash-popover", "the slash command popover");
  },
});

// B78 (owner report 2026-10-06): the slash menu named a plugin's skill by its short name only (and
// offered it where the plugin was not installed). Now Claude Code's own name, `<plugin>:<name>`,
// found by typing the short name, next to the built-ins it collides with.
const B78_COMMANDS = [
  { name: "remote-setup", kind: "builtin", description: "Remote setup" },
  { name: "privacy-settings", kind: "builtin", description: "Privacy settings" },
  { name: "doctor", kind: "builtin", description: "Run health diagnostics and check the setup" },
  { name: "kit:setup", kind: "plugin-skill", description: "Set up the kit in the current folder (tools, git, config, settings), then hand over to the interview" },
  { name: "kit:setup-voice", kind: "plugin-skill", description: "Add voice chat to a multiplayer game" },
];

for (const [theme, width] of [["dark", 1440], ["light", 700]]) {
  await step(`129-b78-plugin-skill-full-name-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await p.evaluate((cmds) => { window.__mockSlashCommands = cmds; }, B78_COMMANDS);
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      const box = p.locator("[data-testid='composer']").first();
      await box.click({ force: true });
      await p.keyboard.type("/setup");
      await settle(p, 500);
      await mustSee(p, ".lc-slash-popover", "the slash command popover");
      if ((await p.locator(".lc-slash-popover").getByText("/kit:setup", { exact: true }).count()) !== 1) {
        throw new Error("b78: no /kit:setup row");
      }
    },
  });
}

// B72 (owner 2026-10-06): the menu is three groups - Panels, Conversation, Diagnostics - with
// exactly these rows; Copy and the jumps live in the Ctrl+K palette, the sounds in
// View settings, Trace is gone. Dark at 1100, light in a narrow window (the menu must stay inside it).
// B128: Expand all left the header for this menu.
// B158: "Artifacts" joined the Panels group (it reads "none in this session" while the session has none).
// B433: the Remote Control row sits above Terminal (its description reads with its label).
const B72_ROWS = ["Files", "Context", "Repository", "Artifactsnone in this session", "View settings…", "Expand all", "Export conversation (.md)", "Remote Controlthis session in claude.ai/code and the app", "Pop out to a window", "Terminal", "End session"];

for (const [name, theme, width] of [["87-r57-pane-menu-dark", "dark", 1100], ["126-b72-pane-menu-narrow-light", "light", 700]]) {
  await step(name, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await p.locator("[aria-label='More actions']").first().click();
      await settle(p, 400);
      await mustSee(p, "[role='menu']", "the pane's More actions menu");
      const rows = await p.locator("[role='menu'] [role^='menuitem']").evaluateAll((els) => els.map((e) => (e.textContent ?? "").trim()));
      // B264: no mode rows lead the menu any more (T1843 H7 put the Normal / Debug usage pair there)
      if (JSON.stringify(rows) !== JSON.stringify(B72_ROWS)) throw new Error(`b72: the menu rows are ${JSON.stringify(rows)}`);
      const box = await p.locator("[role='menu']").first().boundingBox();
      const vw = p.viewportSize();
      if (!box || !vw || box.x < 0 || box.x + box.width > vw.width || box.y + box.height > vw.height) throw new Error("b72: the menu leaves the window");
    },
  });
}

// The grid at its limit: 12 sessions at 1440 x 900 - every pane keeps its header and composer.
await step("88-r57-twelve-pane-grid-dark", {
  drive: async (p) => {
    await spawnAgent(p, "alpha");
    for (let i = 1; i < 12; i++) {
      await p.keyboard.press("Control+Shift+T");
      await settle(p, 350);
    }
    await settle(p, 1200);
    const panes = await p.evaluate(() =>
      [...document.querySelectorAll(".lc-grid > .lc-pane:not([data-minimized])")].map((pane) => ({
        header: !!pane.querySelector("[aria-label='More actions']"),
        composer: !!pane.querySelector(".lc-input-line"),
        w: Math.round(pane.getBoundingClientRect().width),
        h: Math.round(pane.getBoundingClientRect().height),
      })),
    );
    console.log(`    r57 grid: ${panes.length} panes ${JSON.stringify(panes.slice(0, 2))}`);
    if (panes.length < 12) throw new Error(`r57: expected 12 panes, got ${panes.length}`);
    if (panes.some((x) => !x.header || !x.composer)) throw new Error("r57: a pane lost its header or composer at 12");
    // R51 follow-up: an unknown model is never printed as a model name ("~?").
    const q = await p.evaluate(() => [...document.querySelectorAll("[data-testid='banner-model']")].filter((b) => /^~?\?$/.test((b.textContent ?? "").trim())).length);
    if (q) throw new Error(`r51: ${q} session card(s) name the model "?"`);
  },
});

// R57 (rest): the model picker open, from the pane statusline's model label (a dialog, not a Base UI
// menu - O18 is the live audit driver's gap, Playwright's click opens it). Dark wide, light narrow.
for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`95-r57-model-picker-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await p.locator(".model-label").first().click();
      await settle(p, 600);
      await mustSee(p, "[role='dialog'][aria-label='Choose a model']", "the model picker");
      const box = await p.evaluate(() => { const d = document.querySelector("[role='dialog'][aria-label='Choose a model']"); const r = d.getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), vw: innerWidth }; });
      if (box.l < 0 || box.r > box.vw) throw new Error(`r57: the model picker leaves the window: ${JSON.stringify(box)}`);
    },
  });
}

// B38 (owner 2026-09-30): the model picker says what the launcher remembers for this project -
// "New sessions here start on Opus 5.5 · high" - with the way back to Claude Code's setting.
for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`98-b38-remembered-pick-${theme}`, {
    theme,
    width,
    extraInit: `window.localStorage.setItem("cl.projectPick.v1", JSON.stringify({ alpha: { model: "opus-5-5", effort: "high" } }));`,
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await p.locator(".model-label").first().click();
      await settle(p, 600);
      await mustSee(p, "[data-testid='project-pick-line']", "the remembered pick for this project");
      await mustSeeText(p, "Opus 5.5", "the remembered model");
      await mustSee(p, "[data-testid='project-pick-forget']", "the way back to Claude Code's setting");
    },
  });
}

// B254 (owner 2026-10-19, a 440 px pane: "why is there so much text? it makes a terrible mess in this
// window"; the maintainer's pick: one muted line + an (i)): the picker's head is ONE line above the list - the
// remembered pick, the (i), the way back - and the "Claude Code default" row is one line too.
for (const [theme, width] of [["dark", 2048], ["light", 900]]) {
  await step(`254-model-picker-head-${theme}`, {
    theme,
    width,
    extraInit: `window.localStorage.setItem("cl.projectPick.v1", JSON.stringify({ alpha: { model: "opus-5-5", effort: "high" } })); window.localStorage.setItem("lc-cc-prev-default:model", JSON.stringify({ value: "claude-opus-5-5", changedTo: "haiku", at: "2026-10-19T12:00:00Z" }));`,
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await p.locator(".model-label").first().click();
      await settle(p, 600);
      await mustSee(p, "[data-testid='project-pick-line']", "the one head line");
      await mustSee(p, "[data-testid='pick-info']", "the (i) with the explanations");
      const m = await p.evaluate(() => {
        const notes = document.querySelector(".lc-pick-notes").getBoundingClientRect();
        const row = document.querySelector(".lc-pick-row").getBoundingClientRect();
        const desc = document.querySelector(".lc-pick-row .desc");
        const lh = parseFloat(getComputedStyle(desc).lineHeight) || 16;
        return { notesH: Math.round(notes.height), rowTop: Math.round(row.top - notes.top), descLines: Math.round(desc.getBoundingClientRect().height / lh), restore: /restore the previous/.test(document.body.innerText) };
      });
      console.log(`    b254 head: ${JSON.stringify(m)}`);
      if (m.notesH > 40) throw new Error(`b254: the picker head is ${m.notesH} px tall - more than one line`);
      if (m.descLines > 1) throw new Error(`b254: the "Claude Code default" row wraps to ${m.descLines} lines`);
      if (m.restore) throw new Error("b254 / B255: the stale 'restore the previous default' chip is still offered");
    },
  });
}

for (const [theme, width] of [["dark", 2048], ["light", 1100]]) {
  await step(`96-r57-minimized-strip-${theme}-${width}`, {
    theme,
    width,
    extraInit: DOCK_VISIBLE,
    drive: async (p) => {
      await spawnAgent(p, "alpha");
      for (let i = 1; i < 8; i++) {
        await p.keyboard.press("Control+Shift+T");
        await settle(p, 300);
      }
      await settle(p, 600);
      for (let i = 0; i < 6; i++) {
        // B904: eight panes at 1100 px leave the corner pane no room for its own (the shortcut stays)
        await p.locator(".lc-grid > .lc-pane:not([data-minimized]) [data-testid='pane-minimize']:visible").first().click({ force: true });
        await settle(p, 250);
      }
      await settle(p, 600);
      await mustSee(p, "[data-testid='pane-dock']", "the minimized strip");
      const m = await p.evaluate(() => ({
        chips: [...document.querySelectorAll("[data-testid='dock-chip']")].map((c) => { const r = c.getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), h: Math.round(r.height) }; }),
        vw: innerWidth,
        hscroll: document.documentElement.scrollWidth > innerWidth,
        open: document.querySelectorAll(".lc-grid > .lc-pane:not([data-minimized])").length,
      }));
      console.log(`    r57 dock: ${m.chips.length} chips, ${m.open} open, ${JSON.stringify(m.chips.slice(-2))}`);
      if (m.chips.length !== 6) throw new Error(`r57: expected 6 docked chips, got ${m.chips.length}`);
      if (m.hscroll) throw new Error("r57: the page scrolls sideways with the strip");
      if (m.chips.some((c) => c.l < 0 || c.r > m.vw)) throw new Error(`r57: a docked chip leaves the window: ${JSON.stringify(m.chips)}`);
    },
  });
}

// B21 (owner request): the system prompt chip's menu keeps the files used before - three here, the
// set one ticked, each with its mode and path; both themes, the 288 px sidebar.
for (const theme of ["dark", "light"]) {
  await step(`89-b21-system-prompt-history-${theme}`, {
    theme,
    extraInit: `window.localStorage.setItem("cl-launch-options-open-v1", "true"); window.localStorage.setItem("cl.launchOptions.v1", JSON.stringify({ customSystemPrompt: true, customSystemPromptPath: "C:/prompts/reviewer.md", customSystemPromptMode: "append" }));
window.localStorage.setItem("cl.systemPromptHistory.v1", JSON.stringify([
  { path: "C:/prompts/reviewer.md", name: "reviewer.md", lastUsed: 3, mode: "append" },
  { path: "C:/prompts/a-very-long-folder-name/for-a-long-path/design-session.md", name: "design-session.md", lastUsed: 2, mode: "replace" },
  { path: "C:/prompts/terse.md", name: "terse.md", lastUsed: 1, mode: "append" }
]));`,
    drive: async (p) => {
      await openLaunchOptions(p);
      await p.locator("[aria-label='System prompt menu']").first().click();
      await settle(p, 400);
      const rows = await p.locator("[data-testid='csp-history-row']").count();
      if (rows !== 3) throw new Error(`b21: expected 3 recent files, got ${rows}`);
      const firstText = await p.locator("[data-testid='csp-history-row']").first().innerText();
      if (!/reviewer\.md/.test(firstText)) throw new Error(`b21: the newest file is not first: ${firstText}`);
    },
  });
}

// B22 (owner request): Claude Code's default system prompt per version - opened from the system
// prompt chip's menu, the newest version shown, then the changes since the one before. Both themes.
const B22_PROMPTS = `window.__mockDefaultPrompts = {
  "2.1.285": "You are an interactive agent that helps users with software engineering tasks.\\n\\n# Tone and style\\nBe brief. Answer what was asked.\\n\\n# Environment\\nPlatform: win32",
  "2.1.284": "You are an interactive agent that helps users with software engineering tasks.\\n\\n# Tone\\nBe brief.\\n\\n# Environment\\nPlatform: win32"
};`;

for (const theme of ["dark", "light"]) {
  await step(`90-b22-default-prompt-${theme}`, {
    theme,
    extraInit: `window.localStorage.setItem("cl-launch-options-open-v1", "true"); ${B22_PROMPTS}`,
    drive: async (p) => {
      await openLaunchOptions(p);
      await p.locator("[aria-label='System prompt menu']").first().click();
      await settle(p, 300);
      await p.locator("[data-testid='csp-view-default']").first().click();
      await settle(p, 500);
      await mustSee(p, "[data-testid='default-prompt-dialog']", "the default prompt viewer");
      const shown = await p.locator("[data-testid='default-prompt-version']").inputValue();
      if (shown !== "2.1.285") throw new Error(`b22: the newest version is not the one shown: ${shown}`);
      await mustSeeText(p, "Tone and style", "the kept prompt text");
      await p.locator("[data-testid='default-prompt-changes']").check();
      await settle(p, 500);
    },
  });
}

// B19 (owner pick 2026-09-30, layout A): the /usage card - each insight as a figure + one line,
// the tables as rows with a bar scaled to the %, Day | Week in the head, one footer line. Claude
// Code's real screen (tui-fixtures/usage-tui.txt) goes into the pane's hidden terminal as in 75.
// Both themes; the light one in a narrow window.
const B19_SCREEN = readFileSync(join(LAUNCHER, "src", "lib", "tui-fixtures", "usage-tui.txt"), "utf8").split("\n---\n")[1].split("\n").join("\r\n");

for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`92-b19-usage-card-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream([
        { type: "system", subtype: "init", session_id: sid, model: "claude-fable-5", tools: [], mcp_servers: [], plugins: [] },
      ], sid)(p);
      for (let k = 0; k < 2; k++) {
        await p.evaluate(([s2, chunk]) => window.__mockEmit("session:" + s2, { type: "data", chunk: "\x1b[2J\x1b[H" + chunk }), [sid, B19_SCREEN]);
        await settle(p, 450);
      }
      await p.waitForSelector("[data-testid='usage-tui-card']", { timeout: 8000 }).catch(() => {});
      await mustSee(p, "[data-testid='usage-tui-card']", "the /usage card");
      await mustSee(p, "[data-testid='usage-tui-insights']", "the insight figures");
      const rows = await p.locator(".lc-usage-row").count();
      if (rows !== 5) throw new Error(`b19: expected the fixture's 5 table rows with bars, got ${rows}`);
      const pressed = await p.locator("[data-testid='usage-tui-row'][aria-pressed='true']").count();
      if (pressed !== 1) throw new Error(`b19: the Day | Week control shows ${pressed} pressed periods`);
      // DESIGN.md: amber means "needs you" only - the card's Close is not amber.
      const back = await p.evaluate(() => { const b = document.querySelector("[data-testid='usage-tui-back']"); return b ? getComputedStyle(b).backgroundColor : null; });
      console.log(`    b19: ${rows} rows, close bg ${back}`);
    },
  });
}

// B250 B3 (QA run 2026-10-19, CC 2.1.303): /usage while its per-model breakdown scans and is rate-
// limited - no `d to day · w to week`, so the card never came. Claude Code's real screen
// (tui-fixtures/usage-tui-ratelimited-2.1.303.txt) goes into the hidden terminal as in 92: the card
// shows the two limit bars, CC's own unavailable line and Retry (r), and no Day | Week. Both themes;
// the light one in a narrow window.
const B250_USAGE = readFileSync(join(LAUNCHER, "src", "lib", "tui-fixtures", "usage-tui-ratelimited-2.1.303.txt"), "utf8").split("\n---\n")[1].split("\n").join("\r\n");

for (const [theme, width] of [["dark", 1440], ["light", 760]]) {
  await step(`250-b250-b3-usage-ratelimited-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream([
        { type: "system", subtype: "init", session_id: sid, model: "claude-fable-5", tools: [], mcp_servers: [], plugins: [] },
      ], sid)(p);
      for (let k = 0; k < 2; k++) {
        await p.evaluate(([s2, chunk]) => window.__mockEmit("session:" + s2, { type: "data", chunk: "\x1b[2J\x1b[H" + chunk }), [sid, B250_USAGE]);
        await settle(p, 450);
      }
      await p.waitForSelector("[data-testid='usage-tui-card']", { timeout: 8000 }).catch(() => {});
      await mustSee(p, "[data-testid='usage-tui-card']", "the /usage card (2.1.303, breakdown rate-limited)");
      await mustSee(p, "[data-testid='usage-tui-limits']", "the limit bars");
      await mustSee(p, "[data-testid='usage-tui-retry']", "Retry (r)");
      await mustSeeText(p, "rate limited", "Claude Code's own unavailable line");
      const bars = await p.locator(".lc-usage-limit").count();
      if (bars !== 2) throw new Error(`b250-b3: expected the 2 limit bars, got ${bars}`);
      const seg = await p.locator("[data-testid='usage-tui-row']").count();
      if (seg !== 0) throw new Error(`b250-b3: a Day | Week control the screen does not offer (${seg})`);
    },
  });
}

// B585 (19) (QA C37, 2.1.329): /usage carries "What's contributing to your usage?" with its caveat
// and the "Session" heading last; /cost draws the Session block first. /usage dark wide, /cost light
// in a narrow window.
for (const [kind, file, theme, width] of [["usage", "usage-tui-ratelimited-2.1.329.txt", "dark", 1440], ["cost", "cost-tui-session-first-2.1.329.txt", "light", 760]]) {
  const screen = readFileSync(join(LAUNCHER, "src", "lib", "tui-fixtures", file), "utf8").split("\n---\n")[1].split("\n").join("\r\n");
  await step(`250-b585-${kind}-sections-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream([
        { type: "system", subtype: "init", session_id: sid, model: "claude-fable-5", tools: [], mcp_servers: [], plugins: [] },
      ], sid)(p);
      // The composer sent the command (local-slash-command.ts): the pane waits for the view.
      await p.evaluate(([s2, n]) => window.dispatchEvent(new CustomEvent("lc-fullscreen-sent", { detail: { sessionId: s2, name: n } })), [sid, kind]);
      for (let k = 0; k < 2; k++) {
        await p.evaluate(([s2, chunk]) => window.__mockEmit("session:" + s2, { type: "data", chunk: "\x1b[2J\x1b[H" + chunk }), [sid, screen]);
        await settle(p, 450);
      }
      await p.waitForSelector("[data-testid='usage-tui-card']", { timeout: 8000 }).catch(() => {});
      await mustSee(p, "[data-testid='usage-tui-stats-title']", "the Session heading");
      await mustSeeText(p, "What's contributing to your usage?", "Claude Code's own heading");
      await mustSeeText(p, "Scanning local sessions", "Claude Code's scanning line, under that heading");
      const text = await p.locator("[data-testid='usage-tui-card']").innerText();
      const first = text.indexOf("Session") < text.indexOf("Current week") ? "cost" : "usage";
      if (first !== kind) throw new Error(`b585-19: ${kind} shows its blocks in the other order: ${text}`);
    },
  });
}

// B278 P2 (cc-update 2.1.308): the full /usage (= /cost) report is taller than Claude Code's
// screen, so its `Esc to cancel` is below the fold and the last row is the period switch with a
// scroll arrow. Claude Code's real screen (tui-fixtures/usage-tui-full-2.1.308.txt) goes into the
// hidden terminal as in 250: the card comes, with the limit bars, Day | Week and the note that the
// report's bottom is cut. B280: and the "What's contributing" recommendation rows under the bars.
// Dark wide, light in a narrow window.
const B278_USAGE = readFileSync(join(LAUNCHER, "src", "lib", "tui-fixtures", "usage-tui-full-2.1.308.txt"), "utf8").split("\n---\n")[1].split("\n").join("\r\n");

for (const [theme, width] of [["dark", 1440], ["light", 760]]) {
  await step(`278-b278-usage-full-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream([
        { type: "system", subtype: "init", session_id: sid, model: "claude-fable-5", tools: [], mcp_servers: [], plugins: [] },
      ], sid)(p);
      for (let k = 0; k < 2; k++) {
        await p.evaluate(([s2, chunk]) => window.__mockEmit("session:" + s2, { type: "data", chunk: "\x1b[2J\x1b[H" + chunk }), [sid, B278_USAGE]);
        await settle(p, 450);
      }
      await p.waitForSelector("[data-testid='usage-tui-card']", { timeout: 8000 }).catch(() => {});
      await mustSee(p, "[data-testid='usage-tui-card']", "the /usage card (2.1.308, Esc hint below the screen)");
      await mustSee(p, "[data-testid='usage-tui-limits']", "the limit bars");
      await mustSee(p, "[data-testid='usage-tui-partial']", "the cut-bottom note");
      await mustSeeText(p, "end of this report is past the bottom", "the note names the cut bottom");
      const bars = await p.locator(".lc-usage-limit").count();
      if (bars !== 2) throw new Error(`b278: expected the 2 limit bars, got ${bars}`);
      const seg = await p.locator("[data-testid='usage-tui-row']").count();
      if (seg !== 2) throw new Error(`b278: expected Day | Week, got ${seg}`);
      // B280: the "What's contributing" recommendation rows, under Claude Code's own heading.
      await mustSee(p, "[data-testid='usage-tui-insights-title']", "the What's contributing heading");
      await mustSeeText(p, "subagents a cheaper model", "the first recommendation row");
      const recs = await p.locator(".lc-usage-insight").count();
      if (recs !== 5) throw new Error(`b280: expected the 5 recommendation rows, got ${recs}`);
      // B323 (C37): a read-only report is no question - no "question" word, no question glow.
      await mustNotAsk(p, "b323");
    },
  });
}

// B250 B7 (QA run 2026-10-19, CC 2.1.303): the /plugin card from 2.1.303's screen (a 4-digit count,
// the marketplace filter on one row, the previous command's answer rows above the overlay). Dark
// wide, light in a narrow window.
const B250_PLUGIN = readFileSync(join(LAUNCHER, "src", "lib", "tui-fixtures", "plugin-tui-2.1.303.txt"), "utf8").split("\n---\n")[1].split("\n").join("\r\n");

for (const [theme, width] of [["dark", 1440], ["light", 760]]) {
  await step(`251-b250-b7-plugin-card-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream([
        { type: "system", subtype: "init", session_id: sid, model: "claude-fable-5", tools: [], mcp_servers: [], plugins: [] },
      ], sid)(p);
      for (let k = 0; k < 2; k++) {
        await p.evaluate(([s2, chunk]) => window.__mockEmit("session:" + s2, { type: "data", chunk: "\x1b[2J\x1b[H" + chunk }), [sid, B250_PLUGIN]);
        await settle(p, 450);
      }
      await p.waitForSelector("[data-testid='plugin-tui-card']", { timeout: 8000 }).catch(() => {});
      await mustSee(p, "[data-testid='plugin-tui-card']", "the /plugin card (2.1.303)");
      const rows = await p.locator("[data-testid='plugin-tui-row']").count();
      if (rows !== 5) throw new Error(`b250-b7: expected the 5 plugin rows, got ${rows}`);
      await mustSeeText(p, "Discover plugins (1/3703)", "the screen's own heading");
      // B585 (13): the card commits through its rows; "Back (Esc)" is a quiet button, never honey.
      const back = await p.locator("[data-testid='plugin-tui-back']").getAttribute("class");
      if (!/is-quiet/.test(back ?? "")) throw new Error(`b585-13: Back (Esc) is not the quiet button (${back})`);
      // B324 (b): he opened /plugin himself - Claude Code is not asking him: no "question", no glow.
      await mustNotAsk(p, "b324");
    },
  });
}

// B585 (9) (QA C36, 2.1.329): while Claude Code loads the marketplace the card is up already, with
// its tabs and Claude Code's loading line (the shot is that frame; the loaded one is 251-b250-b7).
const B585_PLUGIN_LOADING = readFileSync(join(LAUNCHER, "src", "lib", "tui-fixtures", "plugin-tui-loading-2.1.329.txt"), "utf8").split("\n---\n")[1].split("\n").join("\r\n");
for (const [theme, width] of [["dark", 1440], ["light", 760]]) {
  await step(`251-b585-plugin-loading-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream([
        { type: "system", subtype: "init", session_id: sid, model: "claude-fable-5", tools: [], mcp_servers: [], plugins: [] },
      ], sid)(p);
      // The composer sent /plugin (local-slash-command.ts): the pane waits for the view.
      await p.evaluate((s2) => window.dispatchEvent(new CustomEvent("lc-fullscreen-sent", { detail: { sessionId: s2, name: "plugin" } })), sid);
      for (let k = 0; k < 2; k++) {
        await p.evaluate(([s2, chunk]) => window.__mockEmit("session:" + s2, { type: "data", chunk: "\x1b[2J\x1b[H" + chunk }), [sid, B585_PLUGIN_LOADING]);
        await settle(p, 450);
      }
      await p.waitForSelector("[data-testid='plugin-tui-card']", { timeout: 8000 }).catch(() => {});
      await mustSee(p, "[data-testid='plugin-tui-loading']", "the /plugin card while Claude Code loads (2.1.329)");
      await mustSeeText(p, "Loading plugins…", "Claude Code's own loading line");
    },
  });
}

// B324 review: a prompt drawn with the /plugin screen keeps the question (the poller flags the screen
// `asks`). The rows above the overlay carry a numbered menu under Windows' `>` caret.
const B324_PLUGIN_PROMPT = B250_PLUGIN.replace("● Unknown command: /notacommand", " > 1. Yes").replace("● Args from unknown skill: hello", "   2. No");
for (const [theme, width] of [["dark", 1440], ["light", 760]]) {
  await step(`251-b324-plugin-with-prompt-${theme}`, {
    theme,
    width,
    platform: "win",
    drive: async (p) => {
      await spawnAndStream([
        { type: "system", subtype: "init", session_id: sid, model: "claude-fable-5", tools: [], mcp_servers: [], plugins: [] },
      ], sid)(p);
      for (let k = 0; k < 2; k++) {
        await p.evaluate(([s2, chunk]) => window.__mockEmit("session:" + s2, { type: "data", chunk: "\x1b[2J\x1b[H" + chunk }), [sid, B324_PLUGIN_PROMPT]);
        await settle(p, 450);
      }
      await p.waitForSelector("[data-testid='plugin-tui-card']", { timeout: 8000 }).catch(() => {});
      await mustSee(p, "[data-testid='plugin-tui-card']", "the /plugin card");
      const got = await p.evaluate(() => {
        const pane = document.querySelector(".lc-grid > .lc-pane:not([data-minimized])");
        return { signal: pane?.querySelector("[data-testid='pane-signal']")?.textContent ?? null, why: pane?.getAttribute("data-attn-why") ?? null };
      });
      console.log(`    b324 prompt ${theme}: ${JSON.stringify(got)}`);
      if (!/^Question/.test(got.signal ?? "") || got.why !== "decision") throw new Error(`b324: a prompt drawn with /plugin lost its question: ${JSON.stringify(got)}`);
    },
  });
}

// B250 B7 (2.1.303): between the send and the card, Claude Code draws its own `Loading… (esc to
// interrupt)` row while the marketplace loads, under the previous command's answer. The pane says
// "Opening /plugin…" - no model-turn spinner, no stale reply.
const B250_LOADING = [
  "● Unknown command: /notacommand",
  "",
  "● Args from unknown skill: hello",
  "",
  "✻ Loading… (1s · esc to interrupt)",
  "",
].join("\r\n");

await step(`252-b250-b7-plugin-opening-dark`, {
  theme: "dark",
  width: 1440,
  drive: async (p) => {
    await spawnAndStream([
      { type: "system", subtype: "init", session_id: sid, model: "claude-fable-5", tools: [], mcp_servers: [], plugins: [] },
    ], sid)(p);
    await p.evaluate((s2) => window.dispatchEvent(new CustomEvent("lc-fullscreen-sent", { detail: { sessionId: s2, name: "plugin" } })), sid);
    for (let k = 0; k < 2; k++) {
      await p.evaluate(([s2, chunk]) => window.__mockEmit("session:" + s2, { type: "data", chunk: "\x1b[2J\x1b[H" + chunk }), [sid, B250_LOADING]);
      await settle(p, 450);
    }
    await mustSee(p, "[data-testid='fullscreen-opening']", "the Opening /plugin row");
    const stale = await p.evaluate(() => (document.querySelector("[data-testid='transcript']")?.textContent ?? "").split("Args from unknown skill").length - 1);
    if (stale > 0) throw new Error(`b250-b7: the previous command's answer is shown as the reply (${stale}x)`);
  },
});

// B37 (owner report): a multi-select question's "Type something" row takes the owner's own text in
// the card (measured on 2.1.285: an inline field, not only ctrl+g). Claude Code's real screen goes
// into the hidden terminal; the row is clicked and text typed. Both themes, the light one narrow.
const B37_SCREEN = readFileSync(join(LAUNCHER, "src", "lib", "tui-fixtures", "auq-ms-type-something-2.1.285.txt"), "utf8").split("\n---\n")[1].split("\n").join("\r\n");

for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`97-b37-multiselect-own-text-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream([
        { type: "system", subtype: "init", session_id: sid, model: "claude-fable-5", tools: ["AskUserQuestion"], mcp_servers: [], plugins: [] },
      ], sid)(p);
      for (let k = 0; k < 2; k++) {
        await p.evaluate(([s2, chunk]) => window.__mockEmit("session:" + s2, { type: "data", chunk: "\x1b[2J\x1b[H" + chunk }), [sid, B37_SCREEN]);
        await settle(p, 450);
      }
      await p.waitForSelector("[data-testid='pty-auq-option']", { timeout: 8000 }).catch(() => {});
      // R49 layout A: the own-answer field is on screen without a click.
      await mustSee(p, "[data-testid='pty-auq-card'] input[aria-label='Your own answer']", "the own-answer field on a multi-select question");
      await p.locator("[data-testid='pty-auq-card'] input[aria-label='Your own answer']").fill("Mango, and a pear if there is one");
      if (await p.getByText(/external editor/).count()) throw new Error("b37: the old ctrl+g hint is still drawn");
      // B236 F8 (owner 2026-10-19): a commit button drawn inside a pane is the neutral primary; honey
      // stays in floating dialogs. B585 (13): exactly one such button (Submit); "Add" is quiet.
      const commit = await p.evaluate(() => {
        const s = document.createElement("span");
        s.style.color = "var(--fg-primary)";
        document.querySelector("[data-testid='pty-auq-card']")?.appendChild(s);
        const primary = getComputedStyle(s).color;
        s.remove();
        return [...document.querySelectorAll("[data-testid='pty-auq-card'] .lc-ask-btn")].map((b) => ({ text: b.textContent, bg: getComputedStyle(b).backgroundColor, img: getComputedStyle(b).backgroundImage, primary }));
      });
      const neutral = commit.filter((c) => c.bg === c.primary && c.img === "none");
      if (neutral.length !== 1 || neutral[0].text !== "Submit" || commit.some((c) => /gradient/.test(c.img))) throw new Error(`b585-13: the card's commit buttons: ${JSON.stringify(commit)}`);
    },
  });
}

// B36 (owner report): a linked PDF opened the drawer's text editor and printed a UTF-8 error. The
// PDF now opens in a frame (the webview's PDF viewer; headless Chromium draws it blank), any other
// binary is described with its type and size. Clicked from a real message link; both themes.
const B36_PDF_B64 = "JVBERi0xLjQKMSAwIG9iajw8L1R5cGUvQ2F0YWxvZy9QYWdlcyAyIDAgUj4+ZW5kb2JqCjIgMCBvYmo8PC9UeXBlL1BhZ2VzL0tpZHNbMyAwIFJdL0NvdW50IDE+PmVuZG9iagozIDAgb2JqPDwvVHlwZS9QYWdlL1BhcmVudCAyIDAgUi9NZWRpYUJveFswIDAgMjAwIDIwMF0+PmVuZG9iagp0cmFpbGVyPDwvUm9vdCAxIDAgUj4+CiUlRU9G";

const B36_INIT = `window.__mockFilePreview = {
  "docs/spec.pdf": { contents: "", path: "C:/mock/alpha/docs/spec.pdf", root: "session cwd", binary: { size: 48213, mime: "application/pdf" } },
  "out/build.zip": { contents: "", path: "C:/mock/alpha/out/build.zip", root: "session cwd", binary: { size: 2512384, mime: "application/zip" } }
};
window.__mockFileBase64 = { mime: "application/pdf", data: "${B36_PDF_B64}", path: "C:/mock/alpha/docs/spec.pdf", root: "session cwd" };`;

const b36Convo = [
  { type: "system", subtype: "init", session_id: sid, model: "claude-fable-5", tools: ["Bash", "Read"], mcp_servers: [], plugins: [] },
  { type: "assistant", message: { id: "b36_1", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "The spec is in `docs/spec.pdf` and the bundle is `out/build.zip`." }] } },
  { type: "result", result: "done", total_cost_usd: 0.0, duration_ms: 3200, session_id: sid, usage: { input_tokens: 900, output_tokens: 40 } },
];

for (const [file, theme] of [["docs/spec.pdf", "dark"], ["docs/spec.pdf", "light"], ["out/build.zip", "dark"], ["out/build.zip", "light"]]) {
  const kind = file.endsWith(".pdf") ? "pdf" : "zip";
  await step(`91-b36-binary-drawer-${kind}-${theme}`, {
    theme,
    extraInit: B36_INIT,
    drive: async (p) => {
      await spawnAndStream(b36Convo, sid)(p);
      await p.locator("code[role='link']", { hasText: file }).first().click();
      await settle(p, 700);
      await mustSee(p, kind === "pdf" ? "[data-testid='file-drawer-pdf']" : "[data-testid='file-drawer-binary']", `the ${kind} view`);
      const bad = await p.evaluate(() => /UTF-8/.test(document.body.innerText) || !!document.querySelector(".cm-editor"));
      if (bad) throw new Error("b36: the binary file reached the text editor or its UTF-8 error");
    },
  });
}

// B60 (owner request 2026-10-05): a linked mp4 plays in the file drawer, next to the pane, with the
// player's own controls (headless Chromium has no H.264, so the frame stays black - the layout and
// the controls are what this state shows). Both themes, the light one narrow.
const B60_INIT = `window.__mockFilePreview = {
  "footage/c01/take_preview.mp4": { contents: "", path: "C:/mock/alpha/footage/c01/take_preview.mp4", root: "agent root", binary: { size: 2936012, mime: "video/mp4" } }
};
window.__mockFileBase64 = { mime: "video/mp4", data: "AAAAGGZ0eXBpc29tAAACAGlzb21pc28y", path: "C:/mock/alpha/footage/c01/take_preview.mp4", root: "agent root" };`;

const b60Convo = [
  { type: "system", subtype: "init", session_id: sid, model: "claude-fable-5", tools: ["Bash", "Read"], mcp_servers: [], plugins: [] },
  { type: "assistant", message: { id: "b60_1", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "## Editor: first take\n\nPreview: `footage/c01/take_preview.mp4` (8.5 s, 1080×1920).\n\nWhat it shows:\n\n- the spin fills the board with 12 tiles;" }] } },
  { type: "result", result: "done", total_cost_usd: 0.0, duration_ms: 3200, session_id: sid, usage: { input_tokens: 900, output_tokens: 40 } },
];

for (const [theme, width] of [["dark", 1440], ["light", 1000]]) {
  await step(`120-b60-video-in-drawer-${theme}`, {
    theme,
    width,
    extraInit: B60_INIT,
    drive: async (p) => {
      await spawnAndStream(b60Convo, sid)(p);
      await p.locator("code[role='link']", { hasText: "footage/c01/take_preview.mp4" }).first().click();
      await settle(p, 900);
      await mustSee(p, "[data-testid='file-drawer-video']", "the video player");
      if (!(await p.locator("[data-testid='file-drawer-video']").evaluate((v) => v.controls))) throw new Error("b60: the player has no controls");
      if (await p.locator("[data-testid='file-drawer-binary']").count()) throw new Error("b60: the 'not a text file' notice is still drawn");
    },
  });
}

// B155: below 1200 px the sidebar unpins itself, so a 1000 px window now gives the pane ~988 px - a
// wide pane, which correctly keeps the column. The overlay case needs a narrow PANE (the rule is the
// pane's width, sidePanelMode, unchanged): an 860 px window -> a ~848 px pane, under the repo
// stack's 880 px line.
for (const [theme, width, kind] of [["dark", 1440, "column"], ["light", 860, "overlay"], ["dark", 1100, "none"]]) {
  await step(`121-b61-repo-view-${kind}-${theme}`, {
    theme,
    width,
    extraInit: B61_REPO(kind === "none" ? "not a git repository" : null),
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 8), sid)(p);
      await p.waitForSelector("[data-testid='statusline-branch']", { timeout: 8000 }).catch(() => {});
      await mustSee(p, "[data-testid='statusline-branch']", "the bar's branch field (the way in)");
      await p.locator("[data-testid='statusline-branch']").first().click();
      await settle(p, 600);
      if (kind === "none") {
        await mustSee(p, "[data-testid='repo-none']", "the 'no repository' line");
        return;
      }
      await mustSee(p, "[data-testid='repo-widget']", "the repo view");
      const mode = await p.locator("[data-testid='side-stack']").first().getAttribute("data-mode");
      if (mode !== kind) throw new Error(`b61: the repo stack is "${mode}", expected "${kind}" at ${width} px`);
      const branch = await p.locator("[data-testid='repo-branch']").innerText();
      if (!/2 commits not pushed to origin\/main/.test(branch)) throw new Error(`b61: branch line "${branch}"`);
      await p.locator("[data-testid='repo-change']").first().click();
      await settle(p, 500);
      await mustSee(p, "[data-testid='repo-diff'] [data-testid='nc-diff']", "the changed file's diff");
      if (kind === "column") {
        await p.locator("[data-testid='repo-commit']").first().click();
        await settle(p, 500);
        await mustSeeText(p, "auq-driver.ts", "the opened commit's files");
      }
      if ((await p.locator("[data-testid='repo-unpushed']").count()) !== 2) throw new Error("b61: the two unpushed commits are not marked");
    },
  });
}
