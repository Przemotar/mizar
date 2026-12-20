// Gate states: B250 B4 (QA run, cases C24 / C34) - a reply of single-newline lines ("Line N: <fruit>",
// no blank lines) rendered as one run-together paragraph; Claude Code draws one line per row. The
// pane keeps every single newline as a line break, next to a paragraph, a list and a heading that
// keep their Markdown meaning.
import { sid } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";

const FRUIT = ["Apple", "Banana", "Cherry", "Grape", "Lemon", "Mango", "Orange", "Peach"];
const reply = [
  "Here are the fruits, one per line:",
  ...FRUIT.map((f, i) => `Line ${i + 1}: ${f}`),
  "",
  "## Notes",
  "A paragraph that is long enough to wrap in a narrow pane, so the soft wrap and the hard line break can be told apart by eye.",
  "- a list item",
  "- another item",
].join("\n");

const convo = [
  { type: "system", subtype: "init", session_id: sid, model: "claude-haiku-5-5", tools: [], mcp_servers: [], plugins: [] },
  { type: "user", message: { role: "user", content: "List eight fruits, one per line, as Line N: <fruit>." } },
  { type: "assistant", message: { id: "msg_b4", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: reply }] } },
  { type: "result", result: "done", total_cost_usd: 0, duration_ms: 2100, session_id: sid },
];

// B250 B14 + M2: a send the backend refused. A physical refusal: the bubble says "not sent", the
// words are back in the box, no running turn. A refusal because Claude Code still asks its start-up
// question: no bubble, the message waits in the tray ("sends by itself once the session has
// started") with Edit and Remove and no Send now.
for (const [theme, platform, width] of [["dark", "win", 1440], ["light", "mac", 640]]) {
  await step(`250-b14-m2-refused-send-${platform}-${theme}`, {
    width, height: 900, theme, platform,
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await settle(p, 1200);
      const composer = p.locator("[data-testid='composer']").first();
      await p.evaluate(() => { window.__mockWriteError = "no live PTY for this session"; });
      await composer.click({ force: true });
      await composer.fill("Run the tests again");
      await p.keyboard.press("Enter");
      await settle(p, 800);
      // under the full gate's load the first Enter can land before the session is ready (nothing is
      // sent, the text stays): one more Enter then, only if nothing was drawn
      const refused = p.locator("[data-testid='delivery-refused']").first();
      if ((await refused.count()) === 0 && (await composer.inputValue()) === "Run the tests again") {
        await composer.click({ force: true });
        await p.keyboard.press("Enter");
        await settle(p, 800);
      }
      await refused.waitFor({ state: "attached", timeout: 8000 });
      const box = await composer.inputValue();
      if (box !== "Run the tests again") throw new Error(`b14: the refused text is not back in the box: "${box}"`);
      const pane = await p.evaluate(() => document.querySelector(".lc-pane")?.textContent ?? "");
      if (/unknown - written/i.test(pane)) throw new Error("b14: the refused bubble still says 'written'");
      if (/send again\.\./.test(pane)) throw new Error("b14: the double period is back");
      await composer.fill("");
      await p.evaluate(() => { window.__mockWriteError = "session not started: Claude Code is waiting for an answer to its own start-up question (folder trust / external imports / a new MCP server) - the text was NOT sent"; });
      await composer.click({ force: true });
      await composer.fill("Start with the README");
      await p.keyboard.press("Enter");
      await settle(p, 900);
      await p.locator("[data-testid='tray-held-item']").first().waitFor({ timeout: 8000 });
      const tray = await p.locator("[data-testid='tray-held-item']").first().evaluate((e) => `${e.innerText} | ${e.querySelector(".lc-wait-mark").title} | ${[...e.querySelectorAll("button")].map((b) => b.textContent)}`);
      console.log(`    b14/m2 ${platform}: tray ${JSON.stringify(tray)}`);
      if (!/sends by itself once the session has started/.test(tray)) throw new Error("m2: the tray does not say it waits for the start");
      if (/Send now/.test(tray)) throw new Error("m2: Send now is offered while the start-up question is up");
      await p.evaluate(() => { window.__mockWriteError = null; });
    },
  });
}

// B250 A9 (QA run C14): a declined tool call is a muted "Declined by you", not a red interrupt.
// B324 (d): the row above already reads "Declined echo one >> notes.txt" - Claude Code's interrupt
// row after it is not drawn again, and the decline counts no "error" (a). A command stopped by Esc
// while it ran keeps its line, and it reads "Interrupted by user" (he declined nothing).
const declined = [
  { type: "system", subtype: "init", session_id: sid, model: "claude-haiku-5-5", tools: ["Bash"], mcp_servers: [], plugins: [] },
  { type: "user", message: { role: "user", content: "Append one line to notes.txt." } },
  { type: "assistant", message: { id: "msg_a9", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "tool_use", id: "tu_a9", name: "Bash", input: { command: "echo one >> notes.txt" } }] } },
  { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_a9", is_error: true, content: "The user doesn't want to proceed with this tool use." }] } },
  { type: "user", message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user for tool use]" }] } },
  { type: "result", result: "done", total_cost_usd: 0, duration_ms: 1800, session_id: sid },
];
// B324 (d): the next turn, a command stopped by Esc while it ran: its interrupt line stays.
const stoppedTurn = [
  { type: "user", message: { role: "user", content: "Then wait a minute." } },
  { type: "assistant", message: { id: "msg_a9b", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "tool_use", id: "tu_a9b", name: "Bash", input: { command: "sleep 60" } }] } },
  { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_a9b", is_error: true, content: "<error>Command was aborted before completion</error>" }] } },
  { type: "user", message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user for tool use]" }] } },
  { type: "result", result: "done", total_cost_usd: 0, duration_ms: 1800, session_id: sid },
];
for (const [theme, width] of [["dark", 1440], ["light", 640]]) {
  await step(`250-a9-declined-${theme}`, {
    width, height: 700, theme,
    drive: async (p) => {
      await spawnAndStream([...declined, ...stoppedTurn], sid)(p);
      await settle(p, 600);
      await p.locator("[data-testid='nc-action-row']", { hasText: "sleep 60" }).first().waitFor({ timeout: 8000 });
      const g = await p.evaluate(() => ({
        rows: [...document.querySelectorAll("[data-testid='nc-action-row'] > button")].map((b) => (b.textContent ?? "").replace(/\s+/g, " ").trim()),
        lines: [...document.querySelectorAll("[data-testid='user-interrupt-line']")].map((l) => l.textContent),
        heads: [...document.querySelectorAll("[data-testid='nc-group-header']")].map((h) => (h.textContent ?? "").replace(/\s+/g, " ").trim()),
      }));
      console.log(`    a9 ${theme}: ${JSON.stringify(g)}`);
      if (!g.rows.some((r) => /^Declined echo one >> notes\.txt/.test(r))) throw new Error(`a9: no declined row: ${JSON.stringify(g.rows)}`);
      // B324 (d): one line per stop - the declined call's echo is gone, the Esc-stopped one stays.
      if (g.lines.length !== 1) throw new Error(`b324 d: expected one interrupt line (the Esc-stopped call's), got ${JSON.stringify(g.lines)}`);
      // B324 review: he stopped that call, he declined nothing - the line reads like a plain Esc.
      if (!/Interrupted by user/.test(g.lines[0] ?? "")) throw new Error(`b324: the Esc-stopped call's line reads "${g.lines[0]}"`);
      // B324 (a): the declined call's group counts no error.
      // B484: the one-step declined card is its row alone ("Declined echo one ..." above); no header
      // repeats it, and no header calls the decline an error.
      if (g.heads.some((h) => /^Declined a command/.test(h))) throw new Error(`b484: the one-step declined card has a header: ${JSON.stringify(g.heads)}`);
      if (g.heads.some((h) => /error/.test(h))) throw new Error(`b324 a: a group counts an error: ${JSON.stringify(g.heads)}`);
      // B358 (a): the call he stopped (Claude Code's real result: "Command was aborted before
      // completion") reads "stopped", and neither its row nor its group says error.
      const sRow = g.rows.find((r) => /sleep 60/.test(r)) ?? "";
      if (!/stopped/.test(sRow) || /error/.test(sRow)) throw new Error(`b358 a: the stopped call's row reads "${sRow}"`);
      if (g.heads.some((h) => /error/.test(h))) throw new Error(`b358 a: a group counts the stop as an error: ${JSON.stringify(g.heads)}`);
    },
  });
}

// B250 B15 (QA run C39): /context's block is titled "/context" and its legend keeps one column -
// the rows that start with a grid glyph line up with the rest (the browser drew ⛁ / ⛶ wider).
const CONTEXT_OUT = [
  "<local-command-stdout> Context Usage",
  " ⛁ ⛁ ⛁ ⛀ ⛶ ⛶ ⛶ ⛶   claude-haiku-5-5 · 44k/1m tokens (4%)",
  " ⛶ ⛶ ⛶ ⛶ ⛶ ⛶ ⛶ ⛶   ⛁ System prompt: 3.1k tokens (0.3%)",
  " ⛶ ⛶ ⛶ ⛶ ⛶ ⛶ ⛶ ⛶   ⛁ Messages: 8.7k tokens (0.9%)",
  " ⛶ ⛶ ⛶ ⛶ ⛶ ⛶ ⛶ ⛶   ⛝ Compact buffer: 3k tokens (0.3%)",
  " ⛶ ⛶ ⛶ ⛶ ⛶ ⛶ ⛶ ⛶   ⛶ Free space: 950k (95%)</local-command-stdout>",
].join("\n");
for (const [theme, width] of [["dark", 1440], ["light", 640]]) {
  await step(`250-b15-context-block-${theme}`, {
    width, height: 700, theme,
    drive: async (p) => {
      await spawnAndStream([
        { type: "system", subtype: "init", session_id: sid, model: "claude-haiku-5-5", tools: [], mcp_servers: [], plugins: [] },
        { type: "system", subtype: "local_command", content: "<command-name>/context</command-name>\n<command-message>context</command-message>\n<command-args></command-args>", session_id: sid },
        { type: "system", subtype: "local_command", content: CONTEXT_OUT, session_id: sid },
      ], sid)(p);
      await settle(p, 600);
      const g = await p.evaluate(() => {
        const pane = document.querySelector(".lc-pane")?.textContent ?? "";
        const glyphs = [...document.querySelectorAll(".lc-cell-glyph")];
        const widths = [...new Set(glyphs.map((s) => Math.round(s.getBoundingClientRect().width * 10) / 10))];
        return { title: /▸ \/context/.test(pane), jargon: /local TUI command|no UI of its own/.test(pane), glyphs: glyphs.length, widths };
      });
      console.log(`    b15 ${theme}: ${JSON.stringify(g)}`);
      if (!g.title || g.jargon) throw new Error(`b15: the block's title / jargon: ${JSON.stringify(g)}`);
      if (g.glyphs < 10 || g.widths.length !== 1) throw new Error(`b15: the grid glyphs are not one width: ${JSON.stringify(g)}`);
    },
  });
}

for (const [theme, width] of [["dark", 1440], ["light", 640]]) {
  await step(`250-b4-line-breaks-${theme}`, {
    width, height: 900, theme,
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await settle(p, 600);
      const rows = await p.evaluate(() => {
        const msg = [...document.querySelectorAll(".lc-assistant-msg")].find((e) => (e.textContent ?? "").includes("Line 1: Apple"));
        if (!msg) return null;
        const tops = (needle) => {
          const range = document.createRange();
          const walker = document.createTreeWalker(msg, NodeFilter.SHOW_TEXT);
          for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            const i = (n.textContent ?? "").indexOf(needle);
            if (i < 0) continue;
            range.setStart(n, i);
            range.setEnd(n, i + needle.length);
            return Math.round(range.getBoundingClientRect().top);
          }
          return null;
        };
        return { l1: tops("Line 1:"), l2: tops("Line 2:"), l8: tops("Line 8:"), backslash: (msg.textContent ?? "").includes("\\") };
      });
      console.log(`    b4 ${theme}: ${JSON.stringify(rows)}`);
      if (!rows) throw new Error("b4: the reply is not on screen");
      if (!(rows.l2 > rows.l1)) throw new Error("b4: 'Line 2' sits on the same row as 'Line 1' - single newlines were joined");
      if (!(rows.l8 > rows.l2)) throw new Error("b4: the later lines are joined");
      if (rows.backslash) throw new Error("b4: a literal backslash is printed");
      // B250 A15 / B17: the mock turn has no known duration - no bare verb ("Whisked · done"), no "for 0s"
      const footer = await p.evaluate(() => document.querySelector(".lc-pane")?.textContent ?? "");
      if (/✻ [A-Z][a-z]+ · |for 0s/.test(footer)) throw new Error("a15: the footer prints a verb without a duration, or 'for 0s'");
    },
  });
}
