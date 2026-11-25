import { describe, expect, it } from "vitest";
import {
  ancestorHops,
  envBlock,
  hostLogEvents,
  isHostOf,
  parseProcessJson,
  tickStats,
  tickWriters,
} from "./survival-host.mjs";

const UUID = "0f8fad5b-d9cb-469f-a165-70867728950e";

describe("parseProcessJson", () => {
  it("reads an array, a single object, and nothing", () => {
    const one = { ProcessId: 5, ParentProcessId: 1, Name: "a.exe", ExecutablePath: "C:\\a.exe", CommandLine: "a" };
    expect(parseProcessJson(JSON.stringify([one, { ...one, ProcessId: 6 }])).map((r) => r.pid)).toEqual([5, 6]);
    expect(parseProcessJson(JSON.stringify(one))).toEqual([
      { pid: 5, ppid: 1, name: "a.exe", exe: "C:\\a.exe", cmd: "a" },
    ]);
    expect(parseProcessJson("")).toEqual([]);
    expect(parseProcessJson("not json")).toEqual([]);
  });

  it("keeps a process whose command line Windows would not show", () => {
    const [row] = parseProcessJson(JSON.stringify({ ProcessId: 9, ParentProcessId: 4, Name: "x", CommandLine: null }));
    expect(row).toMatchObject({ pid: 9, cmd: "", exe: null });
  });
});

describe("ancestry", () => {
  const rows = [
    { pid: 10, ppid: 1, name: "claude.exe", cmd: "claude --session-id " + UUID },
    { pid: 20, ppid: 10, name: "bash.exe", cmd: "bash -c 'for i in ...; echo $i >> C:/p/survival-host-1/ticks.txt'" },
    { pid: 30, ppid: 20, name: "sleep.exe", cmd: "sleep 10" },
    { pid: 40, ppid: 99, name: "bash.exe", cmd: "bash -c 'echo >> c:\\P\\survival-host-1\\TICKS.txt'" },
    { pid: 50, ppid: 1, name: "node.exe", cmd: "node survival-probe.mjs C:/p/survival-host-1/ticks.txt" },
  ];

  it("counts hops to the ancestor and answers null off the chain", () => {
    expect(ancestorHops(rows, 20, 10)).toBe(0);
    expect(ancestorHops(rows, 30, 10)).toBe(1);
    expect(ancestorHops(rows, 40, 10)).toBeNull();
  });

  it("never loops on a reused parent pid", () => {
    const loop = [
      { pid: 1, ppid: 2 },
      { pid: 2, ppid: 1 },
    ];
    expect(ancestorHops(loop, 1, 77)).toBeNull();
  });

  it("finds tick writers across slash and case differences, never the probe itself", () => {
    const w = tickWriters(rows, "C:\\p\\survival-host-1\\ticks.txt", 10);
    expect(w).toEqual([
      { pid: 20, name: "bash.exe", hops: 0 },
      { pid: 40, name: "bash.exe", hops: null },
    ]);
  });
});

describe("hostLogEvents", () => {
  it("reads started and re-attached lines for this uuid only", () => {
    const lines = [
      `[x][INFO] spawn_session_pty: session host started for ${UUID} (host pid 111, claude pid Some(222))`,
      `[x][INFO] spawn_session_pty: session host started for 11111111-2222-3333-4444-555555555555 (host pid 1, claude pid Some(2))`,
      `[x][INFO] spawn_session_pty: session host re-attached for ${UUID} (host pid 111, claude pid None)`,
      "unrelated",
    ];
    expect(hostLogEvents(lines, UUID)).toEqual([
      { kind: "started", hostPid: 111, claudePid: 222 },
      { kind: "re-attached", hostPid: 111, claudePid: null },
    ]);
  });
});

describe("tickStats", () => {
  it("measures the count and the largest gap", () => {
    expect(tickStats("1 100\n2 110\n3 135\n4 145\n")).toEqual({
      count: 4,
      first: 100,
      last: 145,
      maxGap: 25,
      maxGapAfter: 110,
    });
  });

  it("counts lines without a stamp but gives them no gap", () => {
    expect(tickStats("1\r\n2\r\n")).toMatchObject({ count: 2, maxGap: 0, first: null });
    expect(tickStats("")).toMatchObject({ count: 0, maxGap: 0 });
  });
});

describe("envBlock", () => {
  it("lists every variable and drops drive entries, empty names and missing values", () => {
    expect(envBlock({ PATH: "C:\\bin", "=C:": "C:\\x", "": "y", LC: "1", GONE: undefined })).toEqual([
      "PATH=C:\\bin",
      "LC=1",
    ]);
  });
});

describe("isHostOf", () => {
  const audit = "com.ptarkowski.mizar-audit";
  it("tells the audit instance's hosts from the owner's", () => {
    expect(
      isHostOf(`C:\\Users\\u\\AppData\\Local\\${audit}\\session-host\\bin\\v1-ab\\claude-session-host.exe`, audit),
    ).toBe(true);
    expect(
      isHostOf(
        "C:\\Users\\u\\AppData\\Local\\com.ptarkowski.mizar\\session-host\\bin\\v1-ab\\claude-session-host.exe",
        audit,
      ),
    ).toBe(false);
    expect(isHostOf(null, audit)).toBe(false);
  });
});
