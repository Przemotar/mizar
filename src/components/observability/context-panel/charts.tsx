// The Context panel's charts: context per request, large and mini.
// B83: split out of `ContextPanel.tsx`.

import type { ReactElement } from "react";
import type { ContextLedger, LedgerRequest } from "@/lib/tauri";
import { isJump } from "@/lib/context-ledger";
import { k, signed, hms } from "./format";

export function BigChart({
  ledger,
  threshold,
  onlyJumps,
  pick,
  onPick,
}: {
  ledger: ContextLedger;
  threshold: number;
  onlyJumps: boolean;
  pick: Record<number, number>;
  onPick: (r: LedgerRequest) => void;
}) {
  const rows = ledger.requests;
  const W = 1150;
  const H = 150;
  const top = 18;
  const N = rows.length;
  const max = Math.max(1, ...rows.map((r) => r.total)) * 1.04;
  const bw = W / N;
  const y = (v: number) => top + (H - top) * (1 - v / max);
  const selected = new Set(Object.values(pick));
  const grid = [100_000, 200_000, 300_000, 400_000, 500_000, 600_000, 700_000, 800_000, 900_000].filter((v) => v < max);
  const marks: ReactElement[] = [];
  let last = -99;
  rows.forEach((r, i) => {
    if (i > 0 && (i === 1 || rows[i - 1]!.turn !== r.turn)) {
      const x = i * bw;
      marks.push(<line key={`t${i}`} x1={x} x2={x} y1={top - 4} y2={H} stroke="var(--border-strong)" strokeDasharray="2 3" />);
      if (x - last > 22) {
        marks.push(
          <text key={`tl${i}`} x={x + 2} y={top - 6} fontSize={11} fill="var(--fg-muted)">
            T{r.turn}
          </text>,
        );
        last = x;
      }
    }
  });
  const placed: Array<[number, number]> = [];
  const labels = rows
    .filter((r) => isJump(r, threshold))
    .sort((a, b) => b.delta - a.delta)
    .flatMap((r) => {
      const x = r.idx * bw + bw / 2;
      const yy = y(r.total) - 3;
      if (placed.some(([px, py]) => Math.abs(px - x) < 34 && Math.abs(py - yy) < 12)) return [];
      placed.push([x, yy]);
      return [
        <text key={`j${r.idx}`} x={x} y={yy} fontSize={11} textAnchor="middle" fill="var(--fg-danger)" fontWeight={600} pointerEvents="none">
          +{k(r.delta)}
        </text>,
      ];
    });
  return (
    <div className="lc-ctx-bigc" data-testid="context-big-chart">
      <p className="lc-ctx-sec">
        Context per API request{" "}
        <span className="lc-ctx-note">
          pale = from cache, ink = new, red = a jump of {k(threshold)} or more; T = your turn; click a bar = open that turn and request
        </span>
      </p>
      <svg viewBox={`0 0 ${W} ${H + 16}`} width="100%" style={{ display: "block" }}>
        {grid.map((v) => (
          <g key={v}>
            <line x1={0} x2={W} y1={y(v)} y2={y(v)} stroke="var(--border)" />
            <text x={2} y={y(v) - 2} fontSize={11} fill="var(--fg-muted)">
              {k(v)}
            </text>
          </g>
        ))}
        {marks}
        {rows.map((r, i) => {
          const x = i * bw;
          const jump = isJump(r, threshold);
          const w = Math.max(1, bw - 1);
          const yc = y(Math.min(r.cache_read, r.total));
          const yt = y(r.total);
          return (
            <g
              key={r.idx}
              data-testid="context-big-bar"
              data-idx={r.idx}
              style={{ cursor: "pointer" }}
              opacity={onlyJumps && !jump && i > 0 ? 0.35 : 1}
              onClick={() => onPick(r)}
            >
              <title>{`#${r.idx} · ${hms(r.ts_ms)} · turn ${r.turn} · total ${r.total.toLocaleString("en-US")} · delta ${signed(r.delta)} (measured)`}</title>
              <rect x={x - 1} y={top} width={bw + 2} height={H - top} fill={selected.has(r.idx) ? "var(--bg-active)" : "transparent"} />
              <rect x={x} y={yc} width={w} height={Math.max(0, H - yc)} fill="var(--border-strong)" />
              <rect x={x} y={yt} width={w} height={Math.max(1, yc - yt)} // audit pick 3 (2026-11-20): amber means "needs you" only; new tokens are ink
              fill={i === 0 ? "var(--fg-primary)" : jump ? "var(--fg-danger)" : "var(--fg-secondary)"} />
            </g>
          );
        })}
        {labels}
        <text x={0} y={H + 13} fontSize={11} fill="var(--fg-muted)">
          #0 {hms(rows[0]!.ts_ms)}
        </text>
        <text x={W} y={H + 13} fontSize={11} fill="var(--fg-muted)" textAnchor="end">
          #{N - 1} {hms(rows[N - 1]!.ts_ms)}
        </text>
      </svg>
    </div>
  );
}

export function MiniChart({
  reqs,
  wide,
  threshold,
  onlyJumps,
  picked,
  onPick,
}: {
  reqs: LedgerRequest[];
  wide: boolean;
  threshold: number;
  onlyJumps: boolean;
  picked: number | undefined;
  onPick: (idx: number) => void;
}) {
  const W = wide ? 560 : 300;
  const H = 48;
  const n = reqs.length;
  const bw = Math.min(18, W / n);
  const max = Math.max(threshold, ...reqs.map((r) => r.delta));
  const lineY = H - ((H - 4) * threshold) / max;
  return (
    // L004 finding 3: the svg was exactly as wide as its bars, so with two requests the caption below
    // them ("2 requests · line = 5k") was cut after a few characters. It is as wide as the caption.
    <svg width={Math.max(bw * n, 180)} height={H + 15} style={{ display: "block", maxWidth: "100%" }} data-testid="context-mini-chart">
      {reqs.map((r, i) => {
        const h = Math.max(1, ((H - 4) * Math.max(0, r.delta)) / max);
        const jump = isJump(r, threshold);
        const sel = picked === r.idx;
        return (
          <g key={r.idx} data-testid="context-mini-bar" data-idx={r.idx} style={{ cursor: "pointer" }} onClick={() => onPick(r.idx)}>
            <title>{`#${r.idx} · ${hms(r.ts_ms)} · delta ${signed(r.delta)} (measured)${r.items[0] ? ` · ${r.items[0].label}` : ""}`}</title>
            <rect x={i * bw} y={0} width={bw} height={H} fill={sel ? "var(--bg-active)" : "transparent"} />
            <rect
              x={i * bw + 1}
              y={H - h}
              width={Math.max(1, bw - 2)}
              height={h}
              fill={jump ? "var(--fg-danger)" : "var(--fg-secondary)"}
              opacity={onlyJumps && !jump ? 0.3 : sel || picked === undefined ? 1 : 0.6}
            />
          </g>
        );
      })}
      <line x1={0} x2={bw * n} y1={lineY} y2={lineY} stroke="var(--fg-danger)" strokeDasharray="2 3" opacity={0.6} />
      <text x={0} y={H + 12} fontSize={11} fill="var(--fg-muted)">
        {n === 1 ? "1 request" : `${n} requests`} · line = {k(threshold)}
      </text>
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Turns
// ---------------------------------------------------------------------------
