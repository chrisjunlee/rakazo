import { mergeSoundCues } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";

/** Merge a partial cue patch onto the stored map. No patch leaves the column alone. */
export async function mergedAccountSoundCues(
  prisma: PrismaClient,
  userId: string,
  patch: Record<string, boolean> | undefined,
): Promise<Record<string, boolean> | undefined> {
  if (!patch) return undefined;
  const row = await prisma.user.findUnique({
    where: { id: userId },
    select: { soundCues: true },
  });
  return mergeSoundCues(row?.soundCues, patch);
}
