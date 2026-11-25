// @vitest-environment jsdom
//
// B183 (7), an answer lands (docs/redesign/b183/SPEC.md, owner 2026-10-18: "build all of them as
// you recommend"): the picked option's mark pops and the card holds 180 ms before the answer's keys
// go; then the composer rises back in. Only on the maintainer's pick / the card's live close - never on mount -
// and nothing (no pop, no hold, no rise) under Motion Off.
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, cleanup, act, fireEvent, screen } from "@testing-library/react";

const drive = vi.fn(async () => ({ ok: true }));
vi.mock("@/lib/auq-driver", () => ({ driveAuqAction: (...a: unknown[]) => drive(...(a as [])) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => []) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  writeSession: vi.fn(async () => {}),
}));

import { buildTuiCards, useAuqHoldRelease, type TuiCardsArgs } from "../stream-view/TuiCards";
import { PaneInput } from "../pane-input/PaneInput";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { PICK_HOLD_MS } from "@/lib/answer-lands";
import type { AuqMenu } from "@/lib/pty-auq";
import type { AuqLifecycleState } from "@/lib/auq-lifecycle";
import type { Tab } from "@/stores/tabsStore";

const motionOff = () => document.documentElement.setAttribute("data-motion", "off");
const animate = vi.fn();

beforeEach(() => {
  document.documentElement.removeAttribute("data-motion");
  drive.mockClear();
  animate.mockReset();
  (Element.prototype as unknown as { animate: unknown }).animate = animate;
  Element.prototype.scrollIntoView ??= () => {};
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const menu = (extra: Partial<AuqMenu> = {}): AuqMenu => ({
  header: "Which lane opens first?",
  options: [
    { index: 1, label: "Lane A", selected: true },
    { index: 2, label: "Lane B", selected: false },
  ],
  tabTitles: null,
  multiSelect: false,
  ...extra,
});
const card = (m: AuqMenu, sessionId = "s-b183") => {
  const args = {
    sessionId,
    auq: { transcriptMenus: [] } as unknown as AuqLifecycleState,
    ptyMenu: m,
    pluginTui: null,
    usageTui: null,
    auqDriving: false,
    auqNotice: null,
    setAuqDriving: () => {},
    setAuqNotice: () => {},
    auqDrivingRef: { current: false },
    screenMenuRef: { current: m },
  } as TuiCardsArgs;
  return <>{buildTuiCards(args).auqCard}</>;
};
const option = (n: number) => screen.getAllByTestId("pty-auq-option").find((el) => el.getAttribute("data-auq-index") === String(n))!;

describe("B183 (7): the picked option's mark pops, the card holds 180 ms", () => {
  it("a single-choice pick: its number pops at once, the keys go after the hold, a second press is ignored", () => {
    vi.useFakeTimers();
    render(card(menu(), "s-hold-1"));
    fireEvent.click(option(2));
    expect(animate).toHaveBeenCalledTimes(1);
    expect((animate.mock.contexts[0] as Element).className).toBe("lc-auq-index");
    expect(option(2).contains(animate.mock.contexts[0] as Element)).toBe(true);
    const frames = animate.mock.calls[0]![0] as Keyframe[];
    expect(frames.every((f) => Object.keys(f).every((k) => k === "transform" || k === "offset"))).toBe(true);
    fireEvent.click(option(1)); // during the hold
    expect(drive).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(PICK_HOLD_MS));
    expect(drive).toHaveBeenCalledTimes(1);
    expect((drive.mock.calls[0] as unknown[])[0]).toMatchObject({ kind: "select", pos: 1, label: "Lane B" });
  });

  it("the pane closes during the hold: the held answer is dropped, and the session takes a press again", () => {
    vi.useFakeTimers();
    function Pane({ m }: { m: AuqMenu }) {
      useAuqHoldRelease("s-hold-4");
      return card(m, "s-hold-4");
    }
    const { unmount } = render(<Pane m={menu()} />);
    fireEvent.click(option(2));
    expect(animate).toHaveBeenCalledTimes(1);
    unmount();
    act(() => void vi.advanceTimersByTime(PICK_HOLD_MS * 3));
    expect(drive).not.toHaveBeenCalled();
    // the hold was released with the pane: a new view of the session answers again
    render(<Pane m={menu()} />);
    fireEvent.click(option(1));
    act(() => void vi.advanceTimersByTime(PICK_HOLD_MS));
    expect(drive).toHaveBeenCalledTimes(1);
  });

  it("Motion Off: no pop, the keys go at once", () => {
    motionOff();
    render(card(menu(), "s-hold-2"));
    fireEvent.click(option(2));
    expect(animate).not.toHaveBeenCalled();
    expect(drive).toHaveBeenCalledTimes(1);
  });

  it("a tick in a multi-choice list is not an answer: no hold", () => {
    render(card(menu({ multiSelect: true, options: [{ index: 1, label: "Lane A", selected: true, checked: false }, { index: 2, label: "Lane B", selected: false, checked: false }] }), "s-hold-3"));
    fireEvent.click(option(2));
    expect(drive).toHaveBeenCalledTimes(1);
  });

});

describe("B183 (7): the composer rises back in when the card goes", () => {
  const TAB: Tab = {
    tabId: "tab-b183-7",
    agentId: "alpha",
    label: "alpha",
    status: "ready",
    overrides: {},
    session: { session_id: "s-b183-7", working_dir: "/mock/alpha", agent_id: "alpha" } as Tab["session"],
  };
  const setOpen = (open: boolean) => act(() => usePaneActivityStore.getState().setMenuOpen(TAB.tabId, open));

  it("the card's live close: the composer takes the rise; a pane mounted without a card does not", () => {
    setOpen(false);
    const { container } = render(<PaneInput tab={TAB} />);
    expect(container.querySelector(".lc-b183-back")).toBeNull();
    setOpen(true);
    expect(container.querySelector("[data-testid='composer-question-lock']")).not.toBeNull();
    setOpen(false);
    expect(container.querySelector(".lc-pane-input.lc-b183-back")).not.toBeNull();
  });

  it("Motion Off: the composer is back at once", () => {
    motionOff();
    setOpen(false);
    const { container } = render(<PaneInput tab={TAB} />);
    setOpen(true);
    setOpen(false);
    expect(container.querySelector(".lc-pane-input")).not.toBeNull();
    expect(container.querySelector(".lc-b183-back")).toBeNull();
  });
});
