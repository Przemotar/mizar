// Gate state: B483 (owner 2026-11-08: "rendering falls apart completely - top priority"). A plugin
// sent `/clear` into a running session; Claude Code 2.1.319 started a new conversation (new id, new
// transcript) and the pane stood still on the old one. Now the tail follows the process and sends
// `system/session_cleared`: the old conversation leaves the pane, a notice says what happened, and
// the new conversation's rows land under it. Dark Windows wide, light Mac narrow.
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { mustSeeText } from "../helpers.mjs";

const stream = (p, events) =>
  p.evaluate(([s2, ls]) => { for (const l of ls) window.__mockEmit("claude-stream:" + s2, { type: "stdout", line: l }); }, [sid, events.map((e) => JSON.stringify(e))]);
const paneText = (p) => p.evaluate(() => document.querySelector(".lc-pane")?.textContent ?? "");

const OLD_REPLY = "no conflicts, no surprises";
const NEXT = [
  { type: "user", message: { role: "user", content: "The plugin sent a message: this conversation starts at task 5 of 25." }, origin: { kind: "plugin", name: "gamma" } },
  { type: "assistant", message: { id: "msg_n1", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "Starting task 5: the motion script." }] } },
];

for (const [theme, platform, width] of [["dark", "win", 1440], ["light", "mac", 760]]) {
  await step(`483-conversation-cleared-${platform}-${theme}`, {
    theme, platform, width,
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await settle(p, 400);
      await mustSeeText(p, OLD_REPLY, "the conversation before the clear");
      await stream(p, [{
        type: "system", subtype: "session_cleared", session_id: sid,
        was: "11111111-2222-4333-8444-555555555555", now: "66666666-7777-4888-9999-000000000000",
      }]);
      await settle(p, 400);
      if ((await paneText(p)).includes(OLD_REPLY)) throw new Error("b483: the old conversation stays in the pane after /clear");
      await mustSeeText(p, "Claude Code started a new conversation", "the clear notice");
      await stream(p, NEXT);
      await settle(p, 800);
      await mustSeeText(p, "Starting task 5", "the new conversation's reply");
    },
  });
}
