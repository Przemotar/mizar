// T1843 installer card 2 (s850) - the RELEASE channel's state: check, notify, download, install.
//
// The quiet-failure rule (design s850 § 4.3): an AUTOMATIC check that cannot reach the feed logs one
// line and changes nothing on screen; a MANUAL check says "could not reach" and never reads as "up
// to date" (unknown is not zero). Installing runs the same interrupt guard as the source rebuild,
// because the installer ends every session this launcher hosts.

import { create } from "zustand";
import { askBeforeInterrupting } from "@/lib/interrupt-guard";
import { liveWorkingPanes } from "@/lib/update-busy";
import { useIdleWaitStore } from "@/stores/idleWaitStore";
import {
  AUTO_CHECK_DELAY_MS,
  AUTO_CHECK_INTERVAL_MS,
  readAutoCheck,
  updateApply,
  updateChannels,
  updateCheck,
  updateDownload,
  type UpdateChannels,
  type UpdateCheck,
} from "@/lib/release-updates";

export type ReleasePhase =
  | "idle"
  | "checking"
  | "current"
  | "available"
  | "unconfigured"
  | "unreachable"
  | "downloading"
  /** B143: downloaded and verified, waiting for the restart that installs it. */
  | "ready"
  | "installing"
  | "failed";

interface ReleaseUpdateState {
  phase: ReleasePhase;
  current: string | null;
  version: string | null;
  notes: string | null;
  /** The release date the feed gives, as sent. */
  date: string | null;
  /** Why the feed could not be read / the channel is not configured / the install failed. */
  error: string | null;
  /** B614: the version the last install was to leave behind and did not (from the first check after it). */
  failedInstall?: string;
  downloaded: number;
  total: number | null;
  /** T1843 card 3: which channels this copy offers; `null` = not read yet (or the read failed). */
  channels: UpdateChannels | null;
  loadChannels: () => Promise<UpdateChannels | null>;
  /** `quiet` = the automatic check: a failure leaves the visible state as it was. */
  check: (opts?: { quiet?: boolean }) => Promise<void>;
  /** B143: download + verify without installing (the background flow); ends in `ready`. */
  download: (opts?: { quiet?: boolean }) => Promise<void>;
  /** B143: install the downloaded update and restart. */
  apply: () => Promise<void>;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function fromCheck(r: UpdateCheck): Partial<ReleaseUpdateState> {
  // B614: kept once seen (only the first check after the restart carries it)
  const failed = r.kind !== "unconfigured" && r.failed_install ? { failedInstall: r.failed_install } : {};
  if (r.kind === "available") {
    return {
      ...failed,
      phase: "available",
      current: r.current,
      version: r.version,
      notes: r.notes,
      date: r.date,
      error: null,
    };
  }
  if (r.kind === "unconfigured")
    return { phase: "unconfigured", current: r.current, error: r.reason };
  return {
    ...failed,
    phase: "current",
    current: r.current,
    version: null,
    notes: null,
    date: null,
    error: null,
  };
}

export const useReleaseUpdateStore = create<ReleaseUpdateState>((set, get) => ({
  phase: "idle",
  current: null,
  version: null,
  notes: null,
  date: null,
  error: null,
  downloaded: 0,
  total: null,
  channels: null,
  loadChannels: async () => {
    try {
      const channels = await updateChannels();
      set({ channels });
      return channels;
    } catch (e) {
      console.info(`update channels: ${errText(e)}`);
      return null;
    }
  },
  check: async ({ quiet = false } = {}) => {
    const before = get().phase;
    // B143: a download already held (`ready`) is not thrown away by a re-check either.
    if (
      before === "checking" ||
      before === "downloading" ||
      before === "installing" ||
      before === "ready"
    )
      return;
    if (!quiet) set({ phase: "checking", error: null });
    try {
      set(fromCheck(await updateCheck()));
    } catch (e) {
      if (quiet) {
        console.info(`update check: ${errText(e)}`);
        return;
      }
      set({ phase: "unreachable", error: errText(e) });
    }
  },
  download: async ({ quiet = false } = {}) => {
    if (get().phase !== "available") return;
    set({ phase: "downloading", downloaded: 0, total: null, error: null });
    try {
      await updateDownload((ev) => {
        if (ev.kind === "progress")
          set({ downloaded: ev.downloaded, total: ev.total });
      });
      set({ phase: "ready" });
    } catch (e) {
      // A background download that fails puts the offer back as it was: the user can still
      // install by hand, and the failure is in the log, not on screen.
      if (quiet) {
        console.info(`update download: ${errText(e)}`);
        set({ phase: "available" });
        return;
      }
      set({ phase: "failed", error: errText(e) });
    }
  },
  apply: async () => {
    if (get().phase !== "ready") return;
    const working = liveWorkingPanes();
    const choice =
      working.length > 0
        ? await askBeforeInterrupting("update", working)
        : "none";
    if (choice === "cancel") return;
    if (
      choice === "wait" &&
      !(await useIdleWaitStore.getState().waitForIdle("update"))
    )
      return;
    set({ phase: "installing" });
    try {
      await updateApply();
    } catch (e) {
      set({ phase: "failed", error: errText(e) });
    }
  },
}));

/** Start the automatic check: once after start-up (never blocking it), then on an interval.
 *  Returns the stop function. Reads the Settings switch at every tick, so turning it off stops
 *  the next check without a restart. */
export function startAutoCheck(): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  const loaded = useReleaseUpdateStore.getState().loadChannels();
  const tick = async () => {
    // A build that runs from its own checkout's build output has no release channel (card 3).
    const release = (await loaded)?.release ?? true;
    if (stopped) return;
    if (release && readAutoCheck()) {
      const store = useReleaseUpdateStore.getState();
      await store.check({ quiet: true });
      // B143 (the maintainer's pick "Background"): a release found by the automatic check downloads by itself,
      // so the user is offered a restart, not a download.
      await useReleaseUpdateStore.getState().download({ quiet: true });
    }
    timer = setTimeout(() => void tick(), AUTO_CHECK_INTERVAL_MS);
  };
  timer = setTimeout(() => void tick(), AUTO_CHECK_DELAY_MS);
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
