import type { ComputerMachineDefaults } from "@rakazo/contracts";
import type {
  SandboxProviderOptions,
  SandboxSettingOption,
} from "../computer-provider-descriptor.js";
import { envBindings, optional } from "../computer-provider-descriptor.js";
import type { KnownSandboxKind } from "../computer-providers.js";
import { computerProviders, isKnownSandboxKind, knownSandboxKinds } from "../computer-providers.js";

/**
 * Parses `SANDBOX_PROVIDER_OVERRIDES` (`<homeKey>=<kind>,...`).
 * Surrounding whitespace and empty comma-separated segments are ignored.
 */
export function parseSandboxProviderOverrides(
  value: string | undefined,
): Record<string, KnownSandboxKind> {
  const overrides: Record<string, KnownSandboxKind> = {};
  if (!value?.trim()) return overrides;
  for (const rawEntry of value.split(",")) {
    const entry = rawEntry.trim();
    if (!entry) continue;
    const eq = entry.indexOf("=");
    if (eq === -1 || entry.indexOf("=", eq + 1) !== -1) {
      throw new Error(
        `Invalid SANDBOX_PROVIDER_OVERRIDES entry "${entry}": expected "<homeKey>=<kind>".`,
      );
    }
    const homeKey = entry.slice(0, eq).trim();
    const kind = entry.slice(eq + 1).trim();
    if (!homeKey) {
      throw new Error(
        `Invalid SANDBOX_PROVIDER_OVERRIDES entry "${entry}": homeKey must not be empty.`,
      );
    }
    if (!kind) {
      throw new Error(
        `Invalid SANDBOX_PROVIDER_OVERRIDES entry "${entry}": provider kind must not be empty.`,
      );
    }
    if (!isKnownSandboxKind(kind)) {
      throw new Error(
        `Unknown provider "${kind}" in SANDBOX_PROVIDER_OVERRIDES for "${homeKey}". Use ${knownSandboxKinds.join(" | ")}.`,
      );
    }
    if (Object.hasOwn(overrides, homeKey) && overrides[homeKey] !== kind) {
      throw new Error(
        `Conflicting SANDBOX_PROVIDER_OVERRIDES for "${homeKey}": "${overrides[homeKey]}" vs "${kind}".`,
      );
    }
    overrides[homeKey] = kind;
  }
  return overrides;
}

/** True when a provider has required env bindings and all of them are populated in `opts`. */
export function hasConfiguredSandboxProviderOptions(
  kind: string,
  opts: SandboxProviderOptions,
): boolean {
  if (!isKnownSandboxKind(kind)) return false;
  const required = envBindings(computerProviders[kind]).filter(([, binding]) => binding.required);
  if (required.length === 0) return false;
  return required.every(([option]) => Boolean((opts[option] as string | undefined)?.trim()));
}

/** Empty or remote provider without a key becomes none so services can boot for signup. */
export function resolveSandboxProvider(source: NodeJS.ProcessEnv = process.env): string {
  const configured = source.SANDBOX_PROVIDER;
  if (configured !== undefined && !configured.trim()) return "none";
  const requested = configured?.trim() || "docker";
  if (!isKnownSandboxKind(requested)) return requested;
  const provider = computerProviders[requested];
  const missing = envBindings(provider).some(
    ([, binding]) => binding.required && !optional(source[binding.name]),
  );
  return missing || provider.unavailable?.(source) ? "none" : requested;
}

export function sandboxProviderOptionsFromEnv(
  source: NodeJS.ProcessEnv = process.env,
): Pick<
  SandboxProviderOptions,
  SandboxSettingOption | "hostComputerUrl" | "hostComputerToken" | "providerOverrides"
> {
  const providerOverrides = parseSandboxProviderOverrides(source.SANDBOX_PROVIDER_OVERRIDES);
  const options: Record<string, unknown> = {
    hostComputerUrl: source.SANDBOX_HOST_URL,
    hostComputerToken: source.SANDBOX_HOST_TOKEN,
    ...(Object.keys(providerOverrides).length > 0 ? { providerOverrides } : {}),
  };
  for (const provider of Object.values(computerProviders)) {
    for (const [option, binding] of envBindings(provider)) {
      options[option] = (binding.read ?? optional)(source[binding.name], source);
    }
  }
  return options;
}

const LOCAL_SANDBOX_KINDS = new Set(["docker", "local-vm", "desktop"]);
const NON_HOST_SANDBOX_KINDS = new Set(["fake", "none"]);

/** Whether a sandbox kind runs locally or on a remote host (omitted for test/none kinds). */
export function sandboxHostLocality(
  kind: string | null | undefined,
): "local" | "remote" | undefined {
  if (!kind || NON_HOST_SANDBOX_KINDS.has(kind)) return undefined;
  return LOCAL_SANDBOX_KINDS.has(kind) ? "local" : "remote";
}

/** Non-secret host addresses (hostname/IP only) declared by configured providers. */
export function sandboxHostAddressesFromOptions(
  opts: SandboxProviderOptions,
): Record<string, string> | undefined {
  const addresses: Record<string, string> = {};
  for (const [kind, provider] of Object.entries(computerProviders)) {
    const address = provider.hostAddress?.(opts);
    if (address) addresses[kind] = address;
  }
  return Object.keys(addresses).length > 0 ? addresses : undefined;
}

const RESOURCE_OVERRIDE_FIELD_KEYS = new Set([
  "cpuLimit",
  "memoryLimit",
  "processLimit",
  "computerImage",
]);

const DEFAULT_META_KEYS = new Set([
  "cpuLimit",
  "memoryLimit",
  "processLimit",
  "computerImage",
  "project",
]);

export interface EnvSandboxMachineEntry {
  kind: string;
  name: string;
  displayName: string;
  locality: "local" | "remote";
  hostAddress: string | null;
  defaults: ComputerMachineDefaults;
  supportsResourceOverrides: boolean;
  supportsVpn: boolean;
}

/** Provider display name without leaking vendor names outside packages/adapters. */
export function computerProviderDisplayName(kind: string): string {
  if (isKnownSandboxKind(kind) && computerProviders[kind].settings?.displayName) {
    return computerProviders[kind].settings!.displayName;
  }
  switch (kind) {
    case "docker":
      return "Docker";
    case "local-vm":
      return "Local VM";
    case "desktop":
      return "Desktop";
    default:
      return kind;
  }
}

/** Whether a provider supports per-bot non-secret resource overrides. */
export function computerProviderSupportsResourceOverrides(kind: string): boolean {
  if (!isKnownSandboxKind(kind)) return false;
  const def = computerProviders[kind];
  if (def.settings?.fields.some((field) => RESOURCE_OVERRIDE_FIELD_KEYS.has(field.key))) {
    return true;
  }
  return envBindings(def).some(([option]) =>
    /(?:CpuLimit|MemoryLimit|ProcessLimit|ComputerImage)$/.test(option),
  );
}

/** Whether a provider supports per-bot VPN routing. */
export function computerProviderSupportsVpn(kind: string): boolean {
  return kind === "docker";
}

/** Extracts non-secret host address from a provider's verified options. */
export function computerProviderHostAddress(
  kind: string,
  opts: SandboxProviderOptions,
): string | null {
  if (!isKnownSandboxKind(kind)) return null;
  return computerProviders[kind].hostAddress?.(opts) ?? null;
}

/** Extracts non-secret default resource/project metadata from verified provider options. */
export function computerProviderDefaultsFromOptions(
  kind: string,
  opts: SandboxProviderOptions,
): ComputerMachineDefaults {
  const defaults: ComputerMachineDefaults = {};
  if (!isKnownSandboxKind(kind)) return defaults;
  const fields = computerProviders[kind].settings?.fields;
  if (fields) {
    for (const field of fields) {
      if (!DEFAULT_META_KEYS.has(field.key)) continue;
      const value = opts[field.option];
      if (typeof value === "string" && value.trim()) {
        defaults[field.key as keyof ComputerMachineDefaults] = value.trim();
      }
    }
    return defaults;
  }
  for (const [option] of envBindings(computerProviders[kind])) {
    const value = opts[option];
    if (typeof value !== "string" || !value.trim()) continue;
    if (option.endsWith("CpuLimit")) defaults.cpuLimit = value.trim();
    else if (option.endsWith("MemoryLimit")) defaults.memoryLimit = value.trim();
    else if (option.endsWith("ProcessLimit")) defaults.processLimit = value.trim();
    else if (option.endsWith("ComputerImage")) defaults.computerImage = value.trim();
    else if (option.endsWith("Project")) defaults.project = value.trim();
  }
  return defaults;
}

function envEntryName(kind: string): string {
  switch (kind) {
    case "docker":
      return "Local Docker";
    case "local-vm":
      return "Local VM";
    case "desktop":
      return "Local Desktop";
    default:
      return `${computerProviderDisplayName(kind)} (Environment)`;
  }
}

/** Non-secret virtual `env:*` machine entries derived from the process environment. */
export function envSandboxMachineEntriesFromOptions(
  primaryKind: string,
  opts: SandboxProviderOptions,
): EnvSandboxMachineEntry[] {
  const entries: EnvSandboxMachineEntry[] = [];
  const seen = new Set<string>();
  const add = (kind: string) => {
    if (!kind || seen.has(kind)) return;
    const locality = sandboxHostLocality(kind);
    if (!locality) return;
    seen.add(kind);
    entries.push({
      kind,
      name: envEntryName(kind),
      displayName: computerProviderDisplayName(kind),
      locality,
      hostAddress: computerProviderHostAddress(kind, opts),
      defaults: computerProviderDefaultsFromOptions(kind, opts),
      supportsResourceOverrides: computerProviderSupportsResourceOverrides(kind),
      supportsVpn: computerProviderSupportsVpn(kind),
    });
  };
  add(primaryKind);
  for (const kind of knownSandboxKinds) {
    if (kind !== primaryKind && hasConfiguredSandboxProviderOptions(kind, opts)) {
      add(kind);
    }
  }
  return entries;
}
