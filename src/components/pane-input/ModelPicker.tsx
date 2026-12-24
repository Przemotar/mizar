// T328: the ModelPicker overlay (`/model`): pick a model by click or keyboard.

import { useEffect, useRef, useState } from "react";
import { useModalLayer } from "@/components/ui/Dialog";
import { ProjectPickLine } from "./ProjectPickLine";
import { Kbd } from "../ui/Kbd";
import { useTabsStore } from "@/stores/tabsStore";
import { pickScope, restartWith } from "@/lib/new-session-intent";
import { rememberProjectPick } from "@/lib/project-pick-memory";
import {
  MODELS as FALLBACK_MODELS,
  ccDefaultModel,
  cliScannedModels,
} from "@/lib/tauri";
import { clearLegacyRestoreMemory, sendSessionOnly } from "@/lib/cc-global-default";
import { toCliModelId } from "@/lib/model-id";
import { recallSessionModel } from "@/lib/session-model-memo";
import {
  aliasTarget,
  catalogPrice,
  latestModelIds,
  modelCapability,
  modelCatalogNote,
} from "@/generated/cc-capabilities";
import { refreshModelCatalog, useLiveModelCatalog } from "@/lib/model-catalog";
import { latestPerFamily, olderModels } from "@/lib/model-families";

/** s825: "(current)" marks the model the PANE runs. Its id is a full one (`haiku-4-5-20251001`), the
 *  rows carry short ids and aliases, so plain equality marked nothing (or the wrong model). */
export function isCurrentModel(rowId: string, current: string | null | undefined): boolean {
  if (!current) return false;
  const row = rowId.trim().toLowerCase();
  const cur = current.trim().toLowerCase().replace(/^claude-/, "");
  if (!row || !cur) return false;
  const curBase = cur.replace(/\[1m\]$/, "");
  if (row === cur || row === curBase) return true;
  // A bare alias (`haiku`) names whatever its family resolves to: a prefix test. A versioned row only
  // matches a dated snapshot of the SAME model (T1803: `opus-5` prefix-matched `claude-opus-5-5`).
  if (!/\d/.test(row)) return curBase.startsWith(`${row}-`);
  return curBase.startsWith(`${row}-`) && /^\d{8}$/.test(curBase.slice(row.length + 1));
}

interface Props {
  /** The tab whose model is being changed. */
  tabId: string;
  agentId: string;
  label: string;
  currentModel: string;
  /** T328: the list parsed from claude --help. */
  availableModels?: readonly string[];
  /** s804: the working dir, to read CC's configured model for the "Claude Code default" row. */
  workingDir?: string | null;
  onClose: () => void;
}

interface ModelInfo {
  id: string;
  display: string;
  description: string;
  context: string;
}

/** Pretty name for a model the catalog does not describe.
 *  e.g. "claude-opus-5-0" → "Opus 5.0", "sonnet-4-7" → "Sonnet 4.7". */
function prettyModelName(id: string): string {
  const stripped = id.replace(/^claude-/, "");
  const parts = stripped.split("-");
  if (parts.length < 2) return id;
  const family = parts[0]!.charAt(0).toUpperCase() + parts[0]!.slice(1);
  const ver = parts.slice(1).join(".");
  return `${family} ${ver}`;
}

/** "1M context window" / "200k context" from a window in tokens; "" when unknown. */
function contextLabel(window: number | null | undefined): string {
  if (!window) return "";
  if (window >= 1_000_000) return `${window / 1_000_000}M context window`;
  return `${Math.round(window / 1000)}k context`;
}

/** "$4/$20 per MTok" when the catalog prices the model, else "". */
function priceLabel(id: string): string {
  const p = catalogPrice(id);
  return p ? `$${p.input}/$${p.output} per MTok` : "";
}

/** T1810: one picker row from Claude Code's own model catalog (the installed binary, the manifest as
 *  fallback): a model added later shows its name, window, default effort and price with no change
 *  here; an id the catalog lacks still gets a readable label. */
export function pickerRow(
  id: string,
  origin: { scanned?: boolean; ccDefault?: string | null } = {},
): ModelInfo {
  // s382 / s804: "auto" = no --model; Claude Code's own setting runs.
  if (id === "auto") {
    // B254: one short line (it wrapped to two in a narrow pane).
    const base = "Claude Code's own setting";
    return {
      id,
      display: "Claude Code default",
      description: origin.ccDefault ? `${base} - now ${origin.ccDefault}` : base,
      context: "",
    };
  }
  const row = modelCapability(id);
  if (row) {
    const latest = latestModelIds().includes(row.id.replace(/^claude-/, ""));
    const effort = row.capabilities.includes("effort")
      ? row.defaultEffort
        ? `default effort ${row.defaultEffort}`
        : "effort adjustable"
      : "no effort setting";
    const facts = [latest ? "Latest of its family" : null, effort, priceLabel(id) || null];
    return {
      id,
      display: row.display ?? prettyModelName(id),
      description: facts.filter(Boolean).join(", "),
      context: contextLabel(row.window),
    };
  }
  const target = aliasTarget(id);
  const isAlias = !/\d/.test(id);
  return {
    id,
    display: prettyModelName(id),
    description: isAlias
      ? target
        ? `Alias - today ${target.display ?? target.id}, resolved by Claude Code`
        : `Alias - whatever the latest ${id} is today, resolved by Claude Code`
      : origin.scanned
        ? "Known to the installed CLI - may be retired or unavailable on your account"
        : "Used on this machine before",
    context: contextLabel(target?.window),
  };
}

export function ModelPicker({
  tabId,
  agentId,
  // B542: the restart (restartWith) takes the tab's own label
  label: _label,
  currentModel,
  availableModels,
  workingDir,
  onClose,
}: Props) {
  // s804: what "Claude Code default" means on this machine, shown on the row.
  const [ccModel, setCcModel] = useState<string | null>(null);
  // T1810: re-render when the catalog lands and re-read it on open (a CC update while running shows).
  useLiveModelCatalog();
  useEffect(() => {
    void refreshModelCatalog();
  }, []);
  const catalogNote = modelCatalogNote();
  // B255: the launcher no longer moves CC's global default, so the s827 restore memory is obsolete
  // (and its value could be stale): drop a leftover entry.
  useEffect(() => clearLegacyRestoreMemory(), []);
  useEffect(() => {
    let cancelled = false;
    void ccDefaultModel(workingDir ?? null)
      .then((m) => {
        if (!cancelled) setCcModel(m);
      })
      .catch((err: unknown) => console.debug("cc_default_model:", err));
    return () => {
      cancelled = true;
    };
  }, [workingDir]);
  // T328 / s382: the list from claude --help (fallback: the hardcoded one), with "auto" prepended.
  const dynamic = (availableModels && availableModels.length > 0) ? availableModels : FALLBACK_MODELS;
  // s813: the current flagships are ALWAYS offered (`claude --help` lagged; T1810: which ids comes from
  // CC's catalog). s804: the binary scan loads on request into `extraModels`.
  const [extraModels, setExtraModels] = useState<string[] | null>(null);
  const [loadingExtra, setLoadingExtra] = useState(false);
  // T1842: Claude Code default + the NEWEST model of each family; the rest behind "All models…".
  const [showAll, setShowAll] = useState(false);
  const short = (id: string) => id.replace(/^claude-/, "");
  const PRIMARY: readonly string[] = ["auto", ...latestPerFamily().map((f) => short(f.row.id))];
  const REST: string[] = [];
  for (const m of [...dynamic, ...olderModels().map((r) => short(r.id)), ...latestModelIds(), ...(extraModels ?? [])]) {
    if (m !== "auto" && !PRIMARY.includes(m) && !REST.includes(m)) REST.push(m);
  }
  // s829: action-only selectors (a whole-store subscription re-rendered on every tab mutation).
  const updateOverrides = useTabsStore((s) => s.updateOverrides);
  // s825: the pane's own model beats the stored intent.
  const paneSessionId = useTabsStore(
    (s) => s.tabs.find((t) => t.tabId === tabId)?.session?.session_id,
  );
  // s835: the custom statusline is not parsed; the transcript-fed memo is the observation.
  const paneModel = null;
  // s829: after a reload "(current)" falls back to the memo of what the session ran, not the intent.
  const effectiveCurrent = paneModel ?? recallSessionModel(paneSessionId) ?? currentModel;
  // The model the pane runs stays on the short list even when it is not the newest of its family.
  const currentElsewhere = PRIMARY.some((m) => isCurrentModel(m, effectiveCurrent))
    ? undefined
    : REST.find((m) => isCurrentModel(m, effectiveCurrent));
  const MODELS: readonly string[] = showAll
    ? [...PRIMARY, ...REST]
    : [...PRIMARY, ...(currentElsewhere ? [currentElsewhere] : [])];
  const [selected, setSelected] = useState(() => {
    const i = MODELS.findIndex((m) => isCurrentModel(m, effectiveCurrent));
    return i >= 0 ? i : 0;
  });

  // T328: Enter is ignored for 300 ms after mount (the Enter that typed /model selected row 0).
  const mountedAt = useRef(Date.now());
  const restartingRef = useRef(false);
  // B26: what a pick does in this pane (read when the picker opens).
  const pickTab = useTabsStore((s) => s.tabs.find((t) => t.tabId === tabId));
  const scope = pickTab ? pickScope(pickTab, "model") : null;

  // s825: CANCEL touches NOTHING (no override, no launch default, no restart); only an explicit
  // selection changes the model.
  const cancel = () => {
    if (restartingRef.current) return;
    onClose();
  };

  // the handler is read when a key comes: it sees this render's selection and callbacks while
  // the listener is added once
  const onKeyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  onKeyRef.current = (e: KeyboardEvent) => {
    const sinceMount = Date.now() - mountedAt.current;
    if (e.key === "Escape") {
      e.preventDefault();
      cancel();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelected((i) => (i + 1) % MODELS.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelected((i) => (i - 1 + MODELS.length) % MODELS.length);
    } else if (e.key === "Enter") {
      if (sinceMount < 300) {
        // Race protection — same Enter co opened picker would auto-select
        return;
      }
      e.preventDefault();
      void selectAndRestart(MODELS[selected]!);
    }
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => onKeyRef.current(e);
    // R03: capture phase, so this overlay's Esc is handled before a pane's interrupt listener.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const selectAndRestart = async (modelId: string) => {
    // s668: a synchronous re-entry guard (a double click spawned twice).
    if (restartingRef.current) return;
    // B250 B16 (QA run C38): picking the model the pane already runs changes nothing - no /model, no
    // "model →" line (it logged two lines with two names before).
    if (modelId !== "auto" && isCurrentModel(modelId, effectiveCurrent)) {
      onClose();
      return;
    }
    restartingRef.current = true;
    updateOverrides(tabId, { model: modelId });
    // B38: new sessions of this project start on it ("auto" = back to Claude Code's setting).
    rememberProjectPick(agentId, { model: modelId });
    onClose();
    const tab = useTabsStore.getState().tabs.find((t) => t.tabId === tabId);
    // s691: LIVE switch: a session takes `/model <id>` like the TUI (context kept). Restart only
    // with no live session.
    const sessionId = tab?.session?.session_id;
    // s691: the CLI-VALID id (as at spawn); a short id gives "Model not found". "auto" is the model
    // Claude Code's settings name here (the row says which), else its own `default`: it restarted the
    // session, and the conversation left the pane.
    const cliId = toCliModelId(modelId === "auto" ? (ccModel ?? "default") : modelId);
    // B542: a fresh session switches live too (T1877 restarted it: a --bg stop + start, no pane).
    if (sessionId && tab?.status === "ready" && cliId) {
      try {
        // B255: this session only - CC's user-wide default is put back the moment CC saves it.
        await sendSessionOnly(sessionId, `/model ${cliId}`);
        window.dispatchEvent(new CustomEvent("lc-system-msg", {
          detail: { sessionId, text: `model → ${cliId} (via /model, this session only, no restart)` },
        }));
        return;
      } catch (err) {
        console.warn("live /model failed — falling back to restart:", err);
      }
    }
    // Restart fallback (no live session, or the live write failed); B2 carries the composer.
    await restartWith(tabId, { model: modelId });
  };

  // R12: modal layer - focus moves in, Tab stays in, focus returns on close; counted by anyDialogOpen.
  const layerRef = useRef<HTMLDivElement | null>(null);
  useModalLayer(layerRef);
  // B171 (the A4 look): the dialog shell's scrim and panel (--bg-overlay, 12 px, the 44 px head), the
  // palette's rows and its key hints in the foot. The layer stays where it was (100).
  return (
    <div
      className="lc-scrim is-centered"
      onClick={(e) => {
        if (e.target === e.currentTarget) cancel();
      }}
      style={{ zIndex: 100 }}
    >
      <div
        ref={layerRef} role="dialog" aria-modal="true" aria-label="Choose a model" tabIndex={-1}
        // B103 (6): the picker scales in like the menus.
        className="lc-dialog lc-enter-pop"
        style={{ width: 480 }}
      >
        <div className="lc-dialog-head">
          <h2>Select model</h2>
        </div>
        <div className="lc-dialog-body lc-pick-body">
          <div className="lc-pick-notes">
            {/* B254 (owner pick: one muted line + an (i)): the remembered pick, or what THIS pick does
                (B26, from the condition `selectAndRestart` acts on), with the explanations and the
                catalog's source in the (i) tooltip. */}
            <ProjectPickLine
              agentId={agentId}
              scope={scope?.short}
              info={[
                ...(scope ? [scope.note] : []),
                ...(catalogNote?.level === "info" ? [catalogNote.text] : []),
              ]}
            />
            {catalogNote?.level === "warn" && (
              // B171: a warning reads louder than a note, but not in the attention colour ("needs you").
              // It stays in sight: the rows below may lack a newer model's facts.
              <p role="alert" className="lc-dialog-hint is-secondary">
                {catalogNote.text}
              </p>
            )}
          </div>
          {/* s804: the body scrolls (the list overflowed the centred overlay at both ends). */}
          <div className="lc-pick-list">
            {MODELS.map((m, i) => {
              // s804: a row says WHERE its name came from: an alias always works, an id from this
              // machine's history worked here, a scanned id may not be selectable for the account.
              const isScanned = (extraModels ?? []).includes(m) && !dynamic.includes(m);
              // The default row states what it resolves to, so "Claude Code default" is a fact the
              // operator can check rather than a promise he has to trust.
              const info = pickerRow(m, { scanned: isScanned, ccDefault: ccModel });
              const isCurrent = isCurrentModel(m, effectiveCurrent);
              return (
                <div
                  key={m}
                  onClick={() => void selectAndRestart(m)}
                  onMouseEnter={() => setSelected(i)}
                  className={`lc-pick-row${i === selected ? " is-highlighted" : ""}`}
                >
                  <div className="line">
                    <span className="name">{info.display}</span>
                    {isCurrent && <span className="meta">(current)</span>}
                    <span className="meta end">{info.context}</span>
                  </div>
                  <div className="desc">{info.description}</div>
                </div>
              );
            })}
          </div>
          <div className="lc-pick-more">
            <button type="button" data-testid="model-picker-all" className="lc-pick-link" onClick={() => setShowAll((v) => !v)}>
              {showAll ? "Fewer models" : "All models…"}
            </button>
            {showAll && extraModels === null && (
              <button
                type="button"
                className="lc-pick-link"
                onClick={() => {
                  setLoadingExtra(true);
                  void cliScannedModels()
                    .then((m) => setExtraModels(m))
                    .catch((err: unknown) => {
                      console.warn("cli_scanned_models failed:", err);
                      // Empty, not null: with no CLI installed the row must not offer itself forever.
                      setExtraModels([]);
                    })
                    .finally(() => setLoadingExtra(false));
                }}
              >
                {loadingExtra
                  ? "Scanning the installed CLI…"
                  : "Show every model the installed CLI knows (includes retired ones)"}
              </button>
            )}
            {extraModels !== null && extraModels.length === 0 && (
              <p className="lc-dialog-hint">
                Nothing to add — the installed CLI could not be scanned. The aliases above always work:
                each resolves to the latest model of its family.
              </p>
            )}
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
