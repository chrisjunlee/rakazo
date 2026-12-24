import { BOT_AVATAR_UPLOAD_MAX_BYTES } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import {
  attachedImageArtifactIds,
  BotAvatarEncodeError,
  encodeBotAvatarImage,
  resolveUpdateBotAvatar,
} from "./bot-avatar.js";

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
  "base64",
);

async function makeAnimatedGif(framesCount = 2, size = 16): Promise<Buffer> {
  const { default: sharp } = await import("sharp");
  const channels = 4;
  const frameBytes = size * size * channels;
  const raw = Buffer.alloc(frameBytes * framesCount);
  for (let f = 0; f < framesCount; f += 1) {
    const r = f % 2 === 0 ? 255 : 0;
    const b = f % 2 === 0 ? 0 : 255;
    for (let i = 0; i < size * size; i += 1) {
      const offset = f * frameBytes + i * channels;
      raw[offset] = r;
      raw[offset + 1] = 32;
      raw[offset + 2] = b;
      raw[offset + 3] = 255;
    }
  }
  return sharp(raw, { raw: { width: size, height: size * framesCount, channels, pageHeight: size } })
    .gif({ delay: Array.from({ length: framesCount }, () => 100), loop: 0 })
    .toBuffer();
}

describe("bot avatar encoding", () => {
  it("encodes an attached image as a square webp data URL", async () => {
    const dataUrl = await encodeBotAvatarImage(PNG_1X1);
    expect(dataUrl.startsWith("data:image/webp;base64,")).toBe(true);
    expect(dataUrl.length).toBeGreaterThan("data:image/webp;base64,".length);
  });

  it("transcodes an animated GIF to a square animated WebP data URL", async () => {
    const { default: sharp } = await import("sharp");
    const gif = await makeAnimatedGif(3, 24);
    const dataUrl = await encodeBotAvatarImage(gif);
    expect(dataUrl.startsWith("data:image/webp;base64,")).toBe(true);
    const webp = Buffer.from(dataUrl.slice("data:image/webp;base64,".length), "base64");
    const meta = await sharp(webp, { animated: true }).metadata();
    expect(meta.format).toBe("webp");
    expect(meta.pages).toBe(3);
    expect(meta.width).toBe(192);
    expect(meta.pageHeight).toBe(192);
  });

  it("encodes a single-frame GIF as a static 256x256 WebP", async () => {
    const { default: sharp } = await import("sharp");
    const gif = await sharp({
      create: { width: 24, height: 24, channels: 4, background: { r: 10, g: 200, b: 80, alpha: 1 } },
    })
      .gif()
      .toBuffer();
    const dataUrl = await encodeBotAvatarImage(gif);
    const webp = Buffer.from(dataUrl.slice("data:image/webp;base64,".length), "base64");
    const meta = await sharp(webp, { animated: true }).metadata();
    expect(meta.format).toBe("webp");
    expect(meta.pages ?? 1).toBe(1);
    expect(meta.width).toBe(256);
    expect(meta.height).toBe(256);
  });

  it("rejects empty, corrupt, and oversized inputs with BotAvatarEncodeError", async () => {
    await expect(encodeBotAvatarImage(new Uint8Array())).rejects.toBeInstanceOf(BotAvatarEncodeError);
    await expect(encodeBotAvatarImage(Buffer.from("not an image"))).rejects.toBeInstanceOf(
      BotAvatarEncodeError,
    );
    await expect(
      encodeBotAvatarImage(new Uint8Array(BOT_AVATAR_UPLOAD_MAX_BYTES + 1)),
    ).rejects.toBeInstanceOf(BotAvatarEncodeError);
  });

  it("lists attached image artifact ids in order", () => {
    expect(
      attachedImageArtifactIds([
        { kind: "text", text: "hi" },
        { kind: "image", artifactId: "img-1", mimeType: "image/png", name: "a.png" },
        { kind: "image", artifactId: "img-2", mimeType: "image/jpeg", name: "b.jpg" },
      ]),
    ).toEqual(["img-1", "img-2"]);
  });

  it("resolves hex color writes", async () => {
    await expect(
      resolveUpdateBotAvatar({
        color: "#8B5CF6::shape_2",
        sourceImageArtifactIds: [],
        loadArtifact: async () => null,
      }),
    ).resolves.toEqual({ color: "#8B5CF6::shape_2" });
  });

  it("rejects remote URLs and missing attached images", async () => {
    await expect(
      resolveUpdateBotAvatar({
        color: "https://evil.example/x.png",
        sourceImageArtifactIds: [],
        loadArtifact: async () => null,
      }),
    ).resolves.toMatchObject({ error: expect.stringContaining("hex") });
    await expect(
      resolveUpdateBotAvatar({
        useAttachedImage: true,
        sourceImageArtifactIds: [],
        loadArtifact: async () => null,
      }),
    ).resolves.toEqual({ error: "No attached image on this message." });
  });

  it("loads only the requested space image", async () => {
    const loadArtifact = async (id: string) => (id === "img-2" ? new Uint8Array(PNG_1X1) : null);
    const fromId = await resolveUpdateBotAvatar({
      artifactId: "img-2",
      sourceImageArtifactIds: ["img-1", "img-2"],
      loadArtifact,
    });
    expect("color" in fromId && fromId.color.startsWith("data:image/webp;base64,")).toBe(true);

    const fromLatest = await resolveUpdateBotAvatar({
      useAttachedImage: true,
      sourceImageArtifactIds: ["img-1", "img-2"],
      loadArtifact,
    });
    expect("color" in fromLatest && fromLatest.color.startsWith("data:image/webp;base64,")).toBe(
      true,
    );

    await expect(
      resolveUpdateBotAvatar({
        artifactId: "other-space",
        sourceImageArtifactIds: ["img-2"],
        loadArtifact,
      }),
    ).resolves.toEqual({
      error: "Image is not in this space or is not an attached picture.",
    });
  });
});
