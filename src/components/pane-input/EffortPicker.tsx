// s804 — EffortPicker overlay, the sibling of ModelPicker. `/effort` opens it.
//
// WHY AN OVERLAY AND NOT THE STATUSLINE DROPDOWN. The first cut of this fix opened the `effort`
// dropdown in the pane statusline. Two problems: that dropdown only exists when `cliOptions` has
// loaded, so `/effort` could open nothing at all; and `/model` — the command right next to it —
// opens a real overlay, so the two commands behaved differently for no reason the operator can see.
// A slash command must produce the same class of UI as its neighbour.
//
// Unlike the model picker, choosing here needs NO restart: the TUI applies `/effort <level>` to the
// running session.

import { EFFORT_DESCRIPTION } from "@/lib/effort-levels";
import { useEffect, useRef, useState } from "react";
import { useModalLayer } from "@/components/ui/Dialog";
import { useTabsStore } from "@/stores/tabsStore";
import { pickScope } from "@/lib/new-session-intent";
import { ProjectPickLine } from "./ProjectPickLine";
import { Kbd } from "../ui/Kbd";
import { rememberProjectPick } from "@/lib/project-pick-memory";
import { EFFORT_LEVELS, ccDefaultEffort } from "@/lib/tauri";
import { effortLevelsForModel } from "@/generated/cc-capabilities";
import { requestEffortChange } from "@/lib/effort-handoff";

interface Props {
  tabId: string;
  /** Level explicitly set for this tab, if any. `null` = inheriting whatever CC is configured to do. */
  overrideEffort: string | null;
  /** Level Claude Code reports for itself, parsed from its own statusline. Strongest signal. */
  ccReportedEffort: string | null;
  /** Working dir, to read CC's configured `effortLevel` when nothing else is known. */
  workingDir: string | null;
  /** Levels parsed from `claude --help`; falls back to the CLI's documented set. */
  availableLevels?: readonly string[];
  /** The model this tab is running — the levels offered are scoped to what it HAS (T1645). */
  modelId?: string | null;
  onClose: () => void;
}

// s836 point H (gate follow-through): the per-level copy lives in `lib/effort-levels.ts`, so the
// picker's descriptions and the tray's one-letter marks are one table instead of two.
const LEVEL_INFO = EFFORT_DESCRIPTION;

export function EffortPicker({
  tabId,
  overrideEffort,
  ccReportedEffort,
  workingDir,
  availableLevels,
  modelId,
  onClose,
}: Props) {
  // T1645 acceptance 5 — scope to the model's own capabilities when Claude Code's registry knows
  // it; `null` (an unknown or new model) keeps the full list, because absence must never subtract.
  const scoped = effortLevelsForModel(modelId);
  const LEVELS: readonly string[] =
    scoped ?? (availableLevels && availableLevels.length > 0 ? availableLevels : EFFORT_LEVELS);

  // What the session is running at RIGHT NOW, same precedence as the statusline: CC's own report,
  // then this tab's override, then CC's configured default. `null` until the last of those answers.
  const [ccDefault, setCcDefault] = useState<string | null>(null);
  // B26: the pane's tab, for the "what a pick does" line.
  const pickTab = useTabsStore((s) => s.tabs.find((t) => t.tabId === tabId));
  useEffect(() => {
    let cancelled = false;
    void ccDefaultEffort(workingDir)
      .then((e) => {
        if (!cancelled) setCcDefault(e?.level ?? null);
      })
      .catch((err: unknown) => console.debug("cc_default_effort:", err));
    return () => {
      cancelled = true;
    };
  }, [workingDir]);
  const current = ccReportedEffort ?? overrideEffort ?? ccDefault;

  const [selected, setSelected] = useState(0);
  // Keep the highlight on the live level once it is known, without fighting the user's arrow keys.
  const movedRef = useRef(false);
  useEffect(() => {
    if (movedRef.current || !current) return;
    const i = LEVELS.indexOf(current);
    if (i >= 0) setSelected(i);
  }, [current, LEVELS]);

  const updateOverrides = useTabsStore((s) => s.updateOverrides);
  // Same race guard as ModelPicker: the Enter that OPENED this overlay must not also select.
  const mountedAt = useRef(Date.now());
  const applyingRef = useRef(false);

  const apply = async (level: string) => {
    if (applyingRef.current) return;
    applyingRef.current = true;
    updateOverrides(tabId, { effort: level });
    onClose();
    const tab = useTabsStore.getState().tabs.find((t) => t.tabId === tabId);
    // B38: new sessions of this project start on it.
    if (tab) rememberProjectPick(tab.agentId, { effort: level });
    const sessionId = tab?.session?.session_id;
    const say = (text: string) => {
      if (sessionId) {
        window.dispatchEvent(new CustomEvent("lc-system-msg", { detail: { sessionId, text } }));
      }
    };
    // B542: a fresh session switches live too (B255 puts CC's global default back).
    if (sessionId && tab?.status === "ready") {
      try {
        say(await requestEffortChange(sessionId, level));
        return;
      } catch (err) {
        console.warn("/effort write failed — the override still applies on restart:", err);
      }
    }
    say(`effort → ${level} (recorded for this tab; a restart applies it on this transport)`);
  };

  // the handler is read when a key comes: it sees this render's selection and callbacks while
  // the listener is added once
  const onKeyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  onKeyRef.current = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      movedRef.current = true;
      // `% 0` is NaN — an empty list (a model without effort) must not break the highlight.
      if (LEVELS.length) setSelected((i) => (i + 1) % LEVELS.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      movedRef.current = true;
      if (LEVELS.length) setSelected((i) => (i - 1 + LEVELS.length) % LEVELS.length);
    } else if (e.key === "Enter") {
      if (Date.now() - mountedAt.current < 300) return;
      e.preventDefault();
      // A model with no effort capability has an EMPTY list — there is nothing to apply, and
      // `LEVELS[selected]` would be undefined.
      const level = LEVELS[selected];
      if (level) void apply(level);
    }
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => onKeyRef.current(e);
    // R03: capture phase, so this overlay's Esc is handled before a pane's interrupt listener.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  // R12: modal layer - focus moves in, Tab stays in, focus returns on close; counted by anyDialogOpen.
  const layerRef = useRef<HTMLDivElement | null>(null);
  useModalLayer(layerRef);
  // B171 (the A4 look): the model picker's twin - the dialog shell's scrim and panel, the palette's
  // rows, the key hints in the foot, and the same scale-in. The layer stays where it was (100).
  return (
    <div
      className="lc-scrim is-centered"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{ zIndex: 100 }}
    >
      <div
        ref={layerRef} role="dialog" aria-modal="true" aria-label="Choose the effort" tabIndex={-1}
        className="lc-dialog lc-enter-pop"
        style={{ width: 480 }}
      >
        <div className="lc-dialog-head">
          <h2>Select thinking effort</h2>
        </div>
        <div className="lc-dialog-body lc-pick-body">
          <div className="lc-pick-notes">
            <p className="lc-dialog-hint">
              {/* Never claim a level we could not read. The bar had a bug for exactly this reason. */}
              {current
                ? `Now running: ${current}${overrideEffort ? "" : " (inherited from Claude Code's own setting)"}.`
                : "The current level could not be read."}
            </p>
            {/* B26: what a pick does here; B254: one line, the explanation in the (i). */}
            {pickTab && (
              <ProjectPickLine
                agentId={pickTab.agentId}
                scope={pickScope(pickTab, "effort").short}
                info={[pickScope(pickTab, "effort").note]}
              />
            )}
          </div>
          <div className="lc-pick-list">
            {LEVELS.length === 0 && (
              // The EMPTY state, and it is a fact rather than a failure: Claude Code's own registry
              // says this model has no `effort` capability, so there is no level to pick and the
              // launcher passes no `--effort` for it.
              <p className="lc-dialog-text lc-pick-empty">
                {modelId ? `${modelId} does not support reasoning effort` : "This model does not support reasoning effort"}
                {" — Claude Code lists no effort capability for it, so no level is sent."}
              </p>
            )}
            {LEVELS.map((lvl, i) => {
              const isCurrent = lvl === current;
              return (
                <div
                  key={lvl}
                  onClick={() => void apply(lvl)}
                  onMouseEnter={() => {
                    movedRef.current = true;
                    setSelected(i);
                  }}
                  className={`lc-pick-row${i === selected ? " is-highlighted" : ""}`}
                >
                  <div className="line">
                    {/* a level is the value Claude Code takes (`--effort high`): data, so mono */}
                    <span className="name is-data">{lvl}</span>
                    {isCurrent && <span className="meta">(current)</span>}
                  </div>
                  <div className="desc">{LEVEL_INFO[lvl] ?? "(auto-discovered from claude --help)"}</div>
                </div>
              );
            })}
          </div>
        </div>
        <footer className="lc-dialog-foot">
          <span><Kbd keys="↑↓" /> navigate</span>
          <span><Kbd keys="Enter" /> select</span>
          <span><Kbd keys="Esc" /> close</span>
        </footer>
      </div>
    </div>
  );
}
