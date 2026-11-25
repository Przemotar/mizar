// @vitest-environment jsdom
//
// T1838 SPEC v2 (owner s853 13:19, mockup D) - the Context panel on the transcript ledger:
//   turns list (expand -> mini chart + items; a bar -> that request's "what entered" with the
//   measured delta vs what the items explain), the jump filter, the startup strip + breakdown,
//   the Heaviest tab, Expand (full pane width + the per-request chart) and a conversation marker
//   opening its turn. FAILS BEFORE: the panel had Start / Live / After tabs over the event log.

import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, within } from "@testing-library/react";

vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getContextLedger: vi.fn(),
  getContextLoadText: vi.fn().mockResolvedValue("what entered"),
}));

import { ContextPanel } from "@/components/observability/ContextPanel";
import { SidePanelStack } from "@/components/pane/SidePanelStack";
import { getContextLedger } from "@/lib/tauri";
import { useObservabilityStore } from "@/stores/observabilityStore";
import { useTabsStore, type Tab } from "@/stores/tabsStore";
import { __resetConversationStyleStoreForTests, useConversationStyleStore } from "@/stores/conversationStyleStore";
import { LEDGER } from "@/lib/__tests__/context-ledger.fixture";

const S = "s-ledger";
const TAB = {
  tabId: "tab1",
  agentId: "a",
  label: "a",
  status: "ready",
  overrides: {},
  sidePanels: [{ kind: "context", order: 0 }],
  session: { session_id: S, agent_id: "a", working_dir: "/work/demo", spawned_at: "" },
} as unknown as Tab;

beforeEach(() => {
  cleanup();
  __resetConversationStyleStoreForTests();
  vi.mocked(getContextLedger).mockReset().mockResolvedValue(LEDGER);
  useObservabilityStore.setState({ eventsBySession: { [S]: [] } });
  useTabsStore.setState({ tabs: [TAB], activeTabId: "tab1" } as never);
});

const turnRow = (t: number) => screen.getAllByTestId("context-turn")[t - 1]!;
const panel = () => screen.getByTestId("context-panel");

describe("the turn list", () => {
  it("one row per turn with its measured delta; the last turn opens by default", async () => {
    render(<ContextPanel sessionId={S} />);
    const rows = await screen.findAllByTestId("context-turn");
    expect(rows).toHaveLength(3);
    expect(rows[0]!.textContent).toContain("Please check the build config");
    expect(rows[0]!.textContent).toContain("+8.6k");
    expect(rows[2]!.getAttribute("aria-expanded")).toBe("true");
    expect(rows[0]!.getAttribute("aria-expanded")).toBe("false");
    expect(vi.mocked(getContextLedger)).toHaveBeenCalledWith("/work/demo", S);
  });

  it("expand a turn -> its mini chart and heaviest items; a bar -> that request's list with measured vs explained; collapse again", async () => {
    render(<ContextPanel sessionId={S} />);
    await screen.findAllByTestId("context-turn");
    fireEvent.click(turnRow(1));
    expect(turnRow(1).getAttribute("aria-expanded")).toBe("true");
    const detail = screen.getAllByTestId("context-turn-detail")[0]!;
    expect(within(detail).getAllByTestId("context-mini-bar")).toHaveLength(2);
    // Before a pick: the turn's heaviest items, the Bash jump first.
    expect(within(detail).getAllByTestId("context-item")[0]!.textContent).toContain("Run the test suite");
    fireEvent.click(within(detail).getAllByTestId("context-mini-bar")[1]!);
    expect(within(detail).getByTestId("context-request-title").textContent).toContain("Request #2");
    expect(within(detail).getByTestId("context-explained").textContent).toContain("+7.7k");
    expect(within(detail).getByTestId("context-explained").textContent).toContain("(100%)");
    // The agent's own output is an item of the request.
    expect(within(detail).getAllByTestId("context-item").some((el) => el.getAttribute("data-kind") === "own_output")).toBe(true);
    fireEvent.click(turnRow(1));
    expect(turnRow(1).getAttribute("aria-expanded")).toBe("false");
  });

  it("a click on an item opens what entered, from its transcript record", async () => {
    render(<ContextPanel sessionId={S} />);
    await screen.findAllByTestId("context-turn");
    fireEvent.click(screen.getAllByTestId("context-item")[0]!);
    expect(await screen.findByTestId("context-inline")).toBeTruthy();
    expect(screen.getByTestId("context-inline").textContent).toBe("what entered");
  });
});

describe("the jump filter", () => {
  it("keeps only the turns with a request above the threshold; the threshold is editable", async () => {
    render(<ContextPanel sessionId={S} />);
    await screen.findAllByTestId("context-turn");
    expect(screen.getByText("(1 turn)")).toBeTruthy();
    fireEvent.click(screen.getByTestId("context-jump-only"));
    expect(screen.getAllByTestId("context-turn")).toHaveLength(1);
    expect(turnRow(1).textContent).toContain("Please check");
    fireEvent.change(screen.getByTestId("context-jump-threshold"), { target: { value: "1" } });
    expect(screen.getAllByTestId("context-turn")).toHaveLength(2);
    expect(screen.getByText("(2 turns)")).toBeTruthy();
  });
});

describe("the session start", () => {
  it("a strip with the measured total; a click lists CLAUDE.md files, attachments in words, the residual and the tool schemas", async () => {
    render(<ContextPanel sessionId={S} />);
    const strip = await screen.findByTestId("context-start");
    expect(strip.textContent).toContain("6.0k");
    expect(screen.queryByTestId("context-start-detail")).toBeNull();
    fireEvent.click(strip);
    const det = screen.getByTestId("context-start-detail");
    expect(within(det).getAllByTestId("context-start-file")).toHaveLength(2);
    expect(det.textContent).toContain("Environment info");
    expect(det.textContent).not.toMatch(/\benvironment\b/);
    expect(within(det).getByTestId("context-start-residual").textContent).toContain("~4.2k-4.8k");
    const schemas = within(det).getAllByTestId("context-tool-schema");
    expect(schemas.map((el) => el.textContent?.slice(0, 4))).toEqual(["Bash", "Read"]);
    expect(schemas[0]!.textContent).toContain("1.1k ch");
  });
});

describe("Heaviest", () => {
  it("ranks session-wide items and flags a re-read", async () => {
    render(<ContextPanel sessionId={S} />);
    await screen.findAllByTestId("context-turn");
    fireEvent.click(screen.getByTestId("context-tab-heavy"));
    const rows = screen.getAllByTestId("context-heavy-row");
    expect(rows[0]!.textContent).toContain("Run the test suite");
    expect(screen.getByTestId("context-reread").textContent).toBe("2x re-read");
  });

  // B84 (owner 2026-10-07): repeats can be listed one by one, and the choice is remembered.
  it("'Group repeats' off lists every load with its request; on again sums them", async () => {
    render(<ContextPanel sessionId={S} />);
    await screen.findAllByTestId("context-turn");
    fireEvent.click(screen.getByTestId("context-tab-heavy"));
    const groupedCount = screen.getAllByTestId("context-heavy-row").length;
    expect(screen.queryAllByTestId("context-heavy-req")).toHaveLength(0);
    fireEvent.click(screen.getByTestId("context-heavy-grouped"));
    expect(useConversationStyleStore.getState().heavyGrouped).toBe(false);
    const loads = LEDGER.requests.slice(1).flatMap((r) => r.items).length;
    expect(screen.getAllByTestId("context-heavy-row")).toHaveLength(Math.min(30, loads));
    expect(screen.getAllByTestId("context-heavy-req").length).toBe(Math.min(30, loads));
    expect(screen.queryByTestId("context-reread")).toBeNull();
    fireEvent.click(screen.getByTestId("context-heavy-grouped"));
    expect(screen.getAllByTestId("context-heavy-row")).toHaveLength(groupedCount);
  });
});

describe("Expand", () => {
  it("widens the panel with the per-request chart; a bar opens its turn and request; Collapse returns", async () => {
    render(<SidePanelStack tab={TAB} />);
    await screen.findAllByTestId("context-turn");
    expect(screen.getByTestId("side-stack").className).toContain("has-context");
    expect(screen.queryByTestId("context-big-chart")).toBeNull();
    fireEvent.click(screen.getByTestId("context-expand"));
    expect(panel().getAttribute("data-expanded")).toBe("true");
    expect(screen.getByTestId("side-stack").className).toContain("is-expanded");
    const bars = screen.getAllByTestId("context-big-bar");
    expect(bars).toHaveLength(6);
    fireEvent.click(bars[2]!);
    expect(turnRow(1).getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("context-request-title").textContent).toContain("Request #2");
    fireEvent.click(screen.getByTestId("context-expand"));
    expect(panel().getAttribute("data-expanded")).toBe("false");
    expect(screen.getByTestId("side-stack").className).not.toContain("is-expanded");
    expect(screen.queryByTestId("context-big-chart")).toBeNull();
  });
});

