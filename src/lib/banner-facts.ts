// B553 (report 2026-11-19-1030: "Mizar shows the wrong version - not the one the run really uses
// in Claude Code; it would be nice to add the plan the user has, the way Claude Code does"): two
// facts for the pane's welcome banner, read from where Claude Code keeps them.
//  - the version of the PROCESS running the session (its registry file), not `claude --version`
//    read once at launch: Claude Code updates itself under a running Mizar;
//  - the plan's own name (`oauthAccount.planDisplayName`), which Claude Code prints as "Claude <plan>".

import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

let planRead: Promise<string | null> | null = null;

/** The signed-in plan's name ("Ultra"), read once; null when the account file has none. */
export function readPlanName(): Promise<string | null> {
  planRead ??= invoke<{ plan_name?: string | null } | null>("claude_account")
    .then((a) => a?.plan_name?.trim() || null)
    .catch(() => null);
  return planRead;
}

const versions = new Map<string, string>();
/** A process registers a moment after its spawn: one more read after this long. */
export const VERSION_RETRY_MS = 3_000;

/** The Claude Code version the session's own process runs; null until known. */
export function useSessionCcVersion(sessionId: string | undefined): string | null {
  const [version, setVersion] = useState<string | null>(() => (sessionId ? (versions.get(sessionId) ?? null) : null));
  useEffect(() => {
    if (!sessionId) return;
    const known = versions.get(sessionId);
    if (known) {
      setVersion(known);
      return;
    }
    let alive = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const read = (again: boolean) => {
      void invoke<string | null>("session_cc_version", { sessionId })
        .then((v) => {
          if (!alive) return;
          if (v) {
            versions.set(sessionId, v);
            setVersion(v);
          } else if (again) {
            retry = setTimeout(() => read(false), VERSION_RETRY_MS);
          }
        })
        .catch(() => {});
    };
    read(true);
    return () => {
      alive = false;
      if (retry) clearTimeout(retry);
    };
  }, [sessionId]);
  return version;
}

export function usePlanName(): string | null {
  const [plan, setPlan] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void readPlanName().then((p) => alive && setPlan(p));
    return () => {
      alive = false;
    };
  }, []);
  return plan;
}

/** "Ultra" -> "Claude Ultra", the way Claude Code's banner prints it; a name that already says
 *  Claude stays as it is. */
export function planLabel(plan: string | null): string | null {
  if (!plan) return null;
  return /^claude\b/i.test(plan) ? plan : `Claude ${plan}`;
}
