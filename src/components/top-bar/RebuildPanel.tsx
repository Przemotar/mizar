import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Check,
  ChevronDown,
  ChevronRight,
  CircleX,
  GitBranch,
  Loader2,
  X,
} from "lucide-react";
import {
  REBUILD_STAGES,
  codeRuns,
  explainBuildFailure,
  splitCommit,
  stageOfStep,
} from "@/lib/rebuild-stages";
import { useIdleWaitStore } from "@/stores/idleWaitStore";
import { rebuildInProgress, useRebuildStore } from "@/stores/rebuildStore";
import { PRODUCT } from "@/lib/product";

export { TAIL_LINES } from "@/stores/rebuildStore";

/**
 * T1742 (s830) — the action behind the "⟳ update +N" chip.
 *
 * s700 shipped the DETECTION (how many launcher commits this build is missing); this panel is the
 * ACTION: the build runs with the app open and streams its log here, so the user sees it happen,
 * sees it fail, and the transcript is there instead of gone.
 *
 * Same flow on every platform (T1770 F14). On Windows a running `.exe` cannot be overwritten, so
 * the install step moves it aside (kept as `.bak`) and a detached one-line script starts the new
 * binary after this process exits; the build itself never leaves the app.
 */

interface Props {
  commitsBehind: number;
  /** `git log --oneline` lines this build is missing (newest first). */
  recent: string[];
  onClose: () => void;
  /** Injected in tests; production reads the real platform. */
  isWindows?: boolean;
}

export function RebuildPanel({
  commitsBehind,
  recent,
  onClose,
  isWindows,
}: Props) {
  const windows = isWindows ?? /Win/i.test(navigator.platform);
  // T1836: the build lives in the store, so closing this panel never cancels or forgets it, and
  // opening it during a build (even one this webview did not start) shows THAT build's progress.
  const phase = useRebuildStore((s) => s.phase);
  const lines = useRebuildStore((s) => s.lines);
  const step = useRebuildStore((s) => s.step);
  const gitRef = useRebuildStore((s) => s.gitRef);
  const logPath = useRebuildStore((s) => s.logPath);
  const error = useRebuildStore((s) => s.error);
  const outcome = useRebuildStore((s) => s.outcome);
  const { start, install, attach } = useRebuildStore.getState();
  const [showCommits, setShowCommits] = useState(false);
  const remaining = useIdleWaitStore((s) =>
    s.pending?.kind === "update" ? s.pending.remaining : 0,
  );

  useEffect(() => {
    void attach();
  }, [attach]);
  // Visual audit r2 U2: whether sessions outlive the restart - the same answer the spawn uses.
  // Unreadable = the direct host's wording (the one that cannot under-warn).
  const [sessionsSurvive, setSessionsSurvive] = useState<boolean | null>(null);
  useEffect(() => {
    void Promise.resolve()
      .then(() => invoke<{ detached: boolean }>("pty_host_status"))
      .then((s) => setSessionsSurvive(Boolean(s?.detached)))
      .catch(() => setSessionsSurvive(false));
  }, []);

  // `waiting` counts as busy: the panel IS the pending state (the top-bar chip mirrors it).
  const busy = rebuildInProgress(phase);
  const running =
    phase === "building" || phase === "installing" || phase === "failed";

  return (
    <div
      className="lc-rebuild-panel"
      role="dialog"
      aria-label="Rebuild launcher"
    >
      <div className="lc-rebuild-head">
        <span className="lc-rebuild-icon" aria-hidden>
          <GitBranch size={14} />
        </span>
        <div className="lc-rebuild-titles">
          <div className="lc-rebuild-title">Update from source</div>
          <div className="lc-rebuild-sub">
            Build is {commitsBehind} commit{commitsBehind === 1 ? "" : "s"}{" "}
            behind
            {recent[0] ? <NewestCommit line={recent[0]} /> : null}
          </div>
        </div>
        <button
          type="button"
          className="lc-icon-btn"
          onClick={onClose}
          title={busy ? "Close (the build keeps running)" : "Close"}
          aria-label="Close the update panel"
        >
          <X size={14} aria-hidden />
        </button>
      </div>

      {phase === "idle" && (
        <p className="lc-rebuild-note" data-testid="rebuild-note">
          Pulls the newest code into this checkout, builds it here (a minute or
          two) and restarts into it.{" "}
          {windows &&
            `Windows: ${PRODUCT} stays open and builds here. The running .exe is moved aside first (kept as .bak), and the app restarts itself at the end. `}
          {/* Visual audit r2 U2 (s852): under the session host (T1819) the restart does NOT end
              the sessions - they keep running and the relaunched launcher shows them again. */}
          {sessionsSurvive === true
            ? "Open sessions keep running in their session host and show again after the restart."
            : "The restart ends open sessions; if one is working you are asked first."}
        </p>
      )}

      {showCommits && (
        <ul className="lc-rebuild-commits">
          {recent.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
      )}

      {phase === "idle" && (
        <div className="lc-rebuild-actions">
          <button
            type="button"
            className="btn-ghost"
            onClick={() => setShowCommits((v) => !v)}
            aria-expanded={showCommits}
          >
            {showCommits ? "Hide commits" : "Show commits"}
          </button>
          <button
            type="button"
            className="btn-primary"
            onClick={() => void start()}
          >
            Rebuild &amp; update
          </button>
        </div>
      )}

      {phase === "waiting" && (
        <div className="lc-rebuild-actions" data-testid="rebuild-waiting">
          <span className="lc-rebuild-status">
            Built. Restarting when{" "}
            {remaining === 0
              ? "the last session settles"
              : `${remaining} session${remaining === 1 ? "" : "s"} finish${remaining === 1 ? "es" : ""}`}
            …
          </span>
          <button
            type="button"
            className="btn-ghost"
            onClick={() => useIdleWaitStore.getState().cancel()}
          >
            Cancel waiting
          </button>
        </div>
      )}

      {phase === "built" && outcome && (
        <div className="lc-rebuild-actions">
          <span className="lc-rebuild-status">
            Built{gitRef ? ` ${gitRef}` : ""}. Not restarted yet.
          </span>
          <button
            type="button"
            className="btn-primary"
            onClick={() => void install(outcome, "none")}
          >
            Restart and update
          </button>
        </div>
      )}

      {running && (
        <>
          <div className="lc-rebuild-status">
            {phase === "installing"
              ? "Restarting…"
              : phase === "failed"
                ? "Build failed"
                : `Building${gitRef ? ` ${gitRef}` : ""}…`}
          </div>
          {/* B143: a failure says what happened FIRST, then where, then the output. */}
          {phase === "failed" && <FailureWhy error={error} lines={lines} />}
          <Stages phase={phase} step={step} />
          <BuildOutput lines={lines} step={step} open={phase === "failed"} />
        </>
      )}

      {phase === "failed" && (
        <FailureActions logPath={logPath} onRetry={() => void start()} />
      )}
    </div>
  );
}

/** B143: the build as five stages - done, running, failed or waiting. */
function Stages({ phase, step }: { phase: string; step: string }) {
  const at = phase === "installing" ? 4 : Math.max(0, stageOfStep(step));
  return (
    <ol className="lc-rebuild-stages" data-testid="rebuild-stages">
      {REBUILD_STAGES.map((label, i) => {
        const state =
          i < at
            ? "done"
            : i > at
              ? "todo"
              : phase === "failed"
                ? "failed"
                : "active";
        return (
          <li key={label} data-state={state}>
            <span className="mark" aria-hidden>
              {state === "done" ? (
                <Check size={11} strokeWidth={2.4} />
              ) : state === "active" ? (
                <Loader2 size={12} className="lc-spin" />
              ) : state === "failed" ? (
                <CircleX size={13} />
              ) : null}
            </span>
            {label}
          </li>
        );
      })}
    </ol>
  );
}

/** B143: the build output - a few live lines while it runs, the whole tail on demand (and open by
 *  itself when the build failed). Always in the DOM, so the tail is never lost. */
function BuildOutput({
  lines,
  step,
  open: openByDefault,
}: {
  lines: string[];
  step: string;
  open: boolean;
}) {
  const [open, setOpen] = useState(openByDefault);
  useEffect(() => setOpen(openByDefault), [openByDefault]);
  const pre = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (pre.current) pre.current.scrollTop = pre.current.scrollHeight;
  }, [lines, open]);
  return (
    <div className="lc-rebuild-output">
      <button
        type="button"
        className="lc-rebuild-toggle"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
      >
        {open ? (
          <ChevronDown size={12} aria-hidden />
        ) : (
          <ChevronRight size={12} aria-hidden />
        )}
        {open ? "Hide build output" : "Show build output"}
        {step && <span className="lc-rebuild-step">{step}</span>}
      </button>
      <pre
        ref={pre}
        className={open ? "lc-rebuild-log is-open" : "lc-rebuild-log"}
        data-testid="rebuild-log"
      >
        {lines.join("\n")}
      </pre>
    </div>
  );
}

function FailureWhy({ error, lines }: { error: string; lines: string[] }) {
  const why = explainBuildFailure(error, lines);
  return (
    <div className="lc-rebuild-why" role="alert">
      <CircleX size={14} aria-hidden />
      <div>
        <div className="title">{why.title}</div>
        <div className="hint">{why.hint}</div>
        {/* B236 (F27): a quoted command is inline code, not raw backticks */}
        <div className="lc-rebuild-error">
          {codeRuns(error).map((r, i) => (r.code ? <code key={i}>{r.text}</code> : <span key={i}>{r.text}</span>))}
        </div>
      </div>
    </div>
  );
}

/** B236 (F27): " — newest: 910f742 · sidebar: ..." - the hash and the message never run together. */
function NewestCommit({ line }: { line: string }) {
  const c = splitCommit(line);
  return (
    <>
      {" — newest: "}
      {c.hash && (
        <>
          <span className="lc-rebuild-hash">{c.hash}</span>
          {" · "}
        </>
      )}
      {c.message}
    </>
  );
}

function FailureActions({
  logPath,
  onRetry,
}: {
  logPath: string;
  onRetry: () => void;
}) {
  return (
    <div className="lc-rebuild-actions lc-rebuild-failure">
      {logPath && (
        <button
          type="button"
          className="btn-ghost"
          onClick={() =>
            void invoke("open_build_log", { path: logPath }).catch(() => {})
          }
          title={logPath}
        >
          Open build log
        </button>
      )}
      <button type="button" className="btn-primary" onClick={onRetry}>
        Retry
      </button>
    </div>
  );
}
