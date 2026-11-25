import { describe, it, expect } from "vitest";
import { extractStatus, extractVerb, extractStatusFromLines, extractBareStatus, extractActivity, extractComposerText, isInputPlaceholder } from "./pty-activity";

describe("extractStatus (detail — T617 M2 live status from xterm.js buffer line)", () => {
  it("pulls a clean spinner status detail", () => {
    expect(
      extractStatus("✶ Deciphering… (44s · ↓ 2.3k tokens · thinking more with xhigh effort)"),
    ).toBe("44s · ↓ 2.3k tokens · thinking more with xhigh effort");
    expect(extractStatus("✻ Garnishing… (5s · ↑234 ↓89 · esc to interrupt)")).toBe(
      "5s · ↑234 ↓89 · esc to interrupt",
    );
  });

  it("handles minute/hour time past 60s (the GUI-freeze-at-60s bug, s256)", () => {
    expect(
      extractStatus("✻ Wrangling… (1m 18s · ↓ 3.2k tokens · thinking with xhigh effort)"),
    ).toBe("1m 18s · ↓ 3.2k tokens · thinking with xhigh effort");
    expect(extractStatus("✻ Churning… (166s · ↓ 5k tokens · esc to interrupt)")).toBe(
      "166s · ↓ 5k tokens · esc to interrupt",
    );
    expect(extractStatus("✻ Baking… (1h 2m 3s · thinking with xhigh effort)")).toBe(
      "1h 2m 3s · thinking with xhigh effort",
    );
  });

  it("takes the LAST clean frame, ignores concatenated/garbled spans", () => {
    const garbled =
      "✻ Misting… (10s · thinking with xhigh effort ✻ Misting… (12s · thinking with xhigh effort)";
    expect(extractStatus(garbled)).toBe("12s · thinking with xhigh effort");
  });

  it("ignores non-status parentheticals + empty", () => {
    expect(extractStatus("Searching for 1 pattern (ctrl+o to expand)")).toBeNull();
    expect(extractStatus("Bash(git pull origin master)")).toBeNull();
    expect(extractStatus("no parens here")).toBeNull();
    expect(extractStatus("")).toBeNull();
  });
});

describe("extractVerb (claude's real spinner verb)", () => {
  it("pulls the verb before the status paren", () => {
    expect(extractVerb("✻ Hatching… (21s · still thinking with xhigh effort)")).toBe("Hatching");
    expect(extractVerb("✶ Deciphering… (44s · ↓ 2.3k tokens)")).toBe("Deciphering");
    expect(extractVerb("✻ Scampering (2m 20s · esc to interrupt)")).toBe("Scampering");
  });
  it("keeps a verb with an accented letter whole (B242: \"Flambéing\" read as \"ing\")", () => {
    expect(extractVerb("✻ Flambéing… (15s · ↓ 833 tokens · thinking with high effort)")).toBe("Flambéing");
    expect(extractVerb("✶ Sautéing… (3s · esc to interrupt)")).toBe("Sautéing");
    expect(extractBareStatus("✻ Flambéing…")).toBe("Flambéing");
  });
  it("returns null when there is no leading verb", () => {
    expect(extractVerb("(21s · esc to interrupt)")).toBeNull();
    expect(extractVerb("no parens here")).toBeNull();
  });
});

describe("extractBareStatus (verb-only spinner phrase, no (Ns·…) detail — KNOWN_ISSUE #3)", () => {
  it("pulls a bare active-spinner phrase (hook / finalize / post-turn states)", () => {
    expect(extractBareStatus("✶ Running stop hooks…")).toBe("Running stop hooks");
    expect(extractBareStatus("✻ Finalizing…")).toBe("Finalizing");
    expect(extractBareStatus("✽ Compacting conversation…")).toBe("Compacting conversation");
    expect(extractBareStatus("✻ Deciphering...")).toBe("Deciphering"); // ASCII ellipsis variant
  });
  it("does NOT match rendered message text or input-box chrome (no spinner glyph)", () => {
    expect(extractBareStatus("Running the tests now…")).toBeNull(); // starts with a letter, no glyph
    expect(extractBareStatus("│ > Try \"edit a file\"…")).toBeNull(); // box-drawing glyph, not Dingbats
    expect(extractBareStatus("╭─────────────╮")).toBeNull();
    expect(extractBareStatus("  ? for shortcuts")).toBeNull();
    expect(extractBareStatus("")).toBeNull();
  });
  it("requires a Capitalized phrase (claude verbs are Capitalized) — lowercase after glyph is rejected", () => {
    expect(extractBareStatus("✻ running stop hooks…")).toBeNull();
  });
  it("requires an actual phrase — a bare glyph + ellipsis alone yields null", () => {
    expect(extractBareStatus("✻ …")).toBeNull();
    expect(extractBareStatus("✻…")).toBeNull();
  });
  it("accepts apostrophes/hyphens inside the verb phrase", () => {
    expect(extractBareStatus("✶ Re-ticulating…")).toBe("Re-ticulating");
  });
});

describe("extractStatusFromLines (verb + detail, bottom-up)", () => {
  it("returns claude's real verb + detail", () => {
    expect(
      extractStatusFromLines(["some content", "✻ Brewing… (7s · ↓ 1 tokens)", "   "]),
    ).toEqual({ verb: "Brewing", detail: "7s · ↓ 1 tokens", activity: null, activityDetail: null, tip: null });
  });
  it("prefers the full (Ns·…) detail over a bare phrase when both are on screen", () => {
    expect(
      extractStatusFromLines(["✻ Pondering…", "✻ Brewing… (7s · ↓ 1 tokens)"]),
    ).toEqual({ verb: "Brewing", detail: "7s · ↓ 1 tokens", activity: null, activityDetail: null, tip: null });
  });
  it("falls back to the bare phrase when no (Ns·…) detail is present (no blank SpinnerRow)", () => {
    expect(
      extractStatusFromLines(["some content", "✶ Running stop hooks…", "  ? for shortcuts"]),
    ).toEqual({ verb: "Running stop hooks", detail: "", activity: null, activityDetail: null, tip: null });
  });
  it("returns null when no status line present", () => {
    expect(extractStatusFromLines(["nothing", "here"])).toBeNull();
  });
});

describe("extractActivity — the live block we were not reading (s804)", () => {
  // Both fixtures are VERBATIM from live screenshots taken during a real beta2 turn,
  // 2026-07-31. The launcher showed only "Discombobulating… (18s · ↓ 362 tokens)" while the
  // terminal two inches below carried the sentence the operator actually wanted.
  it("reads the summary and the command running under it", () => {
    const out = extractActivity([
      "❯ Hi",
      "Thinking for 8s, reading 2 files, running 2 shell commands · 8s…",
      " └ $ sed -n '1,50p' ab_tests/index.md && echo \"=== MAILBOX ===\"",
      "",
    ]);
    expect(out?.summary).toBe("Thinking for 8s, reading 2 files, running 2 shell commands");
    expect(out?.detail).toBe("$ sed -n '1,50p' ab_tests/index.md && echo \"=== MAILBOX ===\"");
  });

  it("reads the live THINKING text when that is what is under the summary", () => {
    const out = extractActivity([
      "Thinking for 39s, reading 6 files…",
      " └ The T2 blocker is resolved—the user chose to keep the code unchanged.",
    ]);
    expect(out?.summary).toBe("Thinking for 39s, reading 6 files");
    expect(out?.detail).toBe("The T2 blocker is resolved—the user chose to keep the code unchanged.");
  });

  it("returns null on an idle screen, so a finished turn cannot leave a stale activity", () => {
    expect(extractActivity(["❯ ", "  ctx: 9% | 5h: 20% | opus-5", ""])).toBeNull();
    // Prose that merely mentions thinking must not be reported as live state.
    expect(extractActivity(["I was thinking for a while about the design."])).toBeNull();
  });

  it("tolerates a summary with no continuation line", () => {
    const out = extractActivity(["Thinking for 3s…"]);
    expect(out?.summary).toBe("Thinking for 3s");
    expect(out?.detail).toBeNull();
  });
});

describe("extractActivity — BYTE-level fixtures from a real PTY capture (s804)", () => {
  // These lines are copied out of ~/.claude-launcher/captures, not read off a screenshot. The
  // first version of this parser was written from screenshots and shipped BROKEN: the real line
  // begins with a `●` the eye skips, and the continuation uses `⎿` (U+23BF), not `└`. It matched
  // nothing in the live app while every screenshot-derived test passed.
  it("matches the line as Claude Code actually writes it, bullet and all", () => {
    const out = extractActivity([
      "● Ready - loading the session.",
      "",
      "● Thinking for 6s, searching for 1 pattern, reading 3 files, listing 1 directory, running 5 shell commands · 52s…",
      "  ⎿  notes\\plan-2026-07-31.md (51s)",
      "     (ctrl+b to run in background)",
    ]);
    expect(out?.summary).toBe(
      "Thinking for 6s, searching for 1 pattern, reading 3 files, listing 1 directory, running 5 shell commands",
    );
    expect(out?.detail).toBe("notes\\plan-2026-07-31.md (51s)");
  });

  it("s846 (CC 2.1.276): the spinner row drawn under the summary is NOT the detail", () => {
    // Owner's screenshot 2026-09-18 11:13: the pane printed "Whisking" twice - once as the verb, once
    // as this "detail". The row is the status line's own; the detail loop has to stop at it.
    const out = extractActivity([
      "● Thinking for 5s, searching for 1 pattern, running 1 shell command",
      "  ✳ Whisking… (14s · ↓ 695 tokens)",
    ]);
    expect(out?.summary).toBe("Thinking for 5s, searching for 1 pattern, running 1 shell command");
    expect(out?.detail).toBeNull();
  });

  it("still matches when there is no leading glyph", () => {
    const out = extractActivity(["Thinking for 39s, reading 6 files…"]);
    expect(out?.summary).toBe("Thinking for 39s, reading 6 files");
  });

  it("does not treat a bulleted prose line as live activity", () => {
    expect(extractActivity(["● I was thinking for a while about the design."])).toBeNull();
  });
});

describe("extractActivity — the OTHER live shapes (s804, second correction)", () => {
  // PROVENANCE, stated because it matters: the `Thinking for …` fixtures above are byte-level
  // (captured PTY). These are read off the operator's terminal screenshots, so the WORDS are
  // trusted and the invisible decoration is not — which is exactly why the matcher strips any
  // leading non-alphanumerics instead of pinning a specific glyph.
  it("matches a plain activity line, not just the Thinking-for summary", () => {
    const out = extractActivity([
      "● Reading 1 file…",
      "  └ C:\\Repo\\projects\\mailbox\\beta2\\inbox\\2026-07-24-note.md",
    ]);
    expect(out?.summary).toBe("Reading 1 file");
    expect(out?.detail).toBe("C:\\Repo\\projects\\mailbox\\beta2\\inbox\\2026-07-24-note.md");
  });

  it("covers the rest of the vocabulary seen on screen", () => {
    expect(extractActivity(["● Searching for 2 patterns…"])?.summary).toBe("Searching for 2 patterns");
    expect(extractActivity(["● Running 3 shell commands…"])?.summary).toBe("Running 3 shell commands");
  });

  it("does NOT match the model's own prose, which ends with a full stop", () => {
    // Verbatim from the same screen: an intermediate message that begins with the same bullet.
    expect(extractActivity(["● Reading the boot file. Brief in a moment."])).toBeNull();
    expect(extractActivity(["● Reading the handoff was useful."])).toBeNull();
  });
});

describe("extractComposerText (s813)", () => {
  const RULE = "─".repeat(120);
  it("reads the composer between two rules (real captured shape, 2026-07-31)", () => {
    const lines = ["", RULE, "❯ /compact I am on the next day", RULE, "  ctx: 25% | 5h: 13% →3:08"];
    expect(extractComposerText(lines)).toBe("/compact I am on the next day");
  });
  it("returns empty string for a present-but-empty composer", () => {
    const lines = [RULE, "❯", RULE, "  ctx: 25% | 5h: 13%"];
    expect(extractComposerText(lines)).toBe("");
  });
  it("joins a multi-line composer", () => {
    const lines = [RULE, "❯ pierwsza linia", "druga linia", RULE, "  ctx: 25%"];
    expect(extractComposerText(lines)).toBe("pierwsza linia\ndruga linia");
  });
  it("returns null when the last rule-block is not a composer (menu screen)", () => {
    const lines = [RULE, "  1. Yes", "  2. No", RULE, "  ctx: 25%"];
    expect(extractComposerText(lines)).toBeNull();
  });
  it("returns null when no rule pair exists", () => {
    expect(extractComposerText(["just prose", "❯ not a composer"])).toBeNull();
  });

  // s825 F2 (audit shots 04, 15): CC 2.1.263 paints a hint into the empty composer; it was read
  // as unsent user text and raised the amber "needs you" banner on a freshly spawned pane.
  it("treats the rotating tip placeholder as an EMPTY composer", () => {
    const lines = [RULE, '❯ Try "fix lint errors"', RULE, "  ctx: 25%"];
    expect(extractComposerText(lines)).toBe("");
  });
  it("treats the `Message @name…` subagent placeholder as an EMPTY composer", () => {
    const lines = [RULE, "❯ Message @reviewer…", RULE, "  ctx: 25%"];
    expect(extractComposerText(lines)).toBe("");
  });
  it("treats the `Type / for commands` hint as an EMPTY composer", () => {
    const lines = [RULE, "❯ Type / for commands", RULE, "  ctx: 25%"];
    expect(extractComposerText(lines)).toBe("");
  });
  // s836 point 13 (owner, live 16:13): the bar fired every few seconds with claude code's own
  // input-box rule as its "text". Chrome is not text.
  it("treats a prompt row made of box-drawing dashes as an EMPTY composer", () => {
    const lines = [RULE, "❯ " + "─".repeat(80) + "…", RULE, "  ctx: 25%"];
    expect(extractComposerText(lines)).toBe("");
  });
  it("still reads real text from the prompt row", () => {
    const lines = [RULE, "> hello", RULE, "  ctx: 25%"];
    expect(extractComposerText(lines)).toBe("hello");
  });
  // Measured on a live PTY (CC 2.1.270, probe s836): the glyph is followed by U+00A0, not a space.
  it("reads a prompt row written with the measured U+00A0 separator", () => {
    const lines = [RULE, "❯ ZZPROBEZZ", RULE, "  ctx: 4%"];
    expect(extractComposerText(lines)).toBe("ZZPROBEZZ");
  });
  it("stops the continuation at a chrome row inside the box", () => {
    const lines = [RULE, "❯ pierwsza linia", "─".repeat(6), "druga linia", RULE, "  ctx: 25%"];
    expect(extractComposerText(lines)).toBe("pierwsza linia");
  });
  it("keeps a real typed line that merely starts like a hint", () => {
    const lines = [RULE, "❯ Try to fix the lint errors in src/lib", RULE, "  ctx: 25%"];
    expect(extractComposerText(lines)).toBe("Try to fix the lint errors in src/lib");
  });
});

describe("isInputPlaceholder (s825 F2)", () => {
  it("matches the three known CC placeholder shapes", () => {
    expect(isInputPlaceholder('Try "fix lint errors"')).toBe(true);
    expect(isInputPlaceholder("Message @reviewer…")).toBe(true);
    expect(isInputPlaceholder("Message @reviewer")).toBe(true);
    expect(isInputPlaceholder("Type / for commands")).toBe(true);
    expect(isInputPlaceholder("Type @ for files")).toBe(true);
  });
  it("rejects real user input and the empty composer", () => {
    expect(isInputPlaceholder("")).toBe(false);
    expect(isInputPlaceholder("Try this instead")).toBe(false);
    expect(isInputPlaceholder("Message the team about the outage")).toBe(false);
    expect(isInputPlaceholder("/compact keep the plan")).toBe(false);
  });
});
