// @vitest-environment jsdom
//
// B118 (owner report 2026-10-12 00:19): a subagent's SendMessage to the main session rendered as
// HIS blue bubble with the raw `<agent-message from="…">` tags. Both shapes Claude Code 2.1.296
// writes (the queue-operation enqueue and the isMeta `peer` user record) are read as the agent's.
//
// FAILS BEFORE: the envelope went through the user bubble verbatim.
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { UserTextMessage } from "../claude/messages/UserTextMessage";
import { parseAgentMessage } from "@/lib/agent-message";
import { MID_TURN_LABEL } from "@/lib/queue-operation";
import { classifyUserTurn } from "@/lib/user-turn-origin";
import { transcriptToRenderedMessages } from "@/lib/message-reducers";

vi.mock("../claude/Markdown", () => ({ Markdown: ({ children }: { children: string }) => <div data-testid="md">{children}</div> }));

afterEach(cleanup);

const ENQUEUE = '<agent-message from="a1437a00d608c6824">\nCommit id correction: the restoring commit is 5d06045, not 0ea8b97.\n</agent-message>';
const PEER_RECORD = `Another Claude session sent a message:\n${ENQUEUE}`;

describe("B118 - a subagent's message is the agent's, not his bubble", () => {
  it.each([
    ["the queue-operation enqueue", ENQUEUE],
    ["the peer user record", PEER_RECORD],
  ])("parses %s", (_name, text) => {
    expect(parseAgentMessage(text)).toEqual({
      from: "a1437a00d608c6824",
      body: "Commit id correction: the restoring commit is 5d06045, not 0ea8b97.",
    });
  });

  it("a message that only quotes the tag is not an envelope", () => {
    expect(parseAgentMessage('Why does the pane show <agent-message from="x">hi</agent-message> to me?')).toBeNull();
    expect(parseAgentMessage("plain words")).toBeNull();
  });

  // B282 twin (2026-10-22): on a resumed history only the `peer` record exists (the enqueue is not
  // replayed), and as "injected context" the list hid it - the message vanished on resume.
  // FAILS BEFORE: classified `injected`, labelled "injected context".
  it("the peer record is a peer message, not injected context", () => {
    const r = classifyUserTurn({
      type: "user",
      isMeta: true,
      origin: { kind: "peer", from: "a1437a00d608c6824", name: "general-purpose" },
      message: { role: "user", content: PEER_RECORD },
    });
    expect(r.kind).toBe("peer");
    expect(r.label).not.toBe("injected context");
  });

  it("the replay shows it as the agent's card, and two in a row stay two cards", () => {
    const rec = (ts: string, body: string) =>
      ({
        role: "user",
        timestamp: ts,
        is_meta: true,
        origin_kind: "peer",
        blocks: [{ kind: "text", text: `Another Claude session sent a message:\n<agent-message from="a1437a00d608c6824">\n${body}\n</agent-message>` }],
      }) as Parameters<typeof transcriptToRenderedMessages>[0][number];
    const out = transcriptToRenderedMessages([rec("2026-10-22T10:00:00Z", "one"), rec("2026-10-22T10:00:30Z", "two")]);
    expect(out).toHaveLength(2);
    expect(out.every((m) => m.originLabel && m.originLabel !== "injected context")).toBe(true);
    const { container } = render(<UserTextMessage text={(out[1]!.contentBlocks[0] as { text: string }).text} originLabel={out[1]!.originLabel} />);
    expect(screen.getByTestId("md").textContent).toBe("two");
    expect(container.querySelector(".lc-user-msg")).toBeNull();
  });

  it("renders the sender and the body, with no tags and no user bubble", () => {
    // B282: the stream marks the row (the enqueue branch / the peer origin) - only then a card.
    const { container } = render(<UserTextMessage text={ENQUEUE} originLabel="cross-session message" peerMidTurn />);
    expect(screen.getByTestId("agent-message-head").textContent).toBe("Message from subagent a1437a00");
    expect(screen.getByTestId("md").textContent).toBe("Commit id correction: the restoring commit is 5d06045, not 0ea8b97.");
    expect(container.textContent).not.toContain("<agent-message");
    expect(container.querySelector(".lc-user-msg")).toBeNull();
    expect(container.textContent).not.toContain(MID_TURN_LABEL);
  });

  // B282 review finding 2: the parse was ungated, so an envelope he typed or pasted became a card.
  // FAILS BEFORE.
  it.each([["typed", null], ["typed mid-turn", MID_TURN_LABEL]])("an envelope he %s stays his bubble", (_name, label) => {
    const { container } = render(<UserTextMessage text={ENQUEUE} originLabel={label} />);
    expect(screen.queryByTestId("agent-message")).toBeNull();
    expect(container.querySelector(".lc-user-msg")).not.toBeNull();
    expect(screen.getByTestId("md").textContent).toContain('<agent-message from="a1437a00d608c6824">');
  });
});
