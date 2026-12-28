import type { AppIcon } from "@rakazo/contracts";
import {
  DEFAULT_APP_ICON,
  DEPLOYMENT_APP_ICON_PATH,
  isAppIcon,
  resolveAppIcon,
} from "@rakazo/contracts";
import { bestEffort } from "@rakazo/logging/best-effort";
import { requireOptionalNativeModule } from "expo-modules-core";

type NativeAppIcon = {
  supported(): Promise<boolean>;
  /** Null while the app shows its primary icon. */
  current(): Promise<string | null>;
  set(name: string | null): Promise<void>;
};

/** iOS only: Android launchers need one manifest alias per icon and restart the app to switch. */
const native = () => requireOptionalNativeModule<NativeAppIcon>("RakazoAppIcon");

/** Matches the icon sets `plugins/with-alternate-app-icons.js` adds to the build. */
const ICON_SET_PREFIX = "AppIcon-";

async function appIconSupported(): Promise<boolean> {
  return (await native()?.supported()) === true;
}

export async function currentAppIcon(): Promise<AppIcon> {
  const name = await native()?.current();
  const icon = name?.startsWith(ICON_SET_PREFIX) ? name.slice(ICON_SET_PREFIX.length) : null;
  return isAppIcon(icon) ? icon : DEFAULT_APP_ICON;
}

export async function setAppIcon(icon: AppIcon): Promise<void> {
  const module = native();
  if (!module) throw new Error("This device cannot change the app icon.");
  await module.set(icon === DEFAULT_APP_ICON ? null : `${ICON_SET_PREFIX}${icon}`);
}

/** A person's own pick for this phone, kept apart from the icon so deploys never overwrite it. */
const CHOSEN_KEY = "rakazo.app-icon-chosen";

async function savedDeploymentIcon(apiBase: string): Promise<AppIcon | null> {
  const response = await fetch(`${apiBase}${DEPLOYMENT_APP_ICON_PATH}`, {
    headers: { accept: "application/json" },
  });
  if (!response.ok) return null;
  const body: unknown = await response.json();
  const icon = (body as { icon?: unknown } | null)?.icon;
  return isAppIcon(icon) ? icon : null;
}

/** What this deployment wears: an admin's saved icon, else the one its address derives. */
export async function deploymentAppIcon(apiBase: string): Promise<AppIcon> {
  const saved =
    (await bestEffort("read the deployment app icon", savedDeploymentIcon(apiBase))) ?? null;
  return resolveAppIcon({ host: new URL(apiBase).host, saved });
}

let appliedFor: string | null = null;

/** Until a phone picks its own icon it wears its deployment's, the one the web install shows. */
export async function applyDeploymentAppIcon(apiBase: string): Promise<void> {
  if (appliedFor === apiBase) return;
  appliedFor = apiBase;
  try {
    const store = await import("expo-secure-store");
    if (await store.getItemAsync(CHOSEN_KEY)) return;
    const icon = await deploymentAppIcon(apiBase);
    if (icon !== (await currentAppIcon())) await setAppIcon(icon);
  } catch (error) {
    appliedFor = null;
    throw error;
  }
}

/** Someone picked an icon for this phone, so the deployment's no longer applies here. */
export async function chooseAppIcon(icon: AppIcon): Promise<void> {
  await setAppIcon(icon);
  const store = await import("expo-secure-store");
  await store.setItemAsync(CHOSEN_KEY, icon);
}

/** A device read, not an account one: each phone keeps its own icon. */
export const appIconRead = {
  queryKey: ["device", "app-icon"] as const,
  queryFn: async () => ({ supported: await appIconSupported(), icon: await currentAppIcon() }),
};
