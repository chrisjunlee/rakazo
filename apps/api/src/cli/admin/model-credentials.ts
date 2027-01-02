import { ORPCError } from "@orpc/server";
import { OPENAI_COMPATIBLE_PROVIDER_ID } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import { accountPreferencesChangesScope, recordSecurityEvent, spaceChangesTopic } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import type { RefreshOpenAiCompatibleResult } from "../../models/model-credentials.js";
import { refreshOpenAiCompatibleCredential } from "../../models/model-credentials.js";
import type { AdminCommand, AdminContext, AdminResult } from "./admin-command.js";
import { AdminCommandError } from "./admin-command.js";

const CREDENTIAL_ID = /^[A-Za-z0-9_-]{1,128}$/;

function validCredentialId(value: string | undefined): string | null {
  if (!value || !CREDENTIAL_ID.test(value)) return null;
  return value;
}

export const modelCredentialsRefreshCommand: AdminCommand = {
  path: ["model-credentials", "refresh"],
  usage: "<credential-id> | --all",
  flags: ["all"],
  parse: (args, flags) => {
    if (flags.all === true) {
      if (args.length > 0) return null;
      return (context) => refreshAllModelCredentials(context);
    }
    if (args.length !== 1) return null;
    const credentialId = validCredentialId(args[0]);
    if (!credentialId) return null;
    return (context) => refreshModelCredential(context, credentialId);
  },
};

async function ownerSpaceId(context: AdminContext, userId: string): Promise<string> {
  const member = await context.prisma.spaceMember.findFirst({
    where: { userId },
    select: { spaceId: true },
    orderBy: { createdAt: "asc" },
  });
  return member?.spaceId ?? "";
}

async function notifyModelRefresh(
  context: AdminContext,
  userId: string,
  spaceId: string,
  credentialIds: readonly string[],
) {
  for (const credentialId of credentialIds) {
    await recordSecurityEvent({
      type: "credential.changed",
      userId,
      ...(spaceId ? { spaceId } : {}),
      metadata: {
        procedure: "admin.models.refresh",
        kind: "model",
        credentialId,
        by: "operator",
      },
    });
  }
  if (context.realtime) {
    await bestEffort(
      "publish model credential refresh",
      context.realtime.publish(
        spaceChangesTopic(accountPreferencesChangesScope(userId)),
        "preferences",
      ),
    );
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatSingleResult(result: RefreshOpenAiCompatibleResult): string {
  if (!result.updated) {
    return `No model metadata changes for ${result.credentialId} (${result.label}; probed ${result.probedCount})`;
  }
  return `Refreshed ${result.credentialId} (${result.label}): updated ${result.changedCount} model(s) [${result.changedModelIds.join(", ")}]`;
}

export async function refreshModelCredential(
  context: AdminContext,
  credentialId: string,
): Promise<AdminResult> {
  const credential = await context.prisma.userModelCredential.findFirst({
    where: { id: credentialId },
    select: { id: true, userId: true },
  });
  if (!credential) throw new AdminCommandError("No model connection has that id");
  const spaceId = await ownerSpaceId(context, credential.userId);
  let result: RefreshOpenAiCompatibleResult;
  try {
    result = await refreshOpenAiCompatibleCredential(
      { prisma: context.prisma, secrets: context.secrets, env: context.env },
      { userId: credential.userId, spaceId },
      credential.id,
      { signal: context.signal },
    );
  } catch (error) {
    if (error instanceof ORPCError || error instanceof ClientError) {
      throw new AdminCommandError(error.message);
    }
    throw error;
  }
  if (result.updated) {
    await notifyModelRefresh(context, credential.userId, spaceId, [credential.id]);
  }
  return {
    text: formatSingleResult(result),
    json: result,
  };
}

export async function refreshAllModelCredentials(context: AdminContext): Promise<AdminResult> {
  const credentials = await context.prisma.userModelCredential.findMany({
    where: { provider: OPENAI_COMPATIBLE_PROVIDER_ID },
    select: { id: true, userId: true, provider: true, label: true },
    orderBy: [{ userId: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });
  const spaceIds = new Map<string, string>();
  const updatedByUser = new Map<string, string[]>();
  const results: Array<Record<string, unknown>> = [];
  let refreshedCount = 0;
  let unchangedCount = 0;
  let failedCount = 0;

  for (const credential of credentials) {
    let spaceId = spaceIds.get(credential.userId);
    if (spaceId === undefined) {
      spaceId = await ownerSpaceId(context, credential.userId);
      spaceIds.set(credential.userId, spaceId);
    }
    try {
      const result = await refreshOpenAiCompatibleCredential(
        { prisma: context.prisma, secrets: context.secrets, env: context.env },
        { userId: credential.userId, spaceId },
        credential.id,
        { signal: context.signal },
      );
      if (result.updated) {
        refreshedCount += 1;
        const list = updatedByUser.get(credential.userId) ?? [];
        list.push(credential.id);
        updatedByUser.set(credential.userId, list);
      } else {
        unchangedCount += 1;
      }
      results.push({ ok: true, ...result });
    } catch (error) {
      failedCount += 1;
      results.push({
        ok: false,
        credentialId: credential.id,
        provider: credential.provider,
        label: credential.label,
        error: errorMessage(error),
      });
    }
  }

  for (const [userId, credentialIds] of updatedByUser) {
    await notifyModelRefresh(context, userId, spaceIds.get(userId) ?? "", credentialIds);
  }

  if (failedCount > 0) {
    process.exitCode = 1;
  }

  const lines = results.map((entry) => {
    if (entry.ok !== true) {
      return `FAILED ${String(entry.credentialId)} (${String(entry.label)}): ${String(entry.error)}`;
    }
    return formatSingleResult(entry as RefreshOpenAiCompatibleResult);
  });
  const summary = `Checked ${credentials.length} OpenAI-compatible connection(s): ${refreshedCount} updated, ${unchangedCount} unchanged, ${failedCount} failed`;

  return {
    text: lines.length ? `${lines.join("\n")}\n${summary}` : summary,
    json: {
      total: credentials.length,
      refreshedCount,
      unchangedCount,
      failedCount,
      results,
    },
  };
}
