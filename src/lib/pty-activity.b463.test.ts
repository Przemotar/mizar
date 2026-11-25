import { describe, expect, it } from "vitest";
import { extractActivity, extractStatusFromLines, mergeStatusFrame, ACTION_HOLD_MS, type PtyStatus } from "./pty-activity";

// The shape of a real frame (raw PTY, Claude Code 2.1.316 and 2.1.318), neutral words.
const frame = (dot: string, more: string[] = []) => [
  "  Ran 1 shell command",
  "",
  `${dot} Concatenate notes in order and verify line counts`,
  "  ⎿  $ cat note0.txt note1.txt",
  "     wc -l note0.txt",
  ...more,
  "",
  "✻ Gitifying… (4m 6s · ↓ 5.2k tokens)",
  "  ⎿  Tip: Run /help for help",
];

describe("B463 extractActivity: the live row as a sentence", () => {
  it("reads the sentence and the first row of its detail, on the dot's dark frame", () => {
    expect(extractActivity(frame(" "))).toEqual({
      summary: "Concatenate notes in order and verify line counts",
      detail: "$ cat note0.txt note1.txt",
      detailRest: "wc -l note0.txt",
      sentence: true,
    });
  });

  it("reads thinking under the sentence, however many rows it wraps to", () => {
    const out = extractActivity([
      "",
      "  Searching the transcript for the line",
      "  ⎿  I am looking for a generator that asks for a short description.",
      "     I also found a classifier that drops late summaries, so I will",
      "     look for the status it mentions.",
      "",
      "· Gitifying… (4m 6s · 5.2k tokens)",
    ]);
    expect(out?.summary).toBe("Searching the transcript for the line");
    expect(out?.detail).toContain("I am looking for a generator");
  });

  it("leaves a finished row alone: it keeps its dot", () => {
    expect(extractActivity(frame("●"))).toBeNull();
    expect(
      extractActivity(["", "● Stop Task", "  ⎿  git status · stopped", "", "✻ Gitifying… (4m 6s · 5.2k tokens)"]),
    ).toBeNull();
  });

  it("leaves prose alone: wrapped text, no spinner, a tip only", () => {
    expect(
      extractActivity(["● A note that wraps over", "  two rows of the screen", "  ⎿  output", "", "✻ Gitifying… (4s · 5 tokens)"]),
    ).toBeNull();
    expect(extractActivity(["", "  A sentence", "  ⎿  output"])).toBeNull();
    expect(extractActivity(["", "  Gitifying", "  ⎿  Tip: Run /help", "", "✻ Gitifying… (4s · 5 tokens)"])).toBeNull();
    expect(extractActivity(["", "  A sentence", "some other row", "  ⎿  output", "", "✻ Gitifying… (4s · 5 tokens)"])).toBeNull();
  });

  it("leaves a running tool's own row alone, on the dot's dark frame too (B389)", () => {
    expect(extractActivity(["", "  Bash(sleep 4)", "  ⎿  Running…", "", "✻ Gitifying… (4s · 5 tokens)"])).toBeNull();
    expect(extractActivity(["", "  Read a file", "  ⎿  Running…", "", "✻ Gitifying… (4s · 5 tokens)"])).toBeNull();
  });

  it("the counter wins, as before", () => {
    const out = extractActivity(["", "● Thinking for 37s, running 5 shell commands…", "  ⎿  $ git status", "", "✻ Gitifying… (37s · 5 tokens)"]);
    expect(out).toEqual({ summary: "Thinking for 37s, running 5 shell commands", detail: "$ git status" });
  });
});

describe("B463 mergeStatusFrame: the dot blinks", () => {
  const dark = extractStatusFromLines(frame(" "));
  const lit = extractStatusFromLines(frame("●"));

  it("holds the sentence across a lit frame, then lets it go", () => {
    const a = mergeStatusFrame(null, dark, 1000);
    expect(a?.activity).toBe("Concatenate notes in order and verify line counts");
    expect(lit?.activity).toBeNull();
    const b = mergeStatusFrame(a, lit, 1500);
    expect(b?.activity).toBe(a?.activity);
    expect(b?.activityDetail).toBe("$ cat note0.txt note1.txt");
    expect(mergeStatusFrame(b, lit, 1000 + ACTION_HOLD_MS + 1)?.activity).toBeNull();
  });

  it("a counter is not held, a new frame replaces a sentence, an idle screen clears it", () => {
    const counter: PtyStatus = { verb: "Gitifying", detail: "4s", activity: "Thinking for 4s", activityDetail: null };
    const a = mergeStatusFrame(null, counter, 1000);
    expect(mergeStatusFrame(a, lit, 1100)?.activity).toBeNull();
    const held = mergeStatusFrame(null, dark, 1000);
    expect(mergeStatusFrame(held, counter, 1100)?.activity).toBe("Thinking for 4s");
    expect(mergeStatusFrame(held, null, 1100)).toBeNull();
  });
});

// B466 (report 2026-11-07-0923, clip): "Reading § 1 ..." went on and off with the dot: a sentence that
// starts like the counter and holds a digit was taken for it, and a counter is not held.
describe("B466 a sentence worded like the counter", () => {
  const worded = (dot: string) => [
    "  Ran 5 shell commands",
    "",
    `${dot} Reading § 1 the whole and § 5 the talk module and § 6`,
    "  ⎿  $ sed -n 21,32p notes.md",
    "",
    "✻ Gitifying… (1m 2s · ↓ 2.0k tokens)",
  ];
  const dark = extractStatusFromLines(worded(" "));
  const lit = extractStatusFromLines(worded("●"));

  it("holds across the dot's lit frames", () => {
    const a = mergeStatusFrame(null, dark, 1000);
    expect(a?.activity).toBe("Reading § 1 the whole and § 5 the talk module and § 6");
    const b = mergeStatusFrame(a, lit, 1500);
    expect(b?.activity).toBe(a?.activity);
    expect(b?.activityDetail).toBe("$ sed -n 21,32p notes.md");
    const c = mergeStatusFrame(b, dark, 2000);
    expect(mergeStatusFrame(c, lit, 2500)?.activity).toBe(a?.activity);
  });

  it("stays a sentence while held, so the row keeps its weight", () => {
    const b = mergeStatusFrame(mergeStatusFrame(null, dark, 1000), lit, 1500);
    expect(b?.activitySentence).toBe(true);
  });

  it("the counter itself is still not one", () => {
    const counter = extractStatusFromLines(["", "● Reading 2 files…", "  ⎿  $ cat a.txt", "", "✻ Gitifying… (4s · 5 tokens)"]);
    expect(counter?.activity).toBe("Reading 2 files");
    expect(counter?.activitySentence).toBeFalsy();
    const a = mergeStatusFrame(null, counter, 1000);
    expect(mergeStatusFrame(a, lit, 1100)?.activity).toBeNull();
  });
});

// B470 (the maintainer's pick 2026-11-07, "a preview on click"): only the detail's first row was read, so opening it
// would have shown nothing more. The rest of what Claude Code draws is read too, its key hint left out.
describe("B470 the detail's other rows", () => {
  const wrapped = (dot: string) => [
    "",
    `${dot} Checking the changed areas`,
    "  ⎿  $ cd /mock/alpha; sed -n 1,14p CHANGELOG.md | cut -c1-200; pnpm check 2>&1 | tail",
    "     -12 | cut -c1-170; ls shots | grep -E 'one|two' | head (29s · 15 lines)",
    "     (ctrl+b to run in background)",
    "",
    "✻ Gitifying… (8m 57s · ↓ 30.0k tokens)",
  ];

  it("keeps the first row as the detail and the others beside it, without the key hint", () => {
    const s = extractStatusFromLines(wrapped(" "));
    expect(s?.activityDetail).toBe("$ cd /mock/alpha; sed -n 1,14p CHANGELOG.md | cut -c1-200; pnpm check 2>&1 | tail");
    expect(s?.activityDetailRest).toBe("-12 | cut -c1-170; ls shots | grep -E 'one|two' | head (29s · 15 lines)");
  });

  it("is held with the sentence across the dot's lit frames", () => {
    const a = mergeStatusFrame(null, extractStatusFromLines(wrapped(" ")), 1000);
    const b = mergeStatusFrame(a, extractStatusFromLines(wrapped("●")), 1500);
    expect(b?.activityDetailRest).toBe(a?.activityDetailRest);
  });

  it("a one-row detail has no rest", () => {
    expect(extractStatusFromLines(["", "  A sentence", "  ⎿  $ ls", "", "✻ Gitifying… (4s · 5 tokens)"])?.activityDetailRest ?? null).toBeNull();
  });
});
