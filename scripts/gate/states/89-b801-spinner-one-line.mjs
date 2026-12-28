// Gate state B801 (his report 2.12 evening: "the chat jumped a bit up and down every fraction of a
// second"; measured by qa-run C54 on Claude Code 2.1.334): while Claude Code thinks it swaps its
// spinner's parenthesis between a long and a short text several times a second - "(3s · ↓ 50 tokens ·
// thought for 2s)" and "(4s · ↓ 236 tokens · thinking)", the texts the measurement saw. In a narrow pane
// the long one wrapped: the row grew a line and lost it (24 <-> 36 px) and the conversation above it
// jumped with every swap. The row is one line of one height whatever its text. Light Windows, narrow.
//
// And what comes and goes with each quick tool call (C54 measured Claude Code's work row with its command
// for 0.1-0.7 s per call): B911 says all of it in that same line - the counter, a sentence of Claude's, the
// step under way - so the line keeps its height through them, at once and with nothing held back.
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream } from "../harness.mjs";
import { emit, statusLine } from "../helpers.mjs";

const LONG = ["", "✻ Mulling… (3s · ↓ 50 tokens · thought for 2s)", ""];
const SHORT = ["", "✻ Mulling… (4s · ↓ 236 tokens · thinking)", ""];
const screen = (p, rows) =>
  p.evaluate(([s2, c]) => window.__mockEmit("session:" + s2, { type: "data", chunk: c }), [sid, "\x1b[2J\x1b[H" + rows.join("\r\n")]);
const height = async (p) => (await statusLine(p, null)).h;

await step("89-b801-spinner-one-line-light", {
  theme: "light",
  platform: "win",
  width: 520,
  drive: async (p) => {
    await spawnAndStream(convo, sid)(p);
    const seen = [];
    for (let i = 0; i < 8; i++) {
      await screen(p, i % 2 ? SHORT : LONG);
      await p.waitForTimeout(180);
      seen.push(await height(p));
    }
    await statusLine(p, "b801"); // and nothing of it past the pane
    const heights = [...new Set(seen)];
    console.log(`    b801 spinner: heights ${JSON.stringify(heights)} over ${seen.length} swaps`);
    if (heights.includes(0)) throw new Error("b801: no spinner row in some frames");
    if (heights.length !== 1) throw new Error(`b801: the spinner row changed height with its text: ${JSON.stringify(heights)}`);
  },
});

const WORK = ["", "● Running 1 shell command…", "  ⎿  $ ls -la", "", "✻ Mulling… (4s · ↓ 20 tokens)", ""];
// a sentence reads as one only while Claude Code's blinking dot is dark (B463)
const SAID = ["", "  Checking what the merge changed in the panel and in its styles", "  ⎿  $ pnpm vitest run src/components", "", "✻ Mulling… (6s · ↓ 60 tokens)", ""];
const PLAIN = ["", "✻ Mulling… (5s · ↓ 40 tokens)", ""];

await step("89-b801-spinner-held-height-dark", {
  theme: "dark",
  width: 1200,
  actionGroups: "now", // as the app starts: the group keeps what is done, the line says the step under way
  drive: async (p) => {
    await spawnAndStream(convo, sid)(p);
    await screen(p, PLAIN);
    await p.waitForTimeout(300);
    const seen = [];
    const see = async (what) => seen.push([what, await height(p)]);
    // six quick calls, a work frame and a plain one 250 ms each
    for (let i = 0; i < 12; i++) {
      await screen(p, i % 2 ? PLAIN : WORK);
      await p.waitForTimeout(250);
      await see(i % 2 ? "plain" : "work");
    }
    // a call whose record is there (the step in the line), a sentence beside it, then the call done
    const call = { type: "assistant", message: { id: "b801_t", role: "assistant", model: "claude-fable-5", content: [{ type: "tool_use", id: "tu_b801", name: "Bash", input: { command: "pnpm vitest run src/components --reporter verbose && pnpm typecheck && pnpm lint --max-warnings 0" } }] } };
    await emit(p, sid, [call], 250);
    await see("step");
    if (!/pnpm vitest run/.test((await statusLine(p, "b801 step")).now ?? "")) throw new Error("b801: the step under way is not in the status line");
    const rows = await p.locator("[data-testid='nc-action-row']", { hasText: "pnpm vitest run" }).count();
    if (rows) throw new Error("b801: the step under way is said twice, in a row of its own above the status line too");
    await screen(p, SAID);
    await p.waitForTimeout(600);
    await see("sentence and step");
    const both = await statusLine(p, "b801 both");
    if (!/^Checking what the merge/.test(both.said ?? "") || !both.step) throw new Error(`b801: the sentence and the step: ${JSON.stringify(both)}`);
    await screen(p, PLAIN);
    await emit(p, sid, [{ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_b801", content: "ok" }] } }], 400);
    await see("done");
    if (!(await p.locator("[data-testid='nc-group']", { hasText: "pnpm" }).count())) throw new Error("b801: the step that is done is not in the conversation");
    console.log(`    b801 one height: ${JSON.stringify(seen)}`);
    if (seen.some(([, h]) => h === 0)) throw new Error("b801: no status line in some frames");
    if (new Set(seen.map(([, h]) => h)).size !== 1) throw new Error(`b801: the status line changed height with what it says: ${JSON.stringify(seen)}`);
  },
});
