// B642: the flight recorder - on in dev and his build:exe copy, absent from a public build; what the
// web view notes about panes; the report carries its last minutes, the public issue never does.
import { describe, expect, it } from "vitest";
import { flightRecorderOn } from "../../../scripts/flight-recorder-flag.mjs";
import { startFlightRecorder } from "../flight-recorder";
import { ipcCommand, paneNotes } from "../flight-recorder-notes";
import { buildReportMarkdown, type ReportContext } from "../report";
import type { Tab } from "@/stores/tabsStore";

const tab = (id: string, status: Tab["status"], resume?: string): Tab =>
  ({ tabId: id, agentId: "alpha", label: "alpha", status, overrides: resume ? { resume_uuid: resume } : {}, session: null }) as Tab;

describe("E21: the recorder is built only into dev and his copy", () => {
  it("a public build (vite build, no flag) has none; dev and build:exe's flag have it", () => {
    expect(flightRecorderOn("build", {})).toBe(false);
    expect(flightRecorderOn("serve", {})).toBe(true);
    expect(flightRecorderOn("build", { MIZAR_FLIGHT_RECORDER: "1" })).toBe(true);
  });
});

describe("E21: what the web view notes about panes", () => {
  it("open -> ready time, a resume marked, errors and closes", () => {
    const seen = new Map();
    expect(paneNotes(seen, [tab("a", "spawning"), tab("b", "spawning", "u-1")], 1_000)).toEqual([]);
    expect(paneNotes(seen, [tab("a", "ready"), tab("b", "spawning", "u-1")], 1_850)).toEqual([{ k: "pane-ready", ms: 850, resume: false }]);
    const later = paneNotes(seen, [tab("a", "ready"), { ...tab("b", "error", "u-1"), errorMessage: "OCCUPIED: busy" }], 4_000);
    expect(later).toEqual([{ k: "pane-error", ms: 3_000, message: "OCCUPIED: busy" }]);
    expect(paneNotes(seen, [tab("b", "error", "u-1")], 61_000)).toEqual([{ k: "pane-close", life_s: 60 }]);
  });
});

describe("E21: Report a problem attaches the recorder's last minutes", () => {
  const ctx = {
    words: "the window froze",
    createdAt: new Date("2026-11-25T08:00:00Z"),
    version: "0.2.0",
    agentId: null,
    projectDir: null,
    sessionId: null,
    transcriptPath: null,
    transcriptNote: null,
    model: null,
    effort: null,
    ptyHost: null,
    pane: null,
    lastUser: null,
    lastAssistant: null,
    screenshotError: null,
    flightTail: ['{"t":"2026-11-25T07:59:00.000Z","k":"long-frame","ms":420}'],
  } satisfies ReportContext;

  it("in the report file, and not in the public issue", () => {
    const file = buildReportMarkdown(ctx);
    expect(file).toContain("## Flight recorder (the last minutes)");
    expect(file).toContain('"k":"long-frame","ms":420');
    expect(buildReportMarkdown(ctx, { conversation: false })).not.toContain("Flight recorder");
    expect(buildReportMarkdown({ ...ctx, flightTail: [] })).not.toContain("Flight recorder");
  });
});

describe("E21: the recorder never stops the page from starting", () => {
  it("reads IPC calls from the engine's requests, never by wrapping Tauri's invoke", () => {
    expect(ipcCommand("http://ipc.localhost/report_facts")).toBe("report_facts");
    expect(ipcCommand("ipc://localhost/plugin%3Alog%7Clog")).toBe("plugin:log|log");
    expect(ipcCommand("http://localhost:1435/src/main.tsx")).toBeNull();
  });

  it("starts with Tauri's invoke read-only and a probe the engine refuses", () => {
    const internals = {};
    Object.defineProperty(internals, "invoke", { value: () => Promise.resolve(null), writable: false, configurable: false });
    const g = globalThis as unknown as { window?: Record<string, unknown>; PerformanceObserver?: unknown };
    const hadWindow = "window" in g;
    const saved = g.PerformanceObserver;
    g.window = { ...(g.window ?? {}), __TAURI_INTERNALS__: internals, setInterval, clearInterval };
    g.PerformanceObserver = function () {
      throw new Error("not in this engine");
    };
    try {
      const stop = startFlightRecorder();
      expect(typeof stop).toBe("function");
      stop();
    } finally {
      g.PerformanceObserver = saved;
      if (!hadWindow) delete g.window;
    }
  });
});
