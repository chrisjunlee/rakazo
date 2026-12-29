import type {
  AdapterContext,
  CommandRequest,
  ComputerActionRequest,
  ComputerInput,
  ComputerRef,
  ControlLeaseRef,
  DevSandboxCommandRequest,
  DevSandboxConnection,
  DevSandboxCreateRequest,
  DevSandboxRef,
  DevSandboxTemplateTarget,
  PortableFile,
  ProcessEvent,
  SandboxDestroyOptions,
  SandboxProvider,
  ScreenRequest,
  SecretStore,
  TerminalRequest,
  UnreferencedMachine,
  WorkspaceDirectoryRequest,
  WorkspaceExportLimits,
} from "@rakazo/adapter-kit";
import type { ComputerResourceOverrides } from "@rakazo/contracts";
import { credentialDigest } from "../../secrets/credential-digest.js";
import { cancelComputerRunWork, probeBackgroundWork, providerKeepsHome } from "../computer-idle.js";
import {
  computerProviderDescriptor,
  computerProviderRegistry,
} from "../computer-provider-registry.js";
import { manageComputerWorkspaceDirectories } from "../computer-workspace.js";
import type {
  BotComputerTarget,
  ComputerProviderSelection,
  PoolComputerMachine,
  StoredComputerSettings,
} from "./configured-sandbox-settings.js";
import {
  applyComputerOverridesToValues,
  computerOverridesToOptions,
  computerSettingsForProvider,
  ENV_MACHINE_PREFIX,
  findLegacyPoolCandidate,
  isSameProvisionMachine,
  normalizeComputerOverrides,
  overridesDigestOf,
  pruneStalePoolProviders,
  resolveMachineTarget,
  SETTINGS_TTL_MS,
} from "./configured-sandbox-settings.js";
import { SandboxConnectionRequiredError, sandboxNotFoundError } from "./sandbox-errors.js";
import { createSandboxProvider } from "./sandbox-factory.js";
import { sandboxKindCapabilities } from "./sandbox-kind-capabilities.js";

export type {
  ComputerProviderSelection,
  StoredComputerSettings,
} from "./configured-sandbox-settings.js";
export {
  COMPUTER_PROVIDER_SECRET_KIND,
  computerCreatedOnOwnConnection,
  computerOverridesToOptions,
  computerSettingsForProvider,
  DEPLOYMENT_COMPUTER_PROVIDER_RECORD,
  loadAccountComputerSettings,
  loadBotComputerTarget,
  loadComputerOwnerSettings,
  loadComputerProviderSelection,
  loadDeploymentComputerMachines,
  normalizeComputerOverrides,
  overridesDigestOf,
  parseStoredComputerSettings,
} from "./configured-sandbox-settings.js";

export async function refreshComputerProvider(sandbox: SandboxProvider) {
  if (sandbox instanceof ConfiguredSandbox) await sandbox.refresh();
}

/** Resolve settings per operation; retain only the adapter for each current ciphertext. */
export class ConfiguredSandbox implements SandboxProvider {
  readonly pageBrowser: NonNullable<SandboxProvider["pageBrowser"]> = async (
    computer,
    request,
    context,
  ) => {
    const provider = await this.route(computer);
    return provider.pageBrowser
      ? provider.pageBrowser(computer, request, context)
      : {
          ok: false,
          uncertain: false,
          fallback: "computer_act",
          error: "Page browser is unavailable on this computer.",
        };
  };
  readonly configureBrowserEgress: NonNullable<SandboxProvider["configureBrowserEgress"]> = async (
    computer,
    route,
    context,
  ) => {
    const provider = await this.route(computer);
    return (await provider.configureBrowserEgress?.(computer, route, context)) ?? false;
  };
  private selection: ComputerProviderSelection = { provider: "default", settings: null };
  private selectionLoadedAt = 0;
  private selected?: SandboxProvider;
  private machines: PoolComputerMachine[] = [];
  private machinesLoadedAt = 0;
  private defaultMachineProvider?: SandboxProvider;
  private readonly owners = new Map<
    string,
    { at: number; settings: Promise<StoredComputerSettings | null> }
  >();
  private readonly targets = new Map<
    string,
    { at: number; target: Promise<BotComputerTarget | null> }
  >();
  private readonly createdOnOwn = new Map<string, boolean>();
  private readonly providers = new Map<
    string,
    {
      ciphertext: string;
      digest: string;
      machineId?: string;
      provider: Promise<SandboxProvider>;
      resolved?: SandboxProvider;
    }
  >();
  private readonly overrideKinds: ReadonlySet<string>;
  private readonly overrideProviders = new Map<
    string,
    {
      provider: Promise<SandboxProvider>;
      resolved?: SandboxProvider;
    }
  >();
  constructor(
    private readonly primary: SandboxProvider,
    private readonly load: () => Promise<ComputerProviderSelection>,
    private readonly options: {
      loadOwn?: (homeKey: string) => Promise<StoredComputerSettings | null>;
      loadOwnUser?: (userId: string) => Promise<StoredComputerSettings | null>;
      /** Loads deployment computer pool machines (DeploymentComputerMachine rows). */
      loadMachines?: () => Promise<PoolComputerMachine[]>;
      /** Loads per-bot assigned computerMachineId and computerOverrides for a homeKey. */
      loadBotTarget?: (homeKey: string) => Promise<BotComputerTarget | null>;
      /**
       * Whether this sandbox was created on its owner's own connection, or `undefined` when no
       * record says yet. Never changes for a sandbox, so it is kept once known.
       */
      createdOnOwnConnection?: (
        computer: Pick<ComputerRef, "botId" | "providerRef">,
      ) => Promise<boolean | undefined>;
      onSecretChange?: SecretStore["onChange"];
      createProvider?: (
        settings: StoredComputerSettings,
        context?: { machineId?: string; overrides?: ComputerResourceOverrides | null },
      ) => Promise<SandboxProvider>;
      /** Per-homeKey provider overrides from SANDBOX_PROVIDER_OVERRIDES. */
      providerOverrides?: Readonly<Record<string, string>>;
      /** Lazily creates a secondary env-configured provider for an override or existing row. */
      createOverrideProvider?: (
        kind: string,
        overrides?: ComputerResourceOverrides | null,
      ) => Promise<SandboxProvider>;
      /** True when a secondary provider has its required env options configured. */
      hasEnvProvider?: (kind: string) => boolean;
    } = {},
  ) {
    this.overrideKinds = new Set(Object.values(options.providerOverrides ?? {}));
    options.onSecretChange?.((ref) => {
      for (const [key, entry] of this.providers)
        if (entry.ciphertext === ref) this.providers.delete(key);
      // Evict cached owner, target, and pool machine metadata so a revoked/rotated credential stops immediately.
      this.owners.clear();
      this.targets.clear();
      this.machinesLoadedAt = 0;
    });
  }
  /** Rereads everything now; a save on this instance calls it so its change applies at once. */
  async refresh() {
    await this.reload();
    this.owners.clear();
    this.targets.clear();
    await this.reloadMachines();
  }
  private async reloadMachines() {
    if (!this.options.loadMachines) {
      this.machines = [];
      this.defaultMachineProvider = undefined;
      this.machinesLoadedAt = Date.now();
      return this.machines;
    }
    const machines = await this.options.loadMachines();
    pruneStalePoolProviders(this.providers, machines);
    const defaultMachine = machines.find((machine) => machine.isDefault && machine.settings);
    this.defaultMachineProvider = defaultMachine
      ? await this.machineProviderFor(defaultMachine, null)
      : undefined;
    this.machines = machines;
    this.machinesLoadedAt = Date.now();
    return machines;
  }
  private async currentMachines() {
    if (!this.options.loadMachines) return [];
    if (Date.now() - this.machinesLoadedAt >= SETTINGS_TTL_MS) return this.reloadMachines();
    return this.machines;
  }
  private async reload() {
    const selection = await this.load();
    // A connection kept after going back to the default is built only when a computer needs it.
    this.selected =
      selection.settings && selection.provider !== "default"
        ? await this.providerFor(selection.settings, "deployment")
        : undefined;
    if (!selection.settings) this.forgetOwner("deployment");
    this.selection = selection;
    this.selectionLoadedAt = Date.now();
    return selection;
  }
  private async current() {
    if (Date.now() - this.selectionLoadedAt >= SETTINGS_TTL_MS) return this.reload();
    return this.selection;
  }
  private forgetOwner(owner: string) {
    const prefix = `${owner}:`;
    for (const key of this.providers.keys()) {
      if (key.startsWith(prefix)) this.providers.delete(key);
    }
  }
  private machineProviderFor(
    machine: PoolComputerMachine,
    overrides: ComputerResourceOverrides | null | undefined,
  ) {
    if (!machine.settings) throw new SandboxConnectionRequiredError();
    const normalizedOverrides = normalizeComputerOverrides(overrides);
    const mergedValues = applyComputerOverridesToValues(
      machine.providerKind,
      machine.settings.values,
      normalizedOverrides,
    );
    const baseDigest = credentialDigest(JSON.stringify(machine.settings.values));
    const overridesDigest = overridesDigestOf(normalizedOverrides);
    const effectiveSettings: StoredComputerSettings =
      mergedValues === machine.settings.values
        ? machine.settings
        : { ...machine.settings, values: mergedValues };
    return this.providerFor(effectiveSettings, `machine:${machine.id}`, {
      machineId: machine.id,
      overrides: normalizedOverrides,
      baseDigest,
      overridesDigest,
    });
  }
  private providerFor(
    settings: StoredComputerSettings,
    owner: string,
    meta?: {
      machineId?: string;
      overrides?: ComputerResourceOverrides | null;
      baseDigest?: string;
      overridesDigest?: string;
    },
  ) {
    const normalizedOverrides = normalizeComputerOverrides(meta?.overrides);
    const overridesDigest = meta?.overridesDigest ?? overridesDigestOf(normalizedOverrides);
    const effectiveSettings =
      normalizedOverrides && !meta?.machineId
        ? {
            ...settings,
            values: applyComputerOverridesToValues(
              settings.provider,
              settings.values,
              normalizedOverrides,
            ),
          }
        : settings;
    // A sign-in's tokens rotate in place; the adapter reads them itself, so it outlives each copy.
    const ciphertext =
      settings.grant && settings.secretId
        ? `sign-in:${settings.secretId}`
        : (settings.ciphertext ?? credentialDigest(JSON.stringify(settings)));
    const digest = `${meta?.baseDigest ?? credentialDigest(JSON.stringify(settings.values))}:${overridesDigest}`;
    const cacheKey = `${owner}:${settings.provider}:${overridesDigest}`;
    const cached = this.providers.get(cacheKey);
    if (cached?.ciphertext === ciphertext && cached.digest === digest) return cached.provider;
    const provider = this.options.createProvider
      ? this.options.createProvider(effectiveSettings, {
          ...(meta?.machineId ? { machineId: meta.machineId } : {}),
          ...(normalizedOverrides ? { overrides: normalizedOverrides } : {}),
        })
      : createSandboxProvider(
          effectiveSettings.provider,
          computerProviderDescriptor(effectiveSettings.provider).verify(
            effectiveSettings.values,
            meta?.machineId ? { scope: "deployment" } : undefined,
          ),
        );
    this.providers.delete(cacheKey);
    this.providers.set(cacheKey, {
      ciphertext,
      digest,
      ...(meta?.machineId ? { machineId: meta.machineId } : {}),
      provider,
    });
    if (this.providers.size > 1000) this.providers.delete(this.providers.keys().next().value!);
    provider.catch(() => {
      if (this.providers.get(cacheKey)?.provider === provider) this.providers.delete(cacheKey);
    });
    void provider.then(
      (resolved) => {
        const entry = this.providers.get(cacheKey);
        if (entry?.provider === provider) Object.assign(entry, { resolved });
      },
      () => {},
    );
    return provider;
  }
  private async botTarget(homeKey: string, fresh = false): Promise<BotComputerTarget | null> {
    if (!this.options.loadBotTarget) return null;
    const cached = this.targets.get(homeKey);
    if (!fresh && cached && Date.now() - cached.at < SETTINGS_TTL_MS) return cached.target;
    const target = Promise.resolve(this.options.loadBotTarget(homeKey));
    this.targets.delete(homeKey);
    this.targets.set(homeKey, { at: Date.now(), target });
    if (this.targets.size > 1000) this.targets.delete(this.targets.keys().next().value!);
    target.catch(() => {
      if (this.targets.get(homeKey)?.target === target) this.targets.delete(homeKey);
    });
    return target;
  }
  private async ownSettings(homeKey: string, fresh = false) {
    const cached = this.owners.get(homeKey);
    if (!fresh && cached && Date.now() - cached.at < SETTINGS_TTL_MS) return cached.settings;
    const settings = Promise.resolve(this.options.loadOwn?.(homeKey) ?? null);
    this.owners.delete(homeKey);
    this.owners.set(homeKey, { at: Date.now(), settings });
    if (this.owners.size > 1000) this.owners.delete(this.owners.keys().next().value!);
    settings.then(
      (loaded) => loaded || this.forgetOwner(homeKey),
      () => this.owners.get(homeKey)?.settings === settings && this.owners.delete(homeKey),
    );
    return settings;
  }
  private overrideKindFor(homeKey?: string): string | undefined {
    const overrides = this.options.providerOverrides;
    if (!homeKey || !overrides || !Object.hasOwn(overrides, homeKey)) return undefined;
    return overrides[homeKey];
  }
  private canUseEnvProvider(kind: string): boolean {
    return (
      kind !== this.primary.describe().id &&
      (this.overrideKinds.has(kind) || Boolean(this.options.hasEnvProvider?.(kind)))
    );
  }
  private overrideProviderFor(
    kind: string,
    overrides?: ComputerResourceOverrides | null,
  ): Promise<SandboxProvider> {
    const normalizedOverrides = normalizeComputerOverrides(overrides);
    const hasApplicableOverrides =
      normalizedOverrides !== null &&
      Object.keys(computerOverridesToOptions(kind, normalizedOverrides)).length > 0;
    if (kind === this.primary.describe().id && !hasApplicableOverrides) {
      return Promise.resolve(this.primary);
    }
    const overridesDigest = overridesDigestOf(hasApplicableOverrides ? normalizedOverrides : null);
    const cacheKey = `${kind}:${overridesDigest}`;
    const cached = this.overrideProviders.get(cacheKey);
    if (cached) return cached.provider;
    const provider = this.options.createOverrideProvider
      ? hasApplicableOverrides
        ? this.options.createOverrideProvider(kind, normalizedOverrides)
        : this.options.createOverrideProvider(kind)
      : createSandboxProvider(
          kind,
          hasApplicableOverrides ? computerOverridesToOptions(kind, normalizedOverrides) : {},
        );
    this.overrideProviders.set(cacheKey, { provider });
    provider.catch(() => {
      if (this.overrideProviders.get(cacheKey)?.provider === provider)
        this.overrideProviders.delete(cacheKey);
    });
    void provider.then(
      (resolved) => {
        const entry = this.overrideProviders.get(cacheKey);
        if (entry?.provider === provider) Object.assign(entry, { resolved });
      },
      () => {},
    );
    return provider;
  }
  private async route(
    computer: Pick<ComputerRef, "kind" | "botId" | "providerRef" | "machineId">,
    { fresh = false, requireConnection = false } = {},
  ): Promise<SandboxProvider> {
    // When a Computer row records its pool machineId, route straight to that named machine.
    if (computer.machineId) {
      if (computer.machineId.startsWith(ENV_MACHINE_PREFIX)) {
        const envKind = computer.machineId.slice(ENV_MACHINE_PREFIX.length);
        if (envKind === this.primary.describe().id) return this.primary;
        if (this.canUseEnvProvider(envKind)) {
          const provider = await this.overrideProviderFor(envKind);
          if (provider.describe().id === envKind) return provider;
        }
        if (requireConnection) throw new SandboxConnectionRequiredError();
        throw sandboxNotFoundError("The computer's provider connection is no longer configured");
      }
      const machines = await (fresh ? this.reloadMachines() : this.currentMachines());
      const machine = machines.find((entry) => entry.id === computer.machineId);
      if (!machine) {
        if (!fresh) return this.route(computer, { fresh: true, requireConnection });
        if (requireConnection) throw new SandboxConnectionRequiredError();
        throw sandboxNotFoundError("The computer's provider connection is no longer configured");
      }
      if (machine.loadError) throw machine.loadError;
      if (!machine.settings) {
        if (requireConnection) throw new SandboxConnectionRequiredError();
        throw sandboxNotFoundError("The computer's provider connection is no longer configured");
      }
      return this.machineProviderFor(machine, null);
    }
    // Legacy rows (machineId == null): continue routing by kind without breakage.
    // Kinds Settings never selects (Docker, a local host computer) can only belong to the primary,
    // unless configured as a secondary env provider (e.g. Incus via SANDBOX_PROVIDER_OVERRIDES)
    // or registered in the deployment computer machine pool.
    const descriptor = computerProviderRegistry.find((entry) => entry.id === computer.kind);
    if (!descriptor && this.options.loadMachines) {
      const machines = await (fresh ? this.reloadMachines() : this.currentMachines()).catch(
        (error: unknown) => {
          if (requireConnection) throw error;
          return this.machines;
        },
      );
      const candidate = findLegacyPoolCandidate(machines, computer.kind);
      if (candidate?.settings) return this.machineProviderFor(candidate, null);
    }
    if (!descriptor && this.canUseEnvProvider(computer.kind)) {
      const provider = await this.overrideProviderFor(computer.kind);
      if (provider.describe().id === computer.kind) return provider;
      if (requireConnection) throw new SandboxConnectionRequiredError();
      throw sandboxNotFoundError("The computer's provider connection is no longer configured");
    }
    if (!descriptor && (this.primary.ownsReference?.(computer) ?? true)) return this.primary;
    // Only a provider an account can choose for itself ever runs that account's computers.
    const perAccount = descriptor?.capabilities.perAccount;
    // While the secret store cannot be read, route on what was last read and never call the
    // computer gone: the store failing is not evidence the connection was removed.
    let unreadable: unknown;
    const onDeployment =
      requireConnection && perAccount && (await this.onOwnConnection(computer)) === false;
    const own =
      perAccount && !onDeployment
        ? await this.ownSettings(computer.botId, fresh).catch((error: unknown) => {
            if (requireConnection) throw error;
            unreadable = error;
            return null;
          })
        : null;
    if (own?.provider === computer.kind) {
      const provider = await this.providerFor(own, computer.botId);
      // The deployment may run this provider too: its sandboxes stay on its own connection.
      const owns = provider.ownsReference
        ? provider.ownsReference(computer)
        : ((await this.onOwnConnection(computer)) ?? true);
      if (owns) return provider;
    }
    // A sandbox an account started on its own connection never moves to the deployment's.
    const deploymentOwns = async (provider: SandboxProvider) =>
      provider.ownsReference
        ? provider.ownsReference(computer)
        : !(perAccount && (await this.onOwnConnection(computer)));
    const selection = await (fresh ? this.reload() : this.current()).catch((error: unknown) => {
      if (requireConnection) throw error;
      unreadable = error;
      return this.selection;
    });
    const saved = computerSettingsForProvider(selection.settings, computer.kind);
    if (saved) {
      const provider = await this.providerFor(saved, "deployment");
      if (await deploymentOwns(provider)) return provider;
    }
    const primaryKind =
      (await this.primary.provisionKind?.(computer.botId)) ?? this.primary.describe().id;
    if (computer.kind === primaryKind && (await deploymentOwns(this.primary))) return this.primary;
    if (this.options.loadMachines) {
      const machines = await (fresh ? this.reloadMachines() : this.currentMachines()).catch(
        (error: unknown) => {
          if (requireConnection) throw error;
          unreadable = error;
          return this.machines;
        },
      );
      const candidate = findLegacyPoolCandidate(machines, computer.kind);
      if (candidate?.settings) {
        const provider = await this.machineProviderFor(candidate, null);
        if (await deploymentOwns(provider)) return provider;
      }
    }
    if (descriptor && this.canUseEnvProvider(computer.kind)) {
      const provider = await this.overrideProviderFor(computer.kind);
      if (provider.describe().id === computer.kind && (await deploymentOwns(provider)))
        return provider;
    }
    if (unreadable) throw unreadable;
    // Another instance may have saved the connection since these settings were read.
    if (!fresh) return this.route(computer, { fresh: true, requireConnection });
    if (requireConnection) throw new SandboxConnectionRequiredError();
    // Reset can fall back to a new computer when no saved connection reaches this one.
    throw sandboxNotFoundError("The computer's provider connection is no longer configured");
  }
  private async onOwnConnection(
    computer: Pick<ComputerRef, "kind" | "botId" | "providerRef">,
  ): Promise<boolean | undefined> {
    const key = `${computer.botId}:${computer.kind}:${computer.providerRef}`;
    const known = this.createdOnOwn.get(key);
    if (known !== undefined) return known;
    const owned = await this.options.createdOnOwnConnection?.(computer);
    if (owned !== undefined) this.rememberOwnConnection(key, owned);
    return owned;
  }
  private rememberOwnConnection(key: string, owned: boolean) {
    this.createdOnOwn.set(key, owned);
    if (this.createdOnOwn.size > 1000)
      this.createdOnOwn.delete(this.createdOnOwn.keys().next().value!);
  }
  /**
   * Resolves the target provider following precedence:
   * 1. bot.computerMachineId (UI-assigned pool machine or "env:<kind>")
   * 2. SANDBOX_PROVIDER_OVERRIDES[homeKey] (legacy env pin)
   * 3. Account personal cloud connection (loadOwn)
   * 4. Default UI machine (DeploymentComputerMachine.isDefault)
   * 5. Legacy deploymentSettings selection (when not "default")
   * 6. Primary env provider (SANDBOX_PROVIDER)
   */
  private async resolveTarget(homeKey?: string) {
    return resolveMachineTarget({
      homeKey,
      primary: this.primary,
      hasLoadMachines: Boolean(this.options.loadMachines),
      loadBotTarget: (key) => this.botTarget(key),
      loadOwn: (key) => this.ownSettings(key),
      overrideKindFor: (key) => this.overrideKindFor(key),
      canUseEnvProvider: (kind) => this.canUseEnvProvider(kind),
      currentMachines: () => this.currentMachines(),
      reloadMachines: () => this.reloadMachines(),
      machineProviderFor: (machine, overrides) => this.machineProviderFor(machine, overrides),
      overrideProviderFor: (kind, overrides) => this.overrideProviderFor(kind, overrides),
      ownProviderFor: (settings, owner, overrides) =>
        this.providerFor(settings, owner, { overrides }),
      currentSelection: () => this.current(),
      selectedProvider: () => this.selected,
      selectionLoaded: () => Boolean(this.selectionLoadedAt),
      machinesLoaded: () => Boolean(this.machinesLoadedAt),
      fallbackMachines: () => this.machines,
      connectionRequired: () => new SandboxConnectionRequiredError(),
      notFound: (message) => sandboxNotFoundError(message),
    });
  }
  private async target(homeKey?: string) {
    return (await this.resolveTarget(homeKey)).provider;
  }
  describe() {
    return (
      this.defaultMachineProvider ??
      (this.selection.provider !== "default" && this.selected ? this.selected : this.primary)
    ).describe();
  }

  async ownConnection(homeKey: string): Promise<boolean> {
    return (await this.resolveTarget(homeKey)).ownConnection;
  }

  async offersPageBrowser(homeKey: string): Promise<boolean> {
    return Boolean((await this.target(homeKey)).pageBrowser);
  }

  async provisionKind(homeKey?: string): Promise<ComputerRef["kind"]> {
    const target = await this.target(homeKey);
    if (target !== this.primary) return target.describe().id;
    return (await this.primary.provisionKind?.(homeKey)) ?? this.primary.describe().id;
  }

  async provision(
    request: Parameters<SandboxProvider["provision"]>[0],
    context: AdapterContext,
  ): Promise<ComputerRef> {
    const resolved = await this.resolveTarget(request.botId);
    const target = resolved.provider;
    const own = resolved.ownConnection;
    const kind = target.describe().id;
    // A reference from the other provider or another named machine means nothing to this one.
    const expectedKind = (await target.provisionKind?.(request.botId)) ?? kind;
    const targetMachineId = resolved.machineId;
    const sameMachine = isSameProvisionMachine(targetMachineId, request.machineId);
    // A provider that recognises its own sandboxes is trusted to; older rows predate the flag.
    const created =
      request.providerKind === expectedKind &&
      sameMachine &&
      request.providerRef &&
      !target.ownsReference
        ? await this.onOwnConnection({
            kind: expectedKind,
            botId: request.botId,
            providerRef: request.providerRef,
          })
        : undefined;
    // A sandbox on the deployment's connection is unreachable from the owner's, and the reverse.
    const providerRef =
      request.providerKind === expectedKind && sameMachine && (created ?? own) === own
        ? request.providerRef
        : undefined;
    const ref = await target.provision({ ...request, providerRef }, context);
    this.rememberOwnConnection(`${request.botId}:${ref.kind}:${ref.providerRef}`, own);
    return {
      ...ref,
      ...(own ? { ownConnection: true } : {}),
      ...(targetMachineId ? { machineId: targetMachineId } : {}),
      overridesDigest: resolved.overridesDigest,
    };
  }

  async isRunning(computer: ComputerRef, context: AdapterContext) {
    return (await this.route(computer)).isRunning?.(computer, context) ?? false;
  }

  async stats(computer: ComputerRef, context: AdapterContext) {
    return (await this.route(computer)).stats?.(computer, context) ?? null;
  }

  async isStopped(computer: ComputerRef, context: AdapterContext) {
    return (await this.route(computer)).isStopped?.(computer, context) ?? false;
  }

  async hasMountedHome(computer: ComputerRef, context: AdapterContext) {
    return (await this.route(computer)).hasMountedHome?.(computer, context) ?? false;
  }

  async storageCap(computer: ComputerRef, context: AdapterContext) {
    return (await this.route(computer)).storageCap?.(computer, context);
  }

  async environment(computer: ComputerRef, context: AdapterContext) {
    // Asked before a new or moving computer starts, so describe where it will start.
    const provider = await this.route(computer).catch(async (error: unknown) => {
      const target = await this.target(computer.botId);
      if (target.describe().id !== computer.kind) throw error;
      return target;
    });
    return provider.environment?.(computer, context);
  }

  async workspaceDirectories(
    computer: ComputerRef,
    request: WorkspaceDirectoryRequest,
    context: AdapterContext,
  ) {
    return manageComputerWorkspaceDirectories(
      await this.route(computer),
      computer,
      request,
      context,
    );
  }

  async prepare(computer: ComputerRef, context: AdapterContext) {
    return (await this.route(computer)).prepare(computer, context);
  }

  async *execute(
    computer: ComputerRef,
    request: CommandRequest,
    context: AdapterContext,
  ): AsyncIterable<ProcessEvent> {
    yield* (await this.route(computer)).execute(computer, request, context);
  }

  async cancelRunWork(
    computer: ComputerRef,
    computerId: string,
    runId: string,
    context: AdapterContext,
  ) {
    return cancelComputerRunWork(await this.route(computer), computer, computerId, runId, context);
  }

  async inspectBackgroundWork(computer: ComputerRef, markerId: string, context: AdapterContext) {
    const provider = await this.route(computer);
    return provider.inspectBackgroundWork
      ? provider.inspectBackgroundWork(computer, markerId, context)
      : probeBackgroundWork(provider, computer, markerId, context);
  }

  async connectScreen(computer: ComputerRef, request: ScreenRequest, context: AdapterContext) {
    return (await this.route(computer)).connectScreen(computer, request, context);
  }

  async connectTerminal(computer: ComputerRef, request: TerminalRequest, context: AdapterContext) {
    const provider = await this.route(computer);
    if (!provider.connectTerminal) throw new Error("terminal is unavailable on this computer");
    return provider.connectTerminal(computer, request, context);
  }

  async setScreenControl(
    computer: ComputerRef,
    interactive: boolean,
    context: AdapterContext,
    controlToken?: string,
  ) {
    await (await this.route(computer)).setScreenControl?.(
      computer,
      interactive,
      context,
      controlToken,
    );
  }

  async sendInput(
    computer: ComputerRef,
    input: ComputerInput,
    lease: ControlLeaseRef,
    context: AdapterContext,
  ) {
    return (await this.route(computer)).sendInput(computer, input, lease, context);
  }

  async observe(computer: ComputerRef, context: AdapterContext) {
    return (await this.route(computer)).observe(computer, context);
  }

  async act(computer: ComputerRef, request: ComputerActionRequest, context: AdapterContext) {
    return (await this.route(computer)).act(computer, request, context);
  }

  async listFiles(computer: ComputerRef, path: string, context: AdapterContext) {
    return (await this.route(computer)).listFiles(computer, path, context);
  }

  async listStoppedFiles(...args: Parameters<NonNullable<SandboxProvider["listStoppedFiles"]>>) {
    return (await this.route(args[0])).listStoppedFiles?.(...args);
  }

  async readFile(
    computer: ComputerRef,
    path: string,
    context: AdapterContext,
    options?: { maxBytes?: number },
  ) {
    return (await this.route(computer)).readFile(computer, path, context, options);
  }

  async readStoppedFile(...args: Parameters<NonNullable<SandboxProvider["readStoppedFile"]>>) {
    return (await this.route(args[0])).readStoppedFile?.(...args);
  }

  async writeFile(computer: ComputerRef, file: PortableFile, context: AdapterContext) {
    return (await this.route(computer)).writeFile(computer, file, context);
  }

  async *exportWorkspace(
    computer: ComputerRef,
    context: AdapterContext,
    limits?: WorkspaceExportLimits,
  ) {
    yield* (await this.route(computer)).exportWorkspace(computer, context, limits);
  }

  async importWorkspace(
    computer: ComputerRef,
    files: AsyncIterable<PortableFile>,
    context: AdapterContext,
  ) {
    return (await this.route(computer)).importWorkspace(computer, files, context);
  }

  async snapshot(computer: ComputerRef, context: AdapterContext) {
    return (await this.route(computer)).snapshot(computer, context);
  }

  billsWhileRunning(computer: ComputerRef): boolean {
    if (computer.machineId) {
      if (computer.machineId.startsWith(ENV_MACHINE_PREFIX)) {
        const envKind = computer.machineId.slice(ENV_MACHINE_PREFIX.length);
        if (envKind === this.primary.describe().id)
          return this.primary.billsWhileRunning?.(computer) ?? false;
        const cached = this.overrideProviders.get(`${envKind}:none`);
        if (cached?.resolved) return cached.resolved.billsWhileRunning?.(computer) ?? false;
        return computerProviderRegistry.some((entry) => entry.id === envKind);
      }
      for (const entry of this.providers.values()) {
        if (entry.machineId === computer.machineId && entry.resolved)
          return entry.resolved.billsWhileRunning?.(computer) ?? false;
      }
      return true;
    }
    if (this.canUseEnvProvider(computer.kind)) {
      const cached = this.overrideProviders.get(`${computer.kind}:none`);
      if (cached?.resolved) return cached.resolved.billsWhileRunning?.(computer) ?? false;
      return computerProviderRegistry.some((entry) => entry.id === computer.kind);
    }
    // The primary bills its own kinds, such as a local host computer behind Docker.
    if (
      computer.kind === this.primary.describe().id ||
      !computerProviderRegistry.some((entry) => entry.id === computer.kind)
    )
      return this.primary.billsWhileRunning?.(computer) ?? false;
    for (const entry of this.providers.values()) {
      if (entry.resolved?.describe().id === computer.kind)
        return entry.resolved.billsWhileRunning?.(computer) ?? false;
    }
    // An unresolved or invalidated remote connection must not disable idle shutdown.
    return true;
  }

  async keepsHome(computer: ComputerRef) {
    return providerKeepsHome(await this.route(computer), computer);
  }

  async keepAlive(computer: ComputerRef) {
    await (await this.route(computer)).keepAlive?.(computer);
  }

  async releaseScreen(computer: ComputerRef, context: AdapterContext) {
    await (await this.route(computer)).releaseScreen?.(computer, context);
  }

  async stop(
    computer: ComputerRef,
    context: AdapterContext,
    options?: { discardUnsaved?: boolean },
  ) {
    return (await this.route(computer)).stop(computer, context, options);
  }

  async destroy(computer: ComputerRef, context: AdapterContext, options?: SandboxDestroyOptions) {
    const provider = await this.route(
      computer,
      options?.requireRemoval ? { fresh: true, requireConnection: true } : undefined,
    );
    return options
      ? provider.destroy(computer, context, options)
      : provider.destroy(computer, context);
  }

  async assertDestroyConnection(computer: ComputerRef, signal: AbortSignal) {
    const provider = await this.route(computer, { fresh: true, requireConnection: true });
    await provider.assertDestroyConnection?.(computer, signal);
  }

  private async ownUserSettings(userId: string, fresh = false) {
    const key = `user:${userId}`;
    const cached = this.owners.get(key);
    if (!fresh && cached && Date.now() - cached.at < SETTINGS_TTL_MS) return cached.settings;
    const settings = Promise.resolve(this.options.loadOwnUser?.(userId) ?? null);
    this.owners.delete(key);
    this.owners.set(key, { at: Date.now(), settings });
    if (this.owners.size > 1000) this.owners.delete(this.owners.keys().next().value!);
    settings.then(
      (loaded) => loaded || this.forgetOwner(key),
      () => this.owners.get(key)?.settings === settings && this.owners.delete(key),
    );
    return settings;
  }
  private async routeDevSandbox(
    binding: DevSandboxConnection,
    { fresh = false } = {},
  ): Promise<SandboxProvider> {
    if (binding.ownConnection) {
      if (!binding.connectionUserId) throw new SandboxConnectionRequiredError();
      const own = await this.ownUserSettings(binding.connectionUserId, fresh);
      if (!own || own.provider !== binding.kind) throw new SandboxConnectionRequiredError();
      return this.providerFor(own, `user:${binding.connectionUserId}`);
    }
    await this.current().catch((error) => {
      if (!this.selectionLoadedAt) throw error;
    });
    if (
      this.selection.provider !== "default" &&
      this.selected &&
      this.selected.describe().id === binding.kind
    ) {
      return this.selected;
    }
    const saved = computerSettingsForProvider(this.selection.settings, binding.kind);
    if (saved) return this.providerFor(saved, "deployment");
    if (this.primary.describe().id === binding.kind) return this.primary;
    throw new SandboxConnectionRequiredError();
  }
  async deleteMachine(machine: UnreferencedMachine, signal: AbortSignal) {
    const provider = await this.route({
      kind: machine.provider,
      botId: machine.homeKey ?? "",
      providerRef: machine.machineId,
    });
    // The deployment's own provider answers for every kind Settings cannot select, so it may be
    // another kind than the machine's: asking it would only report a machine it never had as gone.
    if (provider.describe().id !== machine.provider || !provider.deleteMachine)
      throw new Error("No configured computer provider can delete this machine");
    return provider.deleteMachine(machine, signal);
  }

  async resolveDevSandboxConnection(userId: string): Promise<DevSandboxConnection | null> {
    const own = await this.ownUserSettings(userId);
    if (own) {
      const provider = await this.providerFor(own, `user:${userId}`);
      const kind = provider.describe().id;
      if (!provider.createDevSandbox || !sandboxKindCapabilities(kind).devSandboxes) return null;
      return { kind, ownConnection: true, connectionUserId: userId };
    }
    const target = await this.target();
    const kind = target.describe().id;
    if (!target.createDevSandbox || !sandboxKindCapabilities(kind).devSandboxes) return null;
    return { kind, ownConnection: false, connectionUserId: null };
  }

  async createDevSandbox(
    request: DevSandboxCreateRequest,
    context: AdapterContext,
  ): Promise<Omit<DevSandboxRef, "id">> {
    const own = request.connectionUserId
      ? await this.ownUserSettings(request.connectionUserId)
      : null;
    if (request.connectionUserId && !own) throw new SandboxConnectionRequiredError();
    const target = own
      ? await this.providerFor(own, `user:${request.connectionUserId}`)
      : await this.target();
    if (!target.createDevSandbox) {
      throw new Error("Dev sandboxes are unavailable on this computer provider");
    }
    const created = await target.createDevSandbox(request, context);
    return {
      ...created,
      ownConnection: Boolean(own),
      connectionUserId: own ? request.connectionUserId : null,
    };
  }

  async *execDevSandbox(
    sandbox: DevSandboxRef,
    request: DevSandboxCommandRequest,
    context: AdapterContext,
  ): AsyncIterable<ProcessEvent> {
    const provider = await this.routeDevSandbox(sandbox);
    if (!provider.execDevSandbox) {
      throw new Error("Dev sandboxes are unavailable on this computer provider");
    }
    yield* provider.execDevSandbox(sandbox, request, context);
  }

  async deleteDevSandbox(sandbox: DevSandboxRef, signal: AbortSignal): Promise<void> {
    const provider = await this.routeDevSandbox(sandbox, { fresh: true });
    if (!provider.deleteDevSandbox) {
      throw new Error("Dev sandboxes are unavailable on this computer provider");
    }
    await provider.deleteDevSandbox(sandbox, signal);
  }

  async saveDevTemplate(
    sandbox: DevSandboxRef,
    templateRef: string,
    context: AdapterContext,
  ): Promise<void> {
    const provider = await this.routeDevSandbox(sandbox);
    if (!provider.saveDevTemplate) {
      throw new Error("Dev sandbox templates are unavailable on this computer provider");
    }
    await provider.saveDevTemplate(sandbox, templateRef, context);
  }

  async deleteDevTemplate(template: DevSandboxTemplateTarget, signal: AbortSignal): Promise<void> {
    const provider = await this.routeDevSandbox(template, { fresh: true });
    if (!provider.deleteDevTemplate) {
      throw new Error("Dev sandbox templates are unavailable on this computer provider");
    }
    await provider.deleteDevTemplate(template, signal);
  }
}
