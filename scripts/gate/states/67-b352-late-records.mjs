// Gate states: B352 (from the B317 review) - since B317 the pane ends a turn on Claude Code's done
// line on screen, and the turn's closing reply and turn_duration records land 2-5 s later. A
// message he sent by hand inside that gap drew his bubble first, and the previous turn's closing
// reply and done line then fell BELOW it (rows were placed in arrival order). Now a record Claude
// Code wrote before his send goes above his bubble. Measured: the late reply and the late done line
// sit above his new bubble in the DOM and on screen. Dark wide, light narrow (~760).
import { sid } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { emit, mustSee } from "../helpers.mjs";

const LATE_REPLY = "The suite is green: 412 tests passed.";
const NEXT = "Next: run the linter on the changed files";

const convo = [
  { type: "system", subtype: "init", session_id: sid, model: "claude-haiku-5-5", tools: ["Bash"], mcp_servers: [], plugins: [] },
  { type: "user", origin: { kind: "human" }, message: { role: "user", content: "Run the test suite" } },
  { type: "assistant", message: { id: "b352-a1", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: "Running the suite now." }] } },
];

for (const [theme, width] of [["dark", 1440], ["light", 760]]) {
  await step(`352-b352-late-reply-above-his-send-${theme}`, {
    theme, width, height: 800,
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await settle(p, 400);
      // The records Claude Code wrote ~2 s before his send...
      const wroteAt = Date.now() - 2000;
      // ...his send by hand, drawn at once...
      await p.evaluate(([s, text]) => window.dispatchEvent(new CustomEvent("lc-local-user-msg", { detail: { sessionId: s, text } })), [sid, NEXT]);
      await settle(p, 300);
      // ...then the late records land.
      await emit(p, sid, [
        { type: "assistant", timestamp: new Date(wroteAt).toISOString(), message: { id: "b352-a2", role: "assistant", model: "claude-haiku-5-5", content: [{ type: "text", text: LATE_REPLY }] } },
        { type: "result", session_id: sid, duration_ms: 4200, timestamp: new Date(wroteAt + 300).toISOString() },
      ]);
      await settle(p, 500);
      await mustSee(p, ".lc-user-msg", "his new bubble");
      const m = await p.evaluate(([late, next]) => {
        const all = [...document.querySelectorAll("*")];
        const leaf = (t) => all.find((el) => el.children.length === 0 && (el.textContent ?? "").includes(t));
        const reply = leaf(late);
        const bubble = [...document.querySelectorAll(".lc-user-msg")].find((b) => (b.textContent ?? "").includes(next));
        const done = all.find((el) => el.children.length === 0 && /for 4s · done|for 4s\b/.test(el.textContent ?? ""));
        if (!reply || !bubble) return { error: `missing: reply ${!!reply}, bubble ${!!bubble}` };
        const before = (a, b) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
        return {
          replyAbove: before(reply, bubble),
          replyY: Math.round(reply.getBoundingClientRect().top),
          bubbleY: Math.round(bubble.getBoundingClientRect().top),
          done: done ? done.textContent : null,
          doneAbove: done ? before(done, bubble) : null,
        };
      }, [LATE_REPLY, NEXT]);
      console.log(`    b352 ${theme}: ${JSON.stringify(m)}`);
      if (m.error) throw new Error(`b352: ${m.error}`);
      if (!m.replyAbove || m.replyY >= m.bubbleY) throw new Error(`b352: the late closing reply fell below his new bubble: ${JSON.stringify(m)}`);
      if (m.done === null) throw new Error("b352: no done line for the late turn end");
      if (!m.doneAbove) throw new Error(`b352: the late done line fell below his new bubble: ${JSON.stringify(m)}`);
    },
  });
}
