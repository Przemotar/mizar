// Vitest unit tests for the copy-to-clipboard utility.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { copyToClipboard } from "./copy-to-clipboard";

describe("copyToClipboard", () => {
  beforeEach(() => {
    // Mock navigator.clipboard (not always available in jsdom default)
    Object.defineProperty(globalThis.navigator, "clipboard", {
      value: { writeText: vi.fn() },
      configurable: true,
      writable: true,
    });
  });

  it("returns true on successful copy", async () => {
    vi.mocked(navigator.clipboard.writeText).mockResolvedValue(undefined);
    const result = await copyToClipboard("hello");
    expect(result).toBe(true);
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith("hello");
  });

  it("returns false on rejection", async () => {
    vi.mocked(navigator.clipboard.writeText).mockRejectedValue(new Error("DOMException: not allowed"));
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await copyToClipboard("hello");
    expect(result).toBe(false);
    expect(consoleSpy).toHaveBeenCalled();
    consoleSpy.mockRestore();
  });

  it("handles empty string", async () => {
    vi.mocked(navigator.clipboard.writeText).mockResolvedValue(undefined);
    const result = await copyToClipboard("");
    expect(result).toBe(true);
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith("");
  });

  it("handles multiline content", async () => {
    vi.mocked(navigator.clipboard.writeText).mockResolvedValue(undefined);
    const multiline = "line1\nline2\nline3";
    const result = await copyToClipboard(multiline);
    expect(result).toBe(true);
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(multiline);
  });
});
