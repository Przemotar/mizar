// B417 review 4: Resume on a pane whose session went on elsewhere goes through the resume list's
// liveness gate (T1823: never a silent takeover). FAILS BEFORE: the card's Resume closed the pane and
// spawned `--resume` without asking, also when a plain `claude` process still ran the session.
import { describe, it, expect, vi } from "vitest";
import { resumeEndedOutside } from "../resume-ended-outside";
import type { SessionLiveness } from "../tauri";

const UUID = "0b7c2e4a-1111-4222-8333-944445555666";
const verdict = (kind: SessionLiveness["kind"], live: boolean): SessionLiveness => ({
  live,
  kind,
  detail: `mock ${kind}`,
  pid: null,
  tmux_socket: null,
  tmux_session: null,
});

function deps(v: SessionLiveness | Error, opts: { confirm?: boolean; otherTab?: boolean } = {}) {
  return {
    uuid: UUID,
    selfTabId: "self",
    probe: vi.fn(async () => {
      if (v instanceof Error) throw v;
      return v;
    }),
    tabs: () => [{ tabId: "self", sessionId: UUID }, ...(opts.otherTab ? [{ tabId: "other", sessionId: UUID }] : [])],
    confirm: vi.fn(async (_message: string) => opts.confirm ?? false),
    focus: vi.fn(),
    resume: vi.fn(),
  };
}

describe("B417 review 4 - the ended-outside Resume asks like every resume", () => {
  it.each([["background"], ["host"], ["none"]] as const)("a %s verdict resumes at once (the spawn attaches, or nothing runs it)", async (kind) => {
    const d = deps(verdict(kind, kind !== "none"));
    expect(await resumeEndedOutside(d)).toBe("resumed");
    expect(d.confirm).not.toHaveBeenCalled();
    expect(d.resume).toHaveBeenCalledOnce();
  });

  it("a live plain process asks; Cancel starts nothing", async () => {
    const d = deps(verdict("process", true));
    expect(await resumeEndedOutside(d)).toBe("cancelled");
    expect(d.confirm).toHaveBeenCalledOnce();
    expect(d.resume).not.toHaveBeenCalled();
  });

  it("a live plain process, 'Resume anyway' resumes", async () => {
    const d = deps(verdict("process", true), { confirm: true });
    expect(await resumeEndedOutside(d)).toBe("resumed");
    expect(d.resume).toHaveBeenCalledOnce();
  });

  it("a probe that failed asks (unknown is never free)", async () => {
    const d = deps(new Error("ipc down"));
    expect(await resumeEndedOutside(d)).toBe("cancelled");
    expect(d.confirm.mock.calls[0]?.[0]).toMatch(/may be running elsewhere/);
  });

  it("the ended pane itself is not 'a tab that already runs it'; another pane that does is focused", async () => {
    const self = deps(verdict("none", false));
    expect(await resumeEndedOutside(self)).toBe("resumed");
    const other = deps(verdict("none", false), { otherTab: true });
    expect(await resumeEndedOutside(other)).toBe("focused");
    expect(other.focus).toHaveBeenCalledWith("other");
    expect(other.resume).not.toHaveBeenCalled();
  });
});
