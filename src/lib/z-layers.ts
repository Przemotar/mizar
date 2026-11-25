// T1861 (s850) - ONE stacking scale for everything that floats over the app.
//
// Before it, every overlay picked its own number (60, 120, 200, 220, 300, 1000, 1100, 9999), and a
// confirm opened from the Project settings dialog (z-[60]) rendered UNDER it (1000). The rule now:
//   popover  - menus, pickers, dropdowns anchored in the page
//   overlay  - full-window layers that are not the Dialog shell (search, resume, lightbox, inspectors)
//   dialog   - the Dialog shell: each dialog claims the next layer above every dialog still open,
//              so a confirm raised from a dialog is always above it, whoever opened first
//   dialogPopover - a menu opened from inside a dialog and portalled to <body> (B367: the Recent
//              sessions' Project picker drew under its dialog), above every dialog layer
//   gate     - app-blocking gates (Claude Code missing, sign-in), above everything
// Values inside a dialog panel are local to that panel's stacking context and do not need this.

export const Z = {
  popover: 200,
  overlay: 500,
  dialog: 1000,
  dialogPopover: 1500,
  gate: 9000,
} as const;

const STEP = 10;
let open = 0;
let top = 0;

/** Claim the layer above every dialog layer still held. Pair with `releaseDialogLayer`. */
export function claimDialogLayer(): number {
  if (open === 0) top = 0;
  open += 1;
  top += 1;
  return Z.dialog + top * STEP;
}

export function releaseDialogLayer(): void {
  open = Math.max(0, open - 1);
}
