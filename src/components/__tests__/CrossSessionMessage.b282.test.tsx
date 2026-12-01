// @vitest-environment jsdom
//
// B282 (owner request 2026-10-22): a message from another Claude Code session rendered as HIS blue
// bubble with the raw `<cross-session-message from="…">` tags. It is that session's card now: a
// head naming the session, the mode as a badge, the body as Markdown, the address only in a
// tooltip. Live, one delivery is two records (the enqueue and an `isMeta` `peer` user record): one
// card. On a resumed history only the `peer` record exists, and it was hidden as injected context.
//
// FAILS BEFORE: the wrapper went through the user bubble verbatim, and the resumed record was
// labelled "injected context" (hidden by the list).
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, act } from "@testing-library/react";
import { UserTextMessage } from "../claude/messages/UserTextMessage";
import { MID_TURN_LABEL } from "@/lib/queue-operation";
import { classifyUserTurn } from "@/lib/user-turn-origin";
import { transcriptToRenderedMessages } from "@/lib/message-reducers";

const h = vi.hoisted(() => ({
  listeners: new Map<string, (e: { payload: unknown }) => void>(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((name: string, cb: (e: { payload: unknown }) => void) => {
    h.listeners.set(name, cb);
    return Promise.resolve(() => h.listeners.delete(name));
  }),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn((cmd: string) => {
    if (cmd === "read_claude_md_size") return Promise.resolve(0);
    if (cmd === "list_slash_commands") return Promise.resolve([]);
    return Promise.resolve(null);
  }),
}));

vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readResumeTranscript: vi.fn(async () => []),
  backfillObservabilityFromTranscript: vi.fn(async () => undefined),
  ptySendKeys: vi.fn(async () => undefined),
}));

vi.mock("react-virtuoso", () => ({
  Virtuoso: ({ data, itemContent, context }: {
    data?: unknown[];
    itemContent?: (i: number, d: unknown, ctx: unknown) => unknown;
    context?: unknown;
  }) => (
    <div data-testid="virtuoso-stub">
      {(data ?? []).map((d, i) => (
        <div key={i}>{itemContent?.(i, d, context) as React.ReactNode}</div>
      ))}
    </div>
  ),
}));

import { StreamView } from "../stream-view/StreamView";
import type { Tab } from "@/stores/tabsStore";
import { flushingStreamListener } from "@/__tests__/helpers/stream-records";

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver ??= NoopResizeObserver;

afterEach(cleanup);

const FROM = "uds:\\\\.\\pipe\\LOCAL\\cc-msg-0123456789abcdef0123456789abcdef";
const BODY = "One more mail in your inbox. Read it with `inbox` / `read`.";
const WRAP = (body = BODY, attrs = `from="${FROM}" from-name="alpha-ab" from-mode="bypass"`) =>
  `<cross-session-message ${attrs}>\n${body}\n</cross-session-message>`;
const PEER_TEXT = `Another Claude session sent a message:\n${WRAP()}`;
const PEER = "cross-session message";
const PEER_ORIGIN = { kind: "peer", from: FROM, name: "alpha-ab", fromMode: "bypass", body: BODY };

describe("B282 - the card", () => {
  it("names the session, badges the mode, renders the body as Markdown, keeps the address in a tooltip", () => {
    const { container } = render(<UserTextMessage text={WRAP()} originLabel={PEER} peerMidTurn />);
    const card = screen.getByTestId("cross-session-message");
    expect(screen.getByTestId("cross-session-message-sender").textContent).toBe("Message from session alpha-ab");
    expect(screen.getByTestId("cross-session-message-mode").textContent).toBe("bypass");
    expect(screen.getByTestId("cross-session-message-head").getAttribute("title")).toContain(FROM);
    // the address is never in the visible text
    expect(card.textContent).not.toContain("cc-msg-");
    // Markdown: inline code is code
    expect([...card.querySelectorAll("code")].map((c) => c.textContent)).toEqual(["inbox", "read"]);
    expect(container.textContent).not.toContain("<cross-session-message");
    expect(container.querySelector(".lc-user-msg")).toBeNull();
    // mid-turn stays a fact on the card, not his bubble's badge
    expect(screen.getByTestId("cross-session-message-midturn")).toBeTruthy();
    expect(container.textContent).not.toContain(MID_TURN_LABEL);
  });

  it("falls back to a short form of the address when there is no name; no badge without a mode", () => {
    render(<UserTextMessage text={WRAP(BODY, `from="${FROM}"`)} originLabel={PEER} />);
    expect(screen.getByTestId("cross-session-message-sender").textContent).toBe("Message from session cc-msg-01234…");
    expect(screen.queryByTestId("cross-session-message-mode")).toBeNull();
    expect(screen.queryByTestId("cross-session-message-midturn")).toBeNull();
  });

  it("two wrappers are two cards; text around them stays visible, labelled, never his bubble", () => {
    const { container } = render(
      <UserTextMessage text={`Also check this.\n${WRAP("first")}\n${WRAP("second", `from="${FROM}" from-name="beta"`)}`} originLabel={PEER} />,
    );
    const cards = screen.getAllByTestId("cross-session-message");
    expect(cards).toHaveLength(2);
    expect(cards[1]!.textContent).toContain("Message from session beta");
    const strips = container.querySelectorAll(".lc-user-msg");
    expect(strips).toHaveLength(1);
    expect(strips[0]!.textContent).toBe("cross-session messageAlso check this.");
  });

  it("B285 (a): a body quoting a whole wrapper is ONE card, and the quote shows as text inside it", () => {
    const quoted = WRAP("the inner one", `from="uds:other" from-name="beta"`);
    const text = `Another Claude session sent a message:\n${WRAP(`Look at what I got:\n${quoted}\nWhy?`)}`;
    const { container } = render(<UserTextMessage text={text} originLabel={PEER} />);
    const cards = screen.getAllByTestId("cross-session-message");
    expect(cards).toHaveLength(1);
    expect(screen.getByTestId("cross-session-message-sender").textContent).toBe("Message from session alpha-ab");
    expect(cards[0]!.textContent).toContain("Look at what I got:");
    expect(cards[0]!.textContent).toContain("the inner one");
    expect(cards[0]!.textContent).toContain("Why?");
    expect(cards[0]!.textContent, "the quoted tags stay visible as text").toContain("<cross-session-message from=");
    expect(container.querySelector(".lc-user-msg"), "a strip for the outer message's head or tail").toBeNull();
  });

  it("a malformed wrapper stays raw text", () => {
    const text = `<cross-session-message from="${FROM}">\nhalf a message`;
    const { container } = render(<UserTextMessage text={text} originLabel={PEER} />);
    expect(screen.queryByTestId("cross-session-message")).toBeNull();
    expect(container.querySelector(".lc-user-msg")!.textContent).toContain("half a message");
  });
});

describe("B282 - only rows the stream marked draw the card (review finding 2)", () => {
  // FAILS BEFORE: every user row was parsed, so a wrapper he typed or pasted became a card.
  it.each([
    ["typed", null],
    ["typed mid-turn", MID_TURN_LABEL],
  ])("a wrapper he %s stays his bubble, text as typed", (_name, label) => {
    const { container } = render(<UserTextMessage text={WRAP()} originLabel={label} />);
    expect(screen.queryByTestId("cross-session-message")).toBeNull();
    expect(container.querySelector(".lc-user-msg")!.textContent).toContain("<cross-session-message from=");
  });

  it("caps a long mode badge, whole in its tooltip (review finding 3)", () => {
    render(<UserTextMessage text={WRAP(BODY, `from="${FROM}" from-mode="averyveryverylongmodename"`)} originLabel={PEER} />);
    const badge = screen.getByTestId("cross-session-message-mode");
    expect(badge.textContent).toBe("averyveryverylo…");
    expect(badge.getAttribute("title")).toContain("averyveryverylongmodename");
  });
});

describe("B282 - classification and the resumed history", () => {
  it("the peer record is a cross-session message, not injected context", () => {
    const r = classifyUserTurn({ type: "user", isMeta: true, origin: PEER_ORIGIN, message: { role: "user", content: [{ type: "text", text: PEER_TEXT }] } });
    expect(r).toEqual({ kind: "peer", label: "cross-session message" });
  });

  it("a peer record with neither wrapper stays injected context", () => {
    expect(classifyUserTurn({ isMeta: true, origin: { kind: "peer" }, message: { content: "Another Claude session sent a message:\nhi" } }).kind).toBe("injected");
  });

  it("the replay shows it, and two in a row stay two cards", () => {
    const rec = (ts: string, body: string) =>
      ({
        role: "user",
        timestamp: ts,
        is_meta: true,
        origin_kind: "peer",
        blocks: [{ kind: "text", text: `Another Claude session sent a message:\n${WRAP(body)}` }],
      }) as Parameters<typeof transcriptToRenderedMessages>[0][number];
    const out = transcriptToRenderedMessages([rec("2026-10-22T10:00:00Z", "one"), rec("2026-10-22T10:00:30Z", "two")]);
    expect(out).toHaveLength(2);
    expect(out.map((m) => m.originLabel)).toEqual(["cross-session message", "cross-session message"]);
  });
});

describe("B282 - live: one delivery, one card", () => {
  const SESSION_ID = "sess-xsession";
  const TAB: Tab = {
    tabId: "tab-xsession",
    agentId: "agent",
    label: "agent",
    status: "ready",
    overrides: {},
    session: { session_id: SESSION_ID, working_dir: "/opt/mock", agent_id: "agent" } as Tab["session"],
  };
  const push = (obj: unknown) => {
    const cb = flushingStreamListener(h.listeners.get(`claude-stream:${SESSION_ID}`));
    if (!cb) throw new Error("no claude-stream listener");
    act(() => cb({ payload: { type: "stdout", line: JSON.stringify(obj) } }));
  };
  const enqueue = { type: "queue-operation", operation: "enqueue", content: WRAP(), timestamp: "2026-10-22T10:00:00.000Z", sessionId: SESSION_ID };
  const peer = { type: "user", isMeta: true, origin: PEER_ORIGIN, message: { role: "user", content: [{ type: "text", text: PEER_TEXT }] } };
  const mount = async () => {
    render(<StreamView tab={TAB} />);
    await act(async () => {
      await Promise.resolve();
    });
  };

  it.each([
    ["enqueue, then the peer record", [enqueue, peer]],
    ["the peer record, then the enqueue", [peer, enqueue]],
    ["the peer record alone", [peer]],
  ])("%s", async (_name, records) => {
    await mount();
    for (const r of records) push(r);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getAllByTestId("cross-session-message")).toHaveLength(1);
    expect(document.body.textContent).not.toContain("<cross-session-message");
    // queued while a turn ran exactly when an enqueue was involved
    expect(screen.queryAllByTestId("cross-session-message-midturn")).toHaveLength(records.includes(enqueue) ? 1 : 0);
  });

  const reply = (n: number) => ({ type: "assistant", message: { id: `b282-r${n}`, role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: `reply ${n}` }] } });
  const settle = () =>
    act(async () => {
      await Promise.resolve();
    });

  // Review finding 1. FAILS BEFORE: the second delivery matched the first card and drew nothing.
  it("the same message sent twice is two cards", async () => {
    await mount();
    for (const r of [enqueue, peer, reply(1), { ...enqueue, timestamp: "2026-10-22T10:01:00.000Z" }, peer]) push(r);
    await settle();
    expect(screen.getAllByTestId("cross-session-message")).toHaveLength(2);
  });

  // Review finding 3. FAILS BEFORE: the look-back was 8 rows, so the peer record drew a second card.
  it("twins more than 8 rows apart are still one card", async () => {
    await mount();
    push(enqueue);
    for (let i = 0; i < 12; i++) push(reply(i));
    push(peer);
    await settle();
    expect(screen.getAllByTestId("cross-session-message")).toHaveLength(1);
  });

  // Review finding 2, live: a wrapper he types while a turn runs is his tray bubble, then his row.
  it("a wrapper he types is his own row, not a card", async () => {
    await mount();
    push({ type: "user", origin: { kind: "human" }, message: { role: "user", content: [{ type: "text", text: WRAP() }] } });
    await settle();
    expect(screen.queryAllByTestId("cross-session-message")).toHaveLength(0);
    expect(document.body.textContent).toContain("<cross-session-message from=");
  });

  // B118 twin: a subagent's message is the same pair of records; now that its `peer` record is
  // shown (on resume it is the only one), live it must not draw a second card either.
  it.each([["enqueue first", false], ["peer record first", true]])("a subagent's message is one card live (%s)", async (_name, peerFirst) => {
    await mount();
    const env = '<agent-message from="a1437a00d608c6824">\nCommit id correction: 5d06045.\n</agent-message>';
    const enq = { type: "queue-operation", operation: "enqueue", content: env, timestamp: "2026-10-22T10:00:00.000Z", sessionId: SESSION_ID };
    const rec = { type: "user", isMeta: true, origin: { kind: "peer", from: "a1437a00d608c6824", name: "general-purpose", body: "Commit id correction: 5d06045." }, message: { role: "user", content: `Another Claude session sent a message:\n${env}` } };
    for (const r of peerFirst ? [rec, enq] : [enq, rec]) push(r);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getAllByTestId("agent-message")).toHaveLength(1);
  });

  it("the address survives the transport: a nameless message is headed by its short form", async () => {
    await mount();
    const text = WRAP(BODY, `from="${FROM}"`);
    push({ type: "user", isMeta: true, origin: { kind: "peer", from: FROM, body: BODY }, message: { role: "user", content: [{ type: "text", text }] } });
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByTestId("cross-session-message-sender").textContent).toBe("Message from session cc-msg-01234…");
  });
});
