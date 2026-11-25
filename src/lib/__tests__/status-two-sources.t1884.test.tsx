// @vitest-environment jsdom
//
// T1884 (owner s851 11:57, MacBook): the working-status line blinked between Claude Code's spinner
// verb ("Sketching…") and the running tool's description ("Running full check and full e2e suite"),
// with "[STREAMING]" next to it. MEASURED here: "[STREAMING]" is in no launcher source and in no
// commit of its history, so it is text from Claude Code's own screen, mirrored verbatim. The screen
// shapes below are reconstructed from the maintainer's report (the Mac capture was not reachable): one spinner
// line whose text alternates between a verb and a sentence, a state tag in brackets.

import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { extractStatusFromLines, mergeStatusFrame, type PtyStatus } from "@/lib/pty-activity";
import { SpinnerRow } from "@/components/claude/SpinnerRow";

afterEach(cleanup);

const VERB = ["", "✻ Sketching… (1m 12s · ↓ 3.1k tokens · esc to interrupt)", ""];
const ACTION = ["", "✻ Running full check and full e2e suite… [STREAMING] (1m 13s · ↓ 3.1k tokens · esc to interrupt)", ""];
const ACTION_BARE = ["", "✻ Running full check and full e2e suite… [STREAMING]", ""];

function feed(frames: string[][], t0 = 1_000): PtyStatus | null {
  let s: PtyStatus | null = null;
  frames.forEach((f, i) => {
    s = mergeStatusFrame(s, extractStatusFromLines(f), t0 + i * 500);
  });
  return s;
}

describe("T1884 - two sources, two lines, no flip-flop", () => {
  it("frames alternating verb / action keep BOTH lines stable", () => {
    const seen = new Set<string>();
    let s: PtyStatus | null = null;
    [VERB, ACTION, VERB, ACTION_BARE, VERB, ACTION].forEach((f, i) => {
      s = mergeStatusFrame(s, extractStatusFromLines(f), 1_000 + i * 500);
      if (i >= 1) seen.add(`${s?.verb}|${s?.action}`);
    });
    expect([...seen]).toEqual(["Sketching|Running full check and full e2e suite"]);
  });

  it("no state tag reaches the row; it is kept, labelled, for the tooltip", () => {
    const s = feed([VERB, ACTION])!;
    expect(s.tags).toEqual(["STREAMING"]);
    render(<SpinnerRow startedAt={Date.now()} liveVerb={s.verb ?? undefined} liveAction={s.action ?? undefined} liveActivity={s.detail} liveTags={s.tags} />);
    const row = screen.getByTestId("spinner-row");
    expect(row.textContent).not.toContain("STREAMING");
    expect(screen.getByTestId("spinner-action").textContent).toBe("Running full check and full e2e suite");
    expect(row.textContent).toContain("Sketching…");
    expect(row.getAttribute("title")).toContain("Claude Code state: STREAMING");
  });

  it("the action line goes when the tool stops showing it; a lone phrase still reads as the verb", () => {
    const s = feed([VERB, ACTION, VERB, VERB, VERB, VERB, VERB, VERB, VERB, VERB, VERB, VERB]);
    expect(s?.action ?? null).toBeNull();
    expect(s?.verb).toBe("Sketching");
    const hooks = feed([["", "✶ Running stop hooks…", ""]]);
    expect(hooks?.verb).toBe("Running stop hooks");
    expect(hooks?.action ?? null).toBeNull();
  });
});
