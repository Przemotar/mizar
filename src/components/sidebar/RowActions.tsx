// B928 (D0096): the actions a session's row shows on hover: the star, Settle, the X.

import { Check, Star, X } from "lucide-react";
import { usePinStore, type PinInfo } from "@/stores/pinStore";

export function RowActions({
  uuid,
  info,
  settled,
  onSettle,
  onClose,
}: {
  /** The session; none while it starts, and then it cannot be pinned. */
  uuid?: string;
  /** What its pin keeps of it. */
  info: PinInfo;
  settled: boolean;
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
