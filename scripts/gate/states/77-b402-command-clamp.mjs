// Gate state: B402 (owner 2026-11-01, two shots against Claude Code): expanding a command that
// changed files showed its whole heredoc and whole output before the diff - a wall of text. Now the
// command shows two lines ending in "…", the output three lines, and the diff's first line is in
// view without scrolling, in a narrow pane too. Dark Windows wide, light Mac narrow.
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { mustSee } from "../helpers.mjs";

const M = "claude-opus-5-5";
const CMD = ["sed -i '57d' CLAUDE.md && cat >> docs/decisions-log.md <<'EOF'", ...Array.from({ length: 14 }, (_, i) => `- a decision line ${i + 1} that the log keeps for the next session`), "EOF", "git add CLAUDE.md docs/decisions-log.md && git commit -q -m 'rule 10 removed'"].join("\n");
const OUT = Array.from({ length: 12 }, (_, i) => `   ${i + 54}  line ${i + 54} of the file as tail printed it`).join("\n");
const TURN = [
  ...convo.slice(0, 2),
  { type: "assistant", message: { id: "msg_b402", role: "assistant", model: M, content: [{ type: "tool_use", id: "tu_b402", name: "Bash", input: { command: CMD, description: "Drop rule 10 and log it" } }] } },
  {
    type: "user",
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_b402", content: OUT }] },
    toolUseResult: {
      bashEditDiff: {
        files: [
          { filePath: "C:/mock/alpha/CLAUDE.md", hunks: [{ oldStart: 57, oldLines: 1, newStart: 57, newLines: 0, lines: ["-10. **Session end:** the session-end skill, always and in full."] }] },
          { filePath: "C:/mock/alpha/docs/decisions-log.md", hunks: [{ oldStart: 466, oldLines: 0, newStart: 467, newLines: 2, lines: ["+- **session-end lives only in its skill (2026-11-01).**", "+  Rule 10 removed from CLAUDE.md."] }] },
        ],
      },
    },
  },
  { type: "assistant", message: { id: "msg_b402b", role: "assistant", model: M, content: [{ type: "text", text: "Rule 10 is gone and the log says why." }] } },
  { type: "result", result: "done", total_cost_usd: 0, duration_ms: 4000, session_id: sid, usage: { input_tokens: 900, output_tokens: 60 } },
];

for (const [theme, platform, width] of [["dark", "win", 1440], ["light", "mac", 760]]) {
  await step(`402-command-clamp-${theme}-${width}`, {
    theme,
    platform,
    width,
    drive: async (p) => {
      await spawnAndStream(TURN, sid)(p);
      await settle(p, 400);
      // open every group and row the way he does: the pane menu's "Expand all"
      await p.locator("[aria-label='More actions']").first().click();
      await settle(p, 250);
      await p.getByRole("menuitem", { name: "Expand all" }).click();
      await settle(p, 500);
      await mustSee(p, "[data-testid='nc-lead']", "the command, expanded");
      const got = await p.evaluate(() => {
        const lead = document.querySelector("[data-testid='nc-lead']");
        const diff = document.querySelector("[data-testid='nc-diff']");
        lead.scrollIntoView({ block: "start" });
        const view = document.querySelector("[data-testid='transcript']").getBoundingClientRect();
        const d = diff?.getBoundingClientRect();
        return {
          leadLines: (lead.textContent ?? "").split("\n").length,
          more: document.querySelector("[data-testid='nc-lead-more']")?.textContent ?? null,
          outMore: document.querySelector("[data-testid='nc-out-more']")?.textContent ?? null,
          diffInView: Boolean(d && d.top >= view.top && d.top + 20 <= view.bottom),
        };
      });
      console.log(`    b402 ${theme} ${width}: ${JSON.stringify(got)}`);
      if (got.leadLines !== 2 || !got.more) throw new Error(`b402: the command is not clamped (${JSON.stringify(got)})`);
      if (!got.outMore) throw new Error("b402: the output next to the diff is not clamped");
      if (!got.diffInView) throw new Error("b402: the first diff is not in view under the command");
      await settle(p, 200);
    },
  });
}
