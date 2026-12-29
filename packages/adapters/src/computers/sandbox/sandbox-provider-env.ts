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
export function sandboxHostLocality(kind: string | null | undefined): "local" | "remote" | undefined {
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
