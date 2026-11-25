// @vitest-environment jsdom
//
// T1843 (stranger test, finding 2): the projects root is a visible per-identity setting, not a
// hidden machine-wide file. Settings shows it, and Clear writes "no root" for this launcher only.
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

const projectsRootSet = vi.fn();
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  emptyProjectRoot: () => Promise.resolve("/home/someone/claude-projects"),
  projectsRootGet: () => Promise.resolve({ path: "/work/repo", setting_file: "/cfg/projects-root.txt" }),
  projectsRootSet: (p: string | null) => projectsRootSet(p),
}));

import { NewSessionsSection } from "../sections";

afterEach(cleanup);

describe("Projects root setting", () => {
  it("shows the folder and says nothing about a registry (T1862)", async () => {
    render(<NewSessionsSection />);
    await screen.findByText("/work/repo");
    expect(document.body.textContent).not.toMatch(/agents.toml|Registry/);
  });

  it("Clear sets no root for this launcher", async () => {
    projectsRootSet.mockResolvedValue({ path: null, setting_file: "/cfg/projects-root.txt" });
    render(<NewSessionsSection />);
    fireEvent.click(await screen.findByTestId("settings-projects-root-clear"));
    await waitFor(() => expect(projectsRootSet).toHaveBeenCalledWith(null));
    await screen.findByText("not set");
  });
});
