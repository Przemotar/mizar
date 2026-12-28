// The left panel's foot: the limits, then one row with the account (its tooltip has the version and the build), how many
// panes are on the screen, what there is to say about this copy, and mute, feedback and settings.
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Flag, Settings } from "lucide-react";
import { buildStamp, type BuildStamp } from "@/lib/build-stamp";
import { formatShortcut } from "@/lib/platform-keys";
import { PRODUCT } from "@/lib/product";
import { openReportForCurrentPane } from "@/lib/report-events";
import { clockOf } from "@/lib/session-changes";
import { useBuildFreshnessCheck, type BuildFreshness } from "@/lib/use-build-freshness";
import { useReleaseUpdateStore } from "@/stores/releaseUpdateStore";
import { DirectHostBanner } from "@/components/app/DirectHostBanner";
import { IdleWaitChip } from "@/components/shell/IdleWaitChip";
import { PaneCount } from "@/components/sidebar/PaneCount";
import { AccountMenu, type Account } from "./AccountMenu";
import { BuildChips } from "./BuildChips";
import { QuickMuteButton } from "./QuickMuteButton";
import { Usage } from "./Usage";

/**
 * s702: the stamp is baked in UTC (`vite.config.ts` → `new Date().toISOString()`); the operator
 * reads it against his own wall clock. Rendering UTC made a fresh build look two hours old — an
 * instrument that lies in the exact direction that matters ("your build is stale"). Exported for
 * test: a timezone bug is invisible in the machine's own timezone, which is where it gets written.
 */
export function formatBuildStampLocal(utcStamp: string): string {
  // Shape-check FIRST: `new Date("dev:00Z")` does not fail, it INVENTS 2000-01-01 — a parser being
  // helpful is a parser lying. Only a real `YYYY-MM-DD HH:MM` stamp gets converted; anything else
  // (a dev build, a future format change) is shown verbatim.
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(utcStamp)) return utcStamp;
  const d = new Date(`${utcStamp.replace(" ", "T")}:00Z`);
  if (Number.isNaN(d.getTime())) return utcStamp; // unparseable → show what we were given, not a guess
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${clockOf(d.getTime())}`;
}

/**
 * B155 (A4): the account avatar's tooltip carries what the footer no longer prints - the account,
 * the version and its build stamp (UTC original kept), and the freshness answer.
 */
export function accountTooltip(account: Account | null, stamp: BuildStamp, freshness: BuildFreshness | null): string {
  const who = [account?.display_name ?? account?.email, account?.plan].filter(Boolean).join(" · ");
  const lines: string[] = [];
  if (who) lines.push(who);
  lines.push(`Version ${stamp.version ?? "dev"}`);
  lines.push(`Build ${stamp.date ? formatBuildStampLocal(stamp.date) : "dev"} · ${stamp.branch ?? "no git"}@${stamp.hash ?? "no git"}`);
  if (freshness?.status === "fresh") lines.push(`Build is current with the ${PRODUCT} code${freshness.measured_ref ? ` on ${freshness.measured_ref}` : ""}.`);
  else if (freshness?.status === "stale") lines.push(`Build is ${freshness.commits_behind} commit(s) behind the ${PRODUCT} code.`);
  else if (freshness?.status === "checking") lines.push("Checking whether this build is current…");
  else if (freshness?.status === "unknown") lines.push("Unknown whether this build is current.");
  return lines.join("\n");
}

export function AppBar({ onOpenSettings }: { onOpenSettings: () => void }) {
  // the signed-in account, or no name at all: an invented one is worse than none
  const [account, setAccount] = useState<Account | null>(null);
  useEffect(() => {
    let alive = true;
    invoke<Account | null>("claude_account").then((a) => alive && setAccount(a ?? null), () => {});
    return () => void (alive = false);
  }, []);
  // a copy installed from a release has no source to be behind of
  const fromSource = useReleaseUpdateStore((s) => s.channels?.source !== false);
  const check = useBuildFreshnessCheck();
  const freshness = fromSource ? check.freshness : null;
  const stamp = buildStamp();
  const version = `ersion ${stamp.version ?? "dev"}`;
  return (
    <div className="lc-foot">
      <div className="lc-foot-notes">
        <DirectHostBanner />
        <IdleWaitChip />
        <BuildChips freshness={freshness} recheck={check.recheck} />
      </div>
      <Usage />
      <div className="lc-foot-row" data-testid="sidebar-util-row">
        <AccountMenu account={account} onAccount={setAccount} title={accountTooltip(account, stamp, freshness)} ariaLabel={account?.display_name ? `${account.display_name}, v${version}` : `V${version}`} />
        <PaneCount />
        <span className="fill" />
        <QuickMuteButton />
        <button type="button" className="ui-ib" data-testid="app-bar-report" onClick={() => openReportForCurrentPane()} title={`Feedback (${formatShortcut("Mod+Alt+R")})`} aria-label="Feedback">
          <Flag size={15} aria-hidden />
        </button>
        <button type="button" className="ui-ib" data-testid="app-bar-settings" onClick={onOpenSettings} title={`Settings (${formatShortcut("Mod+,")})`} aria-label="Settings">
          <Settings size={15} aria-hidden />
        </button>
      </div>
    </div>
  );
}
