// @vitest-environment jsdom
//
// B430 review fixes 3 + 4: "Send N comments" marks the comments sent only when a composer took the
// text (`handled`), and Undo makes them drafts again only when the review actually left the box
// (`removed`); otherwise the line says the review was edited and left as it is.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sendReview, undoReview } from "../changes/ChangesView";
import { resetReviewCache, useReviewStore } from "@/stores/reviewStore";
import { removeInsert, mergeInsert } from "../pane-input/use-composer-effects";

const SID = "mock-sess-send";
const TAB = "tab-send";

/** A stand-in composer: the insert listener's contract (handled / removed) over a plain string. */
function composer(initial: string) {
  const box = { text: initial };
  const onInsert = (e: Event) => {
    const d = (e as CustomEvent<{ content: string; tabId: string; handled?: boolean }>).detail;
    if (d.tabId !== TAB) return;
    d.handled = true;
    box.text = mergeInsert(box.text, d.content, { name: "review" });
  };
  const onRemove = (e: Event) => {
    const d = (e as CustomEvent<{ content: string; tabId: string; removed?: boolean }>).detail;
    if (d.tabId !== TAB || removeInsert(box.text, d.content) === box.text) return;
    d.removed = true;
    box.text = removeInsert(box.text, d.content);
  };
  window.addEventListener("lc-insert-prompt", onInsert);
  window.addEventListener("lc-remove-insert", onRemove);
  return { box, off: () => (window.removeEventListener("lc-insert-prompt", onInsert), window.removeEventListener("lc-remove-insert", onRemove)) };
}

const draft = (text: string) => {
  const st = useReviewStore.getState();
  st.openEditor(SID, { path: "src/a.ts", side: "new", start: 3, end: 3, text, scope: "session", lines: ["x"], sortLine: 3 });
  st.saveEditor(SID);
};
const comments = () => useReviewStore.getState().bySession[SID]?.comments ?? [];

describe("B430 Send and Undo report what happened", () => {
  let off: (() => void) | null = null;
  beforeEach(() => {
    window.localStorage.clear();
    resetReviewCache();
  });
  afterEach(() => off?.());

  it("with no composer mounted the comments stay drafts", () => {
    draft("fix it");
    expect(sendReview(TAB, SID, [])).toBe("no-composer");
    expect(comments()[0]!.sentAt).toBeUndefined();
    expect(useReviewStore.getState().lastSend[TAB]).toBeUndefined();
  });

  it("a composer takes it below the maintainer's words; Undo restores the maintainer's words and the drafts", () => {
    const c = composer("the maintainer's words");
    off = c.off;
    draft("fix it");
    expect(sendReview(TAB, SID, [])).toBe("sent");
    expect(c.box.text.startsWith("the maintainer's words\n\nReview of my changes (1 comment):")).toBe(true);
    expect(comments()[0]!.sentAt).toBeDefined();
    expect(undoReview(TAB)).toBe(true);
    expect(c.box.text).toBe("the maintainer's words");
    expect(comments()[0]!.sentAt).toBeUndefined();
  });

  it("an Undo after he edited the review leaves it, the comments stay sent", () => {
    const c = composer("");
    off = c.off;
    draft("fix it");
    sendReview(TAB, SID, []);
    c.box.text = c.box.text.replace("fix it", "fix it, please");
    expect(undoReview(TAB)).toBe(false);
    expect(c.box.text).toContain("fix it, please");
    expect(comments()[0]!.sentAt).toBeDefined();
    expect(useReviewStore.getState().lastSend[TAB]?.undoFailed).toBe(true);
  });
});
