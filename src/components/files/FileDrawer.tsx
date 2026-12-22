import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { openFilePreview } from "@/lib/file-preview-origin";
import { X, Save, Pencil, GitCompare, Eye, ExternalLink, FolderOpen } from "lucide-react";
import { readFilePreview, readFileBase64, writeFile, CHANGED_ON_DISK, openInDefaultApp, revealInFileManager } from "@/lib/tauri";
import { isMacPlatform } from "@/lib/platform-keys";
import { isImagePath } from "@/lib/image-record";
import { formatBytes } from "@/lib/perf-counters";
import { EditorState, type Extension } from "@codemirror/state";
import { EditorView, keymap, lineNumbers, highlightActiveLine } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { syntaxHighlighting, defaultHighlightStyle, bracketMatching, indentOnInput, foldGutter } from "@codemirror/language";
import { tokenEditorTheme } from "@/lib/codemirror-theme";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { rust } from "@codemirror/lang-rust";
import ReactDiffViewer, { DiffMethod } from "react-diff-viewer-continued";
import ReactMarkdown from "react-markdown";
import { MarkdownLink } from "@/components/claude/Markdown";
import { useOpenedByHand } from "@/lib/opened-by-hand";

/** B392: the system file manager by name, as the row says it. */
const FILE_MANAGER = isMacPlatform() ? "Finder" : "Explorer";

// Map file extension -> CodeMirror language support. Extensions outside
// this set fall back to plain text.
function langFor(path: string): Extension[] {
  const lower = path.toLowerCase();
  if (lower.endsWith(".ts") || lower.endsWith(".tsx")) return [javascript({ typescript: true, jsx: lower.endsWith(".tsx") })];
  if (lower.endsWith(".js") || lower.endsWith(".jsx") || lower.endsWith(".mjs")) return [javascript({ jsx: lower.endsWith(".jsx") })];
  if (lower.endsWith(".json")) return [json()];
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return [markdown()];
  if (lower.endsWith(".py")) return [python()];
  if (lower.endsWith(".rs")) return [rust()];
  return [];
}

type ViewMode = "edit" | "diff" | "preview";

/** B36: mirrors `PDF_BYTE_CAP` in `src-tauri/src/files.rs` - above it the drawer only describes. */
export const PDF_PREVIEW_CAP = 20 * 1024 * 1024;
/** B60: mirrors `VIDEO_BYTE_CAP` in `src-tauri/src/files.rs`. */
export const VIDEO_PREVIEW_CAP = 40 * 1024 * 1024;

/** B60: a video the webview plays (mp4 / webm), small enough to hand over as bytes. */
export function isPlayableVideo(info: { size: number; mime: string | null }): boolean {
  return (info.mime === "video/mp4" || info.mime === "video/webm") && info.size <= VIDEO_PREVIEW_CAP;
}

function base64ToBlob(data: string, mime: string): Blob {
  const raw = atob(data);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

/** B36: what a non-text file is, instead of a text editor fed bytes. */
function BinaryNotice({ info }: { info: { size: number; mime: string | null } }) {
  const kind = info.mime === "application/pdf" ? "PDF document" : info.mime ?? "Binary file";
  return (
    <div className="lc-fd-note" data-testid="file-drawer-binary">
      <div className="lead">
        {kind} · {formatBytes(info.size)}
      </div>
      <div>
        {info.mime === "application/pdf" || info.mime?.startsWith("video/")
          ?"Too large to preview here. Use Open in default app above."
          : "Not a text file, so there is nothing to edit here. Use Open in default app above."}
      </div>
    </div>
  );
}

function isMarkdown(path: string): boolean {
  const lower = path.toLowerCase();
  return lower.endsWith(".md") || lower.endsWith(".markdown");
}

function isHtml(path: string): boolean {
  const lower = path.toLowerCase();
  return lower.endsWith(".html") || lower.endsWith(".htm");
}

export function previewKind(path: string): "markdown" | "html" | null {
  if (isMarkdown(path)) return "markdown";
  if (isHtml(path)) return "html";
  return null;
}

interface Props {
  agentId: string;
  subPath: string;
  /** T1746 item 15 (s832): the SESSION's working directory — tried before the agent's root. */
  cwd?: string | null;
  onClose: () => void;
  /** B236 (F24): inside a panel that has its own × (the artifacts panel's Files tab), the file's
   *  close is a worded button, so two identical × do not stack in the corner. */
  closeLabel?: string;
}

// Phase 4C FileDrawer — editor + diff + preview modes.
//
// Slice 4: CodeMirror 6 editor (syntax highlight TS/JS/JSON/Markdown/Python/Rust).
// Slice 5: Diff viewer (react-diff-viewer-continued) showing original-on-disk
//          vs current buffer. Only meaningful when dirty; empty state otherwise.
// Slice 6: Preview pane — react-markdown for .md, sandboxed iframe for .html,
//          disabled for other file types.
//
// Hard limits enforced server-side: 2MB cap, path must stay inside agent root.
/**
 * s842 obs 26 — the backend's answer for a bare name several project files carry.
 *
 * Shape: `FILE_AMBIGUOUS: SKILL.md` / `2 files in the project carry this name:` / `  - <abs path>`.
 * Branch on the CLASS (the prefix), never on prose; anything else stays an ordinary error.
 */
export function ambiguousCandidates(error: string): string[] | null {
  if (!error.startsWith("FILE_AMBIGUOUS:")) return null;
  const paths = error
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("- "))
    .map((l) => l.slice(2).trim())
    .filter(Boolean);
  return paths.length > 1 ? paths : null;
}

/** B901: edits not saved yet, by file, for as long as Mizar runs: Esc, "Close file" or a click on another
 *  file dropped them without a word. They stand in the editor when the file is opened again. */
const unsaved = new Map<string, { contents: string; original: string }>();

export function FileDrawer({ agentId, subPath, cwd, onClose, closeLabel }: Props) {
  // B183 (17): a file he opens fades in (120 ms); the drawer remounted with a file open shows at once.
  const byHand = useOpenedByHand();
  const [contents, setContents] = useState<string>("");
  const [originalContents, setOriginalContents] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** B901: why the last save did not happen; the editor and its text stay. */
  const [saveError, setSaveError] = useState<string | null>(null);
  /** bumped when the text is replaced from outside the editor, which then starts anew */
  const [textKey, setTextKey] = useState(0);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [view, setView] = useState<ViewMode>("edit");
  /** Which root answered — printed in the header so a file opened from the "wrong" tree is visible. */
  const [root, setRoot] = useState<string | null>(null);
  /** T1746 item 9 (s832): an image opens as an image, not as a failed text read. */
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  /** T1848: the absolute file the preview actually read - what "Open in default app" hands the OS. */
  const [absPath, setAbsPath] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const isImage = useMemo(() => isImagePath(subPath), [subPath]);
  /** B36: a non-text file (PDF, archive...) - described, never handed to the text editor. */
  const [binary, setBinary] = useState<{ size: number; mime: string | null } | null>(null);
  /** B36: a PDF small enough to preview, as a blob: URL for the webview's own PDF viewer. */
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  /** B60 (owner request 2026-10-05): a video small enough to play, as a blob: URL for `<video>`. */
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const noText = isImage || binary !== null;
  const editorHostRef = useRef<HTMLDivElement | null>(null);
  const editorViewRef = useRef<EditorView | null>(null);

  const preview = useMemo(() => previewKind(subPath), [subPath]);

  // Esc closes the drawer from anywhere — matches CommandPalette /
  // ShortcutsHelp behavior. Ctrl/Cmd+S saves while dirty (editor users
  // expect the native binding even though CodeMirror doesn't wire it by
  // default). Ref kept current via closure — no stale-save risk because
  // the effect re-binds on every relevant state change.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !(e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        onClose();
      } else if ((e.ctrlKey || e.metaKey) && (e.key === "s" || e.key === "S")) {
        if (contents !== originalContents && !saving) {
          e.preventDefault();
          void saveRef.current();
        }
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onClose, contents, originalContents, saving]);

  useEffect(() => {
    // `cancelled` guards a fast file switch: a slow readFilePreview for file A could resolve
    // AFTER the user opened file B, binding A's body to B's subPath — a Ctrl+S would then
    // writeFile(agentId, subPath=B, contents=A), overwriting B with A's content (s545 data-loss).
    let cancelled = false;
    setLoading(true);
    setError(null);
    setSavedAt(null);
    setSaveError(null);
    setView("edit");
    // T569 #3: preview resolves absolute + outside-project paths (was readFile, which
    // sandboxed to agent root → os error 2 for files the agent references elsewhere).
    setRoot(null);
    setImageUrl(null);
    setAbsPath(null);
    setOpenError(null);
    setBinary(null);
    setPdfUrl(null);
    setVideoUrl(null);
    let blobUrl: string | null = null;
    if (isImagePath(subPath)) {
      // An image has no text body: reading it with readFilePreview produced an encoding error, so
      // clicking a PNG the agent referenced used to answer with a Rust error string.
      readFileBase64(subPath, agentId, cwd)
        .then((payload) => {
          if (cancelled) return;
          setImageUrl(`data:${payload.mime};base64,${payload.data}`);
          setRoot(payload.root);
          setAbsPath(payload.path);
          setContents("");
          setOriginalContents("");
        })
        .catch((err) => { if (!cancelled) setError(err instanceof Error ? err.message : String(err)); })
        .finally(() => { if (!cancelled) setLoading(false); });
      return () => { cancelled = true; };
    }
    readFilePreview(subPath, agentId, cwd)
      .then(async (payload) => {
        if (cancelled) return;
        const kept = payload.binary ? undefined : unsaved.get(payload.path);
        setContents(kept?.contents ?? payload.contents);
        setOriginalContents(kept?.original ?? payload.contents);
        setRoot(payload.root);
        setAbsPath(payload.path);
        const bin = payload.binary ?? null;
        setBinary(bin);
        if (bin && bin.mime === "application/pdf" && bin.size <= PDF_PREVIEW_CAP) {
          // A failed byte read leaves the description + "Open in default app", not an error.
          const pdf = await readFileBase64(payload.path, agentId, cwd).catch(() => null);
          if (cancelled || !pdf) return;
          blobUrl = URL.createObjectURL(base64ToBlob(pdf.data, pdf.mime));
          setPdfUrl(blobUrl);
        }
        if (bin && isPlayableVideo(bin)) {
          const video = await readFileBase64(payload.path, agentId, cwd).catch(() => null);
          if (cancelled || !video) return;
          blobUrl = URL.createObjectURL(base64ToBlob(video.data, video.mime));
          setVideoUrl(blobUrl);
        }
      })
      .catch((err) => { if (!cancelled) setError(err instanceof Error ? err.message : String(err)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => {
      cancelled = true;
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [agentId, subPath, cwd]);

  // Mount CodeMirror only when in edit mode + loaded. Detach when switching
  // to diff/preview so hidden editors don't hold stale DOM nodes or swallow
  // keyboard shortcuts from the other panes.
  useEffect(() => {
    if (loading || error || noText || view !== "edit" || !editorHostRef.current) return;
    // B901: the editor holds lines, not their ends; a file with Windows line ends keeps them
    const eol = contents.includes("\r\n") ? "\r\n" : "\n";
    const startState = EditorState.create({
      doc: contents,
      extensions: [
        lineNumbers(),
        foldGutter(),
        highlightActiveLine(),
        bracketMatching(),
        indentOnInput(),
        history(),
        tokenEditorTheme,
        syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
        keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
        EditorView.lineWrapping,
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            setContents(update.state.doc.sliceString(0, undefined, eol));
          }
        }),
        ...langFor(subPath),
      ],
    });
    const editorView = new EditorView({
      state: startState,
      parent: editorHostRef.current,
    });
    editorViewRef.current = editorView;
    return () => {
      editorView.destroy();
      editorViewRef.current = null;
    };
    // `originalContents` intentionally NOT a dep: save() does setOriginalContents(contents), which
    // would otherwise rebuild the whole editor on every Ctrl+S, wiping undo history + cursor (s545).
    // subPath rebuilds on file switch; loading covers the initial-load completion.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, error, noText, subPath, view, textKey]);

  const dirty = contents !== originalContents;

  useEffect(() => {
    if (!absPath || loading || noText) return;
    if (dirty) unsaved.set(absPath, { contents, original: originalContents });
    else unsaved.delete(absPath);
  }, [absPath, loading, noText, dirty, contents, originalContents]);

  // B901: into the file that was READ (`absPath`): the path as it was clicked is looked up in the
  // session's folder first, and a save resolved it against the project's, so an edit made in a worktree
  // was written over the main copy.
  const shownRef = useRef<string | null>(null);
  shownRef.current = absPath;
  const save = async (over = false) => {
    if (!absPath) return;
    const shown = () => shownRef.current === absPath; // another file may be open by the time it is written
    setSaving(true);
    setSaveError(null);
    try {
      await writeFile(agentId, absPath, contents, over ? undefined : originalContents);
      const kept = unsaved.get(absPath); // closed meanwhile, or typed on
      if (kept?.contents === contents) unsaved.delete(absPath);
      else if (kept) unsaved.set(absPath, { ...kept, original: contents });
      if (!shown()) return;
      setOriginalContents(contents);
      setSavedAt(new Date().toLocaleTimeString("pl-PL", { hour: "2-digit", minute: "2-digit", second: "2-digit" }));
    } catch (err) {
      if (shown()) setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };
  const saveRef = useRef(save);
  saveRef.current = save;

  /** The file as it is on disk now, in place of the edits. */
  const reload = async () => {
    if (!absPath) return;
    try {
      const now = await readFilePreview(absPath, agentId, cwd);
      setContents(now.contents);
      setOriginalContents(now.contents);
      setSaveError(null);
      setTextKey((k) => k + 1);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className={byHand ? "lc-fd lc-enter-fade" : "lc-fd"} data-testid="file-drawer">
      {/* T1843 visual audit H4 (s850): TWO rows. In one row the eyebrow, the path, three view tabs
          and two buttons shared a ~500 px drawer: the eyebrow wrapped one word per line over the
          Edit tab and the file name was cut to "p…". Row 1 = where + what (the path truncates in
          the MIDDLE, so the file name always stays), row 2 = the actions. */}
      <header className="lc-fd-head">
        <div className="lc-fd-row" data-testid="file-drawer-head-row1">
          <div className="lc-fd-where">
            <div
              className="label-eyebrow lc-fd-eyebrow"
              title={root ? `File · ${agentId} · via ${root}` : `File · ${agentId}`}
            >
              File · {agentId}
              {root && <span className="via">· via {root}</span>}
            </div>
            <MiddleTruncatedPath path={subPath} />
          </div>
          {closeLabel ? (
            <button type="button" onClick={onClose} className="btn-ghost is-sm lc-fd-close" data-testid="file-drawer-close" title="Close the file (unsaved edits are kept until Mizar closes)">
              {closeLabel}
            </button>
          ) : (
            <button type="button" onClick={onClose} className="lc-icon-btn is-sm" data-testid="file-drawer-close" title="Close (unsaved edits are kept until Mizar closes)" aria-label="Close the file">
              <X size={14} aria-hidden />
            </button>
          )}
        </div>
        <div className="lc-fd-row" data-testid="file-drawer-head-row2">
        {!noText && <ViewSwitcher view={view} setView={setView} previewAvailable={preview !== null} />}
        <span className="flex-1" />
        {/* B392 (report 2026-10-27-1154): the folder the file sits in, the file selected - Explorer on
            Windows, Finder on macOS. Disabled until the preview knows the absolute path. */}
        <button
          type="button"
          data-testid="file-reveal"
          onClick={() => {
            if (!absPath) return;
            setOpenError(null);
            revealInFileManager(absPath).catch((err) => setOpenError(err instanceof Error ? err.message : String(err)));
          }}
          disabled={!absPath}
          className="btn-ghost is-sm lc-fd-reveal"
          aria-label={`Show in ${FILE_MANAGER}`}
          title={absPath ? `Show in ${FILE_MANAGER}: ${absPath}` : `Show in ${FILE_MANAGER} (the file is not loaded)`}
        >
          <FolderOpen size={12} aria-hidden />
          <span className="lc-fd-btn-label">Show in {FILE_MANAGER}</span>
        </button>
        {/* T1848 (owner s850): the file in the app the system uses for its type - a page in the
            browser, a .md in his editor. Disabled until the preview knows the absolute path. */}
        <button
          type="button"
          data-testid="file-open-default"
          onClick={() => {
            if (!absPath) return;
            setOpenError(null);
            openInDefaultApp(absPath).catch((err) => setOpenError(err instanceof Error ? err.message : String(err)));
          }}
          disabled={!absPath}
          className="btn-ghost is-sm lc-fd-open"
          aria-label="Open in default app"
          title={absPath ? `Open in default app: ${absPath}` : "Open in default app (the file is not loaded)"}
        >
          <ExternalLink size={12} aria-hidden />
          <span className="lc-fd-btn-label">Open in default app</span>
        </button>
        </div>
      </header>
      {openError && (
        <div
          role="alert"
          data-testid="file-open-default-error"
          className="lc-fd-alert"
        >
          <span className="text">{openError}</span>
          <button type="button" onClick={() => setOpenError(null)} className="lc-icon-btn is-sm" title="Dismiss" aria-label="Dismiss">
            <X size={12} aria-hidden />
          </button>
        </div>
      )}

      {loading ? (
        // T254 KNOWN_ISSUES UX fix (session 106): a loading skeleton instead of a text placeholder.
        // The lazy-loaded CodeMirror chunk is 918KB post-gzip - several seconds on a slow connection.
        // Skeleton mimics file content (line numbers + variable-width content lines).
        <div
          className="flex-1 min-h-0 overflow-hidden p-4 animate-pulse"
          aria-label="Loading editor…"
          aria-live="polite"
        >
          <div className="flex gap-3 mb-2 text-[11px]" style={{ color: "var(--fg-muted)" }}>
            <span>Loading editor…</span>
          </div>
          <div className="flex gap-3 font-mono">
            <div className="flex flex-col gap-1.5 text-right text-[11px]" style={{ color: "var(--fg-muted)" }}>
              {Array.from({ length: 18 }, (_, i) => (
                <span key={i} className="opacity-40">{i + 1}</span>
              ))}
            </div>
            <div className="flex-1 flex flex-col gap-1.5">
              {[
                "w-3/4", "w-full", "w-5/6", "w-2/3", "w-4/5", "w-1/2", "w-full",
                "w-3/5", "w-5/6", "w-2/3", "w-1/3", "w-full", "w-4/5", "w-3/4",
                "w-5/6", "w-1/2", "w-full", "w-2/3",
              ].map((w, i) => (
                <div
                  key={i}
                  className={`h-2.5 rounded ${w}`}
                  style={{ backgroundColor: "var(--bg-hover)" }}
                />
              ))}
            </div>
          </div>
        </div>
      ) : error && ambiguousCandidates(error) ? (
        // s842 obs 26 — a bare name several project files answer to (`SKILL.md`). Picking one
        // would be a guess; printing the miss would be the defect he reported. Offer the choice.
        <div className="lc-fd-note" data-testid="file-drawer-picker">
          <div className="lead">
            Several files in this project are called <code>{subPath}</code>. Which one?
          </div>
          <div className="lc-fd-picks">
            {ambiguousCandidates(error)!.map((cand) => (
              <button
                key={cand}
                type="button"
                className="lc-fd-pick"
                onClick={(e) => openFilePreview(cand, e.currentTarget)}
              >
                {cand}
              </button>
            ))}
          </div>
        </div>
      ) : error ? (
        <div className="lc-fd-note is-error">Error: {error}</div>
      ) : (
        <>
          {isImage && imageUrl && (
            <div
              className="flex-1 min-h-0 overflow-auto"
              style={{ display: "grid", placeItems: "center", padding: 16, background: "var(--bg-base)" }}
            >
              <img
                src={imageUrl}
                alt={subPath}
                style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain" }}
              />
            </div>
          )}
          {binary && pdfUrl && (
            <iframe
              data-testid="file-drawer-pdf"
              title={subPath}
              src={pdfUrl}
              className="flex-1 min-h-0"
              style={{ border: 0, width: "100%", background: "var(--bg-base)" }}
            />
          )}
          {binary && videoUrl && (
            <div
              className="flex-1 min-h-0"
              style={{ display: "flex", alignItems: "center", justifyContent: "center", padding: 12, background: "var(--bg-base)" }}
            >
              <video
                data-testid="file-drawer-video"
                src={videoUrl}
                controls
                preload="metadata"
                style={{ maxWidth: "100%", maxHeight: "100%", borderRadius: 4, background: "var(--media-bg)" }}
              />
            </div>
          )}
          {binary && !pdfUrl && !videoUrl && <BinaryNotice info={binary} />}
          {!noText && view === "edit" && (
            <div
              ref={editorHostRef}
              className="flex-1 min-h-0 overflow-auto"
              style={{
                fontFamily: "var(--font-mono)",
                fontSize: 12,
              }}
            />
          )}
          {!noText && view === "diff" && (
            <DiffPane original={originalContents} current={contents} dirty={dirty} />
          )}
          {!noText && view === "preview" && preview && (
            <PreviewPane kind={preview} body={contents} />
          )}
          {!noText && saveError && (
            <div role="alert" data-testid="file-save-error" className="lc-fd-alert">
              {saveError === CHANGED_ON_DISK ? (
                <>
                  <span className="text">Not saved: this file changed on disk after you opened it.</span>
                  <button type="button" className="btn-ghost is-sm" disabled={saving} onClick={() => void save(true)} title="Replace the file on disk with your version">
                    Save mine
                  </button>
                  <button type="button" className="btn-ghost is-sm" disabled={saving} onClick={() => void reload()} title="Load the file from disk; your edits go">
                    Load the new one
                  </button>
                </>
              ) : (
                <span className="text">Not saved: {saveError}</span>
              )}
            </div>
          )}
          {!noText && (
          <footer className="lc-fd-foot">
            {/* B171 3a: an unsaved buffer is not "needs you" - "modified" reads in the primary
                text colour (was amber), Save is the neutral primary (was .btn-accent). */}
            <div className="lc-fd-state">
              {dirty ? (
                <span className="is-dirty">modified</span>
              ) : savedAt ? (
                <span className="is-ok">saved · {savedAt}</span>
              ) : (
                <span>clean</span>
              )}
            </div>
            {dirty && (
              <button type="button" onClick={() => void reload()} disabled={saving} className="btn-ghost is-sm" title="Drop your edits and load the file from disk">
                Discard
              </button>
            )}
            <button
              type="button"
              onClick={() => void save()}
              disabled={!dirty || saving}
              className="btn-primary is-sm"
            >
              <Save size={12} aria-hidden />
              {saving ? "Saving…" : "Save"}
            </button>
          </footer>
          )}
        </>
      )}
    </div>
  );
}

/** T1843 H4: a path that gives way in the MIDDLE - the folders shrink to an ellipsis, the file
 *  name never does. The full path is the tooltip. */
export function MiddleTruncatedPath({ path }: { path: string }) {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  const dir = cut >= 0 ? path.slice(0, cut + 1) : "";
  const name = cut >= 0 ? path.slice(cut + 1) : path;
  return (
    <div className="lc-fd-path" title={path} data-testid="file-drawer-path">
      {dir && <span className="dir">{dir}</span>}
      <span className="name" data-testid="file-drawer-name">
        {name}
      </span>
    </div>
  );
}

// Segmented control in the drawer header. Preview button goes disabled when
// the file type has no renderer — explicit, not hidden, so users know the
// affordance exists.
function ViewSwitcher({
  view,
  setView,
  previewAvailable,
}: {
  view: ViewMode;
  setView: (v: ViewMode) => void;
  previewAvailable: boolean;
}) {
  const btn = (mode: ViewMode, icon: ReactNode, label: string, disabled = false) => {
    const active = view === mode;
    return (
      <button
        type="button"
        onClick={() => !disabled && setView(mode)}
        disabled={disabled}
        aria-pressed={active}
        title={disabled ? "Preview available only for .md and .html" : label}
        className="lc-fd-seg"
      >
        {icon}
        <span>{label}</span>
      </button>
    );
  };
  return (
    <div className="lc-seg" role="group" aria-label="File view">
      {btn("edit", <Pencil size={11} />, "Edit")}
      {btn("diff", <GitCompare size={11} />, "Diff")}
      {btn("preview", <Eye size={11} />, "Preview", !previewAvailable)}
    </div>
  );
}

// Diff between the buffer loaded from disk (original) and the current editor
// contents. Uses word-level diffing inside each line so rename/typo changes
// render clearly. split view (original left, current right) matches the
// user's mental model: "what's on disk vs what I'm about to save".
function DiffPane({ original, current, dirty }: { original: string; current: string; dirty: boolean }) {
  if (!dirty) {
    return (
      <div className="lc-fd-empty">
        <div>
          <div className="label-eyebrow">Diff</div>
          <div>No unsaved changes — buffer matches disk.</div>
          <div>Edit the file to see a side-by-side diff here.</div>
        </div>
      </div>
    );
  }
  return (
    <div className="lc-fd-diff">
      <ReactDiffViewer
        oldValue={original}
        newValue={current}
        splitView
        compareMethod={DiffMethod.WORDS}
        leftTitle="on disk"
        rightTitle="buffer"
        useDarkTheme
      />
    </div>
  );
}

// Preview renderer. Markdown uses react-markdown (safe by default — no raw
// HTML passthrough). HTML files go into a sandboxed iframe with srcdoc so the
// content can't hit the network, access storage, or execute scripts against
// the app shell. Any other file type should never reach this pane — the
// switcher disables the Preview button upstream.
const PREVIEW_COMPONENTS = { a: MarkdownLink };

export function PreviewPane({ kind, body }: { kind: "markdown" | "html"; body: string }) {
  if (kind === "markdown") {
    return (
      <div
        className="flex-1 min-h-0 overflow-auto p-6 prose-slot"
        style={{
          fontSize: 13,
          lineHeight: 1.55,
          color: "var(--fg-primary)",
          background: "var(--bg-base)",
        }}
      >
        <div className="markdown-preview">
          {/* B273 (audit 5): a link in a previewed file opens in the browser, never in this window. */}
          <ReactMarkdown components={PREVIEW_COMPONENTS}>{body}</ReactMarkdown>
        </div>
      </div>
    );
  }
  // sandbox="" with no tokens = no scripts, no same-origin, no forms, no top
  // navigation. srcdoc keeps resolution inside the iframe so relative asset
  // URLs don't phone home.
  return (
    <iframe
      title="HTML preview"
      sandbox=""
      srcDoc={body}
      className="flex-1 min-h-0 w-full"
      style={{ background: "white", border: "none" }}
    />
  );
}
