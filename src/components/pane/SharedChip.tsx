// B610 (report 2026-11-24-1510, his pick 2026-11-24: variant A, "shared"): another window holds this
// session (his phone, `claude agents`, another app attached to it) and the pane goes on showing it
// live. A quiet chip in the header says so (not amber: nothing waits for him); its popover says what
// that means and holds Take back. Which window took it Claude Code does not say, so the chip says
// "elsewhere" rather than guess a name.

import { useRef, useState } from "react";
import { MonitorSmartphone } from "lucide-react";
import { FooterPopover } from "@/components/updates/UpdatePrompt";
import { formatAge } from "@/lib/background-sessions";
import { formatStamp } from "@/lib/turn-duration";

export function SharedChip({ since, onTakeBack }: { since: number; onTakeBack: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={ref}
        type="button"
        className="lc-rc-mark is-button lc-shared-chip"
        data-testid="pane-shared-chip"
        aria-expanded={open}
        title="Another window holds this session; it goes on here live - sending a message here takes it back"
        onClick={() => setOpen((o) => !o)}
      >
        <MonitorSmartphone size={12} aria-hidden />
        <span className="lc-rc-word">Also open elsewhere</span>
      </button>
      {open && (
        <FooterPopover anchor={ref.current} onClose={() => setOpen(false)} label="Session held elsewhere" testId="shared-popover">
          <div className="lc-upd-head">
            <span className="lc-upd-icon" aria-hidden>
              <MonitorSmartphone size={14} />
            </span>
            <div className="lc-upd-titles">
              <h3 className="lc-upd-title">Another window holds this session</h3>
              <span className="lc-upd-versions">since {formatStamp(since)} · {formatAge(since, Date.now())}</span>
            </div>
          </div>
          <p className="lc-upd-status">
            Your phone, claude agents or another app opened it. You see it live here. Sending a message here takes it back:
            that window lets go, and it can open the session again later.
          </p>
          <div className="lc-upd-foot">
            <div className="lc-upd-actions">
              <button
                type="button"
                className="btn-primary"
                data-testid="shared-take-back"
                onClick={() => {
                  setOpen(false);
                  onTakeBack();
                }}
              >
                Take back here
              </button>
            </div>
          </div>
        </FooterPopover>
      )}
    </>
  );
}
