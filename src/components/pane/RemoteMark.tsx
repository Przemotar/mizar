// B545 (the maintainer's pick C, 2026-11-19, mockups docs/redesign/b544-b545): Claude Code's "/remote-control is
// active · Continue here, on your phone, or at <url>" line no longer draws in the conversation; the
// header's "remote" mark (B433) holds it. With the link known the mark is a button: a click shows what
// Remote Control does here, the link (selectable), Open in browser and Copy link. Without a link it
// stays the plain mark it was.

import { useRef, useState } from "react";
import { Copy, ExternalLink, Smartphone } from "lucide-react";
import { FooterPopover } from "@/components/updates/UpdatePrompt";
import { openUrl } from "@/lib/ipc/files";

const TITLE = "Remote Control: this session shows in claude.ai/code and the Claude app";

export function RemoteMark({ link }: { link: string | null }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const body = (
    <>
      <Smartphone size={12} aria-hidden />
      <span className="lc-rc-word">remote</span>
    </>
  );
  if (!link) {
    return (
      <span className="lc-rc-mark" data-testid="pane-remote-mark" title={TITLE}>
        {body}
      </span>
    );
  }
  const copy = () => {
    navigator.clipboard
      ?.writeText(link)
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      })
      .catch(() => {});
  };
  return (
    <>
      <button
        ref={ref}
        type="button"
        className="lc-rc-mark is-button"
        data-testid="pane-remote-mark"
        aria-expanded={open}
        title={`${TITLE} - click for the link`}
        onClick={() => setOpen((o) => !o)}
      >
        {body}
      </button>
      {open && (
        <FooterPopover anchor={ref.current} onClose={() => setOpen(false)} label="Remote Control" testId="remote-popover">
          <div className="lc-upd-head">
            <span className="lc-upd-icon" aria-hidden>
              <Smartphone size={14} />
            </span>
            <div className="lc-upd-titles">
              <h3 className="lc-upd-title">Remote Control is on</h3>
            </div>
          </div>
          <p className="lc-upd-status">This session also shows on your phone, in the Claude app and at claude.ai/code.</p>
          <div className="lc-rc-link" data-testid="remote-link" title={link}>
            {link}
          </div>
          <div className="lc-upd-foot">
            <div className="lc-upd-actions">
              <button type="button" className="btn-ghost" data-testid="remote-open" onClick={() => void openUrl(link).catch(() => {})}>
                <ExternalLink size={12} aria-hidden /> Open in browser
              </button>
              <button type="button" className="btn-ghost" data-testid="remote-copy" onClick={copy}>
                <Copy size={12} aria-hidden /> {copied ? "Copied" : "Copy link"}
              </button>
            </div>
          </div>
        </FooterPopover>
      )}
    </>
  );
}
