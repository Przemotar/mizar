// Gate state B765 (two reports 2.12: "stopped showing new messages"): a background
// command finished, and the session worked on in that turn for minutes - tool after tool, no prose.
// T1830 folded the turn a notification started to one row while it ran, so the work stood behind
// 'Background update ... N tools hidden' under a spinner. The running turn's row now stays open, its
// work in view; when the turn ends it folds to its row with the closing reply under it (B23).
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { emit, mustSeeText } from "../helpers.mjs";

const M = "claude-opus-5-5";
const send = async (p, text) => {
  const composer = p.locator("[data-testid='composer']").first();
  await composer.click({ force: true });
  await composer.fill(text);
  await p.keyboard.press("Enter");
  await settle(p, 600);
};
const note = (id, summary) => ({
  type: "user",
  origin: { kind: "task-notification" },
  message: { role: "user", content: `<task-notification>\n<task-id>${id}</task-id>\n<status>completed</status>\n<summary>${summary}</summary>\n</task-notification>` },
});
const bash = (msg, id, command) => ({ type: "assistant", message: { id: msg, role: "assistant", model: M, content: [{ type: "tool_use", id, name: "Bash", input: { command } }] } });
const res = (id, content) => ({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] } });
const say = (msg, text) => ({ type: "assistant", message: { id: msg, role: "assistant", model: M, content: [{ type: "text", text }] } });
const done = { type: "result", result: "done", total_cost_usd: 0, duration_ms: 6000, session_id: sid, usage: { input_tokens: 900, output_tokens: 60 } };

const RUNNING = [
  say("k1", "Yes - I need your yes on five points; the review runs in the background meanwhile."),
  note("bg1", 'Background command "Run the blind review of iteration 4" completed'),
  bash("k2", "tu_b765_1", "node scripts/review-summary.mjs iteration-4"),
  res("tu_b765_1", "12 findings"),
  bash("k3", "tu_b765_2", "node scripts/apply-findings.mjs --dry"),
  res("tu_b765_2", "9 apply cleanly"),
];
const END = [say("k4", "The review is in: nine of twelve findings apply cleanly."), done];

const rowOpen = (p) => p.locator("[data-testid='background-turn-row']").last().getAttribute("aria-expanded");

await step("89-b765-running-background-turn-dark", {
  theme: "dark",
  width: 1400,
  drive: async (p) => {
    await spawnAndStream(convo, sid)(p);
    await send(p, "Can I leave you to it?");
    await emit(p, sid, RUNNING, 80);
    await settle(p, 600);
    const open = await rowOpen(p);
    if (open !== "true") throw new Error(`b765: the running background turn's row is ${open}, want open`);
    await mustSeeText(p, "node scripts/apply-findings.mjs --dry", "the running turn's newest call in view");
    // the turn ends: it folds, the closing reply under its row
    await emit(p, sid, [res("tu_b765_2", "9 apply cleanly"), ...END], 80);
    await settle(p, 900);
    const after = await rowOpen(p);
    if (after !== "false") throw new Error(`b765: after the turn ended the row is ${after}, want folded`);
    await mustSeeText(p, "The review is in: nine of twelve findings apply cleanly.", "the closing reply under the folded row");
  },
});
