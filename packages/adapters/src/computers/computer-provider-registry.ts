import type { ComputerProviderDescriptor, ComputerProviderField } from "@rakazo/contracts";
import {
  ipVersion,
  isCloudMetadataHost,
  isInternalHostname,
  isNonPublicAddress,
} from "@rakazo/contracts";
import type {
  ComputerProviderDefinition,
  ComputerSettingsVerifyOptions,
  SandboxProviderOptions,
  SettingsComputerProvider,
} from "./computer-provider-descriptor.js";
import { optional } from "./computer-provider-descriptor.js";
import { computerProviders } from "./computer-providers.js";

export const computerProviderRegistry: readonly SettingsComputerProvider[] = Object.entries(
  computerProviders,
).flatMap(([id, definition]: [string, ComputerProviderDefinition]) =>
  definition.settings ? [settingsProvider(id, definition)] : [],
);

export function computerProviderDescriptor(id: string) {
  const descriptor = computerProviderRegistry.find((entry) => entry.id === id);
  if (!descriptor) throw new Error("Unknown computer provider");
  return descriptor;
}

/** `signIn` says which providers the deployment registered an app with, so accounts sign in. */
export function computerProviderDescriptors(
  perAccount = false,
  signIn: (id: string) => boolean = () => false,
): ComputerProviderDescriptor[] {
  return computerProviderRegistry
    .filter((entry) => !perAccount || entry.capabilities.perAccount)
    .map(({ id, displayName, fields, capabilities }) => ({
      id,
      displayName,
      fields,
      capabilities: {
        ...capabilities,
        signIn: perAccount && capabilities.perAccount && signIn(id),
      },
    }));
}

/** Settings and the environment set a provider's options through the same bindings. */
function settingsProvider(
  id: string,
  { env = {}, settings }: ComputerProviderDefinition,
): SettingsComputerProvider {
  const {
    displayName,
    perAccount = false,
    allowPrivateUrls = false,
    fields,
    signIn,
    validate,
    verifyConnection,
  } = settings!;
  const options = new Map(fields.map((field) => [field.key, field.option]));
  const publicFields: ComputerProviderField[] = fields.map(({ option, ...field }) => ({
    ...field,
    required: env[option]?.required ?? false,
    ...(field.kind === "url" && !allowPrivateUrls ? { validation: "public-https" as const } : {}),
  }));
  return {
    id,
    displayName,
    capabilities: {
      perAccount,
      signIn: false,
      ...(allowPrivateUrls ? { allowPrivateUrls: true } : {}),
    },
    fields: publicFields,
    ...(signIn ? { signIn } : {}),
    signedInOptions(accessToken) {
      // Cleared rather than left out, so the deployment's own keys never reach these computers.
      const cleared = Object.fromEntries(
        [...options.values()].map((option) => [option, undefined]),
      );
      return { ...cleared, accessToken };
    },
    verify(values, verifyOptions?: ComputerSettingsVerifyOptions) {
      validate?.(values);
      for (const key of Object.keys(values)) {
        if (!options.has(key)) throw new Error("Unknown computer setting");
      }
      // Only admin-managed deployment machines on providers declaring allowPrivateUrls may skip
      // public-IP enforcement. Defaulting to "account" keeps every other path fail-closed.
      const allowPrivate = verifyOptions?.scope === "deployment" && allowPrivateUrls;
      // Only the options these fields set: a blank one falls back to the provider's default,
      // and options Settings has no field for keep their environment values.
      const verified: Record<string, unknown> = {};
      for (const field of publicFields) {
        const value = values[field.key]?.trim() ?? "";
        if (field.required && !value) throw new Error(`${field.label} is required`);
        const maxLength = field.format === "pem" ? 16_384 : 4096;
        if (value.length > maxLength) throw new Error(`${field.label} is too long`);
        if (value && field.kind === "url")
          assertComputerProviderUrl(value, field.label, { allowPrivateUrls: allowPrivate });
        if (
          field.kind === "select" &&
          value &&
          !field.options?.some((option) => option.value === value)
        )
          throw new Error(`Invalid ${field.label}`);
        const option = options.get(field.key)!;
        const read = env[option]?.read ?? optional;
        verified[option] = value ? read(value, {}) : undefined;
      }
      return { ...verified, publicUrlsOnly: !allowPrivate } as SandboxProviderOptions;
    },
    ...(verifyConnection ? { verifyConnection } : {}),
  };
}

/**
 * Validates a computer provider URL. Always requires HTTPS without credentials or fragments and
 * always blocks cloud metadata hosts. Private/LAN/Tailscale addresses are allowed only when
 * `allowPrivateUrls` is explicitly true (admin-managed deployment machines only).
 */
export function assertComputerProviderUrl(
  value: string,
  label: string,
  options?: { allowPrivateUrls?: boolean },
) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.hash)
    throw new Error(`${label} must be an HTTPS URL without credentials or fragment`);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isCloudMetadataHost(host)) throw new Error(`${label} must not target a metadata address`);
  if (
    !options?.allowPrivateUrls &&
    (isInternalHostname(host) || (ipVersion(host) && isNonPublicAddress(host)))
  )
    throw new Error(`${label} must use a public address`);
}
