// B125 (owner report 2026-10-12 09:34: "we have no handling of Claude's question about how it is
// doing"). Claude Code now and then asks for a rating under the conversation, while it keeps
// working:
//
//   ● How is Claude doing this session? (optional)
//     1: Bad    2: Fine    3: Good    0: Dismiss
//
// One key answers it - no Enter. The pane mirrored the two rows as a live reply ("How is Claude
// doing this session? (optional) 1: Bad 2: Fine 3: Good 0: Dismiss" in bold) with no way to answer
// but the raw terminal. Read by its SHAPE, not its wording: a bullet row followed by a row made
// only of `<digit>: <label>` items that include `0: Dismiss`, so a follow-up question drawn the same
// way is covered too. It is not a menu (no caret, no footer, the session is not waiting on it).

export interface SurveyChoice {
  key: string;
  label: string;
}

export interface SessionSurvey {
  question: string;
  choices: SurveyChoice[];
}

const BULLET_RE = /^[●⏺]\s+(\S.*)$/;
const ITEM_RE = /(\d):\s+(\S+(?: \S+)*?)(?=\s{2,}\d:|\s*$)/g;

/** The choices of a `1: Bad    2: Fine    0: Dismiss` row, or null when the row is anything else. */
export function parseChoiceRow(row: string): SurveyChoice[] | null {
  const trimmed = row.trim();
  if (!/^\d:\s/.test(trimmed)) return null;
  const choices: SurveyChoice[] = [];
  let consumed = "";
  for (const m of trimmed.matchAll(ITEM_RE)) {
    choices.push({ key: m[1]!, label: m[2]! });
    consumed += m[0];
  }
  // Every character of the row must belong to an item - prose with a "1: " in it is not a row.
  if (consumed.replace(/\s+/g, "") !== trimmed.replace(/\s+/g, "")) return null;
  if (choices.length < 2 || !choices.some((c) => c.key === "0" && /^dismiss$/i.test(c.label))) return null;
  return choices;
}

/** The rating Claude Code shows under the conversation, or null. Only the bottom-most one counts. */
export function parseSessionSurvey(lines: string[]): SessionSurvey | null {
  for (let i = lines.length - 1; i > 0; i--) {
    const choices = parseChoiceRow(lines[i] ?? "");
    if (!choices) continue;
    const head = BULLET_RE.exec((lines[i - 1] ?? "").trimEnd());
    if (!head) return null;
    return { question: head[1]!.trim(), choices };
  }
  return null;
}
