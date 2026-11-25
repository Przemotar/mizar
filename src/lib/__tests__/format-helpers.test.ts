import { describe, it, expect } from "vitest";
import {
  formatToolInput,
  formatUptime,
  translateStatus,
} from "../format-helpers";

describe("formatToolInput", () => {
  it("T1849 item 6: a Write input shows the file content verbatim under its path, not escaped JSON", () => {
    const content = "| a | b |\n|---|---|\n| 1 | 2 |";
    expect(formatToolInput({ file_path: "C:/demo/TODO.md", content })).toBe(`C:/demo/TODO.md\n\n${content}`);
    expect(formatToolInput({ content })).toBe(content);
  });

  it("returns strings raw (Bash command use case)", () => {
    expect(formatToolInput("rm -rf /tmp")).toBe("rm -rf /tmp");
  });

  it("returns (no input) for null", () => {
    expect(formatToolInput(null)).toBe("(no input)");
  });

  it("returns (no input) for undefined", () => {
    expect(formatToolInput(undefined)).toBe("(no input)");
  });

  it("pretty-prints object z 2-space indent", () => {
    const input = { command: "ls", flags: ["-la"] };
    const expected = '{\n  "command": "ls",\n  "flags": [\n    "-la"\n  ]\n}';
    expect(formatToolInput(input)).toBe(expected);
  });

  it("handles arrays", () => {
    expect(formatToolInput([1, 2, 3])).toBe("[\n  1,\n  2,\n  3\n]");
  });

  it("handles numbers", () => {
    expect(formatToolInput(42)).toBe("42");
  });

  it("handles booleans", () => {
    expect(formatToolInput(true)).toBe("true");
  });

  it("handles circular objects via the String() fallback without crashing", () => {
    const circular: { self?: object } = {};
    circular.self = circular;
    // JSON.stringify throws a TypeError on circular input -- the catch should fall back.
    expect(() => formatToolInput(circular)).not.toThrow();
    expect(typeof formatToolInput(circular)).toBe("string");
  });
});

describe("formatUptime", () => {
  // A fixed `now` keeps the tests deterministic -- equivalent to 1h after a "spawn".
  const NOW = Date.parse("2026-05-16T22:00:00.000Z");

  it("returns an em dash for undefined", () => {
    expect(formatUptime(undefined, NOW)).toBe("—");
  });

  it("returns an em dash for an empty string", () => {
    expect(formatUptime("", NOW)).toBe("—");
  });

  it("returns an em dash for unparseable input", () => {
    expect(formatUptime("not-a-date", NOW)).toBe("—");
  });

  it("returns seconds for sub-minute (<60s)", () => {
    // Spawned 30 sec before NOW
    const spawned = new Date(NOW - 30_000).toISOString();
    expect(formatUptime(spawned, NOW)).toBe("30s");
  });

  it("returns 0s for a just-spawned session (same instant)", () => {
    const spawned = new Date(NOW).toISOString();
    expect(formatUptime(spawned, NOW)).toBe("0s");
  });

  it("returns minutes for sub-hour (1-59m)", () => {
    const spawned = new Date(NOW - 5 * 60_000).toISOString();
    expect(formatUptime(spawned, NOW)).toBe("5m");
    const spawned59 = new Date(NOW - 59 * 60_000).toISOString();
    expect(formatUptime(spawned59, NOW)).toBe("59m");
  });

  it("returns hh+padded mm for 1h+", () => {
    const spawned = new Date(NOW - (60 + 5) * 60_000).toISOString();
    expect(formatUptime(spawned, NOW)).toBe("1h05");
    const spawned2h30 = new Date(NOW - (2 * 60 + 30) * 60_000).toISOString();
    expect(formatUptime(spawned2h30, NOW)).toBe("2h30");
  });

  it("zero-pads minutes <10", () => {
    const spawned = new Date(NOW - (60 + 3) * 60_000).toISOString();
    expect(formatUptime(spawned, NOW)).toBe("1h03");
  });

  it("clamps negative durations to 0 (clock skew defense)", () => {
    // Spawned future — server clock ahead, should not show negative.
    const spawned = new Date(NOW + 5_000).toISOString();
    expect(formatUptime(spawned, NOW)).toBe("0s");
  });
});

describe("translateStatus", () => {
  it("translates ready -> Ready", () => {
    expect(translateStatus("ready")).toBe("Ready");
  });

  it("translates spawning -> Starting", () => {
    expect(translateStatus("spawning")).toBe("Starting");
  });

  it("translates ended -> Ended", () => {
    expect(translateStatus("ended")).toBe("Ended");
  });

  it("translates error -> Error", () => {
    expect(translateStatus("error")).toBe("Error");
  });

  it("returns unknown status as-is (passthrough)", () => {
    expect(translateStatus("connecting")).toBe("connecting");
    expect(translateStatus("")).toBe("");
  });
});
