import { useLingui } from "@lingui/react/macro";
import type { BotVpnStatus, ComputerVpnOverview, VpnProfileInfo } from "@rakazo/contracts";
import {
  Button,
  cn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Disclosure,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Switch,
} from "@rakazo/ui-web";
import {
  AlertTriangle,
  Check,
  Lock,
  ShieldAlert,
  ShieldCheck,
  Unlock,
  Upload,
  X,
} from "lucide-react";
import { useState } from "react";
import { CountryFlag } from "../../components/CountryFlag";
import { Notice } from "../../components/Notice";
import { OpsecWarningList } from "../../components/vpn/OpsecWarningNotice";
import { VpnFallbackEditor } from "../../components/vpn/VpnFallbackEditor";
import { VpnSwitchPromptBanner } from "../../components/vpn/VpnSwitchPromptBanner";
import { countryNameFor, UNKNOWN_COUNTRY, vpnProfileLabel } from "../../components/vpn/vpn-labels";
import { duplicateProfileIps } from "../../components/vpn/vpn-opsec";
import type { ComputerVpnController } from "./use-computer-vpn";
import { isBotVpnBroken, vpnOutageLabel } from "./use-computer-vpn";

export type PendingVpnChoice = {
  botId: string;
  botName: string;
  profile: string | null;
  locked: boolean;
  label: string;
};

function countryLabelFor(code: string): string {
  return countryNameFor(code);
}

/** A file that never said where it goes is known by its name until a test finds out. */
function profileCountry(profile: VpnProfileInfo): string {
  return profile.countryCode === UNKNOWN_COUNTRY
    ? profile.name
    : countryNameFor(profile.countryCode);
}

type ProfileHealth = "up" | "down" | "blocked" | "fallback";

function getProfileHealth(profileId: string, overview: ComputerVpnOverview | null): ProfileHealth {
  const profile = overview?.profiles.find((p) => p.id === profileId);
  if (!profile?.up) return "down";
  let hasHealthy = false;
  let hasBlocked = false;
  let hasFallback = false;
  for (const bot of Object.values(overview?.bots ?? {})) {
    if (bot.vpnProfile !== profileId) continue;
    if (bot.state === "vpn") hasHealthy = true;
    else if (bot.state === "blocked") hasBlocked = true;
    else if (bot.state === "fallback") hasFallback = true;
  }
  if (!hasHealthy && hasBlocked) return "blocked";
  if (!hasHealthy && hasFallback) return "fallback";
  return "up";
}

export function resolveBotVpnDisplay(
  botVpn: BotVpnStatus | undefined,
  overview: ComputerVpnOverview | null,
): {
  countryCode: string;
  countryName: string;
  serverLabel: string | null;
  state: BotVpnStatus["state"];
  locked: boolean;
  exitIp: string | null;
  profileHealth: ProfileHealth | null;
} | null {
  if (!overview?.supported || !botVpn) return null;
  const profile = botVpn.vpnProfile
    ? overview.profiles.find((p) => p.id === botVpn.vpnProfile)
    : undefined;
  const hostCountry = overview.hostCountry ?? UNKNOWN_COUNTRY;
  const state =
    !botVpn.vpnProfile &&
    !botVpn.vpnLocked &&
    (botVpn.state === "blocked" || botVpn.state === "fallback")
      ? "direct"
      : botVpn.state;
  const profileHealth = botVpn.vpnProfile ? getProfileHealth(botVpn.vpnProfile, overview) : null;

  if (state === "vpn" && profile) {
    if (!profile.up || profileHealth === "blocked" || profileHealth === "fallback") {
      const brokenState = botVpn.vpnLocked || profileHealth === "blocked" ? "blocked" : "fallback";
      return {
        countryCode: profile.countryCode,
        countryName: profileCountry(profile),
        serverLabel: profile.serverLabel,
        state: brokenState,
        locked: brokenState === "blocked" ? botVpn.vpnLocked : false,
        exitIp: null,
        profileHealth,
      };
    }
    return {
      countryCode: profile.countryCode,
      countryName: profileCountry(profile),
      serverLabel: profile.serverLabel,
      state,
      locked: botVpn.vpnLocked,
      exitIp: botVpn.exitIp,
      profileHealth,
    };
  }
  if (state === "vpn" && !profile) {
    return {
      countryCode: botVpn.exitCountry ?? hostCountry,
      countryName: botVpn.vpnLocked
        ? "Blocked"
        : `${countryLabelFor(botVpn.exitCountry ?? hostCountry)} (Fallback)`,
      serverLabel: null,
      state: botVpn.vpnLocked ? "blocked" : "fallback",
      locked: botVpn.vpnLocked,
      exitIp: null,
      profileHealth: "down",
    };
  }
  if (state === "blocked") {
    return {
      countryCode: profile?.countryCode ?? hostCountry,
      countryName: profile ? profileCountry(profile) : "Blocked",
      serverLabel: profile?.serverLabel ?? null,
      state,
      locked: botVpn.vpnLocked,
      exitIp: null,
      profileHealth,
    };
  }
  if (state === "starting" && profile) {
    return {
      countryCode: profile.countryCode,
      countryName: profileCountry(profile),
      serverLabel: profile.serverLabel,
      state,
      locked: botVpn.vpnLocked,
      exitIp: null,
      profileHealth,
    };
  }
  if (state === "stopped" && profile) {
    return {
      countryCode: profile.countryCode,
      countryName: profileCountry(profile),
      serverLabel: profile.serverLabel,
      state,
      locked: botVpn.vpnLocked,
      exitIp: null,
      profileHealth,
    };
  }
  if (state === "fallback") {
    const fallbackCode = botVpn.exitCountry ?? hostCountry;
    return {
      countryCode: fallbackCode,
      countryName: `${countryLabelFor(fallbackCode)} (Fallback)`,
      serverLabel: profile?.serverLabel ?? null,
      state,
      locked: false,
      exitIp: botVpn.exitIp ?? overview.hostIp,
      profileHealth,
    };
  }
  const directCode = botVpn.exitCountry ?? hostCountry;
  return {
    countryCode: directCode,
    countryName: `${countryLabelFor(directCode)} (Direct)`,
    serverLabel: null,
    state,
    locked: false,
    exitIp: botVpn.exitIp ?? overview.hostIp,
    profileHealth,
  };
}

export function ComputerVpnFlagChip({
  botVpn,
  overview,
  compact = false,
  iconsOnly = false,
}: {
  botVpn: BotVpnStatus | undefined;
  overview: ComputerVpnOverview | null;
  compact?: boolean;
  /** Unified Halo Medallion with no text label; the status is still the label and tooltip. */
  iconsOnly?: boolean;
}) {
  const display = resolveBotVpnDisplay(botVpn, overview);
  if (!display) return null;

  const isStopped = display.state === "stopped";
  const isStarting = display.state === "starting";
  const hasProfile = Boolean(botVpn?.vpnProfile);
  const stoppedBroken =
    isStopped && hasProfile && display.profileHealth !== null && display.profileHealth !== "up";
  const isWarning =
    display.state === "fallback" ||
    (stoppedBroken && !display.locked && display.profileHealth === "fallback");
  const isBlocked = display.state === "blocked" || (stoppedBroken && !isWarning);
  const isVpn = display.state === "vpn";
  const isArmedStopped = isStopped && hasProfile && !stoppedBroken;
  const isDirect = display.state === "direct" || (isStopped && !hasProfile);

  const haloClass = isBlocked
    ? "ring-[1.75px] ring-red-500 shadow-[0_0_8px_rgba(239,68,68,0.6)]"
    : isWarning
      ? "ring-[1.75px] ring-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.55)] animate-pulse"
      : isStarting
        ? "ring-[1.5px] ring-emerald-400/70 shadow-[0_0_6px_rgba(52,211,153,0.4)] animate-pulse"
        : isVpn
          ? "ring-[1.75px] ring-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.55)]"
          : isArmedStopped
            ? "ring-[1.5px] ring-emerald-400/70 shadow-[0_0_5px_rgba(52,211,153,0.35)]"
            : "ring-1 ring-zinc-500/50 opacity-65";

  const shortStatus = stoppedBroken
    ? display.locked
      ? "VPN BLOCKED"
      : "VPN DOWN"
    : isBlocked
      ? "VPN BLOCKED"
      : isWarning
        ? "FALLBACK"
        : isStarting
          ? "CONNECTING"
          : isVpn
            ? display.locked
              ? "VPN LOCKED"
              : "VPN ON"
            : isArmedStopped
              ? display.locked
                ? "VPN LOCKED"
                : "VPN READY"
              : "VPN OFF";
  // The blocked chip names no country: nothing is getting out.
  const shortCountry = isBlocked && !stoppedBroken ? null : display.countryCode;

  const exit = display.exitIp ? ` (${display.exitIp})` : "";
  const tooltip = stoppedBroken
    ? `VPN unavailable (${display.locked ? "Locked" : "Unlocked"}): ${display.countryName} tunnel is down. The computer is asleep.`
    : isBlocked
      ? "Kill Switch active: internet blocked"
      : isWarning
        ? `VPN tunnel down. Fell back to ${display.countryName}${exit}`
        : isStarting
          ? `Connecting to VPN: ${display.countryName}`
          : isVpn
            ? `VPN ON${display.locked ? " (Locked)" : ""}: ${display.countryName}${exit}`
            : isArmedStopped
              ? `VPN ${display.locked ? "Locked" : "Ready"}: ${display.countryName}. The computer is asleep and boots on VPN when woken.`
              : `VPN OFF: direct from ${display.countryName}${exit}`;

  const iconOnly = compact || iconsOnly;
  const medallion = (
    <span
      aria-hidden={!iconOnly}
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center rounded-full transition-all",
        compact ? "size-[22px]" : "size-6",
        haloClass,
      )}
    >
      <span
        className={cn(
          "relative inline-flex items-center justify-center overflow-hidden rounded-full",
          compact ? "size-[15px]" : "size-4",
        )}
      >
        <CountryFlag
          code={display.countryCode}
          className={cn(
            "size-full rounded-none ring-0 [&>svg:not(.lucide)]:scale-[1.35]",
            (isBlocked || isDirect) && !isVpn && !isArmedStopped && "opacity-90",
            isBlocked && "grayscale opacity-55",
          )}
        />
      </span>
      {isBlocked ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute h-[1.75px] w-[72%] -rotate-45 rounded-full bg-red-500"
        />
      ) : null}
    </span>
  );

  if (iconOnly) {
    return (
      <span
        title={tooltip}
        role="img"
        aria-label={shortCountry ? `${shortStatus}, ${shortCountry}` : shortStatus}
        className="relative inline-flex items-center justify-center"
      >
        {medallion}
      </span>
    );
  }

  return (
    <span
      title={tooltip}
      className={cn(
        "relative inline-flex items-center gap-2 rounded-full border py-0.5 ps-1 pe-2.5 transition-colors",
        isBlocked
          ? "border-red-500/60 bg-red-500/15"
          : isWarning
            ? "border-amber-500/60 bg-amber-500/15"
            : isVpn || isArmedStopped
              ? "border-emerald-500/50 bg-emerald-500/12"
              : "border-border/70 bg-muted/50",
        isStopped && !isArmedStopped && "opacity-75",
      )}
    >
      {medallion}
      <span
        className={cn(
          // off-scale: status text inside the VPN chip.
          "text-[11px] font-medium tracking-tight tabular-nums",
          isBlocked
            ? "text-red-300"
            : isWarning
              ? "text-amber-300"
              : isVpn || isArmedStopped
                ? "text-emerald-300"
                : "text-muted-foreground",
        )}
      >
        {shortStatus}
        {shortCountry ? <span className="ms-1.5 opacity-70">{shortCountry}</span> : null}
      </span>
    </span>
  );
}

export function ComputerVpnPopover({
  botId,
  botName,
  vpn,
  trigger,
  align = "start",
  side = "bottom",
}: {
  botId: string;
  botName: string;
  vpn: ComputerVpnController;
  trigger: React.ReactElement;
  align?: "start" | "center" | "end";
  side?: "top" | "bottom" | "left" | "right";
}) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const [teamConfirm, setTeamConfirm] = useState<PendingVpnChoice | null>(null);
  const overview = vpn.overview;
  const botVpn = overview?.bots[botId];
  const display = resolveBotVpnDisplay(botVpn, overview);

  if (!overview?.supported || !botVpn || !display) return null;

  const busy = vpn.pendingBotId === botId;
  const duplicateIps = duplicateProfileIps(overview);
  const botWarnings = (vpn.opsec ?? []).filter(
    (warning) => warning.kind !== "leak" && warning.botIds.includes(botId),
  );
  const isTeam = botVpn.computerMode === "team";
  const selectedProfile = botVpn.vpnProfile;
  const locked = botVpn.vpnLocked;

  const applySelection = async (
    nextProfile: string | null,
    nextLocked: boolean,
    label: string,
    switchToDedicated?: boolean,
  ) => {
    if (isTeam && switchToDedicated === undefined && nextProfile !== null) {
      setTeamConfirm({
        botId,
        botName,
        profile: nextProfile,
        locked: nextLocked,
        label,
      });
      return;
    }
    setTeamConfirm(null);
    await vpn.setBotVpn({
      botId,
      profile: nextProfile,
      locked: nextLocked,
      switchToDedicated,
    });
  };

  const toggleLock = async (nextLocked: boolean) => {
    if (!selectedProfile) return;
    if (isTeam && nextLocked) {
      const prof = overview.profiles.find((p) => p.id === selectedProfile);
      setTeamConfirm({
        botId,
        botName,
        profile: selectedProfile,
        locked: true,
        label: prof ? vpnProfileLabel(prof) : selectedProfile,
      });
      return;
    }
    await vpn.setBotVpn({
      botId,
      profile: selectedProfile,
      locked: nextLocked,
    });
  };

  const stoppedProfileBroken =
    display.state === "stopped" && display.profileHealth !== null && display.profileHealth !== "up";
  const statusTone =
    display.state === "vpn"
      ? "text-emerald-400"
      : display.state === "blocked" ||
          (stoppedProfileBroken && display.profileHealth !== "fallback")
        ? "text-destructive"
        : display.state === "fallback" || stoppedProfileBroken
          ? "text-amber-400"
          : "text-muted-foreground";

  const statusText =
    display.state === "vpn"
      ? "Protected by VPN"
      : display.state === "starting"
        ? "Connecting to VPN..."
        : display.state === "blocked"
          ? "Kill Switch active: internet blocked"
          : display.state === "fallback"
            ? "Tunnel down: fell back to Direct"
            : display.state === "stopped"
              ? stoppedProfileBroken
                ? "Computer stopped: VPN tunnel down"
                : "Computer stopped"
              : "Direct connection (No VPN)";

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) void vpn.refreshVpn();
        else setTeamConfirm(null);
      }}
    >
      <PopoverTrigger render={trigger} />
      <PopoverContent align={align} side={side} className="w-80 gap-3 p-3">
        <div className="flex items-start justify-between gap-2 border-b border-border/60 pb-2.5">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-body-sm font-semibold text-foreground">
              <CountryFlag code={display.countryCode} />
              <span className="truncate">{botName}</span>
              {/* off-scale: badge beside the bot name. */}
              <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                {isTeam ? "Team computer" : t`Own computer`}
              </span>
            </div>
            <div className={cn("mt-1 flex items-center gap-1 text-label font-medium", statusTone)}>
              {display.state === "vpn" ? (
                <ShieldCheck className="size-3.5 shrink-0" />
              ) : display.state === "blocked" ? (
                <ShieldAlert className="size-3.5 shrink-0" />
              ) : null}
              <span>{statusText}</span>
            </div>
            <div className="mt-0.5 text-label text-muted-foreground tabular-nums">
              {display.exitIp
                ? `Exit IP: ${display.exitIp} (${display.countryCode})`
                : display.state === "stopped"
                  ? `Starts on ${selectedProfile ? display.countryName : "Direct"}`
                  : "No outbound internet"}
            </div>
          </div>
        </div>

        {teamConfirm ? (
          <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/40 p-2.5">
            <p className="text-label text-foreground">
              {`${botName} currently shares the Team Computer. Separate it or update everyone on it?`}
            </p>
            <Button
              size="sm"
              disabled={busy}
              onClick={() =>
                void applySelection(
                  teamConfirm.profile,
                  teamConfirm.locked,
                  teamConfirm.label,
                  true,
                )
              }
            >
              {`Switch ${botName} to Own computer (${teamConfirm.label})`}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() =>
                void applySelection(
                  teamConfirm.profile,
                  teamConfirm.locked,
                  teamConfirm.label,
                  false,
                )
              }
            >
              Apply to whole Team Computer
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setTeamConfirm(null)}>
              {t`Cancel`}
            </Button>
          </div>
        ) : (
          <>
            <OpsecWarningList
              warnings={botWarnings}
              onDismiss={vpn.dismissOpsecWarning}
              onDismissAll={vpn.dismissAllOpsecWarnings}
              minForDismissAll={2}
              testId="bot-vpn-opsec-warnings"
              dismissAllTestId="opsec-dismiss-all-button"
              className="flex flex-col gap-2"
            />
            {isBotVpnBroken(botVpn) ? (
              <Notice tone={display.state === "blocked" ? "error" : "warning"}>
                {display.state === "blocked"
                  ? "This VPN has no internet. Pick another VPN below or fix it in VPN settings."
                  : "This VPN dropped. Pick another VPN below or fix it in VPN settings."}
              </Notice>
            ) : null}
            <div className="flex flex-col gap-1">
              <button
                type="button"
                disabled={busy || locked}
                onClick={() => void applySelection(null, false, "Direct")}
                className={cn(
                  "flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-start text-body-sm transition-colors",
                  selectedProfile === null
                    ? "bg-accent text-foreground font-medium"
                    : "hover:bg-accent/60 text-foreground/90",
                  locked && "cursor-not-allowed opacity-50",
                )}
              >
                <CountryFlag code={overview.hostCountry} />
                <div className="min-w-0 flex-1">
                  <div className="truncate">
                    {overview.hostCountry
                      ? `Direct (${countryLabelFor(overview.hostCountry)})`
                      : "Direct"}
                  </div>
                  <div className="text-label text-muted-foreground tabular-nums">
                    {locked
                      ? "Unlock Kill Switch to switch to Direct"
                      : overview.hostIp
                        ? `Server IP ${overview.hostIp}`
                        : "Your host IP"}
                  </div>
                </div>
                {selectedProfile === null ? <Check className="size-4 shrink-0" /> : null}
              </button>

              {overview.profiles.map((prof: VpnProfileInfo) => {
                const active = selectedProfile === prof.id;
                const ip = prof.exitIp ?? prof.serverIp ?? null;
                const sharedIp = Boolean(prof.exitIp && duplicateIps.has(prof.exitIp));
                const health = getProfileHealth(prof.id, overview);
                const effectiveHealth =
                  active && isBotVpnBroken(botVpn)
                    ? display.state === "blocked"
                      ? "blocked"
                      : "fallback"
                    : health;
                return (
                  <button
                    key={prof.id}
                    type="button"
                    disabled={busy}
                    onClick={() => void applySelection(prof.id, locked, vpnProfileLabel(prof))}
                    className={cn(
                      "flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-start text-body-sm transition-colors",
                      active
                        ? "bg-accent text-foreground font-medium"
                        : "hover:bg-accent/60 text-foreground/90",
                    )}
                  >
                    <CountryFlag code={prof.countryCode} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate">{profileCountry(prof)}</span>
                        {prof.serverLabel !== prof.name || prof.countryCode !== UNKNOWN_COUNTRY ? (
                          <span className="text-label text-muted-foreground">
                            {prof.serverLabel}
                          </span>
                        ) : null}
                      </div>
                      <div className="flex items-center gap-1 text-label text-muted-foreground">
                        <span
                          className={cn(
                            "inline-block size-1.5 rounded-full",
                            effectiveHealth === "up"
                              ? "bg-emerald-500"
                              : effectiveHealth === "fallback"
                                ? "bg-amber-400"
                                : "bg-destructive",
                          )}
                        />
                        <span>
                          {effectiveHealth === "up"
                            ? "Tunnel ready"
                            : effectiveHealth === "blocked"
                              ? "No internet"
                              : effectiveHealth === "fallback"
                                ? "Tunnel dropped"
                                : "Tunnel down"}
                        </span>
                        {ip ? (
                          <span
                            className={cn(
                              "ms-1 truncate tabular-nums",
                              sharedIp && "text-amber-400",
                            )}
                            title={
                              sharedIp
                                ? "Another VPN file comes out at this same IP address."
                                : prof.exitIp
                                  ? "Last seen exit IP"
                                  : "VPN server IP"
                            }
                          >
                            {ip}
                          </span>
                        ) : null}
                      </div>
                    </div>
                    {active ? <Check className="size-4 shrink-0" /> : null}
                  </button>
                );
              })}
              {vpn.openVpnSettings ? (
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    vpn.openVpnSettings?.();
                  }}
                  className="flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-start text-body-sm text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
                >
                  <Upload className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    {overview.profiles.length ? "Add or test VPN files" : "Add a VPN file"}
                  </span>
                </button>
              ) : null}
            </div>

            <div className="flex items-center justify-between gap-3 border-t border-border/60 pt-2.5">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-body-sm font-medium text-foreground">
                  {locked ? (
                    <Lock className="size-3.5 text-emerald-400" />
                  ) : (
                    <Unlock className="size-3.5 text-muted-foreground" />
                  )}
                  <span>Lock to VPN (Kill Switch)</span>
                </div>
                <p className="text-label text-muted-foreground">
                  {!overview.killSwitchAvailable
                    ? "Enable restricted egress in VPN settings to use Kill Switch"
                    : selectedProfile
                      ? "Never fall back to Direct if tunnel drops"
                      : "Select a VPN country to enable lock"}
                </p>
              </div>
              <Switch
                aria-label="Lock to VPN (Kill Switch)"
                checked={locked}
                disabled={busy || !selectedProfile || (!locked && !overview.killSwitchAvailable)}
                className="data-checked:bg-emerald-500"
                onCheckedChange={(checked) => void toggleLock(checked)}
              />
            </div>

            {selectedProfile ? (
              <div className="border-t border-border/60 pt-2.5">
                <Disclosure
                  summary={
                    <span className="text-body-sm text-foreground">
                      {botVpn.fallbackProfiles?.length
                        ? `Backup VPNs (${botVpn.fallbackProfiles.length}${botVpn.autoFallback ? ", auto" : ", ask first"})`
                        : "Backup VPNs (if primary fails)"}
                    </span>
                  }
                  contentClassName="pt-2"
                >
                  <VpnFallbackEditor
                    primaryProfile={selectedProfile}
                    profiles={overview.profiles}
                    fallbackProfiles={botVpn.fallbackProfiles ?? []}
                    autoFallback={Boolean(botVpn.autoFallback)}
                    disabled={busy}
                    onChange={(next) =>
                      void vpn.setBotVpn({
                        botId,
                        profile: selectedProfile,
                        locked,
                        fallbackProfiles: next.fallbackProfiles,
                        autoFallback: next.autoFallback,
                      })
                    }
                  />
                </Disclosure>
              </div>
            ) : null}
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

export function BotVpnAlertBar({
  botId,
  botName,
  vpn,
  className,
}: {
  botId: string;
  botName: string;
  vpn: ComputerVpnController;
  className?: string;
}) {
  const [dismissedOutage, setDismissedOutage] = useState<string | null>(null);
  const overview = vpn.overview;
  const botVpn = overview?.supported ? overview.bots[botId] : undefined;
  const pendingPrompt =
    overview?.supported && botVpn
      ? (overview.pendingPrompts ?? []).find((p) => p.computerId === botVpn.computerId)
      : undefined;
  if (pendingPrompt) {
    return (
      <VpnSwitchPromptBanner
        prompt={pendingPrompt}
        botName={botName}
        vpn={vpn}
        className={className}
      />
    );
  }
  if (!overview?.supported || !botVpn || !isBotVpnBroken(botVpn)) return null;

  const outageKey = `${botId}:${botVpn.state}:${botVpn.vpnProfile ?? ""}`;
  if (dismissedOutage === outageKey) return null;

  const label = vpnOutageLabel(botVpn, overview);
  const where = label ? ` (${label})` : "";
  const isBlocked = botVpn.state === "blocked";

  return (
    <div
      role="alert"
      data-testid="bot-vpn-alert"
      className={cn(
        "flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-body-sm",
        isBlocked ? "border-destructive/40 bg-destructive/10" : "border-warning/40 bg-warning/10",
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        {isBlocked ? (
          <ShieldAlert className="size-4 shrink-0 text-destructive" aria-hidden="true" />
        ) : (
          <AlertTriangle className="size-4 shrink-0 text-warning" aria-hidden="true" />
        )}
        <p className="min-w-0 break-words text-foreground">
          {isBlocked
            ? `VPN stopped working${where}. Kill Switch blocked internet.`
            : `VPN dropped${where}. Traffic fell back to direct connection.`}
        </p>
      </div>
      <div className="ms-auto flex shrink-0 items-center gap-1.5">
        <ComputerVpnPopover
          botId={botId}
          botName={botName}
          vpn={vpn}
          side="top"
          align="end"
          trigger={
            <Button variant="outline" size="xs">
              Change VPN
            </Button>
          }
        />
        {vpn.openVpnSettings ? (
          <Button variant="ghost" size="xs" onClick={vpn.openVpnSettings}>
            VPN settings
          </Button>
        ) : null}
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Dismiss VPN alert"
          onClick={() => setDismissedOutage(outageKey)}
        >
          <X className="size-3.5" aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}

export function TeamComputerVpnDialog({
  choice,
  busy,
  onClose,
  onConfirm,
}: {
  choice: PendingVpnChoice | null;
  busy: boolean;
  onClose: () => void;
  onConfirm: (switchToDedicated: boolean) => void;
}) {
  const { t } = useLingui();
  return (
    <Dialog open={Boolean(choice)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{`Separate computer for ${choice?.botName ?? ""}?`}</DialogTitle>
          <DialogDescription>
            {`${choice?.botName ?? "This bot"} currently shares the Team Computer with your other bots. To give only this bot ${choice?.label ?? "a VPN"}, switch it to Own computer.`}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="flex-col gap-2 sm:flex-col">
          <Button disabled={busy} onClick={() => onConfirm(true)}>
            {`Switch ${choice?.botName ?? ""} to Own computer & use ${choice?.label ?? ""}`}
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => onConfirm(false)}>
            {`Apply ${choice?.label ?? ""} to whole Team Computer`}
          </Button>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {t`Cancel`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
