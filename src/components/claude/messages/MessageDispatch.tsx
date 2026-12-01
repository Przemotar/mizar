// One message of the conversation, dispatched by role: a report card, the assistant's blocks, the user's bubble with its images and pastes, a system row.
// B83: split out of `Messages.tsx`.

import { paneTabIdOf } from "@/lib/file-preview-origin";
import { sessionLightbox } from "@/lib/lightbox-session";
import { useState } from "react";
import type { RenderedMessage, RenderedBlock } from "@/lib/claude-session";
import { UserTextMessage } from "./UserTextMessage";
import { ImageMessage } from "./ImageMessage";
import { ImageLightbox, type LightboxImage } from "./ImageLightbox";
import { PastedTextMessage } from "./PastedTextMessage";
import { BackgroundCommandRow } from "./BackgroundCommandRow";
import { backgroundCommandOf, monitorNoticeOf } from "@/lib/task-notification";
import { MonitorEventsRow } from "./MonitorEventsRow";
import type { NotificationGroup } from "@/lib/task-notification-groups";
import { openSubagentWindow } from "@/lib/subagent-window";
import { subagentStateFromReport } from "@/lib/subagent-view";
import { SystemTextMessage } from "./SystemTextMessage";
import { CompactCard } from "./CompactCard";
import type { CompactCardData } from "@/lib/compact-card";
import { useMessageDeliveryStore } from "@/stores/messageDeliveryStore";
import { NewSubagentReportRow } from "@/components/conversation/NewConversation";
import { AssistantBlock } from "./AssistantBlock";
import { ApiErrorActions } from "./ApiErrorActions";
import type { latestApiErrorEnd } from "@/lib/api-error-record";
import type { TurnHooks } from "@/lib/turn-hooks";
import { RewindCard, RewindChip } from "./Rewind";
import type { RewindLoss } from "@/lib/rewind";

/** B633: this message of his can be rewound to; `card` is set while its confirm card is open. */
export interface RewindRow {
  onOpen: () => void;
  card: { loss: RewindLoss; lastTs: number; sameAfter: number } | null;
}

export function MessageDispatch({
  msg,
  verbose,
  isTranscriptMode,
  sessionId,
  notificationGroup,
  isNotification = false,
  stoppedTaskIds,
  apiErrorEnd,
  rewind,
}: {
  msg: RenderedMessage;
  verbose: boolean;
  isTranscriptMode: boolean;
  /** The pane's session (opening a subagent's window from its report row). */
  sessionId?: string;
  /** T1748 item 4a: the report card for this message, or null when an earlier card carries it. */
  notificationGroup?: NotificationGroup | null;
  /** True when this message IS a task notification (so the raw XML must never fall through). */
  isNotification?: boolean;
  /** s852: task ids the session stopped itself - their completion reads "stopped". */
  stoppedTaskIds?: Set<string>;
  /** B622: this message is the newest turn end on an API error - what it lets him do. */
  apiErrorEnd?: ReturnType<typeof latestApiErrorEnd>;
  /** B633: Rewind to here on his bubble (absent: not offered for this row). */
  rewind?: RewindRow;
}) {
  // T1762 (card L21): what may be SAID about this message. Only the launcher's own optimistic
  // bubble (`user-local-*`) can be unconfirmed; everything else came from the transport.
  const deliveryState = useMessageDeliveryStore((st) => st.byBubble[msg.id]?.state ?? null);
  // T1748 item 4a: the report card replaces the box of raw XML. A message whose group is null is
  // a REPEAT for an agent whose card is already on screen — drawing nothing here is what "stack
  // under one header" means.
  if (isNotification) {
    if (!notificationGroup) return null;
    // T1873 item 6: a background shell command's completion is a neutral command row, never a
    // "Subagent failed" card.
    const latestNote = notificationGroup.notifications.at(-1);
    // B492: a Monitor's events are no subagent report.
    if (latestNote && monitorNoticeOf(latestNote)) return <MonitorEventsRow notifications={notificationGroup.notifications} />;
    const bgCommand = backgroundCommandOf(latestNote?.summary ?? null, {
      status: latestNote?.status,
      stopRequested: Boolean(latestNote?.taskId && stoppedTaskIds?.has(latestNote.taskId)),
    });
    if (bgCommand) return <BackgroundCommandRow command={bgCommand} outputFile={latestNote?.outputFile ?? null} />;
    const onOpenWorker = sessionId
      ? (agentId: string) => {
          void openSubagentWindow(
            sessionId,
            agentId,
            notificationGroup.dispatch?.description ?? agentId,
            subagentStateFromReport(notificationGroup.notifications.at(-1)?.status),
          ).catch(() => {});
        }
      : undefined;
    // T1843 M9: a subagent report is one quiet row.
    return (
      <NewSubagentReportRow
        notifications={notificationGroup.notifications}
        dispatch={notificationGroup.dispatch}
        onOpenWorker={onOpenWorker}
      />
    );
  }
  if (msg.role === "assistant") {
    return (
      <div>
        {msg.contentBlocks.map((block, i) => (
          <AssistantBlock
            key={i}
            block={block}
            isFirst={i === 0}
            verbose={verbose}
            isTranscriptMode={isTranscriptMode}
            apiError={Boolean(msg.apiError)}
          />
        ))}
        {/* B622: what this turn end lets him do (Retry, the reset) - the newest one only */}
        {apiErrorEnd && <ApiErrorActions msgId={apiErrorEnd.msgId} info={apiErrorEnd.info} resend={apiErrorEnd.resend} sessionId={sessionId} />}
      </div>
    );
  }
  if (msg.role === "user") {
    const textBlock = msg.contentBlocks.find((b) => b.type === "text") as
      | { type: "text"; text: string }
      | undefined;
    // T1746 item 9 (s832): a user turn can be a screenshot with no words at all — the old
    // `if (!textBlock) return null` dropped the whole row, which is half of why an attached
    // image was invisible.
    const imageBlocks = msg.contentBlocks.filter(
      (b): b is Extract<RenderedBlock, { type: "image" }> => b.type === "image",
    );
    // s836 point 12: long pastes that travelled as snippet files.
    const pastedBlocks = msg.contentBlocks.filter(
      (b): b is Extract<RenderedBlock, { type: "pasted" }> => b.type === "pasted",
    );
    if (!textBlock && imageBlocks.length === 0 && pastedBlocks.length === 0) return null;
    return (
      <>
        {textBlock && (() => {
        const bubble = (
        <UserTextMessage
          text={textBlock.text}
          addMargin
          timestamp={msg.timestamp}
          originLabel={msg.originLabel}
          /* T1762: only a bubble the LAUNCHER painted can be unconfirmed - a bubble built from the
             transcript is, by construction, the transport's own record of the message. */
          deliveryState={deliveryState}
          insertedMidTurn={msg.midTurn === "inserted"}
          unreadAtStop={msg.unreadAtStop}
          stoppedCall={msg.stoppedCall}
          /* B282: the enqueue drew it, or paired with it - queued while a turn ran. */
          peerMidTurn={!!msg.peerPair && (msg.peerPair.via === "enqueue" || msg.peerPair.claimed)}
        />
        );
        // B633: the action sits beside his bubble (shown on hover), the card in place under it - only
        // for a message Claude Code has (a send not confirmed, refused or held is not in its list)
        if (!rewind || !sessionId || (deliveryState && deliveryState !== "delivered")) return bubble;
        return (
          <>
            <div className={`lc-rw-row${rewind.card ? " is-target" : ""}`} data-testid="rewind-row" data-msg-id={msg.id}>
              {!rewind.card && <RewindChip onOpen={rewind.onOpen} />}
              {bubble}
            </div>
            {rewind.card && <RewindCard sessionId={sessionId} msg={msg} loss={rewind.card.loss} lastTs={rewind.card.lastTs} sameAfter={rewind.card.sameAfter} />}
          </>
        );
        })()}
        {/* s835 (owner, live): a message with two pasted images rendered ONE thumbnail — the live
            path built the bubble from the text block alone. Every image block renders now, and they
            sit in one wrapping strip so several of them stay a strip, not a column. */}
        {imageBlocks.length > 0 && (
          <UserMessageImages
            images={imageBlocks.map((b) => ({
              dataUrl: b.dataUrl,
              path: b.path,
              caption: b.caption,
            }))}
          />
        )}
        {/* B75: an image sent alone has no text bubble to carry its delivery line. Only `unsent` is
            drawn here - the one state the launcher KNOWS (the placeholder still sits in Claude
            Code's input line); a record of an image-only message may carry no text to confirm. */}
        {!textBlock && deliveryState === "unsent" && (
          <div
            data-testid="delivery-unsent"
            title="The image is still in Claude Code's input line - the session never received it. Use Send in the bar under the conversation."
            style={{
              marginLeft: "auto",
              width: "fit-content",
              marginTop: 4,
              fontSize: 11,
              letterSpacing: "0.04em",
              textTransform: "uppercase",
              color: "var(--fg-secondary)",
            }}
          >
            not sent - still in claude's input line
          </div>
        )}
        {pastedBlocks.length > 0 && (
          <div
            data-testid="user-message-pastes"
            style={{ marginLeft: "auto", width: "fit-content", maxWidth: "80%" }}
          >
            {pastedBlocks.map((b, i) => (
              <PastedTextMessage key={`paste-${i}`} path={b.path} text={b.text} />
            ))}
          </div>
        )}
      </>
    );
  }
  if (msg.role === "system") {
    const sysBlock = msg.contentBlocks[0] as
      | { type: "system"; text: string; title?: string; hooks?: TurnHooks }
      | { type: "compact"; data: CompactCardData }
      | undefined;
    if (!sysBlock) return null;
    // s839 obs 15b: `/compact`'s result is a BLOCK the terminal draws (the Compacted line, the
    // files it re-read, and a pointer to the summary), not a one-line note.
    if (sysBlock.type === "compact") return <CompactCard data={sysBlock.data} />;
    return <SystemTextMessage text={sysBlock.text} title={sysBlock.title} hooks={sysBlock.hooks} />;
  }
  return null;
}

/**
 * s836 point J - the images of ONE message, plus the full-screen preview they open into.
 *
 * The strip owns the lightbox because the arrow keys walk THIS message's images: a lightbox held
 * by each thumbnail could only ever show one.
 */
function UserMessageImages({ images }: { images: LightboxImage[] }) {
  // B248: the preview walks the conversation's pictures (lib/lightbox-session)
  const [lightbox, setLightbox] = useState<{ images: LightboxImage[]; index: number; origin: DOMRect | null; tabId?: string } | null>(null);
  return (
    <>
      <div
        data-testid="user-message-images"
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 6,
          marginTop: 8,
          marginLeft: "auto",
          width: "fit-content",
          maxWidth: "80%",
          justifyContent: "flex-end",
        }}
      >
        {images.map((img, i) => (
          <ImageMessage
            key={`img-${i}`}
            image={img}
            onOpen={(origin, dataUrl, el) => {
              // The thumbnail resolved the file; the preview shows exactly what it shows.
              images[i] = { ...img, dataUrl };
              setLightbox({ ...sessionLightbox(el, images, i), origin, tabId: paneTabIdOf(el) });
            }}
          />
        ))}
      </div>
      {lightbox && (
        <ImageLightbox
          images={lightbox.images}
          index={lightbox.index}
          origin={lightbox.origin}
          onIndex={(next) => setLightbox({ ...lightbox, index: next })}
          onClose={() => setLightbox(null)}
          fromTabId={lightbox.tabId}
        />
      )}
    </>
  );
}
