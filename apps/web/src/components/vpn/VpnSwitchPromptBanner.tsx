import type { ComputerVpnOverview, VpnSwitchPrompt } from "@rakazo/contracts";
import { Button, Checkbox, cn, OptionSelect } from "@rakazo/ui-web";
import { AlertTriangle, ShieldAlert } from "lucide-react";
import { useId, useMemo, useState } from "react";
import type { ComputerVpnController } from "../../pages/shell/use-computer-vpn";
import { vpnProfileLabel } from "./vpn-labels";

function profileDisplayName(profileId: string, overview: ComputerVpnOverview): string {
  const found = overview.profiles.find((p) => p.id === profileId);
  return found ? vpnProfileLabel(found) : profileId;
}

/**
 * Actionable prompt shown when a bot's primary VPN stops working and asks permission
 * to switch to a healthy fallback VPN (while keeping Kill Switch engaged until approved).
 */
export function VpnSwitchPromptBanner({
  prompt,
  botName,
  vpn,
  className,
}: {
  prompt: VpnSwitchPrompt;
  botName: string;
  vpn: ComputerVpnController;
  className?: string;
}) {
  const autoId = useId();
  const overview = vpn.overview;
  const healthyChoices = useMemo(
    () => (overview?.profiles ?? []).filter((p) => p.id !== prompt.failedProfile && p.up),
    [overview?.profiles, prompt.failedProfile],
  );
  const defaultTarget =
    prompt.suggestedProfile && healthyChoices.some((p) => p.id === prompt.suggestedProfile)
      ? prompt.suggestedProfile
      : (healthyChoices[0]?.id ?? null);
  const [selectedTarget, setSelectedTarget] = useState<string | null>(defaultTarget);
  const [enableAuto, setEnableAuto] = useState(false);

  if (!overview?.supported) return null;

  const activeTarget =
    selectedTarget && healthyChoices.some((p) => p.id === selectedTarget)
      ? selectedTarget
      : defaultTarget;
  const botStatus = prompt.botId ? overview.bots[prompt.botId] : undefined;
  const isBlocked = botStatus ? botStatus.state === "blocked" || botStatus.vpnLocked : true;
  const failedLabel = profileDisplayName(prompt.failedProfile, overview);
  const targetLabel = activeTarget ? profileDisplayName(activeTarget, overview) : null;
  const busy = vpn.resolvingPromptId === prompt.id;

  const targetOptions = healthyChoices.map((profile) => ({
    value: profile.id,
    label: vpnProfileLabel(profile),
  }));

  return (
    <div
      role="alert"
      data-testid="vpn-switch-prompt"
      className={cn(
        "flex flex-col gap-2.5 rounded-xl border px-3.5 py-3 text-body-sm",
        isBlocked ? "border-destructive/40 bg-destructive/10" : "border-warning/40 bg-warning/10",
        className,
      )}
    >
      <div className="flex items-start gap-2.5">
        {isBlocked ? (
          <ShieldAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
        ) : (
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
        )}
        <div className="min-w-0 flex-1 space-y-0.5">
          <p className="font-medium text-foreground">
            {`${botName}'s VPN (${failedLabel}) stopped working.`}
          </p>
          <p className="text-label text-muted-foreground">
            {targetLabel
              ? isBlocked
                ? `Internet is blocked by Kill Switch. Allow switching to ${prompt.isConfiguredFallback && activeTarget === prompt.suggestedProfile ? "fallback " : ""}${targetLabel}?`
                : `Traffic fell back to Direct. Switch to ${targetLabel}?`
              : isBlocked
                ? "Internet is blocked by Kill Switch. No other working VPN is available right now."
                : "No other working VPN is available right now."}
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {activeTarget && targetLabel ? (
          <Button
            size="xs"
            disabled={busy}
            onClick={() =>
              void vpn.resolveSwitchPrompt?.({
                promptId: prompt.id,
                action: "switch",
                targetProfile: activeTarget,
                enableAutoFallback: enableAuto || undefined,
              })
            }
          >
            {busy ? "Switching..." : `Switch to ${targetLabel}`}
          </Button>
        ) : null}

        {healthyChoices.length > 1 && activeTarget ? (
          <div className="w-44">
            <OptionSelect
              aria-label="Choose fallback VPN"
              disabled={busy}
              value={activeTarget}
              options={targetOptions}
              onValueChange={(next) => {
                if (next) setSelectedTarget(next);
              }}
            />
          </div>
        ) : null}

        <Button
          variant="outline"
          size="xs"
          disabled={busy}
          onClick={() =>
            void vpn.resolveSwitchPrompt?.({
              promptId: prompt.id,
              action: "decline",
            })
          }
        >
          {isBlocked ? "Keep blocked" : "Keep current"}
        </Button>

        {vpn.openVpnSettings && !activeTarget ? (
          <Button variant="ghost" size="xs" onClick={vpn.openVpnSettings}>
            VPN settings
          </Button>
        ) : null}

        {activeTarget ? (
          <label
            htmlFor={autoId}
            className="ms-auto flex cursor-pointer items-center gap-1.5 text-label text-muted-foreground"
          >
            <Checkbox
              id={autoId}
              checked={enableAuto}
              disabled={busy}
              onCheckedChange={(checked) => setEnableAuto(checked === true)}
            />
            <span>Auto-switch next time</span>
          </label>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Surfaces pending VPN switch prompts for bots not currently open on screen so background
 * VPN outages never go unnoticed.
 */
export function GlobalVpnSwitchPrompts({
  vpn,
  botNames,
  activeBotId,
}: {
  vpn: ComputerVpnController;
  botNames: ReadonlyMap<string, string>;
  activeBotId: string | undefined;
}) {
  const overview = vpn.overview;
  if (!overview?.supported) return null;
  const activeComputerId = activeBotId ? overview.bots[activeBotId]?.computerId : undefined;
  const hiddenPrompts = (overview.pendingPrompts ?? []).filter(
    (prompt) => prompt.computerId !== activeComputerId,
  );
  if (hiddenPrompts.length === 0) return null;

  return (
    <div
      data-testid="global-vpn-switch-prompts"
      className="fixed bottom-4 left-4 z-50 flex max-w-md flex-col gap-2"
    >
      {hiddenPrompts.slice(0, 3).map((prompt) => {
        const name = (prompt.botId && botNames.get(prompt.botId)) || "Bot";
        return (
          <VpnSwitchPromptBanner
            key={prompt.id}
            prompt={prompt}
            botName={name}
            vpn={vpn}
            className="bg-background shadow-lg"
          />
        );
      })}
    </div>
  );
}
