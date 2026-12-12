// T1825: the conversation's footer while no card is on screen - the compaction row, the live reply
// fragment, the usage-limit notice, the spinner row and the turn notices (transcript-blind, stuck
// turn, unacknowledged injection). Moved out of StreamView.tsx unchanged. A plain function, not a
// component: StreamView calls it every render, so the element tree is the one it rendered before.

import type { ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Tab } from "@/stores/tabsStore";
import type { PtyStatus } from "@/lib/pty-activity";
import type { AuqMenu } from "@/lib/pty-auq";
import type { UsageTuiScreen } from "@/lib/pty-usage-tui";
import { CompactProgressRow } from "../claude/SpinnerRow";
import { SpinnerPresence } from "../claude/SpinnerPresence";
import { LiveReplyFragment } from "../claude/LiveReplyFragment";
import { StuckTurnBanner, TranscriptBlindBanner } from "./TurnNotices";
import { UnreadScreenNote } from "./UnreadScreenNote";
import { flushStreamRecordsFor } from "./stream-record-batch";
import { turnSignal } from "./pane-machine";
import { COMPACTING_LABEL } from "@/lib/compact-card";
import type { TurnState } from "./event-context";

export interface TurnFooterArgs {
  tab: Tab;
  sessionId: string | undefined;
  turnState: TurnState;
  spinnerPhase: "thinking" | "working";
  ptyActivity: PtyStatus | null;
  showLiveReply: boolean;
  liveReply: string | null;
  ptyMenu: AuqMenu | null;
  /** the `/plugin` or (B117) `/feedback` screen - only whether one is up is read here */
  pluginTui: object | null;
  usageTui: UsageTuiScreen | null;
  usageLimitNotice: ReactNode;
  /** B250 B7: the full-screen slash view the composer sent, while its card has not come yet */
  openingView?: string | null;
  transcriptBlind: boolean;
  stuckTurn: boolean;
  appendSystemMsg: (text: string, title?: string) => void;
  /** B250 B13: his `/compact` runs (no compact card yet) - the row names it as Claude Code does. */
  compacting?: boolean;
  /** B853: the turn his send opened has no sign from Claude Code yet (the store's sendUnconfirmed). */
  sendUnconfirmed?: boolean;
  /** B853: he asked to stop it; the stop waits for Claude Code's first sign. */
  sendStopRequested?: boolean;
}

export function renderTurnFooter({
  tab,
  sessionId,
  turnState,
  spinnerPhase,
  ptyActivity,
  showLiveReply,
  liveReply,
  ptyMenu,
  pluginTui,
  usageTui,
  usageLimitNotice,
  openingView,
  transcriptBlind,
  stuckTurn,
  appendSystemMsg,
  compacting = false,
  sendUnconfirmed = false,
  sendStopRequested = false,
}: TurnFooterArgs) {
  // B250 B13 (QA run C40): Claude Code draws `✽ Compacting conversation… (1s)` while `/compact`
  // runs; the row said "Blanching…" like a model turn. Its own words win while the command is
  // pending (the screen's verb, when read, already says the same).
  const liveVerb =
    compacting && !/compact/i.test(ptyActivity?.verb ?? "") ? COMPACTING_LABEL : ptyActivity?.verb ?? undefined;
  return (
            <>
              {/* s839 obs 15: a compaction is not a turn — see CompactProgressRow's header. */}
              {!turnState.inProgress && ptyActivity?.compact && (
                <CompactProgressRow progress={ptyActivity.compact} />
              )}
              {/* T1764 (card L19): the answer as the terminal is printing it, in the place the
                  rendered block will take. `showLiveReply` is what makes the swap a swap - the
                  moment the transcript row carries this text, the fragment is gone and the
                  markdown block below is what remains. */}
              {showLiveReply && <LiveReplyFragment text={liveReply!} />}
              {!ptyMenu && !pluginTui && !usageTui && usageLimitNotice}
              {/* B425: a prompt no reader recognised, on a Claude Code newer than tested. */}
              {!ptyMenu && !pluginTui && !usageTui && <UnreadScreenNote sessionId={sessionId} />}
              {/* B250 B7: Claude Code is drawing a full-screen view the composer sent (`/plugin`
                  loads its marketplace first) - that is not a model turn, and it says so. */}
              {openingView && !pluginTui && !usageTui && (
                <div className="lc-fullscreen-opening" data-testid="fullscreen-opening" role="status">
                  Opening /{openingView}… <span className="lc-fullscreen-opening-hint">Esc closes it</span>
                </div>
              )}
              {/* B183 (5, 6): fades in on a live send, out at the turn's end (SpinnerPresence). */}
              <SpinnerPresence
                open={Boolean(turnState.inProgress && turnState.startedAt)}
                startedAt={turnState.startedAt ?? 0}
                inputTokens={turnState.lastUsage?.inputTokens}
                outputTokens={turnState.lastUsage?.outputTokens}
                effort={tab.overrides.effort}
                phase={spinnerPhase}
                liveActivity={ptyActivity?.detail}
                liveVerb={liveVerb}
                // T1884: the tool's description on its own line; CC's state tags only in the tooltip.
                liveAction={ptyActivity?.action ?? undefined}
                liveTags={ptyActivity?.tags}
                // s804 (user): what it is DOING right now, which the parenthetical never carried —
                // "reading 2 files, running 2 shell commands" plus the command itself.
                liveWork={ptyActivity?.activity ?? undefined}
                liveWorkDetail={ptyActivity?.activityDetail ?? undefined}
                liveWorkDetailRest={ptyActivity?.activityDetailRest}
                liveWorkSentence={ptyActivity?.activitySentence}
                // s839 obs 15: while CC draws its own `/compact` progress row, the pane shows THAT
                // instead of a synthetic verb the terminal contradicts.
                compact={ptyActivity?.compact ?? undefined}
                // B56: Claude Code retrying a failed API call - its own red row, mirrored.
                liveRetry={ptyActivity?.apiRetry ?? undefined}
                sending={sendUnconfirmed}
                stopRequested={sendUnconfirmed && sendStopRequested}
              />
              {turnState.inProgress && turnState.startedAt && (
              <>
              {transcriptBlind && <TranscriptBlindBanner />}
              {/* T1849: a card on screen (question / plugin / usage) means the session is waiting
                  for the operator, not stuck - the watchdog's silence is expected there. */}
              {stuckTurn && !ptyMenu && !pluginTui && !usageTui && (
                <StuckTurnBanner
                  sessionId={sessionId}
                  onInterrupt={() =>
                    invoke("interrupt_session", { sessionId })
                      .then(() => {
                        turnSignal(tab.tabId, { kind: "interrupt", now: Date.now() }); // s813: the watchdog confirms it
                        flushStreamRecordsFor(sessionId); // B373: earlier records land above the row
                        appendSystemMsg("⎯ Interrupt sent");
                        // B621: the same moment as an Esc stop (held messages back to the box, the rewind watch)
                        window.dispatchEvent(new CustomEvent("lc-interrupt-sent", { detail: { sessionId } }));
                      })
                      .catch((err) => console.warn("interrupt failed:", err))
                  }
                />
              )}
              </>
              )}
            </>
  );
}
