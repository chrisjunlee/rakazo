import { z } from "zod";

/** Icons a person can give the installed app on their own device. The first is the one it ships with. */
export const APP_ICONS = [
  "default",
  "sunglasses",
  "headphones",
  "beanie",
  "cap",
  "tie",
  "bow-tie",
  "scarf",
  "flower",
  "sprout",
  "feet",
  "hyrax",
] as const;

export type AppIcon = (typeof APP_ICONS)[number];

export const DEFAULT_APP_ICON: AppIcon = "default";

export const AppIconSchema = z.enum(APP_ICONS);

export function isAppIcon(value: unknown): value is AppIcon {
  return (APP_ICONS as readonly unknown[]).includes(value);
}

/** The sizes an install reads from the web manifest; nothing draws a larger one. */
export const APP_ICON_SIZES = [192, 512] as const;

/**
 * Where the web app serves one icon at one size. The shipped icon is the brand art the build
 * already writes at the top of the site, so only the others get their own files.
 */
export function appIconSrc(icon: AppIcon, size: (typeof APP_ICON_SIZES)[number]): string {
  return icon === DEFAULT_APP_ICON ? `/icon-${size}.png` : `/app-icons/${icon}-${size}.png`;
}

/** A host as an icon lookup writes it: lower case, no port, no brackets, no trailing dot. */
function hostKey(host: string): string {
  const lower = host.trim().toLowerCase();
  const closed = lower.startsWith("[") ? lower.indexOf("]") : -1;
  const bare =
    closed === -1
      ? // One colon separates a port; more mean a bare IPv6 address, which has none.
        lower.split(":").length === 2
        ? (lower.split(":", 1)[0] ?? "")
        : lower
      : lower.slice(1, closed);
  return bare.replace(/\.$/, "");
}

/**
 * The icon an instance wears when nobody chose one: its address decides, so two instances served
 * from different addresses differ without any setup. FNV-1a, so the same address always agrees.
 */
export function appIconForHost(host: string | undefined): AppIcon {
  let hash = 0x811c9dc5;
  for (const character of hostKey(host ?? "")) {
    hash ^= character.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return APP_ICONS[hash % APP_ICONS.length] ?? DEFAULT_APP_ICON;
}

/**
 * What this instance's manifest advertises: what an admin saved for the deployment, else the one
 * an operator pinned with `RAKAZO_APP_ICON`, else the one its address derives.
 */
export function resolveAppIcon(options: {
  host: string | undefined;
  saved?: AppIcon | null;
  environment?: unknown;
}): AppIcon {
  if (options.saved) return options.saved;
  if (isAppIcon(options.environment)) return options.environment;
  return appIconForHost(options.host);
}

/**
 * Where the API answers the icon this deployment saved. The web server reads it to build the
 * manifest, so the answer is public: an icon name says nothing about the people using it.
 */
export const DEPLOYMENT_APP_ICON_PATH = "/api/deployment/app-icon";

/** The deployment's saved choice, as the server defaults page reads and writes it. */
export const DeploymentAppIconSchema = z.object({ saved: AppIconSchema.nullable() });
