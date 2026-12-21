// The transcript's scroll position has ONE owner (B643 / the plan's consolidation MZ-2, his word 2026-11-25).
// Every move of the transcript goes through `transcriptScroll(el).request(intent, reason)`: the end, Virtuoso's
// last row, a row at the top, a move by some pixels. What asks for a move:
//   - following the end (B146, B373, B456, B480): `useFollowEnd`
//   - the pin after a resume and the End button's settle (T569, s813, R39, T1770 F6, B467)
//   - the place kept across a pane or composer resize (B27, B214, B363, B395, B467): `useLayoutAnchor`
//   - the place kept across Collapse all / a turn's fold (B183 13, B415): `keepPlace`
//   - the End button, "away from the end" and his send (T1769, B183 24, B244): `useEndControl`
// Before this file (2026-11-25) these lived in stream-scroll.ts, use-layout-anchor.ts and StreamView's own
// use-stream-scroll.ts (two hooks both named useStreamScroll), 15 writes in four files; the recurrences
// were B27, B146, B214, B363, B467, B480, B500, B507 (and B543 open).
//
// "At the end" has one threshold, END_PX (the last pixel shows). Two other distances are not "at the end":
// NEAR_END_PX is how close a resize still keeps the end (the footer row and padding sit there), and
// FOLLOW_REENGAGE_PX is the hysteresis of following (a browser clamp moved the view up 8-88 px).

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { VirtuosoHandle } from "react-virtuoso";
import { usePaneExpandStore } from "@/stores/paneExpandStore";
import { EASE_OUT, MOTION_MOVE_MS, motionEnabled } from "@/lib/motion";

// ---------------------------------------------------------------------------------------------- the owner

/** What a move asks for. */
export type ScrollIntent =
  | { kind: "end" } // the scroller's true end, past the footer and padding
  | { kind: "last-row" } // Virtuoso's last row at the bottom (its heights may still be estimates)
  | { kind: "row"; index: number } // a Virtuoso row at the top
  | { kind: "by"; px: number }; // the content moves by px (a kept place)

export interface TranscriptScroll {
  readonly el: HTMLElement;
  /** Virtuoso's handle, bound by the list (Messages). */
  virtuoso: RefObject<VirtuosoHandle | null>;
  /** The one writer of this scroller's position. `reason` names who asked (kept as `lastReason`). */
  request(intent: ScrollIntent, reason: string): void;
  lastReason: string;
  /** The End button and his send (bound by useEndControl while the list is mounted). */
  jumpToEnd(): void;
}

const owners = new WeakMap<HTMLElement, TranscriptScroll>();

/** The owner of `el`'s scroll position (one per scroller). */
export function transcriptScroll(el: HTMLElement): TranscriptScroll {
  const s = owners.get(el);
  if (s) return s;
  const owner: TranscriptScroll = {
    el,
    virtuoso: { current: null },
    lastReason: "",
    jumpToEnd: () => {},
    request(intent, reason) {
      owner.lastReason = reason;
      if (intent.kind === "end") el.scrollTo({ top: el.scrollHeight });
      else if (intent.kind === "last-row") owner.virtuoso.current?.scrollToIndex({ index: "LAST", align: "end" });
      else if (intent.kind === "row") owner.virtuoso.current?.scrollToIndex({ index: intent.index, align: "start" });
      else el.scrollTop += intent.px;
    },
  };
  owners.set(el, owner);
  return owner;
}

// ------------------------------------------------------------------------------------------- geometry

/** At the end: the last pixel shows. */
export const END_PX = 1;
/** A resize keeps the end for a reader this close to it (the footer row and padding sit there). */
export const NEAR_END_PX = 24;
/** B146: following resumes within this distance of the end (the browser's own clamp moves 8-88 px). */
export const FOLLOW_REENGAGE_PX = 120;

export const distanceFromEnd = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight;
/** B395: the scroller shows its last pixel (a settle step has nothing to move). */
export const isAtEnd = (el: HTMLElement) => distanceFromEnd(el) <= END_PX;
/** B640: the end is within one screen - the last row is drawn, so its height is measured, not estimated. */
const nearEnd = (el: HTMLElement) => distanceFromEnd(el) <= el.clientHeight;

// ------------------------------------------------------------------------------- following the end

/** How long after an upward gesture a scroll near the end still counts as part of that gesture. */
export const UP_GESTURE_MS = 300;
/** B480: how long after his last wheel / scrolling key / pointer on the transcript a move up is his. */
export const READER_HAND_MS = 800;
/** B480: when the end is pinned again after the page moved a follower up (ms after the move). */
export const PAGE_MOVE_REPIN_MS = [16, 50, 120, 250];
/** B834: how long after the conversation's height changed a move up is the list's own correction. */
export const LIST_MOVE_MS = 500;
/** R39: consecutive 100 ms reads with no height change that end the post-resume height watch. */
export const HEIGHT_WATCH_STABLE_TICKS = 30;

/**
 * B146: following the end is the READER'S INTENT, not a measurement. It starts when the reader reaches the
 * end; only a reading gesture (wheel up, a scrolling key outside a text field, a scrollbar drag, a jump to an
 * earlier message) ends it. `movedUpPx` = how far the view moved up beyond what the content shrank.
 * B480: `readerHand` - his hand is on the transcript now or within READER_HAND_MS; a view that moved up with
 * no hand on it was moved by the page itself (a paste into a composer at full height moved it 171 px).
 */
export function followAfterScroll(following: boolean, distance: number, msSinceUpGesture: number, movedUpPx = 0, readerHand = true): boolean {
  if (distance <= END_PX) return true;
  if (msSinceUpGesture < UP_GESTURE_MS) return false;
  if (distance <= FOLLOW_REENGAGE_PX) return true;
  if (movedUpPx > 2) return readerHand ? false : following;
  return following;
}

/** A key that scrolls the transcript up - unless it was typed into a text field. */
export function isReadingKey(e: Pick<KeyboardEvent, "key" | "target">): boolean {
  if (e.key !== "PageUp" && e.key !== "ArrowUp" && e.key !== "Home") return false;
  const t = e.target as HTMLElement | null;
  if (!t || typeof t.closest !== "function") return true;
  return !t.closest("input, textarea, select, [contenteditable=''], [contenteditable='true'], .xterm");
}

/** R39: one tick of the post-resume height watch - pin to the new bottom, wait, or stop for good. */
export function heightWatchTick(state: { lastHeight: number; stableTicks: number }, height: number, anchored: boolean, userReadingRecently: boolean): "pin" | "wait" | "stop" {
  if (!anchored) return "stop";
  if (userReadingRecently) return "wait";
  if (height !== state.lastHeight) {
    state.lastHeight = height;
    state.stableTicks = 0;
    return "pin";
  }
  return ++state.stableTicks >= HEIGHT_WATCH_STABLE_TICKS ? "stop" : "wait";
}

/**
 * B83: one settle schedule toward the TRUE end: Virtuoso lands on ESTIMATED heights, so one jump stops
 * short. Pin at each delay until the view is at the end twice in a row; `skip` lets a pin step aside.
 */
function settleToEnd(owner: TranscriptScroll, delays: number[], reason: string, skip?: () => boolean): () => void {
  let cancelled = false;
  let stableRuns = 0;
  const pin = () => {
    if (cancelled || skip?.()) return;
    // B640: near the end the last row is drawn and measured: the end alone (the last row aligned
    // first stopped 8 px short of the footer, so every pin was two scrolls and two list renders)
    if (nearEnd(owner.el)) {
      owner.request({ kind: "end" }, reason);
      stableRuns = isAtEnd(owner.el) ? stableRuns + 1 : 0;
      return;
    }
    owner.request({ kind: "last-row" }, reason);
    requestAnimationFrame(() => {
      if (cancelled) return;
      owner.request({ kind: "end" }, reason);
      stableRuns = isAtEnd(owner.el) ? stableRuns + 1 : 0;
    });
  };
  const timers = delays.map((d) => window.setTimeout(() => stableRuns < 2 && pin(), d));
  return () => {
    cancelled = true;
    timers.forEach((t) => window.clearTimeout(t));
  };
}

/**
 * Following the end: the post-resume pin, the reader's scroll-up that suspends it, stick-to-bottom while
 * streaming, the re-pin when a turn ends. `atBottomRef` is the follow intent (B146).
 */
function useFollowEnd({
  virtuosoRef,
  atBottomRef,
  scrollParent,
  messages,
  unitCount,
  turnInProgress,
  scrollToEndKey,
  listRef,
}: {
  virtuosoRef: RefObject<VirtuosoHandle | null>;
  atBottomRef: RefObject<boolean>;
  scrollParent: HTMLElement | null | undefined;
  messages: unknown;
  unitCount: number;
  turnInProgress: boolean;
  /** T569: bumped after a bulk load (a resume) - pin to the end on a settle schedule. */
  scrollToEndKey: number | undefined;
  /** B146: the list itself (Virtuoso's box), watched for growth between message changes. */
  listRef?: RefObject<HTMLElement | null>;
}): void {
  // s811: an UPWARD gesture means "reading history" - stick-to-bottom pauses for a beat.
  const lastUpScrollTs = useRef(0);
  // T569 / s813: after a resume every messages change re-pins until his first upward gesture.
  const resumeAnchorRef = useRef(false);
  // B373: settles a scroll read still waiting for its frame, so a pin never acts on a stale intent.
  const settleScrollReadRef = useRef<() => void>(() => {});
  if (scrollParent) transcriptScroll(scrollParent).virtuoso = virtuosoRef;

  // B762 (the in-view frame check): the pin's first step before the first paint - a restored last
  // screen's first frame stood at the view's top (the banner alone) and reached its end a frame later
  useLayoutEffect(() => {
    if (!scrollToEndKey || unitCount === 0 || !scrollParent || Date.now() - lastUpScrollTs.current < 1500) return;
    transcriptScroll(scrollParent).request({ kind: "end" }, "resume pin");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollToEndKey]);

  useEffect(() => {
    if (!scrollToEndKey || unitCount === 0 || !scrollParent) return;
    const owner = transcriptScroll(scrollParent);
    let cancelled = false;
    resumeAnchorRef.current = true;
    const reading = () => Date.now() - lastUpScrollTs.current < 1500;
    const stopPins = settleToEnd(owner, [0, 120, 300, 600, 1000, 1600], "resume pin", reading);
    // s813 / R39: after a resume the height keeps growing with no messages change; while the anchor is
    // armed a growth re-pins, and the watch ends after 3 s with no growth or when the anchor is released.
    const watch = { lastHeight: 0, stableTicks: 0 };
    const heightWatch = window.setInterval(() => {
      if (cancelled) return;
      const step = heightWatchTick(watch, scrollParent.scrollHeight, resumeAnchorRef.current, reading());
      if (step === "pin") owner.request({ kind: "end" }, "resume height watch");
      else if (step === "stop") window.clearInterval(heightWatch);
    }, 100);
    return () => {
      cancelled = true;
      stopPins();
      window.clearInterval(heightWatch);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollToEndKey]);

  useEffect(() => {
    if (!scrollParent) return;
    const owner = transcriptScroll(scrollParent);
    // B146: every reading gesture ends following.
    const markReading = () => {
      lastUpScrollTs.current = Date.now();
      resumeAnchorRef.current = false;
      atBottomRef.current = false;
    };
    // B480: his hand on the transcript - a wheel either way, a scrolling key, a pointer held in it.
    let lastHandTs = 0;
    let pointerHeld = false;
    const hand = () => {
      lastHandTs = Date.now();
    };
    const readerHand = () => pointerHeld || Date.now() - lastHandTs < READER_HAND_MS;
    // B480: he types or pastes in this pane's text field (elsewhere a move up still ends following).
    const typingHere = () => {
      const a = document.activeElement;
      if (!a || !a.matches("textarea, input, [contenteditable='true'], [contenteditable='']")) return false;
      const pane = scrollParent.closest(".lc-pane");
      return !!pane && pane.contains(a);
    };
    const onWheel = (e: WheelEvent) => {
      hand();
      if (e.deltaY < 0) markReading();
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!isReadingKey(e)) return;
      hand();
      markReading();
    };
    const onPointerDown = (e: PointerEvent) => {
      pointerHeld = true;
      hand();
      if (e.offsetX > scrollParent.clientWidth) markReading(); // a scrollbar drag begins
    };
    // B870 (1): a row he opens at the end stays under his pointer and its contents go down from it;
    // the end pinned instead threw the row up and away. Opening is reading, so following ends until he
    // is at the end again. A fold at the end can only bring the row down.
    const onOpen = (e: MouseEvent) => {
      const row = (e.target as Element | null)?.closest?.<HTMLElement>("[aria-expanded='false']:not([aria-haspopup])");
      // a row of the conversation: the live line in the list's footer shows all of itself (B470)
      if (!row?.closest("[data-index]") || !atBottomRef.current) return;
      const at = row.getBoundingClientRect().top;
      atBottomRef.current = false;
      resumeAnchorRef.current = false;
      let frames = 0;
      const hold = () => {
        if (!row.isConnected) return;
        const moved = row.getBoundingClientRect().top - at;
        if (Math.abs(moved) >= 1) owner.request({ kind: "by", px: moved }, "keep the opened row");
        if (++frames <= KEEP_FRAMES) requestAnimationFrame(hold);
        else if (isAtEnd(scrollParent)) atBottomRef.current = true; // nothing opened below the view
      };
      requestAnimationFrame(hold);
    };
    const onPointerUp = () => {
      if (!pointerHeld) return;
      pointerHeld = false;
      hand();
    };
    // B834: while rows come in, the list moves the view itself (it lands on estimated heights and
    // corrects them), in the panes he is not typing in too - a burst of records left such a pane
    // above its end, following no more.
    let lastGrowth = -Infinity;
    const pageMoves = () => typingHere() || Date.now() - lastGrowth < LIST_MOVE_MS;
    // B373: the geometry is read once per frame, in the frame's own rAF; `movedUp` telescopes.
    let prevTop = scrollParent.scrollTop;
    let prevHeight = scrollParent.scrollHeight;
    let readFrame = 0;
    const readScroll = () => {
      readFrame = 0;
      const { scrollTop, scrollHeight } = scrollParent;
      const movedUp = prevTop - scrollTop - (prevHeight - scrollHeight);
      if (scrollHeight !== prevHeight) lastGrowth = Date.now();
      prevTop = scrollTop;
      prevHeight = scrollHeight;
      const dist = distanceFromEnd(scrollParent);
      const was = atBottomRef.current;
      const handOn = readerHand();
      if (handOn && movedUp !== 0) hand(); // momentum under his hand stays his
      atBottomRef.current = followAfterScroll(was, dist, Date.now() - lastUpScrollTs.current, movedUp, handOn || !pageMoves());
      // B480: the page moved a follower up with no hand on it - the end comes back over a few frames.
      if (was && atBottomRef.current && movedUp > 2 && dist > END_PX) repinAfterPageMove();
    };
    let repinTimers: number[] = [];
    const repinAfterPageMove = () => {
      repinTimers.forEach((t) => window.clearTimeout(t));
      const pin = () => {
        if (!atBottomRef.current || readerHand() || !pageMoves()) return;
        if (!isAtEnd(scrollParent)) owner.request({ kind: "end" }, "page moved a follower up");
      };
      pin();
      repinTimers = PAGE_MOVE_REPIN_MS.map((d) => window.setTimeout(pin, d));
    };
    const onScroll = () => {
      if (!readFrame) readFrame = requestAnimationFrame(readScroll);
    };
    const settleRead = () => {
      if (!readFrame) return;
      cancelAnimationFrame(readFrame);
      readScroll();
    };
    settleScrollReadRef.current = settleRead;
    // B146 / B456: growth (a late measure, a row growing in place) and a shrinking viewport keep a
    // follower at the end, pinned inside the observer's callback (after layout, before paint).
    const pinIfFollowing = () => {
      if (!atBottomRef.current) return;
      if (scrollParent.scrollHeight !== prevHeight) lastGrowth = Date.now();
      settleRead();
      if (!atBottomRef.current || Date.now() - lastUpScrollTs.current < UP_GESTURE_MS) return;
      owner.request({ kind: "end" }, "follow: growth");
    };
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(pinIfFollowing);
    ro?.observe(scrollParent);
    if (listRef?.current) ro?.observe(listRef.current);
    scrollParent.addEventListener("wheel", onWheel, { passive: true });
    window.addEventListener("keydown", onKey);
    scrollParent.addEventListener("pointerdown", onPointerDown);
    scrollParent.addEventListener("click", onOpen, true);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
    scrollParent.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      if (readFrame) cancelAnimationFrame(readFrame);
      repinTimers.forEach((t) => window.clearTimeout(t));
      settleScrollReadRef.current = () => {};
      ro?.disconnect();
      scrollParent.removeEventListener("wheel", onWheel);
      window.removeEventListener("keydown", onKey);
      scrollParent.removeEventListener("pointerdown", onPointerDown);
      scrollParent.removeEventListener("click", onOpen, true);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      scrollParent.removeEventListener("scroll", onScroll);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollParent]);

  // B892: rows that come with a commit are pinned before the frame that draws them. A pin from the observer
  // above moved the view only for the NEXT frame, so every new row was drawn once below the view's edge.
  // Twice: in a microtask, as the list renders its rows in a commit of its own right after this one, and
  // when it then sets its whole height (the space under the last row comes with it).
  const heightWatchRef = useRef<{ box: Element; mo: MutationObserver } | null>(null);
  useLayoutEffect(() => {
    if (!scrollParent || unitCount === 0) return;
    const pin = () => {
      if (!atBottomRef.current) return;
      settleScrollReadRef.current();
      if (!atBottomRef.current || Date.now() - lastUpScrollTs.current < UP_GESTURE_MS || isAtEnd(scrollParent)) return;
      transcriptScroll(scrollParent).request({ kind: "end" }, "follow: new rows");
    };
    queueMicrotask(pin);
    const box = listRef?.current?.querySelector("[data-virtuoso-scroller]");
    if (!box || box === heightWatchRef.current?.box) return;
    heightWatchRef.current?.mo.disconnect();
    const mo = new MutationObserver(pin);
    mo.observe(box, { attributes: true, attributeFilter: ["style"] });
    heightWatchRef.current = { box, mo };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, scrollParent]);
  useLayoutEffect(() => () => {
    heightWatchRef.current?.mo.disconnect();
    heightWatchRef.current = null;
  }, [scrollParent]);

  // Stick to bottom on every messages change while following (Virtuoso's followOutput covers new items
  // only). B456: a follower is pinned by the observer above; this stays for the post-resume anchor while
  // the view is NOT at the end, and where there is no ResizeObserver.
  useEffect(() => {
    if (!scrollParent || unitCount === 0 || (!atBottomRef.current && !resumeAnchorRef.current)) return;
    if (Date.now() - lastUpScrollTs.current < 1500) return;
    if (typeof ResizeObserver !== "undefined" && atBottomRef.current) return;
    const id = requestAnimationFrame(() => {
      // T604: double rAF so Virtuoso applied the new height before the end is read
      requestAnimationFrame(() => {
        settleScrollReadRef.current(); // B373
        if (!atBottomRef.current && !resumeAnchorRef.current) return;
        transcriptScroll(scrollParent).request({ kind: "end" }, "follow: messages changed");
      });
    });
    return () => cancelAnimationFrame(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, scrollParent]);

  // s811: the final answer GROWS after the last pin; on the turn's end, re-pin once more if following.
  const prevTurnInProgress = useRef(turnInProgress);
  useEffect(() => {
    const wasInProgress = prevTurnInProgress.current;
    prevTurnInProgress.current = turnInProgress;
    if (!wasInProgress || turnInProgress || !scrollParent || !atBottomRef.current) return;
    const t = setTimeout(() => {
      if (Date.now() - lastUpScrollTs.current < 1500 || !atBottomRef.current) return;
      transcriptScroll(scrollParent).request({ kind: "end" }, "follow: turn ended");
    }, 220);
    return () => clearTimeout(t);
  }, [turnInProgress, scrollParent, atBottomRef]);
}

// ------------------------------------------------------------------------ the End button and his send

/** B183 (24): after the instant jump, the last screen settles up from this far below (180 ms). */
export const JUMP_SETTLE_PX = 16;
export function settleAfterJump(scroller: HTMLElement | null): void {
  const col = scroller?.firstElementChild as HTMLElement | null | undefined;
  if (!col || !motionEnabled() || typeof col.animate !== "function") return;
  requestAnimationFrame(() => {
    col.animate([{ transform: `translateY(${JUMP_SETTLE_PX}px)` }, { transform: "none" }], { duration: MOTION_MOVE_MS, easing: EASE_OUT });
  });
}

/** T1769 point 8: more than one screen from the end, and what arrived since he left it. */
export interface AwayState {
  away: boolean;
  /** B183 (24): a scroll took him away (the button rises in), not a mount already away. */
  live: boolean;
  newWhileAway: number;
}

/**
 * The End button (T1770 F6: the settle schedule without the "reading" guard) and his send (B244: a
 * message he sends in this pane jumps to the end); "away from the end" for the button (T1769 point 8).
 */
function useEndControl({
  scrollParent,
  atBottomRef,
  messageCount,
  unitCount,
  sessionId,
  onAway,
}: {
  scrollParent: HTMLElement | null | undefined;
  atBottomRef: RefObject<boolean>;
  messageCount: number;
  unitCount: number;
  sessionId?: string | null;
  onAway?: (s: AwayState) => void;
}): void {
  // one copy of "away": kept here in refs, reported to the owner of the button (StreamView) on a change
  const state = useRef<AwayState>({ away: false, live: false, newWhileAway: 0 });
  const countAtLeave = useRef<number | null>(null);
  const report = useRef(onAway);
  report.current = onAway;
  const publish = (next: AwayState) => {
    const s = state.current;
    if (s.away === next.away && s.live === next.live && s.newWhileAway === next.newWhileAway) return;
    state.current = next;
    report.current?.(next);
  };
  const unitsRef = useRef(unitCount);
  unitsRef.current = unitCount;
  const countRef = useRef(messageCount);
  countRef.current = messageCount;
  useEffect(() => {
    const el = scrollParent;
    if (!el) return;
    const owner = transcriptScroll(el);
    let stopSettle = () => {};
    owner.jumpToEnd = () => {
      // B183 (24): the jump is instant, then the last screen settles up
      owner.request({ kind: "end" }, "end button");
      if (unitsRef.current > 0) {
        // B467: asking for the end IS the intent to follow (B146)
        atBottomRef.current = true;
        stopSettle();
        stopSettle = settleToEnd(owner, [0, 120, 300, 600], "end button");
      }
      settleAfterJump(el);
    };
    // R06: the geometry is read at most once per frame, in the frame's own rAF; only where a button
    // shows it (a viewer without onAway reads nothing)
    let frame = 0;
    const read = (live: boolean) => {
      const away = distanceFromEnd(el) > el.clientHeight;
      const s = state.current;
      if (away === s.away) return;
      // the count is of messages that land AFTER he left the end
      countAtLeave.current = away ? countRef.current : null;
      publish({ away, live: away ? live : s.live, newWhileAway: 0 });
    };
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        read(true);
      });
    };
    if (report.current) {
      read(false);
      el.addEventListener("scroll", onScroll, { passive: true });
    }
    return () => {
      el.removeEventListener("scroll", onScroll);
      if (frame) cancelAnimationFrame(frame);
      stopSettle();
      owner.jumpToEnd = () => {};
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollParent]);
  useEffect(() => {
    if (countAtLeave.current === null) return;
    publish({ ...state.current, newWhileAway: Math.max(0, messageCount - countAtLeave.current) });
  }, [messageCount]);
  // B244: every message he sends in this pane jumps to the end, a frame later (its echo row laid out first)
  useEffect(() => {
    if (!sessionId || !scrollParent) return;
    const onSend = (e: Event) => {
      if ((e as CustomEvent<{ sessionId?: string }>).detail?.sessionId !== sessionId) return;
      requestAnimationFrame(() => transcriptScroll(scrollParent).jumpToEnd());
    };
    window.addEventListener("lc-local-user-msg", onSend);
    return () => window.removeEventListener("lc-local-user-msg", onSend);
  }, [sessionId, scrollParent]);
}

// ------------------------------------------------------------ the place kept across a resize or a fold

export type Anchor = { kind: "end" } | { kind: "row"; index: string; offset: number } | null;

/** Where the reader is: at the end, or the first row whose bottom is inside the viewport. */
export function readAnchor(el: HTMLElement): Anchor {
  if (distanceFromEnd(el) <= NEAR_END_PX) return { kind: "end" };
  const top = el.getBoundingClientRect().top;
  for (const row of el.querySelectorAll<HTMLElement>("[data-index]")) {
    const r = row.getBoundingClientRect();
    if (r.bottom > top + 1) return { kind: "row", index: row.getAttribute("data-index") ?? "", offset: r.top - top };
  }
  return null;
}

/**
 * B214: inside a pane that keeps its size the composer grows or shrinks (`composerGrew` px) and the
 * bottom of what he reads stays put; when the pane itself changes size (B27) the top row is kept. B543
 * (his report 2026-11-19, the live trace 30.11: the subagents panel opened 140 px under a reader 511 px
 * above the end and the text moved 140 px up, then down on close): anything else above the composer - a
 * tray he opens, B843: one that comes, goes or folds by itself - keeps the top too: what he reads stays
 * where it is. A follower keeps the end (useLayoutAnchor).
 */
export function anchorForResize(anchor: Anchor, composerGrew: number, paneResized: boolean): Anchor {
  if (!anchor || anchor.kind !== "row" || paneResized || composerGrew === 0) return anchor;
  return { ...anchor, offset: anchor.offset - composerGrew };
}

/** B183 (13): the line he reads - the first row that starts inside the viewport, else the B27 anchor. */
export function readReadingRow(el: HTMLElement): Anchor {
  if (distanceFromEnd(el) <= NEAR_END_PX) return { kind: "end" };
  const box = el.getBoundingClientRect();
  for (const row of el.querySelectorAll<HTMLElement>("[data-index]")) {
    const r = row.getBoundingClientRect();
    if (r.top >= box.top - 1 && r.top < box.bottom) return { kind: "row", index: row.getAttribute("data-index") ?? "", offset: r.top - box.top };
  }
  return readAnchor(el);
}

/** How far the remembered row has drifted from where it was (0: in place, or gone). */
export function anchorDrift(el: HTMLElement, a: Anchor): number {
  if (!a || a.kind !== "row") return 0;
  const row = el.querySelector<HTMLElement>(`[data-index="${a.index}"]`);
  if (!row) return 0;
  return row.getBoundingClientRect().top - el.getBoundingClientRect().top - a.offset;
}

/** Frames the correction checks after the change: React commits, then Virtuoso re-measures. */
const KEEP_FRAMES = 4;

/**
 * B183 (13): the reading row put back after a fold above it, checked over a few frames while Virtuoso
 * re-measures; his own wheel / pointer / key / touch ends the correction.
 */
export function keepPlace(el: HTMLElement, a: Anchor): () => void {
  if (!a || a.kind !== "row") return () => {};
  let frames = 0;
  let raf = 0;
  const TAKEOVER = ["wheel", "pointerdown", "keydown", "touchstart"] as const;
  const stop = () => {
    cancelAnimationFrame(raf);
    for (const t of TAKEOVER) el.removeEventListener(t, stop, true);
  };
  const fix = () => {
    const d = anchorDrift(el, a);
    if (Math.abs(d) >= 1) transcriptScroll(el).request({ kind: "by", px: d }, "keep the reading row");
    if (++frames <= KEEP_FRAMES) raf = requestAnimationFrame(fix);
    else stop();
  };
  for (const t of TAKEOVER) el.addEventListener(t, stop, { capture: true, passive: true, once: true });
  fix();
  return stop;
}

/** B183 (13): keep the line he reads across this pane's "Collapse all" / "Expand all". */
function useKeepPlaceOnExpandAll(scrollParent: HTMLElement | null, sessionId: string | undefined, followRef?: RefObject<boolean>): void {
  const all = usePaneExpandStore((s) => (sessionId ? s.bySession[sessionId] : undefined));
  const pending = useRef<Anchor>(null);
  // the reading row as it was BEFORE the command: the store notifies before React renders
  useEffect(() => {
    const el = scrollParent;
    if (!el || !sessionId) return;
    return usePaneExpandStore.subscribe((s, prev) => {
      if (s.bySession[sessionId] === prev.bySession[sessionId]) return;
      pending.current = followRef?.current ? null : readReadingRow(el);
    });
  }, [scrollParent, sessionId, followRef]);
  useLayoutEffect(() => {
    const a = pending.current;
    pending.current = null;
    if (!scrollParent || !a) return;
    return keepPlace(scrollParent, a);
  }, [all, scrollParent]);
}

/** B415: a reader up in the conversation keeps the line he reads when a turn's groups fold. */
function useKeepPlaceOnTurnEnd(scrollParent: HTMLElement | null, foldPending: boolean, followRef?: RefObject<boolean>): void {
  const [seen, setSeen] = useState(foldPending);
  const pending = useRef<Anchor>(null);
  if (seen !== foldPending) {
    // the render that sees the change reads before React commits the fold
    if (seen && !foldPending && scrollParent && !followRef?.current) pending.current = readReadingRow(scrollParent);
    setSeen(foldPending);
  }
  useLayoutEffect(() => {
    const a = pending.current;
    pending.current = null;
    if (!scrollParent || !a) return;
    return keepPlace(scrollParent, a);
  }, [foldPending, scrollParent]);
}

const SETTLE_MS = [0, 50, 120, 250, 450, 700];

/**
 * B27 (owner 2026-09-29: "the position should stay: at the end if I was at the end, on the same place
 * otherwise"): remember where the reader is while the pane keeps its size, and after it changes size put
 * that back over a few frames (rows keep measuring); an upward wheel stops it. `followRef` (B146): a
 * follower keeps the END whatever row the last settled read saw.
 */
function useLayoutAnchor(scrollParent: HTMLElement | null, virtuosoRef: RefObject<VirtuosoHandle | null>, followRef?: RefObject<boolean>): void {
  useEffect(() => {
    const el = scrollParent;
    if (!el || typeof ResizeObserver === "undefined") return;
    const owner = transcriptScroll(el);
    owner.virtuoso = virtuosoRef;
    let size = { w: el.clientWidth, h: el.clientHeight };
    // B214: the pane around the view, to tell a composer growing inside it from the pane resizing
    const pane = el.closest<HTMLElement>(".lc-pane");
    const paneSize = () => (pane ? `${pane.clientWidth}x${pane.clientHeight}` : "");
    let lastPane = paneSize();
    const composerH = () => [...(pane?.querySelectorAll<HTMLElement>(".lc-pane-input") ?? [])].reduce((h, c) => h + c.offsetHeight, 0);
    let composer = composerH();
    let anchor: Anchor = readAnchor(el);
    let timers: number[] = [];
    let frames: number[] = [];
    const stop = () => {
      timers.forEach((t) => window.clearTimeout(t));
      timers = [];
      frames.forEach((f) => cancelAnimationFrame(f));
      frames = [];
    };
    // B395: each settle step reads in the next frame, before its paint (a hidden page runs no frames:
    // there the step runs at once)
    const inFrame = (fn: () => void) => {
      if (document.visibilityState === "hidden") return fn();
      const id = requestAnimationFrame(() => {
        frames = frames.filter((f) => f !== id);
        fn();
      });
      frames.push(id);
    };
    // R06: the anchor is read once the scrolling settles (reading every row's box on each scroll event
    // was the top script cost of a scroll)
    let readTimer = 0;
    const readSettled = () => {
      readTimer = 0;
      if (timers.length) return; // our own settle is moving it
      if (el.clientWidth !== size.w || el.clientHeight !== size.h) return; // a resize's own scroll
      anchor = readAnchor(el);
    };
    const onScroll = () => {
      if (readTimer) window.clearTimeout(readTimer);
      readTimer = window.setTimeout(readSettled, 120);
    };
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY < 0 && timers.length) {
        stop();
        anchor = readAnchor(el);
      }
    };
    const restore = (a: Anchor) => {
      if (!a) return;
      if (a.kind === "end") {
        // Audit 2026-11-20: a question card taller than the pane IS the end - its top stays in view
        const card = el.querySelector<HTMLElement>("[data-testid='pty-auq-card']");
        if (card && card.offsetHeight > el.clientHeight) {
          const off = card.getBoundingClientRect().top - el.getBoundingClientRect().top;
          if (Math.abs(off) >= 1) owner.request({ kind: "by", px: off }, "resize: tall card at the end");
          return;
        }
        if (isAtEnd(el)) return; // B395: nothing to move
        if (nearEnd(el)) return owner.request({ kind: "end" }, "resize: keep the end"); // B640
        owner.request({ kind: "last-row" }, "resize: keep the end");
        inFrame(() => owner.request({ kind: "end" }, "resize: keep the end"));
        return;
      }
      const row = el.querySelector<HTMLElement>(`[data-index="${a.index}"]`);
      if (!row) return owner.request({ kind: "row", index: Number(a.index) }, "resize: keep the row");
      const delta = row.getBoundingClientRect().top - el.getBoundingClientRect().top - a.offset;
      if (Math.abs(delta) >= 1) owner.request({ kind: "by", px: delta }, "resize: keep the row");
    };
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (w === size.w && h === size.h) return;
      const widthChanged = w !== size.w;
      size = { w, h };
      const nowPane = paneSize();
      const paneResized = widthChanged || nowPane !== lastPane;
      lastPane = nowPane;
      const composerWas = composer;
      composer = composerH();
      // B363: the next resize builds on this one (typing grows the composer a line at a time)
      const a: Anchor = followRef?.current ? { kind: "end" } : anchorForResize(anchor, composer - composerWas, paneResized);
      anchor = a;
      stop();
      // B467: read at each step - a follower keeps the end
      const keep = (): Anchor => (followRef?.current ? { kind: "end" } : a);
      for (const d of SETTLE_MS) timers.push(window.setTimeout(() => inFrame(() => restore(keep())), d));
      timers.push(
        window.setTimeout(
          () =>
            inFrame(() => {
              timers = [];
              if (el.clientWidth === size.w && el.clientHeight === size.h) anchor = readAnchor(el);
            }),
          SETTLE_MS[SETTLE_MS.length - 1]! + 60,
        ),
      );
    });
    el.addEventListener("scroll", onScroll, { passive: true });
    el.addEventListener("wheel", onWheel, { passive: true });
    ro.observe(el);
    return () => {
      stop();
      if (readTimer) window.clearTimeout(readTimer);
      ro.disconnect();
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("wheel", onWheel);
    };
  }, [scrollParent, virtuosoRef, followRef]);
}

// ---------------------------------------------------------------------------- the list's one entry

/** Everything that moves the transcript, as the list (Messages) uses it. */
export function useTranscriptScroll(a: {
  virtuosoRef: RefObject<VirtuosoHandle | null>;
  atBottomRef: RefObject<boolean>;
  scrollParent: HTMLElement | null | undefined;
  messages: readonly unknown[];
  unitCount: number;
  turnInProgress: boolean;
  scrollToEndKey: number | undefined;
  listRef?: RefObject<HTMLElement | null>;
  sessionId?: string;
  foldPending: boolean;
  onAway?: (s: AwayState) => void;
}): void {
  const el = a.scrollParent ?? null;
  useLayoutAnchor(el, a.virtuosoRef, a.atBottomRef);
  useKeepPlaceOnExpandAll(el, a.sessionId, a.atBottomRef);
  useKeepPlaceOnTurnEnd(el, a.foldPending, a.atBottomRef);
  useFollowEnd(a);
  // a viewer without the End button (a watch pane, a subagent's view) neither reads "away" nor jumps on a send
  useEndControl({ scrollParent: el, atBottomRef: a.atBottomRef, messageCount: a.messages.length, unitCount: a.unitCount, sessionId: a.onAway ? a.sessionId : undefined, onAway: a.onAway });
}

/** The parts of useTranscriptScroll, for their unit tests (a seam: the app uses useTranscriptScroll). */
export const __scrollParts = { useFollowEnd, useEndControl, useLayoutAnchor, useKeepPlaceOnExpandAll, useKeepPlaceOnTurnEnd };
