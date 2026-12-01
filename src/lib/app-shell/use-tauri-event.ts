// B83 (split of App.tsx): a backend event for the life of the component. O0101: built on listenEvent,
// whose stop drops a subscription that arrives after unmount (KNOWN_ISSUES class #1).

import { useEffect, useRef } from "react";
import { listenEvent } from "@/lib/ipc/events";

export function useTauriEvent<T>(name: string, handler: (payload: T) => void): void {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => listenEvent<T>(name, (p) => latest.current(p), (err) => console.warn(`[app] could not listen to ${name}:`, err)), [name]);
}
