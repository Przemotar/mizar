// @vitest-environment jsdom
// B660 (1): Recent > All's Project filter (B367) counted only the configured projects, but since B659
// the list also holds the sessions of folders outside every project (where background sessions run).
// With one project that has saved sessions, the filter hid itself over a list of hundreds of rows
// from many folders - the scorecard's S2 runner opened "All 255" and found no way to narrow it.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { ResumeSession } from "@/lib/tauri";

vi.mock("@/lib/agent-extras", () => ({ readAgentExtras: () => Promise.resolve([]) }));

const session = (uuid: string, mtime: number): ResumeSession => ({ uuid, mtime, preview: uuid }) as ResumeSession;
const byFolder: Record<string, ResumeSession[]> = {
  "projects/alpha": [session("a1", 100)],
  "projects/beta": [],
  "C:/work/elsewhere": [session("e1", 300), session("e2", 200)],
};
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listResumableSessions: async (dir: string) => byFolder[dir] ?? [],
  listActiveSessions: async () => [],
  listBackgroundSessions: async () => [{ cwd: "C:/work/elsewhere" }],
}));
// the list reads the background sessions through a dynamic import of the barrel, which resolves
// the module it re-exports from
vi.mock("@/lib/ipc/sessions", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listBackgroundSessions: async () => [{ cwd: "C:/work/elsewhere" }],
}));

import { ResumeList } from "../session/ResumeList";
import { useAgentsStore } from "@/stores/agentsStore";

afterEach(cleanup);

describe("B660 (1): the Project filter counts every folder the list shows", () => {
  it("one project with history plus a folder outside the projects still shows the filter", async () => {
    useAgentsStore.setState({
      agents: [
        { id: "alpha", label: "alpha", working_dir: "projects/alpha" },
        { id: "beta", label: "beta", working_dir: "projects/beta" },
      ] as never,
      loading: false,
      error: null,
    });
    render(<ResumeList maxItems={500} projectFilter />);
    const filter = await screen.findByTestId("recent-project-filter");
    expect(filter.textContent).toContain("All projects · 3");
  });
});
