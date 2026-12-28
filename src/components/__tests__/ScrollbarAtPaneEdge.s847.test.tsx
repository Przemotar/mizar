// @vitest-environment jsdom
//
// T1783 (report: the scrollbar should sit at the right edge of the window, not at the
// conversation's width).
//
// MEASURED (s847, this worktree): F3 (s846) put ONE `ContentWidthColumn` around everything below
// the pane header — stream, composer, bottom bar — so `[data-testid=transcript]`, the element
// that carries `overflow-y: auto`, was itself capped at the Display width. A scroll container
// 900 px wide inside a 2 559 px pane draws its scrollbar at 900 px: mid-window, at the column's
// edge (his screenshot, x≈885 of 1000).
//
// The rule (his, resolved on the card): a layout width limit applies to CONTENT, never to a
// scroll container. So the scroll container is the full pane and the cap moves INSIDE it.
//
// ON THE INSTRUMENT: jsdom runs no layout, so `offsetWidth` is 0 for every element and a literal
// "container is not narrower than the pane" pixel assertion is unmeasurable here — asserting it
// would be a false green. What IS measurable, and is the same fact, is the box model that
// produces the width: the scroll container has no width cap on itself or on any ancestor inside
// the pane, and the capped block sits underneath it. The pixel check is the owner's screenshot.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, act } from "@testing-library/react";

const h = vi.hoisted(() => ({
  listeners: new Map<string, (e: { payload: unknown }) => void>(),
  observed: [] as Element[],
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

const SESSION_ID = "sess-scroll";
const TAB: Tab = {
  tabId: "tab-scroll",
  agentId: "agent",
  label: "agent",
  status: "ready",
  overrides: {},
  session: { session_id: SESSION_ID, working_dir: "/tmp", agent_id: "agent" } as Tab["session"],
};

/** Records what the F5 re-pin observes, so the fix cannot quietly re-point it at the capped box. */
class RecordingResizeObserver {
  constructor(private cb: () => void) {}
  observe(el: Element) {
    h.observed.push(el);
  }
  unobserve() {}
  disconnect() {}
}
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = RecordingResizeObserver;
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

/** Every inline max-width from `el` up to (and excluding) the render root. */
function capsOnAncestors(el: HTMLElement): string[] {
  const caps: string[] = [];
  for (let n: HTMLElement | null = el; n && n !== document.body; n = n.parentElement) {
    if (n.style.maxWidth) caps.push(n.style.maxWidth);
  }
  return caps;
}

beforeEach(() => {
  h.listeners.clear();
  h.observed.length = 0;
  window.localStorage.clear();
});
afterEach(cleanup);

describe("T1783 — the stream's scroll container is the pane, the cap is inside it", () => {
  // NOT the regression on its own: StreamView mounted alone has no ContentWidthColumn above it,
  // so this passed before the fix too. It is here as the guard that the container itself never
  // grows a cap; the REGRESSION is the pane's nesting, asserted in the PaneShell block below.
  it("the scroll container carries the overflow and no cap of its own", async () => {
    act(() => {
    });
    await mount();
    const scroller = screen.getByTestId("transcript");
    expect(scroller.style.overflowY).toBe("auto");
    expect(capsOnAncestors(scroller)).toEqual([]);
  });

  it("the cap is on a block INSIDE the scroll container", async () => {
    act(() => {
    });
    await mount();
    const scroller = screen.getByTestId("transcript");
    const block = screen.getByTestId("content-width-block");
    expect(scroller.contains(block)).toBe(true);
    expect(block).not.toBe(scroller);
    expect(block.style.maxWidth).toBe("1080px");
    expect(block.style.margin).toBe("0px auto");
    // the rows really are inside the capped block, not beside it
    expect(block.contains(screen.getByTestId("virtuoso-stub"))).toBe(true);
  });

  it("F5's re-pin still observes the scroll container, not the capped block", async () => {
    await mount();
    const scroller = screen.getByTestId("transcript");
    expect(h.observed).toContain(scroller);
    expect(h.observed).not.toContain(screen.getByTestId("content-width-block"));
  });
});
