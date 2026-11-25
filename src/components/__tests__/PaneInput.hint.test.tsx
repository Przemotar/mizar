// @vitest-environment jsdom
//
// D2 (s829 live smoke) — a squeezed pane CUT the composer's placeholder mid-glyph (`Typ`) instead
// of shortening it, because a `<textarea>`'s native placeholder cannot ellipsise. The hint is now
// drawn in the same overlay layer the autosuggest ghost uses, where `text-overflow` applies.
//
// jsdom has no layout engine, so what is asserted here is the WIRING the CSS needs: the hint
// element exists with the same text as the accessible placeholder, it yields to the ghost so the
// two never stack, and it disappears the moment the user types. Whether the ellipsis actually
// renders is a pixel question, settled by `e2e/state-shots-s829.mjs --only h-narrow`
// (measured: `hint[64/448 ellipsis]`, and the shot reads `Type / f…`).

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, act, waitFor } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue([]),
}));
// T1865: the backend's `cc-starting:<id>` announcements, delivered by hand.
const eventHandlers = new Map<string, (evt: { payload: unknown }) => void>();
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, cb: (evt: { payload: unknown }) => void) => {
    eventHandlers.set(name, cb);
    return () => eventHandlers.delete(name);
  }),
}));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  writeSession: vi.fn(async () => {}),
}));

import { PaneInput } from "../pane-input/PaneInput";
import type { Tab } from "@/stores/tabsStore";

const TAB: Tab = {
  tabId: "tab-hint",
  agentId: "alpha",
  label: "alpha",
  status: "ready",
  overrides: {},
  session: { session_id: "s1", working_dir: "/tmp", agent_id: "alpha" } as Tab["session"],
};

function mount() {
  const r = render(<PaneInput tab={TAB} />);
  return {
    ...r,
    input: screen.getByPlaceholderText(/Type \/ for commands/) as HTMLTextAreaElement,
    hint: () => r.container.querySelector(".lc-input-hint"),
  };
}

afterEach(cleanup);

describe("the composer hint (D2)", () => {
  it("is rendered as its own element, saying exactly what the placeholder says", () => {
    const { input, hint } = mount();
    // The attribute stays: it is the textarea's accessible name, and it is where the full,
    // unshortened sentence still lives for assistive tech.
    expect(input.getAttribute("placeholder")).toMatch(/Type \/ for commands/);
    // B155 (A4, owner 15:12 / 15:15): ONE hint in every pane - "Type / for commands"; the short
    // "Type / or @" twin and "@ for files" are gone.
    expect(hint()?.querySelector(".lc-hint-long")?.textContent).toBe(input.getAttribute("placeholder"));
    expect(input.getAttribute("placeholder")).toBe("Type / for commands");
    expect(hint()?.querySelector(".lc-hint-short")).toBeNull();
  });

  it("is decorative, so a screen reader hears the sentence once and not twice", () => {
    const { hint } = mount();
    expect(hint()?.getAttribute("aria-hidden")).toBe("true");
  });

  it("goes away as soon as there is text — it is a hint, not a watermark", () => {
    const { input, hint } = mount();
    expect(hint()).toBeTruthy();
    fireEvent.change(input, { target: { value: "hello", selectionStart: 5 } });
    expect(hint()).toBeNull();
  });
});

describe("the composer while Claude Code is starting (T1865)", () => {
  it("says a send is held while the backend announces the hold, and goes back after", async () => {
    const { input, hint } = mount();
    await waitFor(() => expect(eventHandlers.has("cc-starting:s1")).toBe(true));
    act(() => eventHandlers.get("cc-starting:s1")?.({ payload: { held: true } }));
    expect(input.getAttribute("placeholder")).toMatch(/^Claude Code is starting/);
    expect(hint()?.textContent).toMatch(/^Claude Code is starting/);
    act(() => eventHandlers.get("cc-starting:s1")?.({ payload: { held: false } }));
    expect(input.getAttribute("placeholder")).toMatch(/Type \/ for commands/);
  });
});
