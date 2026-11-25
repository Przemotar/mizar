// T1820 — the context size a RESUMED pane starts with, read from its transcript's last usage row
// (Rust `ResumeState.ctx_tokens`). StreamView already reads the resume state once per resume; it
// publishes the figure here so the statusline does not scan the transcript a second time.
// B50 — and when the conversation last spoke, so the bar's `msg` age is known before the first send.

import { create } from "zustand";

export interface ResumeCtxSeed {
  /** The resumed session this figure belongs to (a tab can be resumed onto another session). */
  resumeUuid: string;
  /** `null` = the transcript has no usage row (unknown, never 0). */
  tokens: number | null;
  /** B50: the last main-thread message's time (ms epoch); `null` = unknown. */
  lastMessageAtMs?: number | null;
  /** B276: the model the transcript last ran on, so the seeded figure has a window to be a share of
   *  before the first reply names the model; `null` = unknown. */
  model?: string | null;
}

interface ResumeCtxState {
  byTab: Record<string, ResumeCtxSeed>;
  seed: (
    tabId: string,
    resumeUuid: string,
    tokens: number | null,
    lastMessageAtMs?: number | null,
    model?: string | null,
  ) => void;
}

export const useResumeCtxStore = create<ResumeCtxState>((set) => ({
  byTab: {},
  seed: (tabId, resumeUuid, tokens, lastMessageAtMs = null, model = null) =>
    set((s) => ({ byTab: { ...s.byTab, [tabId]: { resumeUuid, tokens, lastMessageAtMs, model } } })),
}));

/** The usage fields a live record carries (stream-json `TokenUsage`). */
interface UsageLike {
  input_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
}

/**
 * B276 (owner report 2026-10-22: a resumed pane read `ctx 0%` until the first new turn): the ctx a
 * live usage record MEASURES - input + cache creation + cache read, output excluded - or `null`
 * when it measures nothing. MEASURED on his transcript: on resuming a session whose last turn had no
 * reply, Claude Code appends an assistant row "No response requested." with model `<synthetic>` and
 * all-zero usage; the pane tails from the end, so that row was the first usage the bar saw and it
 * replaced the transcript's seed with 0. A local row is not a backend response (the Rust T1820 rule:
 * a zero sum is a locally generated row), so it leaves the figure alone.
 */
export function measuredCtxTokens(usage: UsageLike | null | undefined, model?: string | null): number | null {
  if (!usage) return null;
  if (typeof model === "string" && model.startsWith("<")) return null;
  const total =
    (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0);
  return total > 0 ? total : null;
}

/** The ctx tokens the bar shows:the live figure once one arrived, else this resume's seed, else
 *  unknown (`null`). */
export function resolveCtxTokens(
  live: number | null,
  seed: ResumeCtxSeed | undefined,
  resumeUuid: string | undefined,
): number | null {
  if (live !== null) return live;
  if (!seed || !resumeUuid || seed.resumeUuid !== resumeUuid) return null;
  return seed.tokens;
}

/** B276: this resume's transcript model (a candidate for the context window), else `null`. */
export function resolveSeedModel(seed: ResumeCtxSeed | undefined, resumeUuid: string | undefined): string | null {
  if (!seed || !resumeUuid || seed.resumeUuid !== resumeUuid) return null;
  return seed.model ?? null;
}

/** B50: the moment the bar's `msg` age counts from - the last request seen live, else this
 *  resume's last message, else unknown (`null`, the bar prints `?`). */
export function resolveLastMessageAt(
  live: number | null,
  seed: ResumeCtxSeed | undefined,
  resumeUuid: string | undefined,
): number | null {
  if (live !== null) return live;
  if (!seed || !resumeUuid || seed.resumeUuid !== resumeUuid) return null;
  return seed.lastMessageAtMs ?? null;
}
