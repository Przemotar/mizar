// @vitest-environment jsdom
//
// B369 (report 2026-10-25-0041, docs/redesign/b369/SPEC.md): the Repo panel's Branches section and
// its full-size view. Pinned here: Branches is one collapsed row until opened (and git lists the
// branches only then); a click on a branch shows that branch's history, the current branch or the
// heading's x goes back to HEAD's; Expand makes two columns with the selected file's diff on the
// right (never under the row), and Esc collapses it.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor, within, act } from "@testing-library/react";

const repoOverview = vi.fn();
const repoCommitFiles = vi.fn();
const repoFileDiff = vi.fn();
const repoBranches = vi.fn();
const repoLog = vi.fn();
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  repoOverview: (...a: unknown[]) => repoOverview(...a),
  repoCommitFiles: (...a: unknown[]) => repoCommitFiles(...a),
  repoFileDiff: (...a: unknown[]) => repoFileDiff(...a),
  repoBranches: (...a: unknown[]) => repoBranches(...a),
  repoLog: (...a: unknown[]) => repoLog(...a),
}));

import { RepoWidget, branchTrack } from "../widgets/RepoWidget";
import { SidePanelStack } from "../pane/SidePanelStack";
import { __resetConversationStyleStoreForTests, useConversationStyleStore } from "@/stores/conversationStyleStore";
import type { Tab } from "@/stores/tabsStore";
import type { RepoBranch, RepoOverview } from "@/lib/tauri";

const TAB = {
  tabId: "tab-b369",
  agentId: "alpha",
  label: "alpha",
  status: "ready",
  overrides: {},
  session: { session_id: "s-b369", working_dir: "/mock/alpha", agent_id: "alpha" },
} as unknown as Tab;

const now = Math.floor(Date.now() / 1000);
const OVERVIEW: RepoOverview = {
  root: "/mock/alpha",
  head: { branch: "main", upstream: "origin/main", ahead: 1, behind: 0, upstream_gone: false, unborn: false },
  head_short: "f6efddf",
  changes: [{ path: "src/a.ts", old_path: null, status: "M", staged: false, added: 2, removed: 1, binary: false }],
  commits: [{ hash: "f6efddf0", short: "f6efddf", subject: "Main work", author: "A", time: now - 720, pushed: false }],
  branch_count: 3,
  reason: null,
};
const BRANCHES: RepoBranch[] = [
  { name: "main", current: true, upstream: "origin/main", ahead: 1, behind: 0, upstream_gone: false, time: now - 720, short: "f6efddf", subject: "Main work" },
  { name: "feature/beta", current: false, upstream: "origin/feature/beta", ahead: 2, behind: 1, upstream_gone: false, time: now - 3600, short: "0713616", subject: "Beta work" },
  { name: "spike", current: false, upstream: null, ahead: 0, behind: 0, upstream_gone: false, time: now - 86400, short: "4961e2f", subject: "Try it" },
];
const BETA_LOG = [
  { hash: "07136160", short: "0713616", subject: "Beta work", author: "A", time: now - 3600, pushed: false },
  { hash: "3af8b260", short: "3af8b26", subject: "Beta base", author: "A", time: now - 7200, pushed: true },
];
const DIFF = "--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,2 +1,3 @@\n context\n-old line\n+new line\n+another\n";

beforeEach(() => {
  __resetConversationStyleStoreForTests();
  repoOverview.mockResolvedValue(OVERVIEW);
  repoBranches.mockResolvedValue(BRANCHES);
  repoLog.mockResolvedValue(BETA_LOG);
  repoFileDiff.mockResolvedValue({ diff: DIFF, truncated: false, reason: null });
});

afterEach(() => {
  cleanup();
  for (const f of [repoOverview, repoCommitFiles, repoFileDiff, repoBranches, repoLog]) f.mockReset();
});

const subjects = () => screen.getAllByTestId("repo-commit").map((c) => c.querySelector(".lc-repo-subject")?.textContent);

describe("B369 - Branches", () => {
  it("is one collapsed row with the count; opening it lists the branches (read only then)", async () => {
    render(<RepoWidget tab={TAB} />);
    const toggle = await screen.findByTestId("repo-branches-toggle");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toContain("3");
    expect(screen.queryByTestId("repo-branches")).toBeNull();
    expect(repoBranches).not.toHaveBeenCalled();
    fireEvent.click(toggle);
    const rows = await screen.findAllByTestId("repo-branch-row");
    expect(repoBranches).toHaveBeenCalledWith("/mock/alpha");
    expect(rows.map((r) => r.getAttribute("data-branch"))).toEqual(["main", "feature/beta", "spike"]);
    expect(rows[0]!.textContent).toContain("current");
    expect(rows[1]!.textContent).toContain("↑2 ↓1");
    expect(rows[2]!.textContent).toContain("no upstream");
    expect(rows[1]!.getAttribute("title")).toContain("0713616 Beta work");
    fireEvent.click(toggle);
    expect(screen.queryByTestId("repo-branches")).toBeNull();
  });

  it("picking a branch swaps the history for that branch's; the current branch or x goes back", async () => {
    render(<RepoWidget tab={TAB} />);
    fireEvent.click(await screen.findByTestId("repo-branches-toggle"));
    const beta = (await screen.findAllByTestId("repo-branch-row"))[1]!;
    expect(subjects()).toEqual(["Main work"]);
    fireEvent.click(beta);
    await waitFor(() => expect(subjects()).toEqual(["Beta work", "Beta base"]));
    expect(repoLog).toHaveBeenCalledWith("/mock/alpha", "feature/beta");
    expect(screen.getByTestId("repo-history-head").textContent).toContain("feature/beta");
    expect(beta.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getAllByTestId("repo-unpushed")).toHaveLength(1);
    fireEvent.click(screen.getByTestId("repo-history-reset"));
    expect(subjects()).toEqual(["Main work"]);
    expect(screen.queryByTestId("repo-history-reset")).toBeNull();
    fireEvent.click(screen.getAllByTestId("repo-branch-row")[1]!);
    await waitFor(() => expect(subjects()).toEqual(["Beta work", "Beta base"]));
    fireEvent.click(screen.getAllByTestId("repo-branch-row")[0]!); // the current branch
    expect(subjects()).toEqual(["Main work"]);
  });

  it("picking A then B shows B's history even when A's answer comes last", async () => {
    const pending: Record<string, (v: unknown) => void> = {};
    repoLog.mockImplementation((_cwd: string, branch: string) => new Promise((res) => (pending[branch] = res)));
    render(<RepoWidget tab={TAB} />);
    fireEvent.click(await screen.findByTestId("repo-branches-toggle"));
    const rows = await screen.findAllByTestId("repo-branch-row");
    fireEvent.click(rows[1]!); // feature/beta
    fireEvent.click(rows[2]!); // spike
    await waitFor(() => expect(pending["spike"]).toBeTypeOf("function"));
    await act(async () => {
      pending["spike"]!([{ hash: "52be0d10", short: "52be0d1", subject: "Try it", author: "A", time: now - 86400, pushed: null }]);
    });
    await act(async () => {
      pending["feature/beta"]!(BETA_LOG);
    });
    expect(subjects()).toEqual(["Try it"]);
    expect(screen.getByTestId("repo-history-head").textContent).toContain("spike");
  });

  it("another folder starts the branches and the picked history over", async () => {
    const { rerender } = render(<RepoWidget tab={TAB} />);
    fireEvent.click(await screen.findByTestId("repo-branches-toggle"));
    fireEvent.click((await screen.findAllByTestId("repo-branch-row"))[1]!);
    await waitFor(() => expect(subjects()).toEqual(["Beta work", "Beta base"]));
    const other = { ...TAB, session: { ...TAB.session, working_dir: "/mock/beta" } } as unknown as Tab;
    rerender(<RepoWidget tab={other} />);
    await waitFor(() => expect(repoOverview).toHaveBeenLastCalledWith("/mock/beta"));
    await waitFor(() => expect(subjects()).toEqual(["Main work"]));
    expect(screen.queryByTestId("repo-history-reset")).toBeNull();
    await waitFor(() => expect(repoBranches).toHaveBeenLastCalledWith("/mock/beta"));
  });

  it("a branch's standing against its upstream", () => {
    const b = BRANCHES[1]!;
    expect(branchTrack(b)).toBe("↑2 ↓1");
    expect(branchTrack({ ...b, ahead: 0, behind: 0 })).toBe("");
    expect(branchTrack({ ...b, upstream_gone: true })).toBe("gone");
    expect(branchTrack({ ...b, upstream: null })).toBe("no upstream");
  });
});

describe("B369 - the full-size view", () => {
  it("Expand makes two columns: the lists left, the picked file's diff right (not under the row)", async () => {
    render(<RepoWidget tab={TAB} />);
    const expand = await screen.findByTestId("repo-expand");
    expect(expand.textContent).toContain("Expand");
    fireEvent.click(expand);
    expect(useConversationStyleStore.getState().repoExpanded["s-b369"]).toBe(true);
    expect(screen.getByTestId("repo-widget").getAttribute("data-expanded")).toBe("true");
    expect(screen.getByTestId("repo-expand").textContent).toContain("Collapse");
    const list = screen.getByTestId("repo-list");
    const pane = screen.getByTestId("repo-diff-pane");
    expect(pane.textContent).toContain("Pick a file to read its diff");
    fireEvent.click(within(list).getAllByTestId("repo-change")[0]!);
    const box = await within(pane).findByTestId("nc-diff");
    expect(box.textContent).toContain("another");
    expect(within(list).queryByTestId("repo-diff")).toBeNull();
    expect(within(pane).getByTestId("repo-diff-head").textContent).toContain("src/a.ts");
    // the header names the file; the diff box below does not repeat it (B369 review, CSS)
    expect(within(pane).getByTestId("repo-diff-head").textContent).toContain("modified · working tree");
  });

  it("widens the side stack to the pane's full width, as Context's Expand does", async () => {
    const tab = { ...TAB, sidePanels: [{ kind: "repo", order: 0 }] } as unknown as Tab;
    render(<SidePanelStack tab={tab} />);
    fireEvent.click(await screen.findByTestId("repo-expand"));
    expect(screen.getByTestId("side-stack").className).toContain("is-expanded");
    fireEvent.click(screen.getByTestId("repo-expand"));
    expect(screen.getByTestId("side-stack").className).not.toContain("is-expanded");
  });

  it("narrow keeps the inline diff; Esc in the expanded view collapses it", async () => {
    render(<RepoWidget tab={TAB} />);
    fireEvent.click((await screen.findAllByTestId("repo-change"))[0]!);
    await screen.findByTestId("repo-diff");
    expect(screen.queryByTestId("repo-diff-pane")).toBeNull();
    fireEvent.click(screen.getByTestId("repo-expand"));
    expect(screen.getByTestId("repo-diff-pane")).toBeTruthy();
    // handled once: the event is marked, so the window's own Esc listeners leave it alone
    expect(fireEvent.keyDown(screen.getByTestId("repo-expand"), { key: "Escape" })).toBe(false);
    expect(useConversationStyleStore.getState().repoExpanded["s-b369"]).toBe(false);
    expect(screen.queryByTestId("repo-diff-pane")).toBeNull();
  });

  it("an Esc someone else already handled does not collapse it", async () => {
    render(<RepoWidget tab={TAB} />);
    fireEvent.click(await screen.findByTestId("repo-expand"));
    const ev = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    ev.preventDefault();
    screen.getByTestId("repo-expand").dispatchEvent(ev);
    expect(useConversationStyleStore.getState().repoExpanded["s-b369"]).toBe(true);
  });

  it("never stuck at full width: expanded, then no repository - Collapse and Esc still work", async () => {
    render(<RepoWidget tab={TAB} />);
    fireEvent.click(await screen.findByTestId("repo-expand"));
    repoOverview.mockResolvedValue({ ...OVERVIEW, root: "", changes: [], commits: [], reason: "not a git repository" });
    fireEvent.click(screen.getByTestId("repo-refresh"));
    expect((await screen.findByTestId("repo-none")).textContent).toContain("not a git repository");
    const collapse = screen.getByTestId("repo-expand");
    expect(collapse.textContent).toContain("Collapse");
    fireEvent.keyDown(collapse, { key: "Escape" });
    expect(useConversationStyleStore.getState().repoExpanded["s-b369"]).toBe(false);
    expect(screen.getByTestId("repo-none")).toBeTruthy();
    expect(screen.queryByTestId("repo-expand")).toBeNull();
    // and the button itself, from a fresh expanded state
    act(() => useConversationStyleStore.getState().setRepoExpanded("s-b369", true));
    fireEvent.click(screen.getByTestId("repo-expand"));
    expect(useConversationStyleStore.getState().repoExpanded["s-b369"]).toBe(false);
  });
});
