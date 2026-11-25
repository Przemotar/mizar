// @vitest-environment jsdom
//
// B419 (4) (owner's pick 2026-11-01): "Let local tools start sessions that skip permissions" - off
// by default, read from and written to Rust (which enforces it at every spawn from outside the app).
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

const externalBypassGet = vi.fn();
const externalBypassSet = vi.fn();
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  externalBypassGet: () => externalBypassGet(),
  externalBypassSet: (on: boolean) => externalBypassSet(on),
}));

import { LocalToolsSection } from "../sections";

afterEach(() => {
  cleanup();
  externalBypassGet.mockReset();
  externalBypassSet.mockReset();
});

const switchOf = () => screen.getByTestId("settings-external-bypass").querySelector("button") as HTMLButtonElement;

describe("Sessions started by other programs (B419)", () => {
  it("shows the setting with its plain explanation, off when Rust says off", async () => {
    externalBypassGet.mockResolvedValue(false);
    render(<LocalToolsSection />);
    expect(screen.getByText("Let local tools start sessions that skip permissions")).toBeTruthy();
    expect(screen.getByText(/cannot turn Claude's permission prompts off/)).toBeTruthy();
    await waitFor(() => expect(switchOf().getAttribute("aria-checked")).toBe("false"));
  });

  it("the switch writes the setting to Rust and shows what Rust stored", async () => {
    externalBypassGet.mockResolvedValue(false);
    externalBypassSet.mockResolvedValue(true);
    render(<LocalToolsSection />);
    await waitFor(() => expect(switchOf().getAttribute("aria-checked")).toBe("false"));
    fireEvent.click(switchOf());
    await waitFor(() => expect(externalBypassSet).toHaveBeenCalledWith(true));
    await waitFor(() => expect(switchOf().getAttribute("aria-checked")).toBe("true"));
  });

  it("an unread setting is unknown and refuses the click", () => {
    externalBypassGet.mockReturnValue(new Promise(() => {}));
    render(<LocalToolsSection />);
    fireEvent.click(switchOf());
    expect(externalBypassSet).not.toHaveBeenCalled();
  });

  it("a failed save says so and keeps the old value", async () => {
    externalBypassGet.mockResolvedValue(false);
    externalBypassSet.mockRejectedValue(new Error("disk full"));
    render(<LocalToolsSection />);
    await waitFor(() => expect(switchOf().getAttribute("aria-checked")).toBe("false"));
    fireEvent.click(switchOf());
    expect((await screen.findByRole("alert")).textContent).toMatch(/Could not save the setting: disk full/);
    expect(switchOf().getAttribute("aria-checked")).toBe("false");
  });
});
