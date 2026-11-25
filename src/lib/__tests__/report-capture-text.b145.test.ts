// B145 (report 2026-10-13 10:07): on macOS the Report dialog showed the capture's raw refusal -
// developer text with a doubled period. The dialog says one plain sentence instead.
// B236 (F38): a raw reason was still echoed when it "looked plain" - backend words such as
// "no window capture in ..." read as jargon. Only the reasons a user can act on are named now;
// every other raw reason stays in the report file.
//
// FAILS BEFORE: there was no such function; the dialog printed `No screenshot: <raw error>.`
import { describe, it, expect } from "vitest";
import { captureFailureText } from "@/lib/report";

const RAW =
  "SCREEN_RECORDING_DENIED: this binary holds no Screen Recording permission, and asking for it would interrupt the user. `/ui/health` reports the state.";

describe("B145 the Report dialog's capture failure line", () => {
  it("says it in plain words, once, with what to do instead", () => {
    const line = captureFailureText(RAW);
    expect(line).toBe("Couldn't capture the window (the system did not allow it). Paste or choose an image, or save without one.");
    expect(line).not.toMatch(/SCREEN_RECORDING|binary|\/ui\/|\.\./);
  });

  it("names only a reason the user can act on; the clip has the same shape", () => {
    expect(captureFailureText("the capture did not finish within 10 s")).toBe(
      "Couldn't capture the window (it took too long). Paste or choose an image, or save without one.",
    );
    expect(captureFailureText("with_webview: CoreWebView2: 0x80004005")).toBe(
      "Couldn't capture the window. Paste or choose an image, or save without one.",
    );
    // the platform without a capture (report.rs) says so
    expect(captureFailureText("screenshots are not supported on this platform yet")).toBe(
      "Couldn't capture the window (not supported on this platform yet). Paste or choose an image, or save without one.",
    );
    // B236 (F38): plain-looking backend words are not a reason for the user either
    expect(captureFailureText("no window capture in the render gate")).toBe(
      "Couldn't capture the window. Paste or choose an image, or save without one.",
    );
    expect(captureFailureText(RAW, "clip")).toBe("The clip could not be recorded (the system did not allow it).");
  });
});
