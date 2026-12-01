// B708: a pane takes only its own session's title.
import { describe, expect, it } from "vitest";
import { titleIsForPane } from "@/lib/ai-title";

describe("B708: whose title it is", () => {
  it("the pane's own session's title is taken", () => {
    expect(titleIsForPane("aaaa-1", "aaaa-1")).toBe(true);
  });
  it("a background session's title in the same folder is not", () => {
    expect(titleIsForPane("bbbb-2", "aaaa-1")).toBe(false);
  });
  it("a record without a session id, or a pane without one yet, keeps taking it", () => {
    expect(titleIsForPane(undefined, "aaaa-1")).toBe(true);
    expect(titleIsForPane("bbbb-2", undefined)).toBe(true);
  });
});
