// Visual audit r2 (s852) — the pure rules behind the Claude Code configuration dialog's rows.

export type McpState = "connected" | "warning" | "failed" | "unknown";

/**
 * One `claude mcp list` status, split for a chip and a detail line. MEASURED shapes (CC 2.1.281,
 * the owner's machine):
 *   `✔ Connected`
 *   `! Connected · tools fetch failed — Invalid result for tools/list: … (the bridge applies …)`
 *   `✗ Failed to connect`
 * The first clause is the chip; whatever follows ` · ` is Claude Code's detail, shown verbatim.
 */
export function mcpStatusParts(status: string): { state: McpState; label: string; detail: string | null } {
  const s = (status ?? "").trim();
  const mark = s.charAt(0);
  const body = /^[✔✓!✗✘×]/.test(mark) ? s.slice(1).trim() : s;
  const sep = body.indexOf(" · ");
  const head = sep >= 0 ? body.slice(0, sep).trim() : body;
  const detail = sep >= 0 ? body.slice(sep + 3).trim() || null : null;
  let state: McpState = "unknown";
  if (mark === "!" || (detail && /connected/i.test(head))) state = "warning";
  else if (mark === "✗" || mark === "✘" || mark === "×" || /fail|error|disconnect/i.test(head)) state = "failed";
  else if (mark === "✔" || mark === "✓" || /^connected$/i.test(head)) state = "connected";
  const label = state === "warning" ? `${head || "Connected"} · warning` : head || "unknown";
  return { state, label, detail };
}

/** `https://very.long/…/tail` - keeps the head and the tail, cuts the middle. */
export function middleTruncate(text: string, max: number): string {
  if (text.length <= max) return text;
  const keep = max - 1;
  const head = Math.ceil(keep * 0.55);
  const tail = keep - head;
  return `${text.slice(0, head)}…${text.slice(text.length - tail)}`;
}

/** Marks the first row of every run of rows that come from the same settings file. */
export function withSourceRuns<T extends { source: string }>(entries: readonly T[]): Array<{ entry: T; startsRun: boolean }> {
  return entries.map((entry, i) => ({ entry, startsRun: i === 0 || entries[i - 1]!.source !== entry.source }));
}
