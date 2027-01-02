import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { RealtimeFanout, SecretStore } from "@rakazo/adapter-kit";
import { parseModelSecret, serializeModelSecret } from "@rakazo/adapters";
import type { PrismaClient } from "@rakazo/db";
import {
  accountPreferencesChangesScope,
  installSecurityEventStore,
  spaceChangesTopic,
} from "@rakazo/db";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdminContext } from "./admin-command.js";
import { refreshAllModelCredentials, refreshModelCredential } from "./model-credentials.js";

type StoredRow = {
  id: string;
  userId: string;
  spaceId: null;
  ciphertext: string;
  modelDisplay: unknown;
};
type CredRow = {
  id: string;
  userId: string;
  provider: string;
  label: string;
  secretId: string;
  supportsImages: boolean;
  userPreferences: Array<{ userId: string; modelId: string }>;
};

let server: ReturnType<typeof createServer>;
let baseUrl: string;
let probeMode: "ok" | "unchanged" | "fail" | "empty" = "ok";

beforeEach(() => {
  probeMode = "ok";
  process.exitCode = 0;
});

function startProbeServer() {
  return new Promise<void>((resolve) => {
    server = createServer((req, res) => {
      if (probeMode === "fail") {
        res.statusCode = 502;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ error: { message: "upstream down" } }));
        return;
      }
      if (probeMode === "empty") {
        res.statusCode = 200;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ data: [] }));
        return;
      }
      if (req.url?.includes("/model/info")) {
        const displayName = probeMode === "unchanged" ? "Old Name" : "New Name";
        const maxInputTokens = probeMode === "unchanged" ? 32768 : 131072;
        res.statusCode = 200;
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            data: [
              {
                model_name: "qwen3",
                model_info: {
                  max_input_tokens: maxInputTokens,
                  max_output_tokens: 8192,
                  supports_vision: true,
                  supports_reasoning: true,
                  display_name: displayName,
                },
              },
            ],
          }),
        );
        return;
      }
      res.statusCode = 200;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ data: [{ id: "qwen3" }] }));
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}/v1`;
      resolve();
    });
  });
}

afterAll(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

function makeHarness(
  initialCreds: CredRow[],
  initialSecrets: Map<string, StoredRow>,
  plaintexts: Map<string, string>,
) {
  const securityEvents: Array<Record<string, unknown>> = [];
  const published: Array<{ topic: string; event: string }> = [];
  const updateSecret = vi.fn(
    async ({
      where,
      data,
    }: {
      where: { id: string };
      data: { ciphertext: string; modelDisplay: unknown };
    }) => {
      const existing = initialSecrets.get(where.id);
      if (!existing) throw new Error("secret missing");
      existing.ciphertext = data.ciphertext;
      existing.modelDisplay = data.modelDisplay;
      return existing;
    },
  );
  const prisma = {
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>) =>
      fn({
        $executeRaw: vi.fn(async () => 1),
        secret: {
          findFirst: async ({
            where,
          }: {
            where: { id: string; userId: string; spaceId: null };
          }) => {
            const row = initialSecrets.get(where.id);
            return row && row.userId === where.userId ? { ciphertext: row.ciphertext } : null;
          },
          update: updateSecret,
        },
      }),
    userModelCredential: {
      findFirst: async ({ where }: { where: { id: string; userId?: string } }) =>
        initialCreds.find(
          (c) => c.id === where.id && (!where.userId || c.userId === where.userId),
        ) ?? null,
      findMany: async ({ where }: { where: { provider?: string } }) =>
        initialCreds.filter((c) => !where.provider || c.provider === where.provider),
    },
    secret: {
      findFirst: async ({ where }: { where: { id: string; userId: string; spaceId: null } }) => {
        const row = initialSecrets.get(where.id);
        return row && row.userId === where.userId ? { ciphertext: row.ciphertext } : null;
      },
      update: updateSecret,
    },
    spaceMember: {
      findFirst: async ({ where }: { where: { userId: string } }) => ({
        spaceId: `space_${where.userId}`,
      }),
    },
    securityEvent: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        securityEvents.push(data);
        return data;
      },
    },
  } as unknown as PrismaClient;

  installSecurityEventStore(prisma);

  const secrets = {
    load: vi.fn(async (ciphertext: string) => {
      const value = plaintexts.get(ciphertext);
      if (value === undefined) throw new Error(`unknown ciphertext ${ciphertext}`);
      return value;
    }),
    put: vi.fn(async (value: string, _ctx: unknown, opts?: { recordId?: string }) => {
      const id = opts?.recordId ?? "sec_new";
      const ciphertext = `v2:sealed-${plaintexts.size + 1}`;
      plaintexts.set(ciphertext, value);
      return { id, ciphertext };
    }),
  } as unknown as SecretStore;

  const realtime = {
    publish: vi.fn(async (topic: string, event: string) => {
      published.push({ topic, event });
    }),
  } as unknown as RealtimeFanout;

  const context = {
    prisma,
    secrets,
    realtime,
    env: { mcpAllowPrivateEndpoint: true },
    apiUrl: "https://app.example.test",
    signal: new AbortController().signal,
  } as unknown as AdminContext;

  return { context, securityEvents, published, updateSecret, secrets, initialSecrets, plaintexts };
}

describe("admin model-credentials refresh", () => {
  it("refreshes listedModels while preserving unrelated fields and notifies realtime", async () => {
    await startProbeServer();
    const initial = serializeModelSecret({
      kind: "openai_compatible",
      baseUrl,
      apiKey: "sk-local-secret",
      headers: { "X-Custom": "keep-me" },
      reasoning: true,
      maxTokens: 4096,
      contextWindow: 16384,
      visionModelIds: ["qwen3"],
      enabledModelIds: ["qwen3", "pinned-extra"],
      maxImagesPerPrompt: 3,
      models: {
        qwen3: { contextWindow: 65536, maxTokens: 4096 },
      },
      listedModels: {
        qwen3: {
          contextWindow: 32768,
          maxTokens: 8192,
          images: true,
          reasoning: true,
          displayName: "Old Name",
        },
      },
    });
    const plaintexts = new Map([["v2:sealed-1", initial]]);
    const secretsMap = new Map<string, StoredRow>([
      [
        "sec_1",
        {
          id: "sec_1",
          userId: "user_1",
          spaceId: null,
          ciphertext: "v2:sealed-1",
          modelDisplay: null,
        },
      ],
    ]);
    const creds: CredRow[] = [
      {
        id: "cred_1",
        userId: "user_1",
        provider: "openai-compatible",
        label: "Local LiteLLM",
        secretId: "sec_1",
        supportsImages: true,
        userPreferences: [{ userId: "user_1", modelId: "qwen3" }],
      },
    ];
    const h = makeHarness(creds, secretsMap, plaintexts);

    const result = await refreshModelCredential(h.context, "cred_1");
    expect(result.json).toMatchObject({
      credentialId: "cred_1",
      provider: "openai-compatible",
      label: "Local LiteLLM",
      updated: true,
      changedCount: 1,
      changedModelIds: ["qwen3"],
      probedCount: 1,
    });

    const row = h.initialSecrets.get("sec_1")!;
    const saved = parseModelSecret(h.plaintexts.get(row.ciphertext)!);
    expect(saved.kind).toBe("openai_compatible");
    if (saved.kind === "openai_compatible") {
      expect(saved.apiKey).toBe("sk-local-secret");
      expect(saved.headers).toEqual({ "X-Custom": "keep-me" });
      expect(saved.reasoning).toBe(true);
      expect(saved.maxTokens).toBe(4096);
      expect(saved.contextWindow).toBe(16384);
      expect(saved.visionModelIds).toEqual(["qwen3"]);
      expect(saved.maxImagesPerPrompt).toBe(3);
      expect(saved.enabledModelIds).toEqual(["qwen3", "pinned-extra"]);
      expect(saved.models).toEqual({ qwen3: { contextWindow: 65536, maxTokens: 4096 } });
      expect(saved.listedModels?.qwen3).toMatchObject({
        contextWindow: 131072,
        maxTokens: 8192,
        images: true,
        reasoning: true,
        displayName: "New Name",
      });
    }
    expect(h.updateSecret).toHaveBeenCalledTimes(1);
    expect(h.published).toEqual([
      { topic: spaceChangesTopic(accountPreferencesChangesScope("user_1")), event: "preferences" },
    ]);
    expect(h.securityEvents).toHaveLength(1);
    expect(h.securityEvents[0]).toMatchObject({
      type: "credential.changed",
      userId: "user_1",
      spaceId: "space_user_1",
      metadata: {
        procedure: "admin.models.refresh",
        kind: "model",
        by: "operator",
      },
    });
  });

  it("skips secret writes and realtime publish when listed metadata is unchanged or empty", async () => {
    const initial = serializeModelSecret({
      kind: "openai_compatible",
      baseUrl,
      apiKey: "sk-local-secret",
      enabledModelIds: ["qwen3"],
      listedModels: {
        qwen3: {
          contextWindow: 32768,
          maxTokens: 8192,
          images: true,
          reasoning: true,
          displayName: "Old Name",
        },
      },
    });
    const plaintexts = new Map([["v2:sealed-1", initial]]);
    const secretsMap = new Map<string, StoredRow>([
      [
        "sec_1",
        {
          id: "sec_1",
          userId: "user_1",
          spaceId: null,
          ciphertext: "v2:sealed-1",
          modelDisplay: null,
        },
      ],
    ]);
    const creds: CredRow[] = [
      {
        id: "cred_1",
        userId: "user_1",
        provider: "openai-compatible",
        label: "Local LiteLLM",
        secretId: "sec_1",
        supportsImages: true,
        userPreferences: [{ userId: "user_1", modelId: "qwen3" }],
      },
    ];
    const h = makeHarness(creds, secretsMap, plaintexts);

    probeMode = "unchanged";
    const unchanged = await refreshModelCredential(h.context, "cred_1");
    expect(unchanged.json).toMatchObject({ updated: false, changedCount: 0, probedCount: 1 });
    expect(h.updateSecret).not.toHaveBeenCalled();
    expect(h.published).toHaveLength(0);

    probeMode = "empty";
    const empty = await refreshModelCredential(h.context, "cred_1");
    expect(empty.json).toMatchObject({ updated: false, changedCount: 0, probedCount: 0 });
    expect(h.updateSecret).not.toHaveBeenCalled();
    expect(h.published).toHaveLength(0);
  });

  it("preserves cached metadata when endpoint fails", async () => {
    probeMode = "fail";
    const initial = serializeModelSecret({
      kind: "openai_compatible",
      baseUrl,
      apiKey: "sk-local-secret",
      enabledModelIds: ["qwen3"],
      listedModels: {
        qwen3: { contextWindow: 32768, displayName: "Cached" },
      },
    });
    const plaintexts = new Map([["v2:sealed-1", initial]]);
    const secretsMap = new Map<string, StoredRow>([
      [
        "sec_1",
        {
          id: "sec_1",
          userId: "user_1",
          spaceId: null,
          ciphertext: "v2:sealed-1",
          modelDisplay: null,
        },
      ],
    ]);
    const creds: CredRow[] = [
      {
        id: "cred_1",
        userId: "user_1",
        provider: "openai-compatible",
        label: "Local LiteLLM",
        secretId: "sec_1",
        supportsImages: true,
        userPreferences: [{ userId: "user_1", modelId: "qwen3" }],
      },
    ];
    const h = makeHarness(creds, secretsMap, plaintexts);

    await expect(refreshModelCredential(h.context, "cred_1")).rejects.toThrow(/502/);
    expect(h.updateSecret).not.toHaveBeenCalled();
    expect(h.published).toHaveLength(0);
    expect(h.securityEvents).toHaveLength(0);
    const saved = parseModelSecret(h.plaintexts.get(h.initialSecrets.get("sec_1")!.ciphertext)!);
    expect(saved.kind).toBe("openai_compatible");
    if (saved.kind === "openai_compatible") {
      expect(saved.listedModels?.qwen3).toEqual({ contextWindow: 32768, displayName: "Cached" });
    }
  });

  it("refreshes only openai-compatible connections with --all and continues past failures", async () => {
    probeMode = "ok";
    const okSecret = serializeModelSecret({
      kind: "openai_compatible",
      baseUrl,
      apiKey: "sk-ok",
      enabledModelIds: ["qwen3"],
    });
    const badSecret = serializeModelSecret({
      kind: "openai_compatible",
      baseUrl: "http://127.0.0.1:1/v1",
      apiKey: "sk-bad",
      enabledModelIds: ["missing"],
    });
    const apiKeySecret = serializeModelSecret({ kind: "api_key", key: "sk-anthropic" });
    const plaintexts = new Map([
      ["c_ok", okSecret],
      ["c_bad", badSecret],
      ["c_other", apiKeySecret],
    ]);
    const secretsMap = new Map<string, StoredRow>([
      [
        "sec_ok",
        { id: "sec_ok", userId: "user_1", spaceId: null, ciphertext: "c_ok", modelDisplay: null },
      ],
      [
        "sec_bad",
        { id: "sec_bad", userId: "user_2", spaceId: null, ciphertext: "c_bad", modelDisplay: null },
      ],
      [
        "sec_other",
        {
          id: "sec_other",
          userId: "user_1",
          spaceId: null,
          ciphertext: "c_other",
          modelDisplay: null,
        },
      ],
    ]);
    const creds: CredRow[] = [
      {
        id: "cred_ok",
        userId: "user_1",
        provider: "openai-compatible",
        label: "Working",
        secretId: "sec_ok",
        supportsImages: false,
        userPreferences: [{ userId: "user_1", modelId: "qwen3" }],
      },
      {
        id: "cred_bad",
        userId: "user_2",
        provider: "openai-compatible",
        label: "Broken",
        secretId: "sec_bad",
        supportsImages: false,
        userPreferences: [{ userId: "user_2", modelId: "missing" }],
      },
      {
        id: "cred_other",
        userId: "user_1",
        provider: "anthropic",
        label: "Anthropic",
        secretId: "sec_other",
        supportsImages: false,
        userPreferences: [],
      },
    ];
    const h = makeHarness(creds, secretsMap, plaintexts);

    const result = await refreshAllModelCredentials(h.context);
    expect(result.json).toMatchObject({
      total: 2,
      refreshedCount: 1,
      unchangedCount: 0,
      failedCount: 1,
    });
    expect(process.exitCode).toBe(1);
    expect(h.published).toEqual([
      { topic: spaceChangesTopic(accountPreferencesChangesScope("user_1")), event: "preferences" },
    ]);
    expect(h.securityEvents).toHaveLength(1);
    process.exitCode = 0;
  });
});
