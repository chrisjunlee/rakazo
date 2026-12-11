import type { Actor, AppIcon } from "@rakazo/contracts";
import { DEPLOYMENT_APP_ICON_PATH, isAppIcon } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { runAsSystem } from "@rakazo/db";
import type { Hono } from "hono";
import { requireAdmin } from "../auth/admins.js";
import type { RouterDeps } from "../router.js";

type AppIconDeps = Pick<RouterDeps, "prisma"> & {
  env: Pick<RouterDeps["env"], "adminEmails">;
};

/** The saved value, or null where nobody chose one: the address then picks the icon. */
export async function savedAppIcon(prisma: PrismaClient): Promise<AppIcon | null> {
  const row = await prisma.deploymentSettings.findUnique({
    where: { id: "default" },
    select: { appIcon: true },
  });
  return isAppIcon(row?.appIcon) ? row.appIcon : null;
}

export async function getDeploymentAppIcon(deps: AppIconDeps, actor: Actor) {
  await requireAdmin(deps, actor.userId);
  return { saved: await savedAppIcon(deps.prisma) };
}

/** Null goes back to letting each address pick, which is what a new deployment does. */
export async function setDeploymentAppIcon(deps: AppIconDeps, actor: Actor, icon: AppIcon | null) {
  await requireAdmin(deps, actor.userId);
  await runAsSystem("an admin chooses the deployment's app icon", () =>
    deps.prisma.deploymentSettings.upsert({
      where: { id: "default" },
      create: { id: "default", appIcon: icon },
      update: { appIcon: icon },
    }),
  );
  return { saved: icon };
}

/**
 * The web server reads this to build the manifest it serves, before anyone signs in: an icon
 * name is public, and two instances only differ if the answer does not need a session.
 */
export function mountDeploymentAppIcon(app: Hono, deps: { prisma: PrismaClient }) {
  app.get(DEPLOYMENT_APP_ICON_PATH, async (c) => {
    c.header("cache-control", "no-cache");
    return c.json({ icon: await savedAppIcon(deps.prisma) });
  });
}
