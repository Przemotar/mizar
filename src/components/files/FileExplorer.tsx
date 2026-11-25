import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, ChevronDown, ChevronRight, File, Folder, FolderOpen, GitBranch, Search, X } from "lucide-react";
import { readFileTree, gitStatus, listFiles, type TreeNode, type GitStatusReport } from "@/lib/tauri";
import { rankPathMatches } from "@/lib/at-token";

interface Props {
  agentId: string;
  onOpenFile?: (path: string) => void;
  /** T350 folder browser session 122: when set, FileExplorer shows the contents of the folder at
   *  this subPath instead of the agent root. Emitted by the `lc-open-folder-browse` event from a
   *  markdown folder click. */
  subPath?: string | null;
  /** T350 session 122: callback that clears subPath (the back-to-agent-root button). */
  onClearSubPath?: () => void;
}

// Phase 4C File Explorer — lazy-loaded tree + git status chips.
// Clicking a folder expands + fetches its children (1 level at a time).
// Respects .gitignore via the `ignore` crate on the Rust side.
// Git status refreshes on agent change + manual click of the branch chip.
export function FileExplorer({ agentId, onOpenFile, subPath, onClearSubPath }: Props) {
  const [root, setRoot] = useState<TreeNode | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [git, setGit] = useState<GitStatusReport | null>(null);
  const [gitLoading, setGitLoading] = useState(false);
  // B368 (report 2026-10-25-0026): find a file by name. The tree loads one level at a time, so the
  // query runs over the command palette's flat list (same ignore rules, fetched once per folder on
  // the first keystroke) with the @ picker's ranking.
  const [query, setQuery] = useState("");
  const [allFiles, setAllFiles] = useState<string[] | null>(null);
  const [filesError, setFilesError] = useState<string | null>(null);

  const refreshGit = () => {
    setGitLoading(true);
    gitStatus(agentId)
      .then((report) => setGit(report))
      .catch(() => setGit(null))
      .finally(() => setGitLoading(false));
  };

  useEffect(() => {
    setLoading(true);
    setError(null);
    setRoot(null);
    readFileTree(agentId, subPath ?? undefined)
      .then((node) => setRoot(node))
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false));
    refreshGit();
    setAllFiles(null);
    setFilesError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentId, subPath]);

  const searching = query.trim() !== "";
  useEffect(() => {
    if (!searching || allFiles !== null || filesError !== null) return;
    let live = true;
    listFiles(agentId)
      .then((paths) => live && setAllFiles(paths))
      .catch((err) => live && setFilesError(err instanceof Error ? err.message : String(err)));
    return () => {
      live = false;
    };
  }, [searching, allFiles, filesError, agentId]);

  const hits = useMemo(() => {
    if (!searching || !allFiles) return [];
    const scope = subPath ? allFiles.filter((p) => p.startsWith(`${subPath}/`)) : allFiles;
    return rankPathMatches(scope, query.trim(), FIND_MAX + 1);
  }, [searching, allFiles, subPath, query]);

  const statusByPath = useMemo(() => {
    const map = new Map<string, string>();
    if (!git) return map;
    for (const entry of git.entries) {
      map.set(entry.path, entry.status);
    }
    return map;
  }, [git]);

  if (loading) {
    return <div className="lc-side-note">Loading file tree…</div>;
  }
  if (error) {
    return <div className="lc-side-note is-error">Tree error: {error}</div>;
  }
  if (!root) return null;

  return (
    <div className="lc-fx">
      {subPath && (
        // T350 Bug folder browser session 122: subPath breadcrumb + back-to-root button
        <div className="lc-fx-crumb">
          <button type="button" className="lc-fx-back" onClick={() => onClearSubPath?.()} title="Back to the project folder">
            <ArrowLeft size={12} aria-hidden /> root
          </button>
          <span className="sep">/</span>
          <span className="path">{subPath}</span>
        </div>
      )}
      {/* B171 3a: a change count is not "needs you" - it reads neutral (was amber). */}
      <button type="button" onClick={refreshGit} className="lc-fx-git" title="Click to refresh git status">
        <GitBranch size={12} aria-hidden />
        {gitLoading ? (
          <span>…</span>
        ) : git ? (
          <>
            <span className="branch">{git.branch ?? "detached"}</span>
            {git.clean ? (
              <span className="is-clean">clean</span>
            ) : (
              <span className="changes">
                {git.entries.length}{" "}
                {git.entries.length === 1 ? "change" : "changes"}
              </span>
            )}
          </>
        ) : (
          <span>git unavailable</span>
        )}
      </button>
      <div className="lc-fx-find">
        <Search size={12} aria-hidden />
        <input
          type="text"
          data-testid="fx-find"
          aria-label="Find a file by name"
          placeholder="Find a file by name"
          spellCheck={false}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && query) {
              e.stopPropagation();
              setQuery("");
            }
          }}
        />
        {query && (
          <button type="button" className="lc-fx-find-clear" aria-label="Clear the search" title="Clear (Esc)" onClick={() => setQuery("")}>
            <X size={12} aria-hidden />
          </button>
        )}
      </div>
      {searching ? (
        <div className="lc-fx-tree" data-testid="fx-hits">
          {filesError ? (
            <div className="lc-side-note is-error">File list error: {filesError}</div>
          ) : allFiles === null ? (
            <div className="lc-side-note">Listing files…</div>
          ) : hits.length === 0 ? (
            <div className="lc-side-note">No file name matches “{query.trim()}”.</div>
          ) : (
            <>
              {hits.slice(0, FIND_MAX).map((path) => (
                <HitRow key={path} path={path} status={statusByPath.get(path)} onOpenFile={onOpenFile} />
              ))}
              {hits.length > FIND_MAX && <div className="lc-side-note">The first {FIND_MAX} matches; type more to narrow them.</div>}
            </>
          )}
        </div>
      ) : (
        <div className="lc-fx-tree">
          <TreeRow agentId={agentId} node={root} depth={0} initiallyOpen statusByPath={statusByPath} onOpenFile={onOpenFile} />
        </div>
      )}
    </div>
  );
}

/** B368: how many matches the search lists. */
const FIND_MAX = 200;

/** B368: one match - the file's name first, its folder after it in a quieter tone. */
function HitRow({ path, status, onOpenFile }: { path: string; status?: string; onOpenFile?: (path: string) => void }) {
  const cut = path.lastIndexOf("/");
  const name = cut >= 0 ? path.slice(cut + 1) : path;
  const dir = cut >= 0 ? path.slice(0, cut) : "";
  return (
    <button type="button" className="lc-fx-row is-hit" style={{ paddingLeft: 8 }} title={path} onClick={() => onOpenFile?.(path)}>
      <span className="lc-fx-gap" />
      <span className="icon">
        <File size={12} />
      </span>
      <span className="name">{name}</span>
      {dir && <span className="dir">{dir}</span>}
      {status && <span className={`lc-repo-st s-${status === "?" ? "new" : status}`}>{status}</span>}
    </button>
  );
}

function TreeRow({
  agentId,
  node,
  depth,
  initiallyOpen = false,
  statusByPath,
  onOpenFile,
}: {
  agentId: string;
  node: TreeNode;
  depth: number;
  initiallyOpen?: boolean;
  statusByPath: Map<string, string>;
  onOpenFile?: (path: string) => void;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const [children, setChildren] = useState<TreeNode[] | null>(node.children ?? null);
  const [expanding, setExpanding] = useState(false);

  const toggle = async () => {
    if (!node.is_dir) {
      onOpenFile?.(node.path);
      return;
    }
    const next = !open;
    setOpen(next);
    if (next && children === null && !expanding) {
      setExpanding(true);
      try {
        const expanded = await readFileTree(agentId, node.path);
        setChildren(expanded.children ?? []);
      } catch (err) {
        console.warn("expand failed", err);
        setChildren([]);
      } finally {
        setExpanding(false);
      }
    }
  };

  const icon = node.is_dir
    ? open
      ? <FolderOpen size={12} />
      : <Folder size={12} />
    : <File size={12} />;

  const status = statusByPath.get(node.path);

  return (
    <div>
      <button
        type="button"
        onClick={() => void toggle()}
        className={`lc-fx-row${node.is_dir ? " is-dir" : ""}`}
        style={{ paddingLeft: 8 + depth * 12 }}
        title={node.path || "/"}
      >
        {node.is_dir ? (
          open ? <ChevronDown size={10} aria-hidden /> : <ChevronRight size={10} aria-hidden />
        ) : (
          <span className="lc-fx-gap" />
        )}
        <span className="icon">{icon}</span>
        <span className="name">{node.name || "/"}</span>
        {/* B171 3a: the Repo view's status colours (M blue, A / untracked green, D red), not amber */}
        {status && <span className={`lc-repo-st s-${status === "?" ? "new" : status}`}>{status}</span>}
        {expanding && <span className="lc-fx-busy">…</span>}
      </button>
      {open && children && children.length > 0 && (
        <div>
          {children.map((child) => (
            <TreeRow key={child.path} agentId={agentId} node={child} depth={depth + 1} statusByPath={statusByPath} onOpenFile={onOpenFile} />
          ))}
        </div>
      )}
    </div>
  );
}
