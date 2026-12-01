// T1847 - how the Report action reaches the pane it reports on. The same window-event pattern the
// pane's export and jump actions use (the pane owns its conversation, nothing global holds it):
//   * `lc-open-report` {tabId}: the report button (left panel) or Ctrl+Alt+R asks the dialog host
//     to open, for the pane last pressed in (B59) or else the active one; tabId null = no pane,
//     the report is launcher-wide.
//   * `lc-report-context` {tabId, facts}: the host asks the pane for what only the pane knows; the
//     pane's responder fills `facts` in synchronously (dispatchEvent runs listeners inline).

import { useEffect, useRef } from "react";
import { useTabsStore } from "@/stores/tabsStore";
import type { ViewStall } from "@/lib/view-health-rules";

export const REPORT_OPEN_EVENT = "lc-open-report";
export const REPORT_CONTEXT_EVENT = "lc-report-context";

export interface PaneReportFacts {
  lastUser: string | null;
  lastAssistant: string | null;
  model: string | null;
  effort: string | null;
}

interface ContextRequest {
  tabId: string;
  facts: PaneReportFacts | null;
}

/**
 * B59 (owner report 2026-10-05 16:07): the report named the pane below the one he was working in.
 * The "active" pane moves only when a pane is opened or picked (mini-map, palette, a terminal tile),
 * never on a click inside it, so it was simply the last one opened. The report now follows the pane
 * he last pressed a pointer in; the active pane stays the fallback.
 */
let lastPressedTabId: string | null = null;

/** Called by a pane on any pointer press inside it. */
export function notePaneInteraction(tabId: string): void {
  lastPressedTabId = tabId;
}

/** The pane a report is about: the last one pressed in, while it is still open; else `activeTabId`. */
export function reportTargetTabId(openTabIds: string[], activeTabId: string | null): string | null {
  return lastPressedTabId && openTabIds.includes(lastPressedTabId) ? lastPressedTabId : activeTabId;
}

/** The report button, Ctrl+Alt+R and the palette: a report about the pane he was working in. */
export function openReportForCurrentPane(): void {
  const s = useTabsStore.getState();
  openReport(reportTargetTabId(s.tabs.map((t) => t.tabId), s.activeTabId));
}

/** `words`: B609, the dialog opens with these words when it holds none of his own. `stall`: B742,
 *  the report is about this freeze; the dialog and the file say it by themselves. */
export function openReport(tabId: string | null, words?: string, stall?: ViewStall): void {
  window.dispatchEvent(new CustomEvent(REPORT_OPEN_EVENT, { detail: { tabId, words, stall } }));
}

/** Ask the pane `tabId` for its facts; null when no pane answers (e.g. a terminal tile). */
export function requestPaneReportFacts(tabId: string): PaneReportFacts | null {
  const detail: ContextRequest = { tabId, facts: null };
  window.dispatchEvent(new CustomEvent(REPORT_CONTEXT_EVENT, { detail }));
  return detail.facts;
}

/** Mounted by a pane: answers context requests for its own tab with the CURRENT facts. */
export function useReportFactsResponder(tabId: string, getFacts: () => PaneReportFacts): void {
  const latest = useRef(getFacts);
  useEffect(() => {
    latest.current = getFacts;
  });
  useEffect(() => {
    const onRequest = (e: Event) => {
      const d = (e as CustomEvent<ContextRequest>).detail;
      if (d && d.tabId === tabId && d.facts === null) d.facts = latest.current();
    };
    window.addEventListener(REPORT_CONTEXT_EVENT, onRequest);
    return () => window.removeEventListener(REPORT_CONTEXT_EVENT, onRequest);
  }, [tabId]);
}
