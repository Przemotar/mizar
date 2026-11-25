// @vitest-environment jsdom
//
// B183 batch 2 (docs/redesign/b183/SPEC.md, owner 2026-10-18: "build all of them as you
// recommend"): the composer's own moments. Each plays on a LIVE change only - never on mount, a
// remount or a draft put back - and never under Motion Off.
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { render, cleanup, act, renderHook } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => []) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  writeSession: vi.fn(async () => {}),
}));

import { PaneInput } from "../pane-input/PaneInput";
import { useAttachmentsStore } from "@/stores/attachmentsStore";
import type { Tab } from "@/stores/tabsStore";
import { SlashCommandPopover, type SlashCommandItem } from "../pane-input/SlashCommandPopover";
import { MidTurnTray } from "../stream-view/MidTurnTray";
import { useOpenedByHand, __resetOpenedByHand } from "@/lib/opened-by-hand";
import type { RenderedMessage } from "@/lib/claude-session";

const TAB: Tab = {
  tabId: "tab-b183",
  agentId: "alpha",
  label: "alpha",
  status: "ready",
  overrides: {},
  session: { session_id: "s-b183", working_dir: "/mock/alpha", agent_id: "alpha" } as Tab["session"],
};

const motionOff = () => document.documentElement.setAttribute("data-motion", "off");
const chips = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>("[data-testid='attachment-chip']")];

beforeEach(() => {
  document.documentElement.removeAttribute("data-motion");
  useAttachmentsStore.setState({ byTab: {} });
  window.localStorage.clear();
  Element.prototype.scrollIntoView ??= () => {}; // jsdom has none; the slash popover calls it
});
afterEach(cleanup);

describe("B183 (18): an attachment lands in the composer", () => {
  it("a paste or a drop now pops in; the chip there when the composer mounted does not", () => {
    useAttachmentsStore.getState().add(TAB.tabId, ["/mock/alpha/old.png"]);
    const { container } = render(<PaneInput tab={TAB} />);
    expect(chips(container)).toHaveLength(1);
    expect(container.querySelector(".lc-att-land")).toBeNull();
    act(() => useAttachmentsStore.getState().addImage(TAB.tabId, "/mock/alpha/clip-1.png"));
    act(() => useAttachmentsStore.getState().add(TAB.tabId, ["/mock/alpha/dropped.png"]));
    const all = chips(container);
    expect(all).toHaveLength(3);
    expect(all.map((c) => c.classList.contains("lc-att-land"))).toEqual([false, true, true]);
  });

  it("a draft put back (the waiting room's Edit, a carried draft, a queued edit) does not pop", () => {
    const { container } = render(<PaneInput tab={TAB} />);
    act(() => useAttachmentsStore.getState().restore(TAB.tabId, [{ path: "/mock/alpha/a.png", name: "a.png", label: "[Image #1]" }]));
    act(() => useAttachmentsStore.getState().add(TAB.tabId, ["/mock/alpha/b.png"], { restored: true }));
    expect(chips(container)).toHaveLength(2);
    expect(container.querySelector(".lc-att-land")).toBeNull();
  });

  it("Motion Off: a paste shows its chip at once", () => {
    motionOff();
    const { container } = render(<PaneInput tab={TAB} />);
    act(() => useAttachmentsStore.getState().addImage(TAB.tabId, "/mock/alpha/clip-2.png"));
    expect(chips(container)).toHaveLength(1);
    expect(container.querySelector(".lc-att-land")).toBeNull();
  });
});

describe("B183 (17): popovers enter alike, on open only", () => {
  const cmds = (...names: string[]): SlashCommandItem[] => names.map((name) => ({ name, description: "", kind: "builtin" }));
  const press = () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "/" }));
  beforeEach(() => __resetOpenedByHand());

  it("the slash popover pops in when his key opened it; filtering keeps the same element, no replay", () => {
    press();
    const { container, rerender } = render(<SlashCommandPopover commands={cmds("clear", "compact")} selectedIndex={0} onSelect={() => {}} />);
    const el = container.querySelector(".lc-slash-popover")!;
    expect(el.classList.contains("lc-pop-open")).toBe(true);
    rerender(<SlashCommandPopover commands={cmds("compact")} selectedIndex={0} onSelect={() => {}} />);
    rerender(<SlashCommandPopover commands={[]} selectedIndex={0} onSelect={() => {}} />);
    rerender(<SlashCommandPopover commands={cmds("clear")} selectedIndex={0} onSelect={() => {}} />);
    // the one element from the first render: a CSS animation plays once per element
    expect(container.querySelector(".lc-slash-popover")).toBe(el);
  });

  it("mounted with no press (a pane remounted with '/' in its draft) shows at once", () => {
    const { container } = render(<SlashCommandPopover commands={cmds("clear")} selectedIndex={0} onSelect={() => {}} />);
    expect(container.querySelector(".lc-slash-popover.lc-pop-open")).toBeNull();
  });

  it("the viewer / drawer rule: opened by a press, not by a remount, never under Motion Off", () => {
    expect(renderHook(() => useOpenedByHand()).result.current).toBe(false);
    document.dispatchEvent(new MouseEvent("pointerdown"));
    expect(renderHook(() => useOpenedByHand()).result.current).toBe(true);
    motionOff();
    document.dispatchEvent(new MouseEvent("pointerdown"));
    expect(renderHook(() => useOpenedByHand()).result.current).toBe(false);
  });

  it("Motion Off: the slash popover opened by a key does not pop", () => {
    motionOff();
    press();
    const { container } = render(<SlashCommandPopover commands={cmds("clear")} selectedIndex={0} onSelect={() => {}} />);
    expect(container.querySelector(".lc-pop-open")).toBeNull();
  });

  const tray = (items: RenderedMessage[]) => (
    <MidTurnTray tabId="tab-b183" sessionId="s-b183" ccItems={items} ccQueueOnScreen onCcSendNow={() => {}} onCcEdit={() => {}} onCcRemove={() => {}} inCcQueue={() => true} />
  );
  const queued = (id: string): RenderedMessage =>
    ({ id, role: "user", contentBlocks: [{ type: "text", text: `queued ${id}` }], timestamp: 1, finalized: true }) as RenderedMessage;

  it("the mid-turn tray fades in when it opens for a send queued now; a tray there at mount does not", () => {
    const { container, rerender } = render(tray([]));
    expect(container.querySelector("[data-testid='mid-turn-tray']")).toBeNull();
    rerender(tray([queued("q1")]));
    expect(container.querySelector("[data-testid='mid-turn-tray']")!.className).toContain("lc-enter-fade");
    cleanup();
    const mounted = render(tray([queued("q2")]));
    expect(mounted.container.querySelector("[data-testid='mid-turn-tray']")!.className).not.toContain("lc-enter-fade");
    // a second send into an open tray: only its row rises, the tray stays
    mounted.rerender(tray([queued("q2"), queued("q3")]));
    expect(mounted.container.querySelector("[data-testid='mid-turn-tray']")!.className).not.toContain("lc-enter-fade");
    expect(mounted.container.querySelectorAll(".lc-tray-arrive")).toHaveLength(1);
  });

  it("the + menu and the background popover mount only on a press: their CSS carries the pop-in", () => {
    const css = readFileSync("src/styles.css", "utf8");
    const block = css.slice(css.indexOf("(17) popovers enter alike"));
    expect(block).toMatch(/\.lc-slash-popover\.lc-pop-open,\s*\.lc-plus-menu,\s*\.lc-bg-popover \{ animation: lc-pop-in var\(--motion-fast\)/);
  });
});
