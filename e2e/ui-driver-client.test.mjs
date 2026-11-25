// B349 (a) - `lightsVerdict`, the probe-side reading of the `traffic-lights` driver verb. The verdict
// itself is the app's (traffic_lights.rs check_lights, unit-tested in Rust); this only maps it.

import { describe, it, expect } from "vitest";
import { lightsVerdict } from "./ui-driver-client.mjs";

const answer = (check, extra = {}) => ({
  ok: true,
  platform: "macos",
  buttons: [
    { name: "close", centre_y: 24 },
    { name: "miniaturize", centre_y: 24 },
    { name: "zoom", centre_y: 24 },
  ],
  check: { expected_centre_y: 24, tolerance: 0.5, problems: [], ...check },
  ...extra,
});

describe("lightsVerdict", () => {
  it("passes a measured pass and names the centres", () => {
    const v = lightsVerdict(answer({ verdict: "pass" }));
    expect(v.state).toBe("pass");
    expect(v.detail).toContain("close 24");
  });

  it("fails with the app's problems", () => {
    const v = lightsVerdict(answer({ verdict: "fail", problems: ["close: centre y 7.80, expected 24.00 (+-0.5)"] }));
    expect(v).toEqual({ state: "fail", detail: "close: centre y 7.80, expected 24.00 (+-0.5)" });
  });

  it("skips full screen and other platforms, never passes them", () => {
    expect(lightsVerdict(answer({ verdict: "skipped", skipped_because: "native full screen" })).state).toBe("skip");
    const elsewhere = { ok: false, status: 501, error: "NOT_ON_THIS_PLATFORM:... this is windows", platform: "windows" };
    expect(lightsVerdict(elsewhere).state).toBe("skip");
  });

  it("skips when this client may not ask: no token, or an unarmed app", () => {
    expect(lightsVerdict({ ok: false, status: 403, error: "UNAUTHORIZED" })).toEqual({ state: "skip", detail: "UNAUTHORIZED" });
    expect(lightsVerdict({ ok: false, status: 403, error: "UI_DRIVER_DISABLED" }).state).toBe("skip");
  });

  it("fails a broken or empty answer instead of reading it as a pass", () => {
    expect(lightsVerdict({ ok: false, status: 500, error: "no NSWindow for 'main'" }).state).toBe("fail");
    expect(lightsVerdict({ ok: false, status: 504, error: "NO_MAIN_THREAD: ..." }).state).toBe("fail");
    expect(lightsVerdict({ ok: true }).state).toBe("fail");
    expect(lightsVerdict(undefined).state).toBe("fail");
  });
});
