// B928 (D0096): the actions a session's row shows on hover: the star, Mute (B934), Settle, the X.

import { Bell, BellOff, Check, Star, X } from "lucide-react";
import { usePinStore, type PinInfo } from "@/stores/pinStore";

export function RowActions({
  uuid,
  info,
  settled,
  muted,
  onMute,
  onSettle,
  onClose,
}: {
  /** The session; none while it starts, and then it cannot be pinned. */
  uuid?: string;
  /** What its pin keeps of it. */
  info: PinInfo;
  settled: boolean;
  /** B934: its project is muted; the button mutes and unmutes the whole project. */
  muted: boolean;
  onMute: () => void;
  onSettle?: () => void;
  onClose?: () => void;
}) {
  const pinned = usePinStore((s) => !!uuid && s.pins.has(uuid));
  const toggle = usePinStore((s) => s.toggle);
  return (
    <>
      {uuid && (
        <button type="button" className="lc-icon-btn is-xs" data-testid="inbox-pin" aria-pressed={pinned} aria-label={pinned ? "Unpin" : "Pin"} title={pinned ? "Unpin" : "Pin to the top: it stays in the list"} onClick={() => toggle(uuid, info)}>
          <Star size={13} aria-hidden fill={pinned ? "currentColor" : "none"} />
        </button>
      )}
      <button type="button" className="lc-icon-btn is-xs" data-testid="inbox-mute" aria-label={muted ? "Unmute project" : "Mute project"} title={muted ? "Unmute project" : "Mute project: one quiet row, lit only for a question"} onClick={onMute}>
        {muted ? <Bell size={13} aria-hidden /> : <BellOff size={13} aria-hidden />}
      </button>
      {onSettle && (
        <button type="button" className="lc-icon-btn is-xs" data-testid="inbox-settle" title={settled ? "Unsettle (E)" : "Settle (E)"} aria-label="Settle" onClick={onSettle}>
          <Check size={13} aria-hidden />
        </button>
      )}
      {onClose && (
        <button type="button" className="lc-icon-btn is-xs" data-testid="inbox-close" title="Close the session (Recent opens it again)" aria-label="Close" onClick={onClose}>
          <X size={13} aria-hidden />
        </button>
      )}
    </>
  );
}
