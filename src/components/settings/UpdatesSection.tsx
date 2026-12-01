// T1843 installer card 2 (s850) - Settings > Updates: the RELEASE channel (signed installers from the
// update feed). Every state says what is known; "could not reach" is never shown as "up to date".

import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { ScopeBadge, Section, Segmented, ToggleRow } from "./primitives";
import { PUBLIC_REPO_PAGE } from "@/lib/report-github";
import "./notify-settings.css"; // B630: the channel row is a labelled group like the notification rules
import { openUrl } from "@/lib/tauri";
import { readAutoCheck, readUpdateChannel, writeAutoCheck, writeUpdateChannel, type UpdateChannel } from "@/lib/release-updates";
import { useReleaseUpdateStore } from "@/stores/releaseUpdateStore";
import { ccUpdateCheck, ccUpdateRun, type CcUpdateInfo, type CcUpdateRun } from "@/lib/tauri";
import { ccVersionHeadline } from "@/lib/cc-version-row";
import { refreshModelCatalog } from "@/lib/model-catalog";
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
      <ClaudeCodeVersion />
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
  // B630 (T3 plan): the opt-in beta channel; a change of channel asks the feed again at once
  const [channel, setChannel] = useState<UpdateChannel>(readUpdateChannel);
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
      <div className="lc-set-sub" data-testid="update-channel">
        <div className="lc-set-label">Channel</div>
        <div className="lc-set-desc">
          Beta gets a release before it becomes stable; a stable release is always a beta someone already ran. Back on Stable, this copy keeps its beta until a stable release passes it.
        </div>
        <Segmented
          ariaLabel="Update channel"
          options={[
            { value: "stable", label: "Stable" },
            { value: "beta", label: "Beta" },
          ]}
          value={channel}
          onChange={(c) => {
            writeUpdateChannel(c);
            setChannel(c);
            if (!busy) void check();
          }}
        />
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

/** B627 (T3 plan): the installed Claude Code against the newest on its channel, and its own
 *  `claude update` on a click (DESIGN 3b). Checked when this page opens, never in the background. */
function ClaudeCodeVersion() {
  const [info, setInfo] = useState<CcUpdateInfo | null>(null);
  const [updating, setUpdating] = useState(false);
  const [run, setRun] = useState<CcUpdateRun | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const check = () => {
    setInfo(null);
    void ccUpdateCheck()
      .then(setInfo)
      .catch((e) => setInfo({ installed: null, channel: "latest", available: null, error: String(e) }));
  };
  useEffect(check, []);
  const update = async () => {
    setUpdating(true);
    setRun(null);
    setRunError(null);
    try {
      setRun(await ccUpdateRun());
      void refreshModelCatalog();
    } catch (e) {
      setRunError(e instanceof Error ? e.message : String(e));
    } finally {
      setUpdating(false);
      check();
    }
  };
  const head = ccVersionHeadline(info);
  return (
    <Section
      title="Claude Code"
      hint={`Claude Code updates itself with its own claude update, on its ${info?.channel ?? "latest"} channel (its autoUpdatesChannel setting). The check asks Claude Code's release server for one version number, only when this page opens. Sessions already running keep their version until they restart.`}
    >
      <div className="lc-upd-panel" data-testid="cc-update-panel">
        <div className="lc-upd-panel-head">
          <div className="lc-upd-titles">
            <div className="lc-upd-eyebrow">Installed: {info?.installed ?? "?"}</div>
            <h3 className="lc-upd-title" data-testid="cc-update-status">
              {updating ? "Updating Claude Code…" : head.text}
            </h3>
            {run && (
              <p className={run.ok ? "lc-dialog-text is-sm" : "lc-upd-failed"} data-testid="cc-update-result">
                {run.summary || (run.ok ? "claude update finished" : "claude update failed")}
              </p>
            )}
            {runError && (
              <p className="lc-upd-failed" data-testid="cc-update-result">
                {runError}
              </p>
            )}
          </div>
          {head.offer ? (
            <button type="button" className="btn-primary" disabled={updating} onClick={() => void update()} data-testid="cc-update-run">
              {updating ? "Updating…" : "Update Claude Code"}
            </button>
          ) : (
            <button type="button" className="btn-ghost" disabled={updating || !info} onClick={check}>
              <RefreshCw size={12} aria-hidden className={!info ? "lc-spin" : undefined} />
              Check again
            </button>
          )}
        </div>
      </div>
    </Section>
  );
}
