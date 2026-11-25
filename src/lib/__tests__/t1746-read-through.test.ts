// T1746 items 5, 8, 9, 13, 14, 15 (s832) — the pure half of the read-through batch.
//
// Every fixture here is a RECORD MEASURED in the s832 transcript
// (`~/.claude/projects/<sanitized-cwd>/e6274133-…jsonl`, CC 2.1.270, 2 191 records), not a shape
// invented to make a test pass. Where the transcript is the source of truth, the comment says how
// many times the shape occurs in it.

import { describe, it, expect, beforeEach, vi } from "vitest";
import { isAwaitingUser } from "@/lib/attention";
import { rightPaneMode, isNarrowWindow, NARROW_BREAKPOINT_PX } from "@/lib/narrow-layout";
import { parseImageRefLine, imageBlockToRef, isImagePath, fileName } from "@/lib/image-record";
import { parseBashEditDiff } from "@/lib/bash-edit-diff";
import {
  noteUnrenderedToolResultFields,
  resetUnrenderedFieldLog,
} from "@/lib/tool-result-fields";
import { noteSessionCwd, getSessionCwd, resetSessionCwds } from "@/lib/session-cwd";
import { diskAgentStatus, sortDiskAgents, ageLabel } from "@/lib/subagent-disk-state";
import type { SubagentEntry } from "@/lib/subagent-view";

// ---------------------------------------------------------------------------
// item 8 — the NEEDS YOU chip during tool execution
// ---------------------------------------------------------------------------
describe("item 8 — awaiting-user cannot be true while a turn is running", () => {
  it("stays false when activity is NEWER than the last end-turn (a turn is in flight)", () => {
    // The exact state the user photographed: a turn ended once, then a new turn started and is
    // between two tool calls. `lastUserInputTs` is 0 because he types in the TERMINAL.
    expect(
      isAwaitingUser("ready", { lastActivityTs: 2_000, lastEndTurnTs: 1_000, lastUserInputTs: 0 }),
    ).toBe(false);
  });

  it("is true once the turn ends (markEndTurn writes both stamps equal)", () => {
    expect(
      isAwaitingUser("ready", { lastActivityTs: 2_000, lastEndTurnTs: 2_000, lastUserInputTs: 0 }),
    ).toBe(true);
  });

  it("is false again after the operator sends, even from the terminal", () => {
    expect(
      isAwaitingUser("ready", { lastActivityTs: 2_000, lastEndTurnTs: 2_000, lastUserInputTs: 3_000 }),
    ).toBe(false);
  });

  it("a session that has never finished a turn is ready, not waiting", () => {
    expect(
      isAwaitingUser("ready", { lastActivityTs: 500, lastEndTurnTs: 0, lastUserInputTs: 0 }),
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// item 5 — the narrow-window rule
// ---------------------------------------------------------------------------
describe("item 5 — the right pane stops taking a column on a narrow window", () => {
  it("overlays at the minWidth the app ships with (720)", () => {
    expect(rightPaneMode(720)).toBe("overlay");
    expect(isNarrowWindow(720)).toBe(true);
  });

  it("overlays at half of a 1512 pt screen (756) — the size he tiles to", () => {
    expect(rightPaneMode(756)).toBe("overlay");
  });

  it("splits one pixel above the breakpoint and at a normal window", () => {
    expect(rightPaneMode(NARROW_BREAKPOINT_PX)).toBe("split");
    expect(rightPaneMode(1440)).toBe("split");
  });

  it("an unmeasured width keeps the layout that has always shipped", () => {
    expect(rightPaneMode(0)).toBe("split");
    expect(rightPaneMode(Number.NaN)).toBe("split");
  });
});

// ---------------------------------------------------------------------------
// item 9 — images
// ---------------------------------------------------------------------------
describe("item 9 — an image record becomes an image, not a text box", () => {
  it("parses the `[Image: source: <path>]` row (3 in the s832 transcript)", () => {
    const ref = parseImageRefLine(
      "[Image: source: /Users/operator/.claude/image-cache/e6274133-7b11-46de-a75e-cc913844af9b/1.png]",
    );
    expect(ref?.path).toBe(
      "/Users/operator/.claude/image-cache/e6274133-7b11-46de-a75e-cc913844af9b/1.png",
    );
    // The caption is the FILE NAME, never the record text (the card is explicit about this).
    expect(ref?.caption).toBe("1.png");
    expect(ref?.dataUrl).toBeNull();
  });

  it("leaves prose that merely mentions the syntax alone", () => {
    expect(parseImageRefLine("look at [Image: source: x.png] in the docs")).toBeNull();
    expect(parseImageRefLine("just some text")).toBeNull();
  });

  it("converts an inline base64 image block (17 in the s832 transcript)", () => {
    const ref = imageBlockToRef({
      type: "image",
      source: { type: "base64", media_type: "image/jpeg", data: "AAAA" },
    });
    expect(ref?.dataUrl).toBe("data:image/jpeg;base64,AAAA");
    expect(ref?.path).toBeNull();
  });

  it("refuses a source shape it cannot render rather than drawing an empty frame", () => {
    expect(imageBlockToRef({ type: "image", source: { type: "url", url: "http://x/y.png" } })).toBeNull();
    expect(imageBlockToRef({ type: "text", text: "hi" })).toBeNull();
    expect(imageBlockToRef(null)).toBeNull();
  });

  it("recognises the extensions the Rust allowlist decodes, and only those", () => {
    expect(isImagePath("/a/b.PNG")).toBe(true);
    expect(isImagePath("/a/b.jpeg")).toBe(true);
    expect(isImagePath("/a/b.svg")).toBe(false);
    expect(fileName("/a/b/c.png")).toBe("c.png");
  });
});

// ---------------------------------------------------------------------------
// item 13 — bashEditDiff
// ---------------------------------------------------------------------------
describe("item 13 — the files a Bash command edited", () => {
  // Verbatim from the s832 transcript (46 records carry bashEditDiff).
  const MEASURED = {
    files: [
      {
        filePath:
          "/repo/projects/alpha/tmp/state/.alpha-sync-turns",
        hunks: [{ oldStart: 1, oldLines: 1, newStart: 0, newLines: 0, lines: ["-3"] }],
        deleted: true,
      },
    ],
    moreFiles: 0,
    changedFiles: ["/Users/.../sync-turns"],
  };

  it("renders one row per file, with its counts and the deleted flag", () => {
    const diff = parseBashEditDiff(MEASURED)!;
    expect(diff.files).toHaveLength(1);
    expect(diff.files[0]!.removed).toBe(1);
    expect(diff.files[0]!.added).toBe(0);
    expect(diff.files[0]!.deleted).toBe(true);
    expect(diff.files[0]!.oldText).toBe("3");
    expect(diff.files[0]!.newText).toBe("");
  });

  it("keeps ONE row PER FILE when a single command touched several", () => {
    // His report: "I see more edited files in the terminal than in the launcher".
    const diff = parseBashEditDiff({
      files: [
        { filePath: "/a.py", hunks: [{ lines: [" ctx", "-old", "+new"] }] },
        { filePath: "/b.py", hunks: [{ lines: ["+added"] }] },
      ],
      moreFiles: 2,
    })!;
    expect(diff.files.map((f) => f.filePath)).toEqual(["/a.py", "/b.py"]);
    expect(diff.files[0]!.oldText).toBe("ctx\nold");
    expect(diff.files[0]!.newText).toBe("ctx\nnew");
    expect(diff.moreFiles).toBe(2);
  });

  it("returns null for the common case — a Bash call that edited nothing", () => {
    expect(parseBashEditDiff(undefined)).toBeNull();
    expect(parseBashEditDiff({ files: [] })).toBeNull();
    expect(parseBashEditDiff({ files: [{ hunks: [] }] })).toBeNull();
  });
});

describe("item 13 — an unknown tool-result field is audible", () => {
  beforeEach(() => resetUnrenderedFieldLog());

  it("names a field nobody has classified, exactly once", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(noteUnrenderedToolResultFields({ somethingBrandNew: 1 })).toEqual(["somethingBrandNew"]);
    expect(noteUnrenderedToolResultFields({ somethingBrandNew: 2 })).toEqual(["somethingBrandNew"]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toContain("unrendered field: somethingBrandNew");
    warn.mockRestore();
  });

  it("stays silent on the fields measured in the s832 transcript", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(
      noteUnrenderedToolResultFields({
        stdout: "",
        stderr: "",
        interrupted: false,
        isImage: false,
        noOutputExpected: false,
        bashEditDiff: {},
      }),
    ).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

// ---------------------------------------------------------------------------
// item 15 — the session's cwd
// ---------------------------------------------------------------------------
describe("item 15 — a file link resolves against the session's own cwd", () => {
  beforeEach(() => resetSessionCwds());

  it("remembers the cwd a transcript record carried", () => {
    // The value on every s832 record.
    const cwd = "/repo/projects/alpha";
    noteSessionCwd("tab-1", cwd);
    expect(getSessionCwd("tab-1")).toBe(cwd);
  });

  it("a later record's cwd wins (a session can change directory mid-run)", () => {
    noteSessionCwd("tab-1", "/one");
    noteSessionCwd("tab-1", "/two");
    expect(getSessionCwd("tab-1")).toBe("/two");
  });

  it("unknown never overwrites known", () => {
    noteSessionCwd("tab-1", "/one");
    noteSessionCwd("tab-1", "");
    noteSessionCwd("tab-1", undefined);
    noteSessionCwd("tab-1", 42);
    expect(getSessionCwd("tab-1")).toBe("/one");
  });

  it("a tab that never carried one answers null, not a guess", () => {
    expect(getSessionCwd("never-seen")).toBeNull();
    expect(getSessionCwd(null)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// item 14 — subagents from disk, in preview mode
// ---------------------------------------------------------------------------
describe("item 14 — the disk source's state claims", () => {
  const base: SubagentEntry = {
    agent_id: "a595b8499be15bc3a",
    tool_use_id: "toolu_01P6X8WFonttCunGyUuTGZVG",
    agent_type: "ui-worker",
    description: "T1745 then T1746 (relaunch)",
    model: "opus",
    spawn_depth: 1,
    last_activity_ms: 1_000_000,
    has_transcript: true,
    last_line: null,
    stopped_by_user: false,
  };

  it("reports 'stopped' only when the sidecar actually says so (1 of the 4 s832 sidecars)", () => {
    expect(diskAgentStatus({ ...base, stopped_by_user: true }, 1_000_000).state).toBe("stopped");
    expect(diskAgentStatus(base, 1_000_000).state).not.toBe("stopped");
  });

  it("a sidecar with no transcript yet is 'dispatched', never 'finished'", () => {
    const s = diskAgentStatus({ ...base, has_transcript: false }, 1_000_000);
    expect(s.state).toBe("dispatched");
  });

  it("a recent write reads as writing; an old one states its AGE and refuses a verdict", () => {
    expect(diskAgentStatus(base, 1_000_000 + 10_000).state).toBe("active");
    const quiet = diskAgentStatus(base, 1_000_000 + 3_600_000);
    expect(quiet.state).toBe("quiet");
    expect(quiet.label).toBe("quiet · 1h");
    expect(quiet.detail).toContain("not a claim that the agent finished");
  });

  // s835 (owner, live): the active row said only "writing · Ns ago" — the age of the LAST write,
  // which resets every time the agent writes, so it read like a timer restarting from zero.
  it("an active row leads with elapsed since the agent STARTED, and labels the write age as such", () => {
    const started = 1_000_000 - 7 * 60_000; // first line 7 minutes before the last one
    const s = diskAgentStatus({ ...base, first_activity_ms: started }, 1_000_000 + 10_000);
    expect(s.label).toContain("started 7m ago");
    expect(s.label).toContain("last write 10s ago");
    expect(s.detail).toContain("FIRST line");
  });

  it("without a first timestamp it claims no start time instead of inventing one", () => {
    const s = diskAgentStatus(base, 1_000_000 + 10_000);
    expect(s.label).not.toContain("started");
    expect(s.label).toContain("last write 10s ago");
  });

  it("an unknown timestamp renders '?' rather than 1970", () => {
    expect(diskAgentStatus({ ...base, last_activity_ms: null }, 1_000_000).label).toBe("?");
  });

  it("newest write first", () => {
    const older = { ...base, agent_id: "old", last_activity_ms: 1 };
    expect(sortDiskAgents([older, base]).map((e) => e.agent_id)).toEqual([base.agent_id, "old"]);
  });

  it("age labels are compact and never negative", () => {
    expect(ageLabel(45_000)).toBe("45s");
    expect(ageLabel(12 * 60_000)).toBe("12m");
    expect(ageLabel(-5)).toBe("0s");
  });
});
