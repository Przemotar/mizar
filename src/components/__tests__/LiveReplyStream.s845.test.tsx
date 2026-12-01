// @vitest-environment jsdom
//
// T1764 (card L19) — the swap, in the pane.
//
//   1. While the block is IN FLIGHT (a turn is open, the terminal is printing, no transcript row
//      yet) the bubble holds the fragment mirrored from the screen, with its "streaming" marker.
//   2. When the transcript row lands, the fragment is GONE and the markdown block is what remains —
//      one bubble, a content swap, never both at once.
//
// FAILS BEFORE: there was no fragment at all; the pane showed a spinner until the whole block
// landed (and a simulated typewriter then faked a reveal of the finished text).
//
// `PtyLiveStatus` is stubbed: it owns a real xterm buffer and a 100 ms poll, neither of which jsdom
// can host, and what this test drives is the CALLBACK it publishes — the same seam the live
// parser's own tests (`pty-reply.s845.test.ts`) feed from real captured screens.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, act, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({
  listeners: new Map<string, (e: { payload: unknown }) => void>(),
  onReply: null as null | ((text: string | null, above?: boolean, anchor?: { kind: "echo"; text: string }) => void),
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
  ptySendKeys: vi.fn(async () => undefined),
}));

vi.mock("@/components/terminal/PtyLiveStatus", () => ({
  PtyLiveStatus: (props: { onReply?: (t: string | null, above?: boolean, anchor?: { kind: "echo"; text: string }) => void }) => {
    h.onReply = props.onReply ?? null;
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
import { flushingStreamListener } from "@/__tests__/helpers/stream-records";

const SESSION_ID = "sess-l19";
const TAB: Tab = {
  tabId: "tab-l19",
  agentId: "alpha",
  label: "alpha",
  status: "ready",
  overrides: {},
  session: { session_id: SESSION_ID, working_dir: "/tmp", agent_id: "alpha" } as Tab["session"],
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

/** The first line of the measured fixture, as the terminal prints it. */
const FRAGMENT =
  "The sea is salty because water continuously erodes rocks and minerals on land, dissolving salts";
/** The same answer as the transcript records it — one block, not wrapped at 200 columns. */
const TRANSCRIPT_TEXT =
  "The sea is salty because water continuously erodes rocks and minerals on land, dissolving " +
  "salts like sodium and chloride that get carried to the ocean by rivers and streams.";

async function mount() {
  const r = render(<StreamView tab={TAB} />);
  await act(async () => {
    await Promise.resolve();
  });
  return r;
}

/** Open a turn the way the operator does. */
function sendLocally() {
  act(() => {
    window.dispatchEvent(
      new CustomEvent("lc-local-user-msg", { detail: { sessionId: SESSION_ID, text: "why?" } }),
    );
  });
}

/** What the hidden terminal buffer reports, one frame at a time. */
function mirror(text: string | null) {
  act(() => {
    // B604: the screen the fragment is read from carries the echo of the message sent
    h.onReply?.(text, false, { kind: "echo", text: "why?" });
  });
}

/** The transcript row landing — the same stdout path the real transport uses. */
function transcriptRow(text: string) {
  const cb = flushingStreamListener(h.listeners.get(`claude-stream:${SESSION_ID}`));
  if (!cb) throw new Error("no claude-stream listener");
  act(() => {
    cb({
      payload: {
        type: "stdout",
        line: JSON.stringify({
          type: "assistant",
          message: { id: "m_1", role: "assistant", model: "claude-haiku-4-5", content: [{ type: "text", text }] },
        }),
      },
    });
  });
}

beforeEach(() => {
  h.listeners.clear();
  h.onReply = null;
});
afterEach(cleanup);

describe("the live reply fragment", () => {
  it("THE CASE: it is on screen while the block is in flight, with no STREAMING badge (B52)", async () => {
    await mount();
    sendLocally();
    expect(screen.queryByTestId("live-reply-fragment")).toBeNull();
    mirror(FRAGMENT);
    const bubble = screen.getByTestId("live-reply-fragment");
    expect(bubble.textContent).toContain("The sea is salty because");
    expect(screen.queryByTestId("live-reply-marker")).toBeNull();
    expect(bubble.textContent).not.toMatch(/streaming/i);
  });

  it("it grows with the screen instead of restarting", async () => {
    await mount();
    sendLocally();
    mirror(FRAGMENT);
    mirror(`${FRAGMENT}\nthe ocean, the salt remains dissolved in the water`);
    // B43: the fragment renders through Markdown, which throttles a growing text to ~10 updates/s.
    await waitFor(() =>
      expect(screen.getByTestId("live-reply-fragment").textContent).toContain("the salt remains dissolved"),
    );
  });

  it("THE SWAP: the transcript row replaces it, and the two are never both on screen", async () => {
    await mount();
    sendLocally();
    mirror(FRAGMENT);
    expect(screen.getByTestId("live-reply-fragment")).toBeTruthy();
    transcriptRow(TRANSCRIPT_TEXT);
    // The screen still shows the same text (CC does not erase it) — but the pane must not.
    expect(screen.queryByTestId("live-reply-fragment")).toBeNull();
    expect(screen.getByText(/get carried to the ocean by rivers and streams/)).toBeTruthy();
  });

  it("a screen with nothing to mirror shows nothing", async () => {
    await mount();
    sendLocally();
    mirror(FRAGMENT);
    mirror(null);
    expect(screen.queryByTestId("live-reply-fragment")).toBeNull();
  });
});
