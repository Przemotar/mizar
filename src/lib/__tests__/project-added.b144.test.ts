// @vitest-environment jsdom
//
// B144: after a clone the project is on the list (the agents store reloads through list_agents),
// lands at its bottom (B238, owner 2026-10-18; it led the list before) and reads "new"; B195 (owner 2026-10-14): neither a clone nor an added folder opens a
// session - the project only joins the list.

import { beforeEach, describe, expect, it, vi } from "vitest";

const listAgents = vi.fn();
vi.mock("@/lib/tauri", () => ({ listAgents: (...a: unknown[]) => listAgents(...a) }));

import { afterProjectAdded } from "../project-added";
import { orderProjects } from "../project-prefs";
import { useAgentsStore } from "@/stores/agentsStore";
import { useNewProjectsStore } from "@/stores/newProjectsStore";
import { useProjectPrefsStore } from "@/stores/projectPrefsStore";
import { useTabsStore } from "@/stores/tabsStore";

const agent = (id: string) => ({ id, label: id, working_dir: `/mock/Projects/${id}`, locked: false });

beforeEach(() => {
  listAgents.mockReset();
  listAgents.mockResolvedValue([agent("alpha"), agent("beta"), agent("alpha-cli")]);
  useAgentsStore.setState({ agents: [agent("alpha"), agent("beta")] });
  useNewProjectsStore.setState({ ids: [] });
  useProjectPrefsStore.getState().setOrder(["beta"]);
});

describe("afterProjectAdded (B144)", () => {
  it("a clone: list reloaded, the row last and new, no session opened (B195, B238)", async () => {
    const openTab = vi.fn().mockResolvedValue(undefined);
    useTabsStore.setState({ openTab } as never);
    await afterProjectAdded(agent("alpha-cli") as never);
    expect(listAgents).toHaveBeenCalled();
    expect(useAgentsStore.getState().agents.map((a) => a.id)).toContain("alpha-cli");
    // B238: the saved order is kept as it was; the new id is not in it, so it shows last
    expect(useProjectPrefsStore.getState().order).toEqual(["beta"]);
    const ids = useAgentsStore.getState().agents.map((a) => a.id);
    expect(orderProjects(ids, useProjectPrefsStore.getState().order).at(-1)).toBe("alpha-cli");
    expect(useNewProjectsStore.getState().ids).toEqual(["alpha-cli"]);
    expect(openTab).not.toHaveBeenCalled();
  });

  it("a user who never reordered keeps a natural order (nothing else is frozen)", async () => {
    useProjectPrefsStore.getState().setOrder([]);
    useTabsStore.setState({ openTab: vi.fn().mockResolvedValue(undefined) } as never);
    await afterProjectAdded(agent("alpha-cli") as never);
    expect(useProjectPrefsStore.getState().order).toEqual([]);
    expect(orderProjects(["alpha", "beta", "alpha-cli"], []).at(-1)).toBe("alpha-cli");
  });

  it("B238: an id already in the saved order (re-added after a removal) leaves it, so it shows last", async () => {
    useProjectPrefsStore.getState().setOrder(["alpha-cli", "beta", "alpha"]);
    useTabsStore.setState({ openTab: vi.fn().mockResolvedValue(undefined) } as never);
    await afterProjectAdded(agent("alpha-cli") as never);
    expect(useProjectPrefsStore.getState().order).toEqual(["beta", "alpha"]);
    expect(orderProjects(["alpha", "beta", "alpha-cli"], useProjectPrefsStore.getState().order)).toEqual(["beta", "alpha", "alpha-cli"]);
  });

  it("a folder: the same row, no session", async () => {
    const openTab = vi.fn().mockResolvedValue(undefined);
    useTabsStore.setState({ openTab } as never);
    await afterProjectAdded(agent("alpha-cli") as never);
    expect(useNewProjectsStore.getState().ids).toEqual(["alpha-cli"]);
    expect(useProjectPrefsStore.getState().order).not.toContain("alpha-cli");
    expect(openTab).not.toHaveBeenCalled();
  });
});
