// B417 review: Resume on a pane whose session went on elsewhere goes through the same liveness gate
// as every other resume (T1823, the owner's ruling: never a silent takeover). The other program may
// run Claude Code in its background (the spawn then attaches, B49) or in a live session host (the
// spawn attaches, T1819): those resume at once. A plain live `claude` process - or a probe that could
// not look - asks first, since a second writer on the same transcript is exactly what T1823 forbids.
import type { SessionLiveness } from "@/lib/tauri";
import { probeFailedVerdict, resumeGate, resumeRiskMessage } from "@/lib/resume-gate";

export interface ResumeEndedOutsideDeps {
  /** the session to resume */
  uuid: string;
  /** the ended pane itself - it still names the session, and is not "a tab that already runs it" */
  selfTabId: string;
  probe: (uuid: string) => Promise<SessionLiveness>;
  /** the open tabs: id and the session each runs */
  tabs: () => Array<{ tabId: string; sessionId: string | null }>;
  /** the risk confirm; true = resume anyway */
  confirm: (message: string) => Promise<boolean>;
  focus: (tabId: string) => void;
  resume: () => Promise<void> | void;
}

export type ResumeEndedOutsideResult = "resumed" | "focused" | "cancelled";

export async function resumeEndedOutside(d: ResumeEndedOutsideDeps): Promise<ResumeEndedOutsideResult> {
  let verdict: SessionLiveness;
  try {
    verdict = await d.probe(d.uuid);
  } catch (e) {
    verdict = probeFailedVerdict(e);
  }
  const ownTabId = d.tabs().find((t) => t.tabId !== d.selfTabId && t.sessionId === d.uuid)?.tabId ?? null;
  const gate = resumeGate(verdict, ownTabId);
  if (gate.action === "focus") {
    d.focus(gate.tabId);
    return "focused";
  }
  if (gate.action === "ask" && !(await d.confirm(resumeRiskMessage(gate.verdict)))) return "cancelled";
  await d.resume();
  return "resumed";
}
