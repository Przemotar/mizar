// Gate states: B633 (his pick 2026-11-24, variant 1; the ratified mock, pane 800 px) -
// "Rewind to here" on his message. The conversation is the mock's (mock project alpha, six turns:
// edits, a shell rm, a turn with no file change).
//  - 633-rewind-hover-*: the action beside his third message while it is hovered (the mock's Hover).
//  - 633-rewind-confirm-*: its card in place under that message, Both chosen: four turns leave,
//    the file changes after it named, the shell rm named as not undone, his words to the composer;
//    the rows that would go dimmed. 2 picks Code: nothing dims and the conversation stays.
//  - 633-rewind-after-*: the rewind reported done (the drive itself runs on real Claude Code in QA
//    C49; Chromium has no PTY): the rows from his message gone, the line saying what happened, his
//    words back in the composer.
import { step, spawnAndStream, settle } from "../harness.mjs";
import { mustSee } from "../helpers.mjs";

const sid = "mock-sess-1";
const fail = (what, data) => {
  throw new Error(`b633: ${what}: ${JSON.stringify(data)}`);
};

let n = 0;
const tool = (name, input, result) => {
  n++;
  return [
    { type: "assistant", message: { id: `rw_t${n}`, role: "assistant", model: "claude-fable-5", content: [{ type: "tool_use", id: `rw_tu${n}`, name, input }] } },
    { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: `rw_tu${n}`, content: result }] } },
  ];
};
const turn = (user, tools, reply) => [
  { type: "user", origin: { kind: "human" }, message: { role: "user", content: user } },
  ...tools.flat(),
  { type: "assistant", message: { id: `rw_r${++n}`, role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: reply }] } },
  { type: "result", result: "done", total_cost_usd: 0, duration_ms: 3200, session_id: sid, usage: { input_tokens: 1200, output_tokens: 90 } },
];
const P = "/mock/alpha";
const REWIND_CONVO = [
  { type: "system", subtype: "init", session_id: sid, model: "claude-fable-5", tools: ["Bash", "Read", "Edit", "Write"], mcp_servers: [], plugins: [] },
  ...turn("Add a --dry-run flag to the sync command. It should print what would change and touch nothing.",
    [tool("Read", { file_path: `${P}/src/cli.ts` }, "84 lines"), tool("Edit", { file_path: `${P}/src/cli.ts`, old_string: "a", new_string: "b" }, "ok"), tool("Edit", { file_path: `${P}/src/sync.ts`, old_string: "a", new_string: "b" }, "ok")],
    "Added `--dry-run`. `sync()` now takes a `plan` mode that collects the operations instead of running them."),
  ...turn("Tests for it too, in the existing sync.test.ts",
    [tool("Edit", { file_path: `${P}/test/sync.test.ts`, old_string: "a", new_string: "b" }, "ok"), tool("Bash", { command: "pnpm vitest run test/sync.test.ts" }, "12 passed")],
    "Three new cases: nothing changes on disk, the printed list matches the plan, and the exit code stays 0."),
  ...turn("Rename the flag to --plan and print a table of the changes instead of a list",
    [tool("Edit", { file_path: `${P}/src/cli.ts`, old_string: "a", new_string: "b" }, "ok"), tool("Write", { file_path: `${P}/src/format.ts`, content: "x" }, "ok"), tool("Edit", { file_path: `${P}/src/sync.ts`, old_string: "a", new_string: "b" }, "ok")],
    "Renamed to `--plan` and added `formatPlanTable()` in a new `src/format.ts`."),
  ...turn("The table is too wide on narrow terminals, wrap the path column",
    [tool("Edit", { file_path: `${P}/src/format.ts`, old_string: "a", new_string: "b" }, "ok")],
    "The path column now wraps at the terminal width minus the other two columns."),
  ...turn("Hmm, drop the table after all. Back to the list, but keep --plan",
    [tool("Edit", { file_path: `${P}/src/cli.ts`, old_string: "a", new_string: "b" }, "ok"), tool("Bash", { command: "rm src/format.ts" }, "")],
    "Back to the plain list; `src/format.ts` removed."),
  ...turn("Update the README section for --plan",
    [tool("Edit", { file_path: `${P}/README.md`, old_string: "a", new_string: "b" }, "ok")],
    "README § Sync now documents `--plan` with an example of the output."),
];
const TARGET = "Rename the flag to --plan";

const targetRow = (p) => p.locator("[data-testid='rewind-row']", { hasText: TARGET }).first();
const openAt = async (p) => {
  await spawnAndStream(REWIND_CONVO, sid)(p);
  await settle(p, 400);
  const row = targetRow(p);
  await row.scrollIntoViewIfNeeded();
  // the pointer on its way to the action: over the row left of the bubble, where the chip sits
  await row.hover({ position: { x: 40, y: 12 } });
  await settle(p, 250);
  return row;
};
const cardState = (p) =>
  p.evaluate(() => {
    const c = document.querySelector("[data-testid='rewind-card']");
    return {
      card: Boolean(c),
      checked: c?.querySelector("[aria-checked='true']")?.getAttribute("data-testid") ?? null,
      loss: [...(c?.querySelectorAll("[data-testid='rewind-loss'] li") ?? [])].map((l) => l.textContent.replace(/\s+/g, " ").trim()),
      gone: document.querySelectorAll("[data-testid='rewind-gone']").length,
      go: c?.querySelector("[data-testid='rewind-go']")?.textContent ?? null,
      focus: document.activeElement === c,
      overflow: c ? c.scrollWidth - c.clientWidth : -1,
    };
  });

for (const [theme, width] of [["dark", 1080], ["light", 1080], ["dark", 760]]) {
  const tag = `${theme}${width < 1000 ? "-narrow" : ""}`;
  await step(`633-rewind-hover-${tag}`, {
    theme,
    width,
    height: 949,
    drive: async (p) => {
      const row = await openAt(p);
      const chip = row.locator("[data-testid='rewind-chip']");
      const op = await chip.evaluate((el) => getComputedStyle(el).opacity);
      const rows = await p.locator("[data-testid='rewind-row']").count();
      console.log(`    b633 hover ${tag}: chip opacity ${op}, ${rows} rewindable rows`);
      if (Number(op) < 0.99) fail("the action is not shown on hover", { op });
      if (rows !== 6) fail("not every message of his offers the rewind", { rows });
    },
  });
  await step(`633-rewind-confirm-${tag}`, {
    theme,
    width,
    height: 949,
    drive: async (p) => {
      const row = await openAt(p);
      await row.locator("[data-testid='rewind-chip']").click();
      await mustSee(p, "[data-testid='rewind-card']", "the rewind card under his message");
      await settle(p, 350);
      const g = await cardState(p);
      console.log(`    b633 confirm ${tag}: ${JSON.stringify(g)}`);
      if (g.checked !== "rewind-opt-both") fail("Both is not the default with file changes after it", g);
      if (!/^−\s*4 turns leave the conversation/.test(g.loss[0] ?? "")) fail("the turns that leave", g.loss);
      if (!/^−\s*6 file changes in 4 files undone/.test(g.loss[1] ?? "")) fail("the file changes undone", g.loss);
      if (!/1 shell command is not undone by Claude Code: rm src\/format\.ts/.test(g.loss[2] ?? "")) fail("the shell command it does not undo", g.loss);
      if (!/goes back into the composer/.test(g.loss[3] ?? "")) fail("his words back to the composer", g.loss);
      if (g.gone < 4) fail("the rows that would go are not dimmed", g);
      if (!g.focus) fail("the card does not take the keys", g);
      if (g.overflow > 0) fail("the card runs past its width", g);
      if (width < 1000) return; // the shot: the card at a narrow window
      if (theme === "light") {
        // 2 = Code: the conversation stays, nothing dims
        await p.keyboard.press("2");
        await settle(p, 250);
        const c = await cardState(p);
        console.log(`    b633 code ${tag}: ${JSON.stringify(c)}`);
        if (c.checked !== "rewind-opt-code" || c.gone !== 0 || !/The conversation stays/.test(c.loss[0] ?? "")) fail("2 did not choose Code", c);
        return;
      }
    },
  });
  if (width < 1000) continue;
  await step(`633-rewind-after-${tag}`, {
    theme,
    width,
    height: 949,
    drive: async (p) => {
      const row = await openAt(p);
      await row.locator("[data-testid='rewind-chip']").click();
      await mustSee(p, "[data-testid='rewind-card']", "the rewind card");
      // what lib/rewind-run.ts announces once Claude Code's /rewind went through
      await p.evaluate(([s, words]) => {
        const msgId = document.querySelector("[data-testid=rewind-row].is-target")?.getAttribute("data-msg-id") ?? null;
        window.dispatchEvent(new CustomEvent("lc-rewind-done", { detail: { sessionId: s, msgId, choice: "both", back: words, words } }));
      }, [sid, "Rename the flag to --plan and print a table of the changes instead of a list"]);
      await settle(p, 600);
      const g = await p.evaluate(() => ({
        texts: [...document.querySelectorAll(".lc-user-msg")].map((e) => e.textContent.trim().slice(0, 30)),
        note: [...document.querySelectorAll("[data-testid='transcript'] *")].map((e) => e.textContent).find((t) => /^Rewound to /.test(t ?? "")) ?? null,
        box: document.querySelector("[data-testid='composer']")?.value ?? null,
      }));
      console.log(`    b633 after ${tag}: ${JSON.stringify(g)}`);
      if (g.texts.length !== 2) fail("the rows from his message are still there", g.texts);
      if (!/code restored/.test(g.note ?? "")) fail("no line says what was rewound", g);
      if (!/^Rename the flag to --plan/.test(g.box ?? "")) fail("his words are not back in the composer", g);
    },
  });
}
