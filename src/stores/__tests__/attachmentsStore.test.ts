// Coverage for attachmentsStore — the per-pane attachment queue. Two logics live here: `add`'s
// cross-platform basename derivation (split on both / and \ — a Windows-vs-Unix bug surface), and
// s836 point 20: the queue is keyed by PANE. It used to be one global list, so an image pasted in
// pane A appeared in pane B's composer and the chip's "x" removed it from both.

import { describe, it, expect, beforeEach } from "vitest";
import { useAttachmentsStore } from "@/stores/attachmentsStore";

const A = "tab-A";
const B = "tab-B";
const queue = (tab: string) => useAttachmentsStore.getState().forTab(tab);

beforeEach(() => {
  useAttachmentsStore.setState({ byTab: {} });
});

describe("attachmentsStore", () => {
  it("add derives the name from a POSIX path", () => {
    useAttachmentsStore.getState().add(A, ["/home/user/docs/file.md"]);
    expect(queue(A)[0]!.name).toBe("file.md");
  });

  it("add derives the name from a Windows path (backslashes)", () => {
    useAttachmentsStore.getState().add(A, ["C:\\Repo\\notes\\plan.txt"]);
    expect(queue(A)[0]!.name).toBe("plan.txt");
  });

  it("add falls back to the whole string when there is no separator", () => {
    useAttachmentsStore.getState().add(A, ["bare.png"]);
    expect(queue(A)[0]!.name).toBe("bare.png");
  });

  it("add appends multiple paths and assigns unique ids", () => {
    useAttachmentsStore.getState().add(A, ["/a/x.png", "/b/y.png"]);
    const q = queue(A);
    expect(q.map((a) => a.name)).toEqual(["x.png", "y.png"]);
    expect(q.map((a) => a.path)).toEqual(["/a/x.png", "/b/y.png"]);
    expect(new Set(q.map((a) => a.id)).size).toBe(2);
  });

  it("remove drops by id and clear empties that pane's queue", () => {
    useAttachmentsStore.getState().add(A, ["/a/x.png", "/b/y.png"]);
    const firstId = queue(A)[0]!.id;
    useAttachmentsStore.getState().remove(A, firstId);
    expect(queue(A).map((a) => a.name)).toEqual(["y.png"]);
    useAttachmentsStore.getState().clear(A);
    expect(queue(A)).toHaveLength(0);
  });
});

// s836 point 20 (owner, live): the defect and its three halves.
describe("attachments belong to ONE pane", () => {
  it("a paste in pane A leaves pane B's composer empty", () => {
    useAttachmentsStore.getState().addImage(A, "/tmp/clipboard-1.png");
    expect(queue(A)).toHaveLength(1);
    expect(queue(B)).toHaveLength(0);
  });

  it("removing in A does not touch B", () => {
    useAttachmentsStore.getState().add(A, ["/tmp/a.png"]);
    useAttachmentsStore.getState().add(B, ["/tmp/b.png"]);
    useAttachmentsStore.getState().remove(A, queue(A)[0]!.id);
    expect(queue(A)).toHaveLength(0);
    expect(queue(B).map((x) => x.path)).toEqual(["/tmp/b.png"]);
  });

  it("sending from A clears only A", () => {
    useAttachmentsStore.getState().add(A, ["/tmp/a.png"]);
    useAttachmentsStore.getState().add(B, ["/tmp/b.png"]);
    useAttachmentsStore.getState().clear(A);
    expect(queue(A)).toHaveLength(0);
    expect(queue(B)).toHaveLength(1);
  });

  it("forTab returns a STABLE empty array (Zustand v5: no fresh object per read)", () => {
    expect(queue("nobody")).toBe(queue("nobody-else"));
  });
});

// s827 (C8) — a pasted image is queued with Claude Code's own wording. The sweep measured the old
// behaviour: a `File(image/png)` on the clipboard produced no chip, no text, nothing at all.
describe("addImage", () => {
  it("numbers the chips [Image #1], [Image #2] … and keeps the real path", () => {
    useAttachmentsStore.getState().addImage(A, "C:\\Temp\\claude-launcher-images\\clipboard-1.png");
    useAttachmentsStore.getState().addImage(A, "C:\\Temp\\claude-launcher-images\\clipboard-2.png");
    const q = queue(A);
    expect(q.map((a) => a.label)).toEqual(["[Image #1]", "[Image #2]"]);
    expect(q[1]!.path).toBe("C:\\Temp\\claude-launcher-images\\clipboard-2.png");
    expect(q[1]!.name).toBe("clipboard-2.png");
  });

  it("counts only images, so a dropped file between two pastes does not skip a number", () => {
    useAttachmentsStore.getState().addImage(A, "/tmp/a.png");
    useAttachmentsStore.getState().add(A, ["/tmp/notes.md"]);
    useAttachmentsStore.getState().addImage(A, "/tmp/b.png");
    expect(queue(A).map((x) => x.label)).toEqual(["[Image #1]", undefined, "[Image #2]"]);
  });

  it("numbers per PANE - pane B's first paste is [Image #1], not #2", () => {
    useAttachmentsStore.getState().addImage(A, "/tmp/a.png");
    useAttachmentsStore.getState().addImage(B, "/tmp/b.png");
    expect(queue(B)[0]!.label).toBe("[Image #1]");
  });
});
