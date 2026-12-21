import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { Bot, ComputerStatus } from "@rakazo/contracts";
import { backupLimitNotice, computerPreviewPlaceholder } from "@rakazo/i18n/computer-preview";
import { BotAvatar, Button } from "@rakazo/ui-web";
import { HardDrive, Loader2, Maximize2, X } from "lucide-react";
import type { ReactNode } from "react";
import { ComputerRestartButton } from "../../../components/computers/ComputerRestartButton";
import { ComputersUnavailableHint } from "../../../components/computers/ComputersUnavailableHint";
import { runsOnUserMachine } from "../../../lib/computers/computer-sandbox";
import { screenFrames, screenIframeSandbox } from "../../../lib/computers/computer-screen";
import { DesktopKindEmptyState, resolveOwnedComputerScreen } from "./computer-view";

type ComputerPanelProps = {
  bot: Bot;
  computer: ComputerStatus | null;
  computerOpen: boolean;
  /** The screen is docked above the chat, so the preview here stays empty. */
  shownAbove?: boolean;
  embeddedScreenUrl: string | null;
  /** Bot that owns `embeddedScreenUrl`; mismatches stay hidden across bot switches. */
  screenBotId?: string | null;
  /** Changes to load the screen again in a new frame. */
  screenFrameKey?: string;
  heldScreen?: { url: string; key: string } | null;
  screenFrameRef: (frame: HTMLIFrameElement | null) => void;
  computerScreenError: ReactNode;
  computerBooting: ReactNode;
  booting: boolean;
  showingRecoveryHint: boolean;
  showComputerRecoveryHint: boolean;
  sandboxProvider?: string | null;
  onRecovered: (sandboxProvider: string) => void;
  onRecoveryDismissed: () => void;
  onOpenComputerSettings?: () => void;
  /** Starts an asleep computer where it is. */
  onWake: () => void;
  /** Opens the full window. */
  onOpen: () => void;
  /** Takes control of the computer directly inside the side panel preview. */
  onTakeControl?: () => void;
  /** Releases active user control from the side panel preview. */
  onRelease?: () => void;
  hasControl?: boolean;
  takingControl?: boolean;
  onComputerRestarted?: () => Promise<void>;
  cleaningUpDisk?: boolean;
  onCleanUpDisk?: () => void;
  onDismissDiskWarning?: () => void;
};

export function ComputerPanel({
  cleaningUpDisk,
  onCleanUpDisk,
  onDismissDiskWarning,
  ...props
}: ComputerPanelProps) {
  const owned = resolveOwnedComputerScreen(
    props.bot.id,
    props.computer,
    props.embeddedScreenUrl,
    props.screenBotId,
    props.heldScreen,
  );
  const backup = owned.computer?.backupLimit && backupLimitNotice(owned.computer.backupLimit);
  const percent = owned.computer?.diskFullPercent;
  const warn = percent !== undefined && onCleanUpDisk && onDismissDiskWarning;
  // The preview keeps its place either way, so the warning never remounts the live screen.
  return (
    <>
      <ComputerPreview
        {...props}
        computer={owned.computer}
        embeddedScreenUrl={owned.embeddedScreenUrl}
        heldScreen={owned.heldScreen}
      />
      {backup && (
        <div
          role="status"
          className="mt-2 flex items-start gap-2 rounded-[14px] border border-warning/40 px-3 py-2 text-body"
        >
          <HardDrive
            aria-hidden
            size={15}
            strokeWidth={1.9}
            className="mt-0.5 shrink-0 text-warning"
          />
          <div className="min-w-0">
            <p>{backup.reason}</p>
            {backup.detail && (
              <p className="mt-1 text-caption text-muted-foreground">{backup.detail}</p>
            )}
          </div>
        </div>
      )}
      {warn && (
        <div
          data-testid="computer-disk-warning"
          className="mt-2 flex items-center gap-2 rounded-[14px] border border-warning/40 py-1.5 ps-3 pe-1.5 text-body"
        >
          <HardDrive aria-hidden size={15} strokeWidth={1.9} className="shrink-0 text-warning" />
          <span className="min-w-0 flex-1">
            <Trans>Computer is {percent}% full</Trans>
          </span>
          <Button variant="secondary" size="sm" disabled={cleaningUpDisk} onClick={onCleanUpDisk}>
            <Trans>Clean up</Trans>
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t`Dismiss`}
            onClick={onDismissDiskWarning}
          >
            <X size={15} aria-hidden />
          </Button>
        </div>
      )}
    </>
  );
}

function ComputerPreview({
  bot,
  computer,
  computerOpen,
  shownAbove,
  embeddedScreenUrl,
  screenFrameKey,
  heldScreen,
  screenFrameRef,
  computerScreenError,
  computerBooting,
  booting,
  showingRecoveryHint,
  showComputerRecoveryHint,
  sandboxProvider,
  onRecovered,
  onRecoveryDismissed,
  onOpenComputerSettings,
  onWake,
  onOpen,
  onTakeControl,
  onRelease,
  hasControl,
  takingControl,
  onComputerRestarted,
}: Omit<ComputerPanelProps, "cleaningUpDisk" | "onCleanUpDisk" | "onDismissDiskWarning">) {
  const showRestartMenu =
    Boolean(onComputerRestarted) &&
    !computerScreenError &&
    computer?.state === "running" &&
    !computerOpen;
  // A clickable preview invites a boot that costs money, so an idle computer only wakes from its button.
  const idle =
    !computerOpen &&
    !booting &&
    !computerBooting &&
    !computerScreenError &&
    !showComputerRecoveryHint &&
    !runsOnUserMachine(computer) &&
    (!computer || computer.state === "stopped" || computer.state === "suspended");
  if (idle) {
    return (
      <div
        data-testid="computer-preview"
        data-state="idle"
        className="flex aspect-[16/10] flex-col items-center justify-center gap-3 rounded-xl bg-muted/50 px-6"
      >
        <span aria-hidden className="relative">
          <BotAvatar
            avatarSet={bot.avatarSet}
            color={bot.color}
            identity={bot.id}
            size={44}
            className="opacity-50 grayscale"
          />
          <span className="absolute -end-3 -top-2 text-caption font-medium leading-none text-muted-foreground/70">
            z<sup>z</sup>
          </span>
        </span>
        <span className="text-body text-muted-foreground">
          <Trans>Asleep</Trans>
        </span>
        <Button variant="secondary" size="sm" data-testid="computer-preview-wake" onClick={onWake}>
          <Trans>Wake</Trans>
        </Button>
      </div>
    );
  }
  const canOpen = !computerScreenError && !showingRecoveryHint;
  const showingScreen = Boolean(
    !computerOpen &&
      !shownAbove &&
      !runsOnUserMachine(computer) &&
      computer?.state === "running" &&
      embeddedScreenUrl &&
      !computerScreenError,
  );
  const controlling = Boolean(hasControl && showingScreen);
  const taking = Boolean(takingControl && showingScreen && !controlling);
  // Always allow grabbing control straight from the preview; backend takeover safely pauses any active run.
  const canControlOnClick = Boolean(onTakeControl && showingScreen && !controlling && !taking);
  // Booting content carries its own control (force restart), so a full-preview overlay would block it.
  const bootingPreview = !computerOpen && (booting || Boolean(computerBooting));
  const fullPreviewOpen = canOpen && !bootingPreview;
  // Errors can grow past the preview ratio so their stacked recovery actions stay visible.
  const previewSizing = computerScreenError
    ? "py-6"
    : showingRecoveryHint
      ? ""
      : "aspect-[16/10] overflow-hidden";
  return (
    <div>
      <div
        data-testid="computer-preview"
        data-state={
          computer?.state === "running" && !runsOnUserMachine(computer) ? "running" : undefined
        }
        className={`group relative rounded-xl bg-muted/50 ${previewSizing}`}
      >
        {computerOpen ? (
          <div className="grid h-full place-items-center text-body text-muted-foreground/80">
            <Trans>Open in full window</Trans>
          </div>
        ) : shownAbove ? (
          // A second frame of one screen would spend a sign-in link that only works once.
          <div className="grid h-full place-items-center text-body text-muted-foreground/80">
            <Trans>Shown above chat</Trans>
          </div>
        ) : runsOnUserMachine(computer) ? (
          <DesktopKindEmptyState className="grid h-full place-items-center px-6 text-center text-body text-muted-foreground/80" />
        ) : computer?.state === "running" && embeddedScreenUrl && !computerScreenError ? (
          screenFrames(screenFrameKey, embeddedScreenUrl, heldScreen).map((frame) => (
            <iframe
              key={frame.key}
              title={frame.held ? undefined : t`Bot screen preview`}
              aria-hidden={frame.held || undefined}
              tabIndex={-1}
              ref={frame.held ? undefined : screenFrameRef}
              src={frame.url}
              sandbox={screenIframeSandbox(frame.url)}
              className={`h-full w-full border-0 bg-black ${frame.held ? "absolute inset-0 z-[2]" : "relative z-[1]"}`}
              allow="clipboard-read; clipboard-write"
              style={{ pointerEvents: !frame.held && controlling ? "auto" : "none" }}
            />
          ))
        ) : (
          <div className="grid h-full place-items-center px-6 text-center text-body text-muted-foreground/80">
            {computerScreenError ??
              (showComputerRecoveryHint ? (
                <ComputersUnavailableHint
                  sandboxProvider={sandboxProvider}
                  onRecovered={onRecovered}
                  onRecoveryDismissed={onRecoveryDismissed}
                  onOpenComputerSettings={onOpenComputerSettings}
                />
              ) : (
                (computerBooting ?? computerPreviewPlaceholder(computer?.state, booting))
              ))}
          </div>
        )}
        {controlling ? (
          <>
            <div
              aria-hidden="true"
              data-testid="computer-preview-control-ring"
              className="pointer-events-none absolute inset-0 z-[5] rounded-[inherit] ring-2 ring-inset ring-emerald-400/80"
            />
            <div
              data-testid="computer-preview-control-tag"
              // off-scale: tag over the screen preview.
              className="absolute bottom-2 start-2 z-10 flex items-center gap-2 rounded-full bg-black/70 py-1 pe-1 ps-2.5 text-caption text-white ring-1 ring-white/20"
            >
              <span
                aria-hidden="true"
                className="size-[7px] rounded-full bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.95)]"
              />
              You&apos;re in control
              {onRelease ? (
                <button
                  type="button"
                  data-testid="computer-preview-release"
                  onClick={onRelease}
                  className="rounded-full bg-white/20 px-2 py-0.5 font-semibold hover:bg-white/30"
                >
                  Release
                </button>
              ) : null}
            </div>
          </>
        ) : null}
        {taking ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-2 z-[5] flex justify-center">
            {/* off-scale: tag over the screen preview. */}
            <span className="rounded-full bg-black/75 px-3 py-1 text-caption font-medium text-white shadow-sm ring-1 ring-white/20">
              Taking control…
            </span>
          </div>
        ) : null}
        {canControlOnClick ? (
          <button
            type="button"
            data-testid="computer-preview-control"
            aria-label="Take control of computer"
            onClick={onTakeControl}
            className="group/preview absolute inset-0 z-[5] flex cursor-pointer items-end justify-start p-2 outline-none transition-all hover:bg-black/15 hover:ring-2 hover:ring-inset hover:ring-emerald-400/80 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            {/* off-scale: hint over the screen preview. */}
            <span className="pointer-events-none rounded-full bg-black/75 px-3 py-1 text-caption font-medium text-white opacity-0 shadow-sm ring-1 ring-emerald-400/50 transition-opacity group-hover/preview:opacity-100 group-focus-visible/preview:opacity-100">
              Click to take control
            </span>
          </button>
        ) : null}
        {showingScreen && (onTakeControl || (controlling && onRelease)) ? (
          <div className="absolute bottom-2 end-2 z-10">
            {controlling ? (
              onRelease ? (
                <button
                  type="button"
                  data-testid="computer-preview-release-button"
                  onClick={onRelease}
                  className="inline-flex h-7 items-center gap-1.5 rounded-full bg-black/75 px-3 text-caption font-medium text-white shadow-sm ring-1 ring-white/20 backdrop-blur-sm transition-colors hover:bg-black/90"
                >
                  <Trans>Release control</Trans>
                </button>
              ) : null
            ) : onTakeControl ? (
              <button
                type="button"
                data-testid="computer-preview-take-control-button"
                disabled={taking}
                onClick={onTakeControl}
                className="inline-flex h-7 items-center gap-1.5 rounded-full bg-black/75 px-3 text-caption font-medium text-white shadow-sm ring-1 ring-white/20 backdrop-blur-sm transition-colors hover:bg-black/90 disabled:opacity-60"
              >
                {taking ? (
                  <>
                    <Loader2
                      size={12}
                      className="animate-spin motion-reduce:animate-none"
                      aria-hidden
                    />
                    <Trans>Taking control…</Trans>
                  </>
                ) : (
                  <Trans>Take control</Trans>
                )}
              </button>
            ) : null}
          </div>
        ) : null}
        {canOpen ? (
          <Button
            variant="floating"
            size="icon-sm"
            data-testid="computer-preview-open"
            className="absolute end-2 top-2 z-10"
            aria-label="Full screen"
            title="Full screen"
            onClick={onOpen}
          >
            <Maximize2 strokeWidth={1.9} aria-hidden />
          </Button>
        ) : null}
        {showRestartMenu && onComputerRestarted ? (
          <div className={`absolute ${canOpen ? "end-11" : "end-2"} top-2 z-10`}>
            <ComputerRestartButton
              botId={bot.id}
              computer={computer}
              onChanged={onComputerRestarted}
              variant="menu"
              className="bg-background/90 text-muted-foreground shadow-md ring-1 ring-foreground/10 hover:bg-background"
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}
