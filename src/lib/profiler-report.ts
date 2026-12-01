// B691.8 (SPEC § Report): a report from the profiler - on a flag, on a moment of the Timeline, or
// "Report something odd…" - written through the app's one report path (write_report) as
// `reports/<stamp>-profiler-<what>.md` with `<same stem>.json` beside it: the recorder's last 10
// minutes, the process tree, the page's memory by part, the flags, the IPC table around the moment
// and the live feed. The next session lists it as a new report (CLAUDE.md, session start step 1).
// Pure: the window gathers the inputs, this shapes them.

import type { FlightLine, PageMemory, ProfilerProc, ProfilerSnapshot } from "@/lib/tauri";
import type { IpcFeedSummary } from "@/lib/profiler-ipc-feed";
import type { Flag } from "@/lib/profiler-flags";
import { momentTable, type MomentRow } from "@/lib/profiler-timeline";
import { redactSecrets, reportSlug, reportTimestamp } from "@/lib/report";
import { formatKb } from "@/lib/format-bytes";

export type ReportTrigger = { kind: "flag"; flag: Flag } | { kind: "moment"; at: number } | { kind: "odd" };

/** The IPC table's reach around a flag or a moment; "something odd" takes the last minute. */
export const AROUND_MS = 2000;
export const ODD_WINDOW_MS = 60_000;

export interface ProfilerReportInputs {
  trigger: ReportTrigger;
  words: string;
  now: number;
  snapshot: ProfilerSnapshot | null;
  feed: IpcFeedSummary[];
  flags: Flag[];
  pageMemory: PageMemory | null;
}

/** The field's first words: the flag's own "what", the moment's time, or nothing. */
export function prefillWords(t: ReportTrigger): string {
  if (t.kind === "flag") return t.flag.what;
  if (t.kind === "moment") return `the moment ${new Date(t.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })} on the Timeline`;
  return "";
}

/** `<YYYY-MM-DD-HHMM>-profiler-<what>`: a flag's kind, "moment", or his first words. */
export function profilerReportStem(t: ReportTrigger, words: string, now: number): string {
  const what = t.kind === "flag" ? t.flag.kind : t.kind === "moment" ? "moment" : reportSlug(words.trim() || "something odd");
  return `${reportTimestamp(new Date(now))}-profiler-${what}`;
}

/** The moment the report is about and the IPC table around it. */
export function reportIpc(x: ProfilerReportInputs): { around: number; half_ms: number; commands: MomentRow[] } {
  const around = x.trigger.kind === "flag" ? x.trigger.flag.lastAt : x.trigger.kind === "moment" ? x.trigger.at : x.now - ODD_WINDOW_MS / 2;
  const half = x.trigger.kind === "odd" ? ODD_WINDOW_MS / 2 : AROUND_MS;
  return { around, half_ms: half, commands: momentTable(x.feed, around, half) };
}

const iso = (t: number) => new Date(t).toISOString();

/** The JSON beside the report. */
export function profilerAttachment(x: ProfilerReportInputs) {
  const ipc = reportIpc(x);
  return {
    format: 1,
    kind: "mizar-profiler-report",
    made_at: iso(x.now),
    trigger:
      x.trigger.kind === "flag"
        ? { kind: "flag", at: iso(x.trigger.flag.lastAt), flag: x.trigger.flag }
        : x.trigger.kind === "moment"
          ? { kind: "moment", at: iso(x.trigger.at) }
          : { kind: "odd", at: iso(x.now) },
    words: redactSecrets(x.words.trim()),
    recorder: {
      compiled_in: x.snapshot?.recorder ?? false,
      minutes: x.snapshot?.ring_minutes ?? 0,
      lines: (x.snapshot?.ring ?? []) as FlightLine[],
    },
    processes: (x.snapshot?.processes ?? []) as ProfilerProc[],
    native_windows: x.snapshot?.native_windows ?? null,
    page_memory: x.pageMemory,
    flags: x.flags,
    ipc: { around: iso(ipc.around), half_s: ipc.half_ms / 1000, commands: ipc.commands },
    ipc_feed: x.feed,
  };
}


/** The report's markdown: what it is about, his words, the flags, the heaviest processes, the IPC
 *  table; the data in full is the JSON beside it. */
export function profilerReportMarkdown(x: ProfilerReportInputs): string {
  const ipc = reportIpc(x);
  const words = redactSecrets(x.words.trim());
  const about =
    x.trigger.kind === "flag"
      ? `the profiler's flag "${x.trigger.flag.what}" (${x.trigger.flag.severity}${x.trigger.flag.count > 1 ? `, ${x.trigger.flag.count} times` : ""})`
      : x.trigger.kind === "moment"
        ? `a moment he picked on the Timeline (${iso(x.trigger.at)})`
        : "something he found odd (Report something odd…)";
  const lines = [
    `# Profiler report: ${words || about}`,
    "",
    `- **Made**: ${iso(x.now)}`,
    `- **About**: ${about}`,
    `- **His words**: ${words || "(none)"}`,
    `- **Data**: the recorder's last ${x.snapshot?.ring_minutes ?? 0} minutes (${x.snapshot?.ring.length ?? 0} lines${x.snapshot?.recorder ? "" : "; not compiled into this build"}), ${x.snapshot?.processes.length ?? 0} processes, ${x.flags.length} flags, the IPC feed - in the JSON beside this file`,
  ];
  if (x.trigger.kind === "flag") {
    const f = x.trigger.flag;
    lines.push("", "## The flag", "", `- ${f.what}`, ...(f.where ? [`- Where: ${f.where}`] : []), `- Why it matters: ${f.why}`, `- First ${iso(f.at)}, last ${iso(f.lastAt)}`);
  }
  if (x.flags.length) {
    lines.push("", "## Flags in this run of the profiler", "");
    for (const f of x.flags) lines.push(`- ${iso(f.lastAt)} · ${f.severity} · ${f.what}${f.count > 1 ? ` (x${f.count})` : ""}`);
  }
  const heavy = [...(x.snapshot?.processes ?? [])].sort((a, b) => (b.private_kb ?? b.rss_kb) - (a.private_kb ?? a.rss_kb)).slice(0, 8);
  if (heavy.length) {
    lines.push("", "## The heaviest processes", "", "| Process | Role | Memory |", "|---|---|---|");
    for (const p of heavy) lines.push(`| ${p.label} | ${p.role} | ${formatKb((p.private_kb ?? p.rss_kb) * 1024)} |`);
  }
  if (x.pageMemory?.supported) {
    const m = x.pageMemory;
    lines.push("", "## The page's memory", "", `JS heap ${m.js_used_kb != null ? formatKb(m.js_used_kb * 1024) : "-"} used of ${m.js_total_kb != null ? formatKb(m.js_total_kb * 1024) : "-"}; Blink ${m.embedder_kb != null ? formatKb(m.embedder_kb * 1024) : "-"}; ${m.nodes ?? "-"} DOM nodes, ${m.listeners ?? "-"} listeners.`);
  }
  lines.push("", `## IPC around ${iso(ipc.around)} (±${ipc.half_ms / 1000} s)`, "");
  if (ipc.commands.length) {
    lines.push("| Command | calls/s | p50 ms | p95 ms | max ms |", "|---|---|---|---|---|");
    // a command's name may hold "|" (plugin:event|emit): escaped, or it would split the row
    for (const r of ipc.commands) lines.push(`| ${r.cmd.replace(/\|/g, "\\|")} | ${r.perSec} | ${r.p50} | ${r.p95} | ${r.max} |`);
  } else lines.push("No IPC calls were seen in that window (the live feed starts when the profiler opens).");
  return `${lines.join("\n")}\n`;
}
