// B437: the activity line's store - a write that changes nothing keeps the state (no re-render), and
// a closed tab takes its entry with it (the per-tab-cache leak class).
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/tauri", () => ({ spawnSession: vi.fn(), closeSession: vi.fn(async () => {}), notifyPaneReady: vi.fn() }));

import { forgetActivityLine, useActivityLineStore } from "@/stores/activityLineStore";
import { useTabsStore } from "@/stores/tabsStore";

const tool = { id: "tu1", name: "Bash", arg: "pnpm test", at: 1 };

describe("activityLineStore", () => {
  beforeEach(() => useActivityLineStore.setState({ byTab: {} }));

  it("the same tool row or the same ask is no change", () => {
    const st = useActivityLineStore.getState();
    st.setTool("t1", tool);
    const after = useActivityLineStore.getState().byTab;
    st.setTool("t1", { ...tool, at: 99 });
    expect(useActivityLineStore.getState().byTab).toBe(after);
    st.setAsk("t1", { kind: "question", text: "Merge?" });
    const asked = useActivityLineStore.getState().byTab;
    st.setAsk("t1", { kind: "question", text: "Merge?" });
    expect(useActivityLineStore.getState().byTab).toBe(asked);
    expect(asked.t1).toEqual({ tool, ask: { kind: "question", text: "Merge?" } });
  });

  it("a new tool replaces the old; a null ask clears only the ask", () => {
    const st = useActivityLineStore.getState();
    st.setTool("t1", tool);
    st.setAsk("t1", { kind: "allow", tool: "Bash", arg: "git push" });
    st.setTool("t1", { id: "tu2", name: "Edit", arg: "src/app.ts", at: 2 });
    st.setAsk("t1", null);
    expect(useActivityLineStore.getState().byTab.t1).toEqual({ tool: { id: "tu2", name: "Edit", arg: "src/app.ts", at: 2 } });
  });

  it("a turn's start only moves forward", () => {
    const st = useActivityLineStore.getState();
    st.setTurnStart("t1", 3000);
    const after = useActivityLineStore.getState().byTab;
    st.setTurnStart("t1", 2000);
    expect(useActivityLineStore.getState().byTab).toBe(after);
    st.setTool("t1", tool);
    st.setTurnStart("t1", 4000);
    expect(useActivityLineStore.getState().byTab.t1).toEqual({ tool, turnFrom: 4000 });
  });

  it("clearTab drops the entry; clearing an unknown tab is no change", () => {
    const st = useActivityLineStore.getState();
    st.setTool("t1", tool);
    st.setTool("t2", tool);
    forgetActivityLine("t1");
    expect(Object.keys(useActivityLineStore.getState().byTab)).toEqual(["t2"]);
    const before = useActivityLineStore.getState().byTab;
    forgetActivityLine("nope");
    expect(useActivityLineStore.getState().byTab).toBe(before);
  });

  it("closing a tab clears its line", async () => {
    useTabsStore.setState({ tabs: [{ tabId: "t9", agentId: "alpha", label: "alpha", status: "ready", kind: "claude" } as never], activeTabId: "t9" });
    useActivityLineStore.getState().setTool("t9", tool);
    await useTabsStore.getState().closeTab("t9");
    expect(useActivityLineStore.getState().byTab.t9).toBeUndefined();
  });
});
