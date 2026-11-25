// B449: React registers a listener for EVERY DOM event it knows on its root container when the root is
// created, and again on every portal container the first time a portal mounts there
// (`listenToAllSupportedEvents`; react-dom-client HostPortal completion), `animationiteration` among
// them, though no component here uses `onAnimationIteration`. Blink remembers "this document has an
// animationiteration listener" for good (Document::AddListenerTypeIfNeeded sets a bit nothing clears)
// and from then on wakes the main thread at every iteration of every CSS animation
// (CSSAnimations::AnimationEventDelegate::RequiresIterationEvents ->
// KeyframeEffect::CalculateTimeToEffectChange): 40 ms before each boundary it runs a full main frame
// per vsync (style of the animated elements, PrePaint, Paint, Commit). With four working panes (16
// endless loops) on a 165 Hz screen that was most of the loops' main-thread cost: 59 -> 40 ms/s at x1
// and 303 -> 230 at x4 in headless Chrome with the listener gone (the probe:
// docs/redesign/b395-motion/states-exp.mjs). Since portals mount at any time, the refusal is
// installed once, before React, and stays: `addEventListener("animationiteration", ...)` is a no-op
// in this page. Nothing here listens to it; the unit test (react-root-listeners.test.ts) fails on the
// first `onAnimationIteration` or raw `animationiteration` listener in src/, so this file is revisited.

export const REFUSED_LISTENER = "animationiteration";

/** Makes `animationiteration` listeners a no-op page-wide. Returns the undo (for tests). */
export function refuseAnimationIterationListeners(): () => void {
  const proto = EventTarget.prototype;
  const add = proto.addEventListener;
  proto.addEventListener = function (this: EventTarget, type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions): void {
    if (type === REFUSED_LISTENER) return;
    add.call(this, type, listener, options);
  };
  return () => {
    proto.addEventListener = add;
  };
}
