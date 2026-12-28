// A question Claude asked, once it was answered: the question and the answer stay in the conversation as one small card, a
// click shows what else could have been picked. While it waits, the card under the conversation says it all and nothing is
// drawn here. The answers come with the call's result, which Claude Code writes only when it goes on; until then the card
// shows the answer that was given in this window.
//
// The result, measured over 12 records: { questions, answers: { "<question text>": "<chosen label>" }, annotations }; the
// value of a question with several answers is one string with the labels quoted and joined, printed as it is.
import { useContext, useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronRight } from "lucide-react";
import { FallbackToolUseErrorMessage } from "./FallbackToolUseErrorMessage";
import type { RawContentBlock } from "@/lib/claude-session";
import { answerGiven, landAnswer } from "@/lib/answer-lands";
import { QuestionWaitContext } from "@/components/conversation/pending-approval";
import { splitRecommended } from "@/components/prompts/ask/AnswerRow";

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

/** What is said in place of an answer that was not given. */
function noAnswer(result: Props["result"]): string {
  if (!result?.isError) return "No answer";
  if (isChatExit(result.content)) return "Left to chat";
  const words = /the user said:\s*([\s\S]+)$/.exec(contentText(result.content))?.[1]?.trim();
  return words ? `Declined: ${words}` : "Declined";
}

export function AskUserQuestionToolUI({ input, result, toolUseId }: Props) {
  const wait = useContext(QuestionWaitContext);
  const rows = answeredQuestions(input, result?.meta);
  // the screen took the answer, its result is not in the transcript yet
  const given = !result && !!wait && !!toolUseId && wait.answeredId === toolUseId;
  // nothing to say while it waits: its card stands right below
  if (!result && !given) return null;
  if (result?.isError && !isChatAboutThisRejection(result.content)) return <FallbackToolUseErrorMessage result={result.content as string} />;
  return (
    <div data-testid="auq-answers">
      {rows.map((r, i) => <Answered key={i} row={given ? { ...r, answer: answerGiven(r.question) } : r} missing={given ? "Answered" : noAnswer(result)} />)}
    </div>
  );
}

function Answered({ row, missing }: { row: AnsweredQuestion; missing: string }) {
  const [open, setOpen] = useState(false);
  const words = useRef<HTMLSpanElement>(null);
  // an answer picked a moment ago comes from its row in the card
  useLayoutEffect(() => {
    if (row.answer) landAnswer(words.current, row.question);
  }, [row.answer, row.question]);
  const picked = (label: string) => row.answer === label || row.answer === splitRecommended(label).words;
  return (
    <div className="lc-answered" data-testid="auq-question-card">
      <button type="button" data-testid="auq-card-header" aria-expanded={row.options.length ? open : undefined} disabled={!row.options.length} title={open || !row.options.length ? undefined : "Show the other answers"} onClick={() => setOpen(!open)}>
        <span className="q">{row.question || row.header}</span>
        <span className={row.answer ? "a" : "a is-none"} data-testid="auq-answer">
          <span ref={words}>
            {row.answer ? splitRecommended(row.answer).words : missing}
            {row.annotation && <span className="note">{row.annotation}</span>}
          </span>
          {row.options.length > 0 && <ChevronRight size={14} aria-hidden />}
        </span>
      </button>
      {open && (
        <ul data-testid="auq-options">
          {row.options.map((o) => (
            <li key={o.label} data-testid={picked(o.label) ? "auq-option-chosen" : "auq-option"} data-chosen={picked(o.label) ? "" : undefined}>
              <span>{picked(o.label) && <Check size={14} aria-hidden />}</span>
              <b>{splitRecommended(o.label).words}</b>
              {o.description && <small>{o.description}</small>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
