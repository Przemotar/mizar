// @vitest-environment jsdom
//
// B770 (his pick 2.12): "Usage from every session" is offered under the gauges, never turned on
// silently - only while the 7-day figure is missing or old and the switch is off; Turn on sets it
// through Rust; No thanks hides it for good.
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

const get = vi.fn();
const set = vi.fn();
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  statuslineGlobalGet: () => get(),
  statuslineGlobalSet: (on: boolean) => set(on),
}));

import { UsageEverySessionOffer, USAGE_OFFER_DISMISSED_KEY } from "../top-bar/UsageEverySessionOffer";

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  cleanup();
  get.mockReset();
  set.mockReset();
});

describe("B770: the offer under the gauges", () => {
  it("THE CASE: switch off, no 7-day figure: the chip, and Turn on asks Rust", async () => {
    get.mockResolvedValue(false);
    set.mockResolvedValue(undefined);
    render(<UsageEverySessionOffer figureMissing />);
    fireEvent.click(await screen.findByTestId("usage-offer-chip"));
    expect(screen.getByTestId("usage-offer-popover").textContent).toMatch(/settings\.json/);
    fireEvent.click(screen.getByTestId("usage-offer-on"));
    await waitFor(() => expect(set).toHaveBeenCalledWith(true));
    await waitFor(() => expect(screen.queryByTestId("usage-offer")).toBeNull());
  });

  it("nothing while the figure is there, or the switch is on, or its state is unknown", async () => {
    get.mockResolvedValue(false);
    const { rerender } = render(<UsageEverySessionOffer figureMissing={false} />);
    expect(screen.queryByTestId("usage-offer")).toBeNull();
    expect(get).not.toHaveBeenCalled();
    get.mockResolvedValue(true);
    rerender(<UsageEverySessionOffer figureMissing />);
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(screen.queryByTestId("usage-offer")).toBeNull();
    cleanup();
    get.mockRejectedValue(new Error("no settings folder"));
    render(<UsageEverySessionOffer figureMissing />);
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId("usage-offer")).toBeNull();
  });

  it("No thanks hides it for good; a refusal is shown, the chip stays", async () => {
    get.mockResolvedValue(false);
    set.mockRejectedValue("Could not read settings.json");
    render(<UsageEverySessionOffer figureMissing />);
    fireEvent.click(await screen.findByTestId("usage-offer-chip"));
    fireEvent.click(screen.getByTestId("usage-offer-on"));
    await waitFor(() => expect(screen.getByTestId("usage-offer-popover").textContent).toMatch(/Could not turn it on/));
    fireEvent.click(screen.getByTestId("usage-offer-no"));
    expect(screen.queryByTestId("usage-offer")).toBeNull();
    expect(window.localStorage.getItem(USAGE_OFFER_DISMISSED_KEY)).toBe("true");
    cleanup();
    render(<UsageEverySessionOffer figureMissing />);
    expect(screen.queryByTestId("usage-offer")).toBeNull();
  });
});
