// @vitest-environment jsdom
//
// T1805: a frontend crash reaches the app log - window errors and unhandled rejections are
// forwarded with their message and stack; the IPC writer is capped and never throws.

import { describe, it, expect, vi, beforeEach } from "vitest";

const invoke = vi.fn(async (_cmd: string, _args?: unknown) => undefined);
vi.mock("@tauri-apps/api/core", () => ({ invoke: (cmd: string, args?: unknown) => invoke(cmd, args) }));

import { describeError, installCrashLog, isKnownBenign, MAX_CRASH_LINES, type CrashWriter } from "@/lib/crash-log";

beforeEach(() => invoke.mockClear());

describe("installCrashLog", () => {
  it("forwards window errors and unhandled rejections, and uninstalls cleanly", () => {
    const lines: Array<[string, string]> = [];
    const write: CrashWriter = (source, message) => lines.push([source, message]);
    const uninstall = installCrashLog(window, write);

    window.dispatchEvent(
      new ErrorEvent("error", { error: new Error("boom in render"), filename: "app.js", lineno: 7, colno: 3 }),
    );
    const rejection = new Event("unhandledrejection") as Event & { reason: unknown };
    rejection.reason = new Error("spawn rejected");
    window.dispatchEvent(rejection);

    expect(lines[0]![0]).toBe("window.onerror");
    expect(lines[0]![1]).toContain("boom in render");
    expect(lines[0]![1]).toContain("app.js:7:3");
    expect(lines[1]).toEqual(["unhandledrejection", expect.stringContaining("spawn rejected")]);

    uninstall();
    // A plain event after uninstall: an ErrorEvent carrying an Error is reported by the test
    // runner itself as an uncaught error once no listener is left.
    window.dispatchEvent(new Event("unhandledrejection"));
    expect(lines).toHaveLength(2);
  });
});

// T1822 B2 row 3 (s849): 200 of 200 ERROR lines in the owner's log were this one benign browser
// warning, so the cap was spent and every real error after it was dropped.
describe("installCrashLog - the known-benign ResizeObserver warning", () => {
  const benign = "ResizeObserver loop completed with undelivered notifications.";

  it("is written once per session as INFO, never as an error line, and a real error still logs", () => {
    const errors: string[] = [];
    const infos: string[] = [];
    const uninstall = installCrashLog(
      window,
      (_source, message) => errors.push(message),
      (message) => infos.push(message),
    );
    for (let i = 0; i < 50; i++) window.dispatchEvent(new ErrorEvent("error", { message: benign }));
    window.dispatchEvent(new ErrorEvent("error", { error: new Error("real render crash"), filename: "app.js", lineno: 1, colno: 1 }));
    uninstall();

    expect(infos).toHaveLength(1);
    expect(infos[0]).toContain("ResizeObserver loop completed");
    // FALSE-ZERO guard: the filter is proven only if a real error in the same run still arrives.
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("real render crash");
  });

  it("isKnownBenign matches only that warning", () => {
    expect(isKnownBenign(benign)).toBe(true);
    expect(isKnownBenign("ResizeObserver loop limit exceeded")).toBe(true);
    expect(isKnownBenign("TypeError: ResizeObserver is not a constructor")).toBe(false);
  });
});

describe("writeToAppLog", () => {
  it("sends one IPC line per crash, stops at the cap, and swallows IPC failure", async () => {
    vi.resetModules();
    const { writeToAppLog } = await import("@/lib/crash-log");
    invoke.mockRejectedValueOnce(new Error("not in tauri"));
    for (let i = 0; i < MAX_CRASH_LINES + 10; i++) writeToAppLog("error-boundary", `e${i}`);
    expect(invoke).toHaveBeenCalledTimes(MAX_CRASH_LINES);
    expect(invoke.mock.calls[0]).toEqual(["log_frontend_error", { source: "error-boundary", message: "e0" }]);
  });
});

describe("describeError", () => {
  it("keeps message and stack, and renders non-Error reasons", () => {
    expect(describeError(new Error("x"))).toMatch(/^x\n/);
    expect(describeError("plain")).toBe("plain");
    expect(describeError({ code: 5 })).toBe('{"code":5}');
  });
});
