// Gate states: B250 (QA run against Claude Code 2.1.303, 2026-10-19) - how a tool call is summarised
// in its row and in its group's header.
//   A4  a call still waiting for permission is drawn as pending ("Waiting for approval: create
//       long.txt", no +/- count), above the card that asks about it; the header counts no result.
//   A11 a failed NotebookEdit says "Edit failed" with its reason and stays out of the totals; the
//       replaced cell counts +1 -1.
//   B10 an output Claude Code saved to a file says its size and "saved to file".
//   B20 a failed command shows its stderr line after the exit code.
//   A20 a command that printed nothing has no "output 1 line".
// Both themes, the light one in a narrow pane.
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { mustSee, mustSeeText } from "../helpers.mjs";

const init = { type: "system", subtype: "init", session_id: sid, model: "claude-haiku-5-5", tools: ["Bash", "Read", "Write", "NotebookEdit"], mcp_servers: [], plugins: [] };
const LONG = Array.from({ length: 120 }, (_, i) => `row ${i + 1}`).join("\n");

// ---------------------------------------------------------------- A4: two Writes, the first asked about
// The turn opens with the stock conversation's finished steps (a done row next to the pending ones;
// the mock pane also reads the terminal only once such a record has landed).
const A4_TURN = [
  ...convo.slice(0, 4),
  {
    type: "assistant",
    message: {
      id: "msg_b250a", role: "assistant", model: "claude-haiku-5-5",
      content: [
        { type: "tool_use", id: "tu_b250_w1", name: "Write", input: { file_path: "C:/mock/alpha/long.txt", content: LONG } },
        { type: "tool_use", id: "tu_b250_w2", name: "Write", input: { file_path: "C:/mock/alpha/short.txt", content: "hi" } },
      ],
    },
  },
];
// Claude Code's create-file prompt as it draws it (2.1.303, C04 of the QA run): the file's excerpt
// between two rules, the question, the options, the footer. Cut to the hidden terminal's width.
const RULE = "╌".repeat(70);
const A4_SCREEN = [
  "─".repeat(78),
  " Create file",
  " long.txt",
  RULE,
  ...Array.from({ length: 8 }, (_, i) => `  ${String(i + 1).padStart(3)} row ${i + 1}`),
  RULE,
  " Do you want to create long.txt?",
  " ❯ 1. Yes",
  "   2. Yes, allow all edits during this session (shift+tab)",
  "   3. No",
  "",
  " Esc to cancel · Tab to amend",
];

for (const [theme, width] of [["dark", 1440], ["light", 760]]) {
  await step(`250-a4-pending-write-above-permission-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(A4_TURN, sid)(p);
      // under the full gate's load the card can take a few repaints to be parsed: paint until it shows
      for (let k = 0; k < 8; k++) {
        await p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + A4_SCREEN.join("\r\n")]);
        await settle(p, 700);
        if (k >= 2 && (await p.getByText("Do you want to create long.txt?").count()) > 0) break;
      }
      await mustSeeText(p, "Do you want to create long.txt?", "the permission card");
      const header = p.locator("[data-testid='nc-group-header']").last();
      if ((await header.getAttribute("aria-expanded")) !== "true") await header.click({ force: true });
      await settle(p, 500);
      const summary = (await p.locator("[data-testid='nc-group-summary']").last().innerText()).trim();
      if (/created/i.test(summary)) throw new Error(`b250 a4: the header claims the files were created: "${summary}"`);
      const rows = await p.locator("[data-testid='nc-action-row'] > button").allInnerTexts();
      const long = rows.find((r) => r.includes("long.txt")) ?? "";
      const short = rows.find((r) => r.includes("short.txt")) ?? "";
      if (!/Waiting for approval: create/.test(long)) throw new Error(`b250 a4: the asked-about row says "${long}"`);
      if (!/^\s*Creating/.test(short)) throw new Error(`b250 a4: the next row says "${short}"`);
      if (/\+\d/.test(long + short)) throw new Error(`b250 a4: a pending row carries a +/- count: "${long}" / "${short}"`);
    },
  });
}

// ---------------------------------------------------------------- A11 + B10 + B20 + A20: one finished turn
const NB_BEFORE = JSON.stringify({ cells: [{ id: "cell-0", cell_type: "code", source: ["print(1)"], metadata: {}, outputs: [] }], nbformat: 4, nbformat_minor: 5, metadata: {} });
const PREVIEW = Array.from({ length: 529 }, (_, i) => String(i + 1)).join("\n");
const ROWS_TURN = [
  init,
  { type: "assistant", message: { id: "msg_b250b", role: "assistant", model: "claude-haiku-5-5", content: [
    { type: "tool_use", id: "tu_b250_n1", name: "NotebookEdit", input: { notebook_path: "C:/mock/alpha/nb.ipynb", new_string: "print(2)" } },
  ] } },
  { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_b250_n1", is_error: true, content: "<tool_use_error>InputValidationError: NotebookEdit failed due to the following issue:\nThe required parameter `new_source` is missing</tool_use_error>" }] } },
  { type: "assistant", message: { id: "msg_b250c", role: "assistant", model: "claude-haiku-5-5", content: [
    { type: "tool_use", id: "tu_b250_n2", name: "NotebookEdit", input: { notebook_path: "C:/mock/alpha/nb.ipynb", cell_id: "cell-0", new_source: "print(2)", edit_mode: "replace" } },
  ] } },
  {
    type: "user",
    toolUseResult: { new_source: "print(2)", cell_id: "cell-0", cell_type: "code", language: "python", edit_mode: "replace", error: "", notebook_path: "C:/mock/alpha/nb.ipynb", original_file: NB_BEFORE, updated_file: NB_BEFORE.replace("print(1)", "print(2)") },
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_b250_n2", content: "Updated cell cell-0 with print(2)" }] },
  },
  { type: "assistant", message: { id: "msg_b250d", role: "assistant", model: "claude-haiku-5-5", content: [
    { type: "tool_use", id: "tu_b250_b1", name: "Bash", input: { command: "seq 1 60000" } },
  ] } },
  {
    type: "user",
    toolUseResult: { stdout: "", stderr: "", interrupted: false, isImage: false },
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_b250_b1", content: `<persisted-output>\nOutput too large (340.7KB). Full output saved to: C:/mock/alpha/tool-results/b3aibrp9p.txt\n\nPreview (first 2KB):\n${PREVIEW}\n...\n</persisted-output>` }] },
  },
  { type: "assistant", message: { id: "msg_b250e", role: "assistant", model: "claude-haiku-5-5", content: [
    { type: "tool_use", id: "tu_b250_b2", name: "Bash", input: { command: `node -e "console.error('qa failure'); process.exit(3)"` } },
  ] } },
  {
    type: "user",
    toolUseResult: { stdout: "", stderr: "qa failure", interrupted: false, isImage: false },
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_b250_b2", is_error: true, content: "Exit code 3\nqa failure" }] },
  },
  { type: "assistant", message: { id: "msg_b250f", role: "assistant", model: "claude-haiku-5-5", content: [
    { type: "tool_use", id: "tu_b250_b3", name: "Bash", input: { command: "sed -i 's/gamma/GAMMA/' notes.txt" } },
  ] } },
  {
    type: "user",
    toolUseResult: { stdout: "", stderr: "", interrupted: false, isImage: false, noOutputExpected: true },
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_b250_b3", content: "(Bash completed with no output)" }] },
  },
  { type: "assistant", message: { id: "msg_b250g", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: "Done: the cell reads print(2), the sequence ran, the node line exited 3." }], usage: { input_tokens: 900, output_tokens: 40 } } },
  { type: "result", result: "done", total_cost_usd: 0.0, duration_ms: 9000, session_id: sid, usage: { input_tokens: 900, output_tokens: 40 } },
];

for (const [theme, width] of [["dark", 1440], ["light", 760]]) {
  await step(`250-a11-b10-b20-tool-row-stats-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(ROWS_TURN, sid)(p);
      const header = p.locator("[data-testid='nc-group-header']").last();
      if ((await header.getAttribute("aria-expanded")) !== "true") await header.click({ force: true });
      await settle(p, 600);
      await mustSee(p, "[data-testid='nc-group-errors']", "the group's error count");
      const summary = (await p.locator("[data-testid='nc-group-summary']").last().innerText()).trim();
      // sed -i edits notes.txt: two files; the failed notebook edit adds no +1 of its own.
      if (!/Edited nb\.ipynb and notes\.txt \(\+1 -1\)/.test(summary)) throw new Error(`b250 a11: the header's totals: "${summary}"`);
      const rows = await p.locator("[data-testid='nc-action-row'] > button").allInnerTexts();
      const flat = rows.map((r) => r.replace(/\s+/g, " ").trim());
      const has = (re, what) => {
        if (!flat.some((r) => re.test(r))) throw new Error(`b250: no row ${what}: ${JSON.stringify(flat)}`);
      };
      has(/^Edit failed nb\.ipynb The required parameter `new_source` is missing/, "says the notebook edit failed, with its reason (A11)");
      has(/^Edited nb\.ipynb \+1 -1/, "counts the replaced cell +1 -1 (A11)");
      has(/^Ran seq 1 60000 output 340\.7KB · saved to file/, "says the output was saved to a file (B10)");
      has(/exit 3 · qa failure/, "shows the stderr line after the exit code (B20)");
      if (flat.some((r) => /^Ran sed .*output 1 line/.test(r))) throw new Error("b250 a20: sed -i still reads 'output 1 line'");
    },
  });
}
