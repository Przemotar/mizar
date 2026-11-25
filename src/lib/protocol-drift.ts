// T1645 acceptance 1 — a content BLOCK KIND the launcher does not render must never be dropped in
// silence: it gets a console line AND a raw-protocol entry, so the inspector answers "what arrived
// that we did not draw?" from inside the app.
//
// The other two channels already do this: an unknown `system` subtype and an unknown `attachment`
// type both warn and push (StreamView), and the resume path renders a placeholder (resume.rs).
// Block kinds had the console line only, so a new kind was visible in DevTools and nowhere else —
// and DevTools is exactly what the inspector exists to replace.
//
// MEASURED (60 most-recent transcripts, 26 694 lines, CC 2.1.27x): assistant blocks are
// `tool_use` 4 993 · `thinking` 2 271 · `text` 1 469; user blocks are `tool_result` 4 993 ·
// `text` 44 · `image` 9. Nothing else occurs, so anything else is drift by definition.

/** Block kinds the launcher renders, per side. Anything else is reported. */
export const KNOWN_ASSISTANT_BLOCKS = ["text", "tool_use", "thinking"] as const;
export const KNOWN_USER_BLOCKS = ["text", "tool_result", "image"] as const;

/**
 * Reported ONCE per (session, side, kind): a new block kind arrives on every message of a turn,
 * and a ring buffer full of the same warning is a buffer with the turn's evidence pushed out of it.
 */
const reported = new Set<string>();

export function noteUnknownBlockKind(
  sessionId: string | null | undefined,
  side: "assistant" | "user",
  kind: string,
  raw: unknown,
): void {
  const key = `${sessionId ?? "-"}|${side}|${kind}`;
  if (reported.has(key)) return;
  reported.add(key);
  console.warn(`[protocol-drift] unknown ${side} block kind — the launcher cannot render it`, kind, raw);
}

/** Tests only: the memo is module state, and a test for the SECOND occurrence needs a clean slate. */
export function resetBlockKindMemo(): void {
  reported.clear();
}
