import * as z from "zod";
import { Id } from "../ids.js";
import { ToolQuestionValueSchema } from "../integrations/tool-question.js";

const FleetRunStatusSchema = z.enum([
  "idle",
  "working",
  "waiting_input",
  "waiting_takeover",
  "failed",
]);
export type FleetRunStatus = z.infer<typeof FleetRunStatusSchema>;

const FleetVpnStateSchema = z.enum(["off", "vpn", "blocked", "fallback"]);

const FleetHelperStatusSchema = z.enum(["running", "blocked", "done", "failed", "stopped"]);
export type FleetHelperStatus = z.infer<typeof FleetHelperStatusSchema>;

const FleetHelperBaseSummarySchema = z.object({
  runId: Id,
  botId: Id,
  spaceId: Id,
  threadId: Id,
  sourceMessageId: Id.nullable(),
  agentId: z.string().nullable(),
  name: z.string(),
  task: z.string(),
  status: FleetHelperStatusSchema,
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  unseen: z.boolean(),
  parentRunId: Id.nullable().optional(),
  depth: z.number().int().min(1).max(2).optional(),
});

export type FleetHelperSummary = z.infer<typeof FleetHelperBaseSummarySchema> & {
  children?: FleetHelperSummary[];
};

export const FleetHelperSummarySchema: z.ZodType<FleetHelperSummary> =
  FleetHelperBaseSummarySchema.extend({
    children: z.lazy(() => z.array(FleetHelperSummarySchema)).optional(),
  });
export type SidebarHelperSummary = FleetHelperSummary;

const FleetBotSummarySchema = z.object({
  botId: Id,
  spaceId: Id,
  spaceName: z.string(),
  threadId: Id.nullable(),
  name: z.string(),
  description: z.string().nullable(),
  color: z.string().nullable(),
  avatarArtifactId: Id.nullable(),
  modelId: z.string().nullable().optional(),
  computerId: Id.nullable(),
  computerMode: z.enum(["team", "dedicated"]).nullable(),
  computerState: z.string().nullable(),
  runStatus: FleetRunStatusSchema,
  activeRunId: Id.nullable(),
  activeRunTrigger: z.string().nullable(),
  unreadCount: z.number().int().nonnegative(),
  lastCompletedRunAt: z.string().nullable().optional(),
  lastReadAt: z.string().nullable().optional(),
  hasUnseenCompletedRun: z.boolean().optional(),
  pendingApprovalsCount: z.number().int().nonnegative(),
  todayCostUsd: z.number().nonnegative(),
  todayCostComplete: z.boolean().optional(),
  vpnState: FleetVpnStateSchema.nullable().optional(),
  vpnProfile: z.string().nullable().optional(),
  vpnCountry: z.string().nullable().optional(),
  vpnExitIp: z.string().nullable().optional(),
  vpnLocked: z.boolean().optional(),
  helpers: z.array(FleetHelperSummarySchema).optional(),
  updatedAt: z.string(),
});
export type FleetBotSummary = z.infer<typeof FleetBotSummarySchema>;

const FleetOverviewSummarySchema = z.object({
  totalBots: z.number().int().nonnegative(),
  workingCount: z.number().int().nonnegative(),
  needsAttentionCount: z.number().int().nonnegative(),
  vpnAlertsCount: z.number().int().nonnegative(),
  todayCostUsd: z.number().nonnegative(),
  todayCostComplete: z.boolean().optional(),
  todayTimezone: z.string().optional(),
});

const FleetOverviewSchema = z.object({
  generatedAt: z.string(),
  summary: FleetOverviewSummarySchema,
  bots: z.array(FleetBotSummarySchema),
});
export type FleetOverview = z.infer<typeof FleetOverviewSchema>;

const FleetInboxItemKindSchema = z.enum(["approval", "tool_question", "takeover", "vpn_switch"]);

const FleetInboxActionSchema = z.object({
  id: z.string(),
  label: z.string(),
  variant: z.enum(["primary", "danger", "default"]).optional(),
});

const FleetInboxItemSchema = z.object({
  id: z.string(),
  kind: FleetInboxItemKindSchema,
  spaceId: Id,
  spaceName: z.string(),
  botId: Id.nullable(),
  botName: z.string().nullable(),
  groupId: Id.nullable().optional(),
  threadId: Id.nullable(),
  runId: Id.nullable(),
  messageId: Id.nullable(),
  promptId: Id.nullable(),
  title: z.string(),
  detail: z.string().nullable(),
  createdAt: z.string(),
  actions: z.array(FleetInboxActionSchema),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
export type FleetInboxItem = z.infer<typeof FleetInboxItemSchema>;

const FleetInboxResolveItemSchema = z.object({
  id: z.string().optional(),
  kind: FleetInboxItemKindSchema,
  spaceId: Id,
  botId: Id.optional(),
  threadId: Id.optional(),
  runId: Id.optional(),
  messageId: Id.optional(),
  promptId: Id.optional(),
  action: z.enum(["approve", "deny", "cancel", "done", "skip", "switch", "decline", "answer"]),
  answer: z.string().optional(),
  targetProfile: z.string().optional(),
  enableAutoFallback: z.boolean().optional(),
  values: z.record(z.string().max(64), ToolQuestionValueSchema).optional(),
});
export type FleetInboxResolveItem = z.infer<typeof FleetInboxResolveItemSchema>;

export const FleetInboxResolveRequestSchema = z.union([
  z.object({ items: z.array(FleetInboxResolveItemSchema).min(1).max(100) }),
  FleetInboxResolveItemSchema,
]);

export const CompiledSkillLanguageSchema = z.enum(["javascript", "typescript", "python", "shell"]);
export type CompiledSkillLanguage = z.infer<typeof CompiledSkillLanguageSchema>;

export const CompiledSkillSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  botId: Id,
  name: z.string().min(1).max(120),
  description: z.string().max(1_000),
  language: CompiledSkillLanguageSchema,
  entrypoint: z.string(),
  script: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastRunAt: z.string().nullable(),
  lastRunStatus: z.enum(["ok", "failed", "healing"]).nullable(),
  lastRunError: z.string().nullable(),
  runCount: z.number().int().nonnegative(),
});
export type CompiledSkill = z.infer<typeof CompiledSkillSchema>;

export const CreateCompiledSkillInputSchema = z.object({
  id: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{1,64}$/)
    .optional(),
  botId: Id,
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(1_000).default(""),
  language: CompiledSkillLanguageSchema.default("javascript"),
  script: z.string().min(1).max(200_000),
});
export type CreateCompiledSkillInput = z.infer<typeof CreateCompiledSkillInputSchema>;

export const RunCompiledSkillInputSchema = z.object({
  botId: Id,
  args: z.array(z.string().max(500)).max(20).optional(),
  autoHeal: z.boolean().optional(),
});
export type RunCompiledSkillInput = z.infer<typeof RunCompiledSkillInputSchema>;

export const RunCompiledSkillResultSchema = z.object({
  ok: z.boolean(),
  skillId: z.string(),
  botId: Id,
  exitCode: z.number().int(),
  stdout: z.string(),
  stderr: z.string(),
  durationMs: z.number().nonnegative(),
  tokenCostUsd: z.literal(0),
  healingRunId: Id.nullable(),
});
export type RunCompiledSkillResult = z.infer<typeof RunCompiledSkillResultSchema>;
