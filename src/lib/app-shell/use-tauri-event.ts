// B83 (split of App.tsx): a backend event for the life of the component. The shell carried the
// same eighteen lines four times - listen, keep the unlisten, and drop a subscription that arrives
// after unmount (KNOWN_ISSUES class #1: an async result landing after the component is gone).

import { useEffect, useRef } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export function useTauriEvent<T>(name: string, handler: (payload: T) => void): void {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    let unlisten: UnlistenFn | null = null;
    let cancelled = false;
    void listen<T>(name, (e) => latest.current(e.payload))
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch((err: unknown) => console.warn(`[app] could not listen to ${name}:`, err));
    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, [name]);
}
