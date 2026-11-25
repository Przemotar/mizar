// @vitest-environment jsdom
//
// B350 (owner's pick 2026-10-23): macOS "Open the window filling the screen" - off by default, read
// from and written to Rust (which applies it at launch), and absent on Windows.
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

const windowFillGet = vi.fn();
const windowFillSet = vi.fn();
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  windowFillGet: () => windowFillGet(),
  windowFillSet: (on: boolean) => windowFillSet(on),
}));

import { WindowSection } from "../sections";

afterEach(() => {
  cleanup();
  windowFillGet.mockReset();
  windowFillSet.mockReset();
});

const switchOf = () => screen.getByTestId("settings-window-fill").querySelector("button") as HTMLButtonElement;

describe("Window: open filling the screen (B350)", () => {
  it("macOS: shows the setting and the hint, off when Rust says off", async () => {
    windowFillGet.mockResolvedValue(false);
    render(<WindowSection mac />);
    expect(screen.getByText("Open the window filling the screen")).toBeTruthy();
    expect(screen.getByText("Full screen hides the window buttons; filling the screen keeps them.")).toBeTruthy();
    await waitFor(() => expect(switchOf().getAttribute("aria-checked")).toBe("false"));
  });

  it("macOS: the switch writes the setting to Rust and shows what Rust stored", async () => {
    windowFillGet.mockResolvedValue(false);
    windowFillSet.mockResolvedValue(true);
    render(<WindowSection mac />);
    await waitFor(() => expect(switchOf().getAttribute("aria-checked")).toBe("false"));
    fireEvent.click(switchOf());
    await waitFor(() => expect(windowFillSet).toHaveBeenCalledWith(true));
    await waitFor(() => expect(switchOf().getAttribute("aria-checked")).toBe("true"));
  });

  it("macOS: an unread setting is unknown and refuses the click", async () => {
    windowFillGet.mockReturnValue(new Promise(() => {}));
    render(<WindowSection mac />);
    fireEvent.click(switchOf());
    expect(windowFillSet).not.toHaveBeenCalled();
  });

  it("macOS: a failed save says so and keeps the old value", async () => {
    windowFillGet.mockResolvedValue(false);
    windowFillSet.mockRejectedValue(new Error("disk full"));
    render(<WindowSection mac />);
    await waitFor(() => expect(switchOf().getAttribute("aria-checked")).toBe("false"));
    fireEvent.click(switchOf());
    expect((await screen.findByRole("alert")).textContent).toMatch(/Could not save the setting: disk full/);
    expect(switchOf().getAttribute("aria-checked")).toBe("false");
  });

  it("macOS: a second click while the save is in flight is ignored", async () => {
    windowFillGet.mockResolvedValue(false);
    let answer: (v: boolean) => void = () => {};
    windowFillSet.mockReturnValue(new Promise<boolean>((r) => (answer = r)));
    render(<WindowSection mac />);
    await waitFor(() => expect(switchOf().getAttribute("aria-checked")).toBe("false"));
    fireEvent.click(switchOf());
    fireEvent.click(switchOf());
    expect(windowFillSet).toHaveBeenCalledTimes(1);
    answer(true);
    await waitFor(() => expect(switchOf().getAttribute("aria-checked")).toBe("true"));
    windowFillSet.mockResolvedValue(false);
    fireEvent.click(switchOf());
    await waitFor(() => expect(windowFillSet).toHaveBeenLastCalledWith(false));
  });

  it("Windows: nothing renders and nothing is read", () => {
    const { container } = render(<WindowSection mac={false} />);
    expect(container.textContent).toBe("");
    expect(windowFillGet).not.toHaveBeenCalled();
  });
});
