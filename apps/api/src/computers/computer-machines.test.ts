import type { BackgroundJob, SandboxProvider } from "@rakazo/adapter-kit";
import {
  DEPLOYMENT_COMPUTER_PROVIDER_RECORD,
  deploymentComputerMachineRecordId,
  secretCleanupJobKey,
} from "@rakazo/adapters";
import { COMPUTER_MACHINE_IN_USE_ERROR } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import {
  createComputerMachine,
  deleteComputerMachine,
  getComputerMachine,
  LEGACY_DEPLOYMENT_MACHINE_ID,
  listComputerMachines,
  setDefaultComputerMachine,
  testComputerMachine,
  updateComputerMachine,
} from "./computer-machines.js";

const actor = { userId: "user-1", spaceId: "space-1", email: "admin@example.com" } as never;

const validIncusValues = {
  url: "https://192.168.1.42:8443",
  clientCert: "-----BEGIN CERTIFICATE-----\nTEST-CERT\n-----END CERTIFICATE-----",
  clientKey: "-----BEGIN PRIVATE KEY-----\nTEST-KEY\n-----END PRIVATE KEY-----",
  project: "rakazo",
  cpuLimit: "4",
  memoryLimit: "4GiB",
  processLimit: "4096",
};

interface MockMachine {
  id: string;
  name: string;
  providerKind: string;
  hostAddress: string | null;
  defaults: unknown;
  configCipher: string;
  isDefault: boolean;
  createdAt: Date;
}

function makeDeps(
  options: {
    admin?: boolean;
    remote?: boolean;
    sandboxProvider?: string;
    includeSecondaryEnv?: boolean;
  } = {},
) {
  const state = {
    machines: new Map<string, MockMachine>(),
    bots: new Map<string, { id: string; name: string; computerMachineId: string | null }>(),
    legacy: null as null | {
      computerProvider: string | null;
      computerProviderCipher: string | null;
    },
    secrets: new Map<string, { plaintext: string; recordId?: string }>(),
    putCalls: [] as Array<{ recordId?: string; ciphertext: string }>,
    deleteCalls: [] as Array<{ ref: string; recordId?: string }>,
  };
  let nextSecret = 0;
  const queued = new Map<string, BackgroundJob>();
  const queue = async (job: BackgroundJob) => {
    queued.set(job.replaceKey ?? "", job);
  };

  const prisma = {
    user: {
      findUnique: vi.fn(async () => ({
        email: options.admin === false ? "member@example.com" : "admin@example.com",
        emailVerified: true,
        serverAdmin: false,
        deactivatedAt: null,
        accountTeardownStarted: false,
      })),
    },
    deploymentSettings: {
      findUnique: vi.fn(async () => state.legacy),
      upsert: vi.fn(async ({ update }: { update: Record<string, string | null> }) => {
        state.legacy = {
          computerProvider: null,
          computerProviderCipher: null,
          ...state.legacy,
          ...update,
        };
        return state.legacy;
      }),
    },
    deploymentComputerMachine: {
      findMany: vi.fn(async () =>
        [...state.machines.values()].sort(
          (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.name.localeCompare(b.name),
        ),
      ),
      findUnique: vi.fn(
        async ({ where }: { where: { id: string } }) => state.machines.get(where.id) ?? null,
      ),
      findFirst: vi.fn(
        async ({
          where,
        }: {
          where: { isDefault?: boolean; name?: { equals: string; mode?: string } };
        }) => {
          for (const row of state.machines.values()) {
            if (where.isDefault !== undefined && row.isDefault !== where.isDefault) continue;
            if (where.name?.equals && row.name.toLowerCase() !== where.name.equals.toLowerCase()) {
              continue;
            }
            return row;
          }
          return null;
        },
      ),
      create: vi.fn(async ({ data }: { data: Omit<MockMachine, "createdAt"> }) => {
        for (const existing of state.machines.values()) {
          if (existing.name.toLowerCase() === data.name.toLowerCase()) {
            throw Object.assign(new Error("unique violation"), { code: "P2002" });
          }
          if (data.isDefault && existing.isDefault) {
            throw Object.assign(new Error("single default violation"), { code: "P2002" });
          }
        }
        const created: MockMachine = { ...data, createdAt: new Date() };
        state.machines.set(created.id, created);
        return created;
      }),
      update: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string };
          data: Partial<Omit<MockMachine, "id" | "createdAt">>;
        }) => {
          const current = state.machines.get(where.id);
          if (!current) throw Object.assign(new Error("not found"), { code: "P2025" });
          if (data.name !== undefined) {
            for (const other of state.machines.values()) {
              if (other.id !== where.id && other.name.toLowerCase() === data.name.toLowerCase()) {
                throw Object.assign(new Error("unique violation"), { code: "P2002" });
              }
            }
          }
          const updated: MockMachine = { ...current, ...data };
          state.machines.set(where.id, updated);
          return updated;
        },
      ),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id?: { not: string }; isDefault?: boolean };
          data: Partial<Pick<MockMachine, "isDefault">>;
        }) => {
          let count = 0;
          for (const [id, row] of state.machines) {
            if (where.id?.not && id === where.id.not) continue;
            if (where.isDefault !== undefined && row.isDefault !== where.isDefault) continue;
            state.machines.set(id, { ...row, ...data });
            count += 1;
          }
          return { count };
        },
      ),
      delete: vi.fn(async ({ where }: { where: { id: string } }) => {
        const existing = state.machines.get(where.id);
        if (!existing) throw Object.assign(new Error("not found"), { code: "P2025" });
        state.machines.delete(where.id);
        return existing;
      }),
    },
    bot: {
      groupBy: vi.fn(async () => {
        const counts = new Map<string, number>();
        for (const bot of state.bots.values()) {
          if (!bot.computerMachineId) continue;
          counts.set(bot.computerMachineId, (counts.get(bot.computerMachineId) ?? 0) + 1);
        }
        return [...counts.entries()].map(([computerMachineId, count]) => ({
          computerMachineId,
          _count: { _all: count },
        }));
      }),
      count: vi.fn(async ({ where }: { where: { computerMachineId: string } }) => {
        let count = 0;
        for (const bot of state.bots.values()) {
          if (bot.computerMachineId === where.computerMachineId) count += 1;
        }
        return count;
      }),
      findMany: vi.fn(async ({ where }: { where: { computerMachineId: string } }) =>
        [...state.bots.values()]
          .filter((bot) => bot.computerMachineId === where.computerMachineId)
          .sort((a, b) => a.name.localeCompare(b.name))
          .map(({ id, name }) => ({ id, name })),
      ),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { computerMachineId: string };
          data: { computerMachineId: string };
        }) => {
          let count = 0;
          for (const [id, bot] of state.bots) {
            if (bot.computerMachineId === where.computerMachineId) {
              state.bots.set(id, { ...bot, computerMachineId: data.computerMachineId });
              count += 1;
            }
          }
          return { count };
        },
      ),
    },
    $transaction: vi.fn(async (callback: (tx: unknown) => unknown) => callback(prisma)),
  };

  const sandboxProvider = options.sandboxProvider ?? "docker";
  const envSandboxMachines = options.includeSecondaryEnv
    ? [
        {
          kind: "docker",
          name: "Local Docker",
          displayName: "Docker",
          locality: "local" as const,
          hostAddress: null,
          defaults: {},
          supportsResourceOverrides: false,
          supportsVpn: true,
        },
        {
          kind: "incus",
          name: "Incus (Environment)",
          displayName: "Incus",
          locality: "remote" as const,
          hostAddress: "100.71.218.115",
          defaults: { project: "default", cpuLimit: "2" },
          supportsResourceOverrides: true,
          supportsVpn: false,
        },
      ]
    : undefined;

  const deps = {
    prisma: prisma as unknown as PrismaClient,
    secrets: {
      put: vi.fn(async (plaintext: string, _ctx: unknown, putOpts?: { recordId?: string }) => {
        const ciphertext = `cipher-${++nextSecret}`;
        state.secrets.set(ciphertext, { plaintext, recordId: putOpts?.recordId });
        state.putCalls.push({ recordId: putOpts?.recordId, ciphertext });
        return { id: ciphertext, ref: ciphertext, ciphertext };
      }),
      load: vi.fn(async (ciphertext: string, ctxOrRecord: unknown) => {
        const recordId =
          typeof ctxOrRecord === "string"
            ? ctxOrRecord
            : (ctxOrRecord as { recordId?: string } | undefined)?.recordId;
        const entry = state.secrets.get(ciphertext);
        if (!entry) throw new Error("missing secret");
        if (entry.recordId && recordId && entry.recordId !== recordId) {
          throw new Error("recordId mismatch");
        }
        return entry.plaintext;
      }),
      delete: vi.fn(async (ref: string, ctxOrRecord: unknown) => {
        const recordId =
          typeof ctxOrRecord === "string"
            ? ctxOrRecord
            : (ctxOrRecord as { recordId?: string } | undefined)?.recordId;
        state.deleteCalls.push({ ref, recordId });
        state.secrets.delete(ref);
      }),
      isRemote: () => options.remote ?? false,
    },
    jobs: {
      enqueue: vi.fn(queue),
      enqueueIn: vi.fn((_tx: unknown, job: BackgroundJob) => queue(job)),
      cancel: vi.fn(async (key: string) => {
        queued.delete(key);
      }),
      cancelIn: vi.fn(async (_tx: unknown, key: string) => {
        queued.delete(key);
      }),
    },
    sandbox: { describe: () => ({ id: sandboxProvider }) } as unknown as SandboxProvider,
    env: {
      sandboxProvider,
      adminEmails: ["admin@example.com"],
      envSandboxMachines,
    },
    resolveHostname: vi.fn(async () => [{ address: "192.168.1.42", family: 4 }]),
    verifyConnection: vi.fn(async () => ({
      ok: true,
      latencyMs: 12,
      hostAddress: "192.168.1.42",
      details: { project: "rakazo", instanceCount: 3 },
    })),
  };

  return { deps, state, queued };
}

describe("computer machines service", () => {
  it("merges read-only env entries and UI machines in list with accurate metadata", async () => {
    const { deps, state } = makeDeps({ includeSecondaryEnv: true });
    const created = await createComputerMachine(deps, actor, {
      name: "M4 Mini",
      providerKind: "incus",
      values: validIncusValues,
      isDefault: true,
    });
    state.bots.set("bot-1", { id: "bot-1", name: "Alpha", computerMachineId: created.id });
    state.bots.set("bot-2", { id: "bot-2", name: "Beta", computerMachineId: "env:docker" });

    const listed = await listComputerMachines(deps, actor);
    expect(listed.canManage).toBe(true);
    expect(listed.defaultMachineId).toBe(created.id);
    expect(listed.providers.some((p) => p.id === "incus" && p.capabilities.allowPrivateUrls)).toBe(
      true,
    );
    expect(listed.machines).toEqual([
      expect.objectContaining({
        id: "env:docker",
        source: "env",
        locality: "local",
        isDefault: false,
        assignedBotCount: 1,
        supportsVpn: true,
        supportsResourceOverrides: false,
      }),
      expect.objectContaining({
        id: "env:incus",
        source: "env",
        locality: "remote",
        hostAddress: "100.71.218.115",
        isDefault: false,
        assignedBotCount: 0,
        supportsVpn: false,
        supportsResourceOverrides: true,
      }),
      expect.objectContaining({
        id: created.id,
        name: "M4 Mini",
        source: "ui",
        locality: "remote",
        hostAddress: "192.168.1.42",
        isDefault: true,
        assignedBotCount: 1,
        defaults: expect.objectContaining({ project: "rakazo", cpuLimit: "4" }),
        supportsVpn: false,
        supportsResourceOverrides: true,
      }),
    ]);

    const nonAdminDeps = makeDeps({ admin: false, includeSecondaryEnv: true });
    const nonAdminList = await listComputerMachines(nonAdminDeps.deps, actor);
    expect(nonAdminList.canManage).toBe(false);
    expect(nonAdminList.defaultMachineId).toBe("env:docker");
  });

  it("enforces requireAdmin on all mutating and detail endpoints", async () => {
    const { deps } = makeDeps({ admin: false });
    await expect(getComputerMachine(deps, actor, "m1")).rejects.toThrow("Admins only");
    await expect(
      testComputerMachine(deps, actor, { providerKind: "incus", values: validIncusValues }),
    ).rejects.toThrow("Admins only");
    await expect(
      createComputerMachine(deps, actor, {
        name: "M4",
        providerKind: "incus",
        values: validIncusValues,
      }),
    ).rejects.toThrow("Admins only");
    await expect(updateComputerMachine(deps, actor, { id: "m1", name: "X" })).rejects.toThrow(
      "Admins only",
    );
    await expect(
      setDefaultComputerMachine(deps, actor, { machineId: "env:docker" }),
    ).rejects.toThrow("Admins only");
    await expect(deleteComputerMachine(deps, actor, { id: "m1" })).rejects.toThrow("Admins only");
  });

  it("tests without persisting, reuses saved secrets unless URL changes, and scrubs secret leaks", async () => {
    const { deps, state } = makeDeps();
    const created = await createComputerMachine(deps, actor, {
      name: "M4 Mini",
      providerKind: "incus",
      values: validIncusValues,
    });
    const secretCountBefore = state.secrets.size;

    const reused = await testComputerMachine(deps, actor, {
      providerKind: "incus",
      machineId: created.id,
      values: { url: validIncusValues.url, project: "rakazo" },
    });
    expect(reused).toMatchObject({
      ok: true,
      hostAddress: "192.168.1.42",
      details: { project: "rakazo", instanceCount: 3 },
    });
    expect(state.secrets.size).toBe(secretCountBefore);

    const urlChanged = await testComputerMachine(deps, actor, {
      providerKind: "incus",
      machineId: created.id,
      values: { url: "https://192.168.1.99:8443" },
    });
    expect(urlChanged.ok).toBe(false);

    deps.verifyConnection.mockRejectedValueOnce(new Error(`bad key ${validIncusValues.clientKey}`));
    const scrubbed = await testComputerMachine(deps, actor, {
      providerKind: "incus",
      values: validIncusValues,
    });
    expect(scrubbed.ok).toBe(false);
    expect(scrubbed.message).toBe("Could not verify computer settings");
    expect(scrubbed.message).not.toContain("PRIVATE KEY");
  });

  it("blocks cloud metadata hosts even for allowPrivateUrls providers", async () => {
    const { deps } = makeDeps();
    const metadataIp = await testComputerMachine(deps, actor, {
      providerKind: "incus",
      values: { ...validIncusValues, url: "https://169.254.169.254:8443" },
    });
    expect(metadataIp.ok).toBe(false);

    deps.resolveHostname.mockResolvedValueOnce([{ address: "169.254.169.254", family: 4 }]);
    const resolvedMetadata = await testComputerMachine(deps, actor, {
      providerKind: "incus",
      values: { ...validIncusValues, url: "https://evil.internal:8443" },
    });
    expect(resolvedMetadata.ok).toBe(false);
  });

  it("encrypts with deployment-computer-machine:<id> and cleans up replaced secrets on update", async () => {
    const { deps, state, queued } = makeDeps({ remote: true });
    const created = await createComputerMachine(deps, actor, {
      name: "M4 Mini",
      providerKind: "incus",
      values: validIncusValues,
    });
    const recordId = deploymentComputerMachineRecordId(created.id);
    expect(state.putCalls[0]?.recordId).toBe(recordId);
    const firstCipher = state.putCalls[0]!.ciphertext;
    expect(created.savedSecrets).toEqual({ clientCert: true, clientKey: true, serverCert: false });
    expect(created.values).not.toHaveProperty("clientKey");

    const updated = await updateComputerMachine(deps, actor, {
      id: created.id,
      values: { ...validIncusValues, clientCert: "", clientKey: "", cpuLimit: "6" },
    });
    expect(updated.defaults.cpuLimit).toBe("6");
    expect(state.putCalls[1]?.recordId).toBe(recordId);
    expect(state.deleteCalls).toContainEqual({ ref: firstCipher, recordId });
    expect(queued.has(secretCleanupJobKey(firstCipher))).toBe(false);
  });

  it("refuses deleting assigned machines with MACHINE_IN_USE and supports reassignment", async () => {
    const { deps, state } = makeDeps({ remote: true, includeSecondaryEnv: true });
    const target = await createComputerMachine(deps, actor, {
      name: "M4 Mini",
      providerKind: "incus",
      values: validIncusValues,
    });
    state.bots.set("bot-1", { id: "bot-1", name: "Alpha", computerMachineId: target.id });
    state.bots.set("bot-2", { id: "bot-2", name: "Zeta", computerMachineId: target.id });

    await expect(deleteComputerMachine(deps, actor, { id: target.id })).rejects.toMatchObject({
      code: "CONFLICT",
      data: {
        code: COMPUTER_MACHINE_IN_USE_ERROR,
        bots: [
          { id: "bot-1", name: "Alpha" },
          { id: "bot-2", name: "Zeta" },
        ],
      },
    });
    expect(state.machines.has(target.id)).toBe(true);

    const after = await deleteComputerMachine(deps, actor, {
      id: target.id,
      reassignToMachineId: "env:docker",
    });
    expect(after.machines.some((m) => m.id === target.id)).toBe(false);
    expect(state.bots.get("bot-1")?.computerMachineId).toBe("env:docker");
    expect(state.bots.get("bot-2")?.computerMachineId).toBe("env:docker");
    expect(state.deleteCalls).toHaveLength(1);
    expect(state.deleteCalls[0]?.recordId).toBe(deploymentComputerMachineRecordId(target.id));
  });

  it("sets default between UI machines and env entries", async () => {
    const { deps } = makeDeps({ includeSecondaryEnv: true });
    const m1 = await createComputerMachine(deps, actor, {
      name: "M4 Mini",
      providerKind: "incus",
      values: validIncusValues,
    });
    const setUi = await setDefaultComputerMachine(deps, actor, { machineId: m1.id });
    expect(setUi.defaultMachineId).toBe(m1.id);

    const setEnv = await setDefaultComputerMachine(deps, actor, { machineId: "env:docker" });
    expect(setEnv.defaultMachineId).toBe("env:docker");
    expect(setEnv.machines.find((m) => m.id === "env:docker")?.isDefault).toBe(true);

    await expect(
      setDefaultComputerMachine(deps, actor, { machineId: "env:incus" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      setDefaultComputerMachine(deps, actor, { machineId: "env:nonexistent" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("seamlessly migrates legacy DeploymentSettings.computerProvider without data loss", async () => {
    const { deps, state } = makeDeps({ remote: true });
    const legacyPut = await deps.secrets.put(
      JSON.stringify({ provider: "e2b", values: { apiKey: "legacy-e2b-key" } }),
      {} as never,
      { recordId: DEPLOYMENT_COMPUTER_PROVIDER_RECORD },
    );
    state.legacy = {
      computerProvider: "e2b",
      computerProviderCipher: legacyPut.ciphertext,
    };

    const listed = await listComputerMachines(deps, actor);
    const migrated = listed.machines.find((m) => m.id === LEGACY_DEPLOYMENT_MACHINE_ID);
    expect(migrated).toMatchObject({
      providerKind: "e2b",
      source: "ui",
      isDefault: true,
    });
    // Legacy DeploymentSettings stays intact for non-destructive rollback / routing continuity.
    expect(state.legacy?.computerProviderCipher).toBe(legacyPut.ciphertext);

    const detail = await getComputerMachine(deps, actor, LEGACY_DEPLOYMENT_MACHINE_ID);
    expect(detail.savedSecrets).toEqual({ apiKey: true });

    // Deleting the migrated machine also clears DeploymentSettings and cleans up both secrets.
    await deleteComputerMachine(deps, actor, { id: LEGACY_DEPLOYMENT_MACHINE_ID });
    expect(state.legacy?.computerProviderCipher).toBeNull();
    expect(state.deleteCalls.some((c) => c.ref === legacyPut.ciphertext)).toBe(true);
  });
});
