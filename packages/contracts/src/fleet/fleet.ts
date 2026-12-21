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
  pendingApprovalsCount: z.number().int().nonnegative(),
  todayCostUsd: z.number().nonnegative(),
  todayCostComplete: z.boolean().optional(),
  vpnState: FleetVpnStateSchema.nullable().optional(),
  vpnProfile: z.string().nullable().optional(),
  vpnCountry: z.string().nullable().optional(),
  vpnExitIp: z.string().nullable().optional(),
  vpnLocked: z.boolean().optional(),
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

