// T1822 B2 row 8 (s849): the app log moved from bare-UTC stamps to local time with the offset;
// the e2e smoke filters "lines since my run started" by these stamps, so it must read both.
import { describe, it, expect } from "vitest";
import { logLineInstant } from "../../../e2e/log-stamp.mjs";

describe("logLineInstant", () => {
  it("reads the local-with-offset stamp as the instant it names", () => {
    expect(logLineInstant("[2026-09-23][04:09:07+02:00][hooks][INFO] up")).toBe(Date.UTC(2026, 8, 23, 2, 9, 7));
  });

  it("reads an older bare stamp as UTC, so both forms compare on one clock", () => {
    expect(logLineInstant("[2026-09-23][02:09:07][hooks][INFO] up")).toBe(Date.UTC(2026, 8, 23, 2, 9, 7));
  });

  it("a line with no stamp is null, not epoch 0", () => {
    expect(logLineInstant("    continuation of a multi-line message")).toBeNull();
  });
});
