import { beforeEach, describe, expect, it, vi } from "vitest";
import { useTabsStore, type Tab } from "@/stores/tabsStore";
import { continuedWhere, paneYieldTick } from "../pane-yield";

const tab = (tabId: string, session_id: string, status: Tab["status"] = "ready") =>
  ({ tabId, agentId: "a", label: "alpha", session: { session_id }, status, overrides: {} }) as unknown as Tab;
const elsewhere = (session_id: string, own_idle: boolean, entrypoint = "cli") => ({ session_id, pid: 42, entrypoint, own_idle });

describe("B461 paneYieldTick", () => {
  beforeEach(() => useTabsStore.setState({ tabs: [tab("t1", "s1"), tab("t2", "s2")] }));

  it("a pane at rest lets go and says where the session went", async () => {
    const close = vi.fn().mockResolvedValue(null);
    const out = await paneYieldTick({ list: async () => [elsewhere("s1", true)], close });
    expect(out).toEqual(["s1"]);
    expect(close).toHaveBeenCalledWith("s1");
    const [first, second] = useTabsStore.getState().tabs;
    expect(first).toMatchObject({ status: "ended", endedOutside: true, endedWhere: "in a terminal (pid 42)" });
    expect(second.status).toBe("ready");
  });

  it("a pane in a turn keeps working until its turn ends", async () => {
    const close = vi.fn();
    const out = await paneYieldTick({ list: async () => [elsewhere("s1", false)], close });
    expect(out).toEqual([]);
    expect(close).not.toHaveBeenCalled();
    expect(useTabsStore.getState().tabs[0].status).toBe("ready");
  });

  it("does nothing for a session no ready pane shows, or when the read fails", async () => {
    useTabsStore.setState({ tabs: [tab("t1", "s1", "ended"), tab("t2", "s2")] });
    const close = vi.fn();
    expect(await paneYieldTick({ list: async () => [elsewhere("s1", true), elsewhere("other", true)], close })).toEqual([]);
    expect(await paneYieldTick({ list: () => Promise.reject(new Error("no")), close })).toEqual([]);
    expect(close).not.toHaveBeenCalled();
  });

  it("does not even ask with no ready pane", async () => {
    useTabsStore.setState({ tabs: [] });
    const list = vi.fn();
    await paneYieldTick({ list, close: vi.fn() });
    expect(list).not.toHaveBeenCalled();
  });
});

describe("B461 continuedWhere", () => {
  it("names a terminal and any other program", () => {
    expect(continuedWhere({ entrypoint: "cli", pid: 7 })).toBe("in a terminal (pid 7)");
    expect(continuedWhere({ entrypoint: "sdk-cli", pid: 7 })).toBe("in another program (pid 7)");
  });
});
