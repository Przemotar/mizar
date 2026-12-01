// @vitest-environment jsdom
//
// B622 (run task 19; the agreement's E19 names B622): Retry only for the turn ends a later try can fix,
// read from Claude Code's API-error record (its shapes as measured over every transcript on the
// maintainer's machine, 2.1.261-2.1.332; words and ids are mock); a usage limit gets its reset instead.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { classifyApiError, latestApiErrorEnd, limitName } from "@/lib/api-error-record";
import { finalizeAssistantMessage } from "@/lib/message-reducers";
import { COMPOSER_SEND_EVENT, type ComposerSendDetail } from "@/lib/composer-send";
import { cancelResetPlan, resumeAtReset, useResetPlanStore } from "@/lib/reset-resume";

const RESET_MARGIN_MS = 60_000; // the margin the rule names
import type { RenderedMessage } from "@/lib/claude-session";
import { useTabsStore } from "@/stores/tabsStore";

const rec = (over: Record<string, unknown>, text: string) => ({
  type: "assistant",
  isApiErrorMessage: true,
  message: { id: "e1", content: [{ type: "text", text }] },
  ...over,
});

describe("B622 (E19) - the class of a turn end, from the record", () => {
  it("529 overloaded, 500, a Cloudflare 522: retryable", () => {
    expect(classifyApiError(rec({ error: "server_error", apiErrorStatus: "529" }, "API Error: 529 Overloaded."))).toEqual({ kind: "retryable" });
    expect(classifyApiError(rec({ error: "server_error", apiErrorStatus: "500" }, "API Error: 500 Internal server error."))).toEqual({ kind: "retryable" });
    expect(classifyApiError(rec({ error: "server_error", apiErrorStatus: "522" }, "API Error: 522"))).toEqual({ kind: "retryable" });
  });

  it("a dropped connection and a bare 'Overloaded': retryable", () => {
    expect(classifyApiError(rec({ error: "server_error" }, "API Error: Unable to connect to API (ConnectionRefused)"))).toEqual({ kind: "retryable" });
    expect(classifyApiError(rec({ error: "unknown" }, "API Error: Overloaded"))).toEqual({ kind: "retryable" });
  });

  it("a temporary 429 (not the usage limit): retryable", () => {
    expect(classifyApiError(rec({ error: "rate_limit", apiErrorStatus: "429" }, "API Error: Server is temporarily limiting requests (not your usage limit) · Rate limited"))).toEqual({ kind: "retryable" });
  });

  it("a usage limit: its reset and its name, no Retry", () => {
    const c = classifyApiError(
      rec({ error: "rate_limit", apiErrorStatus: "429", quotaLimits: { status: "rejected", resetsAt: 1788624600, rateLimitType: "five_hour" } }, "You've hit your session limit · resets 6:10pm"),
    );
    expect(c).toEqual({ kind: "usage-limit", resetsAt: 1788624600000, limitType: "five_hour" });
    expect(limitName("five_hour")).toBe("Session limit");
  });

  it("login, organisation, model, billing, safeguards, too long: final", () => {
    expect(classifyApiError(rec({ error: "authentication_failed" }, "Login expired · Please run /login"))).toEqual({ kind: "final" });
    expect(classifyApiError(rec({ error: "oauth_org_not_allowed", apiErrorStatus: "403" }, "Your organization has disabled ..."))).toEqual({ kind: "final" });
    expect(classifyApiError(rec({ error: "model_not_found", apiErrorStatus: "404" }, "There's an issue with the selected model"))).toEqual({ kind: "final" });
    expect(classifyApiError(rec({ apiErrorType: "permission_error" }, "Claude Code can't use your Claude subscription"))).toEqual({ kind: "final" });
    expect(classifyApiError(rec({ error: "invalid_request" }, "API Error: the safeguards flagged this session"))).toEqual({ kind: "final" });
    expect(classifyApiError(rec({ error: "invalid_request", apiErrorStatus: "413" }, "Request too large (max 32MB)."))).toEqual({ kind: "final" });
  });

  it("an ordinary reply is no error", () => {
    expect(classifyApiError({ type: "assistant", message: { content: [{ type: "text", text: "API Error is a phrase" }] } })).toBeNull();
  });

  it("the rendered message carries it", () => {
    const out = finalizeAssistantMessage([], rec({ error: "server_error", apiErrorStatus: "529" }, "API Error: 529 Overloaded.") as never);
    expect(out[0]?.apiError).toEqual({ kind: "retryable" });
  });
});

const his = (id: string, text: string, over: Partial<RenderedMessage> = {}) =>
  ({ id, role: "user", contentBlocks: [{ type: "text", text }], timestamp: 1, finalized: true, ...over }) as RenderedMessage;
const err = (id: string) =>
  ({ id, role: "assistant", contentBlocks: [{ type: "text", text: "API Error: 529 Overloaded." }], timestamp: 2, finalized: true, apiError: { kind: "retryable" } }) as RenderedMessage;

describe("B622 (E19) - which turn end a Retry answers, and what it sends", () => {
  it("the newest error, his last message before it", () => {
    const end = latestApiErrorEnd([his("u1", "first"), err("e0"), his("u2", "build the page", { attachmentPaths: ["/mock/a.png"] }), err("e1")]);
    expect(end?.msgId).toBe("e1");
    expect(end?.resend).toEqual({ text: "build the page", attachmentPaths: ["/mock/a.png"] });
  });

  it("a message of his after it: he moved on, no Retry", () => {
    expect(latestApiErrorEnd([his("u1", "first"), err("e1"), his("u2", "something else")])).toBeNull();
  });

  it("a turn a subagent's report opened is not his to resend (his earlier message was answered)", () => {
    const end = latestApiErrorEnd([his("u1", "mine"), his("r", "<task-notification><task-id>x</task-id></task-notification>"), err("e1")]);
    expect(end?.msgId).toBe("e1");
    expect(end?.resend).toBeNull();
  });

  it("anything after the error - a reply, a report - means the conversation moved on", () => {
    const ok = { id: "a2", role: "assistant", contentBlocks: [{ type: "text", text: "done" }], timestamp: 3, finalized: true } as RenderedMessage;
    expect(latestApiErrorEnd([his("u1", "mine"), err("e1"), ok])).toBeNull();
    expect(latestApiErrorEnd([his("u1", "mine"), err("e1"), his("r", "<task-notification>x</task-notification>")])).toBeNull();
  });

  it("a tool result's carrier between his message and the error is passed over", () => {
    const carrier = { id: "tr", role: "user", contentBlocks: [], timestamp: 2, finalized: true } as unknown as RenderedMessage;
    expect(latestApiErrorEnd([his("u1", "mine"), carrier, err("e1")])?.resend?.text).toBe("mine");
  });
});

describe("B622 (E19) - Resume at reset", () => {
  const sent: ComposerSendDetail[] = [];
  const onSend = (e: Event) => {
    const d = (e as CustomEvent<ComposerSendDetail>).detail;
    d.handled = true;
    sent.push(d);
  };
  beforeEach(() => {
    vi.useFakeTimers();
    sent.length = 0;
    useTabsStore.setState({ tabs: [{ tabId: "t1", agentId: "a", label: "a", status: "ready", overrides: {}, session: { session_id: "s1", working_dir: "/mock", agent_id: "a" } }] } as never);
    window.addEventListener(COMPOSER_SEND_EVENT, onSend);
  });
  afterEach(() => {
    window.removeEventListener(COMPOSER_SEND_EVENT, onSend);
    cancelResetPlan("t1");
    vi.useRealTimers();
  });

  it("fires a minute after the reset, never in the past", () => {
    const now = Date.now();
    resumeAtReset("t1", "s1", "e1", now + 10_000, { text: "x", attachmentPaths: [] }, now);
    expect(useResetPlanStore.getState().byTab.t1?.at).toBe(now + 10_000 + RESET_MARGIN_MS);
    resumeAtReset("t1", "s1", "e1", now - 3_600_000, { text: "x", attachmentPaths: [] }, now);
    expect(useResetPlanStore.getState().byTab.t1?.at).toBe(now);
  });

  it("his last message goes once, through the composer, at the reset", () => {
    const now = Date.now();
    resumeAtReset("t1", "s1", "e2", now + 60_000, { text: "build the page", attachmentPaths: [] }, now);
    expect(useResetPlanStore.getState().byTab.t1?.kind).toBe("resume");
    vi.advanceTimersByTime(60_000 + RESET_MARGIN_MS - 10);
    expect(sent).toHaveLength(0);
    vi.advanceTimersByTime(20);
    expect(sent.map((d) => d.item.text)).toEqual(["build the page"]);
    expect(useResetPlanStore.getState().byTab.t1).toBeUndefined();
  });

  it("a pane that shows another session by then sends nothing", () => {
    const now = Date.now();
    resumeAtReset("t1", "s1", "e4", now + 1000, { text: "x", attachmentPaths: [] }, now);
    useTabsStore.setState({ tabs: [{ tabId: "t1", agentId: "a", label: "a", status: "ready", overrides: {}, session: { session_id: "s2", working_dir: "/mock", agent_id: "a" } }] } as never);
    vi.advanceTimersByTime(10 * 60_000);
    expect(sent).toHaveLength(0);
  });

  it("Cancel drops it", () => {
    const now = Date.now();
    resumeAtReset("t1", "s1", "e3", now + 1000, { text: "x", attachmentPaths: [] }, now);
    cancelResetPlan("t1");
    vi.advanceTimersByTime(10 * 60_000);
    expect(sent).toHaveLength(0);
  });
});
