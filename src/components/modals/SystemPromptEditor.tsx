// Owner request 2026-10-01: own system prompts are written and saved from the system prompt chip,
// and then appear in its list. One dialog for both: a NEW prompt (a name + the text; saved to
// prompts/system-prompts/custom/ in the launcher's checkout, or the app data folder on an install
// without one) and an EDIT of a listed file (its text, saved in place). Saving a new prompt also
// selects it, in the chip's current mode.

import { useEffect, useState } from "react";
import { Dialog } from "../ui/Dialog";
import { DialogHeader, PathTail } from "../ui/DialogHeader";
import { readSystemPrompt, saveSystemPrompt } from "@/lib/tauri";
import { refreshCspPresets } from "@/lib/system-prompt-presets";
import { readFromStorage, writeToStorage } from "@/lib/launch-options";
import { rememberPromptFile } from "@/lib/system-prompt-history";
import { PRODUCT } from "@/lib/product";
import { formatShortcut } from "@/lib/platform-keys";

/** A NEW prompt is selected once saved, in the chip's current mode (an edit leaves the choice). */
function selectSaved(path: string, isNew: boolean): void {
  if (!isNew) return;
  const opts = readFromStorage();
  writeToStorage({ ...opts, customSystemPrompt: true, customSystemPromptPath: path });
  rememberPromptFile(path, opts.customSystemPromptMode === "append" ? "append" : "replace");
}

export const OPEN_SYSTEM_PROMPT_EDITOR = "lc-open-system-prompt-editor";

export interface EditorRequest {
  /** set = edit this file; absent = a new prompt */
  path?: string;
  name?: string;
}

export function openSystemPromptEditor(req: EditorRequest = {}): void {
  window.dispatchEvent(new CustomEvent<EditorRequest>(OPEN_SYSTEM_PROMPT_EDITOR, { detail: req }));
}

export function SystemPromptEditorHost({ onSaved = selectSaved }: { onSaved?: (path: string, isNew: boolean) => void }) {
  const [req, setReq] = useState<EditorRequest | null>(null);
  useEffect(() => {
    const onOpen = (e: Event) => setReq((e as CustomEvent<EditorRequest>).detail ?? {});
    window.addEventListener(OPEN_SYSTEM_PROMPT_EDITOR, onOpen);
    return () => window.removeEventListener(OPEN_SYSTEM_PROMPT_EDITOR, onOpen);
  }, []);
  return req ? <SystemPromptEditor request={req} onClose={() => setReq(null)} onSaved={onSaved} /> : null;
}

export function SystemPromptEditor({
  request,
  onClose,
  onSaved,
}: {
  request: EditorRequest;
  onClose: () => void;
  onSaved?: (path: string, isNew: boolean) => void;
}) {
  const editing = !!request.path;
  const [name, setName] = useState(request.name ?? "");
  const [text, setText] = useState<string | null>(editing ? null : "");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!request.path) return;
    readSystemPrompt(request.path)
      .then(setText)
      .catch((e) => {
        setError(String(e));
        setText("");
      });
  }, [request.path]);

  const canSave = !saving && text !== null && text.trim().length > 0 && (editing || name.trim().length > 0);
  const save = async () => {
    if (!canSave || text === null) return;
    setSaving(true);
    setError(null);
    try {
      const path = await saveSystemPrompt(name, text, request.path);
      await refreshCspPresets();
      onSaved?.(path, !editing);
      onClose();
    } catch (e) {
      setError(String(e));
      setSaving(false);
    }
  };

  const title = editing ? `Edit ${request.name ?? "system prompt"}` : "New system prompt";
  // B171: the shell's form body, fields and actions; Save is the neutral primary.
  return (
    <Dialog
      onClose={onClose}
      ariaLabel={title}
      panelTestId="system-prompt-editor"
      panelStyle={{ width: 720, maxHeight: "88vh" }}
    >
      <DialogHeader title={title} onClose={onClose} meta={request.path ? <PathTail path={request.path} /> : undefined} />
      <div className="lc-dialog-body is-form" style={{ gap: 12 }}>
        {!editing && (
          <label className="lc-dialog-label">
            Name
            <input
              data-testid="system-prompt-name"
              className="lc-field"
              value={name}
              autoFocus
              placeholder="e.g. reviewer-strict"
              onChange={(e) => setName(e.target.value)}
            />
          </label>
        )}
        <textarea
          data-testid="system-prompt-text"
          className="lc-field is-mono"
          value={text ?? ""}
          disabled={text === null}
          placeholder={text === null ? "Loading…" : "The system prompt, in markdown"}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              void save();
            }
          }}
          style={{ flex: 1, minHeight: 280, resize: "vertical" }}
        />
        {error && (
          <p role="alert" data-testid="system-prompt-error" className="lc-dialog-error">
            {error}
          </p>
        )}
      </div>
      <div className="lc-dialog-actions">
        <span className="lc-dialog-hint">
          {editing ? "Saved in place." : `Saved with ${PRODUCT}'s system prompts; it is selected after saving.`} {formatShortcut("Mod+Enter")} saves.
        </span>
        <button type="button" className="btn-ghost" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn-primary" data-testid="system-prompt-save" disabled={!canSave} onClick={() => void save()}>
          {saving ? "Saving…" : "Save"}
        </button>
      </div>
    </Dialog>
  );
}
