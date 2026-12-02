import { useEffect, useState } from "react";
import { PRODUCT } from "@/lib/product";
import {
  AppearanceSection,
  AttentionSection,
  ConversationSection,
  InterfaceSection,
  NewSessionsSection,
  ReportsSection,
  WindowSection,
} from "./sections";
import { isMacPlatform } from "@/lib/platform-keys";
import { UpdatesSection } from "./UpdatesSection";
import { Dialog } from "../ui/Dialog";
import { DialogHeader } from "../ui/DialogHeader";

interface Props {
  open: boolean;
  onClose: () => void;
  /** T1843: the release-update chip opens the screen on its own tab. */
  initialTab?: TabId;
}

// The settings SCREEN (s829, backlog item 7 — Opus made the layout calls; see the report).
//
// WHAT CHANGED AND WHY. This file used to be a page about the tool-approval hook with four UX
// preferences bolted onto the bottom. The operator's own ordering decision: the screen opens on what
// he actually changes — attention, appearance, new sessions. B264 (owner 2026-10-21): the hook
// itself (the "Approve tools here" tab, which wrote his GLOBAL Claude Code config) is gone; the
// launcher draws Claude Code's own permission prompt from the PTY.
//
// Layout: a 224px nav rail on the left, one section visible at a time in a 680px reading column.
// Below 860px the rail becomes a horizontal chip row — a modal cannot afford a rail at that width.

export type TabId = "attention" | "appearance" | "sessions" | "conversation" | "interface" | "updates";

const TABS: Array<{ id: TabId; label: string; blurb: string }> = [
  { id: "attention", label: "Attention", blurb: "When a pane calls you" },
  // B350: the Window section (open filling the screen) is macOS only.
  { id: "appearance", label: "Appearance", blurb: isMacPlatform() ? "Theme, window" : "Theme" },
  { id: "sessions", label: "New sessions", blurb: "What a fresh session starts on" },
  // B415: how the conversation's action groups sit.
  { id: "conversation", label: "Conversation", blurb: "How the stream reads" },
  { id: "interface", label: "Interface", blurb: "Motion, gauges, diagnostics" },
  { id: "updates", label: "Updates", blurb: "The app and Claude Code" },
];

export function SettingsDialog({ open, onClose, initialTab }: Props) {
  const [tab, setTab] = useState<TabId>(initialTab ?? "attention");
  const [narrow, setNarrow] = useState(false);

  useEffect(() => {
    if (!open) return;
    const measure = () => setNarrow(window.innerWidth < 860);
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [open]);

  if (!open) return null;

  const active = TABS.find((t) => t.id === tab) ?? TABS[0];

  // B171: the shell's dialog; the rail and the page are .lc-set-* classes. The picked section is the
  // neutral elevated step (it was the amber selection tint).
  return (
    <Dialog
      onClose={onClose}
      ariaLabel="Settings"
      initialFocus="panel"
      panelTestId="settings-screen"
      panelStyle={{ width: 960, maxWidth: "94vw", height: 720, maxHeight: "86vh", flexDirection: narrow ? "column" : "row" }}
    >
      <nav aria-label="Settings sections" className={narrow ? "lc-set-nav is-narrow" : "lc-set-nav"}>
        {!narrow && <div className="label-eyebrow">Settings</div>}
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            className="lc-set-tab"
            onClick={() => setTab(t.id)}
            aria-current={t.id === tab ? "page" : undefined}
            title={t.blurb}
          >
            {t.label}
            {!narrow && <span className="blurb">{t.blurb}</span>}
          </button>
        ))}
      </nav>

      {/* `minHeight: 0` (in .lc-set-main / .lc-set-page): at narrow width the dialog stacks as a
          COLUMN, and this panel is then the flex item that refuses to shrink. */}
      <div className="lc-set-main">
        <DialogHeader title={active.label} onClose={onClose} closeLabel="Close settings" />
        <div className="lc-set-page">
          <div>
            {tab === "attention" && <AttentionSection />}
            {tab === "appearance" && (
              <>
                <AppearanceSection />
                <WindowSection />
              </>
            )}
            {tab === "sessions" && <NewSessionsSection />}
            {tab === "conversation" && <ConversationSection />}
            {tab === "interface" && (
              <>
                <InterfaceSection />
                <ReportsSection />
              </>
            )}
            {tab === "updates" && <UpdatesSection />}
          </div>
        </div>
        <footer className="lc-dialog-foot">
          <span>
            Every change here applies immediately and lives in {PRODUCT} only; Claude Code&apos;s own settings
            change only while Usage from every session is on.
          </span>
        </footer>
      </div>
    </Dialog>
  );
}
