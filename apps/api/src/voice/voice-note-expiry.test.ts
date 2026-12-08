import type { Actor } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import {
  expiredVoiceNoteAudioWhere,
  expireVoiceNoteAudio,
  VOICE_NOTE_AUDIO_KEEP_MS,
} from "./voice-note-expiry.js";

const actorFor = async (row: { userId: string; spaceId: string }) =>
  ({
    userId: row.userId,
    spaceId: row.spaceId,
    email: "member@example.test",
    isDeploymentOwner: false,
  }) as Actor;

describe("expiredVoiceNoteAudioWhere", () => {
  it("matches only voice-note clientNonce artifacts and not user files named 'Voice note ...'", () => {
    const cutoff = new Date("2026-12-01T00:00:00.000Z");
    const where = expiredVoiceNoteAudioWhere(cutoff);
    expect(where).toEqual({
      rootArtifactId: null,
      createdAt: { lt: cutoff },
      mimeType: { startsWith: "audio/" },
      clientNonce: { startsWith: "voice-note:" },
    });
    expect("OR" in where).toBe(false);
  });
});

describe("expireVoiceNoteAudio", () => {
  it("deletes expired audio for completed notes, clears artifactId, and skips unfinished notes", async () => {
    const now = Date.UTC(2026, 11, 20);
    const oldDate = new Date(now - VOICE_NOTE_AUDIO_KEEP_MS - 60_000);
    const findMany = vi.fn().mockResolvedValueOnce([
      { id: "art-done", spaceId: "space-1", userId: "user-1", createdAt: oldDate },
      { id: "art-pending", spaceId: "space-1", userId: "user-1", createdAt: oldDate },
    ]);
    const voiceFindMany = vi.fn().mockResolvedValueOnce([{ artifactId: "art-pending" }]);
    const voiceUpdateMany = vi.fn().mockResolvedValueOnce({ count: 1 });
    const prisma = {
      artifact: { findMany },
      voiceNote: { findMany: voiceFindMany, updateMany: voiceUpdateMany },
    } as unknown as PrismaClient;

    const deleteFamily = vi.fn().mockResolvedValue(undefined);
    const onError = vi.fn();

    const removed = await expireVoiceNoteAudio({ prisma }, actorFor, deleteFamily, onError, now);

    expect(removed).toBe(1);
    expect(onError).not.toHaveBeenCalled();
    expect(deleteFamily).toHaveBeenCalledTimes(1);
    expect(deleteFamily).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1" }),
      "art-done",
    );
    expect(voiceUpdateMany).toHaveBeenCalledWith({
      where: { artifactId: { in: ["art-done"] } },
      data: { artifactId: null },
    });
  });
});
