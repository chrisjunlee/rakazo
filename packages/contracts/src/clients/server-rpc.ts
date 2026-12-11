import { oc } from "@orpc/contract";
import * as z from "zod";
import { AppIconSchema, DeploymentAppIconSchema } from "./app-icons.js";
import {
  DeploymentSettingsSchema,
  ServerUpdateCheckSchema,
  ServerUpdateRequestSchema,
  ServerUpdateRunSchema,
  ServerUpdateStatusSchema,
} from "./server-updates.js";

export const serverRpc = {
  /**
   * The icon every install of this deployment wears. Null lets each instance's address pick one,
   * so two Rakazo installations never share an icon by accident.
   */
  appIcon: {
    get: oc.output(DeploymentAppIconSchema),
    set: oc.input(z.object({ icon: AppIconSchema.nullable() })).output(DeploymentAppIconSchema),
  },
  deployment: {
    get: oc.output(DeploymentSettingsSchema),
    update: oc
      .input(
        z.object({
          signupsEnabled: z.boolean().optional(),
          signupAllowlist: z.array(z.string()).optional(),
          computerHost: z.enum(["docker", "this-mac"]).nullable().optional(),
        }),
      )
      .output(DeploymentSettingsSchema),
  },
  /**
   * Deployment-owner product updates. When the Compose updater sidecar is reachable, these proxy
   * to its `/state` `/plan` `/apply` contract. Rollback stays on the sidecar for ops only and is
   * not exposed here. Never git-fetch from the API process.
   */
  updater: {
    status: oc.output(ServerUpdateStatusSchema),
    check: oc.input(ServerUpdateRequestSchema).output(ServerUpdateCheckSchema),
    apply: oc.input(ServerUpdateRequestSchema).output(ServerUpdateRunSchema),
  },
};
