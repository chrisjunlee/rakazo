import type { SecretStore } from "@rakazo/adapter-kit";
import type { SecretCleanup, SecretCleanupDeps } from "@rakazo/adapters";
import {
  cleanUpUnsavedSecret,
  computerProviderDefaultsFromOptions,
  computerProviderDescriptor,
  computerProviderDescriptors,
  computerProviderHostAddress,
  DEPLOYMENT_COMPUTER_PROVIDER_RECORD,
  deploymentComputerMachineRecordId,
  parseStoredComputerSettings,
  savedSecretIn,
} from "@rakazo/adapters";
import type { PrismaClient } from "@rakazo/db";
import { Prisma, runAsSystem, withTransactionRetry } from "@rakazo/db";
import { getLogger } from "@rakazo/logging";

export const LEGACY_DEPLOYMENT_MACHINE_ID = "legacy-deployment-provider";

export function machineSecret(machineId: string, ref: string): SecretCleanup {
  return {
    kind: "deployment_computer_machine",
    recordId: deploymentComputerMachineRecordId(machineId),
    ref,
  };
}

export function legacyDeploymentSecret(ref: string): SecretCleanup {
  return {
    kind: "deployment_computer_provider",
    recordId: DEPLOYMENT_COMPUTER_PROVIDER_RECORD,
    ref,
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

export async function ensureLegacyMachineMigrated(deps: {
  prisma: PrismaClient;
  secrets: Pick<SecretStore, "put" | "load" | "delete" | "isRemote">;
  jobs: SecretCleanupDeps["jobs"];
}): Promise<void> {
  const legacy = await runAsSystem("check legacy deployment computer provider", () =>
    deps.prisma.deploymentSettings.findUnique({
      where: { id: "default" },
      select: { computerProvider: true, computerProviderCipher: true },
    }),
  );
  if (!legacy?.computerProvider || !legacy.computerProviderCipher) return;

  const alreadyMigrated = await runAsSystem("check migrated legacy computer machine", () =>
    deps.prisma.deploymentComputerMachine.findUnique({
      where: { id: LEGACY_DEPLOYMENT_MACHINE_ID },
      select: { id: true },
    }),
  );
  if (alreadyMigrated) return;

  if (!computerProviderDescriptors(false).some((p) => p.id === legacy.computerProvider)) return;

  let plaintext: string;
  try {
    plaintext = await deps.secrets.load(
      legacy.computerProviderCipher,
      DEPLOYMENT_COMPUTER_PROVIDER_RECORD,
    );
  } catch (error) {
    getLogger().warn("computer_machines.legacy_decrypt_failed", {
      provider: legacy.computerProvider,
      "error.name": error instanceof Error ? error.name : typeof error,
    });
    return;
  }

  const parsed = parseStoredComputerSettings(plaintext, { scope: "deployment" });
  if (!parsed || parsed.provider !== legacy.computerProvider) return;

  const descriptor = computerProviderDescriptor(parsed.provider);
  const verifiedOptions = descriptor.verify(parsed.values, { scope: "deployment" });
  const hostAddress = computerProviderHostAddress(parsed.provider, verifiedOptions);
  const defaults = computerProviderDefaultsFromOptions(parsed.provider, verifiedOptions);

  const stored = await deps.secrets.put(
    JSON.stringify({ provider: parsed.provider, values: parsed.values }),
    {
      operationId: "computer-machines-legacy-migration",
      traceId: "computer-machines-legacy-migration",
      spaceId: "system",
      userId: "system",
      signal: new AbortController().signal,
    },
    { recordId: deploymentComputerMachineRecordId(LEGACY_DEPLOYMENT_MACHINE_ID) },
  );

  let created = false;
  try {
    created = await withTransactionRetry(() =>
      runAsSystem("migrate legacy deployment computer provider to machine pool", () =>
        deps.prisma.$transaction(
          async (tx) => {
            const exists = await tx.deploymentComputerMachine.findUnique({
              where: { id: LEGACY_DEPLOYMENT_MACHINE_ID },
              select: { id: true },
            });
            if (exists) return false;

            const currentLegacy = await tx.deploymentSettings.findUnique({
              where: { id: "default" },
              select: { computerProvider: true, computerProviderCipher: true },
            });
            if (!currentLegacy?.computerProvider || !currentLegacy.computerProviderCipher) {
              return false;
            }

            const existingDefault = await tx.deploymentComputerMachine.findFirst({
              where: { isDefault: true },
              select: { id: true },
            });
            const baseName = `${descriptor.displayName} (Legacy)`;
            const nameTaken = await tx.deploymentComputerMachine.findFirst({
              where: { name: { equals: baseName, mode: "insensitive" } },
              select: { id: true },
            });
            const name = nameTaken
              ? `${descriptor.displayName} (Legacy ${LEGACY_DEPLOYMENT_MACHINE_ID.slice(0, 6)})`
              : baseName;

            await tx.deploymentComputerMachine.create({
              data: {
                id: LEGACY_DEPLOYMENT_MACHINE_ID,
                name,
                providerKind: parsed.provider,
                hostAddress,
                defaults: Object.keys(defaults).length ? defaults : Prisma.JsonNull,
                configCipher: stored.ciphertext,
                isDefault: !existingDefault,
              },
            });
            await savedSecretIn(deps, tx, stored.ciphertext);
            return true;
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        ),
      ),
    );
  } catch (error) {
    await cleanUpUnsavedSecret(
      deps,
      machineSecret(LEGACY_DEPLOYMENT_MACHINE_ID, stored.ciphertext),
    );
    if (isUniqueConstraintError(error)) return;
    throw error;
  }

  if (!created) {
    await cleanUpUnsavedSecret(
      deps,
      machineSecret(LEGACY_DEPLOYMENT_MACHINE_ID, stored.ciphertext),
    );
  }
}
