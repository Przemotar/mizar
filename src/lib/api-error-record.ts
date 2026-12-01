// B601 (report 2026-11-23-1049) - an API error that ends Claude Code's turn.
//
// Claude Code writes a request it gave up on as an assistant record `{ isApiErrorMessage: true,
// error: "<kind>", content: [{ type: "text", text: "API Error: 529 Overloaded. ..." }] }` and returns
// to its prompt ("Resend your message to try again"). MEASURED over every transcript on the
// maintainer's machine (249 such records): the next record is the turn's `turn_duration` for 216,
// but his 529 had none, and the pane spun on ("Wrangling... 6m 42s") under the long-turn notice.
// `invalid_request` is left out: 5 of its 54 records were followed by more of the same turn
// (a tool result, another reply).
//
// B622 (T3 plan K6): which of those ends a Retry may answer - from the record, never the screen.
// MEASURED over every transcript on his machine (2026-11-26, 2.1.261-2.1.332), by `error` and
// `apiErrorStatus`: server_error 529 x59 / 500 x36 / 522 x8 / "Unable to connect (ConnectionRefused)"
// x15 ("Connection refused ... (ECONNREFUSED)" on 2.1.332), unknown "Overloaded" x8, rate_limit 429 "temporarily limiting requests (not your usage
// limit)" x17 - a later try can work; rate_limit 429 WITH `quotaLimits: {status: "rejected",
// resetsAt: <epoch s>, rateLimitType: "five_hour", ...}` "You've hit your session limit · resets
// 6:10pm" x8 - a usage limit, nothing works before the reset; authentication_failed (x40),
// oauth_org_not_allowed 403, model_not_found 404, permission_error (billing), invalid_request
// (safeguards, prompt or request too large) - the same message fails the same way.

import { messageText } from "@/lib/mid-turn-queue";

const CONTINUES_TURN = new Set(["invalid_request"]);

export function apiErrorEndsTurn(rec: unknown): boolean {
  const r = rec as { type?: unknown; isApiErrorMessage?: unknown; error?: unknown } | null;
  if (!r || r.type !== "assistant" || r.isApiErrorMessage !== true) return false;
  return !(typeof r.error === "string" && CONTINUES_TURN.has(r.error));
}

/** What a turn that ended on an API error lets him do. */
export type ApiErrorInfo =
  /** a later try can work: Retry sends his last message again */
  | { kind: "retryable" }
  /** a usage limit: nothing works before `resetsAt` (epoch ms; null = the record does not say) */
  | { kind: "usage-limit"; resetsAt: number | null; limitType: string | null }
  /** the same message fails the same way: no Retry */
  | { kind: "final" };

const RETRYABLE_ERRORS = new Set(["server_error", "rate_limit", "timeout", "overloaded_error"]);
const RETRYABLE_TYPES = new Set(["overloaded_error", "api_error", "timeout_error"]);
/** The record's own words for a failure of the line, not of the message. */
const NETWORK_WORDS = /\b(Overloaded|Unable to connect|ConnectionRefused|Connection refused|ECONNREFUSED|ECONNRESET|ETIMEDOUT|socket hang up|fetch failed|network error)\b/i;

/** B622: the class of an API-error record (null = not one). */
export function classifyApiError(rec: unknown): ApiErrorInfo | null {
  const r = rec as {
    type?: unknown;
    isApiErrorMessage?: unknown;
    error?: unknown;
    apiErrorStatus?: unknown;
    apiErrorType?: unknown;
    quotaLimits?: { status?: unknown; resetsAt?: unknown; rateLimitType?: unknown } | null;
    message?: { content?: unknown };
  } | null;
  if (!r || r.type !== "assistant" || r.isApiErrorMessage !== true) return null;
  const q = r.quotaLimits;
  if (q && q.status === "rejected") {
    const at = typeof q.resetsAt === "number" && q.resetsAt > 0 ? q.resetsAt * 1000 : null;
    return { kind: "usage-limit", resetsAt: at, limitType: typeof q.rateLimitType === "string" ? q.rateLimitType : null };
  }
  const status = Number(r.apiErrorStatus);
  if (Number.isFinite(status) && (status >= 500 || status === 408 || status === 529)) return { kind: "retryable" };
  if (typeof r.error === "string" && RETRYABLE_ERRORS.has(r.error)) return { kind: "retryable" };
  if (typeof r.apiErrorType === "string" && RETRYABLE_TYPES.has(r.apiErrorType)) return { kind: "retryable" };
  const content = r.message?.content;
  const words = Array.isArray(content)
    ? content.map((b) => (b && typeof b === "object" && typeof (b as { text?: unknown }).text === "string" ? (b as { text: string }).text : "")).join(" ")
    : typeof content === "string" ? content : "";
  return NETWORK_WORDS.test(words) ? { kind: "retryable" } : { kind: "final" };
}

/** The usage limit's name, from the record's `rateLimitType`. English UI. */
export function limitName(limitType: string | null): string {
  if (limitType === "five_hour") return "Session limit";
  if (limitType === "seven_day" || limitType === "weekly") return "Weekly limit";
  if (limitType && /opus|sonnet|fable|haiku/i.test(limitType)) return "Model limit";
  return "Usage limit";
}

/** What a Retry (or Resume at reset) sends: his words and their files. */
export interface Resend {
  text: string;
  attachmentPaths: string[];
}

/**
 * B622: the turn end a Retry may answer - a message carrying an API error that is the conversation's
 * last word (any later reply or any row that opens a turn - his, a subagent's report, Claude Code's own
 * continuation - means it moved on), and the message that opened its turn when that is his, or null.
 * Rows with nothing to read (a tool result's carrier) are passed over; another row opening the turn
 * (a report, another agent's wrapper) leaves nothing of his to resend.
 */
export function latestApiErrorEnd(
  messages: readonly { id: string; role: string; apiError?: ApiErrorInfo; originLabel?: string | null; contentBlocks: readonly { type: string; text?: string }[]; attachmentPaths?: string[] }[],
): { msgId: string; info: ApiErrorInfo; resend: Resend | null } | null {
  let i = messages.length - 1;
  while (i >= 0 && messages[i]!.role !== "user" && messages[i]!.role !== "assistant") i--;
  const m = messages[i];
  if (!m || m.role !== "assistant" || !m.apiError) return null;
  for (let j = i - 1; j >= 0; j--) {
    const u = messages[j]!;
    if (u.role !== "user" || isEmptyRow(u)) continue;
    const resend = isHis(u) ? { text: wordsOf(u), attachmentPaths: u.attachmentPaths ?? [] } : null;
    return { msgId: m.id, info: m.apiError, resend };
  }
  return { msgId: m.id, info: m.apiError, resend: null };
}

const wordsOf = (m: { contentBlocks: readonly { type: string; text?: string }[] }) => messageText(m).trim();

/** A row with nothing to read (a tool result's carrier). */
function isEmptyRow(m: { contentBlocks: readonly { type: string; text?: string }[]; attachmentPaths?: string[]; originLabel?: string | null }): boolean {
  return !m.originLabel && wordsOf(m) === "" && !(m.attachmentPaths?.length ?? 0) && !m.contentBlocks.some((b) => b.type === "image");
}

/** His own message: words or files, not a subagent's report, not another agent's message. */
function isHis(m: { originLabel?: string | null; contentBlocks: readonly { type: string; text?: string }[]; attachmentPaths?: string[] }): boolean {
  if (m.originLabel) return false;
  const words = wordsOf(m);
  if (/^<task-notification>/.test(words)) return false;
  return words !== "" || (m.attachmentPaths?.length ?? 0) > 0 || m.contentBlocks.some((b) => b.type === "image");
}
