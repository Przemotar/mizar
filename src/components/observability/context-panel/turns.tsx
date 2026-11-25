// The Context panel's turns: the list, one turn's detail, and the item rows they share.
// B83: split out of `ContextPanel.tsx`.

import type { ContextLedger, LedgerItem, LedgerRequest, LedgerTurn } from "@/lib/tauri";
import { explainedPct, isJump, turnRequests, turnTopItems } from "@/lib/context-ledger";
import { KIND, BASIS_NOTE, k, hms, Meas, Est, KindIcon, Label, type Opener, InlineText } from "./format";
import { MiniChart } from "./charts";

export function ItemRows({
  items,
  keyPrefix,
  limit,
  wide,
  threshold,
  openRecord,
  inline,
}: {
  items: LedgerItem[];
  keyPrefix: string;
  limit?: number;
  wide: boolean;
  threshold: number;
  openRecord: Opener;
  inline: Record<string, string>;
}) {
  const list = limit ? items.slice(0, limit) : items;
  const max = Math.max(1, ...list.map((i) => i.est_tokens));
  return (
    <div className="lc-ctx-items">
      {list.map((it, i) => {
        const key = `${keyPrefix}-${i}`;
        const name = KIND[it.kind]?.[0] ?? it.kind;
        const canOpen = Boolean(it.record_uuid);
        return (
          <div key={key}>
            <button
              type="button"
              data-testid="context-item"
              data-kind={it.kind}
              className={`lc-ctx-it${it.est_tokens >= threshold ? " big" : ""}`}
              disabled={!canOpen}
              title={`${name} · ${it.chars.toLocaleString("en-US")} chars · ${BASIS_NOTE[it.basis]}${canOpen ? "\nClick to read what entered" : ""}`}
              onClick={() => openRecord(key, it.label, it.record_uuid)}
            >
              <KindIcon kind={it.kind} />
              <Label item={it} />
              {wide && (
                <span className="lc-ctx-bar">
                  <i style={{ width: `${(100 * it.est_tokens) / max}%` }} />
                </span>
              )}
              <span className="lc-ctx-tk">
                <Est n={it.est_tokens} title={BASIS_NOTE[it.basis]} />
              </span>
            </button>
            <InlineText text={inline[key]} />
          </div>
        );
      })}
      {limit !== undefined && items.length > limit && (
        <div className="lc-ctx-note">+ {items.length - limit} smaller items</div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Session start
// ---------------------------------------------------------------------------

export function TurnList({
  ledger,
  wide,
  threshold,
  onlyJumps,
  open,
  pick,
  onToggle,
  onPick,
  onClearPick,
  openRecord,
  inline,
}: {
  ledger: ContextLedger;
  wide: boolean;
  threshold: number;
  onlyJumps: boolean;
  open: Set<number>;
  pick: Record<number, number>;
  onToggle: (t: number) => void;
  onPick: (t: number, idx: number) => void;
  onClearPick: (t: number) => void;
  openRecord: Opener;
  inline: Record<string, string>;
}) {
  const maxDelta = Math.max(1, ...ledger.turns.map((t) => t.delta));
  const withReqs = ledger.turns.map((t) => ({ t, reqs: turnRequests(ledger, t.turn) }));
  const list = onlyJumps ? withReqs.filter(({ reqs }) => reqs.some((r) => isJump(r, threshold))) : withReqs;
  const cols = wide ? "40px minmax(0,1fr) 60px 200px 80px 70px" : "26px minmax(0,1fr) 54px";
  return (
    <div data-testid="context-turns">
      <div className="lc-ctx-trow th" style={{ gridTemplateColumns: cols }}>
        <span>{wide ? "turn" : "#"}</span>
        <span>Your message</span>
        {wide ? (
          <>
            <span className="r">requests</span>
            <span>context growth in the turn</span>
            <span className="r">Δ</span>
            <span className="r">at end</span>
          </>
        ) : (
          <span className="r">Δ</span>
        )}
      </div>
      {list.length === 0 && (
        <div className="lc-ctx-empty">{onlyJumps ? `No turn has a request above ${k(threshold)}.` : "No turn has finished a request yet."}</div>
      )}
      {list.map(({ t, reqs }) => {
        const isOpen = open.has(t.turn);
        const jumps = reqs.filter((r) => isJump(r, threshold)).length;
        return (
          <div key={t.turn} data-turn={t.turn}>
            <button
              type="button"
              data-testid="context-turn"
              aria-expanded={isOpen}
              className={`lc-ctx-trow${jumps ? " big" : ""}${isOpen ? " open" : ""}`}
              style={{ gridTemplateColumns: cols }}
              onClick={() => onToggle(t.turn)}
            >
              <span className="lc-ctx-dim">
                {t.turn}
                {t.queued && <sup title="typed while Claude was working">q</sup>}
              </span>
              <span className="lc-ctx-lb">
                {t.first_words || "(no text)"}
                {jumps > 0 && wide && (
                  <span className="lc-ctx-jn" title={`requests above ${k(threshold)}`}>
                    {" "}
                    {jumps}x jump
                  </span>
                )}
              </span>
              {wide ? (
                <>
                  <span className="r lc-ctx-dim">{t.requests}</span>
                  <span className="lc-ctx-tb">
                    <i style={{ width: `${(100 * Math.max(0, t.delta)) / maxDelta}%` }} />
                  </span>
                  <span className="r dc">
                    <Meas n={t.delta} sign />
                  </span>
                  <span className="r">
                    <Meas n={t.end_total} />
                  </span>
                </>
              ) : (
                <span className="r dc">
                  <Meas n={t.delta} sign />
                </span>
              )}
            </button>
            {isOpen && (
              <TurnDetail
                ledger={ledger}
                turn={t}
                reqs={reqs}
                wide={wide}
                threshold={threshold}
                onlyJumps={onlyJumps}
                picked={pick[t.turn]}
                onPick={(idx) => onPick(t.turn, idx)}
                onClearPick={() => onClearPick(t.turn)}
                openRecord={openRecord}
                inline={inline}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

function TurnDetail({
  ledger,
  turn,
  reqs,
  wide,
  threshold,
  onlyJumps,
  picked,
  onPick,
  onClearPick,
  openRecord,
  inline,
}: {
  ledger: ContextLedger;
  turn: LedgerTurn;
  reqs: LedgerRequest[];
  wide: boolean;
  threshold: number;
  onlyJumps: boolean;
  picked: number | undefined;
  onPick: (idx: number) => void;
  onClearPick: () => void;
  openRecord: Opener;
  inline: Record<string, string>;
}) {
  const r = picked !== undefined ? ledger.requests[picked] : undefined;
  const first = reqs[0];
  const last = reqs[reqs.length - 1];
  if (!first || !last) return null;
  const pct = r ? explainedPct(r) : null;
  return (
    <div className="lc-ctx-texp" data-testid="context-turn-detail">
      <div className="lc-ctx-legend">
        <span>
          {reqs.length === 1 ? "1 request" : `${reqs.length} requests`} · #{first.idx}-#{last.idx}
        </span>
        <span>
          {hms(first.ts_ms)}-{hms(last.ts_ms)}
        </span>
        <span>
          Δ <Meas n={turn.delta} sign />
        </span>
      </div>
      <MiniChart reqs={reqs} wide={wide} threshold={threshold} onlyJumps={onlyJumps} picked={picked} onPick={onPick} />
      {r ? (
        <>
          <p className="lc-ctx-sec" data-testid="context-request-title">
            Request #{r.idx} · {hms(r.ts_ms)} · Δ <Meas n={r.delta} sign /> · what entered{" "}
            <button type="button" className="lc-ctx-link" onClick={onClearPick}>
              (whole turn)
            </button>
          </p>
          <ItemRows
            items={r.items}
            keyPrefix={`r${r.idx}`}
            limit={wide ? 12 : 8}
            wide={wide}
            threshold={threshold}
            openRecord={openRecord}
            inline={inline}
          />
          <div className="lc-ctx-note" data-testid="context-explained">
            Δ measured <Meas n={r.delta} sign /> · items explain <Est n={r.explained} /> ({pct === null ? "n/a" : `${pct}%`}) · the rest is
            estimate error (about ±25 % per item)
          </div>
        </>
      ) : (
        <>
          <p className="lc-ctx-sec">Heaviest in this turn (click a bar = one request)</p>
          <ItemRows
            items={turnTopItems(ledger, turn.turn)}
            keyPrefix={`t${turn.turn}`}
            limit={wide ? 10 : 6}
            wide={wide}
            threshold={threshold}
            openRecord={openRecord}
            inline={inline}
          />
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Heaviest
// ---------------------------------------------------------------------------
