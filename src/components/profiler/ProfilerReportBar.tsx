// B691.8: the profiler's report field - one line for his words (prefilled with the flag's "what" or
// the moment's time), Write report, and where it went. Nothing pops up: it opens under the tabs when
// he presses a Report button and closes when the report is written or he cancels.

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { profilerPageMemory, writeReport } from "@/lib/tauri";
import { prefillWords, profilerAttachment, profilerReportMarkdown, profilerReportStem, type ReportTrigger } from "@/lib/profiler-report";
import type { IpcFeedSummary } from "@/lib/profiler-ipc-feed";
import type { ProfilerData } from "./use-profiler-data";

export function ProfilerReportBar({ trigger, data, feed, onClose }: { trigger: ReportTrigger; data: ProfilerData; feed: IpcFeedSummary[]; onClose: () => void }) {
  const [words, setWords] = useState(() => prefillWords(trigger));
  const [state, setState] = useState<{ kind: "edit" } | { kind: "writing" } | { kind: "written"; file: string } | { kind: "failed"; why: string }>({ kind: "edit" });
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (state.kind === "writing") return;
    setState({ kind: "writing" });
    const now = Date.now();
    // the page's memory as it is (no collection: that is his own click in Processes)
    const pageMemory = await profilerPageMemory(false).catch(() => null);
    const inputs = { trigger, words, now, snapshot: data.snapshot, feed, flags: data.flags, pageMemory };
    try {
      const written = await writeReport({
        stem: profilerReportStem(trigger, words, now),
        markdown: profilerReportMarkdown(inputs),
        shots: [],
        attachment: JSON.stringify(profilerAttachment(inputs), null, 1),
      });
      setState({ kind: "written", file: written.md_path.split(/[\\/]/).pop() ?? written.md_path });
    } catch (err) {
      setState({ kind: "failed", why: String(err) });
    }
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  };

  if (state.kind === "written")
    return (
      <div className="lc-prof-reportbar" role="status" data-testid="profiler-report-written">
        <span>
          Written: <span className="lc-prof-mono">{state.file}</span> <span className="lc-prof-muted">· with its data beside it; the next session reads it first</span>
        </span>
        <button type="button" className="btn-ghost" onClick={onClose}>
          Close
        </button>
      </div>
    );
  return (
    <form className="lc-prof-reportbar" onSubmit={submit} data-testid="profiler-report-field">
      <label className="lc-prof-reportbar-label" htmlFor="lc-prof-report-words">
        Report
      </label>
      <input
        id="lc-prof-report-words"
        ref={input}
        className="lc-prof-reportbar-input"
        value={words}
        placeholder="What looked odd? (optional)"
        onChange={(e) => setWords(e.target.value)}
        onKeyDown={onKey}
        disabled={state.kind === "writing"}
        data-testid="profiler-report-words"
      />
      <button type="submit" className="lc-prof-report" disabled={state.kind === "writing"} data-testid="profiler-report-write">
        {state.kind === "writing" ? "Writing…" : "Write report"}
      </button>
      <button type="button" className="btn-ghost" onClick={onClose}>
        Cancel
      </button>
      {state.kind === "failed" && <span className="lc-prof-reportbar-error">Could not write it: {state.why}</span>}
    </form>
  );
}
