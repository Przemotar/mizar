import { create } from "zustand";
import { addProject, cloneCancel, cloneRepo, type CloneOutcome } from "@/lib/tauri";
import type { CloneProgress } from "@/lib/add-project";
import { placeNewProject } from "@/lib/project-added";
import { readNewProjectsRoot } from "@/lib/new-projects-root";

// B179 (owner 2026-10-14, mockup A + B's finish sweep, docs/redesign/b179/mockups.html): a clone
// from GitHub no longer holds the Add project dialog open. The dialog hands it here and closes; the
// clone is an entry at the top of Projects (where the project lands) with its progress, a status
// under it on a click, a finish moment, and then the ordinary project row ("new"). B195 (owner
// 2026-10-14): the clone only joins the list - no session starts, no pane opens, focus stays put. In memory only: a launcher restart drops an entry, and the Rust side stops
// nothing on its own - a running clone ends or fails as it would have.

export type CloneJobState = "running" | "done" | "failed";

export interface CloneJob {
  /** stable for the entry's life (React key, focus); a Retry keeps it. */
  key: string;
  /** the id the Rust side registered the current run under (a Retry is a new run, a new id). */
  id: string;
  /** `owner/name` */
  slug: string;
  /** the folder name, which becomes the project's label */
  name: string;
  parent: string | null;
  rootOverride: string | null;
  /** gh's account when the clone started: null = signed in without a login read, undefined = not
   *  signed in or unknown. Decides what an auth failure tells him (cloneFix). */
  login?: string | null;
  state: CloneJobState;
  progress: CloneProgress | null;
  error: { reason: "auth" | "network" | "other"; message: string } | null;
  /** its status is open under the row */
  open: boolean;
}

/** How long the finish moment plays before the entry becomes the project row (shell.css B179). */
export const CLONE_FINISH_MS = 900;
/** How long a landed project's row keeps its dot-pop class. */
export const CLONE_LANDING_MS = 600;

interface ClonesState {
  jobs: CloneJob[];
  /** project ids whose row has just replaced a finished clone (the dot pops in). */
  landing: string[];
  /** Starts a clone, or - when the same repository into the same folder is already running -
   *  opens that entry's status instead (B179 review: two runs raced over one folder). */
  start: (slug: string, name: string, parent: string | null, rootOverride: string | null, login?: string | null) => string;
  cancel: (key: string) => void;
  retry: (key: string) => void;
  remove: (key: string) => void;
  toggle: (key: string) => void;
}

const newId = () => `clone-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export const useClonesStore = create<ClonesState>((set, get) => {
  const byKey = (key: string) => get().jobs.find((j) => j.key === key);
  const patch = (key: string, fn: (j: CloneJob) => CloneJob) =>
    set((s) => ({ jobs: s.jobs.map((j) => (j.key === key ? fn(j) : j)) }));
  const drop = (key: string) => set((s) => ({ jobs: s.jobs.filter((j) => j.key !== key) }));
  /** Only while this run is still the entry's current one (a Retry or Remove makes it stale). */
  const current = (key: string, id: string) => byKey(key)?.id === id;
  const fail = (key: string, reason: "auth" | "network" | "other", message: string) =>
    patch(key, (j) => ({ ...j, state: "failed", error: { reason, message }, open: true }));

  const land = async (key: string, path: string, name: string) => {
    let project;
    try {
      project = await addProject({ path, label: name });
      // the row exists and sits in front before the entry goes: the list never shows neither
      await placeNewProject(project);
    } catch (e) {
      // cloned, but not put on the list: say so where the entry is (Remove clears it)
      fail(key, "other", `Cloned into ${path}, but it could not be added: ${errorText(e)}`);
      return;
    }
    const id = project.id;
    set((s) => ({ jobs: s.jobs.filter((j) => j.key !== key), landing: [...s.landing, id] }));
    setTimeout(() => set((s) => ({ landing: s.landing.filter((x) => x !== id) })), CLONE_LANDING_MS);
  };

  const run = (job: CloneJob) => {
    cloneRepo(job.id, job.slug, job.parent, job.rootOverride, (ev) => {
      if (ev.kind === "progress" && current(job.key, job.id)) patch(job.key, (j) => ({ ...j, progress: ev }));
    })
      .then((out: CloneOutcome) => {
        if (!current(job.key, job.id)) return;
        if (out.kind === "done" || out.kind === "already_cloned") {
          patch(job.key, (j) => ({ ...j, state: "done", open: false }));
          const name = out.kind === "done" ? out.name || job.name : job.name;
          setTimeout(() => void land(job.key, out.path, name), CLONE_FINISH_MS);
        } else if (out.kind === "cancelled") {
          drop(job.key);
        } else {
          fail(job.key, out.reason, out.message);
        }
      })
      .catch((e) => current(job.key, job.id) && fail(job.key, "other", errorText(e)));
  };

  return {
    jobs: [],
    landing: [],
    start: (slug, name, parent, rootOverride, login) => {
      const same = get().jobs.find((j) => j.slug === slug && j.parent === parent && j.state !== "failed");
      if (same) {
        patch(same.key, (j) => (j.state === "running" ? { ...j, open: true } : j));
        return same.id;
      }
      const id = newId();
      const job: CloneJob = { key: id, id, slug, name, parent, rootOverride, login, state: "running", progress: null, error: null, open: false };
      set((s) => ({ jobs: [job, ...s.jobs] }));
      run(job);
      return id;
    },
    cancel: (key) => {
      const j = byKey(key);
      if (j?.state === "running") void cloneCancel(j.id).catch(() => {});
    },
    retry: (key) => {
      const old = byKey(key);
      if (!old || old.state !== "failed") return;
      // B179 review: the projects root may have been set in Settings since (the usual fix for "No
      // folder to clone into"); a folder he picked in the dialog stays the maintainer's pick.
      const rootOverride = old.parent === null ? readNewProjectsRoot() : old.rootOverride;
      const job: CloneJob = { ...old, id: newId(), rootOverride, state: "running", progress: null, error: null, open: false };
      patch(key, () => job);
      run(job);
    },
    remove: (key) => {
      if (byKey(key)?.state !== "running") drop(key);
    },
    toggle: (key) => patch(key, (j) => (j.state === "done" ? j : { ...j, open: !j.open })),
  };
});
