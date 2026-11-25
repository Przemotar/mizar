// B83 (split of App.tsx): one subscription to a window `CustomEvent` for the life of the component.
// The shell listened to nine `lc-*` events, each with its own add/remove effect; the handler is
// read through a ref, so it always sees the latest render without re-subscribing.

import { useEffect, useRef } from "react";

export function useWindowEvent<T = unknown>(name: string, handler: (detail: T, event: Event) => void): void {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    const on = (e: Event) => latest.current((e as CustomEvent<T>).detail, e);
    window.addEventListener(name, on);
    return () => window.removeEventListener(name, on);
  }, [name]);
}
