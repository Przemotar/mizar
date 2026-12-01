import { describe, it, expect, vi, beforeEach } from "vitest";

const listAgents = vi.fn();
vi.mock("@/lib/tauri", () => ({ listAgents: () => listAgents() }));

import { useAgentsStore } from "../agentsStore";

const alpha = { id: "alpha", label: "alpha", working_dir: "/mock/alpha" };
const beta = { id: "beta", label: "beta", working_dir: "/mock/beta" };

describe("B688: a re-read with the same projects keeps the same array", () => {
  beforeEach(() => {
    useAgentsStore.setState({ agents: [], loading: false, error: null });
    listAgents.mockReset();
  });

  it("keeps the array (and so every reader's effect) when nothing changed", async () => {
    listAgents.mockResolvedValue([{ ...alpha }, { ...beta }]);
    await useAgentsStore.getState().refresh();
    const first = useAgentsStore.getState().agents;
    listAgents.mockResolvedValue([{ ...alpha }, { ...beta }]);
    await useAgentsStore.getState().refresh();
    expect(useAgentsStore.getState().agents).toBe(first);
    expect(useAgentsStore.getState().loading).toBe(false);
  });

  it("takes the new array when a project changed (an outside edit of the config still shows)", async () => {
    listAgents.mockResolvedValue([{ ...alpha }]);
    await useAgentsStore.getState().refresh();
    const first = useAgentsStore.getState().agents;
    listAgents.mockResolvedValue([{ ...alpha, label: "alpha renamed" }]);
    await useAgentsStore.getState().refresh();
    expect(useAgentsStore.getState().agents).not.toBe(first);
    expect(useAgentsStore.getState().agents[0].label).toBe("alpha renamed");
  });
});
