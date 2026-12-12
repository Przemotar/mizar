// Gate states B856 (QA run on real Claude Code 2.1.332): two rows that said what Claude Code was no
// longer, or not yet, doing.
//   a (C07 / C09) a question answered on the screen kept "Waiting for your answer - the question is
//     in the card below the conversation." with no card below until the turn ended (its tool_result
//     lands only then); the row now says "Answered" as the card goes.
//   b (C53) a WebSearch waiting for permission read "Searching the web ..." beside the card asking
//     "Do you want to proceed?"; it now reads "Waiting for approval: search the web ...", as a Bash
//     call in the same place does.
import { sid } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { mustSeeText } from "../helpers.mjs";

const RULE = "─".repeat(40);
const DASH = "╌".repeat(40);
const screen = (rows) => "\x1b[2J\x1b[H" + rows.join("\r\n");
const paint = (p, rows) => p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, screen(rows)]);

// ---------------------------------------------------------------- a: the answered question (C07)
const ASK = 'Call the AskUserQuestion tool exactly once with ONE question: question "Which fruit?", header "Fruit". After the answer, reply with the chosen fruit only.';
const initA = { type: "system", subtype: "init", session_id: sid, model: "claude-haiku-5-5", tools: ["AskUserQuestion"], mcp_servers: [], plugins: [] };
const QUESTION_INPUT = { questions: [{ question: "Which fruit?", header: "Fruit", multiSelect: false, options: [{ label: "Apple", description: "red" }, { label: "Pear", description: "green" }] }] };
const TURN_A = [
  initA,
  { type: "user", origin: { kind: "human" }, message: { role: "user", content: ASK } },
  { type: "assistant", message: { id: "msg_b856a", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "tool_use", id: "tu_b856a", name: "AskUserQuestion", input: QUESTION_INPUT }] } },
];
// Claude Code 2.1.332's own screens, C07 steps 02 and 04.
const QUESTION = [
  `❯ ${ASK}`,
  "",
  RULE,
  " ☐ Fruit",
  "",
  "Which fruit?",
  "",
  "❯ 1. Apple",
  "     red",
  "  2. Pear",
  "     green",
  "  3. Type something.",
  RULE,
  "  4. Chat about this",
  "",
  "Enter to select · ↑/↓ to navigate · Esc to cancel",
];
const ANSWERED = [
  `❯ ${ASK}`,
  "",
  "● Answered Claude's questions:",
  "  ⎿  · Which fruit? → Pear",
  "",
  "* Kerfuffling… (3s · ↓ 123 tokens)",
  "",
  RULE,
  "❯ ",
  RULE,
  "  ⏸ manual mode on · esc to interrupt",
];

await step("89-b856a-answered-question-row-dark", {
  theme: "dark",
  width: 1200,
  drive: async (p) => {
    await spawnAndStream(TURN_A, sid)(p);
    for (let k = 0; k < 8; k++) {
      await paint(p, QUESTION);
      await settle(p, 700);
      if (k >= 2 && (await p.locator("[data-testid='pty-auq-card']").count()) > 0) break;
    }
    await p.waitForSelector("[data-testid='pty-auq-card']", { timeout: 8000 });
    if ((await p.locator("[data-testid='auq-waiting']").count()) !== 1) throw new Error("b856a: no waiting line while the card is up");
    // the answer as Claude Code takes it: the card goes, its "Answered" row, the turn goes on; no tool_result yet
    for (let k = 0; k < 3; k++) {
      await paint(p, ANSWERED);
      await settle(p, 500);
    }
    if ((await p.locator("[data-testid='pty-auq-card']").count()) !== 0) throw new Error("b856a: the card did not go");
    if ((await p.locator("[data-testid='auq-waiting']").count()) !== 0) throw new Error("b856a: the row still waits for an answer given on the screen");
    if ((await p.locator("[data-testid='auq-answered-pending']").count()) !== 1) throw new Error("b856a: the row does not say Answered");
  },
});

// ---------------------------------------------------------------- b: a web search asking (C53)
const SEARCH = "Use the WebSearch tool once to search for: tauri 2 release notes. Then reply with one short sentence naming the newest version you found.";
const initB = { type: "system", subtype: "init", session_id: sid, model: "claude-haiku-5-5", tools: ["WebSearch"], mcp_servers: [], plugins: [] };
const TURN_B = [
  initB,
  { type: "user", origin: { kind: "human" }, message: { role: "user", content: SEARCH } },
  { type: "assistant", message: { id: "msg_b856b", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "tool_use", id: "tu_b856b", name: "WebSearch", input: { query: "tauri 2 release notes" } }] } },
];
// Claude Code 2.1.332's own screen, C53 step 04 frame f005.
const PERMISSION = [
  `❯ ${SEARCH}`,
  "",
  '● Web Search("tauri 2 release notes")',
  "",
  RULE,
  " Tool use",
  " │ Claude wants to search the web for: tauri 2 release notes",
  DASH,
  ' Web Search("tauri 2 release notes")',
  DASH,
  " Do you want to proceed?",
  " ❯ 1. Yes",
  "   2. Yes, and don't ask again for Web Search commands in C:\\mock\\alpha",
  "   3. No",
  "",
  " Esc to cancel · Tab to amend",
];

for (const [theme, width] of [["dark", 1200], ["light", 760]]) {
  await step(`89-b856b-web-search-permission-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(TURN_B, sid)(p);
      for (let k = 0; k < 8; k++) {
        await paint(p, PERMISSION);
        await settle(p, 700);
        if (k >= 2 && (await p.getByText("Do you want to proceed?").count()) > 0) break;
      }
      await mustSeeText(p, "Do you want to proceed?", "the permission card");
      const rows = await p.locator("[data-testid='nc-action-row'] > button").allInnerTexts();
      const row = rows.find((r) => r.includes("tauri 2 release notes")) ?? "";
      if (!/Waiting for approval: search the web/.test(row)) throw new Error(`b856b: the asked-about row says "${row}"`);
    },
  });
}
