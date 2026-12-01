// @vitest-environment jsdom
//
// B627 (E19: B627 as its line says): the first run offers the folders Claude Code worked in
// recently, the busy ones pre-checked, and adds the checked ones as projects in one click.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const added: string[] = [];
let found: { path: string; sessions: number; last_ms: number }[] = [];
vi.mock("@/lib/tauri", () => ({
  ccRecentFolders: vi.fn(async () => found),
  addProject: vi.fn(async ({ path }: { path: string }) => {
    added.push(path);
    return { id: path.split("/").pop(), label: path.split("/").pop(), working_dir: path, locked: false };
  }),
  listAgents: vi.fn(async () => added.map((p) => ({ id: p.split("/").pop(), label: p, working_dir: p, locked: false }))),
}));
vi.mock("@/lib/project-colours", () => ({ seedProjectColour: vi.fn(async () => {}) }));

import { FirstRunFolders } from "@/components/app/FirstRunFolders";
import { useAgentsStore } from "@/stores/agentsStore";

beforeEach(() => {
  added.length = 0;
  useAgentsStore.setState({ agents: [] } as never);
});
afterEach(cleanup);

describe("B627 first-run folders", () => {
  it("adds the pre-checked folders, and one he checks, in one click", async () => {
    const now = Date.now();
    found = [
      { path: "/mock/alpha", sessions: 7, last_ms: now - 60_000 },
      { path: "/mock/beta", sessions: 1, last_ms: now - 120_000 },
      { path: "/mock/gamma", sessions: 1, last_ms: now - 180_000 },
    ];
    render(<FirstRunFolders addButtons={<span>fallback</span>} />);
    await screen.findByTestId("first-run-folders");
    expect(screen.getAllByTestId("first-run-folder-row")).toHaveLength(3);
    expect(screen.getByTestId("first-run-add-checked").textContent).toBe("Add 1 project");
    fireEvent.click(screen.getByText("gamma"));
    expect(screen.getByTestId("first-run-add-checked").textContent).toBe("Add 2 projects");
    // the page turns into "Pick a project" at the first non-empty list: it must already hold both
    const sizes: number[] = [];
    const unsub = useAgentsStore.subscribe((s) => sizes.push(s.agents.length));
    fireEvent.click(screen.getByTestId("first-run-add-checked"));
    await waitFor(() => expect(useAgentsStore.getState().agents).toHaveLength(2));
    unsub();
    expect(added).toEqual(["/mock/alpha", "/mock/gamma"]);
    expect(sizes.find((n) => n > 0)).toBe(2);
  });

  it("with no recent folder it is the plain add buttons", async () => {
    found = [];
    render(<FirstRunFolders addButtons={<span>fallback</span>} />);
    await waitFor(() => expect(screen.getByText("fallback")).toBeTruthy());
    expect(screen.queryByTestId("first-run-folders")).toBeNull();
  });
});
