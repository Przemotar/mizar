// T1825: what the stream-json event reducer (handle-stream-event.ts and its two branch files) reads
// and writes in the pane. Built by StreamView on every render, so a handler bound in an effect sees
// the values of the render that bound it, as the inline `handleEvent` did before the split.

import type { Dispatch, SetStateAction } from "react";
import type { RenderedMessage } from "@/lib/claude-session";
import type { AuqEvent } from "@/lib/auq-lifecycle";
import type { PtyStatus } from "@/lib/pty-activity";
import type { CompactCardData } from "@/lib/compact-card";
import type { StopHookOutput, TurnHooks } from "@/lib/turn-hooks";
import type { Tab } from "@/stores/tabsStore";
import type { SessionInitInfo } from "./ClaudeBanner";

export interface TokenUsageSummary {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
}

export interface TurnState {
  inProgress: boolean;
  startedAt: number | null;
  lastUsage: TokenUsageSummary | null;
}

type Ref<T> = { current: T };

export interface StreamEventContext {
  tab: Tab;
  sessionId: string | undefined;
  setMessages: Dispatch<SetStateAction<RenderedMessage[]>>;
  setInitInfo: Dispatch<SetStateAction<SessionInitInfo | null>>;
  setTurnState: Dispatch<SetStateAction<TurnState>>;
  setSpinnerPhase: Dispatch<SetStateAction<"thinking" | "working">>;
  setPtyActivity: Dispatch<SetStateAction<PtyStatus | null>>;
  setStuckTurn: Dispatch<SetStateAction<boolean>>;
  dispatchAuq: (evt: AuqEvent) => void;
  appendSystemMsg: (text: string, title?: string) => void;
  partialBuffer: Ref<Map<string, string>>;
  pendingSkillBodyRef: Ref<string | null>;
  /** s839 obs 15b — the id of the post-compact card currently being filled in, or null. */
  compactCardIdRef: Ref<string | null>;
  /** the turn's start (written by the turn owner, pane-machine.ts) */
  turnStartedAtRef: Ref<number | null>;
  /** B526: the end-of-turn hooks' answers and the turn's hook summary, waiting for the turn's done line. */
  turnHooksRef?: Ref<{ outputs: StopHookOutput[]; hooks: TurnHooks | null }>;
}

export function appendSystemMessage(
  setMessages: Dispatch<SetStateAction<RenderedMessage[]>>,
  text: string,
  title?: string,
) {
  setMessages((prev) => [
    ...prev,
    {
      id: `sys-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      role: "system",
      contentBlocks: [{ type: "system", text, title }],
      timestamp: Date.now(),
      finalized: true,
    },
  ]);
}

/**
 * s839 obs 15b — the post-compact card, which is assembled from SEVERAL records: the boundary
 * opens it, the summary record and one attachment per re-read file fill it in. The id is kept so
 * those later records reach the card instead of landing as loose rows, and it is dropped the
 * moment a new turn starts (everything CC writes for a compaction arrives before that).
 */
export function openCompactCard(ctx: StreamEventContext, data: CompactCardData) {
  const { compactCardIdRef, setMessages } = ctx;
  const id = `compact-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  compactCardIdRef.current = id;
  setMessages((prev) => [
    ...prev,
    { id, role: "system", contentBlocks: [{ type: "compact", data }], timestamp: Date.now(), finalized: true },
  ]);
}

/** Returns false when no card is open — the caller then renders the record on its own. */
export function updateCompactCard(
  ctx: StreamEventContext,
  fn: (data: CompactCardData) => CompactCardData,
): boolean {
  const { compactCardIdRef, setMessages } = ctx;
  const id = compactCardIdRef.current;
  if (!id) return false;
  setMessages((prev) =>
    prev.map((m) => {
      if (m.id !== id) return m;
      const block = m.contentBlocks[0] as { type: "compact"; data: CompactCardData } | undefined;
      if (block?.type !== "compact") return m;
      return { ...m, contentBlocks: [{ type: "compact", data: fn(block.data) }] };
    }),
  );
  return true;
}
