// @vitest-environment jsdom
//
// B75 (report 2026-10-06 15:26, built 0.1.40): an image sent with NO text stayed in Claude Code's
// input line as `[Image #2]`; Claude Code sat idle while the pane showed a running turn and the amber
// unsent-text row. The bubble of an image sent alone has no words (its path is left out of it), and
// `composerHoldsBubble` gave up on an empty bubble text - so the stranded-send join (T1813, T1855)
// never ran: no extra Enter, no "not sent", and the spinner kept the lie.
// FAILS BEFORE: no Enter is re-sent and the spinner stays.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, act } from "@testing-library/react";

const h = vi.hoisted(() => ({
  listeners: new Map<string, (e: { payload: unknown }) => void>(),
  onComposer: null as null | ((text: string | null) => void),
  sendKeys: vi.fn(async () => undefined),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((name: string, cb: (e: { payload: unknown }) => void) => {
    h.listeners.set(name, cb);
    return Promise.resolve(vi.fn(() => h.listeners.delete(name)));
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
  ptySendKeys: h.sendKeys,
}));

vi.mock("@/components/terminal/PtyLiveStatus", () => ({
  PtyLiveStatus: (props: { onComposer?: (t: string | null) => void }) => {
    h.onComposer = props.onComposer ?? null;
    return null;
  },
}));

vi.mock("react-virtuoso", () => ({
  Virtuoso: ({ data, itemContent, context, components }: {
    data?: unknown[];
    itemContent?: (i: number, d: unknown, ctx: unknown) => unknown;
    context?: unknown;
    components?: { Footer?: (p: { context?: unknown }) => unknown };
  }) => {
    const Footer = components?.Footer;
    return (
      <div data-testid="virtuoso-stub">
        {(data ?? []).map((d, i) => (
          <div key={i}>{itemContent?.(i, d, context) as React.ReactNode}</div>
        ))}
        {Footer ? (Footer({ context }) as React.ReactNode) : null}
      </div>
    );
  },
}));

import { StreamView } from "../stream-view/StreamView";
import type { Tab } from "@/stores/tabsStore";
import { __resetDeliveryStoreForTests, DELIVERY_GRACE_MS } from "@/stores/messageDeliveryStore";
import { ATTACHMENT_ONLY_JOIN_MS, composerHoldsBubble, findStrandedBubble, STRANDED_ENTER_WAIT_MS } from "@/lib/stranded-send";

const SESSION_ID = "sess-b75";
const TAB: Tab = {
  tabId: "tab-b75",
  agentId: "tutor",
  label: "tutor",
  status: "ready",
  overrides: {},
  session: { session_id: SESSION_ID, working_dir: "/tmp", agent_id: "tutor" } as Tab["session"],
};

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver ??= NoopResizeObserver;
if (!("scrollTo" in Element.prototype)) {
  (Element.prototype as unknown as { scrollTo: () => void }).scrollTo = () => {};
}


beforeEach(() => {
  vi.useFakeTimers();
  __resetDeliveryStoreForTests();
  h.sendKeys.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});


/** The payload of an image sent alone is its path; the bubble keeps no words of it. */
const PATH = "C:\\tmp\\clip-1.png";
const INPUT_LINE = "[Image #2]";

async function sendImageAlone() {
  render(<StreamView tab={TAB} />);
  await act(async () => {
    await Promise.resolve();
  });
  act(() => {
    window.dispatchEvent(
      new CustomEvent("lc-local-user-msg", {
        detail: { sessionId: SESSION_ID, text: PATH, attachmentPaths: [PATH] },
      }),
    );
  });
}

describe("B75 - an image sent alone whose Enter was lost", () => {
  it("an input line of placeholders holds an attachment-only bubble, and nothing else", () => {
    expect(composerHoldsBubble("", INPUT_LINE, 1)).toBe(true);
    expect(composerHoldsBubble("", "[Image #1] [Image #2]", 2)).toBe(true);
    expect(composerHoldsBubble("", INPUT_LINE, 0)).toBe(false); // no attachment: still nothing
    expect(composerHoldsBubble("", "[Image #2]run the migration", 1)).toBe(false); // words he did not send
    expect(composerHoldsBubble("", "", 1)).toBe(false);
    expect(composerHoldsBubble("look at this", INPUT_LINE, 1)).toBe(false); // T1855 rule unchanged
  });

  it("the join is kept to the send that just happened", () => {
    const e = { bubbleId: "b1", state: "unknown" as const, text: "", attachments: 1, sessionId: "s1", at: 1000 };
    expect(findStrandedBubble([e], "s1", INPUT_LINE, 1000 + 5_000)).toBe("b1");
    expect(findStrandedBubble([e], "s1", INPUT_LINE, 1000 + ATTACHMENT_ONLY_JOIN_MS + 1)).toBeNull();
  });

  it("gets ONE more Enter; still in the input line after it = the unsent card, never a running turn", async () => {
    await sendImageAlone();
    act(() => {
      h.onComposer?.(INPUT_LINE);
    });
    act(() => {
      vi.advanceTimersByTime(DELIVERY_GRACE_MS + 100);
    });
    expect(h.sendKeys).toHaveBeenCalledTimes(1);
    expect(h.sendKeys).toHaveBeenCalledWith(SESSION_ID, "\r", "stranded-enter");
    act(() => {
      vi.advanceTimersByTime(STRANDED_ENTER_WAIT_MS + 100);
    });
    expect(h.sendKeys).toHaveBeenCalledTimes(1);
    // B183 (6): a stopped spinner may still fade out (inert, data-leaving) - no RUNNING spinner
    expect(document.querySelector("[data-testid='spinner-presence']:not([data-leaving]) [data-testid='spinner-row']")).toBeNull();
    expect(screen.getByTestId("delivery-unsent")).toBeTruthy();
  });

  it("an image he leaves in the input long after an unconfirmed image send gets no Enter", async () => {
    await sendImageAlone();
    act(() => {
      vi.advanceTimersByTime(ATTACHMENT_ONLY_JOIN_MS + 1000);
    });
    act(() => {
      h.onComposer?.("[Image #3]");
    });
    act(() => {
      vi.advanceTimersByTime(STRANDED_ENTER_WAIT_MS + 100);
    });
    expect(h.sendKeys).not.toHaveBeenCalled();
  });
});
