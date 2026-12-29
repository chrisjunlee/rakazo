import { oc } from "@orpc/contract";
import * as z from "zod";
import { Id } from "../ids.js";
import { botId } from "../rpc/inputs.js";
import { SettingsScopeSchema } from "../settings-scope.js";
import {
  AddVpnProfilesInputSchema,
  AddVpnProfilesResultSchema,
  AWAKE_HOURS,
  BotVpnStatusSchema,
  ClearVpnCooldownInputSchema,
  ComputerHomeVersionSchema,
  ComputerProviderSettingsSchema,
  ComputerProviderUpdateSchema,
  ComputerReleaseReasonSchema,
  ComputerScreenSchema,
  ComputerSignInCompleteSchema,
  ComputerSizeSchema,
  ComputerSizeSettingSchema,
  ComputerStatsSchema,
  ComputerStatusSchema,
  ComputerUpdateSchema,
  ComputerVpnOverviewSchema,
  ResolveVpnSwitchPromptInputSchema,
  RotateComputerVpnInputSchema,
  RotateComputerVpnResultSchema,
  SetComputerVpnInputSchema,
  VpnProfileIdInputSchema,
  VpnTestResultSchema,
} from "./computer.js";
import { ComputerCommandSchema } from "./computer-command.js";
import {
  ComputerMachineCreateInputSchema,
  ComputerMachineDeleteInputSchema,
  ComputerMachineDetailSchema,
  ComputerMachineListResultSchema,
  ComputerMachineSetDefaultInputSchema,
  ComputerMachineTestInputSchema,
  ComputerMachineTestResultSchema,
  ComputerMachineUpdateInputSchema,
} from "./computer-machines.js";

const repairTarget = botId.extend({ expectedComputerId: Id.optional() });
const restartTarget = botId.extend({ expectedComputerId: Id });

export const computersRpc = {
  /** Admin choice of where new computers run, with that provider's connection settings. */
  computerProvider: {
    get: oc.output(ComputerProviderSettingsSchema),
    update: oc.input(ComputerProviderUpdateSchema).output(ComputerProviderSettingsSchema),
    /** The signed-in account's provider for Team Computers, over the default. */
    account: {
      get: oc.output(ComputerProviderSettingsSchema),
      update: oc.input(ComputerProviderUpdateSchema).output(ComputerProviderSettingsSchema),
      /** Connects a provider by signing in to it; `begin` answers where to send the browser. */
      signIn: {
        begin: oc
          .input(z.object({ provider: z.string().trim().min(1).max(64) }))
          .output(z.object({ url: z.string() })),
        complete: oc.input(ComputerSignInCompleteSchema).output(ComputerProviderSettingsSchema),
      },
    },
  },
  /** Deployment-wide computer machine pool (read-only env entries + admin-managed UI machines). */
  computerMachines: {
    list: oc.output(ComputerMachineListResultSchema),
    get: oc
      .input(z.object({ id: z.string().trim().min(1).max(128) }))
      .output(ComputerMachineDetailSchema),
    test: oc.input(ComputerMachineTestInputSchema).output(ComputerMachineTestResultSchema),
    create: oc.input(ComputerMachineCreateInputSchema).output(ComputerMachineDetailSchema),
    update: oc.input(ComputerMachineUpdateInputSchema).output(ComputerMachineDetailSchema),
    setDefault: oc
      .input(ComputerMachineSetDefaultInputSchema)
      .output(ComputerMachineListResultSchema),
    delete: oc.input(ComputerMachineDeleteInputSchema).output(ComputerMachineListResultSchema),
  },
  /** Null where sizes cannot be chosen: no plan prices them or the provider has one size. */
  cloudComputers: {
    /** Null where sizes cannot be chosen, or nothing the scope covers can be sized. */
    size: {
      get: oc
        .input(z.object({ scope: SettingsScopeSchema }))
        .output(ComputerSizeSettingSchema.nullable()),
      /** Null returns a Space to its members' own size; an account always has one. */
      set: oc
        .input(
          z
            .object({ scope: SettingsScopeSchema, size: ComputerSizeSchema.nullable() })
            .refine((input) => input.scope === "space" || input.size !== null),
        )
        .output(z.object({ ok: z.literal(true) })),
    },
  },
  computer: {
    status: oc.input(botId).output(ComputerStatusSchema),
    vpnState: oc.output(ComputerVpnOverviewSchema),
    /** Verifies host VPN prerequisites (or reports setup status). */
    setupVpn: oc.output(ComputerVpnOverviewSchema),
    setVpn: oc.input(SetComputerVpnInputSchema).output(BotVpnStatusSchema),
    /** Approves switching to a fallback VPN or declines and keeps the current state/Kill Switch. */
    resolveVpnSwitchPrompt: oc
      .input(ResolveVpnSwitchPromptInputSchema)
      .output(ComputerVpnOverviewSchema),
    /** Rotates a bot's VPN to an unused healthy profile and cools down the previous one. */
    rotateVpn: oc.input(RotateComputerVpnInputSchema).output(RotateComputerVpnResultSchema),
    /** Clears cooldown state on a VPN profile so it can be selected immediately. */
    clearVpnCooldown: oc
      .input(ClearVpnCooldownInputSchema)
      .output(z.object({ ok: z.literal(true), cleared: z.boolean() })),
    /** Uploads WireGuard files for this Space's bots; each one that is valid gets a tunnel. */
    addVpnProfiles: oc.input(AddVpnProfilesInputSchema).output(AddVpnProfilesResultSchema),
    removeVpnProfile: oc.input(VpnProfileIdInputSchema).output(z.object({ ok: z.literal(true) })),
    /** Sends one request through the VPN and says where it came out. */
    testVpnProfile: oc.input(VpnProfileIdInputSchema).output(VpnTestResultSchema),
    boot: oc.input(botId).output(ComputerStatusSchema),
    keepAwake: oc
      .input(botId.extend({ computerId: Id, hours: z.literal(AWAKE_HOURS) }))
      .output(ComputerStatusSchema),
    stop: oc.input(botId).output(ComputerStatusSchema),
    /** Null where the computer is off or its provider reports no usage. */
    stats: oc.input(botId).output(ComputerStatsSchema.nullable()),
    recover: oc.input(repairTarget).output(ComputerUpdateSchema),
    reset: oc.input(repairTarget).output(ComputerStatusSchema),
    /** Force-stops the computer without saving, then boots it again; recovers a wedged one. */
    restart: oc.input(restartTarget).output(ComputerStatusSchema),
    update: oc.input(botId).output(ComputerUpdateSchema),
    updates: oc.output(z.array(ComputerUpdateSchema)),
    releaseInterrupted: oc
      .input(z.object({ id: Id, workersStopped: z.literal(true) }))
      .output(z.object({ ok: z.literal(true) })),
    dismissUpdate: oc.input(z.object({ id: Id })).output(z.object({ ok: z.literal(true) })),
    dismissDiskWarning: oc.input(botId).output(z.object({ ok: z.literal(true) })),
    /** Clears the Space's shared Team Computer browser profile (cookies, logins, cache). */
    clearSharedBrowserSessions: oc
      .input(botId)
      .output(z.object({ ok: z.literal(true), cleared: z.boolean() })),
    /** Earlier saved copies of the computer's home, newest first. */
    homeVersions: oc.input(botId).output(z.array(ComputerHomeVersionSchema)),
    /** Makes an earlier copy current; the stopped computer gets it on its next start. */
    restoreHomeVersion: oc
      .input(z.object({ botId: Id, versionId: Id }))
      .output(z.object({ ok: z.literal(true) })),
    takeover: oc
      .input(botId.extend({ existingLease: z.enum(["reject", "replace"]).optional() }))
      .output(z.object({ leaseId: Id, expiresAt: z.string() })),
    release: oc
      .input(
        z.object({
          botId: Id,
          reason: ComputerReleaseReasonSchema.optional(),
          /** The run a needs-you card answers; the release applies only while it waits on the caller. */
          runId: Id.optional(),
          /** The lease this page took; a late release from an old page leaves newer control alone. */
          leaseId: Id.optional(),
        }),
      )
      .output(z.object({ ok: z.literal(true) })),
    input: oc
      .input(
        z.object({
          botId: Id,
          kind: z.enum(["key", "pointer", "clipboard", "scroll"]),
          payload: z.record(z.string(), z.unknown()),
        }),
      )
      .output(z.object({ ok: z.literal(true) })),
    files: oc
      .input(z.object({ botId: Id, path: z.string().default("/") }))
      .output(
        z.array(z.object({ path: z.string(), kind: z.enum(["file", "dir"]), size: z.number() })),
      ),
    readFile: oc
      .input(z.object({ botId: Id, path: z.string() }))
      .output(z.object({ path: z.string(), content: z.string() })),
    downloadFile: oc
      .input(z.object({ botId: Id, path: z.string().min(1) }))
      .output(z.object({ path: z.string(), contentBase64: z.string() })),
    uploadFile: oc
      .input(
        z.object({
          botId: Id,
          path: z.string().min(1),
          contentBase64: z.string(),
        }),
      )
      .output(z.object({ ok: z.literal(true) })),
    terminalUrl: oc.input(botId).output(z.object({ url: z.string().nullable() })),
    commands: oc
      .input(botId)
      .output(z.array(ComputerCommandSchema.extend({ createdAt: z.string() }))),
    /** A `preview` read leaves the computer's sleep schedule alone. */
    screenUrl: oc
      .input(
        botId.extend({
          preview: z.boolean().optional(),
          /** Request a non-interactive screen even when the viewer holds control. */
          viewOnly: z.boolean().optional(),
          /** Fail if this page's control lease no longer owns the screen. */
          controlLeaseId: Id.optional(),
        }),
      )
      .output(ComputerScreenSchema),
    /** A still of the screen as an image data URL, or null when the computer is not running. */
    preview: oc
      .input(
        z.object({
          botId: Id,
          /** The run a needs-you card shows; no image once that run stops waiting. */
          runId: Id.optional(),
        }),
      )
      .output(z.object({ image: z.string().nullable() })),
    heartbeat: oc
      .input(botId.extend({ controlLeaseId: Id.optional(), userInput: z.boolean().optional() }))
      .output(z.object({ ok: z.literal(true) })),
  },
};
