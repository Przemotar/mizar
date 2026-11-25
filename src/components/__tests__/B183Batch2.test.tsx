// @vitest-environment jsdom
//
// B183 batch 2 (docs/redesign/b183/SPEC.md, owner 2026-10-18: "build all of them as you
// recommend"): conversation and composer motion. Each effect plays on a LIVE change only - never
// on mount, a remount, history - and never under Motion Off.
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, cleanup, act, renderHook } from "@testing-library/react";
import { Messages } from "@/components/claude/Messages";
import { SpinnerPresence } from "@/components/claude/SpinnerPresence";
import { NewActionGroup } from "@/components/conversation/NewConversation";
import { PaneSessionContext } from "@/components/claude/pane-session-context";
import { useLiveArrivals } from "@/lib/use-live-arrivals";
import { lockSweepPhase, SWEEP_PERIOD_MS } from "@/lib/sweep-phase";
import { readFileSync } from "node:fs";
import { FRESH_MS } from "@/lib/fresh-rows";
import type { RenderedMessage } from "@/lib/claude-session";
import type { GroupItem } from "@/lib/action-grouping";

const user = (id: string, text: string, ts: number): RenderedMessage =>
  ({ id, role: "user", contentBlocks: [{ type: "text", text }], timestamp: ts, finalized: true }) as RenderedMessage;
const reply = (id: string, text: string, ts: number): RenderedMessage =>
  ({ id, role: "assistant", contentBlocks: [{ type: "text", text }], timestamp: ts, finalized: true }) as RenderedMessage;

const motionOff = () => document.documentElement.setAttribute("data-motion", "off");

beforeEach(() => {
  document.documentElement.removeAttribute("data-motion");
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("B183 (5): his sent message lands", () => {
  it("history is still; a row he sends now rises in with its own enter", () => {
    const history = [user("u1", "first", 1), reply("a1", "ok", 2)];
    const { container, rerender } = render(<Messages messages={history} />);
    expect(container.querySelector(".lc-msg-enter-own, .lc-msg-enter")).toBeNull();
    rerender(<Messages messages={[...history, user("user-local-1", "show me the diff", 3)]} />);
    expect(container.querySelectorAll(".lc-msg-enter-own")).toHaveLength(1);
    expect(container.querySelector(".lc-msg-enter-own")!.textContent).toContain("show me the diff");
  });

  it("Claude Code's echo is the same bubble: it does not land a second time", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(10_000);
    const history = [user("u1", "first", 1)];
    const { container, rerender } = render(<Messages messages={history} />);
    const sent = user("user-local-1", "go", 3);
    rerender(<Messages messages={[...history, sent]} />);
    expect(container.querySelectorAll(".lc-msg-enter-own")).toHaveLength(1);
    vi.setSystemTime(10_000 + FRESH_MS + 50);
    // the echo claims the bubble (same id, `echoClaimed`) after the moment passed
    rerender(<Messages messages={[...history, { ...sent, echoClaimed: true } as RenderedMessage]} />);
    expect(container.querySelector(".lc-msg-enter-own")).toBeNull();
  });

  it("on a PTY pane (no reply fade) his row still rises; the reply does not fade", () => {
    const history = [user("u1", "first", 1)];
    const { container, rerender } = render(<Messages messages={history} fadeReplies={false} />);
    rerender(<Messages messages={[...history, user("user-local-2", "next", 3), reply("a2", "done", 4)]} fadeReplies={false} />);
    expect(container.querySelectorAll(".lc-msg-enter-own")).toHaveLength(1);
    expect(container.querySelector(".lc-msg-enter")).toBeNull();
  });
});

describe("B183 (5, 6): the spinner row", () => {
  const props = (startedAt: number) => ({ startedAt });

  it("a turn that starts now fades in; a pane mounted onto a running turn does not", () => {
    const { container, rerender } = render(<SpinnerPresence open={false} {...props(0)} />);
    expect(container.querySelector("[data-testid='spinner-row']")).toBeNull();
    rerender(<SpinnerPresence open {...props(Date.now())} />);
    expect(container.querySelector(".lc-spin-enter")).not.toBeNull();
    cleanup();
    const mounted = render(<SpinnerPresence open {...props(Date.now())} />);
    expect(mounted.container.querySelector("[data-testid='spinner-row']")).not.toBeNull();
    expect(mounted.container.querySelector(".lc-spin-enter")).toBeNull();
  });

  it("a turn found running for a while (detected late) does not fade in", () => {
    const { container, rerender } = render(<SpinnerPresence open={false} {...props(0)} />);
    rerender(<SpinnerPresence open {...props(Date.now() - 5_000)} />);
    expect(container.querySelector("[data-testid='spinner-row']")).not.toBeNull();
    expect(container.querySelector(".lc-spin-enter")).toBeNull();
  });

  it("the turn's end fades the row out over 120 ms, then it is gone; a new turn takes it back", () => {
    vi.useFakeTimers();
    const t = Date.now();
    const { container, rerender } = render(<SpinnerPresence open {...props(t)} />);
    rerender(<SpinnerPresence open={false} {...props(0)} />);
    const leaving = container.querySelector("[data-testid='spinner-presence']")!;
    expect(leaving.className).toContain("lc-spin-leave");
    expect(leaving.querySelector("[data-testid='spinner-row']")).not.toBeNull();
    act(() => void vi.advanceTimersByTime(130));
    expect(container.querySelector("[data-testid='spinner-row']")).toBeNull();
    rerender(<SpinnerPresence open {...props(Date.now())} />);
    expect(container.querySelector(".lc-spin-leave")).toBeNull();
  });

  it("Motion Off: no fade in, and the end is a cut", () => {
    motionOff();
    const { container, rerender } = render(<SpinnerPresence open={false} {...props(0)} />);
    rerender(<SpinnerPresence open {...props(Date.now())} />);
    expect(container.querySelector(".lc-spin-enter")).toBeNull();
    rerender(<SpinnerPresence open={false} {...props(0)} />);
    expect(container.querySelector("[data-testid='spinner-row']")).toBeNull();
  });
});

describe("B183 (5): a send queued for after this turn rises into the tray", () => {
  it("items there at mount are not arrivals; one added now is, for a moment", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000);
    const { result, rerender } = renderHook(({ keys }) => useLiveArrivals(keys), { initialProps: { keys: ["a"] } });
    expect(result.current("a")).toBe(false);
    rerender({ keys: ["a", "b"] });
    expect(result.current("b")).toBe(true);
    vi.setSystemTime(1_000 + FRESH_MS + 1);
    rerender({ keys: ["a", "b"] });
    expect(result.current("b")).toBe(false);
  });

  it("Motion Off, or a render the caller marks as not live (a draft put back), arrives nothing", () => {
    const { result, rerender } = renderHook(({ keys, skip }) => useLiveArrivals(keys, skip), { initialProps: { keys: [] as string[], skip: false } });
    rerender({ keys: ["x"], skip: true });
    expect(result.current("x")).toBe(false);
    motionOff();
    rerender({ keys: ["x", "y"], skip: false });
    expect(result.current("y")).toBe(false);
  });
});

describe("B183 (6): a stopped subagent row's sweep fades where it is", () => {
  it("each row's sweep is locked to one clock, once, when the row is attached", () => {
    const now = vi.spyOn(performance, "now").mockReturnValue(12_345.4);
    const li = document.createElement("li");
    lockSweepPhase(li);
    expect(li.style.getPropertyValue("--lc-sweep-delay")).toBe("-345ms");
    now.mockReturnValue(13_999);
    lockSweepPhase(li); // a re-render: kept, or the light would jump
    expect(li.style.getPropertyValue("--lc-sweep-delay")).toBe("-345ms");
    lockSweepPhase(null);
    now.mockRestore();
  });

  it("the stopped row keeps the running sweep (same clock) and fades it; the working row runs on that clock", () => {
    const styles = readFileSync("src/styles.css", "utf8");
    const shell = readFileSync("src/shell.css", "utf8");
    const end = styles.slice(styles.indexOf(".lc-subagent-row[data-sweep-end] .lc-subagent-sweep::after"));
    expect(end.slice(0, end.indexOf("}"))).toMatch(
      /animation: lc-sig-sweep 2s ease-in-out var\(--lc-sweep-delay, 0s\) infinite, lc-b183-sweep-out var\(--motion-fast\) var\(--ease-out\) forwards;/,
    );
    const working = shell.slice(shell.indexOf(".lc-subagent-row[data-working] .lc-subagent-sweep::after {"));
    expect(working.slice(0, working.indexOf("}"))).toMatch(/animation: lc-sig-sweep 2s ease-in-out var\(--lc-sweep-delay, 0s\) infinite;/);
    expect(SWEEP_PERIOD_MS).toBe(2000);
  });
});

describe("B183 (6): a finished tool group's gloss fades out instead of being cut", () => {
  const S = "s-b183";
  const tool = (id: string, done: boolean): GroupItem => ({
    kind: "tool",
    msgId: "a1",
    block: {
      type: "tool_use",
      toolUseId: id,
      toolName: "Bash",
      input: { command: "pnpm test" },
      ...(done ? { result: { content: "ok", isError: false } } : {}),
    },
  } as GroupItem);
  const group = (done: boolean) => (
    <PaneSessionContext.Provider value={S}>
      <NewActionGroup items={[tool("t1", true), tool("t2", done)]} />
    </PaneSessionContext.Provider>
  );

  it("running -> done keeps the gloss for its 120 ms fade, then plain text", () => {
    vi.useFakeTimers();
    const { container, rerender } = render(group(false));
    expect(container.querySelector(".lc-shim")).not.toBeNull();
    expect(container.querySelector(".lc-shim.is-ending")).toBeNull();
    rerender(group(true));
    expect(container.querySelector(".lc-shim.is-ending")).not.toBeNull();
    act(() => void vi.advanceTimersByTime(130));
    expect(container.querySelector(".lc-shim")).toBeNull();
  });

  it("a group that mounts finished, or finishes under Motion Off, has no gloss to fade", () => {
    const done = render(group(true));
    expect(done.container.querySelector(".lc-shim")).toBeNull();
    cleanup();
    motionOff();
    const { container, rerender } = render(group(false));
    rerender(group(true));
    expect(container.querySelector(".lc-shim")).toBeNull();
  });
});
