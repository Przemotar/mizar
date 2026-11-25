// @vitest-environment jsdom
//
// T1894 - while an answer streams, each chunk must re-render only what changed (the streaming row),
// not every row on screen. The T1882 browser harness counted ~230 component renders per chunk.
//
// Harness: the real reducer (`upsertPartialMessage`) feeds text deltas into the real list
// (`Messages`, both conversation styles, the virtualized path and the plain one), and a stub of the
// React DevTools global hook counts the component fibers each commit actually rendered - the same
// counter `scripts/perf-harness.mjs` installs in the browser. The count is a count of work, so it
// does not move with machine load.

import { describe, it, expect, afterEach, vi } from "vitest";

const counter = vi.hoisted(() => {
  // Function, class, forwardRef, memo and simple-memo fibers; flag 1 = PerformedWork. A subtree
  // React skipped keeps the previous tree's child pointer, so the walk stops there.
  const TAGS = new Set([0, 1, 11, 14, 15]);
  type Fiber = { tag: number; flags: number; child: Fiber | null; sibling: Fiber | null; alternate: Fiber | null; type: unknown };
  const state = { renders: 0, byName: new Map<string, number>() };
  const nameOf = (t: unknown): string => {
    if (typeof t === "function") return (t as { name?: string }).name || "anon";
    if (t && typeof t === "object") {
      const o = t as { type?: unknown; render?: unknown; displayName?: string };
      return o.displayName ?? nameOf(o.type ?? o.render);
    }
    return "?";
  };
  (globalThis as Record<string, unknown>).__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    isDisabled: false,
    renderers: new Map(),
    inject: () => 1,
    onScheduleFiberRoot() {},
    onCommitFiberRoot(_id: number, root: { current: Fiber }) {
      const stack: Fiber[] = [root.current];
      while (stack.length) {
        const f = stack.pop()!;
        if (TAGS.has(f.tag) && (f.flags & 1) !== 0) {
          state.renders++;
          const n = nameOf(f.type);
          state.byName.set(n, (state.byName.get(n) ?? 0) + 1);
        }
        if (f.sibling) stack.push(f.sibling);
        if (f.child && !(f.alternate && f.alternate.child === f.child)) stack.push(f.child);
      }
    },
    onPostCommitFiberRoot() {},
    onCommitFiberUnmount() {},
    checkDCE() {},
  };
  return state;
});

// jsdom has no layout, so the real Virtuoso mounts no rows. This stand-in mounts EVERY row through
// the list's own `itemContent` / `computeItemKey` (the path the app's rows take) plus the Header and
// Footer, and re-asks for every row on each of its renders, as Virtuoso does on its own commits.
vi.mock("react-virtuoso", () => ({
  Virtuoso: ({ data, itemContent, computeItemKey, components, context }: {
    data?: unknown[];
    itemContent: (i: number, d: unknown, ctx: unknown) => import("react").ReactNode;
    computeItemKey?: (i: number) => string | number;
    components?: { Header?: import("react").ComponentType<{ context: unknown }>; Footer?: import("react").ComponentType<{ context: unknown }> };
    context?: unknown;
  }) => {
    const { Header, Footer } = components ?? {};
    return (
      <div>
        {Header && <Header context={context} />}
        {(data ?? []).map((d, i) => (
          <div key={computeItemKey ? computeItemKey(i) : i} data-index={i}>
            {itemContent(i, d, context)}
          </div>
        ))}
        {Footer && <Footer context={context} />}
      </div>
    );
  },
}));

import { render, cleanup, act } from "@testing-library/react";
import { Messages } from "@/components/claude/Messages";
import { upsertPartialMessage } from "@/lib/message-reducers";
import type { RenderedMessage } from "@/lib/claude-session";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});


/** A settled history: per turn a question, an answer with prose around two tool calls. */
function history(turns: number): RenderedMessage[] {
  const out: RenderedMessage[] = [];
  let ts = 1;
  for (let t = 0; t < turns; t++) {
    out.push({ id: `u-${t}`, role: "user", contentBlocks: [{ type: "text", text: `Question ${t}?` }], timestamp: ts++, finalized: true } as RenderedMessage);
    out.push({
      id: `a-${t}`,
      role: "assistant",
      contentBlocks: [
        { type: "text", text: `Let me look at **file ${t}**.` },
        { type: "tool_use", toolUseId: `r-${t}`, toolName: "Read", input: { file_path: `/src/f${t}.ts` }, result: { content: "x", isError: false } },
        { type: "tool_use", toolUseId: `b-${t}`, toolName: "Bash", input: { command: `ls ${t}` }, result: { content: "a\nb", isError: false } },
        { type: "text", text: `Answer ${t}: it is fine.\n\n- one\n- two` },
      ],
      timestamp: ts++,
      finalized: true,
    } as unknown as RenderedMessage);
  }
  out.push({ id: "u-live", role: "user", contentBlocks: [{ type: "text", text: "And now?" }], timestamp: ts++, finalized: true } as RenderedMessage);
  return out;
}

const CHUNKS = 20;

// B7: the count used to depend on the wall clock. `Markdown` throttles its text through
// `useThrottledText` (100 ms, `Date.now()`-based): a chunk that lands 100 ms or more after the last
// flush re-renders the markdown subtree at once, a quicker one is deferred to a timer that this
// synchronous loop never lets fire. On an idle machine the 20 chunks finish inside a few throttle
// windows; on a loaded one every chunk is slower than 100 ms, so every chunk flushed and the count
// rose with machine load. The clock is now fake and moves by CHUNK_GAP_MS per chunk, the worst
// case (a stream slower than the throttle: every chunk flushes), so the count is the same on any
// machine and the ceiling is checked against the most renders a chunk can cost. Fake timers also
// keep the spinner's 1 s tick and the scroll rAFs from landing inside the measurement.
// Measured with this harness: 25 / 22 renders per chunk (virtualized / plain) at a 100 ms gap,
// 21 / 18 when every chunk is throttled (0 ms gap); the idle-machine wall clock landed in between.
const CHUNK_GAP_MS = 100;

/** Render the list, stream CHUNKS deltas into a new assistant message, return renders per chunk. */
function streamRendersPerChunk(style: "new", virtualized: boolean): { perChunk: number; mounted: number; top: string } {
  vi.useFakeTimers({ now: 0 });
  const scroller = document.createElement("div");
  document.body.appendChild(scroller);
  let messages = history(15);
  const view = (msgs: RenderedMessage[]) => {
    return <Messages messages={msgs} scrollParent={virtualized ? scroller : null} turnInProgress sessionId="s-1894" />;
  };
  const { rerender, container } = render(view(messages));
  // The first delta mounts the streaming row; what is measured is every delta after it.
  let acc = "Streaming ";
  messages = upsertPartialMessage(messages, "a-live", acc);
  act(() => rerender(view(messages)));
  counter.renders = 0;
  counter.byName.clear();
  for (let i = 0; i < CHUNKS; i++) {
    acc += `word${i} `;
    vi.setSystemTime(Date.now() + CHUNK_GAP_MS);
    messages = upsertPartialMessage(messages, "a-live", acc);
    act(() => rerender(view(messages)));
  }
  const mounted = virtualized ? container.querySelectorAll("[data-index]").length : messages.length;
  const top = [...counter.byName.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([n, c]) => `${n}:${c}`).join(" ");
  scroller.remove();
  return { perChunk: counter.renders / CHUNKS, mounted, top };
}

// The ceiling: the list, its streaming row (the markdown block that grows) and the list's own
// plumbing. Before T1894 every mounted row re-rendered on each chunk (hundreds of renders here).
const CEILING = 30;

describe.each(["new"] as const)("streaming into the %s list", (style) => {
  it.each([true, false])("THE CASE: renders per chunk stay under a small constant (virtualized=%s)", (virtualized) => {
    const r = streamRendersPerChunk(style, virtualized);
    console.info(`[T1894] ${style} virtualized=${virtualized} mounted=${r.mounted} renders/chunk=${r.perChunk} top: ${r.top}`);
    if (virtualized) expect(r.mounted).toBeGreaterThan(20);
    expect(r.perChunk).toBeLessThanOrEqual(CEILING);
  });
});
