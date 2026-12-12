// s836 pt.1 (owner smoke) - the state AFTER an AskUserQuestion is answered.
//
// It used to fall to `GenericToolUI`, which printed a bare "Used AskUserQuestion" chip: the
// question the agent asked and the answer the operator gave both vanished from the conversation,
// even though the transcript carries them verbatim. Reading back a session, the most decision-
// dense moment in it was the one moment with no content.
//
// Shape, measured over 12 answered AskUserQuestion records in ~/.claude/projects/*/*.jsonl:
//   input           : { questions: [{ question, header, multiSelect, options: [{label, description}] }] }
//   toolUseResult   : { questions: [...], answers: { "<question text>": "<chosen label>" },
//                       annotations: {} }
//   multi-select    : the answer VALUE is one string with the chosen labels quoted and joined
//                     (measured: two quoted labels joined by a comma) - so it is
//                     printed as-is, never re-parsed into a guess.
// `annotations` was empty in all 12; it is rendered when non-empty rather than assumed absent.
//
// Rendered like the terminal: question, then the chosen answer under it in the success color.

//
// s837 point 1: the answered card is INLINE - one card per question, the question over the chosen
// answer, and an "options" button that opens the full option list with its descriptions (the
// waiting state without the controls). The card is never collected into an action group or an
// older turn's fold (`lib/inline-tools.ts`), which is what printed a bare "Used" row instead.

import { Check, Circle } from "lucide-react";
import { useContext, useState } from "react";
import { ExpandCaret } from "@/components/ui/icons";
import { ToolHeader } from "./ToolHeader";
import { MessageResponse } from "../MessageResponse";
import { FallbackToolUseErrorMessage } from "./FallbackToolUseErrorMessage";
import type { RawContentBlock } from "@/lib/claude-session";
import { QuestionWaitContext } from "@/components/conversation/pending-approval";

interface Props {
  input: Record<string, unknown>;
  result?: { content: string | unknown[]; isError: boolean; meta?: Record<string, unknown> };
  /** B856a: matched against the pane's QuestionWait (the question the screen answered). */
  toolUseId?: string;
}

export interface QuestionOption {
  label: string;
  description: string;
}

export interface AnsweredQuestion {
  question: string;
  header: string;
  answer: string | null;
  annotation: string | null;
  options: QuestionOption[];
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

// T1770 F1 (s846 10:44): the rejected-AskUserQuestion tool_result ("Chat about this") is CC's
// own tool-rejection text handed back to the model - not a launcher error. It used to fall through
// to `FallbackToolUseErrorMessage` and print as a red raw block; here it renders as one neutral
// line with the raw text behind a collapsed expander.
function contentText(content: string | unknown[] | undefined): string {
  return typeof content === "string"
    ? content
    : Array.isArray(content)
      ? (content as (RawContentBlock | null)[]).map((c) => (typeof c?.text === "string" ? c.text : "")).join("")
      : "";
}

export function isChatAboutThisRejection(content: string | unknown[] | undefined): boolean {
  const text = contentText(content);
  return (
    text.includes("The user doesn't want to proceed") ||
    text.includes("wants to clarify these questions")
  );
}

/** B42: "Chat about this" says the user wants to clarify; an Esc (or an Enter on the empty
 *  "Type something" field) is the same rejection without it. */
function isChatExit(content: string | unknown[] | undefined): boolean {
  return contentText(content).includes("wants to clarify these questions");
}

function ChatAboutThisNotice({ content }: { content: string | unknown[] }) {
  const [open, setOpen] = useState(false);
  const raw = typeof content === "string" ? content : JSON.stringify(content);
  // B42: chat vs declined. B250 A14 (QA run C11): leaving through "Chat about this" is a choice he
  // made, not an error - Claude Code words it "User declined to answer questions".
  const chat = isChatExit(content);
  return (
    <div data-testid="auq-chat-about-this" style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <div style={{ color: "var(--fg-secondary)", fontSize: 13 }}>
        {chat ? "Left the question to chat" : "You declined the question"}
      </div>
      {/* B585 (21): for a chat exit Claude Code's text only says the same again ("the user wants to
          clarify these questions"); a decline keeps it, it may carry the maintainer's words. */}
      {!chat && (
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        style={{
          alignSelf: "flex-start",
          fontSize: 12,
          color: "var(--fg-muted)",
          background: "transparent",
          border: "none",
          cursor: "pointer",
          padding: "2px 0",
        }}
      >
        <ExpandCaret expanded={open} /> {open ? "Collapse" : "Show details"}
      </button>
      )}
      {open && !chat && (
        <pre style={{ margin: 0, fontFamily: "var(--font-mono)", whiteSpace: "pre-wrap", fontSize: 12, color: "var(--fg-muted)" }}>
          {raw}
        </pre>
      )}
    </div>
  );
}

/** The options the agent offered, as they were offered. An option with no label is dropped -
 *  there is nothing truthful to print for it. */
function questionOptions(q: Record<string, unknown>): QuestionOption[] {
  if (!Array.isArray(q.options)) return [];
  return (q.options as unknown[])
    .map((o) => (o && typeof o === "object" ? (o as Record<string, unknown>) : {}))
    .map((o) => ({ label: str(o.label), description: str(o.description) }))
    .filter((o) => o.label);
}

/** Pair every asked question with its answer. The answers map is keyed by the question TEXT
 *  (measured), so a question with no entry is one the operator never got to - it stays visible with
 *  a null answer rather than being dropped. */
export function answeredQuestions(
  input: Record<string, unknown>,
  meta: Record<string, unknown> | undefined,
): AnsweredQuestion[] {
  const asked = Array.isArray(input.questions)
    ? (input.questions as Record<string, unknown>[])
    : Array.isArray(meta?.questions)
      ? (meta!.questions as Record<string, unknown>[])
      : [];
  const answers = (meta?.answers ?? {}) as Record<string, unknown>;
  const annotations = (meta?.annotations ?? {}) as Record<string, unknown>;
  return asked
    .filter((q) => q && typeof q === "object")
    .map((q) => {
      const question = str(q.question);
      const a = answers[question];
      const an = annotations[question];
      return {
        question,
        header: str(q.header),
        answer: typeof a === "string" && a.trim() ? a : null,
        annotation: typeof an === "string" && an.trim() ? an : null,
        options: questionOptions(q),
      };
    })
    .filter((q) => q.question || q.header);
}

export function AskUserQuestionToolUI({ input, result, toolUseId }: Props) {
  const rows = answeredQuestions(input, result?.meta);
  const wait = useContext(QuestionWaitContext);
  // B856a: answered on the screen, its tool_result not in the transcript yet (it lands at the turn's end).
  const answeredOnScreen = !result && !!wait && !!toolUseId && wait.answeredId === toolUseId;
  const status = !result ? (answeredOnScreen ? "success" : "running") : result.isError ? "error" : "success";
  // B856a: the waiting line points at the card below; with no card up it would point at nothing.
  const waiting = !result && !answeredOnScreen && (!wait || wait.cardUp);

  // T1759 / card L17 point 4 (owner's pick s845 10:08, design nr 1 of `auq-variants.html`):
  // ANSWERED, the call is not plumbing - it is his own words, and it renders as the Q&A card with
  // no tool header above it. Running or failed it still needs the header, because then the row is
  // about the CALL and its state.
  if (status === "success" && result && rows.length > 0) {
    return (
      <div data-testid="auq-answers" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {rows.map((r, i) => (
          <QuestionCard key={i} row={r} />
        ))}
      </div>
    );
  }

  const summary =
    rows.length === 0
      ? undefined
      : rows.length === 1
        ? rows[0]!.header || rows[0]!.question
        : `${rows.length} questions`;

  const isChatAboutThis = !!result && result.isError && isChatAboutThisRejection(result.content);
  // B250 A14: a question he left (chat or Esc) gets a neutral dot, never the error red.
  // B585 (21): a question left to chat says so once, in the record's line above; its card carries no
  // "moved to chat" chip (null = no chip).
  const missing = isChatAboutThis ? (isChatExit(result!.content) ? null : "declined") : "no answer";

  return (
    <div>
      <ToolHeader
        toolName="Question"
        summary={summary}
        status={isChatAboutThis ? "running" : status}
        animate={!isChatAboutThis}
      />
      {result && result.isError && isChatAboutThis && (
        <MessageResponse>
          <ChatAboutThisNotice content={result.content} />
        </MessageResponse>
      )}
      {result && result.isError && !isChatAboutThis && (
        <FallbackToolUseErrorMessage result={result.content as string} />
      )}
      {/* V1-b (s849, audit F8): while the question is OPEN it is answered in ONE place - the card
          where the composer was. Here it is one muted line, never a second copy of the question and
          never a check mark next to "no answer" before anything was answered. */}
      {waiting && rows.length > 0 && (
        <MessageResponse>
          <div data-testid="auq-waiting" style={{ color: "var(--fg-muted)", fontSize: 12 }}>
            Waiting for your answer - the question is in the card below the conversation.
          </div>
        </MessageResponse>
      )}
      {/* B856a: Claude Code says "Answered Claude's questions" as the card goes; the answers
          themselves come with the tool_result, which turns this into the Q&A card above. */}
      {answeredOnScreen && rows.length > 0 && (
        <MessageResponse>
          <div data-testid="auq-answered-pending" style={{ color: "var(--fg-muted)", fontSize: 12 }}>
            Answered
          </div>
        </MessageResponse>
      )}
      {!!result && rows.length > 0 && (
        <MessageResponse>
          <div data-testid="auq-answers" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {rows.map((r, i) => (
              <QuestionCard key={i} row={r} missing={missing} />
            ))}
          </div>
        </MessageResponse>
      )}
    </div>
  );
}

/**
 * THE Q&A CARD - design nr 1, the owner's pick (s845 10:08).
 *
 * Collapsed it is three lines: the eyebrow `QUESTION - <header>` with `N options - click` opposite,
 * the question in bold, and his answer as a green pill marked `you`. Clicking it opens every option
 * that was offered, each with its description, the chosen one highlighted; an answer he typed
 * himself (not one of the options) gets its own row, because it is not in the list.
 *
 * One card per question of a multi-question call - the list above maps over `rows`.
 */
function QuestionCard({ row, missing = "no answer" }: { row: AnsweredQuestion; missing?: string | null }) {
  const [open, setOpen] = useState(false);
  const typedAnswer = row.answer !== null && !row.options.some((o) => o.label === row.answer);
  return (
    <div
      data-testid="auq-question-card"
      style={{
        border: "1px solid var(--border)",
        borderLeft: "3px solid var(--border-strong)",
        borderRadius: 8,
        background: "var(--bg-surface)",
        overflow: "hidden",
      }}
    >
      <button
        type="button"
        data-testid="auq-card-header"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        style={{
          display: "block",
          width: "100%",
          padding: "8px 12px",
          background: "transparent",
          border: "none",
          cursor: row.options.length > 0 ? "pointer" : "default",
          textAlign: "left",
          fontFamily: "var(--font-body)",
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
          <span
            style={{
              textTransform: "uppercase",
              fontSize: 11,
              fontWeight: 590,
              letterSpacing: "0.06em",
              color: "var(--fg-muted)",
              minWidth: 0,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            Question{row.header ? ` \u00b7 ${row.header}` : ""}
          </span>
          {row.options.length > 0 && (
            <span style={{ fontSize: 11, color: "var(--fg-muted)", flexShrink: 0 }}>
              {/* B250 A19: says what the click does, not "click". */}
              {open ? "hide options" : `show ${row.options.length} ${row.options.length === 1 ? "option" : "options"}`}
            </span>
          )}
        </div>
        <div style={{ margin: "3px 0 6px", fontWeight: 590, color: "var(--fg-primary)", fontSize: 13 }}>
          {row.question || row.header}
        </div>
        {(row.answer !== null || missing !== null) && (
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          {row.answer !== null && <Check size={12} aria-label="answered" style={{ color: "var(--lc-diff-added)", flexShrink: 0 }} />}
          <span
            data-testid="auq-answer"
            style={{
              // B250 A14: only an answer wears the answered green; "moved to chat" is neutral.
              background: row.answer ? "var(--lc-diff-added-bg)" : "var(--bg-hover)",
              color: row.answer ? "var(--fg-primary)" : "var(--fg-secondary)",
              borderRadius: 12,
              padding: "2px 10px",
              fontSize: 12,
              fontStyle: row.answer ? "normal" : "italic",
            }}
          >
            {row.answer ?? missing}
          </span>
          {row.answer !== null && <span style={{ fontSize: 11, color: "var(--fg-muted)" }}>you</span>}
          {row.annotation && (
            <span style={{ fontSize: 11, color: "var(--fg-muted)" }}>{row.annotation}</span>
          )}
        </div>
        )}
      </button>
      {open && row.options.length > 0 && (
        <div
          data-testid="auq-options"
          style={{
            padding: "4px 12px 10px",
            borderTop: "1px dashed var(--border)",
            display: "flex",
            flexDirection: "column",
            gap: 2,
          }}
        >
          {row.options.map((o) => {
            const chosen = o.label === row.answer;
            return (
              <div
                key={o.label}
                data-testid={chosen ? "auq-option-chosen" : "auq-option"}
                style={{
                  display: "flex",
                  gap: 10,
                  padding: "5px 8px",
                  borderRadius: 6,
                  background: chosen ? "var(--lc-diff-added-bg)" : "transparent",
                  color: chosen ? "var(--fg-primary)" : "var(--fg-muted)",
                }}
              >
                <span style={{ width: 14, flexShrink: 0, color: chosen ? "var(--lc-diff-added)" : "var(--fg-muted)" }}>
                  {chosen ? <Check size={12} aria-hidden /> : <Circle size={10} aria-hidden />}
                </span>
                <span style={{ minWidth: 0 }}>
                  <b style={{ fontSize: 12 }}>{o.label}</b>
                  {o.description && (
                    <div style={{ fontSize: 12, color: "var(--fg-secondary)", lineHeight: 1.4 }}>
                      {o.description}
                    </div>
                  )}
                </span>
              </div>
            );
          })}
          {typedAnswer && (
            <div
              data-testid="auq-typed-answer"
              style={{ display: "flex", gap: 10, padding: "5px 8px", color: "var(--fg-primary)" }}
            >
              <span style={{ width: 14, flexShrink: 0, color: "var(--lc-diff-added)" }}><Check size={12} aria-hidden /></span>
              <span style={{ minWidth: 0, fontSize: 12 }}>
                <b>You typed this</b>
                <div style={{ color: "var(--fg-secondary)", lineHeight: 1.4 }}>{row.answer}</div>
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
