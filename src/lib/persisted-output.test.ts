import { describe, it, expect } from "vitest";
import { parsePersistedOutput } from "./persisted-output";

// Verbatim from a live transcript (s797 corpus sweep) — not a hand-written approximation. The
// Windows path contains spaces and backslashes, which is exactly what a lazier regex gets wrong.
const REAL = `<persisted-output>
Output too large (51.5KB). Full output saved to: C:\\Users\\dev\\.claude\\projects\\C--Bare\\2682fa9f\\tool-results\\b3aibrp9p.txt

Preview (first 2KB):
TimeCreated            Id ProviderName
-----------            -- ------------
2026-07-28 10:00:01  1001 Application Error
</persisted-output>`;

describe("parsePersistedOutput", () => {
  it("pulls the size, the path and the preview out of a real note", () => {
    const r = parsePersistedOutput(REAL)!;
    expect(r).not.toBeNull();
    expect(r.size).toBe("51.5KB");
    expect(r.path).toBe(
      "C:\\Users\\dev\\.claude\\projects\\C--Bare\\2682fa9f\\tool-results\\b3aibrp9p.txt",
    );
    expect(r.preview.startsWith("TimeCreated")).toBe(true);
    expect(r.preview).toContain("Application Error");
    // The wrapper and its headings are the message, not the output — they must not survive.
    expect(r.preview).not.toContain("persisted-output");
    expect(r.preview).not.toContain("Preview (first");
    expect(r.preview).not.toContain("Full output saved to");
  });

  it("keeps a path that contains spaces whole", () => {
    const r = parsePersistedOutput(
      "<persisted-output>\nOutput too large (2KB). Full output saved to: C:\\Program Files\\tool results\\out.txt\n\nPreview (first 2KB):\nhi\n</persisted-output>",
    )!;
    expect(r.path).toBe("C:\\Program Files\\tool results\\out.txt");
  });

  it("survives a note with no preview section", () => {
    const r = parsePersistedOutput(
      "<persisted-output>\nOutput too large (9KB). Full output saved to: /tmp/out.txt\n</persisted-output>",
    )!;
    expect(r.path).toBe("/tmp/out.txt");
    expect(r.preview).toBe("");
  });

  it("survives a note with no size", () => {
    const r = parsePersistedOutput("<persisted-output>\nFull output saved to: /tmp/o.txt\n</persisted-output>")!;
    expect(r.size).toBeNull();
    expect(r.path).toBe("/tmp/o.txt");
  });

  it("returns null for anything it does not recognise, so the caller renders the raw text", () => {
    // THE safety rule. This parses another program's message format; on drift the UI must degrade
    // to showing exactly what it shows today, never to hiding output.
    for (const s of [
      "",
      "ordinary tool output",
      "<persisted-output>\nsomething new we have never seen\n</persisted-output>",
      "persisted-output mentioned in prose but no note",
    ]) {
      expect(parsePersistedOutput(s), JSON.stringify(s)).toBeNull();
    }
  });

  it("reads a note that arrives without the wrapper tags", () => {
    // Belt and braces: the same sentence has been seen inline. Anchoring only on the tag would
    // make the fix vanish silently the day they are dropped.
    const r = parsePersistedOutput(
      "Output too large (12KB). Full output saved to: /tmp/x.txt\n\nPreview (first 2KB):\nbody",
    )!;
    expect(r.path).toBe("/tmp/x.txt");
    expect(r.preview).toBe("body");
  });
});
