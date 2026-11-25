// T1838 SPEC v2 (owner s853 13:19, mockup `results/taste-variants/launcher-s853-context/D.html`) -
// the session's Context side panel:
//   - a startup strip (what the session carried before the first word; click = the breakdown with
//     CLAUDE.md files, attachments, the system prompt and the tool schemas);
//   - Turns (default): one row per owner turn with its measured context delta; expand = a mini chart
//     of the turn's API requests and its heaviest items; a bar = that request's "what entered" list
//     with "delta measured +X, items explain ~Y (Z %)";
//   - Heaviest: session-wide item x estimated tokens x loads, re-reads flagged;
//   - a jump filter ("jumps > N k") and an Expand button: the panel takes the pane's full width and
//     shows the per-request chart above the turn list (click a bar = open that turn and request).
//
// Numbers: plain = measured (API usage); "~" = estimated (characters / this session's
// chars-per-token, calibrated on its measured deltas; own output = the measured output_tokens split by
// share; images = w x h / 750). Data: `getContextLedger` (src-tauri/src/context_ledger.rs).
//
// B83: its parts live in context-panel/ (format, data, start, charts, turns, heavy); this file
// holds the panel and its ledger view. It was 1057 lines.

import "./context-panel.css";

import { Maximize2, Minimize2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useConversationStyleStore } from "@/stores/conversationStyleStore";
import type { ContextLedger, LedgerRequest } from "@/lib/tauri";
import { DEFAULT_JUMP_TOKENS, isJump, turnRequests } from "@/lib/context-ledger";
import { useLedger, useOpener } from "./context-panel/data";
import { StartStrip, StartDetail } from "./context-panel/start";
import { BigChart } from "./context-panel/charts";
import { TurnList } from "./context-panel/turns";
import { HeavyList } from "./context-panel/heavy";
import { RequestsView } from "./context-panel/requests";

/** B388: `repoWide` - the Repo panel's full-size view widens the same stack; the Context panel then
 *  reads as widened too, and its Collapse narrows the stack (`onCollapseStack`). */
export function ContextPanel({
  sessionId,
  repoWide = false,
  onCollapseStack,
}: {
  sessionId: string | undefined;
  repoWide?: boolean;
  onCollapseStack?: () => void;
}) {
  const tab = useConversationStyleStore((s) => s.contextTab);
  const setTab = useConversationStyleStore((s) => s.setContextTab);
  const ownWide = useConversationStyleStore((s) => Boolean(sessionId && s.contextExpanded[sessionId]));
  const expanded = ownWide || repoWide;
  const { ledger, error, hasDir } = useLedger(sessionId);
  const [threshold, setThreshold] = useState(DEFAULT_JUMP_TOKENS);
  const [onlyJumps, setOnlyJumps] = useState(false);
  const jumpTurns = useMemo(
    () => (ledger ? ledger.turns.filter((t) => turnRequests(ledger, t.turn).some((r) => isJump(r, threshold))).length : 0),
    [ledger, threshold],
  );
  return (
    <div
      className={`lc-side-body lc-ctx${expanded ? " is-wide" : ""}`}
      data-testid="context-panel"
      data-expanded={expanded ? "true" : "false"}
    >
      <div className="lc-ctx-head">
        <div className="lc-seg" role="group" aria-label="Context view">
          {(
            [
              ["turns", "Turns"],
              ["heavy", "Heaviest"],
              ["requests", "Requests"],
            ] as const
          ).map(([id, label]) => (
            <button key={id} type="button" data-testid={`context-tab-${id}`} aria-pressed={tab === id} onClick={() => setTab(id)}>
              {label}
            </button>
          ))}
        </div>
        <span style={{ flex: 1 }} />
        {sessionId && (
          <button
            type="button"
            className="lc-ctx-btn"
            data-testid="context-expand"
            aria-pressed={expanded}
            title={expanded ? "Collapse to the side panel" : "Expand to the pane's full width, with the per-request chart"}
            onClick={() => {
              if (expanded) {
                useConversationStyleStore.getState().setContextExpanded(sessionId, false);
                onCollapseStack?.();
              } else {
                useConversationStyleStore.getState().setContextExpanded(sessionId, true);
              }
            }}
          >
            {expanded ? <Minimize2 size={13} aria-hidden /> : <Maximize2 size={13} aria-hidden />}
            {expanded ? "Collapse" : "Expand"}
          </button>
        )}
      </div>
      {tab !== "requests" && <div className="lc-ctx-tools">
        <label title="Show only the turns with a request above the threshold; the chart dims the rest">
          <input type="checkbox" data-testid="context-jump-only" checked={onlyJumps} onChange={(e) => setOnlyJumps(e.target.checked)} />
          jumps &gt;
          <input
            type="number"
            min={1}
            max={50}
            data-testid="context-jump-threshold"
            value={threshold / 1000}
            onChange={(e) => setThreshold(Math.max(1, Number(e.target.value) || 1) * 1000)}
          />
          k <span className="lc-ctx-dim">({jumpTurns === 1 ? "1 turn" : `${jumpTurns} turns`})</span>
        </label>
      </div>}
      {!sessionId || !hasDir ? (
        <div className="lc-ctx-empty">No session in this pane.</div>
      ) : tab === "requests" ? (
        // B209: what Claude Code sent, from its request records (needs no ledger)
        <RequestsView sessionId={sessionId} charsPerToken={ledger?.calibration.chars_per_token ?? 4} />
      ) : !ledger ? (
        <div className="lc-ctx-empty">{error ? `The transcript could not be read: ${error}` : "Reading the transcript…"}</div>
      ) : ledger.requests.length === 0 ? (
        <div className="lc-ctx-empty">Nothing recorded for this session yet. The panel fills from the transcript as the session runs.</div>
      ) : (
        <LedgerView
          sessionId={sessionId}
          ledger={ledger}
          tab={tab}
          wide={expanded}
          threshold={threshold}
          onlyJumps={onlyJumps}
          clearOnlyJumps={() => setOnlyJumps(false)}
        />
      )}
    </div>
  );
}

function LedgerView({
  sessionId,
  ledger,
  tab,
  wide,
  threshold,
  onlyJumps,
  clearOnlyJumps,
}: {
  sessionId: string;
  ledger: ContextLedger;
  tab: "turns" | "heavy" | "requests";
  wide: boolean;
  threshold: number;
  onlyJumps: boolean;
  clearOnlyJumps: () => void;
}) {
  const lastTurn = ledger.turns[ledger.turns.length - 1]?.turn;
  const [open, setOpen] = useState<Set<number>>(() => new Set(lastTurn !== undefined ? [lastTurn] : []));
  const [pick, setPick] = useState<Record<number, number>>({});
  const [startOpen, setStartOpen] = useState(false);
  const [scrollTo, setScrollTo] = useState<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const { open: openRecord, inline } = useOpener(sessionId);

  useEffect(() => {
    if (scrollTo === null) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-turn="${scrollTo}"]`);
    el?.scrollIntoView?.({ block: "nearest" });
    setScrollTo(null);
  }, [scrollTo]);

  const toggleTurn = (t: number) =>
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(t)) n.delete(t);
      else n.add(t);
      return n;
    });
  const pickRequest = (r: LedgerRequest) => {
    if (r.idx === 0) {
      setStartOpen(true);
      return;
    }
    setOpen((s) => new Set(s).add(r.turn));
    setPick((p) => ({ ...p, [r.turn]: r.idx }));
    if (onlyJumps && !turnRequests(ledger, r.turn).some((q) => isJump(q, threshold))) clearOnlyJumps();
    setScrollTo(r.turn);
  };

  const cal = ledger.calibration;
  return (
    <>
      <StartStrip ledger={ledger} open={startOpen} onToggle={() => setStartOpen((v) => !v)} />
      {startOpen && <StartDetail ledger={ledger} wide={wide} threshold={threshold} openRecord={openRecord} inline={inline} />}
      {wide && tab === "turns" && <BigChart ledger={ledger} threshold={threshold} onlyJumps={onlyJumps} pick={pick} onPick={pickRequest} />}
      <div ref={listRef} className="lc-ctx-list">
        {tab === "turns" ? (
          <TurnList
            ledger={ledger}
            wide={wide}
            threshold={threshold}
            onlyJumps={onlyJumps}
            open={open}
            pick={pick}
            onToggle={toggleTurn}
            onPick={(t, idx) => setPick((p) => ({ ...p, [t]: idx }))}
            onClearPick={(t) =>
              setPick((p) => {
                const n = { ...p };
                delete n[t];
                return n;
              })
            }
            openRecord={openRecord}
            inline={inline}
          />
        ) : (
          <HeavyList ledger={ledger} wide={wide} threshold={threshold} openRecord={openRecord} inline={inline} />
        )}
      </div>
      <div className="lc-ctx-foot" data-testid="context-legend">
        Plain = measured (API usage). ~ = estimated: characters / {cal.chars_per_token.toFixed(2)}
        {cal.calibrated
          ? `, calibrated on this session's ${cal.n} measured request deltas (about ±25 % per item)`
          : ` (not calibrated yet: ${cal.n} usable request deltas so far)`}
        ; own output = the measured output tokens split by share.
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Items
// ---------------------------------------------------------------------------
