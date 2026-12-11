import { getDeploymentAppIcon, setDeploymentAppIcon } from "../deployment/app-icon.js";
import type { RouterContext } from "./context.js";

export function appIconRoutes(ctx: RouterContext) {
  const { deps, authed } = ctx;
  return {
    appIcon: {
      get: authed.appIcon.get.handler(({ context }) => getDeploymentAppIcon(deps, context.actor)),
      set: authed.appIcon.set.handler(({ context, input }) =>
        setDeploymentAppIcon(deps, context.actor, input.icon),
      ),
    },
  };
}
