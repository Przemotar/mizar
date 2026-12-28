// B152 (owner 2026-10-13: "right-click a project on the left, choose Delete to take it off the
// list"): the project row's context menu. Two actions - Remove from list (the folder on disk stays;
// the shared confirm says so) and Project settings. Opens at the pointer, or under the row from the
// keyboard (Shift+F10 / the menu key); Esc, a click outside or a scroll closes it.
// B433 (the maintainer's pick 2026-11-02, variant 2): a Notifications submenu - the project's quiet rule (All /
// Only when it asks / Silent for 1 hour / Silent). It stops toasts and sounds only; Muted (B934) also
// keeps the project's sessions in the list's Muted row.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Bell, BellOff, Check, ChevronRight, History, Settings2, Trash2 } from "lucide-react";
import { activeRule, minutesLeft, QUIET_HOUR_MS, useQuietRulesStore, type QuietRule } from "@/lib/quiet-rules";

interface Props {
  x: number;
  y: number;
  /** B433: the project whose quiet rule the Notifications submenu sets. */
  projectId: string;
  label: string;
  onRemove: () => void;
  onSettings: () => void;
  /** MZ-4 2b: the project's past sessions (the /resume picker), where a newcomer right-clicks for them. */
  onPastSessions?: () => void;
  onClose: () => void;
}

const W = 220;
const SUB_W = 260;

/** B433: what the Notifications row says about the rule in force. */
function ruleWord(r: QuietRule, now: number): string {
  if (r.mode === "asks") return "Asks only";
  if (r.mode === "muted") return "Muted";
  if (r.mode === "silent") return r.until !== undefined ? `Silent ${minutesLeft(r.until, now)}m` : "Silent";
  return "All";
}

export function ProjectRowMenu({ x, y, projectId, label, onRemove, onSettings, onPastSessions, onClose }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const subBox = useRef<HTMLDivElement>(null);
  const [subOpen, setSubOpen] = useState(false);
  const subOpenRef = useRef(false);
  subOpenRef.current = subOpen;
  const stored = useQuietRulesStore((s) => s.byProject[projectId]);
  const now = Date.now();
  const rule = activeRule(stored, now);
  // The sidebar re-renders often (store updates): a fresh onClose must not re-run the effect and
  // pull the focus back to the first row.
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onClose = () => close.current();
    box.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" || (e.key === "ArrowLeft" && subOpenRef.current)) {
        e.preventDefault();
        // B433: Esc (or the left arrow) in the submenu goes back to the menu; Esc in the menu closes it.
        if (subOpenRef.current) {
          setSubOpen(false);
          box.current?.querySelector<HTMLButtonElement>("[data-testid='project-menu-notifications']")?.focus();
          return;
        }
        onClose();
        return;
      }
      if (e.key === "ArrowRight" && document.activeElement?.getAttribute("data-testid") === "project-menu-notifications") {
        e.preventDefault();
        setSubOpen(true);
        return;
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const scope = subOpenRef.current && subBox.current ? subBox.current : box.current;
        const items = [...(scope?.querySelectorAll<HTMLButtonElement>(":scope > button") ?? [])];
        const i = items.indexOf(document.activeElement as HTMLButtonElement);
        const next = e.key === "ArrowDown" ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
        items[next]?.focus();
      }
    };
    const onDown = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node) && !subBox.current?.contains(e.target as Node)) onClose();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("mousedown", onDown, true);
    // B166: a macOS two-finger click sends a wheel event with no movement (the fingers touching
    // the trackpad), right as the menu opens - only a real scroll closes it.
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaX) + Math.abs(e.deltaY) > 0) onClose();
    };
    window.addEventListener("wheel", onWheel, { passive: true });
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener("blur", onClose);
    };
  }, []);
  const left = Math.max(8, Math.min(x, window.innerWidth - W - 8));
  const top = Math.max(8, y);
  // B433: the submenu opens beside its row - on the right, or on the left where the window ends.
  const subLeft = left + W + 4 + SUB_W <= window.innerWidth - 8 ? left + W + 4 : Math.max(8, left - SUB_W - 4);
  // the projects stand at the window's bottom: what would run past it opens higher, by the height it turns out to have
  useLayoutEffect(() => {
    for (const el of [box.current, subBox.current]) {
      const over = el ? el.offsetTop + el.offsetHeight - (window.innerHeight - 8) : 0; // not its rect: the card is still scaling in
      if (el && over > 0) el.style.top = `${Math.max(8, el.offsetTop - over)}px`;
    }
  }, [subOpen]);
  useEffect(() => {
    if (subOpen) subBox.current?.querySelector<HTMLButtonElement>("[aria-checked='true']")?.focus();
  }, [subOpen]);
  const pick = (next: QuietRule) => {
    useQuietRulesStore.getState().setRule(projectId, next);
    onClose();
  };
  const timed = rule.mode === "silent" && rule.until !== undefined;
  const choice = (testId: string, text: string, sub: string, on: boolean, next: () => QuietRule) => (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={on}
      data-testid={testId}
      className="lc-menu-item lc-ctx-item lc-ctx-choice"
      onClick={() => pick(next())}
    >
      <span aria-hidden className="lc-ctx-icon">{on && <Check size={12} />}</span>
      <span className="lc-ctx-text">
        {text}
        <span className="lc-ctx-sub">{sub}</span>
      </span>
    </button>
  );
  const item = (testId: string, icon: React.ReactNode, text: string, run: () => void, danger = false) => (
    <button
      type="button"
      role="menuitem"
      data-testid={testId}
      className="lc-menu-item lc-ctx-item"
      // B433 review: the pointer on another row closes the Notifications submenu
      onMouseEnter={() => setSubOpen(false)}
      onClick={() => {
        onClose();
        run();
      }}
      style={danger ? { color: "var(--lc-error)" } : undefined}
    >
      <span aria-hidden className="lc-ctx-icon">{icon}</span>
      {text}
    </button>
  );
  return createPortal(
    <>
    <div
      ref={box}
      role="menu"
      aria-label={`Project ${label}`}
      data-testid="project-row-menu"
      className="lc-ctx-menu"
      style={{ left, top, width: W }}
    >
      {onPastSessions && item("project-menu-past-sessions", <History size={14} />, "Past sessions…", onPastSessions)}
      {item("project-menu-settings", <Settings2 size={14} />, "Project settings…", onSettings)}
      <button
        type="button"
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={subOpen}
        data-testid="project-menu-notifications"
        className={subOpen ? "lc-menu-item lc-ctx-item is-open" : "lc-menu-item lc-ctx-item"}
        onClick={() => setSubOpen(true)}
        onMouseEnter={() => setSubOpen(true)}
      >
        <span aria-hidden className="lc-ctx-icon">{rule.mode === "all" ? <Bell size={14} /> : <BellOff size={14} />}</span>
        <span style={{ flex: 1 }}>Notifications</span>
        <span className="lc-ctx-end" data-testid="project-menu-notifications-state">
          {ruleWord(rule, now)}
          <ChevronRight size={12} aria-hidden />
        </span>
      </button>
      <div className="lc-ctx-div" role="separator" />
      {item("project-menu-remove", <Trash2 size={14} />, "Remove from list…", onRemove, true)}
    </div>
    {subOpen && (
        <div
          ref={subBox}
          role="menu"
          aria-label={`Notifications for ${label}`}
          data-testid="project-notifications-menu"
          className="lc-ctx-menu lc-ctx-submenu"
          style={{ left: subLeft, top: top + 34, width: SUB_W }}
        >
          {choice("quiet-all", "All", "questions, permissions, finished turns", rule.mode === "all", () => ({ mode: "all" }))}
          {choice("quiet-asks", "Only when it asks", "no toast or sound for a finished turn", rule.mode === "asks", () => ({ mode: "asks" }))}
          {choice("quiet-muted", "Muted", "one quiet row in the list, lit only for a question", rule.mode === "muted", () => ({ mode: "muted" }))}
          <div className="lc-ctx-div" role="separator" />
          {choice(
            "quiet-hour",
            "Silent for 1 hour",
            timed ? `${minutesLeft(rule.until!, now)} minutes left` : "then back to All",
            timed,
            () => ({ mode: "silent", until: Date.now() + QUIET_HOUR_MS }),
          )}
          {choice("quiet-silent", "Silent", "no toast, no sound; the pane still lights up", rule.mode === "silent" && !timed, () => ({ mode: "silent" }))}
        </div>
      )}
    </>,
    document.body,
  );
}
