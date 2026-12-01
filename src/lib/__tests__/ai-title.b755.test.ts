// B755 (the 0.2 code review): after /clear, /branch or a background continuation the tail follows a
// new conversation id while the pane keeps its spawn id, so B708's check refused every later title of
// the pane's own conversation. The conversations the tail moved to are the pane's too.
import { describe, expect, it } from "vitest";
import { noteConversationFollowed, titleIsForPane } from "@/lib/ai-title";

describe("B755: a pane's titles after its conversation moved", () => {
  it("a title of the conversation the tail moved to is the pane's; a stranger's still is not", () => {
    expect(titleIsForPane("conv-b", "spawn-a")).toBe(false);
    noteConversationFollowed("spawn-a", "conv-b");
    expect(titleIsForPane("conv-b", "spawn-a")).toBe(true);
    noteConversationFollowed("spawn-a", "conv-c"); // a second /clear
    expect(titleIsForPane("conv-c", "spawn-a")).toBe(true);
    expect(titleIsForPane("bg-x", "spawn-a")).toBe(false);
    expect(titleIsForPane("conv-b", "spawn-other")).toBe(false);
  });
});
