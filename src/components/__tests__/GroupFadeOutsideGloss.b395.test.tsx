// @vitest-environment jsdom
//
// B395 (measured 2026-11-02, four panes streaming a tool row every 300 ms): the group summary's
// cross-fade (B183 (13)) sat on the phrases INSIDE the Shimmer, which draws its children a second
// time in the gloss copy - so every change ran two opacity animations, one of them inside the
// gloss's transform-animated layer, and every main frame re-layerized the whole page (Layerize
// 65-86 ms/s -> 29-31 with the copy's fade off). The fade now plays once, on a wrapper around the
// phrases and their gloss. This guard fails if an animated fade lands inside the gloss copy again.
import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { NewActionGroup } from "@/components/conversation/NewConversation";
import { PaneSessionContext } from "@/components/claude/pane-session-context";
import { useConversationStyleStore } from "@/stores/conversationStyleStore";
import type { GroupItem } from "@/lib/action-grouping";

beforeEach(() => {
  document.documentElement.removeAttribute("data-motion");
  useConversationStyleStore.getState().setActionGroups("done"); // open while it runs: what this reads (the default folds it, B935)
});
afterEach(() => cleanup());

const S = "s-b395-fade";
/** A running group: the last call has no result yet, so the header's gloss (Shimmer) is present. */
const tool = (id: string, done: boolean): GroupItem =>
  ({ kind: "tool", msgId: "a1", block: { type: "tool_use", toolUseId: id, toolName: "Bash", input: { command: `node tools/run.mjs --case ${id}` }, result: done ? { content: "ok", isError: false } : undefined } }) as GroupItem;
const group = (n: number) => (
  <PaneSessionContext.Provider value={S}>
    <NewActionGroup items={Array.from({ length: n }, (_, i) => tool(`t${i}`, i < n - 1))} />
  </PaneSessionContext.Provider>
);

describe("B395: the group summary's fade plays once, outside the gloss copy", () => {
  it("a live count change animates the wrapper around the gloss, never an element inside the gloss copy", () => {
    const { container, rerender } = render(group(2));
    expect(container.querySelector(".lc-shim-copy")).not.toBeNull(); // the group runs: the gloss is there
    rerender(group(3));
    const fade = container.querySelector("[data-testid='nc-group-fade']")!;
    expect(fade.className).toContain("lc-b183-fade");
    // the fade wraps the gloss (one animation per change), and nothing fades inside the copy
    expect(fade.querySelector(".lc-shim")).not.toBeNull();
    expect(container.querySelectorAll(".lc-shim-copy .lc-b183-fade, .lc-shim-copy .lc-b183-fade-b, .lc-shim .lc-b183-fade, .lc-shim .lc-b183-fade-b")).toHaveLength(0);
    expect(container.querySelectorAll("[class*='lc-b183-fade']")).toHaveLength(1);
    // the phrases are still the summary the tests and the gate read
    expect(container.querySelector("[data-testid='nc-group-summary']")!.textContent).toMatch(/^Ran 2 scripts/);
  });
});
