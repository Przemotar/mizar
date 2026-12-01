// B691.7: the profiler's Processes view (SPEC § The window, view 3; mockup version 3). The tree of
// everything Mizar runs with CPU and memory on the left; the selected row's inspector on the right:
// its CPU over the last minute, and for the main window's page its memory by part, read through
// WebView2's own DevTools channel (Windows). A garbage collection runs only on his click (it pauses
// the page).

import { useCallback, useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { profilerPageMemory, type PageMemory } from "@/lib/tauri";
import { cpuOfPid, memoryParts, processTree, type TreeRow } from "@/lib/profiler-processes";
import { fmtMs } from "@/lib/profiler-overview";
import { Sparkline } from "./ProfilerOverview";
import { formatKb } from "@/lib/format-bytes";
import type { ProfilerData } from "./use-profiler-data";

const PART_VAR: Record<string, string> = { js: "--chart-s1", blink: "--chart-s2", backing: "--chart-s3", other: "--chart-s4" };
const age = (s: number) => (s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min` : s >= 60 ? `${Math.floor(s / 60)} min` : `${s} s`);

function PageMemoryPanel({ privateKb, residentKb }: { privateKb: number | null; residentKb: number }) {
  const [mem, setMem] = useState<PageMemory | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const measure = useCallback((collect: boolean) => {
    setBusy(true);
    setError(null);
    profilerPageMemory(collect)
      .then(setMem)
      .catch((e) => setError(String(e)))
      .finally(() => setBusy(false));
  }, []);
  // one measurement when the page is selected (no collection: that is his click)
  useEffect(() => measure(false), [measure]);

  if (mem && !mem.supported) {
    return (
      <section className="lc-prof-panel lc-prof-insp-panel" data-testid="profiler-page-memory" data-supported="false">
        <header className="lc-prof-panel-head">The page's memory</header>
        <div className="lc-prof-insp-body">
          <div className="lc-prof-insp-big">{formatKb(residentKb * 1024)}</div>
          <div className="lc-prof-muted">the page's process, resident</div>
          <p className="lc-prof-note" data-testid="profiler-windows-only" title={mem.note ?? undefined}>
            The memory by part (DOM and Blink, JavaScript, buffers, the rest) and a forced collection need WebView2's DevTools channel, which only Windows has.
          </p>
        </div>
      </section>
    );
  }
  const parts = mem ? memoryParts(mem, privateKb) : [];
  const total = parts.reduce((a, p) => a + p.kb, 0);
  return (
    <section className="lc-prof-panel lc-prof-insp-panel" data-testid="profiler-page-memory" data-supported="true">
      <header className="lc-prof-panel-head lc-prof-moment-head">
        <span>
          The page's memory{" "}
          <span className="lc-prof-muted">
            · {mem ? `${mem.collected ? "after a collection" : "as it is"}, measured in ${fmtMs(mem.took_ms)}` : busy ? "measuring…" : ""}
          </span>
        </span>
        <span className="lc-prof-actions">
          <button type="button" className="btn-ghost" disabled={busy} onClick={() => measure(false)} data-testid="profiler-measure">
            Measure
          </button>
          <button type="button" className="btn-ghost" disabled={busy} onClick={() => measure(true)} data-testid="profiler-collect" title="Runs the page's garbage collector first: the window pauses for a moment">
            Collect garbage and measure
          </button>
        </span>
      </header>
      <div className="lc-prof-insp-body">
        {error && <p className="lc-prof-note">Could not read it: {error}</p>}
        {total > 0 && (
          <>
            <div className="lc-prof-stack" role="img" aria-label={parts.map((p) => `${p.label} ${formatKb(p.kb * 1024)}`).join(", ")}>
              {parts.map((p) => (
                <span key={p.id} style={{ width: `${(p.kb / total) * 100}%`, background: `var(${PART_VAR[p.id]})` }} />
              ))}
            </div>
            <ul className="lc-prof-parts" data-testid="profiler-memory-parts">
              {parts.map((p) => (
                <li key={p.id}>
                  <span className="lc-prof-swatch" style={{ background: `var(${PART_VAR[p.id]})` }} />
                  {p.label} <span className="lc-prof-num">{formatKb(p.kb * 1024)}</span>
                </li>
              ))}
            </ul>
          </>
        )}
        {mem && (
          <dl className="lc-prof-facts">
            <dt>DOM nodes</dt>
            <dd>{mem.nodes?.toLocaleString("en-US") ?? "-"}</dd>
            <dt>Documents</dt>
            <dd>{mem.documents ?? "-"}</dd>
            <dt>Event listeners</dt>
            <dd>{mem.listeners?.toLocaleString("en-US") ?? "-"}</dd>
            <dt>JS heap used</dt>
            <dd>{mem.js_used_kb != null ? formatKb(mem.js_used_kb * 1024) : "-"}</dd>
          </dl>
        )}
      </div>
    </section>
  );
}

export function ProfilerProcesses({ data }: { data: ProfilerData }) {
  const processes = data.snapshot?.processes;
  const rows = useMemo(() => processTree(processes ?? []), [processes]);
  const now = data.snapshot?.sampled_at_ms ?? 0;
  const [selected, setSelected] = useState<string | null>(null);
  const chosen = rows.find((r) => r.key === selected && r.proc) ?? rows.find((r) => r.page) ?? rows.find((r) => r.proc) ?? null;
  const cpuNow = (pid: number) => cpuOfPid(data.history, pid, now).at(-1) ?? null;

  const onKey = (e: KeyboardEvent<HTMLTableSectionElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const selectable = rows.filter((r) => r.proc);
    const i = selectable.findIndex((r) => r.key === chosen?.key);
    const next = selectable[Math.min(selectable.length - 1, Math.max(0, i + (e.key === "ArrowDown" ? 1 : -1)))];
    if (next) {
      setSelected(next.key);
      document.getElementById(`lc-prof-row-${next.key}`)?.focus();
    }
  };

  if (!data.snapshot) return <div className="lc-prof-none">Reading the processes…</div>;
  const p = chosen?.proc ?? null;
  return (
    <div className="lc-prof-processes" data-testid="profiler-processes">
      <section className="lc-prof-panel lc-prof-tree">
        <table className="lc-prof-table">
          <thead>
            <tr>
              <th>Process</th>
              <th className="r">CPU</th>
              <th className="r">Memory</th>
            </tr>
          </thead>
          <tbody onKeyDown={onKey}>
            {rows.map((r: TreeRow) => {
              const cpu = r.proc ? cpuNow(r.proc.pid) : null;
              return (
                <tr
                  key={r.key}
                  id={`lc-prof-row-${r.key}`}
                  className={`${r.proc ? "lc-prof-row" : "lc-prof-group"}${r.key === chosen?.key ? " sel" : ""}`}
                  tabIndex={r.proc ? (r.key === chosen?.key ? 0 : -1) : undefined}
                  aria-selected={r.proc ? r.key === chosen?.key : undefined}
                  onClick={r.proc ? () => setSelected(r.key) : undefined}
                  data-testid={r.proc ? `profiler-proc-${r.proc.role}` : "profiler-proc-group"}
                >
                  <td style={{ paddingLeft: 12 + r.depth * 18 }}>{r.label}</td>
                  <td className="r">{cpu === null ? "" : `${cpu.toFixed(1)} %`}</td>
                  <td className="r" title={r.proc && r.proc.private_kb == null ? "resident (this platform has no private number)" : undefined}>
                    {r.proc ? formatKb((r.proc.private_kb ?? r.proc.rss_kb) * 1024) : ""}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
      {p && chosen && (
        <aside className="lc-prof-inspector" data-testid="profiler-inspector">
          <div className="lc-prof-insp-head">
            <div className="lc-prof-insp-title">{chosen.label}</div>
            <div className="lc-prof-muted">
              pid {p.pid} · running {age(p.elapsed_s)}
              {p.name ? ` · ${p.name}` : ""}
              {p.job ? ` · job ${p.job}` : ""}
            </div>
          </div>
          <section className="lc-prof-panel lc-prof-insp-panel">
            <header className="lc-prof-panel-head">
              CPU <span className="lc-prof-muted">· the last minute, % of a core</span>
            </header>
            <div className="lc-prof-insp-body">
              <div className="lc-prof-insp-big">{cpuNow(p.pid) === null ? "-" : `${cpuNow(p.pid)!.toFixed(1)} %`}</div>
              <Sparkline series={cpuOfPid(data.history, p.pid, now)} />
            </div>
          </section>
          {chosen.page && <PageMemoryPanel key={p.pid} privateKb={p.private_kb} residentKb={p.rss_kb} />}
        </aside>
      )}
    </div>
  );
}
