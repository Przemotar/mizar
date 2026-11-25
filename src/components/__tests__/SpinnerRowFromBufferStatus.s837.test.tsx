// @vitest-environment jsdom
//
// s837 point 29 (owner, 11:03-11:04, binary built from master 5253b10b35): during an assistant turn
// the docked raw terminal showed Claude Code's live status line ("Cooking… (Ns · ↓tokens)") and
// streamed text, while the session pane showed NO progress row at all — only the final
// "Cooked for Ns" once the turn was over.
//
// The row was armed by ONE thing: a send made through the composer (`lc-local-user-msg`). Under the
// PTY transport nothing else opens a turn in time — the transcript's first assistant entry is
// written when the turn has already ended — so a turn that started any other way (a message that
// went to the queue, a line typed straight into the ▦ terminal, a hook) ran with no row.
//
// The contract now: if Claude Code's own status line is on screen, a turn is running and the row is
// on, carrying the verb, the elapsed CLAUDE CODE reports and its tokens. When the line leaves the
// screen, a row armed this way goes with it.

import { describe, it, expect } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { SpinnerRow } from "../claude/SpinnerRow";
import { extractStatusFromLines, statusElapsedMs } from "@/lib/pty-activity";

/** A live screen at the docked tile's geometry (measured on the audit instance: 72x38). */
const WORKING_SCREEN = [
  "⏺ I'll run that now.",
  "",
  "✻ Sprouting… (19s · ↓ 118 tokens · esc to interrupt)",
  "────────────────────────────────────────────────────────────────────────",
  "❯ ",
];

describe("the progress row, armed by the buffer's status line", () => {
  it("reads Claude Code's verb, elapsed and tokens off the screen", () => {
    const status = extractStatusFromLines(WORKING_SCREEN);
    expect(status).not.toBeNull();
    expect(status?.verb).toBe("Sprouting");
    expect(status?.detail).toBe("19s · ↓ 118 tokens · esc to interrupt");
    expect(statusElapsedMs(status!.detail)).toBe(19_000);
  });

  it("renders the row with that verb and elapsed — not a clock of its own", () => {
    const status = extractStatusFromLines(WORKING_SCREEN)!;
    // This is what StreamView now does when the status arrives and no turn is open: it backdates
    // the row to the elapsed Claude Code reports, so the pane and the terminal agree.
    const startedAt = Date.now() - (statusElapsedMs(status.detail) ?? 0);
    render(
      <SpinnerRow
        startedAt={startedAt}
        liveVerb={status.verb ?? undefined}
        liveActivity={status.detail}
      />,
    );
    const row = screen.getByTestId("spinner-row");
    expect(row.textContent).toContain("Sprouting");
    expect(row.textContent).toContain("19s");
    expect(row.textContent).toContain("118 tokens");
    cleanup();
  });

  it("a screen with no status line arms nothing", () => {
    expect(
      extractStatusFromLines([
        "⏺ DONE2",
        "✻ Brewed for 0s · done 11:15 AM",
        "────────────────────────────────────────────────────────────────────────",
        "❯ ",
      ]),
    ).toBeNull();
  });
});
