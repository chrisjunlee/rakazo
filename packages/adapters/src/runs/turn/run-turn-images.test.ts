import type { MessageBlock } from "@rakazo/contracts";
import { blocksToAgentHistoryText } from "@rakazo/core";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
import {
  MODEL_IMAGE_MAX_BASE64_BYTES,
  MODEL_IMAGE_MAX_RAW_BYTES,
  TOOL_IMAGE_MAX_EDGE,
} from "../../media/tool-result-image.js";
import type { ExecutorDeps } from "../executor/executor-deps.js";
import {
  claimRunSteering,
  DEFAULT_INLINE_TURN_IMAGE_LIMIT,
  loadCurrentTurnImages,
  loadCurrentTurnImagesOrStage,
  MAX_NON_DELEGATABLE_INLINE_IMAGES,
  resolveTurnImageInlineLimit,
  withLatestStepScreenshot,
  withRecentTurnImages,
} from "./run-turn-images.js";

it("sends a PNG labeled as JPEG with its actual type on the current turn and in history", async () => {
  const data = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  const deps = {
    prisma: {
      artifact: {
        findMany: vi.fn(async () => [
          { id: "art-1", storageKey: "stored-1", size: data.byteLength },
        ]),
      },
    },
    artifacts: { get: vi.fn(async () => data) },
  } as unknown as ExecutorDeps;
  const blocks: MessageBlock[] = [
    { kind: "image", artifactId: "art-1", mimeType: "image/jpeg", name: "photo.jpg" },
  ];
  const context = {
    operationId: "operation-1",
    traceId: "trace-1",
    spaceId: "space-1",
    userId: "user-1",
    botId: "bot-1",
    runId: "run-1",
    signal: new AbortController().signal,
  };
  const images = [{ name: "photo.jpg", mimeType: "image/png", data }];
  expect(await loadCurrentTurnImages(deps, blocks, context)).toEqual(images);

  const message = { id: "message-1", role: "user" as const, content: "[image: photo.jpg]" };
  expect(
    await withRecentTurnImages(deps, [message], [{ id: message.id, blocks }], context),
  ).toEqual([{ ...message, images }]);
});

let cachedOversizedPng: Promise<Buffer> | undefined;
function oversizedPng(): Promise<Buffer> {
  cachedOversizedPng ??= (async () => {
    const width = 2000;
    const height = 1400;
    const raw = Buffer.allocUnsafe(width * height * 3);
    let seed = 0x12345678;
    for (let i = 0; i < raw.length; i += 4) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      raw[i] = seed & 0xff;
      if (i + 1 < raw.length) raw[i + 1] = (seed >>> 8) & 0xff;
      if (i + 2 < raw.length) raw[i + 2] = (seed >>> 16) & 0xff;
      if (i + 3 < raw.length) raw[i + 3] = (seed >>> 24) & 0xff;
    }
    const png = await sharp(raw, { raw: { width, height, channels: 3 } })
      .png({ compressionLevel: 0 })
      .toBuffer();
    // Reproduce the 7.5-10 MiB raw attachment whose base64 exceeds 10 MB.
    expect(png.byteLength).toBeGreaterThan(7.5 * 1024 * 1024);
    expect(Buffer.from(png).toString("base64").length).toBeGreaterThan(10 * 1024 * 1024);
    return png;
  })();
  return cachedOversizedPng;
}

const imageContext = {
  operationId: "operation-big",
  traceId: "trace-big",
  spaceId: "space-1",
  userId: "user-1",
  botId: "bot-1",
  runId: "run-1",
  signal: new AbortController().signal,
};

it("keeps a skipped image out of later model turns while replaying the other attachment", async () => {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  const artifacts = {
    get: vi.fn(async (_key: string) => png),
  };
  const findMany = vi.fn(async () => [
    { id: "refused", storageKey: "refused.png", size: png.byteLength },
    { id: "kept", storageKey: "kept.png", size: png.byteLength },
  ]);
  const deps = { prisma: { artifact: { findMany } }, artifacts } as unknown as ExecutorDeps;
  const blocks: MessageBlock[] = [
    { kind: "text", text: "Compare these two pictures." },
    {
      kind: "image",
      artifactId: "refused",
      mimeType: "image/png",
      name: "refused.png",
      skipModel: true,
    },
    { kind: "image", artifactId: "kept", mimeType: "image/png", name: "kept.png" },
  ];
  const message = {
    id: "upload",
    role: "user" as const,
    content: blocksToAgentHistoryText(blocks),
  };
  const images = [{ name: "kept.png", mimeType: "image/png", data: png }];
  expect(
    await withRecentTurnImages(deps, [message], [{ id: message.id, blocks }], imageContext),
  ).toEqual([
    {
      ...message,
      content:
        "Compare these two pictures.\n[image: refused.png (skipped by the sender)]\n[image: kept.png]",
      images,
    },
  ]);
  expect(await loadCurrentTurnImages(deps, blocks, imageContext)).toEqual(images);
  expect(artifacts.get.mock.calls.map(([key]) => key)).toEqual(["kept.png", "kept.png"]);
});

it("scales an oversized PNG attachment on the current turn so its base64 fits the provider limit", async () => {
  const png = await oversizedPng();
  const deps = {
    prisma: {
      artifact: {
        findMany: vi.fn(async () => [
          { id: "art-big", storageKey: "big.png", size: png.byteLength },
        ]),
      },
    },
    artifacts: { get: vi.fn(async () => png) },
  } as unknown as ExecutorDeps;
  const blocks: MessageBlock[] = [
    { kind: "image", artifactId: "art-big", mimeType: "image/png", name: "big.png" },
  ];

  const loaded = await loadCurrentTurnImages(deps, blocks, imageContext);
  expect(loaded).toHaveLength(1);
  const image = loaded![0]!;
  expect(image.name).toBe("big.png");
  expect(image.mimeType).toBe("image/jpeg");
  expect(image.data.byteLength).toBeLessThanOrEqual(MODEL_IMAGE_MAX_RAW_BYTES);
  expect(Buffer.from(image.data).toString("base64").length).toBeLessThanOrEqual(
    MODEL_IMAGE_MAX_BASE64_BYTES,
  );
  const meta = await sharp(image.data).metadata();
  expect(Math.max(meta.width ?? 0, meta.height ?? 0)).toBeLessThanOrEqual(TOOL_IMAGE_MAX_EDGE);
});

it("scales an oversized PNG attachment in recent turn history and charges the scaled byte length", async () => {
  const png = await oversizedPng();
  const deps = {
    prisma: {
      artifact: {
        findMany: vi.fn(async () => [
          { id: "art-big-1", storageKey: "big-1.png", size: png.byteLength },
          { id: "art-big-2", storageKey: "big-2.png", size: png.byteLength },
        ]),
      },
    },
    artifacts: { get: vi.fn(async () => png) },
  } as unknown as ExecutorDeps;
  const blocks: MessageBlock[] = [
    { kind: "image", artifactId: "art-big-1", mimeType: "image/png", name: "big-1.png" },
    { kind: "image", artifactId: "art-big-2", mimeType: "image/png", name: "big-2.png" },
  ];
  const entry = {
    id: "m-big",
    role: "user" as const,
    content: "[image: big-1.png] [image: big-2.png]",
  };

  // Each 8+ MiB original exceeds the 3 MiB budget raw, exercising the oversized pre-read path,
  // while both scaled images fit within the 3 MiB budget.
  const hydrated = await withRecentTurnImages(
    deps,
    [entry],
    [{ id: entry.id, blocks }],
    imageContext,
    { maxBytes: 3 * 1024 * 1024 },
  );
  expect(hydrated[0]?.images).toHaveLength(2);
  for (const img of hydrated[0]?.images ?? []) {
    expect(img.mimeType).toBe("image/jpeg");
    expect(Buffer.from(img.data).toString("base64").length).toBeLessThanOrEqual(
      MODEL_IMAGE_MAX_BASE64_BYTES,
    );
  }
});

it("scales an oversized step screenshot before replaying it in history", async () => {
  const png = await oversizedPng();
  const deps = {
    prisma: {
      artifact: {
        findFirst: vi.fn(async () => ({
          storageKey: "step-big.png",
          mimeType: "image/png;profile=step-screenshot",
          size: png.byteLength,
        })),
      },
    },
    artifacts: { get: vi.fn(async () => png) },
  } as unknown as ExecutorDeps;
  const history = [
    {
      id: "m-reply",
      role: "assistant" as const,
      content: "Checked the page.",
      segments: [
        {
          steps: [
            {
              label: "View page",
              calls: [{ image: { artifactId: "art-step" } }],
            },
          ],
        },
      ],
    },
  ];

  const hydrated = await withLatestStepScreenshot(deps, history as never, imageContext);
  expect(hydrated[0]?.images).toHaveLength(1);
  expect(hydrated[0]?.images?.[0]?.mimeType).toBe("image/jpeg");
  expect(Buffer.from(hydrated[0]!.images![0]!.data).toString("base64").length).toBeLessThanOrEqual(
    MODEL_IMAGE_MAX_BASE64_BYTES,
  );
});

it("drops an oversized unreadable image on the current turn and marks it unavailable in history", async () => {
  const corrupt = Buffer.alloc(MODEL_IMAGE_MAX_RAW_BYTES + 1024, 0xaa);
  // Write a valid PNG signature so magic-byte detection recognizes it as PNG before sharp rejects it.
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(corrupt, 0);
  const deps = {
    prisma: {
      artifact: {
        findMany: vi.fn(async () => [
          { id: "art-corrupt", storageKey: "corrupt.png", size: corrupt.byteLength },
        ]),
      },
    },
    artifacts: { get: vi.fn(async () => corrupt) },
  } as unknown as ExecutorDeps;
  const blocks: MessageBlock[] = [
    { kind: "image", artifactId: "art-corrupt", mimeType: "image/png", name: "corrupt.png" },
  ];

  expect(await loadCurrentTurnImages(deps, blocks, imageContext)).toBeUndefined();

  const entry = { id: "m-corrupt", role: "user" as const, content: "[image: corrupt.png]" };
  const hydrated = await withRecentTurnImages(
    deps,
    [entry],
    [{ id: entry.id, blocks }],
    imageContext,
  );
  expect(hydrated[0]?.images).toBeUndefined();
  expect(hydrated[0]?.content).toBe("[image: corrupt.png (unavailable)]");
});

it("skips workspace file queueing and instructions in claimRunSteering when no computer is configured", async () => {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  const blocks: MessageBlock[] = [
    {
      kind: "file",
      artifactId: "art-doc",
      mimeType: "application/pdf",
      name: "spec.pdf",
      size: 1024,
    },
    { kind: "image", artifactId: "art-img", mimeType: "image/png", name: "shot.png" },
  ];
  const deps = {
    events: {
      claimSteering: vi.fn(async () => [
        { id: "steer-1", messageId: "msg-steer", origin: "user", text: "See attached", blocks },
      ]),
    },
    prisma: {
      message: { findFirst: vi.fn(async () => null) },
      artifact: {
        findMany: vi.fn(async () => [
          { id: "art-img", storageKey: "img.png", size: png.byteLength },
        ]),
      },
    },
    artifacts: { get: vi.fn(async () => png) },
  } as unknown as ExecutorDeps;
  const pendingTurnFiles: MessageBlock[][] = [];

  const claimed = await claimRunSteering(
    deps,
    { threadId: "thread-1", botId: "bot-1", runId: "run-1", leaseOwner: "w-1", leaseFence: 1 },
    [],
    imageContext,
    pendingTurnFiles,
    { hasImages: false, computerAvailable: false },
  );

  expect(pendingTurnFiles).toEqual([]);
  expect(claimed).toHaveLength(1);
  expect(claimed[0]?.text).toBe("See attached");
  expect(claimed[0]?.images).toEqual([{ name: "shot.png", mimeType: "image/png", data: png }]);
  expect(claimed[0]?.imageFileFallback).toBe(false);
});

it("resolves turn image inline limits for delegatable vs non-delegatable runs and model caps", () => {
  expect(resolveTurnImageInlineLimit({ canDelegate: true })).toBe(DEFAULT_INLINE_TURN_IMAGE_LIMIT);
  expect(resolveTurnImageInlineLimit({ canDelegate: false })).toBe(
    MAX_NON_DELEGATABLE_INLINE_IMAGES,
  );
  expect(resolveTurnImageInlineLimit({ canDelegate: true, maxImagesPerPrompt: 3 })).toBe(3);
  expect(resolveTurnImageInlineLimit({ canDelegate: true, maxImagesPerPrompt: 20 })).toBe(
    DEFAULT_INLINE_TURN_IMAGE_LIMIT,
  );
  expect(resolveTurnImageInlineLimit({ canDelegate: false, maxImagesPerPrompt: 4 })).toBe(4);
  expect(resolveTurnImageInlineLimit({ canDelegate: false, maxImagesPerPrompt: 25 })).toBe(
    MAX_NON_DELEGATABLE_INLINE_IMAGES,
  );
});

it("stages current-turn images without reading artifact bytes when count exceeds inline limit", async () => {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  const blocks: MessageBlock[] = Array.from({ length: 12 }, (_, index) => ({
    kind: "image" as const,
    artifactId: `art-${index + 1}`,
    mimeType: "image/png",
    name: `photo-${index + 1}.png`,
  }));
  const findMany = vi.fn(async () =>
    blocks.map((block) => ({
      id: (block as Extract<MessageBlock, { kind: "image" }>).artifactId,
      storageKey: `${(block as Extract<MessageBlock, { kind: "image" }>).artifactId}.png`,
      size: png.byteLength,
    })),
  );
  const get = vi.fn(async () => png);
  const deps = {
    prisma: { artifact: { findMany } },
    artifacts: { get },
  } as unknown as ExecutorDeps;

  const staged = await loadCurrentTurnImagesOrStage(deps, blocks, imageContext, {
    inlineLimit: DEFAULT_INLINE_TURN_IMAGE_LIMIT,
  });
  expect(staged).toEqual({
    images: undefined,
    staged: true,
    stagedImageCount: 12,
    inlineLimit: DEFAULT_INLINE_TURN_IMAGE_LIMIT,
  });
  expect(findMany).not.toHaveBeenCalled();
  expect(get).not.toHaveBeenCalled();

  const small = await loadCurrentTurnImagesOrStage(deps, blocks.slice(0, 5), imageContext, {
    inlineLimit: DEFAULT_INLINE_TURN_IMAGE_LIMIT,
  });
  expect(small.staged).toBe(false);
  expect(small.stagedImageCount).toBe(0);
  expect(small.images).toHaveLength(5);
  expect(get).toHaveBeenCalledTimes(5);
});

it("skips hydrating recent history turns whose image count exceeds skipTurnsExceedingImages", async () => {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  const bigBlocks: MessageBlock[] = Array.from({ length: 12 }, (_, index) => ({
    kind: "image" as const,
    artifactId: `big-${index + 1}`,
    mimeType: "image/png",
    name: `big-${index + 1}.png`,
  }));
  const smallBlocks: MessageBlock[] = [
    { kind: "image", artifactId: "small-1", mimeType: "image/png", name: "small-1.png" },
  ];
  const get = vi.fn(async () => png);
  const findMany = vi.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
    where.id.in.map((id) => ({ id, storageKey: `${id}.png`, size: png.byteLength })),
  );
  const deps = {
    prisma: { artifact: { findMany } },
    artifacts: { get },
  } as unknown as ExecutorDeps;
  const history = [
    { id: "m-small", role: "user" as const, content: "[image: small-1.png]" },
    {
      id: "m-big",
      role: "user" as const,
      content: bigBlocks.map((b) => `[image: ${(b as { name: string }).name}]`).join("\n"),
    },
  ];
  const hydrated = await withRecentTurnImages(
    deps,
    history,
    [
      { id: "m-small", blocks: smallBlocks },
      { id: "m-big", blocks: bigBlocks },
    ],
    imageContext,
    { maxImages: 5, skipTurnsExceedingImages: 5 },
  );
  expect(hydrated[1]?.images).toBeUndefined();
  expect(hydrated[0]?.images).toHaveLength(1);
  expect(get).toHaveBeenCalledTimes(1);
  expect(get).toHaveBeenCalledWith("small-1.png", imageContext);
});

it("stages large steering image uploads without marking them unavailable", async () => {
  const blocks: MessageBlock[] = Array.from({ length: 7 }, (_, index) => ({
    kind: "image" as const,
    artifactId: `steer-${index + 1}`,
    mimeType: "image/png",
    name: `steer-${index + 1}.png`,
  }));
  const get = vi.fn(async () => new Uint8Array([1]));
  const deps = {
    events: {
      claimSteering: vi.fn(async () => [
        { id: "steer-1", messageId: "msg-steer", origin: "user", text: "Check all 7", blocks },
      ]),
    },
    prisma: {
      message: { findFirst: vi.fn(async () => null) },
      artifact: {
        findMany: vi.fn(async () =>
          blocks.map((block) => ({
            id: (block as Extract<MessageBlock, { kind: "image" }>).artifactId,
            storageKey: `${(block as Extract<MessageBlock, { kind: "image" }>).artifactId}.png`,
            size: 100,
            mimeType: "image/png",
            name: (block as Extract<MessageBlock, { kind: "image" }>).name,
          })),
        ),
      },
    },
    artifacts: { get },
  } as unknown as ExecutorDeps;

  const claimed = await claimRunSteering(
    deps,
    { threadId: "thread-1", botId: "bot-1", runId: "run-1", leaseOwner: "w-1", leaseFence: 1 },
    [],
    imageContext,
    [],
    {
      hasImages: false,
      computerAvailable: true,
      maxInlineImages: 5,
      canDelegate: true,
      maxParallelSubagents: 3,
    },
  );

  expect(get).not.toHaveBeenCalled();
  expect(claimed).toHaveLength(1);
  expect(claimed[0]?.images).toBeUndefined();
  expect(claimed[0]?.text).toContain("7 images from this turn were staged");
  expect(claimed[0]?.text).toContain("batches of 1–5 images per subagent");
  expect(claimed[0]?.text).toContain("keep at most 3 subagents running at once");
  expect(claimed[0]?.text).not.toContain("could not be loaded");
});
