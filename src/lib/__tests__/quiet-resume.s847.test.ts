// T1773 (owner s847 08:34 + 08:59) — "every time I hit resume you send something to the session
// instead of just loading it into the view".
//
// THE DIAGNOSIS, measured before any code was written (the two hypotheses the card carried):
//
//   B (a launcher write bypassing the audited path) — REFUTED. `~/.claude-launcher/
//     pty-auto-writes.jsonl` holds every launcher-originated write, all time, and carries no
//     resume-time entry; the Rust side's only spawn-time writes are the terminal capability
//     replies (`\x1b[1;1R`, `\x1b[?1;2c`, first 3 s) and the workspace-trust driver.
//   A (Claude Code continuing by itself) — CONFIRMED. Both lines from his screenshot are string
//     literals inside the `claude` binary on this machine (2.1.278): "Continue from where you
//     left off. Note: this session was automatically restarted after its process exited
//     unexpectedly…" and "No response requested.", the first one next to the `interrupted_turn`
//     telemetry event.
//
// So the launcher's job is not to stop writing (it writes nothing) but to offer Claude Code's own
// way out: Esc, on one click, and automatically for an agent set to resume quietly.

import { describe, it, expect, beforeEach } from "vitest";
import type { CcUsageLimit } from "@/lib/cc-usage-limit";
import {
  AUTO_CONTINUE_CANCEL,
  isAutoContinuing,
  quietResumeEnabled,
  setQuietResume,
  shouldCancelAutoContinue,
} from "@/lib/quiet-resume";
import { PTY_AUTO_WRITE_REASONS } from "@/lib/pty-auto-write";

const limit = (phase: CcUsageLimit["phase"]): CcUsageLimit => ({
  phase,
  resetsAt: null,
  line: `Usage limit reached · ${phase}`,
});

/** A storage stand-in, so the per-agent switch is tested without a browser. */
function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => map.get(k) ?? null,
    key: (i: number) => [...map.keys()][i] ?? null,
    removeItem: (k: string) => void map.delete(k),
    setItem: (k: string, v: string) => void map.set(k, v),
  } as Storage;
}

let store: Storage;
beforeEach(() => {
  store = memoryStorage();
});

describe("T1773 — resume loads the session and sends nothing", () => {
  // The argv half of this ("--resume <uuid>" and nothing else) is pinned in Rust, where the spawn
  // is built: `sessions.rs::a_resume_writes_nothing_into_the_session`. The half that lives here is
  // the audited write path: no reason in its vocabulary belongs to resuming, so a write added to
  // that path in future cannot be unnamed.
  it("THE CASE: no launcher write reason belongs to resuming a session", () => {
    for (const reason of PTY_AUTO_WRITE_REASONS) {
      expect(reason).not.toMatch(/resume|continue-turn|seed/);
    }
    // The one write this task adds is the operator's own cancel key, and it is named.
    expect(PTY_AUTO_WRITE_REASONS).toContain("stop-auto-continue");
  });

  it("the per-agent `resume quietly` switch is OFF until he turns it on", () => {
    expect(quietResumeEnabled("run-worker", store)).toBe(false);
    setQuietResume("run-worker", true, store);
    expect(quietResumeEnabled("run-worker", store)).toBe(true);
    // Per agent: another agent's pane is unaffected.
    expect(quietResumeEnabled("ui-worker", store)).toBe(false);
    setQuietResume("run-worker", false, store);
    expect(quietResumeEnabled("run-worker", store)).toBe(false);
  });

  it("only the phase whose own banner offers Esc may be answered with Esc", () => {
    expect(isAutoContinuing(limit("auto-continue"))).toBe(true);
    expect(isAutoContinuing(limit("grace"))).toBe(false);
    expect(isAutoContinuing(limit("reset-pending"))).toBe(false); // needs HIS enter
    expect(isAutoContinuing(limit("reached"))).toBe(false);
    expect(isAutoContinuing(null)).toBe(false);
    expect(AUTO_CONTINUE_CANCEL).toBe("\x1b");
  });

  it("the launcher presses Esc only when he asked, and exactly once per state", () => {
    const on = { limit: limit("auto-continue"), quietResume: true, alreadySent: false };
    expect(shouldCancelAutoContinue(on)).toBe(true);
    // A 10 Hz screen poll must not type Esc ten times a second.
    expect(shouldCancelAutoContinue({ ...on, alreadySent: true })).toBe(false);
    // Default OFF: without his switch the launcher writes nothing, ever.
    expect(shouldCancelAutoContinue({ ...on, quietResume: false })).toBe(false);
    expect(shouldCancelAutoContinue({ ...on, limit: limit("reset-pending") })).toBe(false);
  });
});
