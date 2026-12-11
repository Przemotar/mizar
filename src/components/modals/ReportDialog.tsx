// T1847 - the Report dialog. Opened from the one report button in the left panel or with
// Ctrl+Alt+R; it reports on the active pane, or launcher-wide when none is active. Order matters:
// the window is photographed FIRST (so the picture shows what the user was looking at, not this
// dialog), then the dialog asks for the user's words. Send writes one Markdown file + one image
// into the launcher's built-in report folder; the launcher does not turn reports into tasks -
// whatever reads that folder does.
//
// B5 (owner request 2026-09-28): the user can paste (Ctrl+V) or pick an image of their own.
// B607 (his pick 2026-11-24, variant A): several screenshots - the window capture first, then any
// he adds (paste, drop, Choose images, Capture the window again), in a strip under the big preview
// (ReportShots); each can be removed, and "Use the window capture" puts the first one back.

import { useCallback, useEffect, useRef, useState } from "react";
import { Dialog } from "../ui/Dialog";
import { DialogHeader } from "../ui/DialogHeader";
import { useTabsStore, type Tab } from "@/stores/tabsStore";
import { usePaneActivityStore, derivePaneState } from "@/stores/paneActivityStore";
import { isAwaitingUser } from "@/lib/attention";
import { REPORT_OPEN_EVENT, requestPaneReportFacts, type PaneReportFacts } from "@/lib/report-events";
import { buildReportMarkdown, captureFailureText, publicIssueMarkdown, reportStem, slowCallText, type ReportContext, type ReportPaneState } from "@/lib/report";
import {
  reportCapture,
  reportDir,
  reportDropShot,
  reportFacts,
  reportRecordClip,
  reportUseImage,
  writeReport,
  openInDefaultApp,
  openUrl,
  type ReportWritten,
} from "@/lib/tauri";
import { PUBLIC_REPO, issueUrl } from "@/lib/report-github";
import { homeDirOnce } from "@/lib/home-dir";
import { scrubViewHistory, slowCallsDuring, type FreezeFacts, type ViewStall } from "@/lib/view-health-rules";
import { CheckCircle2 } from "lucide-react";
import { useLiveChange } from "@/lib/use-live-change";
import { PRODUCT } from "@/lib/product";
import { formatShortcut, isWindowsPlatform } from "@/lib/platform-keys";
import { useProgramStatusStore } from "@/stores/programStatusStore";
import { readScreen } from "@/lib/pty-screen-registry";
import { ReportShots, type ReportShot } from "./ReportShots";

/** B81 (owner request 2026-10-07): the clip is the NEXT few seconds after the click. */
export const CLIP_SECONDS = 5;

interface Draft {
  tabId: string | null;
  agentId: string | null;
  createdAt: Date;
  pane: ReportPaneState | null;
  facts: PaneReportFacts | null;
  workingDir: string | null;
  sessionId: string | null;
  /** B607: the screenshots, in order (the window capture first when it worked). */
  shots: ReportShot[];
  /** The shot drawn large. */
  sel: number;
  captureError: string | null;
  /** The window capture's bytes, kept so "Use the window capture" can put it back. */
  capture: ArrayBuffer | null;
  /** B81: the recorded clip (an animated PNG) and why the last recording failed. */
  clipUrl: string | null;
  clipError: string | null;
  dir: string | null;
  /** B111: the folder is `reports/` of the launcher's source checkout (its maintainer reads it). */
  inCheckout: boolean;
  /** B742: opened from the freeze notice: the freeze and the calls slow during it. */
  freeze: FreezeFacts | null;
}

type State =
  | { phase: "closed" }
  | { phase: "capturing" }
  | { phase: "editing"; draft: Draft; sending: boolean; error: string | null }
  | { phase: "done"; written: ReportWritten; words: string; issueMarkdown: string; inCheckout: boolean };

/** B742: a freeze report is whole without words; any other report needs them. */
const canSave = (words: string, d: Draft) => !!words.trim() || d.freeze !== null;
/** B742: a freeze report without words is named after the freeze. */
const stemWords = (words: string, d: Draft) => (words.trim() || !d.freeze ? words : "freeze");

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

function paneStateOf(tab: Tab): ReportPaneState {
  const s = useTabsStore.getState();
  const activity = usePaneActivityStore.getState().byTab[tab.tabId];
  const el = document.querySelector(`.lc-pane-split[data-tab-id="${tab.tabId}"]`)?.parentElement;
  const r = el?.getBoundingClientRect();
  return {
    label: tab.sessionTitle ?? tab.label,
    status: tab.status,
    activity: derivePaneState(tab.status, activity, Date.now()),
    awaitingUser: isAwaitingUser(tab.status, activity),
    solo: s.soloTabId === tab.tabId,
    minimized: !!tab.minimized,
    sidePanels: (tab.sidePanels ?? []).map((p) => p.kind),
    rect: r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null,
    window: { width: window.innerWidth, height: window.innerHeight },
    programStatus: tab.session?.session_id
      ? (useProgramStatusStore.getState().bySession[tab.session.session_id] ?? null)
      : null,
    // B817: what Claude Code drew (the hidden terminal) and the spinner row's heights, read at the
    // moment the dialog opens, the same moment as the window capture
    screen: tab.session?.session_id ? (readScreen(tab.session.session_id)?.lines ?? null) : null,
    spinner: spinnerFacts(el ?? null),
  };
}

/** B817: the pane's spinner row - its height, the height it holds (B801) and its rows' own. */
function spinnerFacts(pane: Element | null): ReportPaneState["spinner"] {
  const row = pane?.querySelector<HTMLElement>("[data-testid='spinner-row']");
  if (!row) return null;
  const content = row.querySelector("[data-testid='spinner-row-content']");
  const held = Number.parseFloat(row.style.minHeight);
  const at = Number(row.dataset.heldAt);
  return {
    rowPx: Math.round(row.getBoundingClientRect().height),
    heldPx: Number.isFinite(held) ? Math.round(held) : null,
    contentPx: Math.round(content?.getBoundingClientRect().height ?? 0),
    heldForMs: Number.isFinite(at) && at > 0 ? Math.max(0, Date.now() - at) : null,
  };
}

/** Mounted once per window; listens for `lc-open-report`. */
export function ReportDialogHost() {
  const [state, setState] = useState<State>({ phase: "closed" });
  const [words, setWords] = useState("");
  const [imageError, setImageError] = useState<string | null>(null);
  const [withClip, setWithClip] = useState(true);
  // B81: while the clip records, the dialog is hidden so the clip shows the app, not this dialog.
  const [recording, setRecording] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  /** B607: the next shot's id (0 is the window capture taken when the dialog opened). */
  const nextShotId = useRef(1);

  const close = useCallback(() => {
    setState((prev) => {
      if (prev.phase === "editing") for (const shot of prev.draft.shots) URL.revokeObjectURL(shot.url);
      if (prev.phase === "editing" && prev.draft.clipUrl) URL.revokeObjectURL(prev.draft.clipUrl);
      return { phase: "closed" };
    });
    // R14 (review 2026-09-29): Esc or the X used to throw the typed report away - Esc is also the
    // key that leaves a text field or an IME popup. The words stay for the next open; a SENT report
    // clears them (below, after `writeReport`).
    setImageError(null);
  }, []);

  useEffect(() => {
    const onOpen = (e: Event) => {
      const detail = (e as CustomEvent<{ tabId: string | null; words?: string; stall?: ViewStall }>).detail;
      const stall = detail?.stall ?? null;
      const tabId = detail?.tabId ?? null;
      // B609: words handed in (a crash the view came back from) never replace his own
      if (detail?.words) setWords((w) => (w.trim() ? w : detail.words!));
      const tab = tabId ? useTabsStore.getState().tabs.find((t) => t.tabId === tabId) : undefined;
      // A named pane that no longer exists is a stale request; no pane at all is a launcher report.
      if (tabId && !tab) return;
      // Context first, while the pane is exactly as the user saw it.
      const createdAt = new Date();
      const pane = tab ? paneStateOf(tab) : null;
      const facts = tab ? requestPaneReportFacts(tab.tabId) : null;
      setState({ phase: "capturing" });
      void (async () => {
        // Let the overflow menu that opened this finish closing, so it is not in the picture.
        await nextFrame();
        await nextFrame();
        const shots: ReportShot[] = [];
        let captureError: string | null = null;
        let capture: ArrayBuffer | null = null;
        const reading = reportDir().catch(() => null);
        nextShotId.current = 1;
        try {
          capture = await reportCapture();
          shots.push({ id: 0, url: URL.createObjectURL(new Blob([capture], { type: "image/png" })), own: false, label: "Window capture" });
        } catch (err) {
          captureError = err instanceof Error ? err.message : String(err);
        }
        const where = await reading;
        const dir = where?.dir ?? null;
        // B742: the slow calls of the freeze, from the flight recorder (dev and build:exe copies)
        const freeze: FreezeFacts | null = stall
          ? { ...stall, slowCalls: slowCallsDuring(stall, (await reportFacts(null, null).catch(() => null))?.flight_tail ?? []) }
          : null;
        setState({
          phase: "editing",
          sending: false,
          error: null,
          draft: {
            tabId: tab?.tabId ?? null,
            agentId: tab?.agentId ?? null,
            createdAt,
            pane,
            facts,
            workingDir: tab?.session?.working_dir ?? null,
            sessionId: tab?.session?.session_id ?? null,
            shots,
            sel: 0,
            captureError,
            capture,
            clipUrl: null,
            clipError: null,
            dir,
            inCheckout: where?.in_checkout ?? false,
            freeze,
          },
        });
      })();
    };
    window.addEventListener(REPORT_OPEN_EVENT, onOpen);
    return () => window.removeEventListener(REPORT_OPEN_EVENT, onOpen);
  }, []);

  // B845: the dialog waits for the window's picture (it would be in it); until then the pointer, which
  // the picture does not hold, says the click was taken.
  const capturing = state.phase === "capturing";
  useEffect(() => {
    if (!capturing) return;
    document.documentElement.classList.add("is-waiting");
    return () => document.documentElement.classList.remove("is-waiting");
  }, [capturing]);

  // B183 (23): the dialog turns into its result while he watches - the result's icon pops (240 ms).
  // The body swap stays instant; an error stays on the form (no result, no pop); Motion Off: still.
  const saved = useLiveChange(state.phase === "done", (prev, next) => !prev && next);

  if (state.phase === "closed" || state.phase === "capturing" || recording) return null;

  const recordClip = async (draft: Draft) => {
    setRecording(true);
    // The dialog is gone from the screen before the first frame.
    await nextFrame();
    await nextFrame();
    let clipUrl: string | null = null;
    let clipError: string | null = null;
    try {
      const bytes = await reportRecordClip(CLIP_SECONDS);
      clipUrl = URL.createObjectURL(new Blob([bytes], { type: "image/png" }));
    } catch (err) {
      clipError = err instanceof Error ? err.message : String(err);
    }
    if (draft.clipUrl) URL.revokeObjectURL(draft.clipUrl);
    setWithClip(true);
    setRecording(false);
    setState((prev) => (prev.phase === "editing" ? { ...prev, draft: { ...prev.draft, clipUrl, clipError } } : prev));
  };

  const editDraft = (f: (d: Draft) => Draft) =>
    setState((prev) => (prev.phase === "editing" ? { ...prev, draft: f(prev.draft) } : prev));

  /** B5 / B607: hand the image to the backend first, then show it as one more shot (the window
   *  capture put back goes first, as id 0); a refused image leaves the list as it is. */
  const addShot = async (blob: Blob, own: boolean, label: string, restore = false) => {
    setImageError(null);
    const id = restore ? 0 : nextShotId.current++;
    try {
      await reportUseImage(await blob.arrayBuffer(), blob.type || "image/png", id);
    } catch (err) {
      setImageError(err instanceof Error ? err.message : String(err));
      return;
    }
    const shot: ReportShot = { id, url: URL.createObjectURL(blob), own, label };
    editDraft((d) => (restore ? { ...d, shots: [shot, ...d.shots], sel: 0 } : { ...d, shots: [...d.shots, shot], sel: d.shots.length }));
  };
  const removeShot = (k: number) =>
    editDraft((d) => {
      const shot = d.shots[k];
      if (!shot) return d;
      URL.revokeObjectURL(shot.url);
      void reportDropShot(shot.id).catch(() => {});
      const shots = d.shots.filter((_, i) => i !== k);
      return { ...d, shots, sel: Math.max(0, Math.min(d.sel > k ? d.sel - 1 : d.sel, shots.length - 1)) };
    });
  /** B607: one more capture of the window, taken while the dialog steps aside (as the clip does). */
  const captureAgain = async () => {
    setRecording(true);
    await nextFrame();
    await nextFrame();
    const id = nextShotId.current++;
    try {
      const bytes = await reportCapture(id);
      const url = URL.createObjectURL(new Blob([bytes], { type: "image/png" }));
      editDraft((d) => {
        const n = d.shots.filter((x) => !x.own).length + 1;
        return { ...d, shots: [...d.shots, { id, url, own: false, label: `Window capture ${n}` }], sel: d.shots.length };
      });
    } catch (err) {
      setImageError(captureFailureText(err instanceof Error ? err.message : String(err)));
    }
    setRecording(false);
  };
  const addFiles = (files: File[]) => {
    for (const f of files.filter((x) => x.type.startsWith("image/"))) void addShot(f, true, f.name && f.name !== "image.png" ? f.name : "Pasted image");
  };
  const onPaste = (e: React.ClipboardEvent) => {
    if (state.phase !== "editing") return;
    const files = Array.from(e.clipboardData?.items ?? [])
      .filter((i) => i.kind === "file" && i.type.startsWith("image/"))
      .map((i) => i.getAsFile())
      .filter((f): f is File => !!f);
    if (!files.length) return; // text pastes into the textarea as usual
    e.preventDefault();
    for (const f of files) void addShot(f, true, "Pasted image");
  };
  const onDrop = (e: React.DragEvent) => {
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (!files.some((f) => f.type.startsWith("image/"))) return;
    e.preventDefault();
    addFiles(files);
  };

  const send = async (draft: Draft) => {
    setState({ phase: "editing", draft, sending: true, error: null });
    try {
      const f = await reportFacts(draft.workingDir, draft.sessionId).catch(() => null);
      const n = draft.shots.length;
      const ctx: ReportContext = {
        words,
        createdAt: draft.createdAt,
        version: f?.version ?? null,
        agentId: draft.agentId,
        projectDir: draft.workingDir,
        sessionId: draft.sessionId,
        transcriptPath: f?.transcript_path ?? null,
        transcriptNote: f ? f.transcript_note : `the ${PRODUCT} backend did not answer`,
        model: draft.facts?.model ?? null,
        effort: draft.facts?.effort ?? null,
        ptyHost: f?.pty_host ?? null,
        windows: isWindowsPlatform(),
        pane: draft.pane,
        lastUser: draft.facts?.lastUser ?? null,
        lastAssistant: draft.facts?.lastAssistant ?? null,
        screenshotError: n ? null : (draft.captureError ?? (draft.capture ? "left out by the user" : null)),
        ownImage: n === 1 && draft.shots[0]!.own,
        shots: n > 1 ? draft.shots.map((x) => ({ own: x.own, label: x.label })) : undefined,
        logPath: f?.log_path ?? null,
        logTail: f?.log_tail ?? [],
        flightTail: f?.flight_tail ?? [],
        viewHistory: scrubViewHistory(f?.view_history ?? [], await homeDirOnce().catch(() => null)),
        freeze: draft.freeze,
      };
      const markdown = buildReportMarkdown(ctx);
      // B274 (c): the public issue leaves the conversation out; the file in reports/ keeps it.
      const issueMarkdown = publicIssueMarkdown(ctx);
      const written = await writeReport({
        stem: reportStem(draft.createdAt, stemWords(words, draft)),
        markdown,
        shots: draft.shots.map((x) => x.id),
        withClip: withClip && draft.clipUrl !== null,
      });
      for (const shot of draft.shots) URL.revokeObjectURL(shot.url);
      if (draft.clipUrl) URL.revokeObjectURL(draft.clipUrl);
      setWords("");
      setImageError(null);
      setState({ phase: "done", written, words, issueMarkdown, inCheckout: draft.inCheckout });
    } catch (err) {
      setState({ phase: "editing", draft, sending: false, error: err instanceof Error ? err.message : String(err) });
    }
  };

  // Audit M14 (s850): the lc-dialog panel, the one DialogHeader. B171: the shell's form body in
  // groups (an eyebrow, then what it names), the actions on the overlay, the neutral primary.
  const githubIssue = state.phase === "done" && !state.inCheckout && !!PUBLIC_REPO;
  return (
    <Dialog
      onClose={close}
      ariaLabel="Report a problem"
      closeOnBackdrop={false}
      panelTestId="report-dialog"
      panelStyle={{ width: 560, maxHeight: "90vh" }}
    >
      {state.phase === "done" ? (
        <>
          <DialogHeader
            title="Report saved"
            onClose={close}
            closeLabel="Close the report"
            icon={
              <span
                key={saved.stamp}
                className={saved.live ? "lc-result-icon lc-b183-check" : "lc-result-icon"}
                data-testid="report-saved-icon"
              >
                <CheckCircle2 size={14} aria-hidden />
              </span>
            }
          />
          <div className="lc-dialog-body is-form">
            <div className="lc-dialog-group" style={{ gap: 4 }}>
              <div className="label-eyebrow">Report</div>
              <div data-testid="report-saved-path" className="lc-dialog-path" title={state.written.md_path}>{state.written.md_path}</div>
              {state.written.png_paths.map((path, k, all) => (
                <div key={path} data-testid="report-saved-shot">
                  {k === 0 && <div className="label-eyebrow" style={{ marginTop: 8 }}>{all.length > 1 ? "Screenshots" : "Screenshot"}</div>}
                  <div className="lc-dialog-path" title={path}>{path}</div>
                </div>
              ))}
              {state.written.clip_path && (
                <>
                  <div className="label-eyebrow" style={{ marginTop: 8 }}>Clip</div>
                  <div data-testid="report-saved-clip" className="lc-dialog-path" title={state.written.clip_path}>{state.written.clip_path}</div>
                </>
              )}
            </div>
            {/* B111 (owner 2026-10-09): an installed copy sends the report to the public repository
                as an issue he reads and submits himself; a source checkout's maintainer reads the
                folder. The screenshot cannot ride in the address, so the files are one click away. */}
            {githubIssue && (
              <p data-testid="report-github" className="lc-dialog-text is-sm">
                Send it to the maintainers as a GitHub issue: the page opens with this report filled in
                (your home folder shown as ~, the conversation left out). Drag the screenshots from the folder into the issue, then submit it.
              </p>
            )}
          </div>
          <div className="lc-dialog-actions">
            {githubIssue && (
              <>
                <button
                  type="button"
                  className="btn-ghost"
                  data-testid="report-show-files"
                  onClick={() => void openInDefaultApp(state.written.md_path.replace(/[\\/][^\\/]+$/, "")).catch(() => {})}
                >
                  Show the files
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  data-testid="report-open-issue"
                  autoFocus
                  onClick={() =>
                    // B560: the real home folder (and so the account name) is scrubbed too, not only
                    // the path shapes the patterns know.
                    void homeDirOnce()
                      .then((home) => openUrl(issueUrl(PUBLIC_REPO ?? "", state.words, state.issueMarkdown, undefined, home)))
                      .catch(() => {})
                  }
                >
                  Open a GitHub issue
                </button>
              </>
            )}
            <button type="button" onClick={close} className={githubIssue ? "btn-ghost" : "btn-primary"} autoFocus={!githubIssue}>
              Close
            </button>
          </div>
        </>
      ) : (
        <>
          <DialogHeader title="Report a problem" onClose={close} closeLabel="Cancel the report" />
          <div
            className="lc-dialog-body is-form"
            onPaste={onPaste}
            onDragOver={(e) => {
              if (Array.from(e.dataTransfer?.types ?? []).includes("Files")) e.preventDefault();
            }}
            onDrop={onDrop}
          >
            <div className="lc-dialog-group">
              <p className="lc-dialog-text is-sm">
                Describe what you saw. The report adds{" "}
                {/* B59: say WHICH pane - the wrong one went unnoticed until the report was read. */}
                {state.draft.pane ? (
                  <>
                    the session details of the pane{" "}
                    <strong data-testid="report-pane" style={{ color: "var(--fg-primary)", fontWeight: 590 }}>
                      {state.draft.pane.label}
                    </strong>
                    , its last message and reply, and{" "}
                  </>
                ) : (
                  ""
                )}
                the screenshots below, and is saved as a file in the folder below
                {state.draft.inCheckout
                  ? `, where a Claude Code session working on ${PRODUCT} can read it.`
                  : PUBLIC_REPO
                    ? "; then you can send it to the maintainers as a GitHub issue."
                    : "."}
              </p>
              {state.draft.freeze && (
                <div className="lc-dialog-group" data-testid="report-freeze" style={{ gap: 4 }}>
                  <div className="label-eyebrow">Attached automatically</div>
                  <p className="lc-dialog-text is-sm">
                    The window froze for {(state.draft.freeze.ms / 1000).toFixed(1)} s
                    {state.draft.freeze.doing ? ` while running ${state.draft.freeze.doing}` : ""}.{" "}
                    {state.draft.freeze.slowCalls.length
                      ? "Slow during it: " + state.draft.freeze.slowCalls.map(slowCallText).join("; ") + "."
                      : "No slow call was recorded during it."}{" "}
                    The report carries this, the app log and the window's recent history; your words are optional.
                  </p>
                </div>
              )}
              <textarea
                data-testid="report-words"
                className="lc-field"
                value={words}
                onChange={(e) => setWords(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && canSave(words, state.draft) && !state.sending) {
                    e.preventDefault();
                    void send(state.draft);
                  }
                }}
                placeholder={state.draft.freeze ? "Optional: what you were doing when it froze" : "What went wrong? What did you expect?"}
                autoFocus
                rows={5}
                style={{ resize: "vertical" }}
              />
            </div>
            <ReportShots
              shots={state.draft.shots}
              sel={state.draft.sel}
              onSelect={(k) => editDraft((d) => ({ ...d, sel: k }))}
              onRemove={removeShot}
              onCaptureAgain={() => void captureAgain()}
              onChoose={() => fileRef.current?.click()}
              onRestoreCapture={
                state.draft.capture && !state.draft.shots.some((x) => x.id === 0)
                  ? () => void addShot(new Blob([state.draft.capture!], { type: "image/png" }), false, "Window capture", true)
                  : null
              }
              emptyText={
                state.draft.captureError && !state.draft.capture
                  ? captureFailureText(state.draft.captureError)
                  : "No screenshot: the report is saved with your words and the session details only."
              }
            />
            <input
              ref={fileRef}
              type="file"
              multiple
              accept="image/png,image/jpeg,image/webp,image/gif"
              data-testid="report-image-file"
              style={{ display: "none" }}
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                e.target.value = "";
                addFiles(files);
              }}
            />
            {imageError && (
              <p role="alert" data-testid="report-image-error" className="lc-dialog-error">
                Could not use that image: {imageError}
              </p>
            )}
            <div className="lc-dialog-group">
              <div className="label-eyebrow">Clip</div>
              {state.draft.clipUrl ? (
                <>
                  <img
                    data-testid="report-clip-preview"
                    src={state.draft.clipUrl}
                    alt={`The next ${CLIP_SECONDS} seconds of the window, recorded after the click`}
                    className={withClip ? "lc-dialog-shot" : "lc-dialog-shot is-off"}
                  />
                  <label className="lc-dialog-check">
                    <input type="checkbox" checked={withClip} onChange={(e) => setWithClip(e.target.checked)} />
                    Attach the clip
                  </label>
                </>
              ) : (
                <p className="lc-dialog-text is-sm">
                  For what a still picture misses (a blink, a jump): the dialog steps aside for {CLIP_SECONDS} seconds.
                </p>
              )}
              {state.draft.clipError && (
                <p role="alert" data-testid="report-clip-error" className="lc-dialog-error">
                  {captureFailureText(state.draft.clipError, "clip")}
                </p>
              )}
              <div className="lc-dialog-row">
                <button type="button" className="btn-ghost" data-testid="report-record-clip" onClick={() => void recordClip(state.draft)}>
                  {state.draft.clipUrl ? `Record again (${CLIP_SECONDS} s)` : `Record the next ${CLIP_SECONDS} s`}
                </button>
              </div>
            </div>
            <div className="lc-dialog-group" style={{ gap: 4 }}>
              <div className="label-eyebrow">Will be saved to</div>
              <div data-testid="report-dir" className="lc-dialog-path" title={state.draft.dir ?? ""}>
                {state.draft.dir ?? "unknown (the folder is resolved when the report is saved)"}
              </div>
              {/* B607: what lands there - the report and how many images beside it */}
              <div className="lc-dialog-hint" data-testid="report-files">
                {reportStem(state.draft.createdAt, stemWords(words, state.draft))}.md
                {state.draft.shots.length ? ` + ${state.draft.shots.length} image${state.draft.shots.length > 1 ? "s" : ""}` : ""}
              </div>
            </div>
            {state.error && (
              <p role="alert" className="lc-dialog-error">
                Could not save the report: {state.error}
              </p>
            )}
          </div>
          <div className="lc-dialog-actions">
            <button type="button" onClick={close} className="btn-ghost">
              Cancel
            </button>
            <button
              type="button"
              data-testid="report-send"
              className="btn-primary"
              onClick={() => void send(state.draft)}
              disabled={!canSave(words, state.draft) || state.sending}
              title={formatShortcut("Mod+Enter")}
            >
              {/* R36: it writes a file in the folder shown above - it sends nothing anywhere. */}
              {state.sending ? "Saving…" : "Save report"}
            </button>
          </div>
        </>
      )}
    </Dialog>
  );
}
