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
  /** B798 (2.1.334): Claude Code's Space (toggle) or f (favorite) on the row at `targetPos`. */
  onKeyAt?: (targetPos: number, key: " " | "f") => void;
  /** B798: a tab by its distance from the drawn one (←/→). */
  onTab?: (delta: number) => void;
  /** B798: an option's value one step left or right (`←/→ to change`) on the row at `targetPos`. */
  onChange?: (targetPos: number, delta: number) => void;
  /** B798: Claude Code's search (`/`, then the words). */
  onSearch?: (text: string) => void;
  /** B798: a footer key for the row (Marketplaces' `u` update, `d` turn off). */
  onRowKey?: (targetPos: number, key: string) => void;
}

export function PluginTuiCard({ screen, onSelect, onBack, onKeyAt, onTab, onChange, onSearch, onRowKey }: Props) {
  const [query, setQuery] = useState("");
  const modern = screen.view !== undefined;
  const currentTab = screen.tabs.findIndex((t) => t.current);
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
      // a held key is one choice; a button the keyboard stands on ("Back") takes its own Enter
      if (e.repeat) return e.preventDefault();
      if (e.target !== e.currentTarget && (e.target as Element).closest("button")) return;
      e.preventDefault();
      onSelect(focus);
    }
  };

  return (
    <div className="lc-auq" data-testid="plugin-tui-card" tabIndex={0} onKeyDown={onCardKeyDown}>
      <div className="lc-auq-head">
        <span className="lc-auq-dot" />
        <span>{screen.scopeMenu ? "Where should this plugin be installed?" : modern && screen.heading ? screen.heading : "Claude Code plugins"}</span>
      </div>
      {screen.tabs.length > 0 && (
        <div className="lc-auq-tabs" data-testid="plugin-tui-tabs">
          {/* B798: on 2.1.334 a tab is a click (←/→ by its distance) where the screen says which is drawn */}
          {screen.tabs.map((t, i) =>
            modern && onTab && currentTab >= 0 && screen.view !== "options" ? (
              <button
                key={t.title}
                type="button"
                className="lc-auq-tab"
                data-testid="plugin-tui-tab"
                data-tab={t.title}
                data-current={t.current ? "1" : "0"}
                data-answered="0"
                onClick={() => i !== currentTab && onTab(i - currentTab)}
                title="Claude Code's ←/→"
              >
                {t.title}
              </button>
            ) : (
              <span key={t.title} className="lc-auq-tab" data-current={t.current ? "1" : "0"} data-answered="0">
                {t.title}
              </span>
            ),
          )}
        </div>
      )}
      {/* B798: a plugin's or a marketplace's page - its `Label:  value` rows and its text, as drawn */}
      {modern && (screen.info?.length || screen.text?.length) ? (
        <div className="lc-auq-body" data-testid="plugin-tui-page">
          {screen.info?.map((r) => (
            <div key={r.label} data-testid="plugin-tui-info" style={{ fontSize: 12 }}>
              <span style={{ color: "var(--fg-muted)" }}>{r.label}:</span> {r.value}
            </div>
          ))}
          {screen.text && screen.text.length > 0 && (
            <div data-testid="plugin-tui-text" style={{ whiteSpace: "pre-wrap", fontSize: 12, marginTop: screen.info?.length ? 6 : 0, maxHeight: 220, overflow: "auto" }}>
              {screen.text.join("\n")}
            </div>
          )}
        </div>
      ) : null}
      {modern && screen.keys?.search && onSearch && (
        <form
          className="lc-auq-body"
          data-testid="plugin-tui-search"
          style={{ display: "flex", gap: 6, alignItems: "center" }}
          onSubmit={(e) => {
            e.preventDefault();
            if (query.trim()) onSearch(query.trim());
          }}
        >
          <input
            data-testid="plugin-tui-search-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={screen.search ?? "Search"}
            onKeyDown={(e) => e.stopPropagation()}
            style={{ flex: 1, minWidth: 0, font: "inherit", fontSize: 13, padding: "4px 8px", borderRadius: 6, border: "1px solid var(--border)", background: "var(--bg-base, transparent)", color: "var(--fg-primary)" }}
          />
          <button type="submit" className="lc-auq-btn" data-variant="ghost" data-testid="plugin-tui-search-go" disabled={!query.trim()} title="Claude Code's / and the words">
            Search
          </button>
        </form>
      )}
      {!modern && screen.heading && (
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
        {screen.rows.map((r, pos) => {
          const sectionHead = r.section && r.section !== screen.rows[pos - 1]?.section;
          const row = (
            <button
              key={r.index}
              className="lc-auq-option"
              data-testid="plugin-tui-row"
              data-plugin-index={r.index}
              data-label={r.label}
              data-mark={r.mark}
              data-live={r.selected ? "1" : "0"}
              data-focus={pos === focus ? "1" : "0"}
              onClick={() => onSelect(pos)}
              title="Click to select (sends keystrokes to the terminal)"
              style={modern ? { flex: 1, minWidth: 0 } : undefined}
            >
              <span style={{ minWidth: 0 }}>
                {!modern && <span className="lc-auq-index lc-auq-index--lead">{r.index}</span>}
                {/* B798: the row's mark as Claude Code draws it - on, off, about to change, add */}
                {r.mark && <span aria-hidden="true" style={{ marginRight: 8, color: r.mark === "changing" ? "var(--lc-warning, var(--fg-primary))" : "var(--fg-muted)" }}>{r.mark === "on" ? "✔" : r.mark === "off" ? "☐" : r.mark === "add" ? "+" : "→"}</span>}
                {r.label}
                {r.meta && <span style={{ marginLeft: 10, color: "var(--fg-muted)", fontSize: 12 }}>{r.meta}</span>}
                {r.note && <span data-testid="plugin-tui-note" style={{ marginLeft: 10, color: "var(--lc-warning, var(--fg-primary))", fontSize: 12 }}>{r.note}</span>}
                {r.desc && modern && <span style={{ display: "block", fontSize: 12, color: "var(--fg-muted)" }}>{r.desc}</span>}
              </span>
            </button>
          );
          // the footer's other keys act on the row under the caret only (they are drawn for it)
          const rowKeys = r.selected && r.mark !== "add" ? (screen.keys?.extra ?? []) : [];
          const extras = modern && (screen.keys?.toggle || screen.keys?.favorite || rowKeys.length > 0 || (screen.view === "options" && r.value !== undefined));
          return (
            <div key={r.index} data-testid="plugin-tui-row-wrap">
              {sectionHead && <div data-testid="plugin-tui-section" style={{ fontSize: 11, color: "var(--fg-muted)", margin: "8px 0 2px" }}>{r.section}</div>}
              {extras ? (
                <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                  {row}
                  {screen.view === "options" && r.value !== undefined && onChange && (
                    <span style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
                      <button type="button" className="lc-auq-btn" data-variant="ghost" data-testid="plugin-tui-prev" onClick={() => onChange(pos, -1)} title="Claude Code's ←">◀</button>
                      <span data-testid="plugin-tui-value" style={{ fontSize: 12 }}>{r.value}</span>
                      <button type="button" className="lc-auq-btn" data-variant="ghost" data-testid="plugin-tui-next" onClick={() => onChange(pos, 1)} title="Claude Code's →">▶</button>
                    </span>
                  )}
                  {screen.keys?.toggle && r.mark !== "add" && onKeyAt && (
                    <button type="button" className="lc-auq-btn" data-variant="ghost" data-testid="plugin-tui-toggle" onClick={() => onKeyAt(pos, " ")} title="Claude Code's Space" style={{ whiteSpace: "nowrap" }}>
                      {r.mark === "off" ? "Pick" : "Turn on/off"}
                    </button>
                  )}
                  {onRowKey &&
                    rowKeys.map((k) => (
                      <button key={k.key} type="button" className="lc-auq-btn" data-variant="ghost" data-testid="plugin-tui-rowkey" data-key={k.key} onClick={() => onRowKey(pos, k.key)} title={`Claude Code's ${k.key}`} style={{ whiteSpace: "nowrap" }}>
                        {k.label}
                      </button>
                    ))}
                  {screen.keys?.favorite && r.mark !== "add" && onKeyAt && (
                    <button type="button" className="lc-auq-btn" data-variant="ghost" data-testid="plugin-tui-favorite" onClick={() => onKeyAt(pos, "f")} title="Claude Code's f" aria-label="Favorite">
                      ★
                    </button>
                  )}
                </div>
              ) : (
                row
              )}
            </div>
          );
        })}
      </div>
      {modern && screen.notes && screen.notes.length > 0 && (
        <div className="lc-auq-keys" data-testid="plugin-tui-notes" style={{ whiteSpace: "pre-wrap" }}>
          {screen.notes.join("\n")}
        </div>
      )}
      <div className="lc-auq-foot">
        <button
          className="lc-auq-btn"
          // B585 (13): a way back is a quiet button; honey is only for the card's commit.
          data-variant="ghost"
          data-testid="plugin-tui-back"
          onClick={onBack}
          title="Esc — Claude Code's own way back out of this screen"
        >
          {modern ? `${screen.keys?.back ?? "Close"} (Esc)` : "Back (Esc)"}
        </button>
        <span>{PRODUCT} drives Claude Code's own menu; nothing is installed until you pick.</span>
      </div>
      <div className="lc-auq-keys" data-testid="plugin-tui-keys">
        {modern ? screen.footer || "Esc to close" : screen.loading ? "Esc to close" : "Enter to select · ↑↓ navigate · Esc to go back"}
      </div>
    </div>
  );
}
