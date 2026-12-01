// B659 (his screenshots 2026-11-26): a session running in a folder no project in the sidebar holds
// could not be opened and was missing from Recent sessions. The folders such sessions run in are
// found once each, compared the way a session finds its project (case, slashes, a subfolder).
import { describe, it, expect } from "vitest";
import { foldersOutsideProjects } from "../background-sessions";

const agents = [
  { id: "alpha", label: "alpha", working_dir: "C:/mock/alpha" },
  { id: "beta", label: "beta", working_dir: "C:\\mock\\beta" },
];

describe("B659 - folders of sessions outside the projects", () => {
  it("lists a folder no project holds, once, and leaves the projects' folders out", () => {
    expect(
      foldersOutsideProjects(agents, ["C:/mock/alpha", "C:\\mock\\gamma", "c:/mock/gamma", "C:/mock/beta/", null, "C:/mock/delta"]),
    ).toEqual(["C:\\mock\\gamma", "C:/mock/delta"]);
  });

  it("no sessions, or all inside projects: nothing to add", () => {
    expect(foldersOutsideProjects(agents, [])).toEqual([]);
    expect(foldersOutsideProjects(agents, ["C:/mock/alpha"])).toEqual([]);
  });
});
