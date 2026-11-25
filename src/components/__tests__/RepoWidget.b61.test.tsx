// @vitest-environment jsdom
//
// B61 (owner request 2026-10-05, variant A of the canvas "Repo view options"): a read-only repo
// view in the pane's side stack. Pinned here: what it shows (branch line, changes with counts, the
// "not pushed" mark, history), that a file opens its diff in the conversation's own diff box and a
// commit its files, that "no repository" is said rather than drawn as empty, and the cost rule -
// git is read on open and when a turn of this pane ends, never on a timer.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor, act } from "@testing-library/react";

const repoOverview = vi.fn();
const repoCommitFiles = vi.fn();
const repoFileDiff = vi.fn();
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  repoOverview: (...a: unknown[]) => repoOverview(...a),
  repoCommitFiles: (...a: unknown[]) => repoCommitFiles(...a),
  repoFileDiff: (...a: unknown[]) => repoFileDiff(...a),
}));

import { RepoWidget, branchLine, commitAge } from "../widgets/RepoWidget";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { hunksFromUnified } from "@/lib/new-diff";
import type { Tab } from "@/stores/tabsStore";
import type { RepoOverview } from "@/lib/tauri";

const TAB = {
  tabId: "tab-repo",
  agentId: "alpha",
  label: "alpha",
  status: "ready",
  overrides: {},
  session: { session_id: "s-repo", working_dir: "/work/alpha", agent_id: "alpha" },
} as unknown as Tab;

const now = Math.floor(Date.now() / 1000);
const OVERVIEW: RepoOverview = {
  root: "/work/alpha",
  head: { branch: "main", upstream: "origin/main", ahead: 2, behind: 0, upstream_gone: false, unborn: false },
  head_short: "f6efddf",
  changes: [
    { path: "src/lib/pty-auq.ts", old_path: null, status: "M", staged: false, added: 40, removed: 3, binary: false },
    { path: "scripts/probe.mjs", old_path: null, status: "?", staged: false, added: null, removed: null, binary: false },
  ],
  commits: [
    { hash: "f6efddf0", short: "f6efddf", subject: "Confirm works after own text", author: "A", time: now - 720, pushed: false },
    { hash: "4961e2f0", short: "4961e2f", subject: "Read a permission prompt whole", author: "A", time: now - 7200, pushed: true },
  ],
  reason: null,
};
const DIFF = "diff --git a/src/lib/pty-auq.ts b/src/lib/pty-auq.ts\n--- a/src/lib/pty-auq.ts\n+++ b/src/lib/pty-auq.ts\n@@ -216,3 +216,4 @@ rows\n context line\n-const A = 1;\n+const A = 2;\n+const B = 3;\n";

afterEach(() => {
  cleanup();
  repoOverview.mockReset();
  repoCommitFiles.mockReset();
  repoFileDiff.mockReset();
  vi.useRealTimers();
});

describe("B61 - the repo view", () => {
  it("THE CASE: branch line, changes with counts, a new file, history with the not-pushed mark", async () => {
    repoOverview.mockResolvedValue(OVERVIEW);
    render(<RepoWidget tab={TAB} />);
    await screen.findByTestId("repo-widget");
    expect(screen.getByTestId("repo-branch").textContent).toContain("2 commits not pushed to origin/main");
    const changes = screen.getAllByTestId("repo-change");
    expect(changes[0]!.textContent).toContain("+40");
    expect(changes[0]!.textContent).toContain("−3");
    expect(changes[1]!.textContent).toContain("new");
    expect(screen.getAllByTestId("repo-commit")).toHaveLength(2);
    expect(screen.getAllByTestId("repo-unpushed")).toHaveLength(1);
    expect(repoOverview).toHaveBeenCalledWith("/work/alpha");
  });

  it("a changed file opens its diff in the conversation's diff box, with the file's line numbers", async () => {
    repoOverview.mockResolvedValue(OVERVIEW);
    repoFileDiff.mockResolvedValue({ diff: DIFF, truncated: false, reason: null });
    render(<RepoWidget tab={TAB} />);
    fireEvent.click((await screen.findAllByTestId("repo-change"))[0]!);
    const box = await screen.findByTestId("nc-diff");
    expect(repoFileDiff).toHaveBeenCalledWith("/work/alpha", "src/lib/pty-auq.ts", null);
    expect(box.textContent).toContain("const B = 3;");
    expect(box.textContent).toContain("217");
  });

  it("a commit opens its files, and a file of it its diff in that commit", async () => {
    repoOverview.mockResolvedValue(OVERVIEW);
    repoCommitFiles.mockResolvedValue([{ path: "b.txt", old_path: null, status: "A", staged: false, added: 1, removed: 0, binary: false }]);
    repoFileDiff.mockResolvedValue({ diff: "@@ -0,0 +1 @@\n+one\n", truncated: false, reason: null });
    render(<RepoWidget tab={TAB} />);
    fireEvent.click((await screen.findAllByTestId("repo-commit"))[0]!);
    await waitFor(() => expect(repoCommitFiles).toHaveBeenCalledWith("/work/alpha", "f6efddf0"));
    const files = await screen.findAllByTestId("repo-change");
    fireEvent.click(files.find((f) => f.textContent?.includes("b.txt"))!);
    await screen.findByTestId("nc-diff");
    expect(repoFileDiff).toHaveBeenLastCalledWith("/work/alpha", "b.txt", "f6efddf0");
  });

  it("no repository is said, not drawn as an empty list", async () => {
    repoOverview.mockResolvedValue({ ...OVERVIEW, root: "", changes: [], commits: [], reason: "not a git repository" });
    render(<RepoWidget tab={TAB} />);
    expect((await screen.findByTestId("repo-none")).textContent).toContain("not a git repository");
  });

  it("reads on open and when a turn of this pane ends - never on a timer", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    repoOverview.mockResolvedValue(OVERVIEW);
    render(<RepoWidget tab={TAB} />);
    await screen.findByTestId("repo-widget");
    expect(repoOverview).toHaveBeenCalledTimes(1);
    await act(async () => {
      vi.advanceTimersByTime(120_000);
    });
    expect(repoOverview).toHaveBeenCalledTimes(1);
    act(() => {
      usePaneActivityStore.setState((s) => ({
        byTab: { ...s.byTab, [TAB.tabId]: { lastActivityTs: Date.now(), lastEndTurnTs: Date.now(), lastUserInputTs: 0 } },
      }));
    });
    await waitFor(() => expect(repoOverview).toHaveBeenCalledTimes(2));
  });
});

describe("B61 - the pure parts", () => {
  it("the branch line covers every head", () => {
    expect(branchLine({ ...OVERVIEW, head: { ...OVERVIEW.head, ahead: 0 } })).toBe("Up to date with origin/main (as of the last fetch)");
    expect(branchLine({ ...OVERVIEW, head: { ...OVERVIEW.head, branch: null } })).toBe("Detached at f6efddf");
    expect(branchLine({ ...OVERVIEW, head: { ...OVERVIEW.head, upstream: null } })).toMatch(/^No upstream/);
    expect(branchLine({ ...OVERVIEW, head: { ...OVERVIEW.head, ahead: 1, behind: 3 } })).toBe(
      "1 commit not pushed to origin/main · 3 behind origin/main (as of the last fetch)",
    );
  });

  it("a commit's age", () => {
    const t = 1_700_000_000;
    expect(commitAge(t - 30, t * 1000)).toBe("now");
    expect(commitAge(t - 720, t * 1000)).toBe("12m");
    expect(commitAge(t - 7200, t * 1000)).toBe("2h");
    expect(commitAge(t - 86400 * 3, t * 1000)).toBe("3d");
  });

  it("git's diff text becomes rows with the file's own line numbers", () => {
    const [h] = hunksFromUnified(DIFF);
    expect(h).toEqual([
      { t: "ctx", old: 216, new: 216, text: "context line" },
      { t: "del", old: 217, new: null, text: "const A = 1;" },
      { t: "add", old: null, new: 217, text: "const A = 2;" },
      { t: "add", old: null, new: 218, text: "const B = 3;" },
    ]);
  });
});
