// T1843 installer card 2 (s850) - Settings > Updates: the RELEASE channel (signed installers from the
// update feed). Every state says what is known; "could not reach" is never shown as "up to date".

import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { ScopeBadge, Section, ToggleRow } from "./primitives";
import { PUBLIC_REPO_PAGE } from "@/lib/report-github";
import { openUrl } from "@/lib/tauri";
import { readAutoCheck, writeAutoCheck } from "@/lib/release-updates";
import { useReleaseUpdateStore } from "@/stores/releaseUpdateStore";
import {
  PRODUCT,
  ReleaseNotesList,
  UpdateActions,
  UpdateProgress,
  UpdateStatusLine,
  VersionLine,
  useReleaseNotes,
  useUpdateLanded,
} from "@/components/updates/UpdateParts";

/** B342: one short sentence. The reason the backend gives ends in "in this build" and may itself be
 *  "no update feed address", which the old line repeated ("no update feed (no update feed address
 *  in this build)"). */
export function unconfiguredLine(reason: string | null): string {
  const why = (reason ?? "").replace(/\s*in this build\s*$/i, "").trim();
  if (!why || /update feed/i.test(why)) return "This build has no update feed; nothing was checked";
  return `This build has no update feed (${why}); nothing was checked`;
}

/** B143: what the last check found, in words; null where the status line below says it. */
function headline(
  phase: string,
  version: string | null,
  error: string | null,
): string {
  switch (phase) {
    case "idle":
      return "Not checked yet";
    case "checking":
      return "Checking for updates…";
    case "current":
      return "Up to date";
    case "available":
    case "downloading":
      return `${PRODUCT} ${version ?? ""} is available`;
    case "ready":
      return `${PRODUCT} ${version ?? ""} is ready to install`;
    case "installing":
      return version ? `Installing ${version}…` : "Installing…";
    case "unconfigured":
      return unconfiguredLine(error);
    case "unreachable":
      return `Could not reach the update server (${error ?? "no reason given"}); nothing changed`;
    default:
      return "The update did not install";
  }
}

/** T1843 card 3: a copy offers only the channels `update_channels` resolved - a stranger never
 *  sees a source row, and a build running from its own checkout never sees a release row. */
export function UpdatesSection() {
  const channels = useReleaseUpdateStore((s) => s.channels);
  const loadChannels = useReleaseUpdateStore((s) => s.loadChannels);
  useEffect(() => {
    if (!channels) void loadChannels();
  }, [channels, loadChannels]);
  return (
    <>
      {channels?.release !== false && <ReleaseChannel />}
      {channels?.source && (
        <Section title="Build from source" badge={<ScopeBadge scope="app" />}>
          <p data-testid="source-channel-note" className="lc-dialog-text is-sm">
            {channels.release
              ? `This copy can also be rebuilt from ${PRODUCT}'s source checkout: when the build is behind that code, the update chip at the bottom of the sidebar offers Rebuild & update.`
              : "This copy runs from its source checkout's own build output, so it updates by rebuilding: when the build is behind the code, the update chip at the bottom of the sidebar offers Rebuild & update. Release installers are not offered here."}
          </p>
        </Section>
      )}
    </>
  );
}

function ReleaseChannel() {
  const { phase, current, version, date, error, check, failedInstall } =
    useReleaseUpdateStore();
  const sections = useReleaseNotes();
  // B183 (20): the headline cross-fades when a download lands while this page is open.
  const landed = useUpdateLanded(phase);
  const [auto, setAuto] = useState(readAutoCheck);
  const busy =
    phase === "checking" || phase === "downloading" || phase === "installing";
  const offer =
    phase === "available" ||
    phase === "downloading" ||
    phase === "ready" ||
    phase === "installing";
  return (
    <Section
      title="Release updates"
      badge={<ScopeBadge scope="app" />}
      hint="New releases of the app. Each download is checked against the signing key built into this app; one that does not match is refused and nothing is installed."
    >
      <div className="lc-upd-panel" data-testid="release-update-panel">
        <div className="lc-upd-panel-head">
          <div className="lc-upd-titles">
            <div className="lc-upd-eyebrow">Installed: {current ?? "?"}</div>
            <h3
              key={landed.stamp}
              className={landed.live ? "lc-upd-title lc-b183-fade" : "lc-upd-title"}
              data-testid="release-update-status"
            >
              {headline(phase, version, error)}
            </h3>
            {offer && (
              <VersionLine current={current} version={version} date={date} />
            )}
            {failedInstall && (
              <p className="lc-upd-failed" data-testid="release-update-failed-install">
                The update to {failedInstall} did not install; {current ?? "this version"} is still running. Try it again.
              </p>
            )}
          </div>
          {!offer && (
            <button
              type="button"
              className="btn-ghost"
              disabled={busy}
              onClick={() => void check()}
            >
              <RefreshCw
                size={12}
                aria-hidden
                className={phase === "checking" ? "lc-spin" : undefined}
              />
              {phase === "unreachable" || phase === "failed"
                ? "Try again"
                : "Check for updates"}
            </button>
          )}
        </div>
        {offer && sections.length > 0 && (
          <div className="lc-upd-section">
            <div className="lc-upd-eyebrow">What&apos;s new</div>
            <ReleaseNotesList sections={sections} detail />
          </div>
        )}
        {(phase === "downloading" || phase === "installing") && (
          <UpdateProgress />
        )}
        {phase !== "idle" &&
          phase !== "checking" &&
          phase !== "unconfigured" &&
          phase !== "unreachable" && (
            <UpdateStatusLine phase={phase} error={error} />
          )}
        {offer && (
          <div className="lc-upd-foot">
            <span />
            <UpdateActions />
          </div>
        )}
      </div>
      <ToggleRow
        label="Check for updates automatically"
        description="One request to the update server a few seconds after start and every 6 hours, with no account and no usage data. Off: check here by hand."
        on={auto}
        onToggle={() => {
          writeAutoCheck(!auto);
          setAuto(!auto);
        }}
      />
      {/* B631: the way to star the project stays here for good, whatever the sidebar line did */}
      {PUBLIC_REPO_PAGE && (
        <p className="lc-set-hint" data-testid="settings-star">
          {PRODUCT} is free and open source.{" "}
          <button type="button" className="lc-set-link" onClick={() => void openUrl(PUBLIC_REPO_PAGE!).catch(() => {})}>
            Star it on GitHub
          </button>
        </p>
      )}
    </Section>
  );
}
