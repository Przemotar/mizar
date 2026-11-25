// B183 (12): an inline copy button's label with the B103 morph (lib/use-copied.ts): "Copy" turns
// into a popping check and "Copied", and back. Keyed by the state, so the enter plays only once the
// button has been used (`swapClass`); Motion Off swaps the words without the motion.

import type { ReactNode } from "react";
import { Check } from "lucide-react";

export function CopySwap({
  copied,
  swapClass,
  idle = "Copy",
  iconOnly = false,
  size = 11,
}: {
  copied: boolean;
  swapClass: string | undefined;
  idle?: ReactNode;
  /** Only the check (an icon button), no word. */
  iconOnly?: boolean;
  size?: number;
}) {
  return (
    <span key={copied ? "copied" : "copy"} className={swapClass} style={{ display: "inline-flex", alignItems: "center" }}>
      {copied ? (
        <>
          <Check size={size} aria-hidden className="lc-copy-check" style={iconOnly ? undefined : { marginRight: 3 }} />
          {!iconOnly && "Copied"}
        </>
      ) : (
        idle
      )}
    </span>
  );
}
