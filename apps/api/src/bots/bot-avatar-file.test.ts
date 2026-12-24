import { BOT_AVATAR_ENCODE_PATH, BOT_AVATAR_UPLOAD_MAX_BYTES } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { mountBotAvatarFiles } from "./bot-avatar-file.js";

async function makeAnimatedGif(): Promise<Buffer> {
  const { default: sharp } = await import("sharp");
  const size = 16;
  const channels = 4;
  const raw = Buffer.alloc(size * size * 2 * channels);
  for (let i = 0; i < size * size; i += 1) {
    raw[i * 4] = 255;
    raw[i * 4 + 3] = 255;
    const offset = size * size * 4 + i * 4;
    raw[offset + 2] = 255;
    raw[offset + 3] = 255;
  }
  return sharp(raw, { raw: { width: size, height: size * 2, channels, pageHeight: size } })
    .gif({ delay: [100, 100], loop: 0 })
    .toBuffer();
}

function createApp(userId: string | undefined) {
  const app = new Hono();
  mountBotAvatarFiles(app, {} as PrismaClient, async () => userId);
  return app;
}

describe("POST /api/v1/bot-avatars/encode", () => {
  it("returns 401 when unauthenticated", async () => {
    const app = createApp(undefined);
    const res = await app.request(BOT_AVATAR_ENCODE_PATH, {
      method: "POST",
      headers: { "content-type": "image/gif" },
      body: new Uint8Array([1, 2, 3]),
    });
    expect(res.status).toBe(401);
  });

  it("encodes a valid animated GIF into an animated WebP data URL", async () => {
    const { default: sharp } = await import("sharp");
    const app = createApp("user-1");
    const gif = await makeAnimatedGif();
    const res = await app.request(BOT_AVATAR_ENCODE_PATH, {
      method: "POST",
      headers: { "content-type": "image/gif" },
      body: new Uint8Array(gif),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { dataUrl: string };
    expect(body.dataUrl.startsWith("data:image/webp;base64,")).toBe(true);
    const webp = Buffer.from(body.dataUrl.slice("data:image/webp;base64,".length), "base64");
    const meta = await sharp(webp, { animated: true }).metadata();
    expect(meta.format).toBe("webp");
    expect(meta.pages).toBe(2);
  });

  it("returns 400 for corrupt image bytes", async () => {
    const app = createApp("user-1");
    const res = await app.request(BOT_AVATAR_ENCODE_PATH, {
      method: "POST",
      headers: { "content-type": "image/gif" },
      body: Buffer.from("not-a-gif"),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: expect.any(String) });
  });

  it("returns 413 when payload exceeds the upload limit", async () => {
    const app = createApp("user-1");
    const res = await app.request(BOT_AVATAR_ENCODE_PATH, {
      method: "POST",
      headers: {
        "content-type": "image/gif",
        "content-length": String(BOT_AVATAR_UPLOAD_MAX_BYTES + 1),
      },
      body: new Uint8Array([1, 2, 3]),
    });
    expect(res.status).toBe(413);
  });
});
