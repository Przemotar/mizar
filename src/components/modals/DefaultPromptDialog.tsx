// B22 (owner request 2026-09-29): Claude Code's default system prompt, per Claude Code version.
//
// Kept by the launcher the first time a session starts on `sys: default` under a version
// (src-tauri/src/cc_default_prompt.rs - read from the transcript's `prompt_snapshot`, which
// carries the whole text). Opened from the system prompt chip's menu. The text is what Claude Code
// sent from this machine, so its environment sections are the capturing session's - said on top.

import { useEffect, useState } from "react";
import { Dialog } from "../ui/Dialog";
import { DialogHeader } from "../ui/DialogHeader";
import { DiffView } from "../claude/tools/DiffView";
import { listDefaultPrompts, readDefaultPrompt, type DefaultPromptInfo } from "@/lib/tauri";
import { PRODUCT } from "@/lib/product";

export const OPEN_DEFAULT_PROMPT = "lc-open-default-prompt";

export function openDefaultPrompt(): void {
  window.dispatchEvent(new Event(OPEN_DEFAULT_PROMPT));
}

export function DefaultPromptDialogHost() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(OPEN_DEFAULT_PROMPT, onOpen);
    return () => window.removeEventListener(OPEN_DEFAULT_PROMPT, onOpen);
  }, []);
  return open ? <DefaultPromptDialog onClose={() => setOpen(false)} /> : null;
}

export function DefaultPromptDialog({ onClose }: { onClose: () => void }) {
  const [versions, setVersions] = useState<DefaultPromptInfo[] | null>(null);
  const [version, setVersion] = useState<string | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [prevText, setPrevText] = useState<string | null>(null);
  const [showChanges, setShowChanges] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    listDefaultPrompts()
      .then((v) => {
        setVersions(v);
        setVersion(v[0]?.version ?? null);
      })
      .catch((e) => setError(String(e)));
  }, []);

  const idx = versions && version ? versions.findIndex((v) => v.version === version) : -1;
  const previous = versions && idx >= 0 ? versions[idx + 1] ?? null : null;

  useEffect(() => {
    if (!version) return;
    setText(null);
    void readDefaultPrompt(version).then(setText).catch((e) => setError(String(e)));
  }, [version]);
  const previousVersion = previous?.version;
  useEffect(() => {
    setPrevText(null);
    if (!previousVersion) return;
    void readDefaultPrompt(previousVersion).then(setPrevText).catch(() => setPrevText(null));
  }, [previousVersion]);

  // B171: the shell's form body; the version picker is a small shell field, the prompt a data well.
  return (
    <Dialog
      onClose={onClose}
      ariaLabel="Claude Code's default system prompt"
      panelTestId="default-prompt-dialog"
      panelStyle={{ width: 760, maxHeight: "88vh" }}
    >
      <DialogHeader title="Claude Code's default system prompt" onClose={onClose} />
      <div className="lc-dialog-body is-form" style={{ gap: 12 }}>
        {error && (
          <p role="alert" className="lc-dialog-error">
            Could not read the kept prompts: {error}
          </p>
        )}
        {versions && versions.length === 0 && (
          <p data-testid="default-prompt-empty" className="lc-dialog-text">
            Not kept yet. {PRODUCT} keeps Claude Code&apos;s prompt the first time a session starts on{" "}
            <b>sys: default</b> (no prompt file) under a Claude Code version - start one, send a message,
            and it appears here.
          </p>
        )}
        {versions && versions.length > 0 && (
          <>
            <div className="lc-dialog-row">
              <label className="lc-dialog-label is-inline">
                Claude Code
                <select
                  data-testid="default-prompt-version"
                  className="lc-field is-inline"
                  value={version ?? ""}
                  onChange={(e) => setVersion(e.target.value)}
                >
                  {versions.map((v) => (
                    <option key={v.version} value={v.version}>
                      {v.version}
                    </option>
                  ))}
                </select>
              </label>
              {previous && (
                <label className="lc-dialog-check">
                  <input type="checkbox" data-testid="default-prompt-changes" checked={showChanges} onChange={(e) => setShowChanges(e.target.checked)} />
                  Changes since {previous.version}
                </label>
              )}
              <span className="lc-dialog-hint">{text !== null ? `${text.length.toLocaleString()} characters` : ""}</span>
            </div>
            <p className="lc-dialog-hint">
              As Claude Code sent it from this machine: the sections about the environment (folder,
              platform, date) are the ones of the session that kept it.
            </p>
            {showChanges && previous && text !== null && prevText !== null ? (
              <DiffView oldValue={prevText} newValue={text} startExpanded label={`Changes since ${previous.version}`} />
            ) : (
              <pre data-testid="default-prompt-text" className="lc-dialog-well" style={{ padding: 12, color: "var(--fg-secondary)" }}>
                {text ?? "Loading…"}
              </pre>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
