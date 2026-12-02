// B125 - Claude Code's one-key rating ("How is Claude doing this session?"), answerable from the
// pane. One quiet row above the composer: the question and its choices as small buttons; a click
// sends that one key, exactly what pressing it in the terminal does. The session keeps working
// meanwhile, so this is not a question card and it never blocks the composer.

import type { SessionSurvey, SurveyChoice } from "@/lib/pty-survey";

export function SessionSurveyRow({ survey, onAnswer }: { survey: SessionSurvey; onAnswer: (choice: SurveyChoice) => void }) {
  return (
    <div
      data-testid="session-survey"
      role="group"
      aria-label={survey.question}
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 6,
        margin: "4px 0",
        padding: "4px 10px",
        fontSize: 12,
        color: "var(--fg-muted)",
        border: "1px solid var(--border)",
        borderRadius: 8,
        background: "var(--bg-elevated)",
      }}
    >
      <span style={{ marginRight: 4, color: "var(--fg-secondary, var(--fg-primary))" }}>{survey.question}</span>
      {survey.choices.map((c) => (
        <button
          key={c.key}
          type="button"
          className="btn-ghost"
          data-testid={`session-survey-${c.key}`}
          title={c.keys ? `Answer with ${c.keys.map((k) => (k === "\t" ? "Tab" : k)).join(" then ")}, as in the terminal` : `Answer with ${c.key}, as in the terminal`}
          onClick={() => onAnswer(c)}
          style={{ fontSize: 12, padding: "1px 8px" }}
        >
          {c.label}
        </button>
      ))}
    </div>
  );
}
