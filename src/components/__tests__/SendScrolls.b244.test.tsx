// @vitest-environment jsdom
//
// B244 (owner 2026-10-19: "when I send a message in a session it should scroll me to the bottom of
// the session right away"): a message sent in this pane jumps the conversation to its end; one sent
// in another pane does not. FAILS BEFORE: nothing listened for the send - the view stayed where he
// was reading.

import { describe, it, expect, vi, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { __scrollParts } from "../claude/messages/transcript-scroll";

afterEach(() => vi.restoreAllMocks());

const scroller = () => {
  const el = document.createElement("div");
  el.scrollTo = vi.fn() as unknown as typeof el.scrollTo;
  document.body.appendChild(el);
  return el as HTMLDivElement;
};

describe("B244 - a sent message brings the view to the end", () => {
  it("jumps on a send in its own session, not on one in another pane", () => {
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => { cb(0); return 0; });
    const el = scroller();
    // 2026-11-25 (the scroll's one owner): the jump is the owner's write, no jumpToEndKey any more -
    // the assertion is on the scroll itself
    renderHook(() => __scrollParts.useEndControl({ scrollParent: el, atBottomRef: { current: false }, messageCount: 0, unitCount: 1, sessionId: "s1" }));
    act(() => { window.dispatchEvent(new CustomEvent("lc-local-user-msg", { detail: { sessionId: "s2", text: "elsewhere" } })); });
    expect(el.scrollTo).not.toHaveBeenCalled();
    act(() => { window.dispatchEvent(new CustomEvent("lc-local-user-msg", { detail: { sessionId: "s1", text: "here" } })); });
    expect(el.scrollTo).toHaveBeenCalled();
  });
});
