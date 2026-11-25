import { describe, it, expect, vi, beforeEach } from "vitest";

// s836 point 13 — the incident: the "Clear" / "Do pola" buttons on the unsent-text bar wrote \x03
// into the PTY. Claude Code took it as an interrupt: the running turn died and two live subagents
// were stopped. These tests pin the two rules that came out of it.

const sendKeys = vi.fn<(sessionId: string, keys: string, reason?: string) => Promise<void>>();
vi.mock("@/lib/tauri", () => ({
  ptySendKeys: (sessionId: string, keys: string, reason?: string) =>
    sendKeys(sessionId, keys, reason),
}));

import {
  SAFE_LINE_CLEAR,
  inputClearKeys,
  ptyAutoWrite,
  ptyClearInputLine,
} from "@/lib/pty-auto-write";

beforeEach(() => {
  sendKeys.mockReset();
  sendKeys.mockResolvedValue(undefined);
});

describe("ptyAutoWrite (s836 point 13)", () => {
  it("the safe line-clear key is Ctrl+U, measured on CC 2.1.270", () => {
    expect(SAFE_LINE_CLEAR).toBe("\x15");
  });

  it("clicking Clear sends the measured safe key, never Ctrl+C", async () => {
    await ptyClearInputLine("sess-1", "composer-clear");
    expect(sendKeys).toHaveBeenCalledTimes(1);
    const [sid, keys, reason] = sendKeys.mock.calls[0];
    expect(sid).toBe("sess-1");
    expect(keys).toBe(inputClearKeys(""));
    expect(keys).not.toContain("\x03");
    expect(reason).toBe("composer-clear");
  });

  it("every automatic write carries a reason (the backend logs it)", async () => {
    await ptyAutoWrite("sess-2", "\x1b[Z", "permission-mode-cycle");
    expect(sendKeys).toHaveBeenCalledWith("sess-2", "\x1b[Z", "permission-mode-cycle");
  });

  it("refuses to write Ctrl+C automatically, in ANY state (busy or idle)", async () => {
    await expect(ptyAutoWrite("sess-3", "\x03", "composer-clear")).rejects.toThrow(/Ctrl\+C/);
    expect(sendKeys).not.toHaveBeenCalled();
  });
});

describe("B202 a multi-line input line is cleared whole", () => {
  // MEASURED on 2.1.300 (live PTY): Ctrl+U clears one line and nothing at column 0, so the old
  // "Ctrl+U per line" left 782 of 815 characters in the owner's input line.
  it("clears with Backspace then forward Delete, never Ctrl+U or Ctrl+C", () => {
    const keys = inputClearKeys("one\ntwo");
    expect(keys).not.toContain("\x15");
    expect(keys).not.toContain("\x03");
    expect(keys.startsWith("\x7f")).toBe(true);
    expect(keys.endsWith("\x1b[3~")).toBe(true);
  });

  it("covers every character and line break of the text it expects, wherever the cursor is", () => {
    const held = `[Image #3] [Image #4]${"x".repeat(780)}\n\n${"y".repeat(174)}`;
    const keys = inputClearKeys(held);
    const back = keys.split("\x7f").length - 1;
    const fwd = keys.split("\x1b[3~").length - 1;
    expect(back).toBeGreaterThanOrEqual(held.length);
    expect(fwd).toBeGreaterThanOrEqual(held.length);
  });

  it("has a floor for an unknown text and a ceiling for a runaway one", () => {
    expect(inputClearKeys("").split("\x7f").length - 1).toBe(256);
    expect(inputClearKeys("z".repeat(100000)).split("\x7f").length - 1).toBe(16384);
  });

  it("passes the expected text through to the size of the clear", async () => {
    await ptyClearInputLine("sess-4", "tray-remove", "q".repeat(1000));
    expect(sendKeys.mock.calls[0][1]).toBe(inputClearKeys("q".repeat(1000)));
  });
});
