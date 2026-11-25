// L12 point 1 (owner screenshots, s844 20:10 + his 20:35 re-diagnosis) — the strip's effort column
// printed `? inh` on a resumed pane and stayed that way for nine minutes.
//
// FAILS BEFORE: `lib/subagent-effort` did not exist and the column rendered `{paneEffort ?? "?"}`
// plus a literal `inh`, so neither assertion below could hold.

import { describe, it, expect } from "vitest";
import { effortColumn } from "@/lib/subagent-effort";

describe("the subagent strip's effort column", () => {
  it("THE SCREENSHOT: a resumed pane whose effort was read back reads in words, never `? inh`", () => {
    const col = effortColumn(null, "medium", "resumed-transcript");
    expect(col.text).toBe("effort: medium (inherited)");
    expect(col.text).not.toContain("?");
    expect(col.text).not.toMatch(/\binh\b/);
    expect(col.known).toBe(true);
    expect(col.title).toContain("resumed session's own transcript");
  });

  it("a pane the operator set explicitly says inherited too, and names that source", () => {
    const col = effortColumn(undefined, "high", "override");
    expect(col.text).toBe("effort: high (inherited)");
    expect(col.title).toContain("the pane's setting");
  });

  it("the subagent's OWN effort wins and is not marked inherited", () => {
    const col = effortColumn("xhigh", "medium", "override");
    expect(col.text).toBe("effort: xhigh");
    expect(col.text).not.toContain("inherited");
  });

  it("nothing known is the word `unknown` with the reason - never a `?` and never a default", () => {
    const col = effortColumn(null, undefined, null);
    expect(col.text).toBe("effort: unknown");
    expect(col.known).toBe(false);
    expect(col.title).toContain("Unknown is not a default");
    expect(col.text).not.toContain("medium");
  });

  it("an empty string is not a value", () => {
    expect(effortColumn("  ", "", null).text).toBe("effort: unknown");
  });
});
