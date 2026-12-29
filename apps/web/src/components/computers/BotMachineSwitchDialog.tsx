import { useTimeout } from "@rakazo/chat-ui/hooks";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ComputerStatus } from "@rakazo/contracts";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Spinner,
} from "@rakazo/ui-web";
import { useEffect, useState } from "react";
import { ConfirmDialog } from "../ConfirmDialog";
import { Notice } from "../Notice";

export type BotMachineSwitchSaveFailed = {
  reason: string;
  lastSavedAt: string | null;
  canFallbackToLastSaved: boolean;
};

/**
 * Returns true when changing a bot's machine or resource overrides must go through the
 * explicit lossless `/home` switch confirmation dialog before calling the API.
 */
export function needsSwitchConfirmation({
  isTeamBot,
  targetMachineId,
  computerStatus,
}: {
  isTeamBot: boolean;
  targetMachineId: string | null;
  computerStatus?: ComputerStatus;
}): boolean {
  if (isTeamBot && targetMachineId !== null) return true;
  if (!computerStatus) return false;
  if (computerStatus.state !== "stopped") return true;
  return Boolean(computerStatus.homeRevision && computerStatus.homeRevision !== "empty");
}

function formatLastSaved(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString();
}

export function BotMachineSwitchDialog({
  open,
  targetMachineName,
  sourceMachineName,
  promoteToDedicated = false,
  busy = false,
  busyMode = null,
  error = null,
  saveFailed = null,
  onCancel,
  onConfirm,
  onFallbackLastSaved,
}: {
  open: boolean;
  targetMachineName: string;
  sourceMachineName: string;
  promoteToDedicated?: boolean;
  busy?: boolean;
  busyMode?: "switch_now" | "next_start" | "fallback" | null;
  error?: string | null;
  saveFailed?: BotMachineSwitchSaveFailed | null;
  onCancel: () => void;
  onConfirm: (mode: "switch_now" | "next_start") => void;
  onFallbackLastSaved: () => void;
}) {
  const { t } = useLingui();
  const [phase, setPhase] = useState<"saving" | "starting">("saving");

  useEffect(() => {
    if (!busy || (busyMode !== "switch_now" && busyMode !== "fallback")) {
      setPhase("saving");
      return;
    }
    setPhase(busyMode === "fallback" ? "starting" : "saving");
  }, [busy, busyMode]);

  useTimeout(
    () => setPhase("starting"),
    busy && busyMode === "switch_now" ? 1_200 : null,
    `${busy}:${busyMode}`,
  );

  if (!open) return null;

  if (saveFailed) {
    const formattedSavedAt = formatLastSaved(saveFailed.lastSavedAt);
    return (
      <ConfirmDialog
        open
        variant="default"
        busy={busy}
        onCancel={onCancel}
        title={t`Could not save /home from ${sourceMachineName}`}
        description={
          <span className="block space-y-2">
            <span className="block">{saveFailed.reason}</span>
            {saveFailed.canFallbackToLastSaved ? (
              <span className="block">
                {formattedSavedAt ? (
                  <Trans>
                    You can keep the current machine, or switch using the last saved /home backup
                    from {formattedSavedAt}.
                  </Trans>
                ) : (
                  <Trans>
                    You can keep the current machine, or switch using the last saved /home backup.
                  </Trans>
                )}
              </span>
            ) : (
              <span className="block">
                <Trans>
                  No saved /home backup is available yet, so switching now cannot preserve files
                  from the old machine.
                </Trans>
              </span>
            )}
          </span>
        }
        confirmLabel={
          busy ? (
            <span className="inline-flex items-center gap-1.5">
              <Spinner />
              <Trans>Starting on {targetMachineName}…</Trans>
            </span>
          ) : formattedSavedAt ? (
            <Trans>Switch using last saved /home ({formattedSavedAt})</Trans>
          ) : (
            <Trans>Switch using last saved /home backup</Trans>
          )
        }
        confirmDisabled={!saveFailed.canFallbackToLastSaved}
        error={error}
        onConfirm={onFallbackLastSaved}
      />
    );
  }

  return (
    <AlertDialog
      open
      onOpenChange={(next) => {
        if (!next && !busy) onCancel();
      }}
    >
      <AlertDialogContent data-testid="bot-machine-switch-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle className="break-words">
            <Trans>Move computer to {targetMachineName}?</Trans>
          </AlertDialogTitle>
          <AlertDialogDescription>
            <span className="block space-y-1.5">
              <span className="block">
                <Trans>Your /home files will be saved and migrated automatically.</Trans>
              </span>
              <span className="block">
                <Trans>
                  Running apps and system packages installed outside /home will restart fresh.
                </Trans>
              </span>
              {promoteToDedicated ? (
                <span className="block font-medium text-foreground">
                  <Trans>
                    This will also enable Own computer so this bot gets its own dedicated machine.
                  </Trans>
                </span>
              ) : null}
            </span>
          </AlertDialogDescription>
        </AlertDialogHeader>
        {busy && (busyMode === "switch_now" || busyMode === "fallback") ? (
          <div
            role="status"
            data-testid="bot-machine-switch-progress"
            className="flex items-center gap-2 rounded-lg bg-muted/60 px-3 py-2 text-body-sm text-foreground"
          >
            <Spinner />
            <span>
              {phase === "saving" ? (
                <Trans>Saving /home…</Trans>
              ) : (
                <Trans>Starting on {targetMachineName}…</Trans>
              )}
            </span>
          </div>
        ) : null}
        {error ? <Notice tone="error">{error}</Notice> : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>
            <Trans>Cancel</Trans>
          </AlertDialogCancel>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => onConfirm("next_start")}
          >
            {busy && busyMode === "next_start" ? <Spinner /> : null}
            <Trans>Save for next start</Trans>
          </Button>
          <AlertDialogAction disabled={busy} onClick={() => onConfirm("switch_now")}>
            {busy && busyMode === "switch_now" ? <Spinner /> : null}
            <Trans>Switch & restart now</Trans>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
