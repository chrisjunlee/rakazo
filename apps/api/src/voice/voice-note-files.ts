import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { hasNoNulByte, isStepScreenshotMimeType } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { HIDDEN_ARTIFACT_MIME_TYPES } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import * as z from "zod";
import { readBoundedBody } from "../http/http-body.js";
import { VoiceNoteRequestError } from "./voice-note-errors.js";

/** Files a processing pass makes from a note's parts. */
const WORKING_FILES = ["source", "speech-source", "note.m4a", "speech.wav", "piece.ogg"];

/**
 * Each pass rebuilds these from the parts, so none outlive it. A note that failed keeps only
 * its parts while it waits for a retry, not several decoded copies of the whole recording.
 */
export async function removeNoteWorkingCopies(dir: string): Promise<void> {
  await Promise.all(
    WORKING_FILES.map((name) =>
      bestEffort("remove a voice note working file", rm(path.join(dir, name), { force: true })),
    ),
  );
}

/** The photos picked to go with a note, saved beside its parts. */
export async function readCompanionIds(dir: string): Promise<string[]> {
  try {
    const parsed = JSON.parse(await readFile(path.join(dir, "companions.json"), "utf8")) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === "string").slice(0, 8)
      : [];
  } catch {
    return [];
  }
}

/** Typed or pasted draft text staged to go in the same message as this note. */
export async function readCompanionText(dir: string): Promise<string | undefined> {
  try {
    const text = (await readFile(path.join(dir, "companion-text.txt"), "utf8")).trim();
    return text || undefined;
  } catch {
    return undefined;
  }
}

const MAX_COMPANION_TEXT_CHARS = 100_000;
const CompanionBody = z.object({
  companionArtifactIds: z.array(z.string().min(1).max(80).refine(hasNoNulByte)).max(8).optional(),
  text: z.string().max(MAX_COMPANION_TEXT_CHARS).refine(hasNoNulByte).optional(),
});

/** Validates and persists companion attachments and draft text beside the note's parts. */
export async function saveVoiceNoteCompanions(
  deps: {
    prisma: PrismaClient;
    env: { dataDir: string; maxAttachmentsPerMessage?: number };
  },
  actor: { userId: string; spaceId: string },
  row: { id: string; botId: string | null; groupId: string | null },
  request: Request,
): Promise<void> {
  const raw = await readBoundedBody(request, 256 * 1024);
  if (raw === null) throw new VoiceNoteRequestError(413, "Request body is too large.");
  if (!raw.trim()) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new VoiceNoteRequestError(400, "Invalid companion attachment payload.");
  }
  const validated = CompanionBody.safeParse(parsed);
  if (!validated.success) {
    throw new VoiceNoteRequestError(400, "Invalid companion attachment payload.");
  }
  const ids = [...new Set(validated.data.companionArtifactIds ?? [])];
  const companionText = validated.data.text?.trim() ?? "";
  if (!ids.length && !companionText) return;
  const dir = path.join(deps.env.dataDir, "voice-notes", row.id);
  if (ids.length) {
    if (
      deps.env.maxAttachmentsPerMessage !== undefined &&
      ids.length + 1 > deps.env.maxAttachmentsPerMessage
    ) {
      throw new VoiceNoteRequestError(400, "Too many files attached to this voice note.");
    }
    const found = await deps.prisma.artifact.findMany({
      where: { id: { in: ids }, spaceId: actor.spaceId, userId: actor.userId },
      select: { id: true, botId: true, groupId: true, mimeType: true },
    });
    const ok = ids.every((id) => {
      const artifact = found.find((item) => item.id === id);
      if (!artifact) return false;
      if (
        isStepScreenshotMimeType(artifact.mimeType) ||
        HIDDEN_ARTIFACT_MIME_TYPES.includes(artifact.mimeType)
      )
        return false;
      if (row.groupId) return artifact.groupId === row.groupId;
      return artifact.groupId === null && artifact.botId === row.botId;
    });
    if (!ok) {
      throw new VoiceNoteRequestError(400, "Those files cannot be sent with this voice note.");
    }
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "companions.json"), JSON.stringify(ids));
  }
  if (companionText) {
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "companion-text.txt"), companionText);
  }
}
