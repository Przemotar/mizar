// Gate states: B312 / B314 (Mac QA run against Claude Code 2.1.309, 2026-10-23), tool rows.
//   B312 (C28) a PreToolUse hook blocks a Bash command (exit 2): Claude Code's is_error result
//       "PreToolUse:Bash hook error: [<hook command>]: <reason>". The row reads "Hook blocked echo
//       forbidden" with the reason as its stat (it read "Ran echo forbidden · error · PreToolUse:Bash
//       hook error: [node …"); B858a: a one-step card, so no header repeats it. Beside it: a blocked Write with
//       a long reason (cut at its end, the start kept) next to a command that ran, and a command the
//       operator declined (the refusal style the hook row shares).
//   B320 the declined command reads "Declined rm -rf …" (it read "Ran rm -rf … declined"), its
//       header "Declined a command" (it read "Ran a command · 1 error"), the row still red.
//   B314 (C43) an MCP tool's header reads "everything · echo" (it read "Mcp__everything__echo");
//       (C17) two pending Edits of one file read "Editing 1 file" (they read "Editing 2 files").
// Text shapes measured in Claude Code transcripts; paths and names are mocks. Both themes, the light
// one in a narrow pane.
import { sid } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";

const M = "claude-haiku-5-5";
const init = { type: "system", subtype: "init", session_id: sid, model: M, tools: ["Bash", "Edit", "Write", "mcp__everything__echo"], mcp_servers: [{ name: "everything", status: "connected" }], plugins: [] };
const say = (id, text) => ({ type: "assistant", message: { id, role: "assistant", model: M, content: [{ type: "text", text }] } });
const calls = (id, uses) => ({ type: "assistant", message: { id, role: "assistant", model: M, content: uses.map(([tid, name, input]) => ({ type: "tool_use", id: tid, name, input })) } });
const result = (tid, content, { isError = false, toolUseResult } = {}) => ({
  type: "user",
  ...(toolUseResult !== undefined ? { toolUseResult } : {}),
  message: { role: "user", content: [{ type: "tool_result", tool_use_id: tid, content, ...(isError ? { is_error: true } : {}) }] },
});
const REASON = "Blocked by the QA hook: the word forbidden is not allowed";
const HOOK = `PreToolUse:Bash hook error: [node "$CLAUDE_PROJECT_DIR/.claude/hooks/block.mjs"]: ${REASON}`;
const LONG = "BLOCKED by the project guard: /mock/alpha/Temp/ is a folder the engine generates and overwrites on every import. Write the file under /mock/alpha/Assets/ instead.";

const TURNS = [
  init,
  // B312 (C28)
  calls("msg_h1", [["tu_h_b1", "Bash", { command: "echo forbidden", description: "Echo the word" }]]),
  result("tu_h_b1", HOOK, { isError: true, toolUseResult: `Error: ${HOOK}` }),
  say("msg_h1t", `The hook blocked it: ${REASON}.`),
  // a blocked write with a long reason, beside a command that ran
  calls("msg_h2", [
    ["tu_h_ls", "Bash", { command: "ls /mock/alpha", description: "List the project" }],
    ["tu_h_w1", "Write", { file_path: "/mock/alpha/Temp/notes.txt", content: "x" }],
  ]),
  result("tu_h_ls", "Assets\nTemp", { toolUseResult: { stdout: "Assets\nTemp", stderr: "", interrupted: false } }),
  result("tu_h_w1", `PreToolUse:Write hook error: [bash "\${CLAUDE_PROJECT_DIR}/.claude/hooks/guard.sh"]: ${LONG}`, { isError: true }),
  say("msg_h2t", "The guard refused Temp/."),
  // the declined-permission row the hook row sits beside
  calls("msg_h3", [["tu_h_d1", "Bash", { command: "rm -rf /mock/alpha/Temp", description: "Remove Temp" }]]),
  result("tu_h_d1", "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.", { isError: true }),
  say("msg_h3t", "Understood, I left Temp/ alone."),
  // B314 (C43): an MCP tool
  calls("msg_h4", [["tu_h_m1", "mcp__everything__echo", { message: "hello from alpha" }]]),
  result("tu_h_m1", [{ type: "text", text: "Echo: hello from alpha" }]),
  say("msg_h4t", "The echo server answered."),
  // B314 (C17): two pending edits of one file (no results yet)
  calls("msg_h5", [
    ["tu_h_e1", "Edit", { file_path: "/mock/alpha/notes.md", old_string: "one", new_string: "1" }],
    ["tu_h_e2", "Edit", { file_path: "/mock/alpha/notes.md", old_string: "two", new_string: "2" }],
  ]),
];

for (const [theme, width] of [["dark", 1440], ["light", 760]]) {
  await step(`312-b312-b314-tool-rows-${theme}`, {
    theme,
    width,
    height: 1000,
    drive: async (p) => {
      await spawnAndStream(TURNS, sid)(p);
      await settle(p, 600);
      const headers = p.locator("[data-testid='nc-group-header']");
      for (let i = 0; i < (await headers.count()); i++) {
        const h = headers.nth(i);
        if ((await h.getAttribute("aria-expanded")) !== "true") await h.click({ force: true });
      }
      await settle(p, 600);
      const summaries = (await p.locator("[data-testid='nc-group-summary']").allInnerTexts()).map((s) => s.replace(/\s+/g, " ").trim());
      const rows = (await p.locator("[data-testid='nc-action-row'] > button").allInnerTexts()).map((r) => r.replace(/\s+/g, " ").trim());
      console.log(`    b312 ${theme}: ${JSON.stringify({ summaries, rows })}`);
      const has = (re, what) => {
        if (!rows.some((r) => re.test(r))) throw new Error(`b312: no row ${what}: ${JSON.stringify(rows)}`);
      };
      const head = (re, what) => {
        if (!summaries.some((s) => re.test(s))) throw new Error(`b312: no header ${what}: ${JSON.stringify(summaries)}`);
      };
      // B312
      has(new RegExp(`^Hook blocked echo forbidden ${REASON}`), "says the hook blocked the command, with its reason whole");
      if (rows.some((r) => /^Ran echo forbidden|hook error: \[/.test(r))) throw new Error(`b312: a row still says "Ran" or shows the hook's command line: ${JSON.stringify(rows)}`);
      // B858a: the one-step blocked card is its row alone - "Hook blocked a command · 1 error" only
      // repeated the row above (its verb and its reason, the error stat)
      if (summaries.some((x) => /^Hook blocked a command/.test(x))) throw new Error(`b858a: the one-step blocked card repeats itself in a header: ${JSON.stringify(summaries)}`);
      has(/^Hook blocked notes\.txt BLOCKED by the project guard/, "says the hook blocked the write, the reason's start kept");
      head(/^Ran a command · hook blocked a call/, "names the command that ran and the blocked write");
      const tip = await p.locator("[data-testid='nc-action-row'] > button", { hasText: "notes.txt" }).getAttribute("title");
      if (!tip || !tip.includes(LONG)) throw new Error(`b312: the blocked write's tooltip lacks the whole reason: ${tip}`);
      // B320: the command he declined reads "Declined", not "Ran ... declined", and is out of the ran count.
      has(/^Declined rm -rf \/mock\/alpha\/Temp$/, "says he declined the command, once");
      if (rows.some((r) => /^Ran rm -rf/.test(r))) throw new Error(`b320: the declined command still reads "Ran": ${JSON.stringify(rows)}`);
      // B484: a one-step card is its row alone; the row above says "Declined" - no header repeats it
      if (summaries.some((x) => /^Declined a command/.test(x))) throw new Error(`b484: the one-step declined card repeats itself in a header: ${JSON.stringify(summaries)}`);
      if (summaries.some((s) => /^Ran a command · 1 error/.test(s))) throw new Error(`b320: the declined command counts as run: ${JSON.stringify(summaries)}`);
      // B324 (a): the decline was his own choice - its group counts no "error".
      const dRow = p.locator("[data-testid='nc-action-row']", { hasText: "rm -rf" }).first();
      if ((await dRow.getAttribute("data-nc-error")) !== "true") throw new Error("b320: the declined row lost its error style");
      // B314
      // B484: a one-step MCP call is its row alone; the row names server and tool
      if (![...summaries, ...rows].some((t) => /everything/.test(t) && /echo/.test(t))) throw new Error(`b312: nothing names the MCP tool by server and tool: ${JSON.stringify({ summaries, rows })}`);
      if (summaries.some((s) => /Mcp__|mcp__/.test(s)) || rows.some((r) => /mcp__/i.test(r))) throw new Error("b314: an MCP tool's raw id is drawn");
      // B497 (report 2026-11-08-2228): the row carries the call's arguments as Claude Code prints
      // them; opened, the arguments stand above the result
      has(/everything · echo message: "hello from alpha"/, "shows the MCP call's arguments");
      await p.locator("[data-testid='nc-action-row'] > button", { hasText: "everything · echo" }).first().click({ force: true });
      await settle(p, 400);
      const opened = await p.locator("[data-testid='nc-lead']", { hasText: 'message: "hello from alpha"' }).count();
      const answer = await p.locator("[data-testid='nc-out']", { hasText: "Echo: hello from alpha" }).count();
      if (!opened || !answer) throw new Error(`b497: the opened MCP call lacks its arguments or its result: ${JSON.stringify({ opened, answer })}`);
      head(/^Editing 1 file/, "counts two pending edits of one file as one file");
      await settle(p, 300);
    },
  });
}
