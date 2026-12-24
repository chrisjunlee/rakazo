import type { StoredPreference } from "./stored-preference";
import { createStoredPreference } from "./stored-preference";

/** Also read by `public/theme.js` before first paint. */
export const TITLE_BAR_COLOR_STORAGE_KEY = "rakazo.titleBarColor";
export const TITLE_BAR_COLOR_CSS_VAR = "--title-bar-color";

/** A `#rrggbb` color, or null to follow the resolved appearance's background. */
type TitleBarColor = string | null;

export const TITLE_BAR_COLOR_PRESETS = [
  { name: "Graphite", value: "#18181b" },
  { name: "Slate", value: "#3f4b5b" },
  { name: "Navy", value: "#1e3a5f" },
  { name: "Forest", value: "#14532d" },
  { name: "Plum", value: "#4a1d4a" },
  { name: "Wine", value: "#5b1a24" },
  { name: "Sand", value: "#d6c7a1" },
  { name: "Mist", value: "#e2e8f0" },
] as const;

/** `#rgb` or `#rrggbb` in any case, written `#rrggbb` lowercase; anything else is no color. */
export function normalizeTitleBarColor(raw: string | null | undefined): TitleBarColor {
  if (raw === null || raw === undefined) return null;
  const hex = raw.trim().replace(/^#/, "").toLowerCase();
  if (/^[0-9a-f]{6}$/.test(hex)) return `#${hex}`;
  if (/^[0-9a-f]{3}$/.test(hex)) return `#${[...hex].map((digit) => digit + digit).join("")}`;
  return null;
}

const stored = createStoredPreference<TitleBarColor>({
  key: TITLE_BAR_COLOR_STORAGE_KEY,
  parse: normalizeTitleBarColor,
  serialize: normalizeTitleBarColor,
});

export const titleBarColorPreference: StoredPreference<TitleBarColor> = {
  get: stored.get,
  subscribe: stored.subscribe,
  use: stored.use,
  set: (color) => stored.set(normalizeTitleBarColor(color)),
};

/** Paints the color onto the root for the chrome element; null clears it so the theme shows through. */
export function applyTitleBarColor(
  color: TitleBarColor = titleBarColorPreference.get(),
  root: HTMLElement | null = typeof document !== "undefined" ? document.documentElement : null,
): void {
  if (!root) return;
  if (color) root.style.setProperty(TITLE_BAR_COLOR_CSS_VAR, color);
  else root.style.removeProperty(TITLE_BAR_COLOR_CSS_VAR);
}
