import * as z from "zod";
import type { PrismaClient } from "../database/client.js";
import { readJsonColumn } from "../database/json-column.js";

const VpnFallbackProfilesSchema = z.array(z.string().min(1).max(64)).max(10);

type VpnSwitchPromptStatus = "pending" | "switched" | "auto_switched" | "declined" | "recovered";

/** Safely reads a computer's ordered fallback VPN profile IDs from its JSONB column. */
export function readVpnFallbackProfiles(computerId: string, raw: unknown): string[] {
  return readJsonColumn(
    VpnFallbackProfilesSchema,
    raw ?? [],
    { table: "computers", column: "vpnFallbackProfiles", id: computerId },
    { fallback: [] },
  );
}

export async function listPendingVpnSwitchPrompts(prisma: PrismaClient, spaceId: string) {
  return prisma.vpnSwitchPrompt.findMany({
    where: { spaceId, status: "pending" },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
}

/**
 * Ensures at most one pending switch prompt exists for `(computerId, failedProfile)`.
 * Returns whether a new prompt was created or its suggested fallback changed.
 */
export async function upsertPendingVpnSwitchPrompt(
  prisma: PrismaClient,
  input: {
    spaceId: string;
    computerId: string;
    botId: string | null;
    failedProfile: string;
    suggestedProfile: string | null;
    failureReason: string | null;
  },
): Promise<{ changed: boolean; promptId: string }> {
  const existing = await prisma.vpnSwitchPrompt.findFirst({
    where: {
      computerId: input.computerId,
      failedProfile: input.failedProfile,
      status: "pending",
    },
    orderBy: { createdAt: "desc" },
  });
  if (existing) {
    if (
      existing.suggestedProfile === input.suggestedProfile &&
      existing.failureReason === input.failureReason &&
      existing.botId === input.botId
    ) {
      return { changed: false, promptId: existing.id };
    }
    await prisma.vpnSwitchPrompt.update({
      where: { id: existing.id },
      data: {
        botId: input.botId,
        suggestedProfile: input.suggestedProfile,
        failureReason: input.failureReason,
      },
    });
    return { changed: true, promptId: existing.id };
  }

  // Superseded pending prompts for an earlier primary profile are closed before creating a new one.
  await prisma.vpnSwitchPrompt.updateMany({
    where: {
      computerId: input.computerId,
      status: "pending",
      failedProfile: { not: input.failedProfile },
    },
    data: { status: "recovered", resolvedAt: new Date() },
  });

  const created = await prisma.vpnSwitchPrompt.create({
    data: {
      spaceId: input.spaceId,
      computerId: input.computerId,
      botId: input.botId,
      failedProfile: input.failedProfile,
      suggestedProfile: input.suggestedProfile,
      failureReason: input.failureReason,
      status: "pending",
    },
    select: { id: true },
  });
  return { changed: true, promptId: created.id };
}

/**
 * Atomically resolves a pending prompt. Returns false if another request already resolved it.
 */
export async function resolveVpnSwitchPromptAtomic(
  prisma: PrismaClient,
  input: {
    promptId: string;
    spaceId: string;
    status: Exclude<VpnSwitchPromptStatus, "pending">;
    resolvedByUserId?: string | null;
    resolvedProfile?: string | null;
  },
): Promise<boolean> {
  const res = await prisma.vpnSwitchPrompt.updateMany({
    where: { id: input.promptId, spaceId: input.spaceId, status: "pending" },
    data: {
      status: input.status,
      resolvedByUserId: input.resolvedByUserId ?? null,
      resolvedProfile: input.resolvedProfile ?? null,
      resolvedAt: new Date(),
    },
  });
  return res.count === 1;
}

/** Closes any open prompts for a computer (e.g. primary recovered or user changed VPN manually). */
export async function resolvePendingPromptsForComputer(
  prisma: PrismaClient,
  computerId: string,
  status: Exclude<VpnSwitchPromptStatus, "pending">,
  options?: { resolvedByUserId?: string | null; resolvedProfile?: string | null },
): Promise<number> {
  const res = await prisma.vpnSwitchPrompt.updateMany({
    where: { computerId, status: "pending" },
    data: {
      status,
      resolvedByUserId: options?.resolvedByUserId ?? null,
      resolvedProfile: options?.resolvedProfile ?? null,
      resolvedAt: new Date(),
    },
  });
  return res.count;
}

/** Removes a deleted profile ID from every computer's fallback list in the given Space. */
export async function stripProfileFromFallbacks(
  prisma: PrismaClient,
  spaceId: string,
  profileId: string,
): Promise<void> {
  const computers = await prisma.computer.findMany({
    where: { spaceId },
    select: { id: true, vpnFallbackProfiles: true },
  });
  for (const computer of computers) {
    const current = readVpnFallbackProfiles(computer.id, computer.vpnFallbackProfiles);
    if (!current.includes(profileId)) continue;
    const next = current.filter((id) => id !== profileId);
    await prisma.computer.update({
      where: { id: computer.id },
      data: { vpnFallbackProfiles: next },
    });
  }
}
