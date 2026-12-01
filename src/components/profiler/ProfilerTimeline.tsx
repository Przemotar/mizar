// B691.6: the profiler's Timeline (SPEC § The window, view 2; mockup version 1). Five canvas tracks
// over the last 5 minutes, 60 s in view and scrolled back by the strip's own scrollbar: CPU by
// process group (stacked), the main thread's lateness, the IPC p95 with every flag's mark, the
// page's long frames, all of Mizar's memory. Hovering reads each track's value at that moment; a
// click puts the cursor there and the moment's IPC table below, with "Report this moment".

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import type { IpcFeedSummary } from "@/lib/profiler-ipc-feed";
import {
  CPU_GROUPS,
  MOMENT_HALF_MS,
  SPAN_MS,
  VISIBLE_MS,
  cpuSeries,
  flagMarks,
  framePoints,
  ipcP95Series,
  latenessPoints,
  momentTable,
  ramSeries,
  timeAtX,
  valueAt,
  xAtTime,
  type CpuGroup,
  type Point,
} from "@/lib/profiler-timeline";
import { fmtMs } from "@/lib/profiler-overview";
import { LONG_FRAME_MS, MAIN_LATE_MS, STALL_WAIT_MS } from "@/lib/profiler-flags";
import type { ProfilerData } from "./use-profiler-data";

const TRACK_H: Record<string, number> = { cpu: 110, lag: 56, ipc: 64, frames: 56, ram: 56 };
const GROUP_VAR: Record<CpuGroup, string> = { mizar: "--chart-s1", window: "--chart-s2", panes: "--chart-s3", daemon: "--chart-s4" };

const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });

interface Track {
  id: keyof typeof TRACK_H;
  label: string;
  unit: string;
  readout: (t: number) => string;
  draw: (g: CanvasRenderingContext2D, w: number, h: number, x: (t: number) => number, css: (v: string) => string) => void;
}

function scaleY(h: number, max: number) {
  return (v: number) => h - Math.min(1, v / Math.max(1, max)) * (h - 3) - 1;
}

function threshold(g: CanvasRenderingContext2D, w: number, y: number, color: string) {
  g.save();
  g.strokeStyle = color;
  g.setLineDash([4, 4]);
  g.beginPath();
  g.moveTo(0, Math.round(y) + 0.5);
  g.lineTo(w, Math.round(y) + 0.5);
  g.stroke();
  g.restore();
}

function line(g: CanvasRenderingContext2D, pts: Point[], x: (t: number) => number, y: (v: number) => number, color: string) {
  if (pts.length < 2) return;
  g.strokeStyle = color;
  g.lineWidth = 2;
  g.beginPath();
  pts.forEach((p, i) => (i ? g.lineTo(x(p.at), y(p.v)) : g.moveTo(x(p.at), y(p.v))));
  g.stroke();
}

function spikes(g: CanvasRenderingContext2D, pts: Point[], x: (t: number) => number, y: (v: number) => number, h: number, color: (v: number) => string) {
  for (const p of pts) {
    g.fillStyle = color(p.v);
    const top = y(p.v);
    g.fillRect(Math.round(x(p.at)) - 1, top, 3, h - top);
  }
}

export function ProfilerTimeline({ data, feed, onReport }: { data: ProfilerData; feed: IpcFeedSummary[]; onReport: (at: number) => void }) {
  const end = data.snapshot?.sampled_at_ms ?? Date.now();
  const [cursor, setCursor] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const canvases = useRef<Record<string, HTMLCanvasElement | null>>({});

  const ring = data.snapshot?.ring;
  const cpu = useMemo(() => cpuSeries(data.history), [data.history]);
  const ram = useMemo(() => ramSeries(data.history), [data.history]);
  const lag = useMemo(() => latenessPoints(ring ?? []), [ring]);
  const frames = useMemo(() => framePoints(ring ?? []), [ring]);
  const ipc = useMemo(() => ipcP95Series(feed), [feed]);
  const marks = useMemo(() => flagMarks(data.flags), [data.flags]);

  const tracks: Track[] = useMemo(() => {
    const cpuTotal = (t: number) => {
      const near = cpu.reduce<(typeof cpu)[number] | null>((b, p) => (Math.abs(p.at - t) <= 5000 && (!b || Math.abs(p.at - t) < Math.abs(b.at - t)) ? p : b), null);
      return near ? `${Object.values(near.values).reduce((a, v) => a + v, 0).toFixed(1)} %` : "-";
    };
    const peak = (pts: Point[], floor: number) => Math.max(floor, ...pts.map((p) => p.v)) * 1.15;
    return [
      {
        id: "cpu", label: "CPU", unit: "% of a core", readout: cpuTotal,
        draw: (g, _w, h, x, css) => {
          const max = Math.max(25, ...cpu.map((p) => Object.values(p.values).reduce((a, v) => a + v, 0))) * 1.15;
          const y = scaleY(h, max);
          // each interval between two snapshots is one stacked block (its average), a 1 px gap between
          for (const p of cpu) {
            const x0 = Math.round(x(p.from)) + 1;
            const x1 = Math.round(x(p.at));
            let acc = 0;
            for (const grp of CPU_GROUPS) {
              const v = p.values[grp.id];
              if (v <= 0) continue;
              g.fillStyle = css(GROUP_VAR[grp.id]);
              g.fillRect(x0, y(acc + v), Math.max(1, x1 - x0), y(acc) - y(acc + v));
              acc += v;
            }
          }
        },
      },
      {
        id: "lag", label: "Main thread", unit: "lateness", readout: (t) => {
          const v = valueAt(lag, t, 1000);
          return v === null ? "< 200 ms" : fmtMs(v);
        },
        draw: (g, w, h, x, css) => {
          const y = scaleY(h, peak(lag, 2500));
          threshold(g, w, y(MAIN_LATE_MS), css("--fg-warn"));
          spikes(g, lag, x, y, h, (v) => css(v >= MAIN_LATE_MS ? "--fg-danger" : "--fg-secondary"));
        },
      },
      {
        id: "ipc", label: "IPC p95", unit: "the worst command", readout: (t) => {
          const v = valueAt(ipc, t, 600);
          return v === null ? "-" : fmtMs(v);
        },
        draw: (g, w, h, x, css) => {
          const y = scaleY(h, peak(ipc, 1200));
          threshold(g, w, y(STALL_WAIT_MS), css("--fg-warn"));
          line(g, ipc, x, y, css("--fg-secondary"));
          // the flags' marks, amber (SPEC § Look): a stall is the full height
          for (const m of marks) {
            g.fillStyle = css("--accent");
            g.fillRect(Math.round(x(m.at)) - 1, m.serious ? 0 : h / 2, 2, m.serious ? h : h / 2);
          }
        },
      },
      {
        id: "frames", label: "Frames", unit: "long frames", readout: (t) => {
          const v = valueAt(frames, t, 1000);
          return v === null ? "-" : fmtMs(v);
        },
        draw: (g, w, h, x, css) => {
          const y = scaleY(h, peak(frames, 300));
          threshold(g, w, y(LONG_FRAME_MS), css("--fg-warn"));
          spikes(g, frames, x, y, h, (v) => css(v > LONG_FRAME_MS ? "--fg-danger" : "--fg-secondary"));
        },
      },
      {
        id: "ram", label: "Memory", unit: "all of Mizar's", readout: (t) => {
          const v = valueAt(ram, t, 5000);
          return v === null ? "-" : `${Math.round(v)} MB`;
        },
        draw: (g, _w, h, x, css) => {
          const max = Math.max(1, ...ram.map((p) => p.v));
          const min = Math.min(...ram.map((p) => p.v));
          const lo = Math.max(0, min - Math.max(max - min, max * 0.2) * 0.5);
          const y = (v: number) => h - ((v - lo) / Math.max(1, max * 1.05 - lo)) * (h - 3) - 1;
          line(g, ram, x, y, css("--chart-s1"));
        },
      },
    ];
  }, [cpu, lag, ipc, frames, ram, marks]);

  // keep the strip at its end (now) unless he scrolled back
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && atEnd.current) el.scrollLeft = el.scrollWidth;
  });

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const styles = getComputedStyle(el);
    const css = (v: string) => styles.getPropertyValue(v).trim() || styles.color;
    const w = (el.clientWidth || 1000) * (SPAN_MS / VISIBLE_MS);
    const x = (t: number) => xAtTime(t, w, end);
    const dpr = window.devicePixelRatio || 1;
    for (const t of tracks) {
      const c = canvases.current[t.id];
      const g = c?.getContext("2d");
      if (!c || !g) continue;
      const h = TRACK_H[t.id]!;
      c.style.width = `${w}px`;
      if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
        c.width = Math.round(w * dpr);
        c.height = Math.round(h * dpr);
      }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      // a gridline every 10 s, the minute ones stronger
      g.strokeStyle = css("--border");
      g.lineWidth = 1;
      for (let s = Math.ceil((end - SPAN_MS) / 10_000) * 10_000; s <= end; s += 10_000) {
        g.globalAlpha = s % 60_000 === 0 ? 1 : 0.45;
        g.beginPath();
        g.moveTo(Math.round(x(s)) + 0.5, 0);
        g.lineTo(Math.round(x(s)) + 0.5, h);
        g.stroke();
      }
      g.globalAlpha = 1;
      t.draw(g, w, h, x, css);
      if (cursor !== null) {
        g.fillStyle = css("--fg-primary");
        g.fillRect(Math.round(x(cursor)), 0, 1, h);
      }
    }
  }, [tracks, end, cursor]);

  const timeOf = (e: MouseEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return timeAtX(e.clientX - r.left, r.width, end);
  };
  const shown = hover ?? cursor;
  const rows = cursor === null ? [] : momentTable(feed, cursor);

  return (
    <div className="lc-prof-timeline" data-testid="profiler-timeline">
      <div className="lc-prof-legend" aria-label="CPU by group">
        {CPU_GROUPS.map((g) => (
          <span key={g.id} className="lc-prof-legend-item">
            <span className="lc-prof-swatch" style={{ background: `var(${GROUP_VAR[g.id]})` }} />
            {g.label}
          </span>
        ))}
        <span className="lc-prof-muted">· the last 5 minutes, 60 s in view - scroll the strip back · click a moment for its calls</span>
      </div>
      <div className="lc-prof-tracks">
        <div className="lc-prof-track-labels">
          {tracks.map((t) => (
            <div key={t.id} className="lc-prof-track-label" style={{ height: TRACK_H[t.id] }} data-testid={`profiler-track-${t.id}`}>
              <div className="lc-prof-track-name">{t.label}</div>
              <div className="lc-prof-track-unit">{shown === null ? t.unit : t.readout(shown)}</div>
            </div>
          ))}
        </div>
        <div
          className="lc-prof-strip"
          ref={scroller}
          data-testid="profiler-strip"
          onScroll={(e) => {
            const el = e.currentTarget;
            atEnd.current = el.scrollLeft + el.clientWidth >= el.scrollWidth - 4;
          }}
        >
          {tracks.map((t) => (
            <canvas
              key={t.id}
              ref={(c) => {
                canvases.current[t.id] = c;
              }}
              className="lc-prof-canvas"
              style={{ height: TRACK_H[t.id] }}
              data-testid={`profiler-canvas-${t.id}`}
              onMouseMove={(e) => setHover(timeOf(e))}
              onMouseLeave={() => setHover(null)}
              onClick={(e) => setCursor(timeOf(e))}
            />
          ))}
        </div>
      </div>
      <section className="lc-prof-panel" aria-label="The moment">
        <header className="lc-prof-panel-head lc-prof-moment-head">
          <span>
            {cursor === null ? "The moment" : `The moment ${clock(cursor)}`}{" "}
            <span className="lc-prof-muted">· {cursor === null ? "click the tracks to pick one" : `IPC calls within ${MOMENT_HALF_MS / 1000} s of it`}</span>
          </span>
          <button
            type="button"
            className="lc-prof-report"
            disabled={cursor === null}
            title={cursor === null ? "Click the tracks to pick a moment first" : undefined}
            onClick={() => cursor !== null && onReport(cursor)}
            data-testid="profiler-report-moment"
          >
            Report this moment
          </button>
        </header>
        {cursor !== null && rows.length > 0 && (
          <table className="lc-prof-table" data-testid="profiler-moment-table">
            <thead>
              <tr>
                <th>Command</th>
                <th className="r">calls/s</th>
                <th className="r">p50</th>
                <th className="r">p95</th>
                <th className="r">max</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.cmd} className={r.max >= STALL_WAIT_MS ? "hot" : undefined}>
                  <td className="mono">{r.cmd}</td>
                  <td className="r">{r.perSec.toFixed(1)}</td>
                  <td className="r">{fmtMs(r.p50)}</td>
                  <td className="r">{fmtMs(r.p95)}</td>
                  <td className="r">{fmtMs(r.max)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {cursor !== null && rows.length === 0 && (
          <div className="lc-prof-none" data-testid="profiler-moment-empty">
            No IPC calls were seen around this moment (the live feed starts when the profiler opens).
          </div>
        )}
      </section>
    </div>
  );
}
