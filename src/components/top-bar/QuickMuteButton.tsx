// T1886 (owner s851 12:46, "it would be nice to have a button somewhere to mute the sounds"): one
// always-visible button that silences every sound, for calls and focus. It is the same flag as
// Settings > Attention > "Mute all sounds" (`AttentionSettings.muted`); both listen to the one
// change event, so flipping either moves the other. Muted reads as OFF: a neutral crossed speaker,
// never the amber attention colour.

import { useEffect, useState } from "react";
import { Volume2, VolumeX } from "lucide-react";
import { loadAttentionSettings, toggleSoundsMuted } from "@/lib/attention";
import { formatShortcut } from "@/lib/platform-keys";

/** The mute flag, live: re-read whenever any surface saves the attention settings. */
export function useSoundsMuted(): boolean {
  const [muted, setMuted] = useState(() => loadAttentionSettings().muted);
  useEffect(() => {
    const onChange = () => setMuted(loadAttentionSettings().muted);
    window.addEventListener("lc-attention-settings", onChange);
    return () => window.removeEventListener("lc-attention-settings", onChange);
  }, []);
  return muted;
}

export function QuickMuteButton() {
  const muted = useSoundsMuted();
  const shortcut = formatShortcut("Mod+Alt+M");
  const label = muted ? "Unmute sounds" : "Mute sounds";
  return (
    <button
      type="button"
      className="lc-icon-btn"
      data-testid="top-bar-mute"
      data-muted={muted ? "true" : "false"}
      aria-pressed={muted}
      aria-label={label}
      title={`${label} (${shortcut})`}
      onClick={() => toggleSoundsMuted()}
    >
      {muted ? <VolumeX size={16} strokeWidth={1.8} /> : <Volume2 size={16} strokeWidth={1.8} />}
    </button>
  );
}
