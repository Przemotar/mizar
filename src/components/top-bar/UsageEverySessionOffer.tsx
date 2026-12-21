import { useEffect, useState } from "react";
import { statuslineGlobalGet, statuslineGlobalSet } from "@/lib/tauri";
import { PRODUCT } from "@/lib/product";
import { useDetachedSessionsStore } from "@/stores/detachedSessionsStore";
import { readLocalJson, writeLocalJson } from "@/lib/local-store";

/** B770: "No thanks" is for good on this machine (Settings > Interface still has the switch). */
const USAGE_OFFER_DISMISSED_KEY = "mizar:usage-every-session-offer-dismissed";

function dismissedForGood(): boolean {
  return readLocalJson<boolean>(USAGE_OFFER_DISMISSED_KEY, false) === true;
}

/**
 * B770 (his pick 2.12, after D0081): "Usage from every session" changes Claude Code's own
 * settings.json, so it is never turned on silently - but a switch buried in Settings is found by
 * nobody. The offer sits under the gauges, and only when it would help: the switch is off, the 7-day
 * figure is unknown or old, and a session outside Mizar's panes runs (such a one reports usage only to
 * the user's statusLine; on a first start there is none, and the words mean nothing yet). One click
 * turns it on; "No thanks" hides it for good.
 */
export function UsageEverySessionOffer({ figureMissing }: { figureMissing: boolean }) {
  const [on, setOn] = useState<boolean | null>(null);
  const [dismissed, setDismissed] = useState(dismissedForGood);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");

  const outside = useDetachedSessionsStore((s) => s.hosted.length + s.machine.length > 0);
  const helps = figureMissing && outside;
  useEffect(() => {
    if (!helps || dismissed) return;
    let alive = true;
    statuslineGlobalGet()
      .then((v) => alive && setOn(v))
      .catch(() => alive && setOn(null)); // unknown: no claim, no offer
    return () => {
      alive = false;
    };
  }, [helps, dismissed]);

  if (!helps || dismissed || on !== false) return null;

  const turnOn = async () => {
    try {
      await statuslineGlobalSet(true);
      setOn(true);
      setOpen(false);
    } catch (err) {
      setError(String(err));
    }
  };
  const noThanks = () => {
    writeLocalJson(USAGE_OFFER_DISMISSED_KEY, true); // no storage: hidden for this run only
    setDismissed(true);
  };

  return (
    <span className="lc-host-chip-anchor" data-testid="usage-offer">
      <button
        type="button"
        className="lc-host-chip"
        data-testid="usage-offer-chip"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        title="Sessions in Claude Code's background do not report usage here. Click for details."
      >
        Usage: background sessions not counted
      </button>
      {open && (
        <div className="lc-host-banner" role="status" data-testid="usage-offer-popover">
          <span>
            {error
              ? `Could not turn it on: ${error}`
              : `Sessions in Claude Code's background and in other terminals report usage only to your status line command. Turn on puts ${PRODUCT} in front of it in Claude Code's settings.json: your line looks as before, a copy of the file is kept first, and Settings > Interface turns it off again.`}
          </span>
          <span className="lc-host-banner-actions">
            <button type="button" className="lc-app-bar-btn" data-testid="usage-offer-on" onClick={() => void turnOn()}>
              Turn on
            </button>
            <button type="button" className="lc-app-bar-btn" data-testid="usage-offer-no" onClick={noThanks}>
              No thanks
            </button>
          </span>
        </div>
      )}
    </span>
  );
}
