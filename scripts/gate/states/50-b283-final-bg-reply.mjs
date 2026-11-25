// Gate state: B283 (found by the B281 mockup builder, 2026-10-22): in gate renders of a busy pane the
// FINAL assistant reply after the last background update ("Background update · Agent ... finished")
// was reported as not drawn, while the earlier closing replies were. The conversation here is the
// B281 one before its workaround: a finished turn with a question, then five background results,
// each answered with work and a closing reply, the last one followed by the turn's `result`. Every
// closing reply must be in the DOM and the last one on screen (the pane sits at the bottom).
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";

const M = "claude-fable-5";
const say = (id, text) => ({ type: "assistant", message: { id, role: "assistant", model: M, content: [{ type: "text", text }] } });
const tool = (id, tu, name, input, result) => [
  { type: "assistant", message: { id, role: "assistant", model: M, content: [{ type: "tool_use", id: tu, name, input }] } },
  { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: tu, content: result }] } },
];
const done = () => ({ type: "result", result: "done", total_cost_usd: 0, duration_ms: 9000, session_id: sid, usage: { input_tokens: 3000, output_tokens: 200 } });
const note = (id, summary) => ({
  type: "user",
  origin: { kind: "task-notification" },
  message: { role: "user", content: `<task-notification>\n<task-id>${id}</task-id>\n<status>completed</status>\n<summary>${summary}</summary>\n</task-notification>` },
});

const LAST = "Start-up is unchanged at 0.9 s to the first frame";
const REPLIES = ["Fixed both warnings in place", "The slow suite is back as well", "The dependency check found", LAST];

const CONVO = [
  ...convo,
  note("t-lint", 'Agent "Lint the changed files" finished'),
  ...tool("o1", "ot1", "Read", { file_path: "/mock/beta/reports/lint.txt" }, "2 warnings"),
  say("o2", "The lint agent is back: **two warnings**, both in `tauri.ts`. Nothing blocks a commit."),
  ...tool("o3", "ot2", "Edit", { file_path: "/mock/beta/src/lib/tauri.ts", old_string: "let port = 0;", new_string: "const port = 0;" }, "ok"),
  say("o4", "Fixed both warnings in place; the file is still uncommitted with the other one."),
  note("t-test", 'Agent "Run the slow test suite" finished'),
  ...tool("o5", "ot3", "Read", { file_path: "/mock/beta/reports/slow-tests.txt" }, "88 passed"),
  say("o6", "The slow suite is back as well: 88 passed. The longest test took 14 s."),
  note("t-dep", 'Agent "Check the dependency updates" finished'),
  ...tool("o7", "ot4", "Read", { file_path: "/mock/beta/reports/deps.txt" }, "3 minor updates"),
  say("o8", "The dependency check found three minor updates; I left them for a separate commit."),
  note("t-size2", 'Agent "Measure the start-up" finished'),
  ...tool("o9", "ot5", "Read", { file_path: "/mock/beta/reports/startup.txt" }, "0.9 s"),
  say("o10", `${LAST} on the test machine, and memory after a minute is 212 MB.`),
  done(),
];

for (const [theme, width] of [["dark", 1440], ["light", 900]]) {
  await step(`283-final-background-reply-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(CONVO, sid)(p);
      await settle(p, 600);
      const g = await p.evaluate((texts) => {
        const tr = document.querySelector("[data-testid='transcript']");
        const view = tr?.getBoundingClientRect();
        const find = (t) => [...document.querySelectorAll("p, li, div")].find((el) => el.children.length === 0 && el.textContent?.includes(t)) ?? [...document.querySelectorAll("p")].find((el) => el.textContent?.includes(t));
        return texts.map((t) => {
          const el = find(t);
          if (!el) return { t, inDom: false };
          const b = el.getBoundingClientRect();
          return { t, inDom: true, onScreen: !!view && b.bottom > view.top && b.top < view.bottom && b.height > 0 };
        });
      }, REPLIES);
      console.log(`    b283: ${JSON.stringify(g)}`);
      const missing = g.filter((r) => !r.inDom).map((r) => r.t);
      if (missing.length) throw new Error(`b283: closing replies not drawn: ${JSON.stringify(missing)}`);
      if (!g[g.length - 1].onScreen) throw new Error("b283: the final reply is in the DOM but not on screen");
    },
  });
}

// B471 (the maintainer's word 2026-11-07, "why not show it the way the session looked"): a conversation ends with its
// reply. A finished background turn below his last message leaves no jump row under it (the end-of-turn
// link's absence is asserted in 430-changes-solo, where a turn wrote files).
const ENDS = [convo[0], { type: "user", origin: { kind: "human" }, message: { role: "user", content: "Run both arms." } }, ...convo.slice(1), note("t-arm", 'Agent "Measure the first arm" finished'), say("b471", "The first arm is measured; the second one has just started."), done()];
for (const [theme, width] of [["dark", 1440], ["light", 760]]) {
  await step(`471-clean-end-${theme}`, {
    theme,
    width,
    drive: async (p) => {
      await spawnAndStream(ENDS, sid)(p);
      await settle(p, 900);
      const g = await p.evaluate(() => ({
        jump: document.querySelectorAll("[data-testid='jump-to-last-reply']").length,
        reply: (document.querySelector("[data-testid='transcript']")?.textContent ?? "").includes("The first arm is measured"),
      }));
      console.log(`    b471: ${JSON.stringify(g)}`);
      if (g.jump) throw new Error("b471: a jump row at the end of the conversation");
      if (!g.reply) throw new Error("b471: the closing reply is not drawn");
    },
  });
}
