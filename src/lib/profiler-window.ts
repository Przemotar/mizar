// B691 (his request 28.11, D0042): the profiler, in its own window - one instance, a second open
// focuses it (the detached-window opener; Rust builds it with the main window's browser arguments).

import { openDetachedWindow } from "./detached-window";

/** The route param (window-route.ts reads the same "profiler"). */
const PROFILER_PARAM = "profiler";

export function openProfilerWindow(): Promise<string> {
  return openDetachedWindow({
    kind: "profiler",
    id: "main",
    params: { [PROFILER_PARAM]: "1" },
    title: "Mizar Profiler",
    width: 1400,
    height: 900,
  });
}
