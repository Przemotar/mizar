// The light / dark toggle and its link to the stored theme variant (B83: moved out of App.tsx).

import { useCallback, useEffect, useState } from "react";
import { THEME_VARIANTS, applyVariant } from "@/lib/theme-variants";
import { useWindowEvent } from "./use-window-event";

export function useThemeToggle(): { isDark: boolean; toggleTheme: () => void } {
  // Theme toggle -- defaults to light per client-readiness-ux (a non-technical
  // client). If the user set dark in localStorage earlier we respect that;
  // otherwise the system preference, falling back to light.
  const [isDark, setIsDark] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    const stored = window.localStorage.getItem("theme");
    if (stored === "dark") return true;
    if (stored === "light") return false;
    // First boot: respect OS-level preference, default light
    return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
  });
  useEffect(() => {
    // s836 point 7 / F2 (measured on the real binary, s835): clicking "Light" wrote only the
    // `theme` key, while BOOT applies the stored VARIANT (`dark-stone` by default) - so the app
    // came back dark every restart and the toggle had to be pressed again, forever. The toggle now
    // moves the variant too, which closes the pair s829 only joined picker -> toggle. (B190: the
    // variant IS the light / dark pair now.)
    applyVariant(isDark ? "dark-stone" : "light-stone");
  }, [isDark]);
  // s829: Settings > Appearance > Theme and this toggle both own `theme` + the `.dark` class; a
  // pick in Settings left `isDark` stale, so the Ctrl+K toggle needed two presses. Settings
  // announces its pick; this listens.
  useWindowEvent<{ variant: string } | undefined>("lc-theme-variant-changed", (detail) => {
    const meta = THEME_VARIANTS.find((v) => v.id === detail?.variant);
    if (meta) setIsDark(meta.isDark);
  });
  const toggleTheme = useCallback(() => setIsDark((v) => !v), []);
  return { isDark, toggleTheme };
}
