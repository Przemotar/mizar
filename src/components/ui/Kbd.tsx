import { formatShortcut } from "@/lib/platform-keys";

// Audit M4 (s850): ONE shortcut chip for the whole app. Three styles were in use (the top bar's
// kbd, the shortcuts overlay's own pill, the slash popover's inline style) and the Settings tooltip
// said "Cmd+," on Windows. `keys` is written once with `Mod` for the platform modifier
// ("Mod+Shift+F"); `end` pushes the chip to the right edge of a flex row (menus, palette rows).
interface Props {
  /** "Mod+Shift+F", or the registry's combo array (["Ctrl", "K"]). */
  keys: string | readonly string[];
  end?: boolean;
  className?: string;
}

export function Kbd({ keys, end = false, className }: Props) {
  const cls = ["lc-kbd", end ? "lc-kbd--end" : "", className ?? ""].filter(Boolean).join(" ");
  return <kbd className={cls}>{formatShortcut(keys)}</kbd>;
}
