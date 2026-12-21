// @vitest-environment jsdom
//
// B853: while Claude Code has shown no sign of his message, the turn footer's spinner row says a
// quiet "Sending…" - no invented verb, no clock of Mizar's own, no "esc to interrupt". Claude Code's
// first sign brings the usual row back.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(null) }));

import { renderTurnFooter } from "../TurnFooter";

type TurnFooterArgs = Parameters<typeof renderTurnFooter>[0];
import type { Tab } from "@/stores/tabsStore";

afterEach(cleanup);

const TAB: Tab = {
  tabId: "tab-853",
  agentId: "worker",
  label: "worker",
  status: "ready",
  overrides: {},
  session: { session_id: "s853", working_dir: "/w", agent_id: "worker" } as Tab["session"],
};

const args = (over: Partial<TurnFooterArgs>): TurnFooterArgs => ({
  tab: TAB,
  sessionId: "s853",
  turnState: { inProgress: true, startedAt: Date.now() - 1500, lastUsage: null },
  spinnerPhase: "working",
  ptyActivity: null,
  showLiveReply: false,
  liveReply: null,
  ptyMenu: null,
  pluginTui: null,
  usageTui: null,
  usageLimitNotice: null,
  transcriptBlind: false,
  stuckTurn: false,
  appendSystemMsg: () => {},
  ...over,
});

describe("B853 the spinner row before Claude Code's first sign", () => {
  it("THE CASE: a quiet 'Sending…' - no verb, no clock, no 'esc to interrupt'", () => {
    const { container } = render(<>{renderTurnFooter(args({ sendUnconfirmed: true }))}</>);
    expect(container.querySelector("[data-testid=spinner-sending]")?.textContent).toBe("Sending…");
    expect(container.querySelector(".lc-spinner-verb")).toBeNull();
    expect(container.textContent).not.toContain("esc to interrupt");
    expect(container.textContent).not.toMatch(/\d+s/);
  });

  it("Claude Code's spinner (its verb and detail) is the usual row", () => {
    const { container } = render(
      <>
        {renderTurnFooter(
          args({
            sendUnconfirmed: false,
            ptyActivity: { verb: "Crunching", detail: "2s · esc to interrupt", activity: null, activityDetail: null, tip: null },
          }),
        )}
      </>,
    );
    expect(container.querySelector("[data-testid=spinner-sending]")).toBeNull();
    expect(container.querySelector(".lc-spinner-verb")?.textContent).toContain("Crunching");
    expect(container.textContent).toContain("esc to interrupt");
  });

  it("review: a held stop shows on the row", () => {
    const { container } = render(<>{renderTurnFooter(args({ sendUnconfirmed: true, sendStopRequested: true }))}</>);
    expect(container.querySelector("[data-testid=spinner-sending]")?.textContent).toBe("Sending… · stop requested");
  });
});
