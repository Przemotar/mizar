// @vitest-environment jsdom
//
// messageStyleStore: the two remembered choices left after B168 (the subagents panel fold and the
// diff layout), persisted to localStorage. A mismatched encoding silently loses the choice on the
// next restart.

import { describe, it, expect, beforeEach } from "vitest";
import { useMessageStyleStore } from "@/stores/messageStyleStore";

function ls(key: string) {
  return window.localStorage.getItem(key);
}

beforeEach(() => {
  window.localStorage.clear();
  useMessageStyleStore.setState({ subagentsCollapsed: false, diffLayout: "unified" });
});

describe("messageStyleStore", () => {
  it("toggleSubagentsCollapsed flips and writes '1' / '0'", () => {
    useMessageStyleStore.getState().toggleSubagentsCollapsed();
    expect(useMessageStyleStore.getState().subagentsCollapsed).toBe(true);
    expect(ls("claude-launcher:subagents-collapsed")).toBe("1");
    useMessageStyleStore.getState().toggleSubagentsCollapsed();
    expect(ls("claude-launcher:subagents-collapsed")).toBe("0");
  });

  it("setDiffLayout persists", () => {
    useMessageStyleStore.getState().setDiffLayout("split");
    expect(useMessageStyleStore.getState().diffLayout).toBe("split");
    expect(ls("claude-launcher:diff-layout")).toBe("split");
  });

  it("B168: the Display panel's switches are gone from the store", () => {
    const st = useMessageStyleStore.getState() as unknown as Record<string, unknown>;
    for (const gone of ["collapseIntermediate", "msgScale", "paneBorders", "expandDiffs", "showInjected", "proseMeasure", "recencyDensity", "foldOlder", "spinnerTips", "hierarchy", "groupThinking"]) {
      expect(st[gone], gone).toBeUndefined();
    }
  });
});
