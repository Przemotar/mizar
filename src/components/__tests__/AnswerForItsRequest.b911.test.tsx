// @vitest-environment jsdom
//
// The independent review of the cards (28.12), points 1-6 and 9: a consent or an answer could reach another request than
// the one it was given for. Each case here sent it before.
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, cleanup, act, fireEvent, screen, createEvent } from "@testing-library/react";

const keys = vi.fn(async (..._a: unknown[]) => {});
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  writeSession: vi.fn(async () => {}),
  ptySendKeys: (...a: unknown[]) => keys(...a),
}));

import { useRef, useState } from "react";
import { askKey, driveAuqAction } from "@/lib/auq-driver";
import { AUQ_INITIAL, auqReduce } from "@/lib/auq-lifecycle";
import type { AuqMenu } from "@/lib/pty-auq";
import type { FeedbackTuiScreen } from "@/lib/pty-feedback-tui";
import { PtyAuqPrompt } from "../prompts/PtyAuqPrompt";
import { buildTuiCards, type TuiCardsArgs } from "../stream-view/TuiCards";

const permission = (command: string, caret = 0): AuqMenu => ({
  source: "permission",
  header: "Do you want to proceed?",
  options: ["Yes", "Yes, and don't ask again", "No"].map((label, i) => ({ index: i + 1, label, selected: i === caret })),
  tabTitles: null,
  multiSelect: false,
  permission: { tool: "Bash command", command } as AuqMenu["permission"],
});
const drawn = (m: AuqMenu): AuqMenu => ({ ...m, screenKey: askKey(m) });
const A = permission("npm test");
const B = permission("rm -rf build");

beforeEach(() => {
  document.documentElement.setAttribute("data-motion", "off");
  Element.prototype.scrollIntoView ??= () => {};
  keys.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
const option = (n: number) => screen.getAllByTestId("pty-auq-option").find((el) => el.getAttribute("data-auq-index") === String(n))!;
const pressed = () => keys.mock.calls.map((c) => c[1]);

describe("the driver", () => {
  const deps = (m: AuqMenu) => {
    let t = 0;
    const send = vi.fn(async (_k: string) => {});
    return { send, screen: () => m, sleep: async (ms: number) => void (t += ms), now: () => t };
  };

  it("a Yes for one command is never sent to another that stands there now", async () => {
    const d = deps(B);
    const res = await driveAuqAction({ kind: "select", pos: 0, label: "Yes" }, d, { ask: askKey(A) });
    expect(res.ok).toBe(false);
    expect(d.send).not.toHaveBeenCalled();
  });

  it("a tick that came late is not taken back by the second try", async () => {
    const m: AuqMenu = { header: "Which?", multiSelect: true, tabTitles: null, options: [{ index: 1, label: "Noise", selected: true, checked: true }] };
    const d = deps(m);
    expect(await driveAuqAction({ kind: "select", pos: 0, label: "Noise", want: true }, d, { ask: askKey(m) })).toEqual({ ok: true, outcome: "toggled" });
    expect(d.send).not.toHaveBeenCalled();
  });

  it("the card knows which reading of the terminal it was drawn from", () => {
    const held = auqReduce(AUQ_INITIAL, { kind: "buffer-menu", menu: A });
    expect(auqReduce(held, { kind: "hold-release" }).menu?.screenKey).toBe(askKey(A));
  });
});

/** The pane's half around the card: the terminal shows what `terminal` says, the card what it was given. */
function Pane({ shown, terminal, id }: { shown: AuqMenu; terminal: { now: AuqMenu | null }; id: string }) {
  const [driving, setAuqDriving] = useState(false);
  const [auqNotice, setAuqNotice] = useState<string | null>(null);
  const auqDrivingRef = useRef(false);
  const screenMenuRef = { get current() { return terminal.now; } } as TuiCardsArgs["screenMenuRef"];
  return <>{buildTuiCards({ sessionId: id, auq: AUQ_INITIAL, ptyMenu: shown, pluginTui: null, usageTui: null, auqDriving: driving, auqNotice, setAuqDriving, setAuqNotice, auqDrivingRef, screenMenuRef }).auqCard}</>;
}
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

describe("the card in its pane", () => {
  it("a click on A's Yes while the terminal already shows B: nothing is sent, the card says why", async () => {
    vi.useFakeTimers();
    const terminal = { now: A as AuqMenu | null };
    render(<Pane id="p1" shown={drawn(A)} terminal={terminal} />);
    terminal.now = B;
    fireEvent.click(option(1));
    await wait(300);
    expect(pressed()).toEqual([]);
    expect(screen.getByTestId("pty-auq-notice").textContent).toMatch(/moved on to another question/);
  });

  it("'Try again' is offered for the request it was about, never for the next one", async () => {
    vi.useFakeTimers();
    const terminal = { now: A as AuqMenu | null };
    const { rerender } = render(<Pane id="p2" shown={drawn(A)} terminal={terminal} />);
    fireEvent.click(option(1)); // the terminal never moves: the drive gives up
    await wait(9000);
    expect(screen.getByTestId("pty-auq-retry")).toBeTruthy();
    terminal.now = B;
    rerender(<Pane id="p2" shown={drawn(B)} terminal={terminal} />);
    expect(screen.queryByTestId("pty-auq-retry")).toBeNull();
  });

  it("the second click of a double click does not answer the request that came up meanwhile", async () => {
    vi.useFakeTimers();
    const terminal = { now: A as AuqMenu | null };
    const { rerender } = render(<Pane id="p3" shown={drawn(A)} terminal={terminal} />);
    fireEvent.click(option(1));
    terminal.now = B;
    await wait(200);
    expect(pressed()).toEqual(["\r"]);
    rerender(<Pane id="p3" shown={drawn(B)} terminal={terminal} />);
    fireEvent.click(option(1));
    await wait(200);
    expect(pressed()).toEqual(["\r"]);
    await wait(700); // and one meant for it does
    fireEvent.click(option(1));
    await wait(200);
    expect(pressed()).toEqual(["\r", "\r"]);
  });

  it("/feedback: two clicks in a choice press Enter once - the second one would send the report", async () => {
    vi.useFakeTimers();
    const feedbackTui = { kind: "history", question: "Include the history?", options: [{ label: "This session", selected: true }, { label: "None", selected: false }] } as unknown as FeedbackTuiScreen;
    const cards = buildTuiCards({ sessionId: "p4", auq: AUQ_INITIAL, ptyMenu: null, pluginTui: null, usageTui: null, feedbackTui, auqDriving: false, auqNotice: null, setAuqDriving: () => {}, setAuqNotice: () => {}, auqDrivingRef: { current: false }, screenMenuRef: { current: null } });
    render(<>{cards.feedbackCard}</>);
    const first = screen.getAllByTestId("feedback-tui-choice")[0]!;
    fireEvent.click(first);
    await wait(120);
    fireEvent.click(first);
    await wait(1000);
    expect(pressed().filter((k) => k === "\r")).toHaveLength(1);
  });
});

describe("the card's keys", () => {
  const card = (m: AuqMenu, onSelect: (pos: number) => void) => <PtyAuqPrompt menu={m} onSelect={onSelect} onSubmitText={() => {}} onSubmit={() => {}} />;

  it("Tab to No and Enter is No: the card leaves that Enter to the button", () => {
    const onSelect = vi.fn();
    render(card(drawn(A), onSelect));
    option(3).focus();
    const enter = createEvent.keyDown(option(3), { key: "Enter" });
    fireEvent(option(3), enter);
    expect(onSelect).not.toHaveBeenCalled(); // not the arrows' row
    expect(enter.defaultPrevented).toBe(false); // the browser clicks the button
  });

  it("a held Enter answers once", () => {
    const onSelect = vi.fn();
    render(card(drawn(A), onSelect));
    fireEvent.keyDown(screen.getByTestId("pty-auq-card"), { key: "Enter", repeat: true });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("the next request starts on Claude Code's own row, not on the one the arrows left", () => {
    const onSelect = vi.fn();
    const { rerender } = render(card(drawn(A), onSelect));
    fireEvent.keyDown(screen.getByTestId("pty-auq-card"), { key: "ArrowDown" });
    rerender(card(drawn(B), onSelect));
    fireEvent.keyDown(screen.getByTestId("pty-auq-card"), { key: "Enter" });
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(0);
  });
});
