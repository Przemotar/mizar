// T350 Bug E fix session 122: throttle text updates for heavy renderers (Markdown).
// Streaming produces chunks 5-20×/sec → ReactMarkdown parse + remark-gfm + syntax
// highlighter setup ~5-50ms per render. Throttle do ~10 updates/sec = 50-75%
// reduces CPU work; the 100ms latency is imperceptible in the UX (the text still feels live).

import { useEffect, useRef, useState } from "react";

/**
 * Throttle string updates do at most one per `intervalMs`.
 *
 * Pattern: if enough time passed since last update → update immediately.
 * Else schedule trailing timer that fires latest text after remaining interval.
 * Latest text captured via ref, so timer always sees current value at fire time.
 *
 * Cleanup on unmount only (NOT on text change) -- so the trailing-edge update still fires.
 */
export function useThrottledText(text: string, intervalMs = 100): string {
  const [throttled, setThrottled] = useState(text);
  const lastUpdateRef = useRef(Date.now());
  const timerRef = useRef<number | null>(null);
  const textRef = useRef(text);
  textRef.current = text;

  useEffect(() => {
    const now = Date.now();
    const elapsed = now - lastUpdateRef.current;

    if (elapsed >= intervalMs) {
      lastUpdateRef.current = now;
      setThrottled(text);
    } else if (timerRef.current === null) {
      const remaining = intervalMs - elapsed;
      timerRef.current = window.setTimeout(() => {
        lastUpdateRef.current = Date.now();
        setThrottled(textRef.current);
        timerRef.current = null;
      }, remaining);
    }
    // If timer already scheduled, do nothing — fires with latest textRef.
  }, [text, intervalMs]);

  // Cleanup timer on unmount
  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  return throttled;
}
