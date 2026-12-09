// @vitest-environment jsdom
//
// B724 (report 2026-11-30-1841, "when I opened a new session it already had text typed in it"):
// a new pane opened holding a draft another pane had typed. Drafts are kept per tab id, and tab ids
// were `tab-1`, `tab-2`... counted from zero at every start of Mizar, so after a restart a new pane
// got the id - and the unsent text - of a pane from the previous run.
import { beforeEach, describe, expect, it } from "vitest";
import { carryFromPreviousRun, pruneStaleDrafts, readDraft, restoreComposer, writeDraft } from "@/lib/draft-store";
import { newTabId } from "@/stores/tabsStore";

describe("B724: a draft never reaches another pane", () => {
  beforeEach(() => window.localStorage.clear());

  it("a new pane's id is never one a previous run of Mizar used", () => {
    // what a previous run left: a draft under the old counter's ids
    writeDraft("tab-1", "his words typed in another pane");
    writeDraft("tab-2", "another pane's words");
    const ids = [newTabId(), newTabId(), newTabId()];
    expect(new Set(ids).size).toBe(3);
    for (const id of ids) {
      expect(["tab-1", "tab-2", "tab-3"]).not.toContain(id);
      expect(readDraft(id)).toBe("");
    }
  });

  it("drafts of tabs no restore will carry are dropped at start; the ones it will carry stay", () => {
    writeDraft("tab-1", "old run, not in the snapshot");
    writeDraft("tab-x7-4", "a pane the restore will bring back");
    window.localStorage.setItem("lc-stash:tab-2", JSON.stringify(["old stash"]));
    window.localStorage.setItem("unrelated-key", "kept");
    pruneStaleDrafts(new Set(["tab-x7-4"]));
    expect(readDraft("tab-1")).toBe("");
    expect(window.localStorage.getItem("lc-stash:tab-2")).toBeNull();
    expect(readDraft("tab-x7-4")).toBe("a pane the restore will bring back");
    expect(window.localStorage.getItem("unrelated-key")).toBe("kept");
  });

  it("a restored pane gets its own draft back, and the old key is gone", () => {
    writeDraft("tab-x7-4", "his unsent words");
    const carry = carryFromPreviousRun("tab-x7-4");
    expect(carry?.draft).toBe("his unsent words");
    // B822: the old key leaves once the new pane holds the draft, not before
    expect(readDraft("tab-x7-4")).toBe("his unsent words");
    restoreComposer("tab-y8-1", carry!);
    expect(readDraft("tab-y8-1")).toBe("his unsent words");
    expect(readDraft("tab-x7-4")).toBe("");
    expect(carryFromPreviousRun(undefined)).toBeUndefined();
    expect(carryFromPreviousRun("tab-never-written")).toBeUndefined();
  });
});
