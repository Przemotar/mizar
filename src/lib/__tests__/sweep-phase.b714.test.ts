// B714: a sweep's light sits on the shared clock even when its first frame comes late: once it runs,
// its start is pinned to -delay, so its local time is the document clock's.
import { describe, expect, it } from "vitest";
import { pinSweepStart } from "@/lib/sweep-phase";

describe("B714: the sweep's start is pinned to the clock", () => {
  it("only the lc-sig-sweep animations, each at minus its delay", () => {
    const sweep = { animationName: "lc-sig-sweep", startTime: 51234 as number | null, effect: { getTiming: () => ({ delay: -730 }) } };
    const other = { animationName: "lc-b183-sweep-out", startTime: 999 as number | null, effect: { getTiming: () => ({ delay: 0 }) } };
    const el = { getAnimations: () => [sweep, other] } as unknown as Element;
    pinSweepStart(el);
    expect(sweep.startTime).toBe(730);
    expect(other.startTime).toBe(999);
  });
  it("an element without the Web Animations API is left alone", () => {
    expect(() => pinSweepStart({} as Element)).not.toThrow();
  });
});
