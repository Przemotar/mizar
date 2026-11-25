// T1751 item 5 (s832) — "busy in another window" is not an error, and the sidebar must not paint it
// as one. Photographed on the production smoke: the project row read `error` in red while every
// pane, log line and backend message said BUSY.

import { describe, it, expect } from "vitest";
import { classifyRefusal, isOccupancyRefusal, projectStatus } from "../refusal";

const BUSY = 'BUSY: session "alpha-01" is working in another window (interactive/cli, pid 5679) — busy for 2min.';
const IDLE = 'IDLE: session "alpha-01" is open in another window and waiting for your reply.';
const CRASH = "spawn failed: claude not found";

describe("classifyRefusal", () => {
  it("reads the backend's prefix, and calls a crash a crash", () => {
    expect(classifyRefusal(BUSY)).toBe("busy");
    expect(classifyRefusal(IDLE)).toBe("idle");
    expect(classifyRefusal("OCCUPIED: ...")).toBe("override");
    expect(classifyRefusal("RUNNING: ...")).toBe("override");
    expect(classifyRefusal(CRASH)).toBeNull();
    expect(classifyRefusal(undefined)).toBeNull();
  });

  it("isOccupancyRefusal is the one-bit question the sidebar asks", () => {
    expect(isOccupancyRefusal(BUSY)).toBe(true);
    expect(isOccupancyRefusal(CRASH)).toBe(false);
  });
});

describe("projectStatus — what the sidebar row says", () => {
  it("an occupancy refusal is NEUTRAL, never red (the s832 defect)", () => {
    const s = projectStatus({ errorMessages: [BUSY], spawning: false, openCount: 1 });
    expect(s.text).toBe("busy elsewhere");
    expect(s.isError).toBe(false);
  });

  it("a real spawn failure still says error, in red", () => {
    const s = projectStatus({ errorMessages: [CRASH], spawning: false, openCount: 1 });
    expect(s).toEqual({ text: "error", isError: true });
  });

  it("a real failure outranks a refusal when both are open", () => {
    const s = projectStatus({ errorMessages: [BUSY, CRASH], spawning: false, openCount: 2 });
    expect(s).toEqual({ text: "error", isError: true });
  });

  it("an undefined message counts as a failure — an unexplained error is not 'busy'", () => {
    // The safe direction: mislabeling a breakage as "busy elsewhere" would hide it.
    expect(projectStatus({ errorMessages: [undefined], spawning: false, openCount: 1 }).isError).toBe(true);
  });

  it("otherwise: starting, then the plain count, then nothing", () => {
    expect(projectStatus({ errorMessages: [], spawning: true, openCount: 1 }).text).toBe("starting…");
    expect(projectStatus({ errorMessages: [], spawning: false, openCount: 3 }).text).toBe("3 active");
    expect(projectStatus({ errorMessages: [], spawning: false, openCount: 0 }).text).toBeNull();
  });
});

// B25 (owner report 2026-09-29): a project whose folder is gone. A real problem (red), with its own
// words in the sidebar - not "busy elsewhere" and not a bare "error".
describe("B25 - the project's folder does not exist", () => {
  const MISSING = "MISSING_DIR: this project's folder does not exist: D:/work/old-project";

  it("is its own kind, not an occupancy refusal", () => {
    expect(classifyRefusal(MISSING)).toBe("missing");
    expect(isOccupancyRefusal(MISSING)).toBe(false);
  });

  it("the sidebar says what is wrong, in red", () => {
    expect(projectStatus({ errorMessages: [MISSING], spawning: false, openCount: 1 })).toEqual({ text: "folder missing", isError: true });
  });
});
