// B38 (owner 2026-09-30): the model / effort the launcher remembers for a project, said where it is
// changed, with the one way back - "Use Claude Code's setting" forgets it, and the project's own
// Claude Code settings decide again (as before B38).
//
// B254 (owner 2026-10-19, a 440 px pane: "why is there so much text? it makes a terrible mess in this
// window"; the maintainer's pick: one muted line + an (i)): the pickers' head is this ONE line - the remembered
// pick (or, with none, what a pick does here), an (i) whose tooltip holds the explanations, and the
// way back. The sentences that stood above the list live in `info`.
import { useEffect, useState } from "react";
import { Info } from "lucide-react";
import { forgetProjectPick, projectPick, projectPickLabel } from "@/lib/project-pick-memory";
import { resolvedModelName } from "@/lib/model-families";
import { toCliModelId } from "@/lib/model-id";
import { PRODUCT } from "@/lib/product";

interface Props {
  agentId: string;
  /** What a pick does here, in a few words; shown when nothing is remembered for the project. */
  scope?: string;
  /** The full explanations, one per entry, for the (i) tooltip. */
  info?: readonly string[];
}

export function ProjectPickLine({ agentId, scope, info = [] }: Props) {
  const [pick, setPick] = useState(() => projectPick(agentId));
  useEffect(() => {
    const on = () => setPick(projectPick(agentId));
    on();
    window.addEventListener("lc-project-pick-changed", on);
    return () => window.removeEventListener("lc-project-pick-changed", on);
  }, [agentId]);
  const label = pick ? projectPickLabel(pick, (m) => resolvedModelName(toCliModelId(m) ?? m)) : null;
  if (!label && !scope) return null;
  const tip = [
    ...info,
    ...(label ? [`New sessions in this project start on ${label} (remembered by ${PRODUCT}).`] : []),
  ].join("\n\n");
  return (
    <div data-testid="project-pick-line" className="lc-pick-line">
      <span className="lc-pick-line-text">
        {label ? (
          <>
            <strong>{label}</strong> remembered here
          </>
        ) : (
          scope
        )}
      </span>
      {tip && (
        <span className="lc-pick-info" tabIndex={0} role="img" aria-label={tip} title={tip} data-testid="pick-info">
          <Info size={13} aria-hidden />
        </span>
      )}
      {label && (
        <button
          type="button"
          data-testid="project-pick-forget"
          className="btn-ghost is-sm"
          onClick={() => forgetProjectPick(agentId)}
          title="Forget it: new sessions follow Claude Code's settings for this project again"
        >
          Use Claude Code's setting
        </button>
      )}
    </div>
  );
}
