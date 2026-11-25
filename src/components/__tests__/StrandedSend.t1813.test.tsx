// @vitest-environment jsdom
//
// T1813 (report: "I sent a message, it was typed into the terminal but never sent, and the
// launcher shows it as sent"). His message ended with `kod\`; Claude Code read
// backslash + Enter as a newline, so the text stayed in its input line. The pane showed
// "UNKNOWN - WRITTEN, NOT CONFIRMED", the amber "Unsent text in claude's terminal input" bar AND a
// running spinner with the long-turn warning - the last one a lie.
//
// FAILS BEFORE: nothing joined the unconfirmed bubble with the input-line mirror, so the spinner
// row stayed mounted and the bubble never said "not sent". (The byte-level half - the submit write
// no longer ends in `\` + CR - is pinned in Rust: `pty::a_trailing_backslash_never_sits_right_before_the_submit_cr`.)

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, act, fireEvent } from "@testing-library/react";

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
import { composerHoldsBubble, findStrandedBubble, STRANDED_ENTER_WAIT_MS } from "@/lib/stranded-send";

const SESSION_ID = "sess-t1813";
const TAB: Tab = {
  tabId: "tab-t1813",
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

/** His message, verbatim from the screenshot. */
const SENT = "You can open that file yourself - and you should whenever you review my code\\";
/** What Claude Code's input line read afterwards: the backslash eaten, a newline in its place. */
const INPUT_LINE = "You can open that file yourself - and you should whenever you review my code";

beforeEach(() => {
  vi.useFakeTimers();
  __resetDeliveryStoreForTests();
  h.sendKeys.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("T1813 - a send stranded in claude's input line", () => {
  it("THE CASE: unconfirmed + still in the input line = 'not sent', and no running spinner", async () => {
    render(<StreamView tab={TAB} />);
    await act(async () => {
      await Promise.resolve();
    });
    act(() => {
      window.dispatchEvent(
        new CustomEvent("lc-local-user-msg", { detail: { sessionId: SESSION_ID, text: SENT } }),
      );
    });
    // The send armed a turn, as it does for every send.
    expect(screen.queryByTestId("spinner-row")).not.toBeNull();

    // Claude Code never recorded it; its input line still holds the text.
    act(() => {
      h.onComposer?.(INPUT_LINE);
    });
    act(() => {
      vi.advanceTimersByTime(DELIVERY_GRACE_MS + 100);
    });
    // T1855: first ONE more Enter; the text is still there after the wait, so it is unsent.
    expect(h.sendKeys).toHaveBeenCalledWith(SESSION_ID, "\r", "stranded-enter");
    act(() => {
      vi.advanceTimersByTime(STRANDED_ENTER_WAIT_MS + 100);
    });
    h.sendKeys.mockClear();

    // B183 (6): a stopped spinner may still fade out (inert, data-leaving) - no RUNNING spinner
    expect(document.querySelector("[data-testid='spinner-presence']:not([data-leaving]) [data-testid='spinner-row']")).toBeNull();
    expect(screen.getByTestId("delivery-unsent")).toBeTruthy();
    expect(screen.queryByTestId("delivery-unknown")).toBeNull();

    // One click sends it: a single Enter into the PTY, nothing else.
    fireEvent.click(screen.getByTestId("tui-composer-send"));
    expect(h.sendKeys).toHaveBeenCalledWith(SESSION_ID, "\r", "composer-send");
  });

  it("an unconfirmed send whose text is NOT in the input line keeps its turn (it may still land)", async () => {
    render(<StreamView tab={TAB} />);
    await act(async () => {
      await Promise.resolve();
    });
    act(() => {
      window.dispatchEvent(
        new CustomEvent("lc-local-user-msg", { detail: { sessionId: SESSION_ID, text: "hello there" } }),
      );
    });
    act(() => {
      vi.advanceTimersByTime(DELIVERY_GRACE_MS + 100);
    });
    expect(screen.queryByTestId("spinner-row")).not.toBeNull();
    expect(screen.getByTestId("delivery-unknown")).toBeTruthy();
    expect(screen.queryByTestId("tui-composer-send")).toBeNull();
    // T1882 item 4: passes alone; timed out at 5 s only under full-suite load (s851, twice).
  }, 20_000);
});

describe("T1813 - the matcher", () => {
  it("matches the bubble against the input line, backslash and wrapping aside", () => {
    expect(composerHoldsBubble(SENT, INPUT_LINE)).toBe(true);
    expect(composerHoldsBubble(SENT, INPUT_LINE + "\n")).toBe(true);
    // The input line cut to its first visual row still names the message.
    expect(composerHoldsBubble(SENT, "You can open that file")).toBe(true);
    // Different words, or a too-short coincidence, do not.
    expect(composerHoldsBubble(SENT, "something else entirely")).toBe(false);
    expect(composerHoldsBubble(SENT, "Sam")).toBe(false);
    expect(composerHoldsBubble(SENT, null)).toBe(false);
  });

  it("only an `unknown` bubble of THIS session can be stranded (pending is our own 350 ms park)", () => {
    const base = { text: SENT, at: 1 };
    const entries = [
      { ...base, bubbleId: "a", state: "pending" as const, sessionId: SESSION_ID },
      { ...base, bubbleId: "b", state: "unknown" as const, sessionId: "other" },
      { ...base, bubbleId: "c", state: "delivered" as const, sessionId: SESSION_ID },
    ];
    expect(findStrandedBubble(entries, SESSION_ID, INPUT_LINE)).toBeNull();
    entries.push({ ...base, bubbleId: "d", state: "unknown" as const, sessionId: SESSION_ID });
    expect(findStrandedBubble(entries, SESSION_ID, INPUT_LINE)).toBe("d");
  });
});
