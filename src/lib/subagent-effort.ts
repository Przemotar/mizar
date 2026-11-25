// L12 point 1 (owner, s844 20:10 + his 20:35 re-diagnosis) — the subagent strip's EFFORT column.
//
// What he saw: `Opus 5 ? inh` on both worker rows, nine minutes into the run, and stayed. Two
// defects in one column, and only one of them is a bug:
//
//   (a) the `?` never resolved. That pane was a RESUME, and a resume deliberately deletes the
//       model/effort overrides (`tabsStore` s811 rule) so Claude Code restores the session's own
//       settings. `StreamView` fed the strip `tab.overrides.effort` — which a resumed tab does not
//       have — so the honest answer really was "unknown". The gap was that nobody ASKED the
//       transcript, which carries `effort` on every assistant record (measured, CC 2.1.273).
//   (b) `? inh` is unreadable. An abbreviation whose expansion lives in a tooltip he has to hover
//       is not a label. The column says words now: `effort: medium (inherited)` / `effort: unknown`.
//
// Pure, so every state is one line of test — including the one the owner photographed.

export interface EffortColumn {
  /** What the column prints. Never `?`, never a bare `inh`. */
  text: string;
  /** The tooltip: where the value came from, or why there is none. */
  title: string;
  /** False when nothing on the machine reported an effort for this row. */
  known: boolean;
}

/** Where a pane's effort came from — the tooltip has to be able to say. */
export type PaneEffortSource = "override" | "resumed-transcript" | null | undefined;

const clean = (v: string | null | undefined): string | null => {
  const s = (v ?? "").trim();
  return s ? s : null;
};

/**
 * @param own        the subagent's OWN effort, from its own transcript (`subagent_usage`).
 * @param pane       the pane's effort — what a subagent inherits (the Agent tool carries none).
 * @param paneSource how the pane knows its effort: the operator's override, or the effort read
 *                   back from the resumed session's transcript.
 */
export function effortColumn(
  own: string | null | undefined,
  pane: string | null | undefined,
  paneSource: PaneEffortSource = null,
  definition: string | null | undefined = null,
  dispatched: string | null | undefined = null,
): EffortColumn {
  const mine = clean(own);
  if (mine) {
    return {
      text: `effort: ${mine}`,
      title: `Reasoning effort ${mine}, read from this subagent's own transcript.`,
      known: true,
    };
  }
  // B95 (CC 2.1.292): the Agent call itself can name an effort; Claude Code runs the child at it.
  const asked = clean(dispatched);
  if (asked) {
    return {
      text: `effort: ${asked} (asked)`,
      title: `Reasoning effort ${asked}, asked for by the Agent call that started this subagent - not yet confirmed by a turn in its own transcript.`,
      known: true,
    };
  }
  // T1873 item 5: before its first call, what the agent's definition file declares.
  const declared = clean(definition);
  if (declared) {
    return {
      text: `effort: ${declared} (declared)`,
      title:
        `Reasoning effort ${declared}, declared by this agent's definition file (effort: frontmatter) - ` +
        `not yet confirmed by a call in its own transcript.`,
      known: true,
    };
  }
  const inherited = clean(pane);
  if (inherited) {
    const from =
      paneSource === "resumed-transcript"
        ? "read back from the resumed session's own transcript"
        : "the pane's setting";
    return {
      text: `effort: ${inherited} (inherited)`,
      title:
        `Reasoning effort ${inherited}, inherited from the pane (${from}) — the Agent call named no effort, ` +
        `and this subagent has written no assistant turn of its own yet.`,
      known: true,
    };
  }
  return {
    text: "effort: unknown",
    title:
      "No source reported an effort for this row: the subagent has written no assistant turn yet " +
      "and the pane has no effort of its own (a resumed pane inherits Claude Code's restored " +
      "settings, which it only learns from the transcript). Unknown is not a default.",
    known: false,
  };
}
