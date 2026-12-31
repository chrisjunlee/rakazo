import type { FleetHelperStatus, FleetHelperSummary } from "@rakazo/contracts";
import { withSpaceHeaders } from "../../../lib/query/rpc";

export type { FleetHelperStatus, FleetHelperSummary };

export type FleetBotStatus = "working" | "needs_you" | "vpn_alert" | "idle" | "error";

export type FleetBotSummary = {
  botId: string;
  name: string;
  spaceId: string;
  spaceName?: string;
  color?: string;
  status: FleetBotStatus;
  rawStatus?: string;
  activeToolStep?: string | null;
  model?: string | null;
  vpnCountryCode?: string | null;
  vpnCountryName?: string | null;
  vpnExitIp?: string | null;
  vpnOpsecStatus?: "verified" | "warning" | "alert" | "off" | string | null;
  vpnAlert?: string | null;
  unreadCount: number;
  lastCompletedRunAt?: string | null;
  lastReadAt?: string | null;
  hasUnseenCompletedRun?: boolean;
  todayCostUsd: number;
  todayCostComplete?: boolean;
  needsYouCount: number;
  computerState?: string | null;
  helpers?: FleetHelperSummary[];
};

export type FleetOverview = {
  runningCount: number;
  needsYouCount: number;
  vpnAlertCount: number;
  todayCostUsd: number;
  todayCostComplete?: boolean;
  todayTimezone?: string;
  bots: FleetBotSummary[];
  updatedAt: string;
};

export type FleetInboxKind = "approval" | "tool_question" | "captcha_takeover" | "vpn_switch";
export type FleetInboxRisk = "low" | "medium" | "high";

export type FleetInboxItem = {
  id: string;
  kind: FleetInboxKind;
  botId: string;
  botName: string;
  groupId?: string;
  spaceId: string;
  spaceName?: string;
  threadId?: string;
  runId?: string;
  messageId?: string;
  promptId?: string;
  title: string;
  detail: string;
  risk: FleetInboxRisk;
  createdAt: string;
  actionHint?: string;
  isApproval?: boolean;
  isSecret?: boolean;
};

type FleetResolveRequestItem = {
  id: string;
  botId?: string;
  spaceId: string;
  threadId?: string;
  kind: FleetInboxKind;
  decision: "approve" | "deny";
  runId?: string;
  messageId?: string;
  promptId?: string;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function normalizeBotStatus(raw: Record<string, unknown>): FleetBotStatus {
  const status = asString(raw.runStatus || raw.status).toLowerCase();
  const vpnState = asString(raw.vpnState).toLowerCase();
  const vpnAlert = Boolean(
    raw.vpnAlert ||
      raw.vpnBroken ||
      status === "vpn_alert" ||
      vpnState === "blocked" ||
      vpnState === "fallback",
  );
  const needsYou =
    asNumber(raw.pendingApprovalsCount ?? raw.needsYouCount, 0) > 0 ||
    status === "needs_you" ||
    status === "waiting_input" ||
    status === "waiting_takeover" ||
    status === "needs_attention";
  if (needsYou) return "needs_you";
  if (vpnAlert) return "vpn_alert";
  if (status === "working" || status === "running" || status === "queued" || status === "thinking")
    return "working";
  if (status === "error" || status === "failed") return "error";
  return "idle";
}

function normalizeHelperStatus(value: unknown): FleetHelperStatus {
  const status = asString(value).toLowerCase();
  if (
    status === "running" ||
    status === "blocked" ||
    status === "done" ||
    status === "failed" ||
    status === "stopped"
  ) {
    return status;
  }
  if (status === "waiting_input" || status === "waiting_takeover") return "blocked";
  if (status === "queued" || status === "leased") return "running";
  if (status === "cancelled") return "stopped";
  if (status === "completed") return "done";
  return "running";
}

function normalizeHelpers(raw: unknown): FleetHelperSummary[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const helpers: FleetHelperSummary[] = [];
  for (const entry of raw) {
    const rec = asRecord(entry);
    if (!rec) continue;
    const runId = asString(rec.runId);
    const botId = asString(rec.botId);
    const spaceId = asString(rec.spaceId);
    const threadId = asString(rec.threadId);
    if (!runId || !botId || !spaceId || !threadId) continue;
    const children = normalizeHelpers(rec.children);
    const rawDepth = typeof rec.depth === "number" ? rec.depth : undefined;
    const depth = rawDepth === 1 || rawDepth === 2 ? rawDepth : undefined;
    helpers.push({
      runId,
      botId,
      spaceId,
      threadId,
      sourceMessageId: asString(rec.sourceMessageId) || null,
      agentId: asString(rec.agentId) || null,
      name: asString(rec.name, "Helper"),
      task: asString(rec.task),
      status: normalizeHelperStatus(rec.status),
      startedAt: asString(rec.startedAt) || null,
      completedAt: asString(rec.completedAt) || null,
      unseen: rec.unseen === true,
      ...(rec.parentRunId === null || typeof rec.parentRunId === "string"
        ? { parentRunId: rec.parentRunId }
        : {}),
      ...(depth !== undefined ? { depth } : {}),
      ...(children ? { children } : {}),
    });
  }
  return helpers.length > 0 ? helpers : undefined;
}

function normalizeBotSummary(raw: unknown): FleetBotSummary | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const botId = asString(rec.botId || rec.id);
  if (!botId) return null;
  const vpn = asRecord(rec.vpn);
  const unreadCount = asNumber(rec.unreadCount, rec.unread === true ? 1 : 0);
  const rawStatus = asString(rec.runStatus || rec.status);
  const needsYouCount = asNumber(
    rec.pendingApprovalsCount ?? rec.needsYouCount,
    rawStatus === "waiting_input" || rawStatus === "waiting_takeover" || rawStatus === "needs_you"
      ? 1
      : 0,
  );
  const vpnState = asString(rec.vpnState || vpn?.state);
  const vpnAlert =
    asString(rec.vpnAlert || vpn?.alert) ||
    (vpnState === "blocked"
      ? "VPN blocked"
      : vpnState === "fallback"
        ? "VPN fallback active"
        : null);
  return {
    botId,
    name: asString(rec.name, "Bot"),
    spaceId: asString(rec.spaceId, "default"),
    spaceName: asString(rec.spaceName) || undefined,
    color: asString(rec.color) || undefined,
    status: normalizeBotStatus(rec),
    rawStatus: rawStatus || undefined,
    activeToolStep: asString(rec.activeToolStep || rec.currentStep || rec.activity) || null,
    model: asString(rec.model || rec.modelId) || null,
    vpnCountryCode: asString(rec.vpnCountryCode || rec.vpnCountry || vpn?.countryCode) || null,
    vpnCountryName: asString(rec.vpnCountryName || vpn?.countryName || vpn?.country) || null,
    vpnExitIp: asString(rec.vpnExitIp || vpn?.exitIp || vpn?.ip) || null,
    vpnOpsecStatus:
      asString(rec.vpnOpsecStatus || vpnState || vpn?.opsecStatus || vpn?.status) || null,
    vpnAlert,
    unreadCount,
    lastCompletedRunAt: typeof rec.lastCompletedRunAt === "string" ? rec.lastCompletedRunAt : null,
    lastReadAt: typeof rec.lastReadAt === "string" ? rec.lastReadAt : null,
    hasUnseenCompletedRun:
      typeof rec.hasUnseenCompletedRun === "boolean" ? rec.hasUnseenCompletedRun : undefined,
    todayCostUsd: asNumber(rec.todayCostUsd ?? rec.costTodayUsd ?? rec.todaySpendUsd, 0),
    todayCostComplete: rec.todayCostComplete !== false,
    needsYouCount,
    computerState: asString(rec.computerState) || null,
    helpers: normalizeHelpers(rec.helpers),
  };
}

export async function fetchFleetOverview(signal?: AbortSignal): Promise<FleetOverview | null> {
  const response = await fetch("/api/fleet/overview", {
    method: "GET",
    credentials: "include",
    headers: withSpaceHeaders(),
    signal,
  });
  if (!response.ok) return null;
  const payload = asRecord(await response.json());
  if (!payload) return null;
  const summary = asRecord(payload.summary);
  const rawBots = Array.isArray(payload.bots)
    ? payload.bots
    : Array.isArray(payload.items)
      ? payload.items
      : [];
  const bots = rawBots
    .map(normalizeBotSummary)
    .filter((entry): entry is FleetBotSummary => entry !== null);
  const runningCount = asNumber(
    summary?.workingCount ?? payload.runningCount ?? payload.workingCount,
    bots.filter((bot) => bot.status === "working").length,
  );
  const needsYouCount = asNumber(
    summary?.needsAttentionCount ?? payload.needsYouCount ?? payload.pendingApprovalsCount,
    bots.reduce((sum, bot) => sum + bot.needsYouCount, 0),
  );
  const vpnAlertCount = asNumber(
    summary?.vpnAlertsCount ?? payload.vpnAlertCount,
    bots.filter((bot) => bot.status === "vpn_alert" || Boolean(bot.vpnAlert)).length,
  );
  const todayCostUsd = asNumber(
    summary?.todayCostUsd ?? payload.todayCostUsd ?? payload.costTodayUsd ?? payload.todaySpendUsd,
    bots.reduce((sum, bot) => sum + bot.todayCostUsd, 0),
  );
  const todayCostComplete =
    summary?.todayCostComplete === false || payload.todayCostComplete === false
      ? false
      : bots.every((bot) => bot.todayCostComplete !== false);
  const todayTimezone = asString(summary?.todayTimezone ?? payload.todayTimezone) || undefined;
  return {
    runningCount,
    needsYouCount,
    vpnAlertCount,
    todayCostUsd,
    todayCostComplete,
    todayTimezone,
    bots,
    updatedAt: asString(payload.generatedAt || payload.updatedAt, new Date().toISOString()),
  };
}

function normalizeInboxKind(raw: string): FleetInboxKind {
  const value = raw.toLowerCase();
  if (value.includes("vpn")) return "vpn_switch";
  if (value.includes("captcha") || value.includes("takeover") || value.includes("login"))
    return "captcha_takeover";
  if (value.includes("question") || value.includes("ask")) return "tool_question";
  return "approval";
}

function normalizeRisk(raw: string): FleetInboxRisk {
  const value = raw.toLowerCase();
  if (value === "high" || value === "critical") return "high";
  if (value === "medium" || value === "moderate") return "medium";
  return "low";
}

export async function fetchFleetInbox(signal?: AbortSignal): Promise<FleetInboxItem[]> {
  const response = await fetch("/api/fleet/inbox", {
    method: "GET",
    credentials: "include",
    headers: withSpaceHeaders(),
    signal,
  });
  if (!response.ok) return [];
  const payload = await response.json();
  const rec = asRecord(payload);
  const rawItems = Array.isArray(payload)
    ? payload
    : Array.isArray(rec?.items)
      ? rec.items
      : Array.isArray(rec?.inbox)
        ? rec.inbox
        : [];
  const items: FleetInboxItem[] = [];
  for (const entry of rawItems) {
    const item = asRecord(entry);
    if (!item) continue;
    const id = asString(item.id);
    const spaceId = asString(item.spaceId);
    if (!id || !spaceId) continue;
    const kind = normalizeInboxKind(asString(item.kind || item.type));
    const botId = asString(item.botId);
    if (!botId && kind !== "vpn_switch") continue;
    const metadata = asRecord(item.metadata);
    items.push({
      id,
      kind,
      botId,
      botName: asString(item.botName, kind === "vpn_switch" ? "Computer VPN" : "Bot"),
      groupId: asString(item.groupId) || undefined,
      spaceId,
      spaceName: asString(item.spaceName) || undefined,
      threadId: asString(item.threadId) || undefined,
      runId: asString(item.runId) || undefined,
      messageId: asString(item.messageId) || undefined,
      promptId: asString(item.promptId) || undefined,
      title: asString(item.title || item.summary, "Action required"),
      detail: asString(item.detail || item.description || item.prompt),
      risk: normalizeRisk(asString(item.risk || item.riskLevel, "medium")),
      createdAt: asString(item.createdAt, new Date().toISOString()),
      actionHint: asString(item.actionHint) || undefined,
      isApproval: typeof metadata?.isApproval === "boolean" ? metadata.isApproval : undefined,
      isSecret: metadata?.isSecret === true ? true : undefined,
    });
  }
  return items;
}

function wireKindForResolve(
  kind: FleetInboxKind,
): "approval" | "tool_question" | "takeover" | "vpn_switch" {
  return kind === "captcha_takeover" ? "takeover" : kind;
}

function wireActionForResolve(
  kind: FleetInboxKind,
  decision: "approve" | "deny",
): "approve" | "deny" | "cancel" | "done" | "skip" | "switch" | "decline" | "answer" {
  if (kind === "captcha_takeover") return decision === "approve" ? "done" : "cancel";
  if (kind === "vpn_switch") return decision === "approve" ? "switch" : "decline";
  if (kind === "tool_question") return decision === "approve" ? "answer" : "skip";
  return decision;
}

export async function resolveFleetInboxItems(
  items: FleetResolveRequestItem[],
): Promise<{ resolvedIds: string[]; failedIds: string[]; failedErrors: string[] }> {
  const wireItems = items.map((item) => ({
    id: item.id,
    kind: wireKindForResolve(item.kind),
    spaceId: item.spaceId,
    ...(item.botId ? { botId: item.botId } : {}),
    ...(item.threadId ? { threadId: item.threadId } : {}),
    ...(item.runId ? { runId: item.runId } : {}),
    ...(item.messageId ? { messageId: item.messageId } : {}),
    ...(item.promptId ? { promptId: item.promptId } : {}),
    action: wireActionForResolve(item.kind, item.decision),
  }));
  const response = await fetch("/api/fleet/inbox/resolve", {
    method: "POST",
    credentials: "include",
    headers: withSpaceHeaders({ "content-type": "application/json" }),
    body: JSON.stringify({ items: wireItems }),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(text || `Failed to resolve inbox items (${response.status})`);
  }
  const payload = asRecord(await response.json().catch(() => ({})));
  const failedEntries = Array.isArray(payload?.failed)
    ? payload.failed
        .map((entry) => asRecord(entry))
        .filter((entry): entry is Record<string, unknown> => entry !== null)
    : [];
  const failedFromWire =
    failedEntries.length > 0
      ? failedEntries.map((entry) => asString(entry.id)).filter((id): id is string => Boolean(id))
      : Array.isArray(payload?.failedIds)
        ? payload.failedIds.filter((id): id is string => typeof id === "string")
        : [];
  const failedErrors = failedEntries
    .map((entry) => asString(entry.error))
    .filter((message): message is string => Boolean(message));
  const failedSet = new Set(failedFromWire);
  const resolvedIds = Array.isArray(payload?.resolvedIds)
    ? payload.resolvedIds.filter((id): id is string => typeof id === "string")
    : items.map((item) => item.id).filter((id) => !failedSet.has(id));
  return { resolvedIds, failedIds: failedFromWire, failedErrors };
}

export function formatUsd(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return "$0.00";
  if (amount < 0.01) return "<$0.01";
  return `$${amount.toFixed(2)}`;
}
