// L12 point 8 (owner, s843 20:07): the raw/debug terminal could not be scrolled at all.
//
// FAILS BEFORE: `lib/terminal-scrollback` did not exist, and `RawTerminal` captured the wheel on
// the alternate screen unconditionally — with mouse tracking off, xterm emitted no report and the
// gesture was dropped, so neither the terminal nor the surface behind it moved.

import { describe, it, expect } from "vitest";
import {
  wheelGoesToApp,
  stripAltScreen,
  usesAltScreen,
  shouldEnterScrollback,
  shouldLeaveScrollback,
  noReportWithinFrame,
  WHEEL_REPORT_FRAME_MS,
} from "@/lib/terminal-scrollback";
import { shouldCaptureWheel } from "@/lib/terminal-fit";

describe("who owns a wheel gesture over the raw terminal", () => {
  it("THE DEFECT: a full-screen app that does NOT track the mouse does not get the wheel", () => {
    expect(wheelGoesToApp(true, "none")).toBe(false);
    expect(wheelGoesToApp(true, undefined)).toBe(false);
    // ...and with nothing to scroll in the viewport, the event is left to the surface behind,
    // instead of being captured and dropped.
    const viewport = { scrollTop: 0, scrollHeight: 100, clientHeight: 100 };
    expect(shouldCaptureWheel(viewport, -120, wheelGoesToApp(true, "none"))).toBe(false);
  });

  it("an app that DID ask for mouse tracking still gets every gesture", () => {
    expect(wheelGoesToApp(true, "any")).toBe(true);
    expect(wheelGoesToApp(true, "vt200")).toBe(true);
    const viewport = { scrollTop: 0, scrollHeight: 100, clientHeight: 100 };
    expect(shouldCaptureWheel(viewport, -120, wheelGoesToApp(true, "any"))).toBe(true);
  });

  it("on the normal screen the terminal's own viewport decides, as before", () => {
    expect(wheelGoesToApp(false, "any")).toBe(false);
  });
});

describe("the scrollback view's bytes", () => {
  it("THE FIX: the alternate-screen switches are removed, so the history has somewhere to land", () => {
    const stream = "\x1b[?1049hClaude drew a frame\x1b[?1049l";
    expect(usesAltScreen(stream)).toBe(true);
    const out = stripAltScreen(stream);
    expect(out).toBe("Claude drew a frame");
    expect(usesAltScreen(out)).toBe(false);
  });

  it("mouse tracking is stripped too - the history view must not swallow the wheel", () => {
    expect(stripAltScreen("\x1b[?1002h\x1b[?1006htext\x1b[?1006l")).toBe("text");
  });

  it("everything else survives byte for byte (colours, cursor moves, text)", () => {
    const line = "\x1b[32mgreen\x1b[0m\x1b[2J\x1b[H done";
    expect(stripAltScreen(line)).toBe(line);
  });
});

// L15 point 4 (owner, s845 09:30, translated: "I still cannot scroll that debug terminal").
//
// MEASURED on the audit instance 2026-09-17 (CC 2.1.274, docked tile 71x38, session f3f86c83):
// a wheel-up over the live raw terminal left the surface in `live` mode and no scrollback view
// existed afterwards (`[data-testid=raw-terminal-scrollback]` NOT_FOUND). The mode shipped in L12
// was reachable only through a 60 px chip in the terminal's own corner.
//
// FAILS BEFORE: `shouldEnterScrollback` / `shouldLeaveScrollback` did not exist - nothing turned a
// gesture into the view that can answer it.
describe("the wheel opens the scrollback by itself (L15 point 4)", () => {
  it("THE FIX: a wheel UP on an alternate screen the app is not listening to enters scrollback", () => {
    expect(shouldEnterScrollback(true, "none", -120)).toBe(true);
    expect(shouldEnterScrollback(true, undefined, -120)).toBe(true);
  });

  it("an app that DID ask for mouse tracking keeps its wheel - we never steal it", () => {
    expect(shouldEnterScrollback(true, "any", -120)).toBe(false);
    expect(shouldEnterScrollback(true, "vt200", -120)).toBe(false);
  });

  it("a wheel DOWN, and the normal screen, are left alone", () => {
    expect(shouldEnterScrollback(true, "none", 120)).toBe(false);
    expect(shouldEnterScrollback(false, "none", -120)).toBe(false);
  });

  it("the way back is a wheel down once the history is at its bottom", () => {
    expect(shouldLeaveScrollback(true, 120)).toBe(true);
    expect(shouldLeaveScrollback(false, 120), "still history above the fold").toBe(false);
    expect(shouldLeaveScrollback(true, -120), "scrolling further up stays in history").toBe(false);
  });
});

// ...and the case the audit instance actually showed. MEASURED in the raw PTY bytes of two audit
// sessions (CC 2.1.274): `ESC[?1049h` once - the alternate screen - AND `ESC[?1002h` + `ESC[?1006h`
// eight times, i.e. mouse tracking IS on, so the rule above never fires and the wheel is forwarded
// to a TUI that does not scroll on it. The owner's rule for that: no mouse report within one frame
// means nothing consumed the gesture.
describe("a wheel the application did not consume (L15 point 4, the measured case)", () => {
  it("THE CASE: the report never came, one frame later", () => {
    expect(noReportWithinFrame(1000, 900, 1000 + WHEEL_REPORT_FRAME_MS)).toBe(true);
  });

  it("a report AFTER the wheel means the app took it - the live view stays", () => {
    expect(noReportWithinFrame(1000, 1010, 1000 + WHEEL_REPORT_FRAME_MS)).toBe(false);
  });

  it("the frame has to have passed - no verdict before it", () => {
    expect(noReportWithinFrame(1000, 900, 1010)).toBe(false);
  });
});
