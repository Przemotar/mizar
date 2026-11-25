// @vitest-environment jsdom
//
// s825-fix2 C7 — the composer's unsent text and its stash. The sweep measured both losses: Ctrl+S
// did nothing (`defaultPrevented: false`, no "stash" anywhere in src/**), and a session closed with
// `STASH-s825-draft-persist` in the field reopened empty.

import { describe, it, expect, beforeEach } from "vitest";
import {
  readDraft,
  writeDraft,
  pushStash,
  popStash,
  stashCount,
  clearDrafts,
} from "../draft-store";

beforeEach(() => window.localStorage.clear());

describe("draft persistence", () => {
  it("round-trips a pane's unsent text", () => {
    writeDraft("tab-1", "STASH-s825-draft-persist");
    expect(readDraft("tab-1")).toBe("STASH-s825-draft-persist");
  });

  it("is per pane — one pane's draft never appears in another", () => {
    writeDraft("tab-1", "for pane one");
    expect(readDraft("tab-2")).toBe("");
  });

  it("writing empty text drops the entry (a sent message leaves nothing behind)", () => {
    writeDraft("tab-1", "half a thought");
    writeDraft("tab-1", "");
    expect(readDraft("tab-1")).toBe("");
    expect(window.localStorage.getItem("lc-draft:tab-1")).toBeNull();
  });
});

describe("stash push/pop", () => {
  it("puts a draft aside and gives it back", () => {
    expect(pushStash("tab-1", "STASH-s825-draft")).toBe(1);
    expect(stashCount("tab-1")).toBe(1);
    expect(popStash("tab-1")).toBe("STASH-s825-draft");
    expect(stashCount("tab-1")).toBe(0);
  });

  it("is a stack — the newest draft comes back first", () => {
    pushStash("tab-1", "first");
    pushStash("tab-1", "second");
    expect(popStash("tab-1")).toBe("second");
    expect(popStash("tab-1")).toBe("first");
  });

  it("refuses to stash blank text and pops null on an empty stash", () => {
    expect(pushStash("tab-1", "   ")).toBe(0);
    expect(popStash("tab-1")).toBeNull();
  });

  it("survives a corrupted stash entry instead of throwing at the composer", () => {
    window.localStorage.setItem("lc-stash:tab-1", "{not json");
    expect(stashCount("tab-1")).toBe(0);
    expect(popStash("tab-1")).toBeNull();
  });

  it("clearDrafts drops both the draft and the stash of one pane only", () => {
    writeDraft("tab-1", "draft");
    pushStash("tab-1", "stashed");
    writeDraft("tab-2", "other pane");
    clearDrafts("tab-1");
    expect(readDraft("tab-1")).toBe("");
    expect(stashCount("tab-1")).toBe(0);
    expect(readDraft("tab-2")).toBe("other pane");
  });
});
