// @vitest-environment jsdom
//
// B640 part 3 (2): his typing holds a restored history's turns back from the app's first moment.
// The typing listener started with the first history's turn, so that history read no typing (keys
// typed before it arrived went unheard) and drew its first paint and its list at once under his
// keys (gate state 89-b493-resumed-history: the list mounted 15 ms after the first paint).

import { it, expect, vi, beforeEach, afterEach } from "vitest";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
  vi.resetModules();
  vi.stubGlobal("requestAnimationFrame", () => 0);
});
afterEach(() => {
  vi.advanceTimersByTime(10_000);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("typing before the first history's turn holds it back", async () => {
  const { drawHistoryInTurn } = await import("@/lib/history-turns");
  vi.advanceTimersByTime(1000);
  window.dispatchEvent(new Event("input")); // he types; no history has asked for a turn yet
  const drawn: string[] = [];
  drawHistoryInTurn(() => drawn.push("first paint"));
  expect(drawn).toEqual([]);
  vi.advanceTimersByTime(310);
  expect(drawn).toEqual(["first paint"]);
});
