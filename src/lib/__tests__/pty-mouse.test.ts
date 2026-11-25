// s836 point F — the raw terminal (window and tile) could not be scrolled at all.
//
// Measured cause, from a live capture of claude 2.1.270 under a PTY (2026-09-14 20:26): claude runs
// on the ALTERNATE screen (ESC[?1049h) with mouse tracking (ESC[?1000h/1002h/1003h/1006h). The
// alternate screen has no scrollback in any terminal, so scrolling the history is the application's
// job, driven by mouse reports - and `RawTerminal` forwarded keystrokes only, so the wheel reached
// nothing. These tests pin the filter and the wheel rule; the scrollback bump covers the normal
// buffer (a session's pre-alt-screen output and any non-TUI child).

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isMouseReport } from "../pty-mouse";
import { shouldCaptureWheel } from "../terminal-fit";

describe("isMouseReport", () => {
  it("passes SGR reports (what 2.1.270 receives), including wheel buttons 64/65", () => {
    expect(isMouseReport("\x1b[<64;10;20M")).toBe(true);
    expect(isMouseReport("\x1b[<65;10;20M")).toBe(true);
    expect(isMouseReport("\x1b[<0;1;1m")).toBe(true);
  });

  it("passes the legacy X10 report", () => {
    expect(isMouseReport("\x1b[M\x20\x21\x22")).toBe(true);
  });

  it("drops everything else that shares onData — that channel is not ours", () => {
    expect(isMouseReport("\x1b[?1;2c")).toBe(false); // DA capability reply (s736)
    expect(isMouseReport("\x1b[1;1R")).toBe(false); // cursor position report
    expect(isMouseReport("hello")).toBe(false);
    expect(isMouseReport("\r")).toBe(false);
    expect(isMouseReport("\x1b[<64;10;20")).toBe(false); // truncated
  });
});

describe("shouldCaptureWheel", () => {
  const vp = { scrollTop: 0, scrollHeight: 100, clientHeight: 100 }; // nothing to scroll

  it("THE DEFECT: on the alternate screen the grid used to steal the wheel", () => {
    expect(shouldCaptureWheel(vp, 3)).toBe(false);
    expect(shouldCaptureWheel(vp, 3, true)).toBe(true);
  });

  it("in the normal buffer the nested-scroller rule is unchanged", () => {
    const scrollable = { scrollTop: 50, scrollHeight: 400, clientHeight: 100 };
    expect(shouldCaptureWheel(scrollable, -3)).toBe(true);
    expect(shouldCaptureWheel(scrollable, 3)).toBe(true);
    expect(shouldCaptureWheel({ scrollTop: 0, scrollHeight: 400, clientHeight: 100 }, -3)).toBe(false);
    expect(shouldCaptureWheel({ scrollTop: 300, scrollHeight: 400, clientHeight: 100 }, 3)).toBe(false);
  });

  it("a zero delta is nobody's", () => {
    expect(shouldCaptureWheel(vp, 0, true)).toBe(false);
  });
});

describe("RawTerminal wiring", () => {
  const src = readFileSync(join(__dirname, "..", "..", "components", "terminal", "RawTerminal.tsx"), "utf8");

  it("forwards mouse reports and keeps the scrollback the owner asked for", () => {
    expect(src).toContain("isMouseReport(data)");
    expect(src).toContain("scrollback: 10_000");
  });

  it("still refuses to forward the rest of onData (the capability handshake stays single)", () => {
    expect(src).toContain("if (!isMouseReport(data)) return;");
  });
});
