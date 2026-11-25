// @vitest-environment jsdom
//
// B6 (owner request, 2026-09-28) - the pane-footer chip for background commands and its popover.
// The chip renders only while a command runs; the popover's tail poll runs only while it is open
// and stops (no further reads, no state set) once it closes or the pane unmounts - bug class 1.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";
import type { RenderedMessage } from "@/lib/claude-session";

const reads: string[] = [];
let pending: Array<(v: { text: string; size: number; truncated: boolean }) => void> = [];
let deferred = false;

vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readFileTail: (path: string) => {
    reads.push(path);
    if (deferred) return new Promise((resolve) => pending.push(resolve));
    return Promise.resolve({ text: `line ${reads.length}\n`, size: 7, truncated: false });
  },
}));

import { BackgroundCommandsChip, TAIL_POLL_MS } from "../BackgroundCommandsChip";

const T0 = Date.parse("2026-09-28T10:00:00.000Z");

function start(id: string, description: string, at = T0): RenderedMessage {
  return {
    id: `m-${id}`,
    role: "assistant",
    timestamp: at,
    finalized: true,
    contentBlocks: [
      {
        type: "tool_use",
        toolUseId: `t-${id}`,
        toolName: "Bash",
        input: { command: `run ${id}`, description, run_in_background: true },
        result: {
          content: `Command running in background with ID: ${id}. Output is being written to: /tmp/tasks/${id}.output. You will be notified when it completes.`,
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
    originLabel: "notification",
    contentBlocks: [
      {
        type: "text",
        text: `<task-notification>\n<task-id>${id}</task-id>\n<status>completed</status>\n<summary>Background command "x" completed (exit code 0)</summary>\n</task-notification>`,
      },
    ],
  };
}

beforeEach(() => {
  reads.length = 0;
  pending = [];
  deferred = false;
  vi.useFakeTimers();
  vi.setSystemTime(T0 + 75_000);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("B6 - the background chip", () => {
  it("is hidden when nothing runs in the background", () => {
    render(<BackgroundCommandsChip messages={[]} />);
    expect(screen.queryByTestId("background-chip")).toBeNull();
  });

  // B153 (owner 2026-10-13): the row is the count and the time; what runs is in the popover.
  it("shows the count and the elapsed time, and keeps the descriptions for the popover", () => {
    render(<BackgroundCommandsChip messages={[start("b1", "Run the unit tests"), start("b2", "Build")]} />);
    const chip = screen.getByTestId("background-chip");
    expect(chip.textContent).toContain("2 shells");
    expect(chip.textContent).not.toContain("Run the unit tests");
    expect(chip.textContent).toContain("1:15");
    fireEvent.click(chip);
    expect(screen.getByTestId("background-popover").textContent).toContain("Run the unit tests");
  });

  it("disappears once the notification for the last running command arrives", () => {
    const { rerender } = render(<BackgroundCommandsChip messages={[start("b1", "Run")]} />);
    expect(screen.getByTestId("background-chip")).toBeTruthy();
    rerender(<BackgroundCommandsChip messages={[start("b1", "Run"), done("b1")]} />);
    expect(screen.queryByTestId("background-chip")).toBeNull();
  });
});

describe("B6 - the popover's live tail", () => {
  it("reads nothing until opened, polls while open, stops when closed", async () => {
    render(<BackgroundCommandsChip messages={[start("b1", "Run")]} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TAIL_POLL_MS * 2);
    });
    expect(reads).toEqual([]);

    await act(async () => {
      fireEvent.click(screen.getByTestId("background-chip"));
    });
    expect(screen.getByTestId("background-popover")).toBeTruthy();
    expect(reads).toEqual(["/tmp/tasks/b1.output"]);
    expect(screen.getByTestId("background-running-tail").textContent).toBe("line 1");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(TAIL_POLL_MS);
    });
    expect(reads).toHaveLength(2);
    expect(screen.getByTestId("background-running-tail").textContent).toBe("line 2");

    await act(async () => {
      fireEvent.click(screen.getByTestId("background-chip"));
    });
    expect(screen.queryByTestId("background-popover")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TAIL_POLL_MS * 5);
    });
    expect(reads).toHaveLength(2);
  });

  it("Escape closes it", async () => {
    render(<BackgroundCommandsChip messages={[start("b1", "Run")]} />);
    await act(async () => {
      fireEvent.click(screen.getByTestId("background-chip"));
    });
    await act(async () => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    expect(screen.queryByTestId("background-popover")).toBeNull();
  });

  it("a read that settles after unmount sets nothing and schedules no further read", async () => {
    deferred = true;
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { unmount } = render(<BackgroundCommandsChip messages={[start("b1", "Run")]} />);
    await act(async () => {
      fireEvent.click(screen.getByTestId("background-chip"));
    });
    expect(reads).toHaveLength(1);
    unmount();
    await act(async () => {
      pending[0]!({ text: "late\n", size: 5, truncated: false });
      await vi.advanceTimersByTimeAsync(TAIL_POLL_MS * 5);
    });
    expect(reads).toHaveLength(1);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});
