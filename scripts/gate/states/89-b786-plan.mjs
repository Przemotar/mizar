// Gate state B786 (Mac QA C15, 2.1.334): a plan he approved shows as Claude Code shows it - "Approved
// Claude's plan", where it was saved, the plan itself - never only a folded step; a plan he turned down
// says so with his words. Records as measured in C15's transcript. Dark wide, light narrow.
import { sid } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { mustSee } from "../helpers.mjs";

const init = { type: "system", subtype: "init", session_id: sid, model: "claude-haiku-5-5", tools: ["EnterPlanMode", "ExitPlanMode", "Write"], mcp_servers: [], plugins: [] };
const PLAN = "## Plan\n\n1. Create `plan-out.txt` containing the word done.\n2. Read it back and report.";
const turn = (approved) => [
  init,
  { type: "user", origin: { kind: "human" }, message: { role: "user", content: "Plan it first, then do it." } },
  { type: "assistant", message: { id: "m-plan-1", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "tool_use", id: "tu-e", name: "EnterPlanMode", input: {} }] } },
  { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu-e", content: "Entered plan mode. You should now focus on exploring the codebase and designing an implementation approach." }] } },
  { type: "assistant", message: { id: "m-plan-2", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "tool_use", id: "tu-x", name: "ExitPlanMode", input: { plan: PLAN, planFilePath: "/home/demo/.claude/plans/quiet-river-of-demo.md" } }] } },
  approved
    ? { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu-x", content: "User has approved your plan. You can now start coding. Start with updating your todo list if applicable" }] } }
    : { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu-x", is_error: true, content: "The user doesn't want to proceed with this tool use. The tool use was rejected. To tell you how to proceed, the user said:\nSplit step 1 in two." }] } },
  { type: "result", result: "done", total_cost_usd: 0, duration_ms: 3000, session_id: sid },
];

for (const [theme, width, approved] of [["dark", 1440, true], ["light", 640, false]]) {
  await step(`89-b786-plan-${approved ? "approved" : "declined"}-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(turn(approved), sid)(p);
      await settle(p, 500);
      await mustSee(p, "[data-testid='plan-tool']", "the plan's own row");
      const title = await p.locator("[data-testid='plan-tool-title']").innerText();
      const plan = await p.locator("[data-testid='plan-tool-plan']").innerText();
      if (title !== (approved ? "Approved Claude's plan" : "Plan not approved")) throw new Error(`b786: the title reads ${title}`);
      if (!/Create plan-out\.txt containing the word done/.test(plan)) throw new Error(`b786: the plan is not shown: ${plan}`);
      if (!approved && !/Split step 1 in two/.test(await p.locator("[data-testid='plan-tool-feedback']").innerText())) throw new Error("b786: his words are missing");
    },
  });
}
