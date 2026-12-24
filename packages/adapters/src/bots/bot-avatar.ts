import type { AdapterContext } from "@rakazo/adapter-kit";
import type { MessageBlock } from "@rakazo/contracts";
import {
  BOT_AVATAR_UPLOAD_MAX_BYTES,
  BOT_AVATAR_VALUE_MAX_LENGTH,
  isAttachmentImageMimeType,
  isBotAvatarValue,
} from "@rakazo/contracts";
import { artifactVisibilityFilters } from "@rakazo/db";
import type { ExecutorDeps } from "../runs/executor/executor-deps.js";

export const BOT_AVATAR_ENCODE_SIZE = 256;
const MAX_AVATAR_INPUT_DIMENSION = 2048;
const MAX_AVATAR_ANIMATED_FRAMES = 90;
const MAX_AVATAR_INPUT_PIXELS = 25_000_000;
const ANIMATED_ENCODE_LADDER = [
  { size: 192, quality: 75 },
  { size: 160, quality: 65 },
  { size: 128, quality: 55 },
  { size: 128, quality: 40 },
] as const;

export class BotAvatarEncodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BotAvatarEncodeError";
  }
}

export function attachedImageArtifactIds(blocks: MessageBlock[] | undefined): string[] {
  if (!blocks?.length) return [];
  return blocks
    .filter((block): block is Extract<MessageBlock, { kind: "image" }> => block.kind === "image")
    .map((block) => block.artifactId);
}

export async function encodeBotAvatarImage(bytes: Uint8Array): Promise<string> {
  if (bytes.byteLength === 0) {
    throw new BotAvatarEncodeError("Empty image upload.");
  }
  if (bytes.byteLength > BOT_AVATAR_UPLOAD_MAX_BYTES) {
    throw new BotAvatarEncodeError("Avatar file is too large (max 5 MB).");
  }
  // sharp is a native addon; load it only when an image is processed.
  const { default: sharp } = await import("sharp");
  let meta: Awaited<ReturnType<ReturnType<typeof sharp>["metadata"]>>;
  try {
    meta = await sharp(bytes, {
      animated: false,
      limitInputPixels: MAX_AVATAR_INPUT_PIXELS,
    }).metadata();
  } catch {
    throw new BotAvatarEncodeError("Could not read that image.");
  }

  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (width <= 0 || height <= 0) {
    throw new BotAvatarEncodeError("Could not read that image.");
  }
  if (width > MAX_AVATAR_INPUT_DIMENSION || height > MAX_AVATAR_INPUT_DIMENSION) {
    throw new BotAvatarEncodeError("Image dimensions are too large.");
  }

  const pages = meta.pages ?? 1;
  const isAnimated = pages > 1 && (meta.format === "gif" || meta.format === "webp");

  if (!isAnimated) {
    let webp: Buffer;
    try {
      webp = await sharp(bytes, { limitInputPixels: MAX_AVATAR_INPUT_PIXELS })
        .rotate()
        .resize(BOT_AVATAR_ENCODE_SIZE, BOT_AVATAR_ENCODE_SIZE, {
          fit: "cover",
          position: "centre",
        })
        .webp({ quality: 90 })
        .toBuffer();
    } catch {
      throw new BotAvatarEncodeError("Could not read that image.");
    }
    const dataUrl = `data:image/webp;base64,${webp.toString("base64")}`;
    if (dataUrl.length > BOT_AVATAR_VALUE_MAX_LENGTH) {
      throw new BotAvatarEncodeError("Avatar image is too large.");
    }
    return dataUrl;
  }

  let frameLimit = Math.min(pages, MAX_AVATAR_ANIMATED_FRAMES);
  if (width * height * frameLimit > MAX_AVATAR_INPUT_PIXELS) {
    frameLimit = Math.max(2, Math.floor(MAX_AVATAR_INPUT_PIXELS / (width * height)));
  }

  for (const step of ANIMATED_ENCODE_LADDER) {
    let webp: Buffer;
    try {
      webp = await sharp(bytes, {
        animated: true,
        pages: frameLimit,
        limitInputPixels: MAX_AVATAR_INPUT_PIXELS,
      })
        .resize(step.size, step.size, {
          fit: "cover",
          position: "centre",
        })
        .webp({
          quality: step.quality,
          effort: 4,
          smartSubsample: true,
          loop: meta.loop ?? 0,
        })
        .toBuffer();
    } catch {
      throw new BotAvatarEncodeError("Could not encode that animation.");
    }
    const dataUrl = `data:image/webp;base64,${webp.toString("base64")}`;
    if (dataUrl.length <= BOT_AVATAR_VALUE_MAX_LENGTH) {
      return dataUrl;
    }
  }

  throw new BotAvatarEncodeError("That animation is too long or complex. Try a shorter clip.");
}

export async function resolveUpdateBotAvatar(input: {
  color?: unknown;
  artifactId?: unknown;
  useAttachedImage?: unknown;
  sourceImageArtifactIds: readonly string[];
  loadArtifact: (id: string) => Promise<Uint8Array | null>;
}): Promise<{ color: string } | { error: string }> {
  const artifactId =
    typeof input.artifactId === "string" && input.artifactId.trim()
      ? input.artifactId.trim()
      : undefined;
  const useAttachedImage = input.useAttachedImage === true;
  const color = typeof input.color === "string" ? input.color.trim() : undefined;

  const imageId =
    artifactId ?? (useAttachedImage ? input.sourceImageArtifactIds.at(-1) : undefined);

  if (imageId) {
    const bytes = await input.loadArtifact(imageId);
    if (!bytes) {
      return { error: "Image is not in this space or is not an attached picture." };
    }
    try {
      return { color: await encodeBotAvatarImage(bytes) };
    } catch {
      return { error: "Could not use that image as an avatar." };
    }
  }

  if (useAttachedImage) {
    return { error: "No attached image on this message." };
  }

  if (color !== undefined) {
    if (!isBotAvatarValue(color)) {
      return {
        error:
          "color must be a hex value, an encoded shape like #8B5CF6::shape_3, or a data image.",
      };
    }
    return { color };
  }

  return { error: "missing" };
}

/** Reads an image artifact of the space as bytes, or null when it is missing or not an image. */
export function spaceImageLoader(
  deps: Pick<ExecutorDeps, "prisma" | "artifacts">,
  spaceId: string,
  context: AdapterContext,
  userId?: string,
) {
  return async (id: string) => {
    if (!deps.artifacts) return null;
    const actorUserId = userId ?? context.userId;
    const visibility = actorUserId
      ? await artifactVisibilityFilters(deps.prisma, { spaceId, userId: actorUserId })
      : [];
    const row = await deps.prisma.artifact.findFirst({
      where: { id, spaceId, ...(visibility.length ? { AND: visibility } : {}) },
      select: { mimeType: true, storageKey: true },
    });
    if (!row || !isAttachmentImageMimeType(row.mimeType)) return null;
    try {
      return await deps.artifacts.get(row.storageKey, context);
    } catch {
      return null;
    }
  };
}
