// @vitest-environment jsdom
//
// B437: a row with an activity line draws it under line 1 (and says so on the row, for the CSS);
// a quiet row stays one line and line 1 keeps every part it had.
import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { render, cleanup, act } from "@testing-library/react";
import { useActivityLineStore } from "@/stores/activityLineStore";
import { SessionInbox } from "../sidebar/SessionInbox";
import { useInboxStore } from "@/stores/inboxStore";
import type { Tab } from "@/stores/tabsStore";

afterEach(cleanup);
// B628: the working rows sit in the Inbox's "N working" fold - opened, so they are drawn
beforeEach(() => useInboxStore.setState({ open: { working: true, settled: false } }));

const tab = (id: string): Tab => ({
  tabId: id,
  agentId: "alpha",
  label: "alpha",
  sessionTitle: "auth refactor",
  status: "ready",
  overrides: {},
  session: { session_id: `s-${id}`, working_dir: "/mock/alpha", agent_id: "alpha" } as Tab["session"],
});

describe("B437 - the second line while it matters", () => {
  it("a working row: the tool and its argument, under the row's own line", () => {
    const { container } = render(
      <SessionInbox
        rows={[
          { tab: tab("a"), state: "working", minimized: false, attention: { kind: "working", ageMs: 13_000, label: "working 0:13", title: "" }, activity: { tool: "Bash", text: "pnpm test --filter auth", textKind: "arg" } },
          { tab: tab("b"), state: "idle", minimized: false, attention: { kind: "quiet", ageMs: null, label: "idle", title: "" }, activity: null },
        ]}
        color={() => "#888"}
      />,
    );
    const [busy, quiet] = [...container.querySelectorAll<HTMLElement>("[data-testid='sidebar-session-row']")];
    expect(busy.classList.contains("has-act")).toBe(true);
    expect(busy.querySelector("[data-testid='sidebar-session-act']")?.textContent).toBe("Bashpnpm test --filter auth");
    expect(busy.querySelector(".lc-sb-session-l1 [data-testid='sidebar-session-state']")?.textContent).toBe("working 0:13");
    expect(busy.title).toContain("Bash pnpm test --filter auth");
    expect(quiet.classList.contains("has-act")).toBe(false);
    expect(quiet.querySelector("[data-testid='sidebar-session-act']")).toBeNull();
    expect(quiet.querySelector(".lc-sb-session-l1 .lc-sb-session-title")?.textContent).toBe("auth refactor");
  });

  it("a row reads its own tab's facts from the store (a tool call re-renders that row)", () => {
    useActivityLineStore.setState({ byTab: {} });
    const { container } = render(
      <SessionInbox rows={[{ tab: tab("c"), state: "working", minimized: false, attention: { kind: "working", ageMs: 1000, label: "working 0:01", title: "" }, pane: { lastActivityTs: 0, lastEndTurnTs: 0, lastUserInputTs: 0 } }]} color={() => "#888"} />,
    );
    const actText = () => container.querySelector("[data-testid='sidebar-session-act']")?.textContent;
    expect(actText()).toBe("thinking…");
    act(() => useActivityLineStore.getState().setTool("c", { id: "t1", name: "Edit", arg: "src/app.ts", at: 5 }));
    expect(actText()).toBe("Editsrc/app.ts");
  });
});
