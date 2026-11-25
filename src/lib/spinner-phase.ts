// T603 session 249: derive the spinner phase (working vs thinking) from a stream
// event, mirroring Claude Code's working=amber vs thinking=gold distinction.

import type { StreamJsonEvent } from "@/lib/stream-json";

/**
 * Map a stream event to a spinner phase signal.
 *
 * - `thinking_delta`        → "thinking" (agent is in extended-thinking)
 * - `text_delta`            → "working" (agent is writing the answer)
 * - finalized `assistant`   → "working" (text/tool produced; thinking is done)
 * - anything else           → null (no signal — caller keeps the current phase)
 *
 * Returns null (not "working") for neutral events (system / result /
 * input_json_delta) so the caller only flips phase on a real signal and never
 * thrashes it on every line.
 */
export function spinnerPhaseFromEvent(
  evt: StreamJsonEvent,
): "thinking" | "working" | null {
  if (evt.type === "stream_event") {
    const deltaType = evt.event.delta?.type;
    if (deltaType === "thinking_delta") return "thinking";
    if (deltaType === "text_delta") return "working";
    return null;
  }
  if (evt.type === "assistant") return "working";
  return null;
}
