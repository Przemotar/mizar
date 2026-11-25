// B477 (the maintainer's word 2026-11-07): the DevTools port takes no token, so while it is open the app says so, in
// the row under the top bar. It stays for the run: the port closes at the next start by itself.

import { useEffect, useState } from "react";
import { shellFlagRef } from "@/lib/shell-flags";
import { liveProfilingActive } from "@/lib/tauri";

export function LiveProfilingBanner() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    // through a promise: a missing backend (a test, a browser) reads as closed, never a throw
    Promise.resolve()
      .then(() => liveProfilingActive())
      .then(setOpen)
      .catch(() => setOpen(false));
  }, []);
  if (!open) return null;
  return (
    <div className="lc-cc-version-banner" ref={shellFlagRef("data-has-banner")} role="status" data-testid="live-profiling-banner">
      <span>Live profiling is on for this run: programs on this computer can control Mizar through its DevTools port. It turns off at the next start.</span>
    </div>
  );
}
