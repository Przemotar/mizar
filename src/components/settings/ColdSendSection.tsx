// B635: Settings > New sessions > Context - from what size a send into a session whose prompt cache is
// gone asks first (lib/cold-send.ts). Claude Code does the compaction; Mizar only sets when.

import { COLD_SEND_THRESHOLDS, useColdSendStore } from "@/lib/cold-send";
import { ScopeBadge, Section, Segmented } from "./primitives";

const label = (n: number) => (n === 0 ? "Off" : `${n / 1000}k`);

export function ColdSendSection() {
  const threshold = useColdSendStore((s) => s.threshold);
  const setThreshold = useColdSendStore((s) => s.setThreshold);
  return (
    <Section
      title="Context"
      badge={<ScopeBadge scope="app" />}
      hint="How Mizar handles big sessions. Claude Code compacts an idle session over 400k tokens before its prompt cache expires (Mizar sets CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS when it starts a session, unless your environment already sets it)."
    >
      <div className="lc-set-label">Confirm a send into a cold session over</div>
      <div className="lc-set-desc">
        When a session&apos;s prompt cache has expired, its next message re-reads the whole conversation at full price. Over
        this size, the first Enter shows the re-read and its cost; a second Enter sends. Off never asks.
      </div>
      <Segmented
        ariaLabel="Confirm a send into a cold session over"
        testId="settings-cold-send"
        options={COLD_SEND_THRESHOLDS.map((n) => ({ value: String(n), label: label(n) }))}
        value={String(threshold)}
        onChange={(v) => setThreshold(Number(v))}
      />
    </Section>
  );
}
