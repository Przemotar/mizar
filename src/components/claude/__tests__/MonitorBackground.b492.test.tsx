// @vitest-environment jsdom
//
// B492 - the chip counts shells and monitors apart and drops a resumed session's dead starts; a
// Monitor's events draw as one monitor row with every payload, never as a subagent report.

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, act } from "@testing-library/react";
import type { RenderedBlock, RenderedMessage } from "@/lib/claude-session";
import { taskNotificationGroups } from "@/lib/task-notification-groups";

vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readFileTail: () => Promise.resolve({ text: "", size: 0, truncated: false }),
}));

import { BackgroundCommandsChip } from "../BackgroundCommandsChip";
import { MessageDispatch } from "../messages/MessageDispatch";

const T0 = Date.parse("2026-11-08T10:00:00.000Z");
const DESC = "Tick counter from a mock interval";

function toolCall(id: string, block: Partial<Extract<RenderedBlock, { type: "tool_use" }>>, at = T0): RenderedMessage {
  return {
    id,
    role: "assistant",
    timestamp: at,
    finalized: true,
    contentBlocks: [{ type: "tool_use", toolUseId: `toolu_${id}`, toolName: "Bash", input: {}, ...block } as RenderedBlock],
  };
}
const shell = (id: string, at = T0) =>
  toolCall(id, {
    toolName: "Bash",
    input: { command: "sleep 75", description: "Sleep", run_in_background: true },
    result: { isError: false, content: `Command running in background with ID: ${id}. Output is being written to: /mock/tasks/${id}.output.` },
  }, at);
const monitor = (id: string, at = T0) =>
  toolCall(id, {
    toolName: "Monitor",
    input: { command: "node /mock/alpha/tick.js", description: DESC, timeout_ms: 120000 },
    result: { isError: false, content: `Monitor started (task ${id}, expires in 2m unless the source ends first).`, meta: { taskId: id, timeoutMs: 120000 } },
  }, at);
function event(id: string, n: number): RenderedMessage {
  const text = `<task-notification>\n<task-id>bmon1</task-id>\n<summary>Monitor event: "${DESC}"</summary>\n<event>tick ${n}</event>\n</task-notification>`;
  return { id, role: "user", timestamp: T0 + n * 1000, finalized: true, originLabel: "notification", contentBlocks: [{ type: "text", text }] };
}

afterEach(cleanup);
const chip = () => screen.queryByTestId("background-chip")?.textContent ?? null;

describe("B492 - the background chip", () => {
  it("says `1 shell, 1 monitor` while both run, as Claude Code's footer does", () => {
    render(<BackgroundCommandsChip messages={[shell("bsh1", Date.now()), monitor("bmon1", Date.now()), event("e1", 1)]} />);
    expect(chip()).toContain("1 shell, 1 monitor");
    expect(chip()).not.toContain("in background");
  });

  it("on a resume, starts from before this process was spawned are not running", () => {
    const processStartedAt = new Date(T0 + 281 * 3600_000).toISOString();
    render(<BackgroundCommandsChip messages={[shell("bsh1"), shell("bsh2")]} processStartedAt={processStartedAt} />);
    expect(chip()).toBeNull();
  });

  it("re-attached to a process of unknown start (null): every start still counts", () => {
    render(<BackgroundCommandsChip messages={[shell("bsh1"), shell("bsh2")]} processStartedAt={null} />);
    expect(chip()).toContain("2 shells");
  });

  it("a host re-attach carries the host's start: a dev server it started before the pane opened stays", () => {
    const hostStart = new Date(T0 - 3600_000).toISOString();
    render(<BackgroundCommandsChip messages={[shell("bsh1")]} processStartedAt={hostStart} />);
    expect(chip()).toContain("1 shell");
  });

  it("a monitor that sends no notice at its timeout leaves the chip then", () => {
    vi.useFakeTimers();
    try {
      const now = Date.now();
      const m = toolCall("bmon2", {
        toolName: "Monitor",
        input: { command: "node /mock/alpha/tick.js", description: DESC, timeout_ms: 1000 },
        result: { isError: false, content: "Monitor started (task bmon2, expires in 1s).", meta: { taskId: "bmon2", timeoutMs: 1000, persistent: false } },
      }, now);
      render(<BackgroundCommandsChip messages={[m]} />);
      expect(chip()).toContain("1 monitor");
      act(() => {
        vi.advanceTimersByTime(1200);
      });
      expect(chip()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("B492 - a Monitor's events in the conversation", () => {
  it("draw one monitor row naming tick 1-3 and listing each, never `Subagent reported`", () => {
    const messages = [monitor("bmon1"), event("e1", 1), event("e2", 2), event("e3", 3)];
    const groups = taskNotificationGroups(messages);
    render(
      <>
        {messages.slice(1).map((m) => (
          <MessageDispatch key={m.id} msg={m} verbose={false} isTranscriptMode={false} notificationGroup={groups.get(m.id)} isNotification />
        ))}
      </>,
    );
    const rows = screen.getAllByTestId("monitor-events-row");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.textContent).toContain("tick 1-3");
    expect(screen.getByTestId("monitor-events-list").textContent).toContain("tick 2");
    expect(document.body.textContent).not.toMatch(/Subagent/);
  });
});
