// Gate states: B349 (b)(c) (from the B326 / B348 review) - a box-drawn table in a subagent's message
// (SendMessage) was set in the card's proportional body font while the same table in his own bubble
// was on a grid (B348), and a tree's root line (`src/` above `├──`) stayed in the body font while its
// branches were monospace. Now the agent card sets the table the B348 way and takes the root line
// with its tree. Measured: every column's frame glyph sits at the same x on every row (Range rects,
// within 1 px); the root line is in the tree's font; the lead-in line above stays in the body font.
// Dark wide (Windows chrome), light narrow (~760, Mac chrome).
import { sid } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { emit, mustSee } from "../helpers.mjs";

const PROSE = "Results of the scan:";
const TABLE = [
  "┌───────┬───────┬───────┐",
  "│ name  │ kind  │ size  │",
  "├───────┼───────┼───────┤",
  "│ alpha │ app   │ 12 kB │",
  "└───────┴───────┴───────┘",
];
const TREE = ["src/", "├── app.ts", "└── lib/", "    └── util.ts"];
const COLUMNS = [8, 16, 24];

const convo = [
  { type: "system", subtype: "init", session_id: sid, model: "claude-haiku-5-5", tools: [], mcp_servers: [], plugins: [] },
  { type: "user", message: { role: "user", content: "Scan the packages with a subagent." } },
  { type: "assistant", message: { id: "msg_b349", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: "Started a subagent on it." }] } },
  { type: "result", result: "done", total_cost_usd: 0, duration_ms: 1200, session_id: sid },
];
const BODY = [PROSE, ...TABLE, "", "The layout:", ...TREE].join("\n");

const measure = (p) =>
  p.evaluate(([prose, lines, cols, tree]) => {
    const card = document.querySelector("[data-testid='agent-message']");
    if (!card) return { error: "no agent message card" };
    const nodes = [];
    const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n);
    const rows = [];
    for (const line of lines) {
      const n = nodes.find((t) => t.data.includes(line));
      if (!n) return { error: `no text node holds the line ${JSON.stringify(line)}` };
      const at = n.data.indexOf(line);
      rows.push(cols.map((c) => {
        const r = document.createRange();
        r.setStart(n, at + c);
        r.setEnd(n, at + c + 1);
        return Math.round(r.getBoundingClientRect().left * 10) / 10;
      }));
    }
    const fontOf = (text) => {
      const n = nodes.find((t) => t.data.includes(text));
      return n ? getComputedStyle(n.parentElement).fontFamily : null;
    };
    const tables = [...card.querySelectorAll("[data-testid='agent-box-table']")].map((t) => t.textContent);
    return {
      rows,
      tables,
      tableFont: fontOf(lines[0]),
      rootFont: fontOf(tree[0]),
      branchFont: fontOf(tree[1]),
      proseFont: fontOf(prose),
      cardFont: getComputedStyle(card).fontFamily,
    };
  }, [PROSE, TABLE, COLUMNS, TREE]);

for (const [platform, theme, width] of [["win", "dark", 1440], ["mac", "light", 760]]) {
  await step(`349-b349-box-agent-message-${platform}-${theme}`, {
    width, height: 800, theme, platform,
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await emit(p, sid, [
        { type: "queue-operation", operation: "enqueue", content: `<agent-message from="a1437a00d608c6824">\n${BODY}\n</agent-message>` },
      ]);
      await settle(p, 600);
      await mustSee(p, "[data-testid='agent-message']", "the subagent's message row");
      await p.evaluate(() => document.fonts.ready);
      const m = await measure(p);
      console.log(`    b349 ${platform}-${theme}: ${JSON.stringify(m)}`);
      if (m.error) throw new Error(`b349: ${m.error}`);
      for (let c = 0; c < COLUMNS.length; c++) {
        const xs = m.rows.map((r) => r[c]);
        const spread = Math.max(...xs) - Math.min(...xs);
        if (spread > 1) throw new Error(`b349: column ${COLUMNS[c]}'s frame glyphs drift ${spread.toFixed(1)} px: ${JSON.stringify(xs)}`);
      }
      if (m.tables.length !== 2) throw new Error(`b349: expected the table and the tree as two box blocks, got ${m.tables.length}`);
      if (m.tableFont === m.cardFont) throw new Error("b349: the table is still in the card's body font");
      if (m.rootFont !== m.branchFont) throw new Error(`b349: the tree's root line is not in its tree's font (${m.rootFont} vs ${m.branchFont})`);
      if (m.proseFont !== m.cardFont) throw new Error(`b349: the lead-in line left the body font: ${m.proseFont}`);
    },
  });
}
