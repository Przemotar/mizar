// @vitest-environment jsdom
//
// B79 (owner report 2026-10-06 22:43) - the "N in background" row blinked: it showed and hid while
// two long commands ran for an hour. The row was recomputed from each version of the pane's message
// list, and that list is not a stable record (live eviction drops a start 300+ messages back, a
// notification passes through the queue tray). A command seen starting now stays until its end
// is seen, and an end once seen is final.

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import type { RenderedMessage } from "@/lib/claude-session";

vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readFileTail: () => Promise.resolve({ text: "", size: 0, truncated: false }),
}));

import { BackgroundCommandsChip } from "../BackgroundCommandsChip";

const T0 = Date.parse("2026-10-06T19:49:00.000Z");

function start(id: string, description: string): RenderedMessage {
  return {
    id: `m-${id}`,
    role: "assistant",
    timestamp: T0,
    finalized: true,
    contentBlocks: [
      {
        type: "tool_use",
        toolUseId: `t-${id}`,
        toolName: "Bash",
        input: { command: `run ${id}`, description, run_in_background: true },
        result: {
          content: `Command running in background with ID: ${id}. Output is being written to: /tmp/tasks/${id}.output.`,
          isError: false,
        },
      },
    ],
  };
}

function done(id: string): RenderedMessage {
  return {
    id: `n-${id}`,
    role: "user",
    timestamp: T0 + 60_000,
    finalized: true,
    contentBlocks: [
      { type: "text", text: `<task-notification>\n<task-id>${id}</task-id>\n<status>completed</status>\n</task-notification>` },
    ],
  };
}

function text(id: string): RenderedMessage {
  return { id, role: "assistant", timestamp: T0 + 1000, finalized: true, contentBlocks: [{ type: "text", text: "working" }] };
}

afterEach(cleanup);

const chip = () => screen.queryByTestId("background-chip")?.textContent ?? null;

describe("the background row keeps a running command when the list loses its start", () => {
  it("live eviction drops the start: the row stays", () => {
    const view = render(<BackgroundCommandsChip messages={[start("b1", "Start the dev server"), text("x1")]} />);
    expect(chip()).toContain("1 shell");
    // The eviction effect replaced the list with its newest part; the start is no longer in it.
    view.rerender(<BackgroundCommandsChip messages={[text("x1"), text("x2")]} />);
    expect(chip(), "the row must not hide while the command runs").toContain("1 shell");
  });

  it("an end seen once is final, even if the notification leaves the list again", () => {
    const s = start("b2", "Build");
    const view = render(<BackgroundCommandsChip messages={[s]} />);
    view.rerender(<BackgroundCommandsChip messages={[s, done("b2")]} />);
    expect(chip()).toBeNull();
    // The notification was a queued item that left the tray; the start is still there.
    view.rerender(<BackgroundCommandsChip messages={[s, text("x3")]} />);
    expect(chip(), "the row must not come back for a command that ended").toBeNull();
  });

  it("two commands: one ends, the other stays through a list change", () => {
    const a = start("b3", "Start the agent");
    const b = start("b4", "Start the web app");
    const view = render(<BackgroundCommandsChip messages={[a, b]} />);
    expect(chip()).toContain("2 shells");
    view.rerender(<BackgroundCommandsChip messages={[b, done("b3")]} />);
    expect(chip()).toContain("1 shell");
    view.rerender(<BackgroundCommandsChip messages={[text("x4")]} />);
    expect(chip()).toContain("1 shell");
  });
});
