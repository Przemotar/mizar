// @vitest-environment jsdom
// B929 (D0096): the start hooks Claude Code stopped are ONE folded row with their names and limits;
// a freeze of the window is a small toast that goes by itself after 10 s.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/pty-auto-write", () => ({ ptyClearInputLine: () => Promise.resolve() }));

import { StallNotice, STALL_TOAST_MS } from "@/components/app/StallNotice";
import { SystemTextMessage } from "@/components/claude/messages/SystemTextMessage";
import { handleAttachmentEvent } from "@/components/stream-view/handle-system-event";
import type { StreamEventContext } from "@/components/stream-view/event-context";
import type { RenderedMessage } from "@/lib/claude-session";
import { hookName, SLOW_HOOKS_TITLE } from "@/lib/start-hooks";
import { VIEW_STALL_EVENT } from "@/lib/view-health-rules";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const stopped = (command: string, timeoutMs: number, hookEvent = "SessionStart") => ({
  type: "attachment",
  attachment: { type: "hook_cancelled", hookName: `${hookEvent}:startup`, hookEvent, command, durationMs: 18420, timedOut: true, timeoutMs },
});

describe("B929 slow start hooks", () => {
  it("are one row; a slow hook of another event keeps its own line", () => {
    let msgs: RenderedMessage[] = [];
    const line = vi.fn();
    const ctx = { setMessages: (f: (p: RenderedMessage[]) => RenderedMessage[]) => (msgs = f(msgs)), appendSystemMsg: line } as unknown as StreamEventContext;
    handleAttachmentEvent(ctx, stopped('"/mock/bin/python.exe" "/mock/mail/on_start.py" --map "/mock/find.py"', 10_000) as never);
    handleAttachmentEvent(ctx, stopped('sh "${CLAUDE_PLUGIN_ROOT}/hooks/session-start.sh"', 5_000) as never);
    handleAttachmentEvent(ctx, stopped("http hook", 2_000, "UserPromptSubmit") as never);
    expect(line).toHaveBeenCalledTimes(1);
    expect(msgs).toHaveLength(1);
    const b = msgs[0]!.contentBlocks[0] as { text: string; title?: string };
    expect(b.title).toBe(SLOW_HOOKS_TITLE);
    render(<SystemTextMessage text={b.text} title={b.title} />);
    expect(screen.getByTestId("slow-hooks-toggle").textContent).toContain("2 start hooks were too slow and were skipped");
    expect(screen.queryAllByTestId("slow-hook")).toHaveLength(0);
    fireEvent.click(screen.getByTestId("slow-hooks-toggle"));
    expect(screen.getAllByTestId("slow-hook").map((r) => r.textContent)).toEqual(["on_start.pylimit 10 s", "session-start.sh (plugin)limit 5 s"]);
  });

  it("a hook with no script is named by its program, else by its event", () => {
    expect(hookName('"/mock/deck.exe" --claude-hook', "SessionStart")).toBe("deck.exe");
    expect(hookName("http hook", "SessionStart:startup")).toBe("SessionStart:startup");
  });
});

describe("B929 the freeze toast", () => {
  const freeze = () => act(() => void window.dispatchEvent(new CustomEvent(VIEW_STALL_EVENT, { detail: { ms: 8260, at: Date.now(), doing: null } })));

  it("goes by itself, but not under the pointer", () => {
    vi.useFakeTimers();
    render(<StallNotice />);
    freeze();
    fireEvent.mouseEnter(screen.getByTestId("stall-notice"));
    act(() => void vi.advanceTimersByTime(STALL_TOAST_MS * 2));
    expect(screen.getByTestId("stall-notice").textContent).toContain("Mizar froze for 8.3 s");
    fireEvent.mouseLeave(screen.getByTestId("stall-notice"));
    act(() => void vi.advanceTimersByTime(STALL_TOAST_MS + 1));
    expect(screen.queryByTestId("stall-notice")).toBeNull();
  });
});
