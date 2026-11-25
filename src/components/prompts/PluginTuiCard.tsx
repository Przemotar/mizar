import { useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { PluginTuiScreen } from "@/lib/pty-plugin-tui";
import { PRODUCT } from "@/lib/product";

// T1778 (owner s847 08:59) — the `/plugin` TUI as a CARD in the launcher, never "open the raw
// terminal". Same surface language as the AskUserQuestion card (`PtyAuqPrompt`), and deliberately
// the same `.lc-auq-*` classes: one namespace for "a CC-owned interactive screen mirrored here",
// so a restyle of that surface moves both and the app grows no second token set.
//
// What the card owes the operator, in the owner's order:
//   * the tab row Claude Code draws (Discover / Installed / Marketplaces / Errors / Stats) as a
//     MAP of where the TUI is — it is text, not controls, for the same reason the AUQ tab strip is;
//   * the rows, clickable, driven by INDEX (the handler computes the move from the TUI's caret);
//   * a way OUT that is Claude Code's own (`Esc to go back`), so the operator is never stuck
//     behind an invisible menu — which was F26.
interface Props {
  screen: PluginTuiScreen;
  /** select the row at 0-based `targetPos` (the caller computes the caret-relative move). */
  onSelect: (targetPos: number) => void;
  /** Esc — Claude Code's own way back out of the TUI. */
  onBack: () => void;
}

export function PluginTuiCard({ screen, onSelect, onBack }: Props) {
  // The card's own focus, by index — never the screen's caret alone. The AUQ card's T1777 scar:
  // a card whose ↑/↓ moved "the parsed caret" did nothing the moment the parse of that caret was
  // the part that broke.
  const caretPos = Math.max(0, screen.rows.findIndex((r) => r.selected));
  const [focusPos, setFocusPos] = useState(caretPos);
  const focus = Math.min(focusPos, Math.max(0, screen.rows.length - 1));

  const onCardKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    // B585 (9): a loading card has no rows, and Esc still closes Claude Code's screen.
    if (e.key === "Escape") {
      e.preventDefault();
      onBack();
      return;
    }
    if (!screen.rows.length) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const delta = e.key === "ArrowDown" ? 1 : -1;
      setFocusPos((p) => Math.min(screen.rows.length - 1, Math.max(0, p + delta)));
      return;
    }
    if (/^[1-9]$/.test(e.key)) {
      const pos = Number(e.key) - 1;
      if (pos < screen.rows.length) {
        e.preventDefault();
        setFocusPos(pos);
      }
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      onSelect(focus);
    }
  };

  return (
    <div className="lc-auq" data-testid="plugin-tui-card" tabIndex={0} onKeyDown={onCardKeyDown}>
      <div className="lc-auq-head">
        <span className="lc-auq-dot" />
        <span>{screen.scopeMenu ? "Where should this plugin be installed?" : "Claude Code plugins"}</span>
      </div>
      {screen.tabs.length > 0 && (
        <div className="lc-auq-tabs" data-testid="plugin-tui-tabs">
          {screen.tabs.map((t) => (
            <span
              key={t.title}
              className="lc-auq-tab"
              data-current={t.current ? "1" : "0"}
              data-answered="0"
            >
              {t.title}
            </span>
          ))}
        </div>
      )}
      {screen.heading && (
        <div className="lc-auq-body">
          <div className="lc-auq-question">{screen.heading}</div>
        </div>
      )}
      {/* B585 (9): Claude Code is still loading the marketplace - the card is up, in its words. */}
      {screen.loading && (
        <div className="lc-auq-body">
          <div className="lc-auq-note" data-testid="plugin-tui-loading">{screen.loading}</div>
        </div>
      )}
      <div className="lc-auq-options">
        {screen.rows.map((r, pos) => (
          <button
            key={r.index}
            className="lc-auq-option"
            data-testid="plugin-tui-row"
            data-plugin-index={r.index}
            data-live={r.selected ? "1" : "0"}
            data-focus={pos === focus ? "1" : "0"}
            onClick={() => onSelect(pos)}
            title="Click to select (sends keystrokes to the terminal)"
          >
            <span>
              <span className="lc-auq-index lc-auq-index--lead">{r.index}</span>
              {r.label}
            </span>
          </button>
        ))}
      </div>
      <div className="lc-auq-foot">
        <button
          className="lc-auq-btn"
          // B585 (13): a way back is a quiet button; honey is only for the card's commit.
          data-variant="ghost"
          data-testid="plugin-tui-back"
          onClick={onBack}
          title="Esc — Claude Code's own way back out of this screen"
        >
          Back (Esc)
        </button>
        <span>{PRODUCT} drives Claude Code's own menu; nothing is installed until you pick.</span>
      </div>
      <div className="lc-auq-keys" data-testid="plugin-tui-keys">
        {screen.loading ? "Esc to close" : "Enter to select · ↑↓ navigate · Esc to go back"}
      </div>
    </div>
  );
}
