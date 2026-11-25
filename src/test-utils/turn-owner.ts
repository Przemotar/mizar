// B410 stage 2: a handler test's context stub hands its turn refs and setters to the pane's turn
// owner, as StreamView does (pane-machine.ts registerPaneTurn), so the handler's turn signal writes them.

import { vi } from "vitest";
import { registerPaneTurn, type PaneTurnIo } from "@/components/stream-view/pane-machine";

type Stub = { tab: { tabId: string } } & Partial<PaneTurnIo>;

export function withTurnOwner<T>(ctx: T): T {
  const c = ctx as unknown as Stub;
  registerPaneTurn(c.tab.tabId, {
    turnInProgressRef: c.turnInProgressRef ?? { current: false },
    turnStartedAtRef: c.turnStartedAtRef ?? { current: null },
    setTurnState: c.setTurnState ?? vi.fn(),
    setSpinnerPhase: c.setSpinnerPhase ?? vi.fn(),
    setStuckTurn: c.setStuckTurn ?? vi.fn(),
    setPtyActivity: c.setPtyActivity ?? vi.fn(),
    dispatchAuq: c.dispatchAuq ?? vi.fn(),
  });
  return ctx;
}
