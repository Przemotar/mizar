// @vitest-environment jsdom
//
// B767 / D0081 (the owner's pick 2.12): Settings > Interface "Usage from every session" - off by
// default, its state read from Rust (is Mizar's step in the user's statusLine?), set through Rust,
// a refusal shown under it with the old state kept.
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

const get = vi.fn();
const set = vi.fn();
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  statuslineGlobalGet: () => get(),
  statuslineGlobalSet: (on: boolean) => set(on),
  emitEvent: () => Promise.reject(new Error("no event bus")),
  listenEvent: () => Object.assign(() => {}, { ready: Promise.resolve(false) }),
}));

import { InterfaceSection } from "../sections";

afterEach(() => {
  cleanup();
  get.mockReset();
  set.mockReset();
});

const theSwitch = () => screen.getByRole("switch", { name: "Usage from every session" });

describe("Usage from every session (B767)", () => {
  it("shows what Rust says, off when the step is not there", async () => {
    get.mockResolvedValue(false);
    render(<InterfaceSection />);
    await waitFor(() => expect(theSwitch().getAttribute("aria-checked")).toBe("false"));
    expect(screen.getByText(/your line looks as before/)).toBeTruthy();
  });

  it("on: asks Rust to put Mizar in front, then shows it on", async () => {
    get.mockResolvedValue(false);
    set.mockResolvedValue(undefined);
    render(<InterfaceSection />);
    await waitFor(() => expect(theSwitch().getAttribute("aria-checked")).toBe("false"));
    fireEvent.click(theSwitch());
    await waitFor(() => expect(set).toHaveBeenCalledWith(true));
    await waitFor(() => expect(theSwitch().getAttribute("aria-checked")).toBe("true"));
  });

  it("off from on: asks Rust to take it out", async () => {
    get.mockResolvedValue(true);
    set.mockResolvedValue(undefined);
    render(<InterfaceSection />);
    await waitFor(() => expect(theSwitch().getAttribute("aria-checked")).toBe("true"));
    fireEvent.click(theSwitch());
    await waitFor(() => expect(set).toHaveBeenCalledWith(false));
    await waitFor(() => expect(theSwitch().getAttribute("aria-checked")).toBe("false"));
  });

  it("a refusal is shown with its reason and the switch keeps its state", async () => {
    get.mockResolvedValue(false);
    set.mockRejectedValue(new Error("Claude Code's settings.json is not a JSON object; nothing was changed."));
    render(<InterfaceSection />);
    await waitFor(() => expect(theSwitch().getAttribute("aria-checked")).toBe("false"));
    fireEvent.click(theSwitch());
    expect((await screen.findByRole("alert")).textContent).toMatch(/not a JSON object; nothing was changed/);
    expect(theSwitch().getAttribute("aria-checked")).toBe("false");
  });
});
