// B516: an advisor call (server_tool_use + its redacted advisor_tool_result) between two replies.
// Gate states: B250 (QA run against Claude Code 2.1.303, 2026-10-19), second batch of tool rows.
//   A10 two pictures read: both on the group's header, each on its own Read row (only the first
//       showed, on the header alone).
//   A16 a web fetch after a ToolSearch: no ToolSearch row or header word (Claude Code shows none);
//       the fetch row says "200 OK · 577 bytes".
//   A17 a plan written in plan mode to Claude Code's plans folder: "Plan saved <name>" with an
//       "open plan" action, out of the created-files count.
//   B17 a background command: its start reads "Started sleep 40 · in background" (it read "Ran ...
//       output 1 line"), its completion row names it without a second "in background".
//   B19 a web search: "2 searches · 3 results".
// Record shapes are Claude Code's `toolUseResult` objects (measured), names and URLs are mocks.
// Both themes, the light one in a narrow pane.
import { sid } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { mustSee } from "../helpers.mjs";

const fs = await import("node:fs");
const PNG_A = fs.readFileSync(new URL("../../../screenshots/state-1-light.png", import.meta.url)).toString("base64");
const PNG_B = fs.readFileSync(new URL("../../../screenshots/state-2-dark.png", import.meta.url)).toString("base64");
const img = (data) => [{ type: "image", source: { type: "base64", media_type: "image/png", data } }];
const M = "claude-haiku-5-5";
const init = { type: "system", subtype: "init", session_id: sid, model: M, tools: ["Bash", "Read", "Write", "WebFetch", "WebSearch", "ToolSearch"], mcp_servers: [], plugins: [] };
const say = (id, text) => ({ type: "assistant", message: { id, role: "assistant", model: M, content: [{ type: "text", text }] } });
const calls = (id, uses) => ({ type: "assistant", message: { id, role: "assistant", model: M, content: uses.map(([tid, name, input]) => ({ type: "tool_use", id: tid, name, input })) } });
const result = (tid, content, toolUseResult) => ({
  type: "user",
  ...(toolUseResult ? { toolUseResult } : {}),
  message: { role: "user", content: [{ type: "tool_result", tool_use_id: tid, content }] },
});
const PLAN = "C:/mock/u/.claude/plans/hazy-dancing-deer.md";

const TURNS = [
  init,
  // A10 (C20)
  calls("msg_q1", [["tu_q_r1", "Read", { file_path: "C:/mock/alpha/img.png" }], ["tu_q_r2", "Read", { file_path: "C:/mock/alpha/img2.png" }]]),
  result("tu_q_r1", img(PNG_A)),
  result("tu_q_r2", img(PNG_B)),
  say("msg_q1t", "img.png is the first render, img2.png the second."),
  // A16 (C05 / C16)
  calls("msg_q2", [["tu_q_ts", "ToolSearch", { query: "select:WebFetch", max_results: 1 }]]),
  result("tu_q_ts", [{ type: "tool_reference", tool_name: "WebFetch" }]),
  calls("msg_q2b", [["tu_q_wf", "WebFetch", { url: "https://example.invalid/page", prompt: "Summarise the page" }]]),
  result("tu_q_wf", "The page is a short placeholder.", { bytes: 577, code: 200, codeText: "OK", result: "The page is a short placeholder.", durationMs: 375, url: "https://example.invalid/page" }),
  say("msg_q2t", "The page is a short placeholder."),
  // B19 (C44)
  calls("msg_q3", [["tu_q_ws", "WebSearch", { query: "mock release notes" }]]),
  result("tu_q_ws", 'Web search results for query: "mock release notes"', {
    query: "mock release notes",
    results: [
      { tool_use_id: "srvtoolu_a", content: [{ title: "Notes A", url: "https://example.invalid/a" }, { title: "Notes B", url: "https://example.invalid/b" }] },
      { tool_use_id: "srvtoolu_b", content: [{ title: "Notes C", url: "https://example.invalid/c" }] },
      "Based on the search results, ...",
    ],
    durationSeconds: 7.1,
    searchCount: 2,
  }),
  say("msg_q3t", "Three pages carry release notes."),
  // B516 (reports 2026-11-16, record shapes from a 2.1.326 transcript): Claude asks the advisor.
  { type: "assistant", message: { id: "msg_q3a", role: "assistant", model: M, content: [
    { type: "server_tool_use", id: "srvtoolu_mock", name: "advisor", input: {} },
    { type: "advisor_tool_result", tool_use_id: "srvtoolu_mock", content: { type: "advisor_redacted_result", encrypted_content: "mock" } },
  ] } },
  say("msg_q3b", "The advisor agrees: keep the release notes in one place."),
  // A17 (C15)
  calls("msg_q4", [["tu_q_pw", "Write", { file_path: PLAN, content: "1. Create plan-out.txt containing the word done." }]]),
  result("tu_q_pw", `File created successfully at: ${PLAN}`, { type: "create", filePath: PLAN, content: "1. Create plan-out.txt containing the word done.", structuredPatch: [], originalFile: null, userModified: false }),
  say("msg_q4t", "The plan is ready for your review."),
  // B17 (C30)
  calls("msg_q5", [["tu_q_bg", "Bash", { command: "sleep 40", description: "Sleep 40 seconds in background", run_in_background: true }]]),
  result("tu_q_bg", "Command running in background with ID: bxf5ctz08. Output is being written to: C:/mock/tmp/tasks/bxf5ctz08.output", { stdout: "", stderr: "", interrupted: false, backgroundTaskId: "bxf5ctz08" }),
  say("msg_q5t", "started"),
  {
    type: "user",
    origin: { kind: "task-notification" },
    message: { role: "user", content: `<task-notification>
<task-id>bxf5ctz08</task-id>
<status>completed</status>
<summary>Background command "Sleep 40 seconds in background" completed (exit code 0)</summary>
</task-notification>` },
  },
  { type: "assistant", message: { id: "msg_q6", role: "assistant", model: M, content: [{ type: "text", text: "The background sleep finished with exit code 0." }], usage: { input_tokens: 900, output_tokens: 40 } } },
  { type: "result", result: "done", total_cost_usd: 0.0, duration_ms: 9000, session_id: sid, usage: { input_tokens: 900, output_tokens: 40 } },
];

for (const [theme, width] of [["dark", 1440], ["light", 760]]) {
  await step(`250-a10-a16-a17-b17-b19-tool-rows-${theme}`, {
    theme,
    width,
    height: 1100,
    drive: async (p) => {
      await spawnAndStream(TURNS, sid)(p);
      await settle(p, 600);
      // open every group (they may start open: cardsOpen)
      const headers = p.locator("[data-testid='nc-group-header']");
      for (let i = 0; i < (await headers.count()); i++) {
        const h = headers.nth(i);
        if ((await h.getAttribute("aria-expanded")) !== "true") await h.click({ force: true });
      }
      await settle(p, 600);
      const summaries = (await p.locator("[data-testid='nc-group-summary']").allInnerTexts()).map((s) => s.trim());
      const rows = (await p.locator("[data-testid='nc-action-row'] > button").allInnerTexts()).map((r) => r.replace(/\s+/g, " ").trim());
      console.log(`    b250 rows2 ${theme}: ${JSON.stringify({ summaries, rows })}`);
      const has = (re, what) => {
        if (!rows.some((r) => re.test(r))) throw new Error(`b250: no row ${what}: ${JSON.stringify(rows)}`);
      };
      // A10
      const firstThumbs = await p.locator("[data-testid='nc-group']").first().locator("[data-testid='nc-group-thumb']").count();
      // audit pick 2 (2026-11-20): an open group's pictures are on its rows only, not again on its header
      if (firstThumbs !== 0) throw new Error(`pick2: the open two-picture group repeats ${firstThumbs} pictures on its header`);
      const rowThumbs = await p.locator("[data-testid='nc-row-thumb']").count();
      if (rowThumbs !== 2) throw new Error(`b250 a10: ${rowThumbs} Read rows carry their picture, want 2`);
      // A16
      if ([...summaries, ...rows].some((t) => /ToolSearch/.test(t))) throw new Error("b250 a16: ToolSearch is still drawn");
      has(/^Fetched https:\/\/example\.invalid\/page 200 OK · 577 bytes/, "says the fetch's status and size (A16)");
      // B19
      has(/^Searched the web mock release notes 2 searches · 3 results/, "gives the search's figures (B19)");
      // B516: the advisor's call and its answer are two muted rows, never "Unknown block type"
      const body = await p.locator("body").innerText();
      if (/Unknown block type/.test(body)) throw new Error("b516: the advisor's blocks still read 'Unknown block type'");
      if (!/Asked the advisor/.test(body) || !/The advisor answered Claude/.test(body)) throw new Error("b516: the advisor's rows are not drawn");
      // A17
      has(/^Plan saved hazy-dancing-deer\.md/, "says the plan was saved (A17)");
      // B484: a one-step card is its row alone - no "Saved the plan" header above "Plan saved"
      if (summaries.includes("Saved the plan")) throw new Error(`b484: the one-step plan card still repeats itself in a header: ${JSON.stringify(summaries)}`);
      if (summaries.some((s) => /Created/.test(s))) throw new Error("b250 a17: the plan is counted as a created file");
      await mustSee(p, "[data-testid='nc-open-plan']", "the plan's open action");
      // B17
      has(/^Started sleep 40 in background/, "says the background command started (B17)");
      // B484: the one-step card is its row ("Started sleep 40 in background" above), no header
      if (summaries.includes("Started a command in background")) throw new Error(`b484: the one-step card still has its header: ${JSON.stringify(summaries)}`);
      // the completion turn folds into a "Background update" row (T1830); open it
      const fold = p.locator("[data-testid='background-turn-row']").last();
      if ((await fold.count()) > 0 && (await fold.getAttribute("aria-expanded")) !== "true") await fold.click({ force: true });
      await settle(p, 400);
      const done = (await p.locator("[data-testid='background-command-row']").innerText()).replace(/\s+/g, " ");
      console.log(`    b250 b17 ${theme}: completion row "${done}"`);
      if (/in background/.test(done)) throw new Error(`b250 b17: the completion row repeats "in background": "${done}"`);
      // the shot: the newest turns at the bottom, the picture group scrolled into view in the narrow pane
      if (theme === "light") await p.locator("[data-testid='nc-group']").first().scrollIntoViewIfNeeded();
      await settle(p, 300);
    },
  });
}
