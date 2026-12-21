// B373: a pane applies the stream records a frame brought in one go, in arrival order; a turn's end,
// a question and everything while the window is hidden are applied at once, after the queue.
import { describe, it, expect, vi } from "vitest";
import type { StreamJsonEvent } from "@/lib/stream-json";
import {
  appliesImmediately,
  createStreamRecordBatch,
  flushStreamRecords,
  flushStreamRecordsFor,
  registerStreamRecordBatch,
  FRAME_FALLBACK_MS,
  HIDDEN_COALESCE_MS,
  coalesceOnSharedTick,
  type FrameScheduler,
} from "../stream-record-batch";

function fakeScheduler(hidden = false) {
  const frames = new Map<number, () => void>();
  const timers = new Map<number, { cb: () => void; ms: number }>();
  let next = 1;
  const s: FrameScheduler & { hidden: boolean; runFrame: () => void; runTimers: () => void; frames: typeof frames; timers: typeof timers } = {
    hidden,
    frames,
    timers,
    requestFrame: (cb) => {
      frames.set(next, cb);
      return next++;
    },
    cancelFrame: (id) => void frames.delete(id),
    setTimer: (cb, ms) => {
      timers.set(next, { cb, ms });
      return next++;
    },
    clearTimer: (id) => void timers.delete(id),
    isHidden: () => s.hidden,
    runFrame: () => {
      const due = [...frames.values()];
      frames.clear();
      due.forEach((cb) => cb());
    },
    runTimers: () => {
      const due = [...timers.values()];
      timers.clear();
      due.forEach((t) => t.cb());
    },
  };
  return s;
}

const assistant = (id: string, content: unknown[] = [{ type: "text", text: id }]) =>
  ({ type: "assistant", message: { id, role: "assistant", content } }) as unknown as StreamJsonEvent;
const userRec = (text: string) =>
  ({ type: "user", message: { role: "user", content: [{ type: "text", text }] } }) as unknown as StreamJsonEvent;
const delta = (text: string) =>
  ({ type: "stream_event", message_id: "m", event: { delta: { type: "text_delta", text } } }) as unknown as StreamJsonEvent;
const result = { type: "result", subtype: "success" } as unknown as StreamJsonEvent;
const turnDuration = { type: "system", subtype: "turn_duration" } as unknown as StreamJsonEvent;

const idOf = (e: StreamJsonEvent) =>
  (e as { message?: { id?: string } }).message?.id
  ?? (e as { event?: { delta?: { text?: string } } }).event?.delta?.text
  ?? (e as { type: string }).type;

describe("B373: stream records per frame", () => {
  it("several records in one frame are applied together, once, in arrival order", () => {
    const s = fakeScheduler();
    const applied: string[] = [];
    const flushes: number[] = [];
    let flushNo = 0;
    const b = createStreamRecordBatch((e) => {
      applied.push(idOf(e));
      flushes.push(flushNo);
    }, s);
    b.push(assistant("a1"));
    b.push(delta("d1"));
    b.push(userRec("tool result"));
    b.push(assistant("a2"));
    expect(applied).toEqual([]); // nothing before the frame
    expect(s.frames.size).toBe(1); // one frame asked for, not one per record
    flushNo = 1;
    s.runFrame();
    expect(applied).toEqual(["a1", "d1", "user", "a2"]);
    expect(new Set(flushes)).toEqual(new Set([1])); // all in the one frame's task
    expect(s.timers.size).toBe(0); // the backup timer is dropped with the frame
  });

  it("a turn's end lands at once, after every record queued before it", () => {
    const s = fakeScheduler();
    const applied: string[] = [];
    const b = createStreamRecordBatch((e) => applied.push(idOf(e)), s);
    b.push(assistant("a1"));
    b.push(assistant("a2"));
    b.push(result);
    expect(applied).toEqual(["a1", "a2", "result"]);
    expect(s.frames.size).toBe(0);
    b.push(turnDuration);
    expect(applied.at(-1)).toBe("system");
  });

  it("a question card is applied at once", () => {
    const s = fakeScheduler();
    const applied: string[] = [];
    const b = createStreamRecordBatch((e) => applied.push(idOf(e)), s);
    b.push(delta("d1"));
    b.push(assistant("q", [{ type: "tool_use", id: "t1", name: "AskUserQuestion", input: { questions: [] } }]));
    expect(applied).toEqual(["d1", "q"]);
  });

  it("which records wait for the frame: the four bulk types only", () => {
    expect(appliesImmediately(assistant("a"))).toBe(false);
    expect(appliesImmediately(delta("x"))).toBe(false);
    expect(appliesImmediately(userRec("x"))).toBe(false);
    expect(appliesImmediately({ type: "attachment" } as unknown as StreamJsonEvent)).toBe(false);
    expect(appliesImmediately(result)).toBe(true);
    expect(appliesImmediately(turnDuration)).toBe(true);
    expect(appliesImmediately({ type: "queue-operation" } as unknown as StreamJsonEvent)).toBe(true);
    expect(appliesImmediately({ type: "something-new" } as unknown as StreamJsonEvent)).toBe(true);
  });

  it("while the window is hidden every record is applied at once (no frame comes)", () => {
    const s = fakeScheduler(true);
    const applied: string[] = [];
    const b = createStreamRecordBatch((e) => applied.push(idOf(e)), s);
    b.push(assistant("a1"));
    expect(applied).toEqual(["a1"]);
    expect(s.frames.size).toBe(0);
  });

  it("B443: minimized (frames still run, nobody sees them) the bulk records gather on the slow timer; a turn's end lands at once", () => {
    const s = fakeScheduler();
    let coalescing = true;
    s.beatMs = () => (coalescing ? HIDDEN_COALESCE_MS : 0);
    const applied: string[] = [];
    const b = createStreamRecordBatch((e) => applied.push(idOf(e)), s);
    b.push(assistant("a1"));
    b.push(delta("d1"));
    expect(applied).toEqual([]);
    expect(s.frames.size).toBe(0); // no frame asked for
    expect([...s.timers.values()].map((t) => t.ms)).toEqual([HIDDEN_COALESCE_MS]); // one slow timer
    s.runTimers();
    expect(applied).toEqual(["a1", "d1"]);
    b.push(assistant("a2"));
    b.push(result); // the turn's end does not wait: the attention mark and the toast come from it
    expect(applied).toEqual(["a1", "d1", "a2", "result"]);
    coalescing = false;
    b.push(assistant("a3"));
    expect(s.frames.size).toBe(1); // shown again: per frame as before
  });

  it("B443: minimized, every pane's records wait for ONE shared tick and land in one task", () => {
    vi.useFakeTimers();
    const frames: (() => void)[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: () => void) => frames.push(cb));
    vi.stubGlobal("cancelAnimationFrame", () => {});
    try {
      const order: string[] = [];
      const mk = (pane: string) => {
        const s = fakeScheduler();
        s.beatMs = () => HIDDEN_COALESCE_MS;
        s.coalesce = coalesceOnSharedTick;
        return createStreamRecordBatch((e) => order.push(`${pane}:${idOf(e)}`), s);
      };
      const a = mk("A");
      const b = mk("B");
      a.push(assistant("a1"));
      b.push(assistant("b1"));
      a.push(assistant("a2"));
      expect(vi.getTimerCount()).toBe(1); // one timer for both panes
      vi.advanceTimersByTime(HIDDEN_COALESCE_MS - 1);
      expect(order).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(order).toEqual([]); // B693: in the next frame's own task, never from the timer
      frames.forEach((cb) => cb());
      expect(order).toEqual(["A:a1", "A:a2", "B:b1"]);
      expect(vi.getTimerCount()).toBe(0);
      a.push(assistant("a3"));
      vi.advanceTimersByTime(HIDDEN_COALESCE_MS + FRAME_FALLBACK_MS); // no frame came: the backup timer
      expect(order.at(-1)).toBe("A:a3");
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("with no frame, the backup timer applies the queue", () => {
    const s = fakeScheduler();
    const applied: string[] = [];
    const b = createStreamRecordBatch((e) => applied.push(idOf(e)), s);
    b.push(assistant("a1"));
    expect([...s.timers.values()][0]!.ms).toBe(FRAME_FALLBACK_MS);
    s.runTimers();
    expect(applied).toEqual(["a1"]);
    expect(s.frames.size).toBe(0);
  });

  it("flush applies the queue now (another pane event first flushes); one bad record does not drop the rest", () => {
    const s = fakeScheduler();
    const applied: string[] = [];
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const b = createStreamRecordBatch((e) => {
      if (idOf(e) === "bad") throw new Error("boom");
      applied.push(idOf(e));
    }, s);
    b.push(assistant("a1"));
    b.push(assistant("bad"));
    b.push(assistant("a2"));
    b.flush();
    expect(applied).toEqual(["a1", "a2"]);
    expect(err).toHaveBeenCalledTimes(1);
    err.mockRestore();
    s.runFrame(); // the cancelled frame applies nothing twice
    expect(applied).toEqual(["a1", "a2"]);
  });

  it("dispose applies what is queued, then applies later records at once", () => {
    const s = fakeScheduler();
    const applied: string[] = [];
    const b = createStreamRecordBatch((e) => applied.push(idOf(e)), s);
    b.push(assistant("a1"));
    b.dispose();
    expect(applied).toEqual(["a1"]);
    b.push(assistant("a2"));
    expect(applied).toEqual(["a1", "a2"]);
    expect(s.frames.size).toBe(0);
  });

  it("dispose with drop (a closed pane) applies nothing more, queued or later", () => {
    const s = fakeScheduler();
    const applied: string[] = [];
    const b = createStreamRecordBatch((e) => applied.push(idOf(e)), s);
    b.push(assistant("a1"));
    b.dispose({ drop: true });
    b.push(assistant("a2"));
    b.push(result);
    s.runFrame();
    s.runTimers();
    expect(applied).toEqual([]);
    expect(s.frames.size + s.timers.size).toBe(0);
  });

  it("flushStreamRecordsFor applies only that session's queue and says how many records it applied", () => {
    const s = fakeScheduler();
    const applied: string[] = [];
    const b1 = createStreamRecordBatch((e) => applied.push(`1:${idOf(e)}`), s);
    const b2 = createStreamRecordBatch((e) => applied.push(`2:${idOf(e)}`), s);
    const un1 = registerStreamRecordBatch(b1.flush, "sess-1");
    const un2 = registerStreamRecordBatch(b2.flush, "sess-2");
    b1.push(assistant("a"));
    b1.push(assistant("b"));
    b2.push(assistant("c"));
    expect(flushStreamRecordsFor("sess-1")).toBe(2);
    expect(applied).toEqual(["1:a", "1:b"]);
    expect(flushStreamRecordsFor("sess-1")).toBe(0);
    expect(flushStreamRecordsFor(undefined)).toBe(0);
    un1();
    un2();
    b2.dispose({ drop: true });
  });

  it("flushStreamRecords applies every registered pane's queue", () => {
    const s = fakeScheduler();
    const applied: string[] = [];
    const b1 = createStreamRecordBatch((e) => applied.push(`1:${idOf(e)}`), s);
    const b2 = createStreamRecordBatch((e) => applied.push(`2:${idOf(e)}`), s);
    const un1 = registerStreamRecordBatch(b1.flush);
    const un2 = registerStreamRecordBatch(b2.flush);
    b1.push(assistant("a"));
    b2.push(assistant("b"));
    flushStreamRecords();
    expect(applied.sort()).toEqual(["1:a", "2:b"]);
    un1();
    un2();
  });
});
