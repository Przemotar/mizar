// @vitest-environment jsdom
//
// T1855 (owner s850 20:56, screenshot `image-message-stuck-in-cc-input.png`): a message sent with an
// image attachment stayed in Claude Code's input line as `[Image #6]Jest.  co mam tu wpisac?`; the
// pane showed a running turn for 2m 39s and the long-turn warning instead of the unsent-text card.
// The first Enter reached Claude Code while it was still taking in the image.
// FAILS BEFORE: the `[Image #6]` placeholder kept the input line from matching the bubble, so the
// send was never seen as stranded (spinner stayed, no Enter re-sent, no unsent card).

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
import { composerHoldsBubble, STRANDED_ENTER_WAIT_MS } from "@/lib/stranded-send";

const SESSION_ID = "sess-t1855";
const TAB: Tab = {
  tabId: "tab-t1855",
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


/** The bubble (the launcher leaves the attachment path out of it) and CC's input line, verbatim. */
const SENT = "Jest. co mam tu wpisac?";
const INPUT_LINE = "[Image #6]Jest.  co mam tu wpisac?";

async function sendAndStrand() {
  render(<StreamView tab={TAB} />);
  await act(async () => {
    await Promise.resolve();
  });
  act(() => {
    window.dispatchEvent(new CustomEvent("lc-local-user-msg", { detail: { sessionId: SESSION_ID, text: SENT } }));
  });
  act(() => {
    h.onComposer?.(INPUT_LINE);
  });
  act(() => {
    vi.advanceTimersByTime(DELIVERY_GRACE_MS + 100);
  });
}

describe("T1855 - a send with an image whose Enter was lost", () => {
  it("the input line with an image placeholder is the bubble's text", () => {
    expect(composerHoldsBubble(SENT, INPUT_LINE)).toBe(true);
    expect(composerHoldsBubble(SENT, "[Pasted text #2 +40 lines]Jest. co mam tu wpisac?")).toBe(true);
    expect(composerHoldsBubble(SENT, "[Image #6]")).toBe(false);
  });

  it("gets ONE more Enter once the input line shows the whole message; submitted = no card", async () => {
    await sendAndStrand();
    expect(h.sendKeys).toHaveBeenCalledTimes(1);
    expect(h.sendKeys).toHaveBeenCalledWith(SESSION_ID, "\r", "stranded-enter");
    // Claude Code takes it: the input line empties.
    act(() => {
      h.onComposer?.(null);
    });
    act(() => {
      vi.advanceTimersByTime(STRANDED_ENTER_WAIT_MS + 100);
    });
    expect(h.sendKeys).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("delivery-unsent")).toBeNull();
    expect(screen.queryByTestId("tui-composer-send")).toBeNull();
  });

  it("still in the input line after the one extra Enter = the unsent card, never a running turn", async () => {
    await sendAndStrand();
    act(() => {
      vi.advanceTimersByTime(STRANDED_ENTER_WAIT_MS + 100);
    });
    expect(h.sendKeys).toHaveBeenCalledTimes(1); // bounded: one extra Enter, no loop
    // B183 (6): a stopped spinner may still fade out (inert, data-leaving) - no RUNNING spinner
    expect(document.querySelector("[data-testid='spinner-presence']:not([data-leaving]) [data-testid='spinner-row']")).toBeNull();
    expect(screen.getByTestId("delivery-unsent")).toBeTruthy();
    expect(screen.getByTestId("tui-composer-send")).toBeTruthy();
  });
});
