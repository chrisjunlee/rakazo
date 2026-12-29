import type { ComputerRef, SandboxProvider, SecretStore } from "@rakazo/adapter-kit";
import type { ComputerMachineDefaults, ComputerResourceOverrides } from "@rakazo/contracts";
import { ComputerMachineDefaultsSchema, ComputerResourceOverridesSchema } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { runAsSystem } from "@rakazo/db";
import { credentialDigest } from "../../secrets/credential-digest.js";
import { deploymentComputerMachineRecordId } from "../../secrets/secret-cleanup.js";
import type {
  ComputerSettingsVerifyOptions,
  SandboxProviderOptions,
} from "../computer-provider-descriptor.js";
import { envBindings } from "../computer-provider-descriptor.js";
import {
  computerProviderDescriptor,
  computerProviderRegistry,
} from "../computer-provider-registry.js";
import { computerProviders, isKnownSandboxKind } from "../computer-providers.js";
import type { ComputerGrant } from "../sign-in/computer-sign-in.js";

export const COMPUTER_PROVIDER_SECRET_KIND = "computer-provider";
/** Record id binding the deployment's encrypted computer settings to its settings row. */
export const DEPLOYMENT_COMPUTER_PROVIDER_RECORD = "deployment-computer-provider";
export const LEGACY_DEPLOYMENT_MACHINE_ID = "legacy-deployment-provider";
/** Settings change rarely; other instances pick up a change within this window. */
export const SETTINGS_TTL_MS = 5_000;
export const ENV_MACHINE_PREFIX = "env:";
export interface PoolComputerMachine {
  id: string;
  name: string;
  providerKind: string;
  hostAddress: string | null;
  defaults: ComputerMachineDefaults;
  isDefault: boolean;
  settings: StoredComputerSettings | null;
  /** Set when this specific machine's config cipher failed to decrypt or validate. */
  loadError?: unknown;
}
export interface BotComputerTarget {
  computerMachineId: string | null;
  computerOverrides: ComputerResourceOverrides | null;
}
export function normalizeComputerOverrides(
  overrides: ComputerResourceOverrides | null | undefined,
): ComputerResourceOverrides | null {
  if (!overrides) return null;
  const normalized: ComputerResourceOverrides = {};
  if (overrides.cpuLimit?.trim()) normalized.cpuLimit = overrides.cpuLimit.trim();
  if (overrides.memoryLimit?.trim()) normalized.memoryLimit = overrides.memoryLimit.trim();
  if (overrides.processLimit?.trim()) normalized.processLimit = overrides.processLimit.trim();
  if (overrides.computerImage?.trim()) normalized.computerImage = overrides.computerImage.trim();
  return Object.keys(normalized).length > 0 ? normalized : null;
}
export function overridesDigestOf(overrides: ComputerResourceOverrides | null | undefined): string {
  const normalized = normalizeComputerOverrides(overrides);
  if (!normalized) return "none";
  const sorted = Object.keys(normalized)
    .sort()
    .map((key) => [key, normalized[key as keyof ComputerResourceOverrides]]);
  return credentialDigest(JSON.stringify(sorted));
}
export function applyComputerOverridesToValues(
  providerKind: string,
  values: Record<string, string>,
  overrides: ComputerResourceOverrides | null | undefined,
): Record<string, string> {
  const normalized = normalizeComputerOverrides(overrides);
  if (!normalized) return values;
  const descriptor = computerProviderRegistry.find((entry) => entry.id === providerKind);
  const fields =
    descriptor?.fields ??
    (isKnownSandboxKind(providerKind)
      ? computerProviders[providerKind].settings?.fields
      : undefined);
  if (!fields) return values;
  const allowedKeys = new Set(fields.map((field) => field.key));
  const merged = { ...values };
  for (const [key, rawValue] of Object.entries(normalized)) {
    if (!allowedKeys.has(key)) continue;
    if (typeof rawValue === "string" && rawValue.trim()) merged[key] = rawValue.trim();
  }
  return merged;
}
export function computerOverridesToOptions(
  providerKind: string,
  overrides: ComputerResourceOverrides | null | undefined,
): Partial<SandboxProviderOptions> {
  const normalized = normalizeComputerOverrides(overrides);
  if (!normalized || !isKnownSandboxKind(providerKind)) return {};
  const def = computerProviders[providerKind];
  const mapped: Record<string, string> = {};
  const fields = def.settings?.fields;
  if (fields) {
    for (const field of fields) {
      if (field.key in normalized) {
        const value = normalized[field.key as keyof ComputerResourceOverrides];
        if (value) mapped[field.option] = value;
      }
    }
    return mapped as Partial<SandboxProviderOptions>;
  }
  for (const [option] of envBindings(def)) {
    if (option.endsWith("CpuLimit") && normalized.cpuLimit) mapped[option] = normalized.cpuLimit;
    else if (option.endsWith("MemoryLimit") && normalized.memoryLimit)
      mapped[option] = normalized.memoryLimit;
    else if (option.endsWith("ProcessLimit") && normalized.processLimit)
      mapped[option] = normalized.processLimit;
    else if (option.endsWith("ComputerImage") && normalized.computerImage)
      mapped[option] = normalized.computerImage;
  }
  return mapped as Partial<SandboxProviderOptions>;
}
export interface StoredComputerSettings {
  provider: string;
  values: Record<string, string>;
  /** Retain other deployment connections for computers already running there. */
  connections?: Record<string, Record<string, string>>;
  /** An account's sign-in to the provider, which stands in for `values`. */
  grant?: ComputerGrant;
  /** Ciphertext identifies a credential version without retaining another plaintext copy. */
  ciphertext?: string;
  /** The account's secret row holding these settings. */
  secretId?: string;
}
export interface ComputerProviderSelection {
  provider: string;
  settings: StoredComputerSettings | null;
}
export function parseStoredComputerSettings(
  plaintext: string,
  verifyOptions?: ComputerSettingsVerifyOptions,
): StoredComputerSettings | null {
  try {
    const value = JSON.parse(plaintext);
    if (
      typeof value.provider !== "string" ||
      !value.values ||
      typeof value.values !== "object" ||
      Array.isArray(value.values) ||
      Object.values(value.values).some((v) => typeof v !== "string")
    )
      return null;
    const grant = parseGrant(value.grant);
    if (grant === null) return null;
    const descriptor = computerProviderDescriptor(value.provider);
    if (grant && !descriptor.signIn) return null;
    if (!grant) descriptor.verify(value.values, verifyOptions);
    const connections: Record<string, Record<string, string>> = {};
    if (value.connections) {
      for (const [id, values] of Object.entries(value.connections)) {
        if (
          !values ||
          typeof values !== "object" ||
          Array.isArray(values) ||
          Object.values(values).some((entry) => typeof entry !== "string")
        )
          return null;
        computerProviderDescriptor(id).verify(values as Record<string, string>, verifyOptions);
        connections[id] = values as Record<string, string>;
      }
    }
    return {
      provider: value.provider,
      values: value.values,
      ...(grant ? { grant } : {}),
      ...(Object.keys(connections).length ? { connections } : {}),
    };
  } catch {
    return null;
  }
}
/** Undefined when absent, null when malformed. */
function parseGrant(value: unknown): ComputerGrant | null | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object") return null;
  const { accessToken, refreshToken, expiresAt } = value as Record<string, unknown>;
  if (typeof accessToken !== "string") return null;
  if (refreshToken !== undefined && typeof refreshToken !== "string") return null;
  if (expiresAt !== undefined && typeof expiresAt !== "number") return null;
  return {
    accessToken,
    ...(refreshToken ? { refreshToken } : {}),
    ...(expiresAt !== undefined ? { expiresAt } : {}),
  };
}
/**
 * `strict` callers route computers, so a store that cannot be read right now fails the call
 * rather than look like a removed connection; Settings stays readable so an admin can replace it.
 */
async function decryptSettings(
  secrets: Pick<SecretStore, "load">,
  secret: { id: string; ciphertext: string },
  strict: boolean,
  verifyOptions?: ComputerSettingsVerifyOptions,
) {
  let plaintext: string;
  try {
    plaintext = await secrets.load(secret.ciphertext, secret.id);
  } catch (error) {
    if (strict) throw error;
    return null;
  }
  const settings = parseStoredComputerSettings(plaintext, verifyOptions);
  return settings ? { ...settings, ciphertext: secret.ciphertext } : null;
}
export async function loadDeploymentComputerMachines(
  prisma: PrismaClient,
  secrets: Pick<SecretStore, "load">,
): Promise<PoolComputerMachine[]> {
  const rows = await runAsSystem("read deployment computer machines", () =>
    prisma.deploymentComputerMachine.findMany({
      orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
      select: {
        id: true,
        name: true,
        providerKind: true,
        hostAddress: true,
        defaults: true,
        configCipher: true,
        isDefault: true,
      },
    }),
  );
  const machines: PoolComputerMachine[] = [];
  for (const row of rows) {
    let settings: StoredComputerSettings | null = null;
    let loadError: unknown;
    try {
      settings = await decryptSettings(
        secrets,
        { id: deploymentComputerMachineRecordId(row.id), ciphertext: row.configCipher },
        true,
        { scope: "deployment" },
      );
      if (settings && settings.provider !== row.providerKind) settings = null;
    } catch (error) {
      loadError = error;
    }
    const parsedDefaults = ComputerMachineDefaultsSchema.safeParse(row.defaults);
    machines.push({
      id: row.id,
      name: row.name,
      providerKind: row.providerKind,
      hostAddress: row.hostAddress,
      defaults: parsedDefaults.success ? parsedDefaults.data : {},
      isDefault: row.isDefault,
      settings,
      ...(loadError !== undefined ? { loadError } : {}),
    });
  }
  return machines;
}
export async function loadBotComputerTarget(
  prisma: PrismaClient,
  homeKey: string,
): Promise<BotComputerTarget | null> {
  return runAsSystem("read bot computer target", async () => {
    const computer = await prisma.computer.findUnique({
      where: { homeKey },
      select: {
        scope: true,
        bots: {
          select: { computerMachineId: true, computerOverrides: true },
          orderBy: { updatedAt: "desc" },
          take: 5,
        },
        memberBot: {
          select: { computerMachineId: true, computerOverrides: true },
        },
      },
    });
    if (!computer) return null;
    const bot =
      computer.scope === "member"
        ? computer.memberBot
        : (computer.bots.find((entry) => entry.computerMachineId !== null) ??
          (computer.scope !== "team" ? computer.bots[0] : null) ??
          null);
    if (!bot) return null;
    const parsedOverrides = bot.computerOverrides
      ? ComputerResourceOverridesSchema.safeParse(bot.computerOverrides)
      : null;
    return {
      computerMachineId: bot.computerMachineId ?? null,
      computerOverrides: parsedOverrides?.success
        ? normalizeComputerOverrides(parsedOverrides.data)
        : null,
    };
  });
}
export function computerSettingsForProvider(
  settings: StoredComputerSettings | null,
  provider: string,
): StoredComputerSettings | null {
  if (!settings) return null;
  const values =
    settings.provider === provider ? settings.values : settings.connections?.[provider];
  return values ? { provider, values, ciphertext: settings.ciphertext } : null;
}

export function isSameProvisionMachine(
  targetMachineId: string | undefined,
  requestMachineId: string | undefined,
): boolean {
  if (!targetMachineId) return true;
  if (targetMachineId.startsWith(ENV_MACHINE_PREFIX)) {
    return !requestMachineId || requestMachineId === targetMachineId;
  }
  return (
    requestMachineId === targetMachineId ||
    (!requestMachineId && targetMachineId === LEGACY_DEPLOYMENT_MACHINE_ID)
  );
}

export function findLegacyPoolCandidate(
  machines: readonly PoolComputerMachine[],
  kind: string,
): PoolComputerMachine | undefined {
  return (
    machines.find(
      (entry) =>
        entry.id === LEGACY_DEPLOYMENT_MACHINE_ID && entry.providerKind === kind && entry.settings,
    ) ?? machines.find((entry) => entry.providerKind === kind && entry.settings)
  );
}

export async function resolveMachineTarget(input: {
  homeKey?: string;
  primary: SandboxProvider;
  hasLoadMachines: boolean;
  loadBotTarget: (homeKey: string) => Promise<BotComputerTarget | null>;
  loadOwn: (homeKey: string) => Promise<StoredComputerSettings | null>;
  overrideKindFor: (homeKey?: string) => string | undefined;
  canUseEnvProvider: (kind: string) => boolean;
  currentMachines: () => Promise<PoolComputerMachine[]>;
  reloadMachines: () => Promise<PoolComputerMachine[]>;
  machineProviderFor: (
    machine: PoolComputerMachine,
    overrides: ComputerResourceOverrides | null | undefined,
  ) => Promise<SandboxProvider>;
  overrideProviderFor: (
    kind: string,
    overrides?: ComputerResourceOverrides | null,
  ) => Promise<SandboxProvider>;
  ownProviderFor: (
    settings: StoredComputerSettings,
    owner: string,
    overrides: ComputerResourceOverrides | null | undefined,
  ) => Promise<SandboxProvider>;
  currentSelection: () => Promise<ComputerProviderSelection>;
  selectedProvider: () => SandboxProvider | undefined;
  selectionLoaded: () => boolean;
  machinesLoaded: () => boolean;
  fallbackMachines: () => PoolComputerMachine[];
  connectionRequired: () => Error;
  notFound: (message: string) => Error;
}): Promise<{
  provider: SandboxProvider;
  machineId?: string;
  overridesDigest: string;
  ownConnection: boolean;
  envPinned: boolean;
}> {
  const botTarget = input.homeKey ? await input.loadBotTarget(input.homeKey) : null;
  const overrides = botTarget?.computerOverrides ?? null;
  const overridesDigest = overridesDigestOf(overrides);
  if (botTarget?.computerMachineId) {
    const assignedId = botTarget.computerMachineId;
    if (assignedId.startsWith(ENV_MACHINE_PREFIX)) {
      const envKind = assignedId.slice(ENV_MACHINE_PREFIX.length);
      if (envKind !== input.primary.describe().id && !input.canUseEnvProvider(envKind)) {
        throw input.connectionRequired();
      }
      return {
        provider: await input.overrideProviderFor(envKind, overrides),
        machineId: assignedId,
        overridesDigest,
        ownConnection: false,
        envPinned: false,
      };
    }
    let machines = await input.currentMachines();
    let machine = machines.find((entry) => entry.id === assignedId);
    if (!machine) {
      machines = await input.reloadMachines();
      machine = machines.find((entry) => entry.id === assignedId);
    }
    if (!machine) throw input.notFound("The assigned computer machine is no longer configured");
    if (machine.loadError) throw machine.loadError;
    if (!machine.settings) throw input.connectionRequired();
    return {
      provider: await input.machineProviderFor(machine, overrides),
      machineId: machine.id,
      overridesDigest,
      ownConnection: false,
      envPinned: false,
    };
  }
  const overrideKind = input.overrideKindFor(input.homeKey);
  if (overrideKind) {
    return {
      provider: await input.overrideProviderFor(overrideKind, overrides),
      machineId: `${ENV_MACHINE_PREFIX}${overrideKind}`,
      overridesDigest,
      ownConnection: false,
      envPinned: true,
    };
  }
  const own = input.homeKey ? await input.loadOwn(input.homeKey) : null;
  if (own) {
    return {
      provider: await input.ownProviderFor(own, input.homeKey!, overrides),
      overridesDigest,
      ownConnection: true,
      envPinned: false,
    };
  }
  if (input.hasLoadMachines) {
    const machines = await input.currentMachines().catch((error) => {
      if (!input.machinesLoaded()) throw error;
      return input.fallbackMachines();
    });
    const defaultMachine = machines.find((entry) => entry.isDefault);
    if (defaultMachine) {
      if (defaultMachine.loadError) throw defaultMachine.loadError;
      if (defaultMachine.settings) {
        return {
          provider: await input.machineProviderFor(defaultMachine, overrides),
          machineId: defaultMachine.id,
          overridesDigest,
          ownConnection: false,
          envPinned: false,
        };
      }
    }
  }
  const selection = await input.currentSelection().catch((error) => {
    if (!input.selectionLoaded()) throw error;
    return undefined;
  });
  const selected = input.selectedProvider();
  if (selection && selection.provider !== "default" && selected) {
    const provider =
      overrides && selection.settings
        ? await input.ownProviderFor(selection.settings, "deployment", overrides)
        : selected;
    return { provider, overridesDigest, ownConnection: false, envPinned: false };
  }
  const primaryKind = input.primary.describe().id;
  const provider = overrides
    ? await input.overrideProviderFor(primaryKind, overrides)
    : input.primary;
  return {
    provider,
    ...(input.hasLoadMachines ? { machineId: `${ENV_MACHINE_PREFIX}${primaryKind}` } : {}),
    overridesDigest,
    ownConnection: false,
    envPinned: false,
  };
}

export function pruneStalePoolProviders(
  providers: Map<string, { ciphertext: string; digest: string; machineId?: string }>,
  machines: readonly PoolComputerMachine[],
): void {
  const byId = new Map(machines.map((machine) => [machine.id, machine]));
  for (const [key, entry] of providers) {
    if (!entry.machineId) continue;
    const current = byId.get(entry.machineId);
    if (!current?.settings) {
      providers.delete(key);
      continue;
    }
    const ciphertext =
      current.settings.ciphertext ?? credentialDigest(JSON.stringify(current.settings));
    const baseDigest = credentialDigest(JSON.stringify(current.settings.values));
    if (entry.ciphertext !== ciphertext || !entry.digest.startsWith(`${baseDigest}:`)) {
      providers.delete(key);
    }
  }
}
export async function loadComputerProviderSelection(
  prisma: PrismaClient,
  secrets: Pick<SecretStore, "load">,
  strict = false,
): Promise<ComputerProviderSelection> {
  const row = await runAsSystem("read the deployment's computer provider", () =>
    prisma.deploymentSettings.findUnique({
      where: { id: "default" },
      select: { computerProvider: true, computerProviderCipher: true },
    }),
  );
  const settings = row?.computerProviderCipher
    ? await decryptSettings(
        secrets,
        {
          id: DEPLOYMENT_COMPUTER_PROVIDER_RECORD,
          ciphertext: row.computerProviderCipher,
        },
        strict,
      )
    : null;
  return {
    provider:
      settings && settings.provider === row?.computerProvider ? settings.provider : "default",
    settings,
  };
}
export async function loadAccountComputerSettings(
  prisma: PrismaClient,
  secrets: Pick<SecretStore, "load">,
  userId: string,
  strict = false,
) {
  const secret = await runAsSystem("read account computer settings", () =>
    prisma.secret.findFirst({
      where: { userId, spaceId: null, kind: COMPUTER_PROVIDER_SECRET_KIND },
      orderBy: { createdAt: "desc" },
      select: { id: true, ciphertext: true },
    }),
  );
  if (!secret) return null;
  const settings = await decryptSettings(secrets, secret, strict);
  return settings && computerProviderDescriptor(settings.provider).capabilities.perAccount
    ? { ...settings, secretId: secret.id }
    : null;
}
export async function loadComputerOwnerSettings(
  prisma: PrismaClient,
  secrets: Pick<SecretStore, "load">,
  homeKey: string,
  strict = false,
) {
  const computer = await runAsSystem("read computer owner", () =>
    prisma.computer.findUnique({ where: { homeKey }, select: { userId: true, scope: true } }),
  );
  return computer?.scope === "team"
    ? loadAccountComputerSettings(prisma, secrets, computer.userId, strict)
    : null;
}
/** What the computer's row, or the run that started this sandbox, recorded about its connection. */
export async function computerCreatedOnOwnConnection(
  prisma: PrismaClient,
  computer: Pick<ComputerRef, "botId" | "providerRef">,
): Promise<boolean | undefined> {
  return runAsSystem("read which connection a computer was created on", async () => {
    const row = await prisma.computer.findUnique({
      where: { homeKey: computer.botId },
      select: { id: true, providerRef: true, ownConnection: true },
    });
    if (!row) return undefined;
    if (row.providerRef === computer.providerRef) return row.ownConnection;
    const run = await prisma.computerRun.findFirst({
      where: { computerId: row.id, providerRef: computer.providerRef },
      orderBy: { startedAt: "desc" },
      select: { ownConnection: true },
    });
    return run?.ownConnection;
  });
}
