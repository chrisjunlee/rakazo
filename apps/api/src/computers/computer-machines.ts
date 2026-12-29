import { randomUUID } from "node:crypto";
import { ORPCError } from "@orpc/server";
import type { SandboxProvider, SecretStore } from "@rakazo/adapter-kit";
import type {
  EnvSandboxMachineEntry,
  ResolveHostname,
  SecretCleanup,
  SecretCleanupDeps,
} from "@rakazo/adapters";
import {
  assertSafeWebUrl,
  cleanUpUnsavedSecret,
  computerProviderDefaultsFromOptions,
  computerProviderDescriptor,
  computerProviderDescriptors,
  computerProviderDisplayName,
  computerProviderHostAddress,
  computerProviderSupportsResourceOverrides,
  computerProviderSupportsVpn,
  deploymentComputerMachineRecordId,
  finishSecretCleanup,
  parseStoredComputerSettings,
  recordSecretCleanup,
  refreshComputerProvider,
  sandboxHostLocality,
  savedSecretIn,
} from "@rakazo/adapters";
import {
  ensureLegacyMachineMigrated,
  LEGACY_DEPLOYMENT_MACHINE_ID,
  legacyDeploymentSecret,
  machineSecret,
} from "./computer-machines-legacy.js";

export { LEGACY_DEPLOYMENT_MACHINE_ID };

import type {
  Actor,
  ComputerMachineCreateInput,
  ComputerMachineDefaults,
  ComputerMachineDeleteInput,
  ComputerMachineDetail,
  ComputerMachineListResult,
  ComputerMachineSetDefaultInput,
  ComputerMachineSummary,
  ComputerMachineTestInput,
  ComputerMachineTestResult,
  ComputerMachineUpdateInput,
} from "@rakazo/contracts";
import {
  COMPUTER_MACHINE_IN_USE_ERROR,
  ComputerMachineDefaultsSchema,
  ipVersion,
  isCloudMetadataHost,
} from "@rakazo/contracts";
import { computerProviderProblems } from "@rakazo/contracts/computer";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { Prisma, runAsSystem, withTransactionRetry } from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import { isAdmin, requireAdmin } from "../auth/admins.js";
import type { RouterDeps } from "../router.js";

const VERIFY_TIMEOUT_MS = 20_000;
const ENV_MACHINE_PREFIX = "env:";

interface ComputerMachinesDeps {
  prisma: PrismaClient;
  secrets: Pick<SecretStore, "put" | "load" | "delete" | "isRemote">;
  jobs: SecretCleanupDeps["jobs"];
  sandbox: SandboxProvider;
  env: Pick<
    RouterDeps["env"],
    "sandboxProvider" | "sandboxHostAddresses" | "envSandboxMachines" | "adminEmails"
  >;
  resolveHostname?: ResolveHostname;
  /** Test seam: verifies connectivity without opening a network socket. */
  verifyConnection?: (
    providerKind: string,
    values: Record<string, string>,
    signal: AbortSignal,
  ) => Promise<ComputerMachineTestResult | undefined>;
}

interface MachineRow {
  id: string;
  name: string;
  providerKind: string;
  hostAddress: string | null;
  defaults: unknown;
  configCipher: string;
  isDefault: boolean;
}

const MACHINE_ROW_SELECT = {
  id: true,
  name: true,
  providerKind: true,
  hostAddress: true,
  defaults: true,
  configCipher: true,
  isDefault: true,
} as const;

function isEnvMachineId(id: string): boolean {
  return id.startsWith(ENV_MACHINE_PREFIX);
}

function envMachineId(kind: string): string {
  return `${ENV_MACHINE_PREFIX}${kind}`;
}

function normalizeDefaults(raw: unknown): ComputerMachineDefaults {
  const parsed = ComputerMachineDefaultsSchema.safeParse(raw);
  if (!parsed.success) return {};
  const result: ComputerMachineDefaults = {};
  for (const [key, value] of Object.entries(parsed.data)) {
    if (typeof value === "string" && value.trim()) {
      result[key as keyof ComputerMachineDefaults] = value.trim();
    }
  }
  return result;
}

function mergeDefaults(
  derived: ComputerMachineDefaults,
  explicit?: ComputerMachineDefaults,
): ComputerMachineDefaults {
  return normalizeDefaults({ ...derived, ...explicit });
}

function envEntries(deps: ComputerMachinesDeps): EnvSandboxMachineEntry[] {
  if (deps.env.envSandboxMachines) return [...deps.env.envSandboxMachines];
  const primary = deps.env.sandboxProvider;
  const locality = sandboxHostLocality(primary);
  if (!locality) return [];
  const displayName = computerProviderDisplayName(primary);
  const name =
    locality === "local" && primary === "docker" ? "Local Docker" : `${displayName} (Environment)`;
  return [
    {
      kind: primary,
      name,
      displayName,
      locality,
      hostAddress: deps.env.sandboxHostAddresses?.[primary] ?? null,
      defaults: {},
      supportsResourceOverrides: computerProviderSupportsResourceOverrides(primary),
      supportsVpn: computerProviderSupportsVpn(primary),
    },
  ];
}

function toEnvSummary(
  entry: EnvSandboxMachineEntry,
  isDefault: boolean,
  assignedBotCount: number,
): ComputerMachineSummary {
  return {
    id: envMachineId(entry.kind),
    name: entry.name,
    providerKind: entry.kind,
    displayName: entry.displayName,
    source: "env",
    locality: entry.locality,
    hostAddress: entry.hostAddress,
    isDefault,
    assignedBotCount,
    defaults: entry.defaults,
    supportsResourceOverrides: entry.supportsResourceOverrides,
    supportsVpn: entry.supportsVpn,
  };
}

function toUiSummary(row: MachineRow, assignedBotCount: number): ComputerMachineSummary {
  return {
    id: row.id,
    name: row.name,
    providerKind: row.providerKind,
    displayName: computerProviderDisplayName(row.providerKind),
    source: "ui",
    locality: sandboxHostLocality(row.providerKind) ?? "remote",
    hostAddress: row.hostAddress,
    isDefault: row.isDefault,
    assignedBotCount,
    defaults: normalizeDefaults(row.defaults),
    supportsResourceOverrides: computerProviderSupportsResourceOverrides(row.providerKind),
    supportsVpn: computerProviderSupportsVpn(row.providerKind),
  };
}

function toDetail(
  row: MachineRow,
  values: Record<string, string>,
  assignedBotCount: number,
): ComputerMachineDetail {
  const publicValues: Record<string, string> = {};
  const savedSecrets: Record<string, boolean> = {};
  const descriptor = computerProviderDescriptor(row.providerKind);
  for (const field of descriptor.fields) {
    if (field.kind === "secret") savedSecrets[field.key] = Boolean(values[field.key]);
    else publicValues[field.key] = values[field.key] ?? "";
  }
  return {
    ...toUiSummary(row, assignedBotCount),
    values: publicValues,
    savedSecrets,
  };
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "P2002"
  );
}

function encryptMachineConfig(
  deps: ComputerMachinesDeps,
  actor: Actor,
  machineId: string,
  providerKind: string,
  values: Record<string, string>,
) {
  return deps.secrets.put(
    JSON.stringify({ provider: providerKind, values }),
    {
      operationId: "computer-machines",
      traceId: "computer-machines",
      spaceId: actor.spaceId,
      userId: actor.userId,
      signal: new AbortController().signal,
    },
    { recordId: deploymentComputerMachineRecordId(machineId) },
  );
}

async function decryptMachineValues(
  deps: ComputerMachinesDeps,
  row: Pick<MachineRow, "id" | "providerKind" | "configCipher">,
): Promise<Record<string, string>> {
  const plaintext = await deps.secrets.load(
    row.configCipher,
    deploymentComputerMachineRecordId(row.id),
  );
  const parsed = parseStoredComputerSettings(plaintext, { scope: "deployment" });
  if (!parsed || parsed.provider !== row.providerKind) return {};
  return parsed.values;
}

async function assignedBotCounts(prisma: PrismaClient): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  const rows = await runAsSystem("count bots assigned to computer machines", () =>
    prisma.bot.groupBy({
      by: ["computerMachineId"],
      where: { computerMachineId: { not: null } },
      _count: { _all: true },
    }),
  );
  for (const row of rows) {
    if (row.computerMachineId) counts.set(row.computerMachineId, row._count._all);
  }
  return counts;
}

async function countAssignedBots(prisma: PrismaClient, machineId: string): Promise<number> {
  return runAsSystem("count bots assigned to a computer machine", () =>
    prisma.bot.count({ where: { computerMachineId: machineId } }),
  );
}

async function assertAllowedMachineUrl(
  deps: ComputerMachinesDeps,
  url: string,
  allowPrivateUrls: boolean,
  signal: AbortSignal,
): Promise<void> {
  if (!allowPrivateUrls) {
    await assertSafeWebUrl(url, deps.resolveHostname, signal);
    return;
  }
  const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  if (isCloudMetadataHost(host)) {
    throw new Error("URL must not target a metadata address");
  }
  if (!ipVersion(host) && deps.resolveHostname) {
    const resolved = await deps.resolveHostname(host);
    for (const entry of resolved) {
      if (isCloudMetadataHost(entry.address)) {
        throw new Error("URL must not resolve to a metadata address");
      }
    }
  }
}

function mergeSecretValues(
  providerKind: string,
  incoming: Record<string, string>,
  saved: Record<string, string>,
): Record<string, string> {
  const descriptor = computerProviderDescriptor(providerKind);
  const values = { ...incoming };
  const destinationChanged = descriptor.fields.some(
    (field) => field.kind === "url" && (values[field.key] ?? "") !== (saved[field.key] ?? ""),
  );
  for (const field of descriptor.fields) {
    if (
      field.kind === "secret" &&
      !values[field.key] &&
      !destinationChanged &&
      (!field.destination || (values[field.destination] ?? "") === (saved[field.destination] ?? ""))
    ) {
      values[field.key] = saved[field.key] ?? "";
    }
  }
  return values;
}

function safeTestFailureMessage(
  error: unknown,
  providerKind: string,
  values: Record<string, string>,
): string {
  const raw = error instanceof Error ? error.message.trim() : "";
  if (!raw) return computerProviderProblems.verificationFailed;
  if (raw.includes("-----BEGIN")) return computerProviderProblems.verificationFailed;
  const descriptor = computerProviderDescriptors(false).find((p) => p.id === providerKind);
  if (descriptor) {
    for (const field of descriptor.fields) {
      const secret = values[field.key];
      if (field.kind === "secret" && secret && secret.length >= 6 && raw.includes(secret)) {
        return computerProviderProblems.verificationFailed;
      }
    }
  }
  return raw.slice(0, 200);
}

interface CheckedMachineConfig {
  providerKind: string;
  values: Record<string, string>;
  hostAddress: string | null;
  defaults: ComputerMachineDefaults;
  allowPrivateUrls: boolean;
}

function validateMachineValues(
  providerKind: string,
  values: Record<string, string>,
  explicitDefaults?: ComputerMachineDefaults,
): CheckedMachineConfig {
  if (!computerProviderDescriptors(false).some((p) => p.id === providerKind)) {
    throw new ClientError("BAD_REQUEST", computerProviderProblems.unknownProvider);
  }
  const descriptor = computerProviderDescriptor(providerKind);
  const verifiedOptions = descriptor.verify(values, { scope: "deployment" });
  const hostAddress = computerProviderHostAddress(providerKind, verifiedOptions);
  const derivedDefaults = computerProviderDefaultsFromOptions(providerKind, verifiedOptions);
  return {
    providerKind,
    values,
    hostAddress,
    defaults: mergeDefaults(derivedDefaults, explicitDefaults),
    allowPrivateUrls: Boolean(descriptor.capabilities.allowPrivateUrls),
  };
}

async function runMachineVerify(
  deps: ComputerMachinesDeps,
  config: CheckedMachineConfig,
  signal: AbortSignal,
): Promise<ComputerMachineTestResult> {
  const descriptor = computerProviderDescriptor(config.providerKind);
  for (const field of descriptor.fields) {
    if (field.kind === "url" && config.values[field.key]) {
      await assertAllowedMachineUrl(
        deps,
        config.values[field.key]!,
        config.allowPrivateUrls,
        signal,
      );
    }
  }
  const startedAt = performance.now();
  const outcome = deps.verifyConnection
    ? await deps.verifyConnection(config.providerKind, config.values, signal)
    : await descriptor.verifyConnection?.(config.values, signal);
  const latencyMs = Math.max(0, Math.round(performance.now() - startedAt));
  if (outcome) {
    return {
      ...outcome,
      hostAddress: outcome.hostAddress ?? config.hostAddress,
    };
  }
  return { ok: true, latencyMs, hostAddress: config.hostAddress };
}

function buildPoolList(
  deps: ComputerMachinesDeps,
  rows: MachineRow[],
  counts: Map<string, number>,
  canManage: boolean,
): ComputerMachineListResult {
  const uiDefault = rows.find((row) => row.isDefault);
  const virtualEntries = envEntries(deps);
  const defaultEnvId = envMachineId(deps.env.sandboxProvider);
  const defaultMachineId = uiDefault
    ? uiDefault.id
    : virtualEntries.some((entry) => envMachineId(entry.kind) === defaultEnvId)
      ? defaultEnvId
      : virtualEntries[0]
        ? envMachineId(virtualEntries[0].kind)
        : defaultEnvId;

  const machines: ComputerMachineSummary[] = [
    ...virtualEntries.map((entry) => {
      const id = envMachineId(entry.kind);
      return toEnvSummary(entry, !uiDefault && id === defaultMachineId, counts.get(id) ?? 0);
    }),
    ...rows.map((row) => toUiSummary(row, counts.get(row.id) ?? 0)),
  ];

  return {
    machines,
    defaultMachineId,
    canManage,
    providers: computerProviderDescriptors(false),
  };
}

export async function listComputerMachines(
  deps: ComputerMachinesDeps,
  actor: Actor,
): Promise<ComputerMachineListResult> {
  await ensureLegacyMachineMigrated(deps);
  const [rows, counts, canManage] = await Promise.all([
    runAsSystem("list deployment computer machines", () =>
      deps.prisma.deploymentComputerMachine.findMany({
        select: MACHINE_ROW_SELECT,
        orderBy: [{ createdAt: "asc" }, { name: "asc" }],
      }),
    ),
    assignedBotCounts(deps.prisma),
    isAdmin(deps, actor.userId),
  ]);
  return buildPoolList(deps, rows, counts, canManage);
}

export async function getComputerMachine(
  deps: ComputerMachinesDeps,
  actor: Actor,
  id: string,
): Promise<ComputerMachineDetail> {
  await requireAdmin(deps, actor.userId);
  if (isEnvMachineId(id)) {
    throw new ORPCError("BAD_REQUEST", { message: "Environment machines are read-only" });
  }
  await ensureLegacyMachineMigrated(deps);
  const [row, botCount] = await Promise.all([
    runAsSystem("read deployment computer machine", () =>
      deps.prisma.deploymentComputerMachine.findUnique({
        where: { id },
        select: MACHINE_ROW_SELECT,
      }),
    ),
    countAssignedBots(deps.prisma, id),
  ]);
  if (!row) throw new ORPCError("NOT_FOUND", { message: "Machine not found" });
  const values = await decryptMachineValues(deps, row);
  return toDetail(row, values, botCount);
}

export async function testComputerMachine(
  deps: ComputerMachinesDeps,
  actor: Actor,
  input: ComputerMachineTestInput,
): Promise<ComputerMachineTestResult> {
  await requireAdmin(deps, actor.userId);
  if (!computerProviderDescriptors(false).some((p) => p.id === input.providerKind)) {
    throw new ClientError("BAD_REQUEST", computerProviderProblems.unknownProvider);
  }
  let values = { ...input.values };
  if (input.machineId) {
    if (isEnvMachineId(input.machineId)) {
      throw new ORPCError("BAD_REQUEST", { message: "Environment machines are read-only" });
    }
    await ensureLegacyMachineMigrated(deps);
    const existing = await runAsSystem("read deployment computer machine for test", () =>
      deps.prisma.deploymentComputerMachine.findUnique({
        where: { id: input.machineId },
        select: MACHINE_ROW_SELECT,
      }),
    );
    if (!existing) throw new ORPCError("NOT_FOUND", { message: "Machine not found" });
    if (existing.providerKind === input.providerKind) {
      const saved = await decryptMachineValues(deps, existing);
      values = mergeSecretValues(input.providerKind, values, saved);
    }
  }

  let config: CheckedMachineConfig;
  try {
    config = validateMachineValues(input.providerKind, values);
  } catch (error) {
    return {
      ok: false,
      latencyMs: 0,
      hostAddress: null,
      message: safeTestFailureMessage(error, input.providerKind, values),
    };
  }

  const signal = AbortSignal.timeout(VERIFY_TIMEOUT_MS);
  const startedAt = performance.now();
  try {
    return await runMachineVerify(deps, config, signal);
  } catch (error) {
    getLogger().warn("computer_machines.test_failed", {
      provider: input.providerKind,
      "user.id": actor.userId,
      "error.name": error instanceof Error ? error.name : typeof error,
    });
    return {
      ok: false,
      latencyMs: Math.max(0, Math.round(performance.now() - startedAt)),
      hostAddress: config.hostAddress,
      message: safeTestFailureMessage(error, input.providerKind, values),
    };
  }
}

async function prepareCheckedMachineConfig(
  deps: ComputerMachinesDeps,
  actor: Actor,
  providerKind: string,
  values: Record<string, string>,
  explicitDefaults: ComputerMachineDefaults | undefined,
  verifyLive: boolean,
  logEvent: string,
): Promise<CheckedMachineConfig> {
  const signal = AbortSignal.timeout(VERIFY_TIMEOUT_MS);
  try {
    const config = validateMachineValues(providerKind, values, explicitDefaults);
    if (verifyLive) {
      await runMachineVerify(deps, config, signal);
    } else {
      const descriptor = computerProviderDescriptor(config.providerKind);
      for (const field of descriptor.fields) {
        if (field.kind === "url" && config.values[field.key]) {
          await assertAllowedMachineUrl(
            deps,
            config.values[field.key]!,
            config.allowPrivateUrls,
            signal,
          );
        }
      }
    }
    return config;
  } catch (error) {
    getLogger().warn(logEvent, {
      provider: providerKind,
      "user.id": actor.userId,
      "error.name": error instanceof Error ? error.name : typeof error,
    });
    throw new ClientError("BAD_REQUEST", computerProviderProblems.verificationFailed);
  }
}

export async function createComputerMachine(
  deps: ComputerMachinesDeps,
  actor: Actor,
  input: ComputerMachineCreateInput,
): Promise<ComputerMachineDetail> {
  await requireAdmin(deps, actor.userId);
  await ensureLegacyMachineMigrated(deps);

  const config = await prepareCheckedMachineConfig(
    deps,
    actor,
    input.providerKind,
    { ...input.values },
    input.defaults,
    Boolean(input.verify),
    "computer_machines.create_verify_failed",
  );

  const id = randomUUID();
  const stored = await encryptMachineConfig(deps, actor, id, config.providerKind, config.values);
  let row: MachineRow;
  try {
    row = await withTransactionRetry(() =>
      runAsSystem("create deployment computer machine", () =>
        deps.prisma.$transaction(
          async (tx) => {
            if (input.isDefault) {
              await tx.deploymentComputerMachine.updateMany({
                where: { isDefault: true },
                data: { isDefault: false },
              });
            }
            const created = await tx.deploymentComputerMachine.create({
              data: {
                id,
                name: input.name,
                providerKind: config.providerKind,
                hostAddress: config.hostAddress,
                defaults: Object.keys(config.defaults).length ? config.defaults : Prisma.JsonNull,
                configCipher: stored.ciphertext,
                isDefault: Boolean(input.isDefault),
              },
              select: MACHINE_ROW_SELECT,
            });
            await savedSecretIn(deps, tx, stored.ciphertext);
            return created;
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        ),
      ),
    );
  } catch (error) {
    await cleanUpUnsavedSecret(deps, machineSecret(id, stored.ciphertext));
    if (isUniqueConstraintError(error)) {
      throw new ClientError("CONFLICT", "A machine with that name already exists");
    }
    throw error;
  }

  await refreshComputerProvider(deps.sandbox);
  return toDetail(row, config.values, 0);
}

export async function updateComputerMachine(
  deps: ComputerMachinesDeps,
  actor: Actor,
  input: ComputerMachineUpdateInput,
): Promise<ComputerMachineDetail> {
  await requireAdmin(deps, actor.userId);
  if (isEnvMachineId(input.id)) {
    throw new ORPCError("BAD_REQUEST", { message: "Environment machines are read-only" });
  }
  await ensureLegacyMachineMigrated(deps);

  const existing = await runAsSystem("read deployment computer machine for update", () =>
    deps.prisma.deploymentComputerMachine.findUnique({
      where: { id: input.id },
      select: MACHINE_ROW_SELECT,
    }),
  );
  if (!existing) throw new ORPCError("NOT_FOUND", { message: "Machine not found" });

  const existingValues = await decryptMachineValues(deps, existing);
  const existingDefaults = normalizeDefaults(existing.defaults);

  let nextValues = existingValues;
  let nextHostAddress = existing.hostAddress;
  let nextDefaults = input.defaults
    ? mergeDefaults(existingDefaults, input.defaults)
    : existingDefaults;
  let stored: { ciphertext: string } | undefined;

  if (input.values !== undefined) {
    const mergedValues = mergeSecretValues(existing.providerKind, input.values, existingValues);
    const config = await prepareCheckedMachineConfig(
      deps,
      actor,
      existing.providerKind,
      mergedValues,
      input.defaults,
      Boolean(input.verify),
      "computer_machines.update_verify_failed",
    );
    nextValues = config.values;
    nextHostAddress = config.hostAddress;
    nextDefaults = config.defaults;
    stored = await encryptMachineConfig(
      deps,
      actor,
      existing.id,
      existing.providerKind,
      nextValues,
    );
  }

  let updatedRow: MachineRow;
  let replaced: SecretCleanup | undefined;
  try {
    const result = await withTransactionRetry(() =>
      runAsSystem("update deployment computer machine", () =>
        deps.prisma.$transaction(
          async (tx) => {
            const current = await tx.deploymentComputerMachine.findUnique({
              where: { id: input.id },
              select: { id: true, configCipher: true },
            });
            if (!current) return null;

            if (input.isDefault === true) {
              await tx.deploymentComputerMachine.updateMany({
                where: { id: { not: input.id }, isDefault: true },
                data: { isDefault: false },
              });
            }

            const data: Prisma.DeploymentComputerMachineUpdateInput = {
              ...(input.name !== undefined ? { name: input.name } : {}),
              ...(input.isDefault !== undefined ? { isDefault: input.isDefault } : {}),
              ...(input.values !== undefined
                ? {
                    hostAddress: nextHostAddress,
                    defaults: Object.keys(nextDefaults).length ? nextDefaults : Prisma.JsonNull,
                    configCipher: stored!.ciphertext,
                  }
                : input.defaults !== undefined
                  ? { defaults: Object.keys(nextDefaults).length ? nextDefaults : Prisma.JsonNull }
                  : {}),
            };

            const saved = await tx.deploymentComputerMachine.update({
              where: { id: input.id },
              data,
              select: MACHINE_ROW_SELECT,
            });

            let cleanup: SecretCleanup | undefined;
            if (stored) {
              await savedSecretIn(deps, tx, stored.ciphertext);
              if (current.configCipher && current.configCipher !== stored.ciphertext) {
                cleanup = machineSecret(input.id, current.configCipher);
                await recordSecretCleanup(deps, tx, cleanup);
              }
            }
            return { saved, cleanup };
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        ),
      ),
    );
    if (!result) {
      if (stored) await cleanUpUnsavedSecret(deps, machineSecret(input.id, stored.ciphertext));
      throw new ORPCError("NOT_FOUND", { message: "Machine not found" });
    }
    updatedRow = result.saved;
    replaced = result.cleanup;
  } catch (error) {
    if (stored) await cleanUpUnsavedSecret(deps, machineSecret(input.id, stored.ciphertext));
    if (isUniqueConstraintError(error)) {
      throw new ClientError("CONFLICT", "A machine with that name already exists");
    }
    throw error;
  }

  if (replaced) await finishSecretCleanup(deps, replaced);
  await refreshComputerProvider(deps.sandbox);
  const botCount = await countAssignedBots(deps.prisma, input.id);
  return toDetail(updatedRow, nextValues, botCount);
}

export async function setDefaultComputerMachine(
  deps: ComputerMachinesDeps,
  actor: Actor,
  input: ComputerMachineSetDefaultInput,
): Promise<ComputerMachineListResult> {
  await requireAdmin(deps, actor.userId);
  await ensureLegacyMachineMigrated(deps);

  const virtualEntries = envEntries(deps);
  if (isEnvMachineId(input.machineId)) {
    const primaryEnvId = envMachineId(deps.env.sandboxProvider);
    if (
      input.machineId !== primaryEnvId ||
      !virtualEntries.some((entry) => envMachineId(entry.kind) === primaryEnvId)
    ) {
      throw new ORPCError("BAD_REQUEST", {
        message: "Only the primary environment machine or a UI machine can be set as default",
      });
    }
    await withTransactionRetry(() =>
      runAsSystem("set environment computer machine as default", () =>
        deps.prisma.$transaction(
          async (tx) => {
            await tx.deploymentComputerMachine.updateMany({
              where: { isDefault: true },
              data: { isDefault: false },
            });
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        ),
      ),
    );
  } else {
    const updated = await withTransactionRetry(() =>
      runAsSystem("set UI computer machine as default", () =>
        deps.prisma.$transaction(
          async (tx) => {
            const target = await tx.deploymentComputerMachine.findUnique({
              where: { id: input.machineId },
              select: { id: true },
            });
            if (!target) return false;
            await tx.deploymentComputerMachine.updateMany({
              where: { id: { not: input.machineId }, isDefault: true },
              data: { isDefault: false },
            });
            await tx.deploymentComputerMachine.update({
              where: { id: input.machineId },
              data: { isDefault: true },
            });
            return true;
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        ),
      ),
    );
    if (!updated) throw new ORPCError("NOT_FOUND", { message: "Machine not found" });
  }

  await refreshComputerProvider(deps.sandbox);
  return listComputerMachines(deps, actor);
}

export async function deleteComputerMachine(
  deps: ComputerMachinesDeps,
  actor: Actor,
  input: ComputerMachineDeleteInput,
): Promise<ComputerMachineListResult> {
  await requireAdmin(deps, actor.userId);
  if (isEnvMachineId(input.id)) {
    throw new ORPCError("BAD_REQUEST", { message: "Environment machines are read-only" });
  }
  await ensureLegacyMachineMigrated(deps);

  const virtualEntries = envEntries(deps);
  const outcome = await withTransactionRetry(() =>
    runAsSystem("delete deployment computer machine", () =>
      deps.prisma.$transaction(
        async (tx) => {
          const target = await tx.deploymentComputerMachine.findUnique({
            where: { id: input.id },
            select: { id: true, configCipher: true },
          });
          if (!target) return { status: "not_found" as const };

          const assignedBots = await tx.bot.findMany({
            where: { computerMachineId: input.id },
            select: { id: true, name: true },
            orderBy: { name: "asc" },
          });

          if (assignedBots.length > 0 && !input.reassignToMachineId) {
            return { status: "in_use" as const, assignedBots };
          }

          if (input.reassignToMachineId) {
            if (input.reassignToMachineId === input.id) {
              return { status: "invalid_reassign_self" as const };
            }
            if (isEnvMachineId(input.reassignToMachineId)) {
              const validEnv = virtualEntries.some(
                (entry) => envMachineId(entry.kind) === input.reassignToMachineId,
              );
              if (!validEnv) return { status: "invalid_reassign_target" as const };
            } else {
              const dest = await tx.deploymentComputerMachine.findUnique({
                where: { id: input.reassignToMachineId },
                select: { id: true },
              });
              if (!dest) return { status: "invalid_reassign_target" as const };
            }
            if (assignedBots.length > 0) {
              await tx.bot.updateMany({
                where: { computerMachineId: input.id },
                data: { computerMachineId: input.reassignToMachineId },
              });
            }
          }

          await tx.deploymentComputerMachine.delete({ where: { id: input.id } });
          const cleanups: SecretCleanup[] = [machineSecret(input.id, target.configCipher)];
          await recordSecretCleanup(deps, tx, cleanups[0]!);

          if (input.id === LEGACY_DEPLOYMENT_MACHINE_ID) {
            const legacy = await tx.deploymentSettings.findUnique({
              where: { id: "default" },
              select: { computerProviderCipher: true },
            });
            if (legacy?.computerProviderCipher) {
              await tx.deploymentSettings.upsert({
                where: { id: "default" },
                create: { id: "default", computerProvider: null, computerProviderCipher: null },
                update: { computerProvider: null, computerProviderCipher: null },
              });
              const legacyCleanup = legacyDeploymentSecret(legacy.computerProviderCipher);
              await recordSecretCleanup(deps, tx, legacyCleanup);
              cleanups.push(legacyCleanup);
            }
          }

          return { status: "deleted" as const, cleanups };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    ),
  );

  if (outcome.status === "not_found") {
    throw new ORPCError("NOT_FOUND", { message: "Machine not found" });
  }
  if (outcome.status === "invalid_reassign_self") {
    throw new ORPCError("BAD_REQUEST", { message: "Cannot reassign bots to the deleted machine" });
  }
  if (outcome.status === "invalid_reassign_target") {
    throw new ORPCError("BAD_REQUEST", { message: "Reassignment target machine not found" });
  }
  if (outcome.status === "in_use") {
    throw new ORPCError("CONFLICT", {
      message: `Machine is still assigned to ${outcome.assignedBots.length} bot(s). Reassign them before deleting.`,
      data: {
        code: COMPUTER_MACHINE_IN_USE_ERROR,
        bots: outcome.assignedBots,
      },
    });
  }

  for (const cleanup of outcome.cleanups) {
    await finishSecretCleanup(deps, cleanup);
  }
  await refreshComputerProvider(deps.sandbox);
  return listComputerMachines(deps, actor);
}
