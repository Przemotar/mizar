// s825 — does the launcher WINDOW have focus? The attention model needs it: a minimized or
// covered launcher must speak up (toast + taskbar flash), a focused one must not nag. The old
// notify path only knew "is this the active TAB", so a minimized window with the finished pane
// active stayed silent (audit s825, F-attention). Source of truth = Tauri's window focus event,
// with the DOM focus/blur pair as a fallback outside Tauri (tests, the headless gate).

import { create } from "zustand";

interface WindowFocusState {
  focused: boolean;
  setFocused: (focused: boolean) => void;
}

export const useWindowFocusStore = create<WindowFocusState>((set) => ({
  focused: typeof document !== "undefined" ? document.hasFocus() : true,
  setFocused: (focused) => set({ focused }),
}));

/** Wire the store to the real window. Returns an unlisten; safe to call once from App. */
export async function bindWindowFocus(): Promise<() => void> {
  const set = useWindowFocusStore.getState().setFocused;
  const onFocus = () => set(true);
  const onBlur = () => set(false);
  window.addEventListener("focus", onFocus);
  window.addEventListener("blur", onBlur);
  let unlistenTauri: (() => void) | undefined;
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    const w = getCurrentWindow();
    set(await w.isFocused());
    unlistenTauri = await w.onFocusChanged(({ payload }) => set(payload));
  } catch {
    /* not inside Tauri (vitest / headless render) — the DOM pair carries it */
  }
  return () => {
    window.removeEventListener("focus", onFocus);
    window.removeEventListener("blur", onBlur);
    unlistenTauri?.();
  };
}
