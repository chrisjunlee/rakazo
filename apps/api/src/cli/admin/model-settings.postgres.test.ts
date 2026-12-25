import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import {
  createSecretStore,
  modelDisplay,
  parseModelSecret,
  readModelCredential,
  serializeModelSecret,
} from "@rakazo/adapters";
import { resolveEncryptionKey } from "@rakazo/core/node/secrets-guard";
import { asSystem, bootstrapUserSpace, createDb } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const run = promisify(execFile);
const databaseUrl = process.env.VERIFY_DATABASE === "1" ? process.env.DATABASE_URL : undefined;
const dbTests = databaseUrl ? describe : describe.skip;

dbTests("operator admin model-settings command", { timeout: 120_000 }, () => {
  let db: ReturnType<typeof createDb>;
  const userId = randomUUID();
  beforeAll(() => {
    db = createDb(databaseUrl!);
  });
  afterAll(async () => {
    const system = asSystem(db.prisma);
    await system.securityEvent.deleteMany({ where: { userId } });
    await system.userModelCredential.deleteMany({ where: { userId } });
    await system.secret.deleteMany({ where: { userId } });
    await system.organization.deleteMany({ where: { members: { some: { userId } } } });
    await system.user.deleteMany({ where: { id: userId } });
    await db.prisma.$disconnect();
    await db.pool.end();
  });

  const command = (...args: string[]) =>
    run(process.execPath, ["--import", "tsx", "apps/api/src/cli/admin.ts", ...args], {
      env: { ...process.env, API_URL: "https://app.example.test" },
    });

  it("gets, sets, merges, and resets encrypted model settings while keeping modelDisplay in sync", async () => {
    const system = asSystem(db.prisma);
    await system.user.create({
      data: { id: userId, name: "Fixture", email: `${userId}@example.test` },
    });
    const { spaceId } = await bootstrapUserSpace(system, { id: userId });

    const secrets = createSecretStore(resolveEncryptionKey(process.env));
    await secrets.start();
    try {
      const initialSecret = {
        kind: "openai_compatible" as const,
        baseUrl: "http://127.0.0.1:8080/v1",
        apiKey: "sk-local-fixture",
        enabledModelIds: ["qwen3-vl"],
      };
      const stored = await secrets.put(serializeModelSecret(initialSecret), {
        operationId: "fixture",
        traceId: "fixture",
        spaceId,
        userId,
        signal: new AbortController().signal,
      });
      const secretRow = await system.secret.create({
        data: {
          id: stored.id,
          userId,
          spaceId: null,
          kind: "model",
          ciphertext: stored.ciphertext,
          modelDisplay: modelDisplay(initialSecret, stored.ciphertext),
        },
      });
      const credential = await system.userModelCredential.create({
        data: {
          userId,
          provider: "openai-compatible",
          label: "Local Fixture",
          secretId: secretRow.id,
        },
      });

      const before = JSON.parse(
        (await command("model-settings", "get", credential.id, "qwen3-vl", "--json")).stdout,
      );
      expect(before.saved).toBeNull();

      const updated = JSON.parse(
        (
          await command(
            "model-settings",
            "set",
            credential.id,
            "qwen3-vl",
            JSON.stringify({ contextWindow: 65536, images: true, thinking: true, maxImages: 4 }),
            "--json",
          )
        ).stdout,
      );
      expect(updated.settings).toEqual({
        contextWindow: 65536,
        images: true,
        reasoning: true,
        maxImagesPerPrompt: 4,
      });

      const merged = JSON.parse(
        (
          await command(
            "model-settings",
            "set",
            credential.id,
            "qwen3-vl",
            JSON.stringify({ maxTokens: 8192 }),
            "--json",
          )
        ).stdout,
      );
      expect(merged.settings).toEqual({
        contextWindow: 65536,
        maxTokens: 8192,
        images: true,
        reasoning: true,
        maxImagesPerPrompt: 4,
      });

      const afterRow = await system.secret.findUniqueOrThrow({ where: { id: secretRow.id } });
      const decrypted = parseModelSecret(
        await readModelCredential(secrets, afterRow.ciphertext, secretRow.id, "connection"),
      );
      expect(decrypted.models?.["qwen3-vl"]).toEqual({
        contextWindow: 65536,
        maxTokens: 8192,
        images: true,
        reasoning: true,
        maxImagesPerPrompt: 4,
      });
      expect(afterRow.modelDisplay).toEqual(modelDisplay(decrypted, afterRow.ciphertext) ?? null);

      const reset = JSON.parse(
        (await command("model-settings", "reset", credential.id, "qwen3-vl", "--json")).stdout,
      );
      expect(reset).toMatchObject({ credentialId: credential.id, modelId: "qwen3-vl", reset: true });

      const afterReset = JSON.parse(
        (await command("model-settings", "get", credential.id, "qwen3-vl", "--json")).stdout,
      );
      expect(afterReset.saved).toEqual({});
    } finally {
      await secrets.close();
    }
  });

  it("refuses unknown connections and bad arguments", async () => {
    await expect(command("model-settings", "get", "missing-cred")).rejects.toMatchObject({
      code: 1,
      stderr: "No model connection has that id\n",
    });
    await expect(command("model-settings", "set", "cred_1")).rejects.toMatchObject({ code: 2 });
  });
});
