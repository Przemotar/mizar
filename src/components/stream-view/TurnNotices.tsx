// T1825: the warning rows under the spinner (no transcript, a turn that went quiet, an injected
// answer claude did not react to), moved out of StreamView.tsx unchanged. When each one shows
// is still StreamView's decision.

import { SquareTerminal, TriangleAlert } from "lucide-react";

/** s698 T1415: the rich view is blind (no transcript is being written). */
export function TranscriptBlindBanner() {
  return (
    <div
      style={{
        margin: "6px 0",
        padding: "8px 12px",
        borderRadius: 6,
        border: "1px solid color-mix(in oklch, var(--accent-hover) 45%, var(--border))",
        background: "color-mix(in oklch, var(--accent-hover) 10%, transparent)",
        fontSize: 12,
        color: "var(--fg-secondary)",
        display: "flex",
        alignItems: "center",
        gap: 10,
      }}
      data-testid="transcript-blind-banner"
    >
      <span style={{ flex: 1 }}>
        <TriangleAlert size={13} aria-hidden style={{ verticalAlign: "-2px", marginRight: 4 }} />No transcript is being written for this session (known launcher-PTY defect,
        T1415) — the rich view cannot render replies. The terminal preview below shows
        the live session; replies ARE flowing there.
      </span>
    </div>
  );
}

/** T607: a turn in progress with no stream event for a long time. */
export function StuckTurnBanner({ sessionId, onInterrupt }: { sessionId: string | undefined; onInterrupt: () => void }) {
  return (
    <div
      style={{
        margin: "6px 0",
        padding: "8px 12px",
        borderRadius: 6,
        border: "1px solid color-mix(in oklch, var(--accent-hover) 45%, var(--border))",
        background: "color-mix(in oklch, var(--accent-hover) 10%, transparent)",
        fontSize: 12,
        color: "var(--fg-secondary)",
        display: "flex",
        alignItems: "center",
        gap: 10,
      }}
    >
      <span style={{ flex: 1 }}>
        <TriangleAlert size={13} aria-hidden style={{ verticalAlign: "-2px", marginRight: 4 }} />This turn has been running a long time with no response — claude may be
        waiting on input we don't handle (permission / plan / new tool). Open the terminal to see what
        it's showing and respond directly — or interrupt and try again.
      </span>
      <button
        type="button"
        onClick={() => window.dispatchEvent(new CustomEvent("lc-open-debug-terminal", { detail: { sessionId } }))}
        style={{ flexShrink: 0, padding: "4px 10px", borderRadius: 4, border: "1px solid var(--border)", background: "transparent", color: "var(--fg-primary)", cursor: "pointer", fontSize: 12 }}
      >
        <SquareTerminal size={12} aria-hidden style={{ verticalAlign: "-2px", marginRight: 4 }} />Terminal
      </button>
      <button
        type="button"
        onClick={onInterrupt}
        style={{
          flexShrink: 0,
          padding: "4px 10px",
          borderRadius: 4,
          border: "1px solid var(--accent-hover)",
          background: "transparent",
          color: "var(--fg-primary)",
          cursor: "pointer",
          fontSize: 12,
        }}
      >
        Interrupt
      </button>
    </div>
  );
}

