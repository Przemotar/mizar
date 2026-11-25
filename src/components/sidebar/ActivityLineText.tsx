// B437 - the activity line's words (lib/activity-line.ts), drawn the same in a sidebar row and in a
// dock chip: a muted lead ("Allow?", "2 subagents ·", "✓" in the ok tone), the tool in bold mono,
// then its argument (mono) or the question (body face). One line, ended by a CSS ellipsis. The words
// swap in place with no fade (review 2026-11-02: no opacity animation per tool call - the open
// compositor re-layering class, B450/B451); the same elements are kept across changes.

import type { ActivityLine } from "@/lib/activity-line";
import { activityText } from "@/lib/activity-line";

export function ActivityLineText({ line, className, testId }: { line: ActivityLine; className?: string; testId?: string }) {
  const words = activityText(line);
  return (
    <span className={`lc-act${className ? ` ${className}` : ""}`} data-testid={testId} data-kind={line.textKind} title={words}>
      {line.lead && (
        <span className="lc-act-lead" data-tone={line.leadTone}>
          {line.lead}
        </span>
      )}
      {line.tool && (
        <span className="lc-act-tool">
          {line.tool}
        </span>
      )}
      {line.text && (
        <span className={`lc-act-text is-${line.textKind}`}>
          {line.text}
        </span>
      )}
    </span>
  );
}
