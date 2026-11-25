// B403 (owner 2026-11-01: "did you measure the current version? maybe I should have some debug and
// logs so you can check what happens in my live work"). An always-on, cheap record of the moments
// the window stalls: every main-thread task over TASK_MS and every interaction slower than EVENT_MS,
// with what had just happened (a resize, the window coming back, a key, a wheel, a click) and the
// load (panes, busy panes, sessions). Moments that come close together fold into one line, written
// to the app log (Mizar.log) at most once per GAP_MS, so a slow afternoon is a few readable lines,
// not a flood. Nothing is sent anywhere; the log stays on his machine and travels only in a report.

export const TASK_MS = 200;
export const EVENT_MS = 150;
export const GAP_MS = 5000;
/** How long before a stall an action still counts as its trigger. */
export const TRIGGER_WINDOW_MS = 1500;

export type SlowKind = "task" | "event";
export interface SlowSample {
  kind: SlowKind;
  /** ms */
  dur: number;
  /** performance.now() at its start */
  at: number;
  /** the event's name for an interaction ("keydown", "pointerdown", ...) */
  name?: string;
}
export interface SlowContext {
  panes: number;
  busy: number;
  sessions: number;
  hidden: boolean;
}
export interface Trigger {
  kind: "resize" | "visible" | "hidden" | "key" | "wheel" | "click";
  at: number;
}

/** The folded window of stalls: the worst one, how many, and what came just before the first. */
export interface SlowFold {
  worst: SlowSample;
  count: number;
  totalMs: number;
  first: number;
  /** the end of the latest stall (ms) */
  lastEnd: number;
  trigger: Trigger | null;
}

/** One log line for a fold. Pure. */
export function formatFold(f: SlowFold, ctx: SlowContext): string {
  const w = f.worst;
  const what = w.kind === "task" ? `${Math.round(w.dur)} ms task` : `${Math.round(w.dur)} ms ${w.name ?? "interaction"}`;
  const more = f.count > 1 ? ` (${f.count} stalls, ${Math.round(f.totalMs)} ms in all)` : "";
  const trig = f.trigger ? ` after ${f.trigger.kind} ${Math.max(0, Math.round(f.first - f.trigger.at))} ms before` : "";
  return `B403 slow moment: ${what}${more}${trig} · panes ${ctx.panes} (${ctx.busy} busy) · sessions ${ctx.sessions}${ctx.hidden ? " · window hidden" : ""}`;
}

/** Folds samples and decides when a line is due. Pure apart from the clock it is given. */
export class SlowFolder {
  private fold: SlowFold | null = null;
  private lastWritten = -Infinity;
  private trigger: Trigger | null = null;

  constructor(private readonly gapMs = GAP_MS) {}

  noteTrigger(t: Trigger): void {
    this.trigger = t;
  }

  add(s: SlowSample): void {
    if (!this.fold) {
      const recent = this.trigger && s.at - this.trigger.at <= TRIGGER_WINDOW_MS && s.at >= this.trigger.at - 50 ? this.trigger : null;
      this.fold = { worst: s, count: 1, totalMs: s.dur, first: s.at, lastEnd: s.at + s.dur, trigger: recent };
      return;
    }
    this.fold.count += 1;
    this.fold.totalMs += s.dur;
    this.fold.lastEnd = Math.max(this.fold.lastEnd, s.at + s.dur);
    if (s.dur > this.fold.worst.dur) this.fold.worst = s;
  }

  /** The fold to write now (and clear), or null: written once the gap since the last line passed
   *  and the fold has been quiet for a moment (so one stall burst is one line). */
  due(now: number, quietMs = 1000): SlowFold | null {
    const f = this.fold;
    if (!f) return null;
    if (now - this.lastWritten < this.gapMs) return null;
    if (now - f.lastEnd < quietMs) return null;
    this.fold = null;
    this.lastWritten = now;
    return f;
  }
}

/** Install the observers on a window. Returns the uninstall. */
export function installSlowMoments(
  win: Window,
  context: () => SlowContext,
  write: (line: string) => void,
): () => void {
  const PO = (win as unknown as { PerformanceObserver?: typeof PerformanceObserver }).PerformanceObserver;
  if (!PO) return () => {};
  const folder = new SlowFolder();
  const now = () => win.performance.now();
  const observers: PerformanceObserver[] = [];
  const watch = (type: string, onEntry: (e: PerformanceEntry) => void, extra: Record<string, unknown> = {}) => {
    try {
      const o = new PO((list) => list.getEntries().forEach(onEntry));
      o.observe({ type, buffered: false, ...extra } as PerformanceObserverInit);
      observers.push(o);
    } catch {
      /* an engine without this entry type (WKWebView has no longtask): the rest still works */
    }
  };
  watch("longtask", (e) => {
    if (e.duration >= TASK_MS) folder.add({ kind: "task", dur: e.duration, at: e.startTime });
  });
  watch(
    "event",
    (e) => {
      const ev = e as PerformanceEntry & { interactionId?: number };
      if ((ev.interactionId ?? 0) > 0 && e.duration >= EVENT_MS) folder.add({ kind: "event", dur: e.duration, at: e.startTime, name: e.name });
    },
    { durationThreshold: EVENT_MS },
  );
  const mark = (kind: Trigger["kind"]) => () => folder.noteTrigger({ kind, at: now() });
  const onVis = () => folder.noteTrigger({ kind: win.document.hidden ? "hidden" : "visible", at: now() });
  const listeners: Array<[EventTarget, string, EventListener]> = [
    [win, "resize", mark("resize")],
    [win.document, "visibilitychange", onVis],
    [win, "keydown", mark("key")],
    [win, "wheel", mark("wheel")],
    [win, "pointerdown", mark("click")],
  ];
  for (const [t, n, l] of listeners) t.addEventListener(n, l, { passive: true, capture: true });
  const timer = win.setInterval(() => {
    const f = folder.due(now());
    if (f) write(formatFold(f, context()));
  }, 1000);
  return () => {
    observers.forEach((o) => o.disconnect());
    for (const [t, n, l] of listeners) t.removeEventListener(n, l, { capture: true });
    win.clearInterval(timer);
  };
}
