// T1825: the composer's self-contained effects - the textarea auto-grow, the library-prompt insert,
// the broadcast banner and the composer width measurement. Moved out of PaneInput.tsx unchanged;
// each hook is called where its state and effects stood, so the effect order is the same.

import { inTextField } from "@/lib/app-shell/global-shortcuts";
import { anyDialogOpen } from "@/components/ui/Dialog";
import { useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import { draftToBox } from "@/lib/stop-draft";
import { useTabsStore } from "@/stores/tabsStore";
import { NARROW_COMPOSER_PX } from "@/lib/narrow-layout";
import { useQueueStore } from "@/stores/queueStore";
import { COMPOSER_SEND_EVENT, type ComposerSendDetail } from "@/lib/composer-send";
import type { ParkedAttachment } from "@/lib/waiting-room";

export function useAutoGrow(inputRef: RefObject<HTMLTextAreaElement | null>, text: string, remount?: unknown) {
  // Auto-grow textarea to fit content (1 line → up to CSS max-height, then scrolls).
  // Resets to 1 line when cleared after send. User pref session 246.
  //
  // T1769 point 5 (owner, s845 15:59): "in one pane the empty composer was about three lines tall
  // until I typed". The measurement above runs ONLY when the text changes, and it writes an inline
  // pixel height. A composer measured at a width it does not have - a pane that mounted in a
  // background tab, a pane whose column was just resized - wraps its content differently, so the
  // height it stored belongs to another layout and nothing re-measures it until the next
  // keystroke. The fit is re-run whenever the box's WIDTH changes (never on its own height, which
  // this effect sets and which would loop).
  //
  // B107 (owner 2026-10-09, screenshot): text typed, a question card arrives, the card goes - and
  // the box came back one line tall with the whole message in it. The card REPLACES the composer
  // (L12 point 5), so the textarea is unmounted and a new one mounts with the same text: the
  // effect keyed on the text alone never ran for the new element, and its ResizeObserver still
  // watched the detached one. `remount` (the question lock) re-runs the fit for the new box.
  const lastFitWidth = useRef(0);
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    lastFitWidth.current = 0;
    // B29: an EMPTY box's scrollHeight counts its placeholder, which is painted transparent (the
    // visible hint is `.lc-input-hint`) but still wraps - a pane with the long "broadcast" hint grew
    // a line taller than its neighbours with nothing in it. Measure the empty box without it.
    // B500 (report 2026-11-09-0919, measured): `height: auto` shrank a multi-line box to one line for
    // the measure, the scrollHeight read laid the PANE out at that size - the transcript a line
    // taller - and the browser clamped a follower's scrollTop to the new maximum (14 px short of the
    // end); the box grew back and B480's re-pin scrolled to the end again: a jump on every key. The
    // box's parent holds its height while the box is measured, so the pane never sees the collapse.
    const fit = () => {
      const placeholder = el.value === "" ? el.getAttribute("placeholder") : null;
      if (placeholder !== null) el.removeAttribute("placeholder");
      const holder = el.parentElement;
      const heldMin = holder?.style.minHeight ?? "";
      if (holder) holder.style.minHeight = `${holder.offsetHeight}px`;
      // B507 (B500's regression, 2026-11-09): `auto` inside the held parent let the box stretch to
      // the held height, so the measure read the old height and the box never shrank. An explicit
      // 0 px is not stretched; scrollHeight is then the text's own height (the CSS min-height keeps
      // one line).
      el.style.height = "0px";
      el.style.height = `${el.scrollHeight}px`;
      if (holder) holder.style.minHeight = heldMin;
      if (placeholder !== null) el.setAttribute("placeholder", placeholder);
    };
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? el.clientWidth;
      if (Math.abs(w - lastFitWidth.current) < 0.5) return;
      lastFitWidth.current = w;
      fit();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [text, remount, inputRef]);
}

/** Inserts that hand his own words back (an interrupt's rewind, a refused send, a queued message,
 *  an unknown command, Claude Code's input line moved over). */
const GIVE_BACK = new Set(["interrupted", "refused-send", "queued", "unknown-command", "hook-blocked", "tui-composer", "stop-draft", "rewind"]);

const squash = (s: string) => s.replace(/\s+/g, "");

/**
 * The box's text after an insert: at the end of the existing text, or in its place when the box is
 * empty. B77: dropped file paths are part of a sentence, so they follow after one space, not a
 * blank line. B256 (owner report 2026-10-20 11:55): Esc before a reply, he fixed the message that
 * came back and sent it - the launcher sent `<old>\n\n<new>` (62 bytes, Claude Code's own line was
 * already empty), so the box held the old text twice and the fix went into one copy. Words handed
 * back that the box already holds are never added again.
 */
export function mergeInsert(prev: string, content: string, o: { inline?: boolean; name?: string } = {}): string {
  if (!prev.trim()) return content;
  if (o.name && GIVE_BACK.has(o.name) && squash(prev).includes(squash(content))) return prev;
  if (o.inline) return prev.replace(/\s*$/, " ") + content;
  return prev + "\n\n" + content;
}

/**
 * B430 stage 3: Undo of an insert (the review "Send N comments" put below his text): the inserted
 * text and the blank line before it go; text he wrote around it stays. An insert he already edited
 * is no longer found verbatim and is left alone (his edits win).
 */
export function removeInsert(text: string, content: string): string {
  if (!content) return text;
  const i = text.lastIndexOf(content);
  if (i < 0) return text;
  const before = text.slice(0, i).replace(/\n\n$/, "");
  return before + text.slice(i + content.length);
}

/**
 * B866 (a tester's first minute): a click on a project opened its pane and left the focus on the
 * project's button, so the first words typed were lost and every space pressed the button again: one
 * more session each. A pane that just arrived takes the focus into its box with its first frame -
 * never out of a text field, a terminal or an open dialog.
 */
export function useArrivalFocus(tabId: string, inputRef: RefObject<HTMLTextAreaElement | null>) {
  useEffect(() => {
    const s = useTabsStore.getState();
    const box = inputRef.current;
    if (s.arrivedTabId !== tabId || s.activeTabId !== tabId || !box || box.disabled) return;
    if (!inTextField() && !anyDialogOpen()) box.focus({ preventScroll: true });
    // the pane's first frame only: a later arrival is another pane's
  }, [tabId, inputRef]);
}

export function useInsertPrompt(
  tabId: string,
  setText: Dispatch<SetStateAction<string>>,
  inputRef: RefObject<HTMLTextAreaElement | null>,
  text?: string,
) {
  // B430 stage 3: the box's text now, so a removal can say whether it found the insert
  const textRef = useRef(text ?? "");
  textRef.current = text ?? "";
  // Session 185 T468: insert a prompt from the library into the textarea. Only when this pane
  // is active (focus convention — insert into the selected pane, NOT all of them).
  useEffect(() => {
    const onInsert = (e: Event) => {
      const detail = (e as CustomEvent<{ name: string; content: string; tabId?: string; inline?: boolean; handled?: boolean }>).detail;
      if (!detail?.content) return;
      // T1875: the tray's Edit names its own pane; a library prompt goes to the active one.
      const target = detail.tabId ?? useTabsStore.getState().activeTabId;
      if (target !== tabId) return;
      // B430: the sender learns a box took it (no composer mounted = nobody sets this)
      detail.handled = true;
      setText((prev) => mergeInsert(prev, detail.content, { inline: detail.inline, name: detail.name }));
      inputRef.current?.focus();
    };
    // B430 stage 3: the review's Undo takes its insert back out of this pane's box.
    const onRemove = (e: Event) => {
      const detail = (e as CustomEvent<{ content: string; tabId: string; removed?: boolean }>).detail;
      if (!detail?.content || detail.tabId !== tabId) return;
      if (removeInsert(textRef.current, detail.content) === textRef.current) return; // edited: left alone
      detail.removed = true;
      setText((prev) => removeInsert(prev, detail.content));
    };
    window.addEventListener("lc-insert-prompt", onInsert);
    window.addEventListener("lc-remove-insert", onRemove);
    return () => {
      window.removeEventListener("lc-insert-prompt", onInsert);
      window.removeEventListener("lc-remove-insert", onRemove);
    };
  }, [tabId, inputRef, setText]);
}

/** R07: `skipped` = panes left out because a question was open or a turn was running. */
export interface BroadcastResult {
  count: number;
  total: number;
  skipped?: number;
}

export function useBroadcastBanner() {
  // Session 185 proactive: broadcast toast — 3-sec banner after `lc-broadcast-confirm`.
  // Pure UI-level (no toast lib dep), self-clears.
  const [broadcastBanner, setBroadcastBanner] = useState<BroadcastResult | null>(null);
  const broadcastTimerRef = useRef<number | undefined>(undefined);
  useEffect(() => {
    const onConfirm = (e: Event) => {
      const detail = (e as CustomEvent<BroadcastResult>).detail;
      if (!detail) return;
      // The `return () => clearTimeout` of an event handler is discarded by addEventListener —
      // the old code never cancelled the timer, so rapid broadcasts stacked timers and a late
      // one fired setState on an unmounted pane (s545). Track + clear via a ref instead.
      window.clearTimeout(broadcastTimerRef.current);
      setBroadcastBanner(detail);
      broadcastTimerRef.current = window.setTimeout(() => setBroadcastBanner(null), 3000);
    };
    window.addEventListener("lc-broadcast-confirm", onConfirm);
    return () => {
      window.removeEventListener("lc-broadcast-confirm", onConfirm);
      window.clearTimeout(broadcastTimerRef.current);
    };
  }, []);
  return broadcastBanner;
}

export function useNarrowComposer() {
  // s836 point 14 / F9: the composer's OWN width decides the hint, not the window's - the same
  // pane is wide in a single-pane layout and narrow next to a file drawer. B395: only the side of
  // NARROW_COMPOSER_PX it is on is state (a resize re-rendered the composer on every pixel), and the
  // observer's own box is read (a read of the element forced a layout mid-resize).
  const composerRef = useRef<HTMLDivElement | null>(null);
  const [narrowComposer, setNarrowComposer] = useState<boolean | null>(null);
  useEffect(() => {
    const el = composerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.borderBoxSize?.[0]?.inlineSize ?? el.getBoundingClientRect().width;
      setNarrowComposer(w < NARROW_COMPOSER_PX);
    });
    ro.observe(el);
    setNarrowComposer(el.getBoundingClientRect().width < NARROW_COMPOSER_PX);
    return () => ro.disconnect();
  }, []);
  return { composerRef, narrowComposer };
}

/** B621 / B622 (lib/composer-send.ts): a message sent for him from outside the box - a held slash
 *  command at the turn's end, a Retry of his last message - goes through this pane's own send path
 *  (Mizar's handling of a command, its bubble), its files with it. Not while a subagent's view is
 *  open (the box's words are for that subagent there; the caller writes it raw, as before). Refused,
 *  it goes into the box (nothing of his is lost, nothing loops); a failed write puts it back at the
 *  queue head; taken, the caller goes on. */
export function useComposerSendRunner(
  tabId: string,
  send: (text: string, attachments: ParkedAttachment[]) => Promise<boolean>,
  relaying: boolean,
) {
  const sendRef = useRef(send);
  sendRef.current = send;
  const relayingRef = useRef(relaying);
  relayingRef.current = relaying;
  useEffect(() => {
    const onRun = (e: Event) => {
      const detail = (e as CustomEvent<ComposerSendDetail>).detail;
      if (!detail || detail.tabId !== tabId || relayingRef.current) return;
      detail.handled = true;
      const { item } = detail;
      const files = (item.attachmentPaths ?? []).map((path) => ({ path, name: path.split(/[\\/]/).pop() ?? path }));
      sendRef.current(item.text, files).then(
        (taken) => {
          if (taken) return detail.done();
          draftToBox(tabId, { text: item.text, attachmentPaths: item.attachmentPaths ?? [] }, "queued");
          detail.refused?.();
        },
        (err) => {
          console.warn("[held command] send failed", err);
          useQueueStore.getState().unshift(tabId, item);
        },
      );
    };
    window.addEventListener(COMPOSER_SEND_EVENT, onRun);
    return () => window.removeEventListener(COMPOSER_SEND_EVENT, onRun);
  }, [tabId]);
}
