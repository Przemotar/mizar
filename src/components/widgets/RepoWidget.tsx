// B61 (owner request 2026-10-05; variant A picked on the canvas "Repo view options") - a read-only
// view of the repository a session works in, in the pane's side stack: the branch and what is not
// pushed yet, the changed files with their diff, the last 50 commits and each one's files.
//
// B369 (report 2026-10-25-0041, docs/redesign/b369/SPEC.md, variant A): a Branches section (a click
// shows that branch's history, read-only - nothing is checked out or fetched) and a full-size view:
// Expand widens the side stack to the pane's full width, as Context's Expand does, and the panel
// becomes two columns - the lists on the left, the selected file's diff on the right.
//
// Cost rule (owner: "will it slow the launcher down?"): git runs only while this panel is open -
// on open, when a turn of this pane's session ends, and on the refresh button. Never on a timer.
// Diffs are read when a file is clicked, a commit's files when the commit is opened, the branch
// list when its section is opened (B369).

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { GitBranch, RefreshCw, ChevronRight, Maximize2, Minimize2, X } from "lucide-react";
import type { Tab } from "@/stores/tabsStore";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { useConversationStyleStore } from "@/stores/conversationStyleStore";
import { getSessionCwd } from "@/lib/session-cwd";
import {
  repoBranches,
  repoCommitFiles,
  repoFileDiff,
  repoLog,
  repoOverview,
  type RepoBranch,
  type RepoChange,
  type RepoCommit,
  type RepoDiff,
  type RepoOverview,
} from "@/lib/tauri";
import { compactAge } from "@/lib/relative-time";
import { fileDiffFromUnified } from "@/lib/new-diff";
import { NewDiffBox } from "../conversation/NewToolBody";
import { useSlowNow } from "@/lib/use-slow-now";

/** The file whose diff is open; `commit` null = the working tree. B369: the row it came from rides
 *  along, so the full-size view's diff header can name its status. */
type Selection = { path: string; commit: string | null; change: RepoChange; commitShort?: string } | null;

/** "now", "12m", "3h", "2d", then the date - how old a commit is, at a glance (B236 F26: the one
 *  compact format, relative-time.ts). */
export function commitAge(timeSec: number, nowMs: number): string {
  const s = Math.max(0, Math.floor(nowMs / 1000) - timeSec);
  if (s < 60) return "now";
  if (s < 86400 * 30) return compactAge(s * 1000);
  return new Date(timeSec * 1000).toISOString().slice(0, 10);
}

/** The branch line under the header: where HEAD is and what the upstream has not seen. */
export function branchLine(o: RepoOverview): string {
  const h = o.head;
  if (!h.branch) return `Detached at ${o.head_short ?? "an unnamed commit"}`;
  if (h.unborn) return "No commits yet";
  if (!h.upstream) return "No upstream branch - nothing to compare with";
  if (h.upstream_gone) return `${h.upstream} is gone on the remote`;
  const parts: string[] = [];
  if (h.ahead > 0) parts.push(`${h.ahead} ${h.ahead === 1 ? "commit" : "commits"} not pushed to ${h.upstream}`);
  if (h.behind > 0) parts.push(`${h.behind} behind ${h.upstream} (as of the last fetch)`);
  return parts.length ? parts.join(" · ") : `Up to date with ${h.upstream} (as of the last fetch)`;
}

/** B369: a branch row's standing against its upstream - `↑2 ↓1`, `no upstream`, `gone`; in step = "". */
export function branchTrack(b: RepoBranch): string {
  if (!b.upstream) return "no upstream";
  if (b.upstream_gone) return "gone";
  return [b.ahead > 0 ? `↑${b.ahead}` : "", b.behind > 0 ? `↓${b.behind}` : ""].filter(Boolean).join(" ");
}

/** B369: the key the full-size flag is stored under - the session, like Context's Expand; a pane
 *  with no session id yet falls back to its tab. SidePanelStack reads the same key. */
export function repoExpandKey(tab: Tab): string {
  return tab.session?.session_id ?? tab.tabId;
}

const STATUS_WORD: Record<string, string> = {
  M: "modified",
  A: "added",
  D: "deleted",
  R: "renamed",
  C: "copied",
  T: "type changed",
  U: "conflict",
  "?": "new, not tracked",
};

// "U" reads as untracked (the convention of most editors); a conflict, git's own U, shows as "!".
const statusLetter = (status: string) => (status === "?" ? "U" : status === "U" ? "!" : status);
const statusClass = (status: string) => `lc-repo-st s-${status === "?" ? "new" : status}`;

function ChangeRow({
  change,
  selected,
  onPick,
}: {
  change: RepoChange;
  selected: boolean;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      className="lc-repo-row"
      data-testid="repo-change"
      aria-pressed={selected}
      title={`${change.old_path ? `${change.old_path} → ` : ""}${change.path} · ${STATUS_WORD[change.status] ?? change.status}${change.staged ? " · staged" : ""}`}
      onClick={onPick}
    >
      <span className={statusClass(change.status)} aria-hidden>
        {statusLetter(change.status)}
      </span>
      <span className="lc-repo-path">{change.path}</span>
      <span className="lc-repo-sp" />
      {change.status === "?" ? (
        <span className="lc-repo-meta">new</span>
      ) : change.binary ? (
        <span className="lc-repo-meta">binary</span>
      ) : (
        <>
          {change.added != null && <span className="lc-repo-add">+{change.added}</span>}
          {change.removed != null && <span className="lc-repo-del">−{change.removed}</span>}
        </>
      )}
    </button>
  );
}

function DiffBelow({ cwd, sel }: { cwd: string; sel: { path: string; commit: string | null } }) {
  const [answer, setAnswer] = useState<RepoDiff | null>(null);
  useEffect(() => {
    let cancelled = false;
    setAnswer(null);
    repoFileDiff(cwd, sel.path, sel.commit)
      .then((d) => !cancelled && setAnswer(d))
      .catch((e) => !cancelled && setAnswer({ diff: "", truncated: false, reason: String(e) }));
    return () => {
      cancelled = true;
    };
  }, [cwd, sel.path, sel.commit]);
  const diff = useMemo(() => (answer?.diff ? fileDiffFromUnified(sel.path, answer.diff) : null), [answer, sel.path]);
  if (!answer) return <div className="lc-repo-note">Reading the diff…</div>;
  if (!diff || diff.hunks.length === 0) {
    return <div className="lc-repo-note">{answer.reason ?? "No text change to show for this file."}</div>;
  }
  return (
    <div className="lc-repo-diff" data-testid="repo-diff">
      <NewDiffBox diff={diff} />
      {answer.truncated && <div className="lc-repo-note">The diff is cut at 2000 lines.</div>}
    </div>
  );
}

/** B369: one row of the Branches section. */
function BranchRow({ branch, shown, now, onPick }: { branch: RepoBranch; shown: boolean; now: number; onPick: () => void }) {
  const track = branchTrack(branch);
  return (
    <button
      type="button"
      className="lc-repo-row"
      data-testid="repo-branch-row"
      data-branch={branch.name}
      aria-pressed={shown}
      title={`${branch.short} ${branch.subject}${branch.upstream ? `\nUpstream ${branch.upstream} (as of the last fetch)` : ""}`}
      onClick={onPick}
    >
      <span className="lc-repo-bname">{branch.name}</span>
      {branch.current && <span className="lc-repo-current">current</span>}
      <span className="lc-repo-sp" />
      {track && <span className={`lc-repo-meta lc-repo-track${branch.ahead > 0 && !branch.upstream_gone ? " is-ahead" : ""}`}>{track}</span>}
      <span className="lc-repo-meta lc-repo-age">{commitAge(branch.time, now)}</span>
    </button>
  );
}

export function RepoWidget({ tab }: { tab: Tab }) {
  const cwd = getSessionCwd(tab.tabId) ?? tab.session?.working_dir ?? null;
  const [data, setData] = useState<RepoOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [readAt, setReadAt] = useState<number | null>(null);
  const [sel, setSel] = useState<Selection>(null);
  const [openCommit, setOpenCommit] = useState<string | null>(null);
  const [commitFiles, setCommitFiles] = useState<Record<string, RepoChange[] | string>>({});
  // B369: the Branches section (collapsed by default), and the branch whose history is shown
  // (null = HEAD's, from the overview).
  const [branchesOpen, setBranchesOpen] = useState(false);
  const [branches, setBranches] = useState<RepoBranch[] | string | null>(null);
  const [logBranch, setLogBranch] = useState<string | null>(null);
  const [branchLog, setBranchLog] = useState<{ branch: string; commits: RepoCommit[] | string } | null>(null);
  const expandKey = repoExpandKey(tab);
  // B388: set before the session id arrived, the flag sits under the tab; it moves to the session's
  // key when the id lands, so the full-size view does not collapse once
  const sessionKey = tab.session?.session_id;
  useEffect(() => {
    if (!sessionKey) return;
    const st = useConversationStyleStore.getState();
    if (st.repoExpanded[tab.tabId] === undefined) return;
    const on = st.repoExpanded[tab.tabId];
    const rest = { ...st.repoExpanded };
    delete rest[tab.tabId];
    useConversationStyleStore.setState({ repoExpanded: { ...rest, [sessionKey]: on || Boolean(rest[sessionKey]) } });
  }, [sessionKey, tab.tabId]);
  const wide = useConversationStyleStore((s) => Boolean(s.repoExpanded[expandKey]));
  const setWide = useCallback((on: boolean) => useConversationStyleStore.getState().setRepoExpanded(expandKey, on), [expandKey]);
  // A turn of this pane's session ending is the moment the repository may have changed.
  const turnEndedAt = usePaneActivityStore((s) => s.byTab[tab.tabId]?.lastEndTurnTs ?? 0);
  const seq = useRef(0);

  const read = useCallback(() => {
    if (!cwd) return;
    const mine = ++seq.current;
    setLoading(true);
    repoOverview(cwd)
      .then((o) => {
        if (mine !== seq.current) return;
        setData(o);
        setError(null);
        setReadAt(Date.now());
      })
      .catch((e) => mine === seq.current && setError(String(e)))
      .finally(() => mine === seq.current && setLoading(false));
  }, [cwd]);

  useEffect(() => {
    read();
  }, [read, turnEndedAt]);

  // B369 review: another folder is another repository - its branches and its history start over.
  useEffect(() => {
    setBranches(null);
    setLogBranch(null);
    setBranchLog(null);
  }, [cwd]);

  // B369: Esc collapses the full-size view (before an overlay stack's Esc closes it, and once -
  // use-fullscreen-view listens on the window too).
  const onWideKey = wide
    ? (e: KeyboardEvent) => {
        if (e.key !== "Escape" || e.defaultPrevented) return;
        e.preventDefault();
        e.stopPropagation();
        setWide(false);
      }
    : undefined;
  const collapseBtn = (
    <button
      type="button"
      className="lc-repo-btn"
      data-testid="repo-expand"
      aria-pressed={wide}
      title={wide ? "Back to the side panel (Esc)" : "Full-size view"}
      onClick={() => setWide(!wide)}
    >
      {wide ? <Minimize2 size={12} aria-hidden /> : <Maximize2 size={12} aria-hidden />}
      {wide ? "Collapse" : "Expand"}
    </button>
  );
  // B369 review: a panel with nothing to list (no folder, an error, still reading, no repository)
  // keeps Collapse and Esc while the stack is expanded - it never gets stuck at full width.
  const notice = (body: ReactNode, props: Record<string, string> = {}) =>
    wide ? (
      <div className="lc-side-body lc-repo is-wide" data-testid="repo-notice" data-expanded="true" onKeyDown={onWideKey}>
        <div className="lc-repo-head">
          <span className="lc-repo-sp" />
          {collapseBtn}
        </div>
        <div className="lc-repo-note" {...props}>
          {body}
        </div>
      </div>
    ) : (
      <div className="lc-side-body lc-repo-note" {...props}>
        {body}
      </div>
    );

  // B369: the branch list is read when its section is open, again on each overview read (open,
  // a turn's end, refresh) - the same moments, never a timer.
  useEffect(() => {
    if (!cwd || !branchesOpen || readAt == null) return;
    let cancelled = false;
    repoBranches(cwd)
      .then((b) => !cancelled && setBranches(b))
      .catch((e) => !cancelled && setBranches(String(e)));
    return () => {
      cancelled = true;
    };
  }, [cwd, branchesOpen, readAt]);

  // B369: a picked branch's history, read on the pick and on each overview read.
  useEffect(() => {
    if (!cwd || !logBranch || readAt == null) return;
    let cancelled = false;
    repoLog(cwd, logBranch)
      .then((commits) => !cancelled && setBranchLog({ branch: logBranch, commits }))
      .catch((e) => !cancelled && setBranchLog({ branch: logBranch, commits: String(e) }));
    return () => {
      cancelled = true;
    };
  }, [cwd, logBranch, readAt]);

  const toggleCommit = (hash: string) => {
    if (openCommit === hash) {
      setOpenCommit(null);
      return;
    }
    setOpenCommit(hash);
    if (!cwd || commitFiles[hash]) return;
    repoCommitFiles(cwd, hash)
      .then((files) => setCommitFiles((m) => ({ ...m, [hash]: files })))
      .catch((e) => setCommitFiles((m) => ({ ...m, [hash]: String(e) })));
  };

  const now = useSlowNow(); // B406 review: its own clock now that the panel stack is memoized (before the early returns)
  if (!cwd) return notice("This pane has no session folder yet.");
  if (error) return notice(`The repository could not be read: ${error}`, { role: "alert" });
  if (!data) return notice("Reading the repository…");
  if (data.reason) return notice(`No repository to show: ${data.reason}.`, { "data-testid": "repo-none" });
  const at = readAt ? new Date(readAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "";
  // B369 (SPEC): the full-size view shows the diff in its own column, never under the rows.
  const inline = !wide;
  const isOn = (path: string, commit: string | null) => sel?.commit === commit && sel?.path === path;
  const pick = (change: RepoChange, commit: string | null, commitShort?: string) =>
    setSel(isOn(change.path, commit) ? null : { path: change.path, commit, change, commitShort });
  const fileRow = (change: RepoChange, commit: string | null, commitShort?: string): ReactNode => {
    const on = isOn(change.path, commit);
    return (
      <div key={change.path}>
        <ChangeRow change={change} selected={on} onPick={() => pick(change, commit, commitShort)} />
        {on && inline && <DiffBelow cwd={cwd} sel={{ path: change.path, commit }} />}
      </div>
    );
  };

  const branchList = Array.isArray(branches) ? branches : null;
  const branchCount = branchList?.length ?? data.branch_count ?? null;
  const pickBranch = (b: RepoBranch) => setLogBranch(b.current || b.name === logBranch ? null : b.name);
  const shownLog = logBranch ? (branchLog?.branch === logBranch ? branchLog.commits : null) : data.commits;

  const lists = (
    <>
      {/* B369: Branches, between the branch line and Changes; collapsed to one row by default. */}
      <button
        type="button"
        className="lc-repo-sec lc-repo-sec-btn"
        data-testid="repo-branches-toggle"
        aria-expanded={branchesOpen}
        onClick={() => setBranchesOpen((o) => !o)}
      >
        <span className="lc-repo-eyebrow">Branches</span>
        {branchCount != null && <span className="lc-repo-count">{branchCount}</span>}
        <span className="lc-repo-sp" />
        <ChevronRight size={12} aria-hidden className="lc-repo-chev" />
      </button>
      {branchesOpen && (
        <div data-testid="repo-branches">
          {branches == null && <div className="lc-repo-note">Reading the branches…</div>}
          {typeof branches === "string" && <div className="lc-repo-note">The branches could not be read: {branches}</div>}
          {branchList?.length === 0 && <div className="lc-repo-note">No local branch yet.</div>}
          {branchList?.map((b) => (
            <BranchRow key={b.name} branch={b} shown={logBranch === b.name} now={now} onPick={() => pickBranch(b)} />
          ))}
        </div>
      )}

      <div className="lc-repo-sec">
        <span className="lc-repo-eyebrow">Changes</span>
        <span className="lc-repo-count">{data.changes.length}</span>
      </div>
      {data.changes.length === 0 && <div className="lc-repo-note">Nothing changed since the last commit.</div>}
      {data.changes.map((c) => fileRow(c, null))}

      <div className="lc-repo-sec" data-testid="repo-history-head">
        <span className="lc-repo-eyebrow">History</span>
        {logBranch && (
          <>
            <span className="lc-repo-eyebrow" aria-hidden>
              ·
            </span>
            <span className="lc-repo-hbranch" title={logBranch}>
              {logBranch}
            </span>
            <button
              type="button"
              className="lc-icon-btn is-sm"
              data-testid="repo-history-reset"
              aria-label="Back to the current branch's history"
              title="Back to the current branch's history"
              onClick={() => setLogBranch(null)}
            >
              <X size={12} aria-hidden />
            </button>
          </>
        )}
        <span className="lc-repo-sp" />
        {Array.isArray(shownLog) && <span className="lc-repo-meta">last {shownLog.length}</span>}
      </div>
      {shownLog == null && <div className="lc-repo-note">Reading the history of {logBranch}…</div>}
      {typeof shownLog === "string" && <div className="lc-repo-note">The history could not be read: {shownLog}</div>}
      {Array.isArray(shownLog) &&
        shownLog.map((c) => {
          const open = openCommit === c.hash;
          const files = commitFiles[c.hash];
          return (
            <div key={c.hash}>
              <button
                type="button"
                className="lc-repo-row"
                data-testid="repo-commit"
                aria-expanded={open}
                title={`${c.hash}\n${c.author} · ${new Date(c.time * 1000).toLocaleString()}\n${c.subject}`}
                onClick={() => toggleCommit(c.hash)}
              >
                <ChevronRight size={12} aria-hidden className="lc-repo-chev" />
                <span className="lc-repo-hash">{c.short}</span>
                <span className="lc-repo-subject">{c.subject}</span>
                {c.pushed === false && (
                  <span className="lc-repo-unpushed" data-testid="repo-unpushed">
                    not pushed
                  </span>
                )}
                <span className="lc-repo-meta">{commitAge(c.time, now)}</span>
              </button>
              {open && (
                <div className="lc-repo-files">
                  {!files && <div className="lc-repo-note">Reading the commit…</div>}
                  {typeof files === "string" && <div className="lc-repo-note">{files}</div>}
                  {Array.isArray(files) && files.length === 0 && <div className="lc-repo-note">No files listed (a merge, or an empty commit).</div>}
                  {Array.isArray(files) && files.map((f) => fileRow(f, c.hash, c.short))}
                </div>
              )}
            </div>
          );
        })}
    </>
  );

  return (
    <div
      className={`lc-side-body lc-repo${wide ? " is-wide" : ""}`}
      data-testid="repo-widget"
      data-expanded={wide ? "true" : "false"}
      onKeyDown={onWideKey}
    >
      <div className="lc-repo-head">
        <span className="lc-repo-root" title={data.root}>
          {data.root}
        </span>
        <button type="button" className="lc-repo-btn" data-testid="repo-refresh" onClick={read} disabled={loading} title="Read the repository again">
          <RefreshCw size={12} aria-hidden className={loading ? "lc-spin" : undefined} /> {loading ? "Reading…" : at}
        </button>
        {collapseBtn}
      </div>
      <div className="lc-repo-branch" data-testid="repo-branch">
        <span className="lc-repo-chip">
          <GitBranch size={12} aria-hidden /> {data.head.branch ?? data.head_short ?? "HEAD"}
        </span>
        <span className={data.head.ahead > 0 ? "lc-repo-ahead" : undefined}>{branchLine(data)}</span>
      </div>
      {wide ? (
        <div className="lc-repo-cols">
          <div className="lc-repo-list" data-testid="repo-list">
            {lists}
          </div>
          <div className="lc-repo-pane" data-testid="repo-diff-pane">
            {sel ? (
              <>
                <div className="lc-repo-pane-head" data-testid="repo-diff-head" title={sel.path}>
                  <span className={statusClass(sel.change.status)} aria-hidden>
                    {statusLetter(sel.change.status)}
                  </span>
                  <span className="lc-repo-path">{sel.change.old_path ? `${sel.change.old_path} → ${sel.path}` : sel.path}</span>
                  <span className="lc-repo-sp" />
                  <span className="lc-repo-meta">
                    {STATUS_WORD[sel.change.status] ?? sel.change.status}
                    {sel.change.staged ? " · staged" : ""}
                    {sel.commit ? ` · in ${sel.commitShort ?? sel.commit.slice(0, 7)}` : " · working tree"}
                  </span>
                </div>
                <div className="lc-repo-pane-body">
                  <DiffBelow cwd={cwd} sel={{ path: sel.path, commit: sel.commit }} />
                </div>
              </>
            ) : (
              <div className="lc-repo-pane-empty">Pick a file to read its diff</div>
            )}
          </div>
        </div>
      ) : (
        lists
      )}
    </div>
  );
}
