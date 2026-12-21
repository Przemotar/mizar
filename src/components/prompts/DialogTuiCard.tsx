// B726 - a Claude Code dialog with unnumbered choices (/chrome and its kind), mirrored as a card: the
// title and status rows as drawn, one button per choice, Close. Every action is Claude Code's own key
// on its own screen (lib/pty-dialog-tui.ts); nothing here decides for him.
import { useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { DialogTuiScreen } from "@/lib/pty-dialog-tui";

export function DialogTuiCard({ screen, onSelect, onEnter, onSubmitText, onCopyAt, onTab, onClose }: { screen: DialogTuiScreen; onSelect: (pos: number) => void; onEnter: () => void; onSubmitText: (text: string) => void; onCopyAt?: (pos: number) => void; onTab?: (delta: number) => void; onClose: () => void }) {
  const tabs = screen.tabs;
  const [text, setText] = useState("");
  return (
    <div className="lc-auq" data-testid="dialog-tui-card">
      <div className="lc-auq-head">
        <span className="lc-auq-dot" />
        <span>{screen.title}</span>
      </div>
      {/* B797: a panel with tabs (/sandbox): each tab is Claude Code's ←/→ by its distance; where the
          screen does not say which one is drawn, the arrows step one at a time */}
      {tabs && onTab && (
        <div className="lc-auq-tabs" data-testid="dialog-tui-tabs" role="tablist" style={{ display: "flex", gap: 6, padding: "0 12px 6px", flexWrap: "wrap", alignItems: "center" }}>
          {tabs.current === null && (
            <button className="lc-auq-btn" data-variant="ghost" data-testid="dialog-tui-tab-prev" onClick={() => onTab(-1)} title="Claude Code's ←" aria-label="Previous tab">
              <ChevronLeft size={14} aria-hidden />
            </button>
          )}
          {tabs.titles.map((t, i) => (
            <button
              key={t}
              role="tab"
              aria-selected={tabs.current === i}
              className="lc-auq-tab"
              data-testid="dialog-tui-tab"
              data-tab={t}
              data-current={tabs.current === i ? "1" : "0"}
              disabled={tabs.current === null}
              onClick={() => tabs.current !== null && tabs.current !== i && onTab(i - tabs.current)}
              title={tabs.current === null ? undefined : "Claude Code's ←/→"}
            >
              {t}
            </button>
          ))}
          {tabs.current === null && (
            <button className="lc-auq-btn" data-variant="ghost" data-testid="dialog-tui-tab-next" onClick={() => onTab(1)} title="Claude Code's →" aria-label="Next tab">
              <ChevronRight size={14} aria-hidden />
            </button>
          )}
        </div>
      )}
      {screen.body.length > 0 && (
        <div
          className="lc-auq-body"
          data-testid="dialog-tui-body"
          // B727: /mobile's QR code is drawn in block characters - only a monospace font keeps it square
          style={{ whiteSpace: "pre-wrap", fontSize: 12, ...(/[█▀▄]/.test(screen.body.join("")) ? { fontFamily: "var(--font-mono)", lineHeight: 1 } : {}) }}
        >
          {screen.body.join("\n")}
        </div>
      )}
      {screen.options.length > 0 && <div className="lc-auq-options" data-axis={screen.axis} style={screen.axis === "horizontal" ? { display: "flex", flexDirection: "row", flexWrap: "wrap", gap: 6 } : undefined}>
        {screen.options.map((o) => {
          const row = (
          <button key={o.pos} className="lc-auq-option" data-testid="dialog-tui-option" data-label={o.label} data-live={o.selected ? "1" : "0"} data-checked={o.checked === undefined ? undefined : o.checked ? "1" : "0"} onClick={() => onSelect(o.pos)} style={screen.axis === "horizontal" ? { width: "auto", flex: "0 0 auto" } : undefined}>
            {/* B737: a Space-toggle row shows its box or its value; a click toggles it (Space) */}
            <span>
              {o.checked !== undefined && <span aria-hidden="true" style={{ marginRight: 8 }}>{o.checked ? "☑" : "☐"}</span>}
              {o.label}
              {/* B797: the value in force (Claude Code's ✔) */}
              {o.current && <span data-testid="dialog-tui-current" style={{ marginLeft: 10, color: "var(--fg-muted)" }}>✔ in use</span>}
              {o.value !== undefined && <span style={{ marginLeft: 10, color: "var(--fg-muted)" }}>{o.value}</span>}
              {o.detail && <span style={{ display: "block", fontSize: 11, color: "var(--fg-muted)", fontFamily: "var(--font-mono)" }}>{o.detail}</span>}
            </span>
          </button>
          );
          // B738: an artifact's row is Attach (Enter); Copy URL (Claude Code's c) stands beside it
          return screen.artifacts && onCopyAt ? (
            <div key={o.pos} style={{ display: "flex", gap: 6, alignItems: "stretch" }}>
              {row}
              <button className="lc-auq-btn" data-variant="ghost" data-testid="dialog-tui-copy" onClick={() => onCopyAt(o.pos)} title="Claude Code's c" style={{ fontSize: 12, padding: "2px 10px", alignSelf: "center", whiteSpace: "nowrap" }}>
                Copy URL
              </button>
            </div>
          ) : row;
        })}
      </div>}
      {/* B729: Claude Code's text field (/add-dir's Directory path): typed there, then its Enter */}
      {screen.input && (
        <form
          className="lc-auq-body"
          data-testid="dialog-tui-input-row"
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim()) onSubmitText(text.trim());
          }}
        >
          <label style={{ display: "block", fontSize: 12, color: "var(--fg-muted)", marginBottom: 4 }}>{screen.input.label}</label>
          <input
            data-testid="dialog-tui-input"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={screen.input.placeholder}
            style={{ width: "100%", font: "inherit", fontSize: 13, padding: "6px 8px", borderRadius: 6, border: "1px solid var(--border)", background: "var(--bg-base, transparent)", color: "var(--fg-primary)" }}
          />
        </form>
      )}
      {screen.after.length > 0 && (
        <div className="lc-auq-keys" data-testid="dialog-tui-after" style={{ whiteSpace: "pre-wrap", marginTop: 6 }}>
          {screen.after.join("\n")}
        </div>
      )}
      <div className="lc-auq-actions" style={{ display: "flex", justifyContent: "flex-end", alignItems: "stretch", padding: "8px 12px 12px" }}>
        {/* B728: a panel's one Enter action (Copy link, Continue), next to Close */}
        {screen.enterLabel && (
          <button
            className="lc-auq-btn"
            data-testid="dialog-tui-enter"
            onClick={() => (screen.input ? text.trim() && onSubmitText(text.trim()) : onEnter())}
            disabled={Boolean(screen.input) && !text.trim()}
            title="Claude Code's Enter"
            style={{ marginRight: 8 }}
          >
            {screen.enterLabel}
          </button>
        )}
        <button className="lc-auq-btn" data-variant="ghost" data-testid="dialog-tui-close" onClick={onClose} title="Claude Code's Esc">
          Close
        </button>
      </div>
    </div>
  );
}
