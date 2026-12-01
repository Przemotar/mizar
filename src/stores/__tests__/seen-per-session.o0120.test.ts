// @vitest-environment jsdom
// O0120 (his pick 27.11: per session, persisted; E20, the Inbox of B628): when he last looked is the
// SESSION's, one store for pane rows and detached rows, kept across restarts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Tab } from "@/stores/tabsStore";

const tab = (tabId: string, uuid: string | null): Tab =>
  ({ tabId, agentId: "alpha", label: "alpha", status: "ready", overrides: {}, session: uuid ? { session_id: uuid, working_dir: "/mock/repo", agent_id: "alpha" } : null }) as Tab;

async function fresh() {
  vi.resetModules();
  const signals = await import("@/stores/paneSignalStore");
  const { useTabsStore } = await import("@/stores/tabsStore");
  return { ...signals, useTabsStore };
}

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe("O0120 - seen follows the session", () => {
  it("a look in a pane is the session's: the detached row of the same session reads it, after the pane closes too", async () => {
    const s = await fresh();
    s.useTabsStore.setState({ tabs: [tab("p1", "uuid-alpha")] });
    s.noteSeen("p1", 5000);
    expect(s.seenAt("uuid-alpha")).toBe(5000);
    s.useTabsStore.setState({ tabs: [] });
    s.forgetPaneSignals("p1");
    expect(s.seenAt("uuid-alpha")).toBe(5000);
  });

  it("a detached row opened, then shown in a pane: the pane reads the same seen time", async () => {
    const s = await fresh();
    s.noteSeen("uuid-beta", 7000);
    s.useTabsStore.setState({ tabs: [tab("p2", "uuid-beta")] });
    expect(s.seenAt("p2")).toBe(7000);
  });

  it("is kept across a restart; a pane with no session yet is not", async () => {
    const a = await fresh();
    a.useTabsStore.setState({ tabs: [tab("p3", "uuid-gamma"), tab("p4", null)] });
    a.noteSeen("p3", 9000);
    a.noteSeen("p4", 9000);
    vi.advanceTimersByTime(1000);
    const b = await fresh();
    expect(b.seenAt("uuid-gamma")).toBe(9000);
    expect(b.seenAt("p4")).toBe(0);
  });

  it("mark as unread is the session's too, and survives a restart", async () => {
    const a = await fresh();
    a.useTabsStore.setState({ tabs: [tab("p5", "uuid-delta")] });
    a.noteSeen("p5", 9000);
    a.markUnread("p5");
    vi.advanceTimersByTime(1000);
    const b = await fresh();
    expect(b.seenAt("uuid-delta")).toBe(0);
  });
});
