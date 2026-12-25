import { ORPCError } from "@orpc/server";
import {
  connectionModelSettings,
  enabledOpenAiCompatibleModelIds,
  listPiCatalog,
  liveCatalogEntry,
  parseModelSecret,
  readModelCredential,
} from "@rakazo/adapters";
import type { Actor, ModelSettings } from "@rakazo/contracts";
import { ModelSettingsSchema } from "@rakazo/contracts";
import { catalogEntryFor, modelSettingsDefaults } from "@rakazo/core";
import { accountPreferencesChangesScope, recordSecurityEvent, spaceChangesTopic } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { saveConnectionModelSettings } from "../../models/model-credentials.js";
import type { RouterDeps } from "../../router.js";
import type { AdminCommand, AdminContext, AdminResult } from "./admin-command.js";
import { AdminCommandError } from "./admin-command.js";

const CREDENTIAL_ID = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_STDIN_BYTES = 64 * 1024;
const MAX_MODEL_ID_LENGTH = 512;

const FIELD_ALIASES: Readonly<Record<string, keyof ModelSettings>> = {
  thinking: "reasoning",
  maxImages: "maxImagesPerPrompt",
};

const KNOWN_FIELDS = new Set<string>([
  "contextWindow",
  "maxTokens",
  "images",
  "maxImagesPerPrompt",
  "reasoning",
  "thinkingLevel",
]);

type ParsedSettingsPatch = {
  set: Partial<ModelSettings>;
  unset: Set<keyof ModelSettings>;
};

function validCredentialId(value: string | undefined): string | null {
  if (!value || !CREDENTIAL_ID.test(value)) return null;
  return value;
}

function validModelId(value: string | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed || trimmed.length > MAX_MODEL_ID_LENGTH) return null;
  return trimmed;
}

export const modelSettingsGetCommand: AdminCommand = {
  path: ["model-settings", "get"],
  usage: "<credential-id> [model-id]",
  flags: [],
  parse: ([rawCredentialId, rawModelId, ...extra]) => {
    const credentialId = validCredentialId(rawCredentialId);
    if (!credentialId || extra.length) return null;
    if (rawModelId !== undefined) {
      const modelId = validModelId(rawModelId);
      if (!modelId) return null;
      return (context) => getModelSettings(context, credentialId, modelId);
    }
    return (context) => getModelSettings(context, credentialId);
  },
};

export const modelSettingsSetCommand: AdminCommand = {
  path: ["model-settings", "set"],
  usage: "<credential-id> <model-id> [settings-json] [--replace]  # reads JSON from stdin if omitted or -",
  flags: ["replace"],
  parse: ([rawCredentialId, rawModelId, rawJson, ...extra], flags) => {
    const credentialId = validCredentialId(rawCredentialId);
    const modelId = validModelId(rawModelId);
    if (!credentialId || !modelId || extra.length) return null;
    const replace = flags.replace === true;
    return (context) => setModelSettings(context, credentialId, modelId, rawJson, { replace });
  },
};

export const modelSettingsResetCommand: AdminCommand = {
  path: ["model-settings", "reset"],
  usage: "<credential-id> <model-id>",
  flags: [],
  parse: ([rawCredentialId, rawModelId, ...extra]) => {
    const credentialId = validCredentialId(rawCredentialId);
    const modelId = validModelId(rawModelId);
    if (!credentialId || !modelId || extra.length) return null;
    return (context) => resetModelSettings(context, credentialId, modelId);
  },
};

async function readStdinText(): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    total += buffer.byteLength;
    if (total > MAX_STDIN_BYTES) throw new AdminCommandError("Model settings JSON is too large");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function parseModelSettingsPatch(raw: unknown): ParsedSettingsPatch {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new AdminCommandError("Model settings JSON must be an object");
  }
  const set: Record<string, unknown> = {};
  const unset = new Set<keyof ModelSettings>();
  const seenSources = new Map<keyof ModelSettings, { key: string; value: unknown }>();
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const canonical = (FIELD_ALIASES[key] ?? key) as keyof ModelSettings;
    if (!KNOWN_FIELDS.has(canonical)) {
      throw new AdminCommandError(`Unknown model setting "${key}"`);
    }
    const previous = seenSources.get(canonical);
    if (previous && !Object.is(previous.value, value)) {
      throw new AdminCommandError(
        `Conflicting values for "${previous.key}" and "${key}" (both map to "${canonical}")`,
      );
    }
    seenSources.set(canonical, { key, value });
    if (value === null) {
      unset.add(canonical);
      delete set[canonical];
    } else if (value !== undefined) {
      unset.delete(canonical);
      set[canonical] = value;
    }
  }
  return { set: set as Partial<ModelSettings>, unset };
}

function mergeModelSettings(
  current: ModelSettings | undefined,
  patch: ParsedSettingsPatch,
  replace: boolean,
): ModelSettings {
  const merged: Record<string, unknown> = replace ? {} : { ...current };
  for (const key of patch.unset) delete merged[key];
  for (const [key, value] of Object.entries(patch.set)) merged[key] = value;
  const parsed = ModelSettingsSchema.safeParse(merged);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "settings"}: ${issue.message}`)
      .join("; ");
    throw new AdminCommandError(`Invalid model settings: ${detail}`);
  }
  return parsed.data;
}

async function loadCredentialWithSecret(context: AdminContext, credentialId: string) {
  const credential = await context.prisma.userModelCredential.findFirst({
    where: { id: credentialId },
    include: { userPreferences: true },
  });
  if (!credential) throw new AdminCommandError("No model connection has that id");
  const secretRow = await context.prisma.secret.findFirst({
    where: { id: credential.secretId, userId: credential.userId, spaceId: null },
    select: { ciphertext: true },
  });
  if (!secretRow) throw new AdminCommandError("No stored secret found for that model connection");
  const plaintext = await readModelCredential(
    context.secrets,
    secretRow.ciphertext,
    credential.secretId,
    "connection",
  );
  const secret = parseModelSecret(plaintext);
  const defaultModel = credential.userPreferences.find(
    (pref) => pref.userId === credential.userId,
  )?.modelId;
  return { credential, secret, defaultModel };
}

async function ownerSpaceId(context: AdminContext, userId: string): Promise<string> {
  const member = await context.prisma.spaceMember.findFirst({
    where: { userId },
    select: { spaceId: true },
    orderBy: { createdAt: "asc" },
  });
  return member?.spaceId ?? "";
}

async function notifyModelSettingsChange(
  context: AdminContext,
  credential: { id: string; userId: string },
  spaceId: string,
  modelId: string,
  procedure: "admin.models.saveModelSettings" | "admin.models.resetModelSettings",
) {
  await recordSecurityEvent({
    type: "credential.changed",
    userId: credential.userId,
    ...(spaceId ? { spaceId } : {}),
    metadata: {
      procedure,
      kind: "model",
      credentialId: credential.id,
      modelId,
      by: "operator",
    },
  });
  if (context.realtime) {
    await bestEffort(
      "publish model settings change",
      context.realtime.publish(
        spaceChangesTopic(accountPreferencesChangesScope(credential.userId)),
        "preferences",
      ),
    );
  }
}

async function writeModelSettings(
  context: AdminContext,
  credential: { id: string; userId: string },
  spaceId: string,
  modelId: string,
  settings: ModelSettings,
) {
  const deps = { prisma: context.prisma, secrets: context.secrets } as unknown as RouterDeps;
  const actor = { userId: credential.userId, spaceId } as unknown as Actor;
  try {
    await saveConnectionModelSettings(deps, actor, {
      credentialId: credential.id,
      modelId,
      settings,
    });
  } catch (error) {
    if (error instanceof ORPCError) throw new AdminCommandError(error.message);
    throw error;
  }
}

export async function getModelSettings(
  context: AdminContext,
  credentialId: string,
  modelId?: string,
): Promise<AdminResult> {
  const { credential, secret, defaultModel } = await loadCredentialWithSecret(
    context,
    credentialId,
  );
  if (modelId !== undefined) {
    const saved = secret.models?.[modelId] ?? null;
    const effective = connectionModelSettings(secret, credential.provider, modelId, {
      supportsImages: credential.supportsImages,
      defaultModel,
    });
    const defaults = modelSettingsDefaults(
      credential.provider,
      catalogEntryFor(listPiCatalog(), credential.provider, modelId) ??
        liveCatalogEntry(credential.provider, modelId),
    );
    return {
      text: JSON.stringify(
        {
          credentialId: credential.id,
          provider: credential.provider,
          label: credential.label,
          modelId,
          saved,
          effective,
          defaults,
        },
        null,
        2,
      ),
      json: {
        credentialId: credential.id,
        provider: credential.provider,
        label: credential.label,
        modelId,
        saved,
        effective,
        defaults,
      },
    };
  }
  const enabledModelIds =
    secret.kind === "openai_compatible"
      ? enabledOpenAiCompatibleModelIds(secret, defaultModel)
      : secret.kind === "cli"
        ? (secret.enabledModelIds ?? [])
        : [];
  const models = secret.models ?? {};
  return {
    text: JSON.stringify(
      {
        credentialId: credential.id,
        provider: credential.provider,
        label: credential.label,
        defaultModel: defaultModel ?? null,
        enabledModelIds,
        models,
      },
      null,
      2,
    ),
    json: {
      credentialId: credential.id,
      provider: credential.provider,
      label: credential.label,
      defaultModel: defaultModel ?? null,
      enabledModelIds,
      models,
    },
  };
}

export async function setModelSettings(
  context: AdminContext,
  credentialId: string,
  modelId: string,
  rawJson: string | undefined,
  options: { replace?: boolean } = {},
): Promise<AdminResult> {
  const text = rawJson === undefined || rawJson === "-" ? await readStdinText() : rawJson;
  if (!text.trim()) throw new AdminCommandError("Model settings JSON is required");
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(text);
  } catch {
    throw new AdminCommandError("Model settings input is not valid JSON");
  }
  const patch = parseModelSettingsPatch(parsedJson);
  const { credential, secret } = await loadCredentialWithSecret(context, credentialId);
  const next = mergeModelSettings(secret.models?.[modelId], patch, options.replace === true);
  const spaceId = await ownerSpaceId(context, credential.userId);
  await writeModelSettings(context, credential, spaceId, modelId, next);
  await notifyModelSettingsChange(
    context,
    credential,
    spaceId,
    modelId,
    "admin.models.saveModelSettings",
  );
  const summary = {
    credentialId: credential.id,
    provider: credential.provider,
    label: credential.label,
    modelId,
    settings: next,
  };
  return {
    text: `Updated model settings for ${credential.id} / ${modelId}: ${JSON.stringify(next)}`,
    json: summary,
  };
}

export async function resetModelSettings(
  context: AdminContext,
  credentialId: string,
  modelId: string,
): Promise<AdminResult> {
  const { credential } = await loadCredentialWithSecret(context, credentialId);
  const spaceId = await ownerSpaceId(context, credential.userId);
  await writeModelSettings(context, credential, spaceId, modelId, {});
  await notifyModelSettingsChange(
    context,
    credential,
    spaceId,
    modelId,
    "admin.models.resetModelSettings",
  );
  return {
    text: `Reset model settings for ${credential.id} / ${modelId}`,
    json: {
      credentialId: credential.id,
      provider: credential.provider,
      label: credential.label,
      modelId,
      settings: {},
      reset: true,
    },
  };
}
