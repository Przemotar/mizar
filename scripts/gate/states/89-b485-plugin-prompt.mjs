// Gate state: B485 (owner 2026-11-08: "how does this command expansion work - should it not be shown
// and rendered nicer?"; the maintainer's pick: as recommended). A plugin's prompt is the plugin's card - signed,
// Claude Code's prefix dropped, a long one folded with "show all" - between his bubble and the reply,
// never the COMMAND EXPANSION strip. Dark Windows wide, light Mac narrow.
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { mustSeeText } from "../helpers.mjs";

const stream = (p, events) =>
  p.evaluate(([s2, ls]) => { for (const l of ls) window.__mockEmit("claude-stream:" + s2, { type: "stdout", line: l }); }, [sid, events.map((e) => JSON.stringify(e))]);
const paneText = (p) => p.evaluate(() => document.querySelector(".lc-pane")?.textContent ?? "");

const LONG =
  "The gamma plugin sent a message:\nThe next task is 7 of 26: close the gaps the quality judge found in tasks 3, 4 and 5. " +
  "(1) all screens (dark): no screen in dark is captured, so the dark theme is unjudged. " +
  "(2) tokens (light): `--amber` on `--amber-c` is 3.79:1 at 12 px, under 4.5. ".repeat(6);
// B486: the plugin's start notices (level "notice", "<plugin>: ...") - one card signed by the plugin.
const NOTICES = [
  "gamma: last end 2026-11-08 09:38: saved commits fc09695a..37349114 on master, pushed to origin",
  "gamma: 1. **Go: start the run** (19 tasks in three stages from the agreement; the first slice is the motion bar, the second a prototype of the whole app)",
  "gamma: 2. **Waiting since 03.11: two questions about the owner channel** (closing a card over HTTP, the dry_run shape)",
  "gamma: or tell me what you want",
].map((content) => ({ type: "system", subtype: "informational", level: "notice", content }));
// B487: what the start hooks put into the model's context - one quiet folded row.
const START_HOOKS = [
  { type: "attachment", attachment: { type: "hook_success", hookEvent: "SessionStart", hookName: "SessionStart:startup", content: "Windows + Git Bash traps:\n1. Code with backslashes or quotes: write it to a file first.\n2. Absolute paths, no cd chains.", chars: 3100 } },
  { type: "attachment", attachment: { type: "hook_success", hookEvent: "SessionStart", hookName: "SessionStart:startup", content: "The agents of this machine: alpha (portfolio), beta (notes), gamma (this plugin's runs).", chars: 88 } },
];
const EVENTS = [
  ...START_HOOKS,
  ...NOTICES,
  { type: "user", origin: { kind: "plugin", name: "gamma" }, message: { role: "user", content: "The gamma plugin sent a message:\nGo on with task 4; if you asked something, take the default and record it." } },
  { type: "assistant", message: { id: "b485-a1", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "Task 4 goes on with the default." }] } },
  { type: "result", result: "done", duration_ms: 4200, session_id: sid },
  { type: "user", origin: { kind: "plugin", name: "gamma" }, message: { role: "user", content: LONG } },
  { type: "assistant", message: { id: "b485-a2", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "Starting task 7." }] } },
];

for (const [theme, platform, width] of [["dark", "win", 1440], ["light", "mac", 760]]) {
  await step(`485-plugin-prompt-${platform}-${theme}`, {
    theme, platform, width,
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await settle(p, 300);
      await stream(p, EVENTS);
      await settle(p, 900);
      await mustSeeText(p, "From the gamma plugin", "the plugin's sign");
      await mustSeeText(p, "Starting task 7.", "the reply after the long prompt");
      const text = await paneText(p);
      if (/command expansion/i.test(text)) throw new Error("b485: a plugin prompt still wears COMMAND EXPANSION");
      if (text.includes("plugin sent a message")) throw new Error("b485: Claude Code's prefix is still drawn");
      // B486: the four notices are one card signed by the plugin, none under Claude Code's sign
      const cards = await p.locator("[data-testid='plugin-notice']").count();
      if (cards !== 1) throw new Error(`b486: expected one plugin notice card, got ${cards}`);
      const lines = await p.locator("[data-testid='plugin-notice-line']").count();
      if (lines !== 4) throw new Error(`b486: expected 4 notice lines in the card, got ${lines}`);
      if (/ℹ Claude Code: gamma/.test(text)) throw new Error("b486: a plugin notice still reads as Claude Code's");
      // B487: one folded start-hooks row, opened on its toggle
      await mustSeeText(p, "Start hooks added context · 2", "the start hooks row");
      if ((await p.locator("[data-testid='start-hook']").count()) !== 0) throw new Error("b487: the start hooks row is not folded");
      await p.locator("[data-testid='start-hooks-toggle']").click();
      await settle(p, 300);
      if ((await p.locator("[data-testid='start-hook']").count()) !== 2) throw new Error("b487: the opened row does not show both hooks");
      const toggles = await p.locator("[data-testid='plugin-prompt-toggle']").count();
      if (toggles !== 1) throw new Error(`b485: expected one fold toggle (the long prompt), got ${toggles}`);
    },
  });
}
