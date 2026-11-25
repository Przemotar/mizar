// @vitest-environment jsdom
//
// B183 (11): the permission card's countdown light. One linear scaleX transition, set once from the
// deadline: a card mounted again for a request already half way starts half way and drains the rest.
// (B264: the launcher's own hook permission card is gone; Claude Code's own card keeps the light.)

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { AutoDenyDrain, autoDenySeconds, countdownFor } from "@/components/prompts/AutoDenyDrain";

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("data-motion");
  vi.useRealTimers();
});

describe("B183 (11) the countdown light", () => {

  it("CC's own card: the light drains to CC's deadline; a card mounted again keeps the first length", () => {
    vi.useFakeTimers({ now: 5_000_000 });
    const line = (t: string) => `⚠ Claude Code will automatically deny this request in ${t}, to avoid blocking progress`;
    expect(autoDenySeconds(line("1:58"))).toBe(118);
    const first = render(<AutoDenyDrain text={line("1:58")} requestKey="k1" />);
    expect(screen.getByTestId("permission-drain").style.transition).toBe("transform 118000ms linear");
    first.unmount();
    vi.setSystemTime(5_000_000 + 59_000);
    render(<AutoDenyDrain text={line("0:59")} requestKey="k1" />);
    // half the time is gone: it starts half drained and runs out the rest
    expect(screen.getByTestId("permission-drain").style.transition).toBe("transform 59000ms linear");
    expect(countdownFor("k1", 59, 5_000_000 + 59_000).total).toBe(118_000);
    // the same question asked again later (CC's clock disagrees): a fresh countdown
    expect(countdownFor("k1", 118, 5_000_000 + 60_000).total).toBe(118_000);
    expect(countdownFor("k1", 118, 5_000_000 + 60_000).deadline).toBe(5_000_000 + 60_000 + 118_000);
  });
});
