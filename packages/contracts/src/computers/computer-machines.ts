import * as z from "zod";
import { Id } from "../ids.js";
import { ComputerProviderDescriptorSchema, ComputerStatusSchema } from "./computer.js";

/** Error code returned when deleting a machine that still has bots assigned without reassignment. */
export const COMPUTER_MACHINE_IN_USE_ERROR = "MACHINE_IN_USE";

/** Error code returned when a team-mode bot selects a specific machine without promoting to dedicated. */
export const COMPUTER_TEAM_REQUIRES_DEDICATED_ERROR = "TEAM_REQUIRES_DEDICATED";

const ComputerMachineSwitchModeSchema = z.enum(["switch_now", "next_start"]);

/** Per-bot non-secret resource overrides. Absent fields inherit the machine's defaults. */
export const ComputerResourceOverridesSchema = z.object({
  cpuLimit: z.string().trim().min(1).max(32).optional(),
  memoryLimit: z.string().trim().min(1).max(32).optional(),
  processLimit: z.string().trim().min(1).max(32).optional(),
  computerImage: z.string().trim().min(1).max(255).optional(),
});
export type ComputerResourceOverrides = z.infer<typeof ComputerResourceOverridesSchema>;

/** Non-secret default metadata stored alongside a deployment computer machine. */
export const ComputerMachineDefaultsSchema = ComputerResourceOverridesSchema.extend({
  project: z.string().trim().min(1).max(64).optional(),
});
export type ComputerMachineDefaults = z.infer<typeof ComputerMachineDefaultsSchema>;

/** Summary of a deployment computer machine (DB-backed UI entry or synthetic env:* entry). */
export const ComputerMachineSummarySchema = z.object({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(64),
  providerKind: z.string().min(1).max(64),
  displayName: z.string().min(1).max(128),
  source: z.enum(["env", "ui"]),
  locality: z.enum(["local", "remote"]),
  hostAddress: z.string().min(1).nullable(),
  isDefault: z.boolean(),
  assignedBotCount: z.number().int().nonnegative(),
  defaults: ComputerMachineDefaultsSchema,
  supportsResourceOverrides: z.boolean(),
  supportsVpn: z.boolean(),
});
export type ComputerMachineSummary = z.infer<typeof ComputerMachineSummarySchema>;

/** Editable detail view of a UI-managed computer machine; never returns plaintext secrets. */
export const ComputerMachineDetailSchema = ComputerMachineSummarySchema.extend({
  values: z.record(z.string(), z.string()),
  savedSecrets: z.record(z.string(), z.boolean()),
});
export type ComputerMachineDetail = z.infer<typeof ComputerMachineDetailSchema>;

/** Result of a live connectivity check against a candidate or saved computer machine. */
export const ComputerMachineTestResultSchema = z.object({
  ok: z.boolean(),
  latencyMs: z.number().int().nonnegative(),
  hostAddress: z.string().min(1).nullable().optional(),
  message: z.string().optional(),
  details: z
    .object({
      project: z.string().optional(),
      instanceCount: z.number().int().nonnegative().optional(),
    })
    .optional(),
});
export type ComputerMachineTestResult = z.infer<typeof ComputerMachineTestResultSchema>;

export const ComputerMachineListResultSchema = z.object({
  machines: z.array(ComputerMachineSummarySchema),
  defaultMachineId: z.string().min(1).max(128),
  canManage: z.boolean(),
  providers: z.array(ComputerProviderDescriptorSchema),
});
export type ComputerMachineListResult = z.infer<typeof ComputerMachineListResultSchema>;

const MachineValuesSchema = z.record(z.string().max(64), z.string().max(16_384));

export const ComputerMachineTestInputSchema = z.object({
  providerKind: z.string().trim().min(1).max(64),
  values: MachineValuesSchema.default({}),
  /** Reuse saved secrets from an existing machine when editing without re-pasting them. */
  machineId: z.string().trim().min(1).max(128).optional(),
});
export type ComputerMachineTestInput = z.infer<typeof ComputerMachineTestInputSchema>;

export const ComputerMachineCreateInputSchema = z.object({
  name: z.string().trim().min(1).max(64),
  providerKind: z.string().trim().min(1).max(64),
  values: MachineValuesSchema.default({}),
  defaults: ComputerMachineDefaultsSchema.optional(),
  isDefault: z.boolean().optional(),
  verify: z.boolean().optional(),
});
export type ComputerMachineCreateInput = z.infer<typeof ComputerMachineCreateInputSchema>;

export const ComputerMachineUpdateInputSchema = z.object({
  id: z.string().trim().min(1).max(128),
  name: z.string().trim().min(1).max(64).optional(),
  values: MachineValuesSchema.optional(),
  defaults: ComputerMachineDefaultsSchema.optional(),
  isDefault: z.boolean().optional(),
  verify: z.boolean().optional(),
});
export type ComputerMachineUpdateInput = z.infer<typeof ComputerMachineUpdateInputSchema>;

export const ComputerMachineSetDefaultInputSchema = z.object({
  machineId: z.string().trim().min(1).max(128),
});
export type ComputerMachineSetDefaultInput = z.infer<typeof ComputerMachineSetDefaultInputSchema>;

export const ComputerMachineDeleteInputSchema = z.object({
  id: z.string().trim().min(1).max(128),
  reassignToMachineId: z.string().trim().min(1).max(128).optional(),
});
export type ComputerMachineDeleteInput = z.infer<typeof ComputerMachineDeleteInputSchema>;

/** Input for lossless /home migration of a bot's computer to another machine or override set. */
export const SwitchBotComputerMachineInputSchema = z.object({
  botId: Id,
  machineId: z.string().trim().min(1).max(128).nullable(),
  overrides: ComputerResourceOverridesSchema.nullable().optional(),
  mode: ComputerMachineSwitchModeSchema.default("switch_now"),
  enableDedicatedIfTeam: z.boolean().optional(),
  allowLastSavedFallback: z.boolean().optional(),
});
export type SwitchBotComputerMachineInput = z.infer<typeof SwitchBotComputerMachineInputSchema>;

/** Result of a lossless /home switch to a target computer machine. */
export const SwitchBotComputerMachineResultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("saved"),
    botId: Id,
    machineId: z.string().min(1).max(128).nullable(),
    overrides: ComputerResourceOverridesSchema.nullable(),
    promotedToDedicated: z.boolean().optional(),
  }),
  z.object({
    status: z.literal("pending_restart"),
    botId: Id,
    computerId: Id,
    machineId: z.string().min(1).max(128).nullable(),
    overrides: ComputerResourceOverridesSchema.nullable(),
  }),
  z.object({
    status: z.literal("save_failed"),
    botId: Id,
    computerId: Id,
    reason: z.string().min(1),
    lastSavedAt: z.string().nullable(),
    canFallbackToLastSaved: z.boolean(),
  }),
  z.object({
    status: z.literal("switched"),
    botId: Id,
    computerId: Id,
    machineId: z.string().min(1).max(128).nullable(),
    overrides: ComputerResourceOverridesSchema.nullable(),
    homeRevision: z.string().nullable(),
    computerStatus: ComputerStatusSchema,
    usedLastSavedFallback: z.boolean().optional(),
  }),
]);
export type SwitchBotComputerMachineResult = z.infer<typeof SwitchBotComputerMachineResultSchema>;
