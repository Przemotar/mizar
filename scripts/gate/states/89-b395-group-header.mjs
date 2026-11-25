// Gate states: B395 (review of the fade fix, 2026-11-03) - a finished group's header in a NARROW pane.
// The phrases sit in their own box (.lc-nc-ghfade, the fade's element) that ellipsizes; the tail -
// " · N errors" and the duration - must stay whole and readable after ONE ellipsis, not clipped by
// the header's own overflow or doubled by two ellipsizing boxes.
//   b395-group-tail-narrow-{dark,light}  a finished group with eleven steps and two errors in a narrow pane
// (the header line is the same element open or folded; the turn's groups with errors stay open)
import { sid } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";

const tools = [
  ["Read", "tu_h1", { file_path: "/mock/alpha/src/components/stream-view/StreamViewAnchoring.tsx" }],
  ["Read", "tu_h2", { file_path: "/mock/alpha/src/components/conversation/NewConversation.tsx" }],
  ["Read", "tu_h3", { file_path: "/mock/alpha/src/lib/use-layout-anchor.ts" }],
  ["Edit", "tu_h4", { file_path: "/mock/alpha/src/lib/use-layout-anchor.ts", old_string: "a", new_string: "b" }],
  ["Edit", "tu_h5", { file_path: "/mock/alpha/src/components/conversation/NewConversation.tsx", old_string: "a", new_string: "b" }],
  ["Bash", "tu_h6", { command: "git status --short", description: "Repo state" }],
  ["Bash", "tu_h7", { command: "node scripts/check-changed.mjs", description: "Checks" }],
  ["Grep", "tu_h8", { pattern: "lc-nc-ghtext", path: "/mock/alpha/src" }],
  ["Write", "tu_h9", { file_path: "/mock/alpha/docs/perf/b395-notes.md", content: "notes" }],
  ["Glob", "tu_h10", { pattern: "src/**/*.css" }],
  ["WebFetch", "tu_h11", { url: "https://example.invalid/docs/flexbox", prompt: "the ellipsis rules" }],
];
const events = [
  { type: "system", subtype: "init", session_id: sid, model: "claude-fable-5", tools: ["Bash", "Read", "Edit", "Grep"], mcp_servers: [], plugins: [] },
  { type: "assistant", message: { id: "msg_h0", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "Checking the header's tail in a narrow pane." }] } },
  ...tools.flatMap(([name, id, input], i) => [
    { type: "assistant", message: { id: `msg_h${i + 1}`, role: "assistant", model: "claude-fable-5", content: [{ type: "tool_use", id, name, input }] } },
    { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, is_error: i === 3 || i === 6, content: i === 3 || i === 6 ? "Exit code 1\nold_string not found" : "ok\n" }] } },
  ]),
  { type: "assistant", message: { id: "msg_h9", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "Done: two steps failed, see the group." }] } },
  { type: "result", result: "done", total_cost_usd: 0.0, duration_ms: 6200, session_id: sid, usage: { input_tokens: 1200, output_tokens: 80 } },
];

for (const theme of ["dark", "light"]) {
  await step(`b395-group-tail-narrow-${theme}`, {
    theme,
    width: 640,
    height: 700,
    platform: theme === "dark" ? "win" : "mac",
    drive: async (p) => {
      await spawnAndStream(events, sid)(p);
      await settle(p, 2200); // the turn's end is held over a spinner gap (live-groups), then the group folds
      const g = await p.evaluate(() => {
        const header = document.querySelector("[data-testid='nc-group-header']");
        const text = header?.querySelector(".lc-nc-ghtext");
        const fade = header?.querySelector("[data-testid='nc-group-fade']");
        const tail = header?.querySelector("[data-testid='nc-group-tail']");
        const err = header?.querySelector("[data-testid='nc-group-errors']");
        if (!header || !text || !fade || !tail || !err) return { missing: { header: !!header, text: !!text, fade: !!fade, tail: !!tail, err: !!err } };
        const r = (el) => el.getBoundingClientRect();
        const t = r(text);
        return {
          summary: fade.textContent,
          errors: err.textContent,
          open: !!header.closest("[data-testid='nc-group']")?.querySelector("[data-testid='reveal']"),
          textW: Math.round(t.width),
          // the phrases overflow their box (the state exercises the ellipsis at all)
          phrasesOverflow: fade.scrollWidth > fade.clientWidth + 1,
          // the header's own box does not overflow: one ellipsis (the phrases'), never a second one
          textOverflow: text.scrollWidth > text.clientWidth + 1,
          // the tail is whole, inside the header's box
          tailInside: r(tail).right <= t.right + 0.5 && r(tail).left >= t.left - 0.5 && r(tail).width > 0,
          errInside: r(err).right <= t.right + 0.5 && r(err).width > 0,
        };
      });
      console.log(`    b395 group tail ${theme}: ${JSON.stringify(g)}`);
      if (g.missing) throw new Error(`b395: header parts missing: ${JSON.stringify(g.missing)}`);
      if (!g.phrasesOverflow) throw new Error(`b395: the phrases do not overflow at ${g.textW} px - widen the fixture, the state proves nothing`);
      if (g.textOverflow) throw new Error("b395: the header text overflows its box: a second ellipsis or a clipped tail");
      if (!g.tailInside || !g.errInside) throw new Error(`b395: the tail is clipped: ${JSON.stringify(g)}`);
    },
  });
}
