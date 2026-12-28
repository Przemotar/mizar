// @vitest-environment jsdom
//
// T1889 (s852, owner 15:01): a session's scheduled wakeup shows in the pane header and in the
// sidebar's project row - fire time + countdown, reason and prompt on click, "missed" when its
// time passed with no turn, a cold-cache warning past the 1 h TTL, nothing once fired or stopped.
// The facts mirror what Rust `wakeup.rs` reads from the s852 session's own records
// (`src-tauri/tests/fixtures/wakeup-session-s852.jsonl`; its unit tests pin pending / fired /
// replaced / stopped on that file).

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";
import type { WakeupFacts } from "@/lib/wakeup";

const facts: { value: WakeupFacts | null } = { value: null };
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn((cmd: string) => Promise.resolve(cmd === "session_wakeup" ? facts.value : [])),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

import { PaneHeader } from "../pane/PaneHeader";
import { AgentSidebar } from "../sidebar/AgentSidebar";
import { useAgentsStore } from "@/stores/agentsStore";
import { useTabsStore, type Tab } from "@/stores/tabsStore";
import { useWakeupStore } from "@/stores/wakeupStore";
import { wakeupView } from "@/lib/wakeup";
import { useInboxStore } from "@/stores/inboxStore";

// Local 15:45 on the s852 day, "now" 15:07 -> 38 min left.
const FIRE = new Date(2026, 8, 24, 15, 45, 0).getTime();
const NOW = new Date(2026, 8, 24, 15, 7, 0).getTime();
const LONG_PROMPT = "Wakeup s852 (owner away ~1h). If the launcher worker reported, run acceptance; ".repeat(6);

function pending(over: Partial<WakeupFacts> = {}): WakeupFacts {
  return {
    tool_use_id: "toolu_0129xF2i1W7Q8YvR7WqQTJVD",
    state: "pending",
    scheduled_at_ms: FIRE - 2_700_000,
    fire_at_ms: FIRE,
    reason: "Owner away about an hour; waking in 45 min to keep the session cache warm.",
    prompt: LONG_PROMPT,
    last_model_call_ms: FIRE - 2_700_000,
    ...over,
  };
}

const TAB: Tab = {
  tabId: "tab-1",
  agentId: "api",
  label: "worker batch",
  status: "ready",
  overrides: {},
  session: { session_id: "s1", working_dir: "/tmp", agent_id: "api" } as Tab["session"],
};

function header() {
  return render(
    <PaneHeader
      tab={TAB}
      agent={{ id: "api" } as never}

      attention={{ kind: "quiet", ageMs: null, word: "", label: "", title: "" }}
      notifyEnabled={false}
      onDetach={vi.fn()}
      onClose={vi.fn()}
      onToggleSolo={vi.fn()}
      onMinimize={vi.fn()}
      onToggleNotify={vi.fn()}
    />,
  );
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  useInboxStore.setState((s) => ({ open: { ...s.open, projects: true } }));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  facts.value = null;
  useWakeupStore.setState({ bySession: {} });
  useAgentsStore.setState({ agents: [{ id: "api", label: "Api" } as never], loading: false, error: null });
  useTabsStore.setState({ tabs: [TAB], activeTabId: TAB.tabId });
  if (!("ResizeObserver" in globalThis)) {
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("T1889 scheduled wakeup chip", () => {
  it("a pending wakeup shows clock + fire time + countdown in the pane header", async () => {
    facts.value = pending();
    header();
    await flush();
    const chip = screen.getByTestId("wakeup-chip");
    expect(chip.textContent).toContain("15:45 · 38 min");
    expect(chip.getAttribute("data-status")).toBe("pending");
    expect(chip.getAttribute("data-cold")).toBe("0");
  });

  it("a click shows the reason and the prompt, truncated with show all", async () => {
    facts.value = pending();
    header();
    await flush();
    fireEvent.click(screen.getByTestId("wakeup-chip"));
    const pop = screen.getByTestId("wakeup-popover");
    expect(pop.textContent).toContain("keep the session cache warm");
    const prompt = screen.getByTestId("wakeup-prompt");
    expect(prompt.textContent!.length).toBeLessThan(LONG_PROMPT.length);
    fireEvent.click(screen.getByTestId("wakeup-show-all"));
    expect(screen.getByTestId("wakeup-prompt").textContent).toBe(LONG_PROMPT);
  });

  it("fired and stopped wakeups show no chip", async () => {
    facts.value = pending({ state: "fired" });
    header();
    await flush();
    expect(screen.queryByTestId("wakeup-chip")).toBeNull();
    cleanup();
    facts.value = pending({ state: "stopped" });
    header();
    await flush();
    expect(screen.queryByTestId("wakeup-chip")).toBeNull();
  });

  it("a time that passed with no new turn reads missed, not gone", async () => {
    vi.setSystemTime(FIRE + 10 * 60_000);
    facts.value = pending();
    header();
    await flush();
    const chip = screen.getByTestId("wakeup-chip");
    expect(chip.getAttribute("data-status")).toBe("missed");
    expect(chip.textContent).toContain("15:45 · missed");
  });

  it("more than an hour after the last model call it warns the cache will be cold", async () => {
    facts.value = pending({ last_model_call_ms: FIRE - 61 * 60_000 });
    header();
    await flush();
    expect(screen.getByTestId("wakeup-chip").getAttribute("data-cold")).toBe("1");
    fireEvent.click(screen.getByTestId("wakeup-chip"));
    expect(screen.getByTestId("wakeup-popover").textContent).toContain("cache will be cold");
  });

  it("the sidebar's project row shows the same wakeup without opening the pane", () => {
    useWakeupStore.setState({ bySession: { s1: pending() } });
    render(<AgentSidebar />);
    const row = screen.getByTestId("project-row");
    expect(row.querySelector("[data-testid=wakeup-badge]")?.textContent).toContain("15:45");
  });

  it("the view's rules: unknown fire time = no chip; countdown formats", () => {
    expect(wakeupView(pending({ fire_at_ms: null }), NOW)).toBeNull();
    expect(wakeupView(pending({ fire_at_ms: NOW + 72 * 60_000 }), NOW)?.countdown).toBe("1 h 12 min");
    expect(wakeupView(pending({ fire_at_ms: NOW + 20_000 }), NOW)?.countdown).toBe("<1 min");
  });
});
