import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { Bot, ComputerReleaseReason, ComputerStatus, TaughtSkill } from "@rakazo/contracts";
import { computerPreviewPlaceholder } from "@rakazo/i18n/computer-preview";
import { computerLabel } from "@rakazo/i18n/computer-usage";
import { BotAvatar, Button } from "@rakazo/ui-web";
import { Loader2, X } from "lucide-react";
import type { ReactNode } from "react";
import { ComputerRestartButton } from "../../../components/computers/ComputerRestartButton";
import { SaveScreenshotButton } from "../../../components/computers/SaveScreenshotButton";
import { ScreenBackdrop } from "../../../components/screen-backdrop/ScreenBackdrop";
import { TeachCaptureOverlay } from "../../../components/teach/TeachCaptureOverlay";
import { TeachComputerOverlayControl } from "../../../components/teach/TeachComputerOverlay";
import {
  TeachRecordingChrome,
  TeachStopButton,
} from "../../../components/teach/TeachRecordingChrome";
import { runsOnUserMachine } from "../../../lib/computers/computer-sandbox";
import { screenFrames, screenIframeSandbox } from "../../../lib/computers/computer-screen";
import {
  DARWIN_WINDOW_CONTROLS_WIDTH_PX,
  desktopBridge,
  windowChromeKind,
} from "../../../lib/platform/desktop";
import { ComputerReleaseActions } from "./computer-release-actions";
import { DesktopKindEmptyState, resolveOwnedComputerScreen } from "./computer-view";

type ComputerOverlayProps = {
  bot: Bot;
  computer: ComputerStatus | null;
  computerViewport: { height: number; offsetTop: number } | null;
  recordingSkill: TaughtSkill | null;
  teachBusy: boolean;
  hasControl: boolean;
  composerRunning: boolean;
  stopping: boolean;
  booting: boolean;
  takingControl?: boolean;
  sendError: string | null;
  embeddedScreenUrl: string | null;
  /** Bot that owns `embeddedScreenUrl`; mismatches stay hidden across bot switches. */
  screenBotId?: string | null;
  /** Changes to load the screen again in a new frame. */
  screenFrameKey?: string;
  heldScreen?: { url: string; key: string } | null;
  screenFrameRef: (frame: HTMLIFrameElement | null) => void;
  computerScreenError: ReactNode;
  computerBooting: ReactNode;
  onStopTeaching: () => void | Promise<void>;
  onStopRun: () => void;
  onRelease: (reason?: ComputerReleaseReason) => Promise<void>;
  onTakeControl: () => void;
  onStart: () => void;
  onRefreshTeaching: () => Promise<void>;
  onComputerRestarted?: () => Promise<void>;
  onClose: () => void;
};

export function ComputerOverlay({
  bot,
  computer,
  computerViewport,
  recordingSkill,
  teachBusy,
  hasControl,
  composerRunning,
  stopping,
  booting,
  takingControl = false,
  sendError,
  embeddedScreenUrl,
  screenBotId,
  screenFrameKey,
  heldScreen,
  screenFrameRef,
  computerScreenError,
  computerBooting,
  onStopTeaching,
  onStopRun,
  onRelease,
  onTakeControl,
  onStart,
  onRefreshTeaching,
  onComputerRestarted,
  onClose,
}: ComputerOverlayProps) {
  const owned = resolveOwnedComputerScreen(
    bot.id,
    computer,
    embeddedScreenUrl,
    screenBotId,
    heldScreen,
  );
  computer = owned.computer;
  embeddedScreenUrl = owned.embeddedScreenUrl;
  heldScreen = owned.heldScreen;
  // The picture is taken on the server from the running computer, so it does not wait for the frame
  // to connect; a user's own machine has no screen here to take.
  const canSaveScreenshot = !runsOnUserMachine(computer) && computer?.state === "running";
  return (
    <div className="fixed inset-0 z-30 animate-in bg-background fade-in-0 duration-150 motion-reduce:animate-none">
      <div
        data-testid="computer-viewport"
        className="fixed inset-x-0 top-0 flex flex-col bg-background pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]"
        style={{
          height: computerViewport ? `${computerViewport.height}px` : "100dvh",
          top: computerViewport ? `${computerViewport.offsetTop}px` : undefined,
        }}
      >
        <div
          data-testid="computer-chrome"
          className="app-no-drag flex items-center justify-between gap-2 border-b border-sidebar-border px-3 py-3.5 sm:gap-4 sm:px-[18px]"
          style={
            windowChromeKind(desktopBridge()) === "darwin"
              ? { paddingLeft: DARWIN_WINDOW_CONTROLS_WIDTH_PX + 18 }
              : undefined
          }
        >
          <div className="flex min-w-10 flex-1 items-center gap-3">
            <BotAvatar
              avatarSet={bot.avatarSet}
              color={bot.color}
              identity={bot.id}
              size={28}
              status={bot.status}
            />
            {recordingSkill ? (
              <TeachRecordingChrome
                recording={recordingSkill}
                botId={bot.id}
                busy={teachBusy}
                onStop={onStopTeaching}
                variant="overlay"
              />
            ) : (
              <span
                className="truncate text-body-lg font-medium text-foreground max-sm:sr-only"
                dir="auto"
              >
                {computerLabel(computer?.mode, bot.name)}
              </span>
            )}
            {!recordingSkill && hasControl && computer?.state === "running" ? (
              <span
                data-testid="computer-overlay-control-status"
                className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-caption font-semibold text-emerald-400 ring-1 ring-emerald-400/40"
              >
                <span
                  aria-hidden="true"
                  className="size-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.95)]"
                />
                You&apos;re in control
              </span>
            ) : null}
            {!recordingSkill && hasControl && computer?.shared ? (
              <span
                data-testid="computer-shared-browser"
                className="min-w-0 truncate text-body-sm text-muted-foreground max-sm:sr-only"
              >
                <Trans>Sites you sign in to stay signed in for everyone in this space</Trans>
              </span>
            ) : null}
          </div>
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-1.5 sm:gap-3">
            {composerRunning ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label={t`Stop`}
                data-testid="computer-overlay-stop"
                onClick={() => void onStopRun()}
                disabled={stopping}
              >
                <Trans>Stop</Trans>
              </Button>
            ) : null}
            {recordingSkill ? (
              <TeachStopButton busy={teachBusy} onStop={onStopTeaching} />
            ) : hasControl ? (
              <ComputerReleaseActions
                takeoverRequested={Boolean(computer?.takeoverRequested)}
                onRelease={onRelease}
              />
            ) : computer?.state === "running" ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={booting || takingControl}
                onClick={() => void onTakeControl()}
              >
                {takingControl ? (
                  <>
                    <Loader2
                      size={14}
                      className="animate-spin motion-reduce:animate-none"
                      aria-hidden
                    />
                    Taking control…
                  </>
                ) : (
                  <Trans>Take control</Trans>
                )}
              </Button>
            ) : null}
            {!recordingSkill ? (
              <TeachComputerOverlayControl
                key={bot.id}
                botId={bot.id}
                computer={computer}
                busy={teachBusy}
                onRefresh={onRefreshTeaching}
              />
            ) : null}
            {canSaveScreenshot ? (
              <SaveScreenshotButton key={`screenshot-${bot.id}`} botId={bot.id} />
            ) : null}
            <div className="flex shrink-0 items-center gap-1.5 sm:gap-3">
              {onComputerRestarted && !computerScreenError && computer?.state === "running" ? (
                <ComputerRestartButton
                  botId={bot.id}
                  computer={computer}
                  onChanged={onComputerRestarted}
                  variant="menu"
                />
              ) : null}
              <Button
                variant="ghost"
                size="icon-sm"
                className="text-muted-foreground"
                data-computer-close=""
                aria-label={t`Close computer`}
                onClick={() => onClose()}
              >
                <X size={16} strokeWidth={1.8} />
              </Button>
            </div>
          </div>
        </div>
        {sendError ? (
          <div
            role="alert"
            className="border-b border-destructive/40 bg-destructive/10 px-[18px] py-2 text-body-sm text-destructive"
          >
            {sendError}
          </div>
        ) : null}
        <div className="relative min-h-0 flex-1 bg-background">
          {runsOnUserMachine(computer) ? (
            <DesktopKindEmptyState className="grid h-full place-items-center px-8 text-center text-body text-muted-foreground/80" />
          ) : computer?.state === "running" && embeddedScreenUrl && !computerScreenError ? (
            <>
              <ScreenBackdrop botColor={bot.color} computer={computer} working={composerRunning} />
              {screenFrames(screenFrameKey, embeddedScreenUrl, heldScreen).map((frame) => (
                <iframe
                  key={frame.key}
                  title={frame.held ? undefined : t`Bot screen`}
                  aria-hidden={frame.held || undefined}
                  tabIndex={frame.held ? -1 : undefined}
                  ref={frame.held ? undefined : screenFrameRef}
                  src={frame.url}
                  sandbox={screenIframeSandbox(frame.url)}
                  className={`h-full w-full border-0 [color-scheme:normal] ${frame.held ? "absolute inset-0 z-[2] bg-black" : "relative z-[1] bg-transparent"}`}
                  allow="clipboard-read; clipboard-write; fullscreen"
                  style={{
                    pointerEvents: frame.held || recordingSkill || !hasControl ? "none" : "auto",
                  }}
                />
              ))}
              {!recordingSkill && hasControl ? (
                <>
                  <div
                    aria-hidden="true"
                    data-testid="computer-overlay-control-ring"
                    className="pointer-events-none absolute inset-0 z-10 ring-2 ring-inset ring-emerald-400/80"
                  />
                  <div
                    aria-hidden="true"
                    data-testid="computer-overlay-control-badge"
                    // off-scale: badge over the live screen.
                    className="pointer-events-none absolute bottom-3 start-3 z-10 inline-flex items-center gap-2 rounded-full bg-black/75 px-3 py-1 text-[11px] font-medium text-white shadow-md ring-1 ring-emerald-400/50"
                  >
                    <span className="size-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.95)]" />
                    You&apos;re in control
                  </div>
                </>
              ) : takingControl ? (
                <div
                  aria-live="polite"
                  data-testid="computer-overlay-taking-control"
                  className="pointer-events-none absolute inset-x-0 bottom-3 z-10 flex justify-center"
                >
                  {/* off-scale: badge over the live screen. */}
                  <span className="inline-flex items-center gap-2 rounded-full bg-black/75 px-3 py-1 text-[11px] font-medium text-white shadow-md ring-1 ring-white/20">
                    <Loader2
                      size={12}
                      className="animate-spin motion-reduce:animate-none"
                      aria-hidden
                    />
                    Taking control…
                  </span>
                </div>
              ) : null}
              {bot ? (
                <TeachCaptureOverlay
                  botId={bot.id}
                  skill={recordingSkill}
                  enabled={Boolean(recordingSkill)}
                  screenWidth={computer?.screenWidth}
                  screenHeight={computer?.screenHeight}
                />
              ) : null}
            </>
          ) : (
            <div className="grid h-full place-items-center text-body text-muted-foreground/80">
              {computerScreenError ??
                computerBooting ??
                (computer?.state === "stopped" || computer?.state === "suspended" ? (
                  <div className="flex flex-col items-center gap-3">
                    <p>
                      {computer.state === "suspended"
                        ? t`Computer is asleep`
                        : t`Computer is stopped`}
                    </p>
                    <Button variant="outline" size="sm" onClick={onStart}>
                      <Trans>Start</Trans>
                    </Button>
                  </div>
                ) : (
                  computerPreviewPlaceholder(computer?.state, false)
                ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
