// B691 (his request 28.11, D0042 / D0043; docs/redesign/b691-profiler/SPEC.md): the profiler's own
// window. It opens on Overview (the health board); Timeline and Processes are its tabs. This is the
// shell: the header (the view's name, the quiet flag count, "Report something odd…") and the
// three views, each saying what it will hold until its data arrives (B691.2-B691.9).

import { useCallback, useState, type KeyboardEvent } from "react";
import "./profiler.css";
import { useIpcFeed } from "./use-ipc-feed";
import { useProfilerData } from "./use-profiler-data";
import { ProfilerOverview } from "./ProfilerOverview";
import { ProfilerTimeline } from "./ProfilerTimeline";
import { ProfilerProcesses } from "./ProfilerProcesses";
import { ProfilerReportBar } from "./ProfilerReportBar";
import type { ReportTrigger } from "@/lib/profiler-report";

export type ProfilerView = "overview" | "timeline" | "processes";

export const PROFILER_VIEWS: Array<{ id: ProfilerView; label: string; empty: string }> = [
  { id: "overview", label: "Overview", empty: "Responsiveness, IPC, the window's memory and Mizar's processes, with what looks wrong marked here." },
  { id: "timeline", label: "Timeline", empty: "CPU by process, the main thread, IPC waits, frames and memory over the last minutes; click a moment for its calls." },
  { id: "processes", label: "Processes", empty: "Everything Mizar runs - the window, each pane's Claude Code session, the background ones - with CPU and memory." },
];

export function ProfilerWindow({ flagCount: shownCount }: { flagCount?: number }) {
  const [view, setView] = useState<ProfilerView>("overview");
  // B691.3: the main window's IPC summaries, one a second while this window is open
  const ipcFeed = useIpcFeed();
  // B691.4: the snapshot and the flags the rules find (a test may pass the count itself)
  const data = useProfilerData(ipcFeed);
  const flagCount = shownCount ?? data.flags.length;
  // B691.8: the report field, opened by a Report button
  const [report, setReport] = useState<ReportTrigger | null>(null);
  const current = PROFILER_VIEWS.find((v) => v.id === view)!;
  const onTabKey = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      e.preventDefault();
      const i = PROFILER_VIEWS.findIndex((v) => v.id === view);
      const next = PROFILER_VIEWS[(i + (e.key === "ArrowRight" ? 1 : PROFILER_VIEWS.length - 1)) % PROFILER_VIEWS.length]!;
      setView(next.id);
      document.getElementById(`lc-prof-tab-${next.id}`)?.focus();
    },
    [view],
  );
  return (
    <div className="lc-prof" data-testid="profiler-window" data-ipc-feed={ipcFeed.length}>
      <header className="lc-prof-head">
        <span className="lc-prof-title">Mizar Profiler</span>
        <span className="lc-prof-view">{current.label}</span>
        <span className="lc-prof-spacer" />
        {flagCount > 0 && (
          <span className="lc-prof-flags" data-testid="profiler-flag-count" title={`${flagCount} marked as suspicious`}>
            <span className="lc-prof-flags-n">{flagCount}</span>
            {flagCount === 1 ? "flag" : "flags"}
          </span>
        )}
        <button type="button" className="btn-ghost" data-testid="profiler-report-odd" onClick={() => setReport({ kind: "odd" })}>
          Report something odd…
        </button>
      </header>
      <div className="lc-prof-tabs" role="tablist" aria-label="Profiler views" onKeyDown={onTabKey}>
        {PROFILER_VIEWS.map((v) => (
          <button
            key={v.id}
            id={`lc-prof-tab-${v.id}`}
            type="button"
            role="tab"
            aria-selected={v.id === view}
            aria-controls={`lc-prof-panel-${v.id}`}
            tabIndex={v.id === view ? 0 : -1}
            className="lc-prof-tab"
            data-testid={`profiler-tab-${v.id}`}
            onClick={() => setView(v.id)}
          >
            {v.label}
          </button>
        ))}
      </div>
      {report && <ProfilerReportBar key={JSON.stringify(report)} trigger={report} data={data} feed={ipcFeed} onClose={() => setReport(null)} />}
      <main className="lc-prof-body" id={`lc-prof-panel-${view}`} role="tabpanel" aria-labelledby={`lc-prof-tab-${view}`} data-testid={`profiler-panel-${view}`}>
        {view === "overview" ? (
          <ProfilerOverview data={data} feed={ipcFeed} onReport={(flag) => setReport({ kind: "flag", flag })} />
        ) : view === "timeline" ? (
          <ProfilerTimeline data={data} feed={ipcFeed} onReport={(at) => setReport({ kind: "moment", at })} />
        ) : view === "processes" ? (
          <ProfilerProcesses data={data} />
        ) : (
          <div className="lc-prof-empty">
            <div className="lc-prof-empty-title">Collecting…</div>
            <div className="lc-prof-empty-text">{current.empty}</div>
          </div>
        )}
      </main>
    </div>
  );
}
