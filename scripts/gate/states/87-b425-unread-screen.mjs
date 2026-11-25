// Gate states: B425 (owner 2026-11-02) - a Claude Code newer than the tested one degrades gently.
// The installed version (9.9.999) is newer than the manifest's; Claude Code draws a permission
// prompt the readers do not know (one option, a reworded footer), so no card comes. The pane's
// footer carries one quiet note with "Show terminal", the version banner above the panes.
//
//   87-b425-note-*       the note in the pane, under the conversation (dark Windows wide, light Mac
//                        narrow: a 760 px window); gone once the input box is back
//   87-b425-baseline-*   the same screen on the tested version: no note (logged only)
//   87-b425-two-panes-*  two panes side by side, the note in the left one only
//   87-b425-unreadable-card-*  the unknown-menu card (any version) with its Show terminal button
//   87-b440-asks-*       B440 (the maintainer's pick 2026-11-02): with the note up the pane reads "question" and
//                        is warm, and the input box is locked with "answer in the terminal" and a Show
//                        terminal button (dark Windows wide, light Mac narrow)
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { LAUNCHER } from "../env.mjs";
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, spawnAgent, settle } from "../harness.mjs";
import { mustSee } from "../helpers.mjs";

const RULE = "─".repeat(90);
const DASH = "╌".repeat(90);
/** A permission prompt as a later release might draw it: one option left, a footer no reader keys on. */
const FUTURE_PROMPT = [
  "● I'll write the note.",
  "",
  RULE,
  " Bash command",
  " Write \"probe\" to probe-note.txt",
  DASH,
  " echo probe > probe-note.txt",
  DASH,
  " Do you want to proceed?",
  " ❯ 1. Yes",
  "",
  " Press Enter to pick · Esc to dismiss",
];

/** The prompt gone: Claude Code's idle input box. */
const IDLE = ["● Done.", "", RULE, "❯ ", RULE, "  ? for shortcuts"];

const showScreen = async (p, sess, rows) => {
  for (let k = 0; k < 3; k++) {
    await p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sess, "\x1b[2J\x1b[H" + rows.join("\r\n")]);
    await settle(p, 700);
  }
};
const NEWER = `window.__mockLiveCatalog = { ccVersion: "9.9.999", catalog: null, error: null };`;
/** The tested version: the manifest's (`src/generated/cc-capabilities.<v>.json`). */
const TESTED = readdirSync(join(LAUNCHER, "src", "generated"))
  .map((f) => /^cc-capabilities\.(\d+\.\d+\.\d+)\.json$/.exec(f)?.[1])
  .find(Boolean);
const AT_TESTED = `window.__mockLiveCatalog = { ccVersion: "${TESTED}", catalog: null, error: null };`;

/** The note sits inside its pane, its button whole, and no card claims the screen. */
const noteFits = async (p, tag) => {
  const g = await p.evaluate(() => {
    const note = document.querySelector("[data-testid='unread-screen-note']");
    const btn = document.querySelector("[data-testid='unread-screen-show-terminal']");
    const pane = note?.closest(".lc-pane");
    const r = (el) => { const b = el.getBoundingClientRect(); return { l: Math.round(b.left), r: Math.round(b.right), t: Math.round(b.top), b: Math.round(b.bottom) }; };
    return {
      notes: document.querySelectorAll("[data-testid='unread-screen-note']").length,
      note: note ? r(note) : null,
      btn: btn ? r(btn) : null,
      pane: pane ? r(pane) : null,
      card: document.querySelectorAll("[data-testid='pty-auq-unreadable'], .lc-auq-card").length,
      text: note?.textContent ?? "",
    };
  });
  console.log(`    b425 ${tag}: ${JSON.stringify(g)}`);
  if (g.notes !== 1) throw new Error(`b425 ${tag}: ${g.notes} notes`);
  if (!g.text.includes("9.9.999")) throw new Error(`b425 ${tag}: the note does not name the installed version`);
  if (!g.pane || g.note.l < g.pane.l || g.note.r > g.pane.r) throw new Error(`b425 ${tag}: the note runs out of its pane: ${JSON.stringify(g)}`);
  if (!g.btn || g.btn.r > g.pane.r || g.btn.r - g.btn.l < 60) throw new Error(`b425 ${tag}: the Show terminal button is cut: ${JSON.stringify(g)}`);
  if (g.card) throw new Error(`b425 ${tag}: a card claimed the screen`);
};

for (const [theme, width, platform] of [["dark", 1440, "win"], ["light", 760, "mac"]]) {
  await step(`87-b425-note-${theme}`, {
    theme,
    width,
    platform,
    extraInit: NEWER,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await showScreen(p, sid, FUTURE_PROMPT);
      await mustSee(p, "[data-testid='unread-screen-note']", "the unread-screen note");
      await noteFits(p, theme);
      // The prompt answered in the terminal: the input box is back, the note goes. The shot is
      // taken with the note up (the screen drawn again).
      await showScreen(p, sid, IDLE);
      const left = await p.locator("[data-testid='unread-screen-note']").count();
      if (left !== 0) throw new Error(`b425 ${theme}: the note stayed after the prompt went (${left})`);
      await showScreen(p, sid, FUTURE_PROMPT);
      await mustSee(p, "[data-testid='unread-screen-note']", "the unread-screen note, back with the prompt");
    },
  });
}

await step("87-b425-baseline-dark", {
  theme: "dark",
  width: 1100,
  extraInit: AT_TESTED,
  drive: async (p) => {
    await spawnAndStream(convo.slice(0, 4), sid)(p);
    await showScreen(p, sid, FUTURE_PROMPT);
    const n = await p.locator("[data-testid='unread-screen-note']").count();
    if (n !== 0) throw new Error("b425 baseline: a note on the tested version (it must only be logged)");
  },
});

await step("87-b425-two-panes-light", {
  theme: "light",
  width: 1280,
  extraInit: NEWER,
  drive: async (p) => {
    await spawnAndStream(convo.slice(0, 4), sid)(p);
    await spawnAgent(p, "beta");
    await settle(p, 600);
    await showScreen(p, sid, FUTURE_PROMPT);
    await mustSee(p, "[data-testid='unread-screen-note']", "the unread-screen note");
    await noteFits(p, "two-panes");
  },
});

// The unknown-menu card (s842 obs 28, any version: two numbered rows and a hint, no reader takes
// them) now carries the same one-click way out. The screen: a review step whose option row a half
// repaint smeared into its footer (menu-frame-settle.s842.test.ts, the question row kept whole).
const SMEARED = [
  "←  ☒ Fruit  ☒ Colour  ✔ Submit  →",
  "",
  "Review your answers",
  "",
  " ● Pick a fruit",
  "   → Apple",
  " ● Pick a colour",
  "   → Red",
  "─",
  "Ready to submit your answers?",
  "",
  "❯n1.rSubmitlanswersab/Arrow keys to navigate · Esc to cancel",
  "  2. Cancel",
];
for (const [theme, width] of [["dark", 1440], ["light", 760]]) {
  await step(`87-b425-unreadable-card-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await showScreen(p, sid, SMEARED);
      // the card waits out the 1200 ms transcript hold after a settled frame; under load the three
      // repaints (2.1 s) were sometimes not enough (flaked in the release gate 2026-11-20)
      await p.waitForSelector("[data-testid='pty-auq-unreadable']", { timeout: 6000 }).catch(() => {});
      await mustSee(p, "[data-testid='pty-auq-unreadable']", "the unknown-menu card");
      await mustSee(p, "[data-testid='pty-auq-show-terminal']", "its Show terminal button");
      if (await p.locator("[data-testid='unread-screen-note']").count()) throw new Error("b425: the note is up beside a card");
    },
  });
}

// B440: the note lights the "needs you" state; the box is locked and points at the terminal.
for (const [theme, width, platform] of [["dark", 1440, "win"], ["light", 760, "mac"]]) {
  await step(`87-b440-asks-${theme}`, {
    theme,
    width,
    platform,
    extraInit: NEWER,
    drive: async (p) => {
      await spawnAndStream(convo.slice(0, 4), sid)(p);
      await showScreen(p, sid, FUTURE_PROMPT);
      await mustSee(p, "[data-testid='unread-screen-note']", "the unread-screen note");
      await mustSee(p, "[data-testid='question-lock-show-terminal']", "the lock's Show terminal button");
      const g = await p.evaluate(() => {
        const pane = document.querySelector(".lc-pane");
        const hint = pane?.querySelector("[data-testid='question-lock-hint']");
        const btn = pane?.querySelector("[data-testid='question-lock-show-terminal']");
        const b = (el) => el.getBoundingClientRect();
        return {
          attn: pane?.getAttribute("data-attn"),
          why: pane?.getAttribute("data-attn-why"),
          hint: hint?.textContent ?? "",
          composer: pane?.querySelectorAll("[data-testid='composer']").length ?? -1,
          btnR: btn ? Math.round(b(btn).right) : 0,
          paneR: pane ? Math.round(b(pane).right) : 0,
        };
      });
      console.log(`    b440 ${theme}: ${JSON.stringify(g)}`);
      if (g.attn !== "needs-you" || g.why !== "decision") throw new Error(`b440 ${theme}: the pane does not ask: ${JSON.stringify(g)}`);
      if (!/Answer in the terminal/.test(g.hint)) throw new Error(`b440 ${theme}: the lock does not point at the terminal: ${g.hint}`);
      if (g.composer !== 0) throw new Error(`b440 ${theme}: a box still takes text under the unread prompt`);
      if (!g.btnR || g.btnR > g.paneR) throw new Error(`b440 ${theme}: the button runs out of the pane: ${JSON.stringify(g)}`);
      // The prompt answered in the terminal: the box comes back.
      await showScreen(p, sid, IDLE);
      await mustSee(p, ".lc-pane [data-testid='composer']", "the input box, back");
      await showScreen(p, sid, FUTURE_PROMPT);
      await mustSee(p, "[data-testid='question-lock-show-terminal']", "the lock, back with the prompt");
    },
  });
}
