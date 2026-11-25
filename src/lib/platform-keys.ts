// s836 point 14 / F13 (s835 audit) — ONE spelling per shortcut, chosen by the platform.
//
// The audit found the same binding advertised two ways: "Collapse sidebar (Ctrl+B)" in the top bar
// and "Hide sidebar (Cmd+B)" in the sidebar. On any machine one of the two was a lie, and both
// buttons did the same thing. The rest of the chrome already writes ⌘K / ⌘, on macOS, so that is
// the spelling everything follows.

export function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const p = `${navigator.platform ?? ""} ${navigator.userAgent ?? ""}`.toLowerCase();
  return p.includes("mac");
}

/** B217 stage 3: the taskbar overlay icon exists only on Windows. Same probe as `isMacPlatform`. */
export function isWindowsPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const p = `${navigator.platform ?? ""} ${navigator.userAgent ?? ""}`.toLowerCase();
  return p.includes("win");
}

/** `⌘B` on macOS, `Ctrl+B` elsewhere. */
export const SIDEBAR_SHORTCUT = isMacPlatform() ? "\u2318B" : "Ctrl+B";

/** Audit M4 (s850): one spelling for every shortcut the chrome shows. `keys` names the platform
 *  modifier `Mod` (the registry's `Ctrl` is read the same way): `Mod+Shift+F` is `Ctrl+Shift+F`
 *  on Windows / Linux and `⇧⌘F` on macOS.
 *  B327: `Control` is the Control key itself on every platform - `⌃` on macOS, `Ctrl` elsewhere -
 *  for a key the handler reads as `ctrlKey` only (Broadcast's ⌃⇧↵, where ⌘⇧↵ parks) and for
 *  Claude Code's own terminal keys (Ctrl+U). On macOS an Enter inside a combo is `↵`, as the send
 *  menu writes it; a lone `Enter` stays a word. */
export function formatShortcut(keys: string | readonly string[], mac: boolean = isMacPlatform()): string {
  const parts = typeof keys === "string" ? splitKeys(keys) : [...keys];
  if (!mac) return parts.map((p) => (p === "Mod" || p === "Control" ? "Ctrl" : p)).join("+");
  const glyph: Record<string, string> = { Mod: "⌘", Ctrl: "⌘", Control: "⌃", Shift: "⇧", Alt: "⌥" };
  if (parts.length > 1) glyph.Enter = "↵";
  // B356 (a): modifiers in Apple's order (⌃ ⌥ ⇧ ⌘), the key last - the send menu writes ⇧⌘↵ and the
  // shortcut list wrote ⌘⇧↵ for the same key.
  const rank = (g: string) => MAC_MODIFIER_ORDER.indexOf(g);
  const glyphs = parts.map((p) => glyph[p] ?? p);
  const mods = glyphs.filter((g) => rank(g) >= 0).sort((a, b) => rank(a) - rank(b));
  return [...mods, ...glyphs.filter((g) => rank(g) < 0)].join("");
}

const MAC_MODIFIER_ORDER = ["⌃", "⌥", "⇧", "⌘"];

function splitKeys(keys: string): string[] {
  if (keys === "+") return ["+"];
  if (keys.endsWith("++")) return [...keys.slice(0, -2).split("+"), "+"];
  return keys.split("+");
}
