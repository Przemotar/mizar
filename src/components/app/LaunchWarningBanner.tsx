// B690: Mizar started from cargo's `deps` folder runs every session without its session host (nothing
// beside the binary to start one) - said once in a thin row under the top bar, the way the Claude Code
// version banner says its difference. The text comes from Rust (host_client::launch_warning).
import { useEffect, useState } from "react";
import { launchWarning } from "@/lib/ipc/diagnostics";
import { shellFlagRef } from "@/lib/shell-flags";

export function LaunchWarningBanner() {
  const [warning, setWarning] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => {
    launchWarning()
      .then((w) => setWarning(w ?? null))
      .catch(() => setWarning(null));
  }, []);
  if (!warning || dismissed) return null;
  return (
    <div className="lc-cc-version-banner" ref={shellFlagRef("data-has-banner")} role="status" data-testid="launch-warning-banner">
      <span>{warning}</span>
      <button type="button" className="lc-app-bar-btn" onClick={() => setDismissed(true)}>
        Dismiss
      </button>
    </div>
  );
}
