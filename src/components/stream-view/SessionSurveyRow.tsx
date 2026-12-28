// Claude Code's one-key rating ("How is Claude doing this session?"): a click sends that key, as pressing it in the terminal
// does. The session goes on meanwhile, so it is no question card and never blocks the message box.
import type { SessionSurvey, SurveyChoice } from "@/lib/pty-survey";
import { Note, NoteButton } from "../ui/Note";

const keysOf = (c: SurveyChoice) => (c.keys ? c.keys.map((k) => (k === "\t" ? "Tab" : k)).join(" then ") : c.key);

export function SessionSurveyRow({ survey, onAnswer }: { survey: SessionSurvey; onAnswer: (choice: SurveyChoice) => void }) {
  return (
    <Note role="group" aria-label={survey.question} data-testid="session-survey" acts={survey.choices.map((c) => (
      <NoteButton key={c.key} data-testid={`session-survey-${c.key}`} title={`Answer with ${keysOf(c)}, as in the terminal`} onClick={() => onAnswer(c)}>{c.label}</NoteButton>
    ))}>
      {survey.question}
    </Note>
  );
}
