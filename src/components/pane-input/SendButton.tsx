// The box's one button: it sends, or, with nothing written while Claude works, stops the turn. Its menu (Send · Send after
// this turn / Send now · Park · Broadcast) never opens on an empty box. The menu opens on a 300 ms hover, a right-click, or focus plus ↑, and never on
// an empty composer; Esc, a press outside, or the pointer leaving for 300 ms close it.

import { useEffect, useRef, useState } from "react";
import { ArrowUp, Square } from "lucide-react";
import { SEND_MENU_HOVER_MS, sendMenuOpens, sendMenuRows, type SendMenuInput, type SendMenuRowId } from "@/lib/send-menu";

export function SendButton({
  menu,
  disabled,
  onAction,
  onStop,
}: {
  menu: SendMenuInput;
  /** The plain click (Send) cannot run. */
  disabled: boolean;
  onAction: (id: SendMenuRowId) => void;
  /** Present while a turn runs: with an empty box the button stops it. */
  onStop?: () => void;
}) {
  const stops = disabled && !!onStop;
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement | null>(null);
  const btn = useRef<HTMLButtonElement | null>(null);
  const hoverTimer = useRef<number | null>(null);
  const leaveTimer = useRef<number | null>(null);
  const empty = !sendMenuOpens(menu);
  const rows = sendMenuRows(menu);

  const clear = () => {
    if (hoverTimer.current !== null) window.clearTimeout(hoverTimer.current);
    if (leaveTimer.current !== null) window.clearTimeout(leaveTimer.current);
    hoverTimer.current = null;
    leaveTimer.current = null;
  };
  const openNow = () => {
    if (empty) return;
    clear();
    setOpen(true);
  };

  // An emptied composer closes it (sent, parked, cleared).
  useEffect(() => {
    if (empty && open) setOpen(false);
  }, [empty, open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        e.preventDefault();
        setOpen(false);
        btn.current?.focus();
      }
    };
    const onDown = (e: PointerEvent) => {
      if (e.target instanceof Node && wrap.current?.contains(e.target)) return;
      setOpen(false);
    };
    window.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onDown, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onDown, true);
    };
  }, [open]);
  useEffect(() => () => clear(), []);

  const pick = (id: SendMenuRowId) => {
    setOpen(false);
    clear();
    onAction(id);
  };

  return (
    <div
      ref={wrap}
      className="lc-send-wrap"
      onPointerEnter={() => {
        if (leaveTimer.current !== null) window.clearTimeout(leaveTimer.current);
        leaveTimer.current = null;
        if (open || empty || hoverTimer.current !== null) return;
        hoverTimer.current = window.setTimeout(() => {
          hoverTimer.current = null;
          setOpen(true);
        }, SEND_MENU_HOVER_MS);
      }}
      onPointerLeave={() => {
        if (hoverTimer.current !== null) window.clearTimeout(hoverTimer.current);
        hoverTimer.current = null;
        if (!open) return;
        leaveTimer.current = window.setTimeout(() => {
          leaveTimer.current = null;
          if (!wrap.current?.contains(document.activeElement)) setOpen(false);
        }, SEND_MENU_HOVER_MS);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        openNow();
      }}
    >
      <button
        ref={btn}
        type="button"
        className="lc-send"
        data-testid={stops ? "composer-stop" : "composer-send"}
        data-stop={stops ? "" : undefined}
        // Review finding 8: aria-disabled, not `disabled` - a disabled button receives no right-click,
        // hover or focus, so with text and no session its menu (Park!) was out of reach.
        onClick={() => {
          if (stops) onStop();
          else if (!disabled) onAction("send");
        }}
        aria-disabled={(disabled && !stops) || undefined}
        title={stops ? "Interrupt this turn (Esc)" : "Send (Enter) · hover or right-click for more"}
        aria-label={stops ? "Interrupt this turn" : "Send"}
        aria-haspopup={stops ? undefined : "menu"}
        aria-expanded={stops ? undefined : open}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp") {
            e.preventDefault();
            openNow();
            window.setTimeout(() => wrap.current?.querySelector<HTMLButtonElement>("[role='menuitem']:not([disabled])")?.focus(), 0);
          }
        }}
      >
        {stops ? <Square size={11} fill="currentColor" aria-hidden /> : <ArrowUp size={15} aria-hidden />}
      </button>
      {open && (
        <div className="lc-send-menu" role="menu" aria-label="Send options" data-testid="send-menu-list">
          {rows.map((r) => (
            <button
              key={r.id}
              type="button"
              role="menuitem"
              className="lc-send-menu-row"
              data-testid={r.id === "park" ? "park-button" : `send-menu-${r.id}`}
              disabled={r.disabled}
              title={r.why}
              onClick={() => pick(r.id)}
              onKeyDown={(e) => {
                if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
                e.preventDefault();
                const items = [...(wrap.current?.querySelectorAll<HTMLButtonElement>("[role='menuitem']:not([disabled])") ?? [])];
                const at = items.indexOf(e.currentTarget);
                const next = items[(at + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length];
                next?.focus();
              }}
            >
              <span>{r.label}</span>
              {r.keys && <kbd className="lc-send-menu-key">{r.keys}</kbd>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
