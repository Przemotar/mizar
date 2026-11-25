// @vitest-environment jsdom
// B575: a press or keyboard focus inside a pane makes it the active one (the B554 ring follows him).
import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { paneEnterProps } from "@/lib/pane-enter";
import { useTabsStore, type Tab } from "@/stores/tabsStore";

afterEach(cleanup);

function Pane({ tabId }: { tabId: string }) {
  return (
    <div className="lc-pane" {...paneEnterProps(tabId)}>
      <div data-testid={`transcript-${tabId}`}>a reply</div>
      <textarea data-testid={`composer-${tabId}`} />
    </div>
  );
}

describe("going into a pane makes it active (B575)", () => {
  it("a press in B's transcript, then Tab-focus into A's composer, move the active pane each time", () => {
    useTabsStore.setState({ tabs: [{ tabId: "a" }, { tabId: "b" }] as unknown as Tab[], activeTabId: "a" });
    const { getByTestId } = render(<><Pane tabId="a" /><Pane tabId="b" /></>);
    getByTestId("transcript-b").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    expect(useTabsStore.getState().activeTabId).toBe("b");
    (getByTestId("composer-a") as HTMLTextAreaElement).focus();
    expect(useTabsStore.getState().activeTabId).toBe("a");
  });
});
