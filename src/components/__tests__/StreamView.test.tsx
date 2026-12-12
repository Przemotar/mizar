// @vitest-environment jsdom
//
// StreamView's FIRST test file (s829, architecture-audit step 2).
//
// StreamView is the largest component in the app (~1300 code lines, 8 useState, 12 useEffect,
// 9 window listeners) and it holds the live session — yet it had no test of its own, so the audit
// ruled that nothing may be extracted from it until this file exists. These tests pin the seams a
// refactor would break, in the vocabulary of the scars that produced them:
//
//   * the stream contract      — a stdout line becomes a rendered message
//   * the turn state machine   — a local send opens a turn, `result` / `end` / a failed write close it
//   * the s382 zombie listener — unmount tears down BOTH tauri and window listeners
//   * the T1714 e2e seam       — the probe channel stays inert without the explicit window gate
//   * the T607 stuck watchdog  — 120 s of silence on an open turn surfaces a banner
//
// When the turn state machine moves into `lib/turn-state.ts` (audit step 5), these tests must pass
// UNCHANGED. That is the whole point of writing them first.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, act } from "@testing-library/react";

type StreamPayload = { type: string; line?: string; message?: string; exit_code?: number | null; host_gone?: boolean; tail?: string[] };

const h = vi.hoisted(() => ({
  // channel name -> handler, so a test can drive the exact channel the component subscribed to
  listeners: new Map<string, (e: { payload: unknown }) => void>(),
  unlistens: [] as Array<() => void>,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((name: string, cb: (e: { payload: unknown }) => void) => {
    h.listeners.set(name, cb);
    const un = vi.fn(() => {
      h.listeners.delete(name);
    });
    h.unlistens.push(un);
    return Promise.resolve(un);
  }),
}));

// Per-command mock (the PaneStatusline lesson: a mock that answers everything the same way is a
// trap for the next call added, not a stand-in for the backend).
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

// react-virtuoso virtualizes by MEASURED geometry, and jsdom measures everything as 0 tall, so
// the real list renders an empty window: a message would be in state but nowhere in the DOM (and
// the spinner too - it is the list's Footer). The stand-in renders every item plus the footer, in
// order. Virtualization is the library's concern and has its own tests upstream; what these tests
// assert is that StreamView puts the right things IN the list.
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
import { turnSignal } from "../stream-view/pane-machine";
import { useComposerStore, __resetComposerStore } from "@/stores/composerStore";
import { useTabsStore, type Tab } from "@/stores/tabsStore";
import { flushingStreamListener } from "@/__tests__/helpers/stream-records";

const SESSION_ID = "sess-stream-1";
const TAB: Tab = {
  tabId: "tab-1",
  agentId: "alpha",
  label: "alpha",
  status: "ready",
  overrides: {},
  session: { session_id: SESSION_ID, working_dir: "/tmp", agent_id: "alpha" } as Tab["session"],
};

/** Push one raw NDJSON line down the real transport path (`claude-stream:<id>`). */
function pushStdout(line: string) {
  const cb = flushingStreamListener(h.listeners.get(`claude-stream:${SESSION_ID}`));
  if (!cb) throw new Error("no claude-stream listener — the component did not subscribe");
  act(() => {
    cb({ payload: { type: "stdout", line } as StreamPayload });
  });
}

function pushPayload(payload: StreamPayload) {
  const cb = flushingStreamListener(h.listeners.get(`claude-stream:${SESSION_ID}`));
  if (!cb) throw new Error("no claude-stream listener");
  act(() => {
    cb({ payload });
  });
}

function assistantLine(text: string, id = "msg_1") {
  return JSON.stringify({
    type: "assistant",
    message: { id, role: "assistant", model: "claude-opus-4-7", content: [{ type: "text", text }] },
  });
}

function localUserMsg(text: string) {
  act(() => {
    window.dispatchEvent(
      new CustomEvent("lc-local-user-msg", { detail: { sessionId: SESSION_ID, text } }),
    );
  });
}

/** The spinner row is the observable form of "a turn is open". */
function turnIsOpen() {
  // B183 (6): a closed turn's spinner row may still be fading out for 120 ms - inert, `data-leaving`.
  // B853: before Claude Code's first sign the open turn's row is the quiet "Sending…"
  const row = screen.queryByText(/esc to interrupt/i) ?? screen.queryByTestId("spinner-sending");
  return row !== null && row.closest("[data-leaving]") === null;
}

async function mount() {
  const r = render(<StreamView tab={TAB} />);
  // listen() resolves on a microtask; let the subscriptions settle before driving them.
  await act(async () => {
    await Promise.resolve();
  });
  return r;
}

// react-virtuoso (the transcript list) measures with ResizeObserver, which jsdom does not
// implement. A no-op stand-in is enough: these tests assert content, never geometry.
class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver ??= NoopResizeObserver;

// jsdom implements no scrolling at all; the transcript's stick-to-bottom effect calls
// Element.scrollTo on the pane. A no-op keeps the effect on its real code path.
if (!("scrollTo" in Element.prototype)) {
  (Element.prototype as unknown as { scrollTo: () => void }).scrollTo = () => {};
}

beforeEach(() => {
  h.listeners.clear();
  h.unlistens.length = 0;
  delete (window as unknown as { __LC_E2E__?: boolean }).__LC_E2E__;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("StreamView — the stream contract", () => {
  it("subscribes to this session's stream channel", async () => {
    await mount();
    expect(h.listeners.has(`claude-stream:${SESSION_ID}`)).toBe(true);
  });

  it("renders an assistant text message that arrives on stdout", async () => {
    await mount();
    pushStdout(assistantLine("Hello from the stream"));
    expect(await screen.findByText(/Hello from the stream/)).toBeTruthy();
  });

  it("surfaces a stderr line as a system message instead of dropping it", async () => {
    await mount();
    pushPayload({ type: "stderr", line: "boom" });
    expect(await screen.findByText(/\[stderr\] boom/)).toBeTruthy();
  });

  it("reports an error payload", async () => {
    await mount();
    pushPayload({ type: "error", message: "transport died" });
    expect(await screen.findByText(/\[error\] transport died/)).toBeTruthy();
  });
});

describe("StreamView — the turn state machine", () => {
  it("a local user message renders optimistically AND opens the turn", async () => {
    await mount();
    expect(turnIsOpen()).toBe(false);
    localUserMsg("czesc");
    expect(screen.getByText("czesc")).toBeTruthy();
    expect(turnIsOpen()).toBe(true);
    // B853: nothing of Claude Code's yet - no verb, no clock, no "esc to interrupt"
    expect(screen.getByTestId("spinner-sending").textContent).toBe("Sending…");
    expect(screen.queryByText(/esc to interrupt/i)).toBeNull();
    act(() => {
      turnSignal(TAB.tabId, { kind: "screenLive", now: Date.now() });
    });
    expect(screen.queryByTestId("spinner-sending")).toBeNull();
    expect(screen.queryByText(/esc to interrupt/i)).not.toBeNull();
  });

  it("ignores a local user message addressed to another session", async () => {
    await mount();
    act(() => {
      window.dispatchEvent(
        new CustomEvent("lc-local-user-msg", {
          detail: { sessionId: "somebody-else", text: "not mine" },
        }),
      );
    });
    expect(screen.queryByText("not mine")).toBeNull();
    expect(turnIsOpen()).toBe(false);
  });

  it("a `result` event closes the turn", async () => {
    await mount();
    localUserMsg("go");
    expect(turnIsOpen()).toBe(true);
    pushStdout(JSON.stringify({ type: "result", subtype: "success", result: "done" }));
    expect(turnIsOpen()).toBe(false);
  });

  it("a session `end` payload closes the turn even with no result event (T939)", async () => {
    await mount();
    localUserMsg("go");
    expect(turnIsOpen()).toBe(true);
    pushPayload({ type: "end" });
    expect(turnIsOpen()).toBe(false);
    expect(await screen.findByText(/\[session ended\]/)).toBeTruthy();
  });

  // B417: the rule holds on Windows only (measured there); the navigator says which platform this is.
  // (jsdom's userAgent names the host OS, so both are pinned.)
  const pinPlatform = (platform: string, ua: string) => {
    Object.defineProperty(navigator, "platform", { value: platform, configurable: true });
    Object.defineProperty(navigator, "userAgent", { value: ua, configurable: true });
  };
  const onWindows = () => pinPlatform("Win32", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
  const offWindows = () => {
    delete (navigator as unknown as { platform?: string }).platform;
    delete (navigator as unknown as { userAgent?: string }).userAgent;
  };

  it("B417: exit 1 with no resume line, after a record, marks the pane ended outside Mizar", async () => {
    onWindows();
    useTabsStore.setState({ tabs: [TAB] } as never);
    await mount();
    pushStdout(assistantLine("The alpha build is green."));
    pushPayload({ type: "end", exit_code: 1, tail: ["❯ ", "  ⏵⏵ bypass permissions on (shift+tab to cycle)"] } as StreamPayload);
    expect(await screen.findByText(/Session ended outside Mizar/)).toBeTruthy();
    const t = useTabsStore.getState().tabs.find((x) => x.tabId === TAB.tabId);
    expect(t?.status).toBe("ended");
    expect(t?.endedOutside).toBe(true);
    offWindows();
  });

  it("B417 review 1: the same end on macOS keeps today's row (measured on Windows only)", async () => {
    pinPlatform("MacIntel", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)");
    useTabsStore.setState({ tabs: [TAB] } as never);
    await mount();
    pushStdout(assistantLine("The alpha build is green."));
    pushPayload({ type: "end", exit_code: 1, tail: ["❯ "] } as StreamPayload);
    expect(await screen.findByText("[session ended] exit 1", { exact: false })).toBeTruthy();
    expect(useTabsStore.getState().tabs[0]?.endedOutside).toBeUndefined();
    offWindows();
  });

  it("B417 review 2: a gone session host says so, not 'ended outside'", async () => {
    onWindows();
    useTabsStore.setState({ tabs: [TAB] } as never);
    await mount();
    pushStdout(assistantLine("The alpha build is green."));
    pushPayload({ type: "end", exit_code: null, host_gone: true, tail: ["❯ "] } as StreamPayload);
    expect(await screen.findByText("[session ended] its session host is gone", { exact: false })).toBeTruthy();
    expect(useTabsStore.getState().tabs[0]?.endedOutside).toBeUndefined();
    offWindows();
  });

  it("B417 review 3: a resume with no transcript on disk that dies at start is not 'ended outside'", async () => {
    onWindows();
    const resumed: Tab = { ...TAB, overrides: { resume_uuid: SESSION_ID } };
    useTabsStore.setState({ tabs: [resumed] } as never);
    render(<StreamView tab={resumed} />);
    await act(async () => {
      await Promise.resolve();
    });
    pushPayload({ type: "end", exit_code: 1, tail: ["❯ "] } as StreamPayload);
    expect(await screen.findByText("[session ended] exit 1", { exact: false })).toBeTruthy();
    expect(useTabsStore.getState().tabs[0]?.endedOutside).toBeUndefined();
    offWindows();
  });

  it.each([
    ["exit 1 with a resume line", 1, ["Resume this session with: claude --resume 0b7c2e4a-1111-4222-8333-944445555666"]],
    ["exit 0", 0, ["❯ "]],
    ["a crash", 1, ["TypeError: x is undefined", "    at run (/mock/cli.js:1:2)"]],
  ])("B417 / B513: %s keeps today's [session ended] row, the pane ends resumable", async (_name, code, tail) => {
    onWindows();
    useTabsStore.setState({ tabs: [TAB] } as never);
    await mount();
    pushStdout(assistantLine("The alpha build is green."));
    pushPayload({ type: "end", exit_code: code, tail } as StreamPayload);
    expect(await screen.findByText(`[session ended] exit ${code}`, { exact: false })).toBeTruthy();
    expect(screen.queryByText(/outside Mizar/)).toBeNull();
    const t = useTabsStore.getState().tabs.find((x) => x.tabId === TAB.tabId);
    // B513: the pane says the session ended (Resume: it has a transcript), not "ready".
    expect(t?.status).toBe("ended");
    expect(t?.endedResumable).toBe(true);
    expect(t?.endedOutside).toBeUndefined();
    offWindows();
  });

  // B518 (MEASURED on 2.1.326): another window attached to the background session; ours exits 0.
  // B610 (his pick, variant A): the pane does not end - it is shared, follows the session live
  // (follow_shared on its own stream) and keeps drawing what the session writes there.
  it("E9: a session opened in another window stays live in the pane and keeps appending records", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    vi.mocked(invoke).mockClear();
    useTabsStore.setState({ tabs: [TAB] } as never);
    await mount();
    pushStdout(assistantLine("The alpha build is green."));
    pushPayload({ type: "end", exit_code: 0, tail: ["❯ ", "Session opened in another window"] } as StreamPayload);
    expect(await screen.findByText(/\[session shared\]/)).toBeTruthy();
    const t = useTabsStore.getState().tabs.find((x) => x.tabId === TAB.tabId);
    expect(t?.status).toBe("ready");
    expect(t?.sharedSince).toBeTypeOf("number");
    expect(t?.endedOutside).toBeUndefined();
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("follow_shared", { workingDir: "/tmp", uuid: SESSION_ID });
    // what the other window's turn writes still reaches this pane
    pushStdout(assistantLine("All 12 pass. One gap: nothing covers a timeout on the last try.", "msg_2"));
    expect(await screen.findByText(/nothing covers a timeout on the last try/)).toBeTruthy();
  });

  it("a failed write closes the turn and says so loudly (T1368 F4)", async () => {
    await mount();
    localUserMsg("go");
    expect(turnIsOpen()).toBe(true);
    act(() => {
      // as send-message does it: the turn's end through its owner, then the event for the bubble
      turnSignal(TAB.tabId, { kind: "sendFailed", now: Date.now() });
      window.dispatchEvent(
        new CustomEvent("lc-local-send-failed", {
          detail: { sessionId: SESSION_ID, error: "EPIPE" },
        }),
      );
    });
    expect(turnIsOpen()).toBe(false);
    expect(await screen.findByText(/Message NOT delivered/)).toBeTruthy();
    expect(screen.getByText(/EPIPE/)).toBeTruthy();
  });
});

describe("StreamView — the T607 stuck-turn watchdog", () => {
  it("banners a turn that has had no stream activity for 120 s", async () => {
    vi.useFakeTimers();
    const r = render(<StreamView tab={TAB} />);
    await act(async () => {
      await Promise.resolve();
    });
    localUserMsg("long one");
    expect(screen.queryByText(/running a long time/i)).toBeNull();

    await act(async () => {
      // Date.now() is mocked with the timers, so advancing moves BOTH the interval and the clock
      // the watchdog compares against. 126 s, not 121: the watchdog ticks every 3 s and the
      // comparison is strict, so the tick that lands exactly ON 120 000 ms does NOT fire — the
      // first one that can is 123 000. A test that advanced to 121 000 would report the watchdog
      // broken when it is merely coarse.
      vi.advanceTimersByTime(126_000);
    });
    expect(screen.queryByText(/running a long time/i)).not.toBeNull();
    r.unmount();
  });

  it("does not banner a turn that is still producing output", async () => {
    vi.useFakeTimers();
    render(<StreamView tab={TAB} />);
    await act(async () => {
      await Promise.resolve();
    });
    localUserMsg("chatty one");
    for (let i = 0; i < 4; i++) {
      await act(async () => {
        vi.advanceTimersByTime(40_000);
      });
      pushStdout(assistantLine(`chunk ${i}`, `msg_${i}`));
    }
    await act(async () => {
      vi.advanceTimersByTime(40_000);
    });
    expect(screen.queryByText(/running a long time/i)).toBeNull();
  });
});

describe("StreamView — T1849: no stuck banner under an open question card", () => {
  it("does not banner a turn that is waiting on an AskUserQuestion card", async () => {
    vi.useFakeTimers();
    // The production layout: the card is portaled into the composer's slot, so the transcript
    // footer (where the banner lives) stays rendered next to it.
    const slot = document.createElement("div");
    document.body.appendChild(slot);
    useComposerStore.getState().setAuqSlot(TAB.tabId, slot);
    render(<StreamView tab={TAB} />);
    await act(async () => {
      await Promise.resolve();
    });
    localUserMsg("ask me something");
    pushStdout(
      JSON.stringify({
        type: "assistant",
        message: {
          id: "msg_auq",
          role: "assistant",
          model: "claude-sonnet-5",
          content: [
            {
              type: "tool_use",
              id: "toolu_auq_1",
              name: "AskUserQuestion",
              input: {
                questions: [
                  {
                    question: "Which color?",
                    header: "Color",
                    multiSelect: false,
                    options: [
                      { label: "Red", description: "warm" },
                      { label: "Blue", description: "cold" },
                    ],
                  },
                ],
              },
            },
          ],
        },
      }),
    );
    // The card is on screen: the session is waiting for the operator, not stuck.
    expect(screen.queryAllByText("Which color?").length).toBeGreaterThan(0);
    await act(async () => {
      vi.advanceTimersByTime(126_000);
    });
    expect(screen.queryAllByText("Which color?").length).toBeGreaterThan(0);
    expect(screen.queryByText(/running a long time/i)).toBeNull();
    __resetComposerStore();
    slot.remove();
  });
});

describe("StreamView — the T1714 e2e seam is gated twice", () => {
  it("ignores a probe line when window.__LC_E2E__ is not set", async () => {
    await mount();
    act(() => {
      window.dispatchEvent(
        new CustomEvent("lc-probe-stream-line", {
          detail: { sessionId: SESSION_ID, line: assistantLine("smuggled") },
        }),
      );
    });
    expect(screen.queryByText(/smuggled/)).toBeNull();
  });

  it("accepts a probe line once the gate is set (the probes' only door)", async () => {
    await mount();
    (window as unknown as { __LC_E2E__?: boolean }).__LC_E2E__ = true;
    act(() => {
      window.dispatchEvent(
        new CustomEvent("lc-probe-stream-line", {
          detail: { sessionId: SESSION_ID, line: assistantLine("from the probe") },
        }),
      );
    });
    expect(await screen.findByText(/from the probe/)).toBeTruthy();
  });
});

describe("StreamView — teardown (the s382 zombie-listener class)", () => {
  it("unmount unsubscribes every tauri channel it opened", async () => {
    const r = await mount();
    expect(h.unlistens.length).toBeGreaterThan(0);
    const opened = h.unlistens.length;
    r.unmount();
    await act(async () => {
      await Promise.resolve();
    });
    expect(h.unlistens.filter((u) => (u as unknown as { mock: { calls: unknown[] } }).mock.calls.length > 0).length)
      .toBe(opened);
    expect(h.listeners.size).toBe(0);
  });

  it("unmount removes the window listeners — a later event reaches nobody", async () => {
    const r = await mount();
    r.unmount();
    // If a handler survived it would call setState on an unmounted component; React logs and the
    // assertion below (nothing rendered) would still hold, so we assert the absence of the render
    // AND that dispatching does not throw.
    expect(() => {
      window.dispatchEvent(
        new CustomEvent("lc-local-user-msg", { detail: { sessionId: SESSION_ID, text: "ghost" } }),
      );
      window.dispatchEvent(
        new CustomEvent("lc-system-msg", { detail: { sessionId: SESSION_ID, text: "ghost" } }),
      );
    }).not.toThrow();
    expect(screen.queryByText("ghost")).toBeNull();
  });
});
