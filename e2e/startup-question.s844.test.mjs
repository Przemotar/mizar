// L13 point 3 — the acceptance recipe's retry policy on a FRESH dir.
//
// FAILS BEFORE: `e2e/startup-question.mjs` did not exist and `accept.mjs` typed its priming message
// once, ~1 s after the composer element appeared - i.e. while Claude Code was still on its
// workspace-trust dialog. The launcher refused the send (correctly), the recipe waited 90 s for a
// transcript that could not exist, and the run went red on a fresh dir every time (s844 22:05).

import { describe, it, expect } from "vitest";
import {
  MAX_PRIMING_ATTEMPTS,
  PRIMING_WAIT_SECONDS,
  looksLikeStartupQuestion,
  nextPrimingAction,
  looksLikeLiveTurn,
  LIVE_TURN_WAIT_SECONDS,
} from "./startup-question.mjs";

// The launcher's own refusal, verbatim from `src-tauri/src/pty.rs`.
const REFUSAL =
  "⚠ Message NOT delivered - session not started: Claude Code is waiting for an answer to " +
  "its own start-up question (folder trust / external imports / a new MCP server)";
// The dialog itself, as CC 2.1.273 paints it on a fresh dir (the shipped capture).
const DIALOG = "Quick safety check: Is this a project you created or one you trust?  No, exit  Yes, I trust this folder";

describe("the fresh-dir start-up question (L13 point 3)", () => {
  it("recognises the launcher's refusal and the dialog behind it", () => {
    expect(looksLikeStartupQuestion(REFUSAL)).toBe(true);
    expect(looksLikeStartupQuestion(DIALOG)).toBe(true);
  });

  it("does NOT recognise an ordinary pane, so a real red stays red", () => {
    expect(looksLikeStartupQuestion("worker · ready · say ok")).toBe(false);
    expect(looksLikeStartupQuestion("")).toBe(false);
    expect(looksLikeStartupQuestion(null)).toBe(false);
  });

  it("retries while the start-up question is what stopped the send", () => {
    expect(nextPrimingAction({ transcriptDirExists: false, paneText: REFUSAL, attempt: 1 })).toBe("retry");
    expect(nextPrimingAction({ transcriptDirExists: false, paneText: DIALOG, attempt: 3 })).toBe("retry");
  });

  it("stops the moment the transcript exists - no extra model turns", () => {
    expect(nextPrimingAction({ transcriptDirExists: true, paneText: REFUSAL, attempt: 1 })).toBe("done");
  });

  it("a refusal that is NOT the start-up question is a failure, never a retry", () => {
    expect(
      nextPrimingAction({
        transcriptDirExists: false,
        paneText: "⚠ Message NOT delivered - the write to claude failed: EIO",
        attempt: 1,
      }),
    ).toBe("failed");
  });

  it("the attempts are capped, so a stuck dialog ends as a red instead of a loop", () => {
    expect(
      nextPrimingAction({ transcriptDirExists: false, paneText: REFUSAL, attempt: MAX_PRIMING_ATTEMPTS }),
    ).toBe("failed");
    expect(MAX_PRIMING_ATTEMPTS).toBeGreaterThanOrEqual(3);
    // The dialog is answered in about a second; 5 x 20 s still fits inside the old single 90 s wait
    // plus its backoff, so the recipe did not get slower for the trusted-dir case.
    expect(PRIMING_WAIT_SECONDS * MAX_PRIMING_ATTEMPTS).toBeLessThanOrEqual(120);
  });

  // s850: 3 reds in 11 runs were a slow FIRST turn, not a refusal - the pane showed the spinner.
  it("a primed turn that is visibly running means WAIT, never retype (s850)", () => {
    const running =
      "say okunknown - written, not confirmed by the session19s ago✻Nucleating…(20s· esc to interrupt)";
    expect(nextPrimingAction({ transcriptDirExists: false, paneText: running, attempt: 1 })).toBe("wait");
    expect(looksLikeLiveTurn(running)).toBe(true);
    expect(looksLikeLiveTurn("⚠ Message NOT delivered - the write to claude failed: EIO")).toBe(false);
    expect(LIVE_TURN_WAIT_SECONDS).toBeGreaterThanOrEqual(60);
  });
});
