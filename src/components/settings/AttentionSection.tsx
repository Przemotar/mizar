// Settings > Attention: when a finished turn or a question also makes a sound, and the
// notifications (B751: out of sections.tsx, which re-exports it).
import { useEffect, useState } from "react";
import { Play } from "lucide-react";
import { ScopeBadge, Section, Segmented, ToggleRow } from "./primitives";
import { attentionSound } from "@/lib/sound-feedback";
import { loadAttentionSettings, saveAttentionSettings, type AttentionEvent, type SoundPolicy } from "@/lib/attention";
import { NotificationsSection } from "./NotificationsSection";

/** T1850: the five attention events, in the order the Settings previews list them. */
export const SOUND_PREVIEWS: { event: AttentionEvent; label: string }[] = [
  { event: "turn_done", label: "finished" },
  { event: "decision", label: "asking you" },
  { event: "error", label: "error" },
  { event: "worker_done", label: "subagent done" },
  { event: "quota", label: "5h limit" },
];

export function AttentionSection() {
  const [prefs, setPrefs] = useState(loadAttentionSettings);
  // T1886: the top bar's mute button (and Ctrl+Alt+M) writes the same settings - follow them.
  useEffect(() => {
    const onChange = () => setPrefs(loadAttentionSettings());
    window.addEventListener("lc-attention-settings", onChange);
    return () => window.removeEventListener("lc-attention-settings", onChange);
  }, []);
  const update = (patch: Partial<typeof prefs>) => {
    const next = { ...loadAttentionSettings(), ...patch };
    setPrefs(next);
    saveAttentionSettings(next);
  };
  const policies: Array<{ v: SoundPolicy; label: string; hint: string }> = [
    { v: "always", label: "Always", hint: "every finished turn and every question, even while you are looking at the pane" },
    { v: "unattended", label: "Only when I am not looking", hint: "the window is unfocused, or it is not the active pane" },
    { v: "off", label: "Off", hint: "no attention sounds — the look still changes" },
  ];
  return (
    <>
      <Section
        title="Sound"
        badge={<ScopeBadge scope="app" />}
        hint="A pane that finished its turn or waits for a decision always changes its dot and line, rings its project in the sidebar and counts in the window title. This decides when it also makes a sound."
      >
        <div data-testid="settings-mute-sounds">
          <ToggleRow
            label="Mute all sounds"
            shortcut="Mod+Alt+M"
            description="Silences every sound, whatever is picked below; toasts still appear. The same switch as the speaker button at the bottom of the sidebar."
            on={prefs.muted}
            onToggle={() => update({ muted: !prefs.muted })}
          />
        </div>
        <div style={{ marginTop: 8 }}>
          <Segmented
            ariaLabel="When attention makes a sound"
            testId="attention-sound-policy"
            options={policies.map((p) => ({ value: p.v, label: p.label, hint: p.hint.charAt(0).toUpperCase() + p.hint.slice(1) + "." }))}
            value={prefs.soundPolicy}
            onChange={(v) => update({ soundPolicy: v })}
          />
        </div>
        {/* T1850: one preview per event - each has its own sound (set A, wood / marimba), and a
            sound nobody has heard on purpose is one nobody recognises when it matters. */}
        <div className="lc-set-actions" style={{ marginTop: 12 }} data-testid="sound-previews">
          {SOUND_PREVIEWS.map((p) => (
            <button
              key={p.event}
              type="button"
              className="btn-ghost"
              onClick={() => attentionSound.preview(p.event)}
              title={`Play the '${p.label}' sound`}
              data-testid={`sound-preview-${p.event}`}
            >
              <Play size={11} aria-hidden /> {p.label}
            </button>
          ))}
        </div>
      </Section>

      <NotificationsSection prefs={prefs} update={update} />
    </>
  );
}
