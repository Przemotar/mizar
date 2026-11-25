// B493 (13): a replayed AskUserQuestion card showed "no answer" on every question, because the
// answers live outside the tool_result block the history carries: in the line's `toolUseResult`
// (`answers`, question text -> answer, and `annotations`, his notes; forwarded by the Rust reader as
// `tool_answers` / `tool_annotations`) and, in words, in the result text Claude Code writes for the
// model:
//
//   User has answered your questions: "<question>"="<answer>", "<question 2>"="<answer 2>". You can
//   now continue with the user's answers in mind.
//
// An answer may be followed by more about it before the next pair (`"Q1"="A1" user notes: …,
// "Q2"="A2"`, `… selected preview: …`). The text is read only when the record carries no map (a copy
// without `toolUseResult`). It is cut by the questions the card asked (known from its input), not by
// a quote grammar: neither a question nor an answer is escaped. A cut that still holds another pair
// is not trusted - that question is left unanswered rather than given the wrong answer.

const TAIL = '". You can now continue';
/** `" user notes: …`, `" selected preview: …` - words about the answer after its closing quote. */
const AFTER_ANSWER = /"\s+[a-z][a-z ]{0,30}:/g;

/** The answers of one question card, keyed by question text; questions with no answer are absent. */
export function answersFromResultText(text: string, questions: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  if (!text || !/answered your question/i.test(text)) return out;
  for (const q of questions) {
    if (!q) continue;
    const key = `"${q}"="`;
    const at = text.indexOf(key);
    if (at < 0) continue;
    const start = at + key.length;
    let end = -1;
    const take = (i: number) => {
      if (i >= start && (end < 0 || i < end)) end = i;
    };
    for (const other of questions) {
      if (!other || other === q) continue;
      take(text.indexOf(`", "${other}"="`, start));
    }
    take(text.indexOf(TAIL, start));
    AFTER_ANSWER.lastIndex = start;
    const note = AFTER_ANSWER.exec(text);
    if (note) take(note.index);
    if (end < 0) end = text.lastIndexOf('"');
    if (end < start) continue;
    const answer = text.slice(start, end);
    // A cut that swallowed another pair (`"x"="y"`) is a boundary this reader did not find.
    if (!answer.trim() || answer.includes('"="')) continue;
    out[q] = answer;
  }
  return out;
}

const record = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** The `meta` a replayed AskUserQuestion result gets, as the live path carries `toolUseResult`. */
export function replayedAuqMeta(
  input: Record<string, unknown>,
  toolAnswers: unknown,
  content: unknown,
  toolAnnotations?: unknown,
): { answers: Record<string, unknown>; annotations?: Record<string, unknown> } | undefined {
  const map = record(toolAnswers);
  if (map) {
    const annotations = record(toolAnnotations);
    return annotations ? { answers: map, annotations } : { answers: map };
  }
  const questions = Array.isArray(input.questions)
    ? (input.questions as Array<{ question?: unknown }>).map((q) => (typeof q?.question === "string" ? q.question : ""))
    : [];
  const text = typeof content === "string" ? content : "";
  const answers = answersFromResultText(text, questions);
  return Object.keys(answers).length > 0 ? { answers } : undefined;
}
