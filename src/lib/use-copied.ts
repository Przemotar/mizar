// B103 (8): the "Copied" confirmation morphs in instead of swapping text.
//
// `swapClass` goes on the element whose content changes, keyed by `copied` so React mounts the new
// content and the enter plays (shell.css `.lc-swap-in`). It is set only once the button has been
// used: a code block mounted by scrolling shows "Copy" without any motion.

import { useState } from "react";

export function useCopied(ms = 2000): { copied: boolean; flash: () => void; swapClass: string | undefined } {
  const [copied, setCopied] = useState(false);
  const [used, setUsed] = useState(false);
  const flash = () => {
    setCopied(true);
    setUsed(true);
    window.setTimeout(() => setCopied(false), ms);
  };
  return { copied, flash, swapClass: used ? "lc-swap-in" : undefined };
}
