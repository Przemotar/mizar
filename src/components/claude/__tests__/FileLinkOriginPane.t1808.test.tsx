// @vitest-environment jsdom
//
// T1808 (report: clicking a file in the conversation still does not preview the right
// file). His screenshot: `PROMPT-FROM-SCRATCH.txt` clicked in the project-b pane opened as
// "FILE - PROJECT-A" and was looked up in C:\work\project-a - the FOCUSED pane's session.
//
// FAILS BEFORE: the event carried only `{ path }`, so the opener resolved the cwd and the session
// label from the active tab. Two panes with different cwds, a link clicked in the NON-active one.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

// B18: a chip is a link once the preview's lookup finds it; here every lookup succeeds, and the
// lookup's arguments are kept so the test can see WHICH session it was asked in.
const lookups = vi.fn(async (_cmd: string, _args: Record<string, unknown>) => true);
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args: Record<string, unknown>) => (cmd === "preview_path_exists" ? lookups(cmd, args) : Promise.resolve(null)),
}));

import { Markdown } from "@/components/claude/Markdown";
import { useTabsStore } from "@/stores/tabsStore";
import { __resetPathLinkCacheForTests } from "@/lib/path-link-check";
import { FileNameTarget } from "@/components/claude/tools/action-labels";
import { previewTab, type FilePreviewDetail } from "@/lib/file-preview-origin";
import { getSessionCwd, noteSessionCwd, resetSessionCwds } from "@/lib/session-cwd";
import type { Tab } from "@/stores/tabsStore";

const tab = (tabId: string, agentId: string, cwd: string): Tab =>
  ({
    tabId,
    agentId,
    label: agentId,
    status: "ready",
    overrides: {},
    session: { session_id: `s-${tabId}`, working_dir: cwd, agent_id: agentId },
  }) as Tab;

const A = tab("tab-a", "project-a", "C:\\work\\project-a");
const B = tab("tab-b", "project-b", "C:\\work\\project-b");

let seen: FilePreviewDetail[] = [];
const onOpen = (e: Event) => seen.push((e as CustomEvent<FilePreviewDetail>).detail);

beforeEach(() => {
  seen = [];
  __resetPathLinkCacheForTests();
  lookups.mockClear();
  useTabsStore.setState({ tabs: [A, B], activeTabId: A.tabId } as never);
  resetSessionCwds();
  noteSessionCwd(A.tabId, A.session!.working_dir);
  noteSessionCwd(B.tabId, B.session!.working_dir);
  window.addEventListener("lc-open-file-preview", onOpen);
});
afterEach(() => {
  window.removeEventListener("lc-open-file-preview", onOpen);
  cleanup();
});

function twoPanes(inB: React.ReactNode) {
  render(
    <>
      <div className="lc-pane-split" data-tab-id={A.tabId}>
        <Markdown>{"Nothing to click here."}</Markdown>
      </div>
      <div className="lc-pane-split" data-tab-id={B.tabId}>
        {inB}
      </div>
    </>,
  );
}

describe("T1808 - a file link resolves in the pane it was clicked in", () => {
  it("THE CASE: a chip in pane B, while pane A is active, opens in B's session cwd", async () => {
    twoPanes(<Markdown>{"See `PROMPT-FROM-SCRATCH.txt` in the repo."}</Markdown>);
    await waitFor(() => expect(document.querySelector("[data-path-chip]")).not.toBeNull());
    // B18: the existence check was asked in B's session too, not the active A.
    expect(lookups.mock.calls[0]![1]).toMatchObject({ agentId: "project-b", cwd: B.session!.working_dir });
    fireEvent.click(screen.getByText("PROMPT-FROM-SCRATCH.txt"));
    expect(seen).toHaveLength(1);
    expect(seen[0].tabId).toBe(B.tabId);

    // What App's opener does with it: the origin pane wins over the active one.
    const target = previewTab(seen[0], [A, B], A.tabId);
    expect(target?.agentId).toBe("project-b"); // the drawer header names B
    expect(getSessionCwd(target?.tabId)).toBe(B.session!.working_dir);
  });

  it("the file-name link on a tool row carries its pane too", () => {
    twoPanes(<FileNameTarget path="tool/server.py" label="server.py" />);
    fireEvent.click(screen.getByTestId("file-name-target"));
    expect(seen[0]).toEqual({ path: "tool/server.py", tabId: B.tabId });
  });

  it("an opener outside any pane still falls back to the active tab", () => {
    expect(previewTab({ path: "CLAUDE.md" }, [A, B], A.tabId)?.tabId).toBe(A.tabId);
    // A pane that has since closed is not an answer either.
    expect(previewTab({ path: "x.md", tabId: "gone" }, [A, B], B.tabId)?.tabId).toBe(B.tabId);
  });
});
