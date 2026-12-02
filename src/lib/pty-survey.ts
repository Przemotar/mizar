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
  /** B794: the keys to send, when more than its one key (`y Tab: Yes`: `y`, then a Tab of its own) */
  keys?: string[];
}

export interface SessionSurvey {
  question: string;
  choices: SurveyChoice[];
}

const BULLET_RE = /^[●⏺]\s+(\S.*)$/;
const ITEM_RE = /(\d):\s+(\S+(?: \S+)*?)(?=\s{2,}\d:|\s*$)/g;
/** B794 (2.1.334, from the binary's component): `y Tab: Yes   n: No  d: Don't ask again`. */
const LETTER_ITEM_RE = /([a-z])( Tab)?:\s+(\S+(?: \S+)*?)(?=\s{2,}[a-z](?: Tab)?:|\s*$)/g;
/** B794: the share question's link, on its own row between the question and its choices. */
const LINK_ROW_RE = /^\s*https?:\/\/\S+\s*$/;

/** The choices of a `1: Bad    2: Fine    0: Dismiss` row, or null when the row is anything else. */
export function parseChoiceRow(row: string): SurveyChoice[] | null {
  const trimmed = row.trim();
  if (/^[a-z](?: Tab)?:\s/.test(trimmed)) return parseLetterRow(trimmed);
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

/** B794: the share question's row - letter keys, every character an item, "Don't ask again" among them. */
function parseLetterRow(trimmed: string): SurveyChoice[] | null {
  const choices: SurveyChoice[] = [];
  let consumed = "";
  for (const m of trimmed.matchAll(LETTER_ITEM_RE)) {
    choices.push(m[2] ? { key: m[1]!, label: m[3]!, keys: [m[1]!, "\t"] } : { key: m[1]!, label: m[3]! });
    consumed += m[0];
  }
  if (consumed.replace(/\s+/g, "") !== trimmed.replace(/\s+/g, "")) return null;
  if (choices.length < 2 || !choices.some((c) => /^don['’]t ask again$/i.test(c.label))) return null;
  return choices;
}

/** The row with the question above choices row `i`: right above, or above the link row (B794). */
export function surveyQuestionRow(lines: readonly string[], i: number): number {
  return LINK_ROW_RE.test(lines[i - 1] ?? "") ? i - 2 : i - 1;
}

/** The rating Claude Code shows under the conversation, or null. Only the bottom-most one counts. */
export function parseSessionSurvey(lines: string[]): SessionSurvey | null {
  for (let i = lines.length - 1; i > 0; i--) {
    const choices = parseChoiceRow(lines[i] ?? "");
    if (!choices) continue;
    const head = BULLET_RE.exec((lines[surveyQuestionRow(lines, i)] ?? "").trimEnd());
    if (!head) return null;
    return { question: head[1]!.trim(), choices };
  }
  return null;
}

/** B794: the keys a choice sends - its own, or each of `keys` as a write of its own (Claude Code takes
 *  the share question's Tab only as a keypress by itself). */
export function surveyKeyPlan(choice: SurveyChoice): { keys: string; delayMs: number }[] {
  return (choice.keys ?? [choice.key]).map((k, i) => ({ keys: k, delayMs: i === 0 ? 0 : 150 }));
}
