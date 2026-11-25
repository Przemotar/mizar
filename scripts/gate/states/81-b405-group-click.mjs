// Gate state: B405 (seen while writing the B402 state). A finished turn's tool group
// ('Edited 2 files (+2 -1) · ran a command') rendered folded although a group opens by default
// (CARDS_OPEN), and a click on its header left aria-expanded=false; only the pane menu's Expand all
// opened it. He clicks these headers daily. The state reads the group as it mounts, then clicks its
// header with real pointer input and reads it again - and once more, to fold it back.
// B415: a finished turn's group folds in the app's default now; this state runs under the gate's
// seeded "Always open" (harness `actionGroups`), where the group still mounts open.
// Dark Windows wide, light Mac narrow.
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { mustSee } from "../helpers.mjs";

const M = "claude-opus-5-5";
// the B402 state's own command (a 16-line heredoc) and 12 lines of output, where it was seen
const LONG_CMD = ["sed -i '57d' CLAUDE.md && cat >> docs/decisions-log.md <<'EOF'", ...Array.from({ length: 14 }, (_, i) => `- a decision line ${i + 1} that the log keeps for the next session`), "EOF", "git add CLAUDE.md docs/decisions-log.md && git commit -q -m 'rule 10 removed'"].join("\n");
const LONG_OUT = Array.from({ length: 12 }, (_, i) => `   ${i + 54}  line ${i + 54} of the file as tail printed it`).join("\n");
const turn = (cmd, out) => [
  ...convo.slice(0, 2),
  { type: "assistant", message: { id: "msg_b405", role: "assistant", model: M, content: [{ type: "tool_use", id: "tu_b405", name: "Bash", input: { command: cmd, description: "Drop rule 10 and log it" } }] } },
  {
    type: "user",
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_b405", content: out }] },
    toolUseResult: {
      bashEditDiff: {
        files: [
          { filePath: "C:/mock/alpha/CLAUDE.md", hunks: [{ oldStart: 57, oldLines: 1, newStart: 57, newLines: 0, lines: ["-10. a rule"] }] },
          { filePath: "C:/mock/alpha/docs/log.md", hunks: [{ oldStart: 4, oldLines: 0, newStart: 5, newLines: 2, lines: ["+- logged", "+- twice"] }] },
        ],
      },
    },
  },
  { type: "assistant", message: { id: "msg_b405b", role: "assistant", model: M, content: [{ type: "text", text: "Rule 10 is gone and the log says why." }] } },
  { type: "result", result: "done", total_cost_usd: 0, duration_ms: 4000, session_id: sid, usage: { input_tokens: 900, output_tokens: 60 } },
];

const read = (p) =>
  p.evaluate(() => {
    const heads = [...document.querySelectorAll("[data-testid='nc-group-header'], .lc-nc-row-head, [data-testid='nc-row-header']")];
    return heads.map((h) => ({ testid: h.getAttribute("data-testid"), cls: h.className, text: (h.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 60), expanded: h.getAttribute("aria-expanded") }));
  });

const SHORT = turn("sed -i '57d' CLAUDE.md && echo '- logged' >> docs/log.md", "");
const LONG = turn(LONG_CMD, LONG_OUT);
for (const [theme, platform, width, TURN, tag] of [["dark", "win", 1440, SHORT, "short"], ["light", "mac", 760, LONG, "long"], ["dark", "win", 1440, LONG, "long"]]) {
  await step(`81-b405-group-click-${tag}-${theme}`, {
    theme,
    platform,
    width,
    drive: async (p) => {
      await spawnAndStream(TURN, sid)(p);
      await settle(p, 400);
      const atMount = await read(p);
      console.log(`    b405 ${theme} at mount: ${JSON.stringify(atMount)}`);
      await mustSee(p, "[data-testid='nc-group-header']", "the group's header");
      const head = p.locator("[data-testid='nc-group-header']").first();
      const before = await head.getAttribute("aria-expanded");
      await head.click();
      await settle(p, 400);
      const after = await head.getAttribute("aria-expanded");
      await head.click();
      await settle(p, 400);
      const again = await head.getAttribute("aria-expanded");
      console.log(`    b405 ${theme}: mount ${before} -> click ${after} -> click ${again}`);
      if (before !== "true") throw new Error(`b405: the group mounts folded (aria-expanded=${before}); a group opens by default`);
      if (after !== "false" || again !== "true") throw new Error(`b405: the header's click does not toggle the group (${before} -> ${after} -> ${again})`);
    },
  });
}
