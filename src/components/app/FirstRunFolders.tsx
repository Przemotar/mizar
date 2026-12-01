// B627 (T3 plan, his word 2026-11-24): the first run's step 1 offers the folders Claude Code worked
// in recently, the busy ones pre-checked, and adds the checked ones as projects in one click. With
// none found it is the two add buttons it always was. Read only until the click; the folders stay
// Claude Code's and their own (projects never depend on Mizar).

import { useEffect, useState, type ReactNode } from "react";
import { addProject, ccRecentFolders, type AgentConfig } from "@/lib/tauri";
import { folderOffers, type FolderOffer } from "@/lib/first-run-folders";
import { placeNewProject } from "@/lib/project-added";
import { compactAgo } from "@/lib/relative-time";

export function FirstRunFolders({ addButtons }: { addButtons: ReactNode }) {
  const [offers, setOffers] = useState<FolderOffer[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void ccRecentFolders()
      .then((found) => alive && setOffers(folderOffers(found, [])))
      .catch(() => alive && setOffers([]));
    return () => {
      alive = false;
    };
  }, []);

  if (!offers || offers.length === 0) {
    return (
      <>
        <strong>Add a project</strong> - a folder on this computer, or a new empty one.
        {addButtons}
      </>
    );
  }

  const checked = offers.filter((o) => o.checked);
  const toggle = (path: string) =>
    setOffers((list) => list && list.map((o) => (o.path === path ? { ...o, checked: !o.checked } : o)));
  const addChecked = async () => {
    if (adding || checked.length === 0) return;
    setAdding(true);
    setError(null);
    const failed: string[] = [];
    const added: AgentConfig[] = [];
    // one at a time: each add rewrites the same project list. The list is placed only after the
    // last one: the first placed project turns this page into "Pick a project" (seen on the audit
    // instance: 2 of 6 in the sidebar when the page switched).
    for (const o of checked) {
      try {
        added.push(await addProject({ path: o.path }));
      } catch (e) {
        failed.push(`${o.name}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (failed.length > 0) console.warn(`first run: not added - ${failed.join("; ")}`);
    if (added.length === 0) {
      setAdding(false);
      setError(`Not added - ${failed.join("; ")}`);
      return;
    }
    for (const p of added) await placeNewProject(p);
  };
  const now = Date.now();

  return (
    <>
      <strong>Add a project</strong> - Claude Code worked in these folders recently. Pick the ones to keep here:
      <ul className="lc-first-folders" data-testid="first-run-folders">
        {offers.map((o) => (
          <li key={o.path}>
            <label className="lc-first-folder" data-testid="first-run-folder-row" title={o.path}>
              <input type="checkbox" checked={o.checked} onChange={() => toggle(o.path)} disabled={adding} />
              <span className="name">{o.name}</span>
              <span className="path">{o.path}</span>
              <span className="meta">
                {o.sessions === 1 ? "1 session" : `${o.sessions} sessions`} · {compactAgo(now - o.lastMs)}
              </span>
            </label>
          </li>
        ))}
      </ul>
      {error && (
        <p className="lc-upd-failed" role="alert">
          {error}
        </p>
      )}
      <div className="lc-empty-actions">
        <button
          type="button"
          className="btn-primary"
          data-testid="first-run-add-checked"
          disabled={adding || checked.length === 0}
          onClick={() => void addChecked()}
        >
          {adding
            ? "Adding…"
            : checked.length === 1
              ? "Add 1 project"
              : `Add ${checked.length} projects`}
        </button>
        <button
          type="button"
          className="btn-ghost"
          data-testid="empty-add-project"
          onClick={() => window.dispatchEvent(new CustomEvent("lc-open-add-project"))}
          title="Add a folder, or clone a GitHub repository, as a project"
        >
          Another folder…
        </button>
        <button
          type="button"
          className="btn-ghost"
          data-testid="empty-new-project"
          onClick={() => window.dispatchEvent(new CustomEvent("lc-open-new-project"))}
        >
          New empty project
        </button>
      </div>
    </>
  );
}
