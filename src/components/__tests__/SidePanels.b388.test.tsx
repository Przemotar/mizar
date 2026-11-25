// @vitest-environment jsdom
//
// B388 (B369 review, the low items left): (1) with the Repo panel's full-size view widening the side
// stack, the Context panel's own button still read "Expand" - it reads "Collapse" now and narrows
// the stack; (2) the Repo flag set before the session id arrived sat under the tab key, so the panel
// collapsed once when the id landed - it moves to the session's key.
// FAILS BEFORE: (1) the button read "Expand" and its click widened nothing; (2) the wide view closed.
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";

vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getContextLedger: vi.fn().mockResolvedValue(null),
  repoOverview: vi.fn().mockResolvedValue(null),
}));

import { ContextPanel } from "@/components/observability/ContextPanel";
import { RepoWidget } from "@/components/widgets/RepoWidget";
import { __resetConversationStyleStoreForTests, useConversationStyleStore } from "@/stores/conversationStyleStore";
import type { Tab } from "@/stores/tabsStore";

beforeEach(() => {
  cleanup();
  __resetConversationStyleStoreForTests();
});

describe("B388 (1) - Context reads the stack the Repo view widened", () => {
  it("reads Collapse, and its click narrows the stack", () => {
    const collapse = vi.fn();
    render(<ContextPanel sessionId="s1" repoWide onCollapseStack={collapse} />);
    const btn = screen.getByTestId("context-expand");
    expect(btn.textContent).toMatch(/Collapse/);
    expect(screen.getByTestId("context-panel").getAttribute("data-expanded")).toBe("true");
    fireEvent.click(btn);
    expect(collapse).toHaveBeenCalledTimes(1);
    expect(useConversationStyleStore.getState().contextExpanded.s1).toBe(false);
  });
  it("without the Repo view: Expand widens Context alone, as before", () => {
    render(<ContextPanel sessionId="s1" />);
    const btn = screen.getByTestId("context-expand");
    expect(btn.textContent).toMatch(/Expand/);
    fireEvent.click(btn);
    expect(useConversationStyleStore.getState().contextExpanded.s1).toBe(true);
  });
});

describe("B388 (2) - the Repo flag follows the session id when it lands", () => {
  it("set under the tab, it moves to the session's key and stays on", () => {
    const tab = { tabId: "tab-1", agentId: "alpha", label: "alpha", status: "spawning", overrides: {}, session: null } as unknown as Tab;
    const { rerender } = render(<RepoWidget tab={tab} />);
    act(() => useConversationStyleStore.getState().setRepoExpanded("tab-1", true));
    const withSession = { ...tab, status: "ready", session: { session_id: "s-9", working_dir: "/mock/alpha", agent_id: "alpha" } } as unknown as Tab;
    rerender(<RepoWidget tab={withSession} />);
    const flags = useConversationStyleStore.getState().repoExpanded;
    expect(flags["s-9"]).toBe(true);
    expect(flags["tab-1"]).toBeUndefined();
  });
});
