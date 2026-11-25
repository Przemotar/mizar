import { useEffect, useRef, useState } from "react";
import { open as openFolderDialog } from "@tauri-apps/plugin-dialog";
import { createEmptyProject, emptyProjectRoot, type AgentConfig } from "@/lib/tauri";
import { hasSpace, readNewProjectsRoot, SPACE_WARNING, writeNewProjectsRoot } from "@/lib/new-projects-root";
import { Dialog } from "../ui/Dialog";
import { DialogHeader } from "../ui/DialogHeader";

// T1812 (owner s848 23:43): "New empty project" - a name becomes a fresh, empty folder (no
// CLAUDE.md, no repository) registered as a project; the sidebar opens a session in it. The
// backend refuses a name that is already a folder or a project, and that message is shown here.
interface Props {
  onClose: () => void;
  onCreated: (project: AgentConfig) => void;
}

function joinPath(root: string, name: string): string {
  const sep = root.includes("\\") ? "\\" : "/";
  return root.endsWith(sep) ? `${root}${name}` : `${root}${sep}${name}`;
}

export function NewEmptyProjectDialog({ onClose, onCreated }: Props) {
  const [name, setName] = useState("");
  const [root, setRoot] = useState<string | null>(null);
  // T1812 (owner s849 14:09): the Settings override, or null = the default `<home>/claude-projects`.
  const [override, setOverride] = useState<string | null>(readNewProjectsRoot);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submittingRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    emptyProjectRoot(override)
      .then((r) => !cancelled && setRoot(r))
      .catch((e) => !cancelled && setError(String(e)));
    return () => {
      cancelled = true;
    };
  }, [override]);

  async function change() {
    const picked = await openFolderDialog({ directory: true, multiple: false, defaultPath: root ?? undefined }).catch(() => null);
    if (typeof picked !== "string" || !picked) return;
    writeNewProjectsRoot(picked);
    setOverride(picked);
  }

  const trimmed = name.trim();

  async function create() {
    if (!trimmed || submittingRef.current) return;
    submittingRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const project = await createEmptyProject(trimmed, override);
      onCreated(project);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
      submittingRef.current = false;
    }
  }

  // B171: the A4 look of Add project (B144) - the field, the line that says what will happen with its
  // Change link, the neutral primary. The field's visible label said the dialog's title again; it is
  // the field's accessible name now.
  return (
    <Dialog onClose={onClose} ariaLabel="New empty project" panelStyle={{ width: 460 }}>
      <DialogHeader title="New empty project" onClose={onClose} closeLabel="Cancel the new project" />
      <div className="lc-dialog-body is-form" style={{ gap: 8 }}>
        <input
          id="lc-new-project-name"
          className="lc-field"
          aria-label="Project name"
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void create();
          }}
          placeholder="Project name, e.g. my-app"
        />
        <p className="lc-dialog-hint">
          Creates an empty folder (no CLAUDE.md, no repository):{" "}
          <span data-testid="new-project-path" className="lc-dialog-path is-wrap">
            {root ? joinPath(root, trimmed || "…") : "…"}
          </span>{" "}
          ·{" "}
          <button
            type="button"
            className="lc-dialog-link"
            data-testid="new-project-change-root"
            onClick={() => void change()}
            title="Pick the folder new projects are created in (also in Settings → New sessions)"
          >
            Change…
          </button>
        </p>
        {hasSpace(override) && (
          <p data-testid="new-project-root-space-warning" className="lc-dialog-hint">
            {SPACE_WARNING}
          </p>
        )}
        {error && (
          <p role="alert" className="lc-dialog-error">
            {error}
          </p>
        )}
      </div>
      <div className="lc-dialog-actions">
        <button type="button" onClick={onClose} className="btn-ghost">
          Cancel
        </button>
        <button type="button" onClick={() => void create()} disabled={!trimmed || busy} className="btn-primary">
          {busy ? "Creating…" : "Create and open"}
        </button>
      </div>
    </Dialog>
  );
}
