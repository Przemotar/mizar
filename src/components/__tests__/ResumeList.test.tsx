// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import type { ResumeSession } from "@/lib/tauri";

// readAgentExtras hits a tauri command on mount; stub it so the empty-state render
// doesn't depend on a tauri runtime.
vi.mock("@/lib/agent-extras", () => ({
  readAgentExtras: () => Promise.resolve([]),
}));

// s702: the refresh test needs the backend scan mocked — it is a tauri command.
const listResumableSessions = vi.fn(async (_workingDir: string): Promise<ResumeSession[]> => []);
// B227: the registry of sessions this launcher runs.
const listActiveSessions = vi.fn(async () => [] as { session_id: string }[]);
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listResumableSessions: (workingDir: string) => listResumableSessions(workingDir),
  listActiveSessions: () => listActiveSessions(),
}));

import { ResumeList, formatRelative } from "../session/ResumeList";
import { useAgentsStore } from "@/stores/agentsStore";
import { useTabsStore } from "@/stores/tabsStore";
import { useDetachedSessionsStore } from "@/stores/detachedSessionsStore";

afterEach(cleanup);

describe("formatRelative", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-29T12:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  const ago = (secs: number) => new Date(Date.now() - secs * 1000);

  it("renders seconds under a minute", () => {
    expect(formatRelative(ago(30))).toBe("30s");
  });
  it("renders minutes under an hour", () => {
    expect(formatRelative(ago(5 * 60))).toBe("5m");
  });
  it("renders hours under a day", () => {
    expect(formatRelative(ago(2 * 3600))).toBe("2h");
  });
  it("renders days under a week", () => {
    expect(formatRelative(ago(3 * 86_400))).toBe("3d");
  });
  it("falls back to a DD.MM date beyond a week", () => {
    // 10 days ago → not a relative unit; a localized numeric date.
    expect(formatRelative(ago(10 * 86_400))).toMatch(/^\d{2}\.\d{2}$/);
  });
});

describe("ResumeList — empty state", () => {
  beforeEach(() => {
    useAgentsStore.setState({ agents: [], loading: false, error: null });
  });

  // B131 P2 (owner 2026-10-12): a fresh install shows no "Recent sessions" section at all.
  it("draws nothing - not even its heading - while there is no saved session", async () => {
    const { container } = render(<ResumeList heading={<div>Recent sessions</div>} />);
    await new Promise((r) => setTimeout(r, 50));
    expect(container.textContent).toBe("");
  });
});

// s702 — the list must go looking again when a session CLOSES.
//
// It used to load once (deps: [agents]) and never re-scan, so a session you had just closed did not
// appear among the resumable ones until the launcher was restarted. That breaks the most ordinary
// loop there is: close a session, change your mind, resume it. The live tab count changes exactly
// when a session opens or closes — which is exactly when this list goes stale.
describe("ResumeList — staleness after a session closes", () => {
  beforeEach(() => {
    listResumableSessions.mockClear();
    useAgentsStore.setState({
      agents: [{ id: "a1", label: "A1", working_dir: "projects/a1" }] as never,
      loading: false,
      error: null,
    });
    useTabsStore.setState({ tabs: [], activeTabId: null } as never);
  });

  it("re-scans when the live tab count changes (a session was opened or closed)", async () => {
    render(<ResumeList />);
    await vi.waitFor(() => expect(listResumableSessions).toHaveBeenCalledTimes(1));

    // a session closes → one fewer tab → the resumable set has changed
    useTabsStore.setState({
      tabs: [{ tabId: "t1", agentId: "a1", label: "A1", session: null, status: "ready", overrides: {} }],
    } as never);
    await vi.waitFor(() => expect(listResumableSessions).toHaveBeenCalledTimes(2));
  });
});

// B227 (owner report 2026-10-18): "Recent" in the sidebar lists closed sessions only - the running
// ones are under Open sessions / Background sessions right above it. The full list keeps them.
describe("ResumeList — B227: Recent shows closed sessions only", () => {
  const row = (uuid: string, mtime: number) => ({ uuid, mtime, preview: `p-${uuid}`, ai_title: `t-${uuid}`, cwd: null });
  beforeEach(() => {
    listResumableSessions.mockReset();
    listResumableSessions.mockImplementation((async () => [row("open1", 300), row("bg1", 200), row("closed1", 100), row("closed2", 50)]) as never);
    useAgentsStore.setState({
      agents: [{ id: "a1", label: "A1", working_dir: "projects/a1" }] as never,
      loading: false,
      error: null,
    });
    useTabsStore.setState({
      tabs: [{ tabId: "t1", agentId: "a1", label: "A1", session: { session_id: "open1" }, status: "ready", overrides: {} }],
      activeTabId: "t1",
    } as never);
    listActiveSessions.mockReset();
    listActiveSessions.mockImplementation((async () => [{ session_id: "open1" }, { session_id: "bg1" }]) as never);
  });

  const ids = (c: HTMLElement) => [...c.querySelectorAll("[data-testid='resume-row']")].map((e) => e.getAttribute("data-session-id"));

  it("leaves out a session open in a pane and one the registry runs", async () => {
    const { container } = render(<ResumeList compact maxItems={3} />);
    await vi.waitFor(() => expect(ids(container)).toEqual(["closed1", "closed2"]));
    expect(container.textContent).not.toContain("running");
  });

  it("B835: leaves out the running sessions the Inbox lists (kept in the background, another program's)", async () => {
    listActiveSessions.mockImplementation((async () => [{ session_id: "open1" }]) as never); // the registry holds panes only
    useDetachedSessionsStore.setState({
      hosted: [{ session_uuid: "bg1", exited: false }, { session_uuid: "closed2", exited: true }],
      machine: [{ session_uuid: "closed1" }],
    } as never);
    const { container } = render(<ResumeList compact maxItems={3} />);
    await vi.waitFor(() => expect(ids(container)).toEqual(["closed2"])); // its process ended: closed
    useDetachedSessionsStore.setState({ hosted: [], machine: [] });
  });

  it("the full list (All N) still shows every session", async () => {
    const { container } = render(<ResumeList />);
    await vi.waitFor(() => expect(ids(container)).toEqual(["open1", "bg1", "closed1", "closed2"]));
  });
});

// B276 (owner report 2026-10-22: "when I want to resume a session it does not show how much context
// there was in the session"): each row says what `--resume` will read again, next to the age; a
// session without a usage record says nothing.
describe("ResumeList — B276: the context a session carried", () => {
  beforeEach(() => {
    listResumableSessions.mockReset();
    listResumableSessions.mockImplementation((async () => [
      { uuid: "big", mtime: 300, preview: "p", ai_title: "Big session", cwd: null, context_tokens: 412_003, model: "claude-opus-5-5" },
      { uuid: "none", mtime: 200, preview: "p", ai_title: "No usage", cwd: null, context_tokens: null, model: null },
      { uuid: "unknown-window", mtime: 100, preview: "p", ai_title: "Odd model", cwd: null, context_tokens: 61_500, model: "mystery-model" },
    ]) as never);
    listActiveSessions.mockReset();
    listActiveSessions.mockImplementation((async () => []) as never);
    useAgentsStore.setState({ agents: [{ id: "a1", label: "A1", working_dir: "projects/a1" }] as never, loading: false, error: null });
    useTabsStore.setState({ tabs: [], activeTabId: null } as never);
  });

  const ctxOf = (c: HTMLElement, uuid: string) =>
    c.querySelector(`[data-session-id='${uuid}'] [data-testid='resume-ctx']`)?.textContent ?? null;

  it("the sidebar row says ctx and the share next to the age", async () => {
    const { container } = render(<ResumeList compact maxItems={3} />);
    await vi.waitFor(() => expect(ctxOf(container, "big")).toBe("ctx 41%"));
    expect(ctxOf(container, "none")).toBeNull();
    // the window of an unknown model is not invented: the tokens, no share
    expect(ctxOf(container, "unknown-window")).toBe("ctx ~61.5k");
    const big = container.querySelector("[data-session-id='big']")!;
    expect(big.getAttribute("title")).toContain("412,003 tokens of context");
    // it sits before the age
    expect([...big.children].map((e) => e.className).slice(-2)).toEqual(["ctx", "age"]);
  });

  it("the full list's meta line carries the figure and the share", async () => {
    const { container } = render(<ResumeList />);
    await vi.waitFor(() => expect(ctxOf(container, "big")).toBe(" · ~412k context · 41%"));
    expect(ctxOf(container, "none")).toBeNull();
    expect(ctxOf(container, "unknown-window")).toBe(" · ~61.5k context");
  });
});
