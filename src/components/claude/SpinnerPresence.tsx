// B183 (5, 6): the spinner row arrives and leaves without a cut.
//
// (5) When he sends, his row rises in and the spinner row fades in right after it. Only a turn that
// started NOW fades in: a pane mounted onto a running turn (a remount, a pane back from the dock, a
// reload) shows the row at once - "live, not mounted".
// (6) When the turn ends the row fades out over 120 ms where it is instead of vanishing mid-pulse
// (usePresence keeps it for that, with its last props; Motion Off / reduced motion: instant). A new
// turn during the fade takes the row back.
import { useRef, useState, type ComponentProps } from "react";
import { SpinnerRow } from "./SpinnerRow";
import { usePresence } from "@/lib/use-presence";
import { MOTION_FAST_MS, motionEnabled } from "@/lib/motion";
import { FRESH_MS } from "@/lib/fresh-rows";

type RowProps = ComponentProps<typeof SpinnerRow>;

/** A turn that started this recently is a live start (the send that just happened). */
const startedNow = (startedAt: number) => Date.now() - startedAt < FRESH_MS;

export function SpinnerPresence({ open, ...props }: RowProps & { open: boolean }) {
  const { present, leaving } = usePresence(open, MOTION_FAST_MS);
  const last = useRef(props);
  if (open) last.current = props;
  // The turn this row decided about, and whether that turn's row fades in.
  const [seen, setSeen] = useState<number | null>(open ? props.startedAt : null);
  const [enters, setEnters] = useState(false);
  if (open && props.startedAt !== seen) {
    setSeen(props.startedAt);
    // the first render of a mounted pane is never live: `seen` starts as this turn
    setEnters(motionEnabled() && startedNow(props.startedAt));
  }
  if (!present) return null;
  const cls = leaving ? "lc-spin-leave" : enters ? "lc-spin-enter" : undefined;
  return (
    <div className={cls} data-testid="spinner-presence" data-leaving={leaving || undefined} inert={leaving || undefined}>
      <SpinnerRow {...(open ? props : last.current)} />
    </div>
  );
}
