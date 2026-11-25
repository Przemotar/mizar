import { describe, it, expect } from "vitest";
import { resumeGate } from "@/lib/resume-gate";
import type { SessionLiveness } from "@/lib/tauri";

// B49 (report 2026-10-02 14:33): a session Claude Code ran in its own background was probed as a
// live `process`, the resume asked "takes it over?", and `claude --resume` then exited 1. The probe
// now says `background` and the spawn attaches - there is nothing to confirm.
const verdict = (kind: SessionLiveness["kind"], live = true): SessionLiveness => ({
  live,
  kind,
  detail: "",
  pid: 50684,
  tmux_socket: null,
  tmux_session: null,
});

describe("resumeGate - B49 background session", () => {
  it("resumes a session in Claude Code's background without asking", () => {
    expect(resumeGate(verdict("background"), null)).toEqual({ action: "resume" });
  });
  it("still asks for a live process it cannot attach to", () => {
    expect(resumeGate(verdict("process"), null).action).toBe("ask");
  });
  it("still focuses the tab when this launcher already runs it", () => {
    expect(resumeGate(verdict("background"), "tab-1")).toEqual({ action: "focus", tabId: "tab-1" });
  });
});
