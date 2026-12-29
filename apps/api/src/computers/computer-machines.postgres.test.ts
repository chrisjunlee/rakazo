import { randomUUID } from "node:crypto";
import type { BackgroundJob, SandboxProvider } from "@rakazo/adapter-kit";
import { deploymentComputerMachineRecordId } from "@rakazo/adapters";
import { COMPUTER_MACHINE_IN_USE_ERROR } from "@rakazo/contracts";
import { asSystem, bootstrapUserSpace, createDb, runAsSystem } from "@rakazo/db";
import { expect, it, vi } from "vitest";
import {
  createComputerMachine,
  deleteComputerMachine,
  listComputerMachines,
  setDefaultComputerMachine,
  updateComputerMachine,
} from "./computer-machines.js";

const databaseUrl = process.env.VERIFY_DATABASE === "1" ? process.env.DATABASE_URL : undefined;

const incusValues = {
  url: "https://192.168.1.42:8443",
  clientCert: "-----BEGIN CERTIFICATE-----\nPG-CERT\n-----END CERTIFICATE-----",
  clientKey: "-----BEGIN PRIVATE KEY-----\nPG-KEY\n-----END PRIVATE KEY-----",
  project: "default",
};

it.skipIf(!databaseUrl)(
  "persists deployment computer machines, enforces MACHINE_IN_USE, and cleans up secrets under Postgres",
  async () => {
    const db = createDb(databaseUrl!);
    const system = asSystem(db.prisma);
    const adminId = randomUUID();
    const adminEmail = `cm-${adminId.slice(0, 8)}@example.test`;
    const machineName = `M4-${adminId.slice(0, 8)}`;
    const secrets = new Map<string, { plaintext: string; recordId?: string }>();
    const deleted: Array<{ ref: string; recordId?: string }> = [];
    const queued = new Map<string, BackgroundJob>();
    let seq = 0;
    let spaceId: string | undefined;
    let botId: string | undefined;
    let machineId: string | undefined;

    try {
      await system.user.create({
        data: {
          id: adminId,
          name: "Admin",
          email: adminEmail,
          emailVerified: true,
        },
      });
      ({ spaceId } = await runAsSystem("computer machines test fixture", () =>
        bootstrapUserSpace(db.prisma, { id: adminId }),
      ));
      const actor = { userId: adminId, spaceId, email: adminEmail } as never;
      const deps = {
        prisma: db.prisma,
        secrets: {
          put: vi.fn(async (plaintext: string, _ctx: unknown, opts?: { recordId?: string }) => {
            const ciphertext = `pg-cipher-${++seq}-${adminId.slice(0, 8)}`;
            secrets.set(ciphertext, { plaintext, recordId: opts?.recordId });
            return { id: ciphertext, ref: ciphertext, ciphertext };
          }),
          load: vi.fn(async (ciphertext: string) => secrets.get(ciphertext)?.plaintext ?? ""),
          delete: vi.fn(async (ref: string, ctxOrRecord: unknown) => {
            const recordId =
              typeof ctxOrRecord === "string"
                ? ctxOrRecord
                : (ctxOrRecord as { recordId?: string } | undefined)?.recordId;
            deleted.push({ ref, recordId });
            secrets.delete(ref);
          }),
          isRemote: () => true,
        },
        jobs: {
          enqueue: vi.fn(async (job: BackgroundJob) => {
            queued.set(job.replaceKey ?? "", job);
          }),
          enqueueIn: vi.fn(async (_tx: unknown, job: BackgroundJob) => {
            queued.set(job.replaceKey ?? "", job);
          }),
          cancel: vi.fn(async (key: string) => {
            queued.delete(key);
          }),
          cancelIn: vi.fn(async (_tx: unknown, key: string) => {
            queued.delete(key);
          }),
        },
        sandbox: { describe: () => ({ id: "docker" }) } as unknown as SandboxProvider,
        env: { sandboxProvider: "docker", adminEmails: [adminEmail] },
        verifyConnection: vi.fn(async () => ({ ok: true, latencyMs: 5 })),
      };

      const created = await createComputerMachine(deps, actor, {
        name: machineName,
        providerKind: "incus",
        values: incusValues,
        isDefault: true,
      });
      machineId = created.id;

      botId = randomUUID();
      await system.bot.create({
        data: {
          id: botId,
          spaceId,
          userId: adminId,
          name: "Assigned Bot",
          color: "#000",
          conversationMode: "private",
          computerMachineId: machineId,
        },
      });

      const listed = await listComputerMachines(deps, actor);
      expect(listed.defaultMachineId).toBe(machineId);
      expect(listed.machines.find((m) => m.id === machineId)?.assignedBotCount).toBe(1);

      const updated = await updateComputerMachine(deps, actor, {
        id: machineId,
        values: { ...incusValues, clientCert: "", clientKey: "", cpuLimit: "4" },
      });
      expect(updated.defaults.cpuLimit).toBe("4");
      expect(deleted).toHaveLength(1);
      expect(deleted[0]?.recordId).toBe(deploymentComputerMachineRecordId(machineId));

      await expect(deleteComputerMachine(deps, actor, { id: machineId })).rejects.toMatchObject({
        code: "CONFLICT",
        data: {
          code: COMPUTER_MACHINE_IN_USE_ERROR,
          bots: [{ id: botId, name: "Assigned Bot" }],
        },
      });

      await setDefaultComputerMachine(deps, actor, { machineId: "env:docker" });
      await deleteComputerMachine(deps, actor, {
        id: machineId,
        reassignToMachineId: "env:docker",
      });
      machineId = undefined;

      const botAfter = await system.bot.findUnique({ where: { id: botId } });
      expect(botAfter?.computerMachineId).toBe("env:docker");
      expect(deleted).toHaveLength(2);
    } finally {
      if (botId) await system.bot.deleteMany({ where: { id: botId } });
      if (machineId)
        await system.deploymentComputerMachine.deleteMany({ where: { id: machineId } });
      if (spaceId) await system.space.deleteMany({ where: { id: spaceId } });
      await system.user.deleteMany({ where: { id: adminId } });
      await db.prisma.$disconnect();
    }
  },
);
