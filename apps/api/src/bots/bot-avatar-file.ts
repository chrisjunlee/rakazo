import { createHash } from "node:crypto";
import {
  BotAvatarEncodeError,
  encodeBotAvatarImage,
  notificationIdentity,
} from "@rakazo/adapters";
import {
  BOT_AVATAR_ENCODE_PATH,
  BOT_AVATAR_FILE_PATH,
  BOT_AVATAR_UPLOAD_MAX_BYTES,
  botAvatarFileUrl,
  isBotAvatarValue,
  SMALL_BOT_AVATAR,
} from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { isSpaceOwner, runAsTenant, visibleBotWhere } from "@rakazo/db";
import type { Hono } from "hono";
import { matchesIfNoneMatch } from "../http/conditional-request.js";
import { requestBodyLimit } from "../http/request-body-limit.js";

function avatarVersion(color: string): string {
  return createHash("sha256").update(color).digest("hex").slice(0, 32);
}

function isAvatarImage(color: string): boolean {
  return color.startsWith("data:image/") && isBotAvatarValue(color);
}

/** Keep the persisted photo available to exports, notifications and older clients. */
export function rosterAvatarFile(spaceId: string, botId: string, color: string): string {
  if (!isAvatarImage(color)) return color;
  return botAvatarFileUrl(spaceId, botId, avatarVersion(color)) ?? color;
}

function avatarBot(
  prisma: PrismaClient,
  userId: string,
  spaceId: string,
  botId: string,
  scope: "session" | "listed",
) {
  return runAsTenant({ spaceId, userId }, async () => {
    const spaceOwner = await isSpaceOwner(prisma, { spaceId, userId });
    return prisma.bot.findFirst({
      where: {
        id: botId,
        spaceId,
        archivedAt: scope === "listed" ? null : undefined,
        space: {
          pausedAt: null,
          deletingAt: scope === "listed" ? null : undefined,
          memberships: { some: { userId } },
        },
        AND: [visibleBotWhere(userId, spaceOwner)],
      },
      select: { id: true, name: true, color: true, avatarSet: true },
    });
  });
}

async function smallAvatar(
  bot: { id: string; name: string; color: string; avatarSet: string | null },
  headers: Record<string, string>,
) {
  const { avatar } = await notificationIdentity(bot, "dark");
  if (!avatar) return new Response(null, { status: 404, headers: { "cache-control": "no-store" } });
  return new Response(Buffer.from(avatar, "base64"), {
    headers: {
      ...headers,
      "content-type": isAvatarImage(bot.color) ? "image/jpeg" : "image/png",
    },
  });
}

/** A saved link must stop working when the bot leaves the caller's list. */
export async function listedBotAvatar(
  prisma: PrismaClient,
  userId: string,
  spaceId: string,
  botId: string,
) {
  const bot = await avatarBot(prisma, userId, spaceId, botId, "listed");
  if (!bot) return new Response(null, { status: 404 });
  return smallAvatar(bot, { "x-content-type-options": "nosniff" });
}

export function mountBotAvatarFiles(
  app: Hono,
  prisma: PrismaClient,
  userForRequest: (request: Request) => Promise<string | undefined>,
) {
  app.post(
    BOT_AVATAR_ENCODE_PATH,
    requestBodyLimit(BOT_AVATAR_UPLOAD_MAX_BYTES, "Avatar file is too large (max 5 MB)."),
    async (c) => {
      const userId = await userForRequest(c.req.raw);
      if (!userId) {
        return c.body(null, 401, {
          "cache-control": "no-store",
          "www-authenticate": 'Bearer realm="rakazo"',
        });
      }
      const bytes = new Uint8Array(await c.req.arrayBuffer());
      if (bytes.byteLength === 0) {
        return c.json({ error: "Empty image upload." }, 400, { "cache-control": "no-store" });
      }
      try {
        const dataUrl = await encodeBotAvatarImage(bytes);
        return c.json({ dataUrl }, 200, { "cache-control": "no-store" });
      } catch (error) {
        if (error instanceof BotAvatarEncodeError) {
          return c.json({ error: error.message }, 400, { "cache-control": "no-store" });
        }
        throw error;
      }
    },
  );

  app.get(`${BOT_AVATAR_FILE_PATH}/:spaceId/:botId/:version`, async (c) => {
    const { spaceId, botId, version } = c.req.param();
    const userId = await userForRequest(c.req.raw);
    if (!userId)
      return c.body(null, 401, {
        "cache-control": "no-store",
        "www-authenticate": 'Bearer realm="rakazo"',
      });
    const bot = await avatarBot(prisma, userId, spaceId, botId, "session");
    const headers = {
      "cache-control": "private, no-cache",
      "cross-origin-resource-policy": "same-origin",
      vary: "Cookie, Authorization",
      "x-content-type-options": "nosniff",
    };
    if (bot && version === SMALL_BOT_AVATAR) return smallAvatar(bot, headers);
    if (!bot || !isAvatarImage(bot.color) || version !== avatarVersion(bot.color)) {
      return c.body(null, 404, { "cache-control": "no-store" });
    }

    const etag = `"${version}"`;
    const cached = { ...headers, etag };
    if (matchesIfNoneMatch(c.req.header("if-none-match"), etag)) return c.body(null, 304, cached);

    const separator = bot.color.indexOf(",");
    const mime = bot.color.slice("data:".length, bot.color.indexOf(";"));
    const bytes = Buffer.from(bot.color.slice(separator + 1), "base64");
    return c.body(new Uint8Array(bytes), 200, { ...cached, "content-type": mime });
  });
}
