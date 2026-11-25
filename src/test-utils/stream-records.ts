// B373: a pane applies its stream records once per animation frame (stream-view/stream-record-batch.ts).
// A test that pushes a record inside `act()` and asserts right after wraps the mocked listener with
// this, so the record is applied inside the same `act()`, as the frame would apply it.
import { flushStreamRecords } from "@/components/stream-view/stream-record-batch";

export function flushingStreamListener<E>(cb: ((e: E) => void) | undefined): ((e: E) => void) | undefined {
  if (!cb) return undefined;
  return (e: E) => {
    cb(e);
    flushStreamRecords();
  };
}
