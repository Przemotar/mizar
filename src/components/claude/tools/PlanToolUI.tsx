// B786 (Mac QA C15, 2.1.334, two judges): an approved plan left no trace in the conversation - the pane
// folded ExitPlanMode into a step row ("Saved the plan · EnterPlanMode · ExitPlanMode") while Claude
// Code draws "Approved Claude's plan", where it was saved and the plan itself. MEASURED (qa-run C15,
// its transcript): input `{ plan, planFilePath }`; the result "User has approved your plan. ..." -
// a plan he turned down comes back as an error result with his words after "the user said:".
import { Markdown } from "../Markdown";

interface Props {
  input: Record<string, unknown>;
  result?: { content: string | unknown[]; isError: boolean; meta?: Record<string, unknown> };
}

export type PlanOutcome = "approved" | "declined" | "waiting";

function resultText(result: Props["result"]): string {
  if (!result) return "";
  if (typeof result.content === "string") return result.content;
  return result.content
    .map((c) => (c && typeof c === "object" && "text" in c ? String((c as { text: unknown }).text) : ""))
    .join("\n");
}

/** Pure: how the plan ended, and his words when he turned it down. */
export function planOutcome(result: Props["result"]): { outcome: PlanOutcome; feedback: string | null } {
  if (!result) return { outcome: "waiting", feedback: null };
  const text = resultText(result);
  if (!result.isError && /approved your plan/i.test(text)) return { outcome: "approved", feedback: null };
  const said = /the user said:\s*([\s\S]+)$/i.exec(text)?.[1]?.trim() ?? null;
  return { outcome: "declined", feedback: said };
}

const TITLE: Record<PlanOutcome, string> = {
  approved: "Approved Claude's plan",
  declined: "Plan not approved",
  waiting: "Plan ready for your approval",
};

export function PlanToolUI({ input, result }: Props) {
  const plan = typeof input.plan === "string" ? input.plan : "";
  const file = typeof input.planFilePath === "string" ? input.planFilePath : null;
  const { outcome, feedback } = planOutcome(result);
  return (
    <div data-testid="plan-tool" data-outcome={outcome} style={{ margin: "4px 0 8px" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, fontWeight: 510, color: "var(--fg-primary)" }}>
        <span aria-hidden="true" style={{ color: outcome === "approved" ? "var(--lc-success, var(--fg-primary))" : outcome === "declined" ? "var(--lc-warning, var(--fg-primary))" : "var(--fg-muted)" }}>●</span>
        <span data-testid="plan-tool-title">{TITLE[outcome]}</span>
      </div>
      {file && (
        <div data-testid="plan-tool-file" style={{ marginLeft: 18, fontSize: 11, color: "var(--fg-muted)", fontFamily: "var(--font-mono)", overflowWrap: "anywhere" }}>
          Plan saved to: {file}
        </div>
      )}
      {plan && (
        <div data-testid="plan-tool-plan" style={{ marginLeft: 18, marginTop: 4, paddingLeft: 10, borderLeft: "2px solid var(--border)" }}>
          <Markdown>{plan}</Markdown>
        </div>
      )}
      {feedback && (
        <div data-testid="plan-tool-feedback" style={{ marginLeft: 18, marginTop: 4, fontSize: 12, color: "var(--fg-secondary, var(--fg-primary))" }}>
          You said: {feedback}
        </div>
      )}
    </div>
  );
}
