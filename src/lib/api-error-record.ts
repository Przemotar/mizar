// B601 (report 2026-11-23-1049) - an API error that ends Claude Code's turn.
//
// Claude Code writes a request it gave up on as an assistant record `{ isApiErrorMessage: true,
// error: "<kind>", content: [{ type: "text", text: "API Error: 529 Overloaded. ..." }] }` and returns
// to its prompt ("Resend your message to try again"). MEASURED over every transcript on the
// maintainer's machine (249 such records): the next record is the turn's `turn_duration` for 216,
// but his 529 had none, and the pane spun on ("Wrangling... 6m 42s") under the long-turn notice.
// `invalid_request` is left out: 5 of its 54 records were followed by more of the same turn
// (a tool result, another reply).

const CONTINUES_TURN = new Set(["invalid_request"]);

export function apiErrorEndsTurn(rec: unknown): boolean {
  const r = rec as { type?: unknown; isApiErrorMessage?: unknown; error?: unknown } | null;
  if (!r || r.type !== "assistant" || r.isApiErrorMessage !== true) return false;
  return !(typeof r.error === "string" && CONTINUES_TURN.has(r.error));
}
