// @vitest-environment jsdom
//
// T1769 points 7 + 8 (owner, s845 16:04), in the pane that shows them.
//
//   7. The session header card must follow a mid-session `/model`. FAILS BEFORE: it read the
//      spawn's `system.init` model, which `/model claude-opus-5` does not touch - so the card said
//      "Fable with medium effort" over a session the statusline already reported as Opus 5. The
//      card now reads the SAME derivation the statusline publishes (`liveModelStore`).
//   8. A subtle jump-to-end control, only when he is more than one screen from the end, with the
//      count of what arrived meanwhile. FAILS BEFORE: there was no way back but the wheel.
//
// The harness (mocks for the tauri event/core bridges and a Virtuoso stand-in) mirrors
// `StreamView.test.tsx`; jsdom measures nothing, so the scroll geometry is set explicitly.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, act, fireEvent } from "@testing-library/react";

const h = vi.hoisted(() => ({
  listeners: new Map<string, (e: { payload: unknown }) => void>(),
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
import { useLiveModelStore } from "@/stores/liveModelStore";
import type { Tab } from "@/stores/tabsStore";
import { flushingStreamListener } from "@/__tests__/helpers/stream-records";

const SESSION_ID = "sess-t1769";
const TAB: Tab = {
  tabId: "tab-1",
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

async function mount() {
  const r = render(<StreamView tab={TAB} />);
  await act(async () => {
    await Promise.resolve();
  });
  return r;
}

/** The session's own `system.init` — the model the pane was SPAWNED with. */
function pushInit(model: string) {
  const cb = flushingStreamListener(h.listeners.get(`claude-stream:${SESSION_ID}`));
  if (!cb) throw new Error("no claude-stream listener");
  act(() => {
    cb({
      payload: {
        type: "stdout",
        line: JSON.stringify({
          type: "system",
          subtype: "init",
          session_id: SESSION_ID,
          model,
          tools: [],
          mcp_servers: [],
          plugins: [],
        }),
      },
    });
  });
}

/** jsdom has no layout: set the geometry the control reads, then fire the event it listens to. */
function setScroll({ scrollTop, scrollHeight, clientHeight }: { scrollTop: number; scrollHeight: number; clientHeight: number }) {
  const el = screen.getByTestId("transcript");
  for (const [k, v] of Object.entries({ scrollTop, scrollHeight, clientHeight })) {
    Object.defineProperty(el, k, { value: v, configurable: true, writable: true });
  }
  act(() => {
    fireEvent.scroll(el);
  });
  return el;
}

beforeEach(() => {
  h.listeners.clear();
  useLiveModelStore.getState().clearAll();
});
afterEach(cleanup);

describe("point 7 — the session header card follows a mid-session /model", () => {
  it("THE CASE: the card names the model the session is running now, not the one it started on", async () => {
    await mount();
    pushInit("claude-fable-5");
    expect(await screen.findByText("Fable 5")).toBeTruthy();
    // What `/model claude-opus-5` produces: the statusline's derivation publishes the new model.
    act(() => {
      useLiveModelStore.getState().setLiveModel(SESSION_ID, {
        model: "claude-opus-5",
        modelObserved: true,
        effort: "high",
        effortSource: "transcript",
      });
    });
    expect(await screen.findByText("Opus 5")).toBeTruthy();
    expect(screen.queryByText("Fable 5")).toBeNull();
  });

  it("the effort comes with it, and says where it came from", async () => {
    await mount();
    pushInit("claude-fable-5");
    act(() => {
      useLiveModelStore.getState().setLiveModel(SESSION_ID, {
        model: "claude-opus-5",
        modelObserved: true,
        effort: "high",
        effortSource: "transcript",
      });
    });
    const effort = await screen.findByText("with high effort");
    expect(effort.getAttribute("title")).toMatch(/newest assistant turn/i);
  });

  it("with nothing observed yet, the spawn's own model still shows", async () => {
    await mount();
    pushInit("claude-fable-5");
    expect(await screen.findByText("Fable 5")).toBeTruthy();
  });
});

describe("point 8 — the jump-to-end control", () => {
  it("THE CASE: more than one screen from the end, a control appears and scrolls back", async () => {
    await mount();
    expect(screen.queryByTestId("jump-to-end")).toBeNull();
    const el = setScroll({ scrollTop: 0, scrollHeight: 3000, clientHeight: 800 });
    const jump = await screen.findByTestId("jump-to-end");
    const scrollTo = vi.fn();
    (el as unknown as { scrollTo: typeof scrollTo }).scrollTo = scrollTo;
    fireEvent.click(jump);
    // B183 (24): the jump is instant (then the last screen settles up), no smooth scroll
    expect(scrollTo).toHaveBeenCalledWith({ top: 3000 });
  });

  // R06 (2026-09-29): the scroller's geometry is read once per frame (rAF), not inside the scroll
  // event, so an assertion waits for the frame that follows the scroll.
  const nextFrame = () => act(() => new Promise<void>((r) => requestAnimationFrame(() => r())));

  it("one screen is not enough — an ordinary scroll up leaves the stream alone", async () => {
    await mount();
    setScroll({ scrollTop: 2400, scrollHeight: 3000, clientHeight: 800 });
    await nextFrame();
    expect(screen.queryByTestId("jump-to-end")).toBeNull();
  });

  it("at the end it is gone", async () => {
    await mount();
    setScroll({ scrollTop: 0, scrollHeight: 3000, clientHeight: 800 });
    await nextFrame();
    expect(screen.getByTestId("jump-to-end")).toBeTruthy();
    setScroll({ scrollTop: 2200, scrollHeight: 3000, clientHeight: 800 });
    await nextFrame();
    expect(screen.queryByTestId("jump-to-end")).toBeNull();
  });

  it("counts the messages that arrived while he was up there", async () => {
    await mount();
    setScroll({ scrollTop: 0, scrollHeight: 3000, clientHeight: 800 });
    await screen.findByTestId("jump-to-end");
    const cb = flushingStreamListener(h.listeners.get(`claude-stream:${SESSION_ID}`))!;
    for (const text of ["one", "two"]) {
      act(() => {
        cb({
          payload: {
            type: "stdout",
            line: JSON.stringify({
              type: "assistant",
              message: { id: `m_${text}`, role: "assistant", model: "claude-fable-5", content: [{ type: "text", text }] },
            }),
          },
        });
      });
    }
    expect((await screen.findByTestId("jump-to-end")).textContent).toContain("2");
  });
});
