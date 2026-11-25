import { describe, it, expect } from "vitest";
import { shouldReloadOnFocus, RELOAD_MIN_GAP_MS } from "./reload-on-focus";

describe("B216: the project list is re-read when the window gets focus back", () => {
  it("on the change to focused only", () => {
    expect(shouldReloadOnFocus(false, true, 0, 60_000)).toBe(true);
    expect(shouldReloadOnFocus(true, true, 0, 60_000)).toBe(false);
    expect(shouldReloadOnFocus(true, false, 0, 60_000)).toBe(false);
  });
  it("not twice within the gap (focus flickers on a dialog)", () => {
    expect(shouldReloadOnFocus(false, true, 60_000, 60_000 + RELOAD_MIN_GAP_MS - 1)).toBe(false);
    expect(shouldReloadOnFocus(false, true, 60_000, 60_000 + RELOAD_MIN_GAP_MS)).toBe(true);
  });
});
