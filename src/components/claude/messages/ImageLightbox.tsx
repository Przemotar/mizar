// s836 point J (owner, 21:55) - a thumbnail in the conversation did not react to a click.
//
// What it does now: the picture grows OUT OF the thumbnail (transform + opacity, 180 ms, starting
// from the thumbnail's own position on screen) onto a dimmed backdrop, at its natural resolution
// scaled down to fit the window - never stretched. Esc or a click on the backdrop closes it, the
// arrow keys walk the images of THAT message, and "Open file" is the path the thumbnail already
// had (the file-preview panel).
//
// B266 (owner report 2026-10-21: "Open file does not work. I cannot zoom the picture"):
// - zoom: the wheel zooms at the cursor, + / - / 0 (fit) on the keyboard and in the bar, a click
//   toggles fit <-> 1:1 (natural pixels), and a zoomed picture is dragged to pan. Fit stays the
//   start, so a small screenshot still opens sharp and whole;
// - a picture whose file is gone (a builder's worktree removed after the read) keeps showing - its
//   pixels came with the conversation - and says "File no longer on disk" where Open file was,
//   instead of opening the file panel on a raw FILE_NOT_FOUND.

import { openFilePreviewIn } from "@/lib/file-preview-origin";
import { pathResolvesInTab } from "@/lib/path-link-check";
import { ChevronLeft, ChevronRight, Minus, Plus } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useModalLayer } from "@/components/ui/Dialog";
import { createPortal } from "react-dom";
import { Z } from "@/lib/z-layers";
import { EASE_OUT, MOTION_MOVE_MS } from "@/lib/motion";

export interface LightboxImage {
  dataUrl: string | null;
  path: string | null;
  caption: string;
}

/** The animation the owner asked for: out of the thumbnail, 180 ms. */
export const LIGHTBOX_ANIM_MS = MOTION_MOVE_MS;
/** How dark the backdrop goes (his number). */
export const LIGHTBOX_OVERLAY_ALPHA = 0.75;
/** B266: one wheel notch or one + / - press. */
export const LIGHTBOX_ZOOM_STEP = 1.25;
/** B266: how far past natural pixels the zoom goes (at least 4x the fitted size). */
export const LIGHTBOX_ZOOM_MAX_OVER_NATURAL = 4;

/**
 * B266: the pan that keeps the picture point under (px, py) in place when the zoom goes from `z` to
 * `next`. The picture is centred in the window and scales about its centre, so a point sits at
 * centre + pan + u * z for its offset u in the fitted picture. Pure.
 */
export function panForZoomAt(
  pan: { x: number; y: number },
  z: number,
  next: number,
  px: number,
  py: number,
  cx: number,
  cy: number,
): { x: number; y: number } {
  if (next <= 1) return { x: 0, y: 0 };
  const k = next / z;
  return { x: px - cx - (px - cx - pan.x) * k, y: py - cy - (py - cy - pan.y) * k };
}

interface Props {
  images: LightboxImage[];
  index: number;
  /** Where the clicked thumbnail sits on screen - the animation's starting box. */
  origin: DOMRect | null;
  onIndex: (next: number) => void;
  onClose: () => void;
  /** B253: the pane it was opened from - "Open file" opens there (this renders in a portal). */
  fromTabId?: string;
}

export function ImageLightbox({ images, index, origin, onIndex, onClose, fromTabId }: Props) {
  const image = images[index];
  const [open, setOpen] = useState(false);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  // B266: zoom relative to the fitted size (1 = fit), the pan in px, and the 1:1 zoom once measured.
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [natural, setNatural] = useState(1);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ x: number; y: number; panX: number; panY: number; moved: boolean } | null>(null);
  const zoomRef = useRef({ zoom, pan, natural });
  zoomRef.current = { zoom, pan, natural };
  const maxZoom = Math.max(LIGHTBOX_ZOOM_STEP ** 4, natural * LIGHTBOX_ZOOM_MAX_OVER_NATURAL);

  const zoomTo = useCallback((target: number, px = window.innerWidth / 2, py = window.innerHeight / 2) => {
    const cur = zoomRef.current;
    const max = Math.max(LIGHTBOX_ZOOM_STEP ** 4, cur.natural * LIGHTBOX_ZOOM_MAX_OVER_NATURAL);
    const next = Math.min(max, Math.max(1, target));
    setPan(panForZoomAt(cur.pan, cur.zoom, next, px, py, window.innerWidth / 2, window.innerHeight / 2));
    setZoom(next);
  }, []);

  // A new picture opens fitted.
  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, [index]);

  const measure = () => {
    const el = imgRef.current;
    if (el && el.offsetWidth > 0 && el.naturalWidth > 0) setNatural(Math.max(1, el.naturalWidth / el.offsetWidth));
  };

  // B266: is the file still where the picture came from? Unknown counts as there (the button shows).
  const [fileGone, setFileGone] = useState(false);
  const path = image?.path ?? null;
  useEffect(() => {
    setFileGone(false);
    if (!path) return;
    let live = true;
    void pathResolvesInTab(path, fromTabId).then((ok) => {
      if (live) setFileGone(!ok);
    });
    return () => {
      live = false;
    };
  }, [path, fromTabId]);

  // One frame at the thumbnail's box, then the real one: the browser has something to animate
  // FROM. Without the two-step the element simply appears at its destination.
  useEffect(() => {
    const id = requestAnimationFrame(() => setOpen(true));
    return () => cancelAnimationFrame(id);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeRef.current();
        return;
      }
      if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        zoomTo(zoomRef.current.zoom * LIGHTBOX_ZOOM_STEP);
        return;
      }
      if (e.key === "-") {
        e.preventDefault();
        zoomTo(zoomRef.current.zoom / LIGHTBOX_ZOOM_STEP);
        return;
      }
      if (e.key === "0") {
        e.preventDefault();
        zoomTo(1);
        return;
      }
      if (e.key === "ArrowRight" && images.length > 1) {
        e.preventDefault();
        onIndex((index + 1) % images.length);
      }
      if (e.key === "ArrowLeft" && images.length > 1) {
        e.preventDefault();
        onIndex((index - 1 + images.length) % images.length);
      }
    };
    // R03 (review 2026-09-29): capture phase, so the Esc that closes the image is marked handled
    // BEFORE the active pane's interrupt listener sees it (it used to interrupt a busy session).
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [index, images.length, onIndex, zoomTo]);

  // R12: modal layer - focus moves in, Tab stays in, focus returns on close; counted by anyDialogOpen.
  const layerRef = useRef<HTMLDivElement | null>(null);
  useModalLayer(layerRef, Boolean(image?.dataUrl));
  if (!image?.dataUrl) return null;

  // The starting transform: the thumbnail's own box, expressed against the centred full image.
  const start = origin
    ? {
        x: origin.left + origin.width / 2 - window.innerWidth / 2,
        y: origin.top + origin.height / 2 - window.innerHeight / 2,
        scale: Math.max(0.08, origin.width / Math.max(1, window.innerWidth * 0.9)),
      }
    : { x: 0, y: 0, scale: 0.92 };

  // T1827: rendered into <body>. Every conversation row is a paint-containment box (styles.css),
  // which also makes it the containing block of a `position: fixed` child: inline, this overlay
  // would be clipped to the row it was opened from instead of covering the window.
  return createPortal(
    <div
      data-testid="image-lightbox"
      ref={layerRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={image.caption || "image"}
      onClick={onClose}
      onWheel={(e) => {
        if (e.deltaY === 0) return;
        zoomTo(zoomRef.current.zoom * (e.deltaY < 0 ? LIGHTBOX_ZOOM_STEP : 1 / LIGHTBOX_ZOOM_STEP), e.clientX, e.clientY);
      }}
      style={{
        outline: "none",
        position: "fixed",
        inset: 0,
        zIndex: Z.overlay,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "var(--lightbox-scrim)",
        opacity: open ? 1 : 0,
        transition: `opacity ${LIGHTBOX_ANIM_MS}ms ${EASE_OUT}`,
      }}
    >
      <img
        ref={imgRef}
        data-testid="image-lightbox-full"
        data-zoom={zoom.toFixed(3)}
        src={image.dataUrl}
        alt={image.caption}
        draggable={false}
        onLoad={measure}
        onClick={(e) => {
          e.stopPropagation();
          if (drag.current?.moved) return;
          // fit <-> 1:1 at the click; a picture already shown at its natural size doubles instead
          if (zoom > 1) zoomTo(1);
          else zoomTo(natural > 1.05 ? natural : 2, e.clientX, e.clientY);
        }}
        onPointerDown={(e) => {
          if (zoom <= 1 || e.button !== 0) return;
          drag.current = { x: e.clientX, y: e.clientY, panX: pan.x, panY: pan.y, moved: false };
          e.currentTarget.setPointerCapture?.(e.pointerId);
          setDragging(true);
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d || !dragging) return;
          const dx = e.clientX - d.x;
          const dy = e.clientY - d.y;
          if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true;
          setPan({ x: d.panX + dx, y: d.panY + dy });
        }}
        onPointerUp={() => {
          setDragging(false);
          // the click that follows a drag reads `moved`; clear it after that click
          setTimeout(() => (drag.current = null), 0);
        }}
        style={{
          // Natural resolution, scaled DOWN to fit - never up, so a small screenshot stays sharp.
          maxWidth: "90vw",
          maxHeight: "84vh", // B171: 84, so the control bar under it never covers it in a short window
          width: "auto",
          height: "auto",
          borderRadius: 6,
          boxShadow: "var(--shadow-xl)",
          transform: open
            ? `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`
            : `translate(${start.x}px, ${start.y}px) scale(${start.scale})`,
          opacity: open ? 1 : 0.4,
          cursor: zoom > 1 ? (dragging ? "grabbing" : "grab") : "zoom-in",
          touchAction: "none",
          transition: dragging
            ? `opacity ${LIGHTBOX_ANIM_MS}ms ${EASE_OUT}`
            : `transform ${LIGHTBOX_ANIM_MS}ms ${EASE_OUT}, opacity ${LIGHTBOX_ANIM_MS}ms ${EASE_OUT}`,
        }}
      />
      {/* B171 (the A4 look): the controls sit on the overlay surface (--bg-overlay, the theme's own
          text), so they read in the light theme too - the bare text was the light theme's dark grey
          on the black backdrop. */}
      <div className="lc-lightbox-bar" onClick={(e) => e.stopPropagation()}>
        {images.length > 1 && (
          <>
            <button
              type="button"
              data-testid="image-lightbox-prev"
              className="btn-ghost is-sm"
              onClick={() => onIndex((index - 1 + images.length) % images.length)}
              title="Previous image in this message (left arrow)"
            >
              <ChevronLeft size={14} aria-hidden />
            </button>
            <span data-testid="image-lightbox-count" className="count">
              {index + 1} / {images.length}
            </span>
            <button
              type="button"
              data-testid="image-lightbox-next"
              className="btn-ghost is-sm"
              onClick={() => onIndex((index + 1) % images.length)}
              title="Next image in this message (right arrow)"
            >
              <ChevronRight size={14} aria-hidden />
            </button>
          </>
        )}
        <button
          type="button"
          data-testid="image-lightbox-zoom-out"
          className="btn-ghost is-sm"
          onClick={() => zoomTo(zoom / LIGHTBOX_ZOOM_STEP)}
          disabled={zoom <= 1}
          title="Zoom out (-)"
          aria-label="Zoom out"
        >
          <Minus size={14} aria-hidden />
        </button>
        <button
          type="button"
          data-testid="image-lightbox-zoom-level"
          className="btn-ghost is-sm zoom"
          onClick={() => zoomTo(zoom > 1 ? 1 : natural > 1.05 ? natural : 2)}
          title={zoom > 1 ? "Fit to the window (0)" : "Actual size (click the picture)"}
        >
          {zoom > 1 ? `${Math.round((zoom / natural) * 100)}%` : "Fit"}
        </button>
        <button
          type="button"
          data-testid="image-lightbox-zoom-in"
          className="btn-ghost is-sm"
          onClick={() => zoomTo(zoom * LIGHTBOX_ZOOM_STEP)}
          disabled={zoom >= maxZoom}
          title="Zoom in (+, or the mouse wheel)"
          aria-label="Zoom in"
        >
          <Plus size={14} aria-hidden />
        </button>
        {image.path &&
          (fileGone ? (
            <span data-testid="image-lightbox-file-gone" className="gone" title={image.path}>
              File no longer on disk
            </span>
          ) : (
            <button
              type="button"
              data-testid="image-lightbox-open-file"
              className="btn-ghost is-sm"
              onClick={() => image.path && openFilePreviewIn(image.path, fromTabId)}
              title={image.path}
            >
              Open file
            </button>
          ))}
        <button type="button" data-testid="image-lightbox-close" className="btn-ghost is-sm" onClick={onClose}>
          Close (Esc)
        </button>
      </div>
    </div>,
    document.body,
  );
}
