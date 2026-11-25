// T1836 (owner s849) — the launcher rebuild as app state, not panel state.
//
// The Update panel used to own the build: its progress lived in component state, so closing the
// panel mid-build threw the view away, and pressing Update again started a second request that
// hit the backend's one-at-a-time lock and rendered as "Build failed". The build now belongs to
// this store; the panel is a view of it. When the app itself lost the state (the webview reloaded
// during a build) the panel re-attaches through `rebuild_status`, polling until the build ends.

import { create } from "zustand";
import { Channel, invoke } from "@tauri-apps/api/core";
import { askBeforeInterrupting } from "@/lib/interrupt-guard";
import { liveWorkingPanes } from "@/lib/update-busy";
import { useIdleWaitStore } from "@/stores/idleWaitStore";

/** Progress events from `rebuild_launcher` (Rust `RebuildEvent`, serde tag = "kind"). */
export type RebuildEvent =
  | { kind: "started"; sourceDir: string; gitRef: string; logPath: string }
  | { kind: "step"; name: string }
  | { kind: "line"; text: string }
  | { kind: "finished"; ok: boolean; artifact: string | null; error: string | null };

export interface RebuildOutcome {
  artifact: string;
  log_path: string;
  git_ref: string;
}

/** Rust `RebuildStatus` (camelCase): what the backend knows about the current / last build. */
export interface RebuildStatus {
  running: boolean;
  step: string;
  startedAt: number;
  sourceDir: string;
  gitRef: string;
  logPath: string;
  tail: string[];
  outcome: RebuildOutcome | null;
  error: string | null;
}

/** Rust `RebuildReply`: the finished build, or the build that was already running. */
type RebuildReply =
  | ({ kind: "built" } & RebuildOutcome)
  | ({ kind: "alreadyRunning" } & RebuildStatus);

/** How many transcript lines are kept. A cargo build emits thousands; the tail is what diagnoses. */
export const TAIL_LINES = 200;
/** How often a re-attached panel asks the backend how the build is doing. */
export const STATUS_POLL_MS = 1000;

/** T1818: `waiting` = built, holding the restart until every pane is idle; `built` = built, the
 *  restart was not taken (the wait was cancelled, Cancel on the re-ask, or the build was re-attached
 *  after the app lost the click that started it). */
export type RebuildPhase = "idle" | "building" | "waiting" | "built" | "installing" | "failed";

/** What the operator already answered at the click, so the restart does not ask twice
 *  (`none` = nothing was working then, so the restart asks if something is now). */
type Answer = "interrupt" | "wait" | "none";

interface RebuildState {
  phase: RebuildPhase;
  lines: string[];
  step: string;
  gitRef: string;
  logPath: string;
  error: string;
  outcome: RebuildOutcome | null;
  start: () => Promise<void>;
  install: (outcome: RebuildOutcome, answer: Answer) => Promise<void>;
  /** Called when the panel opens: re-attach to a build the backend is running that this store
   *  does not know about. A no-op when the store already tracks one. */
  attach: () => Promise<void>;
  /** Test hook. */
  reset: () => void;
}

const INITIAL = {
  phase: "idle" as RebuildPhase,
  lines: [] as string[],
  step: "",
  gitRef: "",
  logPath: "",
  error: "",
  outcome: null as RebuildOutcome | null,
};

let poll: ReturnType<typeof setInterval> | null = null;
function stopPoll() {
  if (poll) clearInterval(poll);
  poll = null;
}

function isStatus(v: unknown): v is RebuildStatus {
  return typeof v === "object" && v !== null && typeof (v as RebuildStatus).running === "boolean";
}

export const useRebuildStore = create<RebuildState>((set, get) => {
  // The channel handler fires far faster than React renders, so the tail is accumulated here and
  // flushed as one array — setState-per-line on a cargo build is how a progress panel freezes.
  let buffer: string[] = [];
  const push = (text: string) => {
    buffer = [...buffer, text].slice(-TAIL_LINES);
    set({ lines: buffer });
  };

  /** Mirror one backend status into the store; the end of the build ends the attachment. */
  const follow = (s: RebuildStatus) => {
    buffer = s.tail.slice(-TAIL_LINES);
    set({ lines: buffer, step: s.step, gitRef: s.gitRef, logPath: s.logPath });
    if (s.running) return;
    stopPoll();
    if (s.outcome) set({ phase: "built", outcome: s.outcome, logPath: s.outcome.log_path });
    else set({ phase: "failed", error: s.error ?? "the build ended without a result" });
  };

  const attachTo = (s: RebuildStatus) => {
    set({ phase: "building", error: "" });
    follow(s);
    if (!s.running || poll) return;
    poll = setInterval(() => {
      invoke<unknown>("rebuild_status")
        .then((next) => {
          if (isStatus(next)) follow(next);
        })
        .catch(() => {});
    }, STATUS_POLL_MS);
  };

  // B273: `_outcome` is the build the panel shows; the backend installs the one it finished itself.
  const install = async (_outcome: RebuildOutcome, answer: Answer) => {
    // T1818: the build never interrupts anything (the app stays open); the RESTART does. So the
    // guard sits in front of the restart - and "wait" means "build now, restart when every pane is
    // idle". A build started with nothing busy asks again here, because a turn can start during it.
    const choice = answer === "none" ? await askBeforeInterrupting("update") : answer;
    if (choice === "cancel") {
      set({ phase: "built" });
      return;
    }
    if (choice === "wait") {
      set({ phase: "waiting" });
      if (!(await useIdleWaitStore.getState().waitForIdle("update"))) {
        set({ phase: "built" });
        return;
      }
    }
    try {
      set({ phase: "installing", step: "installing the new build and restarting" });
      // B273: the backend installs the build it finished itself; no path crosses IPC.
      await invoke<string>("install_rebuilt");
      // The app restarts itself from the Rust side; this state is what the last frame shows.
    } catch (err) {
      set({ phase: "failed", error: String(err) });
    }
  };

  return {
    ...INITIAL,
    install,
    start: async () => {
      if (get().phase === "building" || get().phase === "installing") return;
      // s836 point I / T1818 (owner): an update replaces this app and restarts it, which kills every
      // PTY it hosts. Ask FIRST when anything is live - and only then; with nothing busy the button
      // keeps its one-click feel (the build starts in the same tick as the click, no await).
      const working = liveWorkingPanes();
      const choice = working.length > 0 ? await askBeforeInterrupting("update", working) : "none";
      if (choice === "cancel") return;
      const answer: Answer = choice;
      set({ ...INITIAL, phase: "building" });
      buffer = [];
      const channel = new Channel<RebuildEvent>();
      channel.onmessage = (ev) => {
        if (ev.kind === "started") {
          set({ gitRef: ev.gitRef, logPath: ev.logPath });
          push(`building ${ev.sourceDir} @ ${ev.gitRef}`);
        } else if (ev.kind === "step") {
          set({ step: ev.name });
          push(`$ ${ev.name}`);
        } else if (ev.kind === "line") {
          push(ev.text);
        }
        // "finished" carries no information the awaited result does not — the result is the
        // verdict, so the store never reports success off an event that could arrive out of order.
      };
      let reply: RebuildReply | RebuildOutcome;
      try {
        reply = await invoke<RebuildReply | RebuildOutcome>("rebuild_launcher", { onProgress: channel });
      } catch (err) {
        set({ phase: "failed", error: String(err) });
        return;
      }
      if (typeof reply === "object" && reply !== null && "kind" in reply && reply.kind === "alreadyRunning") {
        attachTo(reply);
        return;
      }
      const outcome: RebuildOutcome = {
        artifact: reply.artifact,
        log_path: reply.log_path,
        git_ref: reply.git_ref,
      };
      set({ logPath: outcome.log_path, outcome });
      await install(outcome, answer);
    },
    attach: async () => {
      if (get().phase !== "idle") return;
      let s: unknown;
      try {
        s = await invoke<unknown>("rebuild_status");
      } catch {
        return;
      }
      // Only a build that is RUNNING is re-attached; a finished one from before is history.
      if (isStatus(s) && s.running && get().phase === "idle") attachTo(s);
    },
    reset: () => {
      stopPoll();
      buffer = [];
      set({ ...INITIAL });
    },
  };
});

/** The top-bar chip reads this: a build or a restart is under way. */
export function rebuildInProgress(phase: RebuildPhase): boolean {
  return phase === "building" || phase === "waiting" || phase === "installing";
}
