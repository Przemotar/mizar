// @vitest-environment jsdom
//
// B481 (report 2026-11-08-1038, "it showed a message I supposedly sent - a bug?"): the model called an
// end-of-session skill whose body lists his messages of the session, one of them a paste. Claude Code
// wrote the body as an injected row (isMeta, turnCompanion, sourceToolUseID), but the paste branch of
// the live handler ran before any origin check and drew the whole body as HIS bubble (and the Skill
// row lost its body). Replayed on the real transcript: one bubble before, none after.

import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/pty-auto-write", () => ({ ptyClearInputLine: () => Promise.resolve() }));

import { handleStreamEvent } from "@/components/stream-view/handle-stream-event";
import type { StreamEventContext } from "@/components/stream-view/event-context";
import type { RenderedMessage } from "@/lib/claude-session";

const PASTE = `<pasted_content id="43da">\nthe notes he pasted\n</pasted_content id="43da">`;
const BODY = `Base directory for this skill: /opt/gamma/skills/end\n\nEnd the session. His messages:\n1. ${PASTE}\n2. ok`;
const SNIPPET_BODY = "Base directory for this skill: /opt/gamma/skills/end\n\n[Pasted text #1 +40 lines]";

function harness() {
  let msgs: RenderedMessage[] = [];
  const ref = <T,>(v: T) => ({ current: v });
  const ctx = {
    tab: { tabId: "t", session: { session_id: "s", working_dir: "/mock/alpha" } },
    sessionId: "s",
    setMessages: (f: RenderedMessage[] | ((p: RenderedMessage[]) => RenderedMessage[])) => {
      msgs = typeof f === "function" ? f(msgs) : f;
    },
    setInitInfo: () => {}, setTurnState: () => {}, setSpinnerPhase: () => {}, setPtyActivity: () => {},
    setStuckTurn: () => {}, dispatchAuq: () => {}, appendSystemMsg: () => {},
    partialBuffer: ref(new Map()), pendingSkillBodyRef: ref<string | null>(null), compactCardIdRef: ref(null),
    turnInProgressRef: ref(true), turnStartedAtRef: ref(null), interruptPendingRef: ref(false),
  };
  const feed = (evt: unknown) => handleStreamEvent(ctx as unknown as StreamEventContext, evt as never);
  return { feed, get msgs() { return msgs; } };
}

const skillCall = (id: string) => ({
  type: "assistant",
  message: { id: "msg_a", role: "assistant", content: [{ type: "tool_use", id, name: "Skill", input: { skill: "gamma:end" } }] },
});
const launched = (id: string) => ({
  type: "user",
  message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "Launching skill: gamma:end" }] },
});
const injected = (text: string, id?: string) => ({
  type: "user",
  isMeta: true,
  turnCompanion: true,
  ...(id ? { sourceToolUseID: id } : {}),
  message: { role: "user", content: [{ type: "text", text }] },
});

const userBubbles = (msgs: RenderedMessage[]) => msgs.filter((m) => m.role === "user" && !m.originLabel);

describe("B481 - a skill body that quotes his paste is not his message", () => {
  it("a model-called skill: the body goes to the Skill row, no bubble in his voice", () => {
    const h = harness();
    h.feed(skillCall("tu_1"));
    h.feed(launched("tu_1"));
    h.feed(injected(BODY, "tu_1"));
    expect(userBubbles(h.msgs)).toEqual([]);
    const skill = h.msgs.flatMap((m) => m.contentBlocks).find((b) => b.type === "tool_use");
    expect(skill).toMatchObject({ toolName: "Skill", skillBody: BODY });
  });

  it("an injected row with a paste and no pending skill is injected context, not his bubble", () => {
    const h = harness();
    h.feed(injected(BODY));
    expect(userBubbles(h.msgs)).toEqual([]);
    expect(h.msgs.every((m) => m.originLabel === "injected context")).toBe(true);
  });

  it("the same holds for the snippet-file paste shape", () => {
    const h = harness();
    h.feed(skillCall("tu_2"));
    h.feed(launched("tu_2"));
    h.feed(injected(SNIPPET_BODY, "tu_2"));
    expect(userBubbles(h.msgs)).toEqual([]);
  });

  it("his own paste is still his bubble, without the tag", () => {
    const h = harness();
    h.feed({ type: "user", origin: { kind: "human" }, message: { role: "user", content: [{ type: "text", text: `look at this\n\n${PASTE}\n` }] } });
    const mine = userBubbles(h.msgs);
    expect(mine).toHaveLength(1);
    const text = mine[0]!.contentBlocks.map((b) => (b.type === "text" ? b.text : "")).join("");
    expect(text).toContain("the notes he pasted");
    expect(text).not.toContain("<pasted_content");
  });
});
