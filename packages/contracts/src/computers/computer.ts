import * as z from "zod";
import { Id, IsoDate, SandboxKind } from "../ids.js";
import type { ProviderSettingsField } from "../models/provider-settings.js";
import { ProviderSettingsFieldSchema } from "../models/provider-settings.js";
import type { SettingsScope } from "../settings-scope.js";

/** Null uses the computer image's browser. Only explicit choices download an extra browser. */
export const ComputerBrowserSchema = z.enum(["camouwolf"]);
export type ComputerBrowser = z.infer<typeof ComputerBrowserSchema>;

export const ComputerModeSchema = z.enum(["team", "dedicated"]);
export type ComputerMode = z.infer<typeof ComputerModeSchema>;

/** How big a machine a cloud computer runs on. Providers without sizes ignore it. */
export const ComputerSizeSchema = z.enum(["standard", "large", "xlarge"]);
export type ComputerSize = z.infer<typeof ComputerSizeSchema>;

/** How big a machine an ephemeral dev sandbox runs on. Defaults to `small`. */
export const DevSandboxSizeSchema = z.enum(["small", ...ComputerSizeSchema.options]);
export type DevSandboxSize = z.infer<typeof DevSandboxSizeSchema>;

/**
 * Every state a stored computer row can be in. `suspending` is a claim while it stops or is
 * replaced, and `quarantined` holds a machine whose stop was never confirmed until it is replaced.
 */
const ComputerStateSchema = z.enum([
  "stopped",
  "booting",
  "running",
  "suspending",
  "suspended",
  "quarantined",
  "error",
]);
export type ComputerState = z.infer<typeof ComputerStateSchema>;

export const COMPUTER_UPDATE_STAGES = [
  "preparing",
  "saving",
  "recreating",
  "restoring",
  "reconnecting",
] as const;
export const ComputerUpdateSchema = z.object({
  canReleaseReservation: z.boolean().optional(),
  action: z.enum(["update", "recover"]),
  id: Id,
  botId: Id,
  name: z.string(),
  mode: ComputerModeSchema,
  status: z.enum(["queued", "running", "interrupted", "completed", "failed"]),
  stage: z.enum(COMPUTER_UPDATE_STAGES),
});
export type ComputerUpdate = z.infer<typeof ComputerUpdateSchema>;

/** The error code of a restore refused because the computer is running. */
export const COMPUTER_RUNNING_ERROR = "COMPUTER_RUNNING";

/** The error code of an action refused because another run holds the computer. */
export const COMPUTER_BUSY_ERROR = "COMPUTER_BUSY";

/** An earlier saved copy of a computer's home that its owner can restore. */
export const ComputerHomeVersionSchema = z.object({ id: Id, savedAt: IsoDate });
export type ComputerHomeVersion = z.infer<typeof ComputerHomeVersionSchema>;

/** A running computer's current use of its own allowance. */
export const ComputerStatsSchema = z.object({
  memoryBytes: z.number().nonnegative(),
  memoryLimitBytes: z.number().positive(),
  /** Share of the processors it may use, so a busy computer reads 100. */
  cpuPercent: z.number().nonnegative(),
});
export type ComputerStats = z.infer<typeof ComputerStatsSchema>;

export const AWAKE_HOURS = [0, 1, 4, 8, 24] as const;
export type AwakeHours = (typeof AWAKE_HOURS)[number];

export const BackupGroupSchema = z.object({
  kind: z.enum(["archives", "git", "browser", "other"]),
  files: z.number().int().positive(),
  bytes: z.number().int().nonnegative(),
});
export type BackupGroup = z.infer<typeof BackupGroupSchema>;

export const ComputerBackupSchema = z.object({
  verifiedAt: IsoDate,
  files: z.number().int().nonnegative(),
  bytes: z.number().int().nonnegative(),
  largestFileBytes: z.number().int().nonnegative(),
});

export type ComputerBackup = z.infer<typeof ComputerBackupSchema>;
export const ComputerStatusSchema = z.object({
  /** Omitted when a timed hold isn't available. Null means automatic sleep. */
  awakeUntil: IsoDate.nullable().optional(),
  botId: Id,
  computerId: Id.optional(),
  mode: ComputerModeSchema,
  kind: SandboxKind,
  state: ComputerStateSchema.extract(["stopped", "booting", "running", "suspended", "error"]),
  controlHolder: z.enum(["bot", "user", "none"]),
  controlBotId: Id.nullable(),
  takeoverRequested: z.boolean(),
  screenAvailable: z.boolean(),
  screenWidth: z.number().int().positive(),
  screenHeight: z.number().int().positive(),
  homeRevision: z.string().nullable(),
  busyBotName: z.string().nullable(),
  canUpdate: z.boolean(),
  terminalAvailable: z.boolean(),
  /** True when the computer is the person's own machine, which has no remote screen to show. */
  runsOnUserMachine: z.boolean().optional(),
  /** Non-secret host locality and address (hostname/IP only, never credentials or paths). */
  host: z
    .object({
      locality: z.enum(["local", "remote"]),
      address: z.string().min(1).optional(),
      machineId: z.string().min(1).optional(),
      machineName: z.string().min(1).optional(),
      providerKind: z.string().min(1).optional(),
      envPinned: z.boolean().optional(),
    })
    .optional(),
  /** Set only while the user should see that the disk is nearly full. */
  diskFullPercent: z.number().int().min(0).max(100).optional(),
  backup: ComputerBackupSchema.optional(),
  backupLimit: z
    .object({
      unit: z.enum(["bytes", "files"]),
      maximum: z.number().int().nonnegative().optional(),
      selected: z.number().int().nonnegative().optional(),
      groups: z.array(BackupGroupSchema).max(4).optional(),
      lastSavedAt: IsoDate.optional(),
    })
    .optional(),
  /** True when other people share the Space, and with it this computer and its browser sign-ins. */
  shared: z.boolean().optional(),
  /** True when another person in the Space has control, so this viewer only watches. */
  controlledByOther: z.boolean().optional(),
  /** This computer has work or a screen lease which would prevent repair. */
  repairBlocked: z.boolean().optional(),
  /** Set only when force restart is not offered for this computer; absent when it is. */
  forceRestartUnavailable: z.boolean().optional(),
  /** The viewer's own control lease, set only for the person holding it; closing hands it back. */
  controlLeaseId: Id.optional(),
});
export type ComputerStatus = z.infer<typeof ComputerStatusSchema>;
export function computerRepairAction(
  status: Pick<ComputerStatus, "canUpdate">,
): "recover" | "reset" {
  return status.canUpdate ? "recover" : "reset";
}

/** Older servers send only the viewer and bot activity fields. */
export function computerRepairBlocked(
  status: Pick<ComputerStatus, "repairBlocked" | "busyBotName" | "controlledByOther">,
): boolean {
  return Boolean(status.repairBlocked || status.busyBotName || status.controlledByOther);
}

export const COMPUTER_CONTROL_ALREADY_HELD = "COMPUTER_CONTROL_ALREADY_HELD";

/** A computer screen to load, and how its URL signs the viewer in. */
export const ComputerScreenSchema = z.object({
  url: z.string().nullable(),
  /** A top-level web viewer for a read-only screen that requires its own origin. */
  externalUrl: z.string().optional(),
  /**
   * Set when the URL signs in with a code that works once and ends the session an earlier code
   * opened, so loading it a second time, or loading a newer one beside it, loses the screen.
   * `screen` names what the URL shows apart from that code: URLs with the same value show the
   * same screen. Absent when the URL can be loaded again, and from older servers.
   */
  singleUseSignIn: z.object({ screen: z.string() }).optional(),
});

export const ComputerReleaseReasonSchema = z.enum(["done", "skipped"]);
export type ComputerReleaseReason = z.infer<typeof ComputerReleaseReasonSchema>;

export const ComputerProviderFieldSchema = ProviderSettingsFieldSchema;
export type ComputerProviderField = ProviderSettingsField;
export const ComputerProviderDescriptorSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  fields: z.array(ComputerProviderFieldSchema),
  /**
   * `signIn`: an account connects it by signing in to the provider instead of entering keys.
   * `allowPrivateUrls`: admin-only deployment machines may connect to private/LAN HTTPS URLs.
   */
  capabilities: z.object({
    perAccount: z.boolean(),
    signIn: z.boolean(),
    allowPrivateUrls: z.boolean().optional(),
  }),
});
export type ComputerProviderDescriptor = z.infer<typeof ComputerProviderDescriptorSchema>;
export const ComputerProviderSettingsSchema = z.object({
  provider: z.string(),
  defaultProvider: z.string(),
  providers: z.array(ComputerProviderDescriptorSchema),
  values: z.record(z.string(), z.string()),
  savedSecrets: z.record(z.string(), z.boolean()),
  /** How the saved connection was made by signing in; `expired` once the provider ended it. */
  signedIn: z.enum(["active", "expired"]).nullable(),
});
export type ComputerProviderSettings = z.infer<typeof ComputerProviderSettingsSchema>;
export const ComputerProviderUpdateSchema = z.object({
  provider: z.string().trim().min(1).max(64),
  values: z.record(z.string().max(64), z.string().trim().max(4096)).default({}),
});
export type ComputerProviderUpdate = z.infer<typeof ComputerProviderUpdateSchema>;

/** Messages authored by the server before it accepts a computer connection. */
export const computerProviderProblems = {
  unknownProvider: "Unknown computer provider",
  verificationFailed: "Could not verify computer settings",
  accountSettingsUnavailable: "This deployment cannot use account computer settings",
} as const;

const safeComputerProviderProblems = new Set<string>(Object.values(computerProviderProblems));

export function safeComputerProviderProblem(message: string): string {
  return safeComputerProviderProblems.has(message)
    ? message
    : "Could not save the computer provider.";
}
/** The web page a computer provider sends a sign-in back to: its registered redirect URI. */
export const COMPUTER_SIGN_IN_CALLBACK_PATH = "/computers/sign-in/callback";
export const ComputerSignInCompleteSchema = z.object({
  state: z.string().min(1).max(1024),
  code: z.string().min(1).max(4096),
});

/**
 * The size bots' computers start at: the account's for all of them, or the bound Space's for
 * its own. `available` is what the plan allows; larger sizes still show so an owner can see where
 * an upgrade leads.
 */
export const ComputerSizeSettingSchema = z.object({
  /** The size chosen; null until the account chooses one, or while a Space follows its members. */
  savedSize: ComputerSizeSchema.nullable(),
  /**
   * The size shown, within the plan. A Space following its members shows a size one of its
   * computers kept for itself, else null.
   */
  size: ComputerSizeSchema.nullable(),
  available: z.array(ComputerSizeSchema),
  canManage: z.boolean(),
});
export type ComputerSizeSetting = z.infer<typeof ComputerSizeSettingSchema>;

/** Record a confirmed size without overriding the read's plan limits. */
export function applySavedComputerSize(
  setting: ComputerSizeSetting | null | undefined,
  size: ComputerSize | null,
): ComputerSizeSetting | undefined {
  if (!setting) return;
  const shown = size === null || setting.available.includes(size) ? size : setting.size;
  return { ...setting, savedSize: size, size: shown };
}

/**
 * What picking `size` for a cloud computer does: an upgrade prompt when the plan excludes it,
 * nothing when it is already the saved size, otherwise a save. A plan that shrank shows the size
 * it allows, so picking that saves it in place of the larger saved size.
 */
export function computerSizeChoice(
  size: ComputerSize,
  computer: { savedSize: ComputerSize | null },
  available: readonly ComputerSize[],
): "upgrade" | "unchanged" | "save" {
  if (!available.includes(size)) return "upgrade";
  return size === computer.savedSize ? "unchanged" : "save";
}

/** The menu value of a Space's "Same as yours" size, which follows its members' own. */
export const SAME_AS_ACCOUNT_SIZE = "account";

/** The menu values a size setting offers: a Space can also follow its members. */
export function computerSizeOptions(
  scope: SettingsScope,
): Array<ComputerSize | typeof SAME_AS_ACCOUNT_SIZE> {
  return scope === "space"
    ? [SAME_AS_ACCOUNT_SIZE, ...ComputerSizeSchema.options]
    : [...ComputerSizeSchema.options];
}

/**
 * What picking a menu value for a size setting does. Returning to "Same as yours" saves null,
 * unless the Space already follows its members and shows no size a computer kept for itself.
 */
export function pickComputerSize(
  value: string,
  setting: ComputerSizeSetting,
):
  | { kind: "save"; size: ComputerSize | null }
  | { kind: "upgrade"; size: ComputerSize }
  | { kind: "unchanged" } {
  if (value === SAME_AS_ACCOUNT_SIZE) {
    return setting.savedSize === null && setting.size === null
      ? { kind: "unchanged" }
      : { kind: "save", size: null };
  }
  const size = ComputerSizeSchema.safeParse(value);
  if (!size.success) return { kind: "unchanged" };
  const choice = computerSizeChoice(size.data, setting, setting.available);
  return choice === "unchanged" ? { kind: "unchanged" } : { kind: choice, size: size.data };
}

/** The vCPUs and memory each computer size provides. */
export const COMPUTER_SIZE_SPECS: Record<ComputerSize, { vcpus: number; memoryGb: number }> = {
  standard: { vcpus: 4, memoryGb: 8 },
  large: { vcpus: 8, memoryGb: 16 },
  xlarge: { vcpus: 16, memoryGb: 32 },
};

const ComputerVpnRuntimeStateSchema = z.enum([
  "direct",
  "vpn",
  "starting",
  "fallback",
  "blocked",
  "stopped",
]);
export type ComputerVpnRuntimeState = z.infer<typeof ComputerVpnRuntimeStateSchema>;

const VpnCooldownReasonSchema = z.enum([
  "403",
  "captcha",
  "timeout",
  "burned",
  "collision",
  "manual",
]);

const VpnProfileCooldownSchema = z.object({
  scope: z.string(),
  reason: z.string(),
  until: z.number().int().nonnegative(),
  remainingSec: z.number().int().nonnegative(),
  domains: z.array(z.string()),
});
export type VpnProfileCooldown = z.infer<typeof VpnProfileCooldownSchema>;

const VpnProfileInfoSchema = z.object({
  id: z.string(),
  /** The uploaded file's name, without .conf. */
  name: z.string(),
  countryCode: z.string(),
  countryName: z.string(),
  serverLabel: z.string(),
  up: z.boolean(),
  handshakeAgeSec: z.number().int().nonnegative().nullable(),
  /** Put on the server by its operator for every Space; it cannot be removed from the app. */
  shared: z.boolean(),
  /** The address traffic last came out from through this VPN, when a test or a bot has seen it. */
  exitIp: z.string().nullable().optional(),
  /** Country reported by the active exit probe when available. */
  exitCountry: z.string().nullable().optional(),
  /** Last measured TCP connect latency in milliseconds, when available. */
  latencyMs: z.number().int().nonnegative().nullable().optional(),
  /** Machine-readable reason when the last active tunnel probe failed. */
  failReason: z.string().nullable().optional(),
  /** The VPN server's own address, from the file's endpoint. */
  serverIp: z.string().nullable().optional(),
  /** Active cooldown info when a profile was recently rotated off for a block or CAPTCHA. */
  cooldown: VpnProfileCooldownSchema.nullable().optional(),
});
export type VpnProfileInfo = z.infer<typeof VpnProfileInfoSchema>;

export const BotVpnStatusSchema = z.object({
  botId: Id,
  computerId: Id,
  computerMode: ComputerModeSchema,
  vpnProfile: z.string().nullable(),
  vpnLocked: z.boolean(),
  /** Ordered fallback VPN profile IDs tried or suggested when the primary tunnel drops. */
  fallbackProfiles: z.array(z.string()).optional(),
  /** Automatically fail over to the first healthy configured fallback without prompting. */
  autoFallback: z.boolean().optional(),
  state: ComputerVpnRuntimeStateSchema,
  exitIp: z.string().nullable(),
  exitCountry: z.string().nullable(),
});
export type BotVpnStatus = z.infer<typeof BotVpnStatusSchema>;

const VpnSwitchPromptSchema = z.object({
  id: Id,
  computerId: Id,
  botId: Id.nullable(),
  failedProfile: z.string(),
  suggestedProfile: z.string().nullable(),
  /** True when `suggestedProfile` came from this computer's configured fallback list. */
  isConfiguredFallback: z.boolean(),
  failureReason: z.string().nullable(),
  createdAt: IsoDate,
});
export type VpnSwitchPrompt = z.infer<typeof VpnSwitchPromptSchema>;

const VpnSetupStatusSchema = z.object({
  dockerComputers: z.boolean(),
  supervisorReachable: z.boolean(),
  restrictedEgress: z.boolean(),
  dnsConfigured: z.boolean(),
  vpnManagerRunning: z.boolean(),
  canAutoInstall: z.boolean(),
  reason: z.string().nullable().optional(),
  canManageSetup: z.boolean().optional(),
});
export type VpnSetupStatus = z.infer<typeof VpnSetupStatusSchema>;

export const ComputerVpnOverviewSchema = z.object({
  supported: z.boolean(),
  /** Whether a computer can be locked to its VPN so it never goes online without it. */
  killSwitchAvailable: z.boolean(),
  hostIp: z.string().nullable(),
  hostCountry: z.string().nullable(),
  profiles: z.array(VpnProfileInfoSchema),
  bots: z.record(z.string(), BotVpnStatusSchema),
  /** Open prompts asking permission to switch a computer from a failed VPN to a fallback. */
  pendingPrompts: z.array(VpnSwitchPromptSchema).optional(),
  setup: VpnSetupStatusSchema.optional(),
});
export type ComputerVpnOverview = z.infer<typeof ComputerVpnOverviewSchema>;

export const SetComputerVpnInputSchema = z.object({
  botId: Id,
  profile: z.string().trim().min(1).max(64).nullable(),
  locked: z.boolean(),
  switchToDedicated: z.boolean().optional(),
  fallbackProfiles: z.array(z.string().trim().min(1).max(64)).max(10).optional(),
  autoFallback: z.boolean().optional(),
});
export type SetComputerVpnInput = z.infer<typeof SetComputerVpnInputSchema>;

export const ResolveVpnSwitchPromptInputSchema = z.object({
  promptId: Id,
  action: z.enum(["switch", "decline"]),
  /** Override the suggested fallback with another healthy profile ID. */
  targetProfile: z.string().trim().min(1).max(64).optional(),
  /** Opt into automatic failover for future outages on this computer. */
  enableAutoFallback: z.boolean().optional(),
});
export type ResolveVpnSwitchPromptInput = z.infer<typeof ResolveVpnSwitchPromptInputSchema>;

/** One WireGuard file is about one connection; a bulk upload is a handful of them. */
export const VPN_PROFILE_UPLOAD_LIMIT = 25;
export const VPN_PROFILE_MAX_BYTES = 8192;
/** Each VPN is a live tunnel on the host, so one Space may keep this many of its own. */
export const VPN_PROFILES_PER_SPACE = 60;

export const AddVpnProfilesInputSchema = z.object({
  files: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(200),
        config: z.string().min(1).max(VPN_PROFILE_MAX_BYTES),
      }),
    )
    .min(1)
    .max(VPN_PROFILE_UPLOAD_LIMIT),
});
export type AddVpnProfilesInput = z.infer<typeof AddVpnProfilesInputSchema>;

export const AddVpnProfilesResultSchema = z.object({
  added: z.array(VpnProfileInfoSchema),
  /** Files that were not added, each with a reason written for the person. */
  failed: z.array(z.object({ name: z.string(), message: z.string() })),
});
export type AddVpnProfilesResult = z.infer<typeof AddVpnProfilesResultSchema>;

export const VpnProfileIdInputSchema = z.object({ id: z.string().trim().min(1).max(64) });

const VpnTestOutcomeSchema = z.enum([
  "connected",
  /** The VPN server never answered: the file is old, revoked or for another account. */
  "no_handshake",
  /** The server answered but no traffic got through it. */
  "no_internet",
  /** Traffic left from the server's own address, so the VPN is not hiding it. */
  "not_private",
]);
export type VpnTestOutcome = z.infer<typeof VpnTestOutcomeSchema>;

export const VpnTestResultSchema = z.object({
  profile: VpnProfileInfoSchema,
  outcome: VpnTestOutcomeSchema,
  exitIp: z.string().nullable(),
  exitCountry: z.string().nullable(),
  /** Round trip through the VPN; null when it failed or the server's VPN manager is older. */
  latencyMs: z.number().int().nonnegative().nullable(),
});
export type VpnTestResult = z.infer<typeof VpnTestResultSchema>;

export const RotateComputerVpnInputSchema = z.object({
  botId: Id,
  country: z.string().trim().length(2).optional(),
  reason: VpnCooldownReasonSchema.optional(),
  domain: z.string().trim().min(1).max(253).optional(),
  cooldownSec: z.number().int().min(0).max(86_400).optional(),
});

export const RotateComputerVpnResultSchema = z.object({
  previousProfile: z.string().nullable(),
  profile: z.string(),
  profileName: z.string(),
  countryCode: z.string(),
  countryName: z.string(),
  status: BotVpnStatusSchema,
});

export const ClearVpnCooldownInputSchema = z.object({
  id: z.string().trim().min(1).max(64),
  domain: z.string().trim().min(1).max(253).optional(),
});
