// B217 stage 3 (SPEC § 7): applies a `TaskbarState` through the Tauri window API.
//  - Windows: `setOverlayIcon(Image)` - an amber disc with the number of warm panes, drawn on a canvas
//    and handed over as raw RGBA (`Image.new`), so no image codec is involved; `setOverlayIcon()` with
//    no argument removes it. `setProgressBar({ status, progress })` for the button's bar.
//  - macOS: `setBadgeCount(n)` / `setBadgeCount()` to remove; `setProgressBar` for the Dock bar.
// Only what changed since the last call is sent, calls run one after another (an overlay drawn for 3
// never lands after the one for 4), and every call is guarded: a missing API, a denied permission or
// no Tauri context at all never throws into the UI.

import { overlayLabel, type TaskbarPlatform, type TaskbarState } from "@/lib/taskbar-state";
import type { ProgressBarStatus } from "@tauri-apps/api/window";

/** Drawn at 32 px: Windows shows the overlay at 16 px (DIP), so 32 stays sharp at 200 % scaling. */
export const OVERLAY_SIZE = 32;

// B191 exception: a canvas fill for the OS taskbar overlay, which cannot read CSS tokens.
/** The warm colour of SPEC § 3, dark theme: `oklch(0.70 0.15 75)` in sRGB (a canvas fill style is
 *  not guaranteed to take oklch). */
export const OVERLAY_DISC = "#d48e00";
/** Dark digits on the disc. */
export const OVERLAY_INK = "#1c1404";

/** The overlay's pixels (RGBA, `size` square), or null where there is no 2D canvas. */
export function drawOverlayRgba(count: number, size: number = OVERLAY_SIZE): Uint8Array | null {
  if (typeof document === "undefined") return null;  try {
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    const r = size / 2;
    ctx.clearRect(0, 0, size, size);
    ctx.beginPath();
    ctx.arc(r, r, r - 0.5, 0, Math.PI * 2);
    ctx.fillStyle = OVERLAY_DISC;
    ctx.fill();
    const label = overlayLabel(count);
    ctx.fillStyle = OVERLAY_INK;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = `700 ${Math.round(size * (label.length > 1 ? 0.56 : 0.72))}px "Segoe UI", system-ui, sans-serif`;
    ctx.fillText(label, r, r + size * 0.04);
    return new Uint8Array(ctx.getImageData(0, 0, size, size).data.buffer);
  } catch {
    return null;
  }
}

/** The slice of Tauri's `Window` this module uses; every method optional (an older API, a mock). */
export interface TaskbarWindow {
  setProgressBar?: (state: { status?: ProgressBarStatus; progress?: number }) => Promise<void>;
  setOverlayIcon?: (icon?: unknown) => Promise<void>;
  setBadgeCount?: (count?: number) => Promise<void>;
}

/** Turns RGBA into the icon value `setOverlayIcon` takes (Tauri's `Image.new`). Injected in tests. */
export type MakeOverlayImage = (rgba: Uint8Array, size: number) => Promise<unknown>;

async function tauriImage(rgba: Uint8Array, size: number): Promise<unknown> {
  const { Image } = await import("@tauri-apps/api/image");
  return Image.new(rgba, size, size);
}

/** Runs one window call; a missing method, a throw or a rejection is swallowed (false). */
async function guarded(call: () => Promise<void> | undefined): Promise<boolean> {
  try {
    const p = call();
    if (!p) return false;
    await p;
    return true;
  } catch {
    return false;
  }
}

export interface TaskbarApplier {
  /** Queue a state; resolves when it (and everything queued before it) has been sent. */
  apply(state: TaskbarState): Promise<void>;
}

export function createTaskbarApplier(
  getWindow: () => TaskbarWindow | null,
  platform: TaskbarPlatform,
  makeImage: MakeOverlayImage = tauriImage,
  draw: (count: number) => Uint8Array | null = drawOverlayRgba,
): TaskbarApplier {
  // null = nothing sent yet: the first state is sent in full, which also clears whatever a previous
  // load of the page left on the button.
  let last: TaskbarState | null = null;
  let chain: Promise<void> = Promise.resolve();

  async function send(next: TaskbarState): Promise<void> {
    let win: TaskbarWindow | null = null;
    try {
      win = getWindow();
    } catch {
      win = null;
    }
    if (!win) return;
    const w = win;
    if (platform === "win" && (last === null || last.overlay !== next.overlay)) {
      if (next.overlay > 0) {
        const rgba = draw(next.overlay);
        if (rgba) {
          let image: unknown = null;
          try {
            image = await makeImage(rgba, OVERLAY_SIZE);
          } catch {
            image = null;
          }
          if (image) {
            await guarded(() => w.setOverlayIcon?.(image));
            // The native side has made its own icon from the pixels; free the image resource.
            const close = (image as { close?: () => Promise<void> }).close;
            if (typeof close === "function") await guarded(() => close.call(image));
          }
        }
      } else {
        await guarded(() => w.setOverlayIcon?.());
      }
    }
    if (platform === "mac" && (last === null || last.badge !== next.badge)) {
      await guarded(() => w.setBadgeCount?.(next.badge > 0 ? next.badge : undefined));
    }
    if (
      (platform === "win" || platform === "mac") &&
      (last === null || last.progress.status !== next.progress.status || last.progress.progress !== next.progress.progress)
    ) {
      const state: { status: ProgressBarStatus; progress?: number } = { status: next.progress.status as ProgressBarStatus };
      if (next.progress.progress !== undefined) state.progress = next.progress.progress;
      await guarded(() => w.setProgressBar?.(state));
    }
    last = next;
  }

  return {
    apply(state) {
      chain = chain.then(() => send(state)).catch(() => {});
      return chain;
    },
  };
}
