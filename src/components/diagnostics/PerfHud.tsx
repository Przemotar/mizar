// s839 observation 14 (owner: "debug options showing CPU usage … a mechanism for checking what to
// optimise") — the debug perf HUD.
//
// WHAT IT ANSWERS, in the order the owner asks it:
//   1. Which PROCESS is burning the machine — the launcher, its WebKit helpers, or a `claude` child
//      (by session). Live % of one core from the delta of accumulated CPU time, plus RSS, plus a
//      60 s sparkline, because a spike is only meaningful next to the minute around it.
//   2. What the ACTIVE pane is asking the webview to hold — mounted DOM nodes, mounted rows, diff
//      cards and images. This is the number the s839 perf refactor moves, so the HUD is how the
//      next batch proves it moved.
//   3. Whether SCROLL is smooth — rAF frame time, p95 and the share of frames past 16.7 ms,
//      sampled only while a scroll is actually happening.
//   4. How hard each pane's PTY is being driven — input rate and the parser scans it causes.
//
// AND ITS OWN COST. A profiler that distorts what it measures is worse than none, so the HUD times
// its own sampling (JS + the Rust `ps` call) and prints the figure in its footer. Budget: < 1 % of
// one core. That is why the counters are plain increments outside React, the sparkline is a 60-point
// polyline rather than a chart library, and the frame sampler runs only during a scroll.
//
// House style: the shared overlay look, dense, tabular numerals, no pulsing — a control-room readout.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { X, Camera } from "lucide-react";
import { perfSample, perfSaveSnapshot, type PerfProcSample } from "@/lib/tauri";
import {
  createRing,
  cpuPercentFromDelta,
  drainPaneRates,
  formatBytes,
  percentile,
  type Ring,
} from "@/lib/perf-counters";
import { usePerfHudStore } from "@/stores/perfHudStore";
import { formatShortcut } from "@/lib/platform-keys";
import { useTabsStore } from "@/stores/tabsStore";

/** Sampling period. One second is the owner's spec and what `ps` time resolution can support. */
const SAMPLE_MS = 1000;
/** History depth — 60 samples at 1 Hz = the 60 s sparkline. */
const HISTORY = 60;
/** A frame longer than this dropped one at 60 Hz. */
const FRAME_BUDGET_MS = 16.7;
/** How long after the last scroll event the frame sampler keeps measuring. */
const SCROLL_TAIL_MS = 400;

interface ProcRow {
  key: string;
  pid: number;
  role: string;
  label: string;
  /** Live % of ONE core; null until two samples exist. */
  cpu: number | null;
  rssKb: number;
  history: number[];
}

interface DomMetrics {
  nodes: number;
  rows: number;
  diffCards: number;
  deferredDiffs: number;
  images: number;
  emulators: number;
}

interface FrameMetrics {
  samples: number;
  medianMs: number | null;
  p95Ms: number | null;
  longShare: number;
  scrolling: boolean;
}

interface PaneRateRow {
  sessionId: string;
  label: string;
  bytesPerSec: number;
  ticksPerSec: number;
}

interface HudState {
  supported: boolean;
  note: string | null;
  procs: ProcRow[];
  dom: DomMetrics | null;
  frames: FrameMetrics;
  panes: PaneRateRow[];
  /** The HUD's own cost: % of one core, from its measured JS + `ps` time per sample. */
  selfCostPct: number;
  selfCostMs: number;
  error: string | null;
}

const EMPTY_FRAMES: FrameMetrics = {
  samples: 0,
  medianMs: null,
  p95Ms: null,
  longShare: 0,
  scrolling: false,
};

/** Read the ACTIVE pane's mounted card counts straight off the DOM (what the webview holds). */
function readDomMetrics(): DomMetrics | null {
  const pane = document.querySelector(".lc-pane.active") ?? document.querySelector(".lc-pane");
  if (!pane) return null;
  // The transcript when there is one; otherwise the pane itself (a terminal tile has no list).
  const scope = pane.querySelector('[data-testid="transcript"]') ?? pane;
  return {
    nodes: scope.querySelectorAll("*").length,
    rows: scope.querySelectorAll("[data-index]").length,
    diffCards: scope.querySelectorAll('[data-testid="diff-view"]').length,
    deferredDiffs: scope.querySelectorAll('[data-testid="diff-deferred"]').length,
    images: scope.querySelectorAll("img").length,
    emulators: document.querySelectorAll(".xterm").length,
  };
}

export function PerfHud() {
  const open = usePerfHudStore((s) => s.open);
  const setOpen = usePerfHudStore((s) => s.setOpen);
  const tabs = useTabsStore((s) => s.tabs);
  const [state, setState] = useState<HudState>({
    supported: true,
    note: null,
    procs: [],
    dom: null,
    frames: EMPTY_FRAMES,
    panes: [],
    selfCostPct: 0,
    selfCostMs: 0,
    error: null,
  });
  const [snapshotPath, setSnapshotPath] = useState<string | null>(null);

  /** pid → previous {cpu_ms, at} so a live percentage is a delta, never a lifetime average. */
  const prevCpu = useRef(new Map<number, { cpuMs: number; atMs: number }>());
  /** pid → 60 s CPU history. */
  const cpuHistory = useRef(new Map<number, Ring>());
  /** Frame deltas measured during scrolls, capped at ~10 s of 60 Hz. */
  const frameRing = useRef(createRing(600));
  /** The HUD's own per-sample cost, averaged: the roster scan runs once per 10 samples, so an
   *  instantaneous figure would swing between 0.3 ms and 28 ms and mean nothing. */
  const costRing = useRef(createRing(15));
  const scrollingUntil = useRef(0);
  /** Cost bookkeeping: JS measured inline, commit measured in the layout effect below. */
  const commitMark = useRef(0);
  const lastCommitMs = useRef(0);
  const stateRef = useRef(state);
  stateRef.current = state;

  // Through a ref, not a dependency: the tab list changes whenever any pane's status moves, and a
  // sampling interval that restarts on every such change would keep losing its second.
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const labelForSession = useCallback((sessionId: string | null | undefined): string => {
    if (!sessionId) return "—";
    const tab = tabsRef.current.find((t) => t.session?.session_id === sessionId);
    return tab?.label ?? sessionId.slice(0, 8);
  }, []);

  // --- frame sampler: runs ONLY while a scroll is in flight ------------------------------------
  useEffect(() => {
    if (!open) return;
    let raf = 0;
    let last = 0;
    const loop = (now: number) => {
      if (last > 0 && now <= scrollingUntil.current) frameRing.current.push(now - last);
      last = now;
      if (now <= scrollingUntil.current) {
        raf = requestAnimationFrame(loop);
      } else {
        raf = 0;
        last = 0;
      }
    };
    const onScroll = () => {
      scrollingUntil.current = performance.now() + SCROLL_TAIL_MS;
      if (raf === 0) raf = requestAnimationFrame(loop);
    };
    // Capture phase: the transcript scrolls inside the pane, and scroll does not bubble.
    window.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll, { capture: true } as EventListenerOptions);
      if (raf !== 0) cancelAnimationFrame(raf);
    };
  }, [open]);

  // --- the 1 Hz sample ------------------------------------------------------------------------
  useEffect(() => {
    if (!open) {
      // Leaving the HUD closed must leave nothing behind that keeps measuring.
      prevCpu.current.clear();
      cpuHistory.current.clear();
      return;
    }
    let cancelled = false;
    let timer = 0;

    const tick = async () => {
      let sample;
      try {
        sample = await perfSample();
      } catch (err) {
        if (!cancelled) {
          setState((s) => ({ ...s, error: String(err) }));
        }
        return;
      }
      if (cancelled) return;

      const jsStart = performance.now();
      const procs: ProcRow[] = [];
      const seen = new Set<number>();
      const order = (p: PerfProcSample) =>
        p.role === "launcher" ? 0 : p.role === "webkit" || p.role === "webview" ? 1 : 2;
      for (const p of [...sample.processes].sort((a, b) => order(a) - order(b))) {
        seen.add(p.pid);
        const prev = prevCpu.current.get(p.pid);
        const cpu = prev
          ? cpuPercentFromDelta(prev.cpuMs, p.cpu_ms, prev.atMs, sample.sampled_at_ms)
          : null;
        prevCpu.current.set(p.pid, { cpuMs: p.cpu_ms, atMs: sample.sampled_at_ms });
        let ring = cpuHistory.current.get(p.pid);
        if (!ring) {
          ring = createRing(HISTORY);
          cpuHistory.current.set(p.pid, ring);
        }
        if (cpu !== null) ring.push(cpu);
        procs.push({
          key: `${p.pid}`,
          pid: p.pid,
          role: p.role,
          label: p.role === "claude" ? labelForSession(p.session_id) : p.label,
          cpu,
          rssKb: p.rss_kb,
          history: ring.values(),
        });
      }
      // A process that exited must not keep its slot in either map (audit bug-class 5).
      for (const pid of [...prevCpu.current.keys()]) if (!seen.has(pid)) prevCpu.current.delete(pid);
      for (const pid of [...cpuHistory.current.keys()]) if (!seen.has(pid)) cpuHistory.current.delete(pid);

      const frames = frameRing.current.values();
      const long = frames.filter((f) => f > FRAME_BUDGET_MS).length;
      const paneRates = drainPaneRates().map((r) => ({
        sessionId: r.sessionId,
        label: labelForSession(r.sessionId),
        bytesPerSec: r.bytesPerSec,
        ticksPerSec: r.ticksPerSec,
      }));

      const dom = readDomMetrics();
      const jsMs = performance.now() - jsStart;
      // Self-cost = this function's JS + the previous commit + the Rust `ps` call, over 1 s.
      costRing.current.push(jsMs + lastCommitMs.current + sample.sample_cost_ms);
      const costs = costRing.current.values();
      const selfCostMs = costs.reduce((a, b) => a + b, 0) / costs.length;
      commitMark.current = performance.now();
      setState({
        supported: sample.supported,
        note: sample.note ?? null,
        procs,
        dom,
        frames: {
          samples: frames.length,
          medianMs: percentile(frames, 0.5),
          p95Ms: percentile(frames, 0.95),
          longShare: frames.length ? long / frames.length : 0,
          scrolling: performance.now() <= scrollingUntil.current,
        },
        panes: paneRates,
        selfCostMs,
        selfCostPct: Math.round((selfCostMs / SAMPLE_MS) * 1000) / 10,
        error: null,
      });
    };

    void tick();
    timer = window.setInterval(() => void tick(), SAMPLE_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [open, labelForSession]);

  // React's render + commit for this panel is part of the HUD's cost, so it is measured rather
  // than assumed — `commitMark` is set immediately before setState, this runs after the DOM commit.
  useLayoutEffect(() => {
    if (commitMark.current > 0) {
      lastCommitMs.current = performance.now() - commitMark.current;
      commitMark.current = 0;
    }
  });

  const saveSnapshot = useCallback(() => {
    const s = stateRef.current;
    const payload = {
      saved_at: new Date().toISOString(),
      supported: s.supported,
      note: s.note,
      self_cost_ms_per_sample_avg: s.selfCostMs,
      self_cost_pct_of_one_core: s.selfCostPct,
      processes: s.procs.map((p) => ({
        pid: p.pid,
        role: p.role,
        label: p.label,
        cpu_pct: p.cpu,
        rss_kb: p.rssKb,
        cpu_history_pct: p.history,
      })),
      active_pane: s.dom,
      frames: s.frames,
      panes: s.panes,
    };
    void perfSaveSnapshot(JSON.stringify(payload, null, 2))
      .then((path) => setSnapshotPath(path))
      .catch((err) => setSnapshotPath(`failed: ${String(err)}`));
  }, []);

  const activeLabel = useTabsStore((s) => {
    const tab = s.tabs.find((t) => t.tabId === s.activeTabId);
    return tab?.sessionTitle ?? tab?.label ?? "";
  });

  const totalCpu = useMemo(
    () => state.procs.reduce((acc, p) => acc + (p.cpu ?? 0), 0),
    [state.procs],
  );

  if (!open) return null;

  return (
    <div className="lc-perf-hud" data-testid="perf-hud" role="complementary" aria-label="Performance debug">
      <div className="lc-perf-hud-head">
        <span className="lc-perf-hud-title">Performance</span>
        <span className="lc-perf-hud-total" title="Sum of the live CPU of every process below">
          {totalCpu.toFixed(1)}% CPU
        </span>
        <button
          type="button"
          className="lc-perf-hud-btn"
          onClick={saveSnapshot}
          title="Save a snapshot to ~/.claude-launcher/perf/"
          aria-label="Save performance snapshot"
          data-testid="perf-hud-snapshot"
        >
          <Camera size={12} strokeWidth={1.6} />
        </button>
        <button
          type="button"
          className="lc-perf-hud-btn"
          onClick={() => setOpen(false)}
          title={`Close the performance HUD (${formatShortcut("Mod+Shift+P")})`}
          aria-label="Close performance HUD"
          data-testid="perf-hud-close"
        >
          <X size={12} strokeWidth={1.8} />
        </button>
      </div>

      {state.error && <div className="lc-perf-hud-note">{state.error}</div>}
      {!state.supported && state.note && <div className="lc-perf-hud-note">{state.note}</div>}

      <div className="lc-perf-hud-section">Processes</div>
      {state.procs.length === 0 && <div className="lc-perf-hud-empty">no sample yet</div>}
      {state.procs.map((p) => (
        <div className="lc-perf-hud-row" key={p.key} data-testid="perf-hud-proc">
          <span className="lc-perf-hud-label" title={`pid ${p.pid} · ${p.role}`}>
            {p.label}
          </span>
          <Sparkline values={p.history} />
          <span className="lc-perf-hud-num">{p.cpu === null ? "—" : `${p.cpu.toFixed(1)}%`}</span>
          <span className="lc-perf-hud-num lc-perf-hud-dim">{formatBytes(p.rssKb * 1024)}</span>
        </div>
      ))}
      {state.procs.some((p) => p.role === "webkit") && (
        <div className="lc-perf-hud-foot-note">
          WebKit helpers are those macOS counts as this app's (by start time where it cannot tell).
        </div>
      )}

      <div className="lc-perf-hud-section">
        Active pane{activeLabel ? ` · ${activeLabel}` : ""}
      </div>
      {state.dom ? (
        <>
          <Metric label="DOM nodes" value={state.dom.nodes.toLocaleString()} />
          <Metric label="Mounted rows" value={String(state.dom.rows)} />
          <Metric
            label="Diff cards"
            value={`${state.dom.diffCards} mounted · ${state.dom.deferredDiffs} deferred`}
          />
          <Metric label="Images" value={String(state.dom.images)} />
          <Metric label="PTY emulators" value={String(state.dom.emulators)} />
        </>
      ) : (
        <div className="lc-perf-hud-empty">no pane on screen</div>
      )}

      <div className="lc-perf-hud-section">
        Scroll frames {state.frames.scrolling ? "· scrolling" : ""}
      </div>
      {state.frames.samples === 0 ? (
        <div className="lc-perf-hud-empty">scroll a pane to measure</div>
      ) : (
        <>
          <Metric
            label="Frame time"
            value={`p50 ${state.frames.medianMs?.toFixed(1)} ms · p95 ${state.frames.p95Ms?.toFixed(1)} ms`}
          />
          <Metric
            label={`Over ${FRAME_BUDGET_MS} ms`}
            value={`${Math.round(state.frames.longShare * 100)}% of ${state.frames.samples}`}
          />
        </>
      )}

      <div className="lc-perf-hud-section">PTY per pane</div>
      {state.panes.length === 0 ? (
        <div className="lc-perf-hud-empty">no PTY session</div>
      ) : (
        state.panes.map((p) => (
          <div className="lc-perf-hud-row" key={p.sessionId} data-testid="perf-hud-pane">
            <span className="lc-perf-hud-label">{p.label}</span>
            <span className="lc-perf-hud-num" title="Characters written into the pane's emulator">
              {formatBytes(p.bytesPerSec)}/s
            </span>
            <span className="lc-perf-hud-num lc-perf-hud-dim" title="Screen scans the parser ran">
              {p.ticksPerSec.toFixed(1)} scan/s
            </span>
          </div>
        ))
      )}

      <div className="lc-perf-hud-footer">
        <span title="Measured: this panel's JS + its React commit + the backend sample, averaged over the last 15 samples">
          HUD self-cost {state.selfCostPct.toFixed(2)}% ({state.selfCostMs.toFixed(1)} ms/s, 15 s avg)
        </span>
      </div>
      {snapshotPath && <div className="lc-perf-hud-foot-note">{snapshotPath}</div>}
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="lc-perf-hud-row">
      <span className="lc-perf-hud-label">{label}</span>
      <span className="lc-perf-hud-num">{value}</span>
    </div>
  );
}

/** 60 points of CPU history as one polyline. No chart library — this must not cost what it measures. */
function Sparkline({ values }: { values: number[] }) {
  const w = 56;
  const h = 12;
  if (values.length < 2) return <svg className="lc-perf-hud-spark" width={w} height={h} aria-hidden />;
  const max = Math.max(20, ...values);
  const step = w / (HISTORY - 1);
  const offset = w - (values.length - 1) * step;
  const points = values
    .map((v, i) => `${(offset + i * step).toFixed(1)},${(h - (v / max) * h).toFixed(1)}`)
    .join(" ");
  return (
    <svg className="lc-perf-hud-spark" width={w} height={h} aria-hidden>
      <polyline points={points} fill="none" stroke="var(--chip-on)" strokeWidth="1" />
    </svg>
  );
}
