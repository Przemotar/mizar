// @vitest-environment jsdom
// D0101, D0103: while Claude works its steps are one line. The step it is at is said by the status line at the end of the
// conversation, the group above says what is done; a failed step stays in view until the turn ends; a click opens the
// group and it stays open.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Messages } from "@/components/claude/Messages";
import { SpinnerRow } from "@/components/claude/SpinnerRow";
import { PaneSessionContext } from "@/components/claude/pane-session-context";
import { __resetConversationStyleStoreForTests, useConversationStyleStore } from "@/stores/conversationStyleStore";
import { __clearHandMemoryForTests, usePaneExpandStore } from "@/stores/paneExpandStore";
import { TURN_END_GRACE_MS } from "@/lib/live-groups";
import type { RenderedMessage } from "@/lib/claude-session";

const S = "s-b935";
type Step = [id: string, state: "ok" | "failed" | "running"];
const steps = (id: string, ts: number, list: Step[]): RenderedMessage => ({
  id,
  role: "assistant",
  timestamp: ts,
  finalized: true,
  contentBlocks: list.map(([t, state]) => ({ type: "tool_use", toolUseId: t, toolName: "Bash", input: { command: `echo ${t}` }, ...(state === "running" ? {} : { result: { content: t, isError: state === "failed" } }) })) as never,
});
const user: RenderedMessage = { id: "u1", role: "user", contentBlocks: [{ type: "text", text: "go" }], timestamp: 100, finalized: true };
const say: RenderedMessage = { id: "a2", role: "assistant", contentBlocks: [{ type: "text", text: "Next I look at the tests." }], timestamp: 300, finalized: true };
const show = (messages: RenderedMessage[], running = true) => (
  <PaneSessionContext.Provider value={S}>
    <Messages messages={messages} sessionId={S} turnInProgress={running} footer={running ? <SpinnerRow startedAt={0} liveVerb="Hatching" /> : null} />
  </PaneSessionContext.Provider>
);
const line = () => screen.queryByTestId("spinner-line")?.textContent ?? null;
const summary = () => screen.queryAllByTestId("nc-group-summary")[0]?.textContent ?? null; // the gloss holds a copy
const rows = () => screen.queryAllByTestId("nc-action-row").map((r) => r.textContent);

beforeEach(() => {
  window.localStorage.clear();
  __resetConversationStyleStoreForTests();
  __clearHandMemoryForTests();
  usePaneExpandStore.setState({ bySession: {} });
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("is the default; a choice made before stays", () => {
  expect(useConversationStyleStore.getState().actionGroups).toBe("now");
  useConversationStyleStore.getState().setActionGroups("done");
  __resetConversationStyleStoreForTests();
  expect(useConversationStyleStore.getState().actionGroups).toBe("now");
});

it("the status line says the step, the group what is done", () => {
  const { rerender } = render(show([user, steps("a1", 200, [["one", "running"]])]));
  expect(line()).toContain("Running echo one");
  expect(summary()).toBeNull();
  expect(rows()).toEqual([]);
  rerender(show([user, steps("a1", 200, [["one", "ok"], ["two", "ok"], ["three", "running"]])]));
  expect(line()).toContain("Running echo three");
  expect(summary()).toBe("Ran 2 commands");
  rerender(show([user, steps("a1", 200, [["one", "ok"], ["two", "ok"], ["three", "ok"]]), say]));
  expect(line()).toContain("Hatching");
  expect(summary()).toBe("Ran 3 commands");
  expect(rows()).toEqual([]);
});

it("a failed step stays in view while the turn runs, then the summary counts it", () => {
  const list: Step[] = [["one", "failed"], ["two", "running"]];
  const { rerender } = render(show([user, steps("a1", 200, list)]));
  expect(line()).toContain("Running echo two");
  expect(rows()).toHaveLength(1);
  expect(rows()[0]).toContain("echo one");
  rerender(show([user, steps("a1", 200, [["one", "failed"], ["two", "ok"]]), say]));
  expect(rows()).toHaveLength(1);
  expect(screen.queryByTestId("nc-group-errors")).toBeNull();
  rerender(show([user, steps("a1", 200, [["one", "failed"], ["two", "ok"]]), say], false));
  act(() => void vi.advanceTimersByTime(TURN_END_GRACE_MS + 10));
  expect(rows()).toEqual([]);
  expect(screen.getByTestId("nc-group-errors").textContent).toBe("1 error");
});

it("a turn that ended with a step cut short shows it", () => {
  const list = [user, steps("a1", 200, [["one", "ok"], ["two", "running"]])];
  const { rerender } = render(show(list));
  rerender(show(list, false));
  act(() => void vi.advanceTimersByTime(TURN_END_GRACE_MS + 10));
  expect(summary()).toBe("Ran a command · running a command");
});

it("a click opens every step and it stays open through the next one", () => {
  const { rerender } = render(show([user, steps("a1", 200, [["one", "ok"], ["two", "ok"], ["three", "running"]])]));
  fireEvent.click(screen.getByTestId("nc-group-header"));
  expect(rows()).toHaveLength(3); // the one that runs too
  rerender(show([user, steps("a1", 200, [["one", "ok"], ["two", "ok"], ["three", "ok"], ["four", "running"]])]));
  expect(rows()).toHaveLength(4);
});
