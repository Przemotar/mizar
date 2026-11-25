import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Folder, Lock } from "lucide-react";
import { open as openFolderDialog } from "@tauri-apps/plugin-dialog";
import {
  addProject,
  clonePlan,
  detectProjectMarkers,
  ghLogin,
  ghLoginCancel,
  ghQueriesStop,
  ghRepos,
  ghState,
  localClones,
  openUrl,
  type AgentConfig,
  type ClonePlan,
  type GhRepo,
  type LocalClones,
} from "@/lib/tauri";
import {
  buildFolderRows,
  buildRepoRows,
  classifyField,
  filterTextOf,
  foldersHeading,
  installCopyLabel,
  primaryLabel,
  pushedAgo,
  targetOf,
  tildify,
  type Row,
  type Target,
} from "@/lib/add-project";
import { readNewProjectsRoot } from "@/lib/new-projects-root";
import { useClonesStore } from "@/stores/clonesStore";
import { isMacPlatform } from "@/lib/platform-keys";
import { copyToClipboard } from "@/lib/copy-to-clipboard";
import { useCopied } from "@/lib/use-copied";
import { CopySwap } from "@/components/ui/CopySwap";
import { Dialog } from "../ui/Dialog";

// B144 (owner 2026-10-13, variant B; docs/redesign/b144/SPEC.md): ONE "Add project" for both ways
// in. The field takes a folder, a GitHub URL or owner/name; anything else filters the list below,
// which holds the signed-in account's repositories (through the GitHub CLI) and the folders on this
// machine. A repository already here is matched by its git origin, drawn quieter, moved to the
// bottom and offered Open / Add instead of a second clone. The button says what will happen.
// Replaces T223's picker-first dialog: the folder picker now opens only from "Choose folder…".

interface Props {
  onClose: () => void;
  /** A project was added: an existing folder, or a fresh clone (the caller opens its session). */
  onAdded: (project: AgentConfig, how: "folder" | "clone") => void;
  /** A matched repository that is already a project: open a session on it. */
  onOpenProject: (id: string, label: string) => void;
}

type GhUi =
  | { phase: "loading" }
  | { phase: "missing"; install: string }
  | { phase: "signed_out"; error?: string }
  | { phase: "signing_in"; code: string | null; url: string; settingUp: boolean }
  | { phase: "signed_in"; login: string | null; repos: GhRepo[] | null; error?: string };

const DEVICE_PAGE = "https://github.com/login/device";

function GhMark() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M12 2a10 10 0 0 0-3.2 19.5c.5.1.7-.2.7-.5v-1.7c-2.8.6-3.4-1.3-3.4-1.3-.5-1.2-1.1-1.5-1.1-1.5-.9-.6.1-.6.1-.6 1 .1 1.5 1 1.5 1 .9 1.5 2.4 1.1 3 .8.1-.7.3-1.1.6-1.3-2.2-.3-4.6-1.1-4.6-5a3.9 3.9 0 0 1 1-2.7 3.6 3.6 0 0 1 .1-2.7s.8-.3 2.7 1a9.4 9.4 0 0 1 5 0c1.9-1.3 2.7-1 2.7-1 .4 1 .4 2 .1 2.7a3.9 3.9 0 0 1 1 2.7c0 3.9-2.4 4.7-4.6 5 .4.3.7.9.7 1.8v2.7c0 .3.2.6.7.5A10 10 0 0 0 12 2z" />
    </svg>
  );
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function AddProjectDialog({ onClose, onAdded, onOpenProject }: Props) {
  // B183 (12): the install command and the sign-in code say "Copied" (the B103 morph).
  const installCopy = useCopied();
  const codeCopy = useCopied();
  const [value, setValue] = useState("");
  const [gh, setGh] = useState<GhUi>({ phase: "loading" });
  const [local, setLocal] = useState<LocalClones | null>(null);
  // An arrow key or a click picks a row for THIS field value; typing goes back to the default pick.
  const [pick, setPick] = useState<{ key: string; value: string } | null>(null);
  const [parent, setParent] = useState<string | null>(null);
  const [plan, setPlan] = useState<(ClonePlan & { slug: string; parent: string | null }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rootOverride] = useState(readNewProjectsRoot);
  const alive = useRef(true);
  const ghRef = useRef<GhUi>(gh);
  ghRef.current = gh;
  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  // s545 / B144 review: a synchronous re-entry guard - a double click lands before React commits
  // `busy`, and add_project does not dedupe by path, so two clicks were two projects (or clones).
  const submitting = useRef(false);

  const loadRepos = (login: string | null) => {
    setGh({ phase: "signed_in", login, repos: null });
    ghRepos()
      .then((repos) => alive.current && setGh({ phase: "signed_in", login, repos }))
      .catch((e) => alive.current && setGh({ phase: "signed_in", login, repos: [], error: errorText(e) }));
  };

  // gh is detected once per dialog open; the folders and the projects' origins load beside it.
  useEffect(() => {
    alive.current = true;
    ghState()
      .then((s) => {
        if (!alive.current) return;
        if (s.state === "signed_in") loadRepos(s.login);
        else if (s.state === "missing") setGh({ phase: "missing", install: s.install });
        else setGh({ phase: "signed_out" });
      })
      .catch(() => alive.current && setGh({ phase: "signed_out" }));
    localClones(rootOverride)
      .then((l) => alive.current && setLocal(l))
      .catch(() => alive.current && setLocal({ clone_root: null, home: null, projects: [], folders: [] }));
    return () => {
      alive.current = false;
      // closing the dialog never leaves a sign-in running behind it (a clone lives on in the sidebar, B179)
      if (ghRef.current.phase === "signing_in") void ghLoginCancel().catch(() => {});
      // and the state / list / origin queries it was still waiting on
      void ghQueriesStop().catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const field = classifyField(value);
  const filter = filterTextOf(field);
  const repos = gh.phase === "signed_in" ? gh.repos : null;
  const repoRows = buildRepoRows(repos, local, filter);
  const folderRows = buildFolderRows(local, repos, filter);
  const rows: Row[] = [...repoRows, ...folderRows];

  // The default pick: the first match of a filter, the row of a typed repository, nothing for a path.
  const autoKey =
    field.kind === "filter"
      ? (rows[0]?.key ?? null)
      : field.kind === "repo"
        ? (repoRows.find((r) => r.slug === field.slug.toLowerCase())?.key ?? null)
        : null;
  const selectedKey = pick && pick.value === value && rows.some((r) => r.key === pick.key) ? pick.key : autoKey;
  const selected = rows.find((r) => r.key === selectedKey) ?? null;
  let target: Target | null = targetOf(field, selected, local);
  const planFits = target?.kind === "clone" && plan?.slug === target.slug && plan.parent === parent;
  if (target?.kind === "clone" && planFits && plan?.already_cloned) {
    target = { kind: "add-folder", path: plan.path, name: target.name };
  }

  // Where a clone would go, for the hint (and "already cloned" when that folder has the same origin).
  const cloneSlug = target?.kind === "clone" ? target.slug : null;
  useEffect(() => {
    if (!cloneSlug) return;
    let stale = false;
    clonePlan(cloneSlug, parent, rootOverride)
      .then((p) => !stale && alive.current && setPlan({ ...p, slug: cloneSlug, parent }))
      .catch(() => !stale && alive.current && setPlan(null));
    return () => {
      stale = true;
    };
  }, [cloneSlug, parent, rootOverride]);

  useEffect(() => {
    if (!selectedKey) return;
    const el = Array.from(listRef.current?.querySelectorAll<HTMLElement>("[data-row-key]") ?? []).find(
      (n) => n.dataset.rowKey === selectedKey,
    );
    el?.scrollIntoView?.({ block: "nearest" });
  }, [selectedKey]);

  const home = local?.home ?? null;
  const signingIn = gh.phase === "signing_in";

  const finishAdd = async (path: string, label: string | undefined, how: "folder" | "clone") => {
    const project = await addProject({ path, label });
    if (!alive.current) return;
    onAdded(project, how);
    onClose();
  };

  // B179 (owner 2026-10-14): the clone is handed to the sidebar, where it shows its progress, and
  // the dialog closes at once.
  const startClone = (slug: string, name: string) => {
    if (submitting.current) return;
    submitting.current = true;
    // the account it starts under decides what an auth failure says (cloneFix)
    const login = gh.phase === "signed_in" ? gh.login : undefined;
    useClonesStore.getState().start(slug, name, parent, rootOverride, login);
    onClose();
  };

  const addPath = async (path: string) => {
    const m = await detectProjectMarkers(path);
    if (!m.exists || !m.is_dir) throw new Error(`There is no folder at ${path}.`);
    await finishAdd(path, undefined, "folder");
  };

  const runTarget = async (t: Target | null) => {
    if (!t || busy || submitting.current) return;
    if (t.kind === "clone") return startClone(t.slug, t.name);
    submitting.current = true;
    if (t.kind === "open") {
      onOpenProject(t.id, t.label);
      onClose();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (t.kind === "path") await addPath(t.path);
      else await finishAdd(t.path, undefined, "folder");
    } catch (e) {
      submitting.current = false;
      if (alive.current) setError(errorText(e));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  // B144 review: a click on a row keeps the keyboard in the field (a row is not focusable, so the
  // click used to move focus to the panel, where the arrow keys were not handled).
  const pickRow = (key: string) => {
    setPick({ key, value });
    inputRef.current?.focus();
  };

  const run = () => void runTarget(target);

  const signIn = () => {
    setGh({ phase: "signing_in", code: null, url: DEVICE_PAGE, settingUp: false });
    ghLogin((ev) => {
      if (!alive.current) return;
      // B144 review: gh prints the page instead of opening it when its output is a pipe - open it here.
      if (ev.kind === "code") void openUrl(ev.url).catch(() => {});
      setGh((g) =>
        g.phase !== "signing_in"
          ? g
          : ev.kind === "code"
            ? { ...g, code: ev.code, url: ev.url }
            : { ...g, settingUp: true },
      );
    })
      .then((s) => {
        if (!alive.current) return;
        if (s.state === "signed_in") loadRepos(s.login);
        else if (s.state === "missing") setGh({ phase: "missing", install: s.install });
        else setGh({ phase: "signed_out", error: "GitHub did not confirm the sign-in." });
      })
      .catch((e) => alive.current && setGh({ phase: "signed_out", error: errorText(e) }));
  };

  const chooseFolder = async () => {
    const picked = await openFolderDialog({ directory: true, multiple: false, title: "Choose project folder" }).catch(() => null);
    if (typeof picked === "string" && picked) {
      setValue(picked);
      setError(null);
    }
  };

  const changeParent = async () => {
    const current = planFits && plan ? plan.path.replace(/[\\/][^\\/]+$/, "") : (local?.clone_root ?? undefined);
    const picked = await openFolderDialog({ directory: true, multiple: false, defaultPath: current, title: "Clone into this folder" }).catch(() => null);
    if (typeof picked === "string" && picked) setParent(picked);
  };

  const move = (delta: number) => {
    if (rows.length === 0) return;
    const i = rows.findIndex((r) => r.key === selectedKey);
    const next = i < 0 ? (delta > 0 ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, i + delta));
    setPick({ key: rows[next].key, value });
  };

  const onPanelKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // the field, the panel itself, or a row: never a button (Enter there presses that button)
    const inField = e.target === inputRef.current || e.target === e.currentTarget || (e.target as HTMLElement).getAttribute?.("role") === "option";
    if (!inField || signingIn) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      move(e.key === "ArrowDown" ? 1 : -1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      run();
    }
  };

  // ---- the GitHub group ----
  const ghHead = (() => {
    const left = gh.phase === "signed_in" && gh.login ? `On GitHub · ${gh.login}` : "On GitHub";
    const right =
      gh.phase === "loading"
        ? "checking gh…"
        : gh.phase === "missing"
          ? "GitHub CLI not found"
          : gh.phase === "signed_out"
            ? "not signed in"
            : gh.phase === "signing_in"
              ? "signing in…"
              : "gh signed in";
    return (
      <div className="lc-addp-gh" data-testid="addp-gh-head">
        <span>{left}</span>
        <span>{right}</span>
      </div>
    );
  })();

  const repoRow = (r: (typeof repoRows)[number]) => {
    const isSel = r.key === selectedKey;
    const m = r.match;
    return (
      <div
        key={r.key}
        role="option"
        aria-selected={isSel}
        data-row-key={r.key}
        data-testid="addp-repo-row"
        className={`lc-addp-row${isSel ? " is-sel" : ""}${m ? ` is-matched is-${m.kind}` : ""}`}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => pickRow(r.key)}
        onDoubleClick={() => void runTarget(targetOf(field, r, local))}
      >
        <span className="lc-addp-ico">
          <GhMark />
        </span>
        <span className="lc-addp-main">
          <span className="lc-addp-name">
            {r.repo.nameWithOwner}
            {r.repo.isPrivate && (
              <span className="lc-addp-lock" title="Private">
                <Lock size={12} strokeWidth={2} aria-label="private" />
              </span>
            )}
          </span>
          {m?.kind === "project" ? (
            <span className="lc-addp-sub">already a project: {m.label}</span>
          ) : m?.kind === "folder" ? (
            <span className="lc-addp-sub">cloned in {tildify(m.path, home)}, not on the list</span>
          ) : r.repo.description ? (
            <span className="lc-addp-sub">{r.repo.description}</span>
          ) : null}
        </span>
        {m ? (
          <button
            type="button"
            className="lc-addp-btn is-sm"
            data-testid={m.kind === "project" ? "addp-row-open" : "addp-row-add"}
            onClick={(e) => {
              e.stopPropagation();
              void runTarget(targetOf(field, r, local));
            }}
          >
            {m.kind === "project" ? "Open" : "Add"}
          </button>
        ) : (
          <span className="lc-addp-meta">{pushedAgo(r.repo.pushedAt)}</span>
        )}
      </div>
    );
  };

  const ghBody = (() => {
    if (gh.phase === "loading" || (gh.phase === "signed_in" && gh.repos === null)) {
      return <div className="lc-addp-note">Loading your repositories…</div>;
    }
    if (gh.phase === "missing") {
      return (
        <div className="lc-addp-row is-static" data-testid="addp-gh-missing">
          <span className="lc-addp-ico">
            <GhMark />
          </span>
          <span className="lc-addp-main">
            <span>Install the GitHub CLI to list your repositories</span>
            <span className="lc-addp-sub is-mono">{gh.install}</span>
          </span>
          <button type="button" className="lc-addp-btn is-sm" onClick={() => void copyToClipboard(gh.install).then((ok) => ok && installCopy.flash())}>
            <CopySwap copied={installCopy.copied} swapClass={installCopy.swapClass} idle={installCopyLabel(gh.install)} />
          </button>
        </div>
      );
    }
    if (gh.phase === "signed_out") {
      return (
        <div className="lc-addp-row is-static" data-testid="addp-gh-signin">
          <span className="lc-addp-ico">
            <GhMark />
          </span>
          <span className="lc-addp-main">
            <span>Sign in to see your repositories, private ones included</span>
            <span className="lc-addp-sub">Uses the GitHub CLI (gh), the same sign-in git uses.</span>
            {gh.error && (
              <span className="lc-addp-sub is-error" role="alert">
                {gh.error}
              </span>
            )}
          </span>
          <button type="button" className="lc-addp-btn is-sm" data-testid="addp-signin" onClick={signIn}>
            Sign in to GitHub
          </button>
        </div>
      );
    }
    if (gh.phase === "signing_in") {
      return (
        <div className="lc-addp-signing" data-testid="addp-gh-signing">
          <span>
            {gh.code ? "Enter this code on the page that just opened in your browser:" : "Starting the GitHub sign-in…"}
          </span>
          {gh.code && (
            <span className="lc-addp-code-row">
              <span className="lc-addp-code" data-testid="addp-code">
                {gh.code}
              </span>
              <button type="button" className="lc-addp-btn is-sm" onClick={() => void copyToClipboard(gh.code ?? "").then((ok) => ok && codeCopy.flash())}>
                <CopySwap copied={codeCopy.copied} swapClass={codeCopy.swapClass} />
              </button>
              <button type="button" className="lc-addp-btn is-sm" onClick={() => void openUrl(gh.url).catch(() => {})}>
                Open the page again
              </button>
            </span>
          )}
          <span className="lc-addp-hint">
            {gh.settingUp ? "Signed in. Setting up git…" : "Waiting for GitHub… This closes by itself when you approve it there."}
          </span>
        </div>
      );
    }
    // signed in, list loaded
    return (
      <>
        {gh.error && <div className="lc-addp-note is-error">{gh.error}</div>}
        {repoRows.length === 0 && !gh.error && (
          <div className="lc-addp-note">{filter ? "No repository matches." : "No repositories on this account."}</div>
        )}
        {repoRows.map(repoRow)}
      </>
    );
  })();

  const hint = (() => {
    if (signingIn) return null;
    if (target?.kind === "add-folder" && planFits && plan?.already_cloned) {
      return <div className="lc-addp-hint">Already cloned in {tildify(plan.path, home)}, not on the list</div>;
    }
    if (target?.kind !== "clone") return null;
    const dest = planFits && plan ? tildify(plan.path, home) : "…";
    const leaf = planFits && plan ? plan.path.split(/[\\/]/).pop() : target.name;
    return (
      <div className="lc-addp-hint" data-testid="addp-clone-hint">
        {leaf !== target.name ? `${target.name} is taken there: clones into ${dest}` : `Clones into ${dest}`} ·{" "}
        <button type="button" className="lc-addp-link" onClick={() => void changeParent()}>
          Change…
        </button>
      </div>
    );
  })();

  const showFolders = !signingIn && folderRows.length > 0;
  const label = busy ? "Adding…" : primaryLabel(target);
  const primaryDisabled = busy || !target;

  return (
    <Dialog
      onClose={onClose}
      ariaLabel="Add project"
      closeOnEsc
      closeOnBackdrop
      backdropClassName="lc-scrim"
      panelClassName="lc-addp"
      panelTestId="add-project-dialog"
      onPanelKeyDown={onPanelKeyDown}
    >
      <h2 className="lc-addp-title">Add project</h2>
      <div className={`lc-addp-field${signingIn ? " is-quiet" : ""}`}>
        <input
          autoFocus
          ref={inputRef}
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setError(null);
          }}
          placeholder="Folder, GitHub URL or owner/name"
          aria-label="Folder, GitHub URL or owner/name"
          aria-controls="lc-addp-list"
          spellCheck={false}
          autoComplete="off"
          data-testid="addp-field"
        />
        {!signingIn && (
          <button type="button" className="lc-addp-tag" data-testid="addp-choose-folder" onClick={() => void chooseFolder()}>
            Choose folder…
          </button>
        )}
      </div>
        <div className="lc-addp-list" id="lc-addp-list" role="listbox" aria-label="Repositories and folders" ref={listRef}>
          {ghHead}
          {ghBody}
          {showFolders && (
            <>
              <div className="lc-addp-gh">
                <span>{foldersHeading(isMacPlatform())}</span>
              </div>
              {folderRows.map((f) => {
                const isSel = f.key === selectedKey;
                return (
                  <div
                    key={f.key}
                    role="option"
                    aria-selected={isSel}
                    data-row-key={f.key}
                    data-testid="addp-folder-row"
                    className={`lc-addp-row${isSel ? " is-sel" : ""}`}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => pickRow(f.key)}
                    onDoubleClick={() => void runTarget({ kind: "add-folder", path: f.folder.path, name: f.folder.name })}
                  >
                    <span className="lc-addp-ico">
                      <Folder size={14} strokeWidth={1.8} aria-hidden />
                    </span>
                    <span className="lc-addp-main lc-addp-path">{tildify(f.folder.path, home)}</span>
                    <span className="lc-addp-meta">not added yet</span>
                  </div>
                );
              })}
            </>
          )}
        </div>
      {hint}
      {error && (
        <div className="lc-addp-hint is-error" role="alert" data-testid="addp-error">
          {error}
        </div>
      )}
      <div className="lc-addp-btns">
        <button
          type="button"
          className="lc-addp-btn"
          data-testid="addp-cancel"
          onClick={() => {
            if (signingIn) void ghLoginCancel().catch(() => {});
            else onClose();
          }}
        >
          Cancel
        </button>
        {!signingIn && (
          <button
            type="button"
            className="lc-addp-btn is-primary"
            data-testid="addp-primary"
            disabled={primaryDisabled}
            onClick={run}
          >
            {label}
          </button>
        )}
      </div>
    </Dialog>
  );
}
