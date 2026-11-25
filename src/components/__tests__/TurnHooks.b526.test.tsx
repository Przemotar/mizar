// @vitest-environment jsdom
//
// B526 (owner 2026-11-18, the maintainer's pick H2): "Hooks (2): a hook produced output" came after almost every
// turn (an HTTP hook answering `{}` counts as output) and never said which hook or what it answered.
// Now the end hooks wait for the done line, which carries "· 2 hooks" and opens each answer; only an
// error or a stopped turn keeps a row of its own. Records: the shapes 2.1.327 writes (neutral words).

import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { handleAttachmentEvent, handleSystemEvent } from "@/components/stream-view/handle-system-event";
import type { StreamEventContext } from "@/components/stream-view/event-context";
import { SystemTextMessage } from "@/components/claude/messages/SystemTextMessage";
import type { StopHookOutput, TurnHooks } from "@/lib/turn-hooks";

const httpAnswer = { type: "attachment", attachment: { type: "turn_end_hook", command: "http hook", exitCode: 200, stdout: "{}", stderr: "" } };
const summary = (extra: Record<string, unknown> = {}) => ({
  type: "system",
  subtype: "stop_hook_summary",
  hookCount: 2,
  hookInfos: [{ command: "command hook", durationMs: 204 }, { command: "http hook" }],
  hookErrors: [],
  preventedContinuation: false,
  hasOutput: true,
  ...extra,
});

function ctxStub() {
  return {
    tab: { tabId: "t-b526", session: { session_id: "s" } },
    sessionId: "s",
    appendSystemMsg: vi.fn(),
    setMessages: vi.fn(),
    turnHooksRef: { current: { outputs: [] as StopHookOutput[], hooks: null as TurnHooks | null } },
  };
}

describe("B526: the turn's end hooks ride on its done line", () => {
  it("no separate row; the hooks wait matched to their answers; an error still gets its row", () => {
    const ctx = ctxStub();
    handleAttachmentEvent(ctx as unknown as StreamEventContext, httpAnswer as never);
    handleSystemEvent(ctx as unknown as StreamEventContext, summary() as never);
    expect(ctx.appendSystemMsg).not.toHaveBeenCalled();
    const hooks = ctx.turnHooksRef.current.hooks!;
    expect(hooks.hooks).toEqual([
      { kind: "command", status: null, ms: 204, output: "", stderr: "" },
      { kind: "HTTP", status: 200, ms: null, output: "{}", stderr: "" },
    ]);

    const bad = ctxStub();
    handleSystemEvent(bad as unknown as StreamEventContext, summary({ hookErrors: ["exit 1: boom"] }) as never);
    expect(bad.appendSystemMsg).toHaveBeenCalledWith(expect.stringContaining("1 hook error: exit 1: boom"));
  });

  it("the done line reads '· 2 hooks' and opens each hook's answer", () => {
    const hooks: TurnHooks = {
      hooks: [
        { kind: "command", status: null, ms: 204, output: "", stderr: "" },
        { kind: "command", status: 0, ms: 90, output: "saved 3 notes", stderr: "" },
        { kind: "HTTP", status: 500, ms: null, output: "{}", stderr: "" },
      ],
      errors: [],
      stopped: false,
    };
    render(<SystemTextMessage text="✻ Crunched for 3m 6s · done 11:46" hooks={hooks} />);
    expect(screen.getByTestId("system-note").textContent).toBe("✻ Crunched for 3m 6s · done 11:46 · 2 hooks");
    expect(screen.queryByTestId("turn-hook")).toBeNull();
    fireEvent.click(screen.getByTestId("done-line-hooks-toggle"));
    const outs = screen.getAllByTestId("turn-hook-output").map((e) => e.textContent);
    expect(outs).toEqual(["saved 3 notes", "{}  empty answer"]);
  });

  // B549 (owner 2026-11-19: both of his user-wide hooks stay, Mizar stops counting them): a hook that
  // succeeded and said nothing (a silent command, an HTTP 200 '{}') is not named; one that spoke still is.
  it("B549: quiet successful hooks leave the done line plain; a hook that answered still counts", () => {
    const quiet: TurnHooks = {
      hooks: [
        { kind: "command", status: null, ms: 204, output: "", stderr: "" },
        { kind: "HTTP", status: 200, ms: null, output: "{}", stderr: "" },
      ],
      errors: [],
      stopped: false,
    };
    cleanup();
    const { unmount } = render(<SystemTextMessage text="✻ Crunched for 6s · done 17:51" hooks={quiet} />);
    expect(screen.getByTestId("system-note").textContent).toBe("✻ Crunched for 6s · done 17:51");
    expect(screen.queryByTestId("done-line-hooks-toggle")).toBeNull();
    unmount();
    const mixed = { ...quiet, hooks: [...quiet.hooks, { kind: "command", status: 0, ms: 5, output: "", stderr: "warn: slow" }] };
    render(<SystemTextMessage text="✻ Crunched for 6s · done 17:51" hooks={mixed} />);
    expect(screen.getByTestId("system-note").textContent).toBe("✻ Crunched for 6s · done 17:51 · 1 hook");
  });
});
