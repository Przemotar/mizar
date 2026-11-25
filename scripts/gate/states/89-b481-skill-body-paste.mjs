// Gate state: B481 (report 2026-11-08-1038, "it showed a message I supposedly sent - a bug?"). The
// model called an end-of-session skill whose body quotes his messages, one a paste; the paste branch
// drew the whole body as his bubble. Now the body is the Skill row's preview and nothing in his voice
// appears. Dark Windows wide, light Mac narrow.
import { sid, convo } from "../fixtures.mjs";
import { step, spawnAndStream, settle } from "../harness.mjs";
import { mustSeeText } from "../helpers.mjs";

const stream = (p, events) =>
  p.evaluate(([s2, ls]) => { for (const l of ls) window.__mockEmit("claude-stream:" + s2, { type: "stdout", line: l }); }, [sid, events.map((e) => JSON.stringify(e))]);
const paneText = (p) => p.evaluate(() => document.querySelector(".lc-pane")?.textContent ?? "");

const PASTE = `<pasted_content id="43da">\nthe notes he pasted\n</pasted_content id="43da">`;
const BODY = `Base directory for this skill: /opt/gamma/skills/end\n\nEnd the session. His messages:\n1. ${PASTE}\n2. ok`;
const EVENTS = [
  { type: "user", origin: { kind: "human" }, message: { role: "user", content: "As you recommend" } },
  { type: "assistant", message: { id: "msg_s1", role: "assistant", model: "claude-fable-5", content: [{ type: "tool_use", id: "tu_s1", name: "Skill", input: { skill: "gamma:end" } }] } },
  { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_s1", content: "Launching skill: gamma:end" }] } },
  { type: "user", isMeta: true, turnCompanion: true, sourceToolUseID: "tu_s1", message: { role: "user", content: [{ type: "text", text: BODY }] } },
  { type: "assistant", message: { id: "msg_s2", role: "assistant", model: "claude-fable-5", content: [{ type: "text", text: "Session closed: lessons recorded." }] } },
];

for (const [theme, platform, width] of [["dark", "win", 1440], ["light", "mac", 760]]) {
  await step(`481-skill-body-paste-${platform}-${theme}`, {
    theme, platform, width,
    drive: async (p) => {
      await spawnAndStream(convo, sid)(p);
      await settle(p, 300);
      await stream(p, EVENTS);
      await settle(p, 800);
      await mustSeeText(p, "Session closed: lessons recorded.", "the reply after the skill");
      await mustSeeText(p, "gamma:end", "the Skill row");
      const text = await paneText(p);
      if (text.includes("Base directory for this skill")) throw new Error("b481: the skill body is drawn in the pane");
      if (text.includes("the notes he pasted")) throw new Error("b481: the quoted paste is drawn as his message");
    },
  });
}
