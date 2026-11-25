// B94 stage 1: the OSC 7501 (Program Status Protocol) parser, the per-session record and the
// report's line. The strings are the ones measured on Claude Code 2.1.309 / 2.1.310 (Mac).

import { describe, expect, it, beforeEach } from "vitest";
import {
  agoText,
  decodeBase64Utf8,
  describeProgramStatus,
  parseOsc7501,
  programStatusNotAsked,
  programStatusSummary,
  type ProgramStatus,
} from "@/lib/osc7501";
import { useProgramStatusStore } from "@/stores/programStatusStore";

const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
const QUESTION = "answer: Which fruit? (Apple · Pear)";
const PERMISSION = "approve Bash: echo probe > probe-note.txt";

function state(data: string): ProgramStatus {
  const p = parseOsc7501(data);
  if (p?.type !== "state") throw new Error(`not a state: ${data}`);
  return p.status;
}

describe("B94 parseOsc7501", () => {
  it("reads the query (data starting with ?)", () => {
    expect(parseOsc7501("?")).toEqual({ type: "query" });
  });

  it("reads the measured plain states", () => {
    for (const s of ["idle", "working", "done"]) {
      const st = state(`state=${s}:app=claude-code`);
      expect(st.state).toBe(s);
      expect(st.app).toBe("claude-code");
      expect(st.kind).toBeNull();
      expect(st.msg).toBeNull();
    }
    const clear = state("state=clear");
    expect(clear.state).toBe("clear");
    expect(clear.app).toBeNull();
  });

  it("decodes a blocked question's and a blocked permission's msg as UTF-8", () => {
    const q = state(`state=blocked:app=claude-code:kind=question:msg=${b64(QUESTION)}`);
    expect(q).toMatchObject({ state: "blocked", kind: "question", msg: QUESTION });
    const p = state(`state=blocked:app=claude-code:kind=permission:msg=${b64(PERMISSION)}`);
    expect(p).toMatchObject({ state: "blocked", kind: "permission", msg: PERMISSION });
  });

  it("reads id, progress and title, and keeps unknown fields as written", () => {
    const st = state(`state=working:app=claude-code:id=agent-1:progress=40:title=${b64("Build")}:future=x`);
    expect(st).toMatchObject({ id: "agent-1", progress: 40, title: "Build" });
    expect(st.fields.future).toBe("x");
    expect(st.fields.title).toBe(b64("Build"));
  });

  it("keeps an unknown state word (a newer Claude Code)", () => {
    expect(state("state=paused:app=claude-code").state).toBe("paused");
  });

  it("returns null for malformed input", () => {
    for (const bad of ["", "idle", "app=claude-code:state=idle", "state=", "state=1dle", "state=:app=x"]) {
      expect(parseOsc7501(bad), bad).toBeNull();
    }
  });

  it("skips a later field that is not key=value instead of dropping the state", () => {
    const st = state("state=idle:broken::=x:app=claude-code");
    expect(st).toMatchObject({ state: "idle", app: "claude-code" });
    expect(Object.keys(st.fields).sort()).toEqual(["app", "state"]);
  });

  it("strips control characters and newlines from kind, msg and title", () => {
    const st = state(`state=blocked:kind=perm\u001bission:msg=${b64("approve Bash:\n  rm -rf x\u0007\u009b2J")}:title=${b64("a\r\nb")}`);
    expect(st.kind).toBe("perm ission");
    expect(st.msg).toBe("approve Bash: rm -rf x 2J");
    expect(st.title).toBe("a b");
    expect(state(`state=blocked:msg=${b64("\n\u001b")}`).msg).toBeNull();
  });

  it("a msg that is not base64 or not UTF-8 is null, the state still stands", () => {
    expect(state("state=blocked:kind=question:msg=@@@").msg).toBeNull();
    expect(decodeBase64Utf8(btoa("\xff\xfe"))).toBeNull();
    expect(decodeBase64Utf8(b64("é ·"))).toBe("é ·");
  });
});

describe("B94 the report line", () => {
  const permission = state(`state=blocked:app=claude-code:kind=permission:msg=${b64(PERMISSION)}`);

  it("describes a state with its kind and message", () => {
    expect(describeProgramStatus(permission)).toBe(`blocked (permission: ${PERMISSION})`);
    expect(describeProgramStatus(state("state=working:progress=40"))).toBe("working 40%");
    expect(describeProgramStatus(state("state=idle:app=claude-code"))).toBe("idle");
  });

  it("names the path that never asks, and says none received only where it is asked", () => {
    expect(programStatusNotAsked("direct", false)).toBeNull();
    expect(programStatusNotAsked(null, false)).toBeNull();
    expect(programStatusNotAsked("direct", true)).toBe("Windows");
    expect(programStatusNotAsked("host", true)).toBe("Windows");
    expect(programStatusNotAsked("tmux", false)).toBe("tmux");
    expect(programStatusSummary(null, 0, true, "tmux")).toBe(
      "not asked on this path (tmux; B94 stage 1 answers on the Mac/Linux direct path only)",
    );
    const idle = state("state=idle:app=claude-code");
    expect(programStatusSummary({ status: idle, at: 0, replayed: false }, 2_000, true, "tmux")).toBe("idle 2 s ago");
  });

  it("says how long ago, or none received", () => {
    expect(programStatusSummary(null, 0)).toBe("none received");
    expect(programStatusSummary({ status: permission, at: 1_000, replayed: false }, 13_000)).toBe(
      `blocked (permission: ${PERMISSION}) 12 s ago`,
    );
    expect(programStatusSummary({ status: permission, at: 1_000, replayed: true }, 13_000)).toBe(
      `blocked (permission: ${PERMISSION}) from the backlog replay`,
    );
    expect(agoText(59_400)).toBe("59 s");
    expect(agoText(4 * 60_000 + 10)).toBe("4 min");
    expect(agoText(2 * 3_600_000)).toBe("2 h");
  });
});

describe("B94 programStatusStore", () => {
  beforeEach(() => useProgramStatusStore.setState({ bySession: {} }));
  const idle = state("state=idle:app=claude-code");
  const working = state("state=working:app=claude-code");

  it("keeps the last state per session with its time", () => {
    const s = useProgramStatusStore.getState();
    s.note("a", working, 1, false);
    s.note("a", idle, 2, false);
    s.note("b", working, 3, false);
    expect(useProgramStatusStore.getState().bySession.a).toEqual({ status: idle, at: 2, replayed: false });
    expect(useProgramStatusStore.getState().bySession.b.status.state).toBe("working");
  });

  it("a replayed state never overwrites a live one; the last replayed one wins otherwise", () => {
    const s = useProgramStatusStore.getState();
    s.note("a", working, 1, true);
    s.note("a", idle, 2, true);
    expect(useProgramStatusStore.getState().bySession.a.status.state).toBe("idle");
    s.note("a", working, 3, false);
    s.note("a", idle, 4, true);
    expect(useProgramStatusStore.getState().bySession.a).toEqual({ status: working, at: 3, replayed: false });
  });

  it("clears a session", () => {
    useProgramStatusStore.getState().note("a", idle, 1, false);
    useProgramStatusStore.getState().clearSession("a");
    expect(useProgramStatusStore.getState().bySession.a).toBeUndefined();
  });
});
