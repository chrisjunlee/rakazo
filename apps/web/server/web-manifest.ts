import type { AppIcon } from "@rakazo/contracts/app-icons";
import { APP_ICON_SIZES, appIconSrc, DEFAULT_APP_ICON } from "@rakazo/contracts/app-icons";
import { webDarkTokens } from "@rakazo/ui-tokens";

/** The manifest an install reads, as the build emits it and the servers answer it. */
export const MANIFEST_FILE = "site.webmanifest";
export const MANIFEST_PATH = `/${MANIFEST_FILE}`;

/**
 * What the app installs as. `icon` is the one this instance wears: an admin's choice for the
 * deployment, an operator's `RAKAZO_APP_ICON`, or the one its address derives.
 */
export function webManifest(icon: AppIcon = DEFAULT_APP_ICON) {
  const icons = APP_ICON_SIZES.map((size) => ({
    src: appIconSrc(icon, size),
    sizes: `${size}x${size}`,
    type: "image/png",
  }));
  return {
    id: "/",
    name: "RockHyraxo",
    short_name: "RockHyraxo",
    description: "Your colony of always-on rock hyrax agents.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    // The app paints its own title bar (and colors it) in the strip the page is given.
    display_override: ["window-controls-overlay"],
    background_color: webDarkTokens.background,
    theme_color: webDarkTokens.background,
    // The icons are full-bleed, so the same art also works under a launcher mask.
    icons: [
      ...icons.map((icon) => ({ ...icon, purpose: "any" })),
      ...icons.map((icon) => ({ ...icon, purpose: "maskable" })),
    ],
  };
}
