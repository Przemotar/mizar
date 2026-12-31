// T1825: the `user` record of the stream-json reducer (tool results, images, pastes, the operator's
// echo). See handle-stream-event.ts.

import { noAnswerNote } from "@/lib/no-answer-note";
import { userContentBlocks, type UserEvent } from "@/lib/stream-json";
import type { RenderedBlock, RawContentBlock } from "@/lib/claude-session";
import { classifyUserTurn } from "@/lib/user-turn-origin";
import { claimPeerPartner, findPeerPartner } from "@/lib/cross-session-message";
import { dedupeImages, imageBlockToRef, imageKey, isImageDimsNote, parseImageRefs } from "@/lib/image-record";
import { noteUnrenderedToolResultFields } from "@/lib/tool-result-fields";
import { scopeBashEditDiffToSession } from "@/lib/bash-edit-diff";
import { useMessageDeliveryStore } from "@/stores/messageDeliveryStore";
import { noteSendConfirmed, turnSignal } from "./pane-machine";
import { compactSummaryText, isCompactedStdout } from "@/lib/compact-card";
import { parsePasteSnippets, parsePastedContent } from "@/lib/paste-snippet";
import { KNOWN_USER_BLOCKS, noteUnknownBlockKind } from "@/lib/protocol-drift";
import {
  attachToolResult,
  attachSkillBody,
  findCombinedUserEcho,
  findLocalUserEcho,
  findSlashCommandEcho,
  claimLocalUserEcho,
  hasPaintedImagesInWindow,
  withoutImageMarkers,
  recordTime,
} from "@/lib/message-reducers";
import { updateCompactCard, type StreamEventContext } from "./event-context";
import {
  findQueuedBubble,
  releaseDequeued,
  releaseQueued,
  settleClaimed,
  settleClaimedTogether,
} from "@/lib/mid-turn-queue";
import { startsTurn } from "@/lib/activity-line";
import { isAsyncLaunchAck } from "@/lib/subagent-list";
import { parseLocalCommandRow } from "@/lib/slash-token";

export function handleUserEvent(ctx: StreamEventContext, evt: UserEvent): void {
  const { tab, sessionId, setMessages, dispatchAuq, pendingSkillBodyRef } = ctx;
  // s839: the compaction SUMMARY is a `user` record (that is how CC feeds it to the model); it belongs
  // to the `/compact` card, not under the operator's name.
  const compactSummary = compactSummaryText(evt);
  if (compactSummary) {
    updateCompactCard(ctx, (d) => ({ ...d, summary: compactSummary }));
    return;
  }
  // s827: `message.content` can be a STRING (CC's `!` bash-mode rows); normalise first.
  const userBlocks = userContentBlocks(evt.message.content);
  // T1645: `text`, `tool_result` and `image` are ALL that occur (MEASURED over 60 transcripts); a
  // fourth kind is drift, for the inspector.
  for (const b of userBlocks) {
    const kind = (b as { type?: string }).type ?? "?";
    if (!(KNOWN_USER_BLOCKS as readonly string[]).includes(kind)) {
      noteUnknownBlockKind(sessionId, "user", kind, b);
    }
  }
  let textBlock = userBlocks.find((b) => b.type === "text") as { type: "text"; text: string } | undefined;
  const toolResults = userBlocks.filter(
    (b): b is { type: "tool_result"; tool_use_id: string; content: string | unknown[]; is_error?: boolean } =>
      b.type === "tool_result"
  );

  // s792: only the ANSWER (its tool_result) or a fresh turn retires the question card.
  // B585 second review (A): background subagents launched (async ack) and reported (notification).
  const allText = userBlocks.map((b) => (b.type === "text" ? (b as { text: string }).text : "")).join("\n");
  const notified = [...allText.matchAll(/<tool-use-id>\s*([A-Za-z0-9_-]+)\s*<\/tool-use-id>/g)].map((m) => m[1]!);
  dispatchAuq({
    kind: "tool-results",
    ids: toolResults.map((r) => r.tool_use_id),
    asyncAgents: toolResults.filter((r) => isAsyncLaunchAck(r.content)).map((r) => r.tool_use_id),
    notified,
  });

  // T569: tool_results FIRST - a Skill result marks the next user text as the skill body. T1746: the
  // outer `toolUseResult` is the ONLY carrier of `bashEditDiff` and of the Edit tool's applied patch.
  const toolMeta = (evt as { toolUseResult?: unknown }).toolUseResult;
  const rawMeta =
    toolMeta && typeof toolMeta === "object" && !Array.isArray(toolMeta)
      ? (toolMeta as Record<string, unknown>)
      : undefined;
  if (rawMeta) noteUnrenderedToolResultFields(rawMeta);
  // s839: CC builds `bashEditDiff` from a REPO-WIDE snapshot, so with two projects in one repo another
  // session's edit arrives in THIS record. Scoped here, where the pane's working dir is known.
  const { meta, foreign } = scopeBashEditDiffToSession(rawMeta, tab.session?.working_dir);
  if (foreign.length > 0) {
    console.debug(
      `[bashEditDiff] dropped ${foreign.length} file(s) outside ${tab.session?.working_dir}:`,
      foreign,
    );
  }

  toolResults.forEach((tr) => {
    const contentStr = typeof tr.content === "string"
      ? tr.content
      : Array.isArray(tr.content)
        ? (tr.content as (RawContentBlock | null)[]).map((c) => (typeof c?.text === "string" ? c.text : "")).join("")
        : "";
    if (contentStr.trimStart().startsWith("Launching skill:")) {
      pendingSkillBodyRef.current = tr.tool_use_id;
    }
    // B664: a refusal because nobody could answer (a background session) - say what and how
    const refused = noAnswerNote(contentStr);
    if (refused) ctx.appendSystemMsg(refused);
    const rawTs = (evt as { timestamp?: unknown }).timestamp;
    const parsedTs = typeof rawTs === "string" ? Date.parse(rawTs) : NaN;
    setMessages((prev) => attachToolResult(prev, tr.tool_use_id, {
      content: tr.content,
      isError: tr.is_error ?? false,
      meta,
      atMs: Number.isFinite(parsedTs) ? parsedTs : Date.now(),
    }));
  });

  // T1746: images, two shapes: inline base64 blocks, and CC's `[Image: source: <path>]` meta row.
  const inlineImages = userBlocks
    .map((b) => imageBlockToRef(b))
    .filter((r): r is NonNullable<typeof r> => r !== null);
  // s836 point 2: ALL `[Image: source: ...]` refs of a row (one was read, the rest printed as text).
  const refParse =
    textBlock && textBlock.type === "text"
      ? parseImageRefs(textBlock.text)
      : { refs: [], rest: "" };
  // s836 point D: ONE picture, ONE thumbnail: both doors deduped by identity (path, else bytes) and
  // attached to the message carrying the text; a standalone bubble only for a record with no text.
  const images = dedupeImages([...inlineImages, ...refParse.refs]);
  const textCarriesImages = Boolean(textBlock && textBlock.type === "text" && images.length > 0);
  // s846 / T1762: CC's own record of his message is THE delivery evidence, confirmed BEFORE the image
  // / paste / dims early returns (a message with a picture aged out to "unknown").
  if (sessionId && textBlock && textBlock.type === "text") {
    useMessageDeliveryStore.getState().confirm(sessionId, textBlock.text);
    // B853: Claude Code has his message - the send's turn is no longer unconfirmed (not a late row of
    // the turn before, its interrupt marker say)
    noteSendConfirmed(tab.tabId, recordTime((evt as { timestamp?: unknown }).timestamp));
    // T1875: a queued bubble whose words come back as a user row went in as its own turn: out of the
    // tray, to the end of the conversation.
    const rowText = textBlock.text;
    // B573 (d) review: a row that begins a turn (not injected context) means every dequeued bubble's
    // turn has begun, whatever words its row carries.
    const beginsTurn = (evt as { isMeta?: unknown }).isMeta !== true && startsTurn(evt.message.content);
    setMessages((prev) => {
      const base = beginsTurn ? releaseDequeued(prev) : prev;
      const idx = findQueuedBubble(base, rowText, true);
      return idx >= 0 ? releaseQueued(base, idx, false) : base;
    });
  }
  if (images.length > 0 && !textCarriesImages) {
    setMessages((prev) => hasPaintedImagesInWindow(prev) ? prev : [
      ...prev,
      {
        id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        role: "user",
        contentBlocks: images.map((img) => ({
          type: "image" as const,
          dataUrl: img.dataUrl,
          path: img.path,
          caption: img.caption,
        })),
        timestamp: Date.now(),
        finalized: true,
      },
    ]);
  }
  // The bracket row IS the image. s836 point 2: only the REFERENCES are swallowed; typed text stays.
  if (refParse.refs.length > 0) {
    if (!refParse.rest) return;
    textBlock = { type: "text", text: refParse.rest };
  }

  // T1779: CC's OWN fold: a long input comes back as `<pasted_content id="…">…</pasted_content id="…">`
  // (MEASURED on 2.1.278), which defeated the echo match. The row becomes his message without the
  // tag and REPLACES the painted bubble's text.
  // B481 (report 2026-11-08-1038): the two paste shapes below are HIS rows. A skill body (or any
  // other injected row) can quote a paste - an end-of-session skill lists his messages - and was drawn
  // as his bubble; it goes on to the skill-body / injected handling instead.
  const mayBeHisPaste = (evt as { isMeta?: unknown }).isMeta !== true && !pendingSkillBodyRef.current;
  if (mayBeHisPaste && textBlock && textBlock.type === "text" && textBlock.text.includes("<pasted_content")) {
    const wrapped = parsePastedContent(textBlock.text);
    if (wrapped.pastes.length > 0) {
      // T1874: a screenshot sent with the paste is in the SAME row (`[Image #N]` in `rest`). B85: a
      // paste never folds.
      const bodyText = [withoutImageMarkers(wrapped.rest), ...wrapped.pastes].filter(Boolean).join("\n").trim();
      const imageBlocks: RenderedBlock[] = images.map((ref) => ({
        type: "image" as const,
        dataUrl: ref.dataUrl,
        path: ref.path,
        caption: ref.caption,
      }));
      const blocks: RenderedBlock[] = bodyText ? [{ type: "text" as const, text: bodyText }] : [];
      const rowText = textBlock.text;
      setMessages((prev) => {
        // T1790: the bubble this row BELONGS to (not "the last user message").
        const idx = findLocalUserEcho(prev, rowText);
        if (idx >= 0) {
          // T1774: the composer drew the pictures; CC's copy would be a second thumbnail.
          const painted = prev[idx]!.contentBlocks.filter((b) => b.type === "image");
          const next = [...prev];
          next[idx] = {
            ...prev[idx]!,
            contentBlocks: [...blocks, ...(painted.length > 0 ? painted : imageBlocks)],
            echoClaimed: true,
          };
          return settleClaimed(next, idx);
        }
        blocks.push(...imageBlocks);
        return [
          ...prev,
          {
            id: `paste-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            role: "user",
            contentBlocks: blocks,
            timestamp: Date.now(),
            finalized: true,
          },
        ];
      });
      return;
    }
  }

  // s836 point 12: a long paste travelled as a snippet FILE; its path becomes a folded "Pasted text ·
  // N lines" block, the typed words around it stay.
  if (mayBeHisPaste && textBlock && textBlock.type === "text") {
    const snippets = parsePasteSnippets(textBlock.text);
    if (snippets.paths.length > 0) {
      setMessages((prev) => [
        ...prev,
        {
          id: `paste-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          role: "user",
          contentBlocks: [
            ...(snippets.rest ? [{ type: "text" as const, text: snippets.rest }] : []),
            ...snippets.paths.map((path) => ({ type: "pasted" as const, path })),
          ],
          timestamp: Date.now(),
          finalized: true,
        },
      ]);
      return;
    }
  }

  // T1751: CC's `[Image: original WxH, displayed at ...]` note is a hint for the model, not a row.
  if (textBlock && textBlock.type === "text" && isImageDimsNote(textBlock.text)) return;

  // B250 B13: `Compacted (ctrl+o to see full summary)` is the terminal's line for the compact card
  // the pane already shows (with its summary); a second row with a dead shortcut folds into it.
  if (textBlock && textBlock.type === "text" && ctx.compactCardIdRef.current) {
    const row = parseLocalCommandRow(textBlock.text);
    if (row?.kind === "stdout" && isCompactedStdout(row.text)) return;
  }

  if (textBlock && textBlock.type === "text") {
    const pendingSkillToolId = pendingSkillBodyRef.current;
    if (pendingSkillToolId) {
      // This user-text is the injected SKILL.md body → attach to the Skill tool_use
      // block (compact chip + preview) instead of a full inline UserTextMessage.
      pendingSkillBodyRef.current = null;
      setMessages((prev) => attachSkillBody(prev, pendingSkillToolId, textBlock.text));
    } else {
      // s797: machinery is not rendered in his voice (markers on the outer line). s827: his own
      // prompt is not rendered twice (the composer's bubble claims the row). T1746: a human-origin
      // row IS his input whichever keyboard typed it (in preview he types in the terminal, and the
      // chip claimed "needs you" mid-turn).
      if (classifyUserTurn(evt).kind === "human") {
        turnSignal(tab.tabId, { kind: "userInput", now: Date.now() });
      }
      // s835 (MEASURED): a row is `[{type:"text"}, {type:"image"}, {type:"image"}]`; every image
      // block is kept, not only the text's.
      const invocation = parseLocalCommandRow(textBlock.text);
      const origin = classifyUserTurn(evt);
      setMessages((prev) => {
        // B282 / B118: another agent's message. Its enqueue may have drawn the card first: pair with
        // it, once; else this record draws the card, marked so its enqueue can pair with it.
        if (origin.kind === "peer") {
          const partner = findPeerPartner(prev, textBlock.text, "peer");
          if (partner >= 0) return claimPeerPartner(prev, partner);
          return [
            ...prev,
            {
              id: `peer-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              role: "user",
              contentBlocks: [{ type: "text", text: textBlock.text }],
              timestamp: Date.now(),
              finalized: true,
              originLabel: origin.label,
              peerPair: { via: "peer", claimed: false },
            },
          ];
        }
        // B57: CC's row for a typed slash command names the command it RAN (`/<plugin>:setup`); his
        // bubble takes that name and absorbs the row.
        if (invocation?.kind === "invocation") {
          const slashIdx = findSlashCommandEcho(prev, invocation.name, invocation.args);
          if (slashIdx >= 0) {
            const ran = invocation.args ? `${invocation.name} ${invocation.args}` : invocation.name;
            const next = [...prev];
            next[slashIdx] = { ...prev[slashIdx]!, contentBlocks: [{ type: "text", text: ran }], echoClaimed: true };
            return settleClaimed(next, slashIdx);
          }
        }
          // T1790: the bubble this row belongs to, by identity.
        const idx = findLocalUserEcho(prev, textBlock.text);
        if (idx >= 0) {
          // The composer already painted this text (without thumbnails - it has no bytes).
          // The pictures belong ON that bubble, not on a second one.
          if (images.length === 0) return settleClaimed(claimLocalUserEcho(prev, idx), idx);
          const target = prev[idx]!;
            // T1774: the composer painted these pictures; CC's echo of the same ones is dropped.
          if (target.contentBlocks.some((b) => b.type === "image")) return settleClaimed(claimLocalUserEcho(prev, idx), idx);
          const have = new Set(
            target.contentBlocks
              .filter((b) => b.type === "image")
              .map((b) => imageKey(b as { dataUrl: string | null; path: string | null })),
          );
          const missing = images.filter((ref) => !have.has(imageKey(ref)));
          if (missing.length === 0) return settleClaimed(claimLocalUserEcho(prev, idx), idx);
          const next = [...prev];
          next[idx] = {
            ...target,
            echoClaimed: true,
            contentBlocks: [
              ...target.contentBlocks,
              ...missing.map((ref) => ({
                type: "image" as const,
                dataUrl: ref.dataUrl,
                path: ref.path,
                caption: ref.caption,
              })),
            ],
          };
          return settleClaimed(next, idx);
        }
        // B583: two queued prompts Claude Code took as ONE turn: its row is exactly their words, in
        // order; his bubbles claim it rather than a third copy of both.
        const together = findCombinedUserEcho(prev, textBlock.text);
        if (together.length > 0) {
          // Review (4): the row's pictures, as on the single-bubble path - when none of the bubbles
          // painted any (T1774: a painted one means CC's copy is a second thumbnail), they go on the
          // bubble that carried the attachment, else the last one.
          const claimed = together.map((i) => prev[i]!);
          if (images.length === 0 || claimed.some((m) => m.contentBlocks.some((b) => b.type === "image"))) {
            return settleClaimedTogether(prev, together);
          }
          const at = together.find((i) => (prev[i]!.attachmentPaths?.length ?? 0) > 0) ?? together.at(-1)!;
          const next = [...prev];
          next[at] = {
            ...prev[at]!,
            contentBlocks: [
              ...prev[at]!.contentBlocks,
              ...images.map((ref) => ({
                type: "image" as const,
                dataUrl: ref.dataUrl,
                path: ref.path,
                caption: ref.caption,
              })),
            ],
          };
          return settleClaimedTogether(next, together);
        }
        return [
          ...prev,
          {
            id: `user-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            role: "user",
            contentBlocks: [
              { type: "text", text: textBlock.text },
              ...images.map((ref) => ({
                type: "image" as const,
                dataUrl: ref.dataUrl,
                path: ref.path,
                caption: ref.caption,
              })),
            ],
            timestamp: Date.now(),
            finalized: true,
            originLabel: classifyUserTurn(evt).label,
          },
        ];
      });
    }
  }
}
