import { Fragment, useEffect, useRef, useState } from "react";
import { useColorOverrides, useProjectFileStore } from "@/stores/projectFileStore";
import { GripVertical, Pencil, X, Check, RotateCcw, Eye, EyeOff, GitBranch } from "lucide-react";
import { WorktreeSetupPanel } from "./WorktreeSetupPanel";
import { useAgentsStore } from "@/stores/agentsStore";
import { useProjectPrefsStore } from "@/stores/projectPrefsStore";
import { updateProject, type AgentConfig } from "@/lib/tauri";
import { removeProjectAfterConfirm } from "@/lib/remove-project";
import {
  PROJECT_PALETTE,
  DEEP_TIER,
  resolveProjectColor,
  orderProjects,
  moveInOrder,
  dropInOrder,
  dropGap,
} from "@/lib/project-prefs";
import { calmColor } from "@/lib/calm-color";
import { Dialog } from "../ui/Dialog";
import { DialogHeader } from "../ui/DialogHeader";

// Project settings - one place to manage the sidebar project list: display
// order (up/down), identity color (palette swatches + auto reset), rename and
// remove. T1862: every project is the user's own - no registry, no lock.
interface Props {
  onClose: () => void;
  /** The projects' own colors keyed by id (identity fallback before auto-palette). */
  configColors: Record<string, string | undefined>;
}

export function ProjectSettingsDialog({ onClose, configColors }: Props) {
  const { agents } = useAgentsStore();
  const { order, hidden, setColor, setOrder, setHidden } = useProjectPrefsStore();
  // B148: a project's `.mizar.json` colour wins over this machine's pick.
  const colors = useColorOverrides();
  const [pickerFor, setPickerFor] = useState<string | null>(null);
  // B634: the project whose worktree setup is open under its row
  const [setupFor, setSetupFor] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [error, setError] = useState<string | null>(null);

  const naturalIds = agents.map((a) => a.id);
  const displayIds = orderProjects(naturalIds, order);
  const byId = new Map(agents.map((a) => [a.id, a]));

  const move = (id: string, dir: "up" | "down") => {
    const next = moveInOrder(naturalIds, order, id, dir);
    if (next) setOrder(next);
  };

  // T1863: drag a row by its grip. Pointer events, not HTML5 drag and drop (the webview's own
  // file-drop handling owns that), so the same code runs in every window. The drop saves the order
  // through `dropInOrder`, which yields exactly what the equivalent arrow presses would.
  const [dragId, setDragId] = useState<string | null>(null);
  const [gap, setGap] = useState<number | null>(null);
  const gapRef = useRef<number | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const dragState = useRef({ naturalIds, order, displayIds });
  dragState.current = { naturalIds, order, displayIds };
  useEffect(() => {
    if (!dragId) return;
    const onMove = (e: PointerEvent) => {
      const mids = dragState.current.displayIds.map((rid) => {
        const r = rowRefs.current.get(rid)?.getBoundingClientRect();
        return r ? r.top + r.height / 2 : 0;
      });
      const g = dropGap(mids, e.clientY);
      gapRef.current = g;
      setGap(g);
      // Auto-scroll while the pointer is within 32 px of the list's top or bottom edge.
      const list = listRef.current;
      if (list) {
        const box = list.getBoundingClientRect();
        if (e.clientY < box.top + 32) list.scrollTop -= 12;
        else if (e.clientY > box.bottom - 32) list.scrollTop += 12;
      }
    };
    const onUp = () => {
      const { naturalIds: nat, order: saved } = dragState.current;
      const g = gapRef.current;
      if (g !== null) {
        const next = dropInOrder(nat, saved, dragId, g);
        if (next) setOrder(next);
      }
      gapRef.current = null;
      setGap(null);
      setDragId(null);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [dragId, setOrder]);
  const dropChanges = dragId !== null && gap !== null && dropInOrder(naturalIds, order, dragId, gap) !== null;
  const indicator = <div data-testid="project-drop-indicator" aria-hidden className="lc-pset-drop" />;

  // B148: a picked colour goes into the project's `.mizar.json` (so every machine shows it) and,
  // as before, into this machine's prefs (a project whose folder cannot be written keeps it here).
  const pickColor = (id: string, hex: string | null) => {
    setColor(id, hex);
    void useProjectFileStore.getState().write(id, { color: hex }).then((err) => {
      if (err) setError(`Colour kept on this machine; the project file was not written: ${err}`);
    });
  };

  const commitRename = async (id: string) => {
    const label = renameValue.trim();
    setRenamingId(null);
    if (!label) return;
    try {
      await updateProject(id, { label });
      await useAgentsStore.getState().refresh();
      // B148: the name travels with the project (its `.mizar.json`).
      const fileErr = await useProjectFileStore.getState().write(id, { name: label });
      if (fileErr) setError(`Renamed here; the project file was not written: ${fileErr}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const remove = async (agent: AgentConfig) => {
    // s698 #6: in-app confirm (window.confirm shims to the dialog plugin, whose ACL rejected
    // calls in dev — see close-guard.ts). B152: the same path as the project row's menu.
    const err = await removeProjectAfterConfirm(agent);
    if (err) setError(err);
  };

  // B171: the shell's dialog and form body; the rows' inline styles are the .lc-pset-* classes and
  // the row actions the shell's small icon buttons. B177 (owner 2026-10-13): no reorder arrows - the
  // grip is the one way to reorder; with the keyboard, ↑ / ↓ on the focused grip move the row.
  return (
    <Dialog onClose={onClose} ariaLabel="Project settings" panelStyle={{ width: 520, maxHeight: "80vh" }}>
      <DialogHeader title="Project settings" onClose={onClose} closeLabel="Close project settings" />
      <div className="lc-dialog-body is-form" style={{ gap: 8, paddingTop: 8 }}>
        {error && <p className="lc-dialog-error">{error}</p>}

        <div ref={listRef} className={dragId ? "lc-pset-list is-dragging" : "lc-pset-list"}>
          {displayIds.map((id, idx) => {
            const agent = byId.get(id);
            if (!agent) return null;
            const color = calmColor(resolveProjectColor(id, configColors[id], colors[id]));
            const pickerOpen = pickerFor === id;
            const isHidden = hidden.includes(id);
            const dragging = dragId === id;
            return (
              <div key={id}>
                {dropChanges && gap === idx && indicator}
                <div
                  data-project-row={id}
                  ref={(el) => {
                    if (el) rowRefs.current.set(id, el);
                    else rowRefs.current.delete(id);
                  }}
                  className={`lc-proj-row lc-pset-row${dragging ? " is-dragging" : isHidden ? " is-hidden" : ""}`}
                >
                  <div className="lc-pset-line">
                    <button
                      type="button"
                      title="Drag to reorder"
                      aria-label={`Drag ${agent.label} to reorder (or press the up / down arrow keys)`}
                      onKeyDown={(e) => {
                        if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
                        e.preventDefault();
                        move(id, e.key === "ArrowUp" ? "up" : "down");
                      }}
                      onPointerDown={(e) => {
                        if (e.button !== 0) return;
                        e.preventDefault();
                        gapRef.current = null;
                        setGap(null);
                        setDragId(id);
                      }}
                      className="lc-pset-mini is-grip"
                    >
                      <GripVertical size={12} />
                    </button>

                    <button
                      onClick={() => setPickerFor(pickerOpen ? null : id)}
                      title="Change project color"
                      type="button"
                      className={pickerOpen ? "lc-pset-dot is-open" : "lc-pset-dot"}
                      style={{ background: color }}
                    />

                    {renamingId === id ? (
                      <span className="lc-pset-rename">
                        <input
                          autoFocus
                          value={renameValue}
                          onChange={(e) => setRenameValue(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") void commitRename(id);
                            // T1792: Esc cancels the RENAME, not the dialog — stop it reaching the
                            // shell's Esc handler (before the shell, Esc did nothing here at all).
                            else if (e.key === "Escape") { e.stopPropagation(); setRenamingId(null); }
                          }}
                          className="lc-field"
                          style={{ padding: "4px 8px" }}
                        />
                        <button onClick={() => void commitRename(id)} className="lc-icon-btn is-sm" title="Save name" type="button">
                          <Check size={13} />
                        </button>
                      </span>
                    ) : (
                      <span className="lc-pset-main">
                        <span className="lc-pset-name">{agent.label}</span>
                        <span className="lc-pset-path" title={agent.working_dir}>
                          {agent.working_dir}
                        </span>
                      </span>
                    )}

                    <button
                      onClick={() => setSetupFor(setupFor === id ? null : id)}
                      className="lc-icon-btn is-sm"
                      title="Worktree setup: a command run in each new worktree, and its cleanup"
                      aria-expanded={setupFor === id}
                      data-testid="worktree-setup-open"
                      type="button"
                    >
                      <GitBranch size={12} />
                    </button>
                    <button
                      onClick={() => setHidden(id, !isHidden)}
                      className="lc-icon-btn is-sm"
                      title={isHidden ? "Show project in the sidebar" : "Hide project from the sidebar (stays configured)"}
                      type="button"
                    >
                      {isHidden ? <EyeOff size={12} /> : <Eye size={12} />}
                    </button>
                    <button
                      onClick={() => { setRenamingId(id); setRenameValue(agent.label); }}
                      className="lc-icon-btn is-sm"
                      title="Rename project"
                      type="button"
                    >
                      <Pencil size={12} />
                    </button>
                    <button
                      onClick={() => void remove(agent)}
                      className="lc-icon-btn is-sm"
                      title="Remove project from launcher (folder stays on disk)"
                      type="button"
                    >
                      <X size={13} />
                    </button>
                  </div>

                  {setupFor === id && <WorktreeSetupPanel projectId={id} />}
                  {pickerOpen && (
                    <div className="lc-pset-swatches">
                      {/* B155: a project already set to a reserved colour (amber / orange) keeps it - shown
                          as its own swatch, first, so the current pick stays visible. */}
                      {[
                        ...(colors[id] && !PROJECT_PALETTE.some((c) => c.hex === colors[id])
                          ? [{ name: "current", hex: colors[id]! }]
                          : []),
                        ...PROJECT_PALETTE,
                      ].map((c) => (
                        <Fragment key={c.name}>
                        {/* B230: the deep tier on a row of its own, under the light one */}
                        {c.hex === DEEP_TIER[0]!.hex && <span aria-hidden style={{ flexBasis: "100%", height: 0 }} />}
                        <button
                          onClick={() => { pickColor(id, c.hex); setPickerFor(null); }}
                          title={c.name}
                          type="button"
                          className={colors[id] === c.hex ? "lc-pset-swatch is-current" : "lc-pset-swatch"}
                          style={{ background: calmColor(c.hex) }}
                        />
                        </Fragment>
                      ))}
                      <button
                        onClick={() => { pickColor(id, null); setPickerFor(null); }}
                        title="Reset to automatic color"
                        type="button"
                        className="btn-ghost is-sm"
                      >
                        <RotateCcw size={10} /> auto
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
          {dropChanges && gap === displayIds.length && indicator}
        </div>

        <p className="lc-dialog-hint">Order and visibility are saved for this launcher; a colour also goes into the project's .mizar.json, so it travels with the repository.</p>
      </div>
    </Dialog>
  );
}
