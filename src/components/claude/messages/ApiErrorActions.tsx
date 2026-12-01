// B622 (T3 plan K6, extends B603): under the red line of a turn that ended on an API error, what he
// can do - read from the record (lib/api-error-record.ts), never the screen. A failure a later try
// can fix (529, 5xx, a dropped connection, a temporary 429) gets Retry: his last message goes again,
// once. A usage limit gets its reset and two answers: Resume at reset, Snooze until reset. Anything
// else (login, model, billing, safeguards, too long) gets nothing - the same message would fail the
// same way. Only on the newest turn end with nothing of his after it.

import { limitName, type ApiErrorInfo, type Resend } from "@/lib/api-error-record";
import { cancelResetPlan, resendNow, resumeAtReset, snoozeUntilReset, useResetPlanStore } from "@/lib/reset-resume";
import { useSlowNow } from "@/lib/use-slow-now";
import { useTabsStore } from "@/stores/tabsStore";

const btn: React.CSSProperties = {
  font: "inherit",
  fontSize: 12,
  color: "var(--fg-secondary)",
  background: "transparent",
  border: "1px solid var(--border-strong)",
  borderRadius: 6,
  padding: "2px 8px",
  cursor: "pointer",
  whiteSpace: "nowrap",
};

const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

function inWords(ms: number): string {
  const mins = Math.max(1, Math.round(ms / 60_000));
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

export function ApiErrorActions({ msgId, info, resend, sessionId }: { msgId: string; info: ApiErrorInfo; resend: Resend | null; sessionId: string | undefined }) {
  const tab = useTabsStore((s) => (sessionId ? s.tabs.find((t) => t.session?.session_id === sessionId) : undefined));
  const plan = useResetPlanStore((s) => (tab ? s.byTab[tab.tabId] : undefined));
  // once per error, whatever re-mounts this row (a list scrolled away and back)
  const retried = useResetPlanStore((s) => s.retried[msgId]);
  const now = useSlowNow();
  if (!tab || !sessionId || info.kind === "final") return null;
  const row = (children: React.ReactNode) => (
    <div data-testid="api-error-actions" data-kind={info.kind} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, marginTop: 6, fontSize: 12, color: "var(--fg-secondary)" }}>
      {children}
    </div>
  );
  if (info.kind === "retryable") {
    if (!resend) return null;
    return row(
      <button
        type="button"
        data-testid="api-error-retry"
        style={{ ...btn, color: "var(--fg-primary)", opacity: retried ? 0.45 : 1 }}
        disabled={Boolean(retried)}
        title="Send your last message again - this failure is on the line or the server, a later try can work"
        onClick={() => resendNow(tab.tabId, sessionId, msgId, resend)}
      >
        {retried === "sent" ? "Sent again" : retried === "in-box" ? "Back in the box" : "Retry"}
      </button>,
    );
  }
  const name = limitName(info.limitType);
  const reset = info.resetsAt;
  const when = reset ? `resets ${clock(reset)}${reset > now ? ` (in ${inWords(reset - now)})` : ""}` : "resets later";
  return row(
    <>
      <span data-testid="api-error-reset">{name} · {when}</span>
      {plan ? (
        <>
          <span data-testid="api-error-plan">
            {plan.kind === "resume" ? `Sends your last message again at ${clock(plan.at)}` : `Snoozed until ${clock(plan.at)}`}
          </span>
          <button type="button" style={btn} data-testid="api-error-plan-cancel" onClick={() => cancelResetPlan(tab.tabId)}>
            Cancel
          </button>
        </>
      ) : (
        reset && (
          <>
            {resend && (
              <button
                type="button"
                data-testid="api-error-resume"
                style={{ ...btn, color: "var(--fg-primary)" }}
                title="Send your last message again once the limit has reset"
                onClick={() => resumeAtReset(tab.tabId, sessionId, msgId, reset, resend)}
              >
                Resume at reset
              </button>
            )}
            <button
              type="button"
              data-testid="api-error-snooze"
              style={btn}
              title="Quiet this session now; it asks for you again when the limit resets"
              onClick={() => snoozeUntilReset(tab.tabId, sessionId, msgId, reset, tab.label)}
            >
              Snooze until reset
            </button>
          </>
        )
      )}
    </>,
  );
}
