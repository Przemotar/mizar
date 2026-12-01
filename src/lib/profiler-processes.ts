// B691.7 (SPEC § The window, view 3; mockup version 3): the Processes tree - everything Mizar runs,
// grouped as he thinks of it: Mizar and its window's processes, each pane (its `claude attach`, the
// Claude Code background session it shows, that session's pty host, or a `claude` Mizar runs
// itself), the Claude Code daemon. Pure: the inputs are the snapshots the window holds.

import type { PageMemory, ProfilerProc } from "@/lib/tauri";
import { pageProcess } from "@/lib/profiler-overview";

export interface TreeRow {
  key: string;
  depth: number;
  label: string;
  /** A group heading has no process. */
  proc: ProfilerProc | null;
  /** The main window's page: its inspector shows the memory by part. */
  page?: boolean;
}

/** The short name of a WebView2 / WebKit process by its type. */
export function windowProcessLabel(p: ProfilerProc): string {
  const kind = p.label.replace(/^WebView2\s*/, "").trim();
  if (p.role === "webkit") return `WebKit · ${p.label}`;
  const name: Record<string, string> = { "": "browser", renderer: "page", "gpu-process": "GPU", utility: "utility", "crashpad-handler": "crash handler" };
  return `WebView2 · ${name[kind] ?? kind}`;
}

const PANE_ROLES = ["attach", "background", "pty-host", "claude"];
const PANE_ORDER: Record<string, number> = { attach: 0, claude: 0, background: 1, "pty-host": 2 };

/** A pane's key: the Claude Code job its processes share, else the session. */
const paneKey = (p: ProfilerProc) => p.job ?? p.session_id?.slice(0, 8) ?? `pid${p.pid}`;

export function processTree(processes: ProfilerProc[]): TreeRow[] {
  const rows: TreeRow[] = [];
  const page = pageProcess(processes);
  const launcher = processes.find((p) => p.role === "launcher") ?? null;
  rows.push({ key: "mizar", depth: 0, label: "Mizar", proc: launcher });
  const windowProcs = processes.filter((p) => p.role === "webview" || p.role === "webkit").sort((a, b) => (b.private_kb ?? b.rss_kb) - (a.private_kb ?? a.rss_kb));
  for (const p of windowProcs) {
    const isPage = p === page;
    rows.push({ key: `p${p.pid}`, depth: 1, label: isPage ? `${windowProcessLabel(p)} (the main window)` : windowProcessLabel(p), proc: p, page: isPage });
  }
  for (const p of processes.filter((x) => x.role === "session-host")) rows.push({ key: `p${p.pid}`, depth: 1, label: "Session host", proc: p });

  const panes = new Map<string, ProfilerProc[]>();
  for (const p of processes.filter((x) => PANE_ROLES.includes(x.role))) {
    const k = paneKey(p);
    panes.set(k, [...(panes.get(k) ?? []), p]);
  }
  if (panes.size) {
    rows.push({ key: "panes", depth: 0, label: "Panes", proc: null });
    for (const [k, procs] of [...panes.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const name = procs.find((p) => p.name)?.name ?? k;
      rows.push({ key: `pane-${k}`, depth: 1, label: name, proc: null });
      for (const p of [...procs].sort((a, b) => (PANE_ORDER[a.role] ?? 3) - (PANE_ORDER[b.role] ?? 3))) {
        const label =
          p.role === "attach" ? "claude attach" : p.role === "background" ? "Claude Code background session" : p.role === "pty-host" ? "its pty host" : "claude";
        rows.push({ key: `p${p.pid}`, depth: 2, label, proc: p });
      }
    }
  }
  for (const p of processes.filter((x) => x.role === "daemon")) rows.push({ key: `p${p.pid}`, depth: 0, label: "Claude Code daemon", proc: p });
  return rows;
}

/** A process's CPU in % of a core between each pair of snapshots in the last `ms`, oldest first. */
export function cpuOfPid(history: Array<{ at: number; processes: ProfilerProc[] }>, pid: number, now: number, ms = 60_000): number[] {
  const out: number[] = [];
  for (let i = 1; i < history.length; i++) {
    const cur = history[i]!;
    if (cur.at <= now - ms) continue;
    const a = history[i - 1]!.processes.find((p) => p.pid === pid);
    const b = cur.processes.find((p) => p.pid === pid);
    const dt = cur.at - history[i - 1]!.at;
    if (!a || !b || dt <= 0 || b.cpu_ms < a.cpu_ms) continue;
    out.push(((b.cpu_ms - a.cpu_ms) / dt) * 100);
  }
  return out;
}

export interface MemoryPart {
  id: "js" | "blink" | "backing" | "other";
  label: string;
  kb: number;
}

/** The page's private bytes split by part: the JS heap, Blink's own heap, backing stores, the rest
 *  of the process. A part the engine does not report is left out (its bytes stay in "other"). */
export function memoryParts(m: PageMemory, pagePrivateKb: number | null): MemoryPart[] {
  const parts: MemoryPart[] = [];
  if (m.js_total_kb != null) parts.push({ id: "js", label: "JavaScript heap", kb: m.js_total_kb });
  if (m.embedder_kb != null) parts.push({ id: "blink", label: "DOM and Blink", kb: m.embedder_kb });
  if (m.backing_kb != null) parts.push({ id: "backing", label: "Buffers", kb: m.backing_kb });
  if (pagePrivateKb != null) {
    const known = parts.reduce((a, p) => a + p.kb, 0);
    parts.push({ id: "other", label: "Other (layers, code, the engine)", kb: Math.max(0, pagePrivateKb - known) });
  }
  return parts;
}
