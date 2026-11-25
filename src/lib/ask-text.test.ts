import { describe, it, expect } from "vitest";
import { askTextFromActivity, currentAskText, toastSafe, ASK_TEXT_MAX } from "./ask-text";
import { useActivityLineStore } from "@/stores/activityLineStore";

describe("B433: what the card asks, for the toast (one source with B437's activity line)", () => {
  it("a question is its text; a permission names the tool and the call", () => {
    expect(askTextFromActivity({ kind: "question", text: "Merge into main now?" })).toEqual({ kind: "question", tool: null, text: "Merge into main now?" });
    expect(askTextFromActivity({ kind: "allow", tool: "Bash", arg: "git push origin main" })).toEqual({
      kind: "permission",
      tool: "Bash",
      text: "git push origin main",
    });
    expect(askTextFromActivity({ kind: "allow", tool: "Fetch", arg: "" })).toEqual({ kind: "permission", tool: "Fetch", text: "Fetch" });
  });
  it("nothing asked, or nothing readable, says nothing", () => {
    expect(askTextFromActivity(null)).toBeNull();
    expect(askTextFromActivity({ kind: "question", text: "  " })).toBeNull();
  });
  it("strips the control characters the Windows toast XML refuses, and clips a long one", () => {
    expect(toastSafe("a\x07b\x1bc\x00d")).toBe("abcd");
    const t = toastSafe("word ".repeat(100));
    expect(t.length).toBeLessThanOrEqual(ASK_TEXT_MAX);
    expect(t.endsWith("…")).toBe(true);
  });
  it("reads the tab's current ask from the activity-line store", () => {
    useActivityLineStore.getState().setAsk("t9", { kind: "question", text: "Which colour?" });
    expect(currentAskText("t9")?.text).toBe("Which colour?");
    useActivityLineStore.getState().setAsk("t9", null);
    expect(currentAskText("t9")).toBeNull();
  });
});
