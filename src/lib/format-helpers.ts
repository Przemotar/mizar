// Pure format helpers extracted from App.tsx (session 185).
// Testable, side-effect-free. App.tsx i StatusBar import.

/**
 * Pretty-print the `tool_input` JSON for the PermissionPrompt `<pre>`.
 * Strings are displayed raw (common for Bash commands); objects use 2-space formatting.
 * Falls back to `String()` for anything else -- never crash on weird input.
 */
export function formatToolInput(input: unknown): string {
  if (typeof input === "string") return input;
  if (input == null) return "(no input)";
  // T1849 item 6 (s850): a Write call's `content` is the file itself. JSON-escaped it read as one
  // line of "\n"s; shown verbatim under its path it reads as the file it will be.
  if (typeof input === "object" && typeof (input as { content?: unknown }).content === "string") {
    const { file_path, content } = input as { file_path?: unknown; content: string };
    return typeof file_path === "string" ? `${file_path}\n\n${content}` : content;
  }
  try {
    return JSON.stringify(input, null, 2);
  } catch {
    return String(input);
  }
}

/**
 * Human-readable uptime from an ISO timestamp (`spawned_at` of the PTY session).
 * Returns:
 *   "—" -- when input is missing or parsing failed
 *   "Xs" — sub-minute
 *   "Xm" — sub-hour
 *   "XhMM" — hours+padded minutes
 * Server sends ISO — Date.parse handles 'Z' offsets.
 */
export function formatUptime(spawnedAt: string | undefined, nowMs: number = Date.now()): string {
  if (!spawnedAt) return "—";
  const t = Date.parse(spawnedAt);
  if (Number.isNaN(t)) return "—";
  const secs = Math.max(0, Math.floor((nowMs - t) / 1000));
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMin = mins % 60;
  return `${hrs}h${remMin.toString().padStart(2, "0")}`;
}

/** Display label for session status string from tabsStore. */
export function translateStatus(status: string): string {
  switch (status) {
    case "ready":
      return "Ready";
    case "spawning":
      return "Starting";
    case "ended":
      return "Ended";
    case "error":
      return "Error";
    default:
      return status;
  }
}
