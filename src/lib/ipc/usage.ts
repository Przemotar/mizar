// IPC wrappers - plan usage and rate limits. Split out of `lib/tauri.ts` (B83); import them from
// `@/lib/tauri`, the barrel that tests mock, not from this file.

import { invoke } from "@tauri-apps/api/core";

/** T1749: the 5h / 7d figures from the Anthropic OAuth usage endpoint (60 s on-disk cache). */
export async function readUsageQuota(): Promise<UsageQuotaPayload> {
  return invoke<UsageQuotaPayload>("read_usage_quota");
}

/**
 * T1775 - the figures CLAUDE CODE itself reported, teed by the statusline shim
 * (`src-tauri/src/statusline_shim.rs`). `null` = no launcher-hosted session has drawn a
 * statusline yet, and the bar falls back to the OAuth endpoint, marked.
 */
export interface RateLimitsPayload {
  at: string;
  /** Age of the shim FILE when it was read, in seconds (T1775 s847 review). */
  age_seconds: number | null;
  /** True past 3 min of silence: the session that wrote it is no longer drawing a statusline. */
  stale: boolean;
  five_hour_pct: number | null;
  five_hour_resets_at: string | null;
  seven_day_pct: number | null;
  seven_day_resets_at: string | null;
  session_uuid: string;
}

/** Mirrors `UsageQuota` in `src-tauri/src/quota.rs`. */
export interface UsageQuotaPayload {
  available: boolean;
  reason: string | null;
  five_hour_pct: number | null;
  five_hour_resets_at: string | null;
  seven_day_pct: number | null;
  seven_day_resets_at: string | null;
  age_seconds: number | null;
  /** B381: the signed-in account when the answer was given (absent / null = not known). */
  account_id?: string | null;
}
