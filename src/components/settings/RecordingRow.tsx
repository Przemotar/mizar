// B697: the public build's opt-in performance recorder switch (Settings > Interface).
import { useEffect, useState } from "react";
import { recordingGet, recordingSet } from "@/lib/ipc/diagnostics";
import { BackendToggleRow } from "./sections";

const RECORDING = { get: async () => (await recordingGet()).on, set: (on: boolean) => recordingSet(on) };

/** B697: a public build records its own performance only on this switch (off by default); a dev build
 *  and his build:exe copy record always, so they show no switch. */
export function RecordingRow() {
  const [builtIn, setBuiltIn] = useState(true);
  useEffect(() => {
    recordingGet().then((s) => setBuiltIn(s.built_in)).catch(() => setBuiltIn(true));
  }, []);
  if (builtIn) return null;
  return (
    <BackendToggleRow
      label="Record performance on this computer"
      description="Keeps a small rolling file of what slowed Mizar down (slow frames, slow calls, memory) in its log folder, at most 8 MB. It never leaves this computer: only a Report a problem you write carries its last five minutes, and you see the report before you send it. Off by default; takes effect at the next start."
      {...RECORDING}
    />
  );
}

