// T1879 (owner s851 10:21, "the resume window ... looks kind of poor") — what one row of the Resume
// dialog says. Pure, so every rule is a line of test.

import type { ResumeSession, ResumeStats } from "@/lib/tauri";
import { modelFamily } from "@/lib/subagent-row";
import { contextLimitForDisplay } from "@/lib/statusline-bridge";

/** The row's title: Claude Code's own title, else the first prompt the operator typed. `null` =
 *  the session holds no message at all (measured: opened and closed - bridge + cost lines only). */
export function resumeRowTitle(s: Pick<ResumeSession, "ai_title" | "preview">): string | null {
  const t = (s.ai_title ?? "").trim() || (s.preview ?? "").trim();
  return t || null;
}

/** "2 min ago" / "3 h ago" / "5 d ago"; older than 30 days: the date. */
export function resumeAge(mtimeSecs: number, nowMs: number): string {
  if (!Number.isFinite(mtimeSecs) || mtimeSecs <= 0) return "date unknown";
  const min = Math.max(0, Math.floor((nowMs / 1000 - mtimeSecs) / 60));
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} h ago`;
  const d = Math.floor(h / 24);
  if (d <= 30) return `${d} d ago`;
  return new Date(mtimeSecs * 1000).toISOString().slice(0, 10);
}

export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** B276: a token count as a row reads it: `~940`, `~412k`, `~1.2M`. */
export function approxTokens(n: number): string {
  if (n < 1000) return `~${Math.round(n)}`;
  if (n < 999_500) return `~${Math.round(n / 1000)}k`;
  return `~${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

/** B276: what a resumable session will read again, as the row shows it. */
export interface ResumeContext {
  /** `~412k` */
  tokens: string;
  /** `41%` of the model's window; `null` when the window is not known (no invented denominator). */
  share: string | null;
  /** The tooltip: the exact figure and where it comes from. */
  title: string;
}

/** B276 (owner report 2026-10-22): the context the session carried at its last reply. `null` = no
 *  usage record was found, and the row shows nothing - a number is never invented. */
export function resumeContext(s: Pick<ResumeSession, "context_tokens" | "model">): ResumeContext | null {
  const t = s.context_tokens;
  if (typeof t !== "number" || !Number.isFinite(t) || t <= 0) return null;
  // The statusline's own rule: the model's window, 1M with the `[1m]` marker, bumped when exceeded.
  const limit = contextLimitForDisplay([s.model], t);
  const pct = limit ? Math.round((t / limit) * 100) : null;
  const share = pct === null ? null : pct < 1 ? "<1%" : `${pct}%`;
  const exact = Math.round(t).toLocaleString("en-US");
  const title = limit
    ? `${exact} tokens of context at the last reply (${share} of a ${limit.toLocaleString("en-US")}-token window): what resuming reads again.`
    : `${exact} tokens of context at the last reply: what resuming reads again. This model's window is not known, so no share is claimed.`;
  return { tokens: approxTokens(t), share, title };
}

/** B276: `~412k context · 41%` (no share when the window is unknown). */
export function resumeContextText(c: ResumeContext): string {
  return c.share ? `${c.tokens} context · ${c.share}` : `${c.tokens} context`;
}

/** "3 h ago · ~412k context · 41% · 14 turns · Opus 5.5 · 1.2 MB" - only the parts that are known. */
export function resumeMetaLine(
  s: Pick<ResumeSession, "mtime"> & Partial<Pick<ResumeSession, "context_tokens" | "model">>,
  stats: ResumeStats | undefined,
  nowMs: number,
): string {
  const parts = [resumeAge(s.mtime, nowMs)];
  const ctx = resumeContext(s);
  if (ctx) parts.push(resumeContextText(ctx));
  if (stats) {
    parts.push(`${stats.turns} ${stats.turns === 1 ? "turn" : "turns"}`);
    const fam = modelFamily(stats.model);
    if (fam) parts.push(fam);
    parts.push(formatSize(stats.size_bytes));
  }
  return parts.filter(Boolean).join(" · ");
}

/** The search box: every word must appear in the title, the last message or the session id. */
export function resumeMatches(
  s: Pick<ResumeSession, "uuid" | "ai_title" | "preview">,
  stats: ResumeStats | undefined,
  query: string,
): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const hay = [s.ai_title, s.preview, stats?.last_message, s.uuid].filter(Boolean).join(" ").toLowerCase();
  return words.every((w) => hay.includes(w));
}
