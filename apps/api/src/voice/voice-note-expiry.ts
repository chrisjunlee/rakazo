import type { Actor } from "@rakazo/contracts";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { runAsSystem, runAsTenant } from "@rakazo/db";

/** Voice notes exist to be transcribed: the audio is kept two weeks, the transcript for good. */
export const VOICE_NOTE_AUDIO_KEEP_MS = 14 * 24 * 60 * 60_000;

/**
 * A voice note's stored audio older than `cutoff`, matched strictly by the `voice-note:` nonce so
 * user-uploaded audio files named "Voice note ..." are never deleted.
 */
export function expiredVoiceNoteAudioWhere(cutoff: Date): Prisma.ArtifactWhereInput {
  return {
    rootArtifactId: null,
    createdAt: { lt: cutoff },
    mimeType: { startsWith: "audio/" },
    clientNonce: { startsWith: "voice-note:" },
  };
}

const EXPIRY_BATCH_SIZE = 100;
const EXPIRY_MAX_PAGES = 10;

/**
 * Deletes the audio of voice notes past their keep time, oldest first, a batch per call. The
 * message keeps its transcript; its player then says the audio has expired. Returns how many
 * recordings went.
 */
export async function expireVoiceNoteAudio(
  deps: { prisma: PrismaClient },
  actorFor: (row: { userId: string; spaceId: string }) => Promise<Actor>,
  deleteFamily: (actor: Actor, familyId: string) => Promise<unknown>,
  onError: (error: unknown) => void,
  now = Date.now(),
): Promise<number> {
  const cutoff = new Date(now - VOICE_NOTE_AUDIO_KEEP_MS);
  const baseWhere = expiredVoiceNoteAudioWhere(cutoff);
  let removed = 0;
  let cursor: { id: string; createdAt: Date } | null = null;

  const actorCache = new Map<string, Promise<Actor>>();
  const cachedActorFor = (row: { userId: string; spaceId: string }) => {
    const key = `${row.spaceId}:${row.userId}`;
    let pending = actorCache.get(key);
    if (!pending) {
      pending = actorFor(row);
      actorCache.set(key, pending);
    }
    return pending;
  };

  for (let page = 0; page < EXPIRY_MAX_PAGES && removed < EXPIRY_BATCH_SIZE; page += 1) {
    const rows = await runAsSystem("voice note: find expired audio", () =>
      deps.prisma.artifact.findMany({
        where: cursor
          ? {
              AND: [
                baseWhere,
                {
                  OR: [
                    { createdAt: { gt: cursor.createdAt } },
                    { createdAt: cursor.createdAt, id: { gt: cursor.id } },
                  ],
                },
              ],
            }
          : baseWhere,
        select: { id: true, spaceId: true, userId: true, createdAt: true },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: EXPIRY_BATCH_SIZE,
      }),
    );
    if (rows.length === 0) break;
    const last = rows[rows.length - 1]!;
    cursor = { id: last.id, createdAt: last.createdAt };

    const ids = rows.map((row) => row.id);
    // Batch unfinished check in one query instead of one count query per artifact.
    const unfinishedRows = await runAsSystem("voice note: check unfinished notes", () =>
      deps.prisma.voiceNote.findMany({
        where: { artifactId: { in: ids }, status: { not: "done" } },
        select: { artifactId: true },
      }),
    );
    const unfinishedIds = new Set(
      unfinishedRows.map((entry) => entry.artifactId).filter((id): id is string => Boolean(id)),
    );

    const clearedIds: string[] = [];
    for (const row of rows) {
      if (removed >= EXPIRY_BATCH_SIZE) break;
      if (unfinishedIds.has(row.id)) continue;
      try {
        const actor = await cachedActorFor(row);
        await runAsTenant(actor, () => deleteFamily(actor, row.id));
        clearedIds.push(row.id);
        removed += 1;
      } catch (error) {
        onError(error);
      }
    }
    if (clearedIds.length > 0) {
      await runAsSystem("voice note: forget expired audio", () =>
        deps.prisma.voiceNote.updateMany({
          where: { artifactId: { in: clearedIds } },
          data: { artifactId: null },
        }),
      );
    }
    if (rows.length < EXPIRY_BATCH_SIZE) break;
  }
  return removed;
}
