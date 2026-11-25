// Gate states: B348 (Mac scenarios round 3, S12) - a table drawn with box-drawing characters, typed as
// a plain message (no code fence), was set in the bubble's proportional body font: spaces and letters
// had other advances than the frames, runs of spaces collapsed, and the verticals neither lined up
// nor met. B105's rule reached only fenced code. Now the lines of such a table are set as one block in
// B105's frame-capable monospace at the font's own line height, unwrapped; the ordinary line above it
// keeps the body font. Measured: every column's frame glyph sits at the same x on every row of the
// table (Range rects, within 1 px), and a frame glyph is one letter wide in the font in use.
// Dark wide (Windows chrome), light narrow (~760, Mac chrome).
import { sid } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";

const PROSE = "Here is the plan as I see it:";
const TABLE = [
  "┌───────┬───────┬───────┐",
  "│ name  │ kind  │ size  │",
  "├───────┼───────┼───────┤",
  "│ alpha │ app   │ 12 kB │",
  "├───────┼───────┼───────┤",
  "│ beta  │ lib   │ 3 kB  │",
  "└───────┴───────┴───────┘",
];
// Wider than the 80 % bubble at either width (~110 columns at ~7.2 px): it scrolls inside its bubble.
const WIDE_CELL = "─".repeat(34);
const WIDE = [
  `┌${WIDE_CELL}┬${WIDE_CELL}┬${WIDE_CELL}┐`,
  `│ ${"wide column one".padEnd(33)}│ ${"wide column two".padEnd(33)}│ ${"wide column three".padEnd(33)}│`,
  `└${WIDE_CELL}┴${WIDE_CELL}┴${WIDE_CELL}┘`,
];
// character columns of the inner verticals and of the right edge
const COLUMNS = [8, 16, 24];

const convo = [
  { type: "system", subtype: "init", session_id: sid, model: "claude-haiku-5-5", tools: [], mcp_servers: [], plugins: [] },
  { type: "user", message: { role: "user", content: "Which packages are there?" } },
  { type: "assistant", message: { id: "msg_b348", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: "Understood - three columns." }] } },
  { type: "result", result: "done", total_cost_usd: 0, duration_ms: 1200, session_id: sid },
];

const measure = (p) =>
  p.evaluate(([prose, lines, cols]) => {
    const bubble = [...document.querySelectorAll(".lc-user-msg")].find((b) => (b.textContent ?? "").includes(lines[0]));
    if (bubble && /expansion|injected/i.test(bubble.textContent ?? "")) return { error: "the table landed in an injected strip, not his bubble" };
    if (!bubble) return { error: "no user bubble holds the table" };
    const nodes = [];
    const walker = document.createTreeWalker(bubble, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n);
    const rows = [];
    for (const line of lines) {
      const n = nodes.find((t) => t.data.includes(line));
      if (!n) return { error: `no text node holds the line ${JSON.stringify(line)}` };
      const at = n.data.indexOf(line);
      const xs = cols.map((c) => {
        const r = document.createRange();
        r.setStart(n, at + c);
        r.setEnd(n, at + c + 1);
        const rect = r.getBoundingClientRect();
        return Math.round(rect.left * 10) / 10;
      });
      const el = n.parentElement;
      rows.push({ xs, font: getComputedStyle(el).fontFamily, white: getComputedStyle(el).whiteSpace });
    }
    const el = nodes.find((t) => t.data.includes(lines[0])).parentElement;
    const cs = getComputedStyle(el);
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.font = `${cs.fontSize} ${cs.fontFamily}`;
    const proseNode = nodes.find((t) => t.data.includes(prose));
    const proseFont = proseNode ? getComputedStyle(proseNode.parentElement).fontFamily : null;
    const bubbleFont = getComputedStyle(bubble).fontFamily;
    const tableBox = el.closest("pre, div")?.getBoundingClientRect();
    const bubbleBox = bubble.getBoundingClientRect();
    return {
      rows,
      frame: ctx.measureText("─").width,
      bar: ctx.measureText("│").width,
      letter: ctx.measureText("M").width,
      space: ctx.measureText(" ").width,
      proseFont,
      bubbleFont,
      tableRight: tableBox ? Math.round(tableBox.right) : null,
      bubbleRight: Math.round(bubbleBox.right),
    };
  }, [PROSE, TABLE, COLUMNS]);

for (const [platform, theme, width] of [["win", "dark", 1440], ["mac", "light", 760]]) {
  await step(`348-b348-box-table-user-bubble-${platform}-${theme}`, {
    width, height: 800, theme, platform,
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await settle(p, 500);
      // His own bubble: the table typed into the composer and sent (no code fence).
      const composer = p.locator("[data-testid='composer']").first();
      await composer.click({ force: true });
      // both tables in one message: a second send would wait in the mid-turn tray, not land as a bubble
      await composer.fill([PROSE, ...TABLE, "", "And the wide one:", ...WIDE].join("\n"));
      await p.keyboard.press("Enter");
      await p.locator(".lc-user-msg").last().waitFor({ timeout: 4000 });
      await settle(p, 400);
      await p.evaluate(() => document.fonts.ready);
      const m = await measure(p);
      console.log(`    b348 ${platform}-${theme}: ${JSON.stringify(m)}`);
      if (m.error) throw new Error(`b348: ${m.error}`);
      for (let c = 0; c < COLUMNS.length; c++) {
        const xs = m.rows.map((r) => r.xs[c]);
        const spread = Math.max(...xs) - Math.min(...xs);
        if (spread > 1) throw new Error(`b348: column ${COLUMNS[c]}'s frame glyphs drift ${spread.toFixed(1)} px across the rows: ${JSON.stringify(xs)}`);
      }
      if (Math.abs(m.frame - m.letter) > 0.01 || Math.abs(m.bar - m.letter) > 0.01 || Math.abs(m.space - m.letter) > 0.01) {
        throw new Error(`b348: the table's font is not one advance for letters, spaces and frames: ${JSON.stringify({ frame: m.frame, bar: m.bar, space: m.space, letter: m.letter, font: m.rows[0].font })}`);
      }
      if (m.rows.some((r) => r.white !== "pre")) throw new Error("b348: a table line can wrap");
      if (m.proseFont !== m.bubbleFont) throw new Error(`b348: the ordinary line above the table left the body font: ${m.proseFont}`);
      if (m.tableRight !== null && m.tableRight > m.bubbleRight + 0.5) throw new Error(`b348: the table runs out of its bubble (${m.tableRight} > ${m.bubbleRight})`);
      // A table wider than the bubble scrolls sideways inside it; the bubble keeps its 80 %.
      const w = await p.evaluate((first) => {
        const pre = [...document.querySelectorAll("[data-testid='user-box-table']")].find((t) => t.textContent.startsWith(first));
        if (!pre) return { error: "the wide table is not drawn as a box block" };
        const bubble = pre.closest(".lc-user-msg");
        const pane = bubble.parentElement.getBoundingClientRect();
        const t = pre.getBoundingClientRect();
        const b = bubble.getBoundingClientRect();
        return { scroll: pre.scrollWidth, client: pre.clientWidth, preLeft: t.left, preRight: t.right, left: b.left, right: b.right, bubbleW: b.width, columnW: pane.width };
      }, WIDE[0]);
      console.log(`    b348 wide ${platform}-${theme}: ${JSON.stringify(w)}`);
      if (w.error) throw new Error(`b348: ${w.error}`);
      if (!(w.scroll > w.client)) throw new Error(`b348: the wide table does not scroll (scrollWidth ${w.scroll}, clientWidth ${w.client}) - it is not wider than its bubble, or it stretched the bubble`);
      if (w.preLeft < w.left - 0.5 || w.preRight > w.right + 0.5) throw new Error(`b348: the wide table runs out of its bubble: ${JSON.stringify(w)}`);
    },
  });
}
