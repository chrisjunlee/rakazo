import type { MessageBlock } from "@rakazo/contracts";
import { preserveIdentitySource } from "../bots/identity-source.js";

function nonNegativeInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : undefined;
}

function subagentUsageFromPayload(
  value: unknown,
): Extract<MessageBlock, { kind: "subagent" }>["usage"] {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  const inputTokens = nonNegativeInt(record.inputTokens);
  const outputTokens = nonNegativeInt(record.outputTokens);
  const totalTokens = nonNegativeInt(record.totalTokens);
  if (inputTokens === undefined && outputTokens === undefined && totalTokens === undefined) {
    return undefined;
  }
  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
  };
}

export function subagentBlockFromPayload(
  payload: Record<string, unknown>,
): Extract<MessageBlock, { kind: "subagent" }> {
  const status = payload.status;
  const modelProvider =
    typeof payload.modelProvider === "string" && payload.modelProvider
      ? payload.modelProvider
      : undefined;
  const modelId =
    typeof payload.modelId === "string" && payload.modelId ? payload.modelId : undefined;
  const startedAt =
    typeof payload.startedAt === "string" && payload.startedAt ? payload.startedAt : undefined;
  const finishedAt =
    typeof payload.finishedAt === "string" && payload.finishedAt ? payload.finishedAt : undefined;
  const durationMs = nonNegativeInt(payload.durationMs);
  const usage = subagentUsageFromPayload(payload.usage);
  return preserveIdentitySource(
    payload,
    {
      kind: "subagent",
      agentId: String(payload.agentId ?? ""),
      name: String(payload.name ?? ""),
      task: String(payload.task ?? ""),
      status: status === "completed" || status === "failed" ? status : "running",
      progress: payload.progress ? String(payload.progress) : undefined,
      result: payload.result ? String(payload.result) : undefined,
      ...(modelProvider ? { modelProvider } : {}),
      ...(modelId ? { modelId } : {}),
      ...(startedAt ? { startedAt } : {}),
      ...(finishedAt ? { finishedAt } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
      ...(usage ? { usage } : {}),
    },
    ["name"],
  );
}
